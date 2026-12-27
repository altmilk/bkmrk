import { erasedEntry, type BookmarkDetails, filterTest, isLive, LIST_SORTS, sortListed, type Bookmark, resolveFilter, searchDocument, TEXT_KEPT_MS, viewFilter, collectionParents, type Change, type Filter, type Id, type LibraryView, type LogEntry, type Stamp, type SyncedEntry } from "@bkmrk/core";
import { openStore, type IndexedDbStore } from "@bkmrk/storage";
import { Dexie } from "dexie";
import { afterEach, describe, expect, test, vi } from "vitest";
import { EngineClient, type EngineError } from "./client.ts";
import type { EngineReply, EngineRequest, EngineStats, HostOptions } from "./protocol.ts";
import type { StorageStep } from "./storage.test-worker.ts";
import { released } from "./test-helpers.ts";

const user = { type: "user" } as const;
const LONG_MS = 60_000;
vi.setConfig({ testTimeout: LONG_MS });
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup(options: Partial<HostOptions> = {}) {
  const database = `bkmrk-engine-test-${crypto.randomUUID()}`;
  const directory = `engine-test-${crypto.randomUUID()}`;
  const store = await openStore(database);
  cleanups.push(async () => {
    store.close();
    await Dexie.delete(database);
    await (await navigator.storage.getDirectory()).removeEntry(directory, { recursive: true }).catch(() => {});
  });
  const connect = (more: Partial<HostOptions> = {}) => {
    const client = new EngineClient(() => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }), { database, directory, ...options, ...more });
    cleanups.push(() => client.terminate());
    return client;
  };
  return { store, database, directory, connect, engine: connect() };
}

type Engine = EngineClient;

async function all(engine: Engine, query: string, filter: Filter = { type: "all" }): Promise<Id[]> {
  return (await engine.request({ type: "search", query, filter, offset: 0, limit: 5_000 })).ids;
}

const list = (engine: Engine, query: string, view?: LibraryView) => all(engine, query, view === undefined ? { type: "all" } : viewFilter(view));

async function stats(engine: Engine): Promise<EngineStats> {
  return engine.request({ type: "stats" });
}

async function settled(engine: Engine): Promise<EngineStats> {
  let found: EngineStats | undefined;
  await expect
    .poll(
      async () => {
        found = await stats(engine);
        // A worker that started after a build's restart opens the index on its first request.
        if (found.status === "closed") await engine.request({ type: "counts" });
        return found.status === "ready" && found.mergesLeft === 0;
      },
      { timeout: 30_000, interval: 100 },
    )
    .toBe(true);
  return found as EngineStats;
}

interface Saved {
  title?: string;
  address?: string;
  notes?: string;
  text?: string;
  archived?: boolean;
  starred?: boolean;
  tags?: string[];
  collections?: Id[];
  createdAt?: number;
}

async function save(store: IndexedDbStore, saved: Saved[], collections: Id[] = []): Promise<Id[]> {
  const named: Id[] = [];
  for (const id of new Set([...collections, ...saved.flatMap((item) => item.collections ?? [])])) if ((await store.get("collection", id)) === undefined) named.push(id);
  if (named.length > 0) await store.apply(named.map((id, i): Change => ({ kind: "collection", type: "create", id, set: { name: `Collection ${i}`, parent: null } })), { actor: user });
  const ids: Id[] = [];
  const changes = saved.map(({ tags, collections, createdAt, address, ...values }, i): Change => {
    const id = store.newId();
    ids.push(id);
    return { kind: "bookmark", type: "create", id, createdAt: createdAt ?? i, set: { address: address ?? `https://example.com/${i}`, ...values }, add: { tags: tags ?? [], collections: collections ?? [] } };
  });
  if (changes.length > 0) await store.apply(changes, { actor: user });
  return ids;
}

const sorted = (ids: readonly (Id | undefined)[]) => [...ids].sort();

