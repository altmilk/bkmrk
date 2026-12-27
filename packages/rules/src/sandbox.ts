import variant from "@jitl/quickjs-wasmfile-release-sync";
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSContext,
  type QuickJSDeferredPromise,
  type QuickJSHandle,
  type QuickJSRuntime,
  type QuickJSWASMModule,
} from "quickjs-emscripten-core";
import * as v from "valibot";
import { checkChanges } from "./changes.ts";
import {
  LOG_LEVELS,
  RESPONSE_HEADERS,
  type BookmarkView,
  type LogLine,
  type RuleError,
  type RuleFetchRequest,
  type RuleLimits,
  type RunOptions,
  type RunResult,
} from "./contract.ts";
import { numericHost, UNREACHABLE, unreachableAddress } from "./address.ts";
import { resolveLimits } from "./limits.ts";
import { PRELUDE } from "./prelude.ts";

const PARSE_GUARD = "throw 0;";

const RULE_FILE = "rule.js";

export interface SandboxOptions {
  /** Returns the bytes of QuickJS's `.wasm` file. Without it or `wasmModule`, the variant loads the file next to its own script. */
  wasm?: () => Promise<ArrayBuffer>;
  wasmModule?: WebAssembly.Module;
  /**
   * The largest `memoryBytes` of any run: WebAssembly refuses to grow the
   * module's memory past what that limit allows, whatever a run's limit.
   * Without it, the memory can grow to WebAssembly's 2 GiB maximum.
   */
  memoryBytes?: number;
}

export type CompileResult = { ok: true } | { ok: false; error: RuleError };

export interface SandboxRunOptions extends RunOptions {
  /**
   * Called with `true` when QuickJS has no jobs left to run and the run
   * waits only for its requests, and with `false` when it runs again.
   */
  onWait?: (waiting: boolean) => void;
}

/**
 * Runs rules in QuickJS. Every run gets a new runtime and context, so nothing a
 * rule does survives its run. The WebAssembly module loads again after a run
 * that grew its memory or made QuickJS itself fail. Runs share the module's
 * memory limit, so `compile` and `run` reject while another is in progress.
 */
export class Sandbox {
  readonly #options: SandboxOptions;
  #module: Promise<QuickJSWASMModule> | undefined;
  #current: QuickJSWASMModule | undefined;
  resets = 0;
  readonly #memories = new WeakMap<QuickJSWASMModule, RuleMemory>();
  #busy = false;

  constructor(options: SandboxOptions = {}) {
    this.#options = options;
  }

  async ready(): Promise<void> {
    await this.#load();
  }

  /**
   * Parses a rule and links its module without running any of its code: the
   * module it evaluates starts with a statement that throws before the rule's
   * first statement.
   */
  compile(source: string, limits?: Partial<RuleLimits>): Promise<CompileResult> {
    return this.#alone(() => this.#compile(source, limits));
  }

  /** Runs a rule on one bookmark. Every failure of the rule or of QuickJS is a value in the result. */
  run(source: string, view: BookmarkView, options: SandboxRunOptions = {}): Promise<RunResult> {
    return this.#alone(() => this.#run(source, view, options));
  }

  async #alone<T>(body: () => Promise<T>): Promise<T> {
    if (this.#busy) throw new Error("A sandbox runs one rule at a time");
    this.#busy = true;
    try {
      return await body();
    } finally {
      this.#busy = false;
    }
  }

