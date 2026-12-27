import { afterAll, beforeAll, describe, expect, test } from "vitest";
import inc53 from "../hostile/inc53.js?raw";
import lio28 from "../hostile/lio28.js?raw";
import tojsonRun from "../hostile/tojson_run.js?raw";
import x from "../hostile/x.js?raw";
import type { HostFetch, RuleFetchResponse, RunResult } from "./contract.ts";
import { HARD_LIMIT_MARGIN_MS, WorkerSandbox, type RuleWorker, type SpawnWorker } from "./host.ts";
import { TIMEOUT_STREAK } from "./limits.ts";
import { nodeWasmModule, spawnNodeWorker } from "./node-host.ts";
import { testView } from "./test-helpers.ts";

const workers: { worker: RuleWorker; terminated: boolean }[] = [];
const spawn: SpawnWorker = (events) => {
  const worker = spawnNodeWorker(events);
  const entry = { worker, terminated: false };
  workers.push(entry);
  return {
    postMessage: (message, transfer) => worker.postMessage(message, transfer),
    terminate: () => {
      entry.terminated = true;
      worker.terminate();
    },
  };
};

let sandbox: WorkerSandbox;

beforeAll(() => {
  sandbox = new WorkerSandbox({ spawn, wasm: nodeWasmModule });
});

afterAll(() => {
  for (const { worker } of workers) worker.terminate();
});

const CPU_MS = 200;
const HARD_MS = CPU_MS + HARD_LIMIT_MARGIN_MS;

/** The host's timer can fire late on a loaded machine, never early. */
function expectHardTimeout(result: RunResult | undefined): void {
  expect(result).toMatchObject({ ok: false, error: { kind: "timeout", message: `The rule ran longer than ${CPU_MS} ms` } });
  expect(result?.stats.wallMs).toBeGreaterThanOrEqual(HARD_MS);
}

function kind(result: RunResult): string {
  return result.ok ? `ok ${JSON.stringify(result.changes)}` : result.error.kind;
}

describe("hard limits", { timeout: 30_000 }, () => {
  test.each([
    ["includes over 2 ** 53 - 1 items", inc53],
    ["lastIndexOf over 2 ** 28 items", lio28],
    ["includes in a loop at the module's top level after a hashbang", x],
  ])("end a rule that calls %s as a timeout, and the session's next bookmark runs in a new worker", async (_what, source) => {
    const session = sandbox.open(source, { limits: { cpuMs: CPU_MS } });
    try {
      const {
        results: [hostile],
      } = await session.run([testView()]);
      expectHardTimeout(hostile);
      expect(workers.at(-1)?.terminated).toBe(true);
    } finally {
      session.close();
    }
    const before = sandbox.started;
    expect(kind((await sandbox.runMany("export default () => ({ addTags: ['next'] })", [testView()]))[0] as RunResult)).toBe('ok {"addTags":["next"]}');
    expect(sandbox.started).toBe(before + 1);
  });

  test("process the bookmarks after one whose run the host terminated, each with a new worker", async () => {
    const source = "export default (b) => { if (b.title === 'spin') Array.prototype.includes.call({ length: 2 ** 53 - 1 }, 1); return { addTags: [b.title] }; }";
    const before = sandbox.started;
    const results = await sandbox.runMany(source, ["a", "spin", "b", "spin", "c"].map((title) => testView({ title })), { limits: { cpuMs: CPU_MS } });
    expect(results.map(kind)).toEqual(['ok {"addTags":["a"]}', "timeout", 'ok {"addTags":["b"]}', "timeout", 'ok {"addTags":["c"]}']);
    expect(sandbox.started - before).toBe(3);
  });

  test("don't count time waiting on a request toward the CPU limit", async () => {
    const fetch: HostFetch = async (request) => {
      await new Promise((resolve) => setTimeout(resolve, HARD_MS + 300));
      return { status: 200, statusText: "OK", url: request.url, redirected: false, headers: [], body: "late" };
    };
    const source = "export default async () => ({ title: await (await fetch('https://api.example.com/')).text() })";
    const [result] = await sandbox.runMany(source, [testView()], { permissions: ["network"], fetch, limits: { cpuMs: CPU_MS } });
    expect(result).toMatchObject({ ok: true, changes: { title: "late" } });
  });

  test("end a run that spins while one of its requests is outstanding at its CPU limit", async () => {
    const fetch: HostFetch = (request, { signal }) =>
      request.url === "https://hang.example.com/"
        ? new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))))
        : Promise.resolve({ status: 200, statusText: "OK", url: request.url, redirected: false, headers: [], body: "" });
    const source = "export default async () => { fetch('https://hang.example.com/'); await fetch('https://fast.example.com/'); [].includes.call({ length: 2 ** 53 - 1 }, 1); }";
    const [result] = await sandbox.runMany(source, [testView()], { permissions: ["network"], fetch, limits: { cpuMs: CPU_MS } });
    expectHardTimeout(result);
    expect(result?.stats.fetches).toBe(2);
  });

  test("stop the session after TIMEOUT_STREAK runs in a row end as timeouts, counting the streak before the call", async () => {
    const views = Array.from({ length: 20 }, () => testView());
    const session = sandbox.open(inc53, { limits: { cpuMs: CPU_MS } });
    try {
      const { results, stopped } = await session.run(views, { streak: 0 });
      expect(stopped).toBe("timeouts");
      expect(results).toHaveLength(TIMEOUT_STREAK);
      for (const result of results) expectHardTimeout(result);
      const carried = await session.run(views, { streak: TIMEOUT_STREAK - 1 });
      expect(carried.stopped).toBe("timeouts");
      expect(carried.results).toHaveLength(1);
    } finally {
      session.close();
    }
    const source = "export default (b) => { if (b.title === 'spin') [].includes.call({ length: 2 ** 53 - 1 }, 1); }";
    const spins = ["spin", "spin", "ok", "spin", "spin", "ok"].map((title) => testView({ title }));
    const mixed = sandbox.open(source, { limits: { cpuMs: CPU_MS } });
    try {
      const { results, stopped } = await mixed.run(spins, { streak: 0 });
      expect(stopped).toBeUndefined();
      expect(results).toHaveLength(spins.length);
    } finally {
      mixed.close();
    }
  }, 60_000);
});

