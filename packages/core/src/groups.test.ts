import { beforeEach, describe, expect, test } from "vitest";
import { groupInfo, linkHolds, type GroupAction, type GroupInfo, type NameLookup } from "./groups.ts";
import type { Id } from "./id.ts";
import type { Actor, Change, SyncedEntry } from "./ops.ts";
import { bulkChanges, deleteCollectionChanges, removeTagChanges, renameTagChanges } from "./organize.ts";
import type { AnyRecord, Bookmark, Collection } from "./records.ts";
import { deviceA, deviceB, must, Replica, synced } from "./test-helpers.ts";

let replica: Replica;
let work: Id;
let ids: Id[];

beforeEach(async () => {
  replica = new Replica(deviceA);
  work = replica.newId();
  ids = Array.from({ length: 3 }, () => replica.newId());
  await replica.apply([
    { kind: "collection", type: "create", id: work, set: { name: "Work" } },
    ...ids.map((id, i): Change => ({ kind: "bookmark", type: "create", id, set: { address: `https://example.com/${i}`, title: i === 0 ? "" : `Page ${i}` }, add: { tags: ["news"] } })),
  ]);
});

const lookup: NameLookup = (kind, id) => replica.get(kind, id) as Promise<AnyRecord | undefined>;

async function summary(changes: readonly Change[], actor: Actor = { type: "user" }): Promise<GroupInfo> {
  const group = replica.newId();
  await replica.apply(changes, actor, group);
  replica.time += 1000;
  return groupInfo(group, replica.group(group), lookup);
}

const target = (info: GroupInfo, on = replica) => ({ info, entries: on.group(info.id) });

const bookmarks = () => ids.map((id) => replica.bookmark(id));
const action = async (changes: readonly Change[]): Promise<GroupAction> => (await summary(changes)).action;

