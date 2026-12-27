import { describe, expect, test } from "vitest";
import { MAX_AHEAD_MS, mergeEntries } from "./apply.ts";
import { OpError } from "./errors.ts";
import type { Change, SyncedEntry } from "./ops.ts";
import { isLive, type Bookmark, type Values } from "./records.ts";
import { stampTime } from "./stamp.ts";
import { deviceA, deviceB, deviceC, must, Replica, seededRandom, shuffled, synced } from "./test-helpers.ts";

async function pair() {
  const a = new Replica(deviceA, 1);
  const b = new Replica(deviceB, 2);
  const id = a.newId();
  await a.apply([
    { kind: "bookmark", type: "create", id, set: { address: "https://example.com/", title: "Start" }, add: { tags: ["base"] } },
  ]);
  await b.merge(synced(a.log));
  return { a, b, id };
}

async function exchange(...replicas: Replica[]) {
  const all = synced(replicas.flatMap((replica) => replica.log));
  for (const replica of replicas) await replica.merge(all);
}

describe("mergeEntries", () => {
  test("edits to different fields on two devices both survive", async () => {
    const { a, b, id } = await pair();
    a.time += 10;
    b.time += 20;
    await a.apply([{ kind: "bookmark", type: "update", id, set: { title: "From A" } }]);
    await b.apply([{ kind: "bookmark", type: "update", id, set: { notes: "From B" } }]);
    await exchange(a, b);
    expect(a.bookmark(id)).toMatchObject({ title: "From A", notes: "From B" });
    expect(a.snapshot()).toBe(b.snapshot());
  });

  test("edits to the same field keep the later one, whichever arrives first", async () => {
    const { a, b, id } = await pair();
    b.time += 20;
    a.time += 10;
    await b.apply([{ kind: "bookmark", type: "update", id, set: { title: "Later" } }]);
    await a.apply([{ kind: "bookmark", type: "update", id, set: { title: "Earlier" } }]);
    await exchange(a, b);
    expect(a.bookmark(id).title).toBe("Later");
    expect(b.bookmark(id).title).toBe("Later");
  });

  test("a star and an unstar on two devices keep the later, whichever arrives first", async () => {
    const { a, b, id } = await pair();
    a.time += 10;
    b.time += 20;
    await a.apply([{ kind: "bookmark", type: "update", id, set: { starred: true } }]);
    await b.apply([{ kind: "bookmark", type: "update", id, set: { starred: false, title: "B" } }]);
    a.time += 30;
    await a.apply([{ kind: "bookmark", type: "update", id, set: { starred: true } }]);
    await exchange(a, b);
    expect(a.bookmark(id)).toMatchObject({ starred: true, title: "B" });
    expect(a.snapshot()).toBe(b.snapshot());
  });

  test("a create entry without starred, as a version without the field writes it, merges as not starred", async () => {
    const { a, id } = await pair();
    const [create] = synced(a.log) as [SyncedEntry];
    const set = { ...(create.op as { set: Record<string, unknown> }).set };
    delete set.starred;
    const older = { ...create, op: { ...create.op, set } } as SyncedEntry;
    const fresh = new Replica(deviceC);
    await fresh.merge([older]);
    expect(fresh.bookmark(id)).toMatchObject({ starred: false, title: "Start" });
  });

  test("a record stored without starred reads as not starred: an unstar writes nothing, and a star writes and undoes to not starred", async () => {
    const { a, id } = await pair();
    const record = a.bookmark(id) as Partial<Bookmark>;
    delete record.starred;
    a.time += 10;
    const before = a.log.length;
    await a.apply([{ kind: "bookmark", type: "update", id, set: { starred: false } }]);
    expect(a.log).toHaveLength(before);
    const group = a.newId();
    await a.apply([{ kind: "bookmark", type: "update", id, set: { starred: true } }], { type: "user" }, group);
    expect(a.bookmark(id).starred).toBe(true);
    a.time += 10;
    await a.undo(group);
    expect(a.bookmark(id).starred).toBe(false);
  });

  test("tags added on two devices both survive; an add and a remove of one tag keep the later", async () => {
    const { a, b, id } = await pair();
    b.time += 5;
    await b.apply([{ kind: "bookmark", type: "update", id, add: { tags: ["from-b"] }, remove: { tags: ["base"] } }]);
    a.time += 10;
    await a.apply([{ kind: "bookmark", type: "update", id, add: { tags: ["from-a"] }, remove: { tags: ["base"] } }]);
    b.time += 15;
    await b.apply([{ kind: "bookmark", type: "update", id, add: { tags: ["base"] } }]);
    await exchange(a, b);
    expect(a.bookmark(id).tags).toEqual(["base", "from-a", "from-b"]);
    expect(a.snapshot()).toBe(b.snapshot());
  });

  test("an edit older than a delete doesn't bring the bookmark back", async () => {
    const { a, b, id } = await pair();
    b.time += 10;
    a.time += 20;
    await b.apply([{ kind: "bookmark", type: "update", id, set: { title: "Edited" }, add: { tags: ["x"] } }]);
    await a.apply([{ kind: "bookmark", type: "delete", id }]);
    await exchange(a, b);
    for (const replica of [a, b]) expect(isLive(replica.bookmark(id))).toBe(false);
    expect(a.snapshot()).toBe(b.snapshot());
  });

  test("an edit newer than a delete stays in the tombstone and shows after a restore", async () => {
    const { a, b, id } = await pair();
    a.time += 10;
    b.time += 20;
    await a.apply([{ kind: "bookmark", type: "delete", id }]);
    await b.apply([{ kind: "bookmark", type: "update", id, set: { title: "Edited after" } }]);
    await exchange(a, b);
    expect(a.bookmark(id)).toMatchObject({ deleted: true, title: "Edited after" });
    a.time += 100;
    await a.apply([{ kind: "bookmark", type: "restore", id }]);
    await exchange(a, b);
    expect(b.bookmark(id)).toMatchObject({ deleted: false, title: "Edited after" });
  });

  test("a restore older than a delete leaves the bookmark deleted", async () => {
    const { a, b, id } = await pair();
    await a.apply([{ kind: "bookmark", type: "delete", id }]);
    await exchange(a, b);
    b.time += 5;
    await b.apply([{ kind: "bookmark", type: "restore", id }]);
    a.time += 10;
    await a.apply([{ kind: "bookmark", type: "restore", id }]);
    b.time += 15;
    await b.apply([{ kind: "bookmark", type: "delete", id }]);
    await exchange(a, b);
    expect(a.bookmark(id).deleted).toBe(true);
    expect(a.snapshot()).toBe(b.snapshot());
  });

  test("merging entries again changes nothing", async () => {
    const { a, b, id } = await pair();
    b.time += 10;
    await b.apply([{ kind: "bookmark", type: "update", id, set: { title: "B" }, remove: { tags: ["base"] } }]);
    await exchange(a, b);
    const once = a.snapshot();
    expect(await a.merge(synced(a.log))).toEqual({ entries: [], erased: [], records: [] });
    expect(a.snapshot()).toBe(once);
  });

  test.each<[string, unknown]>([
    ["a save trigger with another field", { type: "save", everyMinutes: 5 }],
    ["a manual trigger with another field", { type: "manual", at: 0 }],
    ["a schedule with another field", { type: "schedule", everyMinutes: 5, at: 0 }],
    ["a schedule without everyMinutes", { type: "schedule" }],
  ])("rejects a rule entry with %s and merges one with a well-formed trigger", async (_, trigger) => {
    const a = new Replica(deviceA, 1);
    const [create] = synced((await a.plan([{ kind: "rule", type: "create", id: a.newId(), set: { name: "r" } }])).entries) as [
      SyncedEntry & { op: { set: object } },
    ];
    const fresh = new Replica(deviceC);
    const sent = { ...create, op: { ...create.op, set: { ...create.op.set, trigger } } } as SyncedEntry;
    const error = await fresh.merge([sent]).catch((thrown: unknown) => thrown);
    expect((error as OpError).code).toBe("invalid");
    const good = { ...create, op: { ...create.op, set: { ...create.op.set, trigger: { type: "schedule", everyMinutes: 5, view: { type: "all" } } } } } as SyncedEntry;
    expect((await fresh.merge([good])).entries).toHaveLength(1);
  });

  test("values are stored as the sending device wrote them, whatever this device's normalization makes of them", async () => {
    const { a, id } = await pair();
    a.time += 10;
    const other = a.newId();
    const [create, retitle, move] = synced(
      (
        await a.plan([
          { kind: "bookmark", type: "create", id: other, set: { address: "https://example.org/" } },
          { kind: "bookmark", type: "update", id, set: { title: "x" }, add: { tags: ["x"] } },
          { kind: "bookmark", type: "update", id: other, set: { address: "https://example.net/" } },
        ])
      ).entries,
    ) as [SyncedEntry & { op: { set: object } }, SyncedEntry, SyncedEntry];
    // Values another engine could send: this URL parser rejects the first address
    // and rewrites the second, and this device would change the tag and the title.
    const sent = [
      { ...create, op: { ...create.op, set: { ...create.op.set, address: "https://xn--a.com/" } } },
      { ...retitle, op: { ...retitle.op, set: { title: "Two  spaces" }, add: { tags: ["News"] } } },
      { ...move, op: { ...move.op, set: { address: "https://EXAMPLE.org/" } } },
    ] as SyncedEntry[];
    const forward = new Replica(deviceC);
    const backward = new Replica(deviceC);
    forward.time = backward.time = a.time;
    await forward.merge([...synced(a.log), ...sent]);
    for (const entry of [...sent].reverse()) await backward.merge([entry]);
    await backward.merge(synced(a.log));
    expect(forward.bookmark(id)).toMatchObject({ title: "Two  spaces", tags: ["News", "base"] });
    expect(forward.bookmark(other).address).toBe("https://EXAMPLE.org/");
    expect(backward.snapshot()).toBe(forward.snapshot());
  });

  test("an update with nothing to set, add, or remove is rejected wherever it is in the batch", async () => {
    const { a, id } = await pair();
    a.time += 10;
    const [update] = synced((await a.plan([{ kind: "bookmark", type: "update", id, set: { title: "x" } }])).entries) as [SyncedEntry];
    const empty = { ...update, op: { ...update.op, set: {} } } as SyncedEntry;
    const [create] = synced(a.log) as [SyncedEntry];
    for (const entries of [[empty, create], [create, empty]]) {
      const fresh = new Replica(deviceC);
      const error = await fresh.merge(entries).catch((thrown: unknown) => thrown);
      expect((error as OpError).code).toBe("invalid");
      expect(fresh.records.size).toBe(0);
    }
  });

  test("an update that sets a field to the value it already holds merges", async () => {
    const { a, b, id } = await pair();
    a.time += 10;
    const { entries } = await a.plan([{ kind: "bookmark", type: "update", id, set: { title: "Other" } }]);
    const [update] = synced(entries) as [SyncedEntry];
    const same = { ...update, op: { ...update.op, set: { title: "Start" } } } as SyncedEntry;
    expect((await b.merge([same])).entries).toHaveLength(1);
    expect(b.bookmark(id)).toMatchObject({ title: "Start", changed: same.stamp });
  });

  test("a rule's change to a rule record is rejected; the user's is merged", async () => {
    const a = new Replica(deviceA, 1);
    const id = a.newId();
    await a.apply([{ kind: "rule", type: "create", id, set: { name: "r" } }]);
    a.time += 10;
    await a.apply([{ kind: "rule", type: "update", id, add: { permissions: ["network"] } }]);
    await a.apply([{ kind: "rule", type: "delete", id }]);
    const rule = { type: "rule", rule: id } as const;
    for (const entry of synced(a.log)) {
      const fresh = new Replica(deviceC);
      fresh.time = a.time;
      const error = await fresh.merge([{ ...entry, actor: rule }]).catch((thrown: unknown) => thrown);
      expect((error as OpError).code).toBe("invalid");
      expect(fresh.records.size).toBe(0);
    }
    const fresh = new Replica(deviceC);
    fresh.time = a.time;
    expect((await fresh.merge(synced(a.log))).entries).toHaveLength(3);
  });

  test("merges a collection name of 200 and a tag of 100 UTF-16 code units and rejects one more", async () => {
    const a = new Replica(deviceA, 1);
    const [collection, bookmark] = synced(
      (
        await a.plan([
          { kind: "collection", type: "create", id: a.newId(), set: { name: "c" } },
          { kind: "bookmark", type: "create", id: a.newId(), set: { address: "https://example.com/" } },
        ])
      ).entries,
    ) as [SyncedEntry & { op: { set: object } }, SyncedEntry & { op: { set: object } }];
    const named = (length: number) => ({ ...collection, op: { ...collection.op, set: { ...collection.op.set, name: "N".repeat(length) } } }) as SyncedEntry;
    const tagged = (length: number) => ({ ...bookmark, op: { ...bookmark.op, add: { tags: ["T".repeat(length)] } } }) as SyncedEntry;
    for (const entry of [named(201), tagged(101)]) {
      const fresh = new Replica(deviceC);
      const error = await fresh.merge([entry]).catch((thrown: unknown) => thrown);
      expect((error as OpError).code).toBe("invalid");
    }
    const fresh = new Replica(deviceC);
    expect((await fresh.merge([named(200), tagged(100)])).entries).toHaveLength(2);
  });

  test("a rule's entry that sets page text is rejected; a rule's create that leaves it empty is merged", async () => {
    const { a, id } = await pair();
    a.time += 10;
    const rule = { type: "rule", rule: a.newId() } as const;
    const planned = await a.plan(
      [
        { kind: "bookmark", type: "update", id, set: { title: "ruled" } },
        { kind: "bookmark", type: "create", id: a.newId(), set: { address: "https://example.org/" } },
      ],
      rule,
    );
    const [update, create] = synced(planned.entries) as [SyncedEntry & { op: { set: object } }, SyncedEntry & { op: { set: object } }];
    const fresh = new Replica(deviceC);
    fresh.time = a.time;
    for (const entry of [update, create]) {
      const sent = { ...entry, op: { ...entry.op, set: { ...entry.op.set, text: "x" } } } as SyncedEntry;
      const error = await fresh.merge([sent]).catch((thrown: unknown) => thrown);
      expect((error as OpError).code).toBe("invalid");
    }
    expect(fresh.records.size).toBe(0);
    expect((await fresh.merge([update, create])).entries).toHaveLength(2);
  });

  test("two different entries with one stamp are rejected in either order, within a batch and across batches", async () => {
    const { a, id } = await pair();
    a.time += 10;
    const [one] = synced((await a.plan([{ kind: "bookmark", type: "update", id, set: { title: "One" } }])).entries) as [SyncedEntry];
    const two = { ...one, op: { ...one.op, set: { title: "Two" } } } as SyncedEntry;
    const codes = async (replica: Replica, entries: SyncedEntry[]) => ((await replica.merge(entries).catch((thrown: unknown) => thrown)) as OpError).code;
    for (const [first, second] of [[one, two], [two, one]] as const) {
      const together = new Replica(deviceC);
      await together.merge(synced(a.log));
      expect(await codes(together, [first, second])).toBe("conflict");
      const apart = new Replica(deviceC);
      await apart.merge([...synced(a.log), first]);
      expect(await codes(apart, [second])).toBe("conflict");
      expect((await apart.merge([first])).entries).toEqual([]);
    }
  });

  test("an entry stamped more than MAX_AHEAD_MS ahead of the wall clock is rejected; one within it is merged", async () => {
    const { a, b, id } = await pair();
    a.time = b.time + MAX_AHEAD_MS + 1;
    await a.apply([{ kind: "bookmark", type: "update", id, set: { title: "Ahead" } }]);
    const error = await b.merge(synced(a.log)).catch((thrown: unknown) => thrown);
    expect((error as OpError).code).toBe("ahead");
    b.time += 1;
    await b.merge(synced(a.log));
    expect(b.bookmark(id).title).toBe("Ahead");
    const [later] = (await b.apply([{ kind: "bookmark", type: "update", id, set: { title: "Later" } }])).entries;
    expect(stampTime(must(later).stamp)).toBe(a.time);
  });

  test("entries the log already holds merge as a no-op after the wall clock moves back past MAX_AHEAD_MS", async () => {
    const { a, b, id } = await pair();
    a.time += MAX_AHEAD_MS;
    await a.apply([{ kind: "bookmark", type: "update", id, set: { title: "Ahead" } }]);
    b.time = a.time;
    await b.merge(synced(a.log));
    const before = b.snapshot();
    b.time -= 2 * MAX_AHEAD_MS;
    expect((await b.merge(synced(a.log))).entries).toEqual([]);
    expect(b.snapshot()).toBe(before);
  });

  test("an update that adds and removes the same element is rejected", async () => {
    const { a, b, id } = await pair();
    a.time += 10;
    await a.apply([{ kind: "bookmark", type: "update", id, add: { tags: ["x"] } }]);
    const update = must(synced(a.log)[1]);
    const both = { ...update, op: { ...update.op, add: { tags: ["x"] }, remove: { tags: ["x"] } } } as SyncedEntry;
    const error = await b.merge([both]).catch((thrown: unknown) => thrown);
    expect((error as OpError).code).toBe("invalid");
    expect(b.log).toHaveLength(1);
  });

  test.each<[string, (entry: SyncedEntry) => unknown, string]>([
    ["no object", () => null, "invalid"],
    ["a newer log format", (entry) => ({ ...entry, v: 2 }), "unsupported"],
    ["a malformed stamp", (entry) => ({ ...entry, stamp: "yesterday" }), "invalid"],
    ["an unknown actor", (entry) => ({ ...entry, actor: { type: "server" } }), "invalid"],
    ["a user actor with another field", (entry) => ({ ...entry, actor: { type: "user", rule: entry.group } }), "invalid"],
    ["a rule actor with another field", (entry) => ({ ...entry, actor: { type: "rule", rule: entry.group, name: "r" } }), "invalid"],
    ["an address that isn't http or https", (entry) => ({ ...entry, op: { ...entry.op, set: { address: "javascript:alert(1)" } } }), "invalid"],
    ["an empty tag", (entry) => ({ ...entry, op: { ...entry.op, add: { tags: [""] } } }), "invalid"],
    ["a create without createdAt", (entry) => ({ ...entry, op: { ...entry.op, createdAt: undefined } }), "invalid"],
    ["a negative createdAt", (entry) => ({ ...entry, op: { ...entry.op, createdAt: -1 } }), "invalid"],
    ["a title with an unpaired surrogate", (entry) => ({ ...entry, op: { ...entry.op, set: { ...(entry.op as { set: object }).set, title: "a\uD800" } } }), "invalid"],
    ["a tag with an unpaired surrogate", (entry) => ({ ...entry, op: { ...entry.op, add: { tags: ["\uDC00"] } } }), "invalid"],
  ])("rejects an entry with %s", async (_, corrupt, code) => {
    const { a } = await pair();
    const fresh = new Replica(deviceC);
    const entries = [corrupt(must(synced(a.log)[0])) as SyncedEntry];
    const error = await mergeEntries(fresh, entries, { now: () => fresh.time }).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(OpError);
    expect((error as OpError).code).toBe(code);
  });
});

