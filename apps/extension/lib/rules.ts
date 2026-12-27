import { isLive, linkView, type SuggestedTag, type Bookmark, type BookmarkDetails, type Change, type Id, type Kind, type MemberPatch, type LibraryView, type ListedView, type Rule, type RulePermission, type Stamp, type Stored } from "@bkmrk/core";
import { bookmarkView, planChanges, SUGGEST_RUN_LIMIT, TIMEOUT_STREAK, type BookmarkView, type Plan, type PlannedRun, type ProposedChanges, type RunResult, type Skip } from "@bkmrk/rules";
import { kindsWrittenAfter, type IndexedDbStore, type StoreReader } from "@bkmrk/storage";
import { APPLY_REPLY_ITEMS, type Request, type Result, type RuleOutcome, type RuleStop, type RuleTotals, type SuggestNote } from "./protocol.ts";
import { linksOn } from "./links.ts";
import { RULE_REMOVED } from "./rule-jobs.ts";
import { listedTest, permissionsKey, ruleDigest, scopeIds, type ListedCheck } from "./rule-records.ts";
import type { RuleRun, RuleRunner } from "./rule-runner.ts";

/** Bookmarks read and run per chunk, which keeps each message to the sandbox far below Chrome's 64 MiB limit. */
const CHUNK = 25;

/** Characters of title, notes, and page text per chunk; a chunk holds at least one view. */
const CHUNK_TEXT = 4 * 1024 * 1024;

export const DRY_RUN_REPLY_LENGTH = 8 * 1024 * 1024;

export const DRY_RUN_LOG_LENGTH = 1024 * 1024;

export const APPLY_CHANGE_LENGTH = 32 * 1024 * 1024;

/**
 * How many chunks run at once across all requests. A request waits for a slot
 * before each chunk, so a short one doesn't wait for a long one to finish.
 */
export const RUN_SLOTS = 3;

export function ruleBudgetMs(bookmarks: number): number {
  return Math.min(60_000 + bookmarks * 1000, 30 * 60_000);
}

/** `building`: the search index was building, so there are no suggestions. */
export type SuggestTags = (ids: readonly Id[], signal: AbortSignal) => Promise<{ suggested: ReadonlyMap<Id, readonly SuggestedTag[]>; building: boolean }>;



/** A rule that doesn't name `suggestedTags` gets `[]`, so its runs skip the cost of suggestions. */
export function readsSuggestions(source: string): boolean {
  return source.includes("suggestedTags");
}

export function suggestUpTo(suggest: SuggestTags | undefined, count: number, always = false): Pick<RunControl, "suggest" | "suggestOver"> {
  if (suggest === undefined) return {};
  return always || count <= SUGGEST_RUN_LIMIT ? { suggest } : { suggestOver: true };
}

/** `signal` aborts with a `RuleStop`. */
export interface RunControl {
  signal: AbortSignal;
  suggest?: SuggestTags;
  suggestOver?: true;
  /** Overrides `ruleBudgetMs`; for tests. */
  budgetMs?: number;
  /** What the budget's error message says it covers, such as "the 200 tabs saved together"; the bookmarks' count by default. */
  covers?: string;
}

type DryRunRequest = Extract<Request, { type: "ruleDryRun" }>;

/**
 * Runs `source` and returns what it proposes, writing nothing. `skipped` says
 * why a proposal wouldn't apply, treating the addresses in `message.claimed` as
 * taken. Stops running the rule once the reply reaches `DRY_RUN_REPLY_LENGTH`.
 */
