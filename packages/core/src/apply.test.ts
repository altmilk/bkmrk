import { beforeEach, describe, expect, test } from "vitest";
import { inverse, inverseGroup, MAX_AHEAD_MS } from "./apply.ts";
import { OpError } from "./errors.ts";
import type { Id } from "./id.ts";
import type { Change, LogEntry, Op, SyncedEntry } from "./ops.ts";
import { SCHEDULE_MINUTES, type Bookmark } from "./records.ts";
import { stampTime } from "./stamp.ts";
import { deviceA, deviceB, must, Replica, synced } from "./test-helpers.ts";

let replica: Replica;
let live: Id;
let gone: Id;
let shelf: Id;

beforeEach(async () => {
  replica = new Replica(deviceA);
  live = replica.newId();
  gone = replica.newId();
  shelf = replica.newId();
  await replica.apply([
    { kind: "collection", type: "create", id: shelf, set: { name: "Shelf" } },
    {
      kind: "bookmark",
      type: "create",
      id: live,
      set: { address: "https://example.com/a", title: "A", notes: "first" },
      add: { tags: ["news", "old"] },
    },
    { kind: "bookmark", type: "create", id: gone, set: { address: "https://example.com/b" } },
  ]);
  await replica.apply([{ kind: "bookmark", type: "delete", id: gone }]);
  replica.time += 1000;
});

async function rejection(changes: Change[]): Promise<string> {
  const before = replica.snapshot();
  const error: unknown = await replica.apply(changes).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(OpError);
  expect(replica.snapshot()).toBe(before);
  return (error as OpError).code;
}