describe("words", () => {
  test("match only bookmarks that have every word of the query", async () => {
    const { store, engine } = await setup();
    const ids = await save(store, [{ title: "Svelte runes explained" }, { title: "Svelte stores" }, { title: "React hooks" }]);
    expect(await all(engine, "svelte runes")).toEqual([ids[0]]);
    expect(sorted(await all(engine, "svelte"))).toEqual(sorted([ids[0], ids[1]]));
    expect(await all(engine, "svelte hooks")).toEqual([]);
  });

  test("match the last word as a prefix and the others as whole words", async () => {
    const { store, engine } = await setup();
    const ids = await save(store, [{ title: "Typescript generics" }, { title: "Types of coffee" }]);
    expect(await all(engine, "gener")).toEqual([ids[0]]);
    expect(sorted(await all(engine, "type"))).toEqual(sorted(ids));
    expect(await all(engine, "gener typescript")).toEqual([]);
    expect(await all(engine, "typescript gener")).toEqual([ids[0]]);
    expect(sorted(await all(engine, "t"))).toEqual(sorted(ids));
    expect(await all(engine, "ty coffee")).toEqual([]);
    const whole = { type: "search", query: "typescript gener", prefix: false, filter: { type: "all" }, offset: 0, limit: 10 } as const;
    expect((await engine.request(whole)).ids).toEqual([]);
    expect((await engine.request({ ...whole, query: "gener", prefix: true })).ids).toEqual([ids[0]]);
    expect((await engine.request({ type: "position", query: "gener", prefix: false, filter: { type: "all" }, id: ids[0] as Id })).position).toBeNull();
    expect((await engine.request({ type: "aggregate", query: "gener", prefix: false, filter: { type: "all" } })).matches).toBe(0);
    expect((await engine.request({ type: "matchCounts", searches: [{ query: "gener", prefix: false, filter: { type: "all" } }, { query: "gener", filter: { type: "all" } }] })).counts).toEqual([0, 1]);
    expect((await engine.request({ type: "summary", ids, query: "gener", prefix: false })).listed).toBe(0);
  });

  test("search the address, notes, tags, and page text", async () => {
    const { store, engine } = await setup();
    const ids = await save(store, [
      { address: "https://github.com/sveltejs/kit" },
      { notes: "Read on the train" },
      { tags: ["recipes"] },
      { text: "The full text of the page mentions zeppelins." },
    ]);
    expect(await all(engine, "github")).toEqual([ids[0]]);
    expect(await all(engine, "sveltejs kit")).toEqual([ids[0]]);
    expect(await all(engine, "train")).toEqual([ids[1]]);
    expect(await all(engine, "recipes")).toEqual([ids[2]]);
    expect(await all(engine, "zeppelins")).toEqual([ids[3]]);
  });

  test("search http, https, and www as words only in a query without other words", async () => {
    const { store, engine } = await setup();
    const ids = await save(store, [{ address: "https://www.example.com/" }, { address: "http://example.org/" }, { title: "Why https everywhere", address: "https://example.net/www" }]);
    for (const query of ["https", "HTTPS://", "http", "www", "www.", "https://www."]) expect(await all(engine, query), query).toEqual([ids[2]]);
    expect(sorted(await all(engine, "example https"))).toEqual(sorted(ids));
    expect(sorted(await all(engine, "www example"))).toEqual(sorted(ids));
  });

  test("find a bookmark by its address as pasted, with the scheme and www.", async () => {
    const { store, engine } = await setup();
    const addresses = [
      "https://github.com/sveltejs/svelte",
      "https://www.news.example.org/2026/zeppelins",
      "http://127.0.0.1:8080/article.html?ref=feed&page=2#part-3",
      "https://example.com/caf%C3%A9/men%C3%BC",
      "https://example.com/docs/",
    ];
    const ids = await save(store, addresses.map((address) => ({ address })));
    for (const [i, id] of ids.entries()) {
      const stored = (await store.get("bookmark", id))?.address ?? "";
      expect(await all(engine, stored), stored).toEqual([id]);
      expect(await all(engine, ` ${stored.toUpperCase()} `), stored).toEqual([id]);
      expect(await all(engine, addresses[i] ?? ""), stored).toEqual([id]);
    }
    expect(await all(engine, "www.news")).toEqual([ids[1]]);
    expect(await all(engine, "zeppelins www")).toEqual([ids[1]]);
    expect(await all(engine, "https://www.news")).toEqual([ids[1]]);
    expect(await all(engine, "https://example.com/café")).toEqual([ids[3]]);
    expect(await all(engine, "github.com/sveltejs")).toEqual([ids[0]]);
  });

  test("read an address in the query as stored addresses read: default ports, case, and dot segments agree", async () => {
    const { store, engine } = await setup();
    const ids = await save(store, [{ address: "https://example.com/docs/page" }, { address: "http://example.org/" }, { title: "Port 443 and port 80" }]);
    for (const query of ["https://example.com:443/docs/page", "HTTPS://EXAMPLE.COM/docs/./old/../page", "https://example.com:443/docs/pa"]) expect(await all(engine, query), query).toEqual([ids[0]]);
    expect(await all(engine, "http://example.org:80/")).toEqual([ids[1]]);
    expect(await all(engine, "443")).toEqual([ids[2]]);
    expect(await all(engine, "port 80")).toEqual([ids[2]]);
  });

  test("find an internationalized host by its Unicode and its ASCII form", async () => {
    const { store, engine } = await setup();
    const ids = await save(store, [{ address: "https://bücher.example/reihe" }, { address: "https://例え.テスト/" }, { address: "https://plain.example/" }]);
    expect((await store.get("bookmark", ids[0] as Id))?.address).toBe("https://xn--bcher-kva.example/reihe");
    for (const query of ["bücher", "bucher reihe", "https://bücher.example/reihe", "https://xn--bcher-kva.example/reihe", "https://büch", "https://www.büch"]) expect(await all(engine, query), query).toEqual([ids[0]]);
    expect(await all(engine, "例え")).toEqual([ids[1]]);
    expect(await all(engine, "テスト")).toEqual([ids[1]]);
  });

  test("rank a title match above a tag match above a page-text match", async () => {
    const { store, engine } = await setup();
    const ids = await save(store, [{ text: "Gardening, gardening, gardening: a page about gardening." }, { tags: ["gardening"] }, { title: "Gardening" }]);
    expect(await all(engine, "gardening")).toEqual([ids[2], ids[1], ids[0]]);
  });

  test("ignore case, punctuation, and diacritics", async () => {
    const { store, engine } = await setup();
    const ids = await save(store, [{ title: "Node.js: the café guide" }, { title: "C'est déjà-vu" }]);
    for (const query of ["NODE.JS", "node js", "cafe", "Café, guide!"]) expect(await all(engine, query), query).toEqual([ids[0]]);
    expect(await all(engine, "deja vu")).toEqual([ids[1]]);
  });

  test("find words in Cyrillic, Greek, and Arabic, and characters in Japanese and Chinese", async () => {
    const { store, engine } = await setup();
    const ids = await save(store, [{ title: "Привет мир" }, { title: "Καλημέρα κόσμε" }, { title: "مرحبا بالعالم" }, { title: "東京タワーの夜景" }, { title: "北京烤鸭" }]);
    expect(await all(engine, "ПРИВЕТ")).toEqual([ids[0]]);
    expect(await all(engine, "привет ми")).toEqual([ids[0]]);
    expect(await all(engine, "καλημερα")).toEqual([ids[1]]);
    expect(await all(engine, "بالعالم")).toEqual([ids[2]]);
    expect(await all(engine, "夜景")).toEqual([ids[3]]);
    expect(await all(engine, "東京")).toEqual([ids[3]]);
    expect(await all(engine, "烤鸭")).toEqual([ids[4]]);
    expect(sorted(await all(engine, "京"))).toEqual(sorted([ids[3], ids[4]]));
  });

  test("an empty query lists every bookmark newest saved first, ties by id, and other queries without words list nothing", async () => {
    const { store, engine } = await setup();
    const ids = await save(store, [
      { title: "Old", createdAt: 10 },
      { title: "New", createdAt: 30 },
      { title: "Middle", createdAt: 20 },
      { title: "Tied with middle", createdAt: 20 },
    ]);
    const newestFirst = [ids[1], ids[3], ids[2], ids[0]];
    expect(await all(engine, "")).toEqual(newestFirst);
    expect(await all(engine, " \t ")).toEqual(newestFirst);
    for (const query of ["!!!", "  -- / ", "́"]) expect(await all(engine, query), query).toEqual([]);
  });

  test("list equal scores newest saved first", async () => {
    const { store, engine } = await setup();
    const ids = await save(store, [
      { title: "Same title", createdAt: 1 },
      { title: "Same title", createdAt: 3 },
      { title: "Same title", createdAt: 2 },
    ]);
    expect(await all(engine, "same title")).toEqual([ids[1], ids[2], ids[0]]);
  });

  test("follow an update and a delete written after the index opened", async () => {
    const { store, engine } = await setup();
    const [renamed, removed] = (await save(store, [{ title: "Before" }, { title: "Removed later" }])) as [Id, Id];
    expect(await all(engine, "before")).toEqual([renamed]);
    await store.apply([{ kind: "bookmark", type: "update", id: renamed, set: { title: "After", text: "Body text" } }], { actor: user });
    await store.apply([{ kind: "bookmark", type: "delete", id: removed }], { actor: user });
    expect(await all(engine, "before")).toEqual([]);
    expect(await all(engine, "after body")).toEqual([renamed]);
    expect(await all(engine, "removed")).toEqual([]);
    expect((await engine.request({ type: "search", query: "", filter: { type: "all" }, offset: 0, limit: 10 })).library).toBe(1);
  });
});

