import { EngineClient, EngineError, type EngineReply, type EngineRequest, type EngineStats } from "@bkmrk/search-engine";
import workerUrl from "@bkmrk/search-engine/worker?worker&url";
import { browser } from "wxt/browser";
import { ensureOffscreenDocument, offscreenDocumentOpen } from "./offscreen-document.ts";
import { DATABASE, SEARCH_DIRECTORY } from "./protocol.ts";
import { OFFSCREEN_TARGET, type OffscreenEngine as EngineMessage, type OffscreenEngineReply } from "./rule-protocol.ts";

export interface SearchEngine {
  request<R extends EngineRequest>(request: R): Promise<EngineReply<R>>;
  /** Doesn't start the engine. */
  stats(): Promise<EngineStats>;
}

export const CLOSED: EngineStats = { status: "closed", documents: 0, segments: 0, mergesLeft: 0, bytes: 0, memoryBytes: 0, cachedBytes: 0, timings: { merges: 0 } };

export function engineClient(): EngineClient {
  return new EngineClient(() => new Worker(workerUrl), { database: DATABASE, directory: SEARCH_DIRECTORY });
}

export async function requestRetrying<R extends EngineRequest>(client: EngineClient, request: R): Promise<EngineReply<R>> {
  try {
    return await client.request(request);
  } catch (error) {
    if (!(error instanceof EngineError && error.fatal)) throw error;
    return client.request(request);
  }
}

/** Firefox: the background event page starts the worker itself. */
export class WorkerEngine implements SearchEngine {
  readonly #client = engineClient();

  request<R extends EngineRequest>(request: R): Promise<EngineReply<R>> {
    return requestRetrying(this.#client, request);
  }

  async stats(): Promise<EngineStats> {
    return this.#client.running ? this.#client.request({ type: "stats" }) : CLOSED;
  }
}

/**
 * Chrome: the service worker can't start a worker, so the offscreen document
 * runs the engine. A document that closes as a request arrives drops it, so
 * the request goes again to a new document.
 */
export class OffscreenEngine implements SearchEngine {
  async request<R extends EngineRequest>(request: R): Promise<EngineReply<R>> {
    try {
      return await this.#send(request);
    } catch (error) {
      if (!(error instanceof DocumentGone)) throw error;
      return this.#send(request);
    }
  }

  async stats(): Promise<EngineStats> {
    if (!(await offscreenDocumentOpen())) return CLOSED;
    // A document still loading has no listener yet, and its engine hasn't started.
    return this.#send({ type: "stats" }).catch((error: unknown) => {
      if (error instanceof DocumentGone) return CLOSED;
      throw error;
    });
  }

  async #send<R extends EngineRequest>(request: R): Promise<EngineReply<R>> {
    await ensureOffscreenDocument();
    const message: EngineMessage = { target: OFFSCREEN_TARGET, type: "engine", request };
    const reply = (await browser.runtime.sendMessage(message).catch((error: unknown) => {
      throw new DocumentGone(error instanceof Error ? error.message : String(error));
    })) as OffscreenEngineReply | undefined;
    if (reply === undefined) throw new DocumentGone("the offscreen document didn't answer");
    if (!reply.ok) throw new Error(reply.error);
    return reply.result as EngineReply<R>;
  }
}

class DocumentGone extends Error {}
