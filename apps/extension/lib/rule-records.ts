import { bookmarkFacets, collectionParents, filterTest, isLive, normalizeName, OpError, resolveFilter, sortListed, stampTime, viewFilter, type Actor, type Bookmark, type Collection, type Id, type LibraryView, type ListSort, type Rule, type RulePermission, type Stamp, type Store, type Stored, type Trigger } from "@bkmrk/core";
import { bookmarkShape, bookmarkView, type BookmarkView, type RuleError } from "@bkmrk/rules";
import type { IndexedDbStore } from "@bkmrk/storage";
import { RULE_STATUS_GROUPS, type RuleEditResults, type RuleField, type RuleFields, type RuleRecordView, type RuleSummary, type RuleVersions } from "./protocol.ts";
import type { RuleRunner } from "./rule-runner.ts";
import { readRun, readRuns, runView, updateRun } from "./rule-runs.ts";

const USER: Actor = { type: "user" };

export async function ruleView(store: IndexedDbStore, rule: Rule): Promise<RuleRecordView> {
  const permissions = [...rule.permissions] as RulePermission[];
  return {
    id: rule.id,
    name: rule.name,
    code: rule.code,
    permissions,
    trigger: rule.trigger,
    enabled: rule.enabled,
    versions: { name: fieldVersion(rule, "name"), code: fieldVersion(rule, "code") },
    digest: await ruleDigest(rule.code, permissions),
    run: await runView(store, await readRun(store, rule.id)),
  };
}

export async function ruleDigest(source: string, permissions: readonly RulePermission[]): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([source, permissionsKey(permissions)]))));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function permissionsKey(permissions: readonly string[]): string {
  return [...new Set(permissions)].sort().join(" ");
}

/**
 * Changes with every write of the field and every delete or restore of the record. Compared as strings, a field's
 * versions are in the order of those writes; a field never written comes first.
 */
export function fieldVersion(record: { stamps: Partial<Record<string, Stamp>> }, field: string): string {
  return `${record.stamps[field] ?? ""} ${record.stamps.deleted ?? ""}`;
}

const STATUS_PAGE = 200;

export async function listRules(store: IndexedDbStore): Promise<{ rules: RuleSummary[]; complete: boolean }> {
  const rules = (await store.db.rules.toArray()).filter(isLive);
  const runs = await readRuns(store);
  const views = new Map(await Promise.all(rules.map(async (rule) => [rule.id, await runView(store, runs.get(rule.id))] as const)));
  const applied = new Map<Id, NonNullable<RuleSummary["applied"]>>();
  let before: Stamp | undefined;
  let read = 0;
  let complete = rules.length === 0;
  while (!complete && read < RULE_STATUS_GROUPS && applied.size < rules.length) {
    const page = await store.history({ limit: STATUS_PAGE, ...(before !== undefined && { before }) });
    for (const { group, tip } of page.items) {
      if (group.actor.type !== "rule" || group.depth > 0 || applied.has(group.actor.rule)) continue;
      applied.set(group.actor.rule, { time: stampTime(group.last), action: group.action, undone: tip.depth % 2 === 1 });
    }
    read += page.items.length;
    before = page.items.at(-1)?.group.last;
    if (!page.more) complete = true;
  }
  const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
  return {
    complete,
    rules: rules
      .map((rule): RuleSummary => {
        const last = applied.get(rule.id);
        return {
          id: rule.id,
          name: rule.name,
          permissions: [...rule.permissions] as RulePermission[],
          trigger: rule.trigger,
          enabled: rule.enabled,
          run: views.get(rule.id) ?? {},
          ...(last && { applied: last }),
        };
      })
      .sort((a, b) => collator.compare(a.name, b.name) || (a.id < b.id ? -1 : 1)),
  };
}

export async function readRule(store: IndexedDbStore, id: Id): Promise<RuleRecordView | null> {
  const rule = await store.get("rule", id);
  return rule === undefined || !isLive(rule) ? null : await ruleView(store, rule);
}