describe("views, filters, counts, and summaries", () => {
  async function library() {
    const { store, engine, ...rest } = await setup();
    const [work, projects, reading, gone] = [store.newId(), store.newId(), store.newId(), store.newId()];
    await store.apply(
      [
        { kind: "collection", type: "create", id: work, set: { name: "Work", parent: null } },
        { kind: "collection", type: "create", id: projects, set: { name: "Projects", parent: work } },
        { kind: "collection", type: "create", id: reading, set: { name: "Reading", parent: null } },
        { kind: "collection", type: "create", id: gone, set: { name: "Gone", parent: null } },
      ],
      { actor: user },
    );
    const ids = await save(store, [
      { title: "Plan one", tags: ["plan"], collections: [projects] },
      { title: "Plan two", tags: ["plan", "old"], collections: [work], archived: true, starred: true },
      { title: "Reading plan", tags: ["plan"], collections: [reading, projects], starred: true },
      { title: "Unfiled plan", collections: [gone] },
      { title: "Unfiled other", tags: ["other"] },
    ]);
    await store.apply([{ kind: "collection", type: "delete", id: gone }], { actor: user });
    return { store, engine, ids, work, projects, reading, gone, ...rest };
  }

  test("each view lists what it holds, for the empty query and for words, newest first", async () => {
    const { engine, ids, work, projects, reading, gone } = await library();
    const [one, two, readingPlan, unfiledPlan, other] = ids;
    expect(await list(engine, "", { type: "all" })).toEqual([other, unfiledPlan, readingPlan, one]);
    expect(await list(engine, "", { type: "unfiled" })).toEqual([other, unfiledPlan]);
    expect(await list(engine, "", { type: "archived" })).toEqual([two]);
    expect(await list(engine, "", { type: "starred" })).toEqual([readingPlan]);
    expect(await list(engine, "", { type: "collection", id: work })).toEqual([readingPlan, one]);
    expect(await list(engine, "plan", { type: "collection", id: projects })).toEqual((await list(engine, "plan")).filter((id) => id === one || id === readingPlan));
    expect(await list(engine, "one", { type: "collection", id: reading })).toEqual([]);
    expect(await list(engine, "", { type: "collection", id: gone })).toEqual([]);
    expect(await list(engine, "", { type: "tag", tag: "plan" })).toEqual([readingPlan, one]);
    expect(await list(engine, "", { type: "tag", tag: "old" })).toEqual([]);
    expect(await list(engine, "plan", { type: "archived" })).toEqual([two]);
    expect(await list(engine, "plan", { type: "unfiled" })).toEqual([unfiledPlan]);
    expect(await list(engine, "")).toHaveLength(5);
    const reply = await engine.request({ type: "search", query: "one", filter: viewFilter({ type: "collection", id: work }), offset: 0, limit: 10 });
    expect(reply).toMatchObject({ ids: [one], matches: 1, total: 2, library: 5, building: false });
  });

  test("counts views, collections with the ones inside them, and tags, and summarizes a selection", async () => {
    const { engine, ids, work, projects, reading } = await library();
    const { building, ...counts } = await engine.request({ type: "counts" });
    expect(building).toBe(false);
    expect(counts).toEqual({
      all: 4,
      unfiled: 2,
      archived: 1,
      starred: 1,
      collections: [
        [work, 2],
        [projects, 2],
        [reading, 1],
      ],
      tags: [
        ["plan", 2, 3],
        ["other", 1, 1],
        ["old", 0, 1],
      ],
    });
    expect(await engine.request({ type: "summary", ids: [ids[2] as Id, ids[1] as Id, ids[2] as Id, "missing" as Id] })).toEqual({
      ids: [ids[2], ids[1]],
      bookmarks: 2,
      archived: 1,
      starred: 2,
      tags: [
        ["plan", 2],
        ["old", 1],
      ],
      collections: [
        [work, 1],
        [projects, 1],
        [reading, 1],
      ].sort((a, b) => (a[0] as string).localeCompare(b[0] as string)),
      building: false,
    });
    expect(await engine.request({ type: "summary", ids: [ids[0] as Id, ids[1] as Id, ids[2] as Id], filter: viewFilter({ type: "collection", id: reading }) })).toEqual({
      ids: [ids[2]],
      bookmarks: 1,
      archived: 0,
      starred: 1,
      tags: [["plan", 1]],
      collections: [
        [projects, 1],
        [reading, 1],
      ].sort((a, b) => (a[0] as string).localeCompare(b[0] as string)),
      building: false,
    });
  });

  test("a summary with a query counts the bookmarks the search lists", async () => {
    const { engine, ids } = await library();
    const asked = [ids[0] as Id, ids[1] as Id, ids[2] as Id, ids[4] as Id];
    const summary = await engine.request({ type: "summary", ids: asked, filter: viewFilter({ type: "all" }), query: "plan" });
    expect(summary).toMatchObject({ ids: [ids[0], ids[2], ids[4]], bookmarks: 3, listed: 2 });
    expect((await engine.request({ type: "summary", ids: asked, query: "!!!" })).listed).toBe(0);
  });

  test("follows updates, removals, and collection moves", async () => {
    const { store, engine, ids, work, reading, projects } = await library();
    const [one, , , , other] = ids as [Id, Id, Id, Id, Id];
    expect(await list(engine, "", { type: "collection", id: reading })).toEqual([ids[2]]);
    await store.apply(
      [
        { kind: "bookmark", type: "update", id: other, add: { collections: [reading] }, remove: { tags: ["other"] } },
        { kind: "bookmark", type: "delete", id: one },
      ],
      { actor: user },
    );
    expect(await list(engine, "", { type: "collection", id: reading })).toEqual([other, ids[2]]);
    expect(await list(engine, "", { type: "tag", tag: "other" })).toEqual([]);
    await store.apply([{ kind: "collection", type: "update", id: reading, set: { parent: work } }], { actor: user });
    expect(await list(engine, "", { type: "collection", id: work })).toEqual([other, ids[2]]);
    expect((await engine.request({ type: "counts" })).collections).toEqual([
      [work, 2],
      [projects, 1],
      [reading, 2],
    ]);
  });

  test("every filter matches what core's filterTest matches over the same bookmarks", { timeout: LONG_MS }, async () => {
    const { store, engine } = await setup();
    const day = 86_400_000;
    const base = Date.UTC(2025, 0, 1);
    const [a, b, c] = [store.newId(), store.newId(), store.newId()];
    await store.apply(
      [
        { kind: "collection", type: "create", id: a, set: { name: "A", parent: null } },
        { kind: "collection", type: "create", id: b, set: { name: "B", parent: a } },
        { kind: "collection", type: "create", id: c, set: { name: "C", parent: null } },
      ],
      { actor: user },
    );
    const sites = ["example.com", "news.example", "www.blog.example"];
    const tags = ["x", "y", "z"];
    const saved: Saved[] = Array.from({ length: 60 }, (_, i) => ({
      title: `Item ${i}`,
      address: `https://${sites[i % 3]}/${i}`,
      archived: i % 5 === 0,
      tags: tags.filter((_, t) => (i >> t) % 2 === 1),
      collections: [[], [a], [b], [c], [b, c]][i % 5] as Id[],
      createdAt: base + i * 7 * day,
      ...(i % 4 === 0 && { text: `page ${i}` }),
      ...(i % 3 === 1 && { notes: i % 2 === 0 ? "--" : `note ${i}` }),
    }));
    const ids = await save(store, saved);
    const parents = collectionParents(await store.collections());
    const facets = await Promise.all(
      ids.map(async (id) => {
        const bookmark = await store.get("bookmark", id);
        const document = searchDocument(bookmark as never, (await store.text(id)) ?? "");
        if (document === undefined) throw new Error("not live");
        return { ...document, hasText: document.textMark !== 0, hasNotes: document.notes !== "" };
      }),
    );
    const filters: Filter[] = [
      { type: "tag", tag: "y" },
      { type: "collections", ids: [a], descendants: true },
      { type: "collections", ids: [a], descendants: false },
      { type: "collections", ids: [b, c], descendants: false },
      { type: "site", site: "blog.example" },
      { type: "site", site: "example.com" },
      { type: "site", site: "example" },
      { type: "site", site: "log.example" },
      { type: "hasNotes" },
      { type: "hasTags" },
      { type: "not", filter: { type: "hasTags" } },
      { type: "archived" },
      { type: "unfiled" },
      { type: "hasText" },
      { type: "saved", after: base + 70 * day, before: base + 140 * day },
      { type: "saved", before: base },
      { type: "changed", after: 0 },
      { type: "not", filter: { type: "unfiled" } },
      { type: "and", filters: [{ type: "tag", tag: "x" }, { type: "not", filter: { type: "archived" } }, { type: "collections", ids: [c], descendants: true }] },
      { type: "or", filters: [{ type: "hasText" }, { type: "tag", tag: "z" }] },
      { type: "or", filters: [] },
      { type: "and", filters: [] },
    ];
    for (const filter of filters) {
      const test = filterTest(resolveFilter(filter, parents));
      const expected = facets.filter((item) => test(item)).map((item) => item.id);
      expect(sorted(await all(engine, "", filter)), JSON.stringify(filter)).toEqual(sorted(expected));
      expect(sorted(await all(engine, "item", filter)), JSON.stringify(filter)).toEqual(sorted(expected));
    }
    for (const query of ["page", "note 1", "ite", "item 4"]) {
      const filter: Filter = { type: "words", query, prefix: true };
      const matched = await all(engine, "", filter);
      expect(sorted(matched), query).toEqual(sorted(await all(engine, query)));
      expect(sorted([...matched, ...(await all(engine, "", { type: "not", filter }))]), query).toEqual(sorted(ids));
    }
    expect(await all(engine, "", { type: "words", query: "ite", prefix: false })).toEqual([]);
    expect(await all(engine, "", { type: "words", query: "item 4", prefix: false })).toEqual([ids[4]]);
    expect(sorted(await all(engine, "", { type: "or", filters: [{ type: "words", query: "page", prefix: false }, { type: "hasNotes" }] }))).toEqual(
      sorted(facets.filter((item) => item.text !== "" || item.hasNotes).map((item) => item.id)),
    );
  });

  test("aggregates matches by tag, site, collection, and month, the most common first", async () => {
    const { store, engine } = await setup();
    const [a, b] = [store.newId(), store.newId()];
    await store.apply(
      [
        { kind: "collection", type: "create", id: a, set: { name: "A", parent: null } },
        { kind: "collection", type: "create", id: b, set: { name: "B", parent: a } },
      ],
      { actor: user },
    );
    await save(store, [
      { title: "one", address: "https://www.example.com/1", tags: ["x", "y"], collections: [a, b], createdAt: Date.UTC(2026, 0, 31, 23, 59) },
      { title: "two", address: "https://example.com/2", tags: ["x"], collections: [b], createdAt: Date.UTC(2026, 1, 1) },
      { title: "three", address: "https://other.example/3", tags: ["z"], createdAt: Date.UTC(2026, 1, 15) },
      { title: "four", address: "https://other.example/4", tags: ["x"], archived: true, createdAt: Date.UTC(2025, 11, 1) },
    ]);
    const months = [Date.UTC(2026, 0, 1), Date.UTC(2026, 1, 1), Date.UTC(2026, 2, 1)];
    const reply = await engine.request({ type: "aggregate", query: "", filter: viewFilter({ type: "all" }), tags: 2, sites: 5, collections: true, months });
    expect(reply).toEqual({
      matches: 3,
      tags: {
        buckets: [
          ["x", 2],
          ["y", 1],
        ],
        distinct: 3,
      },
      sites: {
        buckets: [
          ["example.com", 2],
          ["other.example", 1],
        ],
        distinct: 2,
      },
      collections: [
        [a, 2],
        [b, 2],
      ],
      months: [
        [months[0], 1],
        [months[1], 2],
      ],
      building: false,
    });
    const words = await engine.request({ type: "aggregate", query: "t", filter: { type: "all" }, tags: 10 });
    expect(words).toEqual({ matches: 2, tags: { buckets: [["x", 1], ["z", 1]], distinct: 2 }, building: false });
  });
});