export async function dryRun(
  store: IndexedDbStore,
  runner: RuleRunner,
  message: Pick<DryRunRequest, "source" | "ids" | "claimed">,
  permissions: RulePermission[],
  control: RunControl,
): Promise<Result<DryRunRequest>> {
  const { order, positions } = distinct(message.ids);
  const digest = await ruleDigest(message.source, permissions);
  const results: RuleOutcome[] = [];
  const claimed = new Claims(message.claimed ?? []);
  let length = 0;
  let logLength = 0;
  let logsTruncated = false;
  let suggestNote: SuggestNote | undefined;
  const page = (next: number | undefined, stopped?: RuleStop): Result<DryRunRequest> => ({
    results,
    ...(next !== undefined && { next }),
    claimed: claimed.digests(),
    logsTruncated,
    ...(stopped && { stopped }),
    ...(suggestNote !== undefined && { suggestNote }),
    permissions,
    digest,
  });
  const stopped = await runChunks(store, runner, { source: message.source, permissions }, order, control, async (ids, views, ran) => {
    const plan = await claimed.plan(store, planned(views, ran));
    for (const outcome of outcomes(ids, views, ran, plan)) {
      let fitted = outcome;
      if (fitted.status === "ran" && fitted.result.logs.length > 0) {
        const lines = fitted.result.logs.reduce((sum, line) => sum + line.text.length, 0);
        if (logLength + lines > DRY_RUN_LOG_LENGTH) fitted = withoutLogs(fitted);
        else logLength += lines;
      }
      let size = JSON.stringify(fitted).length;
      if (length + size > DRY_RUN_REPLY_LENGTH && fitted.status === "ran" && fitted.result.logs.length > 0) {
        fitted = withoutLogs(fitted);
        size = JSON.stringify(fitted).length;
      }
      if (length + size > DRY_RUN_REPLY_LENGTH && results.length > 0) return { next: positions.get(outcome.id) as number };
      if (fitted !== outcome) logsTruncated = true;
      length += size;
      results.push(fitted);
      await claimed.keep(outcome);
    }
    return undefined;
  }, (note) => (suggestNote ??= note));
  if (stopped === undefined) return page(undefined);
  if ("next" in stopped) return page(stopped.next);
  const rest = order[results.length];
  return page(rest === undefined ? undefined : positions.get(rest), stopped);
}

/** Thrown inside an apply's write to roll it back; `applyRule` answers with `result`. */
class Refused extends Error {
  constructor(readonly result: { status: "changed" } | ({ status: "stopped" } & RuleStop)) {
    super(result.status);
  }
}

/**
 * Runs a stored rule and applies its changes in one write and one new group,
 * so one undo reverts the whole run. The rule must match `tested.digest`, and
 * the log must hold no relevant change after `tested.token`. Both are checked
 * before the run and again in the transaction that writes, along with whether
 * the rule is still live. Writes nothing when a check fails, the changes exceed
 * `APPLY_CHANGE_LENGTH`, or the run stops early.
 */
