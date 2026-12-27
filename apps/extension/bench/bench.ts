// Measures the Chrome extension at a given number of bookmarks: the index's
// build, memory, search latency, saves, edits, and restarts.
//
//   node bench/bench.ts [--size 50000] [--seed 1] [--no-text] [--text-words N] [--out result.json]
//
// `--no-text` seeds titles and addresses only. `--text-words N` keeps the first
// N words of each page's text. `--out` receives the JSON after each step.
//
// It attaches to the background service worker only to read its logged errors
// and to close the offscreen document, because Chrome lifts the service
// worker's idle and five-minute limits while DevTools is attached.
import { chromium } from "@playwright/test";
import type { Filter, ListSort } from "@bkmrk/core";
import type { EngineStats } from "@bkmrk/search-engine";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { readdirSync, readFileSync, writeFileSync, type Dirent } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { rolldown } from "rolldown";
import type { CorpusSummary, Query, QueryKind } from "./corpus.ts";
import type { Targets } from "./page.ts";
import { queryClasses, round, summarize } from "./stats.ts";

const extensionRoot = path.resolve(import.meta.dirname, "..");
const extensionDir = path.join(extensionRoot, ".output/chrome-mv3-bench");

const { values: args } = parseArgs({
  options: {
    size: { type: "string", default: "50000" },
    seed: { type: "string", default: "1" },
    "no-text": { type: "boolean", default: false },
    "text-words": { type: "string" },
    out: { type: "string" },
  },
});
const options = {
  size: Number(args.size),
  seed: Number(args.seed),
  text: !args["no-text"],
  ...(args["text-words"] !== undefined && { textWords: Number(args["text-words"]) }),
};
const positive = (value: number | undefined) => value === undefined || (Number.isInteger(value) && value >= 1);
if (!positive(options.size)) throw new Error("--size takes a positive integer");
if (!Number.isInteger(options.seed)) throw new Error("--seed takes an integer");
if (!positive(options.textWords)) throw new Error("--text-words takes a positive integer");

const P95_LIMIT_MS = 100;
const SUGGEST_P95_LIMIT_MS = 150;
const RESTART_LIMIT_MS = 2_000;
const MEMORY_LIMIT_MB = 300;
const RUNS = 20;
const SUGGEST_RUNS = 100;
/** The list's sorts; node strips types only, so the bench can't import core's values. */
const LIST_SORTS: readonly ListSort[] = ["best", "newest", "oldest", "changed", "title", "site"];
const CHUNK = 5_000;

function buildExtension(): void {
  const built = spawnSync(process.execPath, [path.join(import.meta.dirname, "build.ts")], { cwd: extensionRoot, stdio: ["ignore", 2, 2] });
  if (built.status !== 0) throw new Error(`bench/build.ts exited with ${built.status ?? built.signal}`);
}

const STEP_LIMIT_MS = 120 * 60_000;

type Params = Record<string, unknown>;
type Listener = (method: string, params: Params, sessionId: string | undefined) => void;

class Cdp {
  #socket: WebSocket;
  #next = 1;
  #pending = new Map<number, { resolve: (result: Params) => void; reject: (error: Error) => void }>();
  #listeners = new Set<Listener>();

  constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (typeof message.id === "number") {
        const pending = this.#pending.get(message.id);
        this.#pending.delete(message.id);
        if (message.error) pending?.reject(new Error(`${message.error.message} ${message.error.data ?? ""}`.trim()));
        else pending?.resolve(message.result);
      } else {
        for (const listener of this.#listeners) listener(message.method, message.params, message.sessionId);
      }
    });
    socket.addEventListener("close", () => {
      for (const pending of this.#pending.values()) pending.reject(new Error("the DevTools connection closed"));
      this.#pending.clear();
    });
  }

  send(method: string, params: Params = {}, sessionId?: string): Promise<Params> {
    const id = this.#next++;
    this.#socket.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }));
    return new Promise((resolve, reject) => this.#pending.set(id, { resolve, reject }));
  }

  on(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  close(): void {
    this.#socket.close();
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(read: () => Promise<T | undefined>, what: string, limit = 60_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await read().catch(() => undefined);
    if (value !== undefined) return value;
    if (Date.now() - started > limit) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

class PageError extends Error {
  override name = "PageError";
}

class Tab {
  readonly cdp: Cdp;
  readonly targetId: string;
  readonly sessionId: string;

  constructor(cdp: Cdp, targetId: string, sessionId: string) {
    this.cdp = cdp;
    this.targetId = targetId;
    this.sessionId = sessionId;
  }

  async evaluate<T>(expression: string): Promise<T> {
    const reply = await withLimit(
      this.cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, this.sessionId),
      STEP_LIMIT_MS,
      `evaluating ${expression.slice(0, 60)}`,
    );
    const details = reply.exceptionDetails as { exception?: { description?: string }; text: string } | undefined;
    if (details) throw new PageError(details.exception?.description ?? details.text);
    return (reply.result as { value: T }).value;
  }

  call<T>(name: string, ...params: unknown[]): Promise<T> {
    return this.evaluate<T>(`bkmrkBench.${name}(...${JSON.stringify(params)})`);
  }

  close(): Promise<Params> {
    return this.cdp.send("Target.closeTarget", { targetId: this.targetId });
  }
}

function withLimit<T>(promise: Promise<T>, limit: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} took over ${limit} ms`)), limit))),
  ]);
}

async function bundle(): Promise<string> {
  const build = await rolldown({ input: path.resolve(import.meta.dirname, "page.ts"), platform: "browser", logLevel: "warn" });
  const { output } = await build.generate({ format: "iife", name: "bkmrkBench" });
  await build.close();
  return output[0].code;
}

interface ProcessMemory {
  rss: number;
  private: number;
  peakRss: number;
}

function children(): Map<number, number[]> {
  const tree = new Map<number, number[]>();
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const fields = readFileSync(`/proc/${entry}/stat`, "utf8").split(") ")[1]?.split(" ");
      const parent = Number(fields?.[1]);
      tree.set(parent, [...(tree.get(parent) ?? []), Number(entry)]);
    } catch {
      // The process exited.
    }
  }
  return tree;
}

function extensionProcesses(browserPid: number): number[] {
  const tree = children();
  const found: number[] = [];
  const queue = [browserPid];
  while (queue.length > 0) {
    const pid = queue.shift() as number;
    for (const child of tree.get(pid) ?? []) {
      queue.push(child);
      try {
        if (readFileSync(`/proc/${child}/cmdline`, "utf8").includes("--extension-process")) found.push(child);
      } catch {
        // The process exited.
      }
    }
  }
  return found;
}

function processMemory(pid: number): ProcessMemory {
  const fields = new Map<string, number>();
  for (const file of ["smaps_rollup", "status"]) {
    for (const line of readFileSync(`/proc/${pid}/${file}`, "utf8").split("\n")) {
      const match = /^(\w+):\s+(\d+) kB/.exec(line);
      if (match) fields.set(match[1] as string, Number(match[2]) * 1024);
    }
  }
  const get = (name: string) => fields.get(name) ?? 0;
  return { rss: get("Rss"), private: get("Private_Clean") + get("Private_Dirty") + get("Swap"), peakRss: get("VmHWM") };
}

function resetPeak(pid: number): void {
  // Writing 5 to clear_refs resets VmHWM to the current RSS.
  writeFileSync(`/proc/${pid}/clear_refs`, "5");
}

function sampleMemory(pid: number) {
  let peakPrivate = 0;
  let samples = 0;
  const timer = setInterval(() => {
    try {
      peakPrivate = Math.max(peakPrivate, processMemory(pid).private);
      samples++;
    } catch {
      // The process exited.
    }
  }, 100);
  return {
    stop() {
      clearInterval(timer);
      let peakRss: number | null = null;
      try {
        peakRss = processMemory(pid).peakRss;
      } catch {
        // The process exited.
      }
      return { peakPrivate, peakRss, samples };
    },
  };
}

async function directorySize(dir: string): Promise<number> {
  let total = 0;
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += await directorySize(full);
    else if (entry.isFile()) total += (await stat(full)).size;
  }
  return total;
}

const millions = (value: number | null | undefined) => (value === null || value === undefined ? null : round(value / 1e6));
const mb = (bytes: number | null | undefined) => millions(bytes);

interface Result {
  options: typeof options;
  started: string;
  machine: { cpu: string; nproc: number; ramGB: number; loadAverage: number[] };
  browser: string | null;
  steps: Record<string, unknown>;
  failures: { step: string; error: string }[];
  events: { at: number; event: string }[];
}

const t0 = performance.now();
let result: Result;
const note = (event: string) => {
  result.events.push({ at: round((performance.now() - t0) / 1000) as number, event });
  console.error(`[${((performance.now() - t0) / 1000).toFixed(0)}s] ${event}`);
};

/** The bench page is the extension's manifest: a document in its origin that runs none of its scripts. */
async function launch(userDataDir: string, script: string) {
  const browserProcess = spawn(
    chromium.executablePath(),
    [
      "--headless",
      `--user-data-dir=${userDataDir}`,
      "--remote-debugging-port=0",
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`,
      "--disable-component-extensions-with-background-pages",
      "--disable-default-apps",
      "--disable-component-update",
      "--disable-background-networking",
      "--no-first-run",
      "--no-default-browser-check",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  let log = "";
  browserProcess.stderr.on("data", (chunk: Buffer) => {
    log = (log + chunk.toString()).slice(-20_000);
  });
  const browserPid = browserProcess.pid as number;
  const portFile = path.join(userDataDir, "DevToolsActivePort");
  await rm(portFile, { force: true });
  const [port, endpoint] = (await until(() => readFile(portFile, "utf8"), "the DevTools port")).split("\n");
  const socket = new WebSocket(`ws://127.0.0.1:${port}${endpoint}`);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const browser = new Cdp(socket);
  result.browser = String((await browser.send("Browser.getVersion")).product);
  browser.on((method, params) => {
    const info = params.targetInfo as { targetId: string; type: string; url: string } | undefined;
    if (method === "Target.targetCrashed") note(`target crashed: ${JSON.stringify(params)}`);
    if (method === "Target.targetCreated" && (info?.type === "service_worker" || info?.url.endsWith("/offscreen.html"))) note(`${info.type} started: ${info.url}`);
    // The manager the extension's install opens; the bench opens its own tabs at about:blank first.
    if (method === "Target.targetCreated" && info?.type === "page" && /^chrome-extension:\/\/[a-p]{32}\/manager\.html$/.test(info.url)) {
      note("closed the manager the install opened");
      void browser.send("Target.closeTarget", { targetId: info.targetId }).catch(() => {});
    }
  });
  // Reports the targets that exist already as created, so the listener above sees them too.
  await browser.send("Target.setDiscoverTargets", { discover: true });

  const workerTarget = async () => {
    const { targetInfos } = (await browser.send("Target.getTargets")) as { targetInfos: { targetId: string; type: string; url: string }[] };
    return targetInfos.find((target) => target.type === "service_worker" && target.url.endsWith("/background.js"));
  };
  const worker = await until(workerTarget, "the background service worker");
  const origin = `chrome-extension://${new URL(worker.url).host}`;

  async function openTab(url: string, beforeLoad?: string): Promise<Tab> {
    const { targetId } = (await browser.send("Target.createTarget", { url: "about:blank" })) as { targetId: string };
    const { sessionId } = (await browser.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
    await browser.send("Page.enable", {}, sessionId);
    if (beforeLoad !== undefined) await browser.send("Page.addScriptToEvaluateOnNewDocument", { source: beforeLoad }, sessionId);
    const loaded = new Promise<void>((resolve) => {
      const off = browser.on((method, _params, from) => {
        if (from === sessionId && method === "Page.loadEventFired") {
          off();
          resolve();
        }
      });
    });
    await browser.send("Page.navigate", { url }, sessionId);
    await withLimit(loaded, 120_000, `loading ${url}`);
    return new Tab(browser, targetId, sessionId);
  }

  const page = await openTab(`${origin}/manifest.json`);
  await page.evaluate(script);

  const extensionPid = () => {
    const pids = extensionProcesses(browserPid);
    if (pids.length !== 1) throw new Error(`expected one extension process, found ${pids.length}`);
    return pids[0] as number;
  };

  async function inWorker(expression: string) {
    const target = await workerTarget();
    if (target === undefined) throw new Error("the background isn't running");
    const { sessionId } = (await browser.send("Target.attachToTarget", { targetId: target.targetId, flatten: true })) as { sessionId: string };
    const errors: string[] = [];
    const off = browser.on((method, params, from) => {
      if (from !== sessionId) return;
      if (method === "Runtime.consoleAPICalled" && params.type === "error") {
        errors.push((params.args as { value?: unknown; description?: string }[]).map((arg) => arg.description ?? String(arg.value)).join(" "));
      }
      if (method === "Runtime.exceptionThrown") errors.push(JSON.stringify(params.exceptionDetails));
    });
    try {
      // Runtime.enable replays the console messages the worker logged before this attach.
      await browser.send("Runtime.enable", {}, sessionId);
      const reply = await browser.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
      await browser.send("Runtime.disable", {}, sessionId);
      return { value: (reply.result as { value: unknown }).value, errors };
    } finally {
      off();
      await browser.send("Target.detachFromTarget", { sessionId }).catch(() => {});
    }
  }

  async function memory() {
    await browser.send("HeapProfiler.collectGarbage", {}, page.sessionId);
    const engine = await page.call<EngineStats>("stats");
    return { process: processMemory(extensionPid()), engineStatus: engine.status, engineMemoryBytes: engine.memoryBytes, engineCachedBytes: engine.cachedBytes };
  }

  async function stopWorker() {
    const { sessionId } = (await browser.send("Target.attachToTarget", { targetId: page.targetId, flatten: true })) as { sessionId: string };
    const stopped = new Promise<void>((resolve) => {
      const off = browser.on((method, params, from) => {
        if (from !== sessionId || method !== "ServiceWorker.workerVersionUpdated") return;
        const versions = params.versions as { scriptURL: string; runningStatus: string }[];
        if (versions.some((version) => version.scriptURL === `${origin}/background.js` && version.runningStatus === "stopped")) {
          off();
          resolve();
        }
      });
    });
    await browser.send("ServiceWorker.enable", {}, sessionId);
    await browser.send("ServiceWorker.stopAllWorkers", {}, sessionId);
    await withLimit(stopped, 60_000, "stopping the background");
    await browser.send("ServiceWorker.disable", {}, sessionId);
    await browser.send("Target.detachFromTarget", { sessionId });
  }

  async function close() {
    browser.close();
    browserProcess.kill();
    await new Promise((resolve) => browserProcess.once("exit", resolve).once("error", resolve));
    if (result.failures.length > 0) result.steps[`browserLog ${Object.keys(result.steps).length}`] = log.split("\n").filter((line) => /error|oom|crash|memory/i.test(line)).slice(-40);
  }

  return { browser, page, origin, openTab, extensionPid, inWorker, memory, stopWorker, close };
}

async function step(name: string, body: () => Promise<unknown>): Promise<boolean> {
  note(`${name}: start (load average ${os.loadavg().map((load) => load.toFixed(2)).join(" ")})`);
  try {
    result.steps[name] = { loadAverage: os.loadavg().map((load) => round(load, 2)), ...((await body()) as object) };
    note(`${name}: done`);
    return true;
  } catch (error) {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    result.failures.push({ step: name, error: message });
    note(`${name}: FAILED ${message}`);
    return false;
  } finally {
    if (args.out !== undefined) await writeFile(args.out, JSON.stringify(result, null, 2));
  }
}

type Runs = { ms: number; engine: number; count: number }[];

function describeRuns(runs: Runs) {
  const e2e = summarize(runs.map((run) => run.ms));
  const engine = summarize(runs.map((run) => run.engine));
  const counts = summarize(runs.map((run) => run.count));
  return {
    n: e2e.n,
    e2e: { p50: round(e2e.p50), p95: round(e2e.p95), max: round(e2e.max) },
    engine: { p50: round(engine.p50), p95: round(engine.p95), max: round(engine.max) },
    matches: { p50: counts.p50, max: counts.max },
  };
}

function describeQueries(list: Query[], runs: Runs) {
  const classes: Record<string, ReturnType<typeof describeRuns>> = {};
  for (const [key, positions] of queryClasses(list)) classes[key] = describeRuns(positions.map((i) => runs[i] as Runs[number]));
  return { classes, examples: list.slice(0, 12).map((query) => `${query.kind}: ${query.query}`) };
}

function saveText(word: string): string {
  const words = Array.from({ length: 1_499 }, (_, i) => `w${(i * 7_919) % 5_000}`);
  words.splice(700, 0, word);
  return words.join(" ");
}

const repeat = <T>(count: number, item: T): T[] => Array.from({ length: count }, () => item);

async function run() {
  const cpu = (await readFile("/proc/cpuinfo", "utf8")).match(/model name\s*:\s*(.*)/)?.[1] ?? os.cpus()[0]?.model ?? "unknown";
  result = {
    options,
    started: new Date().toISOString(),
    machine: { cpu, nproc: os.availableParallelism(), ramGB: round(os.totalmem() / 2 ** 30) as number, loadAverage: os.loadavg().map((load) => round(load, 2) as number) },
    browser: null,
    steps: {},
    failures: [],
    events: [],
  };
  const script = await bundle();
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), "bkmrk-bench-"));
  const idbDir = path.join(userDataDir, "Default", "IndexedDB");
  let session: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    session = await launch(userDataDir, script);
    let queries: Query[] = [];
    let targets: Targets | undefined;
    let corpusSummary: CorpusSummary | undefined;
    const seeded = await step("seed", async () => {
      const started = performance.now();
      const done = await (session as NonNullable<typeof session>).page.call<{ summary: CorpusSummary; queries: Query[]; targets: Targets; generating: number; writing: number; usage: number | null }>("seed", options);
      queries = done.queries;
      targets = done.targets;
      corpusSummary = done.summary;
      // LevelDB writes its log and compacts after the transactions commit.
      await sleep(5_000);
      return { seconds: round((performance.now() - started) / 1000), generatingSeconds: round(done.generating / 1000), writingSeconds: round(done.writing / 1000), storageEstimateMB: mb(done.usage), indexedDbOnDiskMB: mb(await directorySize(idbDir)) };
    });
    await session.close();
    session = undefined;
    if (!seeded || targets === undefined) throw new Error("seeding failed");
    result.steps["corpus"] = corpusSummary;
    const { tag, collection, savedAfter } = targets;

    session = await launch(userDataDir, script);
    const { page } = session;
    const s = session;
    await page.call("removeIndex");
    const probeQuery = queries.find((query) => query.kind === "one" && query.band === "common")?.query ?? "the";
    await step("build", async () => {
      const pid = s.extensionPid();
      const before = await s.memory();
      resetPeak(pid);
      const sampler = sampleMemory(pid);
      let during;
      let settled;
      try {
        during = await page.call<{ searches: { at: number; ms: number; building: boolean; matches: number; engineMemory: number }[]; readyMs: number; worstBuildTurn: number | null; worstCommit: number | null; worstCommitParts: Record<string, number> | null; worstPersist: number | null }>("duringBuild", probeQuery, 250, STEP_LIMIT_MS);
        // The worker ends after a chunked build, which releases the memory the build took; the next one runs the merges the build left.
        await sleep(3_000);
        settled = await until(
          async () => {
            const stats = await page.call<EngineStats>("stats");
            // A stats request never starts the engine, so a search opens the index the ended worker left.
            if (stats.status === "closed") await page.call("search", probeQuery);
            return stats.status === "ready" && stats.mergesLeft === 0 ? stats : undefined;
          },
          "the merges after the build",
          10 * 60_000,
        );
      } finally {
        Object.assign(before, { peak: sampler.stop() });
      }
      const building = during.searches.filter((search) => search.building);
      const latencies = summarize(building.map((search) => search.ms));
      return {
        readyMs: round(during.readyMs),
        searchesDuringBuild: { n: latencies.n, p50: round(latencies.p50), p95: round(latencies.p95), max: round(latencies.max), firstMs: round(during.searches[0]?.ms) },
        engineMemoryPeakBytes: Math.max(0, ...during.searches.map((search) => search.engineMemory)),
        worstBuildTurn: during.worstBuildTurn,
        worstCommit: during.worstCommit,
        worstCommitParts: during.worstCommitParts,
        worstPersist: during.worstPersist,
        stats: settled,
        memoryBefore: before,
        memoryAfter: await s.memory(),
      };
    });

    await step("queries", async () => {
      await page.call("queries", queries.slice(0, 10));
      const measured = await page.call<Runs>("queries", queries);
      const all = await page.call<Runs>("requests", repeat(RUNS, { type: "search", query: "", offset: 0, limit: 200 }));
      return { ...describeQueries(queries, measured), all: describeRuns(all) };
    });

    const filters: [string, Filter][] = [
      ["tag", { type: "tag", tag }],
      ["collectionWithDescendants", { type: "collections", ids: [collection], descendants: true }],
      ["savedRange", { type: "saved", after: savedAfter }],
      ["tagAndNotArchived", { type: "and", filters: [{ type: "tag", tag }, { type: "not", filter: { type: "archived" } }] }],
    ];
    await step("filters", async () => {
      const classes: Record<string, ReturnType<typeof describeRuns>> = {};
      for (const [name, filter] of filters) {
        classes[name] = describeRuns(await page.call<Runs>("requests", repeat(RUNS, { type: "search", query: "", filter, offset: 0, limit: 200 })));
        classes[`${name}+word`] = describeRuns(await page.call<Runs>("requests", repeat(RUNS, { type: "search", query: probeQuery, filter, offset: 0, limit: 200 })));
      }
      classes["collectionView"] = describeRuns(await page.call<Runs>("requests", repeat(RUNS, { type: "search", query: "", view: { type: "collection", id: collection }, offset: 0, limit: 200 })));
      return { classes };
    });

    await step("counts", async () => ({
      classes: {
        sidebar: describeRuns(await page.call<Runs>("requests", repeat(RUNS, { type: "counts" }))),
        tagsSitesMonths: describeRuns(await page.call<Runs>("requests", repeat(RUNS, { type: "aggregate", query: "", tags: 20, sites: 20, months: true }))),
        collections: describeRuns(await page.call<Runs>("requests", repeat(RUNS, { type: "aggregate", query: "", collections: true }))),
        tagsSitesMonthsOfWord: describeRuns(await page.call<Runs>("requests", repeat(RUNS, { type: "aggregate", query: probeQuery, tags: 20, sites: 20, months: true }))),
      },
    }));

    await step("paging", async () => {
      const classes: Record<string, ReturnType<typeof describeRuns>> = {};
      for (const offset of [10_000, Math.max(0, options.size - 200)]) {
        classes[`all@${offset}`] = describeRuns(await page.call<Runs>("requests", repeat(RUNS, { type: "search", query: "", offset, limit: 200 })));
        classes[`word@${offset}`] = describeRuns(await page.call<Runs>("requests", repeat(RUNS, { type: "search", query: probeQuery, offset, limit: 200 })));
      }
      const selectAll: { ms: number; read: number; calls: number }[] = [];
      for (let i = 0; i < 3; i++) selectAll.push(await page.call("allIds", "", CHUNK));
      return { classes, selectAllIds: selectAll.map((run) => ({ ...run, ms: round(run.ms) })) };
    });

    await step("sorts", async () => {
      // The sorts take turns, so each request collects and orders its matches again instead of reading the last search's order.
      const classes: Record<string, ReturnType<typeof describeRuns>> = {};
      for (const [suffix, query] of [["", ""], ["+word", probeQuery]] as const) {
        for (const offset of [0, Math.max(0, options.size - 200)]) {
          const runs = await page.call<Runs>("requests", repeat(RUNS, LIST_SORTS).flat().map((sort) => ({ type: "search", query, sort, offset, limit: 200 })));
          LIST_SORTS.forEach((sort, i) => (classes[`${sort}${suffix}@${offset}`] = describeRuns(runs.filter((_, at) => at % LIST_SORTS.length === i))));
        }
      }
      return { classes };
    });

    await step("suggest", async () => {
      const listed = await page.call<{ result: { ids: string[] } }>("timed", { type: "search", query: "", offset: 0, limit: 5_000 });
      const ids = listed.result.ids.filter((_, i) => i % 50 === 0).slice(0, SUGGEST_RUNS);
      return { classes: { suggestTags: describeRuns(await page.call<Runs>("requests", ids.map((id) => ({ type: "suggestTags", id })))) } };
    });

    await step("save", async () => {
      const saves: { writeMs: number; firstSearchMs: number | null; reflectedMs: number; found: boolean; catchUpMs: number | null }[] = [];
      for (let i = 0; i < 3; i++) saves.push(await page.call("save", saveText(`zqxbenchsave${i}`), `zqxbenchsave${i}`, 60_000));
      return { saves: saves.map((save) => ({ ...save, writeMs: round(save.writeMs), firstSearchMs: round(save.firstSearchMs), reflectedMs: round(save.reflectedMs), catchUpMs: round(save.catchUpMs) })) };
    });

    await step("edit", async () => {
      const target = await page.call<{ first: string | null }>("search", probeQuery);
      if (target.first === null) throw new Error("no bookmark to edit");
      const title = await page.call<string | null>("title", target.first);
      const edited = await page.call<{ commit: number; reflected: number; searches: number; found: boolean }>("edit", target.first, `${title} zqxbenchedit`, 60_000);
      return { commitMs: round(edited.commit), reflectedMs: round(edited.reflected), searches: edited.searches, found: edited.found };
    });

    await step("merges", async () => {
      const settled = await until(
        async () => {
          const stats = await page.call<EngineStats>("stats");
          return stats.mergesLeft === 0 ? stats : undefined;
        },
        "the merges",
        10 * 60_000,
      );
      return { stats: settled, workerErrors: (await s.inWorker("0")).errors };
    });

    await step("memoryLoaded", async () => {
      await sleep(2_000);
      return s.memory();
    });

    await step("backgroundStopped", async () => {
      await s.stopWorker();
      const searched = await page.call<{ ms: number }>("search", probeQuery);
      return { firstSearchMs: round(searched.ms), stats: await page.call<EngineStats>("stats") };
    });

    await step("documentClosed", async () => {
      await s.inWorker("chrome.offscreen.closeDocument()");
      await sleep(1_000);
      const searched = await page.call<{ ms: number }>("search", probeQuery);
      const stats = await page.call<EngineStats>("stats");
      return { firstSearchMs: round(searched.ms), stats, memory: await s.memory() };
    });

    await step("listWarm", () => listTiming(s));
    await step("listSorted", async () => {
      const sorted: Record<string, Awaited<ReturnType<typeof listTiming>>> = {};
      for (const sort of LIST_SORTS.filter((sort) => sort !== "best")) sorted[sort] = await listTiming(s, `?sort=${sort}`);
      return sorted;
    });
    await step("listCold", async () => {
      await s.stopWorker();
      return listTiming(s);
    });
    await session.close();

    session = await launch(userDataDir, script);
    const restarted = session;
    await step("restart", async () => {
      const searched = await restarted.page.call<{ ms: number; matches: number }>("search", probeQuery);
      const stats = await restarted.page.call<EngineStats>("stats");
      await sleep(2_000);
      return { firstSearchMs: round(searched.ms), matches: searched.matches, stats, memory: await restarted.memory() };
    });
  } catch (error) {
    result.failures.push({ step: "run", error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) });
  } finally {
    await session?.close();
    // Chromium's child processes can still be writing the profile just after the browser exits.
    await rm(userDataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }).catch((error: unknown) => console.error(`couldn't remove ${userDataDir}:`, error));
  }

  const json = JSON.stringify(result, null, 2);
  if (args.out !== undefined) await writeFile(args.out, json);
  console.log(json);
  console.log(table(result));
  process.exitCode = result.failures.length > 0 ? 1 : 0;
}

