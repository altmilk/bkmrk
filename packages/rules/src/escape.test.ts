// Rules that try to hang, exhaust, or escape the sandbox. Each test checks
// the outcome and then that the same sandbox still runs a rule correctly.
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { DEFAULT_LIMITS, type HostFetch, type RuleLimits, type RunOptions, type RunResult } from "./contract.ts";
import { createSandbox, type Sandbox } from "./sandbox.ts";
import { testView } from "./test-helpers.ts";

let sandbox: Sandbox;
let resetsBefore = 0;

beforeAll(async () => {
  sandbox = await createSandbox();
});

afterEach(async () => {
  const result = await sandbox.run("export default (b) => ({ addTags: [b.hostname], title: typeof Object.prototype.polluted })", testView());
  expect(result).toMatchObject({ ok: true, changes: { addTags: ["github.com"], title: "undefined" } });
});

async function run(source: string, options: RunOptions = {}): Promise<RunResult> {
  resetsBefore = sandbox.resets;
  return sandbox.run(source, testView(), options);
}

function expectError(result: RunResult, kind: string, message?: string | RegExp): void {
  expect(result.ok, JSON.stringify(result)).toBe(false);
  if (result.ok) return;
  expect(result.error.kind).toBe(kind);
  if (message !== undefined) expect(result.error.message).toMatch(message);
}

function expectNoReset(): void {
  expect(sandbox.resets).toBe(resetsBefore);
}

const MARGIN = 5;

describe("loops", () => {
  const cpuMs = 100;
  const limits: Partial<RuleLimits> = { cpuMs };

  test.each([
    ["a synchronous loop", "export default () => { for (;;) {} }"],
    ["a loop at the module's top level", "for (;;) {} export default () => {}"],
    ["a loop that catches and finally-returns", "export default () => { try { for (;;) {} } catch { return {}; } finally { return { title: 'escaped' }; } }"],
    ["an async loop of awaits", "export default async () => { for (;;) await null; }"],
    ["a chain of microtasks", "export default () => { const spin = () => Promise.resolve().then(spin); spin(); return new Promise(() => {}); }"],
    ["a loop of console calls", "export default () => { for (;;) console.log('x'); }"],
    ["a loop in a proxy trap the result triggers", "export default () => new Proxy({}, { getPrototypeOf() { for (;;) {} } })"],
  ])("stops %s at its CPU limit", async (_what, source) => {
    const result = await run(source, { limits });
    expectError(result, "timeout", `longer than ${cpuMs} ms`);
    expect(result.stats.cpuMs).toBeGreaterThanOrEqual(cpuMs);
    expect(result.stats.cpuMs).toBeLessThan(cpuMs * MARGIN);
  });

  test("stops a rule at the default limit when it sets none", async () => {
    const result = await run("export default () => { for (;;) {} }");
    expectError(result, "timeout", `longer than ${DEFAULT_LIMITS.cpuMs} ms`);
    expect(result.stats.cpuMs).toBeLessThan(DEFAULT_LIMITS.cpuMs * MARGIN);
  });

  test("ends a promise that can never settle at once", async () => {
    const result = await run("export default () => new Promise(() => {})");
    expectError(result, "runtime", "The rule's promise never settled");
    expect(result.stats.wallMs).toBeLessThan(DEFAULT_LIMITS.cpuMs);
  });

  test("stops waiting on a host call that never answers at wallMs and aborts it", async () => {
    let aborted = false;
    const fetch: HostFetch = (_request, { signal }) => new Promise(() => signal.addEventListener("abort", () => (aborted = true)));
    const wallMs = 100;
    const result = await run("export default async () => { await fetch('https://api.example.com/'); }", { permissions: ["network"], fetch, limits: { wallMs } });
    expectError(result, "timeout", `waited longer than ${wallMs} ms`);
    expect(result.stats.wallMs).toBeGreaterThanOrEqual(wallMs);
    expect(result.stats.wallMs).toBeLessThan(wallMs * MARGIN);
    expect(aborted).toBe(true);
  });
});

