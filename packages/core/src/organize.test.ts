import { describe, expect, test } from "vitest";
import { inverseGroup } from "./apply.ts";
import { collectionParents } from "./collections.ts";
import type { Id } from "./id.ts";
import type { Op } from "./ops.ts";
import { appendedNote, bulkChanges, collectionNameTaken, deleteCollectionChanges, removeTagChanges, renameTagChanges } from "./organize.ts";
import type { Collection } from "./records.ts";
import { deviceA, deviceB, must, Replica, synced } from "./test-helpers.ts";

interface Saved {
  tags?: string[];
  collections?: Id[];
  archived?: boolean;
}

async function library(saved: Saved[], collections: { name: string; parent?: number }[] = []) {
  const replica = new Replica(deviceA);
  const collectionIds: Id[] = [];
  for (const { name, parent } of collections) {
    const id = replica.newId();
    collectionIds.push(id);
    await replica.apply([{ kind: "collection", type: "create", id, set: { name, parent: parent === undefined ? null : must(collectionIds[parent]) } }]);
  }
  const ids: Id[] = [];
  for (const [i, item] of saved.entries()) {
    const id = replica.newId();
    ids.push(id);
    await replica.apply([
      {
        kind: "bookmark",
        type: "create",
        id,
        createdAt: i,
        set: { address: `https://example.com/${i}`, archived: item.archived ?? false },
        add: { tags: item.tags ?? [], collections: item.collections ?? [] },
      },
    ]);
  }
  return { replica, ids, collectionIds };
}

async function mergeNews(replica: Replica, id: Id): Promise<void> {
  const sender = new Replica(deviceB, 2);
  sender.time = replica.time;
  await sender.merge(synced(replica.log));
  sender.time += 10;
  const [entry] = synced((await sender.plan([{ kind: "bookmark", type: "update", id, add: { tags: ["x"] } }])).entries);
  await replica.merge([{ ...must(entry), op: { ...must(entry).op, add: { tags: ["News"] } } as Op }]);
  replica.time += 20;
  expect(replica.bookmark(id).tags).toEqual(["News", "news"]);
}

const allCollections = (replica: Replica) => [...replica.records.values()].filter((record): record is Collection => "name" in record);

