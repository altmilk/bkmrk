import { expect, test } from "vitest";
import { isCountLine } from "./text.ts";

test.each(["56 comments · 7 reposts", "12", "1.2K likes", "5 K views", "Replies 3", "3 replies 4 likes", "1,204 | 18 | 3", "· 12 votes ·", "likes 4 7 views"])("%j is a line of counts", (line) => {
  expect(isCountLine(line)).toBe(true);
});

test.each(["", " · ", "likes", "12likes", "7 dogs", "like 5 people", "12 comments on this", "liked 4", "3 likes views"])("%j is not a line of counts", (line) => {
  expect(isCountLine(line)).toBe(false);
});

test("reads a long line of digits or counts that ends in another word once", () => {
  // A pattern that backtracks over these lines never finishes.
  for (const line of ["1".repeat(100_000), "1 ".repeat(50_000), "1 likes ".repeat(20_000)]) expect(isCountLine(`${line}x`)).toBe(false);
});
