import { expect, test } from "vitest";
import { SCHEDULE_MINUTES } from "../../core/src/records.ts";
import { INTERVALS, lastText, pausedText } from "./trigger-text.ts";

test("the editor offers the intervals core takes from local input", () => {
  expect(INTERVALS.map((interval) => interval.minutes)).toEqual(SCHEDULE_MINUTES);
});

test("a paused rule names the run that paused it", () => {
  const last = { time: 0, trigger: "save", changed: 0, failed: 0 } as const;
  expect(pausedText({ paused: "failed 3 times in a row", last: { ...last, outcome: "failed", message: "The rule ran longer than 260 s, its time for the 200 tabs saved together" } })).toBe(
    "Paused after 3 failures: The rule ran longer than 260 s, its time for the 200 tabs saved together",
  );
  expect(pausedText({ paused: "failed 3 times in a row", last: { ...last, outcome: "refused", message: "It would remove 200 bookmarks; automatic runs remove at most 50" } })).toBe(
    "Paused after 3 failures: It would remove 200 bookmarks; automatic runs remove at most 50",
  );
  expect(pausedText({ paused: "failed 3 times in a row" })).toBe("Paused after 3 failures: failed 3 times in a row");
  expect(pausedText({})).toBeUndefined();
});

test("a rule with network access says it needs consent before it says it needs access, and one without says neither", () => {
  const rule = { trigger: { type: "manual" }, enabled: false, permissions: ["network"], run: {} } as const;
  const text = (permissions: readonly string[], sites: boolean, consent?: "given" | "missing" | "unavailable") => lastText({ ...rule, permissions }, 0, sites, true, 200, consent).text;
  expect(text(["network"], false, "missing")).toBe("Needs your consent to send data");
  expect(text(["network"], true, "unavailable")).toBe("Needs your consent to send data");
  expect(text(["network"], false, "given")).toBe("Needs access to all sites");
  expect(text(["network"], false)).toBe("Needs access to all sites");
  expect(text(["network"], true, "given")).toBe("Never run");
  expect(text([], false, "missing")).toBe("Never run");
});
