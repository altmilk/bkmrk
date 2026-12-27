use std::io;
use std::sync::Arc;

use wasm_bindgen::prelude::*;

use crate::engine::{self, Document, Error, FORMAT};
use crate::store::FileStore;

#[wasm_bindgen]
extern "C" {
    pub type Storage;

    #[wasm_bindgen(method)]
    fn find(this: &Storage, name: &str) -> i32;
    #[wasm_bindgen(method)]
    fn size(this: &Storage, id: u32) -> f64;
    #[wasm_bindgen(method, catch)]
    fn read(this: &Storage, id: u32, at: f64, into: &mut [u8]) -> Result<f64, JsValue>;
    #[wasm_bindgen(method, catch)]
    fn create(this: &Storage, name: &str) -> Result<u32, JsValue>;
    #[wasm_bindgen(method, catch)]
    fn write(this: &Storage, id: u32, at: f64, data: &[u8]) -> Result<f64, JsValue>;
    #[wasm_bindgen(method)]
    fn remove(this: &Storage, name: &str) -> bool;
    #[wasm_bindgen(method)]
    fn names(this: &Storage) -> Vec<String>;
    #[wasm_bindgen(method, js_name = atomicRead)]
    fn atomic_read(this: &Storage, name: &str) -> Option<Vec<u8>>;
    #[wasm_bindgen(method, js_name = atomicWrite)]
    fn atomic_write(this: &Storage, name: &str, data: &[u8]);

    #[wasm_bindgen(js_namespace = console, js_name = error)]
    fn console_error(message: &str);
}

/// The storage object. WebAssembly here runs on one thread, so nothing reaches it from another.
pub struct JsStore(Storage);
unsafe impl Send for JsStore {}
unsafe impl Sync for JsStore {}

fn io_error(error: JsValue) -> io::Error {
    io::Error::other(error.as_string().unwrap_or_else(|| format!("{error:?}")))
}

impl FileStore for JsStore {
    fn find(&self, name: &str) -> Option<u32> {
        u32::try_from(self.0.find(name)).ok()
    }
    fn size(&self, id: u32) -> u64 {
        self.0.size(id) as u64
    }
    fn read(&self, id: u32, at: u64, into: &mut [u8]) -> io::Result<usize> {
        self.0.read(id, at as f64, into).map(|read| read as usize).map_err(io_error)
    }
    fn create(&self, name: &str) -> io::Result<u32> {
        self.0.create(name).map_err(io_error)
    }
    fn write(&self, id: u32, at: u64, data: &[u8]) -> io::Result<usize> {
        self.0.write(id, at as f64, data).map(|written| written as usize).map_err(io_error)
    }
    fn remove(&self, name: &str) -> bool {
        self.0.remove(name)
    }
    fn names(&self) -> Vec<String> {
        self.0.names()
    }
    fn atomic_read(&self, name: &str) -> Option<Vec<u8>> {
        self.0.atomic_read(name)
    }
    fn atomic_write(&self, name: &str, data: &[u8]) {
        self.0.atomic_write(name, data)
    }
}

/// The error as JavaScript sees it: `incompatible:` starts the message of an
/// index with another schema, and `damaged:` that of files that can't be
/// read or don't decode.
fn js_error(error: Error) -> JsError {
    match error {
        Error::Incompatible(message) => JsError::new(&format!("incompatible: {message}")),
        other if other.is_damage() => JsError::new(&format!("damaged: {other}")),
        other => JsError::new(&other.to_string()),
    }
}

fn now() -> f64 {
    js_sys::Date::now()
}

fn whole(value: f64) -> u64 {
    if value.is_finite() && value > 0.0 {
        value as u64
    } else {
        0
    }
}

#[wasm_bindgen]
pub struct Engine {
    inner: engine::Engine<JsStore>,
}

#[wasm_bindgen]
impl Engine {
    #[wasm_bindgen(constructor)]
    pub fn new(storage: Storage) -> Result<Engine, JsError> {
        std::panic::set_hook(Box::new(|info| console_error(&info.to_string())));
        let inner = engine::Engine::open(Arc::new(JsStore(storage)), now).map_err(js_error)?;
        Ok(Engine { inner })
    }

    pub fn format() -> String {
        FORMAT.to_string()
    }

    #[wasm_bindgen(js_name = memoryBytes)]
    pub fn memory_bytes() -> f64 {
        (core::arch::wasm32::memory_size(0) * 65536) as f64
    }

    #[wasm_bindgen(js_name = setBudget)]
    pub fn set_budget(&mut self, bytes: usize) {
        self.inner.set_budget(bytes);
    }

