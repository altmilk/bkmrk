import { DETAILS_TYPES, prepareDetails, RULE_PERMISSIONS, type BookmarkDetails, type RulePermission } from "@bkmrk/core";
import * as v from "valibot";
import { checkChanges } from "./changes.ts";
import {
  DEFAULT_LIMITS,
  LOG_LEVELS,
  MAX_LIMITS,
  RULE_ERROR_KINDS,
  type BookmarkView,
  type RuleError,
  type RuleFetchRequest,
  type RuleFetchResponse,
  type RuleLimits,
  type RunResult,
} from "./contract.ts";
import { TIMEOUT_STREAK, type SessionRun } from "./limits.ts";

// Schemas for values that cross from one JavaScript context to another as
// messages, such as between an extension and a sandboxed page. Each side
// checks what it receives.

const text = (max: number) => v.pipe(v.string(), v.maxLength(max));
const count = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(Number.MAX_SAFE_INTEGER));
const duration = v.pipe(v.number(), v.minValue(0), v.maxValue(Number.MAX_SAFE_INTEGER));

const MAX_TEXT = 64 * 1024 * 1024;

const viewSchema = v.strictObject({
  id: text(100),
  address: text(MAX_TEXT),
  origin: text(MAX_TEXT),
  protocol: text(100),
  host: text(MAX_TEXT),
  hostname: text(MAX_TEXT),
  port: text(10),
  pathname: text(MAX_TEXT),
  search: text(MAX_TEXT),
  hash: text(MAX_TEXT),
  params: v.array(v.tuple([text(MAX_TEXT), text(MAX_TEXT)])),
  title: text(MAX_TEXT),
  notes: text(MAX_TEXT),
  tags: v.array(text(1000)),
  collections: v.array(v.array(text(1000))),
  text: text(MAX_TEXT),
  archived: v.boolean(),
  starred: v.boolean(),
  savedAt: count,
  changedAt: count,
  type: v.nullable(v.picklist(DETAILS_TYPES)),
  kinds: v.pipe(v.array(text(100)), v.maxLength(20)),
  details: v.nullable(v.custom<BookmarkDetails>((value) => JSON.stringify(prepareDetails(value)) === JSON.stringify(value))),
  suggestedTags: v.pipe(v.array(v.strictObject({ tag: text(100), score: v.pipe(v.number(), v.minValue(0), v.maxValue(1)) })), v.maxLength(20)),
  link: v.nullable(
    v.strictObject({
      status: v.picklist(["ok", "broken", "moved", "pending", "unknown", "redirects", "skipped"]),
      checkedAt: count,
      finalAddress: v.optional(text(MAX_TEXT)),
    }),
  ),
});

const limitsSchema = v.strictObject(
  Object.fromEntries(
    (Object.keys(DEFAULT_LIMITS) as (keyof RuleLimits)[]).map((key) => [key, v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_LIMITS[key])))]),
  ),
) as unknown as v.GenericSchema<Partial<RuleLimits>>;

const runRequestSchema = v.strictObject({
  source: text(MAX_LIMITS.sourceLength),
  views: v.array(viewSchema),
  permissions: v.array(v.picklist(RULE_PERMISSIONS)),
  limits: v.optional(limitsSchema),
});

export interface RunRequest {
  source: string;
  views: BookmarkView[];
  permissions: RulePermission[];
  limits?: Partial<RuleLimits>;
}

export function parseRunRequest(value: unknown): RunRequest | undefined {
  const parsed = v.safeParse(runRequestSchema, value);
  return parsed.success ? (parsed.output as RunRequest) : undefined;
}

const errorSchema = v.strictObject({
  kind: v.picklist(RULE_ERROR_KINDS),
  message: text(4000),
  line: v.optional(count),
  column: v.optional(count),
  stack: v.optional(text(16_000)),
});

const outputEntries = {
  logs: v.pipe(v.array(v.strictObject({ level: v.picklist(LOG_LEVELS), text: text(MAX_LIMITS.logLength) })), v.maxLength(MAX_LIMITS.logLines)),
  logsTruncated: v.boolean(),
  stats: v.strictObject({ cpuMs: duration, wallMs: duration, memoryBytes: count, fetches: count }),
};

