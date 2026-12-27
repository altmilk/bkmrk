import {
  applyChanges,
  canonicalJson,
  compareStamps,
  createClock,
  createIdGenerator,
  erasedEntry,
  expireText,
  firstStamp,
  GroupFold,
  HISTORY_KEPT_BYTES,
  HISTORY_KEPT_MS,
  idTime,
  inLogStamps,
  isDeviceId,
  isId,
  completes,
  isLive,
  mergeEntries,
  newDeviceId,
  nextDetails,
  pageText,
  pageTexts,
  stampTime,
  TEXT_KEPT_MS,
  undoGroup,
  type Actor,
  type AnyRecord,
  type Applied,
  type ApplyOptions,
  type Bookmark,
  type BookmarkDetails,
  type PatternRow,
  type Change,
  type Collection,
  type DeviceId,
  type GroupInfo,
  type HistoryItem,
  type Id,
  type ImportReader,
  type Kind,
  type LinkFilterStatus,
  type LinkRow,
  type LinkSets,
  KINDS,
  type LogEntry,
  type RandomSource,
  type LocalReader,
  type RecordOf,
  type RecordReader,
  type Rule,
  type SavedFilter,
  type Stamp,
  type Store,
  type Stored,
  type SyncedEntry,
  type Undone,
  type UndoReader,
  type WallClock,
} from "@bkmrk/core";
import { Dexie, type Collection as DexieCollection, type Table, type Transaction } from "dexie";
import { createDatabase, LOG_BYTES_KEY, TABLES, type ChangeRow, type Database, type DetailsRow, type ImageRow, type MetaRow, type StagedText, type StoredImage } from "./database.ts";

/** Changes `IndexedDbStore.applyStaged` applies at a time, so a batch holds at most 200 bookmarks' page text. */
const STAGED_BATCH = 200;

export interface StoreReader extends RecordReader, ImportReader {
  /** Every entry's kind when `stamp` is `undefined`. */
  kindsWrittenAfter(stamp: Stamp | undefined): Promise<Set<Kind>>;
  /** In the order of `stamps`; `undefined` for a stamp the log no longer holds. */
  entries(stamps: readonly Stamp[]): Promise<(LogEntry | undefined)[]>;
  /** Tombstones included. */
  filters(): Promise<SavedFilter[]>;
}

export interface OpenOptions {
  now?: WallClock;
  random?: RandomSource;
}

const DEVICE_KEY = "device";
/** The `meta` row that holds when `expireText` last finished, in milliseconds since the Unix epoch. */
const EXPIRY_KEY = "textExpired";

/** The `meta` row that holds whether saves store thumbnails: `false` turns them off, and any other value leaves them on. */
export const THUMBNAILS_KEY = "thumbnails";

export const EXPIRY_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** The `meta` row that holds when `pruneLog` last pruned the groups older than `HISTORY_KEPT_MS`, in milliseconds since the Unix epoch. */
const PRUNED_KEY = "logPruned";
const RECEIPTS_KEY = "receipts";
const RECEIPTS_KEPT = 50;
const RECEIPT_KEPT_MS = 60 * 60_000;

interface Receipt {
  key: string;
  at: number;
  value: unknown;
}

const HORIZON_KEY = "horizon";

export const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * What `pruneLog` has removed: `stamp` is the newest `last` of every group
 * it removed, so the log holds every entry stamped after it; `window` is the
 * newest `last` of the groups it removed as older than `HISTORY_KEPT_MS`, and
 * `rule` and `user` are those of the rules' and the user's groups it removed
 * to stay within `HISTORY_KEPT_BYTES`.
 */
interface Horizon {
  stamp: Stamp;
  window?: Stamp;
  rule?: Stamp;
  user?: Stamp;
}

/** Limits on one `pruneLog` transaction. It removes whole groups, always at least one, so it can go past them. */
export interface PruneOptions {
  keptMs?: number;
  keptBytes?: number;
  batchEntries?: number;
  batchBytes?: number;
  keep?: readonly Id[];
}

