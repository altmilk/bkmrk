import { expect, test } from "vitest";
import { extensionFetch, readsEveryResponse, safelistedHeader, safelistedHeaders } from "./rule-fetch.ts";

test.each(["http://127.0.0.1:1/", "http://printer.local/", "http://jenkins.svc/", "http://kubernetes.default.svc/", "http://[::ffff:0:7f00:1]/"])("refuses %s", async (url) => {
  const sent = extensionFetch({ url, method: "GET", headers: [] }, { signal: new AbortController().signal, maxLength: 100 });
  await expect(sent).rejects.toThrow(/^rules can't fetch addresses on this device or a local network: /);
});

test.each([
  ["accept", "text/html,application/xhtml+xml,*/*;q=0.8", true],
  ["accept", "text/html\tq=1", true],
  ["accept", "text/html; charset=\"utf-8\"", false],
  ["accept", "a\u0001b", false],
  ["accept", "a\u007fb", false],
  ["accept", "x/y(z)", false],
  ["accept", "a".repeat(128), true],
  ["accept", "a".repeat(129), false],
  ["accept-language", "en-US,en;q=0.9", true],
  ["accept-language", "en_US", false],
  ["content-language", "de, fr", true],
  ["content-language", "de\nfr", false],
  ["range", "bytes=0-1023", true],
  ["range", "bytes=100-", true],
  ["range", "bytes=-100", false],
  ["range", "bytes=0-1,5-9", false],
  ["range", "bytes=10-9", false],
  ["range", "bytes=10-10", true],
  ["range", "bytes=99999999999999999999-1", false],
  ["x-probe", "1", false],
  ["authorization", "Bearer token", false],
] as const)("safelistedHeader(%j, %j) is %s", (name, value, safe) => {
  expect(safelistedHeader(name, value)).toBe(safe);
});

test("safelistedHeaders refuses a name given twice, in any case, and any header that isn't safelisted", () => {
  expect(safelistedHeaders([])).toBe(true);
  expect(safelistedHeaders([["accept", "text/html"], ["accept-language", "en"], ["range", "bytes=0-9"]])).toBe(true);
  expect(safelistedHeaders([["accept", "text/html"], ["Accept", "text/plain"]])).toBe(false);
  expect(safelistedHeaders([["range", "bytes=0-1"], ["range", "bytes=2-3"]])).toBe(false);
  expect(safelistedHeaders([["accept", "text/html"], ["x-probe", "1"]])).toBe(false);
  expect(safelistedHeaders([["range", "bytes=10-9"]])).toBe(false);
  // The four headers at their longest stay within 1,024 bytes, since "€" takes three.
  expect(safelistedHeaders([["accept", "€".repeat(128)], ["accept-language", "e".repeat(128)], ["content-language", "d".repeat(128)], ["range", `bytes=0-${"9".repeat(120)}`]])).toBe(true);
});

test("readsEveryResponse applies the gate whenever a host permission covers the address, whichever pattern holds it, unless the rule editor's grant does", async () => {
  const held = ["https:"];
  const contains = async (origins: string[]) => origins.every((origin) => held.includes(new URL(origin.replace("/*", "/")).protocol));
  const asked: string[][] = [];
  const recording = async (origins: string[]) => {
    asked.push(origins);
    return contains(origins);
  };
  expect(await readsEveryResponse("https://example.com/a?b=1", recording, async () => false)).toBe(false);
  expect(asked).toEqual([["https://example.com/*"]]);
  expect(await readsEveryResponse("https://example.com:8443/a", contains, async () => true)).toBe(true);
  // No permission covers this address, so the browser applies its own cross-origin rules.
  expect(await readsEveryResponse("http://example.com/a", contains, async () => false)).toBe(true);
});
