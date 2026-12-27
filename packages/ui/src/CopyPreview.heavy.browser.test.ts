// A document longer than a string can hold takes over 1 GB in the browser, so this file runs in a browser page of its
// own (`*.heavy.browser.test.ts`).
import { flushSync, mount, unmount } from "svelte";
import { afterEach, expect, test, vi } from "vitest";
import CopyPreview from "./CopyPreview.svelte";
import { CLIPBOARD_LIMIT, markdownDocument, type MarkdownEntry, type MarkdownOptions } from "./markdown.ts";
import type { BookmarkRow, MarkdownSource } from "./source.ts";

const FULL: MarkdownOptions = { text: "full", notes: true, tags: true, collections: false, saved: false, details: true, counts: false, layout: "sections" };

// A string holds at most 2 ** 29 - 24 characters in V8.
const STRING_LIMIT = 2 ** 29 - 24;

let component: ReturnType<typeof mount> | undefined;

afterEach(() => {
  if (component !== undefined) void unmount(component);
  component = undefined;
  vi.restoreAllMocks();
});

function row(i: number): BookmarkRow {
  const key = String(i).padStart(5, "0");
  return {
    id: `id-${key}`,
    address: `https://example.com/${key}`,
    title: `Page ${key}`,
    notes: "",
    tags: ["big"],
    collections: [],
    archived: false,
    starred: false,
    createdAt: 0,
    versions: { title: "", address: "", notes: "" },
  };
}

async function until(check: () => boolean, timeout = 60_000): Promise<void> {
  const end = performance.now() + timeout;
  while (!check()) {
    if (performance.now() > end) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function preview(rows: BookmarkRow[], text: (row: BookmarkRow) => string, options: MarkdownOptions) {
  const source: MarkdownSource = {
    list: () => Promise.reject(new Error("the preview gets the ids")),
    read: (ids) => Promise.resolve({ pages: ids.map((id) => ({ bookmark: rows.find((row) => row.id === id) as BookmarkRow, text: text(rows.find((row) => row.id === id) as BookmarkRow) })), read: ids.length }),
  };
  const done: string[] = [];
  let closed = 0;
  component = mount(CopyPreview, {
    target: document.body,
    props: {
      source,
      ask: { ids: rows.map((bookmark) => bookmark.id), scope: { kind: "ticked" } },
      options,
      paths: () => undefined,
      onoptions: () => {},
      ondone: (line: string) => done.push(line),
      report: (error: unknown) => {
        throw error;
      },
      onclose: () => closed++,
    },
  });
  const panel = document.querySelector(".copy") as HTMLElement;
  const button = (name: string) => [...panel.querySelectorAll("button")].find((found) => found.textContent?.trim().startsWith(name)) as HTMLButtonElement;
  return { panel, done, closed: () => closed, count: () => panel.querySelector(".count")?.textContent ?? "", shown: () => panel.querySelector("pre")?.textContent ?? "", more: () => panel.querySelector(".more")?.textContent ?? "", button };
}

test("a document longer than a string can hold shows its size, a capped preview, refuses Copy, and downloads whole", async () => {
  const text = "Words of saved page text. ".repeat(480) + "End.";
  const count = 50_000;
  const rows = Array.from({ length: count }, (_, i) => row(i));
  // Every section has the same length, in characters and in UTF-8 bytes. "1 bookmark" is one character shorter than
  // "0 bookmarks", and "50,000" five longer than "0".
  const one: MarkdownEntry = { ...row(0), collections: [], text };
  const [empty, single] = [markdownDocument([], FULL, { now: Date.now() }), markdownDocument([one], FULL, { now: Date.now() })];
  const bytes = (markdown: string) => new TextEncoder().encode(markdown).length;
  const expected = empty.length + 5 + count * (single.length - empty.length + 1);
  const expectedBytes = bytes(empty) + 5 + count * (bytes(single) - bytes(empty) + 1);
  expect(expected).toBeGreaterThan(600_000_000);
  expect(expected).toBeGreaterThan(STRING_LIMIT);

  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const created = vi.spyOn(URL, "createObjectURL");
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const shown = preview(rows, () => text, FULL);
  await until(() => /^50,000 bookmarks · /.test(shown.count()));
  const number = new Intl.NumberFormat("en-US");
  expect(shown.count()).toBe(`50,000 bookmarks · ${number.format(expected)} characters · about ${number.format(Math.ceil(expected / 4))} tokens`);
  expect(expected).toBeGreaterThan(CLIPBOARD_LIMIT);
  expect(shown.shown()).toBe(markdownDocument(rows.slice(0, 20).map((bookmark) => ({ ...bookmark, collections: [], text })), FULL, { now: Date.now() }).replace(/^# 20 /, "# 50,000 ").slice(0, 50_000));
  expect(shown.more()).toBe(`and ${number.format(expected - 50_000)} more characters`);

  expect(shown.panel.querySelector("[role=alert]")?.textContent).toBe("Too large for the clipboard. Download it instead.");
  expect(shown.button("Copy").disabled).toBe(true);
  shown.panel.querySelector("pre")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  flushSync();
  expect(writeText).not.toHaveBeenCalled();

  shown.button("Download").click();
  flushSync();
  const blob = created.mock.calls[0]?.[0] as Blob;
  expect(blob.size).toBe(expectedBytes);
  expect(blob.type).toBe("text/markdown;charset=utf-8");
  expect(await blob.slice(0, 30).text()).toBe("# 50,000 bookmarks from bkmrk ");
  expect(await blob.slice(blob.size - 40).text()).toBe(`${text.slice(-35)}\n\`\`\`\n`);
  expect(shown.done).toEqual([expect.stringMatching(/^Downloaded bkmrk-\d{4}-\d{2}-\d{2}\.md$/)]);
  expect(shown.closed()).toBe(1);
  // The download keeps its object address for a minute; revoking it now frees the 600 MB file before the next test.
  URL.revokeObjectURL(created.mock.results[0]?.value as string);
  created.mockClear();
}, 180_000);

test("past 200 bookmarks the preview shows the first 20 as Copy writes them, and markup in titles shows as text", async () => {
  const rows = Array.from({ length: 250 }, (_, i) => ({ ...row(i), title: i === 0 ? '<img src=x onerror="window.injected=1">Page' : `Page ${i}` }));
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const shown = preview(rows, () => "", { ...FULL, text: "none" });
  await until(() => /^250 bookmarks · /.test(shown.count()));
  expect(shown.more()).toBe("and 230 more");
  expect(shown.panel.querySelector("pre img")).toBeNull();
  expect(shown.shown()).toContain("## \\<img src=x onerror=\"window.injected=1\"\\>Page");
  expect(shown.shown().match(/^## /gm)).toHaveLength(20);
  shown.panel.querySelector("pre")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  const copied = writeText.mock.calls[0]?.[0] as string;
  expect(copied.startsWith(shown.shown())).toBe(true);
  expect(copied.match(/^## /gm)).toHaveLength(250);
  expect(copied.length).toBe(Number(/· ([\d,]+) characters/.exec(shown.count())?.[1]?.replace(/,/g, "")));
  await until(() => shown.done.length > 0);
  expect(shown.done).toEqual([`Copied 250 bookmarks · about ${new Intl.NumberFormat("en-US").format(Math.ceil(copied.length / 4))} tokens`]);
});