export async function applyRule(
  store: IndexedDbStore,
  runner: RuleRunner,
  message: Extract<Request, { type: "ruleApply" }>,
  control: RunControl,
  matches: (view: Extract<ListedView, { type: "saved" }>) => Promise<Id[]> = () => Promise.reject(new Error("an apply to a saved search needs its matches")),
): Promise<{ result: Result<typeof message>; applied?: Stored }> {
  const rule = await store.get("rule", message.rule);
  if (rule === undefined || !isLive(rule)) return { result: { status: "stopped", ...RULE_REMOVED } };
  if ((await ruleDigest(rule.code, rule.permissions as RulePermission[])) !== message.tested.digest) return { result: { status: "changed" } };
  const token = message.tested.token === "" ? undefined : (message.tested.token as Stamp);
  const watched = message.view?.type === "saved" ? SAVED_SCOPE_KINDS : SCOPE_KINDS;
  const scope = await scopeOf(store, message, token, watched, matches);
  if (scope === undefined) return { result: { status: "changed" } };
  const { order } = distinct(scope);
  const runs: PlannedRun[] = [];
  const totals: RuleTotals = { missing: 0, ran: 0, failed: 0, changed: 0, skipped: 0, written: 0, moved: 0, offSite: 0 };
  const errors: { id: Id; error: Extract<RunResult, { ok: false }>["error"] }[] = [];
  const logs: { id: Id; level: RunResult["logs"][number]["level"]; text: string }[] = [];
  let length = 0;
  let tooLarge = false;
  // Suggested tags depend on the whole scope's size, as in the test before the apply.
  const { suggest, ...bounds } = control;
  const bounded: RunControl = { ...bounds, ...suggestUpTo(suggest, order.length) };
  const stopped = await runChunks(store, runner, { source: rule.code, permissions: rule.permissions as RulePermission[] }, order, bounded, async (ids, views, ran) => {
    totals.missing += ids.length - views.length;
    for (const [i, result] of ran.entries()) {
      const id = (views[i] as BookmarkView).id as Id;
      totals.ran++;
      for (const line of result.logs) if (logs.length < APPLY_REPLY_ITEMS) logs.push({ id, level: line.level, text: line.text });
      if (!result.ok) {
        totals.failed++;
        if (errors.length < APPLY_REPLY_ITEMS) errors.push({ id, error: result.error });
        continue;
      }
      if (Object.keys(result.changes).length === 0) continue;
      totals.changed++;
      length += JSON.stringify(result.changes).length;
      if (length > APPLY_CHANGE_LENGTH) {
        tooLarge = true;
        return { next: 0 };
      }
      runs.push({ bookmark: id, changes: result.changes });
    }
    return undefined;
  });
  if (tooLarge) return { result: { status: "too-large", limit: APPLY_CHANGE_LENGTH } };
  if (stopped !== undefined && !("next" in stopped)) return { result: { status: "stopped", ...stopped } };
  if (control.signal.aborted) return { result: { status: "stopped", ...(control.signal.reason as RuleStop) } };
  const group = store.newId();
  let skipped: Skip[] = [];
  let applied: Stored;
  try {
    applied = await store.applyPlanned(
      async (reader) => {
        if (writesAny(await reader.kindsWrittenAfter(token), watched)) throw new Refused({ status: "changed" });
        const now = await reader.get("rule", rule.id);
        if (now === undefined || !isLive(now)) throw new Refused({ status: "stopped", ...RULE_REMOVED });
        if (!sameRun(now, rule)) throw new Refused({ status: "changed" });
        const plan = await planChanges(reader, runs, () => store.newId());
        skipped = plan.skipped;
        totals.moved = plan.moved.length;
        return plan.changes;
      },
      { actor: { type: "rule", rule: rule.id }, group },
    );
  } catch (error) {
    if (error instanceof Refused) return { result: error.result };
    throw error;
  }
  totals.skipped = skipped.length;
  totals.written = writtenBookmarks(applied);
  return {
    result: {
      status: "applied",
      group,
      entries: applied.entries.length,
      totals,
      errors,
      skipped: skipped.slice(0, APPLY_REPLY_ITEMS),
      logs,
    },
    applied,
  };
}

/** Applies to one automatic run, and to a rule's scheduled runs over 24 hours. A run that would remove more writes nothing. */
export const AUTOMATIC_REMOVE_LIMIT = 50;

export type RunOutcome =
  | { status: "applied"; group: Id; applied?: Stored; totals: RuleTotals; errors: { id: Id; error: Extract<RunResult, { ok: false }>["error"] }[]; suggestNote?: SuggestNote }
  | { status: "too-large"; limit: number }
  | { status: "removes"; count: number; limit: number }
  | { status: "changed" }
  | ({ status: "stopped" } & RuleStop);

/**
 * Runs `rule` as stored and applies its changes in one write, all or nothing,
 * without a test to match. Writes nothing when the rule's code or permissions
 * changed during the run or `standing` no longer holds.
 *
 * Parts of a bookmark written after `since` (by default, the start of the run)
 * keep the newer value, except writes by the entries `ignore` names, and a
 * bookmark with such a write isn't removed. `userEdits` protects every part a
 * user edited after the bookmark's creation in the same way. A run that would
 * remove more than `removeLimit` bookmarks writes nothing. With `listed`,
 * bookmarks the check no longer lists keep their values; with `sameHost`, so
 * do those whose new address has another host name.
 */
