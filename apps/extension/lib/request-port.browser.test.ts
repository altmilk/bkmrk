import { expect, test, vi } from "vitest";
import type { Browser } from "wxt/browser";
import type { Reply, Request } from "./protocol.ts";
import { serveRequest } from "./request-port.ts";

/** `postMessage` throws for the posts `failing` names, counted from 1. */
function fakePort(failing: number[] = []) {
  const listeners: { message: ((message: unknown) => void)[]; disconnect: (() => void)[] } = { message: [], disconnect: [] };
  const posted: unknown[] = [];
  let posts = 0;
  const port = {
    sender: { url: "chrome-extension://test/manager.html" },
    onMessage: { addListener: (listener: (message: unknown) => void) => listeners.message.push(listener) },
    onDisconnect: { addListener: (listener: () => void) => listeners.disconnect.push(listener) },
    postMessage(message: unknown) {
      posts++;
      if (failing.includes(posts)) throw new Error("Message length exceeded maximum allowed length.");
      posted.push(message);
    },
    disconnect: vi.fn(),
  };
  return {
    port: port as unknown as Browser.runtime.Port,
    posted,
    disconnect: port.disconnect,
    send: (message: unknown) => listeners.message.forEach((listener) => listener(message)),
    close: () => listeners.disconnect.forEach((listener) => listener()),
  };
}

const counts = { type: "counts" } as const;
const reply: Reply = { ok: true, result: { all: 1 } as never };

test("answers the first request once, ignores a second one, and disconnects after the reply", async () => {
  const answered: Request[] = [];
  const fake = fakePort();
  serveRequest(fake.port, async (message) => (answered.push(message), reply));
  fake.send(counts);
  fake.send({ type: "collections" });
  await vi.waitFor(() => expect(fake.disconnect).toHaveBeenCalledOnce());
  expect(answered).toEqual([counts]);
  expect(fake.posted).toEqual([reply]);
});

test("a reply the port can't carry goes as a failure, and the port disconnects", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const fake = fakePort([1]);
  serveRequest(fake.port, async () => reply);
  fake.send(counts);
  await vi.waitFor(() => expect(fake.disconnect).toHaveBeenCalledOnce());
  expect(fake.posted).toEqual([{ ok: false, error: "Message length exceeded maximum allowed length." }]);
  expect(errors).toHaveBeenCalledOnce();
  errors.mockRestore();
});

test("when the failure can't go either, the port disconnects", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const fake = fakePort([1, 2]);
  serveRequest(fake.port, async () => reply);
  fake.send(counts);
  await vi.waitFor(() => expect(fake.disconnect).toHaveBeenCalledOnce());
  expect(fake.posted).toEqual([]);
  errors.mockRestore();
});

test("posts nothing on a port the page closed before the reply, and disconnects a port whose message is no request", async () => {
  let finish: (reply: Reply) => void = () => {};
  const fake = fakePort();
  serveRequest(fake.port, () => new Promise((resolve) => (finish = resolve)));
  fake.send(counts);
  fake.close();
  finish(reply);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(fake.posted).toEqual([]);

  const other = fakePort();
  serveRequest(other.port, async () => reply);
  other.send({ type: "no such request" });
  expect(other.disconnect).toHaveBeenCalledOnce();
  expect(other.posted).toEqual([]);
});