describe("bulkChanges", () => {
  test("applies each action to the bookmarks it changes, in one group that undo reverses", async () => {
    const { replica, ids } = await library([{ tags: ["news"] }, { tags: [] }, { tags: ["news", "old"] }]);
    const bookmarks = ids.map((id) => replica.bookmark(id));
    const added = bulkChanges(bookmarks, { type: "addTag", tag: "  News  " });
    expect(added).toEqual([{ kind: "bookmark", type: "update", id: ids[1], add: { tags: ["news"] } }]);

    const group = replica.newId();
    await replica.apply(bulkChanges(bookmarks, { type: "addTag", tag: "Later" }), { type: "user" }, group);
    expect(ids.map((id) => replica.bookmark(id).tags)).toEqual([["later", "news"], ["later"], ["later", "news", "old"]]);

    const undo = must(inverseGroup(replica.log.filter((entry) => entry.group === group)));
    await replica.apply(undo);
    expect(ids.map((id) => replica.bookmark(id).tags)).toEqual([["news"], [], ["news", "old"]]);
  });

  test("skips bookmarks that aren't live, repeated ones, and ones the action leaves as they are", async () => {
    const { replica, ids } = await library([{ archived: true }, { archived: false }, { archived: false }]);
    await replica.apply([{ kind: "bookmark", type: "delete", id: must(ids[2]) }]);
    const bookmarks = [...ids.map((id) => replica.bookmark(id)), replica.bookmark(must(ids[1])), undefined];
    expect(bulkChanges(bookmarks, { type: "archive" })).toEqual([{ kind: "bookmark", type: "update", id: ids[1], set: { archived: true } }]);
    expect(bulkChanges(bookmarks, { type: "unarchive" })).toEqual([{ kind: "bookmark", type: "update", id: ids[0], set: { archived: false } }]);
    expect(bulkChanges(bookmarks, { type: "remove" })).toEqual([
      { kind: "bookmark", type: "delete", id: ids[0] },
      { kind: "bookmark", type: "delete", id: ids[1] },
    ]);
  });

  test("adds to and removes from a collection only where membership changes", async () => {
    const { replica, ids, collectionIds } = await library([{}, {}], [{ name: "Reading" }]);
    const reading = must(collectionIds[0]);
    await replica.apply(bulkChanges([replica.bookmark(must(ids[0]))], { type: "addToCollection", collection: reading }));
    const bookmarks = ids.map((id) => replica.bookmark(id));
    expect(bulkChanges(bookmarks, { type: "addToCollection", collection: reading })).toEqual([
      { kind: "bookmark", type: "update", id: ids[1], add: { collections: [reading] } },
    ]);
    expect(bulkChanges(bookmarks, { type: "removeFromCollection", collection: reading })).toEqual([
      { kind: "bookmark", type: "update", id: ids[0], remove: { collections: [reading] } },
    ]);
  });

  test("removes a tag given in another case, as a local remove does", async () => {
    const { replica, ids } = await library([{ tags: ["news", "kept"] }, { tags: ["other"] }]);
    const changes = bulkChanges(
      ids.map((id) => replica.bookmark(id)),
      { type: "removeTag", tag: "NEWS" },
    );
    await replica.apply(changes);
    expect(ids.map((id) => replica.bookmark(id).tags)).toEqual([["kept"], ["other"]]);
  });

  test("removes a merged tag and leaves its lowercase twin", async () => {
    const { replica, ids } = await library([{ tags: ["news"] }]);
    const id = must(ids[0]);
    await mergeNews(replica, id);
    await replica.apply(bulkChanges([replica.bookmark(id)], { type: "removeTag", tag: "News" }));
    expect(replica.bookmark(id).tags).toEqual(["news"]);
  });

  test("adds a note after each bookmark's note, keeping what every note holds, in one group that undo reverses", async () => {
    const { replica, ids } = await library([{}, {}, {}]);
    await replica.apply([
      { kind: "bookmark", type: "update", id: must(ids[1]), set: { notes: "Mine.\n" } },
      { kind: "bookmark", type: "update", id: must(ids[2]), set: { notes: "Read later" } },
    ]);
    const bookmarks = ids.map((id) => replica.bookmark(id));
    const group = replica.newId();
    await replica.apply(bulkChanges(bookmarks, { type: "addNote", text: "  For the talk  " }), { type: "user" }, group);
    expect(ids.map((id) => replica.bookmark(id).notes)).toEqual(["  For the talk", "Mine.\n\n  For the talk", "Read later\n\n  For the talk"]);

    const undo = must(inverseGroup(replica.log.filter((entry) => entry.group === group)));
    await replica.apply(undo);
    expect(ids.map((id) => replica.bookmark(id).notes)).toEqual(["", "Mine.\n", "Read later"]);
    expect(bulkChanges(bookmarks, { type: "addNote", text: " \n " })).toEqual([]);
  });

  test("appendedNote leaves a note as it is for blank text", () => {
    expect(appendedNote("Kept", "   ")).toBe("Kept");
    expect(appendedNote("", "New")).toBe("New");
    expect(appendedNote("Kept  \n", "New")).toBe("Kept\n\nNew");
    expect(appendedNote("  \n", "New")).toBe("New");
  });

  test("appendedNote keeps the added text's indentation and lines, and drops only the whitespace at its end", () => {
    expect(appendedNote("Kept", "  - one\n\n    two  \n  \n\n")).toBe("Kept\n\n  - one\n\n    two");
    expect(appendedNote("", "  indented\r\n  second\r\n")).toBe("  indented\r\n  second");
    expect(appendedNote("  Indented note\n  line two\n\n", "New")).toBe("  Indented note\n  line two\n\nNew");
  });

  test("rejects an invalid tag before changing anything", async () => {
    const { replica, ids } = await library([{}]);
    expect(() => bulkChanges([replica.bookmark(must(ids[0]))], { type: "addTag", tag: "   " })).toThrow();
  });
});

