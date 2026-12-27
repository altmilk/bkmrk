import { DEFAULT_LIMITS, MAX_LIMITS, type RuleLimits, type RunResult } from "./contract.ts";

/** How many runs in a row may end as timeouts before a session with a breaker stops: a rule that hangs on every bookmark won't stop hanging. */
export const TIMEOUT_STREAK = 3;

export interface SessionRun {
  results: RunResult[];
  stopped?: "timeouts";
}

export function resolveLimits(limits: Partial<RuleLimits> = {}): RuleLimits {
  const resolved = { ...DEFAULT_LIMITS };
  for (const [key, value] of Object.entries(limits) as [keyof RuleLimits, number | undefined][]) {
    if (value === undefined) continue;
    if (!Object.hasOwn(DEFAULT_LIMITS, key)) throw new TypeError(`unknown rule limit: ${key}`);
    if (!Number.isSafeInteger(value) || value < 1 || value > MAX_LIMITS[key]) throw new RangeError(`rule limit ${key} must be a whole number from 1 to ${MAX_LIMITS[key]}`);
    resolved[key] = value;
  }
  return resolved;
}
