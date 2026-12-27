import { inverse, isDeviceId, TEXT_KEPT_MS, normalizeAddress, OpError, planImport, planPrepared, prepareImport, savedBookmark, type Bookmark, type BookmarkDetails, type Change, type Collection, type GroupInfo, type HistoryItem, type Id, type ImportItem, type LinkRow, type Op, type ParsedImport, type SyncedEntry } from "@bkmrk/core";
import { Dexie } from "dexie";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { EXPIRY_INTERVAL_MS, openStore, type IndexedDbStore, type OpenOptions } from "./index.ts";

const user = { type: "user" } as const;
/** The IndexedDB version, which is Dexie's latest version times 10. */
const LATEST = 160;
const opened: IndexedDbStore[] = [];
const names: string[] = [];

function first<T>(items: readonly T[]): T {
  if (items.length === 0) throw new Error("expected an item");
  return items[0] as T;
}

function databaseName(): string {
  const name = `bkmrk-test-${crypto.randomUUID()}`;
  names.push(name);
  return name;
}

async function open(name: string, options?: OpenOptions): Promise<IndexedDbStore> {
  const store = await openStore(name, options);
  opened.push(store);
  return store;
}

afterEach(async () => {
  for (const store of opened.splice(0)) store.close();
  for (const name of names.splice(0)) await Dexie.delete(name);
});

function createBookmark(id: Id, title = "Example"): Change {
  return { kind: "bookmark", type: "create", id, set: { address: "https://example.com/", title }, add: { tags: ["news"] } };
}

async function rawSchema(name: string) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const stores = [...db.objectStoreNames];
  const transaction = db.transaction(stores, "readonly");
  const schema = Object.fromEntries(
    stores.map((storeName) => {
      const store = transaction.objectStore(storeName);
      const indexes = [...store.indexNames].map((index) => [index, `${store.index(index).multiEntry ? "*" : ""}${String(store.index(index).keyPath)}`]);
      return [storeName, { keyPath: store.keyPath, indexes: Object.fromEntries(indexes) }];
    }),
  );
  db.close();
  return { version: db.version, schema };
}

async function rawRows(name: string): Promise<Record<string, unknown[]>> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const stores = [...db.objectStoreNames].filter((store) => store !== "changes" && store !== "filters" && store !== "images" && store !== "logState" && store !== "staged" && store !== "details" && store !== "patterns" && store !== "links");
  const transaction = db.transaction(stores, "readonly");
  const rows = await Promise.all(
    stores.map(
      (storeName) =>
        new Promise<[string, unknown[]]>((resolve, reject) => {
          const store = transaction.objectStore(storeName);
          const request = store.getAll();
          request.onsuccess = () => resolve([storeName, request.result as unknown[]]);
          request.onerror = () => reject(request.error);
        }),
    ),
  );
  db.close();
  return Object.fromEntries(rows);
}

function synced(entries: readonly SyncedEntry[]): SyncedEntry[] {
  return entries.map(({ v, stamp, group, actor, op, undoes, restores, erased }) => ({
    v,
    stamp,
    group,
    actor,
    op,
    ...(undoes !== undefined && { undoes }),
    ...(restores !== undefined && { restores }),
    ...(erased === true && { erased }),
  }));
}

