import type { GroupAction, Id, LogEntry, Stamp } from "@bkmrk/core";
import type { IndexedDbStore, PruneOptions } from "@bkmrk/storage";
import type { RuleRunView, SuggestNote } from "./protocol.ts";

/** Automatic runs in a row that fail before the rule is paused. */
export const PAUSE_AFTER = 3;

/** How many times an automatic run starts before an interruption counts as a failure. */
export const RUN_ATTEMPTS = 2;

/**
 * What one rule's automatic runs did on this device, kept in a `meta` row
 * that isn't synced or logged. `failures` lists the error kinds of the
 * failed runs in a row, newest last. `due` and `every` are set only while
 * the rule runs on a schedule. `running` names a scheduled run that started,
 * so a run the background stopped in is found again. `removals` holds how
 * many bookmarks each scheduled run removed, and when.
 */
export interface RunRecord {
  rule: Id;
  last?: LastRun;
  failures: string[];
  paused?: string | undefined;
  edited?: true | undefined;
  due?: number | undefined;
  every?: number | undefined;
  running?: { group: Id; attempts: number; instance: string } | undefined;
  removals?: Removal[];
}

interface Removal {
  group: Id;
  time: number;
  count: number;
}

export interface LastRun {
  time: number;
  trigger: "save" | "schedule";
  outcome: "applied" | "failed" | "refused";
  group?: Id;
  action?: GroupAction;
  changed: number;
  failed: number;
  /** Bookmarks the run left as they were because their new address has another host name. */
  offSite?: number;
  suggestNote?: SuggestNote;
  message?: string;
}

const RUN_PREFIX = "ruleRun:";

export function runKey(rule: Id): string {
  return RUN_PREFIX + rule;
}

export async function readRun(store: IndexedDbStore, rule: Id): Promise<RunRecord> {
  const row = await store.db.meta.get(runKey(rule));
  return (row?.value as RunRecord | undefined) ?? { rule, failures: [] };
}

export async function readRuns(store: IndexedDbStore): Promise<Map<Id, RunRecord>> {
  const rows = await store.db.meta.where("key").startsWith(RUN_PREFIX).toArray();
  return new Map(rows.map((row) => [(row.value as RunRecord).rule, row.value as RunRecord]));
}

/** `change` returns the new record, the same record to leave it as it is, or `undefined` to delete it. */
export function updateRun(store: IndexedDbStore, rule: Id, change: (record: RunRecord) => RunRecord | undefined): Promise<RunRecord | undefined> {
  const { db } = store;
  return db.transaction("rw", db.meta, async () => {
    const row = await db.meta.get(runKey(rule));
    const current = (row?.value as RunRecord | undefined) ?? { rule, failures: [] };
    const next = change(current);
    if (next === current) return next;
    if (next === undefined) await db.meta.delete(runKey(rule));
    else await db.meta.put({ key: runKey(rule), value: next });
    return next;
  });
}

const REMOVALS_MS = 24 * 60 * 60 * 1000;

/** A removal dated later than `now`, as after the clock was set back, counts from `now`. */
function recentRemovals(record: RunRecord, now: number): Removal[] {
  return (record.removals ?? []).filter((removal) => now - removal.time < REMOVALS_MS).map((removal) => ({ ...removal, time: Math.min(removal.time, now) }));
}

export function removedLately(record: RunRecord, now: number): number {
  return recentRemovals(record, now).reduce((sum, removal) => sum + removal.count, 0);
}

export function countRemovals(record: RunRecord, group: Id, entries: readonly LogEntry[], now: number): RunRecord {
  const count = entries.filter((entry) => entry.op.kind === "bookmark" && entry.op.type === "delete").length;
  const others = recentRemovals(record, now).filter((removal) => removal.group !== group);
  return { ...record, removals: count === 0 ? others : [...others, { group, time: now, count }] };
}

