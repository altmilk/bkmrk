// Measures tag suggestions on a bkmrk JSON export, in Node, with the
// extension's search engine and suggestion code. Nothing reaches the network.
//
//   pnpm --filter @bkmrk/extension bench:tags -- <export.json> [--out results.json] [--tune]
//   pnpm --filter @bkmrk/extension bench:tags -- --synthetic [--size 4000] [--seed 1]
//
// It hides each tagged bookmark's tags and asks for suggestions twice: from
// every other bookmark (leave-one-out), and from only the bookmarks saved
// before it (time ordered). `--tune` searches the weights and the threshold.
import { parseImport, searchDocument, similarInput, similarRequest, suggestEvidence, suggestTags, SUGGEST_SETTINGS, SUGGEST_SOURCES, type Bookmark, type BookmarkDetails, type Id, type SimilarEvidence, type Stamp, type SuggestSettings, type SuggestSource } from "@bkmrk/core";
import { Engine, initSync } from "@bkmrk/search-engine/pkg";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { tagLibrary } from "./tag-library.ts";

// `pnpm bench:tags -- --synthetic` passes the `--` on, which would end the options here.
const argv = process.argv.slice(2);
const { values: args, positionals } = parseArgs({
  args: argv[0] === "--" ? argv.slice(1) : argv,
  allowPositionals: true,
  options: {
    synthetic: { type: "boolean", default: false },
    size: { type: "string", default: "4000" },
    seed: { type: "string", default: "1" },
    out: { type: "string" },
    tune: { type: "boolean", default: false },
    "write-library": { type: "string" },
  },
});

class MemoryStorage {
  #files = new Map<number, { bytes: Uint8Array; size: number }>();
  #names = new Map<string, number>();
  #atomic = new Map<string, Uint8Array>();
  #next = 0;

  find(name: string): number {
    return this.#names.get(name) ?? -1;
  }
  size(id: number): number {
    return this.#file(id).size;
  }
  read(id: number, at: number, into: Uint8Array): number {
    const file = this.#file(id);
    const end = Math.min(file.size, at + into.length);
    if (end <= at) return 0;
    into.set(file.bytes.subarray(at, end));
    return end - at;
  }
  create(name: string): number {
    this.remove(name);
    const id = this.#next++;
    this.#files.set(id, { bytes: new Uint8Array(1 << 16), size: 0 });
    this.#names.set(name, id);
    return id;
  }
  write(id: number, at: number, data: Uint8Array): number {
    const file = this.#file(id);
    const end = at + data.length;
    if (end > file.bytes.length) {
      const grown = new Uint8Array(Math.max(end, file.bytes.length * 2));
      grown.set(file.bytes.subarray(0, file.size));
      file.bytes = grown;
    }
    file.bytes.set(data, at);
    file.size = Math.max(file.size, end);
    return data.length;
  }
  remove(name: string): boolean {
    const id = this.#names.get(name);
    if (id === undefined) return false;
    this.#names.delete(name);
    this.#files.delete(id);
    return true;
  }
  names(): string[] {
    return [...this.#names.keys()];
  }
  atomicRead(name: string): Uint8Array | undefined {
    return this.#atomic.get(name);
  }
  atomicWrite(name: string, data: Uint8Array): void {
    this.#atomic.set(name, data.slice());
  }
  #file(id: number) {
    const file = this.#files.get(id);
    if (file === undefined) throw new Error(`no file ${id}`);
    return file;
  }
}

interface Item {
  bookmark: Bookmark;
  text: string;
  details?: BookmarkDetails;
}

function stamp(time: number): Stamp {
  return `${time.toString(16).padStart(12, "0")}0000${"0".repeat(16)}` as Stamp;
}

function readExport(text: string): Item[] {
  const parsed = parseImport(text, "bkmrk-json");
  const items = parsed.items.map((item, i): Item => {
    const createdAt = item.savedAt ?? i;
    const id = `${createdAt.toString(16).padStart(12, "0").replace(/^(.{8})(.{4})$/, "$1-$2")}-7000-8000-${i.toString(16).padStart(12, "0")}` as Id;
    const changed = stamp(createdAt);
    const bookmark = {
      id,
      createdAt,
      deleted: false,
      changed,
      stamps: { createdAt: changed },
      memberStamps: { tags: [], collections: [] },
      address: item.address,
      title: item.title,
      notes: item.notes,
      archived: item.archived,
      starred: item.starred === true,
      tags: [...new Set(item.tags)],
      collections: [],
    } as unknown as Bookmark;
    return { bookmark, text: item.text ?? "", ...(item.details && { details: item.details }) };
  });
  return items.sort((a, b) => a.bookmark.createdAt - b.bookmark.createdAt || (a.bookmark.id < b.bookmark.id ? -1 : 1));
}