describe("details", () => {
  const recipe: BookmarkDetails = { type: "recipe", name: "Weeknight dal", authors: ["Priya Rao"], ingredients: ["1 cup red lentils", "2 cloves garlic"], steps: ["Simmer with turmeric."], rating: { value: 4.8, count: 20 } };
  const cheap: BookmarkDetails = { type: "product", name: "Kettle", brand: "Acme", price: { text: "$49.99", amount: 49.99 }, currency: "USD", rating: { value: 3.9 } };
  const dear: BookmarkDetails = { type: "product", name: "Espresso machine", price: { text: "€1.299,00", amount: 1299 }, currency: "EUR" };
  const article: BookmarkDetails = { type: "article", headline: "City votes", authors: ["Jane Doe"], description: "A summary nobody searches" };

  test("filter by type, price, and rating, find words below the title, and follow writes and removals across segments and merges", { timeout: LONG_MS }, async () => {
    const { store, engine, connect } = await setup({ inlineMergeBytes: 0, idleMs: 60_000 });
    const ids = await save(store, [{ title: "One" }, { title: "Two" }, { title: "Three" }, { title: "Four" }, { title: "Five" }]);
    const [r, p1, p2, a, none] = ids as [Id, Id, Id, Id, Id];
    for (const [id, details] of [[r, recipe], [p1, cheap], [p2, dear], [a, article]] as const) {
      await store.writeDetails(id, (await store.get("bookmark", id))?.address as string, details, Date.UTC(2026, 10, 28));
      expect(await all(engine, "", { type: "hasDetails" })).toContain(id);
    }
    const check = async (client: Engine) => {
      expect(sorted(await all(client, "", { type: "hasDetails" }))).toEqual(sorted([r, p1, p2, a]));
      expect(await all(client, "", { type: "kind", kind: "recipe" })).toEqual([r]);
      expect(sorted(await all(client, "", { type: "kind", kind: "product" }))).toEqual(sorted([p1, p2]));
      expect(await all(client, "", { type: "price", max: 50, exclusive: true })).toEqual([p1]);
      expect(await all(client, "", { type: "price", min: 100, exclusive: false })).toEqual([p2]);
      expect(await all(client, "", { type: "price", min: 49.99, max: 49.99, exclusive: false })).toEqual([p1]);
      expect(sorted(await all(client, "", { type: "rating", min: 3.9, exclusive: false }))).toEqual(sorted([r, p1]));
      expect(await all(client, "", { type: "rating", min: 4, exclusive: false })).toEqual([r]);
      expect(await all(client, "", { type: "not", filter: { type: "hasDetails" } })).toEqual([none]);
      expect(await all(client, "lentils")).toEqual([r]);
      expect(await all(client, "turmeric")).toEqual([r]);
      expect(await all(client, "priya")).toEqual([r]);
      expect(await all(client, "jane doe")).toEqual([a]);
      expect(await all(client, "acme")).toEqual([p1]);
      expect(await all(client, "espresso")).toEqual([p2]);
      expect(await all(client, "nobody")).toEqual([]);
      const reply = await client.request({ type: "aggregate", query: "", filter: { type: "all" }, kinds: true });
      expect(reply.kinds?.buckets).toEqual([["product", 2], ["article", 1], ["recipe", 1]]);
    };
    await check(engine);
    expect((await stats(engine)).segments).toBeGreaterThan(3);
    engine.terminate();
    const merged = connect({ idleMs: 20 });
    expect((await settled(merged)).timings.merges).toBeGreaterThan(0);
    await check(merged);

    await store.removeDetails(r);
    await store.writeDetails(p1, (await store.get("bookmark", p1))?.address as string, { ...cheap, price: { text: "$129.00", amount: 129 } }, Date.UTC(2026, 10, 29));
    expect(await all(merged, "lentils")).toEqual([]);
    expect(await all(merged, "", { type: "kind", kind: "recipe" })).toEqual([]);
    expect(sorted(await all(merged, "", { type: "price", min: 100, exclusive: false }))).toEqual(sorted([p1, p2]));
    expect(await all(merged, "", { type: "price", max: 50, exclusive: true })).toEqual([]);
  });
});

describe("paging", () => {
  test("pages join into the whole order, and position finds a match's place", async () => {
    const { store, engine } = await setup();
    const ids = await save(
      store,
      Array.from({ length: 95 }, (_, i) => ({ title: i % 3 === 0 ? "alpha alpha" : "alpha", createdAt: i % 7 })),
    );
    for (const query of ["", "alpha"]) {
      const whole = await all(engine, query);
      expect(whole).toHaveLength(95);
      const pages: Id[] = [];
      for (let offset = 0; offset < 95; offset += 20) {
        const page = await engine.request({ type: "search", query, filter: { type: "all" }, offset, limit: 20 });
        expect(page.matches).toBe(95);
        pages.push(...page.ids);
      }
      expect(pages).toEqual(whole);
      for (const at of [0, 37, 94]) expect((await engine.request({ type: "position", query, filter: { type: "all" }, id: whole[at] as Id })).position).toBe(at);
    }
    expect((await engine.request({ type: "position", query: "alpha", filter: { type: "archived" }, id: ids[0] as Id })).position).toBeNull();
    expect((await engine.request({ type: "search", query: "", filter: { type: "all" }, offset: 200, limit: 20 })).ids).toEqual([]);
  });

  test("merges leave the order as it was, and a page that names an older generation says stale", { timeout: LONG_MS }, async () => {
    const { store, engine } = await setup({ idleMs: 60_000, inlineMergeBytes: 0 });
    const text = (i: number, words: number) => Array.from({ length: words }, (_, j) => ((i + j) % 5 === 0 ? "common" : "filler")).join(" ");
    const ids: Id[] = [];
    // Separate saves make separate segments, which the idle merges would join.
    for (let batch = 0; batch < 6; batch++) ids.push(...(await save(store, Array.from({ length: 100 }, (_, n) => ({ title: (batch * 100 + n) % 4 === 0 ? "common title" : "title", text: text(batch * 100 + n, (batch * 100 + n) % 3 === 0 ? 400 : 5 + (n % 23)), createdAt: batch * 100 + n })))));
    expect(await all(engine, "common")).toHaveLength(600);
    await store.apply(
      ids.filter((_, i) => i % 3 === 0).map((id, i): Change => ({ kind: "bookmark", type: "update", id, set: { text: text(i, 5 + (i % 11)) } })),
      { actor: user },
    );
    const before = await all(engine, "common");
    const page = await engine.request({ type: "search", query: "common", filter: { type: "all" }, offset: 0, limit: 200 });
    expect(page.ids).toEqual(before.slice(0, 200));
    expect((await engine.request({ type: "search", query: "common", filter: { type: "all" }, offset: 200, limit: 200, generation: page.generation })).stale).toBeUndefined();
    await engine.request({ type: "mergeAll" });
    expect(await all(engine, "common")).toEqual(before);
    const next = await engine.request({ type: "search", query: "common", filter: { type: "all" }, offset: 200, limit: 200, generation: page.generation });
    expect(next.stale).toBe(true);
    expect(next.generation).not.toBe(page.generation);
    const again = await engine.request({ type: "search", query: "common", filter: { type: "all" }, offset: 200, limit: 200, generation: next.generation });
    expect(again.stale).toBeUndefined();
    expect(again.ids).toEqual(before.slice(200, 400));
  });
});

