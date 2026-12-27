import { expect, test } from "vitest";
import { fuzzyScore } from "./fuzzy.ts";

test("a query matches its characters in order, ignoring case and spaces", () => {
  expect(fuzzyScore("arch", "Archive or unarchive")).toBeDefined();
  expect(fuzzyScore("gtc", "Go to collection…")).toBeDefined();
  expect(fuzzyScore("ARCH", "archive")).toBeDefined();
  expect(fuzzyScore("go to", "Go to tag…")).toBeDefined();
  expect(fuzzyScore("hcra", "Archive")).toBeUndefined();
  expect(fuzzyScore("x", "Archive")).toBeUndefined();
});
