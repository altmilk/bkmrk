import { expect, test } from "vitest";
import type { TabsSaved } from "./source.ts";
import { tabsText } from "./tabs.ts";

const reading: TabsSaved = { saved: 3, existing: 1, repeated: 0, unsaveable: 0, read: () => Promise.resolve(undefined) };

test("a tab save's toast says it reads the pages, then what the read gave, or nothing of the read when its counts never came", () => {
  expect(tabsText(reading)).toBe("Saved 3 tabs. 1 already saved. Reading page text…");
  expect(tabsText(reading, { read: 2, unread: 1 })).toBe("Saved 3 tabs. 1 already saved. Text from 2 · 1 not read.");
  expect(tabsText(reading, null)).toBe("Saved 3 tabs. 1 already saved.");
});