describe("sorts", () => {
  const TITLES = ["Éclair recipes", "eclair basics", "", "Zebra crossing", "apple pie", "   ", "Äpfel", "ß rules", "banana", "Ólafur", "ÉCLAIR"];
  const HOSTS = ["www.example.com", "example.com", "docs.example.com", "a.test", "www.b.test", "Z.test"];

  test("each sort lists the order core's compareListed gives the records, across segments, merges, and pages, with the starred filter and `opened` too", { timeout: LONG_MS }, async () => {
    const { store, engine } = await setup({ idleMs: 60_000, inlineMergeBytes: 0 });
    const ids: Id[] = [];
    for (let batch = 0; batch < 4; batch++) {
      const saved = Array.from({ length: 40 }, (_, n) => {
        const i = batch * 40 + n;
        return { title: TITLES[i % TITLES.length] as string, address: `https://${HOSTS[i % HOSTS.length] as string}/${i}`, createdAt: i % 9, notes: i % 2 === 0 ? "alpha" : "", starred: i % 3 === 0 };
      });
      ids.push(...(await save(store, saved)));
      await all(engine, "");
    }
    await store.apply(
      ids.filter((_, i) => i % 7 === 0).map((id, i): Change => ({ kind: "bookmark", type: "update", id, set: { notes: `edited ${i} alpha` } })),
      { actor: user },
    );
    const records = (await store.db.bookmarks.toArray()).filter(isLive) as Bookmark[];
    const matched = new Set(await all(engine, "alpha"));
    expect(matched.size).toBeGreaterThan(0);
    expect(matched.size).toBeLessThan(records.length);
    for (const sort of LIST_SORTS) {
      for (const query of ["", "alpha"]) {
        const ask = (offset: number, limit: number, generation?: string) =>
          engine.request({ type: "search", query, filter: { type: "all" }, sort, offset, limit, ...(generation !== undefined && { generation }) });
        const whole = (await ask(0, 5_000)).ids;
        if (sort !== "best" || query === "") {
          const listed = sortListed(query === "" ? records : records.filter((record) => matched.has(record.id)), sort).map((record) => record.id);
          expect(whole, `${sort} "${query}"`).toEqual(listed);
        }
        const starred = await engine.request({ type: "search", query, filter: { type: "starred" }, sort, offset: 0, limit: 5_000 });
        expect(starred.ids, `starred ${sort} "${query}"`).toEqual(whole.filter((id) => records.find((record) => record.id === id)?.starred));
        expect((await engine.request({ type: "search", query, filter: { type: "all" }, sort, offset: 0, limit: 5_000, opened: true })).ids, `opened ${sort} "${query}"`).toEqual(whole);
        const first = await ask(0, 50);
        expect(first.ids).toEqual(whole.slice(0, 50));
        expect((await ask(50, 50, first.generation)).ids).toEqual(whole.slice(50, 100));
        for (const at of [0, 33, whole.length - 1]) expect((await engine.request({ type: "position", query, filter: { type: "all" }, sort, id: whole[at] as Id })).position).toBe(at);
      }
    }
    const before = new Map<string, Id[]>();
    const generations = new Map<string, string>();
    for (const sort of LIST_SORTS) {
      const page = await engine.request({ type: "search", query: "", filter: { type: "all" }, sort, offset: 0, limit: 50 });
      before.set(sort, (await engine.request({ type: "search", query: "", filter: { type: "all" }, sort, offset: 0, limit: 5_000 })).ids);
      generations.set(sort, page.generation);
    }
    expect((await stats(engine)).segments).toBeGreaterThan(1);
    await engine.request({ type: "mergeAll" });
    for (const sort of LIST_SORTS) {
      const next = await engine.request({ type: "search", query: "", filter: { type: "all" }, sort, offset: 50, limit: 50, generation: generations.get(sort) as string });
      expect(next.stale).toBe(true);
      const pages: Id[] = [];
      for (let offset = 0; offset < records.length; offset += 50) pages.push(...(await engine.request({ type: "search", query: "", filter: { type: "all" }, sort, offset, limit: 50, generation: next.generation })).ids);
      expect(pages, sort).toEqual(before.get(sort));
    }
  });
});

/** Ends `engine`'s worker and waits until it holds no handle on the files in `directory`, so the page can write them. */
async function end(engine: Engine, directory: string): Promise<void> {
  engine.terminate();
  await released(directory);
}

async function filesHold(directory: string, text: string): Promise<boolean> {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(directory);
  const wanted = new TextEncoder().encode(text);
  for await (const [, entry] of dir.entries()) {
    if (entry.kind !== "file") continue;
    const bytes = new Uint8Array(await (await (entry as FileSystemFileHandle).getFile()).arrayBuffer());
    for (let at = bytes.indexOf(wanted[0] as number); at !== -1; at = bytes.indexOf(wanted[0] as number, at + 1)) {
      if (wanted.every((byte, i) => bytes[at + i] === byte)) return true;
    }
  }
  return false;
}

type Damage = "truncate" | "footer" | "term" | "postings" | "fast" | "state";

async function damage(directory: string, how: Damage): Promise<void> {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(directory);
  const read = async (slot: number) => ({ slot, ...(JSON.parse((await (await (await dir.getFileHandle(`state-${slot}.json`)).getFile()).text()) || "{}") as { generation?: number; files?: Record<string, [number, number]> }) });
  const [newest] = [await read(0), await read(1)].sort((a, b) => (b.generation ?? 0) - (a.generation ?? 0));
  if (how === "state") {
    const handle = await dir.getFileHandle(`state-${newest?.slot}.json`);
    const size = (await handle.getFile()).size;
    const writable = await handle.createWritable();
    await writable.write(new Uint8Array(size));
    await writable.close();
    return;
  }
  const extension = { truncate: ".idx", footer: ".idx", term: ".term", postings: ".idx", fast: ".fast" }[how];
  const [, [start, size]] = Object.entries(newest?.files ?? {})
    .filter(([name]) => name.endsWith(extension))
    .sort(([, a], [, b]) => b[1] - a[1])[0] as [string, [number, number]];
  const data = await dir.getFileHandle("data");
  const writable = await data.createWritable({ keepExistingData: true });
  if (how === "truncate") await writable.truncate(start + size - 1);
  else if (how === "footer") await writable.write({ type: "write", position: start + size - 16, data: new Uint8Array(16).fill(0xff) });
  else {
    const length = Math.min(4096, Math.floor(size / 3));
    const junk = Uint8Array.from({ length }, (_, i) => (i * 131 + 7) & 0xff);
    await writable.write({ type: "write", position: start + Math.floor((size - length) / 2), data: junk });
  }
  await writable.close();
}

