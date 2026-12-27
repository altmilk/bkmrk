import { describe, expect, test } from "vitest";
import { OpError } from "./errors.ts";
import { groupInfo, type NameLookup } from "./groups.ts";
import type { Id } from "./id.ts";
import type { Actor, Change } from "./ops.ts";
import { MAX_QUERY_LENGTH, type AnyRecord, type SavedFilter } from "./records.ts";
import { deviceA, deviceB, deviceC, must, Replica, seededRandom, shuffled, synced } from "./test-helpers.ts";

const user: Actor = { type: "user" };

function saved(replica: Replica, id: Id): SavedFilter {
  return must(replica.records.get(`filter:${id}`) as SavedFilter | undefined);
}

async function rejection(replica: Replica, changes: Change[], actor: Actor = user): Promise<string> {
  const before = replica.snapshot();
  const error = await replica.apply(changes, actor).catch((thrown: unknown) => thrown);
  expect(replica.snapshot()).toBe(before);
  return error instanceof OpError ? error.code : String(error);
}

describe("saved search records", () => {
  test("store the name, the query text with its whitespace collapsed, and the view", async () => {
    const replica = new Replica(deviceA);
    const id = replica.newId();
    const work = replica.newId();
    await replica.apply([{ kind: "filter", type: "create", id, set: { name: "  Unread   longreads ", query: "  tag:longread \t -tag:read ", view: { type: "collection", id: work } } }]);
    expect(saved(replica, id)).toMatchObject({ name: "Unread longreads", query: "tag:longread -tag:read", view: { type: "collection", id: work } });
    await replica.apply([{ kind: "filter", type: "create", id: replica.newId(), set: { name: "Tagged", view: { tag: " News ", type: "tag" } as never } }]);
    expect([...replica.records.values()].map((record) => (record as SavedFilter).view)).toContainEqual({ type: "tag", tag: "news" });
  });

  test("a create without a query or a view saves an empty query over All bookmarks", async () => {
    const replica = new Replica(deviceA);
    const id = replica.newId();
    await replica.apply([{ kind: "filter", type: "create", id, set: { name: "Everything" } }]);
    expect(saved(replica, id)).toMatchObject({ query: "", view: { type: "all" } });
  });

  test.each<[string, (replica: Replica) => Change]>([
    ["a create without a name", (replica) => ({ kind: "filter", type: "create", id: replica.newId(), set: { query: "x" } }) as unknown as Change],
    ["an empty name", (replica) => ({ kind: "filter", type: "create", id: replica.newId(), set: { name: " " } })],
    ["a query over the limit", (replica) => ({ kind: "filter", type: "create", id: replica.newId(), set: { name: "n", query: "q".repeat(MAX_QUERY_LENGTH + 1) } })],
    ["a query with a control character", (replica) => ({ kind: "filter", type: "create", id: replica.newId(), set: { name: "n", query: "a\u0007b" } })],
    ["a view of an unknown type", (replica) => ({ kind: "filter", type: "create", id: replica.newId(), set: { name: "n", view: { type: "inbox" } as never } })],
    ["a view with another field", (replica) => ({ kind: "filter", type: "create", id: replica.newId(), set: { name: "n", view: { type: "all", id: "x" } as never } })],
    ["a collection view without an id", (replica) => ({ kind: "filter", type: "create", id: replica.newId(), set: { name: "n", view: { type: "collection", id: "work" } as never } })],
    ["a tag view with an empty tag", (replica) => ({ kind: "filter", type: "create", id: replica.newId(), set: { name: "n", view: { type: "tag", tag: "" } } })],
    ["a view that is a string", (replica) => ({ kind: "filter", type: "create", id: replica.newId(), set: { name: "n", view: "all" as never } })],
    ["a member patch", (replica) => ({ kind: "filter", type: "create", id: replica.newId(), set: { name: "n" }, add: { tags: ["x"] } }) as unknown as Change],
  ])("rejects %s and writes nothing", async (_, change) => {
    const replica = new Replica(deviceA);
    expect(await rejection(replica, [change(replica)])).toBe("invalid");
  });

  test("accepts a query of exactly the limit", async () => {
    const replica = new Replica(deviceA);
    const id = replica.newId();
    await replica.apply([{ kind: "filter", type: "create", id, set: { name: "n", query: "q".repeat(MAX_QUERY_LENGTH) } }]);
    expect(saved(replica, id).query).toHaveLength(MAX_QUERY_LENGTH);
  });

  test("a rule can't create, change, delete, or restore one, locally or merged", async () => {
    const a = new Replica(deviceA);
    const id = a.newId();
    const rule: Actor = { type: "rule", rule: a.newId() };
    expect(await rejection(a, [{ kind: "filter", type: "create", id: a.newId(), set: { name: "By a rule" } }], rule)).toBe("invalid");
    await a.apply([{ kind: "filter", type: "create", id, set: { name: "Mine", query: "tag:x" } }]);
    a.time += 10;
    expect(await rejection(a, [{ kind: "filter", type: "update", id, set: { query: "tag:y" } }], rule)).toBe("invalid");
    expect(await rejection(a, [{ kind: "filter", type: "delete", id }], rule)).toBe("invalid");
    await a.apply([{ kind: "filter", type: "update", id, set: { query: "tag:y" } }]);
    await a.apply([{ kind: "filter", type: "delete", id }]);
    expect(await rejection(a, [{ kind: "filter", type: "restore", id }], rule)).toBe("invalid");
    for (const entry of synced(a.log)) {
      const fresh = new Replica(deviceC);
      fresh.time = a.time;
      const error = await fresh.merge([{ ...entry, actor: rule }]).catch((thrown: unknown) => thrown);
      expect((error as OpError).code).toBe("invalid");
      expect(fresh.records.size).toBe(0);
    }
  });

  test("groups name what happened to the saved search", async () => {
    const replica = new Replica(deviceA);
    const id = replica.newId();
    const lookup: NameLookup = (kind, record) => replica.get(kind, record) as Promise<AnyRecord | undefined>;
    const action = async (changes: Change[]) => {
      const group = replica.newId();
      await replica.apply(changes, user, group);
      replica.time += 1000;
      return (await groupInfo(group, replica.group(group), lookup)).action;
    };
    expect(await action([{ kind: "filter", type: "create", id, set: { name: "Unread", query: "-tag:read" } }])).toEqual({ type: "createFilter", count: 1, name: "Unread" });
    expect(await action([{ kind: "filter", type: "update", id, set: { name: "Unread longreads" } }])).toEqual({ type: "renameFilter", count: 1, from: "Unread", to: "Unread longreads" });
    expect(await action([{ kind: "filter", type: "update", id, set: { query: "-tag:read tag:long" } }])).toEqual({ type: "editFilter", count: 1, name: "Unread longreads" });
    expect(await action([{ kind: "filter", type: "delete", id }])).toEqual({ type: "deleteFilter", count: 1, name: "Unread longreads" });
    expect(await action([{ kind: "filter", type: "restore", id }])).toEqual({ type: "restoreFilter", count: 1, name: "Unread longreads" });
  });
});

