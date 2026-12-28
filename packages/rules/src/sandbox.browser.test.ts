import wasmUrl from "@jitl/quickjs-wasmfile-release-sync/wasm?url";
import { expect, test, vi } from "vitest";
import { createSandbox } from "./sandbox.ts";
import { testView } from "./test-helpers.ts";

test("loads a new module for the next run after QuickJS fails to free a runtime", async () => {
  const wasm = await (await fetch(wasmUrl)).arrayBuffer();
  let loads = 0;
  const sandbox = await createSandbox({
    wasm: async () => {
      loads++;
      return wasm.slice(0);
    },
  });
  // An interrupt that lands inside a promise job of a chain that has run long
  // enough leaks an object, so freeing the runtime aborts. A slower machine
  // runs less of the chain in the same time, so each attempt doubles the CPU limit.
  // On a fast one the chain can reach the memory limit first, which leaks as well.
  const spin = "export default () => { const spin = () => Promise.resolve().then(spin); spin(); return new Promise(() => {}); }";
  for (let cpuMs = 200; cpuMs <= 6400 && sandbox.resets === 0; cpuMs *= 2) {
    expect(await sandbox.run(spin, testView(), { limits: { cpuMs } })).toMatchObject({ ok: false, error: { kind: expect.stringMatching(/^(timeout|memory)$/) } });
  }
  expect(sandbox.resets).toBe(1);
  expect(loads).toBe(1);
  expect(await sandbox.run("export default () => ({ addTags: ['after'] })", testView())).toMatchObject({ ok: true, changes: { addTags: ["after"] } });
  expect(loads).toBe(2);
}, 60_000);

test("stops a rule at its memory limit", async () => {
  const wasm = await (await fetch(wasmUrl)).arrayBuffer();
  const sandbox = await createSandbox({ wasm: async () => wasm.slice(0) });
  const memoryBytes = 16 * 1024 * 1024;
  const source = "export default () => { const kept = []; for (let n = 1; ; n++) { kept.push(new Array(1000).fill(n)); if (n % 256 === 0) console.log(n * 8000); } }";
  const result = await sandbox.run(source, testView(), { limits: { memoryBytes, cpuMs: 30_000 } });
  expect(result).toMatchObject({ ok: false, error: { kind: "memory", message: "The rule used more than the memory limit" } });
  const held = Math.max(...result.logs.map((line) => Number(line.text)));
  expect(held).toBeLessThan(memoryBytes);
  expect(await sandbox.run("export default () => ({ addTags: ['after'] })", testView())).toMatchObject({ ok: true, changes: { addTags: ["after"] } });
});

test("stops a rule at the memory its sandbox was made for, whatever the run's limit", async () => {
  const wasm = await (await fetch(wasmUrl)).arrayBuffer();
  const memoryBytes = 16 * 1024 * 1024;
  const sandbox = await createSandbox({ wasm: async () => wasm.slice(0), memoryBytes });
  const source = `export default () => { const kept = []; for (let i = 0; i < 32; i++) kept.push(new ArrayBuffer(1048576)); return {}; }`;
  const result = await sandbox.run(source, testView(), { limits: { memoryBytes: 4 * memoryBytes, cpuMs: 30_000 } });
  expect(result).toMatchObject({ ok: false, error: { kind: "memory", message: "The rule used more than the memory limit" } });
  expect(await sandbox.run("export default () => ({ addTags: ['after'] })", testView())).toMatchObject({ ok: true, changes: { addTags: ["after"] } });
});

test("logs no error for a runtime QuickJS can't free", async () => {
  const wasm = await (await fetch(wasmUrl)).arrayBuffer();
  const body = "x".repeat(1_000_000);
  const fetchBody = async () => ({ status: 200, statusText: "OK", url: "https://api.example.com/", redirected: false, headers: [], body });
  const source = "export default async () => { const kept = []; for (let i = 0; i < 10; i++) kept.push(await (await fetch('https://api.example.com/' + i)).text()); return { notes: String(kept.length) }; }";
  // The QuickJS build binds console.error as it loads.
  const errors = vi.spyOn(console, "error");
  try {
    const sandbox = await createSandbox({ wasm: async () => wasm.slice(0) });
    const result = await sandbox.run(source, testView(), { permissions: ["network"], fetch: fetchBody });
    expect(result).toMatchObject({ ok: true, changes: { notes: "10" } });
    expect(sandbox.resets).toBe(1);
    expect(errors).not.toHaveBeenCalled();
  } finally {
    errors.mockRestore();
  }
});
