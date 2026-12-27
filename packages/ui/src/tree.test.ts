import { describe, expect, test } from "vitest";
import { treeOrder, typedTag, within } from "./tree.ts";

const rows = [
  { id: "w", name: "Work", parent: null },
  { id: "r", name: "research", parent: "w" },
  { id: "p", name: "Projects", parent: "w" },
  { id: "b", name: "bkmrk", parent: "p" },
  { id: "c", name: "Cooking", parent: null },
  { id: "o", name: "Orphan", parent: "missing" },
  { id: "n10", name: "Item 10", parent: null },
  { id: "n9", name: "Item 9", parent: null },
];

describe("treeOrder", () => {
  test("lists depth first with siblings by name, ignoring case and reading numbers, and puts orphans at the top level", () => {
    expect(treeOrder(rows).map(({ collection, depth, path, parent }) => [collection.id, depth, path.join("/"), parent])).toEqual([
      ["c", 0, "Cooking", false],
      ["n9", 0, "Item 9", false],
      ["n10", 0, "Item 10", false],
      ["o", 0, "Orphan", false],
      ["w", 0, "Work", true],
      ["p", 1, "Work/Projects", true],
      ["b", 2, "Work/Projects/bkmrk", false],
      ["r", 1, "Work/research", false],
    ]);
  });

  test("a chain of 5,000 collections orders without recursion and shows those past 32 deep beside their ancestor at that depth", () => {
    const chain = Array.from({ length: 5000 }, (_, i) => ({ id: `c${i}`, name: `Level ${i + 1}`, parent: i === 0 ? null : `c${i - 1}` }));
    const entries = treeOrder([...chain].reverse());
    expect(entries).toHaveLength(5000);
    expect(entries.map((entry) => entry.depth).slice(29, 34)).toEqual([29, 30, 31, 31, 31]);
    expect(entries.at(-1)?.path).toHaveLength(32);
    expect(entries.filter((entry) => entry.parent).map((entry) => entry.collection.id).at(-1)).toBe("c30");
    expect(within(chain, "c0").size).toBe(5000);
  });
});

describe("within", () => {
  test("returns the collection and everything inside it", () => {
    expect([...within(rows, "w")].sort()).toEqual(["b", "p", "r", "w"]);
    expect([...within(rows, "b")]).toEqual(["b"]);
  });
});

test("typedTag gives a typed tag the form the background stores", () => {
  // Lowercasing J with a caron leaves the letter and its mark apart; one character holds both.
  expect(typedTag("  J\u030c  Mark ")).toBe("\u01f0 mark");
});
