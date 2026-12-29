import { describe, expect, test } from "vitest";
import { BkmrkJsonReader, OutOfOrder, readBkmrkJson, type BkmrkJsonPart } from "./export-json.ts";
import { IMPORT_LIMITS, ImportError, type ParsedImport } from "./import-model.ts";

function streamed(text: string, size: number): ParsedImport {
  const reader = new BkmrkJsonReader();
  const parts: BkmrkJsonPart[] = [];
  for (let i = 0; i < text.length; i += size) parts.push(...reader.push(text.slice(i, i + size)));
  parts.push(...reader.end());
  const parsed: ParsedImport = { format: "bkmrk-json", source: "bkmrk", items: [], folders: [], flattened: 0, rules: [], searches: [], unreadable: 0 };
  for (const part of parts) {
    if (part.type === "folders") parsed.folders.push(...part.folders);
    else if (part.type === "item") parsed.items.push(part.item);
    else if (part.type === "searches") parsed.searches.push(...part.searches);
    else parsed.rules.push(...part.rules);
  }
  return { ...parsed, ...reader.counts };
}

const deep = Array.from({ length: 40 }, (_, i) => ({ id: `d${i}`, name: `Level ${i}`, parent: i === 0 ? null : `d${i - 1}` }));

const library = {
  format: "bkmrk",
  version: 2,
  exportedAt: "2026-11-27T00:00:00.000Z",
  pageText: true,
  collections: [{ id: "c1", name: "Work", parent: null }, { id: "c2", name: "Plans ] } \" {", parent: "c1" }, { id: "loop", name: "Loop", parent: "loop" }, "not an object", ...deep],
  bookmarks: [
    { address: " https://example.com/a ", title: "A \u{1f600} \\ \" ]", notes: "line\nbreak", tags: ["x", 3, "y"], collections: ["c2", "missing", "d39"], archived: true, savedAt: "2026-01-02T03:04:05.000Z", changedAt: "2026-01-02T03:04:05.000Z", text: "漢字かな {[ \u{1f680} ]} \\u0041" },
    { title: "no address" },
    7,
    { address: "https://example.com/b", savedAt: 1_700_000_000, text: "" },
    { address: "https://example.com/c", title: "", notes: "", tags: [], collections: [], archived: false, savedAt: null, extra: { nested: [1, [2, { three: "}" }]] } },
  ],
  searches: [
    { id: "s1", name: "Work news", query: "news", view: { type: "collection", id: "c1" } },
    { id: "s2", name: "Bad view", query: "x", view: { type: "saved", id: "s1" } },
    { name: 5 },
  ],
  rules: [
    { name: "On save", code: "export default () => ({})", trigger: { type: "save" }, enabled: true, permissions: ["network", "bogus"] },
    { name: "Hourly", code: "a", trigger: { type: "schedule", everyMinutes: 60, view: { type: "saved", id: "s1" } }, enabled: false, permissions: [] },
    { name: "Broken" },
  ],
};

describe("BkmrkJsonReader", () => {
  test("reads an export in pieces of any size, compact or indented, as readBkmrkJson reads it whole", () => {
    for (const text of [`\uFEFF${JSON.stringify(library)}`, JSON.stringify(library, null, 2), JSON.stringify(library).replaceAll(",", " ,\r\n\t")]) {
      const whole = readBkmrkJson(text);
      expect(whole.items).toHaveLength(3);
      expect(whole.flattened).toBeGreaterThan(0);
      expect(whole.unreadable).toBe(5);
      for (const size of [1, 2, 3, 7, 64, 1000, text.length]) expect(streamed(text, size), `pieces of ${size}`).toEqual(whole);
    }
  });

  test("returns the folders before the first bookmark and each bookmark as its element ends", () => {
    const reader = new BkmrkJsonReader();
    const text = JSON.stringify(library);
    const cut = text.indexOf('"https://example.com/b"');
    const first = reader.push(text.slice(0, cut));
    expect(first.map((part) => part.type)).toEqual(["folders", "item"]);
    expect(reader.push(text.slice(cut)).map((part) => part.type)).toEqual(["item", "item"]);
    expect(reader.end().map((part) => part.type)).toEqual(["searches", "rules"]);
  });

  test("throws OutOfOrder before any bookmark when the bookmarks come before the collections", () => {
    const { collections, ...rest } = library;
    const text = JSON.stringify({ ...rest, collections });
    const reader = new BkmrkJsonReader();
    expect(() => reader.push(text)).toThrow(OutOfOrder);
    expect(readBkmrkJson(text).items).toHaveLength(3);
  });

  test("refuses a document that isn't a whole export of a version it reads", () => {
    const text = JSON.stringify(library);
    expect(() => streamed(text.slice(0, -1), 100)).toThrow(new ImportError("The file isn't valid JSON."));
    expect(() => streamed(`${text} {}`, 100)).toThrow(new ImportError("The file isn't valid JSON."));
    expect(() => streamed(JSON.stringify({ ...library, version: 3 }), 100)).toThrow(new ImportError("The file comes from a newer version of bkmrk."));
    expect(() => streamed(JSON.stringify({ ...library, format: "other" }), 100)).toThrow(new ImportError("The file isn't a bkmrk export."));
    expect(() => streamed("[]", 100)).toThrow(new ImportError("The file isn't a bkmrk export."));
    expect(() => streamed(text.replace('"bookmarks":[', '"bookmarks":[,'), 100)).toThrow(new ImportError("The file isn't valid JSON."));
  });

  test("refuses an element longer than one bookmark may be, without holding more than it", () => {
    const text = JSON.stringify({ ...library, bookmarks: [{ address: "https://example.com/big", text: "x".repeat(IMPORT_LIMITS.itemLength) }] });
    expect(() => streamed(text, 1 << 16)).toThrow(new ImportError("A bookmark in the file is larger than 8 MB, the most bkmrk can import for one."));
  });
});
