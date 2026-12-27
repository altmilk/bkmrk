use std::sync::Arc;

use serde_json::{json, Value};

use crate::api;
use crate::collect::{month_of, Sort};
use crate::engine::{Document, Engine};
use crate::query::{Filter, Words};
use crate::schema::{domains, format_id, parse_id, short_prefixes};
use crate::store::{FileStore, MemStore};

fn now() -> f64 {
    0.0
}

fn id(n: u64) -> String {
    format_id(0x0190_0000_0000_7000 | n, 0x8000_0000_0000_0000 | n)
}

#[derive(Default, Clone)]
struct Doc {
    n: u64,
    created: u64,
    changed: u64,
    archived: bool,
    starred: bool,
    title: &'static str,
    notes: &'static str,
    text: &'static str,
    tags: Vec<&'static str>,
    collections: Vec<String>,
    site: &'static str,
    title_key: &'static str,
    details: &'static str,
    kind: &'static str,
    authors: Vec<&'static str>,
    price: Option<f64>,
    rating: Option<f64>,
}

fn put(engine: &mut Engine<MemStore>, doc: &Doc) {
    let tags: Vec<String> = doc.tags.iter().map(|tag| tag.to_string()).collect();
    let text_mark = if doc.text.is_empty() { 0 } else { doc.text.len() as u64 };
    let tags_text = tags.join(" ");
    let authors: Vec<String> = doc.authors.iter().map(|author| author.to_string()).collect();
    engine
        .upsert(&Document {
            id: &id(doc.n),
            created: doc.created,
            changed: doc.changed,
            archived: doc.archived,
            starred: doc.starred,
            text_mark,
            title: doc.title,
            address: "",
            notes: doc.notes,
            tags_text: &tags_text,
            text: doc.text,
            tags: &tags,
            collections: &doc.collections,
            site: doc.site,
            title_key: doc.title_key,
            details: doc.details,
            kind: doc.kind,
            authors: &authors,
            price: doc.price,
            rating: doc.rating,
        })
        .unwrap();
}

fn open(store: &Arc<MemStore>) -> Engine<MemStore> {
    Engine::open(store.clone(), now).unwrap()
}

fn words(list: &[&str], prefix: bool) -> Words {
    Words { words: list.iter().map(|word| word.to_string()).collect(), prefix }
}

fn found(engine: &mut Engine<MemStore>, words: &Words, filter: &Filter) -> Vec<String> {
    engine.search(words, filter, Sort::Best, 0, 1000).unwrap().0
}

fn ids(ns: &[u64]) -> Vec<String> {
    ns.iter().map(|&n| id(n)).collect()
}

#[test]
fn ids_round_trip_and_reject_other_forms() {
    let text = "01900000-0000-7abc-8def-0123456789ab";
    let (high, low) = parse_id(text).unwrap();
    assert_eq!(format_id(high, low), text);
    assert!(parse_id("01900000-0000-7ABC-8def-0123456789ab").is_none());
    assert!(parse_id("01900000000007abc8def0123456789ab").is_none());
}

#[test]
fn short_prefixes_hold_one_and_two_characters_once() {
    assert_eq!(short_prefixes("rust ru r über"), "r ru ü üb");
}

#[test]
fn a_time_falls_in_the_month_whose_start_is_last_at_or_before_it() {
    let starts = [100, 200, 300];
    assert_eq!(month_of(&starts, 99), None);
    assert_eq!(month_of(&starts, 100), Some(0));
    assert_eq!(month_of(&starts, 199), Some(0));
    assert_eq!(month_of(&starts, 200), Some(1));
    assert_eq!(month_of(&starts, 299), Some(1));
    assert_eq!(month_of(&starts, 300), None);
    assert_eq!(month_of(&[], 5), None);
}

#[test]
fn every_word_matches_the_last_as_a_prefix_and_fields_weigh_by_boost() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    put(&mut engine, &Doc { n: 1, title: "gardening", ..Doc::default() });
    put(&mut engine, &Doc { n: 2, tags: vec!["gardening"], ..Doc::default() });
    put(&mut engine, &Doc { n: 3, text: "gardening gardening gardening a page about gardening", ..Doc::default() });
    put(&mut engine, &Doc { n: 4, title: "garden tools", created: 5, ..Doc::default() });
    engine.commit().unwrap();
    let all = Filter::All;
    assert_eq!(found(&mut engine, &words(&["gardening"], true), &all), ids(&[1, 2, 3]));
    assert_eq!(found(&mut engine, &words(&["garden"], true), &all)[0], id(4));
    assert_eq!(found(&mut engine, &words(&["garden"], false), &all), ids(&[4]));
    assert_eq!(found(&mut engine, &words(&["g"], true), &all).len(), 4);
    assert_eq!(found(&mut engine, &words(&["ga"], true), &all).len(), 4);
    assert_eq!(found(&mut engine, &words(&["tools", "ga"], true), &all), ids(&[4]));
    assert_eq!(found(&mut engine, &words(&["ga", "tools"], true), &all), Vec::<String>::new());
}

#[test]
fn ties_list_newest_saved_first_then_the_greater_id() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    for (n, created) in [(1, 10), (2, 30), (3, 20), (4, 20)] {
        put(&mut engine, &Doc { n, created, title: "same title", ..Doc::default() });
    }
    engine.commit().unwrap();
    assert_eq!(found(&mut engine, &words(&["same", "title"], true), &Filter::All), ids(&[2, 4, 3, 1]));
    assert_eq!(found(&mut engine, &Words::default(), &Filter::All), ids(&[2, 4, 3, 1]));
}