describe("groupInfo", () => {
  test("names each action the manager and popup make", async () => {
    const saved = replica.newId();
    expect(await action([{ kind: "bookmark", type: "create", id: saved, set: { address: "https://example.com/new", title: "New page" } }])).toEqual({ type: "save", count: 1, title: "New page" });
    const tabs = replica.newId();
    expect(
      await action([
        { kind: "collection", type: "create", id: tabs, set: { name: "Tabs, Nov 28 2026" } },
        ...["a", "b"].map((page): Change => ({ kind: "bookmark", type: "create", id: replica.newId(), set: { address: `https://example.com/${page}`, title: page }, add: { collections: [tabs] } })),
      ]),
    ).toEqual({ type: "save", count: 2, collection: "Tabs, Nov 28 2026" });
    expect(
      await action([
        { kind: "collection", type: "create", id: replica.newId(), set: { name: "One" } },
        { kind: "collection", type: "create", id: replica.newId(), set: { name: "Two" } },
        { kind: "bookmark", type: "create", id: replica.newId(), set: { address: "https://example.com/c", title: "c" } },
      ]),
    ).toEqual({ type: "change", count: 3, kind: null });
    expect(await action([{ kind: "bookmark", type: "update", id: must(ids[1]), set: { title: "Retitled", notes: "n" } }])).toEqual({ type: "edit", count: 1, title: "Retitled" });
    expect(await action([{ kind: "bookmark", type: "update", id: must(ids[0]), set: { notes: "n" } }])).toEqual({ type: "edit", count: 1, title: "https://example.com/0" });
    expect(await action(bulkChanges(bookmarks(), { type: "addTag", tag: "Long Read" }))).toEqual({ type: "tag", count: 3, tag: "long read" });
    expect(await action(bulkChanges(bookmarks(), { type: "removeTag", tag: "long read" }))).toEqual({ type: "untag", count: 3, tag: "long read" });
    expect(await action(bulkChanges(bookmarks().slice(1, 2), { type: "addToCollection", collection: work }))).toEqual({ type: "file", count: 1, collection: "Work", title: "Retitled" });
    expect(await action(bulkChanges(bookmarks(), { type: "removeFromCollection", collection: work }))).toEqual({ type: "unfile", count: 1, collection: "Work", title: "Retitled" });
    expect(await action(bulkChanges(bookmarks(), { type: "archive" }))).toEqual({ type: "archive", count: 3 });
    expect(await action(bulkChanges(bookmarks(), { type: "unarchive" }))).toEqual({ type: "unarchive", count: 3 });
    expect(await action(bulkChanges(bookmarks(), { type: "star" }))).toEqual({ type: "star", count: 3 });
    expect(await action(bulkChanges(bookmarks(), { type: "unstar" }))).toEqual({ type: "unstar", count: 3 });
    expect(await action(renameTagChanges(bookmarks(), "news", "headlines"))).toEqual({ type: "renameTag", count: 3, from: "news", to: "headlines" });
    expect(
      await action([
        { kind: "bookmark", type: "update", id: must(ids[1]), remove: { tags: ["headlines"] } },
        { kind: "bookmark", type: "update", id: must(ids[1]), add: { tags: ["news"] } },
      ]),
    ).toEqual({ type: "renameTag", count: 1, from: "headlines", to: "news" });
    await replica.apply(renameTagChanges(bookmarks(), "news", "headlines"));
    expect(await action(removeTagChanges(bookmarks(), "headlines"))).toEqual({ type: "untag", count: 3, tag: "headlines" });
    expect(await action(bulkChanges(bookmarks(), { type: "remove" }))).toEqual({ type: "remove", count: 3 });
    expect(await action(ids.map((id): Change => ({ kind: "bookmark", type: "restore", id })))).toEqual({ type: "restore", count: 3 });
  });

  test("names a write of page text by whether it set text, and an erased capture as a capture", async () => {
    const id = must(ids[1]);
    const captured = await summary([{ kind: "bookmark", type: "update", id, set: { text: "Words of the page" } }]);
    expect(captured.action).toEqual({ type: "captureText", count: 1, title: "Page 1" });
    expect(await action([{ kind: "bookmark", type: "update", id, set: { text: "" } }])).toEqual({ type: "removeText", count: 1, title: "Page 1" });
    const [erased] = replica.group(captured.id);
    expect(erased?.erased).toBe(true);
    expect(await groupInfo(captured.id, replica.group(captured.id), lookup)).toEqual(captured);
  });

  test("names collection actions with the names they had", async () => {
    const inner = replica.newId();
    expect(await action([{ kind: "collection", type: "create", id: inner, set: { name: "Inner" } }])).toEqual({ type: "createCollection", count: 1, name: "Inner" });
    expect(await action([{ kind: "collection", type: "update", id: work, set: { name: "Projects" } }])).toEqual({ type: "renameCollection", count: 1, from: "Work", to: "Projects" });
    expect(await action([{ kind: "collection", type: "update", id: inner, set: { parent: work } }])).toEqual({ type: "moveCollection", count: 1, name: "Inner", parent: "Projects" });
    expect(await action([{ kind: "collection", type: "update", id: inner, set: { parent: null } }])).toEqual({ type: "moveCollection", count: 1, name: "Inner", parent: null });
    await replica.apply([{ kind: "collection", type: "update", id: inner, set: { parent: work } }, ...bulkChanges(bookmarks(), { type: "addToCollection", collection: work })]);
    const deleted = must(deleteCollectionChanges(work, (await replica.collections()) as Collection[], bookmarks() as Bookmark[]));
    expect(await action(deleted)).toEqual({ type: "deleteCollection", count: 5, name: "Projects" });
  });

  test("names rule actions with the rule's name as it reads now", async () => {
    const [rule, other] = [replica.newId(), replica.newId()];
    expect(await action([{ kind: "rule", type: "create", id: rule, set: { name: "Tag by site", code: "", enabled: true } }])).toEqual({ type: "createRule", count: 1, name: "Tag by site" });
    expect(await action([{ kind: "rule", type: "update", id: rule, set: { name: "Sites", code: "export default () => {}" } }])).toEqual({ type: "editRule", count: 1, name: "Sites" });
    expect(await action([{ kind: "rule", type: "update", id: rule, add: { permissions: ["network"] } }])).toEqual({ type: "editRule", count: 1, name: "Sites" });
    expect(await action([{ kind: "rule", type: "delete", id: rule }])).toEqual({ type: "deleteRule", count: 1, name: "Sites" });
    expect(await action([{ kind: "rule", type: "restore", id: rule }])).toEqual({ type: "restoreRule", count: 1, name: "Sites" });
    expect(
      await action([
        { kind: "rule", type: "create", id: other, set: { name: "Other" } },
        { kind: "rule", type: "update", id: rule, set: { name: "Both" } },
      ]),
    ).toEqual({ type: "change", count: 2, kind: "rule" });
  });

  test("a rename merged from another device has no old name", async () => {
    const other = new Replica(deviceB, 2);
    other.time = replica.time;
    await other.merge(synced(replica.log));
    const group = other.newId();
    await other.apply([{ kind: "collection", type: "update", id: work, set: { name: "Elsewhere" } }], { type: "user" }, group);
    await replica.merge(synced(other.log));
    const info = await groupInfo(group, replica.group(group), lookup);
    expect(info).toMatchObject({ undoable: false, action: { type: "renameCollection", from: null, to: "Elsewhere" } });
  });

  test("a group that mixes actions is a change of its records", async () => {
    expect(
      await action([
        { kind: "bookmark", type: "update", id: must(ids[1]), set: { title: "T" }, add: { tags: ["x"] } },
        { kind: "bookmark", type: "update", id: must(ids[2]), set: { archived: true } },
      ]),
    ).toEqual({ type: "change", count: 2, kind: "bookmark" });
    expect(await action([{ kind: "bookmark", type: "update", id: must(ids[1]), set: { title: "T2" }, add: { tags: ["y"] } }])).toEqual({ type: "change", count: 1, kind: "bookmark", title: "T2" });
  });

  test("records the actor, the stamps, the entry count, and whether every entry has an inverse", async () => {
    const rule = { type: "rule", rule: replica.newId() } as const;
    const info = await summary(bulkChanges(bookmarks(), { type: "addTag", tag: "ruled" }), rule);
    const entries = replica.group(info.id);
    expect(info).toMatchObject({ actor: rule, entries: 3, first: must(entries[0]).stamp, last: must(entries[2]).stamp, undoes: null, root: info.id, depth: 0, undoable: true });
  });

  test("an undo takes its root and action from the group it undid, one level deeper", async () => {
    const tagged = await summary(bulkChanges(bookmarks(), { type: "addTag", tag: "later" }));
    const undo = await replica.undo(tagged.id);
    const undoInfo = await groupInfo(undo.group, replica.group(undo.group), lookup, target(tagged));
    expect(undoInfo).toMatchObject({ undoes: tagged.id, root: tagged.id, depth: 1, action: tagged.action });
    const redo = await replica.undo(undo.group);
    expect(await groupInfo(redo.group, replica.group(redo.group), lookup, target(undoInfo))).toMatchObject({ undoes: undo.group, root: tagged.id, depth: 2, action: tagged.action });
    expect(await groupInfo(undo.group, replica.group(undo.group), lookup)).toEqual({ ...undoInfo, root: undo.group, depth: 0, action: { type: "untag", count: 3, tag: "later" } });
  });
});

