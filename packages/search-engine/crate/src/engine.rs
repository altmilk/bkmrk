//! The index and its single-threaded writer.
//!
//! tantivy's `IndexWriter` starts indexing and merging threads, which
//! `wasm32-unknown-unknown` doesn't have. This engine writes segments with
//! tantivy's public `SegmentWriter`, marks deleted documents in the segments'
//! alive bitsets, writes `meta.json` itself, and merges with
//! `merge_filtered_segments` on the calling thread.
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;

use serde::Serialize;
use tantivy::collector::Count;
use tantivy::directory::TerminatingWrite;
use tantivy::fastfield::write_alive_bitset;
use tantivy::index::{SegmentComponent, SegmentId};
use tantivy::indexer::{merge_filtered_segments, AddOperation, LogMergePolicy, MergePolicy, SegmentWriter};
use tantivy::query::{Bm25StatisticsProvider, EnableScoring};
use tantivy::schema::{Field, IndexRecordOption};
use tantivy::tokenizer::{TextAnalyzer, WhitespaceTokenizer};
use tantivy::{BitSet, Directory, DocSet, Index, IndexMeta, IndexReader, IndexSettings, ReloadPolicy, Searcher, Segment, SegmentMeta, SegmentReader, TantivyDocument, Term, TERMINATED};

use crate::collect::{term_ranks, CountFruit, CountSpec, Counts, Hit, Hits, Sort};
use crate::query::{combined, Filter, Words};
use crate::schema::{domains, format_id, parse_id, schema, short_prefixes, Fields, TERMS};
use crate::similar::{among, candidates, check_ids, kept_terms, ordered_hits, rarity_sample, similar_query, similar_text, top, Group, SimilarReply, SimilarRequest, RARITY_FIELDS, SIMILAR_FIELDS};
use crate::store::{FileStore, StoreDirectory};

/// Names the schema and the merge and write rules; an index written under
/// another format is rebuilt.
pub const FORMAT: &str = "bkmrk-search 8, tantivy 0.27.0";

/// `LogMergePolicy` puts every segment under this many documents in its
/// lowest level; its default of 10,000 would merge a library's large segment
/// with the one-document segments that single saves write.
const MIN_LAYER_DOCS: u32 = 16;

const GROUP_TAGS: usize = 20;

const MAX_KEYWORDS: usize = 50;

#[derive(Debug)]
pub enum Error {
    Incompatible(String),
    Tantivy(tantivy::TantivyError),
    Damaged(String),
    Invalid(String),
}

impl Error {
    /// Whether the error comes from index files that can't be read or don't
    /// decode, which a rebuild replaces, rather than from the request.
    pub fn is_damage(&self) -> bool {
        use tantivy::TantivyError as T;
        match self {
            Error::Damaged(_) => true,
            Error::Tantivy(error) => matches!(
                error,
                T::OpenReadError(_) | T::OpenDirectoryError(_) | T::IoError(_) | T::DataCorruption(_) | T::FieldNotFound(_) | T::SchemaError(_) | T::InternalError(_) | T::IncompatibleIndex(_) | T::DeserializeError(_)
            ),
            Error::Incompatible(_) | Error::Invalid(_) => false,
        }
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Incompatible(message) => write!(f, "incompatible index: {message}"),
            Error::Tantivy(error) => write!(f, "{error}"),
            Error::Damaged(message) | Error::Invalid(message) => write!(f, "{message}"),
        }
    }
}

impl From<tantivy::TantivyError> for Error {
    fn from(error: tantivy::TantivyError) -> Self {
        Error::Tantivy(error)
    }
}

impl From<tantivy::directory::error::OpenWriteError> for Error {
    fn from(error: tantivy::directory::error::OpenWriteError) -> Self {
        Error::Tantivy(error.into())
    }
}

impl From<tantivy::directory::error::OpenReadError> for Error {
    fn from(error: tantivy::directory::error::OpenReadError) -> Self {
        Error::Tantivy(error.into())
    }
}

impl From<std::io::Error> for Error {
    fn from(error: std::io::Error) -> Self {
        Error::Tantivy(error.into())
    }
}

pub type Result<T> = std::result::Result<T, Error>;

fn details_mark(terms: &str) -> u64 {
    if terms.is_empty() {
        return 0;
    }
    let hash = terms.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| (hash ^ byte as u64).wrapping_mul(0x0100_0000_01b3));
    hash.max(1)
}

