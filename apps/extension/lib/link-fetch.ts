import { addressVariants, barredSite, classifyResponse, htmlTitle, registrable, type LinkOutcome, type LinkResponse } from "@bkmrk/core";
import { numericHost, unreachableAddress } from "@bkmrk/rules";

export const LINK_ACCEPT = "text/html,application/xhtml+xml,*/*;q=0.8";

export const PREFIX_BYTES = 32 * 1024;

export const REQUEST_MS = 15_000;

export const BODY_MS = 5_000;

const HEADER_LENGTH = 200;

const READ_HEADERS = ["content-type", "server", "cf-mitigated", "x-datadome", "x-amzn-waf-action"];

/** `range` asks for the first `PREFIX_BYTES`; `manual` reports only that the address redirects. */
export interface LinkRequest {
  address: string;
  method: "HEAD" | "GET";
  range?: boolean;
  manual?: boolean;
  signal: AbortSignal;
}

/** `redirects` answers only a `manual` request. `refused`: an address the checker never requests. */
export type LinkAnswer = { kind: "response"; response: LinkResponse } | { kind: "redirects" } | { kind: "failed"; timeout: boolean } | { kind: "refused" } | { kind: "canceled" };

/**
 * `address` without a user name and password, which `fetch` refuses to send,
 * and without the dot that may end a host, which no source in the content
 * security policy matches.
 */
export function requestAddress(address: string): string {
  const url = new URL(address);
  if (url.username === "" && url.password === "" && !url.hostname.endsWith(".")) return address;
  url.username = "";
  url.password = "";
  url.hostname = url.hostname.replace(/\.$/, "");
  return url.href;
}

export function refusedAddress(address: string): "local" | "number" | undefined {
  if (unreachableAddress(address) !== undefined) return "local";
  return numericHost(address) === undefined ? undefined : "number";
}

function isHtml(type: string): boolean {
  return type === "" || type.includes("html") || type.includes("xml");
}

/**
 * The one function every link check's request goes through. It sends no
 * cookies, credentials, or referrer, and it never throws.
 *
 * A `manual` request reports only that the address redirects, since `fetch`
 * hides a redirect's target from extensions. Otherwise the browser follows
 * redirects, and the content security policy (`CONNECT_POLICY` in
 * `wxt.config.ts`) makes it refuse a hop to a numeric or local name before it
 * sends it. A public name that resolves to a private address still gets the
 * hop.
 */
export async function linkFetch(request: LinkRequest): Promise<LinkAnswer> {
  if (request.signal.aborted) return { kind: "canceled" };
  if (refusedAddress(request.address) !== undefined) return { kind: "refused" };
  const timer = AbortSignal.timeout(REQUEST_MS);
  const signal = AbortSignal.any([request.signal, timer]);
  const sent = requestAddress(request.address);
  let response: Response;
  try {
    response = await fetch(sent, {
      method: request.method,
      headers: { accept: LINK_ACCEPT, ...(request.range === true && { range: `bytes=0-${PREFIX_BYTES - 1}` }) },
      credentials: "omit",
      redirect: request.manual === true ? "manual" : "follow",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      signal,
    });
  } catch {
    if (request.signal.aborted) return { kind: "canceled" };
    return { kind: "failed", timeout: timer.aborted };
  }
  if (response.type === "opaqueredirect") {
    await response.body?.cancel().catch(() => {});
    return { kind: "redirects" };
  }
  const url = response.url === "" || response.url === sent ? request.address : response.url;
  if (refusedAddress(url) !== undefined) {
    await response.body?.cancel().catch(() => {});
    return { kind: "refused" };
  }
  const headers: Record<string, string> = {};
  for (const name of READ_HEADERS) {
    const value = response.headers.get(name);
    if (value !== null) headers[name] = value.slice(0, HEADER_LENGTH).toLowerCase();
  }
  const type = headers["content-type"] ?? "";
  delete headers["content-type"];
  const read: LinkResponse = { status: response.status, url, type, headers };
  if (request.method === "GET" && isHtml(type)) {
    const prefix = await readPrefix(response, request.signal);
    if (prefix === undefined) return { kind: "canceled" };
    read.prefix = prefix;
  } else await response.body?.cancel().catch(() => {});
  return { kind: "response", response: read };
}

async function readPrefix(response: Response, signal: AbortSignal): Promise<string | undefined> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const deadline = new Promise<"late">((resolve) => setTimeout(() => resolve("late"), BODY_MS));
  try {
    while (bytes < PREFIX_BYTES && !signal.aborted) {
      const next = await Promise.race([reader.read(), deadline]);
      if (next === "late" || next.done) break;
      chunks.push(next.value.subarray(0, PREFIX_BYTES - bytes));
      bytes += next.value.byteLength;
    }
  } catch {
    // A body that fails partway is read as far as it went.
  } finally {
    reader.cancel().catch(() => {});
  }
  if (signal.aborted) return undefined;
  const joined = new Uint8Array(Math.min(bytes, PREFIX_BYTES));
  let at = 0;
  for (const chunk of chunks) {
    joined.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(joined);
}

/**
 * `host` is the one that answered last, and `print` the fingerprint of its
 * 2xx page (`pagePrint`). Many sites with the same one point to a captive
 * portal or a network's filter.
 */
export interface LinkCheck {
  outcome: LinkOutcome;
  host?: string;
  print?: string;
}

export type LinkSend = (request: Omit<LinkRequest, "signal">) => Promise<LinkAnswer>;