  async #compile(source: string, limits?: Partial<RuleLimits>): Promise<CompileResult> {
    const resolved = resolveLimits(limits);
    if (source.length > resolved.sourceLength) return { ok: false, error: tooLong(resolved) };
    const module = await this.#load().catch(loadFailure);
    if ("kind" in module) return { ok: false, error: module };
    // A hashbang is valid only at the very start, and a line comment ends at
    // exactly the line terminators a hashbang ends at, so the hashbang becomes
    // a comment after the guard and every line keeps its number.
    const guarded = PARSE_GUARD + (source.startsWith("#!") ? `//${source.slice(2)}` : source);
    let runtime: QuickJSRuntime | undefined;
    const memory = this.#memory(module);
    try {
      memory.end = Infinity;
      runtime = module.newRuntime();
      const meter = new Meter(runtime, resolved, memory);
      const context = runtime.newContext();
      const result = meter.run(() => context.evalCode(guarded, RULE_FILE, { type: "module", strict: true }));
      let thrown: QuickJSHandle | undefined;
      if (result.error) thrown = result.error;
      else {
        // A module with top-level await evaluates to a promise, which the guard rejects.
        const state = context.getPromiseState(result.value);
        if (state.type === "rejected") thrown = state.error;
        if (!("notAPromise" in state && state.notAPromise) && state.type === "fulfilled") state.value.dispose();
        result.value.dispose();
      }
      let outcome: CompileResult = { ok: true };
      if (thrown !== undefined) {
        const guard = context.typeof(thrown) === "number" && context.getNumber(thrown) === 0;
        if (!guard) {
          const error = classify(readDescribed(dumpMetered(context, meter, thrown)), { phase: "module", interrupted: meter.interrupted, outOfMemory: memory.refused, network: false, limits: resolved });
          outcome = { ok: false, error: error.line === 1 && error.column !== undefined ? { ...error, column: Math.max(1, error.column - PARSE_GUARD.length) } : error };
        }
        if (thrown.alive) thrown.dispose();
      }
      memory.end = Infinity;
      context.dispose();
      runtime.dispose();
      if (memory.grown()) this.#release(module);
      return outcome;
    } catch (error) {
      return { ok: false, error: this.#fail(module, error) };
    }
  }

  async #run(source: string, view: BookmarkView, options: SandboxRunOptions = {}): Promise<RunResult> {
    const limits = resolveLimits(options.limits);
    const started = performance.now();
    if (source.length > limits.sourceLength) return failed(tooLong(limits), started);
    const module = await this.#load().catch(loadFailure);
    if ("kind" in module) return failed(module, started);
    const memory = this.#memory(module);
    const run = new Run(module, memory, limits, options);
    try {
      const result = await run.execute(source, view, started);
      if (run.broken) this.#drop(module);
      else if (memory.grown()) this.#release(module);
      return result;
    } catch (error) {
      return { ...run.output(started), ok: false, error: this.#fail(module, error) };
    }
  }

  /** Runs a rule on each bookmark in turn. Yields to the event loop between bookmarks at least every 50 ms. */
  async runMany(source: string, views: readonly BookmarkView[], options: RunOptions = {}): Promise<RunResult[]> {
    const compiled = await this.compile(source, options.limits);
    if (!compiled.ok) {
      const started = performance.now();
      return views.map(() => failed(compiled.error, started));
    }
    const results: RunResult[] = [];
    let yielded = performance.now();
    for (const view of views) {
      results.push(await this.run(source, view, options));
      if (performance.now() - yielded > 50) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        yielded = performance.now();
      }
    }
    return results;
  }

  #load(): Promise<QuickJSWASMModule> {
    this.#module ??= this.#instantiate();
    return this.#module;
  }

  #instantiate(): Promise<QuickJSWASMModule> {
    const { wasm, wasmModule } = this.#options;
    const memory = new RuleMemory(this.#options.memoryBytes);
    // The glue reads `printErr`, which the loader options' type leaves out.
    const emscriptenModule: NonNullable<Parameters<typeof newVariant>[1]["emscriptenModule"]> & { printErr: (text: string) => void } = { printErr };
    const loaded = newVariant(variant, { wasmMemory: memory.memory, emscriptenModule, ...(wasmModule !== undefined ? { wasmModule } : wasm !== undefined ? { wasmBinary: wasm } : {}) });
    return newQuickJSWASMModuleFromVariant(loaded).then(
      (module) => {
        this.#memories.set(module, memory);
        return (this.#current = module);
      },
      (error: unknown) => {
        this.#module = undefined;
        throw error;
      },
    );
  }

  #memory(module: QuickJSWASMModule): RuleMemory {
    return this.#memories.get(module) as RuleMemory;
  }

  #drop(module: QuickJSWASMModule): void {
    this.#release(module);
    this.resets++;
  }

  /**
   * Loads a new module for the next run. WebAssembly memory never shrinks,
   * so the sandbox releases a module whose memory grew: every run then starts
   * with no more free memory than a new module has.
   */
  #release(module: QuickJSWASMModule): void {
    if (this.#current === module) {
      this.#module = undefined;
      this.#current = undefined;
    }
  }

  #fail(module: QuickJSWASMModule, error: unknown): RuleError {
    this.#drop(module);
    if (isHostStackOverflow(error)) return { kind: "memory", message: "The rule ran out of stack space" };
    return { kind: "internal", message: `The sandbox failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 2000) };
  }
}

export async function createSandbox(options: SandboxOptions = {}): Promise<Sandbox> {
  const sandbox = new Sandbox(options);
  await sandbox.ready();
  return sandbox;
}

/**
 * Prints the QuickJS build's error output. An abort prints its text and then
 * throws it as a `RuntimeError`, which the sandbox handles, so the line is
 * dropped; any other line is unexpected.
 */
function printErr(text: string): void {
  if (!text.startsWith("Aborted(")) console.error(`QuickJS: ${text}`);
}

function isHostStackOverflow(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  // V8 throws RangeError; SpiderMonkey throws InternalError.
  return (error.name === "RangeError" && /call stack/i.test(error.message)) || (error.name === "InternalError" && /recursion/i.test(error.message));
}

function loadFailure(error: unknown): RuleError {
  return { kind: "internal", message: `QuickJS didn't load: ${error instanceof Error ? error.message : String(error)}`.slice(0, 2000) };
}