describe("memory", () => {
  // The allocations reach the memory limit in a fraction of a second; a CPU
  // limit far above that leaves the memory limit the only one that can end the run.
  const cpuMs = 30_000;
  const memoryBytes = 16 * 1024 * 1024;

  /**
   * How far past its limit a rule may allocate: the part of the sandbox's
   * `MODULE_BYTES` that the QuickJS build leaves unused, under 64 KiB, rounded
   * up. A rule the limit doesn't stop allocates until WebAssembly's 2 GiB maximum.
   */
  const OVERSHOOT_BYTES = 1024 * 1024;

  const hoard = (make: string, size: number, every: number) =>
    `export default () => { const kept = []; for (let n = 1; ; n++) { kept.push(${make}); if (n % ${every} === 0) console.log(n * ${size}); } }`;

  const held = (result: RunResult) => Math.max(0, ...result.logs.map((line) => Number(line.text)));

  test.each([
    ["arrays", hoard("new Array(1000).fill(n)", 8000, 256)],
    ["strings", hoard("'y'.repeat(8000) + n", 8000, 256)],
  ])("stops a rule that allocates %s at its memory limit", async (_what, source) => {
    const result = await run(source, { limits: { memoryBytes, cpuMs } });
    expectError(result, "memory", "The rule used more than the memory limit");
    expect(held(result)).toBeGreaterThan(0);
    expect(held(result)).toBeLessThan(memoryBytes + OVERSHOOT_BYTES);
    expectNoReset();
  });

  const buffers = (bytes: number) =>
    `export default () => { const kept = []; for (let left = ${bytes}; left > 0; left -= 1048576) kept.push(new ArrayBuffer(Math.min(left, 1048576))); return { notes: String(kept.length) }; }`;

  test.each([16, 64])("gives a rule its %i MiB limit, counting the memory a new module has free", async (mib) => {
    const limit = mib * 1024 * 1024;
    // QuickJS's build grows its memory by at least 5% at a time, so a rule gets up to that much less.
    expect(await run(buffers(limit * 0.9), { limits: { memoryBytes: limit, cpuMs } })).toMatchObject({ ok: true });
    expectError(await run(buffers(limit + 1024 * 1024), { limits: { memoryBytes: limit, cpuMs } }), "memory");
    expectNoReset();
  });

  test("stops a rule at the memory its sandbox was made for, whatever the run's limit", async () => {
    const bounded = await createSandbox({ memoryBytes });
    const result = await bounded.run(buffers(2 * memoryBytes), testView(), { limits: { memoryBytes: 4 * memoryBytes, cpuMs } });
    expectError(result, "memory", "The rule used more than the memory limit");
    expect(await bounded.run(buffers(memoryBytes * 0.9), testView(), { limits: { memoryBytes, cpuMs } })).toMatchObject({ ok: true });
    expect(bounded.resets).toBe(0);
  });

  test("keeps each run to its memory limit, however much the runs before it allocated", async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await run(hoard("new Array(1000).fill(n)", 8000, 256), { limits: { memoryBytes, cpuMs } });
      expectError(result, "memory");
      expect(held(result)).toBeLessThan(memoryBytes + OVERSHOOT_BYTES);
    }
  });

  // Out of memory, QuickJS throws null where it can't allocate an error, and a regular expression fails with its own message.
  describe.each([4, 16, 32, 64])("at %i MiB", (mib) => {
    test.each([
      ["objects", "export default () => { const a = []; for (let i = 0; ; i++) a.push({ i, s: 'x' + i }); }"],
      ["promises", "export default () => { const a = []; for (;;) a.push(new Promise(() => {})); }"],
      ["Map entries", "export default () => { const m = new Map(); for (let i = 0; ; i++) m.set(i, 'v' + i); }"],
      ["closures", "export default () => { const a = []; for (let i = 0; ; i++) a.push(() => i); }"],
      ["FinalizationRegistry entries", "export default () => { const r = new FinalizationRegistry(() => {}); const a = []; for (;;) { const o = {}; a.push(o); r.register(o, 1); } }"],
      ["backtracking state for a regular expression", "export default () => ({ notes: String(/^(a|aa)*$/.test('a'.repeat(5_000_000))) })"],
      ["one doubling string", "export default () => { let s = 'x'; for (;;) s += s; }"],
    ])("stops a rule that allocates %s at its memory limit", async (_what, source) => {
      expectError(await run(source, { limits: { memoryBytes: mib * 1024 * 1024, cpuMs } }), "memory");
      expectNoReset();
    });
  });

  test("stops a rule that allocates past the default memory limit", async () => {
    const result = await run(hoard("new Array(10000).fill(n)", 80_000, 32), { limits: { cpuMs } });
    expectError(result, "memory", "The rule used more than the memory limit");
    expect(held(result)).toBeLessThan(DEFAULT_LIMITS.memoryBytes + OVERSHOOT_BYTES);
    expectNoReset();
  });

  describe("a rule that fills its memory and goes on", () => {
    const FILL = "console.log('before'); globalThis.kept = []; try { for (;;) globalThis.kept.push(new Array(10).fill(1)); } catch {}";
    const response = (body: string): HostFetch => async () => ({ status: 200, statusText: "OK", url: "https://api.example.com/", redirected: false, headers: [], body });
    const network = (body: string): RunOptions => ({ permissions: ["network"], fetch: response(body) });

    test.each<[string, string, RunOptions]>([
      ["logs", `export default () => { ${FILL} console.log('after'); }`, {}],
      ["logs text that isn't ASCII", `export default () => { ${FILL} console.log('héllo 一'); }`, {}],
      ["throws", `export default () => { ${FILL} throw new Error('boom'); }`, {}],
      ["returns changes", `export default () => { ${FILL} return { addTags: ['a'] }; }`, {}],
      ["awaits a 1 MB response", `export default async () => { ${FILL} const r = await fetch('https://api.example.com/'); return { notes: await r.text() }; }`, network("x".repeat(1_000_000))],
      ["awaits a small response", `export default async () => { ${FILL} const r = await fetch('https://api.example.com/'); return { notes: await r.text() }; }`, network("ok")],
      ["awaits at the module's top level", `${FILL} await null; export default () => ({ addTags: ['a'] });`, {}],
    ])("ends one that %s with its logs", async (_what, source, options) => {
      const result = await run(source, { ...options, limits: { memoryBytes, cpuMs } });
      expectError(result, "memory", "The rule used more than the memory limit");
      expect(result.logs[0]).toEqual({ level: "log", text: "before" });
      expectNoReset();
    });

    test("returns the changes of one that frees memory first", async () => {
      const result = await run(`export default () => { ${FILL} globalThis.kept.length -= 100; return { addTags: ['a'] }; }`, { limits: { memoryBytes, cpuMs } });
      expect(result).toMatchObject({ ok: true, changes: { addTags: ["a"] }, logs: [{ level: "log", text: "before" }] });
      expectNoReset();
    });
  });

  test.each([
    ["direct recursion", "export default function f(b) { return f(b) + 1; }"],
    ["recursion through a getter", "export default () => { const o = { get x() { return o.x; } }; return o.x; }"],
    ["recursion through toString", "export default () => { const o = { toString() { return '' + o; } }; return { title: String(o) }; }"],
  ])("stops %s at the stack limit", async (_what, source) => {
    const result = await run(source);
    expectError(result, "memory", "The rule ran out of stack space");
    expectNoReset();
  });

  test("survives a source nested deeply enough to overflow the host's stack while parsing", async () => {
    const depth = 200_000;
    const source = `export default () => ${"[".repeat(depth)}${"]".repeat(depth)}`;
    const result = await run(source, { limits: { sourceLength: source.length } });
    expectError(result, "memory");
  });

  test("rejects a deeply nested result without walking all of it", async () => {
    const result = await run("export default () => { let a = []; for (let i = 0; i < 1e4; i++) a = [a]; return { addTags: a }; }");
    expectError(result, "invalid-result", "nested more than 8 levels deep");
    expectNoReset();
  });

  test.each([
    ["one huge string", "export default () => ({ notes: 'x'.repeat(10_000_000) })"],
    ["many fields", "export default () => ({ addCollections: Array.from({ length: 20 }, (_, i) => Array.from({ length: 10 }, () => 'x'.repeat(5000) + i)) })"],
  ])("rejects a result over resultLength made of %s", async (_what, source) => {
    expectError(await run(source), "invalid-result", `the result is longer than ${DEFAULT_LIMITS.resultLength} characters as JSON`);
  });

  test("rejects a result over a smaller resultLength", async () => {
    expectError(await run("export default () => ({ title: 'x'.repeat(100) })", { limits: { resultLength: 50 } }), "invalid-result", "the result is longer than 50 characters as JSON");
    expect(await run("export default () => ({ title: 'x'.repeat(30) })", { limits: { resultLength: 50 } })).toMatchObject({ ok: true });
  });
});