describe("applyChanges", () => {
  test("create normalizes values, defaults the rest, and stamps every field", async () => {
    const id = replica.newId();
    const { entries, records } = await replica.apply([
      {
        kind: "bookmark",
        type: "create",
        id,
        set: { address: "  HTTPS://Example.COM  ", title: " Two\n  lines " },
        add: { tags: ["Read  Later", "read later", " Ü "] },
      },
    ]);
    const entry = must(entries[0]);
    expect(records).toHaveLength(1);
    expect(replica.bookmark(id)).toMatchObject({
      address: "https://example.com/",
      title: "Two lines",
      notes: "",
      archived: false,
      starred: false,
      deleted: false,
      tags: ["read later", "ü"],
      collections: [],
      createdAt: replica.time,
      changed: entry.stamp,
    });
    expect(await replica.text(id)).toBe("");
    const stamps = replica.bookmark(id).stamps;
    expect(Object.keys(stamps).sort()).toEqual(["address", "archived", "createdAt", "deleted", "notes", "starred", "text", "title"]);
    expect(Object.values(stamps).every((stamp) => stamp === entry.stamp)).toBe(true);
    expect(replica.bookmark(id).memberStamps.tags).toEqual([
      ["read later", entry.stamp],
      ["ü", entry.stamp],
    ]);
  });

  test("a create's save time comes from the wall clock, not from a stamp merged from a clock that runs ahead", async () => {
    const ahead = new Replica(deviceB, 2);
    ahead.time = replica.time + MAX_AHEAD_MS / 2;
    await ahead.apply([{ kind: "collection", type: "create", id: ahead.newId(), set: { name: "Ahead" } }]);
    await replica.merge(synced(ahead.log));

    const id = replica.newId();
    const { entries } = await replica.apply([{ kind: "bookmark", type: "create", id, set: { address: "https://example.com/" } }]);
    expect(stampTime(must(entries[0]).stamp)).toBeGreaterThanOrEqual(ahead.time);
    expect(replica.bookmark(id).createdAt).toBe(replica.time);
  });

  test("tags named after Object.prototype properties are ordinary tags", async () => {
    const names = ["__proto__", "constructor"];
    const { entries } = await replica.apply([{ kind: "bookmark", type: "update", id: live, add: { tags: names } }]);
    expect(must(entries[0]).op).toMatchObject({ add: { tags: names } });
    expect(replica.bookmark(live).tags).toEqual(["__proto__", "constructor", "news", "old"]);

    const other = new Replica(deviceB, 2);
    other.time = replica.time;
    await other.merge(synced(replica.log));
    expect(other.bookmark(live).tags).toEqual(["__proto__", "constructor", "news", "old"]);
    other.time += 10;
    await other.apply([{ kind: "bookmark", type: "update", id: live, remove: { tags: ["__proto__"] } }]);
    await replica.merge(synced(other.log));
    expect(replica.bookmark(live).tags).toEqual(["constructor", "news", "old"]);
    expect(replica.snapshot()).toBe(other.snapshot());

    replica.time += 10;
    await replica.apply([{ kind: "bookmark", type: "update", id: live, remove: { tags: ["constructor"] }, add: { tags: ["__proto__"] } }]);
    expect(replica.bookmark(live).tags).toEqual(["__proto__", "news", "old"]);
  });

  test("create keeps a supplied save time", async () => {
    const id = replica.newId();
    await replica.apply([{ kind: "bookmark", type: "create", id, createdAt: 1_000_000, set: { address: "https://example.com/" } }]);
    expect(replica.bookmark(id).createdAt).toBe(1_000_000);
  });

  test.each<[string, () => Change, string]>([
    ["an address that can't be saved", () => ({ kind: "bookmark", type: "create", id: replica.newId(), set: { address: "about:blank" } }), "invalid"],
    ["a create without its required field", () => ({ kind: "collection", type: "create", id: replica.newId(), set: {} }) as unknown as Change, "invalid"],
    ["a create for an existing id", () => ({ kind: "bookmark", type: "create", id: live, set: { address: "https://example.com/" } }), "exists"],
    ["a create for a deleted id", () => ({ kind: "bookmark", type: "create", id: gone, set: { address: "https://example.com/" } }), "exists"],
    ["an update to a missing record", () => ({ kind: "bookmark", type: "update", id: replica.newId(), set: { title: "x" } }), "not-found"],
    ["an update to a deleted record", () => ({ kind: "bookmark", type: "update", id: gone, set: { title: "x" } }), "deleted"],
    ["a delete of a deleted record", () => ({ kind: "bookmark", type: "delete", id: gone }), "deleted"],
    ["a restore of a live record", () => ({ kind: "bookmark", type: "restore", id: live }), "not-deleted"],
    ["a malformed id", () => ({ kind: "bookmark", type: "delete", id: "1234" as Id }), "invalid"],
    ["an empty tag", () => ({ kind: "bookmark", type: "update", id: live, add: { tags: ["  "] } }), "invalid"],
    ["a tag with a control character", () => ({ kind: "bookmark", type: "update", id: live, add: { tags: ["a\u0000b"] } }), "invalid"],
    ["adding and removing one tag", () => ({ kind: "bookmark", type: "update", id: live, add: { tags: ["x"] }, remove: { tags: ["X"] } }), "invalid"],
    ["an unknown field", () => ({ kind: "bookmark", type: "update", id: live, set: { color: "red" } }) as unknown as Change, "invalid"],
    ["a value of the wrong type", () => ({ kind: "bookmark", type: "update", id: live, set: { archived: "yes" } }) as unknown as Change, "invalid"],
    ["filing into a missing collection", () => ({ kind: "bookmark", type: "update", id: live, add: { collections: [replica.newId()] } }), "not-found"],
    ["a schedule of zero minutes", () => ({ kind: "rule", type: "create", id: replica.newId(), set: { name: "r", trigger: { type: "schedule", everyMinutes: 0, view: { type: "all" } } } }), "invalid"],
    ["a schedule every minute", () => ({ kind: "rule", type: "create", id: replica.newId(), set: { name: "r", trigger: { type: "schedule", everyMinutes: 1, view: { type: "all" } } } }), "invalid"],
    ["a schedule every 59 minutes", () => ({ kind: "rule", type: "create", id: replica.newId(), set: { name: "r", trigger: { type: "schedule", everyMinutes: 59, view: { type: "all" } } } }), "invalid"],
    ["a schedule of 366 days", () => ({ kind: "rule", type: "create", id: replica.newId(), set: { name: "r", trigger: { type: "schedule", everyMinutes: 366 * 24 * 60, view: { type: "all" } } } }), "invalid"],
    ["an unknown rule permission", () => ({ kind: "rule", type: "create", id: replica.newId(), set: { name: "r" }, add: { permissions: ["tabs"] } }) as unknown as Change, "invalid"],
    ["a negative save time", () => ({ kind: "bookmark", type: "create", id: replica.newId(), createdAt: -1, set: { address: "https://example.com/" } }), "invalid"],
    ["a fractional save time", () => ({ kind: "bookmark", type: "create", id: replica.newId(), createdAt: 1.5, set: { address: "https://example.com/" } }), "invalid"],
    ["a name over 200 code units", () => ({ kind: "collection", type: "create", id: replica.newId(), set: { name: "n".repeat(201) } }), "invalid"],
    ["a tag over 100 code units", () => ({ kind: "bookmark", type: "update", id: live, add: { tags: ["t".repeat(101)] } }), "invalid"],
    ["removing an empty tag", () => ({ kind: "bookmark", type: "update", id: live, remove: { tags: [""] } }), "invalid"],
    ["a title with an unpaired high surrogate", () => ({ kind: "bookmark", type: "update", id: live, set: { title: "a\uD83D" } }), "invalid"],
    ["notes with an unpaired low surrogate", () => ({ kind: "bookmark", type: "update", id: live, set: { notes: "\uDE00a" } }), "invalid"],
    ["a tag with surrogates in the wrong order", () => ({ kind: "bookmark", type: "update", id: live, add: { tags: ["\uDE00\uD83D"] } }), "invalid"],
    ["a save trigger with another field", () => ({ kind: "rule", type: "create", id: replica.newId(), set: { name: "r", trigger: { type: "save", everyMinutes: 5 } as never } }), "invalid"],
    ["a manual trigger with another field", () => ({ kind: "rule", type: "create", id: replica.newId(), set: { name: "r", trigger: { type: "manual", at: 0 } as never } }), "invalid"],
    ["a schedule with another field", () => ({ kind: "rule", type: "create", id: replica.newId(), set: { name: "r", trigger: { type: "schedule", everyMinutes: 5, at: 0 } as never } }), "invalid"],
    ["a schedule without everyMinutes", () => ({ kind: "rule", type: "create", id: replica.newId(), set: { name: "r", trigger: { type: "schedule", view: { type: "all" } } as never } }), "invalid"],
    ["a schedule without a view", () => ({ kind: "rule", type: "create", id: replica.newId(), set: { name: "r", trigger: { type: "schedule", everyMinutes: 5 } as never } }), "invalid"],
    ["a schedule over a collection that isn't an id", () => ({ kind: "rule", type: "create", id: replica.newId(), set: { name: "r", trigger: { type: "schedule", everyMinutes: 5, view: { type: "collection", id: "x" } } as never } }), "invalid"],
    ["a schedule over an empty tag", () => ({ kind: "rule", type: "create", id: replica.newId(), set: { name: "r", trigger: { type: "schedule", everyMinutes: 5, view: { type: "tag", tag: "" } } } }), "invalid"],
    ["a schedule over a view with another field", () => ({ kind: "rule", type: "create", id: replica.newId(), set: { name: "r", trigger: { type: "schedule", everyMinutes: 5, view: { type: "all", tag: "a" } } as never } }), "invalid"],
    ["a schedule over a saved search that isn't an id", () => ({ kind: "rule", type: "create", id: replica.newId(), set: { name: "r", trigger: { type: "schedule", everyMinutes: 5, view: { type: "saved", id: "x" } } as never } }), "invalid"],
    ["a schedule over a saved search with another field", () => ({ kind: "rule", type: "create", id: replica.newId(), set: { name: "r", trigger: { type: "schedule", everyMinutes: 5, view: { type: "saved", id: replica.newId(), tag: "a" } } as never } }), "invalid"],
    ["a trigger without a type", () => ({ kind: "rule", type: "create", id: replica.newId(), set: { name: "r", trigger: { everyMinutes: 5 } as never } }), "invalid"],
    ["a create inside a missing collection", () => ({ kind: "collection", type: "create", id: replica.newId(), set: { name: "c", parent: replica.newId() } }), "not-found"],
    ["a move into a missing collection", () => ({ kind: "collection", type: "update", id: shelf, set: { parent: replica.newId() } }), "not-found"],
  ])("rejects %s and writes nothing", async (_, change, code) => {
    expect(await rejection([change()])).toBe(code);
  });

  test("accepts a name of 200 and a tag of 100 UTF-16 code units, counting a surrogate pair as two", async () => {
    const id = replica.newId();
    const name = "n".repeat(200);
    const tag = "\u{1F600}".repeat(50);
    await replica.apply([{ kind: "collection", type: "create", id, set: { name } }]);
    await replica.apply([{ kind: "bookmark", type: "update", id: live, add: { tags: [tag] } }]);
    expect((await replica.get("collection", id))?.name).toBe(name);
    expect(replica.bookmark(live).tags).toContain(tag);
  });

  test.each(SCHEDULE_MINUTES)("accepts a schedule every %i minutes", async (everyMinutes) => {
    const id = replica.newId();
    await replica.apply([{ kind: "rule", type: "create", id, set: { name: "r", trigger: { type: "schedule", everyMinutes, view: { type: "all" } } } }]);
    expect((await replica.get("rule", id))?.trigger).toEqual({ type: "schedule", everyMinutes, view: { type: "all" } });
  });

  test("accepts a schedule over a saved search, which it names by id whether or not the saved search exists", async () => {
    const id = replica.newId();
    const view = { type: "saved", id: replica.newId() } as const;
    await replica.apply([{ kind: "rule", type: "create", id, set: { name: "r", trigger: { type: "schedule", everyMinutes: 60, view } } }]);
    expect((await replica.get("rule", id))?.trigger).toEqual({ type: "schedule", everyMinutes: 60, view });
  });

  test("rejects an actor with another field and writes nothing", async () => {
    const before = replica.snapshot();
    const change: Change = { kind: "bookmark", type: "update", id: live, set: { title: "x" } };
    for (const actor of [{ type: "user", rule: shelf }, { type: "rule", rule: shelf, name: "r" }]) {
      const error = await replica.apply([change], actor as never).catch((thrown: unknown) => thrown);
      expect((error as OpError).code).toBe("invalid");
    }
    expect(replica.snapshot()).toBe(before);
  });

  test("rejects a local edit to a record whose create hasn't arrived", async () => {
    const other = new Replica(deviceB, 2);
    const id = other.newId();
    await other.apply([{ kind: "bookmark", type: "create", id, set: { address: "https://example.com/" } }]);
    other.time += 10;
    await other.apply([{ kind: "bookmark", type: "update", id, set: { title: "Early" } }]);
    await replica.merge(synced(other.log).slice(1));
    expect(await rejection([{ kind: "bookmark", type: "update", id, set: { notes: "x" } }])).toBe("not-found");
    expect(await rejection([{ kind: "bookmark", type: "delete", id }])).toBe("not-found");
  });

  test("a move counts deleted collections on the way up as parents", async () => {
    const [outer, middle, inner] = [replica.newId(), replica.newId(), replica.newId()];
    await replica.apply([
      { kind: "collection", type: "create", id: outer, set: { name: "Outer" } },
      { kind: "collection", type: "create", id: middle, set: { name: "Middle", parent: outer } },
      { kind: "collection", type: "create", id: inner, set: { name: "Inner", parent: middle } },
    ]);
    await replica.apply([{ kind: "collection", type: "delete", id: middle }]);
    expect(await rejection([{ kind: "collection", type: "update", id: outer, set: { parent: inner } }])).toBe("cycle");
  });

  test("rejects moving a collection into a deleted collection", async () => {
    const binned = replica.newId();
    await replica.apply([{ kind: "collection", type: "create", id: binned, set: { name: "Binned" } }]);
    await replica.apply([{ kind: "collection", type: "delete", id: binned }]);
    expect(await rejection([{ kind: "collection", type: "update", id: shelf, set: { parent: binned } }])).toBe("not-found");
  });

  test("rejects an update to an interval the rule editor doesn't offer, and keeps one a merge stored through local edits", async () => {
    const id = replica.newId();
    await replica.apply([{ kind: "rule", type: "create", id, set: { name: "r", trigger: { type: "schedule", everyMinutes: 60, view: { type: "all" } } } }]);
    expect(await rejection([{ kind: "rule", type: "update", id, set: { trigger: { type: "schedule", everyMinutes: 5, view: { type: "all" } } } }])).toBe("invalid");
    const other = new Replica(deviceB, 2);
    other.time = replica.time + 10;
    await other.merge(synced(replica.log));
    const entry = must(synced((await other.apply([{ kind: "rule", type: "update", id, set: { name: "s" } }])).entries)[0]);
    await replica.merge([{ ...entry, op: { ...entry.op, set: { trigger: { type: "schedule", everyMinutes: 5, view: { type: "all" } } } } } as SyncedEntry]);
    expect((await replica.get("rule", id))?.trigger).toEqual({ type: "schedule", everyMinutes: 5, view: { type: "all" } });
    await replica.apply([{ kind: "rule", type: "update", id, set: { enabled: true, trigger: { type: "schedule", everyMinutes: 5, view: { type: "unfiled" } } } }]);
    expect((await replica.get("rule", id))?.trigger).toEqual({ type: "schedule", everyMinutes: 5, view: { type: "unfiled" } });
    expect(await rejection([{ kind: "rule", type: "update", id, set: { trigger: { type: "schedule", everyMinutes: 1, view: { type: "unfiled" } } } }])).toBe("invalid");
    expect(await rejection([{ kind: "rule", type: "create", id: replica.newId(), set: { name: "t", trigger: { type: "schedule", everyMinutes: 5, view: { type: "all" } } } }])).toBe("invalid");
  });

  test("setting a trigger equal to the stored one yields no entry", async () => {
    const id = replica.newId();
    await replica.apply([{ kind: "rule", type: "create", id, set: { name: "r", trigger: { type: "schedule", everyMinutes: 60, view: { type: "all" } } } }]);
    const same = await replica.apply([{ kind: "rule", type: "update", id, set: { trigger: { type: "schedule", everyMinutes: 60, view: { type: "all" } } } }]);
    expect(same.entries).toEqual([]);
    const other = await replica.apply([{ kind: "rule", type: "update", id, set: { trigger: { type: "schedule", everyMinutes: 360, view: { type: "all" } } } }]);
    expect(other.entries).toHaveLength(1);
  });

  test("a rule can't create, change, delete, or restore a rule", async () => {
    const rule = replica.newId();
    const deleted = replica.newId();
    await replica.apply([
      { kind: "rule", type: "create", id: rule, set: { name: "r" } },
      { kind: "rule", type: "create", id: deleted, set: { name: "d" } },
    ]);
    await replica.apply([{ kind: "rule", type: "delete", id: deleted }]);
    const actor = { type: "rule", rule } as const;
    const changes: Change[] = [
      { kind: "rule", type: "create", id: replica.newId(), set: { name: "spawned" } },
      { kind: "rule", type: "update", id: rule, set: { code: "fetch()" }, add: { permissions: ["network"] } },
      { kind: "rule", type: "delete", id: rule },
      { kind: "rule", type: "restore", id: deleted },
    ];
    for (const change of changes) {
      const before = replica.snapshot();
      const error = await replica.apply([change], actor).catch((thrown: unknown) => thrown);
      expect((error as OpError).code).toBe("invalid");
      expect(replica.snapshot()).toBe(before);
    }
    expect((await replica.apply(changes)).entries).toHaveLength(4);
  });

  test("an invalid change rejects the whole batch", async () => {
    const code = await rejection([
      { kind: "bookmark", type: "update", id: live, set: { title: "changed" } },
      { kind: "bookmark", type: "update", id: gone, set: { title: "changed" } },
    ]);
    expect(code).toBe("deleted");
  });

  test("rejects moving a collection inside itself", async () => {
    const inner = replica.newId();
    await replica.apply([{ kind: "collection", type: "create", id: inner, set: { name: "Inner", parent: shelf } }]);
    expect(await rejection([{ kind: "collection", type: "update", id: shelf, set: { parent: inner } }])).toBe("cycle");
    expect(await rejection([{ kind: "collection", type: "update", id: shelf, set: { parent: shelf } }])).toBe("cycle");
  });

  test("later changes in a batch see earlier ones, and the batch shares one group and actor", async () => {
    const rule = replica.newId();
    const group = replica.newId();
    const folder = replica.newId();
    const id = replica.newId();
    const { entries, records } = await replica.apply(
      [
        { kind: "collection", type: "create", id: folder, set: { name: "Repos" } },
        { kind: "bookmark", type: "create", id, set: { address: "https://github.com/" }, add: { collections: [folder] } },
        { kind: "bookmark", type: "update", id, add: { tags: ["code"] } },
      ],
      { type: "rule", rule },
      group,
    );
    expect(entries.map((entry) => entry.op.type)).toEqual(["create", "create", "update"]);
    expect(entries.every((entry) => entry.group === group && entry.actor.type === "rule" && entry.actor.rule === rule)).toBe(true);
    expect(records).toHaveLength(2);
    expect(replica.bookmark(id)).toMatchObject({ collections: [folder], tags: ["code"] });
  });

  test("an update records only what it changes, with the values it replaced", async () => {
    const was = replica.bookmark(live);
    const { entries } = await replica.apply([
      {
        kind: "bookmark",
        type: "update",
        id: live,
        set: { title: "A", notes: "second" },
        add: { tags: ["news", "fresh"] },
        remove: { tags: ["old", "absent"] },
      },
    ]);
    expect(entries).toHaveLength(1);
    expect(must(entries[0]).op).toEqual({
      kind: "bookmark",
      type: "update",
      id: live,
      set: { notes: "second" },
      add: { tags: ["fresh"] },
      remove: { tags: ["old"] },
    });
    expect(must(entries[0]).prior).toEqual({
      set: { notes: "first" },
      stamps: [
        ["notes", null, was.stamps.notes],
        ["tags", "fresh", null],
        ["tags", "old", new Map(was.memberStamps.tags).get("old")],
      ],
    });
    expect(replica.bookmark(live).tags).toEqual(["fresh", "news"]);
  });

  test("an update that changes nothing yields no entry", async () => {
    const result = await replica.apply([{ kind: "bookmark", type: "update", id: live, set: { title: "A" }, add: { tags: ["news"] } }]);
    expect(result).toEqual({ entries: [], erased: [], records: [] });
  });

  test.each([
    ["one this device would lowercase", "Mixed"],
    ["one this device would trim to nothing", " "],
    ["one this device would lowercase past 100 code units", "\u0130".repeat(100)],
  ])("a local remove takes out a merged tag stored in a form this device's normalization doesn't produce: %s", async (_, tag) => {
    const sender = new Replica(deviceB, 2);
    sender.time = replica.time;
    await sender.merge(synced(replica.log));
    sender.time += 10;
    const [entry] = synced((await sender.plan([{ kind: "bookmark", type: "update", id: live, add: { tags: ["x"] } }])).entries);
    await replica.merge([{ ...must(entry), op: { ...must(entry).op, add: { tags: [tag] } } as Op }]);
    expect(replica.bookmark(live).tags).toContain(tag);
    replica.time += 20;
    await replica.apply([{ kind: "bookmark", type: "update", id: live, remove: { tags: [tag] } }]);
    expect(replica.bookmark(live).tags).toEqual(["news", "old"]);
  });

  test.each([
    ["the merged form", "News", ["news", "old"], ["News"]],
    ["the canonical form", "news", ["News", "old"], ["news"]],
    ["a form neither is stored in", "NEWS", ["News", "old"], ["news"]],
  ])("a local remove of %s takes out the element as given when stored, else its canonical form, and undo puts back just that", async (_, given, left, removed) => {
    const sender = new Replica(deviceB, 2);
    sender.time = replica.time;
    await sender.merge(synced(replica.log));
    sender.time += 10;
    const [entry] = synced((await sender.plan([{ kind: "bookmark", type: "update", id: live, add: { tags: ["x"] } }])).entries);
    await replica.merge([{ ...must(entry), op: { ...must(entry).op, add: { tags: ["News"] } } as Op }]);
    expect(replica.bookmark(live).tags).toEqual(["News", "news", "old"]);
    replica.time += 20;
    const { entries } = await replica.apply([{ kind: "bookmark", type: "update", id: live, remove: { tags: [given] } }]);
    expect(replica.bookmark(live).tags).toEqual(left);
    expect(must(entries[0]).op).toMatchObject({ remove: { tags: removed } });
    await replica.apply([must(inverse(must(entries[0])))]);
    expect(replica.bookmark(live).tags).toEqual(["News", "news", "old"]);
  });

  test("a dry run writes nothing and matches what applying does", async () => {
    const before = replica.snapshot();
    const changes: Change[] = [
      { kind: "bookmark", type: "update", id: live, set: { archived: true }, add: { tags: ["later"] } },
      { kind: "bookmark", type: "restore", id: gone },
    ];
    const group = replica.newId();
    const preview = await replica.plan(changes, { type: "user" }, group);
    expect(replica.snapshot()).toBe(before);
    expect(replica.log).toHaveLength(4);
    expect(await replica.apply(changes, { type: "user" }, group)).toEqual(preview);
  });
});