pub struct Document<'a> {
    pub id: &'a str,
    pub created: u64,
    pub changed: u64,
    pub archived: bool,
    pub starred: bool,
    pub text_mark: u64,
    pub title: &'a str,
    pub address: &'a str,
    pub notes: &'a str,
    pub tags_text: &'a str,
    pub text: &'a str,
    pub tags: &'a [String],
    pub collections: &'a [String],
    pub site: &'a str,
    pub title_key: &'a str,
    pub details: &'a str,
    pub kind: &'a str,
    pub authors: &'a [String],
    pub price: Option<f64>,
    pub rating: Option<f64>,
}

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CommitInfo {
    pub segment_ms: f64,
    pub deletes_ms: f64,
    pub merge_ms: f64,
    pub merges: usize,
    pub gc_ms: f64,
    pub reload_ms: f64,
    pub segments: usize,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MergeInfo {
    pub segments: usize,
    pub docs: u32,
    pub bytes: u64,
    pub ms: f64,
    pub compaction: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SegmentStats {
    pub id: String,
    pub max_doc: u32,
    pub deleted: u32,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub docs: u64,
    pub segments: Vec<SegmentStats>,
    pub opstamp: u64,
    pub pending_bytes: usize,
    pub cached_bytes: usize,
    pub compact_pending: usize,
    pub deferred_merges: usize,
}

struct LiveCounts {
    deleted: u32,
    docs: u64,
    tokens: Vec<u64>,
}

/// BM25 statistics over live documents only. tantivy's own count deleted
/// documents until a merge removes them, and its merges estimate field
/// lengths, so a merge alone would change scores. These sums use field norms,
/// which merges copy, so they depend only on which documents are live.
struct LiveStatistics<'a> {
    searcher: &'a Searcher,
    docs: u64,
    tokens: HashMap<Field, u64>,
}

impl Bm25StatisticsProvider for LiveStatistics<'_> {
    fn total_num_tokens(&self, field: Field) -> tantivy::Result<u64> {
        match self.tokens.get(&field) {
            Some(tokens) => Ok(*tokens),
            None => self.searcher.total_num_tokens(field),
        }
    }

    fn total_num_docs(&self) -> tantivy::Result<u64> {
        Ok(self.docs)
    }

    fn doc_freq(&self, term: &Term) -> tantivy::Result<u64> {
        let mut total = 0;
        for reader in self.searcher.segment_readers() {
            let inverted = reader.inverted_index(term.field())?;
            total += match reader.alive_bitset() {
                None => u64::from(inverted.doc_freq(term)?),
                Some(alive) => inverted.read_postings(term, IndexRecordOption::Basic)?.map_or(0, |postings| u64::from(postings.doc_freq_given_deletes(alive))),
            };
        }
        Ok(total)
    }
}

/// The ordering of the last search, kept while the index doesn't change so
/// later pages of the same search don't collect again. `sorted` hits at the
/// front are in final order; every hit after them orders after them.
struct Ordered {
    key: String,
    generation: u64,
    sort: Sort,
    hits: Vec<Hit>,
    sorted: usize,
}

pub struct Engine<S: FileStore> {
    index: Index,
    reader: IndexReader,
    directory: StoreDirectory<S>,
    fields: Fields,
    /// The writer of the next segment, and its memory use when it held no document.
    writer: Option<(SegmentWriter, Segment, usize)>,
    pending_ids: HashSet<String>,
    deletes: Vec<String>,
    opstamp: u64,
    policy: LogMergePolicy,
    budget: usize,
    inline_merge_bytes: u64,
    step_merge_bytes: u64,
    /// Skips the lookup and deletion of replaced documents, for a build that
    /// adds only bookmarks the index doesn't hold.
    fresh: bool,
    compact: HashSet<SegmentId>,
    generation: u64,
    ordered: Option<Ordered>,
    ranks: HashMap<&'static str, (Vec<SegmentId>, Arc<Vec<Vec<u32>>>)>,
    live: HashMap<SegmentId, LiveCounts>,
    now: fn() -> f64,
}

fn live_counts(reader: &SegmentReader, fields: &[Field]) -> Result<LiveCounts> {
    let mut tokens = Vec::with_capacity(fields.len());
    for field in fields {
        let norms = reader.get_fieldnorms_reader(*field)?;
        let sum = match reader.alive_bitset() {
            Some(alive) => alive.iter_alive().map(|doc| u64::from(norms.fieldnorm(doc))).sum(),
            None => (0..reader.max_doc()).map(|doc| u64::from(norms.fieldnorm(doc))).sum(),
        };
        tokens.push(sum);
    }
    Ok(LiveCounts { deleted: reader.num_deleted_docs(), docs: u64::from(reader.num_docs()), tokens })
}

fn tokenizers(index: &Index) {
    index.tokenizers().register(TERMS, TextAnalyzer::from(WhitespaceTokenizer::default()));
}