describe("IndexedDbStore", () => {
  test("a new database opens with the declared schema and keeps its device id", async () => {
    const name = databaseName();
    const store = await open(name);
    expect(isDeviceId(store.device)).toBe(true);
    store.close();

    expect(await rawSchema(name)).toEqual({
      version: LATEST,
      schema: {
        bookmarks: {
          keyPath: "id",
          indexes: { createdAt: "createdAt", changed: "changed", address: "address", tags: "*tags", collections: "*collections", deletedWithText: "deletedWithText", "stamps.text": "stamps.text", removed: "removed" },
        },
        collections: { keyPath: "id", indexes: {} },
        rules: { keyPath: "id", indexes: {} },
        log: { keyPath: "stamp", indexes: { group: "group", "[op.id+group]": "op.id,group" } },
        meta: { keyPath: "key", indexes: {} },
        groups: { keyPath: "id", indexes: { last: "last", "[root+last]": "root,last", undoes: "undoes", "[actor.type+last]": "actor.type,last", "[actor.rule+last]": "actor.rule,last" } },
        changes: { keyPath: "seq", indexes: {} },
        filters: { keyPath: "id", indexes: {} },
        logState: { keyPath: "key", indexes: {} },
        images: { keyPath: "id", indexes: {} },
        staged: { keyPath: ["session", "index"], indexes: {} },
        details: { keyPath: "id", indexes: {} },
        patterns: { keyPath: "host", indexes: {} },
        links: { keyPath: "id", indexes: { due: "due", status: "status" } },
      },
    });
    expect((await open(name)).device).toBe(store.device);
  });

  test("opening a version 1 database indexes the addresses of its bookmarks", async () => {
    const name = databaseName();
    const old = await open(name);
    const id = old.newId();
    await old.apply([createBookmark(id)], { actor: user });
    old.close();
    const rows = await rawRows(name);
    delete rows["groups"];
    await Dexie.delete(name);
    const v1 = new Dexie(name);
    v1.version(1).stores({ bookmarks: "id, createdAt, changed", collections: "id", rules: "id", log: "stamp, group", meta: "key" });
    for (const [table, items] of Object.entries(rows)) await v1.table(table).bulkAdd(items);
    v1.close();

    const reopened = await open(name);
    expect((await reopened.bookmarksAt("https://example.com/")).map((bookmark) => bookmark.id)).toEqual([id]);
    expect((await rawSchema(name)).version).toBe(LATEST);
  });

  test("opening a version 2 database keeps its rows", async () => {
    const name = databaseName();
    const old = await open(name);
    const id = old.newId();
    await old.apply([createBookmark(id)], { actor: user });
    old.close();
    const rows = await rawRows(name);
    delete rows["groups"];
    await Dexie.delete(name);
    const v2 = new Dexie(name);
    v2.version(1).stores({ bookmarks: "id, createdAt, changed", collections: "id", rules: "id", log: "stamp, group", meta: "key" });
    v2.version(2).stores({ bookmarks: "id, createdAt, changed, address" });
    for (const [table, items] of Object.entries(rows)) await v2.table(table).bulkAdd(items);
    v2.close();
    expect((await rawSchema(name)).version).toBe(20);

    const reopened = await open(name);
    expect(reopened.device).toBe(old.device);
    expect(await reopened.get("bookmark", id)).toMatchObject({ id, title: "Example" });
    expect(await reopened.log()).toHaveLength(1);
    const upgraded = await rawRows(name);
    expect(Object.fromEntries(Object.entries(upgraded).filter(([table]) => table !== "groups"))).toEqual(rows);
  });

  test("opening a version 7 database deletes the cache table and keeps every other row", async () => {
    const name = databaseName();
    const old = await open(name);
    const id = old.newId();
    await old.apply([createBookmark(id)], { actor: user });
    old.close();
    const rows = await rawRows(name);
    await Dexie.delete(name);
    const v7 = new Dexie(name);
    v7.version(7).stores({
      bookmarks: "id, createdAt, changed, address, *tags, *collections, deletedWithText",
      collections: "id",
      rules: "id",
      log: "stamp, group, [op.id+group]",
      meta: "key",
      cache: "key",
      groups: "id, last, [root+last], undoes",
    });
    for (const [table, items] of Object.entries(rows)) await v7.table(table).bulkAdd(items);
    await v7.table("cache").put({ key: "search", value: { snapshot: "page text" } });
    v7.close();

    (await open(name)).close();
    expect(Object.keys((await rawSchema(name)).schema)).not.toContain("cache");
    expect(await rawRows(name)).toEqual(rows);
  });

  test("opening a version 9 database adds an empty filters table and keeps every other row", async () => {
    const name = databaseName();
    const old = await open(name);
    await old.apply([createBookmark(old.newId())], { actor: user });
    old.close();
    const rows = await rawRows(name);
    await Dexie.delete(name);
    const v9 = new Dexie(name);
    v9.version(9).stores({
      bookmarks: "id, createdAt, changed, address, *tags, *collections, deletedWithText",
      collections: "id",
      rules: "id",
      log: "stamp, group, [op.id+group]",
      meta: "key",
      groups: "id, last, [root+last], undoes",
      changes: "++seq",
    });
    for (const [table, items] of Object.entries(rows)) await v9.table(table).bulkAdd(items);
    v9.close();

    const store = await open(name);
    expect(await rawRows(name)).toEqual(rows);
    expect(await store.filters()).toEqual([]);
    const id = store.newId();
    await store.apply([{ kind: "filter", type: "create", id, set: { name: "Reading", query: "tag:read", view: { type: "unfiled" } } }], { actor: user });
    expect(await store.filters()).toMatchObject([{ id, name: "Reading", query: "tag:read", view: { type: "unfiled" } }]);
  });

  test("opening a version 12 database indexes its removed bookmarks, and only those, by their delete, and keeps its log's byte counts", async () => {
    const name = databaseName();
    const old = await open(name);
    const [removed, restored, live] = [old.newId(), old.newId(), old.newId()];
    await old.apply([createBookmark(removed, "Removed"), createBookmark(restored, "Restored"), createBookmark(live, "Live")], { actor: user });
    await old.apply([{ kind: "bookmark", type: "delete", id: removed }, { kind: "bookmark", type: "delete", id: restored }], { actor: user });
    await old.apply([{ kind: "bookmark", type: "restore", id: restored }], { actor: user });
    const logState = await old.db.logState.toArray();
    old.close();
    const rows = await rawRows(name);
    const deleteStamp = (rows["bookmarks"] as Bookmark[]).find((bookmark) => bookmark.id === removed)?.stamps.deleted;
    expect((rows["bookmarks"] as Bookmark[]).map((bookmark) => [bookmark.id, bookmark.removed])).toEqual(expect.arrayContaining([[removed, deleteStamp], [restored, undefined], [live, undefined]]));
    expect((rows["groups"] as GroupInfo[]).every((info) => info.bytes > 0)).toBe(true);
    expect(logState).toContainEqual({ key: "bytes", value: (rows["groups"] as GroupInfo[]).reduce((sum, info) => sum + info.bytes, 0) });
    await Dexie.delete(name);
    const v12 = new Dexie(name);
    v12.version(12).stores({
      bookmarks: "id, createdAt, changed, address, *tags, *collections, deletedWithText, stamps.text",
      collections: "id",
      rules: "id",
      log: "stamp, group, [op.id+group]",
      meta: "key",
      groups: "id, last, [root+last], undoes, [actor.type+last], [actor.rule+last]",
      changes: "++seq",
      filters: "id",
      images: "id",
      logState: "key",
    });
    const unindexed = (rows["bookmarks"] as Bookmark[]).map((bookmark) => {
      const copy = { ...bookmark };
      delete copy.removed;
      return copy;
    });
    for (const [table, items] of Object.entries(rows)) await v12.table(table).bulkAdd(table === "bookmarks" ? unindexed : items);
    await v12.table("logState").bulkAdd(logState);
    v12.close();

    const store = await open(name);
    expect(await rawRows(name)).toEqual(rows);
    expect(await store.db.bookmarks.orderBy("removed").primaryKeys()).toEqual([removed]);
    expect(await store.db.logState.toArray()).toEqual(logState);
  });

  test("saved searches persist, undo and redo, and merge into another database", async () => {
    const name = databaseName();
    const store = await open(name);
    const id = store.newId();
    const groupOf = (stored: { entries: readonly { group: Id }[] }) => first(stored.entries).group;
    const created = groupOf(await store.apply([{ kind: "filter", type: "create", id, set: { name: "News", query: "site:example.com", view: { type: "all" } } }], { actor: user }));
    const renamed = groupOf(await store.apply([{ kind: "filter", type: "update", id, set: { name: "Example news" } }], { actor: user }));
    expect((await store.groupInfo(renamed))?.action).toEqual({ type: "renameFilter", count: 1, from: "News", to: "Example news" });
    store.close();
    const reopened = await open(name);
    expect((await reopened.get("filter", id))?.name).toBe("Example news");
    expect((await reopened.undo(renamed, { actor: user, redo: false })).status).toBe("done");
    expect((await reopened.get("filter", id))?.name).toBe("News");
    expect((await reopened.undo(created, { actor: user, redo: false })).status).toBe("done");
    expect(await reopened.filters()).toMatchObject([{ id, deleted: true }]);
    expect((await reopened.undo(created, { actor: user, redo: true })).status).toBe("done");
    expect(await reopened.get("filter", id)).toMatchObject({ name: "News", deleted: false });

    const other = await open(databaseName());
    await other.merge(synced(await reopened.log()));
    expect(await other.get("filter", id)).toEqual(await reopened.get("filter", id));
  });

  test("opening a version 3 database keeps its rows and indexes their tags and collections", async () => {
    const name = databaseName();
    const old = await open(name);
    const [collection, id] = [old.newId(), old.newId()];
    await old.apply(
      [
        { kind: "collection", type: "create", id: collection, set: { name: "Reading", parent: null } },
        { kind: "bookmark", type: "create", id, set: { address: "https://example.com/" }, add: { tags: ["news", "long read"], collections: [collection] } },
      ],
      { actor: user },
    );
    old.close();
    const rows = await rawRows(name);
    delete rows["groups"];
    await Dexie.delete(name);
    const v3 = new Dexie(name);
    v3.version(1).stores({ bookmarks: "id, createdAt, changed", collections: "id", rules: "id", log: "stamp, group", meta: "key" });
    v3.version(2).stores({ bookmarks: "id, createdAt, changed, address" });
    v3.version(3).stores({ cache: "key" });
    for (const [table, items] of Object.entries(rows)) await v3.table(table).bulkAdd(items);
    v3.close();
    expect((await rawSchema(name)).version).toBe(30);

    const reopened = await open(name);
    expect((await reopened.bookmarksTagged("long read")).map((bookmark) => bookmark.id)).toEqual([id]);
    expect((await reopened.bookmarksIn(collection)).map((bookmark) => bookmark.id)).toEqual([id]);
    reopened.close();
    const { groups, ...upgraded } = await rawRows(name);
    expect(upgraded).toEqual(rows);
    expect(groups).toHaveLength(1);
  });

  test("bookmarksTagged, bookmarksIn, and collections read inside applyPlanned, tombstones included", async () => {
    const store = await open(databaseName());
    const [reading, kept, removed, other] = [store.newId(), store.newId(), store.newId(), store.newId()];
    await store.apply(
      [
        { kind: "collection", type: "create", id: reading, set: { name: "Reading", parent: null } },
        { kind: "bookmark", type: "create", id: kept, set: { address: "https://example.com/a" }, add: { tags: ["news", "constructor"], collections: [reading] } },
        { kind: "bookmark", type: "create", id: removed, set: { address: "https://example.com/b" }, add: { tags: ["news"], collections: [reading] } },
        { kind: "bookmark", type: "create", id: other, set: { address: "https://example.com/c" }, add: { tags: ["other"] } },
      ],
      { actor: user },
    );
    await store.apply([{ kind: "bookmark", type: "delete", id: removed }], { actor: user });
    const ids = (bookmarks: readonly { id: Id }[]) => bookmarks.map((bookmark) => bookmark.id).sort();
    let read: unknown;
    await store.applyPlanned(
      async (reader) => {
        read = {
          news: ids(await reader.bookmarksTagged("news")),
          constructor: ids(await reader.bookmarksTagged("constructor")),
          reading: ids(await reader.bookmarksIn(reading)),
          collections: (await reader.collections()).map((collection) => collection.id),
        };
        return [];
      },
      { actor: user },
    );
    expect(read).toEqual({ news: [kept, removed].sort(), constructor: [kept], reading: [kept, removed].sort(), collections: [reading] });
    expect(ids(await store.bookmarksTagged("news"))).toEqual([kept, removed].sort());
    expect(await store.bookmarksTagged("missing")).toEqual([]);
  });

  test("bookmarksAt returns every bookmark stored with exactly that address, tombstones included", async () => {
    const store = await open(databaseName());
    const [kept, removed, other] = [store.newId(), store.newId(), store.newId()];
    await store.apply(
      [createBookmark(kept), createBookmark(removed), { kind: "bookmark", type: "create", id: other, set: { address: "https://example.com/other" } }],
      { actor: user },
    );
    await store.apply([{ kind: "bookmark", type: "delete", id: removed }], { actor: user });
    const found = await store.bookmarksAt("https://example.com/");
    expect(found.map((bookmark) => [bookmark.id, bookmark.deleted]).sort()).toEqual([[kept, false], [removed, true]].sort());
    expect(await store.bookmarksAt("https://example.com")).toEqual([]);
  });

  test("collections returns every collection, tombstones included, from the store and from applyPlanned's reader", async () => {
    const store = await open(databaseName());
    const [kept, removed] = [store.newId(), store.newId()];
    await store.apply(
      [
        { kind: "collection", type: "create", id: kept, set: { name: "Kept" } },
        { kind: "collection", type: "create", id: removed, set: { name: "Removed" } },
      ],
      { actor: user },
    );
    await store.apply([{ kind: "collection", type: "delete", id: removed }], { actor: user });
    const summary = (collections: Collection[]) => collections.map((collection) => [collection.id, collection.name, collection.deleted]).sort();
    const expected = [[kept, "Kept", false], [removed, "Removed", true]].sort();
    expect(summary(await store.collections())).toEqual(expected);
    let planned: Collection[] = [];
    await store.applyPlanned(async (reader) => {
      planned = await reader.collections();
      return [];
    }, { actor: user });
    expect(summary(planned)).toEqual(expected);
  });

  test("applyPlanned reads and writes in one transaction, so concurrent saves of one address create one bookmark", async () => {
    const name = databaseName();
    const stores = await Promise.all([open(name), open(name), open(name)]);
    const address = "https://example.com/";
    const save = (store: IndexedDbStore) =>
      store.applyPlanned(
        async (reader) =>
          savedBookmark(await reader.bookmarksAt(address)) === undefined ? [{ kind: "bookmark", type: "create", id: store.newId(), set: { address } }] : [],
        { actor: user },
      );
    const results = await Promise.all([...stores, ...stores].map(save));
    expect(results.map((applied) => applied.entries.length).sort()).toEqual([0, 0, 0, 0, 0, 1]);
    expect(await first(stores).bookmarksAt(address)).toHaveLength(1);
  });

  test("an import planned in applyPlanned writes one group and one change row naming every bookmark it created or merged into, and its saved search in the same group", async () => {
    const store = await open(databaseName());
    const saved = store.newId();
    await store.apply([{ kind: "bookmark", type: "create", id: saved, set: { address: "https://example.com/0" } }], { actor: user });
    const before = await store.db.changes.count();
    const items = Array.from({ length: 1200 }, (_, i) => ({ address: `https://example.com/${i}`, title: `Page ${i}`, notes: "", tags: ["imported"], folders: [0], savedAt: undefined, archived: false }));
    const searches = [{ name: "Batch pages", query: "page", view: { type: "collection" as const, folder: 0 } }];
    const parsed: ParsedImport = { format: "html", source: "file", items, folders: [{ name: "Batch", parent: -1 }], flattened: 0, rules: [], searches, unreadable: 0 };
    const stored = await store.applyPlanned(async (reader) => (await planImport(reader, parsed, { parent: null, newId: () => store.newId(), now: Date.now() })).changes, {
      actor: user,
      imported: "file",
    });
    expect(stored.groups.map((group) => group.action)).toEqual([{ type: "import", count: 1200, source: "file" }]);
    expect(stored.entries.every((entry) => entry.imported === "file")).toBe(true);
    const rows = (await store.db.changes.toArray()).slice(before);
    expect(rows).toHaveLength(1);
    const bookmarks = (await store.db.bookmarks.toArray()).map((bookmark) => bookmark.id);
    expect([...(rows[0]?.bookmarks ?? [])].sort()).toEqual(bookmarks.sort());
    expect(rows[0]?.bookmarks).toContain(saved);
    expect(rows[0]?.collections).toBe(true);
    const [batch] = await store.db.collections.toArray();
    const [search] = await store.db.filters.toArray();
    expect(search).toMatchObject({ name: "Batch pages", query: "page", view: { type: "collection", id: batch?.id } });
    expect(stored.entries.filter((entry) => entry.op.kind === "filter").map((entry) => entry.group)).toEqual([stored.groups[0]?.id]);
  });

  test("applyStaged writes an import in one group, fills in each create's staged page text, and deletes only its session's rows", async () => {
    const store = await open(databaseName());
    const items: ImportItem[] = Array.from({ length: 450 }, (_, i) => ({ address: `https://example.com/${i}`, title: `Page ${i}`, notes: "", tags: [], folders: [], savedAt: undefined, archived: false, ...(i % 2 === 0 && { staged: i }) }));
    await store.db.staged.bulkPut([...items.flatMap((item) => (item.staged === undefined ? [] : [{ session: "one", index: item.staged, text: `text of ${item.address} 漢字😀` }])), { session: "two", index: 0, text: "another import's" }]);
    const prepared = await prepareImport({ format: "bkmrk-json", source: "bkmrk", items, folders: [], flattened: 0, rules: [], searches: [], unreadable: 0 });
    const stored = await store.applyStaged((reader) => planPrepared(reader, prepared, { parent: null, newId: () => store.newId(), now: Date.now() }), "one", { actor: user, imported: "bkmrk" });
    expect(stored.groups.map((group) => group.action)).toEqual([{ type: "import", count: 450, source: "bkmrk" }]);
    expect(new Set((await store.db.log.toArray()).map((entry) => entry.group))).toEqual(new Set([stored.groups[0]?.id]));
    const bookmarks = await store.db.bookmarks.toArray();
    const texts = new Map((await store.textsOf(bookmarks.map((bookmark) => bookmark.id))).map(({ bookmark, text }) => [bookmark.address, text]));
    for (const [i] of items.entries()) expect(texts.get(`https://example.com/${i}`) ?? "").toBe(i % 2 === 0 ? `text of https://example.com/${i} 漢字😀` : "");
    expect(await store.db.staged.toArray()).toEqual([{ session: "two", index: 0, text: "another import's" }]);
    await store.dropStaged();
    expect(await store.db.staged.count()).toBe(0);
  });

  test("read runs its body in one read transaction whose reader finds bookmarks by address, live tags, rules, and the kinds written since a stamp", async () => {
    const store = await open(databaseName());
    const [kept, removed, rule] = [store.newId(), store.newId(), store.newId()];
    const { entries } = await store.apply(
      [
        { kind: "bookmark", type: "create", id: kept, set: { address: "https://example.com/kept" }, add: { tags: ["live"] } },
        { kind: "bookmark", type: "create", id: removed, set: { address: "https://example.com/removed" }, add: { tags: ["gone"] } },
        { kind: "rule", type: "create", id: rule, set: { name: "Rule", code: "export default () => ({})" } },
      ],
      { actor: user },
    );
    await store.apply([{ kind: "bookmark", type: "delete", id: removed }], { actor: user });
    const read = await store.read(async (reader) => ({
      at: (await reader.bookmarksAtAny(["https://example.com/kept", "https://example.com/removed", "https://example.com/none"])).map((bookmark) => bookmark.id).sort(),
      live: await reader.tagInUse("live"),
      gone: await reader.tagInUse("gone"),
      rules: (await reader.rules()).map((record) => record.id),
      since: [...(await reader.kindsWrittenAfter(entries.at(-1)?.stamp))],
      all: [...(await reader.kindsWrittenAfter(undefined))].sort(),
    }));
    expect(read).toEqual({ at: [kept, removed].sort(), live: true, gone: false, rules: [rule], since: ["bookmark"], all: ["bookmark", "rule"] });
    const record = await store.get("bookmark", kept);
    await expect(store.read(async () => store.db.bookmarks.put(record as Bookmark))).rejects.toThrow();
  });

  test("applied records and log entries survive closing and reopening", async () => {
    const name = databaseName();
    const store = await open(name);
    const shelf = store.newId();
    const id = store.newId();
    const applied = await store.apply(
      [
        { kind: "collection", type: "create", id: shelf, set: { name: "Shelf" } },
        { ...createBookmark(id), add: { tags: ["news"], collections: [shelf] } } as Change,
      ],
      { actor: user },
    );
    store.close();

    const reopened = await open(name);
    expect(await reopened.get("bookmark", id)).toEqual(applied.records.find((written) => written.record.id === id)?.record);
    expect(await reopened.get("collection", shelf)).toMatchObject({ name: "Shelf", parent: null });
    expect(await reopened.log()).toEqual(applied.entries);
  });

  test("a failure while writing the log leaves neither the records nor the entries", async () => {
    const store = await open(databaseName());
    const id = store.newId();
    store.db.log.hook("creating", () => {
      throw new Error("log write failed");
    });
    await expect(store.apply([createBookmark(id)], { actor: user })).rejects.toThrow("log write failed");
    expect(await store.get("bookmark", id)).toBeUndefined();
    expect(await store.db.bookmarks.count()).toBe(0);
    expect(await store.log()).toEqual([]);
  });

  test("an invalid change rejects the batch and writes nothing", async () => {
    const store = await open(databaseName());
    const id = store.newId();
    const error = await store
      .apply([createBookmark(id), { kind: "bookmark", type: "update", id: store.newId(), set: { title: "x" } }], { actor: user })
      .catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(OpError);
    expect(await store.get("bookmark", id)).toBeUndefined();
    expect(await store.log()).toEqual([]);
  });

  test("the log reads back in stamp order, also after reopening with a clock that reads earlier", async () => {
    const name = databaseName();
    let time = 1_800_000_000_000;
    const store = await open(name, { now: () => time });
    const id = store.newId();
    const group = store.newId();
    await store.apply([createBookmark(id)], { actor: user });
    time -= 60_000;
    await store.apply([{ kind: "bookmark", type: "update", id, set: { title: "Two" } }], { actor: user, group });
    await store.apply([{ kind: "bookmark", type: "update", id, set: { notes: "Three" } }], { actor: user, group });
    store.close();

    time -= 60_000;
    const reopened = await open(name, { now: () => time });
    await reopened.apply([{ kind: "bookmark", type: "update", id, set: { title: "Four" } }], { actor: user });

    const log = await reopened.log();
    expect(log.map((entry) => entry.op.type)).toEqual(["create", "update", "update", "update"]);
    const stamps = log.map((entry) => entry.stamp);
    expect(new Set(stamps).size).toBe(stamps.length);
    expect(stamps).toEqual([...stamps].sort());
    expect(await reopened.log({ after: first(log).stamp, limit: 2 })).toEqual(log.slice(1, 3));
    expect(await reopened.group(group)).toEqual(log.slice(1, 3));
    expect(await reopened.get("bookmark", id)).toMatchObject({ title: "Four" });
  });

  test("tombstones persist with their values and stay deleted until restored", async () => {
    const name = databaseName();
    const store = await open(name);
    const id = store.newId();
    await store.apply([createBookmark(id, "Kept")], { actor: user });
    await store.apply([{ kind: "bookmark", type: "delete", id }], { actor: user });
    store.close();

    const reopened = await open(name);
    expect(await reopened.get("bookmark", id)).toMatchObject({ deleted: true, title: "Kept", tags: ["news"] });
    const error = await reopened
      .apply([{ kind: "bookmark", type: "update", id, set: { title: "x" } }], { actor: user })
      .catch((thrown: unknown) => thrown);
    expect((error as OpError).code).toBe("deleted");
    await reopened.apply([{ kind: "bookmark", type: "restore", id }], { actor: user });
    expect(await reopened.get("bookmark", id)).toMatchObject({ deleted: false, title: "Kept" });
  });

  test("two connections to one database never issue the same stamp", async () => {
    const name = databaseName();
    const now = () => 1_800_000_000_000;
    const [popup, background] = await Promise.all([open(name, { now }), open(name, { now })]);
    expect(popup.device).toBe(background.device);
    const ids = Array.from({ length: 20 }, () => popup.newId());
    await Promise.all(ids.map((id, i) => (i % 2 === 0 ? popup : background).apply([createBookmark(id)], { actor: user })));
    const stamps = (await popup.log()).map((entry) => entry.stamp);
    expect(new Set(stamps).size).toBe(20);
  });

  test("merge applies another device's entries once, and preview writes nothing", async () => {
    const laptop = await open(databaseName());
    const desktop = await open(databaseName());
    expect(laptop.device).not.toBe(desktop.device);
    const id = laptop.newId();
    await laptop.apply([createBookmark(id)], { actor: user });
    await laptop.apply([{ kind: "bookmark", type: "update", id, add: { tags: ["later"] } }], { actor: user });

    const sent = synced(await laptop.log());
    expect((await desktop.merge(sent)).entries).toHaveLength(2);
    expect((await desktop.merge(sent)).entries).toHaveLength(0);
    expect(await desktop.log()).toHaveLength(2);
    const merged = await desktop.get("bookmark", id);
    expect(merged).toEqual(await laptop.get("bookmark", id));

    const preview = await desktop.preview([{ kind: "bookmark", type: "update", id, set: { archived: true } }], { actor: user });
    expect(preview.entries).toHaveLength(1);
    expect(await desktop.get("bookmark", id)).toEqual(merged);
    expect(await desktop.log()).toHaveLength(2);
  });

  test("tags named after Object.prototype properties persist, read back, and can be removed", async () => {
    const name = databaseName();
    const store = await open(name);
    const id = store.newId();
    await store.apply([{ ...createBookmark(id), add: { tags: ["__proto__", "constructor"] } } as Change], { actor: user });
    store.close();

    const reopened = await open(name);
    expect((await reopened.get("bookmark", id))?.tags).toEqual(["__proto__", "constructor"]);
    await reopened.apply([{ kind: "bookmark", type: "update", id, remove: { tags: ["__proto__"] } }], { actor: user });
    expect((await reopened.get("bookmark", id))?.tags).toEqual(["constructor"]);
  });

  test("merge stores an address as the sender wrote it, though this browser's URL parser rewrites it", async () => {
    const laptop = await open(databaseName());
    const desktop = await open(databaseName());
    const id = laptop.newId();
    await laptop.apply([createBookmark(id)], { actor: user });
    const address = "https://example.com/a|b";
    expect(normalizeAddress(address)).not.toBe(address);
    const entry = first(synced(await laptop.log()));
    const op = entry.op as Op<"bookmark"> & { type: "create" };
    await desktop.merge([{ ...entry, op: { ...op, set: { ...op.set, address } } }]);
    expect((await desktop.get("bookmark", id))?.address).toBe(address);
  });

  test("undoing an edit restores a merged address this browser's URL parser rewrites, and the undo converges", async () => {
    const laptop = await open(databaseName());
    const desktop = await open(databaseName());
    const id = laptop.newId();
    await laptop.apply([createBookmark(id)], { actor: user });
    const address = "https://example.com/a|b";
    expect(normalizeAddress(address)).not.toBe(address);
    const entry = first(synced(await laptop.log()));
    const op = entry.op as Op<"bookmark"> & { type: "create" };
    const sent = [{ ...entry, op: { ...op, set: { ...op.set, address } } }];
    await desktop.merge(sent);
    const { entries } = await desktop.apply([{ kind: "bookmark", type: "update", id, set: { address: "https://example.com/c" } }], { actor: user });
    const undo = inverse(first(entries));
    expect(undo).toBeDefined();
    await desktop.apply([undo as Change], { actor: user });
    expect((await desktop.get("bookmark", id))?.address).toBe(address);

    const phone = await open(databaseName());
    await phone.merge(synced(await desktop.log()));
    expect(await phone.get("bookmark", id)).toEqual(await desktop.get("bookmark", id));
  });

  test("texts pages through every bookmark in id order with its current page text", async () => {
    const store = await open(databaseName());
    const [plain, captured, replaced, deleted, early] = Array.from({ length: 5 }, () => store.newId()) as [Id, Id, Id, Id, Id];
    const capture = (id: Id, text: string): Change => ({ kind: "bookmark", type: "create", id, set: { address: "https://example.com/", text } });
    await store.apply([createBookmark(plain), capture(captured, "captured"), capture(replaced, "old"), capture(deleted, "gone")], { actor: user });
    await store.apply(
      [
        { kind: "bookmark", type: "update", id: replaced, set: { text: "new" } },
        { kind: "bookmark", type: "delete", id: deleted },
      ],
      { actor: user },
    );
    const other = await open(databaseName());
    await other.apply([createBookmark(early)], { actor: user });
    await other.apply([{ kind: "bookmark", type: "update", id: early, set: { title: "Early" } }], { actor: user });
    await store.merge(synced(await other.log()).slice(1));

    const pages: { bookmark: { id: Id; deleted: boolean }; text: string }[][] = [];
    for (let after: Id | undefined; ; ) {
      const page = await store.texts({ after, limit: 2 });
      if (page.length === 0) break;
      pages.push(page);
      after = page.at(-1)?.bookmark.id;
    }
    expect(pages.map((page) => page.length)).toEqual([2, 2, 1]);
    const all = pages.flat();
    expect(all.map(({ bookmark, text }) => [bookmark.id, text, bookmark.deleted])).toEqual([
      [plain, "", false],
      [captured, "captured", false],
      [replaced, "new", false],
      [deleted, "gone", true],
      [early, "", false],
    ]);
    for (const { bookmark } of all) expect(bookmark).toEqual(await store.get("bookmark", bookmark.id));
  });

  test("getMany and textsOf read records by id, tombstones included, and skip ids without a record", async () => {
    const store = await open(databaseName());
    const [plain, captured, deleted, missing] = Array.from({ length: 4 }, () => store.newId()) as [Id, Id, Id, Id];
    await store.apply(
      [createBookmark(plain), { kind: "bookmark", type: "create", id: captured, set: { address: "https://example.com/a", text: "captured" } }, createBookmark(deleted)],
      { actor: user },
    );
    await store.apply([{ kind: "bookmark", type: "update", id: captured, set: { text: "replaced" } }], { actor: user });
    await store.apply([{ kind: "bookmark", type: "delete", id: deleted }], { actor: user });

    const many = await store.getMany("bookmark", [deleted, missing, plain]);
    expect(many.map((bookmark) => bookmark?.id)).toEqual([deleted, undefined, plain]);
    expect(many[0]).toEqual(await store.get("bookmark", deleted));
    const texts = await store.textsOf([captured, missing, deleted, plain]);
    expect(texts.map(({ bookmark, text }) => [bookmark.id, text, bookmark.deleted])).toEqual([
      [captured, "replaced", false],
      [deleted, "", true],
      [plain, "", false],
    ]);
  });

  test("merge rejects malformed entries with OpError and writes nothing", async () => {
    const laptop = await open(databaseName());
    const desktop = await open(databaseName());
    await laptop.apply([createBookmark(laptop.newId())], { actor: user });
    const valid = synced(await laptop.log());
    for (const entries of [[null], [...valid, null], [...valid, { ...valid[0], stamp: 7 }]]) {
      const error = await desktop.merge(entries as SyncedEntry[]).catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(OpError);
      expect(await desktop.db.bookmarks.count()).toBe(0);
      expect(await desktop.log()).toEqual([]);
    }
  });

  test("page text stays out of bookmark rows, is stored once, and survives reopening and merging", async () => {
    const name = databaseName();
    const store = await open(name);
    const id = store.newId();
    const text = `capture ${crypto.randomUUID()}`;
    await store.apply([{ kind: "bookmark", type: "create", id, set: { address: "https://example.com/", text } }], { actor: user });
    await store.apply([{ kind: "bookmark", type: "update", id, set: { title: "Titled" } }], { actor: user });
    store.close();

    const rows = await rawRows(name);
    expect(rows.bookmarks).toHaveLength(1);
    expect(rows.bookmarks?.[0]).not.toHaveProperty("text");
    expect(JSON.stringify(rows).split(text)).toHaveLength(2);

    const reopened = await open(name);
    expect(await reopened.get("bookmark", id)).not.toHaveProperty("text");
    expect(await reopened.text(id)).toBe(text);
    expect(await reopened.text(reopened.newId())).toBeUndefined();

    const desktop = await open(databaseName());
    await desktop.merge(synced(await reopened.log()));
    expect(await desktop.text(id)).toBe(text);
  });

  describe("erasing page text", () => {
    const word = () => `zq${crypto.randomUUID().replaceAll("-", "")}`;

    async function captured(old: string, options?: OpenOptions) {
      const name = databaseName();
      const store = await open(name, options);
      const id = store.newId();
      const group = store.newId();
      await store.apply([{ kind: "bookmark", type: "create", id, set: { address: "https://example.com/", title: "Page" } }], { actor: user, group });
      await store.apply([{ kind: "bookmark", type: "update", id, set: { text: `the page says ${old}` } }], { actor: user });
      expect(JSON.stringify(await rawRows(name))).toContain(old);
      return { name, store, id };
    }

    test.each([
      ["removing the text", ""],
      ["a new text", "the page now says something else"],
    ])("%s leaves the old text nowhere in the database", async (_what, replacement) => {
      const old = word();
      const { name, store, id } = await captured(old);
      await store.apply([{ kind: "bookmark", type: "update", id, set: { text: replacement } }], { actor: user });
      expect(await store.text(id)).toBe(replacement);
      const dump = JSON.stringify(await rawRows(name));
      expect(dump).not.toContain(old);
      if (replacement !== "") expect(dump).toContain(replacement);
      const log = await store.log();
      expect(log.filter((entry) => entry.erased === true).map((entry) => entry.op)).toEqual([{ kind: "bookmark", type: "update", id, set: { text: "" }, add: {}, remove: {} }]);
    });

    describe("of a removed bookmark", () => {
      const DAY = 24 * 60 * 60 * 1000;
      let time: number;
      const clock = { now: () => time };

      beforeEach(() => {
        time = Date.UTC(2026, 0, 1);
      });

      test("stays 30 days after the delete and then leaves every table", async () => {
        const old = word();
        const { name, store, id } = await captured(old, clock);
        time += 1000;
        const deletedAt = time;
        await store.apply([{ kind: "bookmark", type: "delete", id }], { actor: user });
        expect(await store.text(id)).toBe(`the page says ${old}`);

        time = deletedAt + TEXT_KEPT_MS - DAY / 2;
        expect(await store.expireText()).toEqual({ bookmarks: 0, next: time + EXPIRY_INTERVAL_MS });
        expect(JSON.stringify(await rawRows(name))).toContain(old);
        time = deletedAt + TEXT_KEPT_MS;
        expect(await store.expireText()).toEqual({ bookmarks: 0, next: deletedAt + TEXT_KEPT_MS + DAY / 2 });
        expect(JSON.stringify(await rawRows(name))).toContain(old);

        time = deletedAt + TEXT_KEPT_MS + DAY / 2;
        expect(await store.expireText()).toEqual({ bookmarks: 1, next: time + EXPIRY_INTERVAL_MS });
        const rows = await rawRows(name);
        expect(JSON.stringify(rows)).not.toContain(old);
        expect(await store.get("bookmark", id)).not.toHaveProperty("deletedWithText");
        await store.apply([{ kind: "bookmark", type: "restore", id }], { actor: user });
        expect(await store.text(id)).toBe("");
      });

      test("comes back with an undo of the removal, and a bookmark restored within 30 days keeps it", async () => {
        const old = word();
        const { name, store, id } = await captured(old, clock);
        time += 1000;
        const removed = await store.apply([{ kind: "bookmark", type: "delete", id }], { actor: user });
        time += 29 * DAY;
        expect((await store.undo(first(removed.entries).group, { actor: user, redo: false })).status).toBe("done");
        time += 10 * DAY;
        expect((await store.expireText()).bookmarks).toBe(0);
        expect(await store.text(id)).toBe(`the page says ${old}`);
        expect(JSON.stringify(await rawRows(name))).toContain(old);
      });

      test("goes in batches until no removed bookmark is due, and once a day at most", async () => {
        const store = await open(databaseName(), clock);
        const words = Array.from({ length: 5 }, word);
        const ids = words.map(() => store.newId());
        await store.apply(
          ids.map((id, i): Change => ({ kind: "bookmark", type: "create", id, set: { address: `https://example.com/${i}`, text: words[i] as string } })),
          { actor: user },
        );
        const kept = store.newId();
        await store.apply([{ kind: "bookmark", type: "create", id: kept, set: { address: "https://example.com/kept", text: "kept words" } }], { actor: user });
        time += 1000;
        await store.apply(ids.map((id): Change => ({ kind: "bookmark", type: "delete", id })), { actor: user });
        time += DAY;
        await store.apply([{ kind: "bookmark", type: "delete", id: kept }], { actor: user });

        time += TEXT_KEPT_MS - DAY / 2;
        expect(await store.expireText({ batch: 2 })).toEqual({ bookmarks: 5, next: time + EXPIRY_INTERVAL_MS });
        expect(await store.db.meta.get("textExpired")).toEqual({ key: "textExpired", value: time });
        for (const id of ids) expect(await store.text(id)).toBe("");
        expect(await store.text(kept)).toBe("kept words");
        expect(await store.db.bookmarks.where("deletedWithText").above("").primaryKeys()).toEqual([kept]);
        const log = JSON.stringify(await store.log());
        for (const gone of words) expect(log).not.toContain(gone);

        time += DAY;
        expect((await store.expireText()).bookmarks).toBe(1);
        expect(await store.text(kept)).toBe("");
        time += DAY;
        expect(await store.expireText()).toEqual({ bookmarks: 0, next: time + EXPIRY_INTERVAL_MS });
      });
    });

    test("a merged erased copy erases the stored entry, and a merged original doesn't bring the text back", async () => {
      const old = word();
      const laptop = await open(databaseName());
      const id = laptop.newId();
      const { entries } = await laptop.apply([{ kind: "bookmark", type: "create", id, set: { address: "https://example.com/", text: old } }], { actor: user });
      const original = synced(entries);
      const name = databaseName();
      const desktop = await open(name);
      await desktop.merge(original);
      await laptop.apply([{ kind: "bookmark", type: "update", id, set: { text: "newer" } }], { actor: user });
      const copies = synced(await laptop.log());
      await desktop.merge(copies.slice(0, 1));
      expect(JSON.stringify(await rawRows(name))).not.toContain(old);
      await desktop.merge([...original, ...copies]);
      expect(JSON.stringify(await rawRows(name))).not.toContain(old);
      expect(await desktop.text(id)).toBe("newer");
      expect(synced(await desktop.log())).toEqual(copies);
    });

    test("every write adds a change row naming its bookmarks, an erased copy merged in place and an expiry included", async () => {
      let time = Date.now();
      const laptop = await open(databaseName());
      const desktop = await open(databaseName(), { now: () => time });
      const [id, kept, collection] = [laptop.newId(), laptop.newId(), laptop.newId()];
      const { entries } = await laptop.apply([{ kind: "bookmark", type: "create", id, set: { address: "https://example.com/", text: word() } }], { actor: user });
      await desktop.merge(synced(entries));
      await desktop.apply(
        [
          { kind: "collection", type: "create", id: collection, set: { name: "Reading", parent: null } },
          { kind: "bookmark", type: "create", id: kept, set: { address: "https://example.com/kept", text: word() } },
        ],
        { actor: user },
      );
      await laptop.apply([{ kind: "bookmark", type: "update", id, set: { text: "newer" } }], { actor: user });
      const entriesBefore = await desktop.db.log.count();
      await desktop.merge(synced(await laptop.log()).slice(0, 1));
      expect(await desktop.db.log.count()).toBe(entriesBefore);
      await desktop.apply([{ kind: "bookmark", type: "delete", id: kept }], { actor: user });
      time += TEXT_KEPT_MS + 24 * 60 * 60 * 1000;
      expect((await desktop.expireText()).bookmarks).toBe(1);
      const rows = await desktop.db.changes.toArray();
      expect(rows.map(({ bookmarks, collections }) => ({ bookmarks, collections }))).toEqual([
        { bookmarks: [id], collections: false },
        { bookmarks: [kept], collections: true },
        { bookmarks: [id], collections: false },
        { bookmarks: [kept], collections: false },
        { bookmarks: [kept], collections: false },
      ]);
      const seqs = rows.map((row) => row.seq as number);
      expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
      expect(new Set(seqs).size).toBe(seqs.length);
    });

    const versions: Record<number, Record<string, string>> = {
      1: { bookmarks: "id, createdAt, changed", collections: "id", rules: "id", log: "stamp, group", meta: "key" },
      2: { bookmarks: "id, createdAt, changed, address" },
      3: { cache: "key" },
      4: { bookmarks: "id, createdAt, changed, address, *tags, *collections" },
      5: { log: "stamp, group, [op.id+group]", groups: "id, last, [root+last]" },
      6: { groups: "id, last, [root+last], undoes" },
    };

    test.each([4, 5, 6])("opening a version %i database erases the page text that newer entries superseded and keeps a removed bookmark's", async (version) => {
      const name = databaseName();
      const store = await open(name);
      const [replaced, removed, deleted, kept, gone] = Array.from({ length: 5 }, () => store.newId()) as [Id, Id, Id, Id, Id];
      const words = { replaced: word(), removed: word(), deleted: word(), current: word(), kept: word(), gone: word() };
      const capture = (id: Id, text: string): Change => ({ kind: "bookmark", type: "create", id, set: { address: `https://example.com/${id}`, text } });
      const made = new Map<string, unknown>();
      const apply = async (changes: Change[]) => {
        for (const entry of (await store.apply(changes, { actor: user })).entries) made.set(entry.stamp, entry);
      };
      await apply([capture(replaced, words.replaced), capture(removed, words.removed), capture(deleted, words.deleted), capture(kept, words.kept), capture(gone, words.gone)]);
      await apply([{ kind: "bookmark", type: "update", id: replaced, set: { text: words.current } }]);
      await apply([{ kind: "bookmark", type: "update", id: removed, set: { text: "" } }]);
      await apply([{ kind: "bookmark", type: "delete", id: deleted }]);
      await apply([{ kind: "bookmark", type: "restore", id: deleted }]);
      await apply([{ kind: "bookmark", type: "delete", id: gone }]);
      store.close();
      const upgraded = await rawRows(name);

      // Rebuilds the database as `version` left it: no entry erased, no `erasedBefore` or `deletedWithText`, and no summaries before version 5.
      await Dexie.delete(name);
      const old = new Dexie(name);
      for (let v = 1; v <= version; v++) old.version(v).stores(versions[v] as Record<string, string>);
      const oldRows: Record<string, unknown[]> = {
        ...upgraded,
        log: (upgraded["log"] as { stamp: string }[]).map((entry) => made.get(entry.stamp)),
        bookmarks: (upgraded["bookmarks"] as Record<string, unknown>[]).map((bookmark) => {
          const row = { ...bookmark };
          delete row["erasedBefore"];
          delete row["deletedWithText"];
          return row;
        }),
      };
      // Before version 7, a group that set only page text was an edit.
      if (version < 5) delete oldRows["groups"];
      else oldRows["groups"] = (upgraded["groups"] as GroupInfo[]).map((info) => (info.action.type.endsWith("Text") ? { ...info, action: { ...info.action, type: "edit" } } : info));
      for (const [table, items] of Object.entries(oldRows)) await old.table(table).bulkAdd(items);
      old.close();
      const before = JSON.stringify(await rawRows(name));
      for (const old of [words.replaced, words.removed]) expect(before).toContain(old);

      const reopened = await open(name);
      expect(await reopened.text(replaced)).toBe(words.current);
      expect(await reopened.text(kept)).toBe(words.kept);
      expect(await reopened.text(deleted)).toBe(words.deleted);
      expect(await reopened.text(gone)).toBe(words.gone);
      expect(await reopened.db.bookmarks.where("deletedWithText").above("").primaryKeys()).toEqual([gone]);
      reopened.close();
      const after = await rawRows(name);
      expect(after).toEqual(upgraded);
      expect((after["groups"] as GroupInfo[]).map((info) => info.action.type).sort()).toEqual(["captureText", "remove", "remove", "removeText", "restore", "save"]);
      for (const old of [words.replaced, words.removed]) expect(JSON.stringify(after)).not.toContain(old);
    });
  });
});

