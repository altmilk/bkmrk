import { describe, expect, test } from "vitest";
import { buildMarkdown } from "./markdown-copy.ts";
import { copiedText, countText, downloadedText, markdownParts, type MarkdownEntry, type MarkdownOptions } from "./markdown.ts";

const NOW = new Date(2026, 10, 28, 12).getTime();

function entry(i: number, fields: Partial<MarkdownEntry> = {}): MarkdownEntry {
  return { id: `id-${i}`, address: `https://example.com/${i}`, title: `Page ${i}`, notes: i % 3 === 0 ? `Note ${i}` : "", tags: ["t"], collections: [], createdAt: NOW, text: i % 2 === 0 ? "Shared text." : `Text ${i}.`, ...fields };
}

const POST = { type: "post", site: "x", author: { name: "Ada", handle: "ada" }, text: "Hello", permalink: "https://x.com/ada/status/1" } as const;
const OPTIONS: MarkdownOptions = { text: "full", notes: true, tags: true, collections: false, saved: true, details: true, counts: false, layout: "sections" };

describe("buildMarkdown", () => {
  test.each(["sections", "links", "posts"] as const)("builds the parts markdownParts writes, in the %s layout, with each entry's end", async (layout) => {
    const entries = Array.from({ length: 3_000 }, (_, i) => entry(i, i % 5 === 0 ? { details: POST } : {}));
    const options = { ...OPTIONS, layout };
    const context = { list: { kind: "tag", name: "t" } as const, now: NOW };
    const built = await buildMarkdown(entries, options, context, new AbortController().signal);
    expect(built.parts).toEqual(markdownParts(entries, options, context));
    expect(built.ends).toHaveLength(entries.length);
    expect(built.ends.at(-1)).toBe(built.parts.length - 1);
    const head = (count: number) => markdownParts(entries.slice(0, count), options, context).slice(1, -1).join("");
    for (const count of [1, 2, 20, 2_999]) expect(built.parts.slice(1, built.ends[count - 1]).join("")).toBe(head(count));
  });

  test("stops with the signal's reason once it aborts", async () => {
    const controller = new AbortController();
    const entries = Array.from({ length: 20_000 }, (_, i) => entry(i, { text: "Words. ".repeat(200) }));
    const building = buildMarkdown(entries, OPTIONS, { now: NOW }, controller.signal);
    controller.abort(new Error("closed"));
    await expect(building).rejects.toThrow("closed");
  });
});

test("the toast names one bookmark by its title, several by count, posts as posts, and a download by its file", () => {
  expect(copiedText([entry(1)], 1_000)).toBe("Copied “Page 1” · about 250 tokens");
  expect(copiedText([entry(1, { title: "  Two\nlines  " })], 3)).toBe("Copied “Two lines” · about 1 token");
  expect(copiedText([entry(1, { title: "", details: POST })], 10)).toBe("Copied “@ada: Hello” · about 3 tokens");
  expect(copiedText([entry(1, { title: "x".repeat(80) })], 4)).toBe(`Copied “${"x".repeat(59)}…” · about 1 token`);
  expect(copiedText([entry(1), entry(2)], 7_600)).toBe("Copied 2 bookmarks · about 1,900 tokens");
  expect(copiedText([entry(1, { details: POST }), entry(2, { details: POST })], 8)).toBe("Copied 2 posts · about 2 tokens");
  expect(countText([entry(1, { details: POST })])).toBe("1 post");
  expect(countText([entry(1, { details: POST }), entry(2)])).toBe("2 bookmarks");
  expect(countText([])).toBe("0 bookmarks");
  expect(downloadedText("bkmrk-2026-11-28.md")).toBe("Downloaded bkmrk-2026-11-28.md");
});
