use std::collections::HashMap;
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::collect::{CountSpec, Sort, Tree};
use crate::engine::{Engine, Error, Result};
use crate::query::{Filter, Words};
use crate::similar::SimilarRequest;
use crate::store::FileStore;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SearchRequest {
    words: Vec<String>,
    prefix: bool,
    filter: Filter,
    #[serde(default)]
    sort: Sort,
    offset: usize,
    limit: usize,
}

#[derive(Serialize)]
struct SearchReply {
    ids: Vec<String>,
    matches: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RankRequest {
    words: Vec<String>,
    prefix: bool,
    filter: Filter,
    #[serde(default)]
    sort: Sort,
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CountRequest {
    words: Vec<String>,
    prefix: bool,
    filter: Filter,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TermsRequest {
    field: String,
    limit: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CountsRequest {
    words: Vec<String>,
    prefix: bool,
    filter: Filter,
    #[serde(default)]
    terms: Vec<TermsRequest>,
    /// Ascending times, in milliseconds since the Unix epoch, that start the
    /// months to count the matches by; the last one ends the last month.
    #[serde(default)]
    months: Vec<f64>,
    tree: Option<Vec<(String, Option<String>)>>,
}

#[derive(Serialize)]
struct TermsReply {
    field: String,
    buckets: Vec<(String, u64)>,
    distinct: usize,
}

#[derive(Serialize)]
struct CountsReply {
    total: u64,
    archived: u64,
    terms: Vec<TermsReply>,
    /// The months with matches, by the index of their start in the request's `months`, oldest first.
    months: Vec<(usize, u64)>,
    tree: Vec<(String, u64)>,
}

fn parse<'a, T: Deserialize<'a>>(json: &'a str) -> Result<T> {
    serde_json::from_str(json).map_err(|error| Error::Invalid(format!("invalid request: {error}")))
}

fn json<T: Serialize>(value: &T) -> Result<String> {
    serde_json::to_string(value).map_err(|error| Error::Invalid(error.to_string()))
}

const COUNTED: [&str; 4] = ["tag", "collection", "site", "kind"];

/// Counts a site's subdomains toward it, as a `site` filter matches them:
/// `docs.example.com` adds to `example.com`, and no site adds to `com`.
fn with_subdomains(counted: HashMap<String, u64>) -> HashMap<String, u64> {
    let mut total = counted.clone();
    for (site, count) in &counted {
        for (dot, _) in site.match_indices('.') {
            let above = &site[dot + 1..];
            if !above.contains('.') {
                break;
            }
            if let Some(into) = total.get_mut(above) {
                *into += count;
            }
        }
    }
    total
}

pub fn search<S: FileStore>(engine: &mut Engine<S>, request: &str) -> Result<String> {
    let request: SearchRequest = parse(request)?;
    let words = Words { words: request.words, prefix: request.prefix };
    let (ids, matches) = engine.search(&words, &request.filter, request.sort, request.offset, request.limit)?;
    json(&SearchReply { ids, matches })
}

pub fn rank<S: FileStore>(engine: &mut Engine<S>, request: &str) -> Result<Option<usize>> {
    let request: RankRequest = parse(request)?;
    engine.rank(&Words { words: request.words, prefix: request.prefix }, &request.filter, request.sort, &request.id)
}

pub fn count<S: FileStore>(engine: &Engine<S>, request: &str) -> Result<usize> {
    let request: CountRequest = parse(request)?;
    engine.count(&Words { words: request.words, prefix: request.prefix }, &request.filter)
}

pub fn counts<S: FileStore>(engine: &Engine<S>, request: &str) -> Result<String> {
    let request: CountsRequest = parse(request)?;
    for terms in &request.terms {
        if !COUNTED.contains(&terms.field.as_str()) {
            return Err(Error::Invalid(format!("can't count {}", terms.field)));
        }
    }
    let tree = request.tree.as_deref().map(|parents| Arc::new(Tree::new(parents)));
    let mut months = Vec::with_capacity(request.months.len());
    for &start in &request.months {
        if start.is_nan() {
            return Err(Error::Invalid("a month start isn't a number".into()));
        }
        let start = if start <= 0.0 { 0 } else { start.ceil() as u64 };
        if months.last().is_some_and(|&last| last > start) {
            return Err(Error::Invalid("month starts must ascend".into()));
        }
        months.push(start);
    }
    let spec = CountSpec { fields: request.terms.iter().map(|terms| terms.field.clone()).collect(), months, tree: tree.clone() };
    let fruit = engine.counts(&Words { words: request.words, prefix: request.prefix }, &request.filter, spec)?;
    let terms = request
        .terms
        .iter()
        .zip(fruit.terms)
        .map(|(asked, counted)| {
            let distinct = counted.len();
            let counted = if asked.field == "site" { with_subdomains(counted) } else { counted };
            let mut buckets: Vec<(String, u64)> = counted.into_iter().collect();
            buckets.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
            if let Some(limit) = asked.limit {
                buckets.truncate(limit);
            }
            TermsReply { field: asked.field.clone(), buckets, distinct }
        })
        .collect();
    let mut months: Vec<(usize, u64)> = fruit.months.into_iter().collect();
    months.sort();
    let tree = tree.map_or_else(Vec::new, |tree| tree.ids.iter().cloned().zip(fruit.tree).collect());
    json(&CountsReply { total: fruit.total, archived: fruit.archived, terms, months, tree })
}

pub fn similar<S: FileStore>(engine: &mut Engine<S>, request: &str) -> Result<String> {
    let request: SimilarRequest = parse(request)?;
    json(&engine.similar(&request)?)
}
