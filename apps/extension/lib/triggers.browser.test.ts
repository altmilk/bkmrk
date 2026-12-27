import type { BookmarkDetails, Change, Id, Stamp, Stored, SuggestedTag } from "@bkmrk/core";
import { WorkerSandbox, type HostFetch } from "@bkmrk/rules";
import { RECIPES } from "@bkmrk/rules/recipes";
import { openStore, type IndexedDbStore } from "@bkmrk/storage";
import wasmUrl from "@jitl/quickjs-wasmfile-release-sync/wasm?url";
import { afterEach, beforeAll, expect, test } from "vitest";
import { RuleJobs } from "./rule-jobs.ts";
import { NO_CONSENT } from "./data-consent.ts";
import type { RuleRunner } from "./rule-runner.ts";
import { readRun, readSaves, updateRun } from "./rule-runs.ts";
import type { SuggestTags } from "./rules.ts";
import { Triggers } from "./triggers.ts";

let runner: RuleRunner;
let consented = true;
let hostFetch: HostFetch = () => Promise.reject(new Error("no request expected"));
const opened: { store: IndexedDbStore; name: string }[] = [];

beforeAll(async () => {
  const wasm = await WebAssembly.compile(await (await fetch(wasmUrl)).arrayBuffer());
  const sandbox = new WorkerSandbox({
    spawn: (events) => {
      const worker = new Worker(new URL("./rule-worker.ts", import.meta.url), { type: "module" });
      worker.addEventListener("message", (event) => events.message(event.data));
      worker.addEventListener("error", (event) => {
        event.preventDefault();
        events.error(event.message || "the worker failed");
      });
      return { postMessage: (message, transfer) => worker.postMessage(message, transfer ?? []), terminate: () => worker.terminate() };
    },
    wasm: async () => wasm,
  });
  runner = {
    refusal: async (permissions) => (consented || !permissions.includes("network") ? undefined : NO_CONSENT),
    open: (rule) => {
      const session = sandbox.open(rule.source, { permissions: rule.permissions, fetch: (request, options) => hostFetch(request, options) });
      return { run: (views, options) => session.run(views, options), close: () => session.close() };
    },
  };
});

afterEach(async () => {
  consented = true;
  hostFetch = () => Promise.reject(new Error("no request expected"));
  for (const { store, name } of opened.splice(0)) {
    store.close();
    await new Promise((resolve) => (indexedDB.deleteDatabase(name).onsuccess = resolve));
  }
});

async function bulkSaved(count: number): Promise<{ store: IndexedDbStore; rule: Id; group: Id; ids: Id[] }> {
  const name = `bkmrk-triggers-test-${crypto.randomUUID()}`;
  const store = await openStore(name);
  opened.push({ store, name });
  const rule = store.newId();
  const code = `export default async (bookmark) => { await fetch("https://rules.example.com/" + bookmark.title); return { addTags: ["fetched"] }; }`;
  await store.apply([{ kind: "rule", type: "create", id: rule, set: { name: "Fetcher", code, trigger: { type: "save" }, enabled: true }, add: { permissions: ["network"] } }], { actor: { type: "user" } });
  const ids = Array.from({ length: count }, () => store.newId());
  const group = store.newId();
  await store.apply(
    ids.map((id, i) => ({ kind: "bookmark", type: "create", id, set: { address: `https://example.com/${i}`, title: `${i}` } })),
    { actor: { type: "user" }, group },
  );
  return { store, rule, group, ids };
}

function triggers(store: IndexedDbStore, budgetMs = 30_000, wrote: Stored[] = [], suggest?: SuggestTags): Triggers {
  return new Triggers({
    ...(suggest !== undefined && { suggest }),
    store: async () => store,
    rules: runner,
    jobs: new RuleJobs(),
    wrote: (stored) => wrote.push(stored),
    recorded: () => {},
    scope: async () => ({ ids: [] }),
    alarm: async () => {},
    now: () => Date.now(),
    budgetMs,
  });
}

const slowFetch =
  (ms: number): HostFetch =>
  async (request) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    return { status: 200, statusText: "OK", url: request.url, redirected: false, headers: [], body: "" };
  };

