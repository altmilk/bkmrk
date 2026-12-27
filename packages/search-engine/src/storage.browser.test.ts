import { afterEach, expect, test } from "vitest";
import type { StorageStep } from "./storage.test-worker.ts";
import { released } from "./test-helpers.ts";

const KB = 1 << 10;
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function storageWorker(): { step: (step: StorageStep) => Promise<unknown>; end: () => void } {
  const worker = new Worker(new URL("./storage.test-worker.ts", import.meta.url), { type: "module" });
  const step = (message: StorageStep) =>
    new Promise<unknown>((resolve, reject) => {
      worker.addEventListener("message", (event: MessageEvent<{ ok: boolean; result?: unknown; error?: string }>) => (event.data.ok ? resolve(event.data.result) : reject(new Error(event.data.error))), { once: true });
      worker.postMessage(message);
    });
  return { step, end: () => worker.terminate() };
}

async function directory(): Promise<string> {
  const name = `bkmrk-storage-test-${crypto.randomUUID()}`;
  cleanups.push(async () => (await navigator.storage.getDirectory()).removeEntry(name, { recursive: true }).catch(() => {}));
  return name;
}

async function bytesOf(name: string, file: string): Promise<Uint8Array> {
  const handle = await (await (await navigator.storage.getDirectory()).getDirectoryHandle(name)).getFileHandle(file);
  return new Uint8Array(await (await handle.getFile()).arrayBuffer());
}

function holds(bytes: Uint8Array, text: string): boolean {
  return new TextDecoder("latin1").decode(bytes).includes(text);
}

/**
 * Leaves the files as a worker that ends during a persist does: `d`, which
 * holds "secret page text", is written into the free extent between `a` and
 * `c`, and the state isn't.
 */
async function stoppedPersist(name: string): Promise<void> {
  const worker = storageWorker();
  await worker.step({ type: "open", directory: name });
  for (const file of ["a", "b", "c"]) await worker.step({ type: "write", name: file, text: `file ${file} `, size: 64 * KB });
  await worker.step({ type: "persist" });
  await worker.step({ type: "remove", name: "b" });
  await worker.step({ type: "persist" });
  await worker.step({ type: "persist" });
  await worker.step({ type: "write", name: "d", text: "secret page text ", size: 48 * KB });
  await expect(worker.step({ type: "persist", stopBeforeState: true })).rejects.toThrow("the persist stopped before its state");
  worker.end();
  await released(name);
  const data = await bytesOf(name, "data");
  expect(data.length).toBe(192 * KB);
  expect(holds(data.subarray(64 * KB, 128 * KB), "secret page text")).toBe(true);
}

test("opening zeros the new files a persist wrote into a free extent between files and never named in a state", async () => {
  const name = await directory();
  await stoppedPersist(name);
  const worker = storageWorker();
  cleanups.push(() => worker.end());
  expect(await worker.step({ type: "open", directory: name })).toMatchObject({ damaged: undefined, names: ["a", "c"], opened: { swept: 48 * KB } });
  await worker.step({ type: "close" });
  const data = await bytesOf(name, "data");
  expect(holds(data, "secret page text")).toBe(false);
  expect(holds(data, "file a")).toBe(true);
  expect(holds(data, "file c")).toBe(true);
  expect(await worker.step({ type: "open", directory: name })).toMatchObject({ names: ["a", "c"], opened: { swept: 0 } });
  await worker.step({ type: "close" });
});

test("opening zeros every free extent when a state slot doesn't parse", async () => {
  const name = await directory();
  await stoppedPersist(name);
  // Cut short, as a write that stopped partway leaves it.
  const slots = await Promise.all([0, 1].map(async (slot) => ({ slot, text: new TextDecoder().decode(await bytesOf(name, `state-${slot}.json`)) })));
  const pending = slots.find(({ text }) => text.includes('"pending"'));
  expect(pending).toBeDefined();
  const handle = await (await (await navigator.storage.getDirectory()).getDirectoryHandle(name)).getFileHandle(`state-${pending?.slot}.json`);
  const writable = await handle.createWritable();
  await writable.write(pending?.text.slice(0, 20) ?? "");
  await writable.close();
  const worker = storageWorker();
  cleanups.push(() => worker.end());
  expect(await worker.step({ type: "open", directory: name })).toMatchObject({ damaged: undefined, names: ["a", "c"], opened: { swept: 64 * KB } });
  await worker.step({ type: "close" });
  const data = await bytesOf(name, "data");
  expect(holds(data, "secret page text")).toBe(false);
  expect(holds(data, "file a")).toBe(true);
});
