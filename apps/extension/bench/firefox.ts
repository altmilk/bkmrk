// Measures the Firefox extension at a given number of bookmarks, in headless
// Firefox through `web-ext run` and WebDriver BiDi.
//
//   node bench/firefox.ts [--size 50000] [--seed 1] [--no-text] [--out result.json]
//
// FIREFOX overrides the Firefox binary.
import type { Filter } from "@bkmrk/core";
import type { EngineStats } from "@bkmrk/search-engine";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { rolldown } from "rolldown";
import type { CorpusSummary, Query } from "./corpus.ts";
import type { Targets } from "./page.ts";
import { queryClasses, round, summarize } from "./stats.ts";

const ADDON_ID = "extension@bkmrk.app";
const extensionRoot = path.resolve(import.meta.dirname, "..");
const sourceDir = path.join(extensionRoot, ".output/firefox-mv3-bench");
const firefox = process.env.FIREFOX ?? "/usr/bin/firefox";

const { values: args } = parseArgs({
  options: {
    size: { type: "string", default: "50000" },
    seed: { type: "string", default: "1" },
    "no-text": { type: "boolean", default: false },
    out: { type: "string" },
  },
});
const options = {
  size: Number(args.size),
  seed: Number(args.seed),
  text: !args["no-text"],
};
if (!Number.isInteger(options.size) || options.size < 1) throw new Error("--size takes a positive integer");

const P95_LIMIT_MS = 100;
const RESTART_LIMIT_MS = 2_000;
const MEMORY_LIMIT_MB = 300;
const RUNS = 20;
const CHUNK = 5_000;
const STEP_LIMIT_MS = 120 * 60_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const mb = (bytes: number | null | undefined) => (typeof bytes === "number" ? round(bytes / 2 ** 20) : null);
const repeat = <T>(count: number, item: T): T[] => Array.from({ length: count }, () => item);

const result: {
  options: typeof options;
  started: string;
  machine: unknown;
  browser: string | null;
  steps: Record<string, unknown>;
  failures: { step: string; error: string }[];
  events: { at: number; event: string }[];
} = {
  options,
  started: new Date().toISOString(),
  machine: {
    cpu: os.cpus()[0]?.model ?? "unknown",
    nproc: os.availableParallelism(),
    ramGB: round(os.totalmem() / 2 ** 30),
    loadAverage: os.loadavg().map((load) => round(load, 2)),
  },
  browser: null,
  steps: {},
  failures: [],
  events: [],
};
const startedAt = Date.now();

function note(event: string): void {
  const at = Math.round((Date.now() - startedAt) / 1000);
  result.events.push({ at, event });
  console.error(`[${at}s] ${event}`);
}

async function step(name: string, body: () => Promise<unknown>): Promise<boolean> {
  note(
    `${name}: start (load average ${os
      .loadavg()
      .map((load) => load.toFixed(2))
      .join(" ")})`,
  );
  try {
    result.steps[name] = {
      loadAverage: os.loadavg().map((load) => round(load, 2)),
      ...((await body()) as object),
    };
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

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

function startWebExt(bidiPort: number, profile: string): { child: ChildProcess; installed: Promise<void> } {
  const child = spawn(
    "web-ext",
    [
      "run",
      "--source-dir",
      sourceDir,
      "--firefox",
      firefox,
      "--firefox-profile",
      profile,
      "--profile-create-if-missing",
      "--keep-profile-changes",
      // The next run's temporary add-on gets the same origin and finds the bookmarks this one stored.
      "--pref=extensions.webextensions.keepStorageOnUninstall=true",
      "--pref=extensions.webextensions.keepUuidOnUninstall=true",
      "--no-reload",
      "--no-input",
      "--verbose",
      `--arg=--remote-debugging-port=${bidiPort}`,
      "--arg=--remote-allow-system-access",
    ],
    {
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
      env: { ...process.env, MOZ_HEADLESS: "1" },
    },
  );
  const installed = new Promise<void>((resolve, reject) => {
    let buffered = "";
    const lines: string[] = [];
    const onData = (chunk: Buffer) => {
      buffered += chunk.toString("utf8");
      const split = buffered.split("\n");
      buffered = split.pop() ?? "";
      for (const line of split) {
        lines.push(line);
        if (line.includes("as a temporary add-on")) resolve();
      }
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.once("exit", (code) => reject(new Error(`web-ext exited with code ${code} before installing the add-on:\n${lines.slice(-20).join("\n")}`)));
  });
  return { child, installed };
}

function stopWebExt(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.pid === undefined) return resolve();
    const pid = child.pid;
    const force = setTimeout(() => {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // The process group already exited.
      }
    }, 10_000);
    child.once("exit", () => {
      clearTimeout(force);
      resolve();
    });
    child.kill("SIGINT");
  });
}