/** Opens or creates the database `name`. The first open picks the device id; later opens read it. */
export async function openStore(name: string, options: OpenOptions = {}): Promise<IndexedDbStore> {
  const now = options.now ?? (() => Date.now());
  const random = options.random ?? ((bytes) => crypto.getRandomValues(bytes));
  const db = createDatabase(name);
  await db.open();
  try {
    const device = await db.transaction("rw", db.meta, async (tx) => {
      const meta = tx.table<MetaRow, string>("meta");
      const stored = (await meta.get(DEVICE_KEY))?.value;
      if (isDeviceId(stored)) return stored;
      const created = newDeviceId(random);
      await meta.put({ key: DEVICE_KEY, value: created });
      return created;
    });
    return new IndexedDbStore(db, device, now, random);
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * A store in IndexedDB. Each write runs in one read-write transaction over the
 * records, the log, and the group summaries. Every page and worker of the
 * extension can hold its own store on the same database: each transaction
 * starts its clock from the newest stamp in the log, and IndexedDB runs
 * overlapping read-write transactions one at a time, so no two stores issue
 * the same stamp.
 */
export class IndexedDbStore implements Store {
  readonly newId: () => Id;
  readonly #now: WallClock;

  constructor(
    readonly db: Database,
    readonly device: DeviceId,
    now: WallClock,
    random: RandomSource,
  ) {
    this.#now = now;
    this.newId = createIdGenerator(now, random);
  }

  get<K extends Kind>(kind: K, id: Id): Promise<RecordOf<K> | undefined> {
    return this.db.table<RecordOf<K>, Id>(TABLES[kind]).get(id);
  }

  getMany<K extends Kind>(kind: K, ids: readonly Id[]): Promise<(RecordOf<K> | undefined)[]> {
    return this.db.table<RecordOf<K>, Id>(TABLES[kind]).bulkGet([...ids]);
  }

  bookmarksAt(address: string): Promise<Bookmark[]> {
    return this.db.bookmarks.where("address").equals(address).toArray();
  }

  bookmarksTagged(tag: string): Promise<Bookmark[]> {
    return this.db.bookmarks.where("tags").equals(tag).toArray();
  }

  bookmarksIn(collection: Id): Promise<Bookmark[]> {
    return this.db.bookmarks.where("collections").equals(collection).toArray();
  }

  collections(): Promise<Collection[]> {
    return this.db.collections.toArray();
  }

  filters(): Promise<SavedFilter[]> {
    return this.db.filters.toArray();
  }

  text(id: Id): Promise<string | undefined> {
    return this.#transaction("r", async (tx) => {
      const tables = reader(tx);
      const bookmark = await tables.get("bookmark", id);
      return bookmark === undefined ? undefined : pageText(tables, bookmark);
    });
  }

  texts(options: { after?: Id | undefined; limit: number }): Promise<{ bookmark: Bookmark; text: string; details?: BookmarkDetails }[]> {
    return this.#transaction("r", async (tx) => {
      const table = tx.table<Bookmark, Id>(TABLES.bookmark);
      const range = options.after === undefined ? table.toCollection() : table.where(":id").above(options.after);
      return withTexts(tx, await range.limit(options.limit).toArray());
    });
  }

  images(ids: readonly Id[]): Promise<(ImageRow | undefined)[]> {
    return this.db.images.bulkGet([...ids]);
  }

  /** Stores images only while the bookmark is live and its address is still `address`, and a thumbnail only while thumbnails are on. Resolves with what it stored. */
  writeImages(id: Id, address: string, images: { icon?: StoredImage; thumbnail?: StoredImage }): Promise<{ icon: boolean; thumbnail: boolean }> {
    const db = this.db;
    return db.transaction("rw", [db.bookmarks, db.images, db.meta], async () => {
      const none = { icon: false, thumbnail: false };
      const bookmark = await db.bookmarks.get(id);
      if (bookmark === undefined || !isLive(bookmark) || bookmark.address !== address) return none;
      const thumbnail = images.thumbnail !== undefined && (await db.meta.get(THUMBNAILS_KEY))?.value !== false;
      const icon = images.icon !== undefined;
      if (!icon && !thumbnail) return none;
      const row: ImageRow = (await db.images.get(id)) ?? { id };
      if (icon) row.icon = images.icon as StoredImage;
      if (thumbnail) row.thumbnail = images.thumbnail as StoredImage;
      await db.images.put(row);
      return { icon, thumbnail };
    });
  }

  removeThumbnail(id: Id): Promise<boolean> {
    const db = this.db;
    return db.transaction("rw", db.images, async () => {
      const row = await db.images.get(id);
      if (row?.thumbnail === undefined) return false;
      delete row.thumbnail;
      if (row.icon === undefined) await db.images.delete(id);
      else await db.images.put(row);
      return true;
    });
  }

  async thumbnails(): Promise<boolean> {
    return (await this.db.meta.get(THUMBNAILS_KEY))?.value !== false;
  }

  async setThumbnails(on: boolean): Promise<void> {
    await this.db.meta.put({ key: THUMBNAILS_KEY, value: on });
  }

  async logPosition(): Promise<Stamp | undefined> {
    return (await this.db.log.orderBy(":id").lastKey()) as Stamp | undefined;
  }

  textsOf(ids: readonly Id[]): Promise<{ bookmark: Bookmark; text: string; details?: BookmarkDetails }[]> {
    return this.#transaction("r", async (tx) => {
      const found = await tx.table<Bookmark, Id>(TABLES.bookmark).bulkGet([...ids]);
      return withTexts(
        tx,
        found.filter((bookmark) => bookmark !== undefined),
      );
    });
  }

  detailsOf(ids: readonly Id[]): Promise<{ bookmark: Bookmark; details?: BookmarkDetails }[]> {
    const db = this.db;
    return db.transaction("r", [db.bookmarks, db.details], async () => {
      const [bookmarks, rows] = await Promise.all([db.bookmarks.bulkGet([...ids]), db.details.bulkGet([...ids])]);
      return bookmarks.flatMap((bookmark, i) => {
        if (bookmark === undefined) return [];
        const details = rows[i]?.details;
        return [{ bookmark, ...(details !== undefined && { details }) }];
      });
    });
  }

  patterns(): Promise<PatternRow[]> {
    return this.db.patterns.toArray();
  }

  pattern(host: string): Promise<PatternRow | undefined> {
    return this.db.patterns.get(host);
  }

  async putPattern(row: PatternRow): Promise<void> {
    await this.db.patterns.put(row);
  }

  removePattern(host: string): Promise<boolean> {
    const db = this.db;
    return db.transaction("rw", [db.patterns], async () => {
      if ((await db.patterns.get(host)) === undefined) return false;
      await db.patterns.delete(host);
      return true;
    });
  }

  linkRows(ids: readonly Id[]): Promise<(LinkRow | undefined)[]> {
    return this.db.links.bulkGet([...ids]);
  }

  /** Skips link states recorded for an address the bookmark no longer has. `cut` names the states that held more than `limit`. */
  linkSets(statuses: readonly LinkFilterStatus[] = ["broken", "moved"], limit = 50_000): Promise<LinkSets> {
    const db = this.db;
    return db.transaction("r", [db.links, db.bookmarks], async () => {
      const sets: Record<LinkFilterStatus, Id[]> = { broken: [], moved: [] };
      const cut: LinkFilterStatus[] = [];
      for (const status of statuses) {
        const found: Id[] = [];
        const keys = await db.links.where("status").equals(status).primaryKeys();
        for (let at = 0; at < keys.length && found.length <= limit; at += 1000) {
          const part = keys.slice(at, at + 1000);
          const [rows, bookmarks] = await Promise.all([db.links.bulkGet(part), db.bookmarks.bulkGet(part)]);
          for (const [i, row] of rows.entries()) {
            const bookmark = bookmarks[i];
            if (row !== undefined && row.status === status && bookmark !== undefined && isLive(bookmark) && bookmark.address === row.address) found.push(row.id);
          }
        }
        if (found.length > limit) cut.push(status);
        sets[status] = found.slice(0, limit);
      }
      return cut.length === 0 ? sets : { ...sets, cut };
    });
  }

  details(ids: readonly Id[]): Promise<(DetailsRow | undefined)[]> {
    return this.db.details.bulkGet([...ids]);
  }

  /** Stores details only while the bookmark is live and its address is still `address`. Resolves with `undefined` when it stored none. */
  writeDetails(id: Id, address: string, details: BookmarkDetails, now: number): Promise<DetailsRow | undefined> {
    const db = this.db;
    return db.transaction("rw", [db.bookmarks, db.details, db.changes], async () => {
      const bookmark = await db.bookmarks.get(id);
      if (bookmark === undefined || !isLive(bookmark) || bookmark.address !== address) return undefined;
      const row: DetailsRow = { id, details: nextDetails(details, (await db.details.get(id))?.details, now), readAt: now };
      await db.details.put(row);
      await db.changes.add({ bookmarks: [id], collections: false });
      return row;
    });
  }

  removeDetails(id: Id): Promise<boolean> {
    const db = this.db;
    return db.transaction("rw", [db.details, db.changes], async () => {
      if ((await db.details.get(id)) === undefined) return false;
      await db.details.delete(id);
      await db.changes.add({ bookmarks: [id], collections: false });
      return true;
    });
  }

  apply(changes: readonly Change[], options: ApplyOptions): Promise<Stored> {
    return this.applyPlanned(async () => changes, options);
  }

  applyPlanned(plan: (reader: StoreReader) => Promise<readonly Change[]>, options: ApplyOptions): Promise<Stored> {
    return this.#transaction("rw", async (tx) => {
      const changes = await plan(recordReader(tx));
      const applied = await this.#compute(tx, changes, options);
      return write(tx, applied);
    });
  }

  /**
   * Applies an import in one transaction and one group, reading page text from
   * the `staged` rows of `session` a batch at a time, so memory holds one
   * batch's text. The result's `entries` are empty for the same reason. Deletes
   * the session's rows. `receipt.value()` is stored in the same transaction, so
   * a caller that lost the reply can learn from `receipt` what the write did.
   */
  applyStaged(
    plan: (reader: StoreReader) => Promise<{ changes: readonly Change[]; staged: ReadonlyMap<Id, number>; details?: ReadonlyMap<Id, BookmarkDetails> }>,
    session: string,
    options: ApplyOptions,
    receipt?: { key: string; value: () => unknown },
  ): Promise<Stored & { detailed: Id[] }> {
    const db = this.db;
    const tables = [db.bookmarks, db.collections, db.rules, db.filters, db.log, db.groups, db.changes, db.logState, db.staged, db.details, db.links, ...(receipt === undefined ? [] : [db.meta])];
    return db.transaction("rw", tables, async (tx) => {
      const { changes, staged, details } = await plan(recordReader(tx));
      const created = new Set(changes.flatMap((change) => (change.kind === "bookmark" && change.type === "create" ? [change.id] : [])));
      const readAt = this.#now();
      const group = options.group ?? this.newId();
      const fold = new GroupFold(group);
      const records: Applied["records"] = [];
      const superseded: Stamp[] = [];
      for (let start = 0; start < changes.length; start += STAGED_BATCH) {
        const batch = changes.slice(start, start + STAGED_BATCH);
        const keys = batch.flatMap((change) => (change.kind === "bookmark" && change.type === "create" && staged.has(change.id) ? [[session, staged.get(change.id) as number] as [string, number]] : []));
        const texts = new Map((await tx.table<StagedText, [string, number]>("staged").bulkGet(keys)).flatMap((row) => (row === undefined ? [] : [[row.index, row.text] as const])));
        const filled = batch.map((change): Change => {
          if (change.kind !== "bookmark" || change.type !== "create") return change;
          const text = texts.get(staged.get(change.id) as number);
          return text === undefined || text === "" ? change : { ...change, set: { ...change.set, text } };
        });
        const applied = await this.#compute(tx, filled, { ...options, group });
        await writeBatch(tx, applied);
        // The changes row `writeBatch` added names each created bookmark, so the index reads its details too.
        const rows = applied.records.flatMap(({ kind, record }): DetailsRow[] => {
          const found = kind === "bookmark" && created.has(record.id) ? details?.get(record.id) : undefined;
          return found === undefined ? [] : [{ id: record.id, details: found, readAt }];
        });
        if (rows.length > 0) await tx.table<DetailsRow, Id>("details").bulkPut(rows);
        for (const entry of applied.entries) fold.add(entry);
        records.push(...applied.records);
        superseded.push(...(applied.superseded ?? []));
      }
      await tx.table<StagedText, [string, number]>("staged").where("[session+index]").between([session, Dexie.minKey], [session, Dexie.maxKey]).delete();
      const detailed: Id[] = [];
      for (const [id, found] of details ?? []) {
        if (created.has(id)) continue;
        const bookmark = await tx.table<Bookmark, Id>(TABLES.bookmark).get(id);
        if (bookmark === undefined || !isLive(bookmark)) continue;
        const before = (await tx.table<DetailsRow, Id>("details").get(id))?.details;
        if (before !== undefined && !completes(found, before)) continue;
        await tx.table<DetailsRow, Id>("details").put({ id, details: found, readAt });
        detailed.push(id);
      }
      if (detailed.length > 0) await tx.table<ChangeRow, number>("changes").add({ bookmarks: detailed, collections: false });
      if (receipt !== undefined) {
        const kept = ((await tx.table<MetaRow, string>("meta").get(RECEIPTS_KEY))?.value as Receipt[] | undefined) ?? [];
        const now = this.#now();
        const receipts = [...kept.filter((each) => each.key !== receipt.key && each.at > now - RECEIPT_KEPT_MS && each.at <= now), { key: receipt.key, at: now, value: receipt.value() }];
        await tx.table<MetaRow, string>("meta").put({ key: RECEIPTS_KEY, value: receipts.slice(-RECEIPTS_KEPT) });
      }
      if (records.length === 0) return { records, entries: [], erased: [], groups: [], detailed };
      const info = await fold.finish((kind, id) => tx.table<AnyRecord, Id>(TABLES[kind]).get(id));
      const groups = tx.table<GroupInfo, Id>("groups");
      const before = await groups.get(info.id);
      await groups.put(info);
      await addBytes(tx, info.bytes - (before?.bytes ?? 0));
      await dropSuperseded(tx, superseded);
      return { records, entries: [], erased: [], groups: [info], detailed };
    });
  }

  async receipt(key: string): Promise<unknown> {
    const now = this.#now();
    const kept = ((await this.db.meta.get(RECEIPTS_KEY))?.value as Receipt[] | undefined) ?? [];
    return kept.find((each) => each.key === key && each.at > now - RECEIPT_KEPT_MS && each.at <= now)?.value;
  }

  async dropStaged(session?: string): Promise<void> {
    const staged = this.db.staged;
    if (session === undefined) await staged.clear();
    else await staged.where("[session+index]").between([session, Dexie.minKey], [session, Dexie.maxKey]).delete();
  }

  /** Calls `body` with a reader over one read transaction; `body` must wait on nothing but its reader. */
  read<T>(body: (reader: StoreReader) => Promise<T>): Promise<T> {
    return this.#transaction("r", (tx) => body(recordReader(tx)));
  }

  preview(changes: readonly Change[], options: ApplyOptions): Promise<Applied> {
    return this.#transaction("r", (tx) => this.#compute(tx, changes, options));
  }

  merge(entries: readonly SyncedEntry[]): Promise<Stored> {
    return this.#transaction("rw", async (tx) => {
      const applied = await mergeEntries(reader(tx), entries, { now: this.#now });
      // The log holds the entry a record names for its page text until a newer one supersedes it, so this is a fault.
      for (const stamp of applied.missing ?? []) console.error(`merging: log entry ${stamp}, which held page text, is missing; it counts as erased`);
      await withoutSpentText(tx, applied);
      return write(tx, applied);
    });
  }

  undo(group: Id, options: { actor: Actor; redo: boolean }): Promise<Undone> {
    return this.#transaction("rw", async (tx): Promise<Undone> => {
      const groups = tx.table<GroupInfo, Id>("groups");
      const named = await groups.get(group);
      if (named === undefined) return { status: (await removal(tx, group)) ?? "missing" };
      const root = named.root === named.id ? named : await groups.get(named.root);
      // A root that names a group the log removed may itself undo it, so nothing tells whether its action stands.
      if (root !== undefined && root.undoes !== null && (await groups.get(root.undoes)) === undefined) {
        const gone = await removal(tx, root.undoes);
        if (gone !== undefined) return { status: gone };
      }
      const tipped = (await tip(tx, named.root)) ?? named;
      if ((tipped.depth % 2 === 1) === options.redo) {
        if (!tipped.undoable) return { status: "not-undoable" };
        const result = await this.#undoGroup(tx, tipped, options);
        return { status: "done", redo: options.redo, target: tipped, stored: await write(tx, result.applied), outcomes: result.outcomes };
      }
      // The chain stands as asked, but parts can still be in the other state: an undo reverts what the chain's root
      // still owns, and a redo what the chain's newest undo still owns. Only when nothing reverts is it `already`.
      const other = options.redo ? await newestUndo(tx, named.root) : root;
      if (other === undefined && !options.redo) return { status: (await removal(tx, named.root)) ?? "already" };
      if (other === undefined || !other.undoable) return { status: "already" };
      const result = await this.#undoGroup(tx, other, options);
      if (result.applied.entries.length === 0) return { status: "already" };
      return { status: "done", redo: options.redo, target: other, stored: await write(tx, result.applied), outcomes: result.outcomes };
    });
  }

  async #undoGroup(tx: Transaction, target: GroupInfo, options: { actor: Actor }) {
    const entries = await tx.table<LogEntry, Stamp>("log").where("group").equals(target.id).toArray();
    const last = (await tx.table<LogEntry, Stamp>("log").orderBy(":id").lastKey()) as Stamp | undefined;
    const clock = createClock(this.device, this.#now, last);
    return undoGroup(await undoReader(tx, entries), entries, { clock, now: this.#now, actor: options.actor, group: this.newId(), undoes: target.id });
  }

  /**
   * Deletes the details, images, and link states of removed bookmarks that the
   * text's expiry doesn't reach, such as one removed without page text or one
   * whose `deletedWithText` a merge cleared.
   */
  async #expireRemoved(due: Stamp, batch: number): Promise<void> {
    const db = this.db;
    for (const table of [db.details, db.images, db.links] as Table<{ id: Id }, Id>[]) {
      let after: Id | undefined;
      for (;;) {
        const done = await db.transaction("rw", [db.bookmarks, table, db.changes], async () => {
          const ids = await (after === undefined ? table.toCollection() : table.where(":id").above(after)).limit(batch).primaryKeys();
          const bookmarks = await db.bookmarks.bulkGet(ids);
          const expired = ids.filter((_, i) => {
            const removed = bookmarks[i]?.removed;
            return bookmarks[i] === undefined || (removed !== undefined && removed < due);
          });
          if (expired.length > 0) {
            await table.bulkDelete(expired);
            if (table === db.details) await db.changes.add({ bookmarks: expired, collections: false });
          }
          return ids;
        });
        if (done.length < batch) break;
        after = done.at(-1);
      }
    }
  }

  /**
   * Erases the page text, images, details, and link states of bookmarks deleted
   * at least `TEXT_KEPT_MS` ago, one transaction per batch, unless a run finished
   * less than `EXPIRY_INTERVAL_MS` ago. Resolves with the number of bookmarks
   * whose text it erased and when the next run is due, in milliseconds since the
   * Unix epoch.
   */
  async expireText(options: { batch?: number } = {}): Promise<{ bookmarks: number; next: number }> {
    const batch = options.batch ?? 200;
    const now = this.#now();
    const last = (await this.db.meta.get(EXPIRY_KEY))?.value;
    if (typeof last === "number" && last <= now && now - last < EXPIRY_INTERVAL_MS) return { bookmarks: 0, next: last + EXPIRY_INTERVAL_MS };
    // Below the first stamp of the millisecond after the cutoff: every delete at least `TEXT_KEPT_MS` old.
    const due = firstStamp(Math.max(0, now - TEXT_KEPT_MS + 1));
    const db = this.db;
    let bookmarks = 0;
    for (;;) {
      const done = await db.transaction("rw", [db.bookmarks, db.collections, db.rules, db.filters, db.log, db.groups, db.changes, db.images, db.details, db.links, db.logState], async (tx) => {
        const found = await tx.table<Bookmark, Id>(TABLES.bookmark).where("deletedWithText").below(due).limit(batch).toArray();
        const applied = await expireText(reader(tx), found, now);
        await write(tx, applied);
        const expired = applied.records.map((item) => item.record.id);
        await tx.table<ImageRow, Id>("images").bulkDelete(expired);
        await tx.table<DetailsRow, Id>("details").bulkDelete(expired);
        await tx.table<LinkRow, Id>("links").bulkDelete(expired);
        return { found: found.length, written: applied.records.length };
      });
      bookmarks += done.written;
      if (done.found < batch || done.written === 0) break;
    }
    await this.#expireRemoved(due, batch);
    await db.meta.put({ key: EXPIRY_KEY, value: now });
    return { bookmarks, next: now + EXPIRY_INTERVAL_MS };
  }

  /**
   * Removes the log's oldest groups: once per `PRUNE_INTERVAL_MS`, those older
   * than `keptMs`; and, while the log holds more than `keptBytes`, the rules'
   * groups oldest first, then the user's.
   *
   * Entries that hold a bookmark's page text stay, without a summary. The newest
   * group of the user and of each rule stays, so its change can be undone and the
   * log keeps its newest stamp, which the clock starts from. It writes no
   * `changes` row, since no record or page text changes.
   */
  async pruneLog(options: PruneOptions = {}): Promise<{ groups: number; entries: number }> {
    const keptMs = options.keptMs ?? HISTORY_KEPT_MS;
    const keptBytes = options.keptBytes ?? HISTORY_KEPT_BYTES;
    const budget = { entries: options.batchEntries ?? 2000, bytes: options.batchBytes ?? 8 * 1024 * 1024 };
    const now = this.#now();
    const db = this.db;
    const removed = { groups: 0, entries: 0 };
    const pinned = new Set(options.keep);
    const pass = async (pick: (tx: Transaction, keep: (info: GroupInfo) => Promise<boolean>) => Promise<GroupInfo[]>, capped: boolean) => {
      for (;;) {
        const done = await db.transaction("rw", [db.log, db.groups, db.logState, db.bookmarks], async (tx) => {
          const newest = newestOfActor(tx);
          const picked = await pick(tx, async (info) => pinned.has(info.id) || (await newest(info)));
          return picked.length === 0 ? undefined : { groups: picked.length, entries: await removeGroups(tx, picked, capped) };
        });
        if (done === undefined) return;
        removed.groups += done.groups;
        removed.entries += done.entries;
      }
    };
    const last = (await db.meta.get(PRUNED_KEY))?.value;
    if (!(typeof last === "number" && last <= now && now - last < PRUNE_INTERVAL_MS)) {
      // The window ends `keptMs` before the previous pass, or before now when the clock reads earlier, so a clock
      // set ahead for one pass prunes nothing more than that pass would have; the first pass prunes nothing.
      if (typeof last === "number") {
        const cutoff = firstStamp(Math.max(0, Math.min(now, last) - keptMs));
        await pass((tx, keep) => {
          const groups = tx.table<GroupInfo, Id>("groups");
          return pickGroups((after) => (after === undefined ? groups.where("last").below(cutoff) : groups.where("last").between(after.last, cutoff, false, false)), keep, budget);
        }, false);
      }
      await db.meta.put({ key: PRUNED_KEY, value: now });
    }
    await pass(async (tx, keep) => {
      const over = (await logBytes(tx)) - keptBytes;
      if (over <= 0) return [];
      const groups = tx.table<GroupInfo, Id>("groups");
      for (const type of ["rule", "user"] as const) {
        const picked = await pickGroups((after) => groups.where("[actor.type+last]").between([type, after?.last ?? Dexie.minKey], [type, Dexie.maxKey], false, true), keep, budget, over);
        if (picked.length > 0) return picked;
      }
      return [];
    }, true);
    return removed;
  }

  history(options: { before?: Stamp; limit: number; record?: Id }): Promise<{ items: HistoryItem[]; more: boolean; dropped?: "rule" | "user" }> {
    const db = this.db;
    const since = this.#now() - HISTORY_KEPT_MS;
    return db.transaction("r", [db.groups, db.log, db.logState], async (tx) => {
      const groups = tx.table<GroupInfo, Id>("groups");
      const { before, limit, record } = options;
      let rows: GroupInfo[];
      if (record !== undefined) {
        const keys = (await tx.table("log").where("[op.id+group]").between([record, Dexie.minKey], [record, Dexie.maxKey]).keys()) as unknown as [Id, Id][];
        const found = await groups.bulkGet([...new Set(keys.map(([, id]) => id))]);
        rows = found
          .filter((row): row is GroupInfo => row !== undefined && (before === undefined || row.last < before))
          .sort((a, b) => compareStamps(b.last, a.last))
          .slice(0, limit + 1);
      } else {
        rows = await (before === undefined ? groups.orderBy("last") : groups.where("last").below(before)).reverse().limit(limit + 1).toArray();
      }
      const shown = rows.slice(0, limit);
      const tips = new Map<Id, GroupInfo>();
      for (const row of shown) if (!tips.has(row.root)) tips.set(row.root, (await tip(tx, row.root)) ?? row);
      const horizon = await readHorizon(tx);
      const recent = (stamp: Stamp | undefined) => stamp !== undefined && stampTime(stamp) > since;
      const dropped = recent(horizon?.user) ? "user" : recent(horizon?.rule) ? "rule" : undefined;
      return { items: shown.map((group) => ({ group, tip: tips.get(group.root) as GroupInfo })), more: rows.length > limit, ...(dropped !== undefined && { dropped }) };
    });
  }

  groupInfo(group: Id): Promise<GroupInfo | undefined> {
    return this.db.groups.get(group);
  }

  groupEntries(group: Id, options: { offset: number; limit: number }): Promise<LogEntry[]> {
    return this.db.log.where("group").equals(group).offset(options.offset).limit(options.limit).toArray();
  }

  log(options: { after?: Stamp; limit?: number } = {}): Promise<LogEntry[]> {
    const entries = options.after === undefined ? this.db.log.toCollection() : this.db.log.where(":id").above(options.after);
    return (options.limit === undefined ? entries : entries.limit(options.limit)).toArray();
  }

  group(group: Id): Promise<LogEntry[]> {
    return this.db.log.where("group").equals(group).toArray();
  }

  close(): void {
    this.db.close();
  }

  #transaction<T>(mode: "r" | "rw", body: (tx: Transaction) => Promise<T>): Promise<T> {
    const db = this.db;
    return db.transaction(mode, [db.bookmarks, db.collections, db.rules, db.filters, db.log, db.groups, db.changes, db.images, db.details, db.links, db.logState], body);
  }

  async #compute(tx: Transaction, changes: readonly Change[], options: ApplyOptions): Promise<Applied> {
    const last = (await tx.table<LogEntry, Stamp>("log").orderBy(":id").lastKey()) as Stamp | undefined;
    const clock = createClock(this.device, this.#now, last);
    return applyChanges(reader(tx), changes, {
      clock,
      now: this.#now,
      actor: options.actor,
      group: options.group ?? this.newId(),
      ...(options.imported !== undefined && { imported: options.imported }),
    });
  }
}