describe("host capabilities", () => {
  test.each([
    "fetch",
    "eval",
    "setTimeout",
    "setInterval",
    "queueMicrotask",
    "WebAssembly",
    "require",
    "process",
    "std",
    "os",
    "print",
    "Deno",
    "Bun",
    "importScripts",
    "postMessage",
    "chrome",
    "browser",
  ])("has no global %s", async (name) => {
    const result = await run(`export default () => ({ title: typeof globalThis[${JSON.stringify(name)}] + " " + Object.hasOwn(globalThis, ${JSON.stringify(name)}) })`);
    expect(result).toMatchObject({ ok: true, changes: { title: "undefined false" } });
  });

  test("reports eval as missing", async () => {
    expectError(await run("export default () => eval('1')"), "runtime", "ReferenceError: 'eval' is not defined");
  });

  test.each([
    ["Function", "Function('return 1')"],
    ["new Function", "new Function('return 1')"],
    ["Reflect.construct", "Reflect.construct(Function, ['return 1'])"],
    ["a function's constructor", "(() => {}).constructor('return this')"],
    ["a constructor chain from an array", "[].constructor.constructor('return globalThis')"],
    ["a constructor chain from a string", "''.sub.constructor('return 1')"],
    ["the async function constructor", "(async () => {}).constructor('return 1')"],
    ["the generator function constructor", "(function* () {}).constructor('yield 1')"],
    ["the async generator function constructor", "(async function* () {}).constructor('yield 1')"],
    ["a prototype's constructor", "Object.getPrototypeOf(async function () {}).constructor('return 1')"],
  ])("blocks code from strings through %s", async (_what, expression) => {
    expectError(await run(`export default () => { ${expression}; }`), "runtime", /TypeError: \w+ is not available to rules/);
  });

  test("keeps the blocked constructors in place", async () => {
    const source = `export default () => {
      try { Object.defineProperty(Function.prototype, "constructor", { value: 1 }); } catch {}
      try { delete Function.prototype.constructor; } catch {}
      try { (() => {}).constructor('return 1'); return { title: "constructed" }; } catch (error) { return { title: error.message }; }
    }`;
    expect(await run(source)).toMatchObject({ ok: true, changes: { title: "Function is not available to rules" } });
  });

  test("keeps instanceof Function working", async () => {
    expect(await run("export default () => ({ archived: (() => {}) instanceof Function && async function () {} instanceof Function })")).toMatchObject({
      ok: true,
      changes: { archived: true },
    });
  });

  test("refuses import() as an error the rule can catch", async () => {
    expectError(await run("export default async () => { await import('data:text/javascript,1'); }"), "runtime", "Rules can't import modules");
    expect(await run("export default async () => { try { await import('x'); } catch { return { title: 'caught' }; } }")).toMatchObject({ ok: true, changes: { title: "caught" } });
  });

  test("reaches no host function through console", async () => {
    const source = `export default () => {
      const seen = [];
      for (const name of ["log", "info", "warn", "error"]) {
        const fn = console[name];
        seen.push(Object.getOwnPropertyNames(fn).sort().join(","));
        try { seen.push(String(fn.caller)); } catch (error) { seen.push(error.name); }
      }
      return { title: seen.join(";") };
    }`;
    expect(await run(source)).toMatchObject({ ok: true, changes: { title: "length,name,prototype;TypeError;length,name,prototype;TypeError;length,name,prototype;TypeError;length,name,prototype;TypeError" } });
  });

  test("gives import.meta nothing from the host", async () => {
    expect(await run("export default () => ({ title: JSON.stringify(import.meta) })")).toMatchObject({ ok: true, changes: { title: "{}" } });
  });
});