impl<S: FileStore> Engine<S> {
    pub fn open(store: Arc<S>, now: fn() -> f64) -> Result<Engine<S>> {
        let directory = StoreDirectory::new(store);
        let expected = schema();
        let index = if Index::exists(&directory)? {
            let index = Index::open(directory.clone())?;
            if serde_json::to_string(&index.schema()).ok() != serde_json::to_string(&expected).ok() {
                return Err(Error::Incompatible("the schema differs".into()));
            }
            index
        } else {
            let settings = IndexSettings { docstore_compress_dedicated_thread: false, ..IndexSettings::default() };
            Index::create(directory.clone(), expected, settings)?
        };
        let mut index = index;
        index.settings_mut().docstore_compress_dedicated_thread = false;
        tokenizers(&index);
        let reader = index.reader_builder().reload_policy(ReloadPolicy::Manual).try_into()?;
        let fields = Fields::of(&index.schema())?;
        let opstamp = index.load_metas()?.opstamp;
        let mut policy = LogMergePolicy::default();
        policy.set_min_layer_size(MIN_LAYER_DOCS);
        policy.set_del_docs_ratio_before_merge(0.2);
        Ok(Engine {
            index,
            reader,
            directory,
            fields,
            writer: None,
            pending_ids: HashSet::new(),
            deletes: Vec::new(),
            opstamp,
            policy,
            budget: 4 << 20,
            inline_merge_bytes: 512 << 10,
            step_merge_bytes: 2 << 20,
            fresh: false,
            compact: HashSet::new(),
            generation: 0,
            ordered: None,
            ranks: HashMap::new(),
            live: HashMap::new(),
            now,
        })
    }

    /// Sets the memory budget of the next new segment. tantivy sizes the
    /// segment's term hash table from it, so a one-document segment takes a
    /// small budget and a build a larger one.
    pub fn set_budget(&mut self, bytes: usize) {
        self.budget = bytes;
    }

    /// Sets the most bytes of segment files a merge reads inside a commit and
    /// in a step. A merge's time grows with the bytes it reads, so the step
    /// limit bounds how long a step holds the requests that arrive during it.
    /// Segments larger than the step limit merge only to compact.
    pub fn set_merge_limits(&mut self, inline_bytes: u64, step_bytes: u64) {
        self.inline_merge_bytes = inline_bytes;
        self.step_merge_bytes = step_bytes;
    }

    pub fn set_fresh(&mut self, fresh: bool) {
        self.fresh = fresh;
    }

    pub fn compact_pending(&self) -> Vec<String> {
        let living: HashSet<SegmentId> = self.index.searchable_segment_ids().unwrap_or_default().into_iter().collect();
        self.compact.iter().filter(|id| living.contains(id)).map(|id| id.uuid_string()).collect()
    }

    pub fn set_compact_pending(&mut self, ids: &[String]) {
        let living = self.index.searchable_segment_ids().unwrap_or_default();
        self.compact = living.into_iter().filter(|id| ids.contains(&id.uuid_string())).collect();
    }

    /// Adds a document, replacing any document with the same id at the next commit.
    pub fn upsert(&mut self, doc: &Document) -> Result<()> {
        let (id_high, id_low) = parse_id(doc.id).ok_or_else(|| Error::Invalid(format!("not an id: {}", doc.id)))?;
        if self.pending_ids.contains(doc.id) {
            self.commit_inner()?;
        }
        let details_mark = details_mark(doc.details);
        if !self.fresh {
            self.note_replaced(doc.id, doc.text_mark, details_mark)?;
        }
        if self.writer.is_none() {
            let segment = self.index.new_segment();
            let writer = SegmentWriter::for_segment(self.budget, segment.clone())?;
            let empty = writer.mem_usage();
            self.writer = Some((writer, segment, empty));
        }
        let f = &self.fields;
        let mut document = TantivyDocument::default();
        document.add_text(f.id, doc.id);
        document.add_u64(f.id_high, id_high);
        document.add_u64(f.id_low, id_low);
        document.add_u64(f.created, doc.created);
        document.add_u64(f.changed, doc.changed);
        document.add_u64(f.archived, doc.archived as u64);
        document.add_u64(f.starred, doc.starred as u64);
        document.add_u64(f.has_text, (doc.text_mark != 0) as u64);
        document.add_u64(f.has_notes, !doc.notes.is_empty() as u64);
        document.add_u64(f.has_tags, !doc.tags.is_empty() as u64);
        document.add_u64(f.text_mark, doc.text_mark);
        document.add_u64(f.details_mark, details_mark);
        for tag in doc.tags {
            document.add_text(f.tag, tag);
        }
        for collection in doc.collections {
            document.add_text(f.collection, collection);
        }
        if !doc.title_key.is_empty() {
            document.add_text(f.title_key, doc.title_key);
        }
        document.add_u64(f.has_details, !doc.kind.is_empty() as u64);
        if !doc.kind.is_empty() {
            document.add_text(f.kind, doc.kind);
        }
        for author in doc.authors {
            document.add_text(f.author, author);
        }
        if let Some(price) = doc.price.filter(|value| value.is_finite()) {
            document.add_f64(f.price, price);
        }
        if let Some(rating) = doc.rating.filter(|value| value.is_finite()) {
            document.add_f64(f.rating, rating);
        }
        if !doc.site.is_empty() {
            document.add_text(f.site, doc.site);
            for domain in domains(doc.site) {
                document.add_text(f.domain, domain);
            }
        }
        for (text, value) in f.text.iter().zip([doc.title, doc.address, doc.notes, doc.tags_text, doc.text, doc.details]) {
            document.add_text(text.field, value);
            document.add_text(text.prefixes, short_prefixes(value));
        }
        self.opstamp += 1;
        let (writer, _, _) = self.writer.as_mut().unwrap();
        writer.add_document(AddOperation { opstamp: self.opstamp, document })?;
        if !self.fresh {
            self.deletes.push(doc.id.to_string());
        }
        self.pending_ids.insert(doc.id.to_string());
        Ok(())
    }