function tooLong(limits: RuleLimits): RuleError {
  return { kind: "syntax", message: `The rule is longer than ${limits.sourceLength} characters` };
}

function failed(error: RuleError, started: number): RunResult {
  return { ok: false, error, logs: [], logsTruncated: false, stats: { cpuMs: 0, wallMs: performance.now() - started, memoryBytes: 0, fetches: 0 } };
}

const PAGE_BYTES = 65_536;

/**
 * The memory the QuickJS build takes before any runtime: its static data and
 * its 5 MiB stack end at 5,333,088 bytes, under these 82 pages.
 */
const MODULE_BYTES = 82 * PAGE_BYTES;

/**
 * A module's WebAssembly memory, which refuses to grow past `end`; QuickJS's
 * allocation then fails, and the rule gets an out-of-memory error. QuickJS's
 * own memory limit refuses only a single allocation larger than the limit:
 * built for WebAssembly, it counts 8 bytes for each allocation, whatever its size.
 */
class RuleMemory {
  readonly memory: WebAssembly.Memory;
  end = Infinity;
  refused = false;
  readonly #loaded: number;

  constructor(memoryBytes: number | undefined) {
    // The QuickJS build's own sizes: 16 MiB, growing to 2 GiB.
    const initial = 256;
    const maximum = memoryBytes === undefined ? 32_768 : Math.max(initial, Math.floor((MODULE_BYTES + memoryBytes) / PAGE_BYTES));
    this.memory = new WebAssembly.Memory({ initial, maximum });
    const grow = this.memory.grow.bind(this.memory);
    this.memory.grow = (delta: number) => {
      try {
        if (this.bytes() + delta * PAGE_BYTES > this.end) throw new RangeError("The rule used more than the memory limit");
        return grow(delta);
      } catch (error) {
        this.refused = true;
        throw error;
      }
    };
    this.#loaded = this.bytes();
  }

  bytes(): number {
    return this.memory.buffer.byteLength;
  }

  grown(): boolean {
    return this.bytes() > this.#loaded;
  }
}

/**
 * Tracks the time QuickJS spends running code and interrupts it past `cpuMs`,
 * and lets the module's memory grow to `MODULE_BYTES` plus `memoryBytes`, so
 * the free memory the module starts with counts against the limit. A limit
 * below what a new module has free, about 11 MiB, still leaves the rule that.
 */
class Meter {
  cpuMs = 0;
  interrupted = false;
  #enteredAt: number | undefined;

  constructor(runtime: QuickJSRuntime, limits: RuleLimits, memory: RuleMemory) {
    memory.end = Math.max(memory.bytes(), MODULE_BYTES + limits.memoryBytes);
    memory.refused = false;
    runtime.setMemoryLimit(limits.memoryBytes);
    runtime.setMaxStackSize(limits.stackBytes);
    runtime.setInterruptHandler(() => {
      if (!this.interrupted && this.#enteredAt !== undefined && this.cpuMs + (performance.now() - this.#enteredAt) > limits.cpuMs) {
        this.interrupted = true;
      }
      return this.interrupted;
    });
  }

