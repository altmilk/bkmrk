import type { RulePermission } from "@bkmrk/core";
import type { BookmarkView, RuleError, RuleFetchRequest, RuleLimits, RunOptions, RunResult } from "./contract.ts";
import { unreachableAddress } from "./address.ts";
import { resolveLimits, TIMEOUT_STREAK, type SessionRun } from "./limits.ts";
import type { CompileResult } from "./sandbox.ts";
import { parseRuleError, parseRuleFetchRequest, parseRunResults, type RuleFetchReply } from "./wire.ts";
import type { FromWorker, ToWorker } from "./worker.ts";

export interface RuleWorker {
  postMessage(message: ToWorker, transfer?: Transferable[]): void;
  /** Stops the worker at once, even while it runs code. */
  terminate(): void;
}

export interface WorkerEvents {
  message(data: unknown): void;
  /** The worker failed to start, threw outside a run, or exited. */
  error(message: string): void;
}

export type SpawnWorker = (events: WorkerEvents) => RuleWorker;

export interface WorkerSandboxOptions {
  spawn: SpawnWorker;
  /** Returns QuickJS's `.wasm` file, compiled; each worker instantiates it. Without it, each worker loads the file itself. */
  wasm?: () => Promise<WebAssembly.Module>;
}

/**
 * How far past its limit the host lets a run go before it terminates the
 * worker: the time to set up and tear down a runtime, pass messages, and
 * wait for a busy machine.
 */
export const HARD_LIMIT_MARGIN_MS = 1000;

const START_MS = 30_000;

/**
 * Runs rules in workers that it terminates when a run exceeds its limits.
 * QuickJS's interrupt handler stops most code at `cpuMs`, but some built-ins
 * don't check it: `Array.prototype.includes` on an array-like with a huge
 * `length` runs for hours. So the host keeps its own clock.
 *
 * Each session gets its own worker, so nothing a rule's code does in it can
 * reach another session's bookmarks.
 */
export class WorkerSandbox {
  readonly #options: WorkerSandboxOptions;
  #wasm: Promise<WebAssembly.Module> | undefined;
  started = 0;

  constructor(options: WorkerSandboxOptions) {
    this.#options = options;
  }

  open(source: string, options: RunOptions = {}): RuleSession {
    return new RuleSession(this, source, options);
  }

  async runMany(source: string, views: readonly BookmarkView[], options: RunOptions = {}): Promise<RunResult[]> {
    const session = this.open(source, options);
    try {
      return (await session.run(views)).results;
    } finally {
      session.close();
    }
  }

  /** @internal */
  spawn(events: WorkerEvents): RuleWorker {
    this.started++;
    return this.#options.spawn(events);
  }

  /** @internal */
  wasm(): Promise<WebAssembly.Module | undefined> {
    const load = this.#options.wasm;
    if (load === undefined) return Promise.resolve(undefined);
    this.#wasm ??= load().catch((error: unknown) => {
      this.#wasm = undefined;
      throw error;
    });
    return this.#wasm;
  }
}

class WorkerStopped extends Error {}

class Channel {
  readonly #worker: RuleWorker;
  #waiting: { type: FromWorker["type"]; resolve: (message: FromWorker) => void; reject: (error: Error) => void } | undefined;
  stopped: string | undefined;

  constructor(sandbox: WorkerSandbox, listen: (message: FromWorker) => void) {
    this.#worker = sandbox.spawn({
      message: (data) => {
        const message = data as FromWorker | null;
        if (typeof message !== "object" || message === null) return;
        listen(message);
        if (message.type === "failed") this.stop(`the rule worker failed: ${String(message.error).slice(0, 1000)}`);
        else if (message.type === this.#waiting?.type) {
          const { resolve } = this.#waiting;
          this.#waiting = undefined;
          resolve(message);
        }
      },
      error: (message) => this.stop(`the rule worker stopped: ${message.slice(0, 1000)}`),
    });
  }

  request<T extends FromWorker["type"]>(message: ToWorker, reply: T, transfer: Transferable[] = []): Promise<Extract<FromWorker, { type: T }>> {
    if (this.stopped !== undefined) return Promise.reject(new WorkerStopped(this.stopped));
    return new Promise((resolve, reject) => {
      this.#waiting = { type: reply, resolve: resolve as (message: FromWorker) => void, reject };
      this.#worker.postMessage(message, transfer);
    });
  }

  post(message: ToWorker): void {
    if (this.stopped === undefined) this.#worker.postMessage(message);
  }

  stop(reason: string): void {
    if (this.stopped !== undefined) return;
    this.stopped = reason;
    this.#worker.terminate();
    const waiting = this.#waiting;
    this.#waiting = undefined;
    waiting?.reject(new WorkerStopped(reason));
  }
}