describe("groups, undo, and history", () => {
  async function library(store: IndexedDbStore) {
    const work = store.newId();
    const ids = Array.from({ length: 5 }, () => store.newId());
    await store.apply(
      [
        { kind: "collection", type: "create", id: work, set: { name: "Work", parent: null } },
        ...ids.map((id, i): Change => ({ kind: "bookmark", type: "create", id, set: { address: `https://example.com/${i}`, title: `Page ${i}` }, add: { tags: ["news"], collections: [work] } })),
      ],
      { actor: user },
    );
    return { work, ids };
  }

  test("every write stores its group's summary in the same transaction", async () => {
    const store = await open(databaseName());
    const { ids } = await library(store);
    const stored = await store.apply([{ kind: "bookmark", type: "update", id: first(ids), add: { tags: ["later"] } }], { actor: user });
    expect(stored.groups).toEqual([await store.groupInfo(first(stored.entries).group)]);
    expect(first(stored.groups)).toMatchObject({ entries: 1, actor: user, depth: 0, undoable: true, action: { type: "tag", count: 1, tag: "later", title: "Page 0" } });

    store.db.groups.hook("creating", () => {
      throw new Error("summary write failed");
    });
    await expect(store.apply([{ kind: "bookmark", type: "update", id: first(ids), set: { title: "Lost" } }], { actor: user })).rejects.toThrow("summary write failed");
    expect((await store.get("bookmark", first(ids)))?.title).toBe("Page 0");
    expect(await store.log()).toHaveLength(7);
  });

  test("undo writes the reverted records, entries that name the undone group, and the undo's summary in one transaction, and refuses a second undo", async () => {
    const store = await open(databaseName());
    const { ids } = await library(store);
    const removed = await store.apply(ids.slice(0, 3).map((id): Change => ({ kind: "bookmark", type: "delete", id })), { actor: user });
    const group = first(removed.entries).group;

    const undone = await store.undo(group, { actor: user, redo: false });
    if (undone.status !== "done") throw new Error(undone.status);
    expect(undone.outcomes.every((outcome) => outcome.undone)).toBe(true);
    expect(undone.target.id).toBe(group);
    const undoGroupId = first(undone.stored.entries).group;
    expect(undone.stored.entries.every((entry) => entry.undoes === group && entry.group === undoGroupId)).toBe(true);
    expect(await store.groupInfo(undoGroupId)).toMatchObject({ undoes: group, root: group, depth: 1, action: { type: "remove", count: 3 } });
    for (const id of ids) expect((await store.get("bookmark", id))?.deleted).toBe(false);

    const logLength = (await store.log()).length;
    expect(await store.undo(group, { actor: user, redo: false })).toEqual({ status: "already" });
    expect(await store.undo(undoGroupId, { actor: user, redo: false })).toEqual({ status: "already" });
    expect(await store.log()).toHaveLength(logLength);

    const redone = await store.undo(group, { actor: user, redo: true });
    if (redone.status !== "done") throw new Error(redone.status);
    expect(redone.target.id).toBe(undoGroupId);
    expect(first(redone.stored.groups)).toMatchObject({ root: group, depth: 2 });
    expect((await store.get("bookmark", first(ids)))?.deleted).toBe(true);
    expect(await store.undo(group, { actor: user, redo: true })).toEqual({ status: "already" });
    expect(await store.undo(store.newId(), { actor: user, redo: false })).toEqual({ status: "missing" });
  });

  test("an undo that fails while writing leaves no records, entries, or summary, and the group stays undoable", async () => {
    const store = await open(databaseName());
    const { ids } = await library(store);
    const edit = await store.apply([{ kind: "bookmark", type: "update", id: first(ids), set: { title: "Mine" } }], { actor: user });
    const group = first(edit.entries).group;
    const before = await rawRows(store.db.name);
    const hook = () => {
      throw new Error("log write failed");
    };
    store.db.log.hook("creating", hook);
    await expect(store.undo(group, { actor: user, redo: false })).rejects.toThrow("log write failed");
    store.db.log.hook("creating").unsubscribe(hook);
    expect(await rawRows(store.db.name)).toEqual(before);
    expect((await store.undo(group, { actor: user, redo: false })).status).toBe("done");
    expect((await store.get("bookmark", first(ids)))?.title).toBe("Page 0");
  });

  test("an undo plans and writes in one transaction, so a write sent with it lands after it, not between", async () => {
    const store = await open(databaseName());
    const { ids } = await library(store);
    const edit = await store.apply([{ kind: "bookmark", type: "update", id: first(ids), set: { title: "Mine" } }], { actor: user });
    const [undone] = await Promise.all([
      store.undo(first(edit.entries).group, { actor: user, redo: false }),
      store.apply([{ kind: "bookmark", type: "update", id: first(ids), set: { title: "Later" } }], { actor: user }),
    ]);
    expect(undone.status === "done" && undone.outcomes).toEqual([{ stamp: first(edit.entries).stamp, undone: true }]);
    expect((await store.get("bookmark", first(ids)))?.title).toBe("Later");
  });

  test("a partial undo applies what it can in one group and reports the rest", async () => {
    const store = await open(databaseName());
    const { ids, work } = await library(store);
    const unfiled = await store.apply(
      [
        ...ids.slice(0, 2).map((id): Change => ({ kind: "bookmark", type: "update", id, remove: { collections: [work] } })),
        { kind: "bookmark", type: "update", id: ids[2] as Id, set: { title: "Mine" } },
        { kind: "bookmark", type: "update", id: ids[3] as Id, set: { title: "Mine" } },
      ],
      { actor: user },
    );
    await store.apply([{ kind: "collection", type: "delete", id: work }], { actor: user });
    await store.apply([{ kind: "bookmark", type: "update", id: ids[3] as Id, set: { title: "Later" } }], { actor: user });
    const undone = await store.undo(first(unfiled.entries).group, { actor: user, redo: false });
    if (undone.status !== "done") throw new Error(undone.status);
    expect(undone.outcomes.map((outcome) => outcome.reason ?? "undone")).toEqual(["collection", "collection", "undone", "changed"]);
    expect(new Set(undone.stored.entries.map((entry) => entry.group)).size).toBe(1);
    expect((await store.get("bookmark", ids[2] as Id))?.title).toBe("Page 2");
    expect((await store.get("bookmark", ids[3] as Id))?.title).toBe("Later");
  });

  test("a group merged from another device with an update isn't undoable; a merged undo marks its group undone here too", async () => {
    const laptop = await open(databaseName());
    const desktop = await open(databaseName());
    const { ids } = await library(laptop);
    const edit = await laptop.apply([{ kind: "bookmark", type: "update", id: first(ids), set: { title: "From the laptop" } }], { actor: user });
    const group = first(edit.entries).group;
    await desktop.merge(synced(await laptop.log()));
    expect(await desktop.groupInfo(group)).toMatchObject({ undoable: false });
    expect(await desktop.undo(group, { actor: user, redo: false })).toEqual({ status: "not-undoable" });

    await laptop.undo(group, { actor: user, redo: false });
    const merged = await desktop.merge(synced(await laptop.log()));
    expect(first(merged.groups)).toMatchObject({ undoes: group, root: group, depth: 1 });
    expect(await desktop.undo(group, { actor: user, redo: false })).toEqual({ status: "already" });
    expect(await desktop.get("bookmark", first(ids))).toEqual(await laptop.get("bookmark", first(ids)));
  });

  test("history lists groups newest first in pages, with each chain's newest group, and one record's groups", async () => {
    const store = await open(databaseName());
    const { ids } = await library(store);
    const groups: Id[] = [];
    for (let i = 0; i < 7; i++) {
      const stored = await store.apply([{ kind: "bookmark", type: "update", id: ids[i % 2] as Id, set: { notes: `n${i}` } }], { actor: user });
      groups.push(first(stored.entries).group);
    }
    const undone = await store.undo(groups[6] as Id, { actor: user, redo: false });
    if (undone.status !== "done") throw new Error(undone.status);
    const undoId = first(undone.stored.entries).group;

    const page1 = await store.history({ limit: 3 });
    expect(page1.more).toBe(true);
    expect(page1.items.map((item) => item.group.id)).toEqual([undoId, groups[6], groups[5]]);
    expect(page1.items.map((item) => item.tip.id)).toEqual([undoId, undoId, groups[5]]);
    const page2 = await store.history({ limit: 3, before: (page1.items.at(-1) as HistoryItem).group.last });
    expect(page2.items.map((item) => item.group.id)).toEqual([groups[4], groups[3], groups[2]]);
    const rest = await store.history({ limit: 10, before: (page2.items.at(-1) as HistoryItem).group.last });
    expect(rest.more).toBe(false);
    expect(rest.items).toHaveLength(3);

    const second = await store.history({ limit: 10, record: ids[1] as Id });
    expect(second.items.map((item) => item.group.id)).toEqual([groups[5], groups[3], groups[1], rest.items.at(-1)?.group.id]);
    const firstPage = await store.history({ limit: 2, record: first(ids) });
    expect(firstPage).toMatchObject({ more: true });
    expect(firstPage.items.map((item) => item.group.id)).toEqual([undoId, groups[6]]);

    expect((await store.groupEntries(rest.items.at(-1)?.group.id as Id, { offset: 2, limit: 2 })).map((entry) => entry.op.id)).toEqual([ids[1], ids[2]]);
  });

  test("undoes a removal of 5,000 bookmarks in one transaction", { timeout: 60_000 }, async () => {
    const store = await open(databaseName());
    const ids = Array.from({ length: 5000 }, () => store.newId());
    await store.apply(
      ids.map((id, i): Change => ({ kind: "bookmark", type: "create", id, set: { address: `https://example.com/many/${i}` } })),
      { actor: user },
    );
    const removed = await store.apply(ids.map((id): Change => ({ kind: "bookmark", type: "delete", id })), { actor: user });
    const modes: string[] = [];
    const core = store.db.core;
    const transaction = core.transaction;
    core.transaction = (stores, mode, options) => (modes.push(mode), transaction.call(core, stores, mode, options));
    const undone = await store.undo(first(removed.entries).group, { actor: user, redo: false }).finally(() => (core.transaction = transaction));
    if (undone.status !== "done") throw new Error(undone.status);
    expect(undone.stored.entries).toHaveLength(5000);
    expect(modes).toEqual(["readwrite"]);
    expect(await store.db.bookmarks.filter((bookmark) => bookmark.deleted).count()).toBe(0);
  });

  test("opening a version 4 database summarizes the groups its log already holds", async () => {
    const name = databaseName();
    const old = await open(name);
    const { ids, work } = await library(old);
    const tagged = await old.apply(ids.map((id): Change => ({ kind: "bookmark", type: "update", id, add: { tags: ["later"] } })), { actor: user });
    const renamed = await old.apply([{ kind: "collection", type: "update", id: work, set: { name: "Projects" } }], { actor: user });
    await old.undo(first(tagged.entries).group, { actor: user, redo: false });
    await old.undo(first(tagged.entries).group, { actor: user, redo: true });
    const expected = await Promise.all([...new Set((await old.log()).map((entry) => entry.group))].map((group) => old.groupInfo(group)));
    old.close();
    const rows = await rawRows(name);
    delete rows["groups"];
    await Dexie.delete(name);
    const v4 = new Dexie(name);
    v4.version(1).stores({ bookmarks: "id, createdAt, changed", collections: "id", rules: "id", log: "stamp, group", meta: "key" });
    v4.version(2).stores({ bookmarks: "id, createdAt, changed, address" });
    v4.version(3).stores({ cache: "key" });
    v4.version(4).stores({ bookmarks: "id, createdAt, changed, address, *tags, *collections" });
    for (const [table, items] of Object.entries(rows)) await v4.table(table).bulkAdd(items);
    v4.close();
    expect((await rawSchema(name)).version).toBe(40);

    const reopened = await open(name);
    expect((await rawSchema(name)).version).toBe(LATEST);
    const { items } = await reopened.history({ limit: 10 });
    expect(items.map((item) => item.group)).toEqual(expected.reverse());
    expect(items.map((item) => item.group.depth)).toEqual([2, 1, 0, 0, 0]);
    expect(items[2]?.group.action).toEqual({ type: "renameCollection", count: 1, from: "Work", to: "Projects" });
    expect((await reopened.history({ limit: 10, record: first(ids) })).items.map((item) => item.group.id)).toEqual([items[0]?.group.id, items[1]?.group.id, first(tagged.entries).group, (items.at(-1) as HistoryItem).group.id]);
    expect((await reopened.undo(first(renamed.entries).group, { actor: user, redo: false })).status).toBe("done");
    expect((await reopened.get("collection", work))?.name).toBe("Work");
    reopened.close();
    const { groups, ...upgraded } = await rawRows(name);
    expect(groups).toHaveLength(6);
    expect(upgraded.bookmarks).toEqual(rows.bookmarks);
  });

  test("opening a version 5 database summarizes its groups again, so a group that only names another isn't linked to it", async () => {
    const name = databaseName();
    const old = await open(name);
    const { ids } = await library(old);
    const tagged = await old.apply([{ kind: "bookmark", type: "update", id: first(ids), add: { tags: ["later"] } }], { actor: user });
    const group = first(tagged.entries).group;
    const hostile = await old.merge([claimFromAnotherDevice(old.newId(), group, { kind: "bookmark", type: "update", id: ids[1] as Id, set: {}, add: { tags: ["elsewhere"] }, remove: {} })]);
    const hostileGroup = first(hostile.entries).group;
    old.close();
    const rows = await rawRows(name);
    rows["groups"] = (rows["groups"] as GroupInfo[]).map((info) => (info.id === hostileGroup ? { ...info, root: group, depth: 1 } : info));
    await Dexie.delete(name);
    const v5 = new Dexie(name);
    v5.version(1).stores({ bookmarks: "id, createdAt, changed", collections: "id", rules: "id", log: "stamp, group", meta: "key" });
    v5.version(2).stores({ bookmarks: "id, createdAt, changed, address" });
    v5.version(3).stores({ cache: "key" });
    v5.version(4).stores({ bookmarks: "id, createdAt, changed, address, *tags, *collections" });
    v5.version(5).stores({ log: "stamp, group, [op.id+group]", groups: "id, last, [root+last]" });
    for (const [table, items] of Object.entries(rows)) await v5.table(table).bulkAdd(items);
    v5.close();

    const reopened = await open(name);
    expect((await rawSchema(name)).version).toBe(LATEST);
    expect(await reopened.groupInfo(hostileGroup)).toMatchObject({ undoes: group, root: hostileGroup, depth: 0 });
    expect((await reopened.undo(group, { actor: user, redo: false })).status).toBe("done");
  });
});