class Bidi {
  #socket: WebSocket;
  #nextId = 1;
  #pending = new Map<
    number,
    {
      method: string;
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
    }
  >();

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (typeof message.id !== "number") return;
      const pending = this.#pending.get(message.id);
      this.#pending.delete(message.id);
      if (message.type === "error") pending?.reject(new Error(`${pending.method}: ${message.error}: ${message.message}`));
      else pending?.resolve(message.result);
    });
  }

  static async connect(port: number): Promise<Bidi> {
    const deadline = Date.now() + 10_000;
    for (;;) {
      try {
        const socket = new WebSocket(`ws://127.0.0.1:${port}/session`);
        await new Promise((resolve, reject) => {
          socket.addEventListener("open", resolve, { once: true });
          socket.addEventListener("error", reject, { once: true });
        });
        return new Bidi(socket);
      } catch (error) {
        if (Date.now() > deadline) throw error;
        await sleep(250);
      }
    }
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.#nextId++;
    this.#socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) =>
      this.#pending.set(id, {
        method,
        resolve: resolve as (value: unknown) => void,
        reject,
      }),
    );
  }

  async evaluate(context: string, expression: string, awaitPromise = false): Promise<unknown> {
    const response = await this.send<{
      type: string;
      result?: { value?: unknown };
      exceptionDetails?: { text: string };
    }>("script.evaluate", { expression, target: { context }, awaitPromise });
    if (response.type === "exception") throw new Error(`evaluating ${expression.slice(0, 200)}: ${response.exceptionDetails?.text}`);
    return response.result?.value;
  }

  close(): void {
    this.#socket.close();
  }
}

async function call<T>(bidi: Bidi, context: string, name: string, ...params: unknown[]): Promise<T> {
  const json = await bidi.evaluate(context, `bkmrkBench.${name}(...${JSON.stringify(params)}).then((value) => JSON.stringify(value ?? null))`, true);
  return JSON.parse(String(json)) as T;
}

async function bundle(): Promise<string> {
  const build = await rolldown({
    input: path.resolve(import.meta.dirname, "page.ts"),
    platform: "browser",
    logLevel: "warn",
  });
  const { output } = await build.generate({
    format: "iife",
    name: "bkmrkBench",
  });
  await build.close();
  // The bundle calls `chrome.runtime`; Firefox's `browser` namespace returns promises.
  return `(function (chrome) {\n${output[0].code}\nglobalThis.bkmrkBench = bkmrkBench;\n})(browser);`;
}

/** Firefox's extension process, named `WebExtensions`, which hosts the add-on's pages, its background, and their workers. */
function extensionProcess(root: number): number {
  const tree = new Map<number, number[]>();
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const parent = Number(readFileSync(`/proc/${entry}/stat`, "utf8").split(") ")[1]?.split(" ")[1]);
      tree.set(parent, [...(tree.get(parent) ?? []), Number(entry)]);
    } catch {
      // The process exited.
    }
  }
  const found: number[] = [];
  const queue = [root];
  while (queue.length > 0) {
    const pid = queue.shift() as number;
    for (const child of tree.get(pid) ?? []) {
      queue.push(child);
      try {
        if (readFileSync(`/proc/${child}/comm`, "utf8").trim() === "WebExtensions") found.push(child);
      } catch {
        // The process exited.
      }
    }
  }
  if (found.length !== 1) throw new Error(`expected one extension process, found ${found.length}`);
  return found[0] as number;
}

