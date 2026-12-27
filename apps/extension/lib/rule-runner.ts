import type { RulePermission } from "@bkmrk/core";
import { DEFAULT_LIMITS, HARD_LIMIT_MARGIN_MS, parseSessionRun, WorkerSandbox, type BookmarkView, type SessionRun } from "@bkmrk/rules";
import wasmUrl from "@jitl/quickjs-wasmfile-release-sync/wasm?url";
import { browser } from "wxt/browser";
import { consentRefusal } from "./data-consent.ts";
import { ensureOffscreenDocument } from "./offscreen-document.ts";
import { extensionFetch } from "./rule-fetch.ts";
import { OFFSCREEN_PAGE, OFFSCREEN_TARGET, parseRuleFetch, RULE_FRAME_PAGE, type FromFrame, type OffscreenEnd, type OffscreenReply, type OffscreenRun, type ToFrame } from "./rule-protocol.ts";
import type { RuleStop } from "./protocol.ts";
import workerUrl from "./rule-worker.ts?worker&url";

export interface RuleRunner {
  /** Why a rule with `permissions` may not run now. A run asks before it starts and again after each chunk. */
  refusal(permissions: readonly RulePermission[]): Promise<RuleStop | undefined>;
  open(rule: { source: string; permissions: RulePermission[] }): RuleRun;
}

export interface RuleRun {
  /**
   * Returns one result per view, in order, or fewer when `TIMEOUT_STREAK` runs
   * in a row timed out, counting the `streak` before the call.
   */
  run(views: BookmarkView[], options: { streak: number }): Promise<SessionRun>;
  /** Ends the session and its worker at once, even during a run. */
  close(): void;
}

const START_MS = 30_000;

/**
 * Runs rules in Chrome. The background service worker has no DOM, so rules run
 * in the manifest's sandboxed page, embedded in an offscreen document. Rule
 * requests reach the network only through `handleRuleFetch`, under the limits
 * recorded here for the run.
 */
export class OffscreenRunner implements RuleRunner {
  readonly #runs = new Map<string, { session: string; network: boolean; fetchesLeft: number; extend: (ms: number) => void }>();

  refusal(): Promise<undefined> {
    return Promise.resolve(undefined);
  }

