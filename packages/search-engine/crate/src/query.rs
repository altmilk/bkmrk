use std::collections::HashSet;
use std::ops::Bound;

use serde::{Deserialize, Serialize};
use tantivy::query::{AllQuery, BooleanQuery, BoostQuery, ConstScoreQuery, EmptyQuery, Occur, Query, RangeQuery, TermQuery, TermSetQuery};
use tantivy::schema::IndexRecordOption;
use tantivy::Term;

use crate::schema::Fields;

/// A filter with every collection resolved to ids: core's `EngineFilter`
/// (`packages/core/src/filter.ts`). `after` is inclusive and `before`
/// exclusive, in milliseconds since the Unix epoch.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Filter {
    All,
    None,
    Tag { tag: String },
    Collections { ids: Vec<String> },
    /// Bookmarks whose site is `site` or, when `site` has more than one
    /// label, a subdomain of it: `com` matches only the site `com`.
    Site { site: String },
    Archived,
    Starred,
    HasText,
    HasNotes,
    HasTags,
    HasDetails,
    Kind { kind: String },
    Author { author: String },
    Price { min: Option<f64>, max: Option<f64>, exclusive: bool },
    Rating { min: Option<f64>, max: Option<f64>, exclusive: bool },
    Saved { after: Option<f64>, before: Option<f64> },
    Changed { after: Option<f64>, before: Option<f64> },
    Ids { ids: Vec<String> },
    Words { words: Vec<String>, prefix: bool },
    And { filters: Vec<Filter> },
    Or { filters: Vec<Filter> },
    Not { filter: Box<Filter> },
}

/// The words of a search: every word must match in some field, the last as a
/// prefix when `prefix` is set. No words match every bookmark.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Words {
    pub words: Vec<String>,
    pub prefix: bool,
}

fn millis(value: f64) -> Option<u64> {
    if value.is_nan() {
        None
    } else if value <= 0.0 {
        Some(0)
    } else if value >= u64::MAX as f64 {
        Some(u64::MAX)
    } else {
        Some(value.ceil() as u64)
    }
}

fn range(field: tantivy::schema::Field, after: Option<f64>, before: Option<f64>) -> Box<dyn Query> {
    let lower = match after.and_then(millis) {
        Some(at) => Bound::Included(Term::from_field_u64(field, at)),
        None => Bound::Unbounded,
    };
    let upper = match before.and_then(millis) {
        Some(0) => return Box::new(EmptyQuery),
        Some(at) => Bound::Excluded(Term::from_field_u64(field, at)),
        None => Bound::Unbounded,
    };
    if matches!((&lower, &upper), (Bound::Unbounded, Bound::Unbounded)) {
        return Box::new(AllQuery);
    }
    Box::new(RangeQuery::new(lower, upper))
}

fn measure(field: tantivy::schema::Field, min: Option<f64>, max: Option<f64>, exclusive: bool) -> Box<dyn Query> {
    if min.is_some_and(f64::is_nan) || max.is_some_and(f64::is_nan) {
        return Box::new(EmptyQuery);
    }
    let bound = |value: Option<f64>| match value {
        None => Bound::Unbounded,
        Some(at) if exclusive => Bound::Excluded(Term::from_field_f64(field, at)),
        Some(at) => Bound::Included(Term::from_field_f64(field, at)),
    };
    // Without bounds, the filter matches every bookmark whose details hold the value.
    let (lower, upper) = match (min, max) {
        (None, None) => (Bound::Included(Term::from_field_f64(field, f64::NEG_INFINITY)), Bound::Unbounded),
        _ => (bound(min), bound(max)),
    };
    Box::new(RangeQuery::new(lower, upper))
}

fn flag(field: tantivy::schema::Field) -> Box<dyn Query> {
    Box::new(TermQuery::new(Term::from_field_u64(field, 1), IndexRecordOption::Basic))
}

fn term_set(field: tantivy::schema::Field, values: &[String]) -> Box<dyn Query> {
    let unique: HashSet<&String> = values.iter().collect();
    if unique.is_empty() {
        return Box::new(EmptyQuery);
    }
    Box::new(TermSetQuery::new(unique.into_iter().map(|value| Term::from_field_text(field, value))))
}

impl Filter {
    pub fn is_all(&self) -> bool {
        match self {
            Filter::All => true,
            Filter::Words { words, .. } => words.is_empty(),
            Filter::And { filters } => filters.iter().all(Filter::is_all),
            _ => false,
        }
    }

