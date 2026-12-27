// The debug build's capture service. For each save the debug popup names, it
// reads the saved tab, waits until the store build's capture has written the
// bookmark's text and details, and posts one JSON document to the collector.
// It stores the document too, so the popup can download it when the post fails.
import { normalizeAddress, prepareDetails, type Id } from "@bkmrk/core";
import { preparePageText } from "@bkmrk/core/page-text";
import { openStore, type IndexedDbStore } from "@bkmrk/storage";
import { browser } from "wxt/browser";
import { CAPTURE_TIMEOUT_MS } from "../lib/background.ts";
import { preparePosts } from "../lib/post-saves.ts";
import { DATABASE } from "../lib/protocol.ts";
import { CAPTURE_FORMAT, DEBUG_CHANNEL, DEBUG_PORT, DEBUG_READER, HTML_LIMIT_BYTES, type DebugJob, type DebugStatus, type PageRead } from "./protocol.ts";
import { collectorAddress, writeValue } from "./store.ts";

const SETTLE_MS = 2 * CAPTURE_TIMEOUT_MS + 2_000;
/** How long a capture waits when the page gives neither text nor details, so a write the read didn't predict still lands. */
const QUIET_MS = 1_500;
const POLL_MS = 250;
const SEND_MS = 60_000;

let opening: Promise<IndexedDbStore> | undefined;

