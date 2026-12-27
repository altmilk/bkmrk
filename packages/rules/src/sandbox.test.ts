import { beforeAll, describe, expect, test, vi } from "vitest";
import hb1 from "../hostile/hb1.js?raw";
import hb2 from "../hostile/hb2.js?raw";
import hb3 from "../hostile/hb3.js?raw";
import { QuickJSContext } from "quickjs-emscripten-core";
import type { HostFetch, RuleFetchRequest, RuleFetchResponse, RunResult } from "./contract.ts";
import { createSandbox, type Sandbox } from "./sandbox.ts";
import { testView } from "./test-helpers.ts";

let sandbox: Sandbox;

beforeAll(async () => {
  sandbox = await createSandbox();
});

function changes(result: RunResult) {
  if (!result.ok) throw new Error(`the rule failed: ${JSON.stringify(result.error)}`);
  return result.changes;
}

function hostFetch(routes: Record<string, Partial<RuleFetchResponse> | Error>) {
  const requests: RuleFetchRequest[] = [];
  const fetch: HostFetch = async (request) => {
    requests.push(request);
    const route = routes[request.url];
    if (route === undefined) throw new Error(`no route for ${request.url}`);
    if (route instanceof Error) throw route;
    return { status: 200, statusText: "OK", url: request.url, redirected: false, headers: [], body: "", ...route };
  };
  return { fetch, requests };
}

describe("compile", () => {
  test("accepts a rule without running any of it", async () => {
    expect(await sandbox.compile("export default () => {}; for (;;) {}")).toEqual({ ok: true });
    expect(await sandbox.compile("await new Promise(() => {}); export default () => {}")).toEqual({ ok: true });
  });

  test.each([
    ["x = ;", 1, 5],
    ["export default () => {\n  return {\n    title: ,\n  };\n};", 3, 12],
    ["#!/usr/bin/env rule\nexport default x y", 2, 18],
  ])("reports where %j fails to parse", async (source, line, column) => {
    expect(await sandbox.compile(source)).toEqual({ ok: false, error: expect.objectContaining({ kind: "syntax", line, column }) });
  });

  // hb1 throws a value whose toJSON loops and hb2 loops, each on the hashbang's line after a carriage return.
  // The meter counts wall time, so a limit only a loop reaches keeps a thread a busy machine stalls from reading as one.
  const loopsOnly = 1_000;
  test.each([
    ["a carriage return", "\r"],
    ["U+2028", "\u2028"],
    ["U+2029", "\u2029"],
    ["a carriage return and line feed", "\r\n"],
    ["a line feed", "\n"],
  ])("runs none of the code after a hashbang that ends at %s, and runs it metered", async (_what, terminator) => {
    for (const source of [hb1.replace("\r", terminator), hb2.replace("\r", terminator)]) {
      expect(await sandbox.compile(source, { cpuMs: loopsOnly })).toEqual({ ok: true });
    }
    expect((await sandbox.runMany(hb1.replace("\r", terminator), [testView(), testView()], { limits: { cpuMs: loopsOnly } })).map((result) => !result.ok && result.error.kind)).toEqual(["runtime", "runtime"]);
    expect((await sandbox.runMany(hb2.replace("\r", terminator), [testView()], { limits: { cpuMs: 100 } })).map((result) => !result.ok && result.error.kind)).toEqual(["timeout"]);
  });

  test("runs none of the code after a hashbang that ends at U+2028 in the reviewer's rule", async () => {
    expect(await sandbox.compile(hb3, { cpuMs: loopsOnly })).toEqual({ ok: true });
  });

  test("rejects imports and sources over the length limit", async () => {
    expect(await sandbox.compile("import x from 'y'; export default x")).toEqual({ ok: false, error: { kind: "runtime", message: "Rules can't import modules" } });
    expect(await sandbox.compile("x".repeat(11), { sourceLength: 10 })).toEqual({ ok: false, error: { kind: "syntax", message: "The rule is longer than 10 characters" } });
  });
});

