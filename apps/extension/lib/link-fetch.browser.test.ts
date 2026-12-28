import type { LinkResponse } from "@bkmrk/core";
import { afterEach, expect, test, vi } from "vitest";
import { checkLink, linkFetch, type LinkAnswer } from "./link-fetch.ts";

afterEach(() => vi.unstubAllGlobals());

test("an address with a user name, a password, or a host that ends in a dot is requested without them", async () => {
  const sent: string[] = [];
  vi.stubGlobal("fetch", async (address: string) => {
    // As the browser's fetch does.
    if (new URL(address).username !== "") throw new TypeError("Request cannot be constructed from a URL that includes credentials");
    sent.push(address);
    return new Response("<title>Feed</title>", { headers: { "content-type": "text/html" } });
  });
  for (const address of ["https://user:pass@example.com/feed", "https://example.com./feed"]) {
    const answer = await linkFetch({ address, method: "GET", signal: new AbortController().signal });
    expect(answer).toMatchObject({ kind: "response", response: { status: 200, url: address } });
  }
  expect(sent).toEqual(["https://example.com/feed", "https://example.com/feed"]);
});

test("no answer from a site browsers keep extensions from says so, and an answer from one counts", async () => {
  const [store, addons] = ["https://chromewebstore.google.com/detail/a/b", "https://addons.mozilla.org/firefox/addon/a/"];
  for (const follow of [true, false]) {
    for (const address of [store, addons]) {
      expect((await checkLink(address, async () => ({ kind: "failed", timeout: false }), { follow }))?.outcome).toEqual({ type: "unreachable", barred: true });
      expect((await checkLink(address, async () => ({ kind: "response", response: { status: 404, url: address, type: "text/html", headers: {} } }), { follow }))?.outcome).toEqual({ type: "gone", status: 404 });
    }
    expect((await checkLink("https://www.mozilla.org/", async () => ({ kind: "failed", timeout: false }), { follow }))?.outcome).toEqual({ type: "unreachable" });
  }
});

test("a HEAD that says 404 doesn't stand in for a GET that got no answer", async () => {
  const head = (status: number): LinkAnswer => ({ kind: "response", response: { status, url: "https://example.com/a", type: "text/html", headers: {} } satisfies LinkResponse });
  for (const follow of [true, false]) {
    const check = (status: number) => checkLink("https://example.com/a", async (request) => (request.method === "HEAD" ? head(status) : { kind: "failed", timeout: true }), { follow });
    expect((await check(404))?.outcome).toEqual({ type: "unreachable", timeout: true });
    expect((await check(410))?.outcome).toEqual({ type: "unreachable", timeout: true });
    expect((await check(500))?.outcome).toEqual({ type: "error", status: 500 });
  }
});