    pub fn remove(&mut self, id: &str) -> Result<()> {
        if self.pending_ids.contains(id) {
            self.commit_inner()?;
        }
        self.note_replaced(id, 0, 0)?;
        self.deletes.push(id.to_string());
        Ok(())
    }

    /// Marks for compaction the segment of the live document with `id` when
    /// its page text differs from `text_mark` or the terms of its details
    /// from `details_mark`, so the replaced terms leave the index's files at
    /// the next merge of that segment.
    fn note_replaced(&mut self, id: &str, text_mark: u64, details_mark: u64) -> Result<()> {
        let searcher = self.reader.searcher();
        let term = Term::from_field_text(self.fields.id, id);
        for reader in searcher.segment_readers() {
            let inverted = reader.inverted_index(self.fields.id)?;
            let Some(mut postings) = inverted.read_postings(&term, IndexRecordOption::Basic)? else { continue };
            let texts = reader.fast_fields().u64("text_mark")?;
            let details = reader.fast_fields().u64("details_mark")?;
            let mut doc = postings.doc();
            while doc != TERMINATED {
                if reader.alive_bitset().is_none_or(|alive| alive.is_alive(doc)) {
                    let text = texts.first(doc).unwrap_or(0);
                    let terms = details.first(doc).unwrap_or(0);
                    if (text != 0 && text != text_mark) || (terms != 0 && terms != details_mark) {
                        self.compact.insert(reader.segment_id());
                    }
                }
                doc = postings.advance();
            }
        }
        Ok(())
    }

    /// Bytes the uncommitted segment's writer took beyond its use when empty,
    /// about 10 MB of buffers that tantivy allocates for any document.
    pub fn pending_bytes(&self) -> usize {
        self.writer.as_ref().map_or(0, |(writer, _, empty)| writer.mem_usage().saturating_sub(*empty))
    }

    pub fn commit(&mut self) -> Result<CommitInfo> {
        self.commit_inner()
    }

    fn commit_inner(&mut self) -> Result<CommitInfo> {
        let now = self.now;
        let mut info = CommitInfo::default();
        let started = now();
        let mut metas = self.index.load_metas()?;
        let new_segment = match self.writer.take() {
            Some((writer, segment, _)) => {
                let max_doc = writer.max_doc();
                writer.finalize()?;
                Some(segment.with_max_doc(max_doc).meta().clone())
            }
            None => None,
        };
        info.segment_ms = now() - started;

        let t = now();
        if !self.deletes.is_empty() {
            self.apply_deletes(&mut metas)?;
        }
        self.deletes.clear();
        self.pending_ids.clear();
        info.deletes_ms = now() - t;

        if let Some(segment) = new_segment {
            metas.segments.push(segment);
        }
        metas.segments.retain(|segment| segment.num_deleted_docs() < segment.max_doc());
        self.save_metas(&mut metas)?;

        let t = now();
        loop {
            let metas = self.index.load_metas()?;
            let Some((ids, _)) = self.next_merge(&metas, true) else { break };
            self.merge(metas, &ids)?;
            info.merges += 1;
        }
        info.merge_ms = now() - t;

        let t = now();
        self.garbage_collect()?;
        info.gc_ms = now() - t;
        let t = now();
        self.reload()?;
        info.reload_ms = now() - t;
        info.segments = self.index.load_metas()?.segments.len();
        Ok(info)
    }

