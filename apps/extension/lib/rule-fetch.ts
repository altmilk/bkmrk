import { numericHost, RESPONSE_HEADERS, unreachableAddress, type HostFetch, type RuleFetchResponse } from "@bkmrk/rules";
import { maySend, NO_CONSENT } from "./data-consent.ts";
import { RULE_DATA } from "./data-types.ts";

export const REDIRECT_REFUSED = "the server answered with a redirect, and rules don't follow redirects";

/** Matches the browser's own error for a response the server doesn't share with other origins. */
export const SHARE_REFUSED = import.meta.env.FIREFOX ? "NetworkError when attempting to fetch resource." : "Failed to fetch";

let readsAll: (url: string) => Promise<boolean> = async () => false;

/** Those of `RESPONSE_HEADERS` that browsers always expose to other origins. */
const SAFELISTED_RESPONSE = ["cache-control", "content-language", "content-length", "content-type", "expires", "last-modified", "pragma"];

const UNSAFE_PRINTABLE = '"():<>?@[\\]{}';

function unsafeAccept(value: string): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0);
    if ((code < 0x20 && code !== 0x09) || code === 0x7f || UNSAFE_PRINTABLE.includes(char)) return true;
  }
  return false;
}

/** Whether a request header is CORS-safelisted, so the browser sends it to another origin without a preflight. */
export function safelistedHeader(name: string, value: string): boolean {
  if (value.length > 128) return false;
  switch (name) {
    case "accept":
      return !unsafeAccept(value);
    case "accept-language":
    case "content-language":
      return /^[\w *,.;=-]*$/.test(value) && !value.includes("_");
    case "range": {
      const range = /^bytes=(\d+)-(\d*)$/.exec(value);
      return range !== null && (range[2] === "" || BigInt(range[1] as string) <= BigInt(range[2] as string));
    }
    default:
      return false;
  }
}

/** Whether a request needs no CORS preflight: each name once, each header safelisted, and values of at most 1,024 bytes in all. */
export function safelistedHeaders(headers: readonly (readonly [string, string])[]): boolean {
  const names = headers.map(([name]) => name.toLowerCase());
  if (new Set(names).size !== names.length) return false;
  if (!headers.every(([name, value]) => safelistedHeader(name.toLowerCase(), value))) return false;
  const encoder = new TextEncoder();
  return headers.reduce((bytes, [, value]) => bytes + encoder.encode(value).length, 0) <= 1024;
}

/**
 * Whether a rule may read any response from `url`: when the rule editor's
 * grant holds the access, or when no host permission covers the address, since
 * the browser then applies its cross-origin rules itself.
 */
export async function readsEveryResponse(url: string, contains: (origins: string[]) => Promise<boolean>, granted: () => Promise<boolean>): Promise<boolean> {
  const { protocol, hostname } = new URL(url);
  if (!(await contains([`${protocol}//${hostname}/*`]))) return true;
  return granted();
}

export function setRuleReads(check: (url: string) => Promise<boolean>): void {
  readsAll = check;
}

/**
 * Performs a rule's request, without cookies or credentials. Refuses local
 * and private addresses, and hosts named by IP address, which `CONNECT_POLICY`
 * in `wxt.config.ts` blocks. Doesn't follow redirects, because the browser
 * would send the redirected request before its address could be checked.
 *
 * When the extension holds access to the address for another feature, not the
 * rule editor's grant, this applies the browser's CORS rules itself, so a rule
 * gains nothing from that access. A request refused after it was sent has still
 * reached the server.
 *
 * In Firefox it sends nothing without the user's consent to `RULE_DATA`.
 */
export const extensionFetch: HostFetch = async (request, { signal, maxLength }) => {
  const refused = unreachableAddress(request.url) ?? numericHost(request.url);
  if (refused !== undefined) throw new Error(refused);
  // Read before and after, so access granted or given up during the request never lets an unshared response through.
  const before = await readsAll(request.url);
  if (!before && !safelistedHeaders(request.headers)) throw new TypeError(SHARE_REFUSED);
  if (!(await maySend(RULE_DATA))) throw new Error(NO_CONSENT.message);
  const response = await fetch(request.url, {
    method: request.method,
    headers: request.headers,
    credentials: "omit",
    redirect: "manual",
    cache: "no-store",
    signal,
  });
  const open = before && (await readsAll(request.url));
  if (response.type === "opaqueredirect" || response.redirected) {
    await response.body?.cancel();
    throw open ? new Error(REDIRECT_REFUSED) : new TypeError(SHARE_REFUSED);
  }
  const shared = response.headers.get("access-control-allow-origin")?.trim();
  if (shared !== "*" && shared !== location.origin && !open) {
    await response.body?.cancel();
    throw new TypeError(SHARE_REFUSED);
  }
  return {
    status: response.status,
    statusText: response.statusText.slice(0, 200),
    url: request.url,
    redirected: false,
    headers: [...response.headers].filter(([name]) => RESPONSE_HEADERS.includes(name) && (open || SAFELISTED_RESPONSE.includes(name))).map(([name, value]) => [name, value.slice(0, 8192)] as [string, string]),
    body: await readText(response, maxLength),
  } satisfies RuleFetchResponse;
};

async function readText(response: Response, maxLength: number): Promise<string> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    text += decoder.decode(value, { stream: !done });
    if (text.length > maxLength) {
      await reader.cancel();
      throw new Error(`the response is longer than ${maxLength} characters`);
    }
    if (done) return text;
  }
}