describe("run", () => {
  test("runs a rule that tags and files a bookmark", async () => {
    const source = `export default function (bookmark) {
  if (bookmark.host === "github.com") {
    return { addTags: ["code"], collection: "Repos" };
  }
  if (bookmark.text.length > 12000) {
    return { addTags: ["longread"] };
  }
}`;
    expect(changes(await sandbox.run(source, testView()))).toEqual({ addTags: ["code"], addCollections: [["Repos"]] });
    expect(changes(await sandbox.run(source, testView({ host: "example.com", text: "x".repeat(12001) })))).toEqual({ addTags: ["longread"] });
    expect(changes(await sandbox.run(source, testView({ host: "example.com" })))).toEqual({});
  });

  test("awaits async rules, top-level await, and promise chains", async () => {
    expect(changes(await sandbox.run("export default async () => { await null; return { title: 'a' }; }", testView()))).toEqual({ title: "a" });
    expect(changes(await sandbox.run("const t = await Promise.resolve('b'); export default () => ({ title: t })", testView()))).toEqual({ title: "b" });
    expect(changes(await sandbox.run("export default () => Promise.resolve().then(() => ({ title: 'c' }))", testView()))).toEqual({ title: "c" });
  });

  test("reports the rule's line and column for an error it throws, and keeps only its frames", async () => {
    const result = await sandbox.run("function inner(b) {\n  return b.missing.field;\n}\nexport default (b) => inner(b);", testView());
    expect(result).toMatchObject({ ok: false, error: { kind: "runtime", message: "TypeError: cannot read property 'field' of undefined", line: 2, column: 19 } });
    if (!result.ok) expect(result.error.stack?.split("\n").every((frame) => frame.includes("rule.js:"))).toBe(true);
  });

  test("describes thrown values that aren't errors", async () => {
    expect(await sandbox.run("export default () => { throw 'plain'; }", testView())).toMatchObject({ error: { kind: "runtime", message: "The rule threw plain" } });
    expect(await sandbox.run("export default async () => { throw { name: 'Custom', message: 'm' }; }", testView())).toMatchObject({ error: { kind: "runtime", message: "Custom: m" } });
  });

  test("captures console lines by level and cuts them at the limits", async () => {
    const result = await sandbox.run("export default (b) => { console.log('a', 1, {x: [1]}); console.info(b.host); console.warn(null); console.error(() => 1); }", testView());
    expect(result.logs).toEqual([
      { level: "log", text: 'a 1 {"x":[1]}' },
      { level: "info", text: "github.com" },
      { level: "warn", text: "null" },
      { level: "error", text: "[function]" },
    ]);
    expect(result.logsTruncated).toBe(false);

    const lines = await sandbox.run("export default () => { for (let i = 0; i < 10; i++) console.log(i); }", testView(), { limits: { logLines: 3 } });
    expect(lines.logs.map((line) => line.text)).toEqual(["0", "1", "2"]);
    expect(lines.logsTruncated).toBe(true);

    const length = await sandbox.run("export default () => { console.log('abcdef'); console.log('ghijkl'); }", testView(), { limits: { logLength: 8 } });
    expect(length.logs.map((line) => line.text)).toEqual(["abcdef", "gh"]);
    expect(length.logsTruncated).toBe(true);
  });

  test("ends a run as a timeout when its thread stalls past the CPU limit before the rule's code runs", async () => {
    // Each reading of the clock is a second past the last, as on a machine that stalls the thread between them.
    const real = performance.now.bind(performance);
    let stalled = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => real() + (stalled += 1000));
    try {
      const result = await sandbox.run("export default () => ({ addTags: ['x'] })", testView());
      expect(result).toMatchObject({ ok: false, error: { kind: "timeout", message: "The rule ran longer than 200 ms" } });
    } finally {
      clock.mockRestore();
    }
  });

  test("fails a run as internal, not as the rule's memory, when the module's memory refuses to grow before the rule's code runs", async () => {
    // The sandbox's memory is the one whose grow it wraps; the prelude runs while it refuses to grow and fails, before any of the rule's code.
    const memories: WebAssembly.Memory[] = [];
    const Memory = WebAssembly.Memory;
    const recorded = vi.spyOn(WebAssembly, "Memory").mockImplementation(function (descriptor: WebAssembly.MemoryDescriptor) {
      const memory = new Memory(descriptor);
      memories.push(memory);
      return memory;
    } as never);
    const evalCode = QuickJSContext.prototype.evalCode;
    const prelude = vi.spyOn(QuickJSContext.prototype, "evalCode").mockImplementation(function (this: QuickJSContext, code: string, filename?: string, options?: Parameters<QuickJSContext["evalCode"]>[2]) {
      if (filename !== "bkmrk:prelude") return evalCode.call(this, code, filename, options);
      try {
        memories.find((memory) => Object.hasOwn(memory, "grow"))?.grow(1 << 15);
      } catch {
        // The refusal the run reads.
      }
      return evalCode.call(this, "throw new Error('out of memory')", filename, options);
    });
    try {
      const own = await createSandbox();
      expect(await own.run("export default () => ({ addTags: ['x'] })", testView())).toMatchObject({ ok: false, error: { kind: "internal" } });
    } finally {
      prelude.mockRestore();
      recorded.mockRestore();
    }
  });

  test("returns the run's stats", async () => {
    const result = await sandbox.run("export default () => { const a = []; for (let i = 0; i < 1e5; i++) a.push(i); }", testView());
    expect(result.ok).toBe(true);
    expect(result.stats.cpuMs).toBeGreaterThan(0);
    expect(result.stats.wallMs).toBeGreaterThanOrEqual(result.stats.cpuMs);
    expect(result.stats.memoryBytes).toBeGreaterThan(0);
    expect(result.stats.fetches).toBe(0);
  });

  test("rejects limits outside their bounds", async () => {
    await expect(sandbox.run("export default () => {}", testView(), { limits: { cpuMs: 0 } })).rejects.toThrow(RangeError);
    await expect(sandbox.run("export default () => {}", testView(), { limits: { cpuMs: 60_001 } })).rejects.toThrow(RangeError);
    await expect(sandbox.run("export default () => {}", testView(), { limits: { other: 1 } as never })).rejects.toThrow(TypeError);
  });
});

