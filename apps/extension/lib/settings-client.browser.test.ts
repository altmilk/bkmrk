import { afterEach, beforeEach, expect, test, vi } from "vitest";

let stored: "on" | "off";
let allowed: boolean;
let sent: { type: string; value?: string }[];

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("FIREFOX", "true");
  sent = [];
  const view = () => ({ settings: { linkCheck: stored } });
  vi.doMock("./request.ts", () => {
    const answer = async (message: { type: string; value?: "on" | "off" }) => {
      sent.push(message);
      if (message.type === "setSetting" && message.value !== undefined) stored = message.value;
      return view();
    };
    return { read: answer, request: answer, resend: answer };
  });
  vi.stubGlobal("browser", { runtime: { id: "test", getManifest: () => ({ version: "1" }), getURL: (path: string) => path }, permissions: { request: async () => allowed } });
});

afterEach(() => {
  vi.doUnmock("./request.ts");
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test.each([
  ["paused checks off", "on", [{ type: "setSetting", key: "linkCheck", value: "off" }]],
  ["checks that are off as they are", "off", []],
] as const)("refusing Firefox's prompt for Check links leaves %s", async (_name, before, writes) => {
  stored = before;
  allowed = false;
  const { settingsSource } = await import("./settings-client.ts");
  expect(await settingsSource().set("linkCheck", "on")).toBeUndefined();
  expect(stored).toBe("off");
  expect(sent.filter(({ type }) => type === "setSetting")).toEqual(writes);
});