function add(engine: Engine, item: Item, withText: boolean): void {
  const document = searchDocument(item.bookmark, withText ? item.text : "", item.details);
  if (document === undefined) return;
  const { id, created, changed, archived, starred, textMark, title, address, notes, tagText, tags, collections, site, titleKey } = document;
  engine.add(id, created, changed, archived, starred, textMark, title, address, notes, tagText, document.text, tags, collections, site, titleKey, document.details, document.kind, document.authors, document.price, document.rating);
}

interface Asked {
  index: number;
  evidence: SimilarEvidence;
  ms: number;
}

function ask(engine: Engine, item: Item, withText: boolean, filter: unknown): Asked & { index: -1 } {
  const started = performance.now();
  const input = similarInput(item.bookmark, withText ? item.text : "", item.details);
  const evidence = JSON.parse(engine.similar(JSON.stringify(similarRequest(input, filter, [item.bookmark.id])))) as SimilarEvidence;
  suggestTags(evidence, []);
  return { index: -1, evidence, ms: performance.now() - started };
}

function leaveOneOut(items: Item[], withText: boolean): Asked[] {
  const engine = new Engine(new MemoryStorage());
  for (const item of items) add(engine, item, withText);
  engine.commit();
  engine.mergeAll();
  const asked: Asked[] = [];
  items.forEach((item, index) => {
    if (item.bookmark.tags.length > 0) asked.push({ ...ask(engine, item, withText, { type: "all" }), index });
  });
  engine.free();
  return asked;
}

/**
 * Asks about each bookmark from the ones saved before it. The index commits only
 * when more than a fiftieth of them is uncommitted, so a question can miss the
 * last few; the `saved` filter keeps later ones out.
 */
function timeOrdered(items: Item[], withText: boolean): Asked[] {
  const engine = new Engine(new MemoryStorage());
  const asked: Asked[] = [];
  let pending = 0;
  items.forEach((item, index) => {
    if (item.bookmark.tags.length > 0 && index > 0) {
      if (pending > Math.floor(index / 50)) {
        engine.commit();
        pending = 0;
        while (engine.mergesLeft() > 0) engine.mergeStep();
      }
      asked.push({ ...ask(engine, item, withText, { type: "saved", before: item.bookmark.createdAt }), index });
    }
    add(engine, item, withText);
    pending++;
  });
  engine.free();
  return asked;
}

const KS = [1, 3, 5] as const;
const BUCKETS: [label: string, from: number, to: number][] = [
  ["first 50", 0, 50],
  ["50–200", 50, 200],
  ["200–1,000", 200, 1000],
  ["1,000+", 1000, Infinity],
];

interface Metrics {
  bookmarks: number;
  coverage: number;
  hit: Record<number, number>;
  precision: Record<number, number>;
  recall: Record<number, number>;
}

function measure(rows: { truth: readonly string[]; shown: readonly string[] }[]): Metrics {
  const hit: Record<number, number> = {};
  const precision: Record<number, number> = {};
  const recall: Record<number, number> = {};
  const covered = rows.filter((row) => row.shown.length > 0);
  for (const k of KS) {
    let hits = 0;
    let precise = 0;
    let recalled = 0;
    for (const row of rows) {
      const first = row.shown.slice(0, k);
      const right = first.filter((tag) => row.truth.includes(tag)).length;
      if (right > 0) hits++;
      if (first.length > 0) precise += right / first.length;
      recalled += right / row.truth.length;
    }
    hit[k] = rows.length === 0 ? 0 : hits / rows.length;
    precision[k] = covered.length === 0 ? 0 : precise / covered.length;
    recall[k] = rows.length === 0 ? 0 : recalled / rows.length;
  }
  return { bookmarks: rows.length, coverage: rows.length === 0 ? 0 : covered.length / rows.length, hit, precision, recall };
}

function rowsOf(items: Item[], asked: Asked[], settings: SuggestSettings, from = 0, to = Infinity) {
  return asked.filter((one) => one.index >= from && one.index < to).map((one) => ({ truth: (items[one.index] as Item).bookmark.tags, shown: suggestTags(one.evidence, [], settings).map((found) => found.tag) }));
}

function only(source: SuggestSource): SuggestSettings {
  const weights = Object.fromEntries(SUGGEST_SOURCES.map((name) => [name, name === source ? SUGGEST_SETTINGS.weights[source] : 0])) as Record<SuggestSource, number>;
  return { ...SUGGEST_SETTINGS, weights };
}

