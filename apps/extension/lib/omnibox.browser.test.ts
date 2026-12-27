import { expect, test } from "vitest";
import { escapeXml, managerSearch, preparingText, searchText, suggestionText } from "./omnibox.ts";

test("escapeXml escapes the five characters XML reserves", () => {
  expect(escapeXml(`a & b < c > d " e ' f`)).toBe("a &amp; b &lt; c &gt; d &quot; e &apos; f");
});

test("Chrome's description marks the matched words, escapes the rest, and names the site; the description parses as XML", () => {
  const page = { address: "https://www.example.com/q?a=1&b=2", title: `Bread & "butter" <recipes> it's` };
  const description = suggestionText(page, "bread recip", true);
  expect(description).toBe("<match>Bread</match> &amp; &quot;butter&quot; &lt;<match>recipes</match>&gt; it&apos;s <dim>–</dim> <url>example.com</url>");
  const parsed = new DOMParser().parseFromString(`<root>${description}</root>`, "application/xml");
  expect(parsed.querySelector("parsererror")).toBeNull();
  expect(parsed.documentElement.textContent).toBe(`Bread & "butter" <recipes> it's – example.com`);
});

test("Firefox's description is plain text with the site", () => {
  expect(suggestionText({ address: "https://example.com/", title: "Bread & <butter>" }, "bread", false)).toBe("Bread & <butter> – example.com");
});

test("a bookmark without a title shows its address, and control characters become spaces", () => {
  expect(suggestionText({ address: "https://example.com/a", title: "" }, "a", false)).toBe("https://example.com/a – example.com");
  const description = suggestionText({ address: "https://example.com/", title: "one\ntwo\u0000three" }, "two", true);
  expect(description).toBe("one <match>two</match> three <dim>–</dim> <url>example.com</url>");
});

test("characters XML 1.0 forbids leave the title and the typed text, so every description parses", () => {
  const description = suggestionText({ address: "https://example.com/", title: "a\uffffb\ufffec\ud800d \u{1f35e} bread" }, "bread", true);
  expect(description).toBe("a b c\ufffdd \u{1f35e} <match>bread</match> <dim>–</dim> <url>example.com</url>");
  const typed = searchText("x\uffff\udc00", true);
  for (const text of [description, typed]) expect(new DOMParser().parseFromString(`<root>${text}</root>`, "application/xml").querySelector("parsererror")).toBeNull();
});

test("the default suggestion names the typed text, escaped for Chrome", () => {
  expect(searchText(`tag:"to read" <b>`, true)).toBe("Search bookmarks for <match>tag:&quot;to read&quot; &lt;b&gt;</match>");
  expect(searchText(`tag:"to read"`, false)).toBe("Search bookmarks");
});

test("the default suggestion while the index can't answer says Enter searches in bkmrk", () => {
  expect(preparingText("bread & <butter>", true)).toBe("Search is getting ready. Press Enter to search bkmrk for <match>bread &amp; &lt;butter&gt;</match>");
  expect(preparingText("bread", false)).toBe("Search is getting ready. Press Enter to search bkmrk.");
});

test("the manager's search address holds the text as typed", () => {
  const address = managerSearch(` tag:"to read" & more `);
  expect(new URLSearchParams(address.slice(address.indexOf("?"))).get("q")).toBe(`tag:"to read" & more`);
  expect(address.startsWith("/manager.html?q=")).toBe(true);
});
