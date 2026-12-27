import { describe, expect, test } from "vitest";
import { isSaveableAddress, normalizeAddress } from "./address.ts";

describe("isSaveableAddress", () => {
  test.each([
    "https://example.com/",
    "http://example.com/path?q=1#top",
    "HTTPS://EXAMPLE.COM",
    "https://xn--bcher-kva.example/",
    "http://localhost:8080/",
    "http://192.168.1.10/",
  ])("accepts %s", (address) => {
    expect(isSaveableAddress(address)).toBe(true);
  });

  test.each([
    "",
    "example.com",
    "about:blank",
    "about:newtab",
    "chrome://extensions/",
    "chrome-extension://abcdefghijklmnop/popup.html",
    "moz-extension://0b5c8a3e-1111-2222-3333-444444444444/manager.html",
    "file:///home/user/notes.html",
    "data:text/html,<p>hi</p>",
    "javascript:alert(1)",
    "view-source:https://example.com/",
    "https://",
  ])("rejects %s", (address) => {
    expect(isSaveableAddress(address)).toBe(false);
  });
});

describe("normalizeAddress", () => {
  test("gives one string for spellings of the same address", () => {
    expect(normalizeAddress(" HTTPS://Example.COM ")).toBe("https://example.com/");
    expect(normalizeAddress("https://example.com/#/inbox")).toBe(normalizeAddress("HTTPS://EXAMPLE.COM/#/inbox"));
  });

  test("keeps the fragment, so addresses that differ only in it are two bookmarks", () => {
    expect(normalizeAddress("https://example.com/#x")).toBe("https://example.com/#x");
    expect(normalizeAddress("https://example.com/#x")).not.toBe(normalizeAddress("https://example.com/"));
    expect(normalizeAddress("https://mail.example/#/inbox")).not.toBe(normalizeAddress("https://mail.example/#/sent"));
  });

  test("drops the fragment directive and keeps the fragment before it", () => {
    expect(normalizeAddress("https://example.com/page#:~:text=quokka")).toBe("https://example.com/page");
    expect(normalizeAddress("https://example.com/page#:~:text=a&text=b")).toBe(normalizeAddress("https://example.com/page"));
    expect(normalizeAddress("https://example.com/page#section:~:text=quokka")).toBe("https://example.com/page#section");
    expect(normalizeAddress("https://example.com/page?q=:~:#/inbox:~:text=x")).toBe("https://example.com/page?q=:~:#/inbox");
    expect(normalizeAddress("https://example.com/page#a%20b:~:text=x")).toBe("https://example.com/page#a%20b");
    expect(normalizeAddress("https://example.com/page#:~")).toBe("https://example.com/page#:~");
  });

  test("percent-encodes an unpaired surrogate as U+FFFD, so the result is well-formed", () => {
    expect(normalizeAddress("https://example.com/a\uD83D?q=\uDC00#\uD83D")).toBe("https://example.com/a%EF%BF%BD?q=%EF%BF%BD#%EF%BF%BD");
  });
});