async function withTexts(tx: Transaction, bookmarks: Bookmark[]): Promise<{ bookmark: Bookmark; text: string; details?: BookmarkDetails }[]> {
  const texts = await pageTexts(reader(tx), bookmarks);
  const details = await tx.table<DetailsRow, Id>("details").bulkGet(bookmarks.map((bookmark) => bookmark.id));
  return bookmarks.map((bookmark, i) => {
    const found = details[i]?.details;
    return { bookmark, text: texts[i] as string, ...(found !== undefined && { details: found }) };
  });
}

function recordReader(tx: Transaction): StoreReader {
  const bookmarks = () => tx.table<Bookmark, Id>(TABLES.bookmark);
  return {
    kindsWrittenAfter: (stamp) => kindsWrittenAfter(tx, stamp),
    entries: (stamps) => tx.table<LogEntry, Stamp>("log").bulkGet([...stamps]),
    get: <K extends Kind>(kind: K, id: Id) => tx.table<RecordOf<K>, Id>(TABLES[kind]).get(id),
    bookmarksAt: (address: string) => bookmarks().where("address").equals(address).toArray(),
    bookmarksTagged: (tag: string) => bookmarks().where("tags").equals(tag).toArray(),
    bookmarksIn: (collection: Id) => bookmarks().where("collections").equals(collection).toArray(),
    collections: () => tx.table<Collection, Id>(TABLES.collection).toArray(),
    bookmarksAtAny: (addresses: readonly string[]) => bookmarks().where("address").anyOf([...addresses]).toArray(),
    tagInUse: async (tag: string) => (await bookmarks().where("tags").equals(tag).filter(isLive).first()) !== undefined,
    detailed: async (ids: readonly Id[]) => new Set((await tx.table<DetailsRow, Id>("details").bulkGet([...ids])).flatMap((row) => (row === undefined ? [] : [row.id]))),
    rules: () => tx.table<Rule, Id>(TABLES.rule).toArray(),
    filters: () => tx.table<SavedFilter, Id>(TABLES.filter).toArray(),
  };
}

