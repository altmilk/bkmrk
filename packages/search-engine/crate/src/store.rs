//! A tantivy `Directory` over a `FileStore`: numbered files that read and
//! write byte ranges synchronously, and small atomic files kept apart. In the
//! extension the store is `OpfsStorage` (`src/storage.ts`), whose files are
//! OPFS files behind synchronous access handles; the tests use `MemStore`.
use std::collections::HashMap;
use std::io::{self, BufWriter, Write};
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tantivy::directory::error::{DeleteError, OpenReadError, OpenWriteError};
use tantivy::directory::{AntiCallToken, FileHandle, OwnedBytes, TerminatingWrite, WatchCallback, WatchHandle, WritePtr};
use tantivy::{Directory, HasLen};

/// Files the directory reads and writes. Writes become durable when the
/// store's owner persists it, which happens after the engine writes `meta.json`.
pub trait FileStore: Send + Sync + 'static {
    fn find(&self, name: &str) -> Option<u32>;
    fn size(&self, id: u32) -> u64;
    fn read(&self, id: u32, at: u64, into: &mut [u8]) -> io::Result<usize>;
    fn create(&self, name: &str) -> io::Result<u32>;
    fn write(&self, id: u32, at: u64, data: &[u8]) -> io::Result<usize>;
    fn remove(&self, name: &str) -> bool;
    fn names(&self) -> Vec<String>;
    fn atomic_read(&self, name: &str) -> Option<Vec<u8>>;
    fn atomic_write(&self, name: &str, data: &[u8]);
}

type Cache = Arc<Mutex<HashMap<String, OwnedBytes>>>;

type PrivateAtomic = Arc<Mutex<HashMap<String, Vec<u8>>>>;

/// Files that every request reads from: fast fields and field norms. Each
/// segment's are read once and shared by every reader after a reload,
/// instead of copied per reader and per request. Term dictionaries are
/// sstables, which readers read a block at a time.
fn cached(path: &str) -> bool {
    path.ends_with(".fast") || path.ends_with(".fieldnorm")
}

pub struct StoreDirectory<S: FileStore> {
    pub store: Arc<S>,
    cache: Cache,
    /// Atomic files kept here instead of in the store: a merge writes its
    /// output through a directory with its own atomic files, so the merge's
    /// `meta.json` doesn't replace the index's.
    private_atomic: Option<PrivateAtomic>,
}

impl<S: FileStore> Clone for StoreDirectory<S> {
    fn clone(&self) -> Self {
        StoreDirectory { store: self.store.clone(), cache: self.cache.clone(), private_atomic: self.private_atomic.clone() }
    }
}

impl<S: FileStore> std::fmt::Debug for StoreDirectory<S> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("StoreDirectory")
    }
}

impl<S: FileStore> StoreDirectory<S> {
    pub fn new(store: Arc<S>) -> Self {
        StoreDirectory { store, cache: Default::default(), private_atomic: None }
    }

    pub fn with_private_atomic(&self) -> Self {
        StoreDirectory { store: self.store.clone(), cache: self.cache.clone(), private_atomic: Some(Default::default()) }
    }

    pub fn remove(&self, name: &str) -> bool {
        self.cache.lock().unwrap().remove(name);
        self.store.remove(name)
    }

    pub fn cached_bytes(&self) -> usize {
        self.cache.lock().unwrap().values().map(|bytes| bytes.len()).sum()
    }
}