export async function runRule(
  store: IndexedDbStore,
  runner: RuleRunner,
  rule: Rule,
  ids: readonly Id[],
  control: RunControl,
  options: { group: Id; standing?: (rule: Rule) => boolean; removeLimit?: number; since?: Stamp; ignore?: ReadonlySet<Stamp>; userEdits?: boolean; listed?: ListedCheck; sameHost?: boolean },
): Promise<RunOutcome> {
  const newer = newerThan(options.since ?? (await store.logPosition()), options.ignore ?? new Set());
  const { order } = distinct(ids);
  const runs: PlannedRun[] = [];
  const totals: RuleTotals = { missing: 0, ran: 0, failed: 0, changed: 0, skipped: 0, written: 0, moved: 0, offSite: 0 };
  const errors: { id: Id; error: Extract<RunResult, { ok: false }>["error"] }[] = [];
  let length = 0;
  let tooLarge = false;
  let suggestNote: SuggestNote | undefined;
  const stopped = await runChunks(store, runner, { source: rule.code, permissions: rule.permissions as RulePermission[] }, order, control, async (chunk, views, ran) => {
    totals.missing += chunk.length - views.length;
    for (const [i, result] of ran.entries()) {
      const id = (views[i] as BookmarkView).id as Id;
      totals.ran++;
      if (!result.ok) {
        totals.failed++;
        if (errors.length < APPLY_REPLY_ITEMS) errors.push({ id, error: result.error });
        continue;
      }
      if (Object.keys(result.changes).length === 0) continue;
      totals.changed++;
      length += JSON.stringify(result.changes).length;
      if (length > APPLY_CHANGE_LENGTH) {
        tooLarge = true;
        return { next: 0 };
      }
      runs.push({ bookmark: id, changes: result.changes });
    }
    return undefined;
  }, (note) => (suggestNote ??= note));
  const noted = suggestNote === undefined ? {} : { suggestNote };
  if (tooLarge) return { status: "too-large", limit: APPLY_CHANGE_LENGTH };
  if (stopped !== undefined && !("next" in stopped)) return { status: "stopped", ...stopped };
  if (control.signal.aborted) return { status: "stopped", ...(control.signal.reason as RuleStop) };
  const removes = runs.filter((run) => run.changes.remove === true).length;
  if (options.removeLimit !== undefined && removes > options.removeLimit) return { status: "removes", count: removes, limit: options.removeLimit };
  if (runs.length === 0) return { status: "applied", group: options.group, totals, errors, ...noted };
  let applied: Stored;
  try {
    applied = await store.applyPlanned(
      async (reader) => {
        const now = await reader.get("rule", rule.id);
        if (now === undefined || !isLive(now)) throw new Refused({ status: "stopped", ...RULE_REMOVED });
        if (!sameRun(now, rule) || (options.standing !== undefined && !options.standing(now))) throw new Refused({ status: "changed" });
        const listed = options.listed === undefined ? undefined : listedTest(options.listed, await reader.collections());
        const read = new Map<Id, Bookmark>();
        const listedRuns: PlannedRun[] = [];
        for (const run of runs) {
          const bookmark = await reader.get("bookmark", run.bookmark);
          if (listed !== undefined && (bookmark === undefined || !listed(bookmark))) continue;
          if (bookmark !== undefined) read.set(bookmark.id, bookmark);
          listedRuns.push(run);
        }
        const edited = options.userEdits === true ? await userEdited(reader, read.values()) : undefined;
        const guarded = edited === undefined || edited.size === 0 ? newer : (stamp: Stamp | undefined) => newer(stamp) || (stamp !== undefined && edited.has(stamp));
        const kept: PlannedRun[] = [];
        for (const run of listedRuns) {
          const bookmark = read.get(run.bookmark);
          const changes = bookmark === undefined ? run.changes : withoutNewer(run.changes, bookmark, guarded);
          if (Object.keys(changes).length > 0) kept.push({ bookmark: run.bookmark, changes });
        }
        const plan = await planChanges(reader, kept, () => store.newId(), new Set(), { sameHost: options.sameHost === true });
        totals.skipped = plan.skipped.length;
        totals.offSite = plan.skipped.filter((skip) => skip.reason === "other-site").length;
        totals.moved = plan.moved.length;
        return withoutNewerMembers(plan.changes, read, guarded);
      },
      { actor: { type: "rule", rule: rule.id }, group: options.group },
    );
  } catch (error) {
    if (error instanceof Refused) return error.result;
    throw error;
  }
  totals.written = writtenBookmarks(applied);
  return { status: "applied", group: options.group, ...(applied.entries.length > 0 && { applied }), totals, errors, ...noted };
}

