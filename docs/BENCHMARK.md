# Search benchmark

Search speed and memory with 50,000 generated bookmarks, measured in the built extension. `docs/SEARCH-ENGINE.md` describes the engine.

| Threshold | Chromium | Firefox, with page text |
|---|---|---|
| Every query, filter, count, and page: p95 under 100 ms | Pass | Fails for three-word queries (122 ms) and 3-letter prefixes (113 ms); the rest pass |
| First search after a restart: under 2 s | Pass | Pass |
| Extension process: under 300 MB of private memory | Pass | Pass |
| Tag suggestions for one bookmark: p95 under 150 ms | Pass, with page text | Not measured |

Query times are round trips from an extension page to the engine and back. "Engine" is the engine's own share. Load is the machine's 1-minute load average when the run started; a higher load slows a run.

## Reproduce

From the repository root, with Node and pnpm at the versions in `mise.toml`:

```sh
pnpm bench --out chromium-text.json                       # 50,000 bookmarks with page text
pnpm bench --no-text --out chromium-notext.json           # titles and addresses only
pnpm bench:firefox --size 50000 --out firefox-text.json   # Firefox, 50,000 with page text
pnpm bench --size 3000                                    # about a minute
```

Each run builds its own extension, starts a browser on a new profile, and prints the results as JSON and a table. `--seed N` draws another corpus.

## Chromium at 50,000 bookmarks

Measured 2026-11-27 and 2026-11-28. Times are p95. The runs with page text measure a build that checks every file's checksum when it opens the index; the runs without page text measure a build that doesn't.

