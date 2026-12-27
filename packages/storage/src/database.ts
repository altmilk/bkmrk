import { entryBytes, erasedEntry, GroupFold, supersedesInLog, type Bookmark, type BookmarkDetails, type Collection, type GroupInfo, type Id, type Kind, type LinkRow, type LogEntry, type PatternRow, type Rule, type SavedFilter, type Stamp } from "@bkmrk/core";
import { Dexie, type EntityTable, type Table, type Transaction } from "dexie";

export interface MetaRow {
  key: string;
  value: unknown;
}

/**
 * One write transaction that changed what the search index holds. `seq` grows
 * in commit order with every write, including rewrites in place that add no
 * log entry, such as expired page text.
 */
export interface ChangeRow {
  seq?: number;
  bookmarks: Id[];
  collections: boolean;
  /** Random, set as the row is added: a database that lost its last writes gives their numbers out again. */
  mark?: string;
}

/** An icon or a thumbnail as stored: bytes the extension encoded itself, never a page's own bytes. */
export interface StoredImage {
  blob: Blob;
  width: number;
  height: number;
  /** Milliseconds since the Unix epoch. */
  capturedAt: number;
}

/** The icon and the thumbnail of one bookmark, outside its record: no log entry, undo, export, or search index holds them. */
export interface ImageRow {
  id: Id;
  icon?: StoredImage;
  thumbnail?: StoredImage;
}

/**
 * The typed details of one bookmark, outside its record: no log entry, undo,
 * or history holds them. A write adds a `changes` row, since the search index
 * holds their text. `readAt` is in milliseconds since the Unix epoch.
 */
export interface DetailsRow {
  id: Id;
  details: BookmarkDetails;
  readAt: number;
}

/** Page text an import holds until its commit, so the background doesn't keep it in memory. The commit deletes its session's rows. */
export interface StagedText {
  session: string;
  index: number;
  text: string;
}

export type Database = Dexie & {
  bookmarks: EntityTable<Bookmark, "id">;
  collections: EntityTable<Collection, "id">;
  rules: EntityTable<Rule, "id">;
  filters: EntityTable<SavedFilter, "id">;
  log: Table<LogEntry, Stamp>;
  meta: EntityTable<MetaRow, "key">;
  groups: EntityTable<GroupInfo, "id">;
  changes: EntityTable<ChangeRow, "seq">;
  images: EntityTable<ImageRow, "id">;
  details: EntityTable<DetailsRow, "id">;
  patterns: EntityTable<PatternRow, "host">;
  links: EntityTable<LinkRow, "id">;
  logState: EntityTable<MetaRow, "key">;
  staged: Table<StagedText, [string, number]>;
};

/**
 * The `logState` row that holds the sum of every group's `bytes`. `logState`
 * is apart from `meta` so that transactions on `meta` and writes of records
 * never hold each other back.
 */
export const LOG_BYTES_KEY = "bytes";

export const TABLES = { bookmark: "bookmarks", collection: "collections", rule: "rules", filter: "filters" } as const satisfies Record<Kind, string>;

export function createDatabase(name: string): Database {
  const db = new Dexie(name) as Database;
  db.version(1).stores({
    // `changed` indexes each record's newest stamp. A merged entry older than
    // that stamp can still change a field, and leaves `changed` as it is.
    bookmarks: "id, createdAt, changed",
    collections: "id",
    rules: "id",
    // The primary key orders the log; `group` finds every entry of one action or rule run.
    // Log entries hold page text, so reading bookmark rows never reads it.
    // Only the entry that set a bookmark's current text holds it (`SyncedEntry.erased`).
    log: "stamp, group",
    meta: "key",
  });
  db.version(2).stores({ bookmarks: "id, createdAt, changed, address" });
  db.version(3).stores({ cache: "key" });
  db.version(4).stores({ bookmarks: "id, createdAt, changed, address, *tags, *collections" });
  db.version(5)
    .stores({
      // `[op.id+group]` lists the groups that changed one record from the index alone, without reading entries.
      log: "stamp, group, [op.id+group]",
      // One summary per group of the log, written with its entries: `last` orders the history,
      // and `[root+last]` finds the newest group of a chain of undos.
      groups: "id, last, [root+last]",
    })
    .upgrade((tx) => buildGroups(tx));
  // `undoes` finds the groups whose summaries depend on a group's, to summarize them again when it changes.
  db.version(6)
    .stores({ groups: "id, last, [root+last], undoes" })
    .upgrade((tx) => buildGroups(tx));
  // `deletedWithText` lists the deleted bookmarks whose page text `IndexedDbStore.expireText` hasn't erased yet;
  // a live bookmark has no key in it. Groups that set only page text get their own actions.
  db.version(7)
    .stores({ bookmarks: "id, createdAt, changed, address, *tags, *collections, deletedWithText" })
    .upgrade(async (tx) => {
      await eraseSupersededText(tx);
      await buildGroups(tx);
    });
  // The search index keeps its files in OPFS, not in the `cache` table.
  db.version(8).stores({ cache: null });
  // Every write adds a `changes` row; the search index catches up on the rows after the `seq` its state covers
  // and deletes the rows that the state before it covered.
  db.version(9).stores({ changes: "++seq" });
  db.version(10).stores({ filters: "id" });
  db.version(11).stores({ images: "id" });
  // `IndexedDbStore.pruneLog` lists the user's or the rules' groups oldest first through `[actor.type+last]`, finds
  // each rule's newest group through `[actor.rule+last]`, and the entries that hold page text through `stamps.text`.
  db.version(12)
    .stores({
      bookmarks: "id, createdAt, changed, address, *tags, *collections, deletedWithText, stamps.text",
      groups: "id, last, [root+last], undoes, [actor.type+last], [actor.rule+last]",
      logState: "key",
    })
    .upgrade((tx) => countBytes(tx));
  // `removed` lists the removed bookmarks by the stamp of their delete, for the manager's Removed view; a live bookmark
  // has no key in it. `staged` holds the page text of imports that wait for their commit.
  db.version(13)
    .stores({ bookmarks: "id, createdAt, changed, address, *tags, *collections, deletedWithText, stamps.text, removed", staged: "[session+index]" })
    .upgrade((tx) =>
      tx
        .table<Bookmark, Id>("bookmarks")
        .toCollection()
        .modify((bookmark) => {
          if (bookmark.deleted && bookmark.stamps.deleted !== undefined) bookmark.removed = bookmark.stamps.deleted;
        }),
    );
  db.version(14).stores({ details: "id" });
  db.version(15).stores({ patterns: "host" });
  // Each bookmark's link state on this device, outside the log: `due` orders the checks, `status` finds the broken and moved ones.
  db.version(16).stores({ links: "id, due, status" });
  db.changes.hook("creating", (_seq, row) => {
    row.mark = crypto.randomUUID();
  });
  return db;
}