type Newer = (stamp: Stamp | undefined) => boolean;

function newerThan(since: Stamp | undefined, ignore: ReadonlySet<Stamp>): Newer {
  return (stamp) => stamp !== undefined && (since === undefined || stamp > since) && !ignore.has(stamp);
}

/**
 * The stamps of the parts of `bookmarks` last written by a user after the
 * bookmark's creation. A stamp whose log entry is gone counts as a user's edit.
 */
async function userEdited(reader: StoreReader, bookmarks: Iterable<Bookmark>): Promise<Set<Stamp>> {
  const stamps = new Set<Stamp>();
  for (const bookmark of bookmarks) {
    const created = bookmark.stamps.createdAt;
    const parts = [...Object.entries(bookmark.stamps).filter(([field]) => field !== "text" && field !== "createdAt"), ...bookmark.memberStamps.tags, ...bookmark.memberStamps.collections];
    for (const [, stamp] of parts) if (stamp !== undefined && stamp !== created) stamps.add(stamp);
  }
  const list = [...stamps];
  const entries = await reader.entries(list);
  return new Set(list.filter((_, i) => entries[i] === undefined || entries[i]?.actor.type === "user"));
}

/**
 * Drops the fields that `newer` stamps from a rule's changes, and the removal
 * of a bookmark with any such part, page text aside. `withoutNewerMembers` does
 * the same for tags and collections once the plan has resolved them.
 */
function withoutNewer(changes: ProposedChanges, bookmark: Bookmark, newer: Newer): ProposedChanges {
  if (changes.remove === true) {
    const fields = Object.entries(bookmark.stamps).filter(([field]) => field !== "text" && field !== "createdAt");
    const members = [...bookmark.memberStamps.tags, ...bookmark.memberStamps.collections];
    return fields.some(([, stamp]) => newer(stamp)) || members.some(([, stamp]) => newer(stamp)) ? {} : changes;
  }
  return Object.fromEntries(
    Object.entries(changes).filter(([field]) => !(field === "title" || field === "notes" || field === "address" || field === "archived" || field === "starred") || !newer(bookmark.stamps[field])),
  ) as ProposedChanges;
}

function withoutNewerMembers(changes: Change[], bookmarks: ReadonlyMap<Id, Bookmark>, newer: Newer): Change[] {
  return changes.flatMap((change): Change[] => {
    if (change.kind !== "bookmark" || change.type !== "update") return [change];
    const bookmark = bookmarks.get(change.id);
    if (bookmark === undefined) return [change];
    const kept = (patch: MemberPatch<"bookmark"> | undefined): MemberPatch<"bookmark"> => {
      const unwritten = <T extends string>(field: "tags" | "collections", elements: readonly T[] = []) => {
        const stamps = new Map(bookmark.memberStamps[field]);
        return elements.filter((element) => !newer(stamps.get(element)));
      };
      const tags = unwritten("tags", patch?.tags);
      const collections = unwritten("collections", patch?.collections);
      return { ...(tags.length > 0 && { tags }), ...(collections.length > 0 && { collections }) };
    };
    const add = kept(change.add);
    const remove = kept(change.remove);
    if (Object.keys(change.set ?? {}).length + Object.keys(add).length + Object.keys(remove).length === 0) return [];
    return [{ ...change, add, remove }];
  });
}

function writtenBookmarks(stored: Stored): number {
  return stored.records.filter((item) => item.kind === "bookmark").length;
}

const SCOPE_KINDS: readonly Kind[] = ["bookmark", "collection"];

const SAVED_SCOPE_KINDS: readonly Kind[] = [...SCOPE_KINDS, "filter"];

function writesAny(kinds: Set<Kind>, watched: readonly Kind[]): boolean {
  return watched.some((kind) => kinds.has(kind));
}