| Threshold | With page text, runs 1 / 2 (load 12.7 / 6.2) | Without page text, runs 1 / 2 (load 1.7 / 1.6) | |
|---|---|---|---|
| One-word query | 33.5 / 29.8 ms (engine 30.0 / 27.6) | 5.1 / 5.4 ms | Pass |
| Three-word query | 67.0 / 64.7 ms (engine 63.4 / 62.5) | 6.5 / 6.2 ms | Pass |
| 1-letter prefix | 43.5 / 37.5 ms | 6.5 / 7.0 ms | Pass |
| 2-letter prefix | 39.8 / 35.6 ms | 5.4 / 5.9 ms | Pass |
| 3-letter prefix | 53.9 / 57.7 ms (engine 50.6 / 55.4) | 5.7 / 5.8 ms | Pass |
| Empty query, the newest 200 | 1.6 / 4.7 ms | 5.8 / 6.3 ms | Pass |
| Filters: a tag; a collection with the ones inside it; the newest tenth of save times; a tag and not archived; the manager's collection view | 2.4–9.3 ms alone, 2.6–7.8 ms with a word, over both runs | 3.6–6.6 ms, 3.9–5.2 ms | Pass |
| Counts: the sidebar's | 36.2 / 36.4 ms | 20.4 / 18.8 ms | Pass |
| Counts: top 20 tags and sites with distinct counts, and months; of every bookmark / of a word's matches | 21.9 / 22.2 ms; 24.0 / 27.1 ms | 13.6 / 13.3 ms; 6.6 / 5.2 ms | Pass |
| Counts: collections with the ones inside each | 9.6 / 9.2 ms | 7.8 / 6.8 ms | Pass |
| Deep pages: 200 ids at offset 10,000 and 49,800, of every bookmark and of a word's matches | 1.5–2.5 ms | 3.5–6.8 ms | Pass |
| First search after the service worker stops | 32.5 / 34.5 ms | 14.7 / 15.1 ms | Pass |
| First search after the offscreen document closes | 497.1 / 476.4 ms (engine open 412.8 / 388.7, which checks every file's checksum) | 74.6 / 75.4 ms | Pass |
| First search after a browser restart | 464.3 / 471.2 ms | 83.0 / 80.2 ms | Pass |
| Peak private memory through the build and its merges, in a fresh browser | 244.4 / 242.6 MB | 186.4 / 176.6 MB | Pass |
| Private memory loaded, after every step above | 187.1 / 187.2 MB | 141.7 / 127.6 MB | Pass |

Tag suggestions, measured 2026-12-06 with page text (load 1.8): p50 134.6, p95 140.3, and max 146.4 ms over 100 bookmarks, with the engine's p95 at 136.4 ms.

Other measurements in the same runs:

| Measurement | With page text, runs 1 / 2 | Without page text, runs 1 / 2 |
|---|---|---|
| Seeding / IndexedDB on disk | 47.8 / 40.3 s; 816 MB | 18.1 / 26.0 s; 158.6 MB |
| Build: until a search finds the index whole | 60.7 / 63.9 s | 4.5 / 4.8 s |
| Build: searches every 250 ms during it, p50 / p95 / max | 46.7 / 96.2 / 135.4, 42.5 / 90.9 / 116.6 ms (181 and 196 searches) | 4.6 / 103.1 / 103.1, 3.5 / 104.4 / 104.4 ms (17 and 18) |
| Build: longest turn between requests / longest commit | 107.3 / 66.1, 106.6 / 75.1 ms | 64.7 / 54.5, 62.8 / 53.1 ms |
| Build: engine memory at most | 24.1 / 24.1 MB | 20.1 / 20.1 MB |
| Index files / segments after the merges | 212.2 MB / 170, 212.3 MB / 170 | 10.3 MB / 10 |
| Idle merge steps after the build / longest step | 162 / 138, 162 / 118 ms | 2 / 103, 2 / 113 ms |
| Every id of the empty query, as Ctrl+A reads it in calls of 5,000 | 70.0–84.4, 72.5–82.1 ms | 64.5–87.4, 68.9–81.2 ms |
| Save a bookmark with 1,500 words until a search finds it, three saves | 107.3 / 39.9 / 37.6, 94.8 / 35.6 / 37.0 ms | 34.7 / 16.7 / 18.7, 30.3 / 16.7 / 17.7 ms |
| Edit a title until a search finds it | 40.8 / 40.1 ms | 17.3 / 16.8 ms |
| Engine memory loaded / files it holds in memory | 22.4 / 2.9, 21.9 / 2.9 MB | 19.5 / 1.9 MB |
| Private memory after a browser restart and the first search | 71.2 / 76.9 MB | 64.3 / 63.5 MB |
| The manager's first rows: engine running / after a service worker stop | 68.8 / 38.5, 73.9 / 38.5 ms | 66.8 / 41.1, 67.3 / 39.2 ms |

## List sorts at 50,000 bookmarks with page text

Measured 2026-11-28 in Chromium at load 24.8. Times are p95, with the engine's share in parentheses. Every one is under 100 ms.

| Sort | First 200 of every bookmark | Last 200 of every bookmark | First 200 of a word's 11,481 matches | Last 200 of them |
|---|---|---|---|---|
| Best match | 9.9 ms (4.6) | 11.3 ms (8.2) | 43.0 ms (36.0) | 39.3 ms (35.6) |
| Newest saved | 9.1 ms (4.3) | 11.2 ms (7.0) | 32.8 ms (26.6) | 27.4 ms (22.2) |
| Oldest saved | 9.6 ms (4.7) | 14.0 ms (8.2) | 31.2 ms (25.4) | 28.3 ms (25.0) |
| Recently changed | 8.1 ms (4.7) | 13.3 ms (8.6) | 33.3 ms (27.0) | 29.0 ms (24.3) |
| Title A–Z | 10.2 ms (6.1) | 12.8 ms (9.4) | 37.9 ms (26.9) | 28.3 ms (23.0) |
| Site A–Z | 10.3 ms (6.3) | 13.0 ms (9.3) | 32.4 ms (25.8) | 29.1 ms (24.5) |

The manager showed its first rows in 49.7–109.8 ms, depending on the sort. At this load, the query classes measured 50.8–91.1 ms at p95, and the first search after a browser restart took 541.5 ms.

## The manager's first rows with date groups at 3,000 bookmarks

Measured 2026-11-30 in Chromium. A list sorted by date waits for its groups' counts before it shows rows. Two runs without groups (load 6.5 and 3.1), three with (load 5.9, 2.3, and 2.1).

| First rows | Without groups | With groups |
|---|---|---|
| All, newest first, engine running | 111.9, 132.8 ms | 139.0, 155.6, 144.2 ms |
| All, newest first, after a service worker stop | 52.8, 50.4 ms | 50.4, 91.4, 90.6 ms |
| `?sort=` each sort, engine running | 44.7–95.8, 40.2–83.8 ms | 47.7–94.7, 91.9–105.3, 44.2–85.8 ms |

## Firefox at 50,000 bookmarks with page text

Measured 2026-11-27 in Firefox 150.0 at load 1.6. Firefox reports whole milliseconds. This build doesn't check the files' checksums, and it scores with Tantivy's own statistics, which count deleted documents.

| Threshold | Run | |
|---|---|---|
| One-word query | 68 ms (engine 62) | Pass |
| Three-word query | 122 ms (engine 116) | Fail |
| 1-letter prefix | 88 ms | Pass |
| 2-letter prefix | 93 ms | Pass |
| 3-letter prefix | 113 ms (engine 107) | Fail |
| Empty query, the newest 200 | 6 ms | Pass |
| Filters alone / with a word | 7–13 ms / 7–14 ms | Pass |
| Counts: the sidebar's / top tags, sites, and months / collections | 55 / 24 / 16 ms | Pass |
| A page at offset 49,800 | 11 ms | Pass |
| First search after the event page stops, three stops | 251 / 254 / 262 ms, of which opening the files 88–89 ms | Pass |
| Peak private memory through the build and its merges, in a fresh browser | 259.8 MB, 36.9 MB before the build | Pass |
| Private memory loaded | 142.3 MB | Pass |

| Measurement | Run |
|---|---|
| Seeding | 45.2 s |
| Build: until a search finds the index whole | 88.6 s |
| Build: searches during it, p50 / p95 / max | 107 / 215 / 378 ms (222 searches) |
| Build: longest turn between requests / longest commit | 148 / 108 ms, of which reopening the reader 68 ms |
| Build: engine memory at most | 24.9 MB |
| Index files / segments | 202.5 MB / 173 |
| Idle merge steps after the build / longest step | 162 / 163 ms |
| Every id of the empty query in calls of 5,000 | 141 ms |
| Save a bookmark with 1,500 words until a search finds it | 153 / 151 / 164 ms |
| Engine memory loaded | 22.1 MB |

On the same queries, the engine takes about twice as long in Firefox as in Chromium. Its time grows with the number of segments, and segments stay small because an idle merge reads at most 2 MB. Larger merges would hold up requests for longer.

## Against MiniSearch and SQLite

MiniSearch keeps its index in memory. SQLite FTS5 is the fallback engine (`docs/SEARCH-ENGINE.md`). All at 50,000 bookmarks with page text in Chromium. Query times are p95, and each figure is the range over that engine's runs.

| | MiniSearch | SQLite FTS5 | Tantivy |
|---|---|---|---|
| One-word query | 109.5–123.1 ms | 44.1–45.2 ms | 29.8–33.5 ms |
| 1-letter prefix | 5,662–6,627 ms | 2.3–3.1 ms, whole words only | 37.5–43.5 ms |
| 3-letter prefix | 429–553 ms | 45.9–49.3 ms | 53.9–57.7 ms |
| First search after the background stops | 124.4–125.0 s, a rebuild | 18.5–34.5 ms | 32.5–34.5 ms |
| Private memory loaded, in the browser that built the index | 1,403–1,422 MB | 204–208 MB | 187.1–187.2 MB |
| Index on disk | none; the index lives in memory | 834 MB | 212 MB |

## Setup

- **Machine:** AMD Ryzen 7 8745HS (8 cores, 16 threads), 27.1 GiB RAM, Linux 6.17. Other work ran on it during the runs.
- **Browsers:** Chromium 159.0.8154.6 (Playwright's build) and Firefox 150.0, both headless.
- **Fresh browser:** the benchmark adds the bookmarks in one browser, then builds the index and measures in a new one on the same profile, so memory left over from adding them isn't counted.

### Corpus

`apps/extension/bench/corpus.ts` generates the same library for the same seed. The results use seed 1.

- **Words:** a vocabulary of 80,000, of which 143 are common English words and the rest are made up. Common words come up far more often than rare ones, as in real text.
- **Page text:** 100 to 10,000 words a page, with a median of 1,503 and a 90th percentile of 3,762. That's 96,409,318 words in all.
- **Titles:** 5–12 words.
- **Addresses:** 4,000 hosts, a few of them with many bookmarks.
- **Organization:** 520 collections, nested three deep. A fifth of the bookmarks are in no collection, and a tenth are in two. Each has up to 3 of 400 tags, and a tenth are archived.

### Queries

1,020 queries, mixed together. The first 10 also run once beforehand as a warm-up. Each asks for the first 200 ids.

- **One-word:** 204, split evenly between common, mid-frequency, and rare words.
- **Three-word:** 204, each with three words from one bookmark.
- **Prefix:** 204 for each length (1, 2, and 3 letters). Half are the prefix alone, and half follow a full word.
- **Empty:** 20, which list the newest 200 bookmarks.

Filters, counts, and deep pages run 20 times each. "With a word" adds a common word to the filter.

### Memory

- **Private memory** is the private and swapped memory of the extension's process, read from `/proc/<pid>/smaps_rollup`. The process also holds the benchmark's own page. In Firefox, the benchmark asks the browser to free unused memory before the build and before the loaded figure.
- **Engine memory** is the worker's WebAssembly memory.

## Not measured

- Text from real pages. It has more distinct words (names, code, typos), which makes the index larger and prefix searches slower.
- Libraries over 50,000 bookmarks, browsers with a window, and other machines.
- Firefox without page text, and Firefox for Android.