function claimFromAnotherDevice(group: Id, undoes: Id, op: Op, restores?: SyncedEntry["restores"], offset = 1000): SyncedEntry {
  const stamp = `${(Date.now() + offset).toString(16).padStart(12, "0")}-0000-bbbbbbbbbbbbbbbb` as SyncedEntry["stamp"];
  return { v: 1, stamp, group, actor: user, op, undoes, ...(restores !== undefined && { restores }) };
}

describe("undo links merged from other devices", () => {
  async function tagged(store: IndexedDbStore) {
    const work = store.newId();
    const ids = Array.from({ length: 3 }, () => store.newId());
    await store.apply(
      [
        { kind: "collection", type: "create", id: work, set: { name: "Work", parent: null } },
        ...ids.map((id, i): Change => ({ kind: "bookmark", type: "create", id, set: { address: `https://example.com/${i}`, title: `Page ${i}` } })),
      ],
      { actor: user },
    );
    const stored = await store.apply(ids.map((id): Change => ({ kind: "bookmark", type: "update", id, add: { tags: ["later"] } })), { actor: user });
    return { ids, group: first(stored.entries).group };
  }

  test("an unrelated edit that names a group in undoes neither marks it undone nor blocks its undo", async () => {
    const store = await open(databaseName());
    const { ids, group } = await tagged(store);
    const hostile = await store.merge([claimFromAnotherDevice(store.newId(), group, { kind: "bookmark", type: "update", id: first(ids), set: {}, add: { tags: ["elsewhere"] }, remove: {} })]);
    expect(first(hostile.groups)).toMatchObject({ undoes: group, root: first(hostile.groups).id, depth: 0, action: { type: "tag", tag: "elsewhere" } });
    expect((await store.get("bookmark", first(ids)))?.tags).toEqual(["elsewhere", "later"]);
    const shown = (await store.history({ limit: 10 })).items.find((item) => item.group.id === group);
    expect(shown?.tip.id).toBe(group);
    expect(await store.undo(group, { actor: user, redo: true })).toEqual({ status: "already" });
    const undone = await store.undo(group, { actor: user, redo: false });
    expect(undone.status === "done" && undone.outcomes.every((outcome) => outcome.undone)).toBe(true);
    expect((await store.getMany("bookmark", ids)).map((bookmark) => bookmark?.tags)).toEqual([["elsewhere"], [], []]);
    expect((await store.undo(group, { actor: user, redo: true })).status).toBe("done");
  });

  test("a group that names a group the log doesn't hold stands alone under its own action and undoes as its entries allow", async () => {
    const store = await open(databaseName());
    const { ids } = await tagged(store);
    const unknown = store.newId();
    const merged = await store.merge([claimFromAnotherDevice(store.newId(), unknown, { kind: "bookmark", type: "delete", id: first(ids) })]);
    const info = first(merged.groups);
    expect(info).toMatchObject({ undoes: unknown, root: info.id, depth: 0, undoable: true, action: { type: "remove", count: 1, title: "Page 0" } });
    const undone = await store.undo(info.id, { actor: user, redo: false });
    expect(undone.status).toBe("done");
    expect((await store.get("bookmark", first(ids)))?.deleted).toBe(false);
    expect((await store.groupInfo(info.id))?.depth).toBe(0);
  });

  test("while a merged undo reverted only part of a group, the group's undo reverts the rest", async () => {
    const store = await open(databaseName());
    const { ids, group } = await tagged(store);
    const partial = await store.merge([claimFromAnotherDevice(store.newId(), group, { kind: "bookmark", type: "update", id: first(ids), set: {}, add: {}, remove: { tags: ["later"] } }, [["tags", "later", null]])]);
    expect(first(partial.groups)).toMatchObject({ root: group, depth: 1 });
    const undone = await store.undo(group, { actor: user, redo: false });
    if (undone.status !== "done") throw new Error(undone.status);
    expect(undone.outcomes.map((outcome) => outcome.reason ?? "undone")).toEqual(["changed", "undone", "undone"]);
    expect((await store.getMany("bookmark", ids)).every((bookmark) => bookmark?.tags.length === 0)).toBe(true);
    expect(await store.undo(group, { actor: user, redo: false })).toEqual({ status: "already" });
  });

  test("a chain of undos merged in any order gets the same summaries and the same undo answers", async () => {
    const laptop = await open(databaseName());
    const { ids } = await tagged(laptop);
    const removed = await laptop.apply([{ kind: "bookmark", type: "delete", id: first(ids) }], { actor: user });
    const group = first(removed.entries).group;
    const undone = await laptop.undo(group, { actor: user, redo: false });
    const redone = await laptop.undo(group, { actor: user, redo: true });
    if (undone.status !== "done" || redone.status !== "done") throw new Error("expected both to apply");
    const chain = [group, first(undone.stored.entries).group, first(redone.stored.entries).group];
    // `bytes` counts `prior`, which only the laptop holds.
    const summaries = (infos: (GroupInfo | undefined)[]) => infos.map((info) => info && { ...info, bytes: undefined });
    const expected = summaries(await Promise.all(chain.map((id) => laptop.groupInfo(id))));
    expect(expected.map((info) => info?.depth)).toEqual([0, 1, 2]);
    const sizes = new Set<string>();
    const log = synced(await laptop.log());
    const base = log.filter((entry) => !chain.includes(entry.group));
    const orders = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ];
    for (const order of orders) {
      const desktop = await open(databaseName());
      await desktop.merge(base);
      for (const i of order) await desktop.merge(log.filter((entry) => entry.group === chain[i]));
      const infos = await Promise.all(chain.map((id) => desktop.groupInfo(id)));
      expect(summaries(infos), `order ${order.join("")}`).toEqual(expected);
      sizes.add(JSON.stringify(infos.map((info) => info?.bytes)));
      expect((await desktop.history({ limit: 10 })).items.slice(0, 3).map((item) => item.tip.id)).toEqual([chain[2], chain[2], chain[2]]);
      expect(await desktop.undo(group, { actor: user, redo: true })).toEqual({ status: "already" });
      const again = await desktop.undo(group, { actor: user, redo: false });
      expect(again.status === "done" && again.target.id).toBe(chain[2]);
      expect((await desktop.get("bookmark", first(ids)))?.deleted).toBe(false);
      desktop.close();
    }
    expect(sizes.size).toBe(1);
  });
});

