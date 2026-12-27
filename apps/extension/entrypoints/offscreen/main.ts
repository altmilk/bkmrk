// Chrome's offscreen document, which runs rules and the search engine because
// the service worker can't embed a page or start a worker. Rules run in the
// embedded sandboxed page, whose opaque origin keeps it from the index's files
// and the database; this document checks its results. It also makes the object
// address that `downloads.download` reads for a backup, from parts the
// background sends.
import { parseRuleFetchReply, parseRuleFetchRequest, parseSessionRun, resolveLimits, type RuleFetchReply } from "@bkmrk/rules";
import wasmUrl from "@jitl/quickjs-wasmfile-release-sync/wasm?url";
import { browser } from "wxt/browser";
import { OFFSCREEN_TARGET, SANDBOX_PAGE, type FromSandbox, type OffscreenEnd, type OffscreenEngine, type OffscreenEngineReply, type OffscreenReply, type OffscreenRun, type RuleFetch, type ToSandbox } from "../../lib/rule-protocol.ts";
import type { OffscreenFile, OffscreenFileReply } from "../../lib/offscreen-file.ts";
import { CLOSED, engineClient, requestRetrying } from "../../lib/search.ts";

const IDLE_MS = 10 * 60_000;

const frame = document.createElement("iframe");
// Whatever the frame navigates to stays sandboxed, without the extension's origin or APIs.
frame.sandbox.add("allow-scripts");
frame.src = SANDBOX_PAGE;
const nextFromSandbox = new Map<string, (message: FromSandbox) => void>();
const runs = new Map<number, { run: string; network: boolean; finish: (run: unknown) => void }>();
let nextId = 0;
let idle: ReturnType<typeof setTimeout> | undefined;
const engine = engineClient();
let engineBusy = 0;
/** How long a file is kept after the last message about it, in case the background stopped during a backup. */
const FILE_DEADLINE_MS = 15 * 60_000;

const files = new Map<string, { blob: Blob; parts: number; length: number; url?: string; deadline?: ReturnType<typeof setTimeout> }>();

function dropFile(id: string): void {
  const held = files.get(id);
  if (held === undefined) return;
  clearTimeout(held.deadline);
  if (held.url !== undefined) URL.revokeObjectURL(held.url);
  files.delete(id);
}

function extend(id: string): void {
  const held = files.get(id);
  if (held === undefined) return;
  clearTimeout(held.deadline);
  held.deadline = setTimeout(() => {
    dropFile(id);
    scheduleIdle();
  }, FILE_DEADLINE_MS);
}

function toSandbox(message: ToSandbox, transfer: Transferable[] = []): void {
  // The sandboxed page's origin is opaque, so no target origin names it.
  frame.contentWindow?.postMessage(message, "*", transfer);
}

function waitFor(type: "ready" | "loaded"): Promise<void> {
  return new Promise((resolve) => nextFromSandbox.set(type, () => resolve()));
}

window.addEventListener("message", (event: MessageEvent<unknown>) => {
  if (event.source !== frame.contentWindow || event.origin !== "null") return;
  const message = event.data as FromSandbox;
  if (typeof message !== "object" || message === null) return;
  if (message.type === "ready" || message.type === "loaded") {
    nextFromSandbox.get(message.type)?.(message);
    nextFromSandbox.delete(message.type);
  } else if (message.type === "results" && Number.isSafeInteger(message.id)) {
    runs.get(message.id)?.finish(message.run);
  } else if (message.type === "fetch" && Number.isSafeInteger(message.id)) {
    void relay(message.id, runs.get(message.run), message.request);
  }
});

async function relay(id: number, current: { run: string; network: boolean } | undefined, request: unknown): Promise<void> {
  const parsedRequest = parseRuleFetchRequest(request);
  let reply: RuleFetchReply;
  if (current === undefined || !current.network) reply = { ok: false, error: "this rule doesn't have the network permission" };
  else if (parsedRequest === undefined) reply = { ok: false, error: "the request isn't valid" };
  else {
    const message: RuleFetch = { type: "ruleFetch", run: current.run, request: parsedRequest };
    try {
      const answer: unknown = await browser.runtime.sendMessage(message);
      reply = answer === undefined ? { ok: false, error: "the background didn't answer" } : (parseRuleFetchReply(answer) ?? { ok: false, error: "the background sent a reply that isn't valid" });
    } catch (error) {
      reply = { ok: false, error: error instanceof Error ? error.message.slice(0, 1000) : "fetch failed" };
    }
  }
  toSandbox({ type: "fetched", id, reply });
}

let loading: Promise<void> | undefined;