const VARIANT_REQUESTS = 4;

const PRINT_LENGTH = 4096;

/**
 * A fingerprint of an HTML page's title and start, without the digits, long
 * tokens, and whitespace that vary between loads. A captive portal or a
 * filter's block page gives every site the same one, while two apps that
 * share a title such as "Home" differ in their markup. `undefined` for a page
 * without a title.
 */
export function pagePrint(prefix: string | undefined): string | undefined {
  const title = prefix === undefined ? undefined : htmlTitle(prefix);
  if (title === undefined || prefix === undefined) return undefined;
  const start = prefix
    .slice(0, PRINT_LENGTH)
    .replace(/[\w-]{16,}/g, "")
    .replace(/\d+/g, "")
    .replace(/\s+/g, " ");
  let hash = 0x811c9dc5;
  for (const char of `${title}\u0000${start}`) {
    hash ^= char.codePointAt(0) as number;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function answered(address: string, response: LinkResponse, follow: boolean): LinkCheck {
  const outcome = classifyResponse(address, response, { follow, refused: (target) => refusedAddress(target) !== undefined });
  const host = URL.canParse(response.url) ? new URL(response.url).hostname : undefined;
  // Only pages that answer 2xx get a fingerprint: many sites share a server's stock error page.
  const print = response.status >= 200 && response.status < 300 ? pagePrint(response.prefix) : undefined;
  return { outcome, ...(host !== undefined && { host }), ...(print !== undefined && { print }) };
}

function noAnswer(address: string, answer: LinkAnswer): LinkCheck {
  return { outcome: { type: "unreachable", ...(answer.kind === "failed" && answer.timeout && { timeout: true as const }), ...(barredSite(address) && { barred: true as const }) } };
}

const success = (answer: LinkAnswer): answer is { kind: "response"; response: LinkResponse } => answer.kind === "response" && answer.response.status >= 200 && answer.response.status < 300;

/** Whether a `HEAD`'s answer can stand in for a `GET` that got none: not when it says the page is gone, since servers mishandle `HEAD`. */
const standsIn = (head: LinkAnswer): head is { kind: "response"; response: LinkResponse } => head.kind === "response" && head.response.status !== 404 && head.response.status !== 410;

/**
 * Checks `address` through `send`; resolves with `undefined` when canceled.
 * `HEAD` goes first. A ranged `GET` follows unless `HEAD` answered 2xx with a
 * type other than HTML, since servers mishandle `HEAD` and an HTML page's
 * title gives away a not-found page or a parked domain. A plain `GET` follows
 * when the server refuses the range.
 *
 * Without `follow`, an address that redirects is `redirects`, unless one of
 * its variants (`addressVariants`) answers `ok`. The redirect's target is
 * never requested.
 *
 * With `follow`, a `manual` `HEAD` gets the address's own answer, then a
 * ranged `GET` follows redirects whatever that answer was, so the requests
 * the bookmarked site sees don't depend on how a hop it redirects to answered.
 */
export async function checkLink(address: string, send: LinkSend, options: { follow: boolean }): Promise<LinkCheck | undefined> {
  const refused = refusedAddress(address);
  if (refused !== undefined) return { outcome: { type: "skipped", why: refused } };
  return options.follow ? followed(address, send) : unfollowed(address, send);
}

async function unfollowed(address: string, send: LinkSend): Promise<LinkCheck | undefined> {
  const head = await send({ address, method: "HEAD", manual: true });
  if (head.kind === "canceled") return undefined;
  if (head.kind === "redirects") return variants(address, send);
  if (success(head) && !isHtml(head.response.type)) return answered(address, head.response, false);
  let get = await send({ address, method: "GET", range: true, manual: true });
  if (get.kind === "response" && get.response.status === 416) get = await send({ address, method: "GET", manual: true });
  if (get.kind === "canceled") return undefined;
  if (get.kind === "redirects") return variants(address, send);
  if (get.kind === "response") return answered(address, get.response, false);
  if (standsIn(head)) return answered(address, head.response, false);
  return noAnswer(address, get);
}

async function variants(address: string, send: LinkSend): Promise<LinkCheck | undefined> {
  const site = URL.canParse(address) ? registrable(new URL(address).hostname) : undefined;
  const tried = addressVariants(address).filter((variant) => refusedAddress(variant) === undefined && registrable(new URL(variant).hostname) === site);
  for (const variant of tried.slice(0, VARIANT_REQUESTS)) {
    const answer = await send({ address: variant, method: "GET", range: true, manual: true });
    if (answer.kind === "canceled") return undefined;
    if (!success(answer)) continue;
    const check = answered(variant, answer.response, false);
    if (check.outcome.type === "ok") return { ...check, outcome: { type: "ok", variant } };
  }
  return { outcome: { type: "redirects" } };
}

async function followed(address: string, send: LinkSend): Promise<LinkCheck | undefined> {
  const own = await send({ address, method: "HEAD", manual: true });
  if (own.kind === "canceled") return undefined;
  let get = await send({ address, method: "GET", range: true });
  if (get.kind === "response" && get.response.status === 416 && own.kind === "response") get = await send({ address, method: "GET" });
  if (get.kind === "canceled") return undefined;
  if (get.kind === "response") return answered(address, get.response, true);
  if (get.kind === "refused" || own.kind === "redirects") return { outcome: { type: "redirect" } };
  if (standsIn(own)) return answered(address, own.response, true);
  return noAnswer(address, get);
}