  open(rule: { source: string; permissions: RulePermission[] }): RuleRun {
    const session = crypto.randomUUID();
    let closed = false;
    const isClosed = () => closed;
    return {
      run: async (views, { streak }) => {
        if (views.length === 0) return { results: [] };
        // A document that closed itself as the message arrived drops it; the retry creates a new one.
        return this.#runChunk(session, rule, views, streak, isClosed).catch((error: unknown) => {
          if (error instanceof SandboxClosed) return this.#runChunk(session, rule, views, streak, isClosed);
          throw error;
        });
      },
      close: () => {
        closed = true;
        // Requests already on their way from the closed session's worker get no network.
        for (const run of this.#runs.values()) if (run.session === session) run.network = false;
        const message: OffscreenEnd = { target: OFFSCREEN_TARGET, type: "end", session };
        browser.runtime.sendMessage(message).catch(() => {});
      },
    };
  }

  /** Answers a `RuleFetch` message; `undefined` if the message isn't one. */
  async handleRuleFetch(message: unknown, senderUrl: string | undefined): Promise<{ ok: true; response: unknown } | { ok: false; error: string } | undefined> {
    const ruleFetch = parseRuleFetch(message);
    if (ruleFetch === undefined) return undefined;
    const run = this.#runs.get(ruleFetch.run);
    if (senderUrl !== browser.runtime.getURL(OFFSCREEN_PAGE) || run === undefined || !run.network) {
      return { ok: false, error: "this rule doesn't have the network permission" };
    }
    if (run.fetchesLeft <= 0) return { ok: false, error: "the rule made more requests than its limit" };
    run.fetchesLeft--;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DEFAULT_LIMITS.fetchMs);
    const started = performance.now();
    try {
      return { ok: true, response: await extensionFetch(ruleFetch.request, { signal: controller.signal, maxLength: DEFAULT_LIMITS.fetchLength }) };
    } catch (error) {
      return { ok: false, error: controller.signal.aborted ? `the request took longer than ${DEFAULT_LIMITS.fetchMs} ms` : error instanceof Error ? error.message.slice(0, 1000) : "fetch failed" };
    } finally {
      clearTimeout(timer);
      run.extend(performance.now() - started);
    }
  }

  /**
   * The sandboxed page enforces each bookmark's hard limit. If the page or the
   * document stops answering, the background gives up after the chunk's CPU
   * limits with margins, plus the time spent on its requests, and closes it.
   */
  async #runChunk(session: string, rule: { source: string; permissions: RulePermission[] }, views: BookmarkView[], streak: number, closed: () => boolean): Promise<SessionRun> {
    await ensureOffscreenDocument();
    if (closed()) throw new Error("the rule's session closed");
    const run = crypto.randomUUID();
    const network = rule.permissions.includes("network");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let deadline = performance.now() + START_MS + views.length * (DEFAULT_LIMITS.cpuMs + 2 * HARD_LIMIT_MARGIN_MS);
    let waitLeft = views.length * DEFAULT_LIMITS.wallMs;
    let fail: (error: Error) => void = () => {};
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => (performance.now() >= deadline ? fail(new Error("the rule sandbox stopped answering")) : arm()), Math.max(0, deadline - performance.now()));
    };
    this.#runs.set(run, {
      session,
      network,
      fetchesLeft: DEFAULT_LIMITS.fetchCount * views.length,
      extend: (ms) => {
        const extension = Math.min(ms, waitLeft);
        waitLeft -= extension;
        deadline += extension;
      },
    });
    try {
      const message: OffscreenRun = { target: OFFSCREEN_TARGET, type: "run", run, session, streak, request: { source: rule.source, views, permissions: rule.permissions } };
      const reply = (await Promise.race([
        browser.runtime.sendMessage(message).catch((error: unknown) => {
          throw new SandboxClosed(error instanceof Error ? error.message : String(error));
        }),
        new Promise((_resolve, reject) => {
          fail = reject;
          arm();
        }),
      ])) as OffscreenReply | undefined;
      if (reply === undefined || typeof reply !== "object" || reply.ok !== true) {
        throw new Error(`the rule sandbox failed: ${reply !== undefined && reply.ok === false ? reply.error : "no reply"}`);
      }
      const checked = parseSessionRun({ results: reply.results, stopped: reply.stopped }, views.length, streak, DEFAULT_LIMITS);
      if (checked === undefined) throw new Error("the rule sandbox sent results that aren't valid");
      return checked;
    } catch (error) {
      await browser.offscreen.closeDocument().catch(() => {});
      throw error;
    } finally {
      clearTimeout(timer);
      this.#runs.delete(run);
    }
  }
}

class SandboxClosed extends Error {}

const FRAME_START_MS = 30_000;

interface Frame {
  sandbox: { add(token: string): void };
  src: string;
  readonly contentWindow: { postMessage(message: unknown, targetOrigin: string, transfer?: Transferable[]): void } | null;
  addEventListener(type: "load", listener: () => void): void;
  remove(): void;
}

/**
 * The DOM of Firefox's background event page. Background code is typed without
 * the DOM, since Chrome runs it as a service worker.
 */
interface EventPage {
  document: { createElement(name: "iframe"): Frame; body: { append(frame: Frame): void } };
}

export const FRAME_RELOADED = "the rule sandbox's page loaded again";

/**
 * Runs rules in Firefox, whose minimum version has no sandboxed extension
 * pages. The background embeds `RULE_FRAME_PAGE` with
 * `sandbox="allow-scripts"`, which gives the frame and its workers an opaque
 * origin, no extension APIs or storage, and no network. Everything after `init`
 * goes over a `MessagePort`, so a document the frame navigates to gets nothing.
 * When the frame loads a second time, the runner removes it and fails every
 * open session. Requests reach the network only through `extensionFetch`, in
 * the background.
 */