export function finish(record: RunRecord, last: LastRun, failure?: string): RunRecord {
  const failures = failure === undefined ? [] : [...record.failures, failure].slice(-PAUSE_AFTER);
  const paused = record.paused ?? (failures.length >= PAUSE_AFTER ? pauseReason(failures) : undefined);
  return { ...record, last, failures, ...(paused !== undefined && { paused }) };
}

function pauseReason(failures: readonly string[]): string {
  return failures.every((kind) => kind === "timeout") ? `timed out ${failures.length} times` : `failed ${failures.length} times in a row`;
}

async function isUndone(store: IndexedDbStore, group: Id): Promise<boolean> {
  const tip = await store.db.groups.where("[root+last]").between([group, ""], [group, "￿"]).last();
  return tip !== undefined && tip.depth % 2 === 1;
}

export async function runView(store: IndexedDbStore, record: RunRecord | undefined): Promise<RuleRunView> {
  if (record === undefined) return {};
  const { last } = record;
  return {
    ...(last !== undefined && { last: { ...last, ...(last.group !== undefined && { undone: await isUndone(store, last.group) }) } }),
    ...(record.paused !== undefined && { paused: record.paused, ...(record.edited && { edited: true }) }),
    ...(record.due !== undefined && { next: record.due }),
  };
}

/**
 * Save rules waiting to run, in a `meta` row (`saveKey`) until each has run.
 * `bookmark` is one save's bookmark, or with `update` one that Update from page
 * changed; `update` is an id of its own, so its row never replaces the save's.
 * `batch` is a bulk save's log group. User writes later than `since` win over
 * the rules'.
 */
export type SaveRuns = {
  since: Stamp;
  rules: { rule: Id; group: Id; attempts: number }[];
  instance: string;
} & ({ bookmark: Id; update?: Id } | { batch: Id; bookmarks: Id[]; source?: BulkSource });

export type BulkSource = "tabs" | "posts";

/**
 * A save whose rules aren't queued yet. It is written before the save itself,
 * so `Triggers.wake` finds it if the background stops between the save and the
 * queue, and drops it when the save created nothing.
 */
export type PendingSave = { pending: true; instance: string } & ({ bookmark: Id } | { batch: Id; source: BulkSource });

export const SAVE_PREFIX = "ruleSave:";

export const BATCH_PREFIX = "ruleSaveBatch:";

export function saveKey(entry: SaveRuns | PendingSave): string {
  if (!("bookmark" in entry)) return BATCH_PREFIX + entry.batch;
  return !("update" in entry) || entry.update === undefined ? SAVE_PREFIX + entry.bookmark : `${SAVE_PREFIX}${entry.bookmark}:${entry.update}`;
}

export function saveIds(entry: SaveRuns): Id[] {
  return "bookmark" in entry ? [entry.bookmark] : entry.bookmarks;
}

export async function readSaves(store: IndexedDbStore): Promise<(SaveRuns | PendingSave)[]> {
  const rows = await Promise.all([SAVE_PREFIX, BATCH_PREFIX].map((prefix) => store.db.meta.where("key").startsWith(prefix).toArray()));
  return rows.flat().map((row) => row.value as SaveRuns | PendingSave);
}

/**
 * Prunes the history but keeps the groups of automatic runs that `meta` rows
 * name, because `Triggers.wake` uses the group to tell whether an interrupted
 * run's write landed.
 */
export async function pruneHistory(store: IndexedDbStore, options: PruneOptions = {}): Promise<{ groups: number; entries: number }> {
  const [saves, runs] = await Promise.all([readSaves(store), readRuns(store)]);
  const keep = [...saves.flatMap((entry) => ("pending" in entry ? [] : entry.rules.map((item) => item.group))), ...[...runs.values()].flatMap((record) => record.running?.group ?? [])];
  return store.pruneLog({ ...options, keep: [...(options.keep ?? []), ...keep] });
}
