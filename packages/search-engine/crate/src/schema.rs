use std::collections::HashSet;

use tantivy::schema::{Field, IndexRecordOption, NumericOptions, Schema, TextFieldIndexing, TextOptions, FAST, STRING};

pub const TEXT_FIELDS: [(&str, f32); 6] = [("title", 3.0), ("address", 1.0), ("notes", 1.0), ("tags", 2.0), ("text", 1.0), ("details", 1.5)];

/// The tokenizer of the text fields: terms arrive split and processed by
/// JavaScript, joined by spaces.
pub const TERMS: &str = "terms";

#[derive(Clone, Copy)]
pub struct TextField {
    pub field: Field,
    /// The distinct 1- and 2-character prefixes of the field's terms, so a
    /// 1- or 2-character last word reads one posting list per field instead
    /// of every term that starts with it.
    pub prefixes: Field,
    pub boost: f32,
}

#[derive(Clone)]
pub struct Fields {
    pub id: Field,
    pub id_high: Field,
    pub id_low: Field,
    /// Save time and change time, in milliseconds since the Unix epoch.
    pub created: Field,
    pub changed: Field,
    pub archived: Field,
    pub starred: Field,
    pub has_text: Field,
    pub has_notes: Field,
    pub has_tags: Field,
    /// A number made of the page text's length and hash, 0 without text, so
    /// an update can tell that it replaces or removes text.
    pub text_mark: Field,
    /// A hash of the details' terms, 0 without any, so an update can tell that it replaces or removes them.
    pub details_mark: Field,
    pub tag: Field,
    pub collection: Field,
    pub site: Field,
    pub title_key: Field,
    pub kind: Field,
    pub has_details: Field,
    pub author: Field,
    pub price: Field,
    pub rating: Field,
    /// The site and every domain it is under, label by label (`docs.example.com`, `example.com`, `com`), as exact terms.
    pub domain: Field,
    pub text: Vec<TextField>,
}

pub fn schema() -> Schema {
    let mut builder = Schema::builder();
    builder.add_text_field("id", STRING);
    builder.add_u64_field("id_high", FAST);
    builder.add_u64_field("id_low", FAST);
    let ranged = NumericOptions::default().set_fast().set_indexed();
    builder.add_u64_field("created", ranged.clone());
    builder.add_u64_field("changed", ranged.clone());
    builder.add_u64_field("archived", ranged.clone());
    builder.add_u64_field("starred", ranged.clone());
    builder.add_u64_field("has_text", ranged.clone());
    builder.add_u64_field("has_notes", ranged.clone());
    builder.add_u64_field("has_tags", ranged.clone());
    builder.add_u64_field("has_details", ranged.clone());
    builder.add_f64_field("price", ranged.clone());
    builder.add_f64_field("rating", ranged);
    builder.add_u64_field("text_mark", FAST);
    builder.add_u64_field("details_mark", FAST);
    builder.add_text_field("tag", STRING | FAST);
    builder.add_text_field("collection", STRING | FAST);
    builder.add_text_field("site", STRING | FAST);
    builder.add_text_field("domain", STRING);
    builder.add_text_field("title_key", FAST);
    builder.add_text_field("kind", STRING | FAST);
    builder.add_text_field("author", STRING);
    let text = TextOptions::default().set_indexing_options(TextFieldIndexing::default().set_tokenizer(TERMS).set_index_option(IndexRecordOption::WithFreqs));
    let prefix = TextOptions::default().set_indexing_options(TextFieldIndexing::default().set_tokenizer(TERMS).set_index_option(IndexRecordOption::Basic).set_fieldnorms(false));
    for (name, _) in TEXT_FIELDS {
        builder.add_text_field(name, text.clone());
        builder.add_text_field(&format!("{name}_p"), prefix.clone());
    }
    builder.build()
}

impl Fields {
    pub fn of(schema: &Schema) -> tantivy::Result<Fields> {
        let get = |name: &str| schema.get_field(name);
        Ok(Fields {
            id: get("id")?,
            id_high: get("id_high")?,
            id_low: get("id_low")?,
            created: get("created")?,
            changed: get("changed")?,
            archived: get("archived")?,
            starred: get("starred")?,
            has_text: get("has_text")?,
            has_notes: get("has_notes")?,
            has_tags: get("has_tags")?,
            text_mark: get("text_mark")?,
            details_mark: get("details_mark")?,
            tag: get("tag")?,
            collection: get("collection")?,
            site: get("site")?,
            domain: get("domain")?,
            title_key: get("title_key")?,
            kind: get("kind")?,
            has_details: get("has_details")?,
            author: get("author")?,
            price: get("price")?,
            rating: get("rating")?,
            text: TEXT_FIELDS
                .iter()
                .map(|(name, boost)| Ok(TextField { field: get(name)?, prefixes: get(&format!("{name}_p"))?, boost: *boost }))
                .collect::<tantivy::Result<_>>()?,
        })
    }
}

pub fn short_prefixes(terms: &str) -> String {
    let mut seen = HashSet::new();
    let mut out: Vec<&str> = Vec::new();
    for term in terms.split(' ') {
        let mut ends = term.char_indices().map(|(i, c)| i + c.len_utf8());
        for end in ends.by_ref().take(2) {
            let prefix = &term[..end];
            if seen.insert(prefix) {
                out.push(prefix);
            }
        }
    }
    out.join(" ")
}

pub fn domains(site: &str) -> impl Iterator<Item = &str> {
    std::iter::once(site).chain(site.match_indices('.').map(move |(i, _)| &site[i + 1..])).filter(|domain| !domain.is_empty())
}

pub fn parse_id(id: &str) -> Option<(u64, u64)> {
    let bytes = id.as_bytes();
    if bytes.len() != 36 || [8, 13, 18, 23].iter().any(|&i| bytes[i] != b'-') {
        return None;
    }
    let mut value: u128 = 0;
    for (i, &byte) in bytes.iter().enumerate() {
        if [8, 13, 18, 23].contains(&i) {
            continue;
        }
        let digit = match byte {
            b'0'..=b'9' => byte - b'0',
            b'a'..=b'f' => byte - b'a' + 10,
            _ => return None,
        };
        value = (value << 4) | digit as u128;
    }
    Some(((value >> 64) as u64, value as u64))
}

pub fn format_id(high: u64, low: u64) -> String {
    let hex = format!("{:016x}{:016x}", high, low);
    format!("{}-{}-{}-{}-{}", &hex[0..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..32])
}
