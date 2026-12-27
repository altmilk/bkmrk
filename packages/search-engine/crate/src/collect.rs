use std::cmp::Ordering;
use std::collections::HashMap;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tantivy::collector::{Collector, SegmentCollector};
use tantivy::columnar::{Column, StrColumn};
use tantivy::{DocId, Score, SegmentOrdinal, SegmentReader};

/// The orders a search lists its matches in. Every order ends with the id,
/// so no two matches tie and pages never overlap.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Sort {
    /// Best score first, then newest saved, then the greater id; without
    /// words to score, the same as `Newest`.
    #[default]
    Best,
    Newest,
    Oldest,
    Changed,
    /// The `title_key` column's bytes ascending, a bookmark without one last, then as `Newest`.
    Title,
    /// The `site` column's bytes ascending, a bookmark without one last, then as `Newest`.
    Site,
}

impl Sort {
    pub fn column(self) -> Option<&'static str> {
        match self {
            Sort::Title => Some("title_key"),
            Sort::Site => Some("site"),
            _ => None,
        }
    }
}

/// A match and the keys it sorts by. `key` holds the change time for
/// `Sort::Changed` and the rank of the term for `Sort::Title` and
/// `Sort::Site`, `u32::MAX` without one.
#[derive(Clone, Copy, Debug)]
pub struct Hit {
    pub score: Score,
    pub key: u64,
    pub created: u64,
    pub id_high: u64,
    pub id_low: u64,
}

impl Hit {
    pub fn order(&self, other: &Hit, sort: Sort) -> Ordering {
        let newest = || other.created.cmp(&self.created).then(other.id_high.cmp(&self.id_high)).then(other.id_low.cmp(&self.id_low));
        match sort {
            Sort::Best => other.score.total_cmp(&self.score).then_with(newest),
            Sort::Newest => newest(),
            Sort::Oldest => newest().reverse(),
            Sort::Changed => other.key.cmp(&self.key).then_with(newest),
            Sort::Title | Sort::Site => self.key.cmp(&other.key).then_with(newest),
        }
    }

    pub fn same_id(&self, other: &Hit) -> bool {
        self.id_high == other.id_high && self.id_low == other.id_low
    }
}

fn u64_column(segment: &SegmentReader, name: &str) -> tantivy::Result<Column<u64>> {
    segment.fast_fields().u64(name)
}

pub fn str_column(segment: &SegmentReader, name: &str) -> tantivy::Result<StrColumn> {
    segment.fast_fields().str(name)?.ok_or_else(|| tantivy::TantivyError::SchemaError(format!("no fast column {name}")))
}

/// Calls `each` with every term of `column` and its ordinal, in order.
/// Streaming the dictionary reads each block once; looking up each ordinal
/// decodes a block per term.
fn each_term(column: &StrColumn, mut each: impl FnMut(u64, &str)) -> std::io::Result<()> {
    let mut stream = column.dictionary().stream()?;
    while stream.advance() {
        if let Ok(term) = std::str::from_utf8(stream.key()) {
            each(stream.term_ord(), term);
        }
    }
    Ok(())
}

/// For each segment of `readers`, in their order, the rank of each term of
/// the text fast column `name` among the terms of every segment in byte
/// order; equal terms share a rank.
pub fn term_ranks(readers: &[SegmentReader], name: &str) -> tantivy::Result<Vec<Vec<u32>>> {
    let mut bytes: Vec<u8> = Vec::new();
    // Each term's start and length in `bytes`, its segment, and its ordinal there.
    let mut terms: Vec<(usize, usize, usize, usize)> = Vec::new();
    let mut ranks = Vec::with_capacity(readers.len());
    for (segment, reader) in readers.iter().enumerate() {
        let column = str_column(reader, name)?;
        ranks.push(vec![u32::MAX; column.num_terms()]);
        let mut stream = column.dictionary().stream()?;
        while stream.advance() {
            let key = stream.key();
            terms.push((bytes.len(), key.len(), segment, stream.term_ord() as usize));
            bytes.extend_from_slice(key);
        }
    }
    let key = |term: &(usize, usize, usize, usize)| &bytes[term.0..term.0 + term.1];
    terms.sort_unstable_by(|a, b| key(a).cmp(key(b)));
    let mut rank = 0u32;
    for (i, term) in terms.iter().enumerate() {
        if i > 0 && key(&terms[i - 1]) != key(term) {
            rank += 1;
        }
        ranks[term.2][term.3] = rank;
    }
    Ok(ranks)
}

