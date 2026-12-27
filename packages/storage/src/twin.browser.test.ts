import { entryBytes, exportHtml, exportJson, type Actor, type ApplyOptions, type Bookmark, type Change, type Id, type LogEntry, type Stamp, type SyncedEntry, type Undone } from "@bkmrk/core";
import { Dexie } from "dexie";
import { afterEach, expect, inject, test } from "vitest";
import { IndexedDbStore, openStore } from "./index.ts";

declare module "vitest" {
  interface ProvidedContext {
    twinSeeds: number;
  }
}

const DAY = 24 * 60 * 60 * 1000;
const user = { type: "user" } as const;
const opened: IndexedDbStore[] = [];
const names: string[] = [];

afterEach(async () => {
  for (const store of opened.splice(0)) store.close();
  for (const name of names.splice(0)) await Dexie.delete(name);
});

function seeded(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return {
    bytes(array: Uint8Array) {
      for (let i = 0; i < array.length; i++) array[i] = Math.floor(next() * 256);
    },
    int: (below: number) => Math.floor(next() * below),
    pick<T>(items: readonly T[]): T {
      return items[Math.floor(next() * items.length)] as T;
    },
    chance: (p: number) => next() < p,
  };
}

async function open(clock: { time: number }, seed: number): Promise<IndexedDbStore> {
  const name = `bkmrk-twin-${crypto.randomUUID()}`;
  names.push(name);
  const store = await openStore(name, { now: () => clock.time, random: seeded(seed).bytes });
  opened.push(store);
  return store;
}

function synced(entries: readonly LogEntry[]): SyncedEntry[] {
  return entries.map((entry) => ({ ...entry, prior: undefined }) as SyncedEntry);
}

async function records(store: IndexedDbStore) {
  const db = store.db;
  return db.transaction("r", [db.bookmarks, db.collections, db.rules, db.filters], async () => ({
    bookmarks: await db.bookmarks.toArray(),
    collections: await db.collections.toArray(),
    rules: await db.rules.toArray(),
    filters: await db.filters.toArray(),
  }));
}

async function exported(store: IndexedDbStore): Promise<string> {
  const library = await records(store);
  const texts = async (bookmarks: readonly Bookmark[]) => {
    const read = new Map((await store.textsOf(bookmarks.map((bookmark) => bookmark.id))).map(({ bookmark, text }) => [bookmark.id, text]));
    return bookmarks.map((bookmark) => read.get(bookmark.id) ?? "");
  };
  let out = "";
  for await (const chunk of exportJson(library, { now: 0, texts })) out += chunk;
  for (const chunk of exportHtml(library)) out += chunk;
  return out;
}

async function invariants(store: IndexedDbStore, where: string): Promise<void> {
  const groups = await store.db.groups.toArray();
  const log = await store.db.log.toArray();
  const sums = new Map<Id, number>();
  for (const entry of log) sums.set(entry.group, (sums.get(entry.group) ?? 0) + entryBytes(entry));
  for (const info of groups) expect(info.bytes, `${where}: group ${info.id}`).toBe(sums.get(info.id) ?? 0);
  expect((await store.db.logState.get("bytes"))?.value ?? 0, `${where}: total`).toBe(groups.reduce((sum, info) => sum + info.bytes, 0));
  const stamps = new Set(log.map((entry) => entry.stamp));
  for (const bookmark of await store.db.bookmarks.toArray()) if (bookmark.stamps.text !== undefined) expect(stamps.has(bookmark.stamps.text), `${where}: holder of ${bookmark.id}`).toBe(true);
}

async function compare(a: IndexedDbStore, b: IndexedDbStore, where: string): Promise<void> {
  const [ra, rb] = [await records(a), await records(b)];
  expect(ra, `${where}: records`).toEqual(rb);
  const ids = ra.bookmarks.map((bookmark) => bookmark.id);
  expect((await a.textsOf(ids)).map(({ text }) => text), `${where}: texts`).toEqual((await b.textsOf(ids)).map(({ text }) => text));
  expect((await a.texts({ limit: 1000 })).map(({ text }) => text), `${where}: text pages`).toEqual((await b.texts({ limit: 1000 })).map(({ text }) => text));
  expect(await exported(a), `${where}: export`).toBe(await exported(b));
  for (let before: Stamp | undefined, i = 0; i < 50; i++) {
    const page = await a.history({ limit: 7, ...(before !== undefined && { before }) });
    if (!page.more || page.items.length === 0) break;
    before = page.items.at(-1)?.group.last;
  }
}

