import init from "../pkg/bkmrk_search.js";
import wasmUrl from "../pkg/bkmrk_search_bg.wasm?url";
import { EngineFailure, EngineHost } from "./host.ts";
import type { FromWorker, ToWorker } from "./protocol.ts";

const scope = self as unknown as DedicatedWorkerGlobalScope;
const loaded = init({ module_or_path: new URL(wasmUrl, scope.location.href) });
let host: EngineHost | undefined;

function post(message: FromWorker): void {
  scope.postMessage(message);
}

scope.addEventListener("message", (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (message.type === "init") {
    host ??= new EngineHost(message.options, () => post({ type: "restart" }));
    return;
  }
  const { id, request } = message;
  loaded
    .then(() => {
      if (host === undefined) throw new Error("the worker has no options");
      return host.handle(request);
    })
    .then(
      (result) => post({ type: "reply", id, ok: true, result }),
      (error: unknown) => post({ type: "reply", id, ok: false, error: error instanceof Error ? error.message : String(error), fatal: error instanceof EngineFailure || error instanceof WebAssembly.RuntimeError }),
    );
});
