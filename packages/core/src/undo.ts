import { applySkipping, asUndo, sameValue, type Applied, type ApplyContext, type Reader } from "./apply.ts";
import { collectionParents } from "./collections.ts";
import type { OpError } from "./errors.ts";
import type { Id } from "./id.ts";
import type { Change, LogEntry, PartStamp } from "./ops.ts";
import { deleteCollectionChanges, foldName } from "./organize.ts";
import { DELETED, stampOf, unwrittenValue, writtenValue } from "./parts.ts";
import { isCreated, isLive, SPECS, type AnyRecord, type Bookmark, type Collection, type Kind, type SavedFilter } from "./records.ts";
import { compareStamps, type Stamp } from "./stamp.ts";

/**
 * Why an undo leaves part of a log entry as it is:
 * - `changed`: a change outside the group wrote that field or member since.
 * - `removed`: the record is deleted, and the undo doesn't restore it.
 * - `collection`: the collection to put a bookmark or collection back into is deleted.
 * - `address`: another live bookmark has the address the undo would restore.
 * - `name`: another live collection shown under the same parent, or another live saved search, would have the name, ignoring case.
 * - `no-inverse`: the entry came from another device, and only the device that made an update keeps the values it replaced.
 * - `text`: the entry set only page text, which undo never restores.
 */
export type SkipReason = "changed" | "removed" | "collection" | "address" | "name" | "no-inverse" | "text";

export interface UndoReader extends Reader {
  /** Tombstones included. */
  bookmarksAtAny(addresses: readonly string[]): Promise<Bookmark[]>;
  bookmarksIn(collection: Id): Promise<Bookmark[]>;
  collections(): Promise<Collection[]>;
  /** Tombstones included. */
  filters(): Promise<SavedFilter[]>;
}

export interface EntryOutcome {
  stamp: Stamp;
  undone: boolean;
  reason?: SkipReason;
}

interface Cover {
  stamps: Stamp[];
  missing: SkipReason;
}

export interface UndoPlan {
  /** The changes, in the order they apply: restores, moves of collections, other updates, re-adds to collections, then deletes. */
  changes: Change[];
  covers: Cover[];
  /** For each change, `true` if it puts parts back and `false` if it deletes a collection the group created. Only the first kind is skipped for the sibling-name rule. */
  reverts: boolean[];
  skipped: Map<Stamp, SkipReason>;
  stamps: Stamp[];
  /** The entries with at least one part an undo can revert or must skip; the others set only page text. */
  counted: Set<Stamp>;
}

export interface UndoResult {
  applied: Applied;
  outcomes: EntryOutcome[];
}

type Fields = Record<string, unknown>;
type Patch = Record<string, string[]>;
interface Loose {
  kind: Kind;
  type: "create" | "update" | "delete" | "restore";
  id: Id;
  set?: Fields;
  add?: Patch;
  remove?: Patch;
}
interface LooseRecord {
  id: Id;
  deleted: boolean;
  stamps: Record<string, Stamp | undefined>;
  memberStamps: Record<string, [string, Stamp][]>;
  [field: string]: unknown;
}

const PHASES = ["restore", "move", "update", "readd", "delete"] as const;
type Phase = (typeof PHASES)[number];

/**
 * Finds which change a part's value comes from. Starting at the part's stamp,
 * the walk follows each undo entry's `restores` to the older stamp, as long as
 * the value the undo wrote equals the older change's. The result is the first
 * stamp the walk can't pass, or `null` when no change wrote the part. Every
 * device with the same entries gets the same result. A pruned entry ends the
 * walk early, which can only keep a group from owning a part.
 */
class Owners {
  readonly #reader: Reader;
  readonly #entries = new Map<Stamp, LogEntry | undefined>();

  constructor(reader: Reader) {
    this.#reader = reader;
  }