  run<T>(body: () => T): T {
    if (this.#enteredAt !== undefined) return body();
    this.#enteredAt = performance.now();
    try {
      return body();
    } finally {
      this.cpuMs += performance.now() - this.#enteredAt;
      this.#enteredAt = undefined;
    }
  }
}

/**
 * Reads a value QuickJS threw as plain data. Dumping a value stringifies it,
 * which runs its `toJSON`, getters, and proxy traps, so it runs inside the
 * meter, and an interrupted or failed dump reads as nothing.
 */
function dumpMetered(context: QuickJSContext, meter: Meter, handle: QuickJSHandle): unknown {
  if (meter.interrupted) return undefined;
  try {
    const value: unknown = meter.run(() => context.dump(handle));
    return meter.interrupted ? undefined : value;
  } catch {
    return undefined;
  }
}

interface Described {
  name: string;
  message: string;
  stack: string;
}

function readDescribed(value: unknown): Described | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const fields = value as Partial<Record<keyof Described, unknown>>;
  const text = (field: unknown, max: number) => (typeof field === "string" ? field.slice(0, max) : "");
  return { name: text(fields.name, 200), message: text(fields.message, 2000), stack: text(fields.stack, 8000) };
}

interface Situation {
  phase: "module" | "run";
  interrupted: boolean;
  outOfMemory: boolean;
  network: boolean;
  limits: RuleLimits;
}

const MAX_FRAMES = 20;

const OUT_OF_MEMORY = "The rule used more than the memory limit";

const MEMORY_MESSAGES = new Map([
  ["out of memory", OUT_OF_MEMORY],
  ["out of memory in regexp execution", OUT_OF_MEMORY],
  ["stack overflow", "The rule ran out of stack space"],
  ["string too long", "The rule made a string longer than QuickJS allows"],
]);

function classify(error: Described | undefined, situation: Situation): RuleError {
  if (situation.interrupted) return { kind: "timeout", message: `The rule ran longer than ${situation.limits.cpuMs} ms` };
  // Out of memory, QuickJS throws null when it can't allocate the error, and the description can fail.
  if (situation.outOfMemory && (error === undefined || (error.name === "" && error.message === "null") || (error.name === "InternalError" && error.message.includes("out of memory")))) {
    return { kind: "memory", message: OUT_OF_MEMORY };
  }
  if (error === undefined) return { kind: "runtime", message: "The rule failed with an error that can't be read" };
  const frames = error.stack.split("\n").filter((line) => line.includes(`${RULE_FILE}:`));
  const at = /rule\.js:(\d+):(\d+)/.exec(frames[0] ?? "");
  const where = at === null ? {} : { line: Number(at[1]), column: Number(at[2]) };
  const stack = frames.length === 0 ? {} : { stack: frames.slice(0, MAX_FRAMES).map((line) => line.trim()).join("\n") };
  const memory = error.name === "InternalError" ? MEMORY_MESSAGES.get(error.message) : undefined;
  if (memory !== undefined) return { kind: "memory", message: memory, ...where, ...stack };
  // A parse error's only frame is the position, with no function name.
  if (situation.phase === "module" && error.name === "SyntaxError" && /^\s*at rule\.js:\d+:\d+$/.test(error.stack.split("\n")[0] ?? "")) {
    return { kind: "syntax", message: error.message, ...where };
  }
  if (!situation.network && error.name === "ReferenceError" && error.message === "'fetch' is not defined") {
    return { kind: "permission", message: "fetch needs the network permission", ...where, ...stack };
  }
  if (situation.network && error.name === "TypeError" && error.message.startsWith(UNREACHABLE)) {
    return { kind: "permission", message: error.message, ...where, ...stack };
  }
  if (error.name === "ReferenceError" && error.message.startsWith("could not load module")) {
    return { kind: "runtime", message: "Rules can't import modules", ...where, ...stack };
  }
  const message = error.name === "" ? `The rule threw ${error.message}` : `${error.name}: ${error.message}`;
  return { kind: "runtime", message, ...where, ...stack };
}

const fetchRequest = v.strictObject({
  url: v.pipe(v.string(), v.maxLength(8192)),
  init: v.nullable(
    v.strictObject({
      method: v.optional(v.string()),
      headers: v.optional(v.record(v.string(), v.pipe(v.string(), v.maxLength(1000)))),
    }),
  ),
});

const fetchResponse = v.strictObject({
  status: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(999)),
  statusText: v.pipe(v.string(), v.maxLength(200)),
  url: v.pipe(v.string(), v.maxLength(8192)),
  redirected: v.boolean(),
  headers: v.pipe(v.array(v.tuple([v.pipe(v.string(), v.maxLength(100)), v.pipe(v.string(), v.maxLength(8192))])), v.maxLength(200)),
  body: v.string(),
});

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9a-z-]{1,100}$/;