    #[wasm_bindgen(js_name = setMergeLimits)]
    pub fn set_merge_limits(&mut self, inline_bytes: f64, step_bytes: f64) {
        self.inner.set_merge_limits(inline_bytes as u64, step_bytes as u64);
    }

    #[wasm_bindgen(js_name = setFresh)]
    pub fn set_fresh(&mut self, fresh: bool) {
        self.inner.set_fresh(fresh);
    }

    #[wasm_bindgen(js_name = compactPending)]
    pub fn compact_pending(&self) -> Vec<String> {
        self.inner.compact_pending()
    }

    #[wasm_bindgen(js_name = setCompactPending)]
    pub fn set_compact_pending(&mut self, ids: Vec<String>) {
        self.inner.set_compact_pending(&ids);
    }

    #[allow(clippy::too_many_arguments)]
    pub fn add(
        &mut self,
        id: &str,
        created: f64,
        changed: f64,
        archived: bool,
        starred: bool,
        text_mark: f64,
        title: &str,
        address: &str,
        notes: &str,
        tags_text: &str,
        text: &str,
        tags: Vec<String>,
        collections: Vec<String>,
        site: &str,
        title_key: &str,
        details: &str,
        kind: &str,
        authors: Vec<String>,
        price: f64,
        rating: f64,
    ) -> Result<(), JsError> {
        let measure = |value: f64| if value.is_finite() && value >= 0.0 { Some(value) } else { None };
        let document = Document {
            id,
            created: whole(created),
            changed: whole(changed),
            archived,
            starred,
            text_mark: whole(text_mark),
            title,
            address,
            notes,
            tags_text,
            text,
            tags: &tags,
            collections: &collections,
            site,
            title_key,
            details,
            kind,
            authors: &authors,
            price: measure(price),
            rating: measure(rating),
        };
        self.inner.upsert(&document).map_err(js_error)
    }

    pub fn remove(&mut self, id: &str) -> Result<(), JsError> {
        self.inner.remove(id).map_err(js_error)
    }

    pub fn generation(&self) -> f64 {
        self.inner.generation() as f64
    }

    #[wasm_bindgen(js_name = pendingBytes)]
    pub fn pending_bytes(&self) -> usize {
        self.inner.pending_bytes()
    }

    /// Returns `CommitInfo` as JSON.
    pub fn commit(&mut self) -> Result<String, JsError> {
        let info = self.inner.commit().map_err(js_error)?;
        serde_json::to_string(&info).map_err(|error| JsError::new(&error.to_string()))
    }

    /// Returns `MergeInfo` as JSON, or `null` when no merge is left.
    #[wasm_bindgen(js_name = mergeStep)]
    pub fn merge_step(&mut self) -> Result<String, JsError> {
        let info = self.inner.merge_step().map_err(js_error)?;
        serde_json::to_string(&info).map_err(|error| JsError::new(&error.to_string()))
    }

    #[wasm_bindgen(js_name = mergesLeft)]
    pub fn merges_left(&self) -> usize {
        self.inner.merges_left()
    }

    #[wasm_bindgen(js_name = mergeAll)]
    pub fn merge_all(&mut self) -> Result<f64, JsError> {
        self.inner.merge_all().map_err(js_error)
    }

    pub fn search(&mut self, request: &str) -> Result<String, JsError> {
        crate::api::search(&mut self.inner, request).map_err(js_error)
    }

    pub fn similar(&mut self, request: &str) -> Result<String, JsError> {
        crate::api::similar(&mut self.inner, request).map_err(js_error)
    }

    /// The match's position, or -1 when the id doesn't match.
    pub fn rank(&mut self, request: &str) -> Result<f64, JsError> {
        Ok(crate::api::rank(&mut self.inner, request).map_err(js_error)?.map_or(-1.0, |rank| rank as f64))
    }

    pub fn count(&self, request: &str) -> Result<f64, JsError> {
        Ok(crate::api::count(&self.inner, request).map_err(js_error)? as f64)
    }

    pub fn counts(&self, request: &str) -> Result<String, JsError> {
        crate::api::counts(&self.inner, request).map_err(js_error)
    }

    pub fn docs(&self) -> f64 {
        self.inner.docs() as f64
    }

    pub fn stats(&self) -> Result<String, JsError> {
        let stats = self.inner.stats().map_err(js_error)?;
        serde_json::to_string(&stats).map_err(|error| JsError::new(&error.to_string()))
    }

    #[wasm_bindgen(js_name = inDictionary)]
    pub fn in_dictionary(&self, term: &str) -> Result<bool, JsError> {
        self.inner.in_dictionary(term).map_err(js_error)
    }

    pub fn validate(&self) -> Result<Vec<String>, JsError> {
        self.inner.validate().map_err(js_error)
    }
}