describe("fetch", () => {
  test("keeps the outcome of a rule that holds ten 1 MB responses, whose runtime QuickJS can't free, and logs no error", async () => {
    const host = hostFetch(Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`https://api.example.com/${i}`, { body: "x".repeat(1_000_000) }])));
    const source = "export default async () => { const kept = []; for (let i = 0; i < 10; i++) kept.push(await (await fetch('https://api.example.com/' + i)).text()); return { notes: String(kept.length) }; }";
    // The QuickJS build binds console.error as it loads.
    const errors = vi.spyOn(console, "error");
    try {
      const own = await createSandbox();
      expect(changes(await own.run(source, testView(), { permissions: ["network"], fetch: host.fetch }))).toEqual({ notes: "10" });
      // QuickJS leaks an object in an async function that parses about 10 MB of JSON after an await.
      expect(own.resets).toBe(1);
      expect(changes(await own.run("export default () => ({ addTags: ['after'] })", testView()))).toEqual({ addTags: ["after"] });
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });

  test("reaches the host's fetch function only with the network permission", async () => {
    const host = hostFetch({ "https://api.example.com/": { body: "{}" } });
    const source = "export default async () => { await fetch('https://api.example.com/'); }";
    expect(await sandbox.run(source, testView(), { fetch: host.fetch })).toMatchObject({ ok: false, error: { kind: "permission", line: 1 } });
    expect(await sandbox.run("export default () => ({ title: typeof fetch })", testView(), { fetch: host.fetch })).toMatchObject({ changes: { title: "undefined" } });
    expect(host.requests).toEqual([]);
    expect(await sandbox.run(source, testView(), { permissions: ["network"], fetch: host.fetch })).toMatchObject({ ok: true, stats: { fetches: 1 } });
    expect(host.requests).toEqual([{ url: "https://api.example.com/", method: "GET", headers: [] }]);
  });

  test("gives the rule a response with status, allowed headers, text, and JSON", async () => {
    const host = hostFetch({
      "https://api.example.com/words?id=1": {
        status: 201,
        statusText: "Created",
        headers: [
          ["Content-Type", "application/json"],
          ["set-cookie", "secret=1"],
        ],
        body: '{"words": 900}',
      },
    });
    const source = `export default async () => {
      const response = await fetch("https://api.example.com/words?id=1", { method: "get", headers: { Accept: "application/json" } });
      const body = await response.json();
      return { title: [response.ok, response.status, response.statusText, response.headers.get("CONTENT-TYPE"), response.headers.has("set-cookie"), body.words, await response.text()].join("|") };
    }`;
    expect(changes(await sandbox.run(source, testView(), { permissions: ["network"], fetch: host.fetch }))).toEqual({
      title: 'true|201|Created|application/json|false|900|{"words": 900}',
    });
    expect(host.requests).toEqual([{ url: "https://api.example.com/words?id=1", method: "GET", headers: [["accept", "application/json"]] }]);
  });

  test.each([
    ["a non-web address", "fetch('file:///etc/passwd')", "rules can't fetch file: addresses"],
    ["an address on this device", "fetch('http://127.1:8080/')", "rules can't fetch addresses on this device or a local network: 127.0.0.1"],
    ["a public host named by number", "fetch('https://8.8.8.8/')", "rules can't fetch addresses that name their host by number: 8.8.8.8"],
    ["a public IPv6 host", "fetch('https://[2606:4700:4700::1111]/')", "rules can't fetch addresses that name their host by number: [2606:4700:4700::1111]"],
    ["a POST", "fetch('https://api.example.com/', { method: 'POST' })", "fetch supports only GET and HEAD"],
    ["a request object", "fetch({ url: 'https://api.example.com/' })", "fetch takes the address as a string"],
    ["a body", "fetch('https://api.example.com/', { body: 'x' })", "fetch takes an address and an optional object with method and headers"],
    ["a host failure", "fetch('https://down.example.com/')", "offline"],
  ])("refuses %s with a TypeError the rule can catch", async (_what, call, message) => {
    const host = hostFetch({ "https://down.example.com/": new Error("offline") });
    const source = `export default async () => { try { await ${call}; return { title: "fetched" }; } catch (error) { return { title: error.name + ": " + error.message }; } }`;
    expect(changes(await sandbox.run(source, testView(), { permissions: ["network"], fetch: host.fetch }))).toEqual({ title: `TypeError: ${message}` });
  });

  test("stops at fetchCount requests per bookmark", async () => {
    const host = hostFetch({ "https://api.example.com/": {} });
    const source = "export default async () => { let n = 0; try { for (;;) { await fetch('https://api.example.com/'); n++; } } catch (error) { return { title: n + ' ' + error.message }; } }";
    const result = await sandbox.run(source, testView(), { permissions: ["network"], fetch: host.fetch, limits: { fetchCount: 3 } });
    expect(changes(result)).toEqual({ title: "3 a rule can make at most 3 requests per bookmark" });
    expect(result.stats.fetches).toBe(3);
    expect(host.requests).toHaveLength(3);
  });

  test("fails a response longer than fetchLength, and passes the limit to the host", async () => {
    let maxLength = 0;
    const fetch: HostFetch = async (request, options) => {
      maxLength = options.maxLength;
      return { status: 200, statusText: "", url: request.url, redirected: false, headers: [], body: "x".repeat(11) };
    };
    const source = "export default async () => { try { await fetch('https://api.example.com/'); } catch (error) { return { title: error.message }; } }";
    expect(changes(await sandbox.run(source, testView(), { permissions: ["network"], fetch, limits: { fetchLength: 10 } }))).toEqual({ title: "the response is longer than 10 characters" });
    expect(maxLength).toBe(10);
  });

  test("fails a request the host doesn't answer within fetchMs and aborts its signal", async () => {
    let aborted = false;
    const fetch: HostFetch = (_request, { signal }) =>
      new Promise(() => {
        signal.addEventListener("abort", () => (aborted = true));
      });
    const source = "export default async () => { try { await fetch('https://api.example.com/'); } catch (error) { return { title: error.message }; } }";
    expect(changes(await sandbox.run(source, testView(), { permissions: ["network"], fetch, limits: { fetchMs: 50 } }))).toEqual({ title: "the request took longer than 50 ms" });
    expect(aborted).toBe(true);
  });

  test("rejects a response from the host that isn't one", async () => {
    const fetch = (async () => ({ status: "200" })) as unknown as HostFetch;
    const source = "export default async () => { try { await fetch('https://api.example.com/'); } catch (error) { return { title: error.message }; } }";
    expect(changes(await sandbox.run(source, testView(), { permissions: ["network"], fetch }))).toEqual({ title: "the host returned an invalid response" });
  });
});