describe("images", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const image = (bytes: number, capturedAt = 1) => ({ blob: new Blob([new Uint8Array(bytes)], { type: "image/png" }), width: 8, height: 8, capturedAt });

  async function saved(clock?: OpenOptions) {
    const name = databaseName();
    const store = await open(name, clock);
    const id = store.newId();
    await store.apply([createBookmark(id)], { actor: user });
    return { name, store, id };
  }

  test("are stored beside the record, outside the log, the records, and the changes the search index reads", async () => {
    const { store, id } = await saved();
    const before = { log: await store.log(), changes: await store.db.changes.count() };
    expect(await store.writeImages(id, "https://example.com/", { icon: image(10), thumbnail: image(20) })).toEqual({ icon: true, thumbnail: true });
    const [row] = await store.images([id]);
    expect(row?.icon?.blob.size).toBe(10);
    expect(row?.thumbnail?.blob.size).toBe(20);
    expect(await store.log()).toEqual(before.log);
    expect(await store.db.changes.count()).toBe(before.changes);
    expect(Object.keys((await store.get("bookmark", id)) ?? {})).not.toContain("icon");
    await store.writeImages(id, "https://example.com/", { icon: image(11) });
    const [later] = await store.images([id]);
    expect([later?.icon?.blob.size, later?.thumbnail?.blob.size]).toEqual([11, 20]);
  });

  test("land only on a live bookmark at the address they were read from", async () => {
    const { store, id } = await saved();
    expect(await store.writeImages(id, "https://example.com/other", { icon: image(10) })).toEqual({ icon: false, thumbnail: false });
    await store.apply([{ kind: "bookmark", type: "delete", id }], { actor: user });
    expect(await store.writeImages(id, "https://example.com/", { icon: image(10) })).toEqual({ icon: false, thumbnail: false });
    expect(await store.images([id])).toEqual([undefined]);
  });

  test("leave the thumbnail out while thumbnails are off, and Remove thumbnail keeps the icon", async () => {
    const { store, id } = await saved();
    await store.setThumbnails(false);
    expect(await store.thumbnails()).toBe(false);
    expect(await store.writeImages(id, "https://example.com/", { icon: image(10), thumbnail: image(20) })).toEqual({ icon: true, thumbnail: false });
    await store.setThumbnails(true);
    await store.writeImages(id, "https://example.com/", { thumbnail: image(20) });
    expect(await store.removeThumbnail(id)).toBe(true);
    expect(await store.removeThumbnail(id)).toBe(false);
    const [row] = await store.images([id]);
    expect(row?.icon?.blob.size).toBe(10);
    expect(row).not.toHaveProperty("thumbnail");
  });

  test("leave with an address that names another page, by an edit, an undo, a redo, or a merge, and stay through other edits and a change of only the query or the fragment", async () => {
    const { store, id } = await saved();
    const has = async () => (await store.images([id]))[0] !== undefined;
    const keep = async (address: string) => {
      await store.writeImages(id, address, { icon: image(10), thumbnail: image(20) });
      expect(await has()).toBe(true);
    };
    const edit = (set: Partial<Bookmark>) => store.apply([{ kind: "bookmark", type: "update", id, set }], { actor: user });
    await keep("https://example.com/");

    await edit({ title: "Renamed", notes: "Kept" });
    expect(await has()).toBe(true);
    await edit({ address: "https://example.com/?utm_source=feed#top" });
    expect(await has()).toBe(true);
    await store.apply([{ kind: "bookmark", type: "update", id, set: { address: "https://example.com/" } }], { actor: { type: "rule", rule: store.newId() } });
    expect(await has()).toBe(true);

    for (const address of ["https://example.com/other", "https://www.example.com/", "http://example.com/", "https://example.com:8443/"]) {
      await keep((await store.get("bookmark", id))?.address as string);
      await edit({ address });
      expect(await has(), address).toBe(false);
    }

    await keep("https://example.com:8443/");
    const moved = await edit({ address: "https://moved.example.org/" });
    await keep("https://moved.example.org/");
    expect((await store.undo(first(moved.entries).group, { actor: user, redo: false })).status).toBe("done");
    expect((await store.get("bookmark", id))?.address).toBe("https://example.com:8443/");
    expect(await has()).toBe(false);
    await keep("https://example.com:8443/");
    expect((await store.undo(first(moved.entries).group, { actor: user, redo: true })).status).toBe("done");
    expect(await has()).toBe(false);

    const laptop = await open(databaseName());
    await laptop.merge(synced(await store.log()));
    await laptop.apply([{ kind: "bookmark", type: "update", id, set: { address: "https://elsewhere.example.net/page" } }], { actor: user });
    await keep("https://moved.example.org/");
    await store.merge(synced(await laptop.log()));
    expect((await store.get("bookmark", id))?.address).toBe("https://elsewhere.example.net/page");
    expect(await has()).toBe(false);
  });

  test("of a removed bookmark stay for a restore within 30 days and leave with its page text after that", async () => {
    let time = Date.UTC(2026, 0, 1);
    const { store, id } = await saved({ now: () => time });
    await store.writeImages(id, "https://example.com/", { icon: image(10), thumbnail: image(20) });
    const removed = await store.apply([{ kind: "bookmark", type: "delete", id }], { actor: user });
    time += 29 * DAY;
    expect((await store.expireText()).bookmarks).toBe(0);
    expect((await store.undo(first(removed.entries).group, { actor: user, redo: false })).status).toBe("done");
    expect((await store.images([id]))[0]?.thumbnail?.blob.size).toBe(20);

    await store.apply([{ kind: "bookmark", type: "delete", id }], { actor: user });
    time += 31 * DAY;
    expect((await store.expireText()).bookmarks).toBe(1);
    expect(await store.images([id])).toEqual([undefined]);
  });

  test("of a bookmark another device removed without page text leave 30 days after the delete", async () => {
    let time = Date.UTC(2026, 0, 1);
    const { store, id } = await saved({ now: () => time });
    await store.writeImages(id, "https://example.com/", { icon: image(10), thumbnail: image(20) });
    const laptop = await open(databaseName(), { now: () => time });
    await laptop.merge(synced(await store.log()));
    await laptop.apply([{ kind: "bookmark", type: "delete", id }], { actor: user });
    await store.merge(synced(await laptop.log()));
    expect((await store.get("bookmark", id))?.deletedWithText).toBeUndefined();
    time += 29 * DAY;
    await store.expireText();
    expect((await store.images([id]))[0]?.icon?.blob.size).toBe(10);
    time += 2 * DAY;
    expect((await store.expireText()).bookmarks).toBe(0);
    expect(await store.images([id])).toEqual([undefined]);
  });
});