/// Collects every match with its sort keys. `ranks` holds `term_ranks` of
/// the column `sort` ranks, for the searcher's segments in order.
pub struct Hits {
    pub scoring: bool,
    pub sort: Sort,
    pub ranks: Option<Arc<Vec<Vec<u32>>>>,
}

enum KeySource {
    None,
    Changed(Column<u64>),
    Ranked(StrColumn, Arc<Vec<Vec<u32>>>, usize),
}

pub struct SegmentHits {
    scoring: bool,
    key: KeySource,
    created: Column<u64>,
    id_high: Column<u64>,
    id_low: Column<u64>,
    hits: Vec<Hit>,
}

impl Collector for Hits {
    type Fruit = Vec<Hit>;
    type Child = SegmentHits;

    fn for_segment(&self, ordinal: SegmentOrdinal, segment: &SegmentReader) -> tantivy::Result<SegmentHits> {
        let key = match (self.sort, self.sort.column(), &self.ranks) {
            (Sort::Changed, _, _) => KeySource::Changed(u64_column(segment, "changed")?),
            (_, Some(column), Some(ranks)) => KeySource::Ranked(str_column(segment, column)?, ranks.clone(), ordinal as usize),
            _ => KeySource::None,
        };
        Ok(SegmentHits {
            scoring: self.scoring,
            key,
            created: u64_column(segment, "created")?,
            id_high: u64_column(segment, "id_high")?,
            id_low: u64_column(segment, "id_low")?,
            hits: Vec::new(),
        })
    }

    fn requires_scoring(&self) -> bool {
        self.scoring
    }

    fn merge_fruits(&self, fruits: Vec<Vec<Hit>>) -> tantivy::Result<Vec<Hit>> {
        Ok(fruits.concat())
    }
}

impl SegmentCollector for SegmentHits {
    type Fruit = Vec<Hit>;

    fn collect(&mut self, doc: DocId, score: Score) {
        let key = match &self.key {
            KeySource::None => 0,
            KeySource::Changed(column) => column.first(doc).unwrap_or(0),
            KeySource::Ranked(column, ranks, segment) => {
                let rank = column.term_ords(doc).next().and_then(|ord| ranks.get(*segment)?.get(ord as usize).copied());
                u64::from(rank.unwrap_or(u32::MAX))
            }
        };
        self.hits.push(Hit {
            score: if self.scoring { score } else { 0.0 },
            key,
            created: self.created.first(doc).unwrap_or(0),
            id_high: self.id_high.first(doc).unwrap_or(0),
            id_low: self.id_low.first(doc).unwrap_or(0),
        });
    }

    fn harvest(self) -> Vec<Hit> {
        self.hits
    }
}

/// The collection tree for counts that include each collection's descendants:
/// each collection and the collections above it, itself first.
pub struct Tree {
    pub ids: Vec<String>,
    index: HashMap<String, usize>,
    above: Vec<Vec<usize>>,
}

impl Tree {
    /// `parents` holds each collection with its parent, `None` at the top;
    /// a parent outside the list counts as the top.
    pub fn new(parents: &[(String, Option<String>)]) -> Tree {
        let ids: Vec<String> = parents.iter().map(|(id, _)| id.clone()).collect();
        let index: HashMap<String, usize> = ids.iter().enumerate().map(|(i, id)| (id.clone(), i)).collect();
        let parent: Vec<Option<usize>> = parents.iter().map(|(_, parent)| parent.as_ref().and_then(|id| index.get(id).copied())).collect();
        let above = (0..ids.len())
            .map(|start| {
                let mut chain = vec![start];
                let mut at = start;
                while let Some(next) = parent[at] {
                    if chain.contains(&next) {
                        break;
                    }
                    chain.push(next);
                    at = next;
                }
                chain
            })
            .collect();
        Tree { ids, index, above }
    }
}

pub struct CountSpec {
    pub fields: Vec<String>,
    pub months: Vec<u64>,
    pub tree: Option<Arc<Tree>>,
}

#[derive(Default)]
pub struct CountFruit {
    pub total: u64,
    pub archived: u64,
    pub terms: Vec<HashMap<String, u64>>,
    pub months: HashMap<usize, u64>,
    pub tree: Vec<u64>,
}

pub struct Counts {
    pub spec: Arc<CountSpec>,
}