fn name(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// The most bytes a file handle reads ahead. Merges read posting lists and
/// dictionary blocks one after another, and each read from the store
/// crosses into JavaScript, so reading ahead turns thousands of reads into a
/// few. A read that doesn't continue the last one reads only its range.
const READ_AHEAD: usize = 64 << 10;

#[derive(Default)]
struct Ahead {
    bytes: Option<(usize, OwnedBytes)>,
    end: usize,
    window: usize,
}

struct StoreFile<S: FileStore> {
    store: Arc<S>,
    id: u32,
    len: usize,
    ahead: Mutex<Ahead>,
}

impl<S: FileStore> StoreFile<S> {
    fn new(store: Arc<S>, id: u32, len: usize) -> Self {
        StoreFile { store, id, len, ahead: Mutex::default() }
    }

    fn read_exact(&self, range: Range<usize>) -> io::Result<OwnedBytes> {
        let mut buffer = vec![0u8; range.len()];
        if !buffer.is_empty() {
            let read = self.store.read(self.id, range.start as u64, &mut buffer)?;
            if read != buffer.len() {
                return Err(io::Error::new(io::ErrorKind::UnexpectedEof, format!("read {read} of {} bytes", buffer.len())));
            }
        }
        Ok(OwnedBytes::new(buffer))
    }
}

impl<S: FileStore> std::fmt::Debug for StoreFile<S> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "StoreFile({}, {})", self.id, self.len)
    }
}

impl<S: FileStore> HasLen for StoreFile<S> {
    fn len(&self) -> usize {
        self.len
    }
}

impl<S: FileStore> FileHandle for StoreFile<S> {
    fn read_bytes(&self, range: Range<usize>) -> io::Result<OwnedBytes> {
        let mut ahead = self.ahead.lock().unwrap();
        let continues = range.start == ahead.end;
        ahead.end = range.end;
        if let Some((start, bytes)) = &ahead.bytes {
            if range.start >= *start && range.end <= start + bytes.len() {
                return Ok(bytes.slice(range.start - start..range.end - start));
            }
        }
        ahead.window = if continues { (ahead.window * 2).clamp(4 << 10, READ_AHEAD) } else { 0 };
        let end = (range.start + ahead.window).min(self.len).max(range.end);
        if end == range.end {
            return self.read_exact(range);
        }
        let bytes = self.read_exact(range.start..end)?;
        let found = bytes.slice(0..range.len());
        ahead.bytes = Some((range.start, bytes));
        Ok(found)
    }
}

struct StoreWriter<S: FileStore> {
    store: Arc<S>,
    id: u32,
    at: u64,
}

impl<S: FileStore> Write for StoreWriter<S> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        let written = self.store.write(self.id, self.at, data)?;
        self.at += written as u64;
        Ok(written)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl<S: FileStore> TerminatingWrite for StoreWriter<S> {
    fn terminate_ref(&mut self, _: AntiCallToken) -> io::Result<()> {
        Ok(())
    }
}

impl<S: FileStore> Directory for StoreDirectory<S> {
    fn get_file_handle(&self, path: &Path) -> Result<Arc<dyn FileHandle>, OpenReadError> {
        let key = name(path);
        if cached(&key) {
            if let Some(bytes) = self.cache.lock().unwrap().get(&key) {
                return Ok(Arc::new(bytes.clone()));
            }
        }
        let id = self.store.find(&key).ok_or_else(|| OpenReadError::FileDoesNotExist(path.to_path_buf()))?;
        let len = self.store.size(id) as usize;
        let file = StoreFile::new(self.store.clone(), id, len);
        if !cached(&key) {
            return Ok(Arc::new(file));
        }
        let bytes = file.read_bytes(0..len).map_err(|error| OpenReadError::wrap_io_error(error, path.to_path_buf()))?;
        self.cache.lock().unwrap().insert(key, bytes.clone());
        Ok(Arc::new(bytes))
    }

    fn delete(&self, path: &Path) -> Result<(), DeleteError> {
        if self.remove(&name(path)) {
            Ok(())
        } else {
            Err(DeleteError::FileDoesNotExist(path.to_path_buf()))
        }
    }

    fn exists(&self, path: &Path) -> Result<bool, OpenReadError> {
        let key = name(path);
        if let Some(private) = &self.private_atomic {
            if private.lock().unwrap().contains_key(&key) {
                return Ok(true);
            }
            if key == "meta.json" || key == ".managed.json" {
                return Ok(false);
            }
        }
        Ok(self.store.find(&key).is_some() || self.store.atomic_read(&key).is_some())
    }