function store(): Promise<IndexedDbStore> {
  opening ??= openStore(DATABASE).catch((error: unknown) => {
    opening = undefined;
    throw error;
  });
  return opening;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function report(status: DebugStatus): Promise<void> {
  await writeValue("status", status);
  const channel = new BroadcastChannel(DEBUG_CHANNEL);
  channel.postMessage(status);
  channel.close();
}

async function browserInfo(): Promise<{ name: string; version: string; userAgent: string }> {
  const userAgent = navigator.userAgent;
  const runtime = browser.runtime as { getBrowserInfo?: () => Promise<{ name: string; version: string }> };
  if (runtime.getBrowserInfo !== undefined) {
    const { name, version } = await runtime.getBrowserInfo();
    return { name, version, userAgent };
  }
  const data = (navigator as { userAgentData?: { getHighEntropyValues(hints: string[]): Promise<{ fullVersionList?: { brand: string; version: string }[] }> } }).userAgentData;
  const brands = (await data?.getHighEntropyValues(["fullVersionList"]).catch(() => undefined))?.fullVersionList ?? [];
  const brand = brands.find((each) => /chrome|edge|opera|brave|vivaldi/i.test(each.brand)) ?? brands.find((each) => each.brand === "Chromium");
  if (brand !== undefined) return { name: brand.brand, version: brand.version, userAgent };
  const match = /(Chrome|Chromium)\/([\d.]+)/.exec(userAgent);
  return { name: match?.[1] ?? "unknown", version: match?.[2] ?? "unknown", userAgent };
}

export function captureUrl(collector: string): URL | undefined {
  let url: URL;
  try {
    url = new URL(collector.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (!/\/capture\/?$/.test(url.pathname)) url.pathname = `${url.pathname.replace(/\/+$/, "")}/capture`;
  url.search = "";
  url.hash = "";
  return url;
}

async function readTab(tab: number, expected: string, pattern: unknown): Promise<PageRead | null> {
  const target = { tabId: tab, frameIds: [0] };
  // WXT's public path type lists the store build's scripts, which lack this one.
  await browser.scripting.executeScript({ target, files: ["/debug-capture.js" as "/capture.js"] });
  const [injection] = await browser.scripting.executeScript({
    target,
    func: (name: string, expected: string, pattern: unknown) => (globalThis as unknown as Record<string, ((expected: string, pattern: unknown) => unknown) | undefined>)[name]?.(expected, pattern) ?? null,
    args: [DEBUG_READER, expected, pattern ?? null],
  });
  return (injection?.result ?? null) as PageRead | null;
}

interface Stored {
  text: string | undefined;
  details: unknown;
  settled: "update" | "existing" | "matched" | "quiet" | "timeout";
  waitedMs: number;
}

async function storedFor(job: DebugJob, read: PageRead): Promise<Stored> {
  const started = Date.now();
  const id = job.id as Id;
  const opened = await store();
  const current = async () => {
    const [text, [row]] = await Promise.all([opened.text(id), opened.details([id])]);
    return { text, details: row?.details };
  };
  if (job.trigger === "update" || job.outcome !== "created") return { ...(await current()), settled: job.trigger === "update" ? "update" : "existing", waitedMs: 0 };
  const wantsText = preparePageText(read.text, true) !== "";
  const wantsDetails = prepareDetails(read.details, read.address) !== undefined;
  for (;;) {
    const found = await current();
    const waited = Date.now() - started;
    const holds = (!wantsText || (found.text ?? "") !== "") && (!wantsDetails || found.details !== undefined);
    if (holds && (wantsText || wantsDetails)) return { ...found, settled: "matched", waitedMs: waited };
    if (holds && waited >= QUIET_MS) return { ...found, settled: "quiet", waitedMs: waited };
    if (waited >= SETTLE_MS) return { ...found, settled: "timeout", waitedMs: waited };
    await wait(POLL_MS);
  }
}

async function captureDocument(job: DebugJob, started: number): Promise<{ document: string; address: string } | { problem: string; address?: string }> {
  const bookmark = await (await store()).get("bookmark", job.id as Id);
  if (bookmark === undefined) return { problem: "The bookmark is gone." };
  const host = new URL(bookmark.address).hostname;
  const pattern = (await (await store()).pattern(host))?.pattern;
  let read: PageRead | null;
  try {
    read = await readTab(job.tab, bookmark.address, pattern);
  } catch (error) {
    return { problem: `Couldn't read the tab: ${error instanceof Error ? error.message : String(error)}`, address: bookmark.address };
  }
  if (read === null) return { problem: "The tab shows another page now.", address: bookmark.address };
  const stored = await storedFor(job, read);
  const posts = preparePosts(read.posts, read.address).length;
  const banner = posts > 1 ? "offer" : read.repeated ? "quiet" : "none";
  const { content, ...html } = read.html;
  const details = prepareDetails(read.details, read.address);
  const storedType = (stored.details as { type?: unknown } | undefined)?.type;
  const capture = {
    format: CAPTURE_FORMAT,
    version: 1,
    trigger: job.trigger,
    outcome: job.outcome,
    capturedAt: new Date(started).toISOString(),
    address: read.address,
    bookmarkAddress: bookmark.address,
    normalized: normalizeAddress(read.address) ?? null,
    title: read.title,
    browser: await browserInfo(),
    build: { commit: __BKMRK_DEBUG_COMMIT__, version: browser.runtime.getManifest().version },
    html: { ...html, limitBytes: HTML_LIMIT_BYTES, content },
    stored: {
      detailsType: typeof storedType === "string" ? storedType : null,
      details: stored.details ?? null,
      text: stored.text ?? null,
      textLength: stored.text?.length ?? 0,
      settled: stored.settled,
      waitedMs: stored.waitedMs,
    },
    read: {
      article: read.article,
      detailsType: details?.type ?? null,
      details: details ?? null,
      unrecognized: read.unrecognized,
      text: preparePageText(read.text, true),
      posts,
      repeated: read.repeated,
      banner,
    },
    trace: read.trace,
  };
  return { document: JSON.stringify(capture), address: read.address };
}

async function send(document: string): Promise<{ sent: boolean; message: string }> {
  const collector = await collectorAddress();
  if (collector.trim() === "") return { sent: false, message: "Not sent: no collector address." };
  const url = captureUrl(collector);
  if (url === undefined) return { sent: false, message: `Not sent: ${collector} isn't an http or https address.` };
  let response: Response;
  try {
    response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: document, signal: AbortSignal.timeout(SEND_MS) });
  } catch (error) {
    return { sent: false, message: `Couldn't reach ${url.origin}: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!response.ok) return { sent: false, message: `${url.origin} answered ${response.status} ${response.statusText}`.trim() };
  const reply = (await response.json().catch(() => ({}))) as { folder?: unknown };
  return { sent: true, message: `Sent to ${url.origin}${typeof reply.folder === "string" ? ` as ${reply.folder}` : ""}` };
}

async function run(job: DebugJob): Promise<void> {
  const started = Date.now();
  await report({ state: "capturing", at: started, message: "Capturing this page", document: false });
  let made: Awaited<ReturnType<typeof captureDocument>>;
  try {
    made = await captureDocument(job, started);
  } catch (error) {
    made = { problem: `The capture failed: ${error instanceof Error ? error.message : String(error)}` };
  }
  if ("problem" in made) {
    await report({ state: "failed", at: started, ...(made.address !== undefined && { address: made.address }), message: made.problem, document: false });
    return;
  }
  await writeValue("document", made.document);
  const { sent, message } = await send(made.document);
  await report({ state: sent ? "sent" : "failed", at: started, address: made.address, message, document: true });
}

function isJob(value: unknown): value is DebugJob {
  const job = value as Partial<DebugJob> | null;
  return (job?.trigger === "save" || job?.trigger === "update") && Number.isSafeInteger(job.tab) && typeof job.id === "string" && typeof job.outcome === "string";
}

let queue = Promise.resolve();

export function serveDebugCapture(): void {
  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== DEBUG_PORT || port.sender?.id !== browser.runtime.id) return;
    if (port.sender.url === undefined || new URL(port.sender.url).href !== browser.runtime.getURL("/popup.html")) return;
    port.onMessage.addListener((message: unknown) => {
      if (!isJob(message)) return;
      queue = queue.then(() => run(message)).catch((error: unknown) => console.error("the debug capture failed:", error));
    });
  });
}