describe("staleness and rebuilds", () => {
  test("a new worker opens the stored index and catches up on writes made while none ran", async () => {
    const { store, engine, connect } = await setup();
    const [first] = await save(store, [{ title: "first" }]);
    expect(await all(engine, "first")).toEqual([first]);
    expect((await stats(engine)).loaded).toBe("missing");
    engine.terminate();
    const [second] = await save(store, [{ title: "second" }]);
    const reopened = connect();
    expect(await all(reopened, "second")).toEqual([second]);
    expect(await stats(reopened)).toMatchObject({ loaded: "opened", documents: 2 });
  });

  test.each(["whole", "marked damaged"] as const)("a new worker waits for the handles another worker holds on an index %s, then answers", async (how) => {
    const { store, engine, connect, directory } = await setup();
    const [id] = await save(store, [{ title: "held" }]);
    expect(await all(engine, "held")).toEqual([id]);
    await end(engine, directory);
    // A worker that ended holds its handles for a moment; this one holds them for a second.
    const holder = new Worker(new URL("./storage.test-worker.ts", import.meta.url), { type: "module" });
    cleanups.push(() => holder.terminate());
    const opened = new Promise((resolve) => holder.addEventListener("message", resolve, { once: true }));
    holder.postMessage({ type: "open", directory } satisfies StorageStep);
    await opened;
    if (how === "marked damaged") await (await (await navigator.storage.getDirectory()).getDirectoryHandle(directory)).getFileHandle("damaged", { create: true });
    setTimeout(() => holder.terminate(), 1_000);
    const reopened = connect();
    expect(await all(reopened, "held")).toEqual([id]);
    expect((await stats(reopened)).loaded).toBe(how === "whole" ? "opened" : "damaged");
  });

  test("catches up on a merged entry older than the newest it applied, without a rebuild", async () => {
    const { store, engine } = await setup();
    await save(store, [{ title: "local" }]);
    const laptop = await openStore(`bkmrk-engine-test-${crypto.randomUUID()}`);
    cleanups.push(() => laptop.close());
    const id = laptop.newId();
    const { entries } = await laptop.apply([{ kind: "bookmark", type: "create", id, set: { address: "https://example.com/merged", title: "merged" } }], { actor: user });
    expect(await all(engine, "local")).toHaveLength(1);
    await save(store, [{ title: "newer" }]);
    expect(await all(engine, "newer")).toHaveLength(1);
    await store.merge(entries.map(({ v, stamp, group, actor, op }): SyncedEntry => ({ v, stamp, group, actor, op })));
    expect(await all(engine, "merged")).toEqual([id]);
    expect(await stats(engine)).toMatchObject({ loaded: "missing", documents: 3 });
  });

  test("rebuilds an index built from another database", async () => {
    const { store, engine, directory } = await setup();
    await save(store, [{ title: "first library" }]);
    expect(await all(engine, "first")).toHaveLength(1);
    engine.terminate();
    const other = `bkmrk-engine-test-${crypto.randomUUID()}`;
    const second = await openStore(other);
    cleanups.push(async () => {
      second.close();
      await Dexie.delete(other);
    });
    const [id] = await save(second, [{ title: "second library" }]);
    const client = new EngineClient(() => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }), { database: other, directory });
    cleanups.push(() => client.terminate());
    expect(await all(client, "library")).toEqual([id]);
    expect((await stats(client)).loaded).toBe("stale");
  });

  const pages = () => Array.from({ length: 120 }, (_, i) => ({ title: `survivor ${i}`, text: Array.from({ length: 60 }, (_, j) => `t${i}w${j}`).join(" ") }));

  test.each(["truncate", "footer", "term", "postings", "fast", "state"] as const)("rebuilds an index whose files were damaged while no worker ran (%s)", async (how) => {
    const { store, engine, connect, directory } = await setup();
    const ids = await save(store, pages());
    expect(await all(engine, "t7w3")).toEqual([ids[7]]);
    await end(engine, directory);
    await damage(directory, how);
    const reopened = connect();
    expect(await all(reopened, "t7w3")).toEqual([ids[7]]);
    expect(sorted(await all(reopened, "survivor"))).toEqual(sorted(ids));
    if (how !== "state") expect((await stats(reopened)).loaded).toBe("damaged");
  });

  test("rebuilds an index whose term dictionary fails only when a search reads it, and answers that search", { timeout: LONG_MS }, async () => {
    const { store, engine, connect, directory } = await setup();
    const ids = await save(store, Array.from({ length: 1_500 }, (_, i) => ({ title: `survivor ${i}`, text: Array.from({ length: 40 }, (_, j) => `t${i}w${j}`).join(" ") })));
    expect(await all(engine, "t7w3")).toEqual([ids[7]]);
    await end(engine, directory);
    await damage(directory, "term");
    // Without the checksums, opening the files reads only their footers, which still parse.
    const reopened = connect({ verify: false });
    expect((await reopened.request({ type: "counts" })).all).toBe(1_500);
    expect((await stats(reopened)).loaded).toBe("opened");
    for (let i = 0; i < 1_500; i += 7) expect(await all(reopened, `t${i}w`)).toEqual([ids[i]]);
    expect(sorted(await all(reopened, "survivor"))).toEqual(sorted(ids));
    expect((await stats(reopened)).loaded).toBe("damaged");
  });

  test("an `opened` search over a missing index answers building and starts no build, and answers from an index that opens", async () => {
    const { store, engine, connect, directory } = await setup();
    const [id] = await save(store, [{ title: "suggested" }]);
    const opened = (client: Engine) => client.request({ type: "search", query: "sugg", filter: { type: "all" }, offset: 0, limit: 5, opened: true });
    expect(await opened(engine)).toMatchObject({ ids: [], building: true });
    expect(await stats(engine)).toMatchObject({ status: "closed", documents: 0 });
    expect(await all(engine, "suggested")).toEqual([id]);
    expect(await opened(engine)).toMatchObject({ ids: [id], building: false });
    await end(engine, directory);
    const reopened = connect();
    expect(await opened(reopened)).toMatchObject({ ids: [id], building: false });
    expect((await stats(reopened)).loaded).toBe("opened");
  });

  test("rebuilds an index written with another tokenizer or engine format", async () => {
    const { store, engine, connect, directory } = await setup();
    const [id] = await save(store, [{ title: "versioned" }]);
    expect(await all(engine, "versioned")).toEqual([id]);
    await end(engine, directory);
    for (const change of [{ tokenizer: 0 }, { format: "bkmrk-search 0" }]) {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(directory);
      for (const slot of [0, 1]) {
        const handle = await dir.getFileHandle(`state-${slot}.json`);
        const text = await (await handle.getFile()).text();
        if (text === "") continue;
        const state = JSON.parse(text) as { atomic: Record<string, string> };
        state.atomic["bkmrk.json"] = JSON.stringify({ ...JSON.parse(state.atomic["bkmrk.json"] as string), ...change });
        const writable = await handle.createWritable();
        await writable.write(JSON.stringify(state));
        await writable.close();
      }
      const reopened = connect();
      expect(await all(reopened, "versioned")).toEqual([id]);
      expect((await stats(reopened)).loaded).toBe("incompatible");
      await end(reopened, directory);
    }
  });
});

describe("builds", () => {
  const distinctWords = (i: number, count: number) => Array.from({ length: count }, (_, j) => `w${i}x${j}`).join(" ");

  test("a chunked build answers searches with what it has committed, then restarts its worker", { timeout: LONG_MS }, async () => {
    const { store, engine } = await setup({ chunk: 50, buildBudget: 64 << 10, inlineBuild: 0 });
    await save(
      store,
      Array.from({ length: 1_500 }, (_, i) => ({ title: `bulk ${i}`, text: `page ${i} ${distinctWords(i, 80)}` })),
    );
    const seen: EngineReply<Extract<EngineRequest, { type: "search" }>>[] = [];
    const last = (await store.db.bookmarks.orderBy(":id").reverse().limit(100).primaryKeys()) as Id[];
    const summaries: EngineReply<Extract<EngineRequest, { type: "summary" }>>[] = [];
    for (;;) {
      // Sent together, so no request follows the last reply of the build's worker and starts another worker before the poll below.
      const [reply, summary] = await Promise.all([engine.request({ type: "search", query: "bulk", filter: { type: "all" }, offset: 0, limit: 1 }), engine.request({ type: "summary", ids: last })]);
      seen.push(reply);
      summaries.push(summary);
      if (!reply.building) break;
    }
    // The build reads bookmarks in id order, so the last 100 come last: a summary of them that counts fewer says that the index is building.
    const before = summaries.filter((summary) => summary.bookmarks < 100);
    expect(before.length).toBeGreaterThan(0);
    expect(before.every((summary) => summary.building)).toBe(true);
    const partial = seen.filter((reply) => reply.building);
    expect(partial.length).toBeGreaterThan(1);
    expect(partial.some((reply) => reply.matches > 0 && reply.matches < 1_500)).toBe(true);
    expect(seen.at(-1)?.matches).toBe(1_500);
    await expect.poll(() => engine.started, { timeout: 10_000 }).toBe(1);
    expect(await all(engine, "page 1499")).toHaveLength(1);
    expect(engine.started).toBe(2);
    expect((await stats(engine)).loaded).toBe("opened");
    expect(await engine.request({ type: "summary", ids: last })).toMatchObject({ bookmarks: 100, building: false });
  });

  test("a build cut short by its worker ending resumes where it committed and sees writes made meanwhile", { timeout: LONG_MS }, async () => {
    const { store, engine, connect } = await setup({ chunk: 50, buildBudget: 32 << 10, inlineBuild: 0 });
    const ids = await save(
      store,
      Array.from({ length: 800 }, (_, i) => ({ title: `resumable ${i}`, text: distinctWords(i, 80) })),
    );
    await expect.poll(async () => (await engine.request({ type: "search", query: "", filter: { type: "all" }, offset: 0, limit: 1 })).matches, { interval: 10 }).toBeGreaterThan(0);
    engine.terminate();
    await store.apply([{ kind: "bookmark", type: "update", id: ids[799] as Id, set: { title: "renamed" } }], { actor: user });
    await store.apply([{ kind: "bookmark", type: "delete", id: ids[0] as Id }], { actor: user });
    const resumed = connect();
    await resumed.request({ type: "search", query: "", filter: { type: "all" }, offset: 0, limit: 1 });
    const first = await stats(resumed);
    expect(first).toMatchObject({ loaded: "opened", status: "building" });
    expect(first.documents).toBeGreaterThan(0);
    await settled(resumed);
    expect(await all(resumed, "renamed")).toEqual([ids[799]]);
    expect((await resumed.request({ type: "search", query: "resumable", filter: { type: "all" }, offset: 0, limit: 1 })).matches).toBe(798);
  });

  function onFullDisk(database: string, directory: string, writes: number, options: Partial<HostOptions> = {}) {
    const failed = { count: 0 };
    const channel = new BroadcastChannel("full-disk");
    channel.addEventListener("message", () => failed.count++);
    const engine = new EngineClient(() => new Worker(new URL("./full-disk.test-worker.ts", import.meta.url), { type: "module", name: String(writes) }), { database, directory, ...options });
    cleanups.push(() => {
      engine.terminate();
      channel.close();
    });
    return { engine, failed };
  }

  test("a build whose first write fails answers with the error, and the next request builds the index", async () => {
    const { store, database, directory } = await setup();
    const ids = await save(store, [{ title: "kite one" }, { title: "kite two" }]);
    const { engine } = onFullDisk(database, directory, 0);
    await expect(all(engine, "kite")).rejects.toThrow("the disk is full");
    expect(sorted(await all(engine, "kite"))).toEqual(sorted(ids));
    await store.apply([{ kind: "bookmark", type: "update", id: ids[0] as Id, set: { title: "kite three" } }], { actor: user });
    expect(sorted(await all(engine, "kite"))).toEqual(sorted(ids));
    expect(await stats(engine)).toMatchObject({ status: "ready", documents: 2 });
  });

  test("a chunked build whose write fails resumes with the next request and indexes each bookmark once", { timeout: LONG_MS }, async () => {
    const options = { chunk: 50, buildBudget: 32 << 10, inlineBuild: 0 };
    const { store, database, directory } = await setup();
    await save(
      store,
      Array.from({ length: 800 }, (_, i) => ({ title: `resumable ${i}`, text: distinctWords(i, 80) })),
    );
    const { engine, failed } = onFullDisk(database, directory, 30, options);
    await expect.poll(async () => (await engine.request({ type: "search", query: "resumable", filter: { type: "all" }, offset: 0, limit: 1 })).building, { timeout: 30_000, interval: 50 }).toBe(false);
    expect(failed.count).toBeGreaterThan(0);
    const found = await all(engine, "resumable");
    expect(found).toHaveLength(800);
    expect(new Set(found).size).toBe(800);
  });

  test("rebuilds an index whose newest applied write the database lost and gave its number to another write of the bookmark", async () => {
    const { store, engine, connect, directory } = await setup();
    const [id] = await save(store, [{ title: "kept" }]);
    const update = (notes: string) => store.apply([{ kind: "bookmark", type: "update", id: id as Id, set: { notes } }], { actor: user });
    await update("lost");
    expect(await all(engine, "lost")).toEqual([id]);
    await end(engine, directory);
    const newest = await store.db.changes.orderBy(":id").last();
    await update("rewritten");
    await store.db.changes.clear();
    await store.db.changes.put({ seq: newest?.seq as number, bookmarks: [id as Id], collections: false });
    const reopened = connect();
    expect(await all(reopened, "rewritten")).toEqual([id]);
    expect(await all(reopened, "lost")).toEqual([]);
    expect(await stats(reopened)).toMatchObject({ loaded: "stale" });
  });

  test("rebuilds an index that holds writes the database lost", async () => {
    const { store, engine, connect, directory } = await setup();
    const ids = await save(store, [{ title: "kept" }, { title: "lost" }]);
    expect(await all(engine, "lost")).toEqual([ids[1]]);
    await store.apply([{ kind: "bookmark", type: "update", id: ids[0] as Id, set: { notes: "later" } }], { actor: user });
    expect(await all(engine, "later")).toEqual([ids[0]]);
    await end(engine, directory);
    // A power loss can take the database's last writes and leave the index's files, which are flushed.
    await store.db.changes.clear();
    await store.db.bookmarks.delete(ids[1] as Id);
    const reopened = connect();
    expect(await all(reopened, "lost")).toEqual([]);
    expect(await stats(reopened)).toMatchObject({ loaded: "stale", documents: 1 });
  });

  test("an `opened` search leaves a build cut short as it is", { timeout: LONG_MS }, async () => {
    const { store, engine, connect } = await setup({ chunk: 50, buildBudget: 32 << 10, inlineBuild: 0 });
    await save(
      store,
      Array.from({ length: 800 }, (_, i) => ({ title: `partial ${i}`, text: distinctWords(i, 80) })),
    );
    await expect.poll(async () => (await engine.request({ type: "search", query: "", filter: { type: "all" }, offset: 0, limit: 1 })).matches, { interval: 10 }).toBeGreaterThan(0);
    engine.terminate();
    const resumed = connect();
    expect(await resumed.request({ type: "search", query: "partial", filter: { type: "all" }, offset: 0, limit: 5, opened: true })).toMatchObject({ ids: [], building: true });
    expect(await stats(resumed)).toMatchObject({ status: "closed" });
  });
});