describe("details", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const kettle = (text: string, amount: number): BookmarkDetails => ({ type: "product", name: "Kettle", price: { text, amount }, currency: "USD" });

  async function saved(clock?: OpenOptions) {
    const store = await open(databaseName(), clock);
    const id = store.newId();
    await store.apply([createBookmark(id)], { actor: user });
    return { store, id };
  }

  test("are stored outside the log, History, the group byte counts, and undo, with a changes row for the search index", async () => {
    const { store, id } = await saved();
    const before = { log: await store.db.log.toArray(), groups: await store.db.groups.toArray(), bytes: await store.db.logState.toArray(), history: await store.history({ limit: 50 }) };
    const changes = await store.db.changes.count();
    expect(await store.writeDetails(id, "https://example.com/", kettle("$49.99", 49.99), Date.UTC(2026, 10, 1))).toMatchObject({ id, readAt: Date.UTC(2026, 10, 1) });
    expect(await store.db.changes.count()).toBe(changes + 1);
    expect({ log: await store.db.log.toArray(), groups: await store.db.groups.toArray(), bytes: await store.db.logState.toArray(), history: await store.history({ limit: 50 }) }).toEqual(before);
    expect(JSON.stringify(await store.db.log.toArray())).not.toContain("Kettle");
    const [found] = await store.textsOf([id]);
    expect(found?.details).toEqual({ ...kettle("$49.99", 49.99), priceReadAt: Date.UTC(2026, 10, 1) });
    expect((await store.texts({ limit: 10 }))[0]?.details).toEqual(found?.details);

    const edit = await store.apply([{ kind: "bookmark", type: "update", id, set: { title: "Renamed" } }], { actor: user });
    expect((await store.undo(first(edit.entries).group, { actor: user, redo: false })).status).toBe("done");
    expect((await store.details([id]))[0]?.details).toEqual(found?.details);
    const log = await store.db.log.toArray();
    expect(await store.removeDetails(id)).toBe(true);
    expect(await store.removeDetails(id)).toBe(false);
    expect(await store.details([id])).toEqual([undefined]);
    expect(await store.db.log.toArray()).toEqual(log);
  });

  test("keep the price before a change as previousPrice, and write only for a live bookmark at the read address", async () => {
    const { store, id } = await saved();
    const [nov1, nov28] = [Date.UTC(2026, 10, 1), Date.UTC(2026, 10, 28)];
    await store.writeDetails(id, "https://example.com/", kettle("$49.99", 49.99), nov1);
    await store.writeDetails(id, "https://example.com/", kettle("$39.99", 39.99), nov28);
    expect((await store.details([id]))[0]?.details).toEqual({ ...kettle("$39.99", 39.99), priceReadAt: nov28, previousPrice: { text: "$49.99", amount: 49.99, currency: "USD", readAt: nov1 } });
    expect(await store.writeDetails(id, "https://example.com/other", kettle("$1.00", 1), nov28)).toBeUndefined();
    await store.apply([{ kind: "bookmark", type: "delete", id }], { actor: user });
    expect(await store.writeDetails(id, "https://example.com/", kettle("$1.00", 1), nov28)).toBeUndefined();
    expect((await store.details([id]))[0]?.details).toMatchObject({ price: { text: "$39.99" } });
  });

  test("leave when the address moves to another page, and stay through a change of only the query", async () => {
    const { store, id } = await saved();
    const write = async (address: string) => expect(await store.writeDetails(id, address, kettle("$5.00", 5), 1_800_000_000_000)).toBeDefined();
    const edit = (address: string) => store.apply([{ kind: "bookmark", type: "update", id, set: { address } }], { actor: user });
    await write("https://example.com/");
    await edit("https://example.com/?utm_source=feed");
    expect((await store.details([id]))[0]).toBeDefined();
    await edit("https://example.com/elsewhere");
    expect(await store.details([id])).toEqual([undefined]);
  });

  test("of a removed bookmark stay for a restore within 30 days and leave after that, with page text or without", async () => {
    let time = Date.UTC(2026, 0, 1);
    const { store, id } = await saved({ now: () => time });
    const bare = store.newId();
    await store.apply([{ kind: "bookmark", type: "create", id: bare, set: { address: "https://example.org/" } }], { actor: user });
    await store.writeDetails(id, "https://example.com/", kettle("$5.00", 5), time);
    await store.writeDetails(bare, "https://example.org/", kettle("$6.00", 6), time);
    const removed = await store.apply([{ kind: "bookmark", type: "delete", id }, { kind: "bookmark", type: "delete", id: bare }], { actor: user });
    time += 29 * DAY;
    await store.expireText();
    expect((await store.details([id, bare])).map((row) => row?.details.type)).toEqual(["product", "product"]);
    expect((await store.undo(first(removed.entries).group, { actor: user, redo: false })).status).toBe("done");
    await store.apply([{ kind: "bookmark", type: "delete", id }, { kind: "bookmark", type: "delete", id: bare }], { actor: user });
    time += 31 * DAY;
    await store.expireText();
    expect(await store.details([id, bare])).toEqual([undefined, undefined]);
  });

  test("an import writes the details of the bookmarks it creates and of those it merges into that have none, and keeps details a bookmark has", async () => {
    const store = await open(databaseName());
    const [bare, tagged, held] = [store.newId(), store.newId(), store.newId()];
    await store.apply(
      [bare, tagged, held].map((id, i): Change => ({ kind: "bookmark", type: "create", id, set: { address: `https://example.com/merged-${i}` } })),
      { actor: user },
    );
    const kept: BookmarkDetails = { type: "recipe", name: "Read from the page" };
    await store.writeDetails(held, "https://example.com/merged-2", kept, Date.now());
    const recipe: BookmarkDetails = { type: "recipe", name: "Soup", ingredients: ["1 cup lentils"] };
    const items: ImportItem[] = ["https://example.com/new", "https://example.com/merged-0", "https://example.com/merged-1", "https://example.com/merged-2"].map((address, i) => ({
      address,
      title: "T",
      notes: "",
      tags: i === 2 ? ["soup"] : [],
      folders: [],
      savedAt: undefined,
      archived: false,
      details: recipe,
    }));
    const prepared = await prepareImport({ format: "bkmrk-json", source: "bkmrk", items, folders: [], flattened: 0, rules: [], searches: [], unreadable: 0 });
    const options = { parent: null, newId: () => store.newId(), now: Date.now() };
    expect((await store.read((reader) => planPrepared(reader, prepared, options))).report).toMatchObject({ add: 1, merge: 1, details: 1, unchanged: 1 });
    const seq = (await store.db.changes.toArray()).at(-1)?.seq as number;
    const stored = await store.applyStaged((reader) => planPrepared(reader, prepared, options), "one", { actor: user, imported: "bkmrk" });
    expect(stored.detailed.sort()).toEqual([bare, tagged].sort());
    const created = (await store.db.bookmarks.toArray()).find((bookmark) => bookmark.address === "https://example.com/new") as Bookmark;
    expect((await store.details([created.id, bare, tagged, held])).map((row) => row?.details)).toEqual([recipe, recipe, recipe, kept]);
    expect((await store.db.changes.where("seq").above(seq).toArray()).flatMap((row) => row.bookmarks)).toEqual(expect.arrayContaining([created.id, bare, tagged]));
    expect(JSON.stringify(await store.db.log.toArray())).not.toContain("lentils");
  });
});