function reader(tx: Transaction): LocalReader {
  return {
    get: <K extends Kind>(kind: K, id: Id) => tx.table<RecordOf<K>, Id>(TABLES[kind]).get(id),
    entries: (stamps: readonly Stamp[]) => tx.table<LogEntry, Stamp>("log").bulkGet([...stamps]),
    collections: () => tx.table<Collection, Id>(TABLES.collection).toArray(),
  };
}

async function readHorizon(tx: Transaction): Promise<Horizon | undefined> {
  return (await tx.table<MetaRow, string>("logState").get(HORIZON_KEY))?.value as Horizon | undefined;
}

/**
 * Why the log holds no group with id `group`, or `undefined` when `pruneLog`
 * can't have removed it. Compares by time: a group id holds the time its write
 * started, which comes before its stamps.
 */
async function removal(tx: Transaction, group: Id): Promise<"expired" | "dropped" | undefined> {
  if (!isId(group)) return undefined;
  const horizon = await readHorizon(tx);
  const time = idTime(group);
  if (horizon === undefined || time > stampTime(horizon.stamp)) return undefined;
  return horizon.window !== undefined && time <= stampTime(horizon.window) ? "expired" : "dropped";
}

/** Returns every kind when `pruneLog` removed a group with an entry after `stamp`, since the log can't tell what that group changed. */
export async function kindsWrittenAfter(tx: Transaction, stamp: Stamp | undefined): Promise<Set<Kind>> {
  const horizon = await readHorizon(tx);
  if (horizon !== undefined && (stamp === undefined || stamp < horizon.stamp)) return new Set(KINDS);
  const log = tx.table<LogEntry, Stamp>("log");
  const kinds = new Set<Kind>();
  await (stamp === undefined ? log.toCollection() : log.where(":id").above(stamp)).each((entry) => void kinds.add(entry.op.kind));
  return kinds;
}