    fn apply_deletes(&mut self, metas: &mut IndexMeta) -> Result<()> {
        let searcher = self.reader.searcher();
        let terms: Vec<Term> = self.deletes.iter().map(|id| Term::from_field_text(self.fields.id, id)).collect();
        for reader in searcher.segment_readers() {
            let inverted = reader.inverted_index(self.fields.id)?;
            let mut deleted: Vec<u32> = Vec::new();
            for term in &terms {
                if let Some(mut postings) = inverted.read_postings(term, IndexRecordOption::Basic)? {
                    let mut doc = postings.doc();
                    while doc != TERMINATED {
                        if reader.alive_bitset().is_none_or(|alive| alive.is_alive(doc)) {
                            deleted.push(doc);
                        }
                        doc = postings.advance();
                    }
                }
            }
            if deleted.is_empty() {
                continue;
            }
            let segment_id = reader.segment_id();
            let Some(position) = metas.segments.iter().position(|meta| meta.id() == segment_id) else {
                return Err(Error::Damaged("a searched segment isn't in meta.json".into()));
            };
            let max_doc = reader.max_doc();
            let mut alive = BitSet::with_max_value_and_full(max_doc);
            if let Some(existing) = reader.alive_bitset() {
                for doc in 0..max_doc {
                    if existing.is_deleted(doc) {
                        alive.remove(doc);
                    }
                }
            }
            for doc in &deleted {
                alive.remove(*doc);
            }
            let num_deleted = max_doc - alive.len() as u32;
            let meta = metas.segments[position].clone().with_delete_meta(num_deleted, self.opstamp);
            let mut write = self.index.segment(meta.clone()).open_write(SegmentComponent::Delete)?;
            write_alive_bitset(&alive, &mut write)?;
            write.terminate()?;
            metas.segments[position] = meta;
        }
        Ok(())
    }

    fn segment_bytes(&self, meta: &SegmentMeta) -> u64 {
        let store = &self.directory.store;
        let mut components = vec![SegmentComponent::Postings, SegmentComponent::Terms, SegmentComponent::FastFields, SegmentComponent::FieldNorms, SegmentComponent::Store];
        if meta.has_deletes() {
            components.push(SegmentComponent::Delete);
        }
        components.into_iter().filter_map(|component| store.find(&meta.relative_path(component).to_string_lossy())).map(|id| store.size(id)).sum()
    }

    /// The next merge and whether it compacts: the smallest segment to compact,
    /// else the smallest merge policy candidate, trimmed to fit the limit. A step,
    /// unlike a commit (`inline`), compacts a segment of any size.
    fn next_merge(&self, metas: &IndexMeta, inline: bool) -> Option<(Vec<SegmentId>, bool)> {
        let limit = if inline { self.inline_merge_bytes } else { self.step_merge_bytes };
        let bytes: HashMap<SegmentId, u64> = metas.segments.iter().map(|meta| (meta.id(), self.segment_bytes(meta))).collect();
        let size = |meta: &SegmentMeta| bytes.get(&meta.id()).copied().unwrap_or(0);
        if let Some(meta) = metas.segments.iter().filter(|meta| self.compact.contains(&meta.id())).min_by_key(|meta| size(meta)) {
            if !inline || size(meta) <= limit {
                return Some((vec![meta.id()], true));
            }
        }
        let eligible: Vec<SegmentMeta> = metas.segments.iter().filter(|meta| size(meta) <= self.step_merge_bytes).cloned().collect();
        let mut candidates: Vec<Vec<&SegmentMeta>> = self
            .policy
            .compute_merge_candidates(&eligible)
            .into_iter()
            .map(|candidate| {
                let mut members: Vec<&SegmentMeta> = eligible.iter().filter(|meta| candidate.0.contains(&meta.id())).collect();
                members.sort_by_key(|meta| size(meta));
                let mut total = 0;
                members.retain(|meta| {
                    total += size(meta);
                    total <= limit
                });
                members
            })
            .filter(|members| members.len() >= 2 || members.first().is_some_and(|meta| meta.has_deletes()))
            .collect();
        candidates.sort_by_key(|members| members.iter().map(|meta| size(meta)).sum::<u64>());
        candidates.first().map(|members| (members.iter().map(|meta| meta.id()).collect(), false))
    }

    pub fn merge_step(&mut self) -> Result<Option<MergeInfo>> {
        let started = (self.now)();
        let metas = self.index.load_metas()?;
        let Some((ids, compaction)) = self.next_merge(&metas, false) else { return Ok(None) };
        let chosen = metas.segments.iter().filter(|meta| ids.contains(&meta.id()));
        let docs = chosen.clone().map(|meta| meta.max_doc()).sum();
        let bytes = chosen.map(|meta| self.segment_bytes(meta)).sum();
        self.merge(metas, &ids)?;
        self.garbage_collect()?;
        self.reload()?;
        Ok(Some(MergeInfo { segments: ids.len(), docs, bytes, ms: (self.now)() - started, compaction }))
    }

    pub fn merges_left(&self) -> usize {
        let Ok(metas) = self.index.load_metas() else { return 0 };
        let compact = metas.segments.iter().filter(|meta| self.compact.contains(&meta.id())).count();
        if compact > 0 {
            return compact;
        }
        self.next_merge(&metas, false).is_some() as usize
    }

    pub fn merge_all(&mut self) -> Result<f64> {
        let started = (self.now)();
        let metas = self.index.load_metas()?;
        if metas.segments.len() > 1 || metas.segments.iter().any(|segment| segment.has_deletes()) {
            let ids: Vec<_> = metas.segments.iter().map(|segment| segment.id()).collect();
            self.merge(metas, &ids)?;
        }
        self.garbage_collect()?;
        self.reload()?;
        Ok((self.now)() - started)
    }