const SCORE_BANDS: [label: string, from: number, to: number][] = [
  ["0.35–0.5", 0.35, 0.5],
  ["0.5–0.6", 0.5, 0.6],
  ["0.6–0.7", 0.6, 0.7],
  ["0.7–0.8", 0.7, 0.8],
  ["0.8–1", 0.8, 1.01],
];

function scoreBands(items: Item[], asked: Asked[]) {
  const bands = SCORE_BANDS.map(([label, from, to]) => ({ label, from, to, shown: 0, right: 0 }));
  for (const one of asked) {
    const truth = (items[one.index] as Item).bookmark.tags;
    for (const { tag, score } of suggestTags(one.evidence, [])) {
      const band = bands.find((item) => score >= item.from && score < item.to);
      if (band === undefined) continue;
      band.shown++;
      if (truth.includes(tag)) band.right++;
    }
  }
  return bands.map(({ label, shown, right }) => ({ label, shown, precision: shown === 0 ? 0 : right / shown }));
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;
}

const PRECISION_FLOOR: Record<1 | 3, number> = { 1: 0.8, 3: 0.75 };

function tune(items: Item[], asked: Asked[]) {
  const results: { settings: SuggestSettings; metrics: Metrics }[] = [];
  const grid = { similar: [0.7, 0.8, 0.9, 1], site: [0, 0.3, 0.45, 0.6, 0.75], keyword: [0, 0.3, 0.5, 0.7], kind: [0, 0.1, 0.2, 0.3] };
  for (const similarPrior of [0.5, 1, 2]) {
    for (const sitePrior of [1, 2, 4]) {
      const base = { ...SUGGEST_SETTINGS, similarPrior, sitePrior };
      // Each source's evidence depends on the priors only, so it is read once per pair of them.
      const evidence = asked.map((one) => ({ one, found: suggestEvidence(one.evidence, base) }));
      for (const similar of grid.similar)
        for (const site of grid.site)
          for (const keyword of grid.keyword)
            for (const kind of grid.kind) {
              const weights = { similar, site, keyword, kind };
              const scored = evidence.map(({ one, found }) => {
                const list: { tag: string; score: number }[] = [];
                if (one.evidence.tagged >= base.minTagged)
                  for (const [tag, sources] of found) {
                    let miss = 1;
                    for (const source of SUGGEST_SOURCES) miss *= 1 - weights[source] * (sources[source] ?? 0);
                    list.push({ tag, score: Math.round((1 - miss) * 1000) / 1000 });
                  }
                list.sort((a, b) => b.score - a.score || (a.tag < b.tag ? -1 : 1));
                return { truth: (items[one.index] as Item).bookmark.tags, list };
              });
              for (const threshold of [0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6]) {
                const rows = scored.map(({ truth, list }) => ({ truth, shown: list.filter((found) => found.score >= threshold).slice(0, base.limit).map((found) => found.tag) }));
                results.push({ settings: { ...base, weights, threshold }, metrics: measure(rows) });
              }
            }
    }
  }
  const eligible = results.filter((result) => (result.metrics.precision[1] ?? 0) >= PRECISION_FLOOR[1] && (result.metrics.precision[3] ?? 0) >= PRECISION_FLOOR[3]);
  eligible.sort((a, b) => (b.metrics.hit[3] ?? 0) - (a.metrics.hit[3] ?? 0) || (b.metrics.precision[3] ?? 0) - (a.metrics.precision[3] ?? 0));
  return { tried: results.length, eligible: eligible.length, best: eligible.slice(0, 8) };
}

const pct = (value: number | undefined) => `${((value ?? 0) * 100).toFixed(1)}%`;

function row(label: string, metrics: Metrics): string {
  return `| ${label} | ${metrics.bookmarks} | ${pct(metrics.coverage)} | ${KS.map((k) => pct(metrics.hit[k])).join(" | ")} | ${KS.map((k) => pct(metrics.precision[k])).join(" | ")} | ${KS.map((k) => pct(metrics.recall[k])).join(" | ")} |`;
}

const HEADER = `| | Bookmarks | Coverage | Hit@1 | Hit@3 | Hit@5 | P@1 | P@3 | P@5 | R@1 | R@3 | R@5 |\n|---|---|---|---|---|---|---|---|---|---|---|---|`;

const wasm = readFileSync(new URL(import.meta.resolve("@bkmrk/search-engine/pkg").replace(/bkmrk_search\.js$/, "bkmrk_search_bg.wasm")));
initSync({ module: wasm });