function chain(tx: Transaction, root: Id) {
  return tx.table<GroupInfo, Id>("groups").where("[root+last]").between([root, Dexie.minKey], [root, Dexie.maxKey]);
}

function tip(tx: Transaction, root: Id): Promise<GroupInfo | undefined> {
  return chain(tx, root).last();
}

function newestUndo(tx: Transaction, root: Id): Promise<GroupInfo | undefined> {
  return chain(tx, root)
    .reverse()
    .filter((group) => group.depth % 2 === 1)
    .first();
}

async function undoReader(tx: Transaction, entries: readonly LogEntry[]): Promise<UndoReader> {
  const base = reader(tx);
  const read = new Map<string, AnyRecord | undefined>();
  for (const kind of Object.keys(TABLES) as Kind[]) {
    const ids = [...new Set(entries.filter((entry) => entry.op.kind === kind).map((entry) => entry.op.id))];
    if (ids.length === 0) continue;
    const found = await tx.table<AnyRecord, Id>(TABLES[kind]).bulkGet(ids);
    ids.forEach((id, i) => read.set(`${kind}:${id}`, found[i]));
  }
  return {
    get: <K extends Kind>(kind: K, id: Id) => {
      const key = `${kind}:${id}`;
      return read.has(key) ? Promise.resolve(read.get(key) as RecordOf<K> | undefined) : base.get(kind, id);
    },
    entries: base.entries,
    bookmarksAtAny: (addresses) => tx.table<Bookmark, Id>(TABLES.bookmark).where("address").anyOf([...addresses]).toArray(),
    bookmarksIn: (collection) => tx.table<Bookmark, Id>(TABLES.bookmark).where("collections").equals(collection).toArray(),
    collections: () => tx.table<Collection, Id>(TABLES.collection).toArray(),
    filters: () => tx.table<SavedFilter, Id>(TABLES.filter).toArray(),
  };
}