fn library(engine: &mut Engine<MemStore>) {
    let docs = [
        Doc { n: 1, created: 100, changed: 500, title: "plan one", tags: vec!["plan"], collections: vec!["c-projects".into()], site: "example.com", ..Doc::default() },
        Doc { n: 2, created: 200, changed: 400, archived: true, title: "plan two", tags: vec!["plan", "old"], collections: vec!["c-work".into()], site: "example.com", ..Doc::default() },
        Doc { n: 3, created: 300, changed: 300, starred: true, title: "reading plan", text: "page words", tags: vec!["plan"], collections: vec!["c-reading".into(), "c-projects".into()], site: "news.example", ..Doc::default() },
        Doc { n: 4, created: 400, changed: 200, title: "unfiled plan", collections: vec!["c-gone".into()], site: "news.example", ..Doc::default() },
        Doc { n: 5, created: 500, changed: 100, title: "unfiled other", tags: vec!["other"], ..Doc::default() },
    ];
    for doc in &docs {
        put(engine, doc);
    }
    engine.commit().unwrap();
}

fn filter(value: Value) -> Filter {
    serde_json::from_value(value).unwrap()
}

#[test]
fn filters_combine_with_and_or_not() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    library(&mut engine);
    let none = Words::default();
    let cases: Vec<(Value, Vec<u64>)> = vec![
        (json!({"type": "all"}), vec![5, 4, 3, 2, 1]),
        (json!({"type": "none"}), vec![]),
        (json!({"type": "tag", "tag": "plan"}), vec![3, 2, 1]),
        (json!({"type": "collections", "ids": ["c-projects", "c-work"]}), vec![3, 2, 1]),
        (json!({"type": "collections", "ids": []}), vec![]),
        (json!({"type": "site", "site": "news.example"}), vec![4, 3]),
        (json!({"type": "archived"}), vec![2]),
        (json!({"type": "starred"}), vec![3]),
        (json!({"type": "not", "filter": {"type": "starred"}}), vec![5, 4, 2, 1]),
        (json!({"type": "hasText"}), vec![3]),
        (json!({"type": "saved", "after": 200, "before": 400}), vec![3, 2]),
        (json!({"type": "saved", "before": 0}), vec![]),
        (json!({"type": "changed", "after": 400}), vec![2, 1]),
        (json!({"type": "ids", "ids": [id(1), id(4), id(9)]}), vec![4, 1]),
        (json!({"type": "not", "filter": {"type": "archived"}}), vec![5, 4, 3, 1]),
        (
            json!({"type": "and", "filters": [{"type": "not", "filter": {"type": "archived"}}, {"type": "not", "filter": {"type": "collections", "ids": ["c-projects", "c-work", "c-reading"]}}]}),
            vec![5, 4],
        ),
        (json!({"type": "or", "filters": [{"type": "tag", "tag": "other"}, {"type": "archived"}]}), vec![5, 2]),
        (json!({"type": "or", "filters": []}), vec![]),
        (json!({"type": "and", "filters": []}), vec![5, 4, 3, 2, 1]),
    ];
    for (value, expected) in cases {
        let parsed = filter(value.clone());
        assert_eq!(found(&mut engine, &none, &parsed), ids(&expected), "{value}");
        assert_eq!(engine.count(&none, &parsed).unwrap(), expected.len(), "{value}");
    }
    let plan = filter(json!({"type": "not", "filter": {"type": "archived"}}));
    let mut matched = found(&mut engine, &words(&["plan"], true), &plan);
    matched.sort();
    assert_eq!(matched, ids(&[1, 3, 4]));
    assert!(serde_json::from_value::<Filter>(json!({"type": "tag"})).is_err());
    assert!(serde_json::from_value::<Filter>(json!({"type": "tag", "tag": "a", "extra": 1})).is_err());
}

#[test]
fn sites_match_their_subdomains_and_flags_and_words_filter() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    let docs = [
        Doc { n: 1, created: 1, title: "kite surfing", site: "example.com", notes: "", ..Doc::default() },
        Doc { n: 2, created: 2, title: "kites", site: "docs.example.com", notes: "read later", tags: vec!["a"], ..Doc::default() },
        Doc { n: 3, created: 3, title: "surf report", site: "badexample.com", text: "kite", ..Doc::default() },
        Doc { n: 4, created: 4, title: "other", site: "", tags: vec!["b"], ..Doc::default() },
        Doc { n: 5, created: 5, title: "dev server", site: "localhost", tags: vec!["c"], ..Doc::default() },
    ];
    for doc in &docs {
        put(&mut engine, doc);
    }
    engine.commit().unwrap();
    let none = Words::default();
    let cases: Vec<(Value, Vec<u64>)> = vec![
        (json!({"type": "site", "site": "example.com"}), vec![2, 1]),
        (json!({"type": "site", "site": "docs.example.com"}), vec![2]),
        (json!({"type": "site", "site": "com"}), vec![]),
        (json!({"type": "site", "site": "localhost"}), vec![5]),
        (json!({"type": "site", "site": "ample.com"}), vec![]),
        (json!({"type": "hasNotes"}), vec![2]),
        (json!({"type": "hasTags"}), vec![5, 4, 2]),
        (json!({"type": "not", "filter": {"type": "hasTags"}}), vec![3, 1]),
        (json!({"type": "words", "words": ["kite"], "prefix": false}), vec![3, 1]),
        (json!({"type": "words", "words": ["kite"], "prefix": true}), vec![3, 2, 1]),
        (json!({"type": "words", "words": [], "prefix": true}), vec![5, 4, 3, 2, 1]),
        (json!({"type": "not", "filter": {"type": "words", "words": ["kite"], "prefix": false}}), vec![5, 4, 2]),
        (json!({"type": "or", "filters": [{"type": "words", "words": ["surf"], "prefix": false}, {"type": "words", "words": ["oth"], "prefix": true}]}), vec![4, 3]),
    ];
    for (value, expected) in cases {
        let parsed = filter(value.clone());
        assert_eq!(found(&mut engine, &none, &parsed), ids(&expected), "{value}");
        assert_eq!(engine.count(&none, &parsed).unwrap(), expected.len(), "{value}");
    }
    let filtered = filter(json!({"type": "words", "words": ["kite"], "prefix": false}));
    assert_eq!(found(&mut engine, &words(&["surf"], true), &filtered), ids(&[3, 1]));
    assert_eq!(domains("a.b.c").collect::<Vec<_>>(), vec!["a.b.c", "b.c", "c"]);
}