async function listTiming(session: Awaited<ReturnType<typeof launch>>, search = "") {
  const observe = `new MutationObserver((_, observer) => {
    if (document.querySelector("[role=row] .title")) {
      window.__firstRows = performance.now();
      observer.disconnect();
    }
  }).observe(document, { childList: true, subtree: true, characterData: true });`;
  const started = performance.now();
  const manager = await session.openTab(`${session.origin}/manager.html${search}`, observe);
  try {
    const firstRows = await until(() => manager.evaluate<number | null>("window.__firstRows ?? null").then((value) => value ?? undefined), "the manager's first rows", STEP_LIMIT_MS);
    await sleep(1_000);
    const dom = await manager.evaluate<{ rows: number; rowcount: string | null; status: string | null }>(
      `({ rows: document.querySelectorAll("[role=row]").length, rowcount: document.querySelector("[role=grid]")?.getAttribute("aria-rowcount") ?? null, status: document.querySelector("[role=status]")?.textContent ?? null })`,
    );
    return { firstRowsMs: round(firstRows), wallMs: round(performance.now() - started), ...dom };
  } finally {
    await manager.close();
  }
}

function table(result: Result): string {
  const s = result.steps as Record<string, Record<string, unknown> | undefined>;
  const rows: [string, unknown][] = [];
  const at = (value: unknown, ...keys: string[]): unknown => keys.reduce<unknown>((object, key) => (object as Record<string, unknown> | undefined)?.[key], value);
  const verdict = (value: unknown, limit: number) => (typeof value === "number" ? `${value} ${value < limit ? "pass" : "FAIL"}` : null);
  rows.push(["bookmarks", result.options.size], ["page text", result.options.text], ["browser", result.browser], ["machine", `${result.machine.cpu}, ${result.machine.nproc} threads, ${result.machine.ramGB} GiB`]);
  rows.push(["load average at start", result.machine.loadAverage.join(" ")]);
  rows.push(["seed: seconds", at(s.seed, "seconds")], ["seed: IndexedDB on disk, MB", at(s.seed, "indexedDbOnDiskMB")]);
  rows.push(["build: until whole, ms", at(s.build, "readyMs")], ["build: searches during it, p50 / p95 / max, ms", `${at(s.build, "searchesDuringBuild", "p50")} / ${at(s.build, "searchesDuringBuild", "p95")} / ${at(s.build, "searchesDuringBuild", "max")} (n ${at(s.build, "searchesDuringBuild", "n")})`]);
  rows.push(["build and its merges: peak private footprint, MB", verdict(mb(at(s.build, "memoryBefore", "peak", "peakPrivate") as number), MEMORY_LIMIT_MB)], ["build: index files, MB", mb(at(s.build, "stats", "bytes") as number)], ["build: engine memory at most, MB", mb(at(s.build, "engineMemoryPeakBytes") as number)], ["build: segments after its merges", at(s.build, "stats", "segments")], ["build: longest turn between requests, ms", round(at(s.build, "worstBuildTurn") as number)], ["build: longest commit / write of its files, ms", `${round(at(s.build, "worstCommit") as number)} / ${round(at(s.build, "worstPersist") as number)}`], ["build: longest commit's parts, ms", Object.entries((at(s.build, "worstCommitParts") ?? {}) as Record<string, number>).map(([part, ms]) => `${part.replace(/Ms$/, "")} ${round(ms)}`).join(", ")]);
  const p95Rows = (step: string, classes: Record<string, ReturnType<typeof describeRuns>> | undefined, names: string[]) => {
    const limit = step === "suggest" ? SUGGEST_P95_LIMIT_MS : P95_LIMIT_MS;
    for (const name of names) {
      const c = classes?.[name];
      rows.push([`${step} ${name}: p50 / p95 / max, ms`, c ? `${c.e2e.p50} / ${verdict(c.e2e.p95, limit)} / ${c.e2e.max} (engine p95 ${c.engine.p95}${Number.isFinite(c.matches.p50) ? `, matches p50 ${c.matches.p50}` : ""})` : null]);
    }
  };
  p95Rows("query", at(s.queries, "classes") as never, ["one", "three", "prefix1", "prefix2", "prefix3"] satisfies QueryKind[]);
  p95Rows("query", { all: at(s.queries, "all") } as never, ["all"]);
  const named = (step: string) => {
    const classes = at(s[step], "classes") as Record<string, ReturnType<typeof describeRuns>> | undefined;
    p95Rows(step, classes, Object.keys(classes ?? {}));
  };
  for (const step of ["filters", "counts", "paging", "sorts", "suggest"]) named(step);
  rows.push(["select all: ids-only reads, ms", (at(s.paging, "selectAllIds") as { ms: number }[] | undefined)?.map((run) => run.ms).join(" / ")]);
  rows.push(["save 1,500 words: reflected in search, ms", (at(s.save, "saves") as { reflectedMs: number }[] | undefined)?.map((save) => save.reflectedMs).join(" / ")]);
  rows.push(["edit: reflected in search, ms", at(s.edit, "reflectedMs")], ["merges: steps / worst, ms", `${at(s.merges, "stats", "timings", "merges")} / ${round(at(s.merges, "stats", "timings", "worstMerge") as number)}`]);
  rows.push(["loaded: extension process private, MB", verdict(mb(at(s.memoryLoaded, "process", "private") as number), MEMORY_LIMIT_MB)], ["loaded: engine memory, MB", mb(at(s.memoryLoaded, "engineMemoryBytes") as number)], ["loaded: engine's files held in memory, MB", mb(at(s.memoryLoaded, "engineCachedBytes") as number)]);
  rows.push(["first search after the background stops, ms", verdict(at(s.backgroundStopped, "firstSearchMs"), RESTART_LIMIT_MS)]);
  rows.push(["first search after the offscreen document closes, ms", verdict(at(s.documentClosed, "firstSearchMs"), RESTART_LIMIT_MS)], ["  engine open, ms", round(at(s.documentClosed, "stats", "timings", "open") as number)]);
  rows.push(["first search after a browser restart, ms", verdict(at(s.restart, "firstSearchMs"), RESTART_LIMIT_MS)], ["  loaded", at(s.restart, "stats", "loaded")], ["  extension process private, MB", mb(at(s.restart, "memory", "process", "private") as number)]);
  rows.push(["list (engine running): first rows, ms", at(s.listWarm, "firstRowsMs")], ["list (after a background stop): first rows, ms", at(s.listCold, "firstRowsMs")], ["list: DOM rows", at(s.listWarm, "rows")]);
  for (const sort of LIST_SORTS.filter((sort) => sort !== "best")) rows.push([`list sorted by ${sort} (engine running): first rows, ms`, at(s.listSorted, sort, "firstRowsMs")]);
  for (const failure of result.failures) rows.push([`FAILED ${failure.step}`, failure.error]);
  const width = Math.max(...rows.map(([label]) => label.length));
  return rows.map(([label, value]) => `${label.padEnd(width)}  ${value ?? "n/a"}`).join("\n");
}

buildExtension();
await run();
