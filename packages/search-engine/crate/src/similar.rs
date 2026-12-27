//! "More like this": the bookmarks whose text is most like one bookmark's,
//! and the tags around it, which tag suggestions combine.
use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use tantivy::collector::{Collector, TopDocs};
use tantivy::columnar::StrColumn;
use tantivy::query::{BooleanQuery, BoostQuery, ConstScoreQuery, Occur, Query, TermQuery};
use tantivy::schema::IndexRecordOption;
use tantivy::{DocAddress, Score, Searcher, Term};

use crate::collect::str_column;
use crate::query::Filter;
use crate::schema::{parse_id, Fields, TextField, TEXT_FIELDS};

/// The text fields a similar bookmark matches in. Addresses repeat the site,
/// which the site's own tags cover, and notes are the user's words about a
/// bookmark, not its subject. A page's text mostly holds the details' words,
/// and each field costs a dictionary read in every segment.
pub const SIMILAR_FIELDS: [&str; 3] = ["title", "tags", "text"];

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SimilarRequest {
    pub terms: Vec<(String, f64)>,
    pub filter: Filter,
    #[serde(default)]
    pub exclude: Vec<String>,
    pub keep: usize,
    pub hits: usize,
    pub site: Option<String>,
    pub kind: Option<String>,
    #[serde(default)]
    pub keywords: Vec<String>,
}

#[derive(Serialize, Debug, Default, PartialEq)]
pub struct Group {
    pub docs: u64,
    pub tagged: u64,
    pub tags: Vec<(String, u64)>,
}

#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SimilarReply {
    pub docs: u64,
    pub tagged: u64,
    pub terms: Vec<String>,
    pub hits: Vec<(String, f32, Vec<String>)>,
    pub site: Group,
    pub kind: Group,
    pub keywords: Vec<(String, u64)>,
}

/// The fields whose dictionaries tell a term's rarity: nearly every term of
/// a bookmark is in its title or its page text.
pub const RARITY_FIELDS: [&str; 2] = ["title", "text"];

/// How many documents of the largest segments rarity reads at least. Their
/// counts are scaled to the index, since reading every segment's dictionary
/// for every term costs more than the rest of the request.
pub const RARITY_SAMPLE_DOCS: u64 = 5_000;

/// The weight of a term in the bookmark times its rarity: BM25's inverse
/// document frequency over `docs` documents, about `freq` of which hold it in
/// some field. A term that half the candidates or more hold, in a library of
/// at least 20, tells nothing and weighs 0.
pub fn telling(weight: f64, freq: f64, docs: u64) -> f64 {
    let n = docs as f64;
    if freq.is_nan() || freq <= 0.0 || weight.is_nan() || weight <= 0.0 || (docs >= 20 && freq * 2.0 >= n) {
        return 0.0;
    }
    let n = n.max(freq);
    weight * (1.0 + (n - freq + 0.5) / (freq + 0.5)).ln()
}

pub fn kept_terms(terms: &[(String, f64)], keep: usize, docs: u64, mut freq: impl FnMut(&str) -> tantivy::Result<f64>) -> tantivy::Result<Vec<(String, f64)>> {
    let mut seen = HashMap::new();
    for (term, weight) in terms {
        if term.is_empty() || !weight.is_finite() {
            continue;
        }
        *seen.entry(term.as_str()).or_insert(0.0) += weight;
    }
    let mut scored = Vec::with_capacity(seen.len());
    for (term, weight) in seen {
        let value = telling(weight, freq(term)?, docs);
        if value > 0.0 {
            scored.push((term.to_string(), value));
        }
    }
    scored.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    scored.truncate(keep);
    Ok(scored)
}