#[test]
fn pages_and_ranks_follow_the_full_order() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    for n in 1..=250 {
        put(&mut engine, &Doc { n, created: n % 17, title: if n % 3 == 0 { "word word" } else { "word" }, ..Doc::default() });
    }
    engine.commit().unwrap();
    let query = words(&["word"], true);
    let all = found(&mut engine, &query, &Filter::All);
    assert_eq!(all.len(), 250);
    let mut paged = Vec::new();
    for offset in (0..260).step_by(37) {
        let (page, matches) = engine.search(&query, &Filter::All, Sort::Best, offset, 37).unwrap();
        assert_eq!(matches, 250);
        paged.extend(page);
    }
    assert_eq!(paged, all);
    let mut fresh = open(&store);
    assert_eq!(fresh.search(&query, &Filter::All, Sort::Best, 200, 10).unwrap().0, all[200..210].to_vec());
    for position in [0, 1, 99, 249] {
        assert_eq!(engine.rank(&query, &Filter::All, Sort::Best, &all[position]).unwrap(), Some(position));
    }
    assert_eq!(engine.rank(&words(&["nothing"], false), &Filter::All, Sort::Best, &all[0]).unwrap(), None);
}

#[test]
fn each_sort_orders_every_match_once_across_segments_and_merges() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    engine.set_merge_limits(0, 1 << 30);
    const KEYS: [&str; 5] = ["alpha", "", "beta", "alpha", "\u{e9}t\u{e9}"];
    const SITES: [&str; 4] = ["b.example", "a.example", "", "b.example"];
    let doc = |n: u64| Doc { n, created: n % 7, changed: n % 5, title: "word", title_key: KEYS[(n % 5) as usize], site: SITES[(n % 4) as usize], ..Doc::default() };
    for batch in 0..4u64 {
        for n in (batch * 30 + 1)..=(batch * 30 + 30) {
            put(&mut engine, &doc(n));
        }
        engine.commit().unwrap();
    }
    for n in (1..=120).step_by(9) {
        put(&mut engine, &doc(n));
    }
    engine.commit().unwrap();
    let docs: Vec<Doc> = (1..=120).map(doc).collect();
    let newest = |a: &Doc, b: &Doc| b.created.cmp(&a.created).then(id(b.n).cmp(&id(a.n)));
    let last_when_empty = |a: &str, b: &str| (a.is_empty(), a).cmp(&(b.is_empty(), b));
    let expected = |sort: Sort| {
        let mut sorted = docs.clone();
        sorted.sort_by(|a, b| match sort {
            Sort::Best | Sort::Newest => newest(a, b),
            Sort::Oldest => newest(b, a),
            Sort::Changed => b.changed.cmp(&a.changed).then_with(|| newest(a, b)),
            Sort::Title => last_when_empty(a.title_key, b.title_key).then_with(|| newest(a, b)),
            Sort::Site => last_when_empty(a.site, b.site).then_with(|| newest(a, b)),
        });
        sorted.iter().map(|doc| id(doc.n)).collect::<Vec<_>>()
    };
    let none = words(&[], false);
    let query = words(&["word"], false);
    for sort in [Sort::Newest, Sort::Oldest, Sort::Changed, Sort::Title, Sort::Site] {
        let all = expected(sort);
        for asked in [&none, &query] {
            let mut paged = engine.search(asked, &Filter::All, sort, 0, 25).unwrap().0;
            let mut merged = open(&store);
            merged.set_merge_limits(0, 1 << 30);
            while merged.merge_step().unwrap().is_some() {}
            for offset in (25..130).step_by(25) {
                paged.extend(merged.search(asked, &Filter::All, sort, offset, 25).unwrap().0);
            }
            assert_eq!(paged, all, "{sort:?}");
            for position in [0, 7, 64, 119] {
                assert_eq!(merged.rank(asked, &Filter::All, sort, &all[position]).unwrap(), Some(position), "{sort:?}");
            }
        }
    }
    assert_eq!(found(&mut engine, &none, &Filter::All), expected(Sort::Newest));
}