describe("undo of saved searches", () => {
  async function made() {
    const replica = new Replica(deviceA);
    const id = replica.newId();
    const group = replica.newId();
    await replica.apply([{ kind: "filter", type: "create", id, set: { name: "Unread", query: "-tag:read" } }], user, group);
    replica.time += 1000;
    return { replica, id, created: group };
  }

  async function act(replica: Replica, change: Change): Promise<Id> {
    const group = replica.newId();
    await replica.apply([change], user, group);
    replica.time += 1000;
    return group;
  }

  test("undoing a save deletes it, and redoing brings it back as it was", async () => {
    const { replica, id, created } = await made();
    const undo = await replica.undo(created);
    replica.time += 1000;
    expect(saved(replica, id).deleted).toBe(true);
    await replica.undo(undo.group);
    expect(saved(replica, id)).toMatchObject({ deleted: false, name: "Unread", query: "-tag:read" });
  });

  test("undoing a rename, an edit, and a delete puts back what each replaced, and redo walks forward", async () => {
    const { replica, id } = await made();
    const renamed = await act(replica, { kind: "filter", type: "update", id, set: { name: "Unread longreads" } });
    const edited = await act(replica, { kind: "filter", type: "update", id, set: { query: "-tag:read tag:long", view: { type: "unfiled" } } });
    const deleted = await act(replica, { kind: "filter", type: "delete", id });
    const state = () => {
      const { name, query, view, deleted: gone } = saved(replica, id);
      return { name, query, view, deleted: gone };
    };
    const undoDelete = await replica.undo(deleted);
    replica.time += 1000;
    expect(state()).toEqual({ name: "Unread longreads", query: "-tag:read tag:long", view: { type: "unfiled" }, deleted: false });
    await replica.undo(edited);
    replica.time += 1000;
    expect(state()).toEqual({ name: "Unread longreads", query: "-tag:read", view: { type: "all" }, deleted: false });
    await replica.undo(renamed);
    replica.time += 1000;
    expect(state()).toEqual({ name: "Unread", query: "-tag:read", view: { type: "all" }, deleted: false });
    await replica.undo(undoDelete.group);
    expect(state().deleted).toBe(true);
  });

  test("an undo or redo that would give two live saved searches one name, ignoring case, skips that change as name", async () => {
    const { replica, id } = await made();
    const deleted = await act(replica, { kind: "filter", type: "delete", id });
    const other = replica.newId();
    await act(replica, { kind: "filter", type: "create", id: other, set: { name: "unread", query: "tag:x" } });
    const restore = await replica.undo(deleted);
    replica.time += 1000;
    expect(restore.outcomes).toEqual([{ stamp: expect.any(String), undone: false, reason: "name" }]);
    expect(saved(replica, id).deleted).toBe(true);

    const third = replica.newId();
    await act(replica, { kind: "filter", type: "create", id: third, set: { name: "Third", query: "a" } });
    const renamed = await act(replica, { kind: "filter", type: "update", id: third, set: { name: "Fourth", query: "b" } });
    await act(replica, { kind: "filter", type: "create", id: replica.newId(), set: { name: "THIRD" } });
    const { outcomes } = await replica.undo(renamed);
    expect(outcomes).toEqual([{ stamp: expect.any(String), undone: false, reason: "name" }]);
    expect(saved(replica, third)).toMatchObject({ name: "Fourth", query: "b" });

    const fresh = await made();
    const gone = await act(fresh.replica, { kind: "filter", type: "delete", id: fresh.id });
    expect((await fresh.replica.undo(gone)).outcomes).toEqual([{ stamp: expect.any(String), undone: true }]);
  });

  test("a merge that brings a second saved search with a live one's name keeps both", async () => {
    const a = new Replica(deviceA, 1);
    const b = new Replica(deviceB, 2);
    const mine = a.newId();
    const theirs = b.newId();
    await a.apply([{ kind: "filter", type: "create", id: mine, set: { name: "Todo", query: "tag:todo" } }]);
    await b.apply([{ kind: "filter", type: "create", id: theirs, set: { name: "todo", query: "tag:next" } }]);
    await a.merge(synced(b.log));
    expect([saved(a, mine), saved(a, theirs)].map(({ name, deleted }) => ({ name, deleted }))).toEqual([
      { name: "Todo", deleted: false },
      { name: "todo", deleted: false },
    ]);
  });

  test("an undo leaves a field another device changed since and reverts the rest", async () => {
    const { replica: a, id } = await made();
    const b = new Replica(deviceB, 2);
    b.time = a.time;
    await b.merge(synced(a.log));
    const edit = await act(a, { kind: "filter", type: "update", id, set: { name: "Mine", query: "tag:a" } });
    b.time = a.time + 500;
    await b.apply([{ kind: "filter", type: "update", id, set: { query: "tag:b" } }]);
    await a.merge(synced(b.log));
    a.time += 1000;
    const { outcomes } = await a.undo(edit);
    expect(outcomes).toEqual([{ stamp: expect.any(String), undone: false, reason: "changed" }]);
    expect(saved(a, id)).toMatchObject({ name: "Unread", query: "tag:b" });
  });
});