describe("link rows", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const row = (id: Id, address: string, status: "ok" | "broken" | "moved"): LinkRow => ({ id, address, status, due: 0, checkedAt: 1 });

  test("stay outside the log and the changes rows, and leave when the address changes at all, by an edit or an undo", async () => {
    const store = await open(databaseName());
    const id = store.newId();
    await store.apply([createBookmark(id)], { actor: user });
    const before = { log: await store.db.log.count(), changes: await store.db.changes.count() };
    await store.db.links.put(row(id, "https://example.com/", "broken"));
    expect({ log: await store.db.log.count(), changes: await store.db.changes.count() }).toEqual(before);
    const edited = await store.apply([{ kind: "bookmark", type: "update", id, set: { address: "https://example.com/?ref=feed" } }], { actor: user });
    expect(await store.linkRows([id])).toEqual([undefined]);
    await store.db.links.put(row(id, "https://example.com/?ref=feed", "broken"));
    await store.undo(first(edited.entries).group, { actor: user, redo: false });
    expect(await store.linkRows([id])).toEqual([undefined]);
    await store.db.links.put(row(id, "https://example.com/", "ok"));
    await store.apply([{ kind: "bookmark", type: "update", id, set: { title: "Renamed" } }], { actor: user });
    expect((await store.linkRows([id]))[0]?.status).toBe("ok");
  });

  test("linkSets lists live bookmarks, archived ones too, whose row for the address they have is broken or moved", async () => {
    const store = await open(databaseName());
    const [broken, moved, archived, removed, stale, fine] = Array.from({ length: 6 }, () => store.newId()) as [Id, Id, Id, Id, Id, Id];
    const address = (i: number) => `https://example.com/${i}`;
    await store.apply(
      [broken, moved, archived, removed, stale, fine].map((id, i): Change => ({ kind: "bookmark", type: "create", id, set: { address: address(i), ...(i === 2 && { archived: true }) } })),
      { actor: user },
    );
    await store.apply([{ kind: "bookmark", type: "delete", id: removed }], { actor: user });
    await store.db.links.bulkPut([row(broken, address(0), "broken"), row(moved, address(1), "moved"), row(archived, address(2), "broken"), row(removed, address(3), "broken"), row(stale, "https://example.com/before", "broken"), row(fine, address(5), "ok")]);
    const sets = await store.linkSets();
    expect([...sets.broken].sort()).toEqual([broken, archived].sort());
    expect(sets.moved).toEqual([moved]);
    expect(sets.cut).toBeUndefined();
  });

  test("linkSets drops rows that no longer apply before it stops at its limit, and names the states it cut", async () => {
    const store = await open(databaseName());
    const ids = Array.from({ length: 8 }, () => store.newId()).sort();
    const address = (i: number) => `https://example.com/${i}`;
    await store.apply(
      ids.map((id, i): Change => ({ kind: "bookmark", type: "create", id, set: { address: address(i) } })),
      { actor: user },
    );
    await store.db.links.bulkPut(ids.map((id, i) => row(id, i < 4 ? "https://example.com/before" : address(i), "broken")));
    expect(await store.linkSets(["broken"], 4)).toEqual({ broken: ids.slice(4), moved: [] });
    expect(await store.linkSets(["broken"], 3)).toEqual({ broken: ids.slice(4, 7), moved: [], cut: ["broken"] });
  });

  test("of a removed bookmark stay for a restore within 30 days and leave after that", async () => {
    let time = Date.UTC(2026, 0, 1);
    const store = await open(databaseName(), { now: () => time });
    const id = store.newId();
    await store.apply([createBookmark(id)], { actor: user });
    await store.db.links.put(row(id, "https://example.com/", "broken"));
    await store.apply([{ kind: "bookmark", type: "delete", id }], { actor: user });
    time += 29 * DAY;
    await store.expireText();
    expect((await store.linkRows([id]))[0]?.status).toBe("broken");
    time += 2 * DAY;
    await store.expireText();
    expect(await store.linkRows([id])).toEqual([undefined]);
  });
});