  async prefetch(starts: readonly { kind: Kind; id: Id; field: string; element: string | null; stamp: Stamp | null | undefined }[]): Promise<void> {
    let walks = starts.flatMap((start) => (start.stamp == null ? [] : [{ ...start, stamp: start.stamp }]));
    while (walks.length > 0) {
      await this.#load(walks.map((walk) => walk.stamp));
      walks = walks.flatMap((walk) => {
        const restored = stampOf(this.#entries.get(walk.stamp)?.restores, walk.field, walk.element);
        return restored == null || restored >= walk.stamp ? [] : [{ ...walk, stamp: restored }];
      });
    }
  }

  async effective(kind: Kind, id: Id, field: string, element: string | null, stamp: Stamp | null | undefined): Promise<Stamp | null> {
    let at = stamp ?? null;
    while (at !== null) {
      const entry = await this.#entry(at);
      if (entry === undefined || entry.op.kind !== kind || entry.op.id !== id) return at;
      const restored = stampOf(entry.restores, field, element);
      if (restored === undefined || (restored !== null && restored >= at)) return at;
      const written = writtenValue(entry.op, field, element);
      const before = restored === null ? { value: unwrittenValue(kind, field, element) } : await this.#valueAt(kind, id, field, element, restored);
      if (written === undefined || before === undefined || !sameValue(written.value, before.value)) return at;
      at = restored;
    }
    return null;
  }

  async #valueAt(kind: Kind, id: Id, field: string, element: string | null, stamp: Stamp): Promise<{ value: unknown } | undefined> {
    const entry = await this.#entry(stamp);
    if (entry === undefined || entry.op.kind !== kind || entry.op.id !== id) return undefined;
    return writtenValue(entry.op, field, element);
  }

  async #entry(stamp: Stamp): Promise<LogEntry | undefined> {
    if (!this.#entries.has(stamp)) await this.#load([stamp]);
    return this.#entries.get(stamp);
  }