function loaded(): Promise<void> {
  loading ??= (async () => {
    const ready = waitFor("ready");
    document.body.append(frame);
    // The policy's `frame-src 'self'` blocks the frame from navigating elsewhere and leaves an error page in it,
    // so the document closes itself on a second load, and the next run creates a new one.
    frame.addEventListener("load", () => frame.addEventListener("load", () => window.close()), { once: true });
    await ready;
    const wasm = await (await fetch(wasmUrl)).arrayBuffer();
    const done = waitFor("loaded");
    toSandbox({ type: "load", wasm }, [wasm]);
    await done;
  })();
  return loading;
}

function scheduleIdle(): void {
  clearTimeout(idle);
  idle = setTimeout(() => {
    if (runs.size > 0 || engineBusy > 0 || files.size > 0) return scheduleIdle();
    if (!engine.running) return window.close();
    engine.request({ type: "stats" }).then(
      (stats) => (stats.status === "building" || stats.mergesLeft > 0 ? scheduleIdle() : window.close()),
      () => window.close(),
    );
  }, IDLE_MS);
}

async function answerEngine(message: OffscreenEngine): Promise<OffscreenEngineReply> {
  engineBusy++;
  try {
    if (message.request.type === "stats" && !engine.running) return { ok: true, result: CLOSED };
    return { ok: true, result: await requestRetrying(engine, message.request) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    engineBusy--;
    scheduleIdle();
  }
}

function answerFile(message: OffscreenFile): OffscreenFileReply {
  const held = files.get(message.file);
  switch (message.type) {
    case "fileStart":
      if (held !== undefined) return { ok: false, error: "the file has started" };
      files.set(message.file, { blob: new Blob([], { type: "application/json" }), parts: 0, length: 0 });
      extend(message.file);
      return { ok: true };
    case "filePart":
      if (held === undefined) return { ok: false, error: "the offscreen document holds no such file" };
      if (held.url !== undefined) return { ok: false, error: "the file is complete" };
      if (typeof message.data !== "string") return { ok: false, error: "the part isn't text" };
      if (message.index !== held.parts) return { ok: false, error: `part ${String(message.index)} arrived where part ${held.parts} belongs` };
      // Joins each part as it arrives, so its string can be freed.
      held.blob = new Blob([held.blob, message.data], { type: "application/json" });
      held.parts++;
      held.length += message.data.length;
      extend(message.file);
      return { ok: true };
    case "fileUrl":
      if (held === undefined) return { ok: false, error: "the offscreen document holds no such file" };
      if (message.parts !== held.parts || message.length !== held.length) return { ok: false, error: `the document received ${held.parts} parts of ${held.length} code units, not ${String(message.parts)} of ${String(message.length)}` };
      held.url ??= URL.createObjectURL(held.blob);
      extend(message.file);
      return { ok: true, url: held.url, bytes: held.blob.size };
    case "fileRevoke":
      dropFile(message.file);
      return { ok: true };
    default:
      return { ok: false, error: "unknown file message" };
  }
}

async function run(message: OffscreenRun): Promise<OffscreenReply> {
  await loaded();
  const id = nextId++;
  const streak = Number.isSafeInteger(message.streak) ? message.streak : 0;
  const ran = await new Promise<unknown>((finish) => {
    runs.set(id, { run: message.run, network: message.request.permissions.includes("network"), finish });
    toSandbox({ type: "run", id, session: message.session, streak, request: message.request });
  });
  runs.delete(id);
  const checked = parseSessionRun(ran, message.request.views.length, streak, resolveLimits(message.request.limits));
  return checked === undefined ? { ok: false, error: "the sandboxed page sent results that aren't valid" } : { ok: true, ...checked };
}

browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (sender.id !== browser.runtime.id || typeof message !== "object" || message === null) return;
  const { target, type } = message as Partial<OffscreenRun | OffscreenEnd | OffscreenEngine | OffscreenFile>;
  if (target !== OFFSCREEN_TARGET) return;
  if (type === "end") {
    const { session } = message as OffscreenEnd;
    if (typeof session === "string" && loading !== undefined) void loading.then(() => toSandbox({ type: "end", session }));
    return;
  }
  if (type === "engine") {
    void answerEngine(message as OffscreenEngine).then(sendResponse);
    return true;
  }
  if (type === "fileStart" || type === "filePart" || type === "fileUrl" || type === "fileRevoke") {
    clearTimeout(idle);
    sendResponse(answerFile(message as OffscreenFile));
    scheduleIdle();
    return;
  }
  if (type !== "run") return;
  clearTimeout(idle);
  run(message as OffscreenRun)
    .then(sendResponse, (error: unknown) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }))
    .finally(scheduleIdle);
  return true;
});
