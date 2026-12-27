import { entryBytes, HISTORY_KEPT_MS, planImport, planPrepared, prepareImport, TEXT_KEPT_MS, type Actor, type Change, type GroupInfo, type Id, type ImportItem, type LogEntry, type ParsedImport, type Stamp, type SyncedEntry } from "@bkmrk/core";
import { Dexie } from "dexie";
import { afterEach, describe, expect, test, vi } from "vitest";
import { openStore, PRUNE_INTERVAL_MS, type IndexedDbStore } from "./index.ts";

const DAY = 24 * 60 * 60 * 1000;
const user = { type: "user" } as const;
const ruleA: Actor = { type: "rule", rule: "01900000-0000-7000-8000-00000000000a" as Id };
const ruleB: Actor = { type: "rule", rule: "01900000-0000-7000-8000-00000000000b" as Id };
const opened: IndexedDbStore[] = [];
const names: string[] = [];

afterEach(async () => {
  for (const store of opened.splice(0)) store.close();
  for (const name of names.splice(0)) await Dexie.delete(name);
});

async function fresh(clock = { time: Date.UTC(2026, 0, 1) }) {
  const name = `bkmrk-prune-${crypto.randomUUID()}`;
  names.push(name);
  const store = await openStore(name, { now: () => clock.time });
  opened.push(store);
  return { name, store, clock };
}

function first<T>(items: readonly T[]): T {
  if (items.length === 0) throw new Error("expected an item");
  return items[0] as T;
}

function create(id: Id, title = "Page", extra: Record<string, unknown> = {}): Change {
  return { kind: "bookmark", type: "create", id, set: { address: `https://example.com/${id}`, title, ...extra } } as Change;
}

async function act(store: IndexedDbStore, changes: readonly Change[], actor: Actor = user): Promise<Id> {
  const stored = await store.apply(changes, { actor });
  return first(stored.entries).group;
}

async function expectCounted(store: IndexedDbStore): Promise<void> {
  const groups = await store.db.groups.toArray();
  const sums = new Map<Id, number>();
  for (const entry of await store.db.log.toArray()) sums.set(entry.group, (sums.get(entry.group) ?? 0) + entryBytes(entry));
  for (const info of groups) expect(info.bytes, `group ${info.id}`).toBe(sums.get(info.id));
  const total = (await store.db.logState.get("bytes"))?.value ?? 0;
  expect(total).toBe(groups.reduce((sum, info) => sum + info.bytes, 0));
}

async function kept(store: IndexedDbStore): Promise<Id[]> {
  return (await store.db.groups.orderBy("last").toArray()).map((info) => info.id);
}

/** Prunes twice, a day apart: the first pass measures the window from the previous pass, the second from the first. */
async function pruneWindow(store: IndexedDbStore, clock: { time: number }): Promise<{ groups: number; entries: number }> {
  const earlier = await store.pruneLog();
  clock.time += PRUNE_INTERVAL_MS;
  const later = await store.pruneLog();
  return { groups: earlier.groups + later.groups, entries: earlier.entries + later.entries };
}

function synced(entries: readonly LogEntry[]): SyncedEntry[] {
  return entries.map((entry) => ({ ...entry, prior: undefined }) as SyncedEntry);
}

