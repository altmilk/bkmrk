import { expect, test } from "vitest";
import { dateSpans, historyDays, listGroups, rowDate } from "./dates.ts";

const local = (year: number, month: number, day: number) => new Date(year, month - 1, day).getTime();

test("this week starts on the locale's first day and the rest of the month comes before it", () => {
  // Saturday, November 28, 2026; weeks start on Sunday.
  const spans = dateSpans(local(2026, 11, 28) + 15 * 3_600_000, 7);
  expect(spans.at(-1)).toEqual({ start: local(2026, 11, 22), label: "This week" });
  expect(spans.at(-2)).toEqual({ start: local(2026, 11, 1), label: "Earlier in November" });
  expect(spans.at(-3)?.start).toBe(local(2026, 10, 1));
  expect(spans[0]?.start).toBe(0);
  expect(spans.map((span) => span.start)).toEqual(spans.map((span) => span.start).toSorted((a, b) => a - b));
});

test("a week that starts in the month before ends that month's span and leaves this month none", () => {
  // Wednesday, October 1, 2025; weeks start on Monday, September 29.
  const spans = dateSpans(local(2025, 10, 1), 1);
  expect(spans.at(-1)).toEqual({ start: local(2025, 9, 29), label: "This week" });
  expect(spans.at(-2)?.start).toBe(local(2025, 9, 1));
  expect(spans.some((span) => span.label.startsWith("Earlier in"))).toBe(false);
});

test("a week that starts on the first of the month leaves no earlier span in it", () => {
  const spans = dateSpans(local(2025, 12, 3), 1);
  expect(spans.at(-1)).toEqual({ start: local(2025, 12, 1), label: "This week" });
  expect(spans.at(-2)?.start).toBe(local(2025, 11, 1));
});

test("groups follow the list's order and skip empty spans", () => {
  const spans = [
    { start: 0, label: "A" },
    { start: 10, label: "B" },
    { start: 20, label: "C" },
  ];
  const counts: [number, number][] = [
    [0, 2],
    [20, 3],
  ];
  expect(listGroups(spans, counts, 5, true)).toEqual([
    { label: "C", first: 0, count: 3 },
    { label: "A", first: 3, count: 2 },
  ]);
  expect(listGroups(spans, counts, 5, false)).toEqual([
    { label: "A", first: 0, count: 2 },
    { label: "C", first: 2, count: 3 },
  ]);
  expect(listGroups(spans, counts, 6, true)).toBeUndefined();
});

test("a row's date leaves out the current year", () => {
  const now = local(2026, 11, 28);
  expect(rowDate(local(2026, 3, 4), now)).not.toMatch(/2026/);
  expect(rowDate(local(2024, 3, 4), now)).toMatch(/2024/);
  expect(rowDate(9e15, now)).toBe("");
});

test("History heads changes Today, Yesterday, Earlier this week, then by month", () => {
  // Friday, November 27, 2026, 3 PM; weeks start on Monday, November 23.
  const day = historyDays(local(2026, 11, 27) + 15 * 3_600_000, 1);
  expect(day(local(2026, 11, 27) + 3_600_000)).toEqual({ label: "Today", recent: true });
  expect(day(local(2026, 11, 28))).toEqual({ label: "Today", recent: true });
  expect(day(local(2026, 11, 26) + 23 * 3_600_000)).toEqual({ label: "Yesterday", recent: true });
  expect(day(local(2026, 11, 23))).toEqual({ label: "Earlier this week", recent: false });
  expect(day(local(2026, 11, 22) + 23 * 3_600_000).label).toBe("Earlier in November");
  expect(day(local(2026, 10, 31)).label).toMatch(/October 2026/);
  const monday = historyDays(local(2026, 11, 23) + 9 * 3_600_000, 1);
  expect(monday(local(2026, 11, 22) + 3_600_000)).toEqual({ label: "Yesterday", recent: true });
  expect(monday(local(2026, 11, 21)).label).toBe("Earlier in November");
});
