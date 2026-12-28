import { afterEach, expect, test, vi } from "vitest";
import { RuleJobs } from "./rule-jobs.ts";

afterEach(() => void vi.useRealTimers());

test("the background is kept running while any rule run is in progress, and not after the last ends or for a job that can't start", () => {
  vi.useFakeTimers();
  let calls = 0;
  const jobs = new RuleJobs(() => void calls++);
  const during = (ms: number) => {
    const before = calls;
    vi.advanceTimersByTime(ms);
    return calls - before;
  };
  const first = jobs.start("a");
  const second = jobs.start(undefined);
  expect(() => jobs.start("a")).toThrow();
  jobs.end("a", first);
  jobs.end("a", first);
  // Each stretch as long as the browsers' idle limit has a call in it.
  for (let i = 0; i < 4; i++) expect(during(30_000)).toBeGreaterThan(0);
  jobs.end(undefined, second);
  expect(during(120_000)).toBe(0);
  jobs.end(undefined, jobs.start(undefined));
  expect(during(120_000)).toBe(0);
});