export class FrameRunner implements RuleRunner {
  #frame: Promise<{ send(message: ToFrame): void }> | undefined;
  readonly #workers = new Map<number, { message(data: unknown): void; error(message: string): void }>();
  #nextWorker = 0;
  readonly #sessions = new Set<(error: Error) => void>();

  readonly #sandbox = new WorkerSandbox({
    spawn: (events) => {
      const id = this.#nextWorker++;
      this.#workers.set(id, events);
      const frame = this.#openFrame();
      const send = (message: ToFrame) =>
        void frame.then(
          (ready) => ready.send(message),
          (error: unknown) => events.error(error instanceof Error ? error.message : String(error)),
        );
      send({ type: "spawn", id });
      return {
        postMessage: (message) => send({ type: "post", id, message }),
        terminate: () => {
          this.#workers.delete(id);
          send({ type: "terminate", id });
        },
      };
    },
  });

  refusal(permissions: readonly RulePermission[]): Promise<RuleStop | undefined> {
    return consentRefusal(permissions);
  }

  open(rule: { source: string; permissions: RulePermission[] }): RuleRun {
    const session = this.#sandbox.open(rule.source, { permissions: rule.permissions, fetch: extensionFetch });
    let failed: Error | undefined;
    let running: ((error: Error) => void) | undefined;
    const fail = (error: Error) => {
      failed = error;
      session.close();
      running?.(error);
    };
    this.#sessions.add(fail);
    return {
      run: (views, options) => {
        if (failed !== undefined) return Promise.reject(failed);
        return new Promise<SessionRun>((resolve, reject) => {
          running = reject;
          session.run(views, options).then(resolve, reject);
        }).finally(() => (running = undefined));
      },
      close: () => {
        this.#sessions.delete(fail);
        session.close();
      },
    };
  }

  #openFrame(): Promise<{ send(message: ToFrame): void }> {
    if (this.#frame !== undefined) return this.#frame;
    const page = globalThis as unknown as EventPage;
    const frame = page.document.createElement("iframe");
    frame.sandbox.add("allow-scripts");
    const { port1: port, port2 } = new MessageChannel();
    let started = false;
    let loads = 0;
    let dropped = false;
    const opened = new Promise<{ send(message: ToFrame): void }>((resolve, reject) => {
      const drop = (error: string) => {
        if (dropped) return;
        dropped = true;
        clearTimeout(timer);
        port.close();
        frame.remove();
        if (this.#frame === opened) this.#frame = undefined;
        if (!started) {
          reject(new Error(`the rule sandbox failed to start: ${error}`));
          return;
        }
        const failure = new Error(error);
        for (const fail of this.#sessions) fail(failure);
      };
      const timer = setTimeout(() => drop("no answer"), FRAME_START_MS);
      port.onmessage = (event: MessageEvent<FromFrame>) => {
        const message = event.data;
        if (message?.type === "ready" && !started) {
          started = true;
          clearTimeout(timer);
          resolve({ send: (message) => port.postMessage(message) });
        } else if (message?.type === "failed" && !started) {
          drop(String(message.error).slice(0, 1000));
        } else if ((message?.type === "message" || message?.type === "error") && Number.isSafeInteger(message.id)) {
          const events = this.#workers.get(message.id);
          if (message.type === "message") events?.message(message.data);
          else events?.error(String(message.error).slice(0, 1000));
        }
      };
      frame.addEventListener("load", () => {
        loads++;
        if (loads > 1) {
          drop(FRAME_RELOADED);
          return;
        }
        void fetch(wasmUrl)
          .then((response) => response.arrayBuffer())
          .then((wasm) => {
            // The page has an opaque origin, so only "*" reaches it; the port carries everything after this one message.
            if (!dropped && loads === 1) frame.contentWindow?.postMessage({ type: "init", wasm, worker: new URL(workerUrl, browser.runtime.getURL("/")).href } satisfies ToFrame, "*", [wasm, port2]);
          })
          .catch((error: unknown) => drop(error instanceof Error ? error.message : String(error)));
      });
      frame.src = new URL(RULE_FRAME_PAGE, browser.runtime.getURL("/")).href;
      page.document.body.append(frame);
    });
    this.#frame = opened;
    return opened;
  }
}