describe("merging saved searches", () => {
  async function simulate(seed: number) {
    const random = seededRandom(seed);
    const pick = <T>(items: readonly T[]): T => must(items[random.int(items.length)]);
    const devices = [new Replica(deviceA, seed * 3), new Replica(deviceB, seed * 3 + 1), new Replica(deviceC, seed * 3 + 2)];
    const queries = ["tag:a", "-tag:read site:example.com", "kite OR surf", "in:Work before:2025"];
    const views = [{ type: "all" }, { type: "archived" }, { type: "tag", tag: "news" }] as const;
    for (let step = 0; step < 60; step++) {
      const device = pick(devices);
      device.time += random.int(50) - 10;
      if (random.int(5) === 0) {
        await pick(devices).merge(synced(device.log));
        continue;
      }
      const filters = [...device.records.values()].filter((record): record is SavedFilter => "query" in record && record.createdAt > 0);
      const live = filters.filter((record) => !record.deleted);
      const gone = filters.filter((record) => record.deleted);
      const action = random.int(6);
      let change: Change;
      if (action === 0 || live.length === 0) change = { kind: "filter", type: "create", id: device.newId(), set: { name: `f${step}`, query: pick(queries) } };
      else if (action === 1) change = { kind: "filter", type: "delete", id: pick(live).id };
      else if (action === 2 && gone.length > 0) change = { kind: "filter", type: "restore", id: pick(gone).id };
      else if (action === 3) change = { kind: "filter", type: "update", id: pick(live).id, set: { view: pick(views) } };
      else change = { kind: "filter", type: "update", id: pick(live).id, set: random.int(2) === 0 ? { name: `n${step}` } : { query: pick(queries) } };
      await device.apply([change]);
    }
    return devices;
  }

  test.each(Array.from({ length: 20 }, (_, i) => i + 1))("every order and batching of the same entries gives the same saved searches (seed %i)", async (seed) => {
    const devices = await simulate(seed);
    const entries = synced([...new Map(devices.flatMap((device) => device.log).map((entry) => [entry.stamp, entry])).values()]);
    const all = synced(devices.flatMap((device) => device.log));
    for (const device of devices) await device.merge(all);
    const expected = must(devices[0]).snapshot();
    for (const device of devices) expect(device.snapshot()).toBe(expected);
    expect(expected).toContain('"filter:');
    const random = seededRandom(seed + 500);
    for (let trial = 0; trial < 5; trial++) {
      const order = shuffled(entries, random.int);
      const fresh = new Replica(deviceC);
      while (order.length > 0) await fresh.merge(order.splice(0, 1 + random.int(5)));
      expect(fresh.snapshot()).toBe(expected);
    }
  });
});