const tagged = async (store: IndexedDbStore, ids: Id[]) => (await Promise.all(ids.map((id) => store.get("bookmark", id)))).filter((bookmark) => bookmark?.tags.includes("fetched")).length;

test("a network save rule runs once over a bulk save's bookmarks within its budget, in one group", async () => {
  const { store, rule, group, ids } = await bulkSaved(10);
  hostFetch = slowFetch(20);
  const wrote: Stored[] = [];
  await triggers(store, 30_000, wrote).bulkSaved(group, Promise.resolve());
  expect(await tagged(store, ids)).toBe(10);
  expect(wrote).toHaveLength(1);
  expect(wrote[0]?.groups).toHaveLength(1);
  expect((await readRun(store, rule)).last).toMatchObject({ trigger: "save", outcome: "applied", changed: 10, failed: 0, group: wrote[0]?.groups[0]?.id });
  expect(await readSaves(store)).toEqual([]);
});

test("without consent, a network save rule sends nothing, says why, and isn't a step closer to being paused", async () => {
  const { store, rule, group, ids } = await bulkSaved(3);
  consented = false;
  // `hostFetch` rejects, so a run that got this far would count as failed.
  await triggers(store).bulkSaved(group, Promise.resolve());
  expect(await tagged(store, ids)).toBe(0);
  const record = await readRun(store, rule);
  expect(record).toMatchObject({ failures: [], last: { trigger: "save", outcome: "refused", changed: 0, message: NO_CONSENT.message } });
  expect(record.paused).toBeUndefined();
  expect(await readSaves(store)).toEqual([]);
});

test("a network save rule that runs past its budget over a bulk save writes nothing, counts one failure, and leaves no row", async () => {
  const { store, rule, group, ids } = await bulkSaved(10);
  // Bookmarks run one after another, so ten take 5 s, far past the budget.
  hostFetch = slowFetch(500);
  const wrote: Stored[] = [];
  await triggers(store, 800, wrote).bulkSaved(group, Promise.resolve(), "tabs");
  expect(await tagged(store, ids)).toBe(0);
  expect(wrote).toEqual([]);
  const record = await readRun(store, rule);
  expect(record).toMatchObject({ failures: ["budget"], last: { trigger: "save", outcome: "failed", changed: 0 } });
  expect(record.last?.message).toBe("The rule ran longer than 1 s, its time for the 10 tabs saved together");
  expect(await readSaves(store)).toEqual([]);
});

test("a bulk save's rules wait until the save settles, see a field the user wrote since keep its value, and skip bookmarks removed since", async () => {
  const { store, group, ids } = await bulkSaved(3);
  await store.apply([{ kind: "rule", type: "update", id: (await store.db.rules.toArray())[0]?.id as Id, set: { code: `export default (bookmark) => ({ title: "Ruled " + bookmark.title, addTags: ["seen"] })` }, remove: { permissions: ["network"] } }], {
    actor: { type: "user" },
  });
  let settle!: () => void;
  const settled = new Promise<void>((resolve) => (settle = resolve));
  const running = triggers(store, 30_000).bulkSaved(group, settled);
  await expect.poll(async () => (await readSaves(store)).length).toBe(1);
  expect(await readSaves(store)).toMatchObject([{ batch: group, bookmarks: ids, rules: [{ attempts: 0 }] }]);
  const [first, second, third] = ids as [Id, Id, Id];
  await store.apply([{ kind: "bookmark", type: "update", id: first, set: { title: "Typed" } }], { actor: { type: "user" } });
  await store.apply([{ kind: "bookmark", type: "delete", id: third }], { actor: { type: "user" } });
  settle();
  await running;
  expect(await store.get("bookmark", first)).toMatchObject({ title: "Typed", tags: ["seen"] });
  expect(await store.get("bookmark", second)).toMatchObject({ title: "Ruled 1", tags: ["seen"] });
  expect((await store.get("bookmark", third))?.tags).toEqual([]);
});

const USER = { type: "user" } as const;

async function fresh(): Promise<IndexedDbStore> {
  const name = `bkmrk-triggers-test-${crypto.randomUUID()}`;
  const store = await openStore(name);
  opened.push({ store, name });
  return store;
}