describe("IndexedDbStore.pruneLog", () => {
  test("keeps the entry that holds each bookmark's page text, which texts, textsOf, text, a text edit, and a restore still read", async () => {
    const { store, clock } = await fresh();
    const [plain, captured, removedText, expired] = [store.newId(), store.newId(), store.newId(), store.newId()];
    await act(store, [create(plain, "No text"), create(captured, "Captured"), create(removedText, "Removed"), create(expired, "Expired")]);
    clock.time += 1000;
    await act(store, [{ kind: "bookmark", type: "update", id: captured, set: { text: "captured words" } }]);
    await act(store, [{ kind: "bookmark", type: "update", id: removedText, set: { text: "words to remove" } }]);
    await act(store, [{ kind: "bookmark", type: "update", id: expired, set: { text: "words that expire" } }]);
    await act(store, [{ kind: "bookmark", type: "update", id: removedText, set: { text: "" } }]);
    await act(store, [{ kind: "bookmark", type: "delete", id: expired }]);
    clock.time += TEXT_KEPT_MS + DAY;
    expect((await store.expireText()).bookmarks).toBe(1);
    const holders = new Map<Id, Stamp>();
    for (const id of [plain, captured, removedText, expired]) holders.set(id, (await store.get("bookmark", id))?.stamps.text as Stamp);
    expect([...holders.values()].every((stamp) => stamp !== undefined)).toBe(true);
    const before = (await store.log()).length;

    clock.time += HISTORY_KEPT_MS;
    const newest = await act(store, [{ kind: "bookmark", type: "update", id: plain, set: { title: "Recent" } }]);
    const pruned = await pruneWindow(store, clock);
    const texts = new Map((await store.texts({ limit: 10 })).map(({ bookmark, text }) => [bookmark.id, text]));
    expect(texts).toEqual(new Map([[plain, ""], [captured, "captured words"], [removedText, ""], [expired, ""]]));
    expect((await store.textsOf([captured])).map(({ text }) => text)).toEqual(["captured words"]);
    expect(await store.text(captured)).toBe("captured words");
    expect(pruned).toEqual({ groups: 6, entries: before - 4 });
    expect(await kept(store)).toEqual([newest]);
    const log = await store.log();
    expect(log.map((entry) => entry.stamp).sort()).toEqual([...holders.values(), ...log.filter((entry) => entry.group === newest).map((entry) => entry.stamp)].sort());
    expect((await store.db.log.get(holders.get(expired) as Stamp))?.erased).toBe(true);
    // A kept holder drops `prior`, the values the edit replaced, which no reader needs once its group is gone.
    expect(log.filter((entry) => entry.group !== newest).map((entry) => entry.prior)).toEqual([null, null, null, null]);
    for (const id of [plain, captured, removedText, expired]) {
      expect((await store.history({ limit: 10, record: id })).items.map((item) => item.group.id)).toEqual(id === plain ? [newest] : []);
    }
    expect((await store.history({ limit: 10 })).items.map((item) => item.group.id)).toEqual([newest]);
    const orphan = (await store.db.log.get(holders.get(captured) as Stamp)) as LogEntry;
    expect(await store.groupInfo(orphan.group)).toBeUndefined();
    expect(await store.undo(orphan.group, { actor: user, redo: false })).toEqual({ status: "expired" });
    await expectCounted(store);


    await act(store, [{ kind: "bookmark", type: "update", id: captured, set: { text: "new words" } }]);
    expect(await store.text(captured)).toBe("new words");
    expect(await store.db.log.get(holders.get(captured) as Stamp)).toBeUndefined();
    await act(store, [{ kind: "bookmark", type: "restore", id: expired }]);
    expect(await store.text(expired)).toBe("");
    await expectCounted(store);

    for (const id of [plain, removedText, expired]) await act(store, [{ kind: "bookmark", type: "update", id, set: { text: `new text of ${id}` } }]);
    const named = new Set((await store.db.bookmarks.toArray()).map((bookmark) => bookmark.stamps.text));
    const summarized = new Set(await kept(store));
    expect((await store.db.log.toArray()).filter((entry) => !summarized.has(entry.group) && !named.has(entry.stamp))).toEqual([]);
    expect(JSON.stringify(await store.db.log.toArray())).not.toContain("words to remove");
    await expectCounted(store);
  });

  test("a new page text after pruning replaces the text the kept holder held", async () => {
    const { store, clock } = await fresh();
    const id = store.newId();
    await act(store, [create(id)]);
    await act(store, [{ kind: "bookmark", type: "update", id, set: { text: "old words" } }]);
    const holder = (await store.get("bookmark", id))?.stamps.text as Stamp;
    clock.time += HISTORY_KEPT_MS + DAY;
    await act(store, [create(store.newId(), "Newer")]);
    await pruneWindow(store, clock);
    await act(store, [{ kind: "bookmark", type: "update", id, set: { text: "new words" } }]);
    expect(await store.text(id)).toBe("new words");
    expect(await store.db.log.get(holder)).toBeUndefined();
    expect(JSON.stringify(await store.db.log.toArray())).not.toContain("old words");
  });

  test("keeps a group whose newest entry is inside the window whole, however old its oldest", async () => {
    const { store, clock } = await fresh();
    const id = store.newId();
    await act(store, [create(id, "Old title")]);
    const group = store.newId();
    await store.apply([{ kind: "bookmark", type: "update", id, set: { title: "First" } }], { actor: user, group });
    clock.time += 80 * DAY;
    await store.apply([{ kind: "bookmark", type: "update", id, add: { tags: ["later"] } }], { actor: user, group });
    await act(store, [{ kind: "bookmark", type: "update", id, set: { notes: "newest" } }]);
    clock.time += 20 * DAY;
    expect(await pruneWindow(store, clock)).toEqual({ groups: 1, entries: 0 });
    expect(await store.groupInfo(group)).toMatchObject({ entries: 2 });
    const undone = await store.undo(group, { actor: user, redo: false });
    expect(undone.status === "done" && undone.outcomes.map((outcome) => outcome.undone)).toEqual([true, true]);
    expect(await store.get("bookmark", id)).toMatchObject({ title: "Old title", tags: [] });
  });

  test("removes a group larger than a batch in one transaction, and a transaction that fails removes nothing", { timeout: 60_000 }, async () => {
    const { store, clock } = await fresh();
    const ids = Array.from({ length: 3000 }, () => store.newId());
    const created = await act(store, ids.map((id) => create(id)), ruleA);
    const big = await act(store, ids.map((id): Change => ({ kind: "bookmark", type: "update", id, add: { tags: ["bulk"] } })));
    clock.time += HISTORY_KEPT_MS + DAY;
    const newest = await act(store, [{ kind: "bookmark", type: "update", id: first(ids), set: { notes: "newest" } }]);
    expect(await store.pruneLog()).toEqual({ groups: 0, entries: 0 });
    clock.time += PRUNE_INTERVAL_MS;
    const entries = await store.db.log.count();

    const fail = () => {
      throw new Error("planted failure");
    };
    store.db.logState.hook("creating", fail);
    await expect(store.pruneLog({ batchEntries: 100 })).rejects.toThrow("planted failure");
    store.db.logState.hook("creating").unsubscribe(fail);
    expect(await store.db.log.count()).toBe(entries);
    expect(await store.groupInfo(big)).toMatchObject({ entries: 3000 });
    await expectCounted(store);

    expect(await store.pruneLog({ batchEntries: 100 })).toEqual({ groups: 1, entries: 3000 });
    expect(await kept(store)).toEqual([created, newest]);
    await expectCounted(store);
  });

  test("keeps the newest group of the user and of each rule, and stamps stay above the records' stamps with the clock set back", async () => {
    const { store, clock } = await fresh();
    const id = store.newId();
    await act(store, [create(id)]);
    const groups: Record<string, Id[]> = { user: [], a: [], b: [] };
    for (let round = 0; round < 3; round++) {
      clock.time += DAY;
      groups.a?.push(await act(store, [{ kind: "bookmark", type: "update", id, add: { tags: [`a${round}`] } }], ruleA));
      groups.user?.push(await act(store, [{ kind: "bookmark", type: "update", id, set: { title: `User ${round}` } }]));
    }
    groups.b?.push(await act(store, [{ kind: "bookmark", type: "update", id, set: { notes: "from b" } }], ruleB));
    const newestStamp = (await store.logPosition()) as Stamp;
    clock.time += 1000 * DAY;
    await pruneWindow(store, clock);
    expect(new Set(await kept(store))).toEqual(new Set([groups.user?.at(-1), groups.a?.at(-1), groups.b?.at(-1)]));
    expect(await store.logPosition()).toBe(newestStamp);
    for (const group of [groups.a?.at(-1), groups.b?.at(-1)] as Id[]) expect((await store.undo(group, { actor: user, redo: false })).status).toBe("done");

    clock.time = Date.UTC(2025, 0, 1);
    const record = await store.get("bookmark", id);
    const held = [record?.changed, ...Object.values(record?.stamps ?? {}), ...Object.values(record?.memberStamps ?? {}).flat().map(([, stamp]) => stamp)] as Stamp[];
    const later = await store.apply([{ kind: "bookmark", type: "update", id, set: { title: "Back in time" } }], { actor: user });
    for (const stamp of held) expect(first(later.entries).stamp > stamp).toBe(true);
    expect(await store.pruneLog()).toEqual({ groups: 0, entries: 0 });
  });

  test("a stamp older than the newest group pruned reads as written after, so an Apply's token below the horizon is changed", async () => {
    const { store, clock } = await fresh();
    const id = store.newId();
    await act(store, [create(id)]);
    const token = (await store.logPosition()) as Stamp;
    expect(await store.read((reader) => reader.kindsWrittenAfter(token))).toEqual(new Set());
    clock.time += 1000;
    await act(store, [{ kind: "rule", type: "create", id: store.newId(), set: { name: "A rule", code: "export default () => ({})" } }]);
    for (let run = 0; run < 2; run++) await act(store, [{ kind: "bookmark", type: "update", id, set: { notes: "x".repeat(1000) + run } }], ruleA);
    expect(await store.read((reader) => reader.kindsWrittenAfter(token))).toEqual(new Set(["rule", "bookmark"]));
    await store.pruneLog({ keptBytes: 1 });
    expect(await store.read((reader) => reader.kindsWrittenAfter(token))).toEqual(new Set(["bookmark", "collection", "rule", "filter"]));
    const after = (await store.logPosition()) as Stamp;
    expect(await store.read((reader) => reader.kindsWrittenAfter(after))).toEqual(new Set());
  });

  test("an undo whose ownership walk reaches a pruned entry leaves the part as it is", async () => {
    const { store, clock } = await fresh();
    const id = store.newId();
    await act(store, [create(id, "Start")]);
    const tick = () => void (clock.time += 1000);
    tick();
    const fromRule = await act(store, [{ kind: "bookmark", type: "update", id, set: { title: "From rule A" } }], ruleA);
    tick();
    const edit = await act(store, [{ kind: "bookmark", type: "update", id, set: { title: "Edited" } }]);
    tick();
    await store.undo(edit, { actor: user, redo: false });
    tick();
    const fromB = await act(store, [{ kind: "bookmark", type: "update", id, set: { title: "From rule B" } }], ruleB);
    tick();
    await store.undo(fromB, { actor: user, redo: false });
    expect((await store.get("bookmark", id))?.title).toBe("From rule A");

    clock.time += HISTORY_KEPT_MS + DAY;
    await pruneWindow(store, clock);
    expect(await store.groupInfo(edit)).toBeUndefined();
    expect(await store.groupInfo(fromRule)).toBeDefined();
    const before = await store.get("bookmark", id);
    const undone = await store.undo(fromRule, { actor: user, redo: false });
    expect(undone.status === "done" && undone.outcomes).toEqual([{ stamp: expect.any(String), undone: false, reason: "changed" }]);
    expect(undone.status === "done" && undone.stored.entries).toEqual([]);
    expect(await store.get("bookmark", id)).toEqual(before);
  });

  test("over the cap, rules' runs go oldest first, then the user's groups; each rule's newest run and the user's newest group stay", async () => {
    const { store, clock } = await fresh();
    const ids = Array.from({ length: 20 }, () => store.newId());
    await act(store, ids.map((id) => create(id)));
    const userGroups: Id[] = [];
    const runs: Record<string, Id[]> = { a: [], b: [] };
    const run = async (actor: Actor, key: string, n: number) => {
      clock.time += 1000;
      runs[key]?.push(await act(store, ids.map((id): Change => ({ kind: "bookmark", type: "update", id, set: { notes: `${key}${n} `.repeat(2000) } })), actor));
    };
    for (let n = 0; n < 6; n++) {
      await run(ruleA, "a", n);
      if (n % 2 === 0) await run(ruleB, "b", n);
      clock.time += 1000;
      userGroups.push(await act(store, [{ kind: "bookmark", type: "update", id: first(ids), add: { tags: [`t${n}`] } }]));
    }
    const sizes = new Map((await store.db.groups.toArray()).map((info) => [info.id, info.bytes]));
    const runBytes = Math.max(...[...(runs.a ?? []), ...(runs.b ?? [])].map((group) => sizes.get(group) as number));
    const cap = 3 * runBytes;
    await store.pruneLog({ keptBytes: cap });
    const left = new Set(await kept(store));
    const total = (await store.db.logState.get("bytes"))?.value as number;
    expect(total).toBeLessThanOrEqual(cap);
    for (const group of userGroups) expect(left.has(group), "a user group").toBe(true);
    expect(left.has(runs.a?.at(-1) as Id) && left.has(runs.b?.at(-1) as Id)).toBe(true);
    const candidates = [...(runs.a ?? []), ...(runs.b ?? [])].sort().filter((group) => group !== runs.a?.at(-1) && group !== runs.b?.at(-1));
    const removedRuns = candidates.filter((group) => !left.has(group));
    expect(removedRuns.length).toBeGreaterThan(0);
    expect(removedRuns).toEqual(candidates.slice(0, removedRuns.length));
    expect((await store.history({ limit: 100 })).dropped).toBe("rule");

    await store.pruneLog({ keptBytes: 1 });
    expect(new Set(await kept(store))).toEqual(new Set([runs.a?.at(-1), runs.b?.at(-1), userGroups.at(-1)]));
    expect((await store.db.logState.get("bytes"))?.value as number).toBeLessThanOrEqual(2 * runBytes + 1000);
    expect((await store.history({ limit: 100 })).dropped).toBe("user");
    clock.time += HISTORY_KEPT_MS + DAY;
    expect((await store.history({ limit: 100 })).dropped).toBeUndefined();
    await expectCounted(store);
  });

  test("a churning rule's runs keep the total under the cap plus one run", async () => {
    const { store, clock } = await fresh();
    const ids = Array.from({ length: 30 }, () => store.newId());
    await act(store, ids.map((id) => create(id)));
    const edit = await act(store, [{ kind: "bookmark", type: "update", id: first(ids), set: { title: "Mine" } }]);
    const cap = 400_000;
    let runBytes = 0;
    let newest: Id | undefined;
    for (let n = 0; n < 12; n++) {
      clock.time += 1000;
      newest = await act(store, ids.map((id): Change => ({ kind: "bookmark", type: "update", id, set: { notes: Math.random().toString(36).repeat(200) } })), ruleA);
      runBytes = Math.max(runBytes, ((await store.groupInfo(newest)) as GroupInfo).bytes);
      await store.pruneLog({ keptBytes: cap });
      expect((await store.db.logState.get("bytes"))?.value as number).toBeLessThanOrEqual(cap + runBytes);
    }
    expect(await store.groupInfo(edit)).toBeDefined();
    expect(await store.groupInfo(newest as Id)).toBeDefined();
    expect((await store.undo(newest as Id, { actor: user, redo: false })).status).toBe("done");
    await expectCounted(store);
  });

  test("prunes the window at most once a day, and the cap whenever the total is over it", async () => {
    const { store, clock } = await fresh();
    const id = store.newId();
    const start = clock.time;
    await act(store, [create(id)]);
    clock.time = start + DAY / 2;
    await act(store, [{ kind: "bookmark", type: "update", id, set: { title: "Edited" } }]);
    clock.time = start + DAY;
    await act(store, [{ kind: "bookmark", type: "update", id, set: { title: "Newest" } }]);
    const passed = start + HISTORY_KEPT_MS + DAY / 4;
    clock.time = passed;
    expect(await store.pruneLog()).toEqual({ groups: 0, entries: 0 });
    clock.time = passed + PRUNE_INTERVAL_MS;
    expect(await store.pruneLog()).toEqual({ groups: 1, entries: 0 });
    clock.time = passed + PRUNE_INTERVAL_MS + DAY / 2;
    expect(await store.pruneLog()).toEqual({ groups: 0, entries: 0 });
    expect(await store.pruneLog({ keptBytes: 1 })).toEqual({ groups: 1, entries: 1 });
    clock.time = passed + 2 * PRUNE_INTERVAL_MS;
    expect(await store.pruneLog()).toEqual({ groups: 0, entries: 0 });
  });

  test("a clock set ahead for one pass prunes nothing more than the pass before would, and one set back prunes nothing recent", async () => {
    const { store, clock } = await fresh();
    const id = store.newId();
    await act(store, [create(id)]);
    expect(await store.pruneLog()).toEqual({ groups: 0, entries: 0 });
    for (let day = 0; day < 30; day++) {
      clock.time += DAY;
      await act(store, [{ kind: "bookmark", type: "update", id, set: { title: `Day ${day}` } }]);
      expect(await store.pruneLog()).toEqual({ groups: 0, entries: 0 });
    }
    const groups = await store.db.groups.count();
    const real = clock.time;
    clock.time = real + 365 * DAY;
    await act(store, [{ kind: "bookmark", type: "update", id, set: { notes: "from a year ahead" } }]);
    expect(await store.pruneLog()).toEqual({ groups: 0, entries: 0 });
    clock.time = real + 1000;
    await act(store, [{ kind: "bookmark", type: "update", id, set: { notes: "back" } }]);
    expect(await store.pruneLog()).toEqual({ groups: 0, entries: 0 });
    clock.time = real - 365 * DAY;
    await act(store, [{ kind: "bookmark", type: "update", id, set: { notes: "a year back" } }]);
    expect(await store.pruneLog()).toEqual({ groups: 0, entries: 0 });
    expect(await store.db.groups.count()).toBe(groups + 3);
    expect((await store.history({ limit: 100 })).dropped).toBeUndefined();
  });

  test("a device off for months prunes by the pass before it stopped, then by the day it woke", async () => {
    const { store, clock } = await fresh();
    const id = store.newId();
    await act(store, [create(id)]);
    for (let day = 0; day < 10; day++) {
      clock.time += DAY;
      await act(store, [{ kind: "bookmark", type: "update", id, set: { title: `Day ${day}` } }]);
      await store.pruneLog();
    }
    clock.time += 200 * DAY;
    expect(await store.pruneLog()).toEqual({ groups: 0, entries: 0 });
    clock.time += PRUNE_INTERVAL_MS;
    const woke = await act(store, [{ kind: "bookmark", type: "update", id, set: { notes: "awake" } }]);
    expect(await store.pruneLog()).toEqual({ groups: 11, entries: 10 });
    expect(await kept(store)).toEqual([woke]);
  });

  test("text expiry erases a holder whose group is gone, in either order with pruning, and new text replaces it", async () => {
    for (const order of ["expire first", "prune first"] as const) {
      const { store, clock } = await fresh();
      const other = await fresh({ time: clock.time });
      const ids = Array.from({ length: 4 }, () => store.newId());
      await act(store, ids.map((id, i) => create(id, `T${i}`, { text: `words ${i}` })));
      clock.time += 1000;
      await act(store, ids.slice(0, 2).map((id): Change => ({ kind: "bookmark", type: "delete", id })));
      const sent = synced(await store.log());
      await store.pruneLog();
      clock.time += 89 * DAY;
      await act(store, [{ kind: "bookmark", type: "restore", id: ids[0] as Id }]);
      clock.time += 2 * DAY;
      await act(store, [{ kind: "bookmark", type: "update", id: ids[3] as Id, set: { title: "Newest" } }]);
      if (order === "expire first") {
        expect((await store.expireText()).bookmarks).toBe(1);
        expect((await pruneWindow(store, clock)).groups).toBe(2);
      } else {
        expect((await pruneWindow(store, clock)).groups).toBe(2);
        expect((await store.expireText()).bookmarks).toBe(1);
      }
      const texts = async () => (await store.textsOf(ids)).map(({ text }) => text);
      expect(await texts()).toEqual(["words 0", "", "words 2", "words 3"]);
      await other.store.merge(sent);
      await store.merge(sent);
      expect(await texts()).toEqual(["words 0", "", "words 2", "words 3"]);
      await expectCounted(store);
      await act(store, [{ kind: "bookmark", type: "restore", id: ids[1] as Id }]);
      expect(await store.text(ids[1] as Id)).toBe("");
      await act(store, ids.map((id): Change => ({ kind: "bookmark", type: "update", id, set: { text: `replaced ${id}` } })));
      expect(await texts()).toEqual(ids.map((id) => `replaced ${id}`));
      await expectCounted(store);
    }
  });

  test("a merge that finds a holder missing logs it and takes the new text; a local text write still fails", async () => {
    const { store, clock } = await fresh();
    const remote = await fresh({ time: clock.time });
    const id = store.newId();
    await act(store, [create(id, "Page", { text: "old words" })]);
    await remote.store.merge(synced(await store.log()));
    await store.db.log.delete((await store.get("bookmark", id))?.stamps.text as Stamp);
    await expect(store.text(id)).rejects.toThrow("is missing");
    await expect(act(store, [{ kind: "bookmark", type: "update", id, set: { text: "local words" } }])).rejects.toThrow("is missing");
    clock.time += 1000;
    const sent = await remote.store.apply([{ kind: "bookmark", type: "update", id, set: { text: "remote words" }, add: { tags: ["merged"] } }], { actor: user });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await store.merge(synced(sent.entries));
      expect(errors).toHaveBeenCalledOnce();
      expect(String(errors.mock.calls[0]?.[0])).toContain("is missing");
    } finally {
      errors.mockRestore();
    }
    expect(await store.text(id)).toBe("remote words");
    expect((await store.get("bookmark", id))?.tags).toEqual(["merged"]);
  });

  test("an undo that needs a removed group says why and writes nothing: too old for the window, dropped for the cap", async () => {
    const { store, clock } = await fresh();
    const id = store.newId();
    await act(store, [create(id, "Start")]);
    clock.time += 1000;
    const edit = await act(store, [{ kind: "bookmark", type: "update", id, set: { title: "Edited" } }]);
    clock.time += 85 * DAY;
    const undone = await store.undo(edit, { actor: user, redo: false });
    const undo = undone.status === "done" ? first(undone.stored.entries).group : undefined;
    clock.time += 10 * DAY;
    await act(store, [create(store.newId(), "Newest")]);
    await pruneWindow(store, clock);
    expect(await store.groupInfo(edit)).toBeUndefined();
    expect(await store.groupInfo(undo as Id)).toMatchObject({ root: edit, depth: 1 });
    const entries = await store.db.log.count();
    expect(await store.undo(edit, { actor: user, redo: false })).toEqual({ status: "expired" });
    expect(await store.undo(undo as Id, { actor: user, redo: false })).toEqual({ status: "expired" });
    expect(await store.db.log.count()).toBe(entries);
    expect((await store.undo(undo as Id, { actor: user, redo: true })).status).toBe("done");
    expect((await store.get("bookmark", id))?.title).toBe("Edited");

    clock.time += 1000;
    const recent = await act(store, [{ kind: "bookmark", type: "update", id, set: { notes: "x".repeat(5000) } }]);
    clock.time += 1000;
    await act(store, [{ kind: "bookmark", type: "update", id, set: { notes: "y" } }]);
    await store.pruneLog({ keptBytes: 100 });
    expect(await store.groupInfo(recent)).toBeUndefined();
    expect(await store.undo(recent, { actor: user, redo: false })).toEqual({ status: "dropped" });
    expect(await store.undo(edit, { actor: user, redo: false })).toEqual({ status: "expired" });
  });

  test("a merged chain of undos whose root undid a removed group neither undoes nor redoes", async () => {
    const { store, clock } = await fresh();
    const twin = await fresh({ time: clock.time });
    const id = store.newId();
    const created = await act(store, [create(id, "Saved")]);
    clock.time += 1000;
    const removal = await store.undo(created, { actor: user, redo: false });
    clock.time += 1000;
    const removed = removal.status === "done" ? first(removal.stored.entries).group : (undefined as never);
    const restored = await store.undo(created, { actor: user, redo: true });
    expect(restored.status).toBe("done");
    const sent = synced(await store.log());
    await twin.store.merge(sent);
    clock.time += HISTORY_KEPT_MS + DAY;
    await act(store, [create(store.newId(), "Newest")]);
    await pruneWindow(store, clock);
    expect(await store.groupInfo(created)).toBeUndefined();
    await store.merge(sent.filter((entry) => entry.group !== created));
    expect(await store.groupInfo(removed)).toMatchObject({ root: removed, depth: 0 });
    const entries = await store.db.log.count();
    for (const group of [removed, restored.status === "done" ? first(restored.stored.entries).group : (undefined as never)]) {
      for (const redo of [false, true]) expect(await store.undo(group, { actor: user, redo })).toEqual({ status: "expired" });
    }
    expect(await store.db.log.count()).toBe(entries);
    expect((await store.get("bookmark", id))?.deleted).toBe(false);
    expect((await twin.store.undo(removed, { actor: user, redo: true })).status).toBe("already");
  });

  test("merging pruned entries again logs them again, as new groups, and leaves a tombstone whose text expired without a count", async () => {
    const { store, clock } = await fresh();
    const id = store.newId();
    await act(store, [create(id)]);
    clock.time += 1000;
    await act(store, [{ kind: "bookmark", type: "update", id, set: { text: "page words", notes: "a note" } }]);
    const removed = await act(store, [{ kind: "bookmark", type: "delete", id }]);
    clock.time += TEXT_KEPT_MS + DAY;
    await store.expireText();
    const sent = synced(await store.log());
    clock.time += HISTORY_KEPT_MS;
    await act(store, [create(store.newId(), "Newer")]);
    await pruneWindow(store, clock);
    expect(await store.groupInfo(removed)).toBeUndefined();
    expect((await store.get("bookmark", id))?.deletedWithText).toBeUndefined();
    const record = await store.get("bookmark", id);

    const merged = await store.merge(sent);
    expect(merged.entries.map((entry) => entry.stamp).sort()).toEqual(sent.filter((entry) => entry.stamp !== record?.stamps.text).map((entry) => entry.stamp).sort());
    expect(await store.groupInfo(removed)).toMatchObject({ action: { type: "remove" } });
    // The delete stands again, but its text is erased already, so nothing starts the count of the text's 30 days.
    // Every value keeps its stamp, which no older entry beats.
    expect(await store.get("bookmark", id)).toEqual(record);
    expect(await store.text(id)).toBe("");
    await expectCounted(store);
  });

  test("a merge clears the count it sets on a tombstone whose text is the empty string, and keeps a local delete's count", async () => {
    const { store, clock } = await fresh();
    const remote = (await fresh(clock)).store;
    const empty = store.newId();
    await act(store, [create(empty, "Empty", { text: "" })]);
    await act(store, [{ kind: "bookmark", type: "delete", id: empty }]);
    clock.time += TEXT_KEPT_MS + DAY;
    await store.expireText();
    const sent = synced(await store.log());
    clock.time += HISTORY_KEPT_MS;
    await act(store, [create(store.newId(), "Newer")]);
    await pruneWindow(store, clock);
    await store.merge(sent);
    expect((await store.get("bookmark", empty))?.deletedWithText).toBeUndefined();

    const plain = store.newId();
    await remote.merge(synced((await store.apply([create(plain, "Plain")], { actor: user })).entries));
    const deleted = await store.apply([{ kind: "bookmark", type: "delete", id: plain }], { actor: user });
    clock.time += 1000;
    await store.merge(synced((await remote.apply([{ kind: "bookmark", type: "update", id: plain, set: { title: "Remote" } }], { actor: user })).entries));
    expect(await store.get("bookmark", plain)).toMatchObject({ title: "Remote", deletedWithText: first(deleted.entries).stamp });
  });

  test("the logBytes total equals a count of the log after every kind of write", async () => {
    const { store, clock } = await fresh();
    const tick = () => void (clock.time += 1000);
    const ids = Array.from({ length: 5 }, () => store.newId());
    const saved = await act(store, ids.map((id) => create(id)));
    await expectCounted(store);
    tick();
    const edited = await act(store, [{ kind: "bookmark", type: "update", id: first(ids), set: { title: "Edited", notes: "A note" } }]);
    await expectCounted(store);
    tick();
    await act(store, ids.map((id): Change => ({ kind: "bookmark", type: "update", id, add: { tags: ["bulk"] } })));
    await expectCounted(store);
    tick();
    await store.applyPlanned(async (reader) => [{ kind: "bookmark", type: "update", id: ids[1] as Id, set: { notes: `${(await reader.get("bookmark", ids[1] as Id))?.title} by a rule` } }], { actor: ruleA });
    await expectCounted(store);
    const shared = store.newId();
    await store.apply([{ kind: "bookmark", type: "update", id: ids[1] as Id, add: { tags: ["one"] } }], { actor: ruleA, group: shared });
    await store.apply([{ kind: "bookmark", type: "update", id: ids[1] as Id, add: { tags: ["two"] } }], { actor: ruleA, group: shared });
    await expectCounted(store);
    tick();
    const items = Array.from({ length: 50 }, (_, i) => ({ address: `https://imported.example/${i}`, title: `Imported ${i}`, notes: "", tags: ["imported"], folders: [0], savedAt: undefined, archived: false }));
    const parsed: ParsedImport = { format: "html", source: "file", items, folders: [{ name: "Batch", parent: -1 }], flattened: 0, rules: [], searches: [], unreadable: 0 };
    await store.applyPlanned(async (reader) => (await planImport(reader, parsed, { parent: null, newId: () => store.newId(), now: clock.time })).changes, { actor: user, imported: "file" });
    await expectCounted(store);
    tick();
    const stagedItems: ImportItem[] = Array.from({ length: 450 }, (_, i) => ({ address: `https://staged.example/${i}`, title: `Staged ${i}`, notes: "", tags: ["staged"], folders: [], savedAt: undefined, archived: false, ...(i % 3 === 0 && { staged: i }) }));
    stagedItems.push({ address: `https://example.com/${first(ids)}`, title: "Page", notes: "", tags: ["merged"], folders: [], savedAt: undefined, archived: false });
    await store.db.staged.bulkPut(stagedItems.flatMap((item) => (item.staged === undefined ? [] : [{ session: "import", index: item.staged, text: `staged words ${item.staged}` }])));
    const prepared = await prepareImport({ format: "bkmrk-json", source: "bkmrk", items: stagedItems, folders: [], flattened: 0, rules: [], searches: [], unreadable: 0 });
    const imported = first((await store.applyStaged((reader) => planPrepared(reader, prepared, { parent: null, newId: () => store.newId(), now: clock.time }), "import", { actor: user, imported: "bkmrk" })).groups);
    expect(imported.entries).toBe(451);
    expect(await store.db.staged.count()).toBe(0);
    await expectCounted(store);
    tick();
    const restoring = (await store.db.bookmarks.where("address").startsWith("https://staged.example/").primaryKeys()).slice(0, 30) as Id[];
    await act(store, restoring.map((id): Change => ({ kind: "bookmark", type: "delete", id })));
    tick();
    await store.applyPlanned(async () => restoring.map((id): Change => ({ kind: "bookmark", type: "restore", id })), { actor: user });
    await expectCounted(store);
    await store.undo(imported.id, { actor: user, redo: false });
    await expectCounted(store);
    await store.undo(imported.id, { actor: user, redo: true });
    await expectCounted(store);
    tick();
    await store.undo(edited, { actor: user, redo: false });
    await expectCounted(store);
    await store.undo(edited, { actor: user, redo: true });
    await expectCounted(store);
    tick();
    await act(store, [{ kind: "bookmark", type: "update", id: ids[2] as Id, set: { text: "first words" } }]);
    await act(store, [{ kind: "bookmark", type: "update", id: ids[2] as Id, set: { text: "second words" } }]);
    await act(store, [{ kind: "bookmark", type: "update", id: ids[2] as Id, set: { text: "" } }]);
    await expectCounted(store);
    const other = await fresh({ time: clock.time });
    const [theirs, second] = [other.store.newId(), other.store.newId()];
    await other.store.apply([create(theirs, "Theirs"), create(second, "Second")], { actor: user });
    await other.store.apply([{ kind: "bookmark", type: "update", id: theirs, set: { text: "their words" } }, { kind: "bookmark", type: "update", id: second, add: { tags: ["theirs"] } }], { actor: user });
    await store.merge(synced(await other.store.log()));
    await expectCounted(store);
    await other.store.apply([{ kind: "bookmark", type: "update", id: theirs, set: { text: "newer words" } }], { actor: user });
    await store.merge(synced(await other.store.log()));
    await expectCounted(store);
    tick();
    await act(store, [{ kind: "bookmark", type: "update", id: ids[3] as Id, set: { text: "words that expire" } }]);
    await act(store, [{ kind: "bookmark", type: "delete", id: ids[3] as Id }]);
    clock.time += TEXT_KEPT_MS + DAY;
    expect((await store.expireText()).bookmarks).toBe(1);
    await expectCounted(store);
    clock.time += HISTORY_KEPT_MS;
    await act(store, [{ kind: "bookmark", type: "update", id: ids[4] as Id, set: { title: "Recent" } }]);
    expect((await pruneWindow(store, clock)).groups).toBeGreaterThan(5);
    expect(await store.groupInfo(saved)).toBeUndefined();
    await expectCounted(store);
    await store.merge(synced(await other.store.log()));
    await expectCounted(store);
  });

  test("opening a version 11 database counts every group's bytes and their total, and pruning it keeps the page text holders", async () => {
    const { name, store, clock } = await fresh();
    const ids = Array.from({ length: 3 }, () => store.newId());
    await act(store, ids.map((id) => create(id)));
    await act(store, [{ kind: "bookmark", type: "update", id: first(ids), set: { text: "kept words" } }]);
    const tagged = await act(store, ids.map((id): Change => ({ kind: "bookmark", type: "update", id, add: { tags: ["x"] } })));
    await store.undo(tagged, { actor: user, redo: false });
    const counted = new Map((await store.db.groups.toArray()).map((info) => [info.id, info.bytes]));
    const tables = Object.fromEntries(await Promise.all(store.db.tables.map(async (table) => [table.name, await table.toArray()] as const)));
    store.close();
    await Dexie.delete(name);
    const v11 = new Dexie(name);
    v11.version(11).stores({
      bookmarks: "id, createdAt, changed, address, *tags, *collections, deletedWithText",
      collections: "id",
      rules: "id",
      log: "stamp, group, [op.id+group]",
      meta: "key",
      groups: "id, last, [root+last], undoes",
      changes: "++seq",
      filters: "id",
      images: "id",
    });
    for (const [table, rows] of Object.entries(tables)) {
      if (table === "logState" || table === "staged" || table === "details" || table === "patterns" || table === "links") continue;
      const old = table === "groups" ? rows.map((info: GroupInfo) => ({ ...info, bytes: undefined })) : rows;
      await v11.table(table).bulkAdd(old);
    }
    v11.close();

    const reopened = await openStore(name, { now: () => clock.time });
    opened.push(reopened);
    expect(reopened.db.verno).toBe(16);
    expect(new Map((await reopened.db.groups.toArray()).map((info) => [info.id, info.bytes]))).toEqual(counted);
    await expectCounted(reopened);
    clock.time += HISTORY_KEPT_MS + DAY;
    await act(reopened, [{ kind: "bookmark", type: "update", id: ids[1] as Id, set: { title: "Recent" } }]);
    expect((await pruneWindow(reopened, clock)).groups).toBe(4);
    expect(await reopened.text(first(ids))).toBe("kept words");
    expect((await reopened.texts({ limit: 10 })).map(({ text }) => text).sort()).toEqual(["", "", "kept words"]);
    await expectCounted(reopened);
  });
});
