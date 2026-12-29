import type { Browser } from "wxt/browser";
import { KEEP_ALIVE_MS } from "./links.ts";
import { isRequest, type Reply, type Request } from "./protocol.ts";

/** Longer than any answer should take, so a request that never gets one doesn't keep the background running for good. */
export const ANSWER_LIMIT_MS = 60 * 60_000;

/**
 * Calls `keepAlive`, a cheap extension API, until `answering` settles, for `ANSWER_LIMIT_MS` at most: Firefox stops an
 * idle background even while a page waits for a reply. A page that closes doesn't end this, so the work it asked for
 * finishes.
 */
export function keptRunning<T>(answering: Promise<T>, keepAlive: () => void): Promise<T> {
  let timer: ReturnType<typeof setInterval> | undefined;
  let limit: ReturnType<typeof setTimeout> | undefined;
  try {
    timer = setInterval(keepAlive, KEEP_ALIVE_MS);
    limit = setTimeout(() => clearInterval(timer), ANSWER_LIMIT_MS);
  } catch {
    // Firefox throws when a background it is closing sets a timer.
    clearInterval(timer);
    return answering;
  }
  return answering.finally(() => {
    clearInterval(timer);
    clearTimeout(limit);
  });
}

/** Answers only the first message on the port, then disconnects. A reply the port can't carry goes as a failure. */
export function serveRequest(port: Browser.runtime.Port, answer: (message: Request, url: string | undefined) => Promise<Reply>): void {
  let closed = false;
  let asked = false;
  port.onDisconnect.addListener(() => {
    closed = true;
  });
  port.onMessage.addListener((message: unknown) => {
    if (asked) return;
    asked = true;
    if (!isRequest(message)) {
      port.disconnect();
      return;
    }
    void answer(message, port.sender?.url).then((reply) => {
      if (closed) return;
      try {
        port.postMessage(reply);
      } catch (error) {
        console.error(`replying to ${message.type} failed:`, error);
        try {
          port.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) } satisfies Reply);
        } catch {
          // The page sees the disconnect below.
        }
      }
      port.disconnect();
    });
  });
}
