import { MAX_COLLECTION_DEPTH } from "./collections.ts";
import { OpError } from "./errors.ts";
import { isId, type Id, type WallClock } from "./id.ts";
import { IMPORT_SOURCES, type ImportSource } from "./import-model.ts";
import { LOG_FORMAT, type Actor, type Change, type LogEntry, type Op, type PartStamp, type SyncedEntry } from "./ops.ts";
import { compareParts, isPart, writtenParts } from "./parts.ts";
import { isCreated, isLive, KINDS, normalizeValue, SCHEDULE_MINUTES, SPECS, withInitialValues, type AnyRecord, type Bookmark, type Collection, type Kind, type MemberStamp, type RecordOf } from "./records.ts";
import { compareStamps, isStamp, stampTime, type Clock, type Stamp } from "./stamp.ts";

export interface Reader {
  get<K extends Kind>(kind: K, id: Id): Promise<RecordOf<K> | undefined>;
  entries(stamps: readonly Stamp[]): Promise<(LogEntry | undefined)[]>;
}

export interface LocalReader extends Reader {
  /** Returns every collection record, tombstones included. */
  collections(): Promise<Collection[]>;
}

export type Written = { [K in Kind]: { kind: K; record: RecordOf<K> } }[Kind];

export interface Applied {
  entries: LogEntry[];
  /** Entries the log already held, in erased form; the store writes each over the logged entry with its stamp. */
  erased: LogEntry[];
  records: Written[];
  /** Stamps of the entries that held a written record's fields kept in the log before the batch and no longer do. */
  superseded?: Stamp[];
  /** Stamps of such entries that a merge found missing from the log and treated as erased. */
  missing?: Stamp[];
}

export interface ApplyContext {
  clock: Clock;
  now: WallClock;
  actor: Actor;
  group: Id;
  undoes?: Id;
  imported?: ImportSource;
}

export interface MergeContext {
  now: WallClock;
}

/**
 * How far ahead of this device's wall clock a merged entry's stamp can be.
 * The clock never issues a stamp below the newest stamp in the log, so a
 * stamp further ahead would carry every later local stamp with it.
 */
export const MAX_AHEAD_MS = 24 * 60 * 60 * 1000;

// Records and ops of every kind share one layout; these views let the
// field-by-field code below index them by name.
type Fields = Record<string, unknown>;
type Patch = Record<string, string[]>;
interface LooseRecord {
  id: Id;
  createdAt: number;
  deleted: boolean;
  changed: Stamp;
  stamps: Record<string, Stamp | undefined>;
  memberStamps: Record<string, MemberStamp[]>;
  erasedBefore?: Stamp;
  deletedWithText?: Stamp;
  removed?: Stamp;
  [field: string]: unknown;
}
/** For each field, each element a local remove names, as the forms it may take out in order of preference. */
type Choices = Record<string, string[][]>;
type LooseOp =
  | { kind: Kind; type: "create"; id: Id; createdAt: number; set: Fields; add: Patch }
  | { kind: Kind; type: "update"; id: Id; set: Fields; add: Patch; remove: Patch; choices?: Choices }
  | { kind: Kind; type: "delete" | "restore"; id: Id };
type LooseEntry = Omit<SyncedEntry, "op"> & { op: LooseOp };
interface LooseFieldSpec {
  initial: unknown;
  inLog?: true;
  check(value: unknown, field: string): unknown;
  canonical?(value: unknown, field: string): unknown;
}

/**
 * How a change's values arrive: as local input, which `canonical` rewrites
 * before `check`, or in stored form (log entries from other devices and the
 * changes `inverse` returns), which only `check` sees.
 */
type Source = { stored: false; now: WallClock } | { stored: true };

declare const undoBrand: unique symbol;

export type Undo = Change & { readonly [undoBrand]: true };

/** Each `Undo`, with the stamps its parts restore (`SyncedEntry.restores`). */
const undos = new WeakMap<object, readonly PartStamp[]>();

/**
 * Checks and stamps each change, applies it on top of the changes before it,
 * and returns the results; the caller persists them. Throws `OpError` if any
 * change is invalid, in which case nothing applies.
 *
 * The cycle check follows deleted collections too, so a later restore can't
 * make a cycle. That rejects some moves that look possible in the tree
 * `collectionParents` shows: after deleting B in A > B > C, moving A under C
 * fails.
 */
export async function applyChanges(reader: LocalReader, changes: readonly Change[], context: ApplyContext): Promise<Applied> {
  return run(reader, changes, context, (error) => {
    throw error;
  });
}

export interface AppliedSkipping extends Applied {
  rejected: { index: number; error: OpError }[];
}

/**
 * Applies changes as `applyChanges` does, but skips a change that raises
 * `OpError`; later changes don't see the skipped ones.
 */
export async function applySkipping(reader: LocalReader, changes: readonly Change[], context: ApplyContext): Promise<AppliedSkipping> {
  const rejected: AppliedSkipping["rejected"] = [];
  const applied = await run(reader, changes, context, (error, index) => {
    if (!(error instanceof OpError)) throw error;
    rejected.push({ index, error });
  });
  return { ...applied, rejected };
}