const PROBE: BookmarkView = {
  id: "probe",
  address: "https://example.com/",
  origin: "https://example.com",
  protocol: "https:",
  host: "example.com",
  hostname: "example.com",
  port: "",
  pathname: "/",
  search: "",
  hash: "",
  params: [],
  title: "",
  notes: "",
  tags: [],
  collections: [],
  text: "",
  archived: false,
  starred: false,
  savedAt: 0,
  changedAt: 0,
  type: null,
  kinds: [],
  details: null,
  suggestedTags: [],
  link: null,
};

/**
 * Finds a syntax or export error in rule source. QuickJS's compile step can't
 * tell what the default export is, so this runs the source on `PROBE` without
 * permissions.
 */
export async function compileRule(runner: RuleRunner, source: string): Promise<{ error?: RuleError }> {
  const session = runner.open({ source, permissions: [] });
  try {
    const { results } = await session.run([PROBE], { streak: 0 });
    const [result] = results;
    if (result !== undefined && !result.ok && (result.error.kind === "syntax" || result.error.kind === "export")) return { error: result.error };
    return {};
  } finally {
    session.close();
  }
}

/**
 * What a view lists, in a form records can be checked against. For a saved
 * search, `view` is its base view, and the ids its query matches come from the
 * search engine.
 */
export interface ListedCheck {
  view: LibraryView;
  archived: boolean;
  matched?: ReadonlySet<Id>;
}

export function listedTest(check: ListedCheck, collections: Iterable<Collection>): (bookmark: Bookmark) => boolean {
  const listed = filterTest(resolveFilter(viewFilter(check.view, { archived: check.archived }), collectionParents(collections)));
  const { matched } = check;
  return (bookmark) => isLive(bookmark) && listed(bookmarkFacets(bookmark)) && (matched === undefined || matched.has(bookmark.id));
}

/** Reads the ids and the log's position (`Tested.token`) in one transaction, so they agree. */
export async function scopeIds(store: IndexedDbStore, view: LibraryView, sort: ListSort = "newest"): Promise<{ ids: Id[]; token: string }> {
  const { db } = store;
  return db.transaction("r", [db.bookmarks, db.collections, db.log], async () => {
    const token = (await store.logPosition()) ?? "";
    const listed = listedTest({ view, archived: false }, await store.collections());
    const bookmarks = await db.bookmarks.orderBy("createdAt").reverse().toArray();
    return { ids: sortListed(bookmarks.filter(listed), sort).map((bookmark) => bookmark.id), token };
  });
}

export async function listedAmong(store: IndexedDbStore, ids: readonly Id[], check: ListedCheck | undefined, sort?: ListSort): Promise<Id[]> {
  const { db } = store;
  return db.transaction("r", [db.bookmarks, db.collections], async () => {
    const listed = check === undefined ? isLive : listedTest(check, await store.collections());
    const bookmarks = (await db.bookmarks.bulkGet([...ids])).filter((bookmark): bookmark is Bookmark => bookmark !== undefined && listed(bookmark));
    return (sort === undefined ? bookmarks : sortListed(bookmarks, sort)).map((bookmark) => bookmark.id);
  });
}

const SAMPLE_READ = 50;

export async function ruleSamples(store: IndexedDbStore, count = 3): Promise<{ shapes: string[] }> {
  const newest = (await store.db.bookmarks.orderBy("createdAt").reverse().limit(SAMPLE_READ * 2).toArray()).filter(isLive).slice(0, SAMPLE_READ);
  const [found, collections] = await Promise.all([store.textsOf(newest.map((bookmark) => bookmark.id)), store.collections()]);
  const shapes = new Set<string>();
  for (const { bookmark, text, details } of found) {
    shapes.add(bookmarkShape(bookmarkView(bookmark, text, collections, details)));
    if (shapes.size === count) break;
  }
  return { shapes: [...shapes] };
}

/**
 * Writes a rule draft in one transaction. A field whose stored version isn't
 * the one in `bases` is a conflict and isn't written. New code resets the
 * rule's failures on this device but leaves a pause standing, marked `edited`.
 */