#[test]
fn counts_terms_months_and_collections_with_their_descendants() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    library(&mut engine);
    let request = json!({
        "words": [], "prefix": false,
        "filter": {"type": "not", "filter": {"type": "archived"}},
        "terms": [{"field": "tag"}, {"field": "site", "limit": 1}, {"field": "collection"}],
        "months": [150, 250, 350],
        "tree": [["c-work", null], ["c-projects", "c-work"], ["c-reading", null]],
    });
    let reply: Value = serde_json::from_str(&api::counts(&engine, &request.to_string()).unwrap()).unwrap();
    assert_eq!(reply["total"], 4);
    assert_eq!(reply["archived"], 0);
    assert_eq!(reply["terms"][0], json!({"field": "tag", "buckets": [["plan", 2], ["other", 1]], "distinct": 2}));
    assert_eq!(reply["terms"][1], json!({"field": "site", "buckets": [["news.example", 2]], "distinct": 2}));
    assert_eq!(reply["terms"][2]["buckets"], json!([["c-projects", 2], ["c-gone", 1], ["c-reading", 1]]));
    assert_eq!(reply["months"], json!([[1, 1]]));
    assert_eq!(reply["tree"], json!([["c-work", 2], ["c-projects", 2], ["c-reading", 1]]));
    let all: Value = serde_json::from_str(&api::counts(&engine, &json!({"words": [], "prefix": false, "filter": {"type": "all"}}).to_string()).unwrap()).unwrap();
    assert_eq!((all["total"].clone(), all["archived"].clone()), (json!(5), json!(1)));
    assert!(api::counts(&engine, &json!({"words": [], "prefix": false, "filter": {"type": "all"}, "terms": [{"field": "title"}]}).to_string()).is_err());
}

#[test]
fn a_site_counts_its_subdomains_as_a_site_filter_matches_them() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    let sites = ["example.com", "example.com", "docs.example.com", "a.docs.example.com", "co.uk", "news.co.uk", "localhost", "dev.localhost", "other.org"];
    for (n, site) in sites.iter().enumerate() {
        put(&mut engine, &Doc { n: n as u64 + 1, created: n as u64, title: "page", site, ..Doc::default() });
    }
    engine.commit().unwrap();
    let request = json!({"words": [], "prefix": false, "filter": {"type": "all"}, "terms": [{"field": "site"}]});
    let reply: Value = serde_json::from_str(&api::counts(&engine, &request.to_string()).unwrap()).unwrap();
    let buckets: Vec<(String, u64)> = serde_json::from_value(reply["terms"][0]["buckets"].clone()).unwrap();
    assert_eq!(reply["terms"][0]["distinct"], 8);
    for (site, count) in &buckets {
        let matched = engine.count(&Words::default(), &filter(json!({"type": "site", "site": site}))).unwrap();
        assert_eq!(matched as u64, *count, "{site}");
    }
    assert_eq!(buckets[0], ("example.com".to_string(), 4));
    assert!(buckets.contains(&("co.uk".to_string(), 2)));
    assert!(buckets.contains(&("localhost".to_string(), 1)));
    assert!(!buckets.iter().any(|(site, _)| site == "com" || site == "uk"));
}

#[test]
fn upserts_replace_removes_delete_and_the_index_reopens() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    put(&mut engine, &Doc { n: 1, title: "before", ..Doc::default() });
    put(&mut engine, &Doc { n: 2, title: "removed later", ..Doc::default() });
    engine.commit().unwrap();
    put(&mut engine, &Doc { n: 1, title: "after", ..Doc::default() });
    put(&mut engine, &Doc { n: 1, title: "after again", ..Doc::default() });
    engine.remove(&id(2)).unwrap();
    engine.commit().unwrap();
    assert_eq!(found(&mut engine, &words(&["before"], false), &Filter::All), Vec::<String>::new());
    assert_eq!(found(&mut engine, &words(&["after", "again"], false), &Filter::All), ids(&[1]));
    assert_eq!(found(&mut engine, &words(&["removed"], false), &Filter::All), Vec::<String>::new());
    assert_eq!(engine.docs(), 1);
    drop(engine);
    let mut reopened = open(&store);
    assert_eq!(reopened.docs(), 1);
    assert_eq!(found(&mut reopened, &words(&["again"], false), &Filter::All), ids(&[1]));
    assert!(reopened.validate().unwrap().is_empty());
}

fn holds(engine: &Engine<MemStore>, word: &str) -> bool {
    engine.in_dictionary(word).unwrap()
}

#[test]
fn replaced_or_removed_page_text_leaves_the_files_once_its_segment_compacts() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    engine.set_merge_limits(0, 1 << 30);
    for n in 1..=40 {
        put(&mut engine, &Doc { n, title: "filler", text: if n == 7 { "zeppelinword" } else { "other words" }, ..Doc::default() });
    }
    put(&mut engine, &Doc { n: 50, title: "kept", text: "airshipword", ..Doc::default() });
    engine.commit().unwrap();
    assert!(holds(&engine, "zeppelinword"));
    put(&mut engine, &Doc { n: 7, title: "filler", text: "", ..Doc::default() });
    put(&mut engine, &Doc { n: 50, title: "kept renamed", text: "airshipword", ..Doc::default() });
    engine.commit().unwrap();
    assert!(found(&mut engine, &words(&["zeppelinword"], false), &Filter::All).is_empty());
    assert!(holds(&engine, "zeppelinword"));
    assert_eq!(engine.compact_pending().len(), 1);
    let step = engine.merge_step().unwrap().unwrap();
    assert!(step.compaction);
    assert!(!holds(&engine, "zeppelinword"));
    assert!(holds(&engine, "airshipword"));
    assert!(engine.compact_pending().is_empty());
    assert_eq!(found(&mut engine, &words(&["airshipword"], false), &Filter::All), ids(&[50]));
    engine.set_merge_limits(1 << 20, 1 << 30);
    engine.remove(&id(50)).unwrap();
    engine.commit().unwrap();
    assert!(!holds(&engine, "airshipword"));
}

