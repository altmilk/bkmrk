// The page under the manifest's `sandbox` key (Chrome only). It has an opaque
// origin, no extension APIs, and no network access, and runs no rule code
// itself: each session's rule runs in its own worker. An opaque origin can't
// start a worker from the extension's address, so the worker starts from a blob
// that loads the bundle with `importScripts` and inherits this page's policy. A
// module worker can't load the bundle, because its imports are CORS requests,
// which the extension's address refuses an opaque origin. The page accepts
// messages only from its parent at the extension's origin.
import { parseRuleFetchReply, parseRunRequest, TIMEOUT_STREAK, WorkerSandbox, type RuleFetchResponse, type RuleSession } from "@bkmrk/rules";
import workerUrl from "../../lib/rule-worker.ts?worker&url";
import type { FromSandbox, ToSandbox } from "../../lib/rule-protocol.ts";

const SESSION_IDLE_MS = 30_000;

const LIVE_SESSIONS = 8;

const extensionOrigin = `${location.protocol}//${location.host}`;
const workerScript = `importScripts(${JSON.stringify(new URL(workerUrl, location.href).href)});`;
let sandbox: WorkerSandbox | undefined;

interface Live {
  source: string;
  permissions: string;
  session: RuleSession;
  current: { run: number };
  queue: Promise<void>;
  busy: number;
  idle?: ReturnType<typeof setTimeout>;
  usedAt: number;
}

const sessions = new Map<string, Live>();
let nextFetch = 0;
const fetches = new Map<number, (reply: unknown) => void>();

function post(message: FromSandbox, transfer: Transferable[] = []): void {
  window.parent.postMessage(message, extensionOrigin, transfer);
}

/** Relays a rule's request to the offscreen document; the background decides whether the rule may make it. */
function relayFetch(current: { run: number }, request: unknown, signal: AbortSignal): Promise<RuleFetchResponse> {
  return new Promise<RuleFetchResponse>((resolve, reject) => {
    const id = nextFetch++;
    signal.addEventListener("abort", () => {
      fetches.delete(id);
      reject(new Error("the request was canceled"));
    });
    fetches.set(id, (data) => {
      fetches.delete(id);
      const reply = parseRuleFetchReply(data);
      if (reply === undefined) reject(new Error("the extension sent a reply that isn't valid"));
      else if (reply.ok) resolve(reply.response);
      else reject(new Error(reply.error));
    });
    post({ type: "fetch", id, run: current.run, request });
  });
}

function startWorker(events: { message(data: unknown): void; error(message: string): void }) {
  const url = URL.createObjectURL(new Blob([workerScript], { type: "text/javascript" }));
  const worker = new Worker(url);
  const revoke = () => URL.revokeObjectURL(url);
  worker.addEventListener("message", (event) => {
    revoke();
    events.message(event.data);
  });
  worker.addEventListener("error", (event) => {
    event.preventDefault();
    revoke();
    events.error(event.message || "the worker failed");
  });
  return {
    postMessage: (message: unknown, transfer?: Transferable[]) => worker.postMessage(message, transfer ?? []),
    terminate: () => {
      revoke();
      worker.terminate();
    },
  };
}

function endSession(id: string): void {
  const live = sessions.get(id);
  if (live === undefined) return;
  clearTimeout(live.idle);
  live.session.close();
  sessions.delete(id);
}

function sessionFor(host: WorkerSandbox, id: string, request: NonNullable<ReturnType<typeof parseRunRequest>>): Live {
  const permissions = request.permissions.join(" ");
  const existing = sessions.get(id);
  if (existing !== undefined && existing.source === request.source && existing.permissions === permissions) return existing;
  endSession(id);
  const idle = [...sessions.entries()].filter(([, live]) => live.busy === 0).sort(([, a], [, b]) => a.usedAt - b.usedAt);
  for (const [other] of idle.slice(0, Math.max(0, sessions.size + 1 - LIVE_SESSIONS))) endSession(other);
  const current = { run: -1 };
  const session = host.open(request.source, {
    permissions: request.permissions,
    ...(request.limits && { limits: request.limits }),
    fetch: (asked, { signal }) => relayFetch(current, asked, signal),
  });
  const live: Live = { source: request.source, permissions, session, current, queue: Promise.resolve(), busy: 0, usedAt: performance.now() };
  sessions.set(id, live);
  return live;
}

function isMessage(data: unknown): data is ToSandbox {
  return typeof data === "object" && data !== null && typeof (data as { type?: unknown }).type === "string";
}

window.addEventListener("message", (event: MessageEvent<unknown>) => {
  if (event.source !== window.parent || event.origin !== extensionOrigin || !isMessage(event.data)) return;
  const message = event.data;
  if (message.type === "load" && sandbox === undefined && message.wasm instanceof ArrayBuffer) {
    const compiled = WebAssembly.compile(message.wasm);
    sandbox = new WorkerSandbox({ spawn: startWorker, wasm: () => compiled });
    void compiled.then(
      () => post({ type: "loaded" }),
      () => post({ type: "loaded" }),
    );
  } else if (message.type === "run" && sandbox !== undefined && Number.isSafeInteger(message.id) && typeof message.session === "string") {
    const { id, session } = message;
    const streak = Number.isSafeInteger(message.streak) ? Math.min(Math.max(message.streak, 0), TIMEOUT_STREAK) : 0;
    const request = parseRunRequest(message.request);
    if (request === undefined) {
      post({ type: "results", id, run: null });
      return;
    }
    const live = sessionFor(sandbox, session, request);
    clearTimeout(live.idle);
    live.busy++;
    live.queue = live.queue.then(async () => {
      let run: unknown = null;
      live.current.run = id;
      try {
        run = await live.session.run(request.views, { streak });
      } catch {
        // The offscreen document answers a null run with an error.
      }
      live.busy--;
      live.usedAt = performance.now();
      if (live.busy === 0 && sessions.get(session) === live) live.idle = setTimeout(() => endSession(session), SESSION_IDLE_MS);
      post({ type: "results", id, run });
    });
  } else if (message.type === "end" && typeof message.session === "string") {
    endSession(message.session);
  } else if (message.type === "fetched" && Number.isSafeInteger(message.id)) {
    fetches.get(message.id)?.(message.reply);
  }
});

post({ type: "ready" });