/**
 * Writes a batch and the summaries of its entries' groups. A summary depends
 * on the group its entries undo (`GroupFold.finish`), so the summaries of
 * groups that undo a changed one are made again, and so on down. Every device
 * then has the same summaries whatever order entries arrive in.
 */
async function write(tx: Transaction, applied: Applied): Promise<Stored> {
  await writeBatch(tx, applied);
  if (applied.entries.length === 0) return { ...applied, groups: [] };
  const groups = await summarizeGroups(tx, applied.entries);
  await dropSuperseded(tx, applied.superseded);
  return { ...applied, groups };
}

/**
 * Writes a batch's records, log entries, and `changes` row. Deletes the images
 * and details of bookmarks whose address now names another page (`samePage`),
 * and the link state of every bookmark whose address changed.
 */
async function writeBatch(tx: Transaction, applied: Applied): Promise<void> {
  const { moved, readdressed } = await movedBookmarks(tx, applied);
  if (readdressed.length > 0) await tx.table<LinkRow, Id>("links").bulkDelete(readdressed);
  for (const kind of Object.keys(TABLES) as Kind[]) {
    const records = applied.records.filter((written) => written.kind === kind).map((written) => written.record);
    if (records.length > 0) await tx.table(TABLES[kind]).bulkPut(records);
  }
  if (moved.length > 0) {
    await tx.table<ImageRow, Id>("images").bulkDelete(moved);
    await tx.table<DetailsRow, Id>("details").bulkDelete(moved);
  }
  const log = tx.table<LogEntry, Stamp>("log");
  if (applied.erased.length > 0) await log.bulkPut(applied.erased);
  const ops = [...applied.records.map(({ kind, record }) => ({ kind, id: record.id })), ...[...applied.entries, ...applied.erased].map((entry) => entry.op)];
  const row: ChangeRow = { bookmarks: [...new Set(ops.filter((op) => op.kind === "bookmark").map((op) => op.id))], collections: ops.some((op) => op.kind === "collection") };
  if (row.bookmarks.length > 0 || row.collections) await tx.table<ChangeRow, number>("changes").add(row);
  if (applied.entries.length > 0) await log.bulkAdd(applied.entries);
}