#[test]
fn replaced_or_removed_details_leave_the_files_once_their_segment_compacts() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    engine.set_merge_limits(0, 1 << 30);
    for n in 1..=40 {
        put(&mut engine, &Doc { n, title: "filler", details: if n == 7 { "lentilword" } else { "" }, kind: if n == 7 { "recipe" } else { "" }, ..Doc::default() });
    }
    put(&mut engine, &Doc { n: 50, title: "kept", details: "kettleword", kind: "product", ..Doc::default() });
    put(&mut engine, &Doc { n: 51, title: "moved", details: "lampword", kind: "product", ..Doc::default() });
    engine.commit().unwrap();
    put(&mut engine, &Doc { n: 7, title: "filler", ..Doc::default() });
    put(&mut engine, &Doc { n: 50, title: "kept renamed", details: "kettleword", kind: "product", ..Doc::default() });
    engine.commit().unwrap();
    assert!(holds(&engine, "lentilword"));
    assert_eq!(engine.compact_pending().len(), 1);
    assert!(engine.merge_step().unwrap().unwrap().compaction);
    assert!(!holds(&engine, "lentilword"));
    assert!(holds(&engine, "kettleword"));
    put(&mut engine, &Doc { n: 51, title: "moved", details: "bulbword", kind: "product", ..Doc::default() });
    engine.commit().unwrap();
    assert_eq!(engine.compact_pending().len(), 1);
    engine.merge_step().unwrap().unwrap();
    assert!(!holds(&engine, "lampword"));
    engine.remove(&id(50)).unwrap();
    engine.commit().unwrap();
    assert_eq!(engine.compact_pending().len(), 1);
    engine.merge_step().unwrap().unwrap();
    assert!(!holds(&engine, "kettleword"));
    assert_eq!(found(&mut engine, &words(&["bulbword"], false), &Filter::All), ids(&[51]));
}

#[test]
fn single_document_commits_merge_small_segments_inline() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    for n in 1..=60 {
        put(&mut engine, &Doc { n, title: "saved one at a time", ..Doc::default() });
        let info = engine.commit().unwrap();
        assert!(info.segments < 10, "{} segments after {n} commits", info.segments);
    }
    assert_eq!(engine.docs(), 60);
    assert_eq!(engine.merges_left(), 0);
    assert_eq!(engine.merge_all().map(|_| engine.stats().unwrap().segments.len()).unwrap(), 1);
}

#[test]
fn a_merge_too_large_for_a_commit_waits_for_a_step() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    engine.set_merge_limits(10, 1 << 30);
    for batch in 0..8 {
        for n in 0..20 {
            put(&mut engine, &Doc { n: batch * 100 + n + 1, title: "batch", ..Doc::default() });
        }
        engine.commit().unwrap();
    }
    assert_eq!(engine.stats().unwrap().segments.len(), 8);
    assert!(engine.merges_left() > 0);
    let step = engine.merge_step().unwrap().unwrap();
    assert_eq!((step.segments, step.docs, step.compaction), (8, 160, false));
    assert!(engine.merge_step().unwrap().is_none());
    assert_eq!(engine.docs(), 160);
}

fn segment_sizes(store: &MemStore, engine: &Engine<MemStore>) -> Vec<u64> {
    let names = store.names();
    engine
        .stats()
        .unwrap()
        .segments
        .iter()
        .map(|segment| {
            names.iter().filter(|name| name.starts_with(&segment.id)).map(|name| store.size(store.find(name).unwrap())).sum()
        })
        .collect()
}

#[test]
fn a_merge_step_reads_at_most_its_limit_and_larger_segments_stay_apart() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    engine.set_merge_limits(0, 1 << 30);
    for batch in 0..8 {
        for n in 0..20 {
            put(&mut engine, &Doc { n: batch * 100 + n + 1, title: "batch", text: "many words of page text about airships and zeppelins over the sea", ..Doc::default() });
        }
        engine.commit().unwrap();
    }
    let sizes = segment_sizes(&store, &engine);
    assert_eq!(sizes.len(), 8);
    let mut sorted = sizes.clone();
    sorted.sort();
    let limit = sorted[..3].iter().sum::<u64>();
    engine.set_merge_limits(0, limit);
    let step = engine.merge_step().unwrap().unwrap();
    assert_eq!(step.segments, 3);
    assert!(step.bytes <= limit, "{} bytes over the limit of {limit}", step.bytes);
    while engine.merge_step().unwrap().is_some() {}
    assert_eq!(engine.merges_left(), 0);
    let after = segment_sizes(&store, &engine);
    assert!(after.len() > 1 && after.len() < 8, "{after:?}");
    assert_eq!(engine.docs(), 160);
}

