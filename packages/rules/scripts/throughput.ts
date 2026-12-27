// Runs sample rules over 5,000 generated bookmarks in Node and prints the
// time each takes, in QuickJS on the script's own thread (`inThread`) and in a
// worker thread per rule as the extension runs them (`worker`):
// `pnpm --filter @bkmrk/rules throughput`.
import { createSandbox, WorkerSandbox, type BookmarkView, type RunResult } from "../src/index.ts";
import { nodeWasmModule, spawnNodeWorker } from "../src/node-host.ts";

const COUNT = 5_000;

const RULES: Record<string, string> = {
  "tag and file": `export default function (bookmark) {
  if (bookmark.host === "github.com") {
    return { addTags: ["code"], collection: "Repos" };
  }
  if (bookmark.text.length > 12000) {
    return { addTags: ["longread"] };
  }
}`,
  "strip tracking parameters": `export default (bookmark) => {
  const kept = bookmark.params.filter(([name]) => !/^(utm_|fbclid$|gclid$)/.test(name));
  if (kept.length === bookmark.params.length) return;
  const query = kept.map(([name, value]) => encodeURIComponent(name) + "=" + encodeURIComponent(value)).join("&");
  return { address: bookmark.origin + bookmark.pathname + (query ? "?" + query : "") + bookmark.hash };
}`,
  "reading time from page text": `export default (bookmark) => {
  const words = bookmark.text.split(/\\s+/).filter(Boolean).length;
  if (words === 0) return;
  return { addTags: [Math.max(1, Math.round(words / 225)) + "-min"] };
}`,
};

const HOSTS = ["github.com", "example.com", "news.example.org", "developer.mozilla.org", "blog.example.net"];
const WORDS = "the quick brown fox jumps over the lazy dog while bookmarks pile up in a local first manager".split(" ");

function views(): BookmarkView[] {
  return Array.from({ length: COUNT }, (_, i) => {
    const host = HOSTS[i % HOSTS.length] as string;
    const params: [string, string][] = i % 3 === 0 ? [["utm_source", "feed"], ["id", String(i)]] : [["id", String(i)]];
    const search = `?${params.map(([name, value]) => `${name}=${value}`).join("&")}`;
    const text = Array.from({ length: (i * 37) % 3000 }, (_, j) => WORDS[j % WORDS.length]).join(" ");
    return {
      id: `01000000-0000-7000-8000-${String(i).padStart(12, "0")}`,
      address: `https://${host}/page/${i}${search}`,
      origin: `https://${host}`,
      protocol: "https:",
      host,
      hostname: host,
      port: "",
      pathname: `/page/${i}`,
      search,
      hash: "",
      params,
      title: `Page ${i}`,
      notes: "",
      tags: i % 4 === 0 ? ["saved"] : [],
      collections: [],
      text,
      archived: false,
      starred: false,
      savedAt: Date.UTC(2026, 0, 1) - i * 60_000,
      changedAt: Date.UTC(2026, 0, 1),
      type: null,
      kinds: [],
      details: null,
      suggestedTags: [],
      link: null,
    };
  });
}

const inThread = await createSandbox();
const worker = new WorkerSandbox({ spawn: spawnNodeWorker, wasm: nodeWasmModule });
const input = views();
type Report = Record<string, { totalMs: number; msPerBookmark: number; bookmarksPerSecond: number; failed: number }>;
const report: { inThread: Report; worker: Report } = { inThread: {}, worker: {} };
const runners: [keyof typeof report, (source: string) => Promise<RunResult[]>][] = [
  ["inThread", (source) => inThread.runMany(source, input)],
  ["worker", (source) => worker.runMany(source, input)],
];
for (const [runner, runMany] of runners) {
  for (const [name, source] of Object.entries(RULES)) {
    const started = performance.now();
    const results = await runMany(source);
    const totalMs = performance.now() - started;
    report[runner][name] = {
      totalMs: Math.round(totalMs),
      msPerBookmark: Number((totalMs / COUNT).toFixed(3)),
      bookmarksPerSecond: Math.round(COUNT / (totalMs / 1000)),
      failed: results.filter((result) => !result.ok).length,
    };
  }
}
console.log(JSON.stringify({ bookmarks: COUNT, rules: report }, null, 2));