    pub fn query(&self, fields: &Fields) -> Box<dyn Query> {
        match self {
            Filter::All => Box::new(AllQuery),
            Filter::None => Box::new(EmptyQuery),
            Filter::Tag { tag } => Box::new(TermQuery::new(Term::from_field_text(fields.tag, tag), IndexRecordOption::Basic)),
            Filter::Collections { ids } => term_set(fields.collection, ids),
            Filter::Site { site } => {
                let field = if site.contains('.') { fields.domain } else { fields.site };
                Box::new(TermQuery::new(Term::from_field_text(field, site), IndexRecordOption::Basic))
            }
            Filter::Archived => flag(fields.archived),
            Filter::Starred => flag(fields.starred),
            Filter::HasText => flag(fields.has_text),
            Filter::HasNotes => flag(fields.has_notes),
            Filter::HasTags => flag(fields.has_tags),
            Filter::HasDetails => flag(fields.has_details),
            Filter::Kind { kind } => Box::new(TermQuery::new(Term::from_field_text(fields.kind, kind), IndexRecordOption::Basic)),
            Filter::Author { author } => Box::new(TermQuery::new(Term::from_field_text(fields.author, author), IndexRecordOption::Basic)),
            Filter::Price { min, max, exclusive } => measure(fields.price, *min, *max, *exclusive),
            Filter::Rating { min, max, exclusive } => measure(fields.rating, *min, *max, *exclusive),
            Filter::Saved { after, before } => range(fields.created, *after, *before),
            Filter::Changed { after, before } => range(fields.changed, *after, *before),
            Filter::Ids { ids } => term_set(fields.id, ids),
            Filter::Words { words, prefix } => Words { words: words.clone(), prefix: *prefix }.query(fields).unwrap_or_else(|| Box::new(AllQuery)),
            Filter::And { filters } => {
                let kept: Vec<_> = filters.iter().filter(|filter| !filter.is_all()).collect();
                match kept.as_slice() {
                    [] => Box::new(AllQuery),
                    [one] => one.query(fields),
                    _ => Box::new(BooleanQuery::new(kept.iter().map(|filter| (Occur::Must, filter.query(fields))).collect())),
                }
            }
            Filter::Or { filters } => match filters.as_slice() {
                [] => Box::new(EmptyQuery),
                [one] => one.query(fields),
                _ => Box::new(BooleanQuery::new(filters.iter().map(|filter| (Occur::Should, filter.query(fields))).collect())),
            },
            Filter::Not { filter } => Box::new(BooleanQuery::new(vec![(Occur::Must, Box::new(AllQuery) as Box<dyn Query>), (Occur::MustNot, filter.query(fields))])),
        }
    }
}

impl Words {
    /// The query for the words, or `None` without words. A score sums each
    /// field's BM25 times its boost. The last word, as a prefix, also matches at a
    /// constant score: a 1- or 2-character word through the field's prefix
    /// companion, a longer one through a range of terms.
    pub fn query(&self, fields: &Fields) -> Option<Box<dyn Query>> {
        if self.words.is_empty() {
            return None;
        }
        let last = self.words.len() - 1;
        let words = self.words.iter().enumerate().map(|(i, word)| {
            let clauses = fields
                .text
                .iter()
                .map(|text| {
                    let exact: Box<dyn Query> = Box::new(TermQuery::new(Term::from_field_text(text.field, word), IndexRecordOption::WithFreqs));
                    let query: Box<dyn Query> = if self.prefix && i == last {
                        let prefix: Box<dyn Query> = if word.chars().count() <= 2 {
                            Box::new(TermQuery::new(Term::from_field_text(text.prefixes, word), IndexRecordOption::Basic))
                        } else {
                            let upper = Term::from_field_text(text.field, &format!("{word}{}", char::MAX));
                            Box::new(RangeQuery::new(Bound::Included(Term::from_field_text(text.field, word)), Bound::Excluded(upper)))
                        };
                        Box::new(BooleanQuery::new(vec![(Occur::Should, exact), (Occur::Should, Box::new(ConstScoreQuery::new(prefix, 1.0)))]))
                    } else {
                        exact
                    };
                    (Occur::Should, Box::new(BoostQuery::new(query, text.boost)) as Box<dyn Query>)
                })
                .collect();
            (Occur::Must, Box::new(BooleanQuery::new(clauses)) as Box<dyn Query>)
        });
        Some(Box::new(BooleanQuery::new(words.collect())))
    }
}

pub fn combined(words: &Words, filter: &Filter, fields: &Fields) -> (Box<dyn Query>, bool) {
    match words.query(fields) {
        None => (filter.query(fields), false),
        Some(text) if filter.is_all() => (text, true),
        Some(text) => (Box::new(BooleanQuery::new(vec![(Occur::Must, text), (Occur::Must, Box::new(ConstScoreQuery::new(filter.query(fields), 0.0)))])), true),
    }
}
