import { expect, test } from "vitest";
import { describe, describeGroup, undoText } from "./describe.ts";
import type { UndoResult } from "./source.ts";

test("names one bookmark by its title, cut to one line, and several by their number", () => {
  expect(describe({ type: "remove", count: 1, title: "Lentil soup" })).toBe("Removed “Lentil soup”.");
  expect(describe({ type: "remove", count: 12 })).toBe("Removed 12 bookmarks.");
  expect(describe({ type: "tag", count: 1, tag: "later", title: "" })).toBe("Added “later” to 1 bookmark.");
  expect(describe({ type: "edit", count: 1, title: "x".repeat(80) })).toBe(`Edited “${"x".repeat(59)}…”.`);
  expect(describe({ type: "captureText", count: 1, title: "Lentil soup" })).toBe("Saved the page text of “Lentil soup”.");
  expect(describe({ type: "removeText", count: 2 })).toBe("Removed the page text of 2 bookmarks.");
  expect(describe({ type: "createCollection", count: 5, name: "Work" })).toBe("Created 5 collections.");
  expect(describe({ type: "moveCollection", count: 1, name: "Inner", parent: null })).toBe("Moved Inner to the top level.");
  expect(describeGroup({ action: { type: "archive", count: 3 }, depth: 1 })).toBe("Undid: Archived 3 bookmarks.");
  expect(describeGroup({ action: { type: "archive", count: 3 }, depth: 2 })).toBe("Redid: Archived 3 bookmarks.");
});

test("says how much of an undo reverted and why the rest didn't", () => {
  const done = (undone: number, skipped: [string, number][], changes = 5) =>
    ({ status: "done", redo: false, action: { type: "tag", count: 5, tag: "later" }, group: undone > 0 ? "g" : null, changes, undone, skipped }) as UndoResult;
  expect(undoText(done(5, []), false)).toBe("Undid: Added “later” to 5 bookmarks.");
  expect(undoText(done(2, [["changed", 3]]), false)).toBe("Undid 2 of 5 changes; 3 were changed since.");
  expect(undoText(done(4, [["removed", 1]]), true)).toBe("Redid 4 of 5 changes; 1 was removed since.");
  expect(undoText(done(2, [["changed", 2], ["address", 1]]), false)).toBe("Undid 2 of 5 changes; 3 couldn't be undone.");
  expect(undoText(done(0, [["changed", 1]], 1), false)).toBe("Nothing undone; it was changed since.");
  expect(undoText(done(0, [["collection", 3]], 3), true)).toBe("Nothing redone; all 3 couldn't be redone.");
  expect(undoText(done(0, [["text", 1]], 1), false)).toBe("Nothing undone; undo doesn't restore page text.");
  expect(undoText(done(1, [["text", 1]], 2), true)).toBe("Redid 1 of 2 changes; undo doesn't restore page text.");
  expect(undoText({ status: "already" }, true)).toBe("Already redone.");
});