async function run(reader: LocalReader, changes: readonly Change[], context: ApplyContext, reject: (error: unknown, index: number) => void): Promise<Applied> {
  const actor = normalizeActor(context.actor);
  if (!isId(context.group)) throw new OpError("invalid", "group must be an id");
  if (context.undoes !== undefined && (!isId(context.undoes) || context.undoes === context.group)) throw new OpError("invalid", "undoes must be the id of another group");
  if (context.imported !== undefined && (context.undoes !== undefined || !IMPORT_SOURCES.includes(context.imported))) throw new OpError("invalid", "imported must name an import source, outside an undo");
  const overlay = new Overlay(reader, () => reader.collections());
  const entries: LogEntry[] = [];

  for (const [index, change] of changes.entries()) {
    let op: LooseOp;
    let current: AnyRecord | undefined;
    let prepared: Awaited<ReturnType<typeof prepareLocal>>;
    try {
      op = normalizeOp(change, undos.has(change) ? { stored: true } : { stored: false, now: context.now });
      rejectRuleChange(actor, op);
      current = await overlay.record(op.kind, op.id);
      if (!undos.has(change)) checkLocalSchedule(op, current);
      prepared = await prepareLocal(overlay, op, current);
    } catch (error) {
      reject(error, index);
      continue;
    }
    if (prepared === undefined) continue;
    const stamp = context.clock.tick();
    const parts = writtenParts(prepared.op as Op);
    const restores = context.undoes === undefined ? [] : (undos.get(change) ?? []).filter((item) => parts.some((part) => compareParts(part, item) === 0));
    const entry: LogEntry = {
      v: LOG_FORMAT,
      stamp,
      group: context.group,
      actor,
      op: prepared.op as Op,
      ...(context.undoes !== undefined && { undoes: context.undoes }),
      ...(restores.length > 0 && { restores: restores.map((item): PartStamp => [...item]) }),
      ...(context.imported !== undefined && { imported: context.imported }),
      prior: current === undefined || prepared.op.type === "create" ? null : { set: prepared.priorSet, stamps: partStamps(current as unknown as LooseRecord, parts) },
    };
    overlay.add(await eraseSuperseded(overlay, current, entry));
    overlay.put(op.kind, applyOp(op.kind, current, prepared.op, stamp));
    entries.push(entry);
  }
  return overlay.applied(entries);
}

/**
 * Applies log entries from other devices and returns the ones the log didn't
 * hold; the caller persists them. Each field and set member keeps the value
 * with the greatest stamp, and erasure of page text doesn't depend on order,
 * so any order of the same entries gives the same records.
 *
 * Values stay as the sending device normalized them: merging checks them only
 * against rules that give the same answer on every engine. Entries can name
 * records that are deleted or don't exist here yet.
 *
 * Throws `OpError`, and applies nothing, if any entry is invalid. An entry the
 * log already holds is a no-op however far ahead its stamp is.
 */
export async function mergeEntries(reader: Reader, entries: readonly SyncedEntry[], context: MergeContext): Promise<Applied> {
  const latest = context.now() + MAX_AHEAD_MS;
  if (!Number.isSafeInteger(latest)) throw new RangeError(`clock returned ${latest - MAX_AHEAD_MS}`);
  const checked = entries.map(checkEntry).sort((a, b) => compareStamps(a.stamp, b.stamp));
  const unique: LooseEntry[] = [];
  for (const entry of checked) {
    const previous = unique.at(-1);
    if (previous?.stamp !== entry.stamp) unique.push(entry);
    else if (!sameEntry(previous, entry)) throw conflict(entry.stamp);
    else if (entry.erased === true) unique[unique.length - 1] = entry;
  }
  const logged = await reader.entries(unique.map((entry) => entry.stamp));
  const overlay = new Overlay(reader);
  const fresh = unique.filter((entry, i) => {
    const existing = logged[i];
    if (existing === undefined) return true;
    if (!sameEntry(existing, entry)) throw conflict(entry.stamp);
    if (entry.erased === true && existing.erased !== true) overlay.erase(existing);
    return false;
  });
  for (const entry of fresh) {
    if (stampTime(entry.stamp) > latest) throw new OpError("ahead", `log entry ${entry.stamp} is too far ahead of this device's clock`);
  }

  const added: LogEntry[] = [];
  for (const entry of fresh) {
    const current = await overlay.record(entry.op.kind, entry.op.id);
    const logEntry: LogEntry = { ...entry, op: entry.op as Op, prior: null };
    overlay.add(await eraseSuperseded(overlay, current, logEntry, true));
    overlay.put(entry.op.kind, applyOp(entry.op.kind, current, entry.op, entry.stamp));
    added.push(logEntry);
  }
  return overlay.applied(added);
}

/**
 * Whether `entry` erases the page text of its record's older entries: it
 * sets a field kept in the log.
 */
export function supersedesInLog(entry: SyncedEntry): boolean {
  return setsInLog(entry.op as LooseOp);
}

/** How long a deleted bookmark keeps its page text, counted from the stamp of its delete. */
export const TEXT_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Erases the page text of bookmarks deleted at least `TEXT_KEPT_MS` before
 * `now`. It makes no log entry: it rewrites the entry that holds the text in
 * place, and a device that merges the erased copy erases its own. The caller
 * persists the result in one transaction.
 */