    fn reload(&mut self) -> Result<()> {
        self.reader.reload()?;
        self.generation += 1;
        self.ordered = None;
        Ok(())
    }

    /// Counts that change whenever the documents or the segments do: each
    /// commit, merge, and compaction reloads the reader.
    pub fn generation(&self) -> u64 {
        self.generation
    }

    fn statistics<'a>(&mut self, searcher: &'a Searcher) -> Result<LiveStatistics<'a>> {
        let fields: Vec<Field> = self.fields.text.iter().map(|text| text.field).collect();
        let readers = searcher.segment_readers();
        self.live.retain(|id, _| readers.iter().any(|reader| reader.segment_id() == *id));
        let mut docs = 0;
        let mut tokens = vec![0u64; fields.len()];
        for reader in readers {
            let deleted = reader.num_deleted_docs();
            let fresh = self.live.get(&reader.segment_id()).is_some_and(|counts| counts.deleted == deleted);
            if !fresh {
                self.live.insert(reader.segment_id(), live_counts(reader, &fields)?);
            }
            let counts = &self.live[&reader.segment_id()];
            docs += counts.docs;
            for (total, add) in tokens.iter_mut().zip(&counts.tokens) {
                *total += add;
            }
        }
        Ok(LiveStatistics { searcher, docs, tokens: fields.into_iter().zip(tokens).collect() })
    }

    fn save_metas(&mut self, metas: &mut IndexMeta) -> Result<()> {
        self.opstamp += 1;
        metas.opstamp = self.opstamp;
        let mut json = serde_json::to_vec_pretty(metas).map_err(|error| Error::Invalid(error.to_string()))?;
        json.push(b'\n');
        self.directory.atomic_write(Path::new("meta.json"), &json)?;
        Ok(())
    }

    fn merge(&mut self, metas: IndexMeta, ids: &[SegmentId]) -> Result<()> {
        let chosen: Vec<SegmentMeta> = metas.segments.iter().filter(|meta| ids.contains(&meta.id())).cloned().collect();
        if chosen.is_empty() {
            return Ok(());
        }
        let segments: Vec<_> = chosen.iter().map(|meta| self.index.segment(meta.clone())).collect();
        let output = self.directory.with_private_atomic();
        let merged = merge_filtered_segments(&segments, self.index.settings().clone(), vec![None; segments.len()], output)?;
        let merged_meta = merged.searchable_segment_metas()?.into_iter().next().ok_or_else(|| Error::Damaged("the merge wrote no segment".into()))?;
        let meta = self.index.new_segment_meta(merged_meta.id(), merged_meta.max_doc());
        let mut next = metas.clone();
        next.segments.retain(|segment| !ids.contains(&segment.id()));
        if meta.max_doc() > 0 {
            next.segments.push(meta);
        }
        for id in ids {
            self.compact.remove(id);
        }
        self.save_metas(&mut next)
    }

    fn garbage_collect(&self) -> Result<()> {
        let metas = self.index.load_metas()?;
        let living: HashSet<String> = metas.list_segment_files().into_iter().map(|path| path.to_string_lossy().into_owned()).collect();
        for name in self.directory.store.names() {
            if !living.contains(&name) {
                self.directory.remove(&name);
            }
        }
        Ok(())
    }

    pub fn fields(&self) -> &Fields {
        &self.fields
    }

    fn ranks(&mut self, searcher: &Searcher, column: &'static str) -> Result<Arc<Vec<Vec<u32>>>> {
        let segments: Vec<SegmentId> = searcher.segment_readers().iter().map(|reader| reader.segment_id()).collect();
        if let Some((held, ranks)) = self.ranks.get(column) {
            if *held == segments {
                return Ok(ranks.clone());
            }
        }
        let ranks = Arc::new(term_ranks(searcher.segment_readers(), column)?);
        self.ranks.insert(column, (segments, ranks.clone()));
        Ok(ranks)
    }

    fn ordered(&mut self, words: &Words, filter: &Filter, sort: Sort, needed: usize) -> Result<&Ordered> {
        let key = serde_json::to_string(&(words, filter, sort)).map_err(|error| Error::Invalid(error.to_string()))?;
        let fresh = self.ordered.as_ref().is_some_and(|ordered| ordered.key == key && ordered.generation == self.generation);
        if !fresh {
            let (query, scoring) = combined(words, filter, &self.fields);
            let scoring = scoring && sort == Sort::Best;
            let searcher = self.reader.searcher();
            let ranks = match sort.column() {
                Some(column) => Some(self.ranks(&searcher, column)?),
                None => None,
            };
            let collector = Hits { scoring, sort, ranks };
            let hits = if scoring {
                let statistics = self.statistics(&searcher)?;
                searcher.search_with_statistics_provider(&*query, &collector, &statistics)?
            } else {
                searcher.search(&*query, &collector)?
            };
            self.ordered = Some(Ordered { key, generation: self.generation, sort, hits, sorted: 0 });
        }
        let ordered = self.ordered.as_mut().unwrap();
        let needed = needed.min(ordered.hits.len());
        if ordered.sorted < needed {
            let sort = ordered.sort;
            let rest = &mut ordered.hits[ordered.sorted..];
            let count = needed - ordered.sorted;
            if count < rest.len() {
                rest.select_nth_unstable_by(count - 1, |a, b| a.order(b, sort));
            }
            rest[..count].sort_unstable_by(|a, b| a.order(b, sort));
            ordered.sorted = needed;
        }
        Ok(ordered)
    }

    pub fn search(&mut self, words: &Words, filter: &Filter, sort: Sort, offset: usize, limit: usize) -> Result<(Vec<String>, usize)> {
        let ordered = self.ordered(words, filter, sort, offset.saturating_add(limit))?;
        let end = offset.saturating_add(limit).min(ordered.hits.len());
        let start = offset.min(end);
        let ids = ordered.hits[start..end].iter().map(|hit| format_id(hit.id_high, hit.id_low)).collect();
        Ok((ids, ordered.hits.len()))
    }

    #[cfg(test)]
    pub fn scored(&mut self, words: &Words, filter: &Filter) -> Result<Vec<(String, f32)>> {
        let ordered = self.ordered(words, filter, Sort::Best, usize::MAX)?;
        Ok(ordered.hits.iter().map(|hit| (format_id(hit.id_high, hit.id_low), hit.score)).collect())
    }

    pub fn rank(&mut self, words: &Words, filter: &Filter, sort: Sort, id: &str) -> Result<Option<usize>> {
        let (high, low) = parse_id(id).ok_or_else(|| Error::Invalid(format!("not an id: {id}")))?;
        let ordered = self.ordered(words, filter, sort, 0)?;
        let probe = Hit { score: 0.0, key: 0, created: 0, id_high: high, id_low: low };
        let Some(target) = ordered.hits.iter().find(|hit| hit.same_id(&probe)) else { return Ok(None) };
        Ok(Some(ordered.hits.iter().filter(|hit| hit.order(target, sort).is_lt()).count()))
    }

    pub fn count(&self, words: &Words, filter: &Filter) -> Result<usize> {
        let (query, _) = combined(words, filter, &self.fields);
        Ok(self.reader.searcher().search(&*query, &Count)?)
    }

    pub fn counts(&self, words: &Words, filter: &Filter, spec: CountSpec) -> Result<CountFruit> {
        let (query, _) = combined(words, filter, &self.fields);
        Ok(self.reader.searcher().search(&*query, &Counts { spec: Arc::new(spec) })?)
    }

    pub fn docs(&self) -> u64 {
        self.reader.searcher().num_docs()
    }

    /// The bookmarks most like one bookmark among the candidates
    /// (`request.filter` without `request.exclude`), and the tags of the
    /// candidates on its site, of its details type, and among its keywords. The
    /// query keeps the `keep` terms with the highest weight times rarity.
    pub fn similar(&mut self, request: &SimilarRequest) -> Result<SimilarReply> {
        check_ids(request).map_err(Error::Invalid)?;
        let searcher = self.reader.searcher();
        let fields = self.fields.clone();
        let candidates = candidates(&request.filter, &request.exclude);
        let count = |filter: Filter| -> Result<u64> { Ok(searcher.search(&*filter.query(&fields), &Count)? as u64) };
        let with = |extra: Filter| Filter::And { filters: vec![candidates.clone(), extra] };
        let docs = count(candidates.clone())?;
        let tagged = count(with(Filter::HasTags))?;
        let statistics = self.statistics(&searcher)?;
        let rarity_fields: Vec<Field> = similar_text(&fields).iter().zip(SIMILAR_FIELDS).filter(|(_, name)| RARITY_FIELDS.contains(name)).map(|(text, _)| text.field).collect();
        // Rarity reads a sample of the term dictionaries, deletes included: a term's weight only picks the query's terms.
        let (sample, scale) = rarity_sample(&searcher);
        // The terms come from the excluded bookmarks, so a field's count leaves out each one in the sample that holds the term there: a term only the bookmark holds tells nothing.
        let excluded: Vec<(u32, u32)> = if request.exclude.is_empty() {
            Vec::new()
        } else {
            let weight = Filter::Ids { ids: request.exclude.clone() }.query(&fields).weight(EnableScoring::disabled_from_searcher(&searcher))?;
            let mut found = Vec::new();
            for ord in &sample {
                let reader = searcher.segment_reader(*ord);
                let mut scorer = weight.scorer(reader, 1.0)?;
                let mut doc = scorer.doc();
                while doc != TERMINATED {
                    if reader.alive_bitset().is_none_or(|alive| alive.is_alive(doc)) {
                        found.push((*ord, doc));
                    }
                    doc = scorer.advance();
                }
            }
            found
        };
        let kept = kept_terms(&request.terms, request.keep, statistics.total_num_docs()?, |term| {
            let mut most = 0u64;
            for field in &rarity_fields {
                let term = Term::from_field_text(*field, term);
                let mut freq = 0u64;
                for ord in &sample {
                    freq += u64::from(searcher.segment_reader(*ord).inverted_index(*field)?.doc_freq(&term)?);
                }
                for (ord, doc) in &excluded {
                    let held = match searcher.segment_reader(*ord).inverted_index(*field)?.read_postings(&term, IndexRecordOption::Basic)? {
                        // Postings start at their first document, and `seek` only moves forward.
                        Some(mut postings) => postings.doc() == *doc || (postings.doc() < *doc && postings.seek(*doc) == *doc),
                        None => false,
                    };
                    freq = freq.saturating_sub(u64::from(held));
                }
                most = most.max(freq);
            }
            Ok(most as f64 * scale)
        })?;
        let hits = if kept.is_empty() || request.hits == 0 {
            Vec::new()
        } else {
            let query = among(similar_query(&kept, &fields), &candidates, &fields);
            let found = searcher.search_with_statistics_provider(&*query, &top(request.hits), &statistics)?;
            ordered_hits(&searcher, found, |address| {
                let reader = searcher.segment_reader(address.segment_ord);
                let high = reader.fast_fields().u64("id_high")?.first(address.doc_id).unwrap_or(0);
                let low = reader.fast_fields().u64("id_low")?.first(address.doc_id).unwrap_or(0);
                Ok(format_id(high, low))
            })?
        };
        let group = |extra: Option<Filter>| -> Result<Group> {
            let Some(extra) = extra else { return Ok(Group::default()) };
            let filter = with(extra);
            let fruit = searcher.search(&*filter.query(&fields), &Counts { spec: Arc::new(CountSpec { fields: vec!["tag".into()], months: Vec::new(), tree: None }) })?;
            let mut tags: Vec<(String, u64)> = fruit.terms.into_iter().next().unwrap_or_default().into_iter().collect();
            tags.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
            tags.truncate(GROUP_TAGS);
            let tagged = count(Filter::And { filters: vec![filter, Filter::HasTags] })?;
            Ok(Group { docs: fruit.total, tagged, tags })
        };
        let site = group(request.site.as_ref().filter(|site| !site.is_empty()).map(|site| Filter::Site { site: site.clone() }))?;
        let kind = group(request.kind.as_ref().filter(|kind| !kind.is_empty()).map(|kind| Filter::Kind { kind: kind.clone() }))?;
        let mut keywords = Vec::new();
        let mut asked = HashSet::new();
        for keyword in request.keywords.iter().take(MAX_KEYWORDS) {
            if keyword.is_empty() || !asked.insert(keyword.as_str()) {
                continue;
            }
            let found = count(with(Filter::Tag { tag: keyword.clone() }))?;
            if found > 0 {
                keywords.push((keyword.clone(), found));
            }
        }
        Ok(SimilarReply { docs, tagged, terms: kept.into_iter().map(|(term, _)| term).collect(), hits, site, kind, keywords })
    }

    pub fn stats(&self) -> Result<Stats> {
        let metas = self.index.load_metas()?;
        Ok(Stats {
            docs: self.docs(),
            segments: metas.segments.iter().map(|segment| SegmentStats { id: segment.id().uuid_string(), max_doc: segment.max_doc(), deleted: segment.num_deleted_docs() }).collect(),
            opstamp: metas.opstamp,
            pending_bytes: self.pending_bytes(),
            cached_bytes: self.directory.cached_bytes(),
            compact_pending: self.compact_pending().len(),
            deferred_merges: self.merges_left(),
        })
    }

    pub fn validate(&self) -> Result<Vec<String>> {
        let metas = self.index.load_metas()?;
        let mut failed = Vec::new();
        for segment in &metas.segments {
            let mut components = vec![SegmentComponent::Postings, SegmentComponent::Terms, SegmentComponent::FastFields, SegmentComponent::FieldNorms, SegmentComponent::Store];
            if segment.has_deletes() {
                components.push(SegmentComponent::Delete);
            }
            for component in components {
                let path = segment.relative_path(component);
                if !self.index.directory().validate_checksum(&path).unwrap_or(false) {
                    failed.push(path.to_string_lossy().into_owned());
                }
            }
        }
        Ok(failed)
    }

    /// Whether any segment's term dictionary of a text field holds `term`,
    /// counting the terms of deleted documents that no merge has removed yet.
    pub fn in_dictionary(&self, term: &str) -> Result<bool> {
        let searcher = self.reader.searcher();
        for reader in searcher.segment_readers() {
            for text in &self.fields.text {
                if reader.inverted_index(text.field)?.terms().get(term.as_bytes())?.is_some() {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }
}