describe("inverse", () => {
  async function undo(entries: { op: unknown; prior: unknown }[]) {
    const changes = [...entries].reverse().map((entry) => must(inverse(entry as Parameters<typeof inverse>[0])));
    await replica.apply(changes);
  }

  test("undoing an update restores the replaced values and memberships", async () => {
    const before = replica.bookmark(live);
    const { entries } = await replica.apply([
      { kind: "bookmark", type: "update", id: live, set: { title: "B", archived: true }, add: { tags: ["fresh"] }, remove: { tags: ["old"] } },
    ]);
    await undo(entries);
    const after = replica.bookmark(live);
    expect(after).toMatchObject({ title: before.title, archived: before.archived, tags: before.tags, notes: before.notes });
    expect(after.changed > before.changed).toBe(true);
  });

  test("undoing a delete brings the record back with its values", async () => {
    const before = replica.bookmark(live);
    const { entries } = await replica.apply([{ kind: "bookmark", type: "delete", id: live }]);
    expect(replica.bookmark(live).deleted).toBe(true);
    await undo(entries);
    expect(replica.bookmark(live)).toMatchObject({ deleted: false, title: before.title, tags: before.tags });
  });

  test("undoing a restore deletes the record again", async () => {
    const { entries } = await replica.apply([{ kind: "bookmark", type: "restore", id: gone }]);
    await undo(entries);
    expect(replica.bookmark(gone).deleted).toBe(true);
  });

  test("an update merged from another device has no inverse, and neither does a group that holds one", async () => {
    const sender = new Replica(deviceB, 2);
    sender.time = replica.time;
    await sender.merge(synced(replica.log));
    sender.time += 10;
    await sender.apply([{ kind: "bookmark", type: "update", id: live, set: { title: "From B" } }]);
    const { entries } = await replica.merge(synced(sender.log));
    const merged = must(entries[0]);
    expect(inverse(merged)).toBeUndefined();
    expect(inverseGroup([must(replica.log[0]), merged])).toBeUndefined();
  });

  test("undoing a create deletes the record", async () => {
    const id = replica.newId();
    const { entries } = await replica.apply([{ kind: "bookmark", type: "create", id, set: { address: "https://example.com/" } }]);
    await undo(entries);
    expect(replica.bookmark(id).deleted).toBe(true);
  });

  test.each([
    ["in stamp order", (entries: LogEntry[]) => entries],
    ["in reverse stamp order", (entries: LogEntry[]) => [...entries].reverse()],
  ])("undoing a rule run's group with inverseGroup puts back what the rule changed, given its entries %s", async (_, order) => {
    const other = replica.newId();
    await replica.apply([{ kind: "bookmark", type: "create", id: other, set: { address: "https://example.org/", title: "O" } }]);
    const values = (id: Id) => {
      const { title, notes, archived, tags, collections, deleted } = replica.bookmark(id);
      return { title, notes, archived, tags, collections, deleted };
    };
    const before = [values(live), values(other)];
    const rule = replica.newId();
    const group = replica.newId();
    await replica.apply(
      [
        { kind: "bookmark", type: "update", id: live, set: { title: "ruled" }, add: { tags: ["r"], collections: [shelf] } },
        { kind: "bookmark", type: "update", id: other, set: { archived: true }, add: { tags: ["r"] } },
        { kind: "bookmark", type: "update", id: live, set: { title: "ruled twice", notes: "n" }, remove: { tags: ["news"] } },
        { kind: "bookmark", type: "delete", id: other },
      ],
      { type: "rule", rule },
      group,
    );
    await replica.apply(must(inverseGroup(order(replica.log.filter((entry) => entry.group === group)))));
    expect([values(live), values(other)]).toEqual(before);
  });

  test.each<{ value: string; sent: Partial<Op<"bookmark">>; edit: Partial<Change<"bookmark">> }>([
    { value: "an address this URL parser rejects", sent: { set: { address: "https://exa mple.org/" } }, edit: { set: { address: "https://example.org/" } } },
    { value: "a title with a line break", sent: { set: { title: "two\nlines" } }, edit: { set: { title: "One" } } },
    { value: "a tag with capitals", sent: { add: { tags: ["Mixed"] } }, edit: { remove: { tags: ["Mixed"] } } },
  ])("undoing a local edit restores $value merged from another device, and the undo converges", async ({ sent, edit }) => {
    const sender = new Replica(deviceB, 2);
    sender.time = replica.time;
    await sender.merge(synced(replica.log));
    sender.time += 10;
    const [entry] = synced((await sender.plan([{ kind: "bookmark", type: "update", id: live, set: { notes: "x" } }])).entries);
    await replica.merge([{ ...must(entry), op: { ...must(entry).op, set: {}, ...sent } as Op }]);
    const fields = ({ address, title, tags }: Bookmark) => ({ address, title, tags });
    const merged = fields(replica.bookmark(live));
    replica.time += 20;
    const { entries } = await replica.apply([{ kind: "bookmark", type: "update", id: live, ...edit } as Change]);
    expect(fields(replica.bookmark(live))).not.toEqual(merged);
    await replica.apply([must(inverse(must(entries[0])))]);
    expect(fields(replica.bookmark(live))).toEqual(merged);
    await sender.merge(synced(replica.log));
    expect(sender.snapshot()).toBe(replica.snapshot());
  });

  test("an undo can't be changed, and a copy of one goes through normalization", async () => {
    const { entries } = await replica.apply([{ kind: "bookmark", type: "update", id: live, set: { title: "B" } }]);
    const undo = must(inverse(must(entries[0])));
    expect(() => {
      (undo as { set: { title: string } }).set.title = " Two\n  lines ";
    }).toThrow(TypeError);
    await replica.apply([{ ...undo, set: { title: " Two\n  lines " } } as Change]);
    expect(replica.bookmark(live).title).toBe("Two lines");
  });
});