const written = (done: Undone) => (done.status === "done" ? done.stored.entries.map((entry) => ({ ...entry, group: undefined, undoes: undefined })) : []);

/**
 * Runs random writes, imports, undos, merges, text expiry, and pruning on a
 * store that prunes and on its twin that never does. The stores must keep the
 * same records, page text, and exports, and the pruning store's undo must never
 * write a value the twin's doesn't. An undo that answers differently can leave
 * the records apart, so it ends the seed's steps.
 */
async function twin(seed: number): Promise<void> {
  const r = seeded(seed * 7919);
  const clock = { time: Date.UTC(2026, 0, 1) };
  const a = await open(clock, seed);
  const second = await open(clock, seed);
  const b = new IndexedDbStore(second.db, a.device, () => clock.time, seeded(seed + 1000).bytes);
  const c = await open(clock, seed + 5000);
  const ids = () => c.newId();
  const twinGroup = new Map<Id, Id>();
  const bookmarks: Id[] = [];
  const collections: Id[] = [];
  const filters: Id[] = [];
  const ruleIds = [ids(), ids()];
  const rules: Actor[] = ruleIds.map((rule) => ({ type: "rule", rule }));
  let n = 0;
  const each = async (write: (store: IndexedDbStore, options: ApplyOptions) => Promise<unknown>, actor: Actor = user, imported = false) => {
    const group = ids();
    twinGroup.set(group, group);
    const options: ApplyOptions = { actor, group, ...(imported && { imported: "file" as const }) };
    const [doneA, doneB] = [await write(a, options).then(() => "", String), await write(b, options).then(() => "", String)];
    expect(doneA === "", `seed ${seed}: write on one store only: ${doneA} | ${doneB}`).toBe(doneB === "");
  };
  const both = (changes: Change[], actor: Actor = user, imported = false) => each((store, options) => store.apply(changes, options), actor, imported);
  await both(ruleIds.map((id, i) => ({ kind: "rule", type: "create", id, set: { name: `Rule ${i}`, code: "export default () => ({})" } })));
  let syncedC: Stamp | undefined;
  let alike = true;
  for (let step = 0; step < 120 && alike; step++) {
    clock.time += r.pick([1000, 1000, 60_000, 3_600_000, DAY, DAY, 10 * DAY, 31 * DAY, 95 * DAY]);
    const where = `seed ${seed} step ${step}`;
    const choice = r.int(22);
    const bm = bookmarks.length > 0 ? r.pick(bookmarks) : undefined;
    if (choice <= 2 || bm === undefined) {
      const id = ids();
      bookmarks.push(id);
      const set = { address: `https://example.com/${id}`, title: `T${n++}`, ...(r.chance(0.6) && { text: `created words ${n}` }) };
      const add = collections.length > 0 && r.chance(0.3) ? { add: { collections: [r.pick(collections)] } } : {};
      await both([{ kind: "bookmark", type: "create", id, set, ...add }], user, r.chance(0.5));
    } else if (choice === 3) {
      await both([{ kind: "bookmark", type: "update", id: bm, set: { text: `captured ${n++} ${"w ".repeat(r.int(30))}` } }]);
    } else if (choice === 4) {
      await both([{ kind: "bookmark", type: "update", id: bm, set: { text: "" } }]);
    } else if (choice === 5) {
      await both([{ kind: "bookmark", type: "update", id: bm, set: { title: `E${n++}` }, add: { tags: [r.pick(["a", "b", "c"])] } }], r.chance(0.5) ? user : r.pick(rules));
    } else if (choice === 6) {
      await both([{ kind: "bookmark", type: "update", id: bm, remove: { tags: [r.pick(["a", "b", "c"])] }, set: { notes: `N${n++}` } }], r.chance(0.5) ? user : r.pick(rules));
    } else if (choice === 7) {
      await both([{ kind: "bookmark", type: r.chance(0.6) ? "delete" : "restore", id: bm }]);
    } else if (choice === 8) {
      const id = ids();
      collections.push(id);
      await both([{ kind: "collection", type: "create", id, set: { name: `C${n++}` } }]);
    } else if (choice === 9 && collections.length > 0) {
      const collection = r.pick(collections);
      const changes: Change[] = r.chance(0.7)
        ? [{ kind: "bookmark", type: "update", id: bm, add: { collections: [collection] } }]
        : [{ kind: "collection", type: r.chance(0.5) ? "delete" : "restore", id: collection }];
      await both(changes, r.chance(0.5) ? user : r.pick(rules));
    } else if (choice === 10) {
      if (filters.length === 0 || r.chance(0.4)) {
        const id = ids();
        filters.push(id);
        await both([{ kind: "filter", type: "create", id, set: { name: `S${n++}`, query: "tag:a" } }]);
      } else {
        const id = r.pick(filters);
        const type = r.pick(["update", "delete", "restore"] as const);
        await both([type === "update" ? { kind: "filter", type, id, set: { query: `tag:${r.pick(["a", "b"])}` } } : { kind: "filter", type, id }]);
      }
    } else if (choice === 11) {
      await both([{ kind: "rule", type: "update", id: r.pick(ruleIds), set: { code: `export default () => ({}) // ${n++}` } }]);
    } else if (choice <= 14) {
      const groups = await a.db.groups.toArray();
      if (groups.length === 0) continue;
      const target = r.pick(groups);
      const redo = r.chance(0.4);
      const before = await records(a);
      const doneA = await a.undo(target.id, { actor: user, redo });
      const mapped = twinGroup.get(target.id);
      expect(mapped, `${where}: twin of ${target.id}`).toBeDefined();
      if (doneA.status !== "done") {
        // The twin may still find something to revert; the pruning store then lacks the entries that tell it to.
        if (doneA.status === "already" && written(await b.undo(mapped as Id, { actor: user, redo })).length > 0) alike = false;
        continue;
      }
      const doneB = await b.undo(mapped as Id, { actor: user, redo });
      const [newA, newB] = [doneA.stored.entries[0]?.group, doneB.status === "done" ? doneB.stored.entries[0]?.group : undefined];
      if (newA !== undefined && newB !== undefined) twinGroup.set(newA, newB);
      const [afterA, afterB] = [await records(a), await records(b)];
      if (JSON.stringify(afterA) !== JSON.stringify(afterB) || JSON.stringify(written(doneA)) !== JSON.stringify(written(doneB))) {
        // An ownership walk that reaches a removed entry skips the part, so the pruning store can revert less, never anything else.
        for (const kind of ["bookmarks", "collections", "rules", "filters"] as const) {
          for (const row of afterA[kind] as unknown as Record<string, unknown>[]) {
            const old = (before[kind] as unknown as Record<string, unknown>[]).find((other) => other.id === row.id);
            const other = (afterB[kind] as unknown as Record<string, unknown>[]).find((each) => each.id === row.id);
            for (const field of Object.keys(row)) {
              if (["stamps", "memberStamps", "changed", "erasedBefore", "deletedWithText"].includes(field)) continue;
              const value = JSON.stringify(row[field]);
              if (value !== JSON.stringify(old?.[field])) expect(value, `${where}: ${kind} ${String(row.id)} ${field} after the undo`).toBe(JSON.stringify(other?.[field]));
            }
          }
        }
        alike = false;
        continue;
      }
    } else if (choice === 15) {
      await c.merge(synced(await b.log(syncedC === undefined ? {} : { after: syncedC })));
      syncedC = await b.logPosition();
      const id = r.chance(0.3) ? undefined : r.pick(bookmarks);
      const change: Change =
        id === undefined
          ? { kind: "bookmark", type: "create", id: ids(), set: { address: `https://remote.example/${n++}`, title: "Remote", text: `remote words ${n}` } }
          : r.pick<Change>([
              { kind: "bookmark", type: "update", id, set: { text: `remote capture ${n++}` } },
              { kind: "bookmark", type: "update", id, set: { title: `R${n++}` } },
              { kind: "bookmark", type: "delete", id },
              { kind: "bookmark", type: "restore", id },
            ]);
      if (change.type === "create") bookmarks.push(change.id);
      const stored = await c.apply([change], { actor: user }).catch(() => undefined);
      if (stored === undefined) continue;
      for (const entry of stored.entries) twinGroup.set(entry.group, entry.group);
      await a.merge(synced(stored.entries));
      await b.merge(synced(stored.entries));
    } else if (choice === 16) {
      const pruning = new Map([...twinGroup].map(([own, other]) => [other, own]));
      const back = (group: Id) => pruning.get(group) ?? group;
      await a.merge(synced((await b.log()).map((entry) => ({ ...entry, group: back(entry.group), ...(entry.undoes !== undefined && { undoes: back(entry.undoes) }) }))));
    } else if (choice === 17) {
      const session = `import ${step}`;
      const created = Array.from({ length: 1 + r.int(4) }, () => ids());
      const texted = created.filter(() => r.chance(0.6));
      const staged = new Map(texted.map((id, index) => [id, index]));
      const changes: Change[] = [
        ...created.map((id): Change => ({ kind: "bookmark", type: "create", id, set: { address: `https://imported.example/${id}`, title: `I${n++}` } })),
        { kind: "bookmark", type: "update", id: bm, add: { tags: ["imported"] } },
      ];
      bookmarks.push(...created);
      await each(async (store, options) => {
        await store.db.staged.bulkPut(texted.map((id, index) => ({ session, index, text: `staged words ${id}` })));
        try {
          await store.applyStaged(async () => ({ changes, staged }), session, options);
        } finally {
          await store.dropStaged(session);
        }
      }, user, true);
    } else if (choice === 18) {
      const removed = (await records(a)).bookmarks.filter((bookmark) => bookmark.deleted).map((bookmark) => bookmark.id);
      if (removed.length === 0) continue;
      const picked = [...new Set(Array.from({ length: 1 + r.int(3) }, () => r.pick(removed)))];
      await each((store, options) => store.applyPlanned(async () => picked.map((id): Change => ({ kind: "bookmark", type: "restore", id })), options));
    } else {
      const expireFirst = r.chance(0.5);
      if (expireFirst) await a.expireText();
      const keptBytes = r.chance(0.4) ? 500 + r.int(20_000) : undefined;
      await a.pruneLog(keptBytes === undefined ? {} : { keptBytes, batchEntries: 1 + r.int(5) });
      if (!expireFirst) await a.expireText();
      await b.expireText();
    }
    await invariants(a, where);
    if (alike) await compare(a, b, where);
  }
  clock.time += 400 * DAY;
  await a.expireText();
  await b.expireText();
  await a.pruneLog({ keptBytes: 1 });
  await invariants(a, `seed ${seed} end`);
  if (alike) await compare(a, b, `seed ${seed} end`);
  for (const id of bookmarks) {
    clock.time += 1000;
    if (alike) await both([{ kind: "bookmark", type: "update", id, set: { text: `final ${id}` } }]);
    else await a.apply([{ kind: "bookmark", type: "update", id, set: { text: `final ${id}` } }], { actor: user }).catch((error: unknown) => expect(String(error)).toMatch(/is deleted|doesn't exist/));
  }
  await invariants(a, `seed ${seed} final text`);
  if (alike) await compare(a, b, `seed ${seed} final text`);
}

test("a store that prunes matches its twin that never does, in records, page text, and exports", async () => {
  for (let seed = 1; seed <= inject("twinSeeds"); seed++) {
    await twin(seed);
    for (const store of opened.splice(0)) store.close();
  }
}, 1_200_000);