async function saveRule(store: IndexedDbStore, code: string, name = "Rule"): Promise<Id> {
  const id = store.newId();
  await store.apply([{ kind: "rule", type: "create", id, set: { name, code, trigger: { type: "save" }, enabled: true } }], { actor: USER });
  return id;
}

async function createCollection(store: IndexedDbStore, name: string): Promise<Id> {
  const id = store.newId();
  await store.apply([{ kind: "collection", type: "create", id, set: { name, parent: null } }], { actor: USER });
  return id;
}

async function createBookmarks(store: IndexedDbStore, addresses: string[], set: { title?: string; text?: string } = {}): Promise<{ ids: Id[]; group: Id }> {
  const ids = addresses.map(() => store.newId());
  const group = store.newId();
  await store.apply(
    ids.map((id, i): Change => ({ kind: "bookmark", type: "create", id, set: { address: addresses[i] as string, title: set.title ?? `${i}`, ...(set.text !== undefined && { text: set.text }) } })),
    { actor: USER, group },
  );
  return { ids, group };
}

const position = async (store: IndexedDbStore) => (await store.logPosition()) as Stamp;

const read = async (store: IndexedDbStore, id: Id) => {
  const bookmark = await store.get("bookmark", id);
  if (bookmark === undefined) throw new Error("no bookmark");
  return bookmark;
};

const collectionsNamed = async (store: IndexedDbStore, name: string) => (await store.db.collections.toArray()).filter((item) => item.name === name && item.deleted !== true).map((item) => item.id);

test("on Update from page, a save rule keeps a title the user typed, a tag and a collection the user removed, and doesn't remove a bookmark the user annotated, all before the update", async () => {
  const store = await fresh();
  const recipes = await createCollection(store, "Recipes");
  const { ids } = await createBookmarks(store, ["https://example.com/0", "https://example.com/1"]);
  const [a, b] = ids as [Id, Id];
  const filer = await saveRule(store, `export default (bookmark) => bookmark.address === "https://example.com/0" ? { title: "Ruled", addTags: ["x"], addCollections: [["Recipes"]] } : {}`, "Filer");
  await store.apply([{ kind: "bookmark", type: "update", id: a, add: { tags: ["x"], collections: [recipes] } }], { actor: { type: "rule", rule: filer } });
  await store.apply([{ kind: "bookmark", type: "update", id: a, set: { title: "Mine" }, remove: { tags: ["x"], collections: [recipes] } }], { actor: USER });
  await store.apply([{ kind: "bookmark", type: "update", id: b, set: { notes: "my notes" }, add: { tags: ["keep"] } }], { actor: USER });
  await saveRule(store, `export default (bookmark) => bookmark.address === "https://example.com/1" ? { remove: true } : {}`, "Remover");
  const t = triggers(store);
  await t.updated(a, await position(store));
  await t.updated(b, await position(store));
  expect(await read(store, a)).toMatchObject({ title: "Mine", tags: [], collections: [] });
  expect(await read(store, b)).toMatchObject({ notes: "my notes", tags: ["keep"] });
  expect((await read(store, b)).deleted).not.toBe(true);
  expect(await readSaves(store)).toEqual([]);
});

test("on Update from page, a save rule refreshes what it set itself and what the save set", async () => {
  const store = await fresh();
  const { ids } = await createBookmarks(store, ["https://example.com/0"], { title: "Saved" });
  const [a] = ids as [Id];
  const rule = await saveRule(store, `export default (bookmark) => ({ notes: "new", removeTags: ["auto"], addTags: ["fresh"] })`);
  await store.apply([{ kind: "bookmark", type: "update", id: a, set: { notes: "old" }, add: { tags: ["auto"] } }], { actor: { type: "rule", rule } });
  await triggers(store).updated(a, await position(store));
  expect(await read(store, a)).toMatchObject({ title: "Saved", notes: "new", tags: ["fresh"] });
});