#[test]
fn search_requests_parse_strictly() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    library(&mut engine);
    let reply = api::search(&mut engine, &json!({"words": ["plan"], "prefix": true, "filter": {"type": "tag", "tag": "plan"}, "offset": 1, "limit": 1}).to_string()).unwrap();
    let reply: Value = serde_json::from_str(&reply).unwrap();
    assert_eq!(reply["matches"], 3);
    assert_eq!(reply["ids"].as_array().unwrap().len(), 1);
    assert!(api::search(&mut engine, &json!({"words": [], "prefix": false, "filter": {"type": "all"}, "offset": 0}).to_string()).is_err());
}


fn page_of(n: u64, words: u64) -> &'static str {
    let text: Vec<&str> = (0..words).map(|i| if (i + n).is_multiple_of(5) { "common" } else { "filler" }).collect();
    Box::leak(text.join(" ").into_boxed_str())
}

#[test]
fn merges_leave_every_score_and_the_order_as_they_were() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    engine.set_merge_limits(0, 1 << 30);
    for batch in 0..6 {
        for i in 0..100 {
            let n: u64 = batch * 100 + i + 1;
            let long = n.is_multiple_of(3);
            put(&mut engine, &Doc { n, created: n, title: if n.is_multiple_of(4) { "common title" } else { "title" }, text: page_of(n, if long { 400 } else { 5 + n % 23 }), ..Doc::default() });
        }
        engine.commit().unwrap();
    }
    for n in (3..=600u64).step_by(3) {
        put(&mut engine, &Doc { n, created: n, title: if n.is_multiple_of(4) { "common title" } else { "title" }, text: page_of(n, 5 + n % 11), ..Doc::default() });
    }
    engine.commit().unwrap();
    let query = words(&["common"], false);
    let before = engine.scored(&query, &Filter::All).unwrap();
    assert_eq!(before.len(), 600);
    let first = engine.search(&query, &Filter::All, Sort::Best, 0, 200).unwrap().0;
    let mut steps = 0;
    while engine.merge_step().unwrap().is_some() {
        steps += 1;
    }
    assert!(steps > 0);
    assert!(engine.stats().unwrap().segments.iter().all(|segment| segment.deleted == 0));
    assert_eq!(engine.scored(&query, &Filter::All).unwrap(), before);
    let second = engine.search(&query, &Filter::All, Sort::Best, 200, 200).unwrap().0;
    let read: Vec<String> = first.into_iter().chain(second).collect();
    let expected: Vec<String> = before[..400].iter().map(|(id, _)| id.clone()).collect();
    assert_eq!(read, expected);
}

#[test]
fn errors_from_unreadable_files_count_as_damage_and_malformed_requests_do_not() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    library(&mut engine);
    let malformed = api::search(&mut engine, &json!({"words": [], "prefix": false, "filter": {"type": "nope"}, "offset": 0, "limit": 1}).to_string()).unwrap_err();
    assert!(!malformed.is_damage(), "{malformed}");
    assert!(!api::rank(&mut engine, &json!({"words": ["plan"], "prefix": false, "filter": {"type": "all"}, "id": "not an id"}).to_string()).unwrap_err().is_damage());
    for name in store.names().into_iter().filter(|name| name.ends_with(".term")) {
        let id = store.find(&name).unwrap();
        let size = store.size(id);
        store.write(id, size / 4, &vec![0x5a; (size / 2) as usize]).unwrap();
    }
    let mut reopened = open(&store);
    let failed = api::search(&mut reopened, &json!({"words": ["plan"], "prefix": false, "filter": {"type": "all"}, "offset": 0, "limit": 10}).to_string()).unwrap_err();
    assert!(failed.is_damage(), "{failed}");
}

