# Search engine

bkmrk searches with Tantivy 0.27.0, compiled to WebAssembly in bkmrk's own
crate (`packages/search-engine/crate`). The TypeScript around it
(`packages/search-engine/src`) runs it in a dedicated worker and keeps its
files in the browser's private file system (OPFS).

The index is a cache. Bookmarks, collections, rules, and the log live in
IndexedDB, and the engine rebuilds the index from them whenever it can't use
the files it has. Losing the index costs a rebuild, never data.

What the engine guarantees:

- A request sees every write committed before the engine started on it, except
  while a build runs. Replies then carry `building`.
- The index stores no page text, only its terms. Terms of erased text leave the
  files, and freed bytes are zeroed.
- A merge changes no score and no order.
- A worker stopped at any moment leaves the previous index or the next one,
  never a mix.

`docs/BENCHMARK.md` holds the measurements.

## Index

`crate/src/schema.rs` defines the fields.

- **Text fields:** title, address, notes, tags, page text, and details. Core
  splits text into terms (`searchDocument` and `searchWords`), and the crate
  only splits on spaces. A change to how core makes terms must change
  `SEARCH_TOKENIZER`, which makes every index rebuild.
- **Prefix fields:** each text field has a `_p` twin that holds the 1- and
  2-character prefixes of its terms. Without it, a 1-letter search would read
  every term that starts with the letter.
- **Structured fields:** ids, dates, flags, tags, collections, sites, details
  types, authors, prices, ratings, and the title's sort key. Filters, counts,
  and sorts read the index and never the bookmark records.

A change to the schema or to the write and merge rules must change `FORMAT` in
`crate/src/engine.rs`, which also makes every index rebuild.

## Queries

- **Words.** Every word must match in some field. The last word can match as a
  prefix. Scores are BM25 times the field's boost: title 3, tags 2, details
  1.5, the rest 1. Ties go newest first.
- **Scores count live documents only.** Tantivy's own statistics include
  deleted documents, and it estimates a merged segment's token count, so its
  scores shift when segments merge. The engine counts from the live documents
  instead.
- **Filters.** `packages/core/src/filter.ts` defines `Filter`. The host resolves
  it against IndexedDB before each request: a collection becomes the ids of the
  collections inside it, and a link status becomes a list of bookmark ids. The
  index holds neither the collection tree nor link states.
- **Paging.** A search returns at most 5,000 ids. Each reply names the index's
  `generation`, which changes with every commit, merge, open, and build. A
  search that names an older generation gets `stale` back, and the caller must
  read its pages again from the top, or it can miss or repeat bookmarks.
- **Address bar suggestions** send `opened`. They answer from an index that's
  ready and never start a build.

## Writes

Tantivy's `IndexWriter` starts threads, which this WebAssembly build doesn't
have. The crate writes segments, delete files, merges, and `meta.json` itself
with Tantivy's lower-level public parts. Check these first when upgrading
Tantivy.

- **Catch-up.** Every write to the library adds a row to the `changes` table in
  the same transaction, naming the bookmarks it touched. Before each request,
  the engine indexes the bookmarks named since the last `seq` it stored. It
  deletes only the rows that the state before the newest one covers, because
  opening can fall back to that state.
- **Any code that rewrites a bookmark's indexed data must add a `changes` row**,
  even when it adds no log entry. Expiring page text is one case. Without the
  row, the index never learns of it.
- **Merges.** Small merges (up to 512 KB) run with the commit. Larger ones wait
  for 200 ms without requests and read at most 2 MB each, so they never hold a
  request for long. That limit is why a large library keeps many small
  segments.
- **Erasure.** Deleting a document only marks it, and its terms stay in the
  segment. When page text or details are replaced or removed, the engine marks
  the segment for compaction. Marked segments merge first, whatever their size.
  `engine.browser.test.ts` searches the raw files for erased words.

## Storage

`OpfsStorage` (`src/storage.ts`) keeps every index file inside one OPFS file,
`data`, so opening the index takes three handles however many segments it has.
`state-0.json` and `state-1.json` take turns naming where each file is and its
checksum.

A commit goes in this order:

1. Write the planned locations into the older state file.
2. Write the new files into free space in `data` and flush.
3. Write the new state over the plan. This is the commit point.
4. Zero the space that the new state no longer uses.

Space becomes free only after step 3, so a commit cut short leaves the previous
index whole. The plan in step 1 tells the next open which bytes to zero.

Opening reads every file to check its checksum. Damaged term data can otherwise
give a wrong answer with no error.

## Staleness and damage

The host rebuilds the index when:

- there is none (`missing`);
- its format or tokenizer version isn't the code's (`incompatible`);
- a checksum fails, Tantivy can't read the files, or the WebAssembly module
  trapped (`damaged`);
- it was built from another database, or it holds writes the database lost
  (`stale`).

Tantivy errors that point to unreadable files also start a rebuild. If the
rebuilt index fails the same way, the request fails and nothing rebuilds again,
which prevents a loop. An error in the request itself, such as a malformed
query, never starts a rebuild.