export async function expireText(reader: Reader, bookmarks: readonly Bookmark[], now: number): Promise<Applied> {
  const overlay = new Overlay(reader);
  const due = (bookmarks as unknown as LooseRecord[]).filter(
    (bookmark) => bookmark.deleted && bookmark.deletedWithText !== undefined && stampTime(bookmark.deletedWithText) + TEXT_KEPT_MS <= now,
  );
  const fields = inLogFields("bookmark");
  const named = [...new Set(due.flatMap((bookmark) => fields.flatMap((field) => bookmark.stamps[field] ?? [])))];
  for (const holder of await overlay.entries(named)) if (holder !== undefined && erasable(holder)) overlay.erase(holder);
  for (const bookmark of due) {
    const record = cloneRecord(bookmark);
    delete record.deletedWithText;
    overlay.put("bookmark", record);
  }
  return overlay.applied([]);
}

/** How long the log keeps a group, counted from its newest entry. */
export const HISTORY_KEPT_MS = 90 * 24 * 60 * 60 * 1000;

/** The most `GroupInfo.bytes` the log's groups hold together before the oldest go. */
export const HISTORY_KEPT_BYTES = 256 * 1024 * 1024;

/**
 * The size an entry counts for in `GroupInfo.bytes`, in UTF-16 code units.
 * Leaves out page text and `erased`, so erasing an entry keeps its size.
 */
export function entryBytes(entry: SyncedEntry): number {
  return JSON.stringify({ ...entry, op: blankOp(entry.op as LooseOp), erased: undefined }).length;
}

export function inLogStamps(kind: Kind, record: AnyRecord): Stamp[] {
  const stamps = (record as unknown as LooseRecord).stamps;
  return inLogFields(kind).flatMap((field) => stamps[field] ?? []);
}

export function erasedEntry<T extends SyncedEntry>(entry: T): T | undefined {
  return erasable(entry) ? erasedForm(entry) : undefined;
}

export async function pageText(reader: Reader, bookmark: Bookmark): Promise<string> {
  return (await inLogValue(reader, bookmark as unknown as LooseRecord, "text", "")) as string;
}

export async function pageTexts(reader: Reader, bookmarks: readonly Bookmark[]): Promise<string[]> {
  const stamps = [...new Set(bookmarks.flatMap((bookmark) => bookmark.stamps.text ?? []))];
  const read = await reader.entries(stamps);
  const found = new Map(stamps.map((stamp, i) => [stamp, read[i]]));
  const prefetched: Reader = {
    get: (kind, id) => reader.get(kind, id),
    entries: async (wanted) => wanted.map((stamp) => found.get(stamp)),
  };
  return Promise.all(bookmarks.map((bookmark) => pageText(prefetched, bookmark)));
}

/**
 * Returns the change that undoes a log entry made on this device, or
 * `undefined` for an update without `prior`. Undoing an update leaves the page
 * text it set, since `prior` doesn't hold page text. The change is frozen and
 * restores each value exactly as stored; a copy of it is ordinary local input,
 * which `applyChanges` normalizes.
 */
export function inverse(entry: LogEntry): Undo | undefined {
  const op = entry.op as LooseOp;
  let change: object;
  switch (op.type) {
    case "create":
    case "restore":
      change = { kind: op.kind, type: "delete", id: op.id };
      break;
    case "delete":
      change = { kind: op.kind, type: "restore", id: op.id };
      break;
    case "update":
      if (entry.prior === null) return undefined;
      change = { kind: op.kind, type: "update", id: op.id, set: entry.prior.set, add: op.remove, remove: op.add };
      break;
  }
  return asUndo(change);
}

export function asUndo(change: object, restores: readonly PartStamp[] = []): Undo {
  const undo = frozenCopy(change);
  undos.set(undo, frozenCopy([...restores].sort(compareParts)));
  return undo as Undo;
}

function partStamps(record: LooseRecord, parts: readonly [string, string | null][]): PartStamp[] {
  return parts.map(([field, element]): PartStamp => {
    if (element === null) return [field, null, record.stamps[field] ?? null];
    const found = record.memberStamps[field]?.find(([member]) => member === element);
    return [field, element, found?.[1] ?? null];
  });
}

/**
 * Returns the changes that undo a group's log entries, newest first, to apply
 * in one batch, or `undefined` if any entry has no inverse.
 */
export function inverseGroup(entries: readonly LogEntry[]): Undo[] | undefined {
  const changes: Undo[] = [];
  for (const entry of [...entries].sort((a, b) => compareStamps(b.stamp, a.stamp))) {
    const undo = inverse(entry);
    if (undo === undefined) return undefined;
    changes.push(undo);
  }
  return changes;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "object" && item !== null && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  );
}

class Overlay implements Reader {
  #reader: Reader;
  #base: (() => Promise<Collection[]>) | undefined;
  #baseCollections: Collection[] | undefined;
  #records = new Map<string, Written>();
  /** The stamps of the entries holding each record's fields kept in the log, by `kind:id`. */
  #holders = new Map<string, Stamp[]>();
  #entries = new Map<Stamp, LogEntry>();
  readonly missing: Stamp[] = [];
  /** Stamps of the entries `add` received; the others in `#entries` are erased forms of entries the log holds. */
  #added = new Set<Stamp>();

  constructor(reader: Reader, collections?: () => Promise<Collection[]>) {
    this.#reader = reader;
    this.#base = collections;
  }