#[test]
fn details_filter_by_type_price_and_rating_and_search_below_the_title_across_segments() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    put(&mut engine, &Doc { n: 1, title: "weeknight dinner", kind: "recipe", details: "lentil soup lentils cumin jane doe", rating: Some(4.5), ..Doc::default() });
    engine.commit().unwrap();
    put(&mut engine, &Doc { n: 2, title: "kettle", kind: "product", details: "steel kettle acme", price: Some(49.99), rating: Some(3.0), ..Doc::default() });
    engine.commit().unwrap();
    put(&mut engine, &Doc { n: 3, title: "lentils", kind: "article", details: "jane doe", authors: vec!["jane doe"], ..Doc::default() });
    put(&mut engine, &Doc { n: 6, title: "a post", kind: "post", details: "wren", authors: vec!["wren", "wren hollis"], ..Doc::default() });
    put(&mut engine, &Doc { n: 4, title: "blender", kind: "product", details: "acme", price: Some(129.0), ..Doc::default() });
    put(&mut engine, &Doc { n: 5, title: "plain page", ..Doc::default() });
    engine.commit().unwrap();
    for merged in [false, true] {
        let all = Filter::All;
        let kind = |kind: &str| Filter::Kind { kind: kind.into() };
        let price = |min: Option<f64>, max: Option<f64>, exclusive: bool| Filter::Price { min, max, exclusive };
        let mut sorted = |filter: &Filter| {
            let mut found = found(&mut engine, &words(&[], false), filter);
            found.sort();
            found
        };
        assert_eq!(sorted(&kind("recipe")), ids(&[1]));
        assert_eq!(sorted(&kind("product")), ids(&[2, 4]));
        assert_eq!(sorted(&Filter::HasDetails), ids(&[1, 2, 3, 4, 6]));
        assert_eq!(sorted(&Filter::Author { author: "wren".into() }), ids(&[6]));
        assert_eq!(sorted(&Filter::Author { author: "jane doe".into() }), ids(&[3]));
        assert_eq!(sorted(&Filter::Author { author: "jane".into() }), Vec::<String>::new());
        assert_eq!(sorted(&price(None, Some(50.0), true)), ids(&[2]));
        assert_eq!(sorted(&price(Some(129.0), None, false)), ids(&[4]));
        assert_eq!(sorted(&price(Some(129.0), None, true)), Vec::<String>::new());
        assert_eq!(sorted(&price(Some(49.99), Some(49.99), false)), ids(&[2]));
        assert_eq!(sorted(&price(None, None, false)), ids(&[2, 4]));
        assert_eq!(sorted(&Filter::Rating { min: Some(4.0), max: None, exclusive: false }), ids(&[1]));
        assert_eq!(sorted(&Filter::Not { filter: Box::new(Filter::HasDetails) }), ids(&[5]));
        assert_eq!(found(&mut engine, &words(&["lentils"], false), &all), ids(&[3, 1]));
        assert_eq!(found(&mut engine, &words(&["cumin"], false), &all), ids(&[1]));
        let mut acme = found(&mut engine, &words(&["acme"], false), &all);
        acme.sort();
        assert_eq!(acme, ids(&[2, 4]));
        let reply: Value = serde_json::from_str(&api::counts(&engine, &json!({"words": [], "prefix": false, "filter": {"type": "all"}, "terms": [{"field": "kind"}]}).to_string()).unwrap()).unwrap();
        assert_eq!(reply["terms"][0]["buckets"], json!([["product", 2], ["article", 1], ["post", 1], ["recipe", 1]]));
        if !merged {
            engine.merge_all().unwrap();
        }
    }
}

fn similar(engine: &mut Engine<MemStore>, request: Value) -> Value {
    serde_json::from_str(&api::similar(engine, &request.to_string()).unwrap()).unwrap()
}

fn similar_library(engine: &mut Engine<MemStore>) {
    let docs = [
        Doc { n: 1, created: 10, title: "sourdough bread starter", text: "flour water starter levain crumb oven", tags: vec!["baking", "bread"], site: "breadblog.net", ..Doc::default() },
        Doc { n: 2, created: 20, title: "focaccia with olive oil", text: "flour dough oven olive levain", tags: vec!["baking"], site: "breadblog.net", kind: "recipe", ..Doc::default() },
        Doc { n: 3, created: 30, title: "rye bread crumb", text: "rye flour levain crumb", tags: vec!["baking", "bread"], site: "example.com", ..Doc::default() },
        Doc { n: 4, created: 40, title: "borrow checker lifetimes", text: "rust borrow lifetime trait cargo", tags: vec!["rust"], site: "example.com", ..Doc::default() },
        Doc { n: 5, created: 50, archived: true, title: "async rust tokio", text: "rust tokio async cargo", tags: vec!["rust", "async"], site: "example.com", ..Doc::default() },
        Doc { n: 6, created: 60, title: "untagged levain notes", text: "levain flour", site: "breadblog.net", ..Doc::default() },
    ];
    for doc in &docs {
        put(engine, doc);
    }
    engine.commit().unwrap();
}

#[test]
fn similar_finds_the_bookmarks_whose_text_is_alike_and_their_tags() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    similar_library(&mut engine);
    let request = json!({
        "terms": [["levain", 1.0], ["crumb", 1.0], ["flour", 1.0], ["bread", 2.0], ["rust", 0.0]],
        "filter": {"type": "all"},
        "exclude": [id(1)],
        "keep": 10,
        "hits": 10,
        "site": "breadblog.net",
        "kind": "recipe",
        "keywords": ["bread", "pastry", "bread"]
    });
    let reply = similar(&mut engine, request.clone());
    assert_eq!(reply["docs"], 5);
    assert_eq!(reply["tagged"], 4);
    assert!(!reply["terms"].as_array().unwrap().contains(&json!("rust")));
    let hits = reply["hits"].as_array().unwrap();
    assert_eq!(hits[0][0], json!(id(3)));
    assert_eq!(hits[0][2], json!(["baking", "bread"]));
    let found: Vec<&str> = hits.iter().map(|hit| hit[0].as_str().unwrap()).collect();
    assert!(!found.contains(&id(1).as_str()));
    assert!(!found.contains(&id(4).as_str()));
    let scores: Vec<f64> = hits.iter().map(|hit| hit[1].as_f64().unwrap()).collect();
    assert!(scores.windows(2).all(|pair| pair[0] >= pair[1]));
    assert_eq!(reply["site"], json!({"docs": 2, "tagged": 1, "tags": [["baking", 1]]}));
    assert_eq!(reply["kind"], json!({"docs": 1, "tagged": 1, "tags": [["baking", 1]]}));
    assert_eq!(reply["keywords"], json!([["bread", 1]]));
    assert_eq!(similar(&mut engine, request), reply);
}

