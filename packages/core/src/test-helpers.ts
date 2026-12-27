import { applyChanges, canonicalJson, expireText, mergeEntries, pageText, type Applied, type Reader } from "./apply.ts";
import { createIdGenerator, type Id, type RandomSource } from "./id.ts";
import type { Actor, Change, LogEntry, SyncedEntry } from "./ops.ts";
import type { Calendar } from "./query.ts";
import { isLive, type AnyRecord, type Bookmark, type Collection, type Kind, type RecordOf, type Rule, type SavedFilter } from "./records.ts";
import { compareStamps, createClock, type DeviceId, type Stamp } from "./stamp.ts";
import { TOP_LEVEL, type ImportFolder, type ImportItem, type ImportSource, type ParsedImport } from "./import-model.ts";
import type { ImportReader } from "./import-plan.ts";
import type { RecordReader } from "./store.ts";
import { undoGroup, type UndoReader, type UndoResult } from "./undo.ts";

export function seededRandom(seed: number): { bytes: RandomSource; int(below: number): number } {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return {
    bytes(array) {
      for (let i = 0; i < array.length; i++) array[i] = Math.floor(next() * 256);
    },
    int: (below) => Math.floor(next() * below),
  };
}

export function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("expected a value");
  return value;
}

export function strictlyIncreasing(values: readonly string[]): boolean {
  return values.every((value, i) => i === 0 || must(values[i - 1]) < value);
}

export function shuffled<T>(items: readonly T[], int: (below: number) => number): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = int(i + 1);
    [result[i], result[j]] = [must(result[j]), must(result[i])];
  }
  return result;
}

export const deviceA = "aaaaaaaaaaaaaaaa" as DeviceId;
export const deviceB = "bbbbbbbbbbbbbbbb" as DeviceId;
export const deviceC = "cccccccccccccccc" as DeviceId;

export class Replica implements Reader, RecordReader, UndoReader, ImportReader {
  readonly records = new Map<string, AnyRecord>();
  readonly log: LogEntry[] = [];
  readonly #byStamp = new Map<Stamp, LogEntry>();
  #members: Map<Id, string[]> | undefined;
  time = Date.UTC(2026, 0, 1);
  readonly newId: () => Id;
  readonly withDetails = new Set<Id>();

  constructor(
    readonly device: DeviceId,
    seed = 1,
  ) {
    this.newId = createIdGenerator(() => this.time, seededRandom(seed).bytes);
  }

  async get<K extends Kind>(kind: K, id: Id): Promise<RecordOf<K> | undefined> {
    return this.records.get(`${kind}:${id}`) as RecordOf<K> | undefined;
  }

  async entries(stamps: readonly Stamp[]): Promise<(LogEntry | undefined)[]> {
    return stamps.map((stamp) => this.#byStamp.get(stamp));
  }

  async bookmarksAt(address: string): Promise<Bookmark[]> {
    return this.bookmarksAtAny([address]);
  }

  async bookmarksTagged(tag: string): Promise<Bookmark[]> {
    return [...this.records.values()].filter((record): record is Bookmark => "tags" in record && record.tags.includes(tag));
  }

  async bookmarksAtAny(addresses: readonly string[]): Promise<Bookmark[]> {
    const wanted = new Set(addresses);
    return [...this.records.values()].filter((record): record is Bookmark => "address" in record && wanted.has(record.address));
  }

  async bookmarksIn(collection: Id): Promise<Bookmark[]> {
    if (this.#members === undefined) {
      this.#members = new Map();
      for (const [key, record] of this.records) {
        if (!("collections" in record)) continue;
        for (const id of record.collections) {
          const keys = this.#members.get(id);
          if (keys === undefined) this.#members.set(id, [key]);
          else keys.push(key);
        }
      }
    }
    return (this.#members.get(collection) ?? []).flatMap((key) => {
      const record = this.records.get(key) as Bookmark;
      return record.collections.includes(collection) ? [record] : [];
    });
  }

  async collections(): Promise<Collection[]> {
    return [...this.records.entries()].filter(([key]) => key.startsWith("collection:")).map(([, record]) => record as Collection);
  }

  async tagInUse(tag: string): Promise<boolean> {
    return (await this.bookmarksTagged(tag)).some(isLive);
  }

  async rules(): Promise<Rule[]> {
    return [...this.records.entries()].filter(([key]) => key.startsWith("rule:")).map(([, record]) => record as Rule);
  }

  async filters(): Promise<SavedFilter[]> {
    return [...this.records.entries()].filter(([key]) => key.startsWith("filter:")).map(([, record]) => record as SavedFilter);
  }

  async detailed(ids: readonly Id[]): Promise<Set<Id>> {
    return new Set(ids.filter((id) => this.withDetails.has(id)));
  }