const runResultSchema = v.variant("ok", [
  v.strictObject({ ok: v.literal(true), changes: v.unknown(), ...outputEntries }),
  v.strictObject({ ok: v.literal(false), error: errorSchema, ...outputEntries }),
]);

/** Checks results that arrived as a message, each within `limits` and with its changes checked again. `undefined` if any part fails. */
export function parseRunResults(value: unknown, expected: number, limits: RuleLimits): RunResult[] | undefined {
  const parsed = v.safeParse(v.pipe(v.array(runResultSchema), v.length(expected)), value);
  if (!parsed.success) return undefined;
  const results: RunResult[] = [];
  for (const result of parsed.output) {
    if (result.logs.length > limits.logLines || result.logs.reduce((sum, line) => sum + line.text.length, 0) > limits.logLength) return undefined;
    if (result.stats.fetches > limits.fetchCount) return undefined;
    if (!result.ok) {
      results.push(result as RunResult);
      continue;
    }
    if (typeof result.changes !== "object" || result.changes === null) return undefined;
    const checked = checkChanges(result.changes);
    if (!checked.ok || JSON.stringify(checked.changes).length > limits.resultLength) return undefined;
    results.push({ ...result, changes: checked.changes });
  }
  return results;
}

/** Like `parseRunResults`, but accepts fewer results when `stopped` says the breaker ended the session and the results show the timeouts that prove it. */
export function parseSessionRun(value: unknown, expected: number, streak: number, limits: RuleLimits): SessionRun | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { results, stopped, ...rest } = value as { results?: unknown; stopped?: unknown };
  if (Object.keys(rest).length > 0 || (stopped !== undefined && stopped !== "timeouts") || !Array.isArray(results)) return undefined;
  if (stopped === undefined ? results.length !== expected : results.length === 0 || results.length > expected) return undefined;
  const parsed = parseRunResults(results, results.length, limits);
  if (parsed === undefined) return undefined;
  if (stopped === undefined) return { results: parsed };
  let timeouts = streak;
  for (const result of parsed) timeouts = !result.ok && result.error.kind === "timeout" ? timeouts + 1 : 0;
  return timeouts >= TIMEOUT_STREAK ? { results: parsed, stopped } : undefined;
}

export function parseRuleError(value: unknown): RuleError | undefined {
  const parsed = v.safeParse(errorSchema, value);
  return parsed.success ? (parsed.output as RuleError) : undefined;
}

const fetchRequestSchema = v.strictObject({
  url: v.pipe(v.string(), v.maxLength(8192)),
  method: v.picklist(["GET", "HEAD"]),
  headers: v.pipe(v.array(v.tuple([v.pipe(v.string(), v.maxLength(100)), v.pipe(v.string(), v.maxLength(1000))])), v.maxLength(20)),
});

const fetchResponseSchema = v.strictObject({
  status: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(999)),
  statusText: v.pipe(v.string(), v.maxLength(200)),
  url: v.pipe(v.string(), v.maxLength(8192)),
  redirected: v.boolean(),
  headers: v.pipe(v.array(v.tuple([v.pipe(v.string(), v.maxLength(100)), v.pipe(v.string(), v.maxLength(8192))])), v.maxLength(200)),
  body: v.string(),
});

export function parseRuleFetchRequest(value: unknown): RuleFetchRequest | undefined {
  const parsed = v.safeParse(fetchRequestSchema, value);
  return parsed.success ? parsed.output : undefined;
}

export type RuleFetchReply = { ok: true; response: RuleFetchResponse } | { ok: false; error: string };

export function parseRuleFetchReply(value: unknown): RuleFetchReply | undefined {
  const parsed = v.safeParse(
    v.variant("ok", [v.strictObject({ ok: v.literal(true), response: fetchResponseSchema }), v.strictObject({ ok: v.literal(false), error: v.pipe(v.string(), v.maxLength(1000)) })]),
    value,
  );
  return parsed.success ? parsed.output : undefined;
}
