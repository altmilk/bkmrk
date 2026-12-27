import { expect, test } from "vitest";
import { Selection } from "./selection.svelte.ts";
import type { SelectionSummary } from "./source.ts";

const summary = (starred: number) => ({ ids: ["a"], bookmarks: 1, starred, archived: 0 }) as unknown as SelectionSummary;

test("a write ends once the newest summary shows, when a newer read replaces its own", async () => {
  const waiting: ((found: SelectionSummary) => void)[] = [];
  const selection = new Selection({
    source: { summary: () => new Promise((resolve) => waiting.push(resolve)), bulk: async () => 1, report: (error) => { throw error; } },
    ids: () => ["a"],
    view: () => ({ type: "all" }),
    query: () => "",
    current: () => true,
    announce() {},
    progress() {},
    ondropped() {},
  });
  let ended = false;
  const run = selection.run({ type: "star" }, "", "").then(() => (ended = true));
  await expect.poll(() => waiting.length).toBe(1);
  void selection.read();
  waiting[0]?.(summary(0));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(ended).toBe(false);
  waiting[1]?.(summary(1));
  await run;
  expect(selection.allStarred).toBe(true);
});