function privateBytes(pid: number): number {
  let total = 0;
  for (const line of readFileSync(`/proc/${pid}/smaps_rollup`, "utf8").split("\n")) {
    const match = /^(Private_Clean|Private_Dirty|Swap):\s+(\d+) kB/.exec(line);
    if (match) total += Number(match[2]) * 1024;
  }
  return total;
}

function sampleMemory(pid: () => number) {
  const started = performance.now();
  let peak = { bytes: 0, at: 0 };
  const samples: [number, number][] = [];
  const timer = setInterval(() => {
    try {
      const bytes = privateBytes(pid());
      samples.push([Math.round(performance.now() - started), Math.round(bytes / 2 ** 20)]);
      if (bytes > peak.bytes) peak = { bytes, at: Math.round(performance.now() - started) };
    } catch {
      // The process exited, or another one hosts the add-on.
    }
  }, 200);
  return () => {
    clearInterval(timer);
    return { ...peak, samples };
  };
}

type Runs = { ms: number; engine: number; count: number }[];

function describeRuns(runs: Runs) {
  const e2e = summarize(runs.map((run) => run.ms));
  const engine = summarize(runs.map((run) => run.engine));
  return {
    n: e2e.n,
    e2e: { p50: round(e2e.p50), p95: round(e2e.p95), max: round(e2e.max) },
    engine: { p95: round(engine.p95) },
  };
}

function saveText(word: string): string {
  const words = Array.from({ length: 1_499 }, (_, i) => `w${(i * 7_919) % 5_000}`);
  words.splice(700, 0, word);
  return words.join(" ");
}

