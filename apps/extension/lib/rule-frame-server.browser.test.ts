// Runs the rule frame's script in the test's page; the parent, Vitest's page
// at the same origin, plays the background.
import { expect, test } from "vitest";
import type { FromFrame } from "./rule-protocol.ts";
import { serveRuleFrame } from "./rule-frame-server.ts";

const wasm = () => new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]).buffer;
// Importing it fails, which the frame reports with the worker's id.
const worker = new URL("/no-such-worker.js", location.href).href;

/** Posts from the parent's realm, so the message's source is the parent. */
const fromParent = new (window.parent as unknown as { Function: FunctionConstructor }).Function("target", "message", "transfer", "target.postMessage(message, '*', transfer)") as (target: Window, message: unknown, transfer: Transferable[]) => void;

function received(port: MessagePort): FromFrame[] {
  const messages: FromFrame[] = [];
  port.onmessage = (event: MessageEvent<FromFrame>) => messages.push(event.data);
  return messages;
}

const ids = (messages: FromFrame[]) => messages.map((message) => (message as { id?: number }).id);

// A worker that fails to start reports its error after a fetch, which takes seconds on a busy machine.
const POLL = { timeout: 10_000 };

test("the frame takes one init from its parent and ignores window messages after it, a second init among them", { timeout: 40_000 }, async () => {
  serveRuleFrame();
  const first = new MessageChannel();
  const fromFirst = received(first.port1);
  const buffer = wasm();
  fromParent(window, { type: "init", wasm: buffer, worker }, [buffer, first.port2]);
  await expect.poll(() => fromFirst, POLL).toEqual([{ type: "ready" }]);

  const second = new MessageChannel();
  const fromSecond = received(second.port1);
  const again = wasm();
  fromParent(window, { type: "init", wasm: again, worker }, [again, second.port2]);
  fromParent(window, { type: "spawn", id: 1 }, []);
  // Window messages arrive in order, so once the marker does, the frame has had the two before it.
  const marker = new Promise((resolve) => window.addEventListener("message", (event) => (event.data as { type?: string } | null)?.type === "marker" && resolve(undefined)));
  fromParent(window, { type: "marker" }, []);
  await marker;
  // A worker 1 would have started before worker 2, and worker 3 starts after
  // worker 2 failed, so a worker 1 would have reported by the time worker 3 does.
  first.port1.postMessage({ type: "spawn", id: 2 });
  await expect.poll(() => ids(fromFirst), POLL).toContain(2);
  first.port1.postMessage({ type: "spawn", id: 3 });
  await expect.poll(() => ids(fromFirst), POLL).toContain(3);
  expect(fromSecond).toEqual([]);
  expect(ids(fromFirst).filter((id) => id === 1)).toEqual([]);
});