function scripted(onRun: (seq: number, post: (message: unknown) => void) => void): { spawn: SpawnWorker; fetched: number[] } {
  const fetched: number[] = [];
  const spawn: SpawnWorker = (events) => {
    let terminated = false;
    const post = (message: unknown) => {
      if (!terminated) events.message(message);
    };
    return {
      postMessage: (message) => {
        queueMicrotask(() => {
          if (message.type === "load") post({ type: "loaded" });
          else if (message.type === "compile") post({ type: "compiled", result: { ok: true } });
          else if (message.type === "run") onRun(message.seq, post);
          else if (message.type === "fetched") fetched.push(message.id);
        });
      },
      terminate: () => {
        terminated = true;
      },
    };
  };
  return { spawn, fetched };
}

describe("the CPU clock with a worker that lies", { timeout: 30_000 }, () => {
  const request = { url: "https://api.example.com/", method: "GET", headers: [] };
  const hang: HostFetch = (_request, { signal }) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));

  test("keeps running while a worker says it waits but has no request outstanding", async () => {
    const { spawn } = scripted((seq, post) => post({ type: "waiting", seq }));
    const [result] = await new WorkerSandbox({ spawn }).runMany("", [testView()], { permissions: ["network"], fetch: hang, limits: { cpuMs: CPU_MS } });
    expectHardTimeout(result);
  });

  test("runs again when the host answers a request, whatever the worker says after", async () => {
    const fast: HostFetch = async (asked) => ({ status: 200, statusText: "OK", url: asked.url, redirected: false, headers: [], body: "" });
    const { spawn, fetched } = scripted((seq, post) => {
      post({ type: "fetch", seq, id: 0, request: { ...request, url: "https://hang.example.com/" } });
      post({ type: "fetch", seq, id: 1, request });
      post({ type: "waiting", seq });
    });
    const fetch: HostFetch = (asked, options) => (asked.url === "https://hang.example.com/" ? hang(asked, options) : fast(asked, options));
    const [result] = await new WorkerSandbox({ spawn }).runMany("", [testView()], { permissions: ["network"], fetch, limits: { cpuMs: CPU_MS } });
    expect(fetched).toEqual([1]);
    expectHardTimeout(result);
  });

  test("ends a worker that says it waits at the wall limit", async () => {
    const { spawn } = scripted((seq, post) => {
      post({ type: "fetch", seq, id: 0, request });
      post({ type: "waiting", seq });
    });
    const wallMs = 1500;
    const [result] = await new WorkerSandbox({ spawn }).runMany("", [testView()], { permissions: ["network"], fetch: hang, limits: { cpuMs: CPU_MS, wallMs } });
    expect(result).toMatchObject({ ok: false, error: { kind: "timeout", message: `The rule waited longer than ${wallMs} ms` } });
    expect(result?.stats.wallMs).toBeGreaterThanOrEqual(wallMs + HARD_LIMIT_MARGIN_MS);
  });
});