    fn open_write(&self, path: &Path) -> Result<WritePtr, OpenWriteError> {
        self.cache.lock().unwrap().remove(&name(path));
        let id = self.store.create(&name(path)).map_err(|error| OpenWriteError::wrap_io_error(error, path.to_path_buf()))?;
        let writer = StoreWriter { store: self.store.clone(), id, at: 0 };
        Ok(BufWriter::with_capacity(1 << 20, Box::new(writer)))
    }

    fn atomic_read(&self, path: &Path) -> Result<Vec<u8>, OpenReadError> {
        let key = name(path);
        if let Some(private) = &self.private_atomic {
            return private.lock().unwrap().get(&key).cloned().ok_or_else(|| OpenReadError::FileDoesNotExist(PathBuf::from(path)));
        }
        self.store.atomic_read(&key).ok_or_else(|| OpenReadError::FileDoesNotExist(path.to_path_buf()))
    }

    fn atomic_write(&self, path: &Path, data: &[u8]) -> io::Result<()> {
        let key = name(path);
        if let Some(private) = &self.private_atomic {
            private.lock().unwrap().insert(key, data.to_vec());
            return Ok(());
        }
        self.store.atomic_write(&key, data);
        Ok(())
    }

    fn sync_directory(&self) -> io::Result<()> {
        Ok(())
    }

    fn watch(&self, _: WatchCallback) -> tantivy::Result<WatchHandle> {
        Ok(WatchHandle::empty())
    }
}

#[derive(Default)]
pub struct MemStore {
    inner: Mutex<MemFiles>,
}

#[derive(Default)]
struct MemFiles {
    files: HashMap<u32, Vec<u8>>,
    names: HashMap<String, u32>,
    atomic: HashMap<String, Vec<u8>>,
    next: u32,
}

impl FileStore for MemStore {
    fn find(&self, name: &str) -> Option<u32> {
        self.inner.lock().unwrap().names.get(name).copied()
    }

    fn size(&self, id: u32) -> u64 {
        self.inner.lock().unwrap().files.get(&id).map_or(0, |file| file.len() as u64)
    }

    fn read(&self, id: u32, at: u64, into: &mut [u8]) -> io::Result<usize> {
        let inner = self.inner.lock().unwrap();
        let file = inner.files.get(&id).ok_or_else(|| io::Error::other("no such file"))?;
        let start = (at as usize).min(file.len());
        let end = (start + into.len()).min(file.len());
        into[..end - start].copy_from_slice(&file[start..end]);
        Ok(end - start)
    }

    fn create(&self, name: &str) -> io::Result<u32> {
        let mut inner = self.inner.lock().unwrap();
        inner.next += 1;
        let id = inner.next;
        inner.files.insert(id, Vec::new());
        inner.names.insert(name.to_string(), id);
        Ok(id)
    }

    fn write(&self, id: u32, at: u64, data: &[u8]) -> io::Result<usize> {
        let mut inner = self.inner.lock().unwrap();
        let file = inner.files.get_mut(&id).ok_or_else(|| io::Error::other("no such file"))?;
        let end = at as usize + data.len();
        if file.len() < end {
            file.resize(end, 0);
        }
        file[at as usize..end].copy_from_slice(data);
        Ok(data.len())
    }

    fn remove(&self, name: &str) -> bool {
        let mut inner = self.inner.lock().unwrap();
        match inner.names.remove(name) {
            Some(id) => {
                inner.files.remove(&id);
                true
            }
            None => false,
        }
    }

    fn names(&self) -> Vec<String> {
        self.inner.lock().unwrap().names.keys().cloned().collect()
    }

    fn atomic_read(&self, name: &str) -> Option<Vec<u8>> {
        self.inner.lock().unwrap().atomic.get(name).cloned()
    }

    fn atomic_write(&self, name: &str, data: &[u8]) {
        self.inner.lock().unwrap().atomic.insert(name.to_string(), data.to_vec());
    }
}