  async collections(): Promise<Collection[]> {
    if (this.#base === undefined) throw new Error("this batch reads no collections");
    this.#baseCollections ??= await this.#base();
    const byId = new Map(this.#baseCollections.map((collection) => [collection.id, collection]));
    for (const written of this.#records.values()) if (written.kind === "collection") byId.set(written.record.id, written.record);
    return [...byId.values()];
  }

  async get<K extends Kind>(kind: K, id: Id): Promise<RecordOf<K> | undefined> {
    const key = `${kind}:${id}`;
    const written = this.#records.get(key);
    if (written !== undefined) return written.record as RecordOf<K>;
    const stored = await this.#reader.get(kind, id);
    const record = stored === undefined ? undefined : withInitialValues(kind, stored);
    if (!this.#holders.has(key)) this.#holders.set(key, record === undefined ? [] : inLogStamps(kind, record as AnyRecord));
    return record;
  }

  async entries(stamps: readonly Stamp[]): Promise<(LogEntry | undefined)[]> {
    const missing = stamps.filter((stamp) => !this.#entries.has(stamp));
    const read = missing.length === 0 ? [] : await this.#reader.entries(missing);
    const found = new Map(missing.map((stamp, i) => [stamp, read[i]]));
    return stamps.map((stamp) => this.#entries.get(stamp) ?? found.get(stamp));
  }

  record(kind: Kind, id: Id): Promise<AnyRecord | undefined> {
    return this.get(kind, id) as Promise<AnyRecord | undefined>;
  }

  put(kind: Kind, record: LooseRecord): void {
    this.#records.set(`${kind}:${record.id}`, { kind, record } as unknown as Written);
  }

  add(entry: LogEntry): void {
    this.#entries.set(entry.stamp, entry);
    this.#added.add(entry.stamp);
  }

  erase(entry: LogEntry): void {
    this.#entries.set(entry.stamp, erasedForm(entry));
  }

  applied(added: readonly LogEntry[]): Applied {
    const erased = [...this.#entries.values()].filter((entry) => !this.#added.has(entry.stamp));
    const records = [...this.#records.values()];
    const superseded = records.flatMap(({ kind, record }) => {
      const now = new Set(inLogStamps(kind, record as AnyRecord));
      return (this.#holders.get(`${kind}:${record.id}`) ?? []).filter((stamp) => !now.has(stamp));
    });
    return {
      entries: added.map((entry) => this.#entries.get(entry.stamp) as LogEntry),
      erased,
      records,
      ...(superseded.length > 0 && { superseded }),
      ...(this.missing.length > 0 && { missing: [...this.missing] }),
    };
  }
}

function fieldSpecs(kind: Kind): Record<string, LooseFieldSpec> {
  return SPECS[kind].values as Record<string, LooseFieldSpec>;
}

/**
 * Local input sets a schedule to an interval of `SCHEDULE_MINUTES`, or keeps
 * the stored one, which a merge can have set to another interval.
 */
function checkLocalSchedule(op: LooseOp, current: AnyRecord | undefined): void {
  if (op.kind !== "rule" || !("set" in op)) return;
  const next = op.set.trigger as RecordOf<"rule">["trigger"] | undefined;
  if (next?.type !== "schedule" || SCHEDULE_MINUTES.includes(next.everyMinutes)) return;
  const stored = op.type === "update" ? (current as RecordOf<"rule"> | undefined)?.trigger : undefined;
  if (stored?.type === "schedule" && stored.everyMinutes === next.everyMinutes) return;
  throw new OpError("invalid", `trigger.everyMinutes must be one of ${SCHEDULE_MINUTES.join(", ")}`);
}

function rejectRuleChange(actor: Actor, op: LooseOp): void {
  if (actor.type !== "rule") return;
  if (op.kind === "rule") throw new OpError("invalid", "a rule can't change rules");
  if (op.kind === "filter") throw new OpError("invalid", "a rule can't change saved searches");
  if (!("set" in op)) return;
  for (const [field, spec] of Object.entries(fieldSpecs(op.kind))) {
    if (spec.inLog !== true || !Object.hasOwn(op.set, field)) continue;
    if (op.type === "update" || !sameValue(op.set[field], spec.initial)) throw new OpError("invalid", "a rule can't change page text");
  }
}

function frozenCopy<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  const copy = Array.isArray(value) ? value.map(frozenCopy) : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, frozenCopy(item)]));
  return Object.freeze(copy) as T;
}

function conflict(stamp: Stamp): OpError {
  return new OpError("conflict", `two different log entries have stamp ${stamp}`);
}

/**
 * Whether two entries with one stamp are the same entry. An erased entry holds
 * no page text, so it matches its original whatever text that holds.
 */
function sameEntry(a: SyncedEntry | LooseEntry, b: SyncedEntry | LooseEntry): boolean {
  const blank = a.erased === true || b.erased === true;
  const synced = ({ v, stamp, group, actor, op, undoes, restores, imported }: SyncedEntry | LooseEntry) =>
    canonicalJson({ v, stamp, group, actor, op: blank ? blankOp(op as LooseOp) : op, undoes: undoes ?? null, restores: restores ?? null, imported: imported ?? null });
  return synced(a) === synced(b);
}

function checkEntry(entry: unknown): LooseEntry {
  if (typeof entry !== "object" || entry === null) throw new OpError("invalid", "log entry must be an object");
  const { v, stamp, group, actor, op, undoes, restores, imported, erased } = entry as Partial<Record<keyof SyncedEntry, unknown>>;
  if (v !== LOG_FORMAT) throw new OpError("unsupported", `log entry format ${String(v)}`);
  if (!isStamp(stamp)) throw new OpError("invalid", "log entry stamp is malformed");
  if (!isId(group)) throw new OpError("invalid", "log entry group must be an id");
  if (undoes !== undefined && (!isId(undoes) || undoes === group)) throw new OpError("invalid", "log entry undoes must be the id of another group");
  const checked = normalizeOp(op, { stored: true });
  const checkedActor = normalizeActor(actor);
  rejectRuleChange(checkedActor, checked);
  if (checked.type === "update" && isEmpty(checked.set) && isEmpty(checked.add) && isEmpty(checked.remove)) {
    throw new OpError("invalid", "a logged update must set a field or add or remove a member");
  }
  const checkedRestores = restores === undefined ? undefined : checkRestores(restores, undoes !== undefined, stamp, checked);
  if (imported !== undefined && (undoes !== undefined || !IMPORT_SOURCES.includes(imported as ImportSource))) throw new OpError("invalid", "log entry imported must name an import source, outside an undo");
  if (erased !== undefined) {
    if (erased !== true) throw new OpError("invalid", "erased must be true or absent");
    if (!setsInLog(checked)) throw new OpError("invalid", "an erased log entry must set page text");
    if (canonicalJson(blankOp(checked)) !== canonicalJson(checked)) throw new OpError("invalid", "an erased log entry must hold no page text");
  }
  return {
    v: LOG_FORMAT,
    stamp,
    group,
    actor: checkedActor,
    op: checked,
    ...(undoes !== undefined && { undoes }),
    ...(checkedRestores !== undefined && { restores: checkedRestores }),
    ...(imported !== undefined && { imported: imported as ImportSource }),
    ...(erased === true && { erased }),
  };
}

function checkRestores(restores: unknown, undoes: boolean, stamp: Stamp, op: LooseOp): PartStamp[] {
  const bad = (why: string) => new OpError("invalid", `log entry restores ${why}`);
  if (!undoes) throw bad("needs undoes");
  if (!Array.isArray(restores) || restores.length === 0) throw bad("must be a non-empty array");
  const parts = writtenParts(op as Op);
  const checked: PartStamp[] = [];
  for (const item of restores as unknown[]) {
    if (!Array.isArray(item) || item.length !== 3) throw bad("items must be [field, element, stamp]");
    const [field, element, restored] = item as unknown[];
    if (typeof field !== "string" || (element !== null && typeof element !== "string") || !isPart(op.kind, field, element)) throw bad("names a part the record doesn't have");
    if (restored !== null && (!isStamp(restored) || restored >= stamp)) throw bad("must name an older stamp");
    const part: PartStamp = [field, element, restored];
    if (!parts.some((written) => compareParts(written, part) === 0)) throw bad("names a part the entry doesn't write");
    const previous = checked.at(-1);
    if (previous !== undefined && compareParts(previous, part) >= 0) throw bad("must be sorted without repeats");
    checked.push(part);
  }
  return checked;
}

function isEmpty(value: object): boolean {
  return Object.keys(value).length === 0;
}

function normalizeActor(actor: unknown): Actor {
  const { type, rule } = (actor ?? {}) as { type?: unknown; rule?: unknown };
  if (type === "user" && Object.keys(actor as object).length === 1) return { type };
  if (type === "rule" && isId(rule) && Object.keys(actor as object).length === 2) return { type, rule };
  throw new OpError("invalid", "actor must be the user or a rule");
}

function checkKeys(value: unknown, allowed: readonly string[], what: string): asserts value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new OpError("invalid", `${what} must be an object`);
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new OpError("invalid", `${what} has an unknown field: ${key}`);
  }
}

function passes(check: (value: unknown, field: string) => unknown, value: unknown): boolean {
  try {
    check(value, "");
    return true;
  } catch {
    return false;
  }
}

function normalizeOp(change: unknown, source: Source): LooseOp {
  if (typeof change !== "object" || change === null) throw new OpError("invalid", "change must be an object");
  const raw = change as Record<string, unknown>;
  const { kind, type, id } = raw;
  if (!KINDS.includes(kind as Kind)) throw new OpError("invalid", `unknown kind: ${String(kind)}`);
  const spec = SPECS[kind as Kind];
  if (!isId(id)) throw new OpError("invalid", "id must be an id");
  const values = fieldSpecs(kind as Kind);
  const members = spec.members as Record<string, LooseFieldSpec>;
  const valueOf = (fieldSpec: LooseFieldSpec, value: unknown, field: string) =>
    source.stored ? fieldSpec.check(value, field) : normalizeValue(fieldSpec, value, field);

  const setOf = (value: unknown, complete: boolean): Fields => {
    if (value === undefined && !complete) return {};
    checkKeys(value, Object.keys(values), "set");
    const result: Fields = {};
    for (const [field, fieldSpec] of Object.entries(values)) {
      if (Object.hasOwn(value, field)) result[field] = valueOf(fieldSpec, value[field], field);
      else if (complete) {
        if (field === spec.required) throw new OpError("invalid", `create must set ${field}`);
        result[field] = copyValue(fieldSpec.initial);
      }
    }
    return result;
  };

  const choices: Choices = {};
  const patchOf = (value: unknown, what: "add" | "remove"): Patch => {
    if (value === undefined) return {};
    checkKeys(value, Object.keys(members), what);
    const result: Patch = {};
    for (const [field, memberSpec] of Object.entries(members)) {
      if (!Object.hasOwn(value, field)) continue;
      const elements = value[field];
      if (!Array.isArray(elements)) throw new OpError("invalid", `${what}.${field} must be an array`);
      const label = `${what}.${field}`;
      // A local remove takes out the element as given when the record holds it,
      // and its canonical form otherwise (`prepareLocal`). So it can take out an
      // element another device stored in a form this one doesn't produce.
      const removeAsGiven = !source.stored && what === "remove";
      const options = elements.map((element: unknown): string[] => {
        const given = removeAsGiven && passes(memberSpec.check, element) ? [element as string] : [];
        let own: string;
        try {
          own = valueOf(memberSpec, element, label) as string;
        } catch (error) {
          if (given.length > 0) return given;
          throw error;
        }
        return given.length > 0 && given[0] !== own ? [...given, own] : [own];
      });
      const unique = [...new Set(options.flat())];
      if (unique.length > 0) result[field] = unique.sort();
      if (removeAsGiven && options.length > 0) choices[field] = options;
    }
    return result;
  };

  switch (type) {
    case "create": {
      checkKeys(raw, ["kind", "type", "id", "createdAt", "set", "add"], "create");
      let createdAt = raw.createdAt;
      if (createdAt === undefined) {
        if (source.stored) throw new OpError("invalid", "a logged create must carry createdAt");
        createdAt = source.now();
      }
      if (!Number.isSafeInteger(createdAt) || (createdAt as number) < 0) {
        throw new OpError("invalid", "createdAt must be a whole number of milliseconds");
      }
      return { kind: kind as Kind, type, id, createdAt: createdAt as number, set: setOf(raw.set, true), add: patchOf(raw.add, "add") };
    }
    case "update": {
      checkKeys(raw, ["kind", "type", "id", "set", "add", "remove"], "update");
      const add = patchOf(raw.add, "add");
      const remove = patchOf(raw.remove, "remove");
      for (const [field, elements] of Object.entries(add)) {
        const both = elements.find((element) => remove[field]?.includes(element));
        if (both !== undefined) throw new OpError("invalid", `${field} both adds and removes ${both}`);
      }
      const op: LooseOp = { kind: kind as Kind, type, id, set: setOf(raw.set, false), add, remove };
      return isEmpty(choices) ? op : { ...op, choices };
    }
    case "delete":
    case "restore":
      checkKeys(raw, ["kind", "type", "id"], type);
      return { kind: kind as Kind, type, id };
    default:
      throw new OpError("invalid", `unknown change type: ${String(type)}`);
  }
}

async function prepareLocal(
  reader: Overlay,
  op: LooseOp,
  current: AnyRecord | undefined,
): Promise<{ op: LooseOp; priorSet: Fields } | undefined> {
  const label = `${op.kind} ${op.id}`;
  if (op.type === "create") {
    if (current !== undefined) throw new OpError("exists", `${label} already exists`);
  } else {
    if (current === undefined || !isCreated(current)) throw new OpError("not-found", `${label} doesn't exist`);
    if (op.type === "restore") {
      if (!current.deleted) throw new OpError("not-deleted", `${label} isn't deleted`);
    } else if (current.deleted) {
      throw new OpError("deleted", `${label} is deleted`);
    }
  }
  if (op.type === "restore" && op.kind === "collection") await checkDepth(reader, op.id, (current as Collection).parent, false);
  if (op.type === "delete" || op.type === "restore") return { op, priorSet: {} };

  const record = current as unknown as LooseRecord | undefined;
  let prepared: LooseOp = op;
  const priorSet: Fields = {};
  if (op.type === "update" && record !== undefined) {
    const specs = fieldSpecs(op.kind);
    const set: Fields = {};
    for (const [field, value] of Object.entries(op.set)) {
      const spec = specs[field] as LooseFieldSpec;
      const stored = spec.inLog === true ? await inLogValue(reader, record, field, spec.initial) : record[field];
      if (sameValue(stored, value)) continue;
      set[field] = value;
      if (spec.inLog !== true) priorSet[field] = copyValue(stored);
    }
    const members = (field: string) => record[field] as unknown[];
    const add = filterPatch(op.add, (field, element) => !members(field).includes(element));
    const remove = op.choices === undefined ? filterPatch(op.remove, (field, element) => members(field).includes(element)) : chosen(op.choices, members);
    if (isEmpty(set) && isEmpty(add) && isEmpty(remove)) return undefined;
    prepared = { kind: op.kind, type: op.type, id: op.id, set, add, remove };
  }

  await checkReferences(reader, prepared);
  return { op: prepared, priorSet };
}

/**
 * Erases the older of `entry` and the logged entry that holds the same fields
 * kept in the log, and returns `entry` as the log stores it. Call it before
 * `entry` applies to `current`.
 */
async function eraseSuperseded(overlay: Overlay, current: AnyRecord | undefined, entry: LogEntry, merging = false): Promise<LogEntry> {
  const op = entry.op as LooseOp;
  if (!setsInLog(op)) return entry;
  const record = current as unknown as LooseRecord | undefined;
  const bound = record?.erasedBefore;
  if (bound !== undefined && entry.stamp < bound) return erasable(entry) ? erasedForm(entry) : entry;
  for (const field of inLogFields(op.kind)) {
    const named = record?.stamps[field];
    // An entry older than `bound` is erased already.
    if (named === undefined || named > entry.stamp || (bound !== undefined && named < bound)) continue;
    const [holder] = await overlay.entries([named]);
    if (holder === undefined) {
      // A merge can't refuse what another device sent, so it treats the missing entry as erased and reports it.
      if (!merging) throw new Error(`log entry ${named}, which holds ${field} of ${op.id}, is missing`);
      overlay.missing.push(named);
    } else if (erasable(holder)) overlay.erase(holder);
  }
  return entry;
}

function inLogFields(kind: Kind): string[] {
  return Object.entries(fieldSpecs(kind)).flatMap(([field, spec]) => (spec.inLog === true ? [field] : []));
}

function setsInLog(op: LooseOp): op is Extract<LooseOp, { set: Fields }> {
  return "set" in op && inLogFields(op.kind).some((field) => Object.hasOwn(op.set, field));
}

function erasable(entry: SyncedEntry): boolean {
  const op = entry.op as LooseOp;
  if (entry.erased === true || !("set" in op)) return false;
  return Object.entries(fieldSpecs(op.kind)).some(([field, spec]) => spec.inLog === true && Object.hasOwn(op.set, field) && !sameValue(op.set[field], spec.initial));
}

function erasedForm<T extends SyncedEntry | LooseEntry>(entry: T): T {
  return { ...entry, op: blankOp(entry.op as LooseOp), erased: true };
}

function blankOp<T extends LooseOp | Op>(op: T): T {
  const loose = op as LooseOp;
  if (!("set" in loose)) return op;
  const set: Fields = { ...loose.set };
  for (const [field, spec] of Object.entries(fieldSpecs(loose.kind))) {
    if (spec.inLog === true && Object.hasOwn(set, field)) set[field] = copyValue(spec.initial);
  }
  return { ...op, set };
}

async function inLogValue(reader: Reader, record: LooseRecord, field: string, initial: unknown): Promise<unknown> {
  const stamp = record.stamps[field];
  if (stamp === undefined) return initial;
  const [entry] = await reader.entries([stamp]);
  const set = (entry?.op as { set?: Fields } | undefined)?.set;
  if (set === undefined || !Object.hasOwn(set, field)) throw new Error(`log entry ${stamp}, which holds ${field} of ${record.id}, is missing`);
  return set[field];
}

async function checkReferences(reader: Overlay, op: LooseOp): Promise<void> {
  if (op.type !== "create" && op.type !== "update") return;
  if (op.kind === "bookmark") {
    for (const collection of (op.add.collections ?? []) as Id[]) {
      if (!isLive(await reader.get("collection", collection))) {
        throw new OpError("not-found", `collection ${collection} doesn't exist`);
      }
    }
  }
  if (op.kind === "collection" && Object.hasOwn(op.set, "parent") && op.set.parent !== null) {
    const parent = op.set.parent as Id;
    if (!isLive(await reader.get("collection", parent))) throw new OpError("not-found", `collection ${parent} doesn't exist`);
    // The walk passes through deleted collections (see `applyChanges`).
    // Merged moves can leave a cycle of parents; `seen` ends the walk there.
    const seen = new Set<Id>();
    for (let ancestor: Id | null = parent; ancestor !== null && !seen.has(ancestor); ) {
      if (ancestor === op.id) {
        throw new OpError("cycle", `collection ${op.id} can't go inside itself`);
      }
      seen.add(ancestor);
      ancestor = (await reader.get("collection", ancestor))?.parent ?? null;
    }
  }
  if (op.kind === "collection" && Object.hasOwn(op.set, "parent")) await checkDepth(reader, op.id, op.set.parent as Id | null, op.type === "create");
}

/**
 * Rejects a create, move, or restore that would leave a collection more than
 * `MAX_COLLECTION_DEPTH` levels down and deeper than before. A restored
 * collection's live collections were at the top level while it was deleted.
 */
async function checkDepth(reader: Overlay, id: Id, parent: Id | null, created: boolean): Promise<void> {
  const limit = MAX_COLLECTION_DEPTH;
  const depth = (await chainDepth(reader, parent, created ? limit : Infinity)) + 1;
  if (created) {
    if (depth > limit) throw tooDeep(id);
    return;
  }
  const record = await reader.get("collection", id);
  const before = record !== undefined && isLive(record) ? await chainDepth(reader, id, Infinity) : 0;
  if (depth <= before) return;
  if (depth + (await height(reader, id)) > limit) throw tooDeep(id);
}

function tooDeep(id: Id): OpError {
  return new OpError("too-deep", `collection ${id} would nest more than ${MAX_COLLECTION_DEPTH} collections deep`);
}

async function chainDepth(reader: Reader, id: Id | null, limit: number): Promise<number> {
  const seen = new Set<Id>();
  let depth = 0;
  for (let at = id; at !== null && depth <= limit && !seen.has(at); depth++) {
    const record = await reader.get("collection", at);
    if (record === undefined || !isLive(record)) break;
    seen.add(at);
    at = record.parent;
  }
  return depth;
}

async function height(reader: Overlay, id: Id): Promise<number> {
  const children = new Map<Id, Id[]>();
  for (const collection of await reader.collections()) {
    if (!isLive(collection) || collection.parent === null) continue;
    const list = children.get(collection.parent);
    if (list === undefined) children.set(collection.parent, [collection.id]);
    else list.push(collection.id);
  }
  const seen = new Set<Id>([id]);
  let level = [id];
  for (let levels = 0; ; levels++) {
    const next: Id[] = [];
    for (const at of level) {
      for (const child of children.get(at) ?? []) {
        if (seen.has(child)) continue;
        seen.add(child);
        next.push(child);
      }
    }
    if (next.length === 0) return levels;
    level = next;
  }
}

function chosen(choices: Choices, members: (field: string) => unknown[]): Patch {
  const result: Patch = {};
  for (const [field, options] of Object.entries(choices)) {
    const held = members(field);
    const picked = options.flatMap((forms) => forms.find((form) => held.includes(form)) ?? []);
    if (picked.length > 0) result[field] = [...new Set(picked)].sort();
  }
  return result;
}

function filterPatch(patch: Patch, keep: (field: string, element: string) => boolean): Patch {
  const result: Patch = {};
  for (const [field, elements] of Object.entries(patch)) {
    const kept = elements.filter((element) => keep(field, element));
    if (kept.length > 0) result[field] = kept;
  }
  return result;
}

/**
 * Writes an op into a copy of the record. A field or set member takes the op's
 * value only if its current stamp is older, so the result doesn't depend on the
 * order ops arrive in. A field kept in the log gets only the stamp.
 */
function applyOp(kind: Kind, current: AnyRecord | undefined, op: LooseOp, stamp: Stamp): LooseRecord {
  const record: LooseRecord =
    current === undefined ? blankRecord(kind, op.id, stamp) : cloneRecord(current as unknown as LooseRecord);
  const specs = fieldSpecs(kind);
  let wrote = false;

  const writeField = (field: string, value: unknown) => {
    const previous = record.stamps[field];
    if (previous !== undefined && previous >= stamp) return;
    if (specs[field]?.inLog !== true) record[field] = copyValue(value);
    record.stamps[field] = stamp;
    wrote = true;
  };

  const writeMembers = (patch: Patch, present: boolean) => {
    for (const [field, elements] of Object.entries(patch)) {
      const memberStamps = new Map(record.memberStamps[field]);
      const members = new Set(record[field] as string[]);
      for (const element of elements) {
        const previous = memberStamps.get(element);
        if (previous !== undefined && previous >= stamp) continue;
        memberStamps.set(element, stamp);
        if (present) members.add(element);
        else members.delete(element);
        wrote = true;
      }
      record.memberStamps[field] = [...memberStamps].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      record[field] = [...members].sort();
    }
  };

  if (setsInLog(op) && (record.erasedBefore === undefined || record.erasedBefore < stamp)) {
    record.erasedBefore = stamp;
    wrote = true;
  }
  switch (op.type) {
    case "create":
      writeField("createdAt", op.createdAt);
      writeField("deleted", false);
      for (const [field, value] of Object.entries(op.set)) writeField(field, value);
      writeMembers(op.add, true);
      break;
    case "update":
      for (const [field, value] of Object.entries(op.set)) writeField(field, value);
      writeMembers(op.add, true);
      writeMembers(op.remove, false);
      break;
    case "delete":
    case "restore":
      writeField("deleted", op.type === "delete");
      break;
  }
  const inLog = inLogFields(kind);
  if (inLog.length > 0) {
    if (!record.deleted) {
      delete record.deletedWithText;
      delete record.removed;
    } else {
      record.removed = record.stamps.deleted as Stamp;
      if (record.stamps.deleted === stamp || ("set" in op && inLog.some((field) => record.stamps[field] === stamp && !sameValue(op.set[field], specs[field]?.initial)))) {
        // The delete that stands, or text that becomes current on a deleted record, starts or keeps the count from that delete.
        record.deletedWithText = record.stamps.deleted as Stamp;
      }
    }
  }
  if (wrote && stamp > record.changed) record.changed = stamp;
  return record;
}

function blankRecord(kind: Kind, id: Id, stamp: Stamp): LooseRecord {
  const record: LooseRecord = { id, createdAt: 0, deleted: false, changed: stamp, stamps: {}, memberStamps: {} };
  for (const [field, fieldSpec] of Object.entries(fieldSpecs(kind))) {
    if (fieldSpec.inLog !== true) record[field] = copyValue(fieldSpec.initial);
  }
  for (const field of Object.keys(SPECS[kind].members)) {
    record[field] = [];
    record.memberStamps[field] = [];
  }
  return record;
}

function cloneRecord(record: LooseRecord): LooseRecord {
  return { ...record, stamps: { ...record.stamps }, memberStamps: { ...record.memberStamps } };
}

function copyValue<T>(value: T): T {
  return typeof value === "object" && value !== null ? (JSON.parse(JSON.stringify(value)) as T) : value;
}

export function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a === "object" && a !== null && typeof b === "object" && b !== null) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return a === b;
}