describe("results from a worker", () => {
  const stats = { cpuMs: 0, wallMs: 0, memoryBytes: 0, fetches: 0 };
  const line = (text: string) => ({ level: "log", text });

  test.each([
    ["the largest number of log lines", { ok: true, changes: {}, logs: Array.from({ length: 10_000 }, () => line("x")), logsTruncated: false, stats }],
    ["the longest log line", { ok: true, changes: {}, logs: [line("x".repeat(1024 * 1024))], logsTruncated: false, stats }],
    ["more requests than the session allows", { ok: true, changes: {}, logs: [], logsTruncated: false, stats: { ...stats, fetches: 100 } }],
    ["changes longer than the session's result length", { ok: true, changes: { notes: "n".repeat(2000) }, logs: [], logsTruncated: false, stats }],
  ])("refuse a result with %s that the largest limits allow, and terminate the worker", async (_what, forged) => {
    let terminated = 0;
    const { spawn } = scripted((seq, post) => post({ type: "result", seq, result: forged }));
    const counted: SpawnWorker = (events) => {
      const worker = spawn(events);
      return { ...worker, terminate: () => (terminated++, worker.terminate()) };
    };
    const [result] = await new WorkerSandbox({ spawn: counted }).runMany("", [testView()], { limits: { resultLength: 1000 } });
    expect(result).toMatchObject({ ok: false, error: { kind: "internal", message: "The rule worker sent a result that isn't valid" } });
    expect(terminated).toBeGreaterThan(0);
  });
});

describe("sessions", () => {
  test("use one worker per session and terminate it when the session closes", async () => {
    const first = workers.length;
    const a = sandbox.open("export default () => ({ addTags: ['a'] })");
    const b = sandbox.open("export default () => ({ addTags: ['b'] })");
    expect((await a.run([testView(), testView()])).results.map(kind)).toEqual(['ok {"addTags":["a"]}', 'ok {"addTags":["a"]}']);
    expect((await b.run([testView()])).results.map(kind)).toEqual(['ok {"addTags":["b"]}']);
    expect((await a.run([testView()])).results.map(kind)).toEqual(['ok {"addTags":["a"]}']);
    const [workerA, workerB] = workers.slice(first);
    expect(workers.length - first).toBe(2);
    expect(workerA?.worker).not.toBe(workerB?.worker);
    a.close();
    expect(workerA?.terminated).toBe(true);
    expect(workerB?.terminated).toBe(false);
    b.close();
    expect(workerB?.terminated).toBe(true);
  });

  test("give every bookmark the compile error of a source that doesn't parse", async () => {
    const results = await sandbox.runMany("export default (", [testView(), testView()]);
    expect(results.map((result) => !result.ok && result.error.kind)).toEqual(["syntax", "syntax"]);
  });

  test("run a rule that throws a value whose toJSON loops, and stop it at its CPU limit", async () => {
    const [result] = await sandbox.runMany(tojsonRun, [testView()], { limits: { cpuMs: CPU_MS } });
    expect(result?.ok).toBe(false);
  });
});