class Run {
  readonly #module: QuickJSWASMModule;
  readonly #memory: RuleMemory;
  readonly #limits: RuleLimits;
  readonly #options: SandboxRunOptions;
  readonly #network: boolean;
  readonly #logs: LogLine[] = [];
  #logLength = 0;
  #logsTruncated = false;
  #fetches = 0;
  #memoryBytes = 0;
  #meter: Meter | undefined;
  #outcome: { status: string; payload: string } | undefined;
  #finished = false;
  broken = false;
  readonly #pending = new Set<Promise<void>>();
  readonly #deferreds = new Set<QuickJSDeferredPromise>();
  readonly #aborts = new Set<AbortController>();

  constructor(module: QuickJSWASMModule, memory: RuleMemory, limits: RuleLimits, options: SandboxRunOptions) {
    this.#module = module;
    this.#memory = memory;
    this.#limits = limits;
    this.#options = options;
    this.#network = options.permissions?.includes("network") ?? false;
  }

  output(started: number): Omit<RunResult, "ok" | "changes" | "error"> {
    return {
      logs: this.#logs,
      logsTruncated: this.#logsTruncated,
      stats: { cpuMs: this.#meter?.cpuMs ?? 0, wallMs: performance.now() - started, memoryBytes: this.#memoryBytes, fetches: this.#fetches },
    };
  }

  async execute(source: string, view: BookmarkView, started: number): Promise<RunResult> {
    this.#memory.end = Infinity;
    const runtime = this.#module.newRuntime();
    const meter = (this.#meter = new Meter(runtime, this.#limits, this.#memory));
    const context = runtime.newContext();
    const handles: QuickJSHandle[] = [];
    const keep = (handle: QuickJSHandle) => {
      handles.push(handle);
      return handle;
    };
    let error: RuleError | undefined;
    try {
      error = await this.#evaluate(context, runtime, meter, keep, source, view, started);
    } catch (failure) {
      // QuickJS's state is unknown after a failure in the host, so nothing
      // calls into it again; the sandbox drops the module.
      this.#finished = true;
      throw failure;
    }
    this.#finished = true;
    // The rule may have left the memory full, and measuring and freeing the runtime allocate.
    this.#memory.end = Infinity;
    for (const controller of this.#aborts) controller.abort();
    for (const deferred of this.#deferreds) deferred.dispose();
    for (const handle of handles) if (handle.alive) handle.dispose();
    this.#memoryBytes = memoryUsed(runtime, context);
    try {
      context.dispose();
      runtime.dispose();
    } catch {
      // QuickJS can leak an object, as when an interrupt lands inside a
      // promise job or an async function parses about 10 MB of JSON after an
      // await, and then aborts when the runtime is freed. The run's outcome
      // stands; the sandbox replaces the module.
      this.broken = true;
    }
    const output = this.output(started);
    if (error !== undefined) return { ...output, ok: false, error };
    const outcome = this.#outcome as { status: string; payload: string };
    const checked = checkChanges(JSON.parse(outcome.payload));
    if (!checked.ok) return { ...output, ok: false, error: { kind: "invalid-result", message: checked.message } };
    // Stored form can be longer than what the rule returned, and every host checks it against the same limit.
    if (JSON.stringify(checked.changes).length > this.#limits.resultLength) {
      return { ...output, ok: false, error: { kind: "invalid-result", message: `the result is longer than ${this.#limits.resultLength} characters as JSON` } };
    }
    return { ...output, ok: true, changes: checked.changes };
  }

  async #evaluate(
    context: QuickJSContext,
    runtime: QuickJSRuntime,
    meter: Meter,
    keep: (handle: QuickJSHandle) => QuickJSHandle,
    source: string,
    view: BookmarkView,
    started: number,
  ): Promise<RuleError | undefined> {
    const situation = (phase: Situation["phase"]): Situation => ({ phase, interrupted: meter.interrupted, outOfMemory: this.#memory.refused, network: this.#network, limits: this.#limits });
    const preluded = meter.run(() => context.evalCode(PRELUDE, "bkmrk:prelude", { type: "global", strict: true }));
    // A thread stalled past the CPU limit, as on a busy machine, can stop the prelude; any other failure there is the sandbox's, not the rule's.
    if (preluded.error && meter.interrupted) {
      preluded.error.dispose();
      return classify(undefined, situation("run"));
    }
    const setup = keep(context.unwrapResult(preluded));
    const settle = keep(context.newFunction("settle", (status, payload) => this.#settle(context, status, payload)));
    const log = keep(context.newFunction("log", (level, text) => this.#log(context, level, text)));
    const hostFetch = this.#network ? keep(context.newFunction("hostFetch", (request) => this.#fetch(context, request))) : context.undefined;
    const viewJson = keep(context.newString(JSON.stringify(view)));
    const limitsJson = keep(context.newString(JSON.stringify(this.#limits)));
    const prepared = meter.run(() => context.callFunction(setup, context.undefined, settle, log, hostFetch, viewJson, limitsJson));
    if (prepared.error) {
      const failure = dumpMetered(context, meter, prepared.error);
      prepared.error.dispose();
      return classify(readDescribed(failure), situation("run"));
    }
    const api = keep(prepared.value);
    const drive = keep(context.getProp(api, "drive"));
    const describe = keep(context.getProp(api, "describe"));
    const describeError = (handle: QuickJSHandle): Described | undefined => {
      if (meter.interrupted) return undefined;
      const result = meter.run(() => context.callFunction(describe, context.undefined, handle));
      if (result.error) {
        result.error.dispose();
        return undefined;
      }
      const json = context.typeof(result.value) === "string" ? context.getString(result.value) : "{}";
      result.value.dispose();
      return readDescribed(JSON.parse(json));
    };

    const evaluated = meter.run(() => context.evalCode(source, RULE_FILE, { type: "module", strict: true }));
    if (evaluated.error) {
      const failure = describeError(evaluated.error);
      evaluated.error.dispose();
      return classify(failure, situation("module"));
    }
    const namespace = keep(evaluated.value);
    const state = context.getPromiseState(namespace);
    const isPromise = state.type !== "fulfilled" || state.notAPromise !== true;
    if (state.type === "fulfilled" && state.notAPromise !== true) state.value.dispose();
    if (state.type === "rejected") state.error.dispose();
    const driven = meter.run(() => context.callFunction(drive, context.undefined, namespace, isPromise ? context.true : context.false));
    if (driven.error) {
      const failure = describeError(driven.error);
      driven.error.dispose();
      return classify(failure, situation("run"));
    }
    driven.value.dispose();

    const deadline = started + this.#limits.wallMs;
    for (;;) {
      const jobs = meter.run(() => runtime.executePendingJobs());
      if (jobs.error) {
        const failure = describeError(jobs.error);
        jobs.error.dispose();
        return classify(failure, situation("run"));
      }
      if (this.#outcome !== undefined) break;
      if (meter.interrupted) return classify(undefined, situation("run"));
      if (this.#pending.size === 0) {
        // Out of memory, the code that settles can fail.
        if (this.#memory.refused) return { kind: "memory", message: OUT_OF_MEMORY };
        return { kind: "runtime", message: "The rule's promise never settled" };
      }
      const left = deadline - performance.now();
      if (left <= 0) return { kind: "timeout", message: `The rule waited longer than ${this.#limits.wallMs} ms` };
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (this.#options.onWait !== undefined) {
        // A request the jobs started reaches the host fetch function in a microtask queued before this one.
        await Promise.resolve();
        this.#options.onWait(true);
      }
      await Promise.race([...this.#pending, new Promise((resolve) => (timer = setTimeout(resolve, left)))]);
      this.#options.onWait?.(false);
      clearTimeout(timer);
    }

    const { status, payload } = this.#outcome;
    if (status === "ok") return undefined;
    if (status === "invalid") return { kind: "invalid-result", message: payload };
    if (status === "export") return { kind: "export", message: "The rule's default export must be a function" };
    return classify(readDescribed(JSON.parse(payload)), situation("run"));
  }

  #settle(context: QuickJSContext, status: QuickJSHandle, payload: QuickJSHandle): void {
    if (this.#outcome !== undefined) return;
    const statusText = readString(context, status, 16);
    const payloadText = readString(context, payload, this.#limits.resultLength + 16_384);
    if (statusText !== undefined && payloadText !== undefined) this.#outcome = { status: statusText, payload: payloadText };
  }

  #log(context: QuickJSContext, level: QuickJSHandle, text: QuickJSHandle): void {
    if (this.#logsTruncated) return;
    const index = context.typeof(level) === "number" ? context.getNumber(level) : -1;
    const line = readString(context, text, this.#limits.logLength);
    const name = LOG_LEVELS[index];
    if (name === undefined || line === undefined) return;
    const room = this.#limits.logLength - this.#logLength;
    if (this.#logs.length >= this.#limits.logLines || line.length > room) {
      if (this.#logs.length < this.#limits.logLines && room > 0) this.#logs.push({ level: name, text: line.slice(0, room) });
      this.#logLength = this.#limits.logLength;
      this.#logsTruncated = true;
      return;
    }
    this.#logs.push({ level: name, text: line });
    this.#logLength += line.length;
  }

  #fetch(context: QuickJSContext, requestHandle: QuickJSHandle): QuickJSHandle {
    const deferred = context.newPromise();
    this.#deferreds.add(deferred);
    const settle = (ok: boolean, text: string) => {
      if (this.#finished || !deferred.alive) return;
      const value = context.newString(text);
      try {
        if (ok) deferred.resolve(value);
        else deferred.reject(value);
      } finally {
        value.dispose();
        this.#deferreds.delete(deferred);
      }
    };
    const request = this.#fetchRequest(readString(context, requestHandle, 70_000));
    if (typeof request === "string") {
      settle(false, request);
      return deferred.handle;
    }
    const hostFetch = this.#options.fetch;
    if (hostFetch === undefined) {
      settle(false, "this host gives rules no network access");
      return deferred.handle;
    }
    this.#fetches++;
    const controller = new AbortController();
    this.#aborts.add(controller);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`the request took longer than ${this.#limits.fetchMs} ms`));
      }, this.#limits.fetchMs);
    });
    const maxLength = this.#limits.fetchLength;
    const task = Promise.race([Promise.resolve().then(() => hostFetch(request, { signal: controller.signal, maxLength })), timedOut])
      .then((raw) => {
        const parsed = v.safeParse(fetchResponse, raw);
        if (!parsed.success) throw new Error("the host returned an invalid response");
        const response = parsed.output;
        if (response.body.length > maxLength) throw new Error(`the response is longer than ${maxLength} characters`);
        const headers = response.headers.map(([name, value]) => [name.toLowerCase(), value] as [string, string]).filter(([name]) => RESPONSE_HEADERS.includes(name));
        settle(true, JSON.stringify({ ...response, headers }));
      })
      .catch((error: unknown) => settle(false, error instanceof Error ? error.message.slice(0, 1000) : "fetch failed"))
      .finally(() => {
        clearTimeout(timer);
        this.#aborts.delete(controller);
        this.#pending.delete(task);
      });
    this.#pending.add(task);
    return deferred.handle;
  }

  #fetchRequest(json: string | undefined): RuleFetchRequest | string {
    if (json === undefined) return "the request is too large";
    let value: unknown;
    try {
      value = JSON.parse(json);
    } catch {
      return "the request isn't plain data";
    }
    const parsed = v.safeParse(fetchRequest, value);
    if (!parsed.success) return "fetch takes an address and an optional object with method and headers";
    const { url, init } = parsed.output;
    if (!URL.canParse(url)) return "fetch takes an http or https address";
    const refused = unreachableAddress(url) ?? numericHost(url);
    if (refused !== undefined) return refused;
    const method = (init?.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") return "fetch supports only GET and HEAD";
    const headers = Object.entries(init?.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value] as [string, string]);
    if (headers.length > 20 || headers.some(([name]) => !HEADER_NAME.test(name))) return "fetch takes at most 20 headers with valid names";
    if (this.#fetches >= this.#limits.fetchCount) return `a rule can make at most ${this.#limits.fetchCount} requests per bookmark`;
    return { url: new URL(url).href, method: method as RuleFetchRequest["method"], headers };
  }
}

function readString(context: QuickJSContext, handle: QuickJSHandle, max: number): string | undefined {
  if (context.typeof(handle) !== "string") return undefined;
  // A string's length is its own property, so reading it runs no rule code.
  const lengthHandle = context.getProp(handle, "length");
  const length = context.getNumber(lengthHandle);
  lengthHandle.dispose();
  if (length > max) return undefined;
  return context.getString(handle);
}

function memoryUsed(runtime: QuickJSRuntime, context: QuickJSContext): number {
  const usage = runtime.computeMemoryUsage();
  const used = context.getProp(usage, "memory_used_size");
  const bytes = context.typeof(used) === "number" ? context.getNumber(used) : 0;
  used.dispose();
  usage.dispose();
  return bytes;
}
