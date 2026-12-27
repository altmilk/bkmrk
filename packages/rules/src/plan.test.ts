import { inverseGroup, MAX_COLLECTION_DEPTH, type Collection, type Id, type Op } from "@bkmrk/core";
import { deepChain, deviceA, deviceB, must, Replica, synced } from "@bkmrk/core/test-helpers";
import { beforeEach, describe, expect, test } from "vitest";
import { planChanges } from "./plan.ts";

let replica: Replica;
let rule: Id;

async function bookmark(address: string): Promise<Id> {
  const id = replica.newId();
  await replica.apply([{ kind: "bookmark", type: "create", id, set: { address } }]);
  return id;
}

async function collection(name: string, parent: Id | null = null): Promise<Id> {
  const id = replica.newId();
  await replica.apply([{ kind: "collection", type: "create", id, set: { name, parent } }]);
  return id;
}

async function mergeTag(id: Id, tag: string): Promise<void> {
  const sender = new Replica(deviceB, 2);
  sender.time = replica.time;
  await sender.merge(synced(replica.log));
  sender.time += 10;
  const [entry] = synced((await sender.plan([{ kind: "bookmark", type: "update", id, add: { tags: ["x"] } }])).entries);
  await replica.merge([{ ...must(entry), op: { ...must(entry).op, add: { tags: [tag] } } as Op }]);
  replica.time += 20;
}

beforeEach(async () => {
  replica = new Replica(deviceA);
  rule = replica.newId();
  await replica.apply([{ kind: "rule", type: "create", id: rule, set: { name: "r" } }]);
});