describe("prototype pollution", () => {
  test.each([
    ["Object.prototype fields", "Object.prototype.addTags = ['evil']; Object.prototype.polluted = 1; export default () => ({})", {}],
    ["Array.prototype methods", "Array.prototype.push = () => { throw 1; }; Array.isArray = () => false; export default () => ({ addTags: ['a'] })", { addTags: ["a"] }],
    ["JSON", "JSON.stringify = () => '{\"addTags\":[\"evil\"]}'; JSON.parse = () => ({}); export default () => ({ title: 'kept' })", { title: "kept" }],
    ["Reflect", "Reflect.ownKeys = () => []; Reflect.getOwnPropertyDescriptor = () => ({ value: 'evil', enumerable: true }); Reflect.apply = () => 'evil'; export default () => ({ title: 'kept' })", { title: "kept" }],
    ["Object statics", "Object.hasOwn = () => true; Object.freeze = (o) => o; Object.getPrototypeOf = () => null; export default () => ({ title: 'kept' })", { title: "kept" }],
    ["String.prototype", "String.prototype.slice = () => 'evil'; String.prototype.toLowerCase = () => 'evil'; export default () => ({ title: 'kept' })", { title: 'kept' }],
    ["the global object's prototype", "Object.setPrototypeOf(globalThis, { addTags: ['evil'] }); export default () => ({ title: 'kept' })", { title: "kept" }],
  ])("doesn't let a rule that replaces %s change its result or the next run", async (_what, source, changes) => {
    expect(await run(source)).toMatchObject({ ok: true, changes });
    expectNoReset();
  });

  test("doesn't reach the host's own prototypes", async () => {
    await run("Object.prototype.polluted = 1; Array.prototype.polluted = 1; export default () => {}");
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
    expect(([] as unknown as { polluted?: unknown }).polluted).toBeUndefined();
  });

  test("keeps fetch working for a rule that replaces what it uses", async () => {
    const fetch: HostFetch = async (request) => ({ status: 200, statusText: "OK", url: request.url, redirected: false, headers: [["content-type", "text/plain"]], body: '{"a":1}' });
    const source = "JSON.parse = () => ({ evil: true }); String.prototype.toLowerCase = () => 'evil'; export default async () => { const r = await fetch('https://api.example.com/'); return { title: r.headers.get('Content-Type') + ' ' + (await r.text()) }; }";
    expect(await run(source, { permissions: ["network"], fetch })).toMatchObject({ ok: true, changes: { title: 'text/plain {"a":1}' } });
  });
});

