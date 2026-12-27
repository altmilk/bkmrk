import type { RulePermission } from "@bkmrk/core";
import type { BookmarkView, HostFetch, RuleFetchResponse, RuleLimits } from "./contract.ts";
import { Sandbox } from "./sandbox.ts";
import type { RuleFetchReply } from "./wire.ts";

/** Host to worker. The host sends `load`, then `compile`, then one `run` at a time. */
export type ToWorker =
  | { type: "load"; wasm?: WebAssembly.Module; source: string; permissions: RulePermission[]; limits: RuleLimits }
  | { type: "compile" }
  | { type: "run"; seq: number; view: BookmarkView }
  | { type: "fetched"; id: number; reply: RuleFetchReply };

/**
 * Worker to host. The host checks each one: the worker runs rule code.
 * `waiting` says the run has no code to run until a request's reply
 * arrives, and `running` that it runs again.
 */
export type FromWorker =
  | { type: "loaded" }
  | { type: "waiting"; seq: number }
  | { type: "running"; seq: number }
  | { type: "failed"; error: string }
  | { type: "compiled"; result: unknown }
  | { type: "result"; seq: number; result: unknown }
  | { type: "fetch"; seq: number; id: number; request: unknown };

export interface WorkerPort {
  postMessage(message: FromWorker): void;
  listen(listener: (data: unknown) => void): void;
}

export function serveRuleWorker(port: WorkerPort): void {
  let loaded: { sandbox: Sandbox; source: string; permissions: RulePermission[]; limits: RuleLimits } | undefined;
  const fetches = new Map<number, (reply: unknown) => void>();
  let nextFetch = 0;

  const relay =
    (seq: number): HostFetch =>
    (request, { signal }) =>
      new Promise<RuleFetchResponse>((resolve, reject) => {
        const id = nextFetch++;
        signal.addEventListener("abort", () => {
          fetches.delete(id);
          reject(new Error("the request was canceled"));
        });
        fetches.set(id, (reply) => {
          fetches.delete(id);
          const answer = reply as Partial<{ ok: unknown; response: RuleFetchResponse; error: unknown }> | null;
          // The sandbox checks the response itself and rejects one that isn't valid.
          if (answer?.ok === true) resolve(answer.response as RuleFetchResponse);
          else reject(new Error(typeof answer?.error === "string" ? answer.error : "the host sent a reply that isn't valid"));
        });
        port.postMessage({ type: "fetch", seq, id, request });
      });

  let queue = Promise.resolve();
  port.listen((data) => {
    const message = data as ToWorker;
    if (message.type === "fetched") {
      fetches.get(message.id)?.(message.reply);
      return;
    }
    queue = queue.then(() => handle(message)).catch((error: unknown) => port.postMessage({ type: "failed", error: error instanceof Error ? error.message : String(error) }));
  });

  async function handle(message: ToWorker): Promise<void> {
    if (message.type === "load") {
      const sandbox = new Sandbox({ memoryBytes: message.limits.memoryBytes, ...(message.wasm === undefined ? {} : { wasmModule: message.wasm }) });
      try {
        await sandbox.ready();
      } catch (error) {
        port.postMessage({ type: "failed", error: error instanceof Error ? error.message : String(error) });
        return;
      }
      loaded = { sandbox, source: message.source, permissions: message.permissions, limits: message.limits };
      port.postMessage({ type: "loaded" });
    } else if (loaded !== undefined && message.type === "compile") {
      port.postMessage({ type: "compiled", result: await loaded.sandbox.compile(loaded.source, loaded.limits) });
    } else if (loaded !== undefined && message.type === "run") {
      const { sandbox, source, permissions, limits } = loaded;
      const { seq } = message;
      const onWait = (waiting: boolean) => port.postMessage({ type: waiting ? "waiting" : "running", seq });
      const result = await sandbox.run(source, message.view, { permissions, limits, fetch: relay(seq), onWait });
      port.postMessage({ type: "result", seq, result });
    }
  }
}