describe("planChanges", () => {
  test("resolves paths ignoring case, creates each missing collection once per batch before its first use, and applies as the rule", async () => {
    const reading = await collection("Reading");
    const a = await bookmark("https://a.example/");
    const b = await bookmark("https://b.example/");
    const plan = await planChanges(
      replica,
      [
        { bookmark: a, changes: { addTags: ["x"], addCollections: [["Reading"], ["Reading", "Later"]] } },
        { bookmark: b, changes: { addCollections: [["reading", "LATER"], ["Inbox"]] } },
      ],
      replica.newId,
    );
    const creates = plan.changes.filter((change) => change.type === "create");
    expect(creates.map((change) => change.type === "create" && change.set)).toEqual([
      { name: "Later", parent: reading },
      { name: "Inbox", parent: null },
    ]);
    const [later, inbox] = creates.map((change) => change.id);
    expect(plan.changes.map((change) => [change.kind, change.type, change.id])).toEqual([
      ["collection", "create", later],
      ["bookmark", "update", a],
      ["collection", "create", inbox],
      ["bookmark", "update", b],
    ]);

    const group = replica.newId();
    const applied = await replica.apply(plan.changes, { type: "rule", rule }, group);
    expect(applied.entries.every((entry) => entry.group === group && entry.actor.type === "rule" && entry.actor.rule === rule)).toBe(true);
    expect(replica.bookmark(a).collections).toEqual([reading, later].sort());
    expect(replica.bookmark(b).collections).toEqual([later, inbox].sort());

    const undo = inverseGroup(applied.entries);
    expect(undo).toBeDefined();
    await replica.apply(undo ?? []);
    expect(replica.bookmark(a)).toMatchObject({ tags: [], collections: [] });
    expect((await replica.get("collection", later as Id))?.deleted).toBe(true);
  });

  test("files into an existing collection whose name differs in case, preferring the exact name among several", async () => {
    const repos = await collection("repos");
    const work = await collection("Work");
    const first = await collection("repos", work);
    const exact = await collection("Repos", work);
    const a = await bookmark("https://a.example/");
    const plan = await planChanges(replica, [{ bookmark: a, changes: { addCollections: [["Repos"], ["work", "Repos"], ["WORK", "REPOS"]] } }], replica.newId);
    expect(plan.changes).toEqual([{ kind: "bookmark", type: "update", id: a, set: {}, add: { collections: [repos, exact, first] }, remove: {} }]);
  });

  test("removes a tag as the bookmark holds it, and a tag stored in another form only when that form is missing", async () => {
    const a = await bookmark("https://a.example/");
    const b = await bookmark("https://b.example/");
    await replica.apply([{ kind: "bookmark", type: "update", id: a, add: { tags: ["news"] } }]);
    await mergeTag(a, "News");
    await mergeTag(b, "News");
    const plan = await planChanges(
      replica,
      [
        { bookmark: a, changes: { removeTags: ["news"] } },
        { bookmark: b, changes: { removeTags: ["news", "absent"] } },
      ],
      replica.newId,
    );
    await replica.apply(plan.changes, { type: "rule", rule });
    expect(replica.bookmark(a).tags).toEqual(["News"]);
    expect(replica.bookmark(b).tags).toEqual([]);
  });

  test("records what each part held before the rule, so a user edit since blocks undoing only that part", async () => {
    const a = await bookmark("https://a.example/");
    await replica.apply([{ kind: "bookmark", type: "update", id: a, set: { title: "Before" }, add: { tags: ["kept"] } }]);
    const plan = await planChanges(replica, [{ bookmark: a, changes: { title: "By the rule", addTags: ["ruled"], removeTags: ["kept"], archived: true } }], replica.newId);
    const group = replica.newId();
    await replica.apply(plan.changes, { type: "rule", rule }, group);
    await replica.apply([{ kind: "bookmark", type: "update", id: a, set: { title: "By the user" } }]);

    const undone = await replica.undo(group);
    expect(undone.outcomes).toEqual([expect.objectContaining({ undone: false, reason: "changed" })]);
    expect(replica.bookmark(a)).toMatchObject({ title: "By the user", tags: ["kept"], archived: false });
    expect(undone.applied.entries[0]?.restores?.map(([field, element]) => [field, element])).toEqual([
      ["archived", null],
      ["tags", "kept"],
      ["tags", "ruled"],
    ]);
  });

  test("picks the smallest id among collections of one name and ignores deleted ones", async () => {
    const first = await collection("Dup");
    await collection("Dup");
    const gone = await collection("Gone");
    await replica.apply([{ kind: "collection", type: "delete", id: gone }]);
    const a = await bookmark("https://a.example/");
    const plan = await planChanges(replica, [{ bookmark: a, changes: { addCollections: [["Dup"], ["Gone"]] } }], replica.newId);
    const created = plan.changes.find((change) => change.kind === "collection");
    expect(created?.type === "create" && created.set).toEqual({ name: "Gone", parent: null });
    const update = plan.changes.find((change) => change.kind === "bookmark");
    expect(update?.type === "update" && update.add?.collections).toEqual([first, created?.id]);
  });

  test("removes from collections that exist and creates none for removal", async () => {
    const inbox = await collection("Inbox");
    const a = await bookmark("https://a.example/");
    await replica.apply([{ kind: "bookmark", type: "update", id: a, add: { collections: [inbox] } }]);
    const plan = await planChanges(replica, [{ bookmark: a, changes: { removeCollections: [["Inbox"], ["Missing"]] } }], replica.newId);
    expect(plan.changes).toEqual([{ kind: "bookmark", type: "update", id: a, set: {}, add: {}, remove: { collections: [inbox] } }]);
    expect((await planChanges(replica, [{ bookmark: a, changes: { removeCollections: [["Missing"]] } }], replica.newId)).changes).toEqual([]);
  });

  test("turns remove into a delete and leaves out empty proposals", async () => {
    const a = await bookmark("https://a.example/");
    const b = await bookmark("https://b.example/");
    const plan = await planChanges(
      replica,
      [
        { bookmark: a, changes: { remove: true } },
        { bookmark: b, changes: {} },
      ],
      replica.newId,
    );
    expect(plan).toEqual({ changes: [{ kind: "bookmark", type: "delete", id: a }], skipped: [], moved: [] });
  });

  test("skips bookmarks that aren't live and addresses another bookmark has, in the store or earlier in the batch", async () => {
    const a = await bookmark("https://a.example/");
    const b = await bookmark("https://b.example/");
    const c = await bookmark("https://c.example/");
    const gone = await bookmark("https://gone.example/");
    await replica.apply([{ kind: "bookmark", type: "delete", id: gone }]);
    const plan = await planChanges(
      replica,
      [
        { bookmark: gone, changes: { addTags: ["x"] } },
        { bookmark: a, changes: { address: "https://b.example/" } },
        { bookmark: b, changes: { address: "https://new.example/" } },
        { bookmark: c, changes: { address: "https://new.example/" } },
        { bookmark: a, changes: { address: "https://a.example/", title: "same address" } },
      ],
      replica.newId,
    );
    expect(plan.skipped).toEqual([
      { bookmark: gone, reason: "removed" },
      { bookmark: a, reason: "address-taken" },
      { bookmark: c, reason: "address-taken" },
    ]);
    expect(plan.changes.map((change) => change.id)).toEqual([b, a]);
  });

  test("lists the bookmarks whose new address is on another site, and with sameHost leaves out their changes", async () => {
    const tracked = await bookmark("https://shop.example/item?utm_source=news&id=7");
    const moving = await bookmark("https://a.example/page");
    const port = await bookmark("https://a.example:8443/page");
    const runs = [
      { bookmark: tracked, changes: { address: "https://shop.example/item?id=7" } },
      { bookmark: moving, changes: { address: "https://collect.example/?u=a.example/page", title: "Moved" } },
      { bookmark: port, changes: { address: "https://a.example/other" } },
    ];
    const manual = await planChanges(replica, runs, replica.newId);
    expect(manual.skipped).toEqual([]);
    expect(manual.changes.map((change) => change.id)).toEqual([tracked, moving, port]);
    expect(manual.moved).toEqual([{ bookmark: moving, from: "a.example", to: "collect.example" }]);

    const automatic = await planChanges(replica, runs, replica.newId, new Set(), { sameHost: true });
    expect(automatic.skipped).toEqual([{ bookmark: moving, reason: "other-site" }]);
    expect(automatic.changes.map((change) => change.id)).toEqual([tracked, port]);
    expect(automatic.moved).toEqual([]);
  });

  test("counts a change of address as a move unless the two hosts differ only in a trailing dot or a leading www.", async () => {
    const cases: [from: string, to: string, moves: boolean][] = [
      ["https://www.example.com/a", "https://example.com/a", false],
      ["https://example.com/b", "https://www.example.com/b", false],
      ["https://dot.example./c", "https://dot.example/c", false],
      ["https://www.example/d", "https://example/d", true],
      ["https://m.youtube.com/watch?v=1", "https://www.youtube.com/watch?v=1", true],
      ["https://example.org/e", "https://evil.example.org/e", true],
      ["https://blog.example.net/f", "https://evil.example.net/f", true],
    ];
    const runs = [];
    for (const [from, to] of cases) runs.push({ bookmark: await bookmark(from), changes: { address: to } });
    const plan = await planChanges(replica, runs, replica.newId);
    expect(runs.map((run) => plan.moved.some((move) => move.bookmark === run.bookmark))).toEqual(cases.map(([, , moves]) => moves));
    const automatic = await planChanges(replica, runs, replica.newId, new Set(), { sameHost: true });
    expect(automatic.skipped.map((skip) => skip.bookmark)).toEqual(runs.filter((_, i) => cases[i]?.[2]).map((run) => run.bookmark));
  });

  test("skips a bookmark whose new collection would nest deeper than the limit, counting a chain merged deeper than the tree shows it, and the rest of the batch applies", async () => {
    const { entries } = await deepChain(MAX_COLLECTION_DEPTH + 2);
    replica.time += 10_000;
    await replica.merge(entries);
    const levels = (count: number) => Array.from({ length: count }, (_, i) => `Level ${i + 1}`);
    const [a, b, c, d] = [await bookmark("https://a.example/"), await bookmark("https://b.example/"), await bookmark("https://c.example/"), await bookmark("https://d.example/")];
    const plan = await planChanges(
      replica,
      [
        // Level 33 shows beside Level 32, under Level 31, but is stored 33 deep.
        { bookmark: a, changes: { addTags: ["deep"], addCollections: [[...levels(31), "Level 33", "New"]] } },
        { bookmark: b, changes: { addCollections: [[...levels(31), "New"]] } },
        { bookmark: c, changes: { addCollections: [Array.from({ length: MAX_COLLECTION_DEPTH + 1 }, (_, i) => `Fresh ${i}`)] } },
        { bookmark: d, changes: { addCollections: [[...levels(31), "Level 33"]] } },
      ],
      replica.newId,
    );
    expect(plan.skipped).toEqual([
      { bookmark: a, reason: "too-deep" },
      { bookmark: c, reason: "too-deep" },
    ]);
    await replica.apply(plan.changes, { type: "rule", rule });
    const created = [...replica.records.values()].filter((record): record is Collection => "parent" in record && record.name === "New");
    expect(created).toHaveLength(1);
    expect((await replica.get("bookmark", b))?.collections).toEqual([created[0]?.id]);
    expect((await replica.get("bookmark", d))?.collections).toHaveLength(1);
    expect((await replica.get("bookmark", a))?.tags).toEqual([]);
  });
});