let source: string;
let label: string;
if (args.synthetic) {
  const library = tagLibrary({ size: Number(args.size), seed: Number(args.seed) });
  source = library.json;
  label = `SYNTHETIC library (${library.bookmarks} bookmarks, ${library.tagged} tagged, ${library.withText} with page text, seed ${args.seed}): made-up data, not evidence of quality on a real library`;
  if (args["write-library"] !== undefined) writeFileSync(args["write-library"], source);
} else {
  const file = positionals[0];
  if (file === undefined) throw new Error("name a bkmrk JSON export, or pass --synthetic");
  source = readFileSync(file, "utf8");
  label = `Export ${basename(file)}`;
}
const items = readExport(source);
const tagged = items.filter((item) => item.bookmark.tags.length > 0).length;
const withText = items.filter((item) => item.text !== "").length;
console.log(`${label}\n${items.length} bookmarks, ${tagged} tagged, ${withText} with page text, ${new Set(items.flatMap((item) => item.bookmark.tags)).size} distinct tags\n`);

const runs = {
  loo: leaveOneOut(items, true),
  time: timeOrdered(items, true),
  looNoText: leaveOneOut(items, false),
  timeNoText: timeOrdered(items, false),
};

const report: Record<string, unknown> = { label, synthetic: args.synthetic, bookmarks: items.length, tagged, withText, settings: SUGGEST_SETTINGS, runs: {} };
const alternatives: [string, SuggestSettings][] = [["Combined", SUGGEST_SETTINGS], ...SUGGEST_SOURCES.map((name): [string, SuggestSettings] => [`${name} only`, only(name)])];

for (const [name, asked, title] of [
  ["time", runs.time, "Time ordered (only bookmarks saved earlier inform a suggestion)"],
  ["loo", runs.loo, "Leave one out (every other bookmark informs a suggestion)"],
] as const) {
  const section: Record<string, unknown> = {};
  console.log(`## ${title}\n\n${HEADER}`);
  for (const [alt, settings] of alternatives) {
    const metrics = measure(rowsOf(items, asked, settings));
    section[alt] = metrics;
    console.log(row(alt, metrics));
  }
  const noText = name === "time" ? runs.timeNoText : runs.looNoText;
  const without = measure(rowsOf(items, noText, SUGGEST_SETTINGS));
  section["Combined, without page text"] = without;
  console.log(row("Combined, without page text", without));
  const similarWithout = measure(rowsOf(items, noText, only("similar")));
  section["similar only, without page text"] = similarWithout;
  console.log(row("similar only, without page text", similarWithout));
  if (name === "time") {
    console.log(`\nBy library size seen so far (combined):\n\n${HEADER}`);
    const buckets: Record<string, Metrics> = {};
    for (const [bucket, from, to] of BUCKETS) {
      const metrics = measure(rowsOf(items, asked, SUGGEST_SETTINGS, from, to));
      buckets[bucket] = metrics;
      console.log(row(bucket, metrics));
    }
    section["buckets"] = buckets;
    const bands = scoreBands(items, asked);
    section["scoreBands"] = bands;
    console.log(`\nBy score (combined): how often a suggestion with that score is one of the bookmark's tags\n\n| Score | Suggestions | Right |\n|---|---|---|`);
    for (const band of bands) console.log(`| ${band.label} | ${band.shown} | ${pct(band.precision)} |`);
  }
  const times = asked.map((one) => one.ms);
  const latency = { p50: percentile(times, 50), p95: percentile(times, 95), max: Math.max(...times) };
  section["latencyMs"] = latency;
  console.log(`\nTime per suggestion (engine and scoring, Node): p50 ${latency.p50.toFixed(2)} ms, p95 ${latency.p95.toFixed(2)} ms, max ${latency.max.toFixed(2)} ms\n`);
  (report["runs"] as Record<string, unknown>)[name] = section;
}

if (args.tune) {
  const tuned = tune(items, runs.time);
  report["tune"] = tuned;
  console.log(`## Tuning on the time-ordered run: ${tuned.tried} settings, ${tuned.eligible} with P@1 at least ${pct(PRECISION_FLOOR[1])} and P@3 at least ${pct(PRECISION_FLOOR[3])}\n\n| Weights (similar, site, keyword, kind) | Priors (similar, site) | Threshold | Coverage | Hit@1 | Hit@3 | Hit@5 | P@1 | P@3 | P@5 |\n|---|---|---|---|---|---|---|---|---|---|`);
  for (const { settings, metrics } of tuned.best) {
    const w = settings.weights;
    console.log(`| ${w.similar}, ${w.site}, ${w.keyword}, ${w.kind} | ${settings.similarPrior}, ${settings.sitePrior} | ${settings.threshold} | ${pct(metrics.coverage)} | ${KS.map((k) => pct(metrics.hit[k])).join(" | ")} | ${KS.map((k) => pct(metrics.precision[k])).join(" | ")} |`);
  }
}

const out = args.out ?? join(tmpdir(), "bkmrk-bench-tags.json");
writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
console.log(`\nWrote ${out}`);