function sameRun(now: Rule, then: Rule): boolean {
  return now.code === then.code && permissionsKey(now.permissions) === permissionsKey(then.permissions);
}

/**
 * The ids an apply runs on, or `undefined` when the log holds an entry of a
 * `watched` kind after `token`. A sidebar view's bookmarks are read with the
 * log in one transaction. A saved search's come from the search engine first,
 * and the log is read after them, so no write the engine missed goes unseen.
 */
async function scopeOf(
  store: IndexedDbStore,
  message: Extract<Request, { type: "ruleApply" }>,
  token: Stamp | undefined,
  watched: readonly Kind[],
  matches: (view: Extract<ListedView, { type: "saved" }>) => Promise<Id[]>,
): Promise<Id[] | undefined> {
  const { db } = store;
  const { view } = message;
  const saved = view?.type === "saved" ? await matches(view) : undefined;
  return db.transaction("r", [db.bookmarks, db.collections, db.log, db.logState], async (tx) => {
    if (writesAny(await kindsWrittenAfter(tx, token), watched)) return undefined;
    if (saved !== undefined) return saved;
    return view === undefined ? [...message.ids] : (await scopeIds(store, view as LibraryView)).ids;
  });
}

export async function createRule(store: IndexedDbStore, message: Extract<Request, { type: "ruleCreate" }>): Promise<{ result: Result<typeof message>; applied: Stored }> {
  const id = store.newId();
  const permissions: RulePermission[] = message.permissions;
  const applied = await store.apply(
    [{ kind: "rule", type: "create", id, set: { name: message.name, code: message.code, trigger: message.trigger ?? { type: "manual" }, enabled: false }, add: { permissions } }],
    { actor: { type: "user" } },
  );
  return { result: { id }, applied };
}

function distinct(ids: readonly Id[]): { order: Id[]; positions: Map<Id, number> } {
  const positions = new Map<Id, number>();
  ids.forEach((id, i) => {
    if (!positions.has(id)) positions.set(id, i);
  });
  return { order: [...positions.keys()], positions };
}

function* chunks(order: readonly Id[]): Generator<Id[]> {
  for (let start = 0; start < order.length; start += CHUNK) yield order.slice(start, start + CHUNK);
}

/** Returns the position to stop paging at, or `undefined` to go on. */
type Take = (ids: Id[], views: BookmarkView[], ran: RunResult[]) => Promise<{ next: number } | undefined>;

/**
 * Runs `rule` over `order` in chunks and passes each to `take`; on an early
 * stop, the last chunk ends with the last bookmark that ran. Returns
 * `undefined` when every chunk ran, what `take` returned to stop it, or why it
 * stopped. A stop closes the session at once, which ends its worker.
 */
async function runChunks(
  store: IndexedDbStore,
  runner: RuleRunner,
  rule: { source: string; permissions: RulePermission[] },
  order: readonly Id[],
  control: RunControl,
  take: Take,
  noted: (note: SuggestNote) => void = () => {},
): Promise<{ next: number } | RuleStop | undefined> {
  const refused = await runner.refusal(rule.permissions);
  if (refused !== undefined) return refused;
  const budgetMs = control.budgetMs ?? ruleBudgetMs(order.length);
  const budget = new AbortController();
  const timer = setTimeout(() => budget.abort({ reason: "budget", message: `The rule ran longer than ${Math.round(budgetMs / 1000)} s, its time for ${control.covers ?? `${order.length} bookmarks`}` } satisfies RuleStop), budgetMs);
  const stop = AbortSignal.any([control.signal, budget.signal]);
  const session = runner.open(rule);
  const close = () => session.close();
  stop.addEventListener("abort", close, { once: true });
  let streak = 0;
  const reads = readsSuggestions(rule.source);
  const suggest = reads ? control.suggest : undefined;
  if (reads && control.suggestOver === true) noted("limit");
  try {
    for (const chunk of chunks(order)) {
      const ran = await untilAborted(runChunk(store, session, chunk, streak, stop, suggest), stop);
      if (ran === undefined) return stop.reason as RuleStop;
      // A rule whose request was refused partway may have read it as a dead page, so the chunk doesn't count.
      const withdrawn = await runner.refusal(rule.permissions);
      if (withdrawn !== undefined) return withdrawn;
      const { views, results, stopped, note } = ran;
      if (note !== undefined) noted(note);
      const last = results.length < views.length ? (views[results.length - 1] as BookmarkView).id : undefined;
      const ids = last === undefined ? chunk : chunk.slice(0, chunk.indexOf(last as Id) + 1);
      const taken = await take(ids, views.slice(0, results.length), results);
      if (taken !== undefined) return taken;
      if (stop.aborted) return stop.reason as RuleStop;
      for (const result of results) streak = isTimeout(result) ? streak + 1 : 0;
      if (stopped) return { reason: "timeouts", message: `The rule timed out on ${TIMEOUT_STREAK} bookmarks in a row, so bkmrk stopped it` };
    }
    return undefined;
  } finally {
    clearTimeout(timer);
    stop.removeEventListener("abort", close);
    session.close();
  }
}