/** A worker that acts as compromised rule code would: on `run` it asks for `requests` and reports the replies as logs. */
function compromised(requests: unknown[]): SpawnWorker {
  return (events) => {
    let pending = 0;
    const replies: unknown[] = [];
    let seq = 0;
    const finish = () => events.message({ type: "result", seq, result: { ok: true, changes: {}, logs: replies.map((reply) => ({ level: "log", text: JSON.stringify(reply) })), logsTruncated: false, stats: { cpuMs: 0, wallMs: 0, memoryBytes: 0, fetches: 0 } } });
    return {
      postMessage: (message) => {
        queueMicrotask(() => {
          if (message.type === "load") events.message({ type: "loaded" });
          else if (message.type === "compile") events.message({ type: "compiled", result: { ok: true } });
          else if (message.type === "run") {
            seq = message.seq;
            pending = requests.length;
            requests.forEach((request, id) => events.message({ type: "fetch", seq, id, request }));
            if (pending === 0) finish();
          } else if (message.type === "fetched") {
            replies[message.id] = message.reply;
            if (--pending === 0) finish();
          }
        });
      },
      terminate: () => {},
    };
  };
}

describe("requests from a worker", () => {
  const request = { url: "https://api.example.com/", method: "GET", headers: [] };
  const counted = () => {
    const calls: number[] = [];
    const fetch: HostFetch = async (asked, { maxLength }) => {
      calls.push(maxLength);
      return { status: 200, statusText: "OK", url: asked.url, redirected: false, headers: [], body: "" };
    };
    return { calls, fetch };
  };
  const replies = (result: RunResult | undefined) => result?.logs.map((line) => JSON.parse(line.text) as { ok: boolean; error?: string });

  test("reach the host's fetch function only with the session's network permission", async () => {
    const { calls, fetch } = counted();
    const [result] = await new WorkerSandbox({ spawn: compromised([request]) }).runMany("", [testView()], { fetch });
    expect(replies(result)).toEqual([{ ok: false, error: "fetch needs the network permission" }]);
    expect(calls).toEqual([]);
  });

  test("stop at the session's request limit and pass its own fetchLength", async () => {
    const { calls, fetch } = counted();
    const [result] = await new WorkerSandbox({ spawn: compromised(Array(4).fill(request)) }).runMany("", [testView()], { fetch, permissions: ["network"], limits: { fetchCount: 3, fetchLength: 123 } });
    expect(replies(result)?.map((reply) => reply.ok)).toEqual([true, true, true, false]);
    expect(calls).toEqual([123, 123, 123]);
  });

  test("refuse requests that aren't valid", async () => {
    const { calls, fetch } = counted();
    const invalid = [{ ...request, url: "file:///etc/passwd" }, { ...request, method: "POST" }, { ...request, extra: 1 }, "https://api.example.com/"];
    const [result] = await new WorkerSandbox({ spawn: compromised(invalid) }).runMany("", [testView()], { fetch, permissions: ["network"] });
    expect(replies(result)).toEqual(Array(4).fill({ ok: false, error: "the request isn't valid" }));
    expect(calls).toEqual([]);
  });

  test("refuse addresses on this device or a local network", async () => {
    const { calls, fetch } = counted();
    const local = ["http://127.1/", "http://[::ffff:7f00:1]/", "http://router.local/", "http://kubernetes.default.svc/"].map((url) => ({ ...request, url }));
    const [result] = await new WorkerSandbox({ spawn: compromised(local) }).runMany("", [testView()], { fetch, permissions: ["network"] });
    expect(replies(result)).toEqual(["127.0.0.1", "[::ffff:7f00:1]", "router.local", "kubernetes.default.svc"].map((host) => ({ ok: false, error: `rules can't fetch addresses on this device or a local network: ${host}` })));
    expect(calls).toEqual([]);
  });
});

describe("replies to the rule", { timeout: 30_000 }, () => {
  test("reject a response the host's fetch function returns that isn't valid at once", async () => {
    const tooMany: [string, string][] = Array.from({ length: 250 }, (_, i) => [`x-${i}`, "1"]);
    const fetch: HostFetch = async (request) => ({ status: 200, statusText: "OK", url: request.url, redirected: false, headers: tooMany, body: "" }) satisfies RuleFetchResponse;
    const source = "export default async () => { try { await fetch('https://api.example.com/'); } catch (error) { return { title: error.message }; } }";
    // A run that waited on the response would end with the request's time limit in its message instead.
    expect(await sandbox.runMany(source, [testView()], { fetch, permissions: ["network"] })).toMatchObject([{ ok: true, changes: { title: "the host returned an invalid response" } }]);
  });
});