describe("renameTagChanges", () => {
  test("renames the tag on every live bookmark with it, archived ones included, and merges into a tag a bookmark already has", async () => {
    const { replica, ids } = await library([{ tags: ["js", "web"] }, { tags: ["js", "javascript"], archived: true }, { tags: ["web"] }, { tags: ["js"] }]);
    await replica.apply([{ kind: "bookmark", type: "delete", id: must(ids[3]) }]);
    const bookmarks = ids.map((id) => replica.bookmark(id));
    await replica.apply(renameTagChanges(bookmarks, "js", "JavaScript"));
    expect(ids.map((id) => replica.bookmark(id).tags)).toEqual([["javascript", "web"], ["javascript"], ["web"], ["js"]]);
  });

  test("changes a merged tag's case, and does nothing when the name is the tag itself", async () => {
    const { replica, ids } = await library([{}]);
    const id = must(ids[0]);
    replica.records.set(`bookmark:${id}`, { ...replica.bookmark(id), tags: ["Mixed"] });
    const bookmarks = [replica.bookmark(id)];
    expect(renameTagChanges(bookmarks, "Mixed", "mixed")).toHaveLength(2);
    await replica.apply(renameTagChanges(bookmarks, "Mixed", "mixed"));
    expect(replica.bookmark(id).tags).toEqual(["mixed"]);
    expect(renameTagChanges([replica.bookmark(id)], "mixed", "MIXED")).toEqual([]);
  });

  test("renames one of a merged tag and its lowercase twin and leaves the other", async () => {
    const { replica, ids } = await library([{ tags: ["news"] }, { tags: ["news"] }]);
    const [first, second] = ids as [Id, Id];
    await mergeNews(replica, first);
    await mergeNews(replica, second);
    await replica.apply(renameTagChanges([replica.bookmark(first)], "News", "world"));
    expect(replica.bookmark(first).tags).toEqual(["news", "world"]);
    await replica.apply(renameTagChanges([replica.bookmark(second)], "news", "world"));
    expect(replica.bookmark(second).tags).toEqual(["News", "world"]);
  });

  test("rejects an invalid new name", async () => {
    const { replica, ids } = await library([{ tags: ["a"] }]);
    expect(() => renameTagChanges([replica.bookmark(must(ids[0]))], "a", "")).toThrow();
  });
});

describe("removeTagChanges", () => {
  test("removes the tag from every live bookmark with it and leaves the rest", async () => {
    const { replica, ids } = await library([{ tags: ["a", "b"] }, { tags: ["a"], archived: true }, { tags: ["b"] }]);
    await replica.apply(
      removeTagChanges(
        ids.map((id) => replica.bookmark(id)),
        "a",
      ),
    );
    expect(ids.map((id) => replica.bookmark(id).tags)).toEqual([["b"], [], ["b"]]);
  });

  test("removes a merged tag and leaves its lowercase twin", async () => {
    const { replica, ids } = await library([{ tags: ["news"] }]);
    const id = must(ids[0]);
    await mergeNews(replica, id);
    await replica.apply(removeTagChanges([replica.bookmark(id)], "News"));
    expect(replica.bookmark(id).tags).toEqual(["news"]);
  });
});

