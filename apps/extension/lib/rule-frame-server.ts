import type { FromFrame, ToFrame } from "./rule-protocol.ts";

/** Takes one `init`, from the parent window at the extension's origin, and ignores every other window message. The rest goes over the port `init` carries. */
export function serveRuleFrame(): void {
  const extensionOrigin = `${location.protocol}//${location.host}`;
  const extensionRoot = new URL("/", location.href).href;
  const workers = new Map<number, Worker>();
  let port: MessagePort | undefined;
  let wasm: WebAssembly.Module | undefined;
  let workerScript: string | undefined;

  const post = (message: FromFrame) => port?.postMessage(message);

  function spawn(id: number, script: string): void {
    const url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
    const worker = new Worker(url);
    const revoke = () => URL.revokeObjectURL(url);
    worker.addEventListener("message", (event) => {
      revoke();
      post({ type: "message", id, data: event.data });
    });
    worker.addEventListener("error", (event) => {
      event.preventDefault();
      revoke();
      post({ type: "error", id, error: String(event.message || "the worker failed").slice(0, 1000) });
    });
    workers.set(id, worker);
  }

  function receive(message: ToFrame): void {
    if (wasm === undefined || workerScript === undefined || !Number.isSafeInteger((message as { id?: unknown } | null)?.id)) return;
    if (message.type === "spawn" && !workers.has(message.id)) {
      spawn(message.id, workerScript);
    } else if (message.type === "post") {
      const data = message.message as { type?: unknown } | null;
      // `load` arrives without the WebAssembly; the worker gets the module this page compiled.
      workers.get(message.id)?.postMessage(data?.type === "load" ? { ...data, wasm } : data);
    } else if (message.type === "terminate") {
      workers.get(message.id)?.terminate();
      workers.delete(message.id);
    }
  }

  window.addEventListener("message", (event: MessageEvent<ToFrame>) => {
    if (event.source !== window.parent || event.origin !== extensionOrigin || port !== undefined) return;
    const message = event.data;
    const [given] = event.ports;
    if (message?.type !== "init" || given === undefined || !(message.wasm instanceof ArrayBuffer) || typeof message.worker !== "string" || !message.worker.startsWith(extensionRoot)) return;
    port = given;
    port.onmessage = (event: MessageEvent<ToFrame>) => receive(event.data);
    workerScript = `importScripts(${JSON.stringify(message.worker)});`;
    WebAssembly.compile(message.wasm).then(
      (compiled) => {
        wasm = compiled;
        post({ type: "ready" });
      },
      (error: unknown) => post({ type: "failed", error: error instanceof Error ? error.message : String(error) }),
    );
  });
}
