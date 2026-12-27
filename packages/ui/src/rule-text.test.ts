import { expect, test } from "vitest";
import { changePhrases, errorText, skipText } from "./rule-text.ts";
import type { BookmarkRow } from "./source.ts";

const row: BookmarkRow = { id: "b", address: "https://example.com/a?utm_source=x", title: "Old title", notes: "", tags: [], collections: [], archived: false, starred: false, createdAt: 0, versions: { title: "", address: "", notes: "" } };

test("names each change with the value it replaces", () => {
  expect(
    changePhrases(
      {
        title: "New title",
        address: "https://example.com/a",
        notes: "Read later",
        addTags: ["code", "long read"],
        removeTags: ["old"],
        addCollections: [["Reading", "Later"], ["Work"]],
        removeCollections: [["Inbox"]],
        archived: true,
      },
      row,
    ),
  ).toEqual([
    "Title: “Old title” → “New title”",
    "Address: “https://example.com/a?utm_source=x” → “https://example.com/a”",
    "Notes: nothing → “Read later”",
    "Tagged “code”, “long read”",
    "Untagged “old”",
    "Added to Reading / Later, Work",
    "Removed from Inbox",
    "Archived",
  ]);
  expect(changePhrases({ title: "New" }, undefined)).toEqual(["Title set to “New”"]);
  expect(changePhrases({ remove: true }, row)).toEqual(["Removed"]);
  expect(changePhrases({ title: "x".repeat(200) }, row)[0]).toHaveLength("Title: “Old title” → “”".length + 80);
});

test("says why an apply would skip a bookmark", () => {
  expect(skipText("address-taken", { address: "https://example.com/" })).toBe("Skipped: another bookmark has https://example.com/");
  expect(skipText("removed", {})).toBe("Skipped: the bookmark was removed");
  expect(skipText("too-deep", { addCollections: [["Deep"]] })).toBe("Skipped: collections nest at most 32 deep");
});

test("puts an error's place in the source before its message", () => {
  expect(errorText({ kind: "runtime", message: "TypeError: not a function", line: 2, column: 12 })).toBe("Line 2, column 12: TypeError: not a function");
  expect(errorText({ kind: "invalid-result", message: "the result has an unknown field: tags" })).toBe("Invalid result: the result has an unknown field: tags");
  expect(errorText({ kind: "timeout", message: "The rule ran longer than 200 ms" })).toBe("The rule ran longer than 200 ms");
  expect(errorText({ kind: "permission", message: "fetch needs the network permission", line: 2 })).toBe("Line 2: fetch needs the network permission");
});