pub struct SegmentCounts {
    spec: Arc<CountSpec>,
    archived: Column<u64>,
    created: Column<u64>,
    columns: Vec<(StrColumn, Vec<u64>)>,
    collections: Option<StrColumn>,
    tree_of_ord: Vec<Option<usize>>,
    /// The last document counted for each tree node, plus one, so a bookmark
    /// in two collections under one node counts once there.
    seen: Vec<u32>,
    fruit: CountFruit,
}

impl Collector for Counts {
    type Fruit = CountFruit;
    type Child = SegmentCounts;

    fn for_segment(&self, _: SegmentOrdinal, segment: &SegmentReader) -> tantivy::Result<SegmentCounts> {
        let columns = self
            .spec
            .fields
            .iter()
            .map(|field| {
                let column = str_column(segment, field)?;
                let counts = vec![0; column.num_terms()];
                Ok((column, counts))
            })
            .collect::<tantivy::Result<Vec<_>>>()?;
        let (collections, tree_of_ord, seen) = match &self.spec.tree {
            Some(tree) => {
                let column = str_column(segment, "collection")?;
                let mut map = vec![None; column.num_terms()];
                each_term(&column, |ord, term| map[ord as usize] = tree.index.get(term).copied())?;
                (Some(column), map, vec![0; tree.ids.len()])
            }
            None => (None, Vec::new(), Vec::new()),
        };
        let tree_len = self.spec.tree.as_ref().map_or(0, |tree| tree.ids.len());
        Ok(SegmentCounts {
            spec: self.spec.clone(),
            archived: u64_column(segment, "archived")?,
            created: u64_column(segment, "created")?,
            columns,
            collections,
            tree_of_ord,
            seen,
            fruit: CountFruit { tree: vec![0; tree_len], ..CountFruit::default() },
        })
    }

    fn requires_scoring(&self) -> bool {
        false
    }

    fn merge_fruits(&self, fruits: Vec<CountFruit>) -> tantivy::Result<CountFruit> {
        let mut merged = CountFruit {
            terms: vec![HashMap::new(); self.spec.fields.len()],
            tree: vec![0; self.spec.tree.as_ref().map_or(0, |tree| tree.ids.len())],
            ..CountFruit::default()
        };
        for fruit in fruits {
            merged.total += fruit.total;
            merged.archived += fruit.archived;
            for (into, from) in merged.terms.iter_mut().zip(fruit.terms) {
                for (term, count) in from {
                    *into.entry(term).or_insert(0) += count;
                }
            }
            for (month, count) in fruit.months {
                *merged.months.entry(month).or_insert(0) += count;
            }
            for (into, count) in merged.tree.iter_mut().zip(fruit.tree) {
                *into += count;
            }
        }
        Ok(merged)
    }
}

/// The index of the month that holds `created` among the ascending month
/// starts `starts`: the last start at or before it, unless that is the last
/// start, which only ends the months.
pub fn month_of(starts: &[u64], created: u64) -> Option<usize> {
    let after = starts.partition_point(|&start| start <= created);
    (after > 0 && after < starts.len()).then(|| after - 1)
}

impl SegmentCollector for SegmentCounts {
    type Fruit = CountFruit;

    fn collect(&mut self, doc: DocId, _: Score) {
        self.fruit.total += 1;
        if self.archived.first(doc) == Some(1) {
            self.fruit.archived += 1;
        }
        for (column, counts) in &mut self.columns {
            for ord in column.term_ords(doc) {
                counts[ord as usize] += 1;
            }
        }
        if let Some(month) = month_of(&self.spec.months, self.created.first(doc).unwrap_or(0)) {
            *self.fruit.months.entry(month).or_insert(0) += 1;
        }
        if let (Some(column), Some(tree)) = (&self.collections, &self.spec.tree) {
            for ord in column.term_ords(doc) {
                if let Some(Some(node)) = self.tree_of_ord.get(ord as usize) {
                    for &holder in &tree.above[*node] {
                        if self.seen[holder] != doc + 1 {
                            self.seen[holder] = doc + 1;
                            self.fruit.tree[holder] += 1;
                        }
                    }
                }
            }
        }
    }

    fn harvest(mut self) -> CountFruit {
        self.fruit.terms = self
            .columns
            .iter()
            .map(|(column, counts)| {
                let mut named = HashMap::new();
                // A dictionary that fails to read leaves its terms uncounted, as a missing column would.
                let _ = each_term(column, |ord, term| {
                    let count = counts[ord as usize];
                    if count > 0 {
                        named.insert(term.to_string(), count);
                    }
                });
                named
            })
            .collect();
        self.fruit
    }
}
