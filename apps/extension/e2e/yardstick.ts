import type { Page, Worker } from "@playwright/test";

/** How long the yardstick's loop takes on an unloaded machine, in milliseconds: the scale of the limits tests state in milliseconds. */
export const YARDSTICK_MS = 40;

/** The most a bound stated in milliseconds stretches: past it, a slow machine and slow code look alike, so the test fails rather than judge. */
export const MAX_SLOWDOWN = 4;

/**
 * How many times slower than unloaded the slowest thread of `targets` runs at
 * this moment, at least 1. It takes the fastest of five runs on each thread,
 * since a single run can catch a pause.
 */
export async function slowdown(...targets: (Page | Worker)[]): Promise<number> {
  const loop = () => {
    const times: number[] = [];
    for (let run = 0; run < 5; run++) {
      const started = performance.now();
      let sum = 0;
      for (let i = 0; i < 10_000_000; i++) sum = (sum + i) | 0;
      times.push(performance.now() - started + (sum === 1 ? 1 : 0));
    }
    return Math.min(...times);
  };
  let took = 0;
  for (const target of targets) took = Math.max(took, await (target as Page).evaluate(loop));
  return Math.max(1, took / YARDSTICK_MS);
}

/**
 * The factor to multiply an unloaded bound by. Pass slowdowns measured just
 * before and just after the work: the smallest counts, so a pause during one
 * measurement stretches no bound. Throws past `MAX_SLOWDOWN`.
 */
export function scaleBy(...slowdowns: number[]): number {
  const scale = Math.min(...slowdowns);
  if (scale > MAX_SLOWDOWN) throw new Error(`The machine runs ${scale.toFixed(1)} times slower than unloaded, past ${MAX_SLOWDOWN}: too loaded to judge a bound in milliseconds`);
  return scale;
}