function isTimeout(result: RunResult): boolean {
  return !result.ok && result.error.kind === "timeout";
}

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  if (signal.aborted) {
    work.catch(() => {});
    return Promise.resolve(undefined);
  }
  return new Promise((resolve, reject) => {
    const aborted = () => resolve(undefined);
    signal.addEventListener("abort", aborted, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", aborted);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", aborted);
        if (signal.aborted) resolve(undefined);
        else reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

class Slots {
  #free: number;
  readonly #waiting: (() => void)[] = [];

  constructor(count: number) {
    this.#free = count;
  }

  async run<T>(body: () => Promise<T>, signal: AbortSignal): Promise<T> {
    signal.throwIfAborted();
    if (this.#free > 0) this.#free--;
    else {
      await new Promise<void>((resolve, reject) => {
        const turn = () => {
          signal.removeEventListener("abort", aborted);
          resolve();
        };
        const aborted = () => {
          this.#waiting.splice(this.#waiting.indexOf(turn), 1);
          reject(signal.reason as Error);
        };
        this.#waiting.push(turn);
        signal.addEventListener("abort", aborted, { once: true });
      });
    }
    try {
      return await body();
    } finally {
      const next = this.#waiting.shift();
      if (next === undefined) this.#free++;
      else next();
    }
  }
}

const slots = new Slots(RUN_SLOTS);

/**
 * Runs the session on the live bookmarks among `ids`, in parts of at most
 * `CHUNK_TEXT` characters, each in a slot. `streak` counts the timeouts in a
 * row before these; `stopped` says the streak reached `TIMEOUT_STREAK`.
 */
async function runChunk(
  store: IndexedDbStore,
  session: RuleRun,
  ids: readonly Id[],
  streak: number,
  signal: AbortSignal,
  suggest: SuggestTags | undefined,
): Promise<{ views: BookmarkView[]; results: RunResult[]; stopped: boolean; note?: SuggestNote }> {
  const { views, note } = await viewsOf(store, ids, suggest, signal);
  const noted = note === undefined ? {} : { note };
  const results: RunResult[] = [];
  let part: BookmarkView[] = [];
  let length = 0;
  const runPart = async (): Promise<boolean> => {
    const ran = await slots.run(() => session.run(part, { streak }), signal);
    results.push(...ran.results);
    for (const result of ran.results) streak = isTimeout(result) ? streak + 1 : 0;
    part = [];
    length = 0;
    return ran.stopped !== undefined;
  };
  for (const view of views) {
    const size = view.title.length + view.notes.length + view.text.length;
    if (part.length > 0 && length + size > CHUNK_TEXT && (await runPart())) return { views, results, stopped: true, ...noted };
    part.push(view);
    length += size;
  }
  if (part.length > 0 && (await runPart())) return { views, results, stopped: true, ...noted };
  return { views, results, stopped: false, ...noted };
}

async function viewsOf(store: IndexedDbStore, ids: readonly Id[], suggest: SuggestTags | undefined, signal: AbortSignal): Promise<{ views: BookmarkView[]; note?: SuggestNote }> {
  const [found, collections, links] = await Promise.all([store.textsOf([...ids]), store.collections(), linksOn(store).then((on) => (on ? store.linkRows([...ids]) : []))]);
  const live = new Map<Id, { bookmark: Bookmark; text: string; details?: BookmarkDetails }>(found.filter(({ bookmark }) => isLive(bookmark)).map((item) => [item.bookmark.id, item]));
  const rows = new Map(links.flatMap((row) => (row === undefined ? [] : [[row.id, row] as const])));
  const { suggested, note } = suggest === undefined || live.size === 0 ? { suggested: new Map<Id, readonly SuggestedTag[]>() } : await suggestedOf(suggest, [...live.keys()], signal);
  const views = ids.flatMap((id) => {
    const item = live.get(id);
    return item === undefined ? [] : [bookmarkView(item.bookmark, item.text, collections, item.details, suggested.get(id), linkView(rows.get(id), item.bookmark.address))];
  });
  return note === undefined ? { views } : { views, note };
}

async function suggestedOf(suggest: SuggestTags, ids: readonly Id[], signal: AbortSignal): Promise<{ suggested: ReadonlyMap<Id, readonly SuggestedTag[]>; note?: SuggestNote }> {
  try {
    const { suggested, building } = await suggest(ids, signal);
    return building ? { suggested, note: "building" } : { suggested };
  } catch (error) {
    if (signal.aborted) throw error;
    console.error("reading suggested tags failed:", error);
    return { suggested: new Map(), note: "failed" };
  }
}

function planned(views: readonly BookmarkView[], results: readonly RunResult[]): PlannedRun[] {
  return views.flatMap((view, i) => {
    const result = results[i];
    return result?.ok ? [{ bookmark: view.id as Id, changes: result.changes }] : [];
  });
}

function outcomes(ids: readonly Id[], views: readonly BookmarkView[], results: readonly RunResult[], plan: Pick<Plan, "skipped" | "moved">): RuleOutcome[] {
  const byId = new Map(views.map((view, i) => [view.id, results[i] as RunResult]));
  const reasons = new Map(plan.skipped.map((skip) => [skip.bookmark, skip.reason]));
  const moves = new Map(plan.moved.map(({ bookmark, from, to }) => [bookmark, { from, to }]));
  return ids.map((id): RuleOutcome => {
    const result = byId.get(id);
    if (result === undefined) return { id, status: "missing" };
    const reason = reasons.get(id);
    const move = moves.get(id);
    return { id, status: "ran", result, ...(reason && { skipped: reason }), ...(move && { moves: move }) };
  });
}

function withoutLogs(outcome: Extract<RuleOutcome, { status: "ran" }>): RuleOutcome {
  return { ...outcome, result: { ...outcome.result, logs: [], logsTruncated: true } };
}

/**
 * The new addresses a dry run's outcomes claim, as hex SHA-256 digests, carried
 * from page to page so each page skips what the apply would skip.
 */
class Claims {
  readonly #digests: Set<string>;
  #planned = new Set<string>();

  constructor(digests: readonly string[]) {
    this.#digests = new Set(digests);
  }

  async plan(store: IndexedDbStore, runs: PlannedRun[]): Promise<Awaited<ReturnType<typeof planChanges>>> {
    const claimed = new Set<string>();
    for (const address of new Set(runs.flatMap((run) => run.changes.address ?? []))) if (this.#digests.has(await digest(address))) claimed.add(address);
    const before = new Set(claimed);
    const plan = await planChanges(store, runs, () => store.newId(), claimed);
    this.#planned = new Set([...claimed].filter((address) => !before.has(address)));
    return plan;
  }

  async keep(outcome: RuleOutcome): Promise<void> {
    if (outcome.status !== "ran" || !outcome.result.ok || outcome.skipped !== undefined) return;
    const { address } = outcome.result.changes;
    if (address !== undefined && this.#planned.has(address)) this.#digests.add(await digest(address));
  }

  digests(): string[] {
    return [...this.#digests];
  }
}

async function digest(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