async function summarizeGroups(tx: Transaction, entries: readonly LogEntry[]): Promise<GroupInfo[]> {
  const log = tx.table<LogEntry, Stamp>("log");
  const groups = tx.table<GroupInfo, Id>("groups");
  const batch = new Map<Id, LogEntry[]>();
  for (const entry of entries) {
    const list = batch.get(entry.group);
    if (list === undefined) batch.set(entry.group, [entry]);
    else list.push(entry);
  }
  const lookup = (kind: Kind, id: Id) => tx.table<AnyRecord, Id>(TABLES[kind]).get(id);
  const written = new Map<Id, GroupInfo>();
  const summarize = async (id: Id, entries: readonly LogEntry[]): Promise<GroupInfo> => {
    const fold = new GroupFold(id);
    for (const entry of entries) fold.add(entry);
    const claim = fold.undoes;
    const info = claim === null ? undefined : (written.get(claim) ?? (await groups.get(claim)));
    return fold.finish(lookup, info === undefined ? undefined : { info, entries: await log.where("group").equals(info.id).toArray() });
  };
  const horizon = await readHorizon(tx);
  // In order of each group's oldest entry in the batch, so a group comes before an undo of it.
  for (const [id, list] of [...batch].sort(([, a], [, b]) => compareStamps((a[0] as LogEntry).stamp, (b[0] as LogEntry).stamp))) {
    // A group that already has entries, from an earlier merge or an earlier batch with the same group, is summarized again from all of them.
    // So is one with an entry `pruneLog` could have removed the summary of, which can leave entries that hold page text.
    const whole = (await groups.get(id)) !== undefined || (horizon !== undefined && (list[0] as LogEntry).stamp <= horizon.stamp);
    written.set(id, await summarize(id, whole ? await log.where("group").equals(id).toArray() : list));
  }
  const changed = [...written.keys()];
  while (changed.length > 0) {
    const id = changed.shift() as Id;
    const stored = (await groups.where("undoes").equals(id).primaryKeys()) as Id[];
    const dependents = new Set([...stored, ...[...written.values()].filter((info) => info.undoes === id).map((info) => info.id)]);
    for (const dependent of dependents) {
      const known = written.get(dependent) ?? (await groups.get(dependent));
      const again = await summarize(dependent, await log.where("group").equals(dependent).toArray());
      if (known !== undefined && canonicalJson(known) === canonicalJson(again)) continue;
      written.set(dependent, again);
      changed.push(dependent);
    }
  }
  const infos = [...written.values()];
  const before = await groups.bulkGet(infos.map((info) => info.id));
  await groups.bulkPut(infos);
  await addBytes(tx, infos.reduce((sum, info, i) => sum + info.bytes - (before[i]?.bytes ?? 0), 0));
  return [...batch.keys()].map((id) => written.get(id) as GroupInfo);
}

/**
 * Clears the `deletedWithText` a merge sets on a bookmark that has no page text
 * left to expire. A merge sets it when it brings back a delete that `pruneLog`
 * removed after the text expired.
 */
async function withoutSpentText(tx: Transaction, applied: Applied): Promise<void> {
  const counting = applied.records.filter((written) => written.kind === "bookmark" && (written.record as Bookmark).deletedWithText !== undefined).map((written) => written.record as Bookmark);
  if (counting.length === 0) return;
  const stored = await tx.table<Bookmark, Id>(TABLES.bookmark).bulkGet(counting.map((record) => record.id));
  const batch = new Map([...applied.entries, ...applied.erased].map((entry) => [entry.stamp, entry]));
  const log = tx.table<LogEntry, Stamp>("log");
  for (const [i, record] of counting.entries()) {
    if (stored[i]?.deletedWithText === record.deletedWithText) continue;
    const named = inLogStamps("bookmark", record);
    const logged = await log.bulkGet(named);
    const holders = named.map((stamp, j) => batch.get(stamp) ?? logged[j]);
    if (holders.every((holder) => holder === undefined || erasedEntry(holder) === undefined)) delete record.deletedWithText;
  }
}