test("on Update from page, a part whose entry the log no longer holds counts as the user's edit", async () => {
  const store = await fresh();
  const { ids } = await createBookmarks(store, ["https://example.com/0"]);
  const [a] = ids as [Id];
  const rule = await saveRule(store, `export default () => ({ title: "Ruled", addTags: ["auto"] })`);
  await store.apply([{ kind: "bookmark", type: "update", id: a, set: { title: "Set long ago" }, add: { tags: ["auto"] } }], { actor: { type: "rule", rule } });
  await store.apply([{ kind: "bookmark", type: "update", id: a, remove: { tags: ["auto"] } }], { actor: USER });
  const since = await position(store);
  // Pruning can remove both entries: the rule's title and the user's removal.
  const stamps = await read(store, a);
  await store.db.log.bulkDelete([stamps.stamps.title as Stamp, ...stamps.memberStamps.tags.map(([, stamp]) => stamp)]);
  await triggers(store).updated(a, since);
  expect(await read(store, a)).toMatchObject({ title: "Set long ago", tags: [] });
  expect((await readRun(store, rule)).last).toMatchObject({ outcome: "applied", changed: 0 });
});

test("on Update from page, a save rule leaves alone what the user's undo of its run restored", async () => {
  const store = await fresh();
  const { ids } = await createBookmarks(store, ["https://example.com/0"]);
  const [a] = ids as [Id];
  const rule = await saveRule(store, `export default () => ({ addTags: ["auto"] })`);
  const group = store.newId();
  await store.apply([{ kind: "bookmark", type: "update", id: a, add: { tags: ["auto"] } }], { actor: { type: "rule", rule }, group });
  await store.undo(group, { actor: USER, redo: false });
  expect((await read(store, a)).tags).toEqual([]);
  await triggers(store).updated(a, await position(store));
  expect((await read(store, a)).tags).toEqual([]);
});

function suggesting(tags: SuggestedTag[], asked: Id[][] = []): SuggestTags {
  return async (ids) => {
    asked.push([...ids]);
    return { suggested: new Map(ids.map((id) => [id, tags])), building: false };
  };
}

test("a save rule that names suggestedTags reads them for the saved bookmark and for every bookmark of a bulk save, however many; one that doesn't reads none", async () => {
  const store = await fresh();
  await saveRule(store, `export default (bookmark) => ({ addTags: bookmark.suggestedTags.map((s) => s.tag + "-" + Math.round(s.score * 10)) })`, "Reader");
  const asked: Id[][] = [];
  const suggest = suggesting([{ tag: "baking", score: 0.8 }], asked);
  const { ids: [one] } = await createBookmarks(store, ["https://example.com/one"]);
  await triggers(store, 30_000, [], suggest).saved(one as Id, (await read(store, one as Id)).stamps.createdAt as Stamp, Promise.resolve());
  expect((await read(store, one as Id)).tags).toEqual(["baking-8"]);
  expect(asked).toEqual([[one]]);
  const { ids, group } = await createBookmarks(store, Array.from({ length: 250 }, (_, i) => `https://example.com/bulk/${i}`));
  await triggers(store, 30_000, [], suggest).bulkSaved(group, Promise.resolve(), "posts");
  expect(asked.slice(1).flat().sort()).toEqual([...ids].sort());
  expect((await read(store, ids[249] as Id)).tags).toEqual(["baking-8"]);

  const other = await fresh();
  await saveRule(other, `export default (bookmark) => ({ addTags: ["seen-" + bookmark.tags.length] })`, "Plain");
  const none: Id[][] = [];
  const { ids: [two] } = await createBookmarks(other, ["https://example.com/two"]);
  await triggers(other, 30_000, [], suggesting([{ tag: "baking", score: 0.8 }], none)).saved(two as Id, (await read(other, two as Id)).stamps.createdAt as Stamp, Promise.resolve());
  expect((await read(other, two as Id)).tags).toEqual(["seen-0"]);
  expect(none).toEqual([]);
});