A trap ends the module for good. The client ends the worker, and the next one
rebuilds.

## Builds

A library of up to 2,000 bookmarks builds before the first reply. A larger one
builds in 30 ms turns between requests. Until it finishes, searches answer from
the part already committed, with `building` set.

Each commit saves the build's cursor, so a stopped worker resumes where it left
off. WebAssembly memory never shrinks, so after a large build the client ends
the worker to release it.

## Where it runs

Synchronous OPFS access handles exist only in dedicated workers.

- **Chrome:** the service worker can't start a worker, so the offscreen document
  starts it (`OffscreenEngine`, `apps/extension/lib/search.ts`).
- **Firefox:** the event page starts the worker (`WorkerEngine`), and the worker
  ends with it. The next request opens the files again.

Only one worker can hold the files. The background is the engine's only client,
and pages search through it.

### Offscreen document lifecycle

- The background creates the document on the first engine request or rule run.
  It outlives service worker restarts.
- It closes after 10 minutes without work, unless a build or merges are left.
- It also embeds the page where rules run. A rule that has to be stopped can
  close the document, and the engine with it. The next request opens a new one,
  and a build resumes from its cursor.

## Shipping and review

`packages/search-engine/pkg/` holds the built module and is checked in.

| Command | What it does |
|---|---|
| `pnpm build:engine` | Builds the module into `pkg/`; run it after changing the crate |
| `pnpm verify:engine` | Rebuilds the module and fails unless every file matches `pkg/` |
| `pnpm test:engine` | Runs the crate's Rust tests |
| `pnpm verify:sources` | Builds the module again from the Firefox sources package |

`crate/rust-toolchain.toml` pins Rust, and `scripts/build.ts` names the
`wasm-bindgen` version.

Mozilla requires reviewable source for generated code and unmodified releases
of third-party libraries. The sources
package holds the crate and `Cargo.lock`, and cargo fetches the dependencies
from crates.io. Tantivy itself must stay unmodified.

## Why the index is separate from the library

SQLite could hold the bookmarks as well as the index, but its fast browser
storage needs the same dedicated worker. In Chrome, every save would then
depend on the offscreen document starting. With a separate index, a failure
there costs search, and saves go on.

## Alternatives

SQLite's FTS5, from `@sqlite.org/sqlite-wasm` on its `opfs-sahpool` storage, is
the fallback. It would replace Tantivy if Mozilla's review doesn't accept the
Rust build, or if a Tantivy release breaks the crate's writer with no fix. It
runs in the same worker and needs no build from source.

SQLite passed the speed and memory thresholds at 50,000 bookmarks with page
text. We chose Tantivy because, in the same comparison:

| | SQLite FTS5 | Tantivy |
|---|---|---|
| Index on disk | 834 MB | 86–102 MB |
| Build | 131–162 s | 42–56 s |
| Slowest query class, p95 | 62.3 ms | 16.3 ms |
| 1-letter last word | Matches whole words only | Matches as a prefix |
| Title matches in the top results, one-word queries | 0.72 | 1.0 |
| Module | 1.54 MB | 4.6 MB |

These figures come from a prototype. `docs/BENCHMARK.md` measures the engine
that ships.

If you build the fallback, start from these settings: `content=''`,
`contentless_delete=1`, `detail=full`, `prefix='2 3'`, `tokenize='ascii'`, fed
the same terms. A 1-letter prefix index misses the 100 ms threshold, at 163 ms.
`detail=column` takes a third of the disk but ranks far fewer title matches
first.

Others we ruled out:

| Option | Why not |
|---|---|
| MiniSearch, Lunr, Orama | The whole index sits in memory |
| sql.js, PGlite on IndexedDB | The whole database sits in memory |
| `wa-sqlite` | No FTS5 in the release, and a custom build is a modified library under Mozilla's policy |
| `@journeyapps/wa-sqlite` on IndexedDB | Took 137.5 s to index 2,000 bookmarks; with settings that sped it up, it failed after a service worker restart |
| SQLocal, `@tursodatabase/database-wasm`, absurd-sql | Need `SharedArrayBuffer` or cross-origin isolation, which Firefox extensions lack |
| DuckDB-WASM | 35.9 MB, and it loads its full-text extension from a server |
| FlexSearch | Its IndexedDB storage fails in workers |
| `summa-wasm` (Tantivy) | Doesn't merge segments in WebAssembly |
| Stork, Pagefind | No incremental writes |
| Our own inverted index in IndexedDB | 56 million rows for 50,000 bookmarks |

## Not verified

- Text from real pages, libraries over 50,000 bookmarks, and Firefox for
  Android.
- Behavior under storage pressure, or when the browser evicts OPFS.
- Power loss during a commit. The tests stop workers and damage files, but
  surviving a power loss depends on the browser's `flush`.
- SQLite with filters, counts, and paging. The comparison ran only its text
  queries.