/**
 * Tracks a run's time as its limits count it: `wallMs` counts all of it, and
 * `cpuMs` leaves out the time the worker waits for a reply to a request. Calls
 * `expire` once, when either runs out with the margin.
 */
class RunClock {
  readonly #started = performance.now();
  readonly #cpuBudget: number;
  readonly #wallEnd: number;
  #spent = 0;
  #since = this.#started;
  #waiting = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #expire: ((reason: "cpu" | "wall") => void) | undefined;

  constructor(limits: RuleLimits, expire: (reason: "cpu" | "wall") => void) {
    this.#cpuBudget = limits.cpuMs + HARD_LIMIT_MARGIN_MS;
    this.#wallEnd = this.#started + limits.wallMs + HARD_LIMIT_MARGIN_MS;
    this.#expire = expire;
    this.#schedule();
  }

  cpuMs(): number {
    return this.#spent + (this.#waiting ? 0 : performance.now() - this.#since);
  }

  wallMs(): number {
    return performance.now() - this.#started;
  }

  setWaiting(waiting: boolean): void {
    if (waiting === this.#waiting) return;
    if (waiting) this.#spent += performance.now() - this.#since;
    else this.#since = performance.now();
    this.#waiting = waiting;
    this.#schedule();
  }

  stop(): void {
    clearTimeout(this.#timer);
    this.#expire = undefined;
  }

  #schedule(): void {
    clearTimeout(this.#timer);
    if (this.#expire === undefined) return;
    const cpuEnd = this.#waiting ? Infinity : this.#since + this.#cpuBudget - this.#spent;
    this.#timer = setTimeout(
      () => {
        const expire = this.#expire;
        if (expire === undefined) return;
        const reason = performance.now() >= this.#wallEnd ? "wall" : !this.#waiting && this.cpuMs() >= this.#cpuBudget ? "cpu" : undefined;
        if (reason === undefined) return this.#schedule();
        this.stop();
        expire(reason);
      },
      Math.max(0, Math.min(cpuEnd, this.#wallEnd) - performance.now()),
    );
  }
}

export class RuleSession {
  readonly #sandbox: WorkerSandbox;
  readonly #source: string;
  readonly #options: RunOptions;
  readonly #limits: RuleLimits;
  readonly #permissions: RulePermission[];
  #channel: { channel: Channel; loaded: Promise<void> } | undefined;
  #compiled: Promise<CompileResult> | undefined;
  #broken: RuleError | undefined;
  #closed = false;
  #queue: Promise<unknown> = Promise.resolve();
  #seq = 0;
  #active: { seq: number; clock: RunClock; fetches: number; outstanding: number; aborts: Set<AbortController> } | undefined;

  constructor(sandbox: WorkerSandbox, source: string, options: RunOptions) {
    this.#sandbox = sandbox;
    this.#source = source;
    this.#options = options;
    this.#limits = resolveLimits(options.limits);
    this.#permissions = [...(options.permissions ?? [])];
  }

  /** `streak` is how many runs in a row before this call ended as timeouts. With it, the session stops once `TIMEOUT_STREAK` runs in a row have. */
  run(views: readonly BookmarkView[], { streak }: { streak?: number } = {}): Promise<SessionRun> {
    const done = this.#queue.then(async (): Promise<SessionRun> => {
      const results: RunResult[] = [];
      let timeouts = streak ?? 0;
      for (const view of views) {
        const result = await this.#runOne(view);
        results.push(result);
        timeouts = !result.ok && result.error.kind === "timeout" ? timeouts + 1 : 0;
        if (streak !== undefined && timeouts >= TIMEOUT_STREAK) return { results, stopped: "timeouts" };
      }
      return { results };
    });
    this.#queue = done.catch(() => {});
    return done;
  }

  /** Terminates the session's worker at once. The run in progress and runs still queued fail. */
  close(): void {
    this.#closed = true;
    this.#channel?.channel.stop("the session closed");
    this.#channel = undefined;
  }

  async #runOne(view: BookmarkView): Promise<RunResult> {
    const started = performance.now();
    if (this.#closed) return failed({ kind: "internal", message: "The rule's session closed before it ran" }, started);
    if (this.#source.length > this.#limits.sourceLength) return failed({ kind: "syntax", message: `The rule is longer than ${this.#limits.sourceLength} characters` }, started);
    const compiled = await (this.#compiled ??= this.#compile());
    if (!compiled.ok) return failed(compiled.error, started);
    const channel = await this.#ready();
    if (!(channel instanceof Channel)) return failed(channel, started);

    const seq = ++this.#seq;
    return new Promise<RunResult>((resolve) => {
      const clock = new RunClock(this.#limits, (reason) => {
        channel.stop("the rule ran past its limit");
        this.#channel = undefined;
        const message = reason === "cpu" ? `The rule ran longer than ${this.#limits.cpuMs} ms` : `The rule waited longer than ${this.#limits.wallMs} ms`;
        finish({ ok: false, error: { kind: "timeout", message }, logs: [], logsTruncated: false, stats: this.#stats(clock) });
      });
      const active = (this.#active = { seq, clock, fetches: 0, outstanding: 0, aborts: new Set<AbortController>() });
      const finish = (result: RunResult) => {
        if (this.#active !== active) return;
        this.#active = undefined;
        clock.stop();
        for (const controller of active.aborts) controller.abort();
        resolve(result);
      };
      channel.request({ type: "run", seq, view }, "result").then(
        (message) => {
          const result = message.seq === seq ? parseRunResults([message.result], 1, this.#limits)?.[0] : undefined;
          if (result !== undefined) return finish(result);
          channel.stop("the rule worker sent a result that isn't valid");
          this.#channel = undefined;
          finish(failed({ kind: "internal", message: "The rule worker sent a result that isn't valid" }, started, this.#stats(clock)));
        },
        (error: unknown) => {
          this.#channel = undefined;
          finish(failed({ kind: "internal", message: `The sandbox failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 2000) }, started, this.#stats(clock)));
        },
      );
    });
  }

  #stats(clock: RunClock): RunResult["stats"] {
    return { cpuMs: clock.cpuMs(), wallMs: clock.wallMs(), memoryBytes: 0, fetches: this.#active?.fetches ?? 0 };
  }

  async #compile(): Promise<CompileResult> {
    if (this.#closed) return { ok: false, error: { kind: "internal", message: "The rule's session closed before it ran" } };
    const channel = await this.#ready();
    if (!(channel instanceof Channel)) return { ok: false, error: channel };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<CompileResult>((resolve) => {
      timer = setTimeout(() => {
        channel.stop("the rule's compile ran past its limit");
        this.#channel = undefined;
        resolve({ ok: false, error: { kind: "timeout", message: `The rule ran longer than ${this.#limits.cpuMs} ms` } });
      }, this.#limits.cpuMs + HARD_LIMIT_MARGIN_MS);
    });
    const reply = channel.request({ type: "compile" }, "compiled").then(
      (message): CompileResult => {
        const result = message.result as { ok?: unknown; error?: unknown } | null;
        if (result?.ok === true) return { ok: true };
        const error = parseRuleError(result?.error);
        if (result?.ok === false && error !== undefined) return { ok: false, error };
        channel.stop("the rule worker sent a compile result that isn't valid");
        this.#channel = undefined;
        return { ok: false, error: { kind: "internal", message: "The rule worker sent a compile result that isn't valid" } };
      },
      (error: unknown): CompileResult => ({ ok: false, error: { kind: "internal", message: `The sandbox failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 2000) } }),
    );
    try {
      return await Promise.race([reply, timedOut]);
    } finally {
      clearTimeout(timer);
    }
  }

  async #ready(): Promise<Channel | RuleError> {
    if (this.#broken !== undefined) return this.#broken;
    if (this.#channel === undefined) {
      const channel = new Channel(this.#sandbox, (message) => this.#listen(channel, message));
      const loaded = this.#load(channel);
      this.#channel = { channel, loaded };
    }
    const { channel, loaded } = this.#channel;
    try {
      await loaded;
      return channel;
    } catch (error) {
      this.#broken = { kind: "internal", message: `The rule worker didn't start: ${error instanceof Error ? error.message : String(error)}`.slice(0, 2000) };
      channel.stop("the rule worker didn't start");
      this.#channel = undefined;
      return this.#broken;
    }
  }

  async #load(channel: Channel): Promise<void> {
    const wasm = await this.#sandbox.wasm();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const message: ToWorker = { type: "load", ...(wasm && { wasm }), source: this.#source, permissions: this.#permissions, limits: this.#limits };
    try {
      await Promise.race([
        channel.request(message, "loaded"),
        new Promise((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(`it didn't load QuickJS within ${START_MS} ms`)), START_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Pauses the run's CPU clock only while the worker says it waits and one of its
   * requests is outstanding, so a worker can't hold the clock paused while it
   * runs code.
   */
  #listen(channel: Channel, message: FromWorker): void {
    const active = this.#active;
    if (active !== undefined && this.#channel?.channel === channel) {
      active.clock.setWaiting(message.type === "waiting" && message.seq === active.seq && active.outstanding > 0);
    }
    if (message.type === "fetch") void this.#fetch(channel, message);
  }

  /** Performs a request the worker asks for during the active run, under the session's own permissions and limits. */
  async #fetch(channel: Channel, message: Extract<FromWorker, { type: "fetch" }>): Promise<void> {
    const active = this.#active;
    const id = Number.isSafeInteger(message.id) ? message.id : -1;
    const reply = (answer: RuleFetchReply) => {
      if (this.#active !== active || active === undefined) return;
      active.clock.setWaiting(false);
      channel.post({ type: "fetched", id, reply: answer });
    };
    if (active === undefined || message.seq !== active.seq || id < 0) return;
    const hostFetch = this.#options.fetch;
    if (!this.#permissions.includes("network") || hostFetch === undefined) return reply({ ok: false, error: "fetch needs the network permission" });
    const request = checkRequest(message.request);
    if (request === undefined) return reply({ ok: false, error: "the request isn't valid" });
    const refused = unreachableAddress(request.url);
    if (refused !== undefined) return reply({ ok: false, error: refused });
    if (active.fetches >= this.#limits.fetchCount) return reply({ ok: false, error: `a rule can make at most ${this.#limits.fetchCount} requests per bookmark` });
    active.fetches++;
    active.outstanding++;
    const controller = new AbortController();
    active.aborts.add(controller);
    const timer = setTimeout(() => controller.abort(), this.#limits.fetchMs);
    let answer: RuleFetchReply;
    try {
      answer = { ok: true, response: await hostFetch(request, { signal: controller.signal, maxLength: this.#limits.fetchLength }) };
    } catch (error) {
      answer = { ok: false, error: controller.signal.aborted ? `the request took longer than ${this.#limits.fetchMs} ms` : error instanceof Error ? error.message.slice(0, 1000) : "fetch failed" };
    } finally {
      clearTimeout(timer);
      active.aborts.delete(controller);
      active.outstanding--;
    }
    reply(answer);
  }
}

function checkRequest(value: unknown): RuleFetchRequest | undefined {
  const request = parseRuleFetchRequest(value);
  if (request === undefined || !URL.canParse(request.url) || !["http:", "https:"].includes(new URL(request.url).protocol)) return undefined;
  return request;
}

function failed(error: RuleError, started: number, stats?: RunResult["stats"]): RunResult {
  return { ok: false, error, logs: [], logsTruncated: false, stats: stats ?? { cpuMs: 0, wallMs: performance.now() - started, memoryBytes: 0, fetches: 0 } };
}