/** Deletes superseded entries whose group has no summary: `pruneLog` kept them only for the page text they held. */
async function dropSuperseded(tx: Transaction, superseded: readonly Stamp[] | undefined): Promise<void> {
  if (superseded === undefined || superseded.length === 0) return;
  const log = tx.table<LogEntry, Stamp>("log");
  const entries = (await log.bulkGet([...superseded])).filter((entry): entry is LogEntry => entry !== undefined);
  if (entries.length === 0) return;
  const rows = await tx.table<GroupInfo, Id>("groups").bulkGet(entries.map((entry) => entry.group));
  const gone = entries.filter((_, i) => rows[i] === undefined).map((entry) => entry.stamp);
  if (gone.length > 0) await log.bulkDelete(gone);
}


async function addBytes(tx: Transaction, delta: number): Promise<void> {
  if (delta === 0) return;
  await tx.table<MetaRow, string>("logState").put({ key: LOG_BYTES_KEY, value: (await logBytes(tx)) + delta });
}

async function logBytes(tx: Transaction): Promise<number> {
  const value = (await tx.table<MetaRow, string>("logState").get(LOG_BYTES_KEY))?.value;
  return typeof value === "number" ? value : 0;
}

function newestOfActor(tx: Transaction): (info: GroupInfo) => Promise<boolean> {
  const groups = tx.table<GroupInfo, Id>("groups");
  const newest = new Map<string, Promise<Id | undefined>>();
  return async (info) => {
    const { actor } = info;
    const key = actor.type === "rule" ? actor.rule : actor.type;
    let found = newest.get(key);
    if (found === undefined) {
      const range = actor.type === "rule" ? groups.where("[actor.rule+last]").between([actor.rule, Dexie.minKey], [actor.rule, Dexie.maxKey]) : groups.where("[actor.type+last]").between([actor.type, Dexie.minKey], [actor.type, Dexie.maxKey]);
      found = range.last().then((row) => row?.id);
      newest.set(key, found);
    }
    return (await found) === info.id;
  };
}

async function pickGroups(
  page: (after: GroupInfo | undefined) => DexieCollection<GroupInfo, Id>,
  keep: (info: GroupInfo) => Promise<boolean>,
  budget: { entries: number; bytes: number },
  need = Infinity,
): Promise<GroupInfo[]> {
  const picked: GroupInfo[] = [];
  let entries = 0;
  let bytes = 0;
  for (let after: GroupInfo | undefined; ; ) {
    const rows = await page(after).limit(PICK_PAGE).toArray();
    for (const info of rows) {
      if (await keep(info)) continue;
      if (picked.length > 0 && (entries + info.entries > budget.entries || bytes + info.bytes > budget.bytes)) return picked;
      picked.push(info);
      entries += info.entries;
      bytes += info.bytes;
      if (bytes >= need) return picked;
    }
    if (rows.length < PICK_PAGE) return picked;
    after = rows.at(-1);
  }
}

const PICK_PAGE = 200;

/**
 * Removes `picked` groups. An entry a bookmark names for its page text stays,
 * without `prior`, which only an undo of its group reads. `prior` isn't synced,
 * so a merged copy still matches.
 */
async function removeGroups(tx: Transaction, picked: readonly GroupInfo[], capped: boolean): Promise<number> {
  const log = tx.table<LogEntry, Stamp>("log");
  const stamps = (await log.where("group").anyOf(picked.map((info) => info.id)).primaryKeys()) as Stamp[];
  const held = new Set((await tx.table<Bookmark, Id>(TABLES.bookmark).where("stamps.text").anyOf(stamps).keys()) as Stamp[]);
  const gone = stamps.filter((stamp) => !held.has(stamp));
  await log.bulkDelete(gone);
  const stripped = (await log.bulkGet([...held])).flatMap((entry) => (entry === undefined || entry.prior === null ? [] : [{ ...entry, prior: null }]));
  if (stripped.length > 0) await log.bulkPut(stripped);
  await tx.table<GroupInfo, Id>("groups").bulkDelete(picked.map((info) => info.id));
  await addBytes(tx, -picked.reduce((sum, info) => sum + info.bytes, 0));
  const horizon: Horizon = { ...(await readHorizon(tx)) } as Horizon;
  for (const info of picked) {
    if (horizon.stamp === undefined || horizon.stamp < info.last) horizon.stamp = info.last;
    const key = capped ? info.actor.type : "window";
    if (horizon[key] === undefined || (horizon[key] as Stamp) < info.last) horizon[key] = info.last;
  }
  await tx.table<MetaRow, string>("logState").put({ key: HORIZON_KEY, value: horizon });
  return gone.length;
}

/** Ignores the query and the fragment, so a rule that strips tracking parameters keeps the page. */
function samePage(a: string, b: string): boolean {
  if (a === b) return true;
  if (!URL.canParse(a) || !URL.canParse(b)) return false;
  const [from, to] = [new URL(a), new URL(b)];
  return from.protocol === to.protocol && from.host === to.host && from.pathname === to.pathname;
}

async function movedBookmarks(tx: Transaction, applied: Applied): Promise<{ moved: Id[]; readdressed: Id[] }> {
  const addressed = new Set(applied.entries.flatMap(({ op }) => (op.kind === "bookmark" && op.type === "update" && op.set.address !== undefined ? [op.id] : [])));
  if (addressed.size === 0) return { moved: [], readdressed: [] };
  const records = applied.records.flatMap((written) => (written.kind === "bookmark" && addressed.has(written.record.id) ? [written.record] : []));
  const stored = await tx.table<Bookmark, Id>(TABLES.bookmark).bulkGet(records.map((record) => record.id));
  const moved: Id[] = [];
  const readdressed: Id[] = [];
  records.forEach((record, i) => {
    const before = stored[i];
    if (before === undefined || before.address === record.address) return;
    readdressed.push(record.id);
    if (!samePage(before.address, record.address)) moved.push(record.id);
  });
  return { moved, readdressed };
}