/// The segments rarity reads, by ordinal, with the factor that scales their
/// counts to the whole index. Ties in size break by segment id, so the same
/// index always gives the same sample.
pub fn rarity_sample(searcher: &Searcher) -> (Vec<u32>, f64) {
    let readers = searcher.segment_readers();
    let total: u64 = readers.iter().map(|reader| u64::from(reader.max_doc())).sum();
    let mut ords: Vec<u32> = (0..readers.len() as u32).collect();
    ords.sort_by(|a, b| {
        let (a, b) = (&readers[*a as usize], &readers[*b as usize]);
        b.max_doc().cmp(&a.max_doc()).then_with(|| a.segment_id().cmp(&b.segment_id()))
    });
    let mut sampled = 0u64;
    let mut sample = Vec::new();
    for ord in ords {
        if sampled >= RARITY_SAMPLE_DOCS {
            break;
        }
        sampled += u64::from(readers[ord as usize].max_doc());
        sample.push(ord);
    }
    let scale = if sampled == 0 { 1.0 } else { total as f64 / sampled as f64 };
    (sample, scale)
}

pub fn similar_text(fields: &Fields) -> Vec<TextField> {
    fields.text.iter().zip(TEXT_FIELDS).filter(|(_, (name, _))| SIMILAR_FIELDS.contains(name)).map(|(text, _)| *text).collect()
}

pub fn similar_query(kept: &[(String, f64)], fields: &Fields) -> Box<dyn Query> {
    let text = similar_text(fields);
    let clauses = kept
        .iter()
        .flat_map(|(term, _)| {
            text.iter().map(move |field| {
                let query: Box<dyn Query> = Box::new(TermQuery::new(Term::from_field_text(field.field, term), IndexRecordOption::WithFreqs));
                (Occur::Should, Box::new(BoostQuery::new(query, field.boost)) as Box<dyn Query>)
            })
        })
        .collect();
    Box::new(BooleanQuery::new(clauses))
}

pub fn candidates(filter: &Filter, exclude: &[String]) -> Filter {
    if exclude.is_empty() {
        return filter.clone();
    }
    Filter::And { filters: vec![filter.clone(), Filter::Not { filter: Box::new(Filter::Ids { ids: exclude.to_vec() }) }] }
}

pub fn among(text: Box<dyn Query>, candidates: &Filter, fields: &Fields) -> Box<dyn Query> {
    if candidates.is_all() {
        return text;
    }
    Box::new(BooleanQuery::new(vec![(Occur::Must, text), (Occur::Must, Box::new(ConstScoreQuery::new(candidates.query(fields), 0.0)))]))
}

pub fn hit_tags(searcher: &Searcher, hits: &[(Score, DocAddress)]) -> tantivy::Result<Vec<Vec<String>>> {
    let mut columns: HashMap<u32, StrColumn> = HashMap::new();
    let mut out = Vec::with_capacity(hits.len());
    for (_, address) in hits {
        let column = match columns.get(&address.segment_ord) {
            Some(column) => column,
            None => {
                let column = str_column(searcher.segment_reader(address.segment_ord), "tag")?;
                columns.entry(address.segment_ord).or_insert(column)
            }
        };
        let mut tags = Vec::new();
        for ord in column.term_ords(address.doc_id) {
            let mut tag = String::new();
            if column.ord_to_str(ord, &mut tag)? {
                tags.push(tag);
            }
        }
        out.push(tags);
    }
    Ok(out)
}

pub fn ordered_hits(searcher: &Searcher, found: Vec<(Score, DocAddress)>, ids: impl Fn(DocAddress) -> tantivy::Result<String>) -> tantivy::Result<Vec<(String, f32, Vec<String>)>> {
    let tags = hit_tags(searcher, &found)?;
    let mut rows = Vec::with_capacity(found.len());
    for ((score, address), tags) in found.into_iter().zip(tags) {
        rows.push((ids(address)?, score, tags));
    }
    rows.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    Ok(rows)
}

pub fn check_ids(request: &SimilarRequest) -> Result<(), String> {
    match request.exclude.iter().find(|id| parse_id(id).is_none()) {
        Some(id) => Err(format!("not an id: {id}")),
        None => Ok(()),
    }
}

/// The collector of the `limit` best matches; tantivy refuses a limit of 0.
pub fn top(limit: usize) -> impl Collector<Fruit = Vec<(Score, DocAddress)>> {
    TopDocs::with_limit(limit.max(1)).order_by_score()
}