describe("merges and erasure", () => {
  test("small commits merge, and idle steps leave no merge due", { timeout: LONG_MS }, async () => {
    // The writes' worker runs no idle step, however slow the machine is; the next one runs them.
    const { store, engine, connect } = await setup({ inlineMergeBytes: 0, idleMs: 60_000 });
    await save(store, [{ title: "seed" }]);
    expect(await all(engine, "seed")).toHaveLength(1);
    for (let i = 0; i < 12; i++) {
      await save(store, [{ title: `write ${i}` }]);
      expect(await all(engine, `write ${i}`)).toHaveLength(1);
    }
    const before = await stats(engine);
    expect(before.segments).toBeGreaterThan(8);
    engine.terminate();
    const next = connect({ idleMs: 20 });
    const after = await settled(next);
    expect(after.segments).toBeLessThan(before.segments);
    expect(after.timings.merges).toBeGreaterThan(0);
    expect(sorted(await all(next, "write"))).toHaveLength(12);
  });

  const word = () => `zq${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

  test.each([
    ["removing the text", (id: Id): Change => ({ kind: "bookmark", type: "update", id, set: { text: "" } })],
    ["a new text", (id: Id): Change => ({ kind: "bookmark", type: "update", id, set: { text: "replacement words" } })],
    ["deleting the bookmark", (id: Id): Change => ({ kind: "bookmark", type: "delete", id })],
  ])("%s takes the old words out of the index's files after a merge", async (_what, change) => {
    const { store, engine, connect, directory } = await setup({ idleMs: 20 });
    const old = word();
    const others = await save(store, Array.from({ length: 30 }, (_, i) => ({ title: `other ${i}`, text: "unrelated" })));
    const [id] = (await save(store, [{ title: "page", text: `the page says ${old}` }])) as [Id];
    expect(await all(engine, old)).toEqual([id]);
    await settled(engine);
    expect(await engine.request({ type: "inDictionary", term: old })).toBe(true);
    await end(engine, directory);
    // The term dictionary keeps the part of a term after the prefix it shares with the term before it.
    const tail = old.slice(4);
    expect(await filesHold(directory, tail)).toBe(true);
    const next = connect();
    await store.apply([change(id)], { actor: user });
    expect(await all(next, old)).toEqual([]);
    await settled(next);
    expect(await next.request({ type: "inDictionary", term: old })).toBe(false);
    expect(await all(next, "other")).toHaveLength(others.length);
    await end(next, directory);
    expect(await filesHold(directory, tail)).toBe(false);
  });

  test.each(["Remove details", "deleting the bookmark", "moving its address to another page", "the 30-day expiry"] as const)(
    "%s takes the words of a bookmark's details, with no page text, out of the index's files",
    async (how) => {
      const { store, database, engine, connect, directory } = await setup({ idleMs: 20 });
      await save(store, Array.from({ length: 30 }, (_, i) => ({ title: `other ${i}`, text: "unrelated" })));
      const secret = word();
      const [id] = (await save(store, [{ title: "soup" }])) as [Id];
      const details: BookmarkDetails = { type: "recipe", name: "Soup", ingredients: [`1 cup ${secret}`] };
      await store.writeDetails(id, (await store.get("bookmark", id))?.address as string, details, Date.now());
      expect(await all(engine, secret)).toEqual([id]);
      await settled(engine);
      await end(engine, directory);
      expect(await filesHold(directory, secret.slice(4))).toBe(true);
      const next = connect();
      if (how === "Remove details") await store.removeDetails(id);
      else if (how === "moving its address to another page") await store.apply([{ kind: "bookmark", type: "update", id, set: { address: "https://example.org/elsewhere" } }], { actor: user });
      else await store.apply([{ kind: "bookmark", type: "delete", id }], { actor: user });
      if (how === "the 30-day expiry") {
        const later = await openStore(database, { now: () => Date.now() + TEXT_KEPT_MS + 86_400_000 });
        cleanups.push(() => later.close());
        await later.expireText();
        expect(await store.details([id])).toEqual([undefined]);
      }
      expect(await all(next, secret)).toEqual([]);
      await settled(next);
      expect(await next.request({ type: "inDictionary", term: secret })).toBe(false);
      await end(next, directory);
      expect(await filesHold(directory, secret.slice(4))).toBe(false);
    },
  );

  test("an erased copy of page text merged from another device takes its words out of searches, filters, and the index's files", async () => {
    const { store, engine, directory } = await setup({ idleMs: 20 });
    const secret = word();
    await save(store, Array.from({ length: 30 }, (_, i) => ({ title: `other ${i}`, text: "unrelated" })));
    const [id] = (await save(store, [{ title: "page", text: `the page says ${secret}` }])) as [Id];
    expect(await all(engine, secret)).toEqual([id]);
    await settled(engine);
    const stamp = (await store.get("bookmark", id))?.stamps.text;
    const [entry] = (await store.db.log.bulkGet([stamp as Stamp])) as [LogEntry];
    const { v, group, actor, op } = erasedEntry(entry) as LogEntry;
    const entries = await store.db.log.count();
    await store.merge([{ v, stamp: entry.stamp, group, actor, op, erased: true }]);
    expect(await store.text(id)).toBe("");
    expect(await store.db.log.count()).toBe(entries);
    expect(await all(engine, secret)).toEqual([]);
    expect(await all(engine, "", { type: "hasText" })).not.toContain(id);
    expect(await all(engine, "page")).toEqual([id]);
    await settled(engine);
    expect(await engine.request({ type: "inDictionary", term: secret })).toBe(false);
    await end(engine, directory);
    expect(await filesHold(directory, secret.slice(4))).toBe(false);
  });

  test("expiring a deleted bookmark's page text is a write the index catches up on, and its words leave the files", async () => {
    const { store, database, engine, directory } = await setup({ idleMs: 20 });
    const secret = word();
    await save(store, Array.from({ length: 30 }, (_, i) => ({ title: `other ${i}`, text: "unrelated" })));
    const [id] = (await save(store, [{ title: "page", text: `the page says ${secret}` }])) as [Id];
    expect(await all(engine, secret)).toEqual([id]);
    await store.apply([{ kind: "bookmark", type: "delete", id }], { actor: user });
    const later = await openStore(database, { now: () => Date.now() + TEXT_KEPT_MS + 86_400_000 });
    cleanups.push(() => later.close());
    expect((await later.expireText()).bookmarks).toBe(1);
    expect((await store.db.changes.toArray()).at(-1)?.bookmarks).toEqual([id]);
    expect(await all(engine, secret)).toEqual([]);
    await settled(engine);
    await end(engine, directory);
    expect(await filesHold(directory, secret.slice(4))).toBe(false);
  });

  test("a compaction pending when the worker ends runs in the next worker", async () => {
    const { store, engine, connect } = await setup({ idleMs: 60_000, inlineMergeBytes: 0 });
    const old = word();
    await save(store, Array.from({ length: 30 }, (_, i) => ({ title: `filler ${i}` })));
    const [id] = (await save(store, [{ title: "page", text: old }])) as [Id];
    expect(await all(engine, old)).toEqual([id]);
    await store.apply([{ kind: "bookmark", type: "update", id, set: { text: "" } }], { actor: user });
    expect((await engine.request({ type: "catchUp" })).compactPending).toBe(1);
    engine.terminate();
    const next = connect({ idleMs: 20 });
    expect(await next.request({ type: "inDictionary", term: old })).toBe(true);
    await settled(next);
    expect(await next.request({ type: "inDictionary", term: old })).toBe(false);
  });
});

describe("the worker", () => {
  test("a request that fails leaves the engine answering", async () => {
    const { store, engine } = await setup();
    await save(store, [{ title: "kept" }]);
    await expect(engine.request({ type: "search", query: "", filter: { type: "nope" } as unknown as Filter, offset: 0, limit: 1 })).rejects.toMatchObject({ fatal: false } satisfies Partial<EngineError>);
    expect(await all(engine, "kept")).toHaveLength(1);
  });
});

describe("tag suggestions", () => {
  const BREAD = "sourdough starter levain crumb proofing flour hydration";
  const TRIPS = "itinerary flights hostel backpacking passport layover";

  async function library(store: IndexedDbStore): Promise<Id[]> {
    return save(store, [
      ...Array.from({ length: 6 }, (_, i): Saved => ({ title: `Bread ${i}`, text: `${BREAD} loaf ${i}`, tags: ["baking"], address: `https://bread.example/${i}` })),
      ...Array.from({ length: 6 }, (_, i): Saved => ({ title: `Trip ${i}`, text: `${TRIPS} city ${i}`, tags: ["travel"], address: `https://trips.example/${i}` })),
      { title: "Bread archived", text: BREAD, tags: ["baking", "archived-tag"], archived: true, address: "https://bread.example/old" },
    ]);
  }

  async function suggested(engine: Engine, ids: Id[]) {
    return (await engine.request({ type: "suggestTags", ids })).suggestions;
  }

  test("suggest the tags of the bookmarks whose text is alike, never a tag the bookmark has", async () => {
    const { store, engine } = await setup();
    await library(store);
    const [loaf, both] = await save(store, [
      { title: "Country loaf", text: BREAD, address: "https://elsewhere.example/loaf" },
      { title: "Bread trip", text: BREAD, tags: ["baking"], address: "https://elsewhere.example/both" },
    ]);
    const replies = await suggested(engine, [loaf as Id, both as Id, loaf as Id]);
    expect(replies.map(([id]) => id)).toEqual([loaf, both]);
    const [, tags] = replies[0] as [Id, { tag: string; score: number }[]];
    expect(tags[0]?.tag).toBe("baking");
    expect(tags.map(({ tag }) => tag)).not.toContain("travel");
    for (const { score } of tags) expect(score).toBeGreaterThan(0);
    expect(replies[1]?.[1].map(({ tag }) => tag)).not.toContain("baking");
    expect(await suggested(engine, [loaf as Id])).toEqual([replies[0]]);
  });

  test("count archived bookmarks as evidence", async () => {
    const { store, engine } = await setup();
    await save(store, [
      ...Array.from({ length: 6 }, (_, i): Saved => ({ title: `Bread ${i}`, text: BREAD, tags: ["baking"], archived: true, address: `https://bread.example/${i}` })),
      ...Array.from({ length: 6 }, (_, i): Saved => ({ title: `Trip ${i}`, text: TRIPS, tags: ["travel"], address: `https://trips.example/${i}` })),
    ]);
    const [loaf] = await save(store, [{ title: "Loaf", text: BREAD, address: "https://elsewhere.example/loaf" }]);
    expect((await suggested(engine, [loaf as Id]))[0]?.[1][0]?.tag).toBe("baking");
  });

  test("leave out removed bookmarks, as the asked bookmark and as evidence", async () => {
    const { store, engine } = await setup();
    const ids = await library(store);
    const [gone] = await save(store, [{ title: "Gone bread", text: BREAD, tags: ["baking", "gone-tag"], address: "https://bread.example/gone" }]);
    await store.apply([{ kind: "bookmark", type: "delete", id: gone as Id }], { actor: user });
    const [loaf] = await save(store, [{ title: "Loaf", text: BREAD, address: "https://elsewhere.example/loaf" }]);
    expect(await suggested(engine, [gone as Id, "missing" as Id])).toEqual([]);
    const tags = (await suggested(engine, [loaf as Id]))[0]?.[1].map(({ tag }) => tag);
    expect(tags).toContain("baking");
    expect(tags).not.toContain("gone-tag");
    expect(ids).toHaveLength(13);
  });

  test("suggest nothing in a library of one, a library without tags, and for a bookmark without text", async () => {
    const { store, engine } = await setup();
    const [only] = await save(store, [{ title: "Only", text: BREAD }]);
    expect(await suggested(engine, [only as Id])).toEqual([[only, []]]);
    const untagged = await save(store, Array.from({ length: 20 }, (_, i): Saved => ({ title: `Bread ${i}`, text: BREAD })));
    expect(await suggested(engine, [untagged[0] as Id])).toEqual([[untagged[0], []]]);
    await library(store);
    const [empty] = await save(store, [{ title: "", address: "https://nowhere.example/" }]);
    expect(await suggested(engine, [empty as Id])).toEqual([[empty, []]]);
  });

  test("answer a search sent while a batch of suggestions runs before the batch ends", async () => {
    const { store, engine } = await setup();
    await library(store);
    const loaves = await save(store, Array.from({ length: 25 }, (_, i): Saved => ({ title: `Boule ${i}`, text: BREAD, address: `https://elsewhere.example/boule/${i}` })));
    expect(await all(engine, "boule")).toHaveLength(25);
    const answered: string[] = [];
    const batch = engine.request({ type: "suggestTags", ids: loaves as Id[] }).then((reply) => {
      answered.push("batch");
      return reply;
    });
    const search = all(engine, "trip").then((ids) => {
      answered.push("search");
      return ids;
    });
    const [reply, trips] = await Promise.all([batch, search]);
    expect(answered).toEqual(["search", "batch"]);
    expect(trips).toHaveLength(6);
    expect(reply.suggestions.map(([id]) => id)).toEqual(loaves);
    expect(await suggested(engine, [loaves[3] as Id])).toEqual([reply.suggestions[3]]);
  });

  test("answer hostile text as plain words", async () => {
    const { store, engine } = await setup();
    await library(store);
    const hostile = ['"*:() AND OR NOT title:x', "\u0000‮﻿", "a".repeat(5_000), "__proto__ constructor", "🍞".repeat(500), "level~2 +sourdough -flour"].join(" ");
    const [odd] = await save(store, [{ title: hostile.slice(0, 900), text: `${hostile} ${BREAD}`, address: "https://elsewhere.example/odd" }]);
    const [reply] = await suggested(engine, [odd as Id]);
    expect(reply?.[0]).toBe(odd);
    expect(reply?.[1][0]?.tag).toBe("baking");
  });
});
