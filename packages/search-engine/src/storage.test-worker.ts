import { OpfsStorage } from "./storage.ts";

export type StorageStep =
  | { type: "open"; directory: string }
  | { type: "write"; name: string; text: string; size: number }
  | { type: "remove"; name: string }
  | { type: "persist"; stopBeforeState?: boolean }
  | { type: "close" };

const scope = self as unknown as DedicatedWorkerGlobalScope;
let storage: OpfsStorage | undefined;

async function run(step: StorageStep): Promise<unknown> {
  if (step.type === "open") {
    storage = await OpfsStorage.open(step.directory);
    return { opened: storage.opened, damaged: storage.damaged, names: storage.names() };
  }
  if (storage === undefined) throw new Error("the storage isn't open");
  switch (step.type) {
    case "write": {
      const piece = new TextEncoder().encode(step.text);
      const bytes = new Uint8Array(step.size);
      for (let at = 0; at < step.size; at += piece.length) bytes.set(piece.subarray(0, Math.min(piece.length, step.size - at)), at);
      storage.write(storage.create(step.name), 0, bytes);
      return undefined;
    }
    case "remove":
      return storage.remove(step.name);
    case "persist":
      await storage.persist({ stopBeforeState: step.stopBeforeState === true });
      return storage.bytes();
    case "close":
      storage.close();
      return undefined;
  }
}

scope.addEventListener("message", (event: MessageEvent<StorageStep>) => {
  run(event.data).then(
    (result) => scope.postMessage({ ok: true, result }),
    (error: unknown) => scope.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) }),
  );
});