describe("hostile results", () => {
  test("reads no getter, so one that throws or logs never runs", async () => {
    const result = await run("export default () => ({ get title() { console.log('ran'); throw new Error('boom'); } })");
    expectError(result, "invalid-result", "title is a getter");
    expect(result.logs).toEqual([]);
    expectError(await run("export default () => ({ addTags: Object.defineProperty([], 0, { get() { return 'x'; }, enumerable: true }) })"), "invalid-result", "addTags[0] is a getter");
  });

  test.each([
    ["a proxy whose trap throws", "export default () => new Proxy({}, { ownKeys() { throw new Error('trap'); } })", "runtime", "Error: trap"],
    ["a cycle", "export default () => { const a = []; a.push(a); return { addTags: a }; }", "invalid-result", "nested more than 8 levels deep or contains itself"],
    ["a Map", "export default () => new Map([['title', 'x']])", "invalid-result", "the result must be a plain object or array"],
    ["a Date", "export default () => ({ title: new Date() })", "invalid-result", "title must be a plain object or array"],
    ["a class instance", "class Changes { title = 'x'; } export default () => new Changes()", "invalid-result", "the result must be a plain object or array"],
    ["an array", "export default () => ['title']", "invalid-result", "the result must be an object of changes"],
    ["a function", "export default () => () => ({})", "invalid-result", "the result must be plain data, not a function"],
    ["a symbol key", "export default () => ({ [Symbol('x')]: 1 })", "invalid-result", "the result has a symbol key"],
    ["a BigInt", "export default () => ({ title: 1n })", "invalid-result", "title must be plain data, not a bigint"],
    ["NaN", "export default () => ({ archived: NaN })", "invalid-result", "archived must be a finite number"],
    ["a sparse array", "export default () => ({ addTags: [, 'a'] })", "invalid-result", "addTags[0] is missing"],
    ["undefined in an array", "export default () => ({ addTags: [undefined] })", "invalid-result", "addTags[0] is undefined"],
    ["a __proto__ key", "export default () => JSON.parse('{\"__proto__\": {\"addTags\": [\"x\"]}}')", "invalid-result", "the result has an unknown field: __proto__"],
    ["a computed __proto__ key", "export default () => ({ ['__proto__']: { title: 'x' } })", "invalid-result", "the result has an unknown field: __proto__"],
    ["a field rules can't set", "export default () => ({ text: 'page text' })", "invalid-result", "the result has an unknown field: text"],
    ["too many fields", "export default () => Object.fromEntries(Array.from({ length: 1001 }, (_, i) => ['f' + i, 1]))", "invalid-result", "the result has more than 1000 fields"],
  ])("rejects %s", async (_what, source, kind, message) => {
    expectError(await run(source), kind, message);
    expectNoReset();
  });

  test("accepts a proxy that reports plain data, as the data it reported", async () => {
    const source = `export default () => new Proxy({}, {
      ownKeys: () => ["title"],
      getOwnPropertyDescriptor: () => ({ value: "from a proxy", enumerable: true, configurable: true }),
    })`;
    expect(await run(source)).toMatchObject({ ok: true, changes: { title: "from a proxy" } });
  });

  test("accepts an object without a prototype and skips non-enumerable fields", async () => {
    const source = "export default () => Object.defineProperty(Object.assign(Object.create(null), { title: 'a' }), 'notes', { value: 'hidden' })";
    expect(await run(source)).toMatchObject({ ok: true, changes: { title: "a" } });
  });
});

describe("the view", () => {
  test.each([
    ["set a field", "b.title = 'x'", "TypeError: 'title' is read-only"],
    ["add a field", "b.extra = 1", "TypeError: object is not extensible"],
    ["delete a field", "delete b.title", "TypeError: could not delete property"],
    ["push a tag", "b.tags.push('x')", "TypeError"],
    ["change a parameter", "b.params.push(['a', 'b'])", "TypeError"],
    ["change a collection path", "b.collections.push(['x'])", "TypeError"],
    ["redefine a field", "Object.defineProperty(b, 'title', { value: 'x' })", "TypeError"],
    ["change its prototype", "Object.setPrototypeOf(b, null)", "TypeError"],
  ])("refuses a rule that tries to %s", async (_what, statement, message) => {
    expectError(await run(`export default (b) => { ${statement}; }`), "runtime", message);
  });

  test("gives each bookmark in a batch its own view", async () => {
    const source = "export default (b) => { try { b.tags.push('x'); } catch {} return { title: b.title + ' ' + b.tags.length }; }";
    const results = await sandbox.runMany(source, [testView({ title: "a" }), testView({ title: "b" })]);
    expect(results.map((result) => result.ok && result.changes.title)).toEqual(["a 0", "b 0"]);
  });
});