#[test]
fn similar_counts_a_term_the_asked_bookmark_lacks_at_its_full_frequency() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    similar_library(&mut engine);
    let reply = similar(&mut engine, json!({"terms": [["olive", 1.0]], "filter": {"type": "all"}, "exclude": [id(1)], "keep": 5, "hits": 5}));
    assert_eq!(reply["terms"], json!(["olive"]));
    assert_eq!(reply["hits"].as_array().unwrap().iter().map(|hit| hit[0].clone()).collect::<Vec<_>>(), vec![json!(id(2))]);
    let alone = similar(&mut engine, json!({"terms": [["starter", 1.0]], "filter": {"type": "all"}, "exclude": [id(1)], "keep": 5, "hits": 5}));
    assert_eq!(alone["terms"], json!([]));
}

#[test]
fn similar_counts_only_the_candidates_a_filter_leaves() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    similar_library(&mut engine);
    let reply = similar(
        &mut engine,
        json!({"terms": [["cargo", 1.0], ["rust", 1.0]], "filter": {"type": "saved", "before": 45.0}, "exclude": [], "keep": 5, "hits": 5, "site": "example.com", "keywords": ["async"]}),
    );
    assert_eq!(reply["docs"], 4);
    assert_eq!(reply["hits"].as_array().unwrap().iter().map(|hit| hit[0].clone()).collect::<Vec<_>>(), vec![json!(id(4))]);
    assert_eq!(reply["keywords"], json!([]));
    let all = similar(&mut engine, json!({"terms": [["tokio", 1.0]], "filter": {"type": "all"}, "keep": 5, "hits": 5}));
    assert_eq!(all["hits"][0][0], json!(id(5)));
}

#[test]
fn similar_answers_empty_and_hostile_requests_without_matches() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    let empty = similar(&mut engine, json!({"terms": [["levain", 1.0]], "filter": {"type": "all"}, "keep": 5, "hits": 5, "site": "breadblog.net"}));
    assert_eq!(empty, json!({"docs": 0, "tagged": 0, "terms": [], "hits": [], "site": {"docs": 0, "tagged": 0, "tags": []}, "kind": {"docs": 0, "tagged": 0, "tags": []}, "keywords": []}));
    put(&mut engine, &Doc { n: 1, title: "levain", text: "levain flour", tags: vec!["baking"], site: "breadblog.net", ..Doc::default() });
    engine.commit().unwrap();
    let one = similar(&mut engine, json!({"terms": [["levain", 1.0]], "filter": {"type": "all"}, "exclude": [id(1)], "keep": 5, "hits": 5, "site": "breadblog.net", "keywords": ["baking"]}));
    assert_eq!(one["docs"], 0);
    assert_eq!(one["hits"], json!([]));
    assert_eq!(one["site"]["docs"], 0);
    assert_eq!(one["keywords"], json!([]));
    for terms in [json!([]), json!([["", 1.0]]), json!([["\u{0}", 1.0], ["a b", 1.0], ["levain", -1.0], ["levain", 0.0]]), json!([["levain", 1e308], ["levain", 1e308]])] {
        let reply = similar(&mut engine, json!({"terms": terms, "filter": {"type": "all"}, "keep": 5, "hits": 0}));
        assert_eq!(reply["hits"], json!([]));
    }
    let none = similar(&mut engine, json!({"terms": [["levain", 1.0]], "filter": {"type": "all"}, "keep": 0, "hits": 5}));
    assert_eq!(none["terms"], json!([]));
    let wide = similar(&mut engine, json!({"terms": [["levain", 1.0]], "filter": {"type": "all"}, "keep": usize::MAX, "hits": 1_000_000}));
    assert_eq!(wide["hits"].as_array().unwrap().len(), 1);
    assert!(api::similar(&mut engine, &json!({"terms": [], "filter": {"type": "all"}, "exclude": ["nope"], "keep": 1, "hits": 1}).to_string()).is_err());
    assert!(api::similar(&mut engine, &json!({"terms": [], "filter": {"type": "all"}, "keep": 1, "hits": 1, "extra": true}).to_string()).is_err());
}

#[test]
fn a_term_half_the_library_holds_tells_nothing() {
    use crate::similar::telling;
    assert_eq!(telling(1.0, 0.0, 100), 0.0);
    assert_eq!(telling(1.0, 50.0, 100), 0.0);
    assert!(telling(1.0, 49.0, 100) > 0.0);
    assert!(telling(1.0, 3.0, 4) > 0.0);
    assert!(telling(1.0, 1.0, 4) > telling(1.0, 3.0, 4));
    assert!(telling(2.0, 1.0, 4) > telling(1.0, 1.0, 4));
}

#[test]
fn a_term_only_the_bookmark_itself_holds_tells_nothing() {
    let store = Arc::new(MemStore::default());
    let mut engine = open(&store);
    similar_library(&mut engine);
    put(&mut engine, &Doc { n: 7, created: 70, title: "country loaf", text: "levain zqxone zqxtwo zqxthree", ..Doc::default() });
    engine.commit().unwrap();
    let request = json!({
        "terms": [["zqxone", 1.0], ["zqxtwo", 1.0], ["zqxthree", 1.0], ["levain", 1.0]],
        "filter": {"type": "all"},
        "exclude": [id(7)],
        "keep": 2,
        "hits": 10
    });
    let reply = similar(&mut engine, request);
    assert_eq!(reply["terms"], json!(["levain"]));
    let found: Vec<&str> = reply["hits"].as_array().unwrap().iter().map(|hit| hit[0].as_str().unwrap()).collect();
    assert_eq!(found.len(), 4);
    assert!(!found.contains(&id(7).as_str()));
}