  group(group: Id): LogEntry[] {
    return this.log.filter((entry) => entry.group === group);
  }

  async expireText(): Promise<Applied> {
    const bookmarks = [...this.records.entries()].filter(([key]) => key.startsWith("bookmark:")).map(([, record]) => record as Bookmark);
    return this.commit(await expireText(this, bookmarks, this.time));
  }

  async undo(target: Id, actor: Actor = { type: "user" }): Promise<UndoResult & { group: Id }> {
    const group = this.newId();
    const clock = createClock(this.device, () => this.time, this.log.at(-1)?.stamp);
    const result = await undoGroup(this, this.group(target), { clock, now: () => this.time, actor, group, undoes: target });
    this.commit(result.applied);
    return { ...result, group };
  }

  bookmark(id: Id): RecordOf<"bookmark"> {
    return must(this.records.get(`bookmark:${id}`) as RecordOf<"bookmark"> | undefined);
  }

  text(id: Id): Promise<string> {
    return pageText(this, this.bookmark(id));
  }

  commit(applied: Applied): Applied {
    this.#members = undefined;
    for (const { kind, record } of applied.records) this.records.set(`${kind}:${record.id}`, record);
    for (const entry of applied.entries) this.#byStamp.set(entry.stamp, entry);
    this.log.push(...applied.entries);
    for (const entry of applied.erased) {
      const i = this.log.findIndex((logged) => logged.stamp === entry.stamp);
      if (i === -1) throw new Error(`erased entry ${entry.stamp} isn't in the log`);
      this.log[i] = entry;
      this.#byStamp.set(entry.stamp, entry);
    }
    this.log.sort((a, b) => compareStamps(a.stamp, b.stamp));
    return applied;
  }

  plan(changes: readonly Change[], actor: Actor = { type: "user" }, group = this.newId(), imported?: ImportSource): Promise<Applied> {
    const clock = createClock(this.device, () => this.time, this.log.at(-1)?.stamp);
    return applyChanges(this, changes, { clock, now: () => this.time, actor, group, ...(imported && { imported }) });
  }

  async apply(changes: readonly Change[], actor: Actor = { type: "user" }, group?: Id, imported?: ImportSource): Promise<Applied> {
    return this.commit(await this.plan(changes, actor, group, imported));
  }

  async merge(entries: readonly SyncedEntry[]): Promise<Applied> {
    return this.commit(await mergeEntries(this, entries, { now: () => this.time }));
  }