const READDING: {
  id: string;
  address: string;
  title?: string;
  text?: string;
  details?: BookmarkDetails;
  suggest?: SuggestTags;
  added: (store: IndexedDbStore) => Promise<{ tags?: string[]; collections?: Id[] }>;
}[] = [
  { id: "auto-tag", address: "https://example.com/bread", suggest: suggesting([{ tag: "baking", score: 0.9 }]), added: async () => ({ tags: ["baking"] }) },
  { id: "flag-duplicates", address: "https://example.com/page?utm_source=mail", added: async () => ({ tags: ["duplicate?"] }) },
  { id: "file-by-type", address: "https://example.com/soup", details: { type: "recipe", name: "Soup" } as unknown as BookmarkDetails, added: async (store) => ({ collections: await collectionsNamed(store, "Recipes") }) },
  { id: "tag-by-site", address: "https://www.youtube.com/watch?v=abc", added: async () => ({ tags: ["video"] }) },
  { id: "tag-by-keyword", address: "https://example.com/soup", title: "A soup recipe", added: async () => ({ tags: ["recipe"] }) },
  { id: "github-repos", address: "https://github.com/sveltejs/svelte", added: async () => ({ tags: ["github"] }) },
  { id: "file-into-collection", address: "https://developer.mozilla.org/en-US/", added: async (store) => ({ collections: await collectionsNamed(store, "Web") }) },
];

for (const recipe of READDING) {
  test(`on Update from page, the ${recipe.id} recipe leaves alone what the user took out after its save run`, async () => {
    const store = await fresh();
    const code = RECIPES.find((item) => item.id === recipe.id)?.code;
    if (code === undefined) throw new Error(`no recipe ${recipe.id}`);
    await saveRule(store, code, recipe.id);
    const { ids } = await createBookmarks(store, [recipe.address], { ...(recipe.title !== undefined && { title: recipe.title }) });
    const [id] = ids as [Id];
    if (recipe.details !== undefined) await store.writeDetails(id, recipe.address, recipe.details, Date.now());
    const t = triggers(store, 30_000, [], recipe.suggest);
    await t.saved(id, (await read(store, id)).stamps.createdAt as Stamp, Promise.resolve());
    const added = await recipe.added(store);
    const bookmark = await read(store, id);
    for (const tag of added.tags ?? []) expect(bookmark.tags).toContain(tag);
    for (const collection of added.collections ?? []) expect(bookmark.collections).toContain(collection);
    expect([...(added.tags ?? []), ...(added.collections ?? [])].length).toBeGreaterThan(0);
    await store.apply([{ kind: "bookmark", type: "update", id, remove: added }], { actor: USER });
    await t.updated(id, await position(store));
    const after = await read(store, id);
    for (const tag of added.tags ?? []) expect(after.tags).not.toContain(tag);
    for (const collection of added.collections ?? []) expect(after.collections).not.toContain(collection);
  });
}

test("a bulk save's run that would remove more than 50 bookmarks writes nothing and fails", async () => {
  const store = await fresh();
  const rule = await saveRule(store, `export default () => ({ remove: true })`, "Dedupe");
  const { ids, group } = await createBookmarks(
    store,
    Array.from({ length: 60 }, (_, i) => `https://example.com/${i}`),
  );
  await triggers(store).bulkSaved(group, Promise.resolve(), "posts");
  const live = (await Promise.all(ids.map((id) => store.get("bookmark", id)))).filter((bookmark) => bookmark !== undefined && bookmark.deleted !== true);
  expect(live).toHaveLength(60);
  expect(await readRun(store, rule)).toMatchObject({ failures: ["removes"], last: { trigger: "save", outcome: "refused", message: "It would remove 60 bookmarks; automatic runs remove at most 50" } });
});

test("an undo of a bulk save while its rules wait leaves the rules nothing to write", async () => {
  const store = await fresh();
  await saveRule(store, `export default () => ({ addCollections: [["Orphan"]], addTags: ["t"] })`, "Filer");
  const { group } = await createBookmarks(store, ["https://example.com/0", "https://example.com/1", "https://example.com/2"]);
  let settle!: () => void;
  const settled = new Promise<void>((resolve) => (settle = resolve));
  const running = triggers(store).bulkSaved(group, settled, "tabs");
  await expect.poll(async () => (await readSaves(store)).length).toBe(1);
  await store.undo(group, { actor: USER, redo: false });
  settle();
  await running;
  expect(await collectionsNamed(store, "Orphan")).toEqual([]);
  expect((await store.db.groups.toArray()).filter((info) => info.actor.type === "rule")).toEqual([]);
  expect(await readSaves(store)).toEqual([]);
});