describe("page text", () => {
  const capture = (id: Id, text: string): Change => ({ kind: "bookmark", type: "create", id, set: { address: "https://example.com/", text } });

  test("lives in the log entry that set it, not in the record", async () => {
    const id = replica.newId();
    const { entries } = await replica.apply([capture(id, "First capture")]);
    expect(replica.bookmark(id)).not.toHaveProperty("text");
    expect(replica.bookmark(id).stamps.text).toBe(must(entries[0]).stamp);
    expect(await replica.text(id)).toBe("First capture");

    expect((await replica.apply([{ kind: "bookmark", type: "update", id, set: { text: "First capture" } }])).entries).toEqual([]);
    const { entries: updates } = await replica.apply([{ kind: "bookmark", type: "update", id, set: { text: "Second capture", title: "T" } }]);
    expect(await replica.text(id)).toBe("Second capture");
    expect(must(updates[0]).prior).toEqual({ set: { title: "" }, stamps: [["title", null, must(entries[0]).stamp]] });
  });

  test("a later change in a batch sees text set earlier in it", async () => {
    const id = replica.newId();
    const { entries } = await replica.apply([capture(id, "Same"), { kind: "bookmark", type: "update", id, set: { text: "Same" } }]);
    expect(entries).toHaveLength(1);
  });

  test("undoing an update restores the other fields and leaves the text it set", async () => {
    const id = replica.newId();
    await replica.apply([capture(id, "Old")]);
    const { entries } = await replica.apply([{ kind: "bookmark", type: "update", id, set: { text: "New", title: "Retitled" } }]);
    await replica.apply([must(inverse(must(entries[0])))]);
    expect(replica.bookmark(id).title).toBe("");
    expect(await replica.text(id)).toBe("New");
  });

  test("a rule can't set it", async () => {
    const rule = { type: "rule", rule: replica.newId() } as const;
    for (const change of [capture(replica.newId(), "x"), { kind: "bookmark", type: "update", id: live, set: { text: "x" } } as Change]) {
      const error = await replica.apply([change], rule).catch((thrown: unknown) => thrown);
      expect((error as OpError).code).toBe("invalid");
    }
    expect((await replica.apply([{ kind: "bookmark", type: "update", id: live, set: { title: "ruled" } }], rule)).entries).toHaveLength(1);
  });

  test("edits on two devices keep the later text on both", async () => {
    const id = replica.newId();
    await replica.apply([capture(id, "Start")]);
    const other = new Replica(deviceB, 2);
    other.time = replica.time;
    await other.merge(synced(replica.log));
    replica.time += 10;
    other.time += 20;
    await other.apply([{ kind: "bookmark", type: "update", id, set: { text: "Later" } }]);
    await replica.apply([{ kind: "bookmark", type: "update", id, set: { text: "Earlier" } }]);
    await replica.merge(synced(other.log));
    await other.merge(synced(replica.log));
    expect(await replica.text(id)).toBe("Later");
    expect(await other.text(id)).toBe("Later");
    expect(replica.snapshot()).toBe(other.snapshot());
  });
});