async function run(): Promise<void> {
  const script = await bundle();
  const built = spawnSync(process.execPath, ["-e", `import("wxt").then(({ build }) => build({ root: ${JSON.stringify(extensionRoot)}, browser: "firefox", manifestVersion: 3, outDirTemplate: "firefox-mv3-bench" }))`], {
    cwd: extensionRoot,
    stdio: ["ignore", 2, 2],
  });
  if (built.status !== 0) throw new Error(`building the Firefox extension exited with ${built.status ?? built.signal}`);
  if ((JSON.parse(readFileSync(path.join(sourceDir, "manifest.json"), "utf8")) as { manifest_version: number }).manifest_version !== 3) throw new Error("the benchmark's build isn't Manifest V3");
  const profile = mkdtempSync(path.join(os.tmpdir(), "bkmrk-bench-firefox-"));
  try {
    const seeded = await session(profile, script, async ({ open, bidi }) => {
      const page = await open();
      let done:
        | {
            summary: CorpusSummary;
            queries: Query[];
            targets: Targets;
            usage: number | null;
          }
        | undefined;
      await step("seed", async () => {
        const started = performance.now();
        done = await call<NonNullable<typeof done>>(bidi, page, "seed", options);
        return {
          seconds: round((performance.now() - started) / 1000),
          corpus: done.summary,
          storageEstimateMB: mb(done.usage),
        };
      });
      return done;
    });
    if (seeded === undefined) throw new Error("seeding failed");
    // The rest runs in a fresh browser, as after a restart, so the build's memory starts from what a browser holds then.
    await session(profile, script, (browser) => measure(browser, seeded.queries, seeded.targets));
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

interface Browser {
  bidi: Bidi;
  window: string;
  extension: string;
  pid: () => number;
  open: () => Promise<string>;
  minimize: () => Promise<void>;
  stopBackground: () => Promise<unknown>;
}

async function session<T>(profile: string, script: string, body: (browser: Browser) => Promise<T>): Promise<T> {
  const bidiPort = await freePort();
  const { child, installed } = startWebExt(bidiPort, profile);
  try {
    await installed;
    const bidi = await Bidi.connect(bidiPort);
    const started = await bidi.send<{
      capabilities: { browserVersion: string };
    }>("session.new", { capabilities: {} });
    result.browser = `Firefox ${started.capabilities.browserVersion}`;
    const { contexts } = await bidi.send<{ contexts: { context: string }[] }>("browsingContext.getTree", { "moz:scope": "chrome" });
    const window = contexts[0]?.context as string;
    const host = (await bidi.evaluate(window, `WebExtensionPolicy.getByID(${JSON.stringify(ADDON_ID)}).mozExtensionHostname`)) as string;
    const extension = `WebExtensionPolicy.getByID(${JSON.stringify(ADDON_ID)}).extension`;
    const firefoxPid = child.pid as number;
    const browser: Browser = {
      bidi,
      window,
      extension,
      pid: () => extensionProcess(firefoxPid),
      open: async () => {
        const { context } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
        await bidi.send("browsingContext.navigate", {
          context,
          url: `moz-extension://${host}/manager.html`,
          wait: "complete",
        });
        await bidi.evaluate(context, script);
        return context;
      },
      // about:memory's "Minimize memory usage": every process collects garbage and cycles and frees what it can.
      minimize: async () => {
        await bidi.evaluate(window, `(Services.obs.notifyObservers(null, "child-mmu"), true)`);
        await sleep(3_000);
      },
      stopBackground: () => bidi.evaluate(window, `${extension}.terminateBackground().then(() => true)`, true),
    };
    const value = await body(browser);
    bidi.close();
    return value;
  } finally {
    await stopWebExt(child);
  }
}

async function measure({ bidi, window, extension, pid, open, minimize, stopBackground }: Browser, queries: Query[], targets: Targets): Promise<void> {
  let page = "";
  const { tag, collection, savedAfter } = targets;

  // With no page open and the background stopped, the quota manager can remove the add-on's OPFS files, which hold the index.
  await stopBackground();
  const removeIndex = `new Promise((resolve, reject) => {
      const request = Services.qms.clearStoragesForClient(${extension}.principal, "fs");
      request.callback = () => (request.resultCode === 0 ? resolve("removed") : reject(new Error("clearing OPFS failed: " + request.resultCode)));
    })`;
  const probe = queries.find((query) => query.kind === "one" && query.band === "common")?.query ?? "the";
  await step("build", async () => {
    const samplingStarted = performance.now();
    const peak = sampleMemory(pid);
    let during;
    let settled;
    const removed = await bidi.evaluate(window, removeIndex, true);
    await minimize();
    const privateBefore = privateBytes(pid());
    const buildStarted = Math.round(performance.now() - samplingStarted);
    try {
      page = await open();
      during = await call<{
        searches: { ms: number; building: boolean; engineMemory: number }[];
        readyMs: number;
        worstBuildTurn: number | null;
        worstCommit: number | null;
        worstCommitParts: Record<string, number> | null;
        worstPersist: number | null;
      }>(bidi, page, "duringBuild", probe, 250, STEP_LIMIT_MS);
      await sleep(3_000);
      const started = Date.now();
      for (;;) {
        settled = await call<EngineStats>(bidi, page, "stats");
        if (settled.status === "closed") await call(bidi, page, "timed", { type: "counts" });
        else if (settled.status === "ready" && settled.mergesLeft === 0) break;
        if (Date.now() - started > 10 * 60_000) throw new Error("the merges after the build took over 10 minutes");
        await sleep(500);
      }
    } finally {
      peak();
    }
    const building = summarize(during.searches.filter((search) => search.building).map((search) => search.ms));
    return {
      removed,
      readyMs: round(during.readyMs),
      searchesDuringBuild: {
        n: building.n,
        p50: round(building.p50),
        p95: round(building.p95),
        max: round(building.max),
      },
      worstBuildTurn: round(during.worstBuildTurn),
      worstCommit: round(during.worstCommit),
      worstCommitParts: during.worstCommitParts,
      worstPersist: round(during.worstPersist),
      engineMemoryAtMost: Math.max(...during.searches.map((search) => search.engineMemory)),
      stats: settled,
      privateBefore,
      peakPrivate: peak().bytes,
      peakAtMs: peak().at,
      samples: peak().samples,
      buildStartedMs: buildStarted,
    };
  });

  await step("queries", async () => {
    await call(bidi, page, "queries", queries.slice(0, 10));
    const measured = await call<Runs>(bidi, page, "queries", queries);
    const classes: Record<string, ReturnType<typeof describeRuns>> = {};
    for (const [key, positions] of queryClasses(queries)) classes[key] = describeRuns(positions.map((i) => measured[i] as Runs[number]));
    classes["all"] = describeRuns(await call<Runs>(bidi, page, "requests", repeat(RUNS, { type: "search", query: "", offset: 0, limit: 200 })));
    return { classes };
  });

  const filters: [string, Filter][] = [
    ["tag", { type: "tag", tag }],
    ["collectionWithDescendants", { type: "collections", ids: [collection], descendants: true }],
    ["savedRange", { type: "saved", after: savedAfter }],
    [
      "tagAndNotArchived",
      {
        type: "and",
        filters: [
          { type: "tag", tag },
          { type: "not", filter: { type: "archived" } },
        ],
      },
    ],
  ];
  await step("filters", async () => {
    const classes: Record<string, ReturnType<typeof describeRuns>> = {};
    for (const [name, filter] of filters) {
      classes[name] = describeRuns(
        await call<Runs>(
          bidi,
          page,
          "requests",
          repeat(RUNS, {
            type: "search",
            query: "",
            filter,
            offset: 0,
            limit: 200,
          }),
        ),
      );
      classes[`${name}+word`] = describeRuns(
        await call<Runs>(
          bidi,
          page,
          "requests",
          repeat(RUNS, {
            type: "search",
            query: probe,
            filter,
            offset: 0,
            limit: 200,
          }),
        ),
      );
    }
    return { classes };
  });

  await step("counts", async () => ({
    classes: {
      sidebar: describeRuns(await call<Runs>(bidi, page, "requests", repeat(RUNS, { type: "counts" }))),
      tagsSitesMonths: describeRuns(
        await call<Runs>(
          bidi,
          page,
          "requests",
          repeat(RUNS, {
            type: "aggregate",
            query: "",
            tags: 20,
            sites: 20,
            months: true,
          }),
        ),
      ),
      collections: describeRuns(await call<Runs>(bidi, page, "requests", repeat(RUNS, { type: "aggregate", query: "", collections: true }))),
    },
  }));

  await step("paging", async () => {
    const classes: Record<string, ReturnType<typeof describeRuns>> = {};
    classes[`all@${Math.max(0, options.size - 200)}`] = describeRuns(
      await call<Runs>(
        bidi,
        page,
        "requests",
        repeat(RUNS, {
          type: "search",
          query: "",
          offset: Math.max(0, options.size - 200),
          limit: 200,
        }),
      ),
    );
    const selectAll = await call<{ ms: number; read: number; calls: number }>(bidi, page, "allIds", "", CHUNK);
    return { classes, selectAllIds: { ...selectAll, ms: round(selectAll.ms) } };
  });

  await step("save", async () => {
    const saves = [];
    for (let i = 0; i < 3; i++) {
      const word = `zqfirefox${i}save`;
      saves.push(await call<{ reflectedMs: number; found: boolean }>(bidi, page, "save", saveText(word), word, 60_000));
    }
    return { saves };
  });

  await step("memoryLoaded", async () => {
    await sleep(2_000);
    await minimize();
    const stats = await call<EngineStats>(bidi, page, "stats");
    return {
      private: privateBytes(pid()),
      engineMemoryBytes: stats.memoryBytes,
      segments: stats.segments,
      indexBytes: stats.bytes,
    };
  });

  await step("backgroundStopped", async () => {
    const searches = [];
    for (let i = 0; i < 3; i++) {
      await call(bidi, page, "timed", { type: "counts" });
      await sleep(1_000);
      await stopBackground();
      const found = await call<{ ms: number; matches: number }>(bidi, page, "search", probe);
      const stats = await call<EngineStats>(bidi, page, "stats");
      searches.push({
        firstSearchMs: round(found.ms),
        matches: found.matches,
        loaded: stats.loaded,
        openMs: round(stats.timings.open),
      });
      await sleep(2_000);
    }
    return { searches, private: privateBytes(pid()) };
  });
}

function at(step: unknown, ...keys: string[]): unknown {
  let value = step;
  for (const key of keys) value = (value as Record<string, unknown> | undefined)?.[key];
  return value;
}

function table(): void {
  const s = result.steps as Record<string, unknown>;
  const rows: [string, unknown][] = [
    ["bookmarks", options.size],
    ["page text", options.text],
    ["browser", result.browser],
    ["seed: seconds", at(s.seed, "seconds")],
    ["build: until whole, ms", at(s.build, "readyMs")],
    ["build: index removed first", at(s.build, "removed")],
    ["build: loaded", at(s.build, "stats", "loaded")],
    ["build: searches during it, p50 / p95 / max, ms", `${at(s.build, "searchesDuringBuild", "p50")} / ${at(s.build, "searchesDuringBuild", "p95")} / ${at(s.build, "searchesDuringBuild", "max")} (n ${at(s.build, "searchesDuringBuild", "n")})`],
    ["build: longest turn between requests, ms", at(s.build, "worstBuildTurn")],
    ["build: longest commit / write of its files, ms", `${at(s.build, "worstCommit")} / ${at(s.build, "worstPersist")}`],
    ["build: longest commit's parts, ms", Object.entries((at(s.build, "worstCommitParts") ?? {}) as Record<string, number>).map(([part, ms]) => `${part.replace(/Ms$/, "")} ${round(ms)}`).join(", ")],
    ["build: private before, MB", mb(at(s.build, "privateBefore") as number)],
    ["build and its merges: peak private, MB", `${mb(at(s.build, "peakPrivate") as number)} at ${at(s.build, "peakAtMs")} ms ${(mb(at(s.build, "peakPrivate") as number) ?? Infinity) < MEMORY_LIMIT_MB ? "pass" : "FAIL"}`],
    ["build: engine memory at most, MB", mb(at(s.build, "engineMemoryAtMost") as number)],
    ["merges after the build: steps / worst, ms", `${at(s.build, "stats", "timings", "merges")} / ${round(at(s.build, "stats", "timings", "worstMerge") as number)}`],
  ];
  for (const name of ["queries", "filters", "counts", "paging"]) {
    for (const [key, value] of Object.entries((at(s[name], "classes") ?? {}) as Record<string, ReturnType<typeof describeRuns>>)) {
      if (key.includes("/")) continue;
      rows.push([`${name} ${key}: p50 / p95 / max, ms`, `${value.e2e.p50} / ${value.e2e.p95} ${(value.e2e.p95 ?? Infinity) < P95_LIMIT_MS ? "pass" : "FAIL"} / ${value.e2e.max} (engine p95 ${value.engine.p95})`]);
    }
  }
  rows.push(["select all: ids-only read, ms", at(s.paging, "selectAllIds", "ms")]);
  rows.push(["save 1,500 words: reflected in search, ms", ((at(s.save, "saves") ?? []) as { reflectedMs: number }[]).map((save) => round(save.reflectedMs)).join(" / ")]);
  const loaded = mb(at(s.memoryLoaded, "private") as number);
  rows.push(
    ["loaded: extension process private, MB", `${loaded} ${(loaded ?? Infinity) < MEMORY_LIMIT_MB ? "pass" : "FAIL"}`],
    ["loaded: engine memory, MB", mb(at(s.memoryLoaded, "engineMemoryBytes") as number)],
    ["loaded: index files, MB / segments", `${mb(at(s.memoryLoaded, "indexBytes") as number)} / ${at(s.memoryLoaded, "segments")}`],
  );
  const stops = (at(s.backgroundStopped, "searches") ?? []) as {
    firstSearchMs: number;
    loaded: string;
    openMs: number;
  }[];
  rows.push([
    "first search after the background stops, ms",
    `${stops.map((stop) => stop.firstSearchMs).join(" / ")} ${stops.length > 0 && stops.every((stop) => stop.firstSearchMs < RESTART_LIMIT_MS) ? "pass" : "FAIL"} (loaded ${stops.map((stop) => stop.loaded).join(", ")}; open ${stops.map((stop) => stop.openMs).join(" / ")} ms)`,
  ]);
  for (const failure of result.failures) rows.push([`FAILED ${failure.step}`, failure.error]);
  const width = Math.max(...rows.map(([label]) => label.length));
  for (const [label, value] of rows) console.log(`${label.padEnd(width)}  ${String(value)}`);
}

try {
  await run();
} catch (error) {
  result.failures.push({
    step: "run",
    error: error instanceof Error ? error.message : String(error),
  });
} finally {
  if (args.out !== undefined) await writeFile(args.out, JSON.stringify(result, null, 2));
  table();
}
process.exit(result.failures.length === 0 ? 0 : 1);