async function savedWithPending(store: IndexedDbStore, t: Triggers, addresses: string[], target: (ids: Id[], group: Id) => Parameters<Triggers["pending"]>[0]): Promise<{ ids: Id[]; group: Id }> {
  const ids = addresses.map(() => store.newId());
  const group = store.newId();
  await t.pending(target(ids, group));
  await store.apply(
    ids.map((id, i): Change => ({ kind: "bookmark", type: "create", id, set: { address: addresses[i] as string, title: `${i}` } })),
    { actor: USER, group },
  );
  return { ids, group };
}

test("a bulk save stores its pending rules before its write, and the next background runs them when the save's background stopped first", async () => {
  const store = await fresh();
  const rule = await saveRule(store, `export default () => ({ addTags: ["seen"] })`);
  const stopped = triggers(store);
  const { ids, group } = await savedWithPending(store, stopped, ["https://example.com/0", "https://example.com/1"], (_, group) => ({ batch: group, source: "tabs" }));
  expect(await readSaves(store)).toMatchObject([{ pending: true, batch: group, source: "tabs" }]);
  await stopped.wake();
  expect(await readSaves(store)).toHaveLength(1);
  const wrote: Stored[] = [];
  await triggers(store, 30_000, wrote).wake();
  for (const id of ids) expect((await read(store, id)).tags).toEqual(["seen"]);
  expect(wrote).toHaveLength(1);
  expect((await readRun(store, rule)).last).toMatchObject({ trigger: "save", outcome: "applied", changed: 2 });
  expect(await readSaves(store)).toEqual([]);
});

test("a single save stores its pending rules before its write, and the next background runs them when the save's background stopped first", async () => {
  const store = await fresh();
  await saveRule(store, `export default () => ({ addTags: ["seen"] })`);
  const { ids } = await savedWithPending(store, triggers(store), ["https://example.com/0"], ([id]) => ({ bookmark: id as Id }));
  expect(await readSaves(store)).toMatchObject([{ pending: true, bookmark: ids[0] }]);
  await triggers(store).wake();
  expect((await read(store, ids[0] as Id)).tags).toEqual(["seen"]);
  expect(await readSaves(store)).toEqual([]);
});

test("pending rules whose save wrote nothing go when the next background starts", async () => {
  const store = await fresh();
  await saveRule(store, `export default () => ({ addTags: ["seen"] })`);
  const stopped = triggers(store);
  await stopped.pending({ batch: store.newId(), source: "tabs" });
  await stopped.pending({ bookmark: store.newId() });
  expect(await readSaves(store)).toHaveLength(2);
  await triggers(store).wake();
  expect(await readSaves(store)).toEqual([]);
  expect((await store.db.groups.toArray()).filter((info) => info.actor.type === "rule")).toEqual([]);
});

test("a save's pending rules give way to its queued rules, and a save with no rule on save stores none", async () => {
  const store = await fresh();
  const t = triggers(store);
  const none = await savedWithPending(store, t, ["https://example.com/0"], (_, group) => ({ batch: group, source: "posts" }));
  expect(await readSaves(store)).toEqual([]);
  expect(none.ids).toHaveLength(1);
  await saveRule(store, `export default () => ({ addTags: ["seen"] })`);
  const { ids, group } = await savedWithPending(store, t, ["https://example.com/1"], (_, group) => ({ batch: group, source: "posts" }));
  expect(await readSaves(store)).toHaveLength(1);
  await t.bulkSaved(group, Promise.resolve(), "posts");
  expect((await read(store, ids[0] as Id)).tags).toEqual(["seen"]);
  expect(await readSaves(store)).toEqual([]);
});