describe("convergence", () => {
  const TAGS = ["a", "b", "c", "d"];
  const TITLES = ["one", "two", "three"];

  async function simulate(seed: number) {
    const random = seededRandom(seed);
    const pick = <T>(items: readonly T[]): T => must(items[random.int(items.length)]);
    const devices = [new Replica(deviceA, seed * 3), new Replica(deviceB, seed * 3 + 1), new Replica(deviceC, seed * 3 + 2)];

    for (let step = 0; step < 60; step++) {
      const device = pick(devices);
      device.time += random.int(50) - 10;
      if (random.int(6) === 0) {
        await pick(devices).merge(synced(device.log));
        continue;
      }
      const bookmarks = [...device.records.values()].filter((record): record is Bookmark => "address" in record && record.createdAt > 0);
      const collections = [...device.records.values()].filter((record) => "parent" in record && isLive(record));
      const liveBookmarks = bookmarks.filter((record) => isLive(record));
      const deleted = bookmarks.filter((record) => record.deleted);
      const action = random.int(10);
      let change: Change | undefined;
      if (action === 0 || liveBookmarks.length === 0) {
        change = { kind: "bookmark", type: "create", id: device.newId(), set: { address: `https://example.com/${step}` }, add: { tags: [pick(TAGS)] } };
      } else if (action === 1) {
        change = { kind: "collection", type: "create", id: device.newId(), set: { name: `c${step}` } };
      } else if (action === 2) {
        change = { kind: "bookmark", type: "delete", id: pick(liveBookmarks).id };
      } else if (action === 3 && deleted.length > 0) {
        change = { kind: "bookmark", type: "restore", id: pick(deleted).id };
      } else if (action === 4 && collections.length > 0) {
        change = { kind: "bookmark", type: "update", id: pick(liveBookmarks).id, add: { collections: [pick(collections).id] } };
      } else {
        const tag = pick(TAGS);
        change = {
          kind: "bookmark",
          type: "update",
          id: pick(liveBookmarks).id,
          set: [{ title: pick(TITLES) }, { archived: random.int(2) === 0 }, { starred: random.int(2) === 0 }][random.int(3)] as Partial<Values<"bookmark">>,
          ...(random.int(2) === 0 ? { add: { tags: [tag] } } : { remove: { tags: [tag] } }),
        };
      }
      await device.apply([change]);
    }
    return devices;
  }

  test.each(Array.from({ length: 25 }, (_, i) => i + 1))(
    "every order and batching of the same entries gives the same records (seed %i)",
    async (seed) => {
      const devices = await simulate(seed);
      const entries = synced([...new Map(devices.flatMap((device) => device.log).map((entry) => [entry.stamp, entry])).values()]);
      await exchange(...devices);
      const expected = must(devices[0]).snapshot();
      for (const device of devices) expect(device.snapshot()).toBe(expected);

      const random = seededRandom(seed + 1000);
      for (let trial = 0; trial < 5; trial++) {
        const order = shuffled(entries, random.int);
        const fresh = new Replica(deviceC);
        while (order.length > 0) await fresh.merge(order.splice(0, 1 + random.int(5)));
        expect(fresh.snapshot()).toBe(expected);
      }
    },
  );

  test("an update that arrives before its create converges with the create-first order", async () => {
    const { a, b, id } = await pair();
    b.time += 10;
    await b.apply([{ kind: "bookmark", type: "update", id, set: { title: "B" }, add: { tags: ["late"] } }]);
    const [create, update] = synced([...a.log, ...b.log.slice(1)]) as [SyncedEntry, SyncedEntry];
    const early = new Replica(deviceC);
    await early.merge([update]);
    expect(isLive(early.bookmark(id))).toBe(false);
    await early.merge([create]);
    expect(early.snapshot()).toBe(b.snapshot());
    expect(isLive(early.bookmark(id))).toBe(true);
  });
});