  async #load(stamps: readonly Stamp[]): Promise<void> {
    const missing = [...new Set(stamps)].filter((stamp) => !this.#entries.has(stamp));
    if (missing.length === 0) return;
    const read = await this.#reader.entries(missing);
    missing.forEach((stamp, i) => this.#entries.set(stamp, read[i]));
  }
}

interface PartWork {
  field: string;
  element: string | null;
  touching: LogEntry[];
  current: Stamp | undefined;
}

/**
 * Plans the undo of one group's log entries against the records as they stand.
 * An undo reverts only the parts (a field, a set member, or the `deleted`
 * flag) whose value still comes from the group (see `Owners`), so a later
 * change by the user or a rule is never overwritten. Each reverted part's
 * entry records in `restores` the stamp the part had before the group, which
 * passes ownership back: undoing the newer of two edits lets the older one be
 * undone next.
 *
 * Exceptions: a record the group created is deleted whatever changed since; a
 * collection goes as `deleteCollectionChanges` deletes it; an update from
 * another device has no prior values and doesn't revert; page text never
 * reverts; and an address another live bookmark has isn't restored.
 */
export async function planUndo(reader: UndoReader, entries: readonly LogEntry[]): Promise<UndoPlan> {
  const sorted = [...entries].sort((a, b) => compareStamps(a.stamp, b.stamp));
  const plan: UndoPlan = { changes: [], covers: [], reverts: [], skipped: new Map(), stamps: sorted.map((entry) => entry.stamp), counted: new Set() };
  const phases = new Map<Phase, { changes: Change[]; reverts: boolean[]; cover: Cover; order: Stamp }[]>(PHASES.map((phase) => [phase, []]));
  const skip = (stamps: readonly Stamp[], reason: SkipReason) => {
    for (const stamp of stamps) {
      plan.counted.add(stamp);
      if (!plan.skipped.has(stamp)) plan.skipped.set(stamp, reason);
    }
  };
  const count = (stamps: readonly Stamp[]) => {
    for (const stamp of stamps) plan.counted.add(stamp);
  };
  const add = (phase: Phase, changes: Change[], stamps: Stamp[], missing: SkipReason, reverts = changes.map(() => true)) => {
    count(stamps);
    phases.get(phase)?.push({ changes, reverts, cover: { stamps, missing }, order: stamps.at(-1) as Stamp });
  };
  const stampsOf = (items: readonly LogEntry[]) => items.map((entry) => entry.stamp);

  const byRecord = new Map<string, LogEntry[]>();
  for (const entry of sorted) {
    const key = `${entry.op.kind}:${entry.op.id}`;
    const list = byRecord.get(key);
    if (list === undefined) byRecord.set(key, [entry]);
    else list.push(entry);
  }

  // Collected before any ownership is weighed, so the log entries the walks need are read in batches.
  const work: { kind: Kind; id: Id; record: LooseRecord; usable: LogEntry[]; lifecycle?: PartWork; fields: PartWork[]; members: PartWork[] }[] = [];
  const creates: { kind: Kind; id: Id; record: LooseRecord; stamps: Stamp[] }[] = [];
  for (const list of byRecord.values()) {
    const { kind, id } = (list[0] as LogEntry).op;
    const record = (await reader.get(kind, id)) as unknown as LooseRecord | undefined;
    if (record === undefined || !isCreated(record as unknown as AnyRecord)) {
      skip(stampsOf(list), "removed");
      continue;
    }
    const usable = list.filter((entry) => {
      if (entry.op.type !== "update" || entry.prior !== null) return true;
      skip([entry.stamp], "no-inverse");
      return false;
    });
    if (usable.length === 0) continue;
    if (usable.some((entry) => entry.op.type === "create")) {
      creates.push({ kind, id, record, stamps: stampsOf(usable) });
      continue;
    }
    const lifecycle = usable.filter((entry) => entry.op.type === "delete" || entry.op.type === "restore");
    const updates = usable.filter((entry) => entry.op.type === "update");
    const specs = SPECS[kind].values as Record<string, { inLog?: true }>;
    const fieldNames = [...new Set(updates.flatMap((entry) => Object.keys((entry.op as Loose).set ?? {})))].filter((field) => specs[field]?.inLog !== true).sort();
    const memberStamps = (field: string) => new Map(record.memberStamps[field]);
    work.push({
      kind,
      id,
      record,
      usable,
      ...(lifecycle.length > 0 && { lifecycle: { field: DELETED, element: null, touching: lifecycle, current: record.stamps.deleted } }),
      fields: fieldNames.map((field) => ({ field, element: null, touching: updates.filter((entry) => Object.hasOwn((entry.op as Loose).set ?? {}, field)), current: record.stamps[field] })),
      members: Object.keys(SPECS[kind].members).flatMap((field) => {
        const stamps = memberStamps(field);
        const elements = [...new Set(updates.flatMap((entry) => [...((entry.op as Loose).add?.[field] ?? []), ...((entry.op as Loose).remove?.[field] ?? [])]))].sort();
        return elements.map((element) => ({
          field,
          element,
          touching: updates.filter((entry) => (entry.op as Loose).add?.[field]?.includes(element) || (entry.op as Loose).remove?.[field]?.includes(element)),
          current: stamps.get(element),
        }));
      }),
    });
  }

  const owners = new Owners(reader);
  const before = (part: PartWork) => stampOf((part.touching[0] as LogEntry).prior?.stamps, part.field, part.element);
  await owners.prefetch(
    work.flatMap(({ kind, id, lifecycle, fields, members }) =>
      [...(lifecycle === undefined ? [] : [lifecycle]), ...fields, ...members].flatMap((part) => {
        const own = (part.touching.at(-1) as LogEntry).stamp;
        const walk = (stamp: Stamp | null | undefined) => ({ kind, id, field: part.field, element: part.element, stamp });
        return part.current === own ? [] : [walk(part.current), walk(own)];
      }),
    ),
  );
  const owned = async (kind: Kind, id: Id, part: PartWork): Promise<boolean> => {
    const own = (part.touching.at(-1) as LogEntry).stamp;
    if (part.current === own) return true;
    return (await owners.effective(kind, id, part.field, part.element, part.current)) === (await owners.effective(kind, id, part.field, part.element, own));
  };
  const restoring = (part: PartWork): PartStamp[] => {
    const stamp = before(part);
    return stamp === undefined ? [] : [[part.field, part.element, stamp]];
  };

  const wanted = new Set<string>();
  for (const { kind, record, usable } of work) {
    if (kind !== "bookmark") continue;
    if (record.deleted) wanted.add(record.address as string);
    for (const entry of usable) {
      const prior = entry.prior?.set;
      if (prior !== undefined && Object.hasOwn(prior, "address")) wanted.add(prior.address as string);
    }
  }
  const atAddress = new Map<string, Bookmark[]>();
  for (const bookmark of wanted.size === 0 ? [] : await reader.bookmarksAtAny([...wanted])) {
    atAddress.set(bookmark.address, [...(atAddress.get(bookmark.address) ?? []), bookmark]);
  }
  const claimed = new Set<string>();
  const takeAddress = (address: string, id: Id): boolean => {
    if (claimed.has(address) || (atAddress.get(address) ?? []).some((other) => other.id !== id && isLive(other))) return false;
    claimed.add(address);
    return true;
  };

  let collections: Collection[] | undefined;
  // The live collections this undo deletes. Each goes as a delete takes it, as though the others were gone already:
  // the collections inside it that stay move to its nearest parent that stays.
  const doomed = new Set(creates.filter(({ kind, record }) => kind === "collection" && !record.deleted).map(({ id }) => id));
  let shown: Map<Id, Id | null> | undefined;
  let holders: Set<Id> | undefined;
  for (const { kind, id, record, stamps } of creates) {
    if (record.deleted) {
      count(stamps);
      continue;
    }
    const deletion = asUndo({ kind, type: "delete", id }, [[DELETED, null, null]]);
    if (kind !== "collection") {
      add("delete", [deletion], stamps, "removed");
      continue;
    }
    collections ??= await reader.collections();
    holders ??= new Set(collections.flatMap((collection) => (isLive(collection) && !doomed.has(collection.id) && collection.parent !== null ? [collection.parent] : [])));
    if (!holders.has(id)) {
      const leaving = (await reader.bookmarksIn(id)).flatMap((bookmark): Change[] =>
        isLive(bookmark) && bookmark.collections.includes(id) ? [{ kind: "bookmark", type: "update", id: bookmark.id, remove: { collections: [id] } }] : [],
      );
      add("delete", [...leaving, deletion], stamps, "removed", [...leaving.map(() => false), true]);
      continue;
    }
    shown ??= collectionParents(collections);
    let parent = shown.get(id) ?? null;
    while (parent !== null && doomed.has(parent)) parent = shown.get(parent) ?? null;
    const remaining = collections.flatMap((collection) => (collection.id === id ? [{ ...collection, parent }] : doomed.has(collection.id) ? [] : [collection]));
    const planned = deleteCollectionChanges(id, remaining, await reader.bookmarksIn(id)) ?? [];
    const effects = planned.filter((change) => change.type !== "delete");
    add("delete", [...effects, deletion], stamps, "removed", [...effects.map(() => false), true]);
  }

  for (const { kind, id, record, lifecycle, fields, members } of work) {
    if (lifecycle !== undefined) {
      const stamps = stampsOf(lifecycle.touching);
      const wasDeleted = (lifecycle.touching[0] as LogEntry).op.type === "restore";
      if (!(await owned(kind, id, lifecycle))) skip(stamps, "changed");
      else if (wasDeleted === record.deleted) count(stamps);
      else if (wasDeleted) add("delete", [asUndo({ kind, type: "delete", id }, restoring(lifecycle))], stamps, "removed");
      else if (kind === "bookmark" && !takeAddress(record.address as string, id)) skip(stamps, "address");
      else add("restore", [asUndo({ kind, type: "restore", id }, restoring(lifecycle))], stamps, "removed");
    }

    const set: Fields = {};
    const addPatch: Patch = {};
    const removePatch: Patch = {};
    const restores: PartStamp[] = [];
    const covered: Stamp[] = [];
    for (const part of fields) {
      const { field } = part;
      const stamps = stampsOf(part.touching);
      const prior = (part.touching[0] as LogEntry).prior?.set ?? {};
      if (!Object.hasOwn(prior, field) || !(await owned(kind, id, part))) {
        skip(stamps, "changed");
        continue;
      }
      const target = prior[field];
      if (sameValue(record[field], target)) count(stamps);
      else if (kind === "collection" && field === "parent") add("move", [asUndo({ kind, type: "update", id, set: { parent: target } }, restoring(part))], stamps, "collection");
      else if (kind === "bookmark" && field === "address" && !takeAddress(target as string, id)) skip(stamps, "address");
      else {
        set[field] = target;
        restores.push(...restoring(part));
        covered.push(...stamps);
      }
    }

    for (const part of members) {
      const { field, element } = part as PartWork & { element: string };
      const stamps = stampsOf(part.touching);
      if (!(await owned(kind, id, part))) {
        skip(stamps, "changed");
        continue;
      }
      const first = (part.touching[0] as LogEntry).op as Loose;
      const wasPresent = first.type === "update" && first.remove?.[field]?.includes(element) === true;
      if (wasPresent === (record[field] as string[]).includes(element)) count(stamps);
      else if (wasPresent && kind === "bookmark" && field === "collections") add("readd", [asUndo({ kind, type: "update", id, add: { collections: [element] } }, restoring(part))], stamps, "collection");
      else {
        const patch = wasPresent ? addPatch : removePatch;
        (patch[field] ??= []).push(element);
        restores.push(...restoring(part));
        covered.push(...stamps);
      }
    }

    if (covered.length > 0) {
      const change: Loose = { kind, type: "update", id };
      if (Object.keys(set).length > 0) change.set = set;
      if (Object.keys(addPatch).length > 0) change.add = addPatch;
      if (Object.keys(removePatch).length > 0) change.remove = removePatch;
      add("update", [asUndo(change, restores)], [...new Set(covered)].sort(), "removed");
    }
  }

  const kindOrder: Record<Kind, number> = { collection: 0, bookmark: 1, rule: 2, filter: 3 };
  for (const phase of PHASES) {
    const planned = phases.get(phase) ?? [];
    // Newest first within a phase, as undoing one entry at a time would go; collections before the bookmarks that point at them.
    planned.sort((a, b) => kindOrder[(a.changes.at(-1) as Change).kind] - kindOrder[(b.changes.at(-1) as Change).kind] || compareStamps(b.order, a.order));
    for (const { changes, reverts, cover } of planned) {
      changes.forEach((change, i) => {
        plan.changes.push(change);
        plan.covers.push(cover);
        plan.reverts.push(reverts[i] as boolean);
      });
    }
  }
  return plan;
}

/**
 * Undoes one group with `planUndo`, in one batch. A change that can't apply is
 * skipped and the rest apply. So is a change that would leave two live sibling
 * collections or two saved searches with the same name, ignoring case, weighed
 * after the whole batch. Writes nothing; the caller persists `applied` in one
 * transaction, as one new group.
 */
export async function undoGroup(reader: UndoReader, entries: readonly LogEntry[], context: ApplyContext & { undoes: Id }): Promise<UndoResult> {
  const plan = await planUndo(reader, entries);
  const named = new Set<number>();
  let base: Collection[] | undefined;
  let baseFilters: SavedFilter[] | undefined;
  for (;;) {
    const active = plan.changes.flatMap((_, i) => (named.has(i) ? [] : [i]));
    const { rejected, ...applied } = await applySkipping(
      reader,
      active.map((i) => plan.changes[i] as Change),
      context,
    );
    const written = applied.records.flatMap((item) => (item.kind === "collection" ? [item.record] : []));
    if (written.length > 0) {
      base ??= await reader.collections();
      const culprits = nameCulprits(base, written, active.filter((i) => plan.reverts[i]).map((i) => [i, plan.changes[i] as Change]));
      if (culprits.length > 0) {
        for (const index of culprits) named.add(index);
        continue;
      }
    }
    const filters = applied.records.flatMap((item) => (item.kind === "filter" ? [item.record] : []));
    if (filters.length > 0) {
      baseFilters ??= await reader.filters();
      const culprits = filterNameCulprits(baseFilters, filters, active.filter((i) => plan.reverts[i]).map((i) => [i, plan.changes[i] as Change]));
      if (culprits.length > 0) {
        for (const index of culprits) named.add(index);
        continue;
      }
    }
    const skipped = new Map(plan.skipped);
    const missed = [...rejected.map(({ index, error }) => ({ index: active[index] as number, reason: rejectionReason(error, plan.covers[active[index] as number] as Cover) })), ...[...named].map((index) => ({ index, reason: "name" as const }))];
    for (const { index, reason } of missed) {
      for (const stamp of (plan.covers[index] as Cover).stamps) if (!skipped.has(stamp)) skipped.set(stamp, reason);
    }
    const outcomes = plan.stamps.map((stamp): EntryOutcome => {
      const reason = plan.counted.has(stamp) ? skipped.get(stamp) : "text";
      return reason === undefined ? { stamp, undone: true } : { stamp, undone: false, reason };
    });
    return { applied, outcomes };
  }
}

/**
 * Finds the changes that break the sibling-name rule. Returns the indices of
 * the reverting changes that put a collection beside another with the same
 * folded name where it wasn't before: its restore, move, or rename, or else
 * the restore or delete of its parent, which changes where it shows.
 */
function nameCulprits(before: readonly Collection[], written: readonly Collection[], reverting: readonly [number, Change][]): number[] {
  const replaced = new Map(written.map((collection) => [collection.id, collection]));
  const known = new Set(before.map((collection) => collection.id));
  const after = [...before.map((collection) => replaced.get(collection.id) ?? collection), ...written.filter((collection) => !known.has(collection.id))];
  const buckets = (list: readonly Collection[]) => {
    const parents = collectionParents(list);
    const result = new Map<string, Collection[]>();
    for (const collection of list) {
      if (!parents.has(collection.id)) continue;
      const key = JSON.stringify([parents.get(collection.id) ?? null, foldName(collection.name)]);
      const bucket = result.get(key);
      if (bucket === undefined) result.set(key, [collection]);
      else bucket.push(collection);
    }
    return result;
  };
  const earlier = buckets(before);
  const culprits = new Set<number>();
  const placing = (collection: Collection) =>
    reverting.filter(([, change]) => change.kind === "collection" && change.id === collection.id && (change.type === "restore" || (change.type === "update" && change.set !== undefined && ("name" in change.set || "parent" in change.set))));
  const reshowing = (collection: Collection) =>
    reverting.filter(([, change]) => change.kind === "collection" && change.id === collection.parent && (change.type === "restore" || change.type === "delete"));
  for (const [key, members] of buckets(after)) {
    if (members.length < 2) continue;
    const old = new Set((earlier.get(key) ?? []).map((collection) => collection.id));
    for (const collection of members.filter((member) => !old.has(member.id))) {
      const own = placing(collection);
      for (const [index] of own.length > 0 ? own : reshowing(collection)) culprits.add(index);
    }
  }
  return [...culprits];
}

function filterNameCulprits(before: readonly SavedFilter[], written: readonly SavedFilter[], reverting: readonly [number, Change][]): number[] {
  const replaced = new Map(written.map((filter) => [filter.id, filter]));
  const after = [...before.map((filter) => replaced.get(filter.id) ?? filter), ...written.filter((filter) => !before.some((other) => other.id === filter.id))];
  const named = (list: readonly SavedFilter[]) => {
    const result = new Map<string, Id[]>();
    for (const filter of list) if (isLive(filter)) result.set(foldName(filter.name), [...(result.get(foldName(filter.name)) ?? []), filter.id]);
    return result;
  };
  const earlier = named(before);
  const culprits = new Set<number>();
  for (const [name, ids] of named(after)) {
    if (ids.length < 2) continue;
    const old = new Set(earlier.get(name) ?? []);
    for (const id of ids.filter((one) => !old.has(one))) {
      for (const [index, change] of reverting) {
        if (change.kind === "filter" && change.id === id && (change.type === "restore" || (change.type === "update" && change.set !== undefined && "name" in change.set))) culprits.add(index);
      }
    }
  }
  return [...culprits];
}

function rejectionReason(error: OpError, cover: Cover): SkipReason {
  switch (error.code) {
    case "deleted":
      return "removed";
    case "not-found":
      return cover.missing;
    case "cycle":
    case "too-deep":
      return "changed";
    default:
      throw error;
  }
}