describe("deleteCollectionChanges", () => {
  test("keeps the bookmarks, takes them out of the collection, moves its children up, and undo restores all of it", async () => {
    const { replica, collectionIds } = await library([], [{ name: "Work" }, { name: "Projects", parent: 0 }, { name: "bkmrk", parent: 1 }, { name: "Research", parent: 1 }]);
    const [work, projects, bkmrk, research] = collectionIds as [Id, Id, Id, Id];
    const bookmark = replica.newId();
    const other = replica.newId();
    await replica.apply([
      { kind: "bookmark", type: "create", id: bookmark, createdAt: 1, set: { address: "https://example.com/a" }, add: { collections: [projects, work] } },
      { kind: "bookmark", type: "create", id: other, createdAt: 2, set: { address: "https://example.com/b" }, add: { collections: [bkmrk] } },
    ]);
    const changes = must(deleteCollectionChanges(projects, allCollections(replica), [replica.bookmark(bookmark)]));
    const group = replica.newId();
    await replica.apply(changes, { type: "user" }, group);

    const parents = collectionParents(allCollections(replica));
    expect(parents.has(projects)).toBe(false);
    expect(parents.get(bkmrk)).toBe(work);
    expect(parents.get(research)).toBe(work);
    expect(replica.bookmark(bookmark)).toMatchObject({ deleted: false, collections: [work] });
    expect(replica.bookmark(other)).toMatchObject({ deleted: false, collections: [bkmrk] });

    await replica.apply(must(inverseGroup(replica.log.filter((entry) => entry.group === group))));
    const restored = collectionParents(allCollections(replica));
    expect(restored.get(projects)).toBe(work);
    expect(restored.get(bkmrk)).toBe(projects);
    expect(restored.get(research)).toBe(projects);
    expect([...replica.bookmark(bookmark).collections].sort()).toEqual([projects, work].sort());
  });

  test("renames a moved collection whose name its new parent has, and undo restores the name", async () => {
    const { replica, collectionIds } = await library(
      [],
      [{ name: "Work" }, { name: "notes", parent: 0 }, { name: "Notes (Projects)", parent: 0 }, { name: "Projects", parent: 0 }, { name: "Notes", parent: 3 }, { name: "Other", parent: 3 }],
    );
    const [work, , , projects, notes] = collectionIds as [Id, Id, Id, Id, Id];
    const group = replica.newId();
    await replica.apply(must(deleteCollectionChanges(projects, allCollections(replica), [])), { type: "user" }, group);
    const under = (parent: Id) =>
      allCollections(replica)
        .filter((collection) => !collection.deleted && collection.parent === parent)
        .map((collection) => collection.name)
        .sort();
    expect(under(work)).toEqual(["Notes (Projects 2)", "Notes (Projects)", "Other", "notes"]);

    await replica.apply(must(inverseGroup(replica.log.filter((entry) => entry.group === group))));
    expect(allCollections(replica).find((collection) => collection.id === notes)).toMatchObject({ name: "Notes", parent: projects });
  });

  test("moves the children of a top-level collection to the top level, and returns undefined for a collection that isn't live", async () => {
    const { replica, collectionIds } = await library([], [{ name: "Top" }, { name: "Child", parent: 0 }]);
    const [top, child] = collectionIds as [Id, Id];
    await replica.apply(must(deleteCollectionChanges(top, allCollections(replica), [])));
    expect(collectionParents(allCollections(replica)).get(child)).toBe(null);
    expect(deleteCollectionChanges(top, allCollections(replica), [])).toBeUndefined();
  });
});

describe("collectionNameTaken", () => {
  test("compares names under the same parent without case, and ignores the collection being renamed and deleted ones", async () => {
    const { replica, collectionIds } = await library([], [{ name: "Recipes" }, { name: "Work" }, { name: "Recipes", parent: 1 }, { name: "Old" }]);
    const [recipes, work, , old] = collectionIds as [Id, Id, Id, Id];
    await replica.apply([{ kind: "collection", type: "delete", id: old }]);
    const collections = allCollections(replica);
    expect(collectionNameTaken(collections, null, "  recipes ")).toBe(true);
    expect(collectionNameTaken(collections, null, "Recipes", recipes)).toBe(false);
    expect(collectionNameTaken(collections, work, "RECIPES")).toBe(true);
    expect(collectionNameTaken(collections, work, "Work")).toBe(false);
    expect(collectionNameTaken(collections, null, "Old")).toBe(false);
  });
});