test("a scheduled rule whose due time a clock set ahead stored runs an interval after the clock is right again", async () => {
  const { store } = await bulkSaved(0);
  const rule = store.newId();
  await store.apply([{ kind: "rule", type: "create", id: rule, set: { name: "Hourly", code: "export default () => ({})", trigger: { type: "schedule", everyMinutes: 60, view: { type: "all" } }, enabled: true } }], { actor: { type: "user" } });
  const right = Date.UTC(2026, 11, 26);
  let now = right + 365 * 86_400_000;
  let runs = 0;
  const scheduled = new Triggers({
    store: async () => store,
    rules: runner,
    jobs: new RuleJobs(),
    wrote: () => {},
    recorded: () => {},
    scope: async () => {
      runs++;
      return { ids: [] };
    },
    alarm: async () => {},
    now: () => now,
  });
  await scheduled.sync();
  now = right;
  await scheduled.due();
  expect(runs).toBe(0);
  now = right + 60 * 60_000;
  await scheduled.due();
  expect(runs).toBe(1);
});

test("a rule's scheduled runs together remove at most 50 bookmarks in 24 hours, and a run past that isn't a failure", async () => {
  const store = await fresh();
  const { ids } = await createBookmarks(
    store,
    Array.from({ length: 130 }, (_, i) => `https://example.com/${i}`),
  );
  const rule = store.newId();
  await store.apply([{ kind: "rule", type: "create", id: rule, set: { name: "Sweeper", code: "export default () => ({ remove: true })", trigger: { type: "schedule", everyMinutes: 60, view: { type: "all" } }, enabled: true } }], { actor: USER });
  const HOUR = 60 * 60_000;
  let now = Date.now();
  let listed: Id[] = [];
  const scheduled = new Triggers({
    store: async () => store,
    rules: runner,
    jobs: new RuleJobs(),
    wrote: () => {},
    recorded: () => {},
    scope: async () => ({ ids: listed }),
    alarm: async () => {},
    now: () => now,
  });
  await scheduled.sync();
  const run = async (from: number, to: number, hours = 1) => {
    listed = ids.slice(from, to);
    now += hours * HOUR;
    await scheduled.due();
    const live = (await Promise.all(ids.map((id) => store.get("bookmark", id)))).filter((bookmark) => bookmark?.deleted !== true).length;
    return { live, ...(await readRun(store, rule)) };
  };
  expect(await run(0, 30)).toMatchObject({ live: 100, last: { outcome: "applied", changed: 30 } });
  for (let i = 0; i < 4; i++) {
    const refused = await run(30, 51);
    expect(refused).toMatchObject({ live: 100, failures: [], last: { outcome: "refused", message: "It would remove 21 bookmarks, after 30 in the last 24 hours; scheduled runs remove at most 50 a day" } });
    expect(refused.paused).toBeUndefined();
  }
  expect(await run(30, 50)).toMatchObject({ live: 80, last: { outcome: "applied", changed: 20 } });
  expect(await run(50, 51)).toMatchObject({ live: 80, last: { outcome: "refused" } });
  expect(await run(50, 130)).toMatchObject({ live: 80, failures: [], last: { outcome: "refused" } });
  // The first run's removals are a day old, the second's aren't.
  expect(await run(50, 60, 17)).toMatchObject({ live: 70, last: { outcome: "applied", changed: 10 } });
  // A clock set back keeps the removals, which count for a day from the time it now shows.
  now -= 72 * HOUR;
  await scheduled.sync();
  expect(await run(60, 81)).toMatchObject({ live: 70, last: { outcome: "refused", message: "It would remove 21 bookmarks, after 30 in the last 24 hours; scheduled runs remove at most 50 a day" } });
  expect(await run(60, 81, 24)).toMatchObject({ live: 49, last: { outcome: "applied", changed: 21 } });
  // A run whose write landed as the background stopped counts before the rule runs again.
  const group = store.newId();
  await store.apply(ids.slice(81, 101).map((id) => ({ kind: "bookmark", type: "delete", id })), { actor: { type: "rule", rule }, group });
  await updateRun(store, rule, (record) => ({ ...record, running: { group, attempts: 1, instance: "stopped" } }));
  const landed = await run(101, 130);
  expect(landed).toMatchObject({ live: 29, last: { outcome: "applied", group } });
  expect(landed.running).toBeUndefined();
  expect(await run(101, 130)).toMatchObject({ live: 29, last: { outcome: "refused" } });
});
