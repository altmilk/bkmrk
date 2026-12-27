import { beforeEach, expect, test } from "vitest";
import type { Reply } from "./protocol.ts";

type Act = { reply: Reply; disconnect?: boolean } | "disconnect";

let acts: Act[] = [];
let connects = 0;

// `wxt/browser` reads `globalThis.chrome` as it loads, so this must run before the import below.
Object.assign(globalThis, {
  chrome: {
    runtime: {
      connect() {
        connects++;
        const act = acts.shift() ?? "disconnect";
        const onMessage: ((message: unknown) => void)[] = [];
        const onDisconnect: (() => void)[] = [];
        let open = true;
        return {
          onMessage: { addListener: (listener: (message: unknown) => void) => onMessage.push(listener) },
          onDisconnect: { addListener: (listener: () => void) => onDisconnect.push(listener) },
          disconnect: () => (open = false),
          postMessage() {
            setTimeout(() => {
              if (act !== "disconnect") onMessage.forEach((listener) => listener(act.reply));
              if (open && (act === "disconnect" || act.disconnect)) onDisconnect.forEach((listener) => listener());
            });
          },
        };
      },
    },
  },
});
const { BackgroundError, read } = await import("./request.ts");

beforeEach(() => {
  acts = [];
  connects = 0;
});

test("a reply the background disconnects after counts once", async () => {
  acts = [{ reply: { ok: true, result: { all: 3 } as never }, disconnect: true }];
  await expect(read({ type: "counts" })).resolves.toEqual({ all: 3 });
  expect(connects).toBe(1);
});

test("a failure the background replies with is thrown once, without sending the request again", async () => {
  acts = [{ reply: { ok: false, error: "Message length exceeded maximum allowed length." }, disconnect: true }];
  await expect(read({ type: "counts" })).rejects.toBeInstanceOf(BackgroundError);
  expect(connects).toBe(1);
});

test("a port that closes before the reply sends the request again, three times in all", async () => {
  acts = ["disconnect", { reply: { ok: true, result: { all: 1 } as never } }];
  await expect(read({ type: "counts" })).resolves.toEqual({ all: 1 });
  expect(connects).toBe(2);
  acts = ["disconnect", "disconnect", "disconnect"];
  await expect(read({ type: "counts" })).rejects.toThrow("the background closed the port of a counts request before it replied");
  expect(connects).toBe(5);
});
