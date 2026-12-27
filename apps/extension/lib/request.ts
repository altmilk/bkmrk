import { browser } from "wxt/browser";
import { REQUEST_PORT, type Reply, type Request, type Result, type WriteRequest } from "./protocol.ts";

/** Requests that only read, so sending one twice does no harm. */
export type ReadRequest = Exclude<Request, WriteRequest>;

const READ_ATTEMPTS = 3;

/** A failure the background reported in its reply and has already logged. */
export class BackgroundError extends Error {
  override name = "BackgroundError";
}

export async function request<R extends Request>(message: R): Promise<Result<R>> {
  const reply: Reply<R> = await browser.runtime.sendMessage(message);
  if (!reply.ok) throw new BackgroundError(reply.error);
  return reply.result;
}

export function read<R extends ReadRequest>(message: R): Promise<Result<R>> {
  return resend(message);
}

/**
 * Like `read`, for requests that are safe to send twice: the `job` of
 * `saveTabs` and `saveTabsRefused` makes a second copy join the first, and
 * `siteAccess` repeats to the same effect.
 */
export async function resend<R extends ReadRequest | Extract<Request, { type: "saveTabs" | "saveTabsRefused" | "siteAccess" }>>(message: R): Promise<Result<R>> {
  for (let attempt = 1; ; attempt++) {
    let reply: Reply<R>;
    try {
      reply = await overPort(message);
    } catch (error) {
      if (attempt === READ_ATTEMPTS) throw error;
      continue;
    }
    if (!reply.ok) throw new BackgroundError(reply.error);
    return reply.result;
  }
}

/**
 * Sends `message` on its own port and rejects when the port closes before the
 * reply. Leaves closing the port to the background, because Firefox logs an
 * error for each port both ends close.
 */
function overPort<R extends Request>(message: R): Promise<Reply<R>> {
  return new Promise((resolve, reject) => {
    const port = browser.runtime.connect({ name: REQUEST_PORT });
    port.onMessage.addListener((reply: Reply<R>) => resolve(reply));
    port.onDisconnect.addListener(() => {
      // Reading the error marks it handled.
      void browser.runtime.lastError;
      reject(new Error(`the background closed the port of a ${message.type} request before it replied`));
    });
    port.postMessage(message);
  });
}