async function buildGroups(tx: Transaction): Promise<void> {
  const log = tx.table<LogEntry, Stamp>("log");
  const folds = new Map<Id, GroupFold>();
  await log.each((entry) => {
    let fold = folds.get(entry.group);
    if (fold === undefined) folds.set(entry.group, (fold = new GroupFold(entry.group)));
    fold.add(entry);
  });
  const lookup = (kind: Kind, id: Id) => tx.table(TABLES[kind]).get(id);
  const infos = new Map<Id, GroupInfo>();
  // Maps keep insertion order, which is the order of each group's oldest entry, and a linked undo is newer than every entry of its group.
  for (const [id, fold] of folds) {
    const info = fold.undoes === null ? undefined : infos.get(fold.undoes);
    const target = info === undefined ? undefined : { info, entries: await log.where("group").equals(info.id).toArray() };
    infos.set(id, await fold.finish(lookup, target));
  }
  await tx.table<GroupInfo, Id>("groups").bulkPut([...infos.values()]);
}

async function countBytes(tx: Transaction): Promise<void> {
  const log = tx.table<LogEntry, Stamp>("log");
  const sums = new Map<Id, number>();
  for (let after: Stamp | undefined; ; ) {
    const page = await (after === undefined ? log.toCollection() : log.where(":id").above(after)).limit(5000).toArray();
    for (const entry of page) sums.set(entry.group, (sums.get(entry.group) ?? 0) + entryBytes(entry));
    if (page.length < 5000) break;
    after = (page.at(-1) as LogEntry).stamp;
  }
  let total = 0;
  await tx
    .table<GroupInfo, Id>("groups")
    .toCollection()
    .modify((info) => {
      info.bytes = sums.get(info.id) ?? 0;
      total += info.bytes;
    });
  await tx.table<MetaRow, string>("logState").put({ key: LOG_BYTES_KEY, value: total });
}

/**
 * Erases the page text of every log entry that a newer entry superseded,
 * and sets each bookmark's `erasedBefore` and, on a deleted bookmark,
 * `deletedWithText`, as `applyChanges` and `mergeEntries` do for each new entry.
 */
async function eraseSupersededText(tx: Transaction): Promise<void> {
  const bounds = new Map<Id, Stamp>();
  await tx.table<LogEntry, Stamp>("log").each((entry) => {
    if (!supersedesInLog(entry)) return;
    const bound = bounds.get(entry.op.id);
    if (bound === undefined || bound < entry.stamp) bounds.set(entry.op.id, entry.stamp);
  });
  await tx.table<LogEntry, Stamp>("log").toCollection().modify((entry, ref) => {
    const bound = bounds.get(entry.op.id);
    const erased = bound !== undefined && entry.stamp < bound ? erasedEntry(entry) : undefined;
    if (erased !== undefined) ref.value = erased;
  });
  await tx.table<Bookmark, Id>("bookmarks").toCollection().modify((bookmark) => {
    const bound = bounds.get(bookmark.id);
    if (bound !== undefined) bookmark.erasedBefore = bound;
    if (bookmark.deleted && bookmark.stamps.deleted !== undefined) bookmark.deletedWithText = bookmark.stamps.deleted;
  });
}