  /** Compares equal across replicas. Leaves out `prior`, which differs between the device that made a change and the ones that merged it. */
  snapshot(): string {
    const records = [...this.records.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
    return canonicalJson({ records, log: synced(this.log) });
  }
}

export function synced(entries: readonly LogEntry[]): SyncedEntry[] {
  return entries.map(({ v, stamp, group, actor, op, undoes, restores, imported, erased }) => ({
    v,
    stamp,
    group,
    actor,
    op,
    ...(undoes !== undefined && { undoes }),
    ...(restores !== undefined && { restores }),
    ...(imported !== undefined && { imported }),
    ...(erased === true && { erased }),
  }));
}

export function folderPath(folders: readonly ImportFolder[], index: number): string[] {
  const names: string[] = [];
  for (let at = index; at !== TOP_LEVEL; at = (folders[at] as ImportFolder).parent) names.push((folders[at] as ImportFolder).name);
  return names.reverse();
}

export function folderPaths(parsed: ParsedImport): string[][] {
  return parsed.folders.map((_, index) => folderPath(parsed.folders, index));
}

export type PathItem = Omit<ImportItem, "folders"> & { folders: string[][] };

export function pathItems(parsed: ParsedImport): PathItem[] {
  return parsed.items.map((item) => ({ ...item, folders: item.folders.map((index) => folderPath(parsed.folders, index)) }));
}

export function parsedFromPaths(items: readonly PathItem[], fields: Partial<Omit<ParsedImport, "items" | "folders">> & { extra?: string[][] } = {}): ParsedImport {
  const { extra = [], ...rest } = fields;
  const folders: ImportFolder[] = [];
  const known = new Map<string, number>();
  const index = (path: readonly string[]): number => {
    let at = TOP_LEVEL;
    path.forEach((name, depth) => {
      const key = JSON.stringify(path.slice(0, depth + 1));
      let found = known.get(key);
      if (found === undefined) {
        folders.push({ name, parent: at });
        found = folders.length - 1;
        known.set(key, found);
      }
      at = found;
    });
    return at;
  };
  for (const path of extra) index(path);
  const converted = items.map((item): ImportItem => ({ ...item, folders: item.folders.map(index) }));
  return { format: "html", source: "file", folders, flattened: 0, rules: [], searches: [], unreadable: 0, ...rest, items: converted };
}

/**
 * Log entries of `depth` nested collections, deeper than local changes may
 * nest. Each move comes from a replica that holds only the two collections it
 * joins, so the limit doesn't stop it.
 */
export async function deepChain(depth: number, device: DeviceId = deviceB): Promise<{ entries: SyncedEntry[]; ids: Id[] }> {
  const origin = new Replica(device, 7);
  const ids = Array.from({ length: depth }, () => origin.newId());
  await origin.apply(ids.map((id, i) => ({ kind: "collection", type: "create", id, set: { name: `Level ${i + 1}` } })));
  const creates = synced(origin.log);
  const moves: SyncedEntry[] = [];
  for (let i = 1; i < depth; i++) {
    const scratch = new Replica(device, 8);
    scratch.time = origin.time + i;
    await scratch.merge(creates.filter((entry) => entry.op.id === ids[i - 1] || entry.op.id === ids[i]));
    await scratch.apply([{ kind: "collection", type: "update", id: ids[i] as Id, set: { parent: ids[i - 1] as Id } }]);
    moves.push(...synced(scratch.log).filter((entry) => entry.op.type === "update"));
  }
  return { entries: [...creates, ...moves], ids };
}

/** A local time the zone skips moves forward by the skipped span, and one it repeats reads as the first, as `Date` does. */
export function zoneCalendar(timeZone: string): Calendar {
  const format = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
  const parts = (time: number) => {
    const found = Object.fromEntries(format.formatToParts(time).map((part) => [part.type, Number(part.value)]));
    return { year: must(found["year"]), month: must(found["month"]) - 1, day: must(found["day"]), hours: must(found["hour"]), minutes: must(found["minute"]), seconds: must(found["second"]), ms: ((time % 1000) + 1000) % 1000 };
  };
  const offset = (time: number) => {
    const at = parts(time);
    return Date.UTC(at.year, at.month, at.day, at.hours, at.minutes, at.seconds, at.ms) - time;
  };
  return {
    parts,
    time(year, month, day, hours = 0, minutes = 0, seconds = 0, ms = 0) {
      const wall = new Date(0);
      wall.setUTCFullYear(year, month, day);
      wall.setUTCHours(hours, minutes, seconds, ms);
      const local = wall.getTime();
      const before = offset(local - 86_400_000);
      if (offset(local - before) === before) return local - before;
      const after = offset(local - before);
      return offset(local - after) === after ? local - after : local - before;
    },
  };
}

/**
 * A clock a test controls. Each read advances it by `step` milliseconds; after
 * `expiresAfter` reads it jumps ahead by `expiredAt`, past every deadline by
 * default. `reads` counts the deadline checks the code made.
 */
export class TestClock {
  reads = 0;
  readonly #step: number;
  readonly #expiresAfter: number;
  readonly #expiredAt: number;

  constructor({ step = 0, expiresAfter = Number.POSITIVE_INFINITY, expiredAt = Number.POSITIVE_INFINITY }: { step?: number; expiresAfter?: number; expiredAt?: number } = {}) {
    this.#step = step;
    this.#expiresAfter = expiresAfter;
    this.#expiredAt = expiredAt;
  }

  readonly now = (): number => {
    const read = this.reads++;
    return (read >= this.#expiresAfter ? this.#expiredAt : 0) + read * this.#step;
  };
}

/** Node and browsers both provide it; core's types hold neither. */
declare const performance: { now(): number };

const cpuUsage = (globalThis as { process?: { cpuUsage?: () => { user: number; system: number } } }).process?.cpuUsage;

/** Milliseconds of CPU time where Node counts it, since other processes and CPU quotas stretch wall time. */
function clock(): number {
  if (cpuUsage === undefined) return performance.now();
  const { user, system } = cpuUsage();
  return (user + system) / 1000;
}

/**
 * How much longer `large` takes than `small`, from the fastest of `runs` runs
 * of each, taken in turns so both see the same load. When `large` holds four
 * times as much, linear work gives about 4 and quadratic work about 16.
 */
export function growth(small: () => unknown, large: () => unknown, runs = 9): Promise<number> {
  return preparedGrowth(() => small, () => large, runs);
}

export async function preparedGrowth(small: () => Promise<() => unknown> | (() => unknown), large: () => Promise<() => unknown> | (() => unknown), runs = 9): Promise<number> {
  const fastest = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  for (let run = 0; run < runs; run++) {
    for (const [i, prepare] of [small, large].entries()) {
      const work = await prepare();
      const started = clock();
      await work();
      fastest[i] = Math.min(fastest[i] as number, clock() - started);
    }
  }
  return (fastest[1] as number) / Math.max(fastest[0] as number, 0.01);
}
