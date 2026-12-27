import type { Browser } from "wxt/browser";
import { isRequest, type Reply, type Request } from "./protocol.ts";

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