describe("one rule at a time", () => {
  test("refuses a run or a compile while a run waits for a response, and runs again after", async () => {
    let answer: () => void = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    let asked: () => void = () => {};
    const waiting = new Promise<void>((resolve) => (asked = resolve));
    const fetch: HostFetch = async (request) => {
      asked();
      await answered;
      return { status: 200, statusText: "OK", url: request.url, redirected: false, headers: [], body: "" };
    };
    const first = sandbox.run("export default async () => { await fetch('https://api.example.com/'); return { addTags: ['first'] }; }", testView(), { permissions: ["network"], fetch });
    await waiting;
    await expect(sandbox.run("export default () => ({})", testView())).rejects.toThrow("A sandbox runs one rule at a time");
    await expect(sandbox.compile("export default () => ({})")).rejects.toThrow("A sandbox runs one rule at a time");
    answer();
    expect(changes(await first)).toEqual({ addTags: ["first"] });
    expect(changes(await sandbox.run("export default () => ({ addTags: ['after'] })", testView()))).toEqual({ addTags: ["after"] });
  });
});

describe("runMany", () => {
  test("runs each bookmark in a fresh context and keeps results in order", async () => {
    const source = "globalThis.count = (globalThis.count ?? 0) + 1; Object.prototype.polluted = 1; export default (b) => ({ title: b.title + ' ' + count })";
    const results = await sandbox.runMany(source, [testView({ title: "a" }), testView({ title: "b" }), testView({ title: "c" })]);
    expect(results.map(changes)).toEqual([{ title: "a 1" }, { title: "b 1" }, { title: "c 1" }]);
  });

  test("gives every bookmark the syntax error of a rule that doesn't parse", async () => {
    const results = await sandbox.runMany("export default (", [testView(), testView()]);
    expect(results.map((result) => !result.ok && result.error.kind)).toEqual(["syntax", "syntax"]);
  });

  test("isolates failures: a bookmark whose run fails doesn't affect the next", async () => {
    const source = "export default (b) => { if (b.title === 'loop') for (;;) {} if (b.title === 'throw') throw new Error('x'); return { addTags: [b.title] }; }";
    const results = await sandbox.runMany(source, ["a", "loop", "b", "throw", "c"].map((title) => testView({ title })), { limits: { cpuMs: 50 } });
    expect(results.map((result) => (result.ok ? result.changes.addTags?.[0] : result.error.kind))).toEqual(["a", "timeout", "b", "runtime", "c"]);
  });
});
