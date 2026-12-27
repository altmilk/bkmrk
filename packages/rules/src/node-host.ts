// Node's end of `WorkerSandbox`, for tests and scripts: worker threads that
// run `node-worker.ts`, and QuickJS's WebAssembly compiled from the package's file.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import type { SpawnWorker } from "./host.ts";

export const spawnNodeWorker: SpawnWorker = (events) => {
  const worker = new Worker(new URL("./node-worker.ts", import.meta.url), { execArgv: ["--experimental-transform-types", "--disable-warning=ExperimentalWarning"] });
  worker.on("message", (data: unknown) => events.message(data));
  worker.on("error", (error: Error) => events.error(error.message));
  worker.on("exit", (code: number) => events.error(`the worker exited with code ${code}`));
  return {
    postMessage: (message, transfer) => worker.postMessage(message, transfer),
    terminate: () => void worker.terminate(),
  };
};

export async function nodeWasmModule(): Promise<WebAssembly.Module> {
  const file = createRequire(import.meta.url).resolve("@jitl/quickjs-wasmfile-release-sync/wasm");
  return WebAssembly.compile(await readFile(file));
}