export async function writeRuleDraft(
  store: IndexedDbStore,
  id: Id,
  fields: RuleFields,
  bases: Partial<RuleVersions>,
): Promise<{ result: RuleEditResults["commit"]; stored?: Stored; written: RuleField[] }> {
  let problem: "name" | undefined;
  const conflict: RuleField[] = [];
  const written: RuleField[] = [];
  let before: Rule | undefined;
  const stored = await store.applyPlanned(async (reader) => {
    const rule = await reader.get("rule", id);
    if (rule === undefined || !isLive(rule)) return [];
    before = rule;
    const set: { name?: string; code?: string } = {};
    for (const field of ["name", "code"] as const) {
      const text = fields[field];
      if (text === undefined) continue;
      let value: string;
      try {
        value = field === "code" ? text.toWellFormed() : normalizeName(text.toWellFormed());
      } catch {
        problem = "name";
        continue;
      }
      // A field that already holds the text, such as one a resent commit wrote, isn't a conflict.
      if (value === rule[field]) written.push(field);
      else if (bases[field] !== fieldVersion(rule, field)) conflict.push(field);
      else {
        set[field] = value;
        written.push(field);
      }
    }
    return Object.keys(set).length === 0 ? [] : [{ kind: "rule", type: "update", id, set }];
  }, { actor: USER });
  if (before === undefined) return { result: { status: "removed" }, written };
  const after = stored.records.find((item) => item.kind === "rule" && item.record.id === id)?.record as Rule | undefined;
  if (after !== undefined && after.code !== before.code) {
    await updateRun(store, id, (record) => (record.failures.length === 0 && record.paused === undefined ? record : { ...record, failures: [], ...(record.paused !== undefined && { edited: true as const }) }));
  }
  const rule = await ruleView(store, after ?? before);
  return { result: { status: "saved", rule, ...(problem && { problem }), ...(conflict.length > 0 && { conflict }) }, stored, written };
}

export async function writeNetwork(store: IndexedDbStore, id: Id, granted: boolean): Promise<{ result: RuleEditResults["network"]; stored?: Stored }> {
  const permissions: RulePermission[] = ["network"];
  let stored: Stored;
  try {
    stored = await store.apply([{ kind: "rule", type: "update", id, ...(granted ? { add: { permissions } } : { remove: { permissions } }) }], { actor: USER });
  } catch (error) {
    if (error instanceof OpError && (error.code === "deleted" || error.code === "not-found")) return { result: { status: "removed" } };
    throw error;
  }
  const rule = await readRule(store, id);
  if (rule === null) return { result: { status: "removed" } };
  return { result: { status: "saved", rule }, stored };
}

/** `resume` lifts a pause and resets the rule's failures; `resumed` says it changed the run record. */
export async function writeTrigger(
  store: IndexedDbStore,
  id: Id,
  trigger: Trigger,
  enabled: boolean,
  resume: boolean,
): Promise<{ result: RuleEditResults["trigger"]; stored?: Stored; resumed?: boolean }> {
  let stored: Stored;
  try {
    stored = await store.apply([{ kind: "rule", type: "update", id, set: { trigger, enabled } }], { actor: USER });
  } catch (error) {
    if (error instanceof OpError && (error.code === "deleted" || error.code === "not-found")) return { result: { status: "removed" } };
    if (error instanceof OpError && error.code === "invalid") return { result: { status: "invalid" } };
    throw error;
  }
  let resumed = false;
  if (resume) {
    await updateRun(store, id, (record) => {
      if (record.failures.length === 0 && record.paused === undefined) return record;
      resumed = true;
      return { ...record, failures: [], paused: undefined, edited: undefined };
    });
  }
  const rule = await readRule(store, id);
  if (rule === null) return { result: { status: "removed" } };
  return { result: { status: "saved", rule }, stored, resumed };
}

export async function removeRule(store: Store, id: Id): Promise<Stored | undefined> {
  try {
    return await store.apply([{ kind: "rule", type: "delete", id }], { actor: USER });
  } catch (error) {
    if (error instanceof OpError && (error.code === "deleted" || error.code === "not-found")) return undefined;
    throw error;
  }
}