describe("linkHolds", () => {
  async function claim(claimed: GroupInfo, entries: (stamp: () => string) => Omit<SyncedEntry, "v" | "stamp" | "group" | "actor" | "undoes">[]) {
    const group = replica.newId();
    let tick = 0;
    const base = replica.time + 5000;
    const stamp = () => `${(base + tick++).toString(16).padStart(12, "0")}-0000-${deviceB}`;
    const made = entries(stamp).map((entry): SyncedEntry => ({ v: 1, stamp: stamp() as SyncedEntry["stamp"], group, actor: { type: "user" }, undoes: claimed.id, ...entry }));
    replica.time = base + 10_000;
    await replica.merge(made);
    return groupInfo(group, replica.group(group), lookup, target(claimed));
  }

  test("an entry that names a group in undoes but reverts none of its parts doesn't link to it", async () => {
    const tagged = await summary([{ kind: "bookmark", type: "update", id: must(ids[1]), add: { tags: ["later"] } }]);
    for (const restores of [undefined, [["tags", "elsewhere", null]]] as const) {
      const info = await claim(tagged, () => [{ op: { kind: "bookmark", type: "update", id: must(ids[2]), set: {}, add: { tags: ["elsewhere"] }, remove: {} }, ...(restores && { restores: restores as never }) }]);
      expect(info).toMatchObject({ undoes: tagged.id, root: info.id, depth: 0, action: { type: "tag", tag: "elsewhere" } });
    }
  });

  test("an entry on the group's part links only when it restores a stamp older than the group's entry on that part", async () => {
    const tagged = await summary([{ kind: "bookmark", type: "update", id: must(ids[1]), add: { tags: ["later"] } }]);
    const taggedAt = must(replica.group(tagged.id)[0]).stamp;
    const off = (restored: string | null) => () => [{ op: { kind: "bookmark", type: "update", id: must(ids[1]), set: {}, add: {}, remove: { tags: ["later"] } } as never, restores: [["tags", "later", restored]] as never }];
    expect(await claim(tagged, off(taggedAt))).toMatchObject({ depth: 0 });
    expect(await claim(tagged, off(null))).toMatchObject({ root: tagged.id, depth: 1, action: tagged.action });
  });

  test("a group isn't an undo of a group with an entry as new as its own oldest", async () => {
    const tagged = await summary(bulkChanges(bookmarks(), { type: "addTag", tag: "later" }));
    const undo = await replica.undo(tagged.id);
    const entries = replica.group(undo.group);
    expect(linkHolds(must(entries[0]).stamp, entries, replica.group(tagged.id))).toBe(true);
    expect(linkHolds(must(replica.group(tagged.id)[1]).stamp, entries, replica.group(tagged.id))).toBe(false);
  });
});
