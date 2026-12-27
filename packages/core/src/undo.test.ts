import { beforeEach, describe, expect, test } from "vitest";
import { OpError } from "./errors.ts";
import type { Id } from "./id.ts";
import type { Actor, Change, SyncedEntry } from "./ops.ts";
import { bulkChanges, deleteCollectionChanges, renameTagChanges } from "./organize.ts";
import type { Bookmark, Collection } from "./records.ts";
import { deviceA, deviceB, deviceC, must, preparedGrowth, Replica, seededRandom, shuffled, synced } from "./test-helpers.ts";
import { createClock, type Stamp } from "./stamp.ts";
import { planUndo, undoGroup, type EntryOutcome } from "./undo.ts";

let replica: Replica;
let work: Id;
let cooking: Id;
let ids: Id[];

beforeEach(async () => {
  replica = new Replica(deviceA);
  work = replica.newId();
  cooking = replica.newId();
  ids = Array.from({ length: 5 }, () => replica.newId());
  await replica.apply([
    { kind: "collection", type: "create", id: work, set: { name: "Work" } },
    { kind: "collection", type: "create", id: cooking, set: { name: "Cooking" } },
    ...ids.map(
      (id, i): Change => ({
        kind: "bookmark",
        type: "create",
        id,
        set: { address: `https://example.com/${i}`, title: `Page ${i}`, notes: `note ${i}` },
        add: { tags: ["news"], collections: [work] },
      }),
    ),
  ]);
  tick();
});

function tick() {
  replica.time += 1000;
}

async function act(changes: readonly Change[], actor: Actor = { type: "user" }, on = replica): Promise<Id> {
  const group = on.newId();
  await on.apply(changes, actor, group);
  on.time += 1000;
  return group;
}

function values(id: Id, on = replica) {
  const { title, notes, address, archived, starred, tags, collections, deleted } = on.bookmark(id);
  return { title, notes, address, archived, starred, tags, collections, deleted };
}

function tally(outcomes: readonly EntryOutcome[]) {
  const reasons: Record<string, number> = {};
  for (const outcome of outcomes) if (!outcome.undone) reasons[outcome.reason as string] = (reasons[outcome.reason as string] ?? 0) + 1;
  return { undone: outcomes.filter((outcome) => outcome.undone).length, reasons };
}

const at = (i: number) => must(ids[i]);

describe("undoGroup", () => {
  test("reverts what the group still owns, records the group it undid on every entry, and writes one group", async () => {
    const before = ids.map((id) => values(id));
    const edit = await act([
      { kind: "bookmark", type: "update", id: at(0), set: { title: "Renamed", archived: true, starred: true }, add: { tags: ["later"] }, remove: { tags: ["news"] } },
      { kind: "bookmark", type: "delete", id: at(1) },
      { kind: "bookmark", type: "update", id: at(2), remove: { collections: [work] } },
    ]);
    const { applied, outcomes, group } = await replica.undo(edit);
    expect(ids.map((id) => values(id))).toEqual(before);
    expect(tally(outcomes)).toEqual({ undone: 3, reasons: {} });
    expect(applied.entries.length).toBeGreaterThan(0);
    expect(applied.entries.every((entry) => entry.group === group && entry.undoes === edit)).toBe(true);
  });

  test("after a later edit to the same field, leaves that field and reports the entry as changed since", async () => {
    const edit = await act([{ kind: "bookmark", type: "update", id: at(0), set: { title: "Mine" } }]);
    await act([{ kind: "bookmark", type: "update", id: at(0), set: { title: "Later" } }]);
    const { applied, outcomes } = await replica.undo(edit);
    expect(replica.bookmark(at(0)).title).toBe("Later");
    expect(tally(outcomes)).toEqual({ undone: 0, reasons: { changed: 1 } });
    expect(applied.entries).toEqual([]);
  });

  test("after a later edit to a different field, reverts its own field and keeps the other edit", async () => {
    const edit = await act([{ kind: "bookmark", type: "update", id: at(0), set: { title: "Mine" } }]);
    await act([{ kind: "bookmark", type: "update", id: at(0), set: { notes: "Later" } }]);
    const { outcomes } = await replica.undo(edit);
    expect(values(at(0))).toMatchObject({ title: "Page 0", notes: "Later" });
    expect(tally(outcomes)).toEqual({ undone: 1, reasons: {} });
  });

  test("an entry with one field changed since and one not reverts the one and counts as skipped", async () => {
    const edit = await act([{ kind: "bookmark", type: "update", id: at(0), set: { title: "Mine", notes: "Mine too" } }]);
    await act([{ kind: "bookmark", type: "update", id: at(0), set: { notes: "Later" } }]);
    const { outcomes } = await replica.undo(edit);
    expect(values(at(0))).toMatchObject({ title: "Page 0", notes: "Later" });
    expect(tally(outcomes)).toEqual({ undone: 0, reasons: { changed: 1 } });
  });

  test("a tag added by the group comes off only where no later change added or removed it", async () => {
    const tagged = await act(bulkChanges(ids.map((id) => replica.bookmark(id)), { type: "addTag", tag: "longread" }));
    await act([{ kind: "bookmark", type: "update", id: at(1), remove: { tags: ["longread"] } }]);
    await act([{ kind: "bookmark", type: "update", id: at(1), add: { tags: ["longread"] } }]);
    await act([{ kind: "bookmark", type: "update", id: at(2), remove: { tags: ["longread"] } }]);
    const { outcomes } = await replica.undo(tagged);
    expect(ids.map((id) => replica.bookmark(id).tags)).toEqual([["news"], ["longread", "news"], ["news"], ["news"], ["news"]]);
    expect(tally(outcomes)).toEqual({ undone: 3, reasons: { changed: 2 } });
  });

  test("a tag removed by the group comes back only where its member stamp is still the group's", async () => {
    const untagged = await act(bulkChanges(ids.map((id) => replica.bookmark(id)), { type: "removeTag", tag: "news" }));
    await act([{ kind: "bookmark", type: "update", id: at(4), add: { tags: ["news"] } }]);
    await act([{ kind: "bookmark", type: "update", id: at(4), remove: { tags: ["news"] } }]);
    const { outcomes } = await replica.undo(untagged);
    expect(ids.map((id) => replica.bookmark(id).tags)).toEqual([["news"], ["news"], ["news"], ["news"], []]);
    expect(tally(outcomes)).toEqual({ undone: 4, reasons: { changed: 1 } });
  });

  test("several entries of the group on one field go back to the value before the group", async () => {
    const twice = await act([
      { kind: "bookmark", type: "update", id: at(0), set: { title: "One" }, add: { tags: ["a"] } },
      { kind: "bookmark", type: "update", id: at(0), set: { title: "Two" }, remove: { tags: ["a"] } },
      { kind: "bookmark", type: "update", id: at(0), add: { tags: ["a"] } },
    ]);
    const { outcomes } = await replica.undo(twice);
    expect(values(at(0))).toMatchObject({ title: "Page 0", tags: ["news"] });
    expect(tally(outcomes)).toEqual({ undone: 3, reasons: {} });
  });

  test("a removal comes back only while the record is still deleted by that removal", async () => {
    const removed = await act(bulkChanges(ids.map((id) => replica.bookmark(id)), { type: "remove" }));
    await act([{ kind: "bookmark", type: "restore", id: at(0) }]);
    await act([{ kind: "bookmark", type: "update", id: at(0), set: { title: "Back by hand" } }]);
    const { outcomes } = await replica.undo(removed);
    expect(ids.map((id) => replica.bookmark(id).deleted)).toEqual([false, false, false, false, false]);
    expect(replica.bookmark(at(0)).title).toBe("Back by hand");
    expect(tally(outcomes)).toEqual({ undone: 4, reasons: { changed: 1 } });
  });

  test("a removal whose address another live bookmark has since doesn't come back", async () => {
    const removed = await act([{ kind: "bookmark", type: "delete", id: at(0) }, { kind: "bookmark", type: "delete", id: at(1) }]);
    const resaved = replica.newId();
    await act([{ kind: "bookmark", type: "create", id: resaved, set: { address: "https://example.com/0", title: "Saved again" } }]);
    const { outcomes } = await replica.undo(removed);
    expect(replica.bookmark(at(0)).deleted).toBe(true);
    expect(replica.bookmark(at(1)).deleted).toBe(false);
    expect(tally(outcomes)).toEqual({ undone: 1, reasons: { address: 1 } });
  });

  test("of two removed bookmarks at one address, only one comes back", async () => {
    const twin = replica.newId();
    await act([{ kind: "bookmark", type: "delete", id: at(0) }]);
    await act([{ kind: "bookmark", type: "create", id: twin, set: { address: "https://example.com/0", title: "Twin" } }]);
    const removed = await act([{ kind: "bookmark", type: "delete", id: twin }]);
    await act([{ kind: "bookmark", type: "restore", id: at(0) }]);
    const both = await act([
      { kind: "bookmark", type: "delete", id: at(0) },
      { kind: "bookmark", type: "update", id: at(2), set: { notes: "x" } },
    ]);
    expect(tally((await replica.undo(removed)).outcomes)).toEqual({ undone: 1, reasons: {} });
    const { outcomes } = await replica.undo(both);
    expect([replica.bookmark(at(0)).deleted, replica.bookmark(twin).deleted]).toEqual([true, false]);
    expect(tally(outcomes)).toEqual({ undone: 1, reasons: { address: 1 } });
  });

  test("an address edit doesn't revert to an address another live bookmark has since", async () => {
    const moved = await act([{ kind: "bookmark", type: "update", id: at(0), set: { address: "https://example.com/moved" } }]);
    await act([{ kind: "bookmark", type: "create", id: replica.newId(), set: { address: "https://example.com/0" } }]);
    const { outcomes } = await replica.undo(moved);
    expect(replica.bookmark(at(0)).address).toBe("https://example.com/moved");
    expect(tally(outcomes)).toEqual({ undone: 0, reasons: { address: 1 } });
  });

  test("taking bookmarks out of a collection deleted since puts back the rest of the group and skips the memberships", async () => {
    const changed = await act([
      { kind: "bookmark", type: "update", id: at(0), remove: { collections: [work] } },
      { kind: "bookmark", type: "update", id: at(1), remove: { collections: [work] }, add: { tags: ["moved"] } },
      { kind: "bookmark", type: "update", id: at(2), set: { title: "Edited" } },
    ]);
    await act([{ kind: "collection", type: "delete", id: work }]);
    const { applied, outcomes, group } = await replica.undo(changed);
    expect(values(at(0)).collections).toEqual([]);
    expect(values(at(1))).toMatchObject({ collections: [], tags: ["news"] });
    expect(values(at(2)).title).toBe("Page 2");
    expect(tally(outcomes)).toEqual({ undone: 1, reasons: { collection: 2 } });
    expect(new Set(applied.entries.map((entry) => entry.group))).toEqual(new Set([group]));
  });

  test("undoing a collection's deletion restores it, moves the collections back inside it with their names, and puts its bookmarks back", async () => {
    const notes = replica.newId();
    const other = replica.newId();
    await act([
      { kind: "collection", type: "create", id: notes, set: { name: "Notes", parent: work } },
      { kind: "collection", type: "create", id: other, set: { name: "Notes" } },
      { kind: "bookmark", type: "update", id: at(3), add: { collections: [notes] } },
    ]);
    const deleted = await act(
      must(deleteCollectionChanges(work, (await replica.collections()) as Collection[], ids.map((id) => replica.bookmark(id)) as Bookmark[])),
    );
    expect((await replica.get("collection", notes))?.name).toBe("Notes (Work)");
    const { outcomes } = await replica.undo(deleted);
    expect(await replica.get("collection", work)).toMatchObject({ deleted: false, name: "Work" });
    expect(await replica.get("collection", notes)).toMatchObject({ parent: work, name: "Notes" });
    expect(ids.map((id) => replica.bookmark(id).collections)).toEqual([[work], [work], [work], [notes, work].sort(), [work]]);
    expect(tally(outcomes).reasons).toEqual({});
  });

  test("a collection rename doesn't revert to a name another collection beside it has since", async () => {
    const renamed = await act([{ kind: "collection", type: "update", id: work, set: { name: "Projects" } }]);
    await act([{ kind: "collection", type: "create", id: replica.newId(), set: { name: "work" } }]);
    const { outcomes } = await replica.undo(renamed);
    expect((await replica.get("collection", work))?.name).toBe("Projects");
    expect(tally(outcomes)).toEqual({ undone: 0, reasons: { name: 1 } });
  });

  test("a collection move doesn't revert into a collection deleted since", async () => {
    const top = replica.newId();
    await act([{ kind: "collection", type: "create", id: top, set: { name: "Top" } }]);
    await act([{ kind: "collection", type: "update", id: cooking, set: { parent: top } }]);
    const moved = await act([{ kind: "collection", type: "update", id: cooking, set: { parent: null } }]);
    await act([{ kind: "collection", type: "delete", id: top }]);
    const { outcomes } = await replica.undo(moved);
    expect((await replica.get("collection", cooking))?.parent).toBe(null);
    expect(tally(outcomes)).toEqual({ undone: 0, reasons: { collection: 1 } });
  });

  test("undoing a save deletes the bookmark even after later edits", async () => {
    const id = replica.newId();
    const saved = await act([{ kind: "bookmark", type: "create", id, set: { address: "https://example.com/new", title: "New" } }]);
    await act([{ kind: "bookmark", type: "update", id, set: { title: "Edited" }, add: { tags: ["x"] } }]);
    const { outcomes } = await replica.undo(saved);
    expect(replica.bookmark(id)).toMatchObject({ deleted: true, title: "Edited" });
    expect(tally(outcomes)).toEqual({ undone: 1, reasons: {} });
  });

  test("an undo of an undo redoes the group, under the same ownership rule", async () => {
    const edit = await act([
      { kind: "bookmark", type: "update", id: at(0), set: { title: "Mine" } },
      { kind: "bookmark", type: "update", id: at(1), set: { title: "Mine too" } },
      { kind: "bookmark", type: "delete", id: at(2) },
    ]);
    const after = ids.map((id) => values(id));
    const undo = await replica.undo(edit);
    tick();
    await act([{ kind: "bookmark", type: "update", id: at(1), set: { title: "Changed between" } }]);
    const redo = await replica.undo(undo.group);
    expect(values(at(0))).toEqual(after[0]);
    expect(values(at(1)).title).toBe("Changed between");
    expect(values(at(2))).toEqual(after[2]);
    expect(tally(redo.outcomes)).toEqual({ undone: 2, reasons: { changed: 1 } });
    expect(redo.applied.entries.every((entry) => entry.undoes === undo.group)).toBe(true);
    tick();
    await replica.undo(redo.group);
    expect([values(at(0)).title, values(at(1)).title, values(at(2)).deleted]).toEqual(["Page 0", "Changed between", false]);
  });

  test("undoes everything a rule's run did", async () => {
    const rule = replica.newId();
    await act([{ kind: "rule", type: "create", id: rule, set: { name: "Tag by site" } }]);
    const before = ids.map((id) => values(id));
    const run = await act(
      [
        ...ids.map((id): Change => ({ kind: "bookmark", type: "update", id, add: { tags: ["site"] }, set: { archived: true } })),
        { kind: "bookmark", type: "update", id: at(0), add: { collections: [cooking] } },
      ],
      { type: "rule", rule },
    );
    const { outcomes } = await replica.undo(run);
    expect(ids.map((id) => values(id))).toEqual(before);
    expect(tally(outcomes)).toEqual({ undone: 6, reasons: {} });
  });

  test("an update merged from another device doesn't revert; the rest of its group does", async () => {
    const other = new Replica(deviceB, 2);
    other.time = replica.time;
    await other.merge(synced(replica.log));
    const group = await act(
      [
        { kind: "bookmark", type: "update", id: at(0), set: { title: "From B" } },
        { kind: "bookmark", type: "delete", id: at(1) },
      ],
      { type: "user" },
      other,
    );
    replica.time = other.time;
    await replica.merge(synced(other.log));
    const { outcomes } = await replica.undo(group);
    expect(values(at(0)).title).toBe("From B");
    expect(values(at(1)).deleted).toBe(false);
    expect(tally(outcomes)).toEqual({ undone: 1, reasons: { "no-inverse": 1 } });
  });

  test("page text stays; an entry that set only page text counts as skipped", async () => {
    const captured = replica.newId();
    await act([{ kind: "bookmark", type: "create", id: captured, set: { address: "https://example.com/text", text: "Old" } }]);
    const edit = await act([
      { kind: "bookmark", type: "update", id: captured, set: { text: "New", title: "Titled" } },
      { kind: "bookmark", type: "update", id: at(0), set: { text: "Only text" } },
    ]);
    const { outcomes } = await replica.undo(edit);
    expect(replica.bookmark(captured).title).toBe("");
    expect(await replica.text(captured)).toBe("New");
    expect(await replica.text(at(0))).toBe("Only text");
    expect(tally(outcomes)).toEqual({ undone: 1, reasons: { text: 1 } });
  });

  test("a bookmark deleted since keeps its fields, and the parts of other records still revert", async () => {
    const edit = await act([
      { kind: "bookmark", type: "update", id: at(0), set: { title: "Mine" } },
      { kind: "bookmark", type: "update", id: at(1), set: { title: "Mine" } },
    ]);
    await act([{ kind: "bookmark", type: "delete", id: at(0) }]);
    const { outcomes } = await replica.undo(edit);
    expect([values(at(0)).title, values(at(1)).title]).toEqual(["Mine", "Page 1"]);
    expect(tally(outcomes)).toEqual({ undone: 1, reasons: { removed: 1 } });
  });

  test("undoing a tag rename puts the old tag back on the bookmarks that still have the new one from it", async () => {
    const renamed = await act(renameTagChanges(ids.map((id) => replica.bookmark(id)), "news", "headlines"));
    await act([{ kind: "bookmark", type: "update", id: at(4), remove: { tags: ["headlines"] } }]);
    const { outcomes } = await replica.undo(renamed);
    expect(ids.map((id) => replica.bookmark(id).tags)).toEqual([["news"], ["news"], ["news"], ["news"], ["news"]]);
    expect(tally(outcomes)).toEqual({ undone: 4, reasons: { changed: 1 } });
  });

  test("plans nothing for a group whose every part changed since", async () => {
    const edit = await act([{ kind: "bookmark", type: "update", id: at(0), add: { tags: ["a"] } }]);
    await act([{ kind: "bookmark", type: "update", id: at(0), remove: { tags: ["a"] } }]);
    const plan = await planUndo(replica, replica.group(edit));
    expect(plan.changes).toEqual([]);
    expect([...plan.skipped]).toEqual([[must(replica.group(edit)[0]).stamp, "changed"]]);
  });

  test("undoing a removal reads no log entry, so no page text", async () => {
    const removed = await act(bulkChanges(ids.map((id) => replica.bookmark(id)), { type: "remove" }));
    const read: string[] = [];
    const counting = Object.assign(Object.create(replica) as Replica, {
      entries: (stamps: readonly Stamp[]) => {
        read.push(...stamps);
        return replica.entries(stamps);
      },
    });
    const undo = await undoGroup(counting, replica.group(removed), { clock: createClock(deviceA, () => replica.time, must(replica.log.at(-1)).stamp), now: () => replica.time, actor: { type: "user" }, group: replica.newId(), undoes: removed });
    replica.commit(undo.applied);
    expect(ids.every((id) => !values(id).deleted)).toBe(true);
    expect(read).toEqual([]);
  });

  test("undoes a group of 5,000 bookmarks in one batch, in time linear in the group's size", { timeout: 30_000 }, async () => {
    const tagged = async (count: number) => {
      const on = new Replica(deviceA);
      const many = Array.from({ length: count }, () => on.newId());
      await act(many.map((id, i): Change => ({ kind: "bookmark", type: "create", id, set: { address: `https://example.com/many/${i}` } })), { type: "user" }, on);
      const group = await act(bulkChanges(many.map((id) => on.bookmark(id)), { type: "addTag", tag: "bulk" }), { type: "user" }, on);
      return { on, many, undo: () => on.undo(group) };
    };
    const { on, many, undo } = await tagged(5000);
    const { applied, outcomes } = await undo();
    expect(applied.entries).toHaveLength(5000);
    expect(tally(outcomes).undone).toBe(5000);
    expect(many.every((id) => on.bookmark(id).tags.length === 0)).toBe(true);
    expect(await preparedGrowth(async () => (await tagged(1250)).undo, async () => (await tagged(5000)).undo, 3)).toBeLessThan(8);
  });

  test("an unexpected rejection still fails the whole undo", async () => {
    const edit = await act([{ kind: "bookmark", type: "update", id: at(0), set: { title: "Mine" } }]);
    const rule = { type: "rule", rule: replica.newId() } as const;
    const ruleCreate = replica.newId();
    await act([{ kind: "rule", type: "create", id: ruleCreate, set: { name: "r" } }]);
    const ruleEdit = await act([{ kind: "rule", type: "update", id: ruleCreate, set: { name: "renamed" } }]);
    // A rule can't change rules, so a rule undoing a rule edit is an invalid batch, not a skipped part.
    const error = await replica.undo(ruleEdit, rule).catch((thrown: unknown) => thrown);
    expect((error as OpError).code).toBe("invalid");
    expect(replica.group(edit)).toHaveLength(1);
  });
});

describe("walking back through history", () => {
  const title = (title: string): Change => ({ kind: "bookmark", type: "update", id: at(0), set: { title } });
  const tag = (type: "add" | "remove", tag: string, id = at(0)): Change => ({ kind: "bookmark", type: "update", id, [type]: { tags: [tag] } });

  async function undo(target: Id): Promise<Id> {
    const result = await replica.undo(target);
    tick();
    expect(tally(result.outcomes)).toEqual({ undone: result.outcomes.length, reasons: {} });
    return result.group;
  }

  test("after the newer of two title edits is undone, the older one undoes too, and redos walk forward again", async () => {
    await act([title("Alpha")]);
    const beta = await act([title("Beta")]);
    const gamma = await act([title("Gamma")]);
    const undoGamma = await undo(gamma);
    expect(values(at(0)).title).toBe("Beta");
    const undoBeta = await undo(beta);
    expect(values(at(0)).title).toBe("Alpha");
    await undo(undoBeta);
    expect(values(at(0)).title).toBe("Beta");
    await undo(undoGamma);
    expect(values(at(0)).title).toBe("Gamma");
  });

  test("a tag added and then removed comes back and then comes off by undoing the remove and then the add", async () => {
    const added = await act([tag("add", "x")]);
    const removed = await act([tag("remove", "x")]);
    const undoRemoved = await undo(removed);
    expect(values(at(0)).tags).toEqual(["news", "x"]);
    const undoAdded = await undo(added);
    expect(values(at(0)).tags).toEqual(["news"]);
    await undo(undoAdded);
    expect(values(at(0)).tags).toEqual(["news", "x"]);
    await undo(undoRemoved);
    expect(values(at(0)).tags).toEqual(["news"]);
  });

  test("three edits walk back to the original and forward again, undo after undo and redo after redo", async () => {
    const edits = [await act([title("One")]), await act([title("Two")]), await act([title("Three")])];
    const undos: Id[] = [];
    for (const edit of [...edits].reverse()) undos.push(await undo(edit));
    expect(values(at(0)).title).toBe("Page 0");
    const seen: string[] = [];
    for (const undone of [...undos].reverse()) {
      await undo(undone);
      seen.push(values(at(0)).title);
    }
    expect(seen).toEqual(["One", "Two", "Three"]);
    await undo(must(replica.log.at(-1)).group);
    expect(values(at(0)).title).toBe("Two");
  });

  test("edits of two fields interleaved walk back field by field", async () => {
    const title1 = await act([title("T1")]);
    const notes1 = await act([{ kind: "bookmark", type: "update", id: at(0), set: { notes: "N1" } }]);
    const title2 = await act([title("T2")]);
    const notes2 = await act([{ kind: "bookmark", type: "update", id: at(0), set: { notes: "N2" } }]);
    await undo(title2);
    await undo(title1);
    expect(values(at(0))).toMatchObject({ title: "Page 0", notes: "N2" });
    await undo(notes2);
    await undo(notes1);
    expect(values(at(0))).toMatchObject({ title: "Page 0", notes: "note 0" });
  });

  test("an edit made after an undo owns the field: older undos and the redo leave it until that edit is undone", async () => {
    const one = await act([title("One")]);
    const two = await act([title("Two")]);
    const undoTwo = await undo(two);
    const later = await act([title("Later")]);
    for (const blocked of [one, undoTwo]) {
      const { outcomes, applied } = await replica.undo(blocked);
      expect(tally(outcomes)).toEqual({ undone: 0, reasons: { changed: 1 } });
      expect(applied.entries).toEqual([]);
    }
    expect(values(at(0)).title).toBe("Later");
    await undo(later);
    expect(values(at(0)).title).toBe("One");
    await undo(one);
    expect(values(at(0)).title).toBe("Page 0");
  });

  test("a bulk tag walks back over a bulk untag, except where a later edit owns the tag", async () => {
    const tagged = await act(bulkChanges(ids.map((id) => replica.bookmark(id)), { type: "addTag", tag: "longread" }));
    const untagged = await act(bulkChanges(ids.map((id) => replica.bookmark(id)), { type: "removeTag", tag: "longread" }));
    await undo(untagged);
    expect(ids.every((id) => values(id).tags.includes("longread"))).toBe(true);
    await act([tag("remove", "longread", at(3))]);
    const { outcomes } = await replica.undo(tagged);
    expect(tally(outcomes)).toEqual({ undone: 4, reasons: { changed: 1 } });
    expect(ids.map((id) => values(id).tags)).toEqual([["news"], ["news"], ["news"], ["news"], ["news"]]);
  });

  test("a removal restored by hand comes back again when the restore is undone, then undoes", async () => {
    const removed = await act([{ kind: "bookmark", type: "delete", id: at(0) }]);
    const restored = await act([{ kind: "bookmark", type: "restore", id: at(0) }]);
    await undo(restored);
    expect(values(at(0)).deleted).toBe(true);
    await undo(removed);
    expect(values(at(0)).deleted).toBe(false);
  });

  test("an undo entry whose value isn't the value of the stamp it names passes no ownership", async () => {
    const one = await act([title("One")]);
    const two = await act([title("Two")]);
    const undoTwo = await replica.undo(two);
    const entry = must(undoTwo.applied.entries[0]);
    Object.assign(entry, { op: { ...entry.op, set: { title: "Forged" } } });
    const { outcomes } = await replica.undo(one);
    expect(tally(outcomes)).toEqual({ undone: 0, reasons: { changed: 1 } });
  });

  test("devices that merge the undo entries in any order agree on the records and on what undoes", async () => {
    const random = seededRandom(11);
    const one = await act([title("One"), tag("add", "x")]);
    const two = await act([title("Two"), tag("remove", "x")]);
    const removed = await act([{ kind: "bookmark", type: "delete", id: at(1) }]);
    await undo(two);
    await undo(one);
    const undoRemoved = await undo(removed);
    await undo(undoRemoved);
    const sent = synced(replica.log);
    for (const [device, seed] of [
      [deviceB, 5],
      [deviceC, 6],
    ] as const) {
      const other = new Replica(device, seed);
      other.time = replica.time;
      const order = shuffled(sent, random.int);
      for (let i = 0; i < order.length; i += 2) await other.merge(order.slice(i, i + 2));
      expect(other.snapshot()).toBe(replica.snapshot());
      const there = await planUndo(other, other.group(removed));
      const here = await planUndo(replica, replica.group(removed));
      expect(there.changes).toEqual(here.changes);
      expect(there.changes).toEqual([{ kind: "bookmark", type: "restore", id: at(1) }]);
    }
  });
});

describe("the sibling-name rule in undo and redo", () => {
  const collection = async (id: Id) => must(await replica.get("collection", id));
  const create = (id: Id, name: string, parent: Id | null = null): Change => ({ kind: "collection", type: "create", id, set: { name, parent } });
  const liveNamed = async (name: string) => (await replica.collections()).filter((item) => !item.deleted && item.name === name);

  test("a redo of an undone create doesn't bring the collection back beside one created with its name since", async () => {
    const inbox = replica.newId();
    const created = await act([create(inbox, "Inbox")]);
    const undo = await replica.undo(created);
    tick();
    await act([create(replica.newId(), "inbox")]);
    const redo = await replica.undo(undo.group);
    expect(tally(redo.outcomes)).toEqual({ undone: 0, reasons: { name: 1 } });
    expect((await collection(inbox)).deleted).toBe(true);
  });

  test("an undone collection delete doesn't bring it back beside one created with its name since", async () => {
    const deleted = await act(must(deleteCollectionChanges(cooking, await replica.collections(), [])));
    await act([create(replica.newId(), "COOKING")]);
    const { outcomes } = await replica.undo(deleted);
    expect(tally(outcomes)).toEqual({ undone: 0, reasons: { name: 1 } });
    expect((await collection(cooking)).deleted).toBe(true);
  });

  test("a move doesn't revert into a parent that has a collection with the name since, and nor does its redo", async () => {
    const [p, q, c] = [replica.newId(), replica.newId(), replica.newId()];
    await act([create(p, "P"), create(q, "Q"), create(c, "C", p)]);
    const moved = await act([{ kind: "collection", type: "update", id: c, set: { parent: q } }]);
    await act([create(replica.newId(), "c", p)]);
    expect(tally((await replica.undo(moved)).outcomes)).toEqual({ undone: 0, reasons: { name: 1 } });
    expect((await collection(c)).parent).toBe(q);

    const again = await act([{ kind: "collection", type: "update", id: c, set: { parent: null } }]);
    const undo = await replica.undo(again);
    tick();
    expect((await collection(c)).parent).toBe(q);
    await act([create(replica.newId(), "C")]);
    expect(tally((await replica.undo(undo.group)).outcomes)).toEqual({ undone: 0, reasons: { name: 1 } });
    expect((await collection(c)).parent).toBe(q);
  });

  test("a name revert is weighed where the collection is, after a move since that the undo leaves", async () => {
    const [p, q, c] = [replica.newId(), replica.newId(), replica.newId()];
    await act([create(p, "P"), create(q, "Q"), create(c, "C", p), create(replica.newId(), "C"), create(replica.newId(), "C", q)]);
    const deleted = await act(must(deleteCollectionChanges(p, await replica.collections(), [])));
    expect(await collection(c)).toMatchObject({ parent: null, name: "C (P)" });
    await act([{ kind: "collection", type: "update", id: c, set: { parent: q } }]);
    const { outcomes } = await replica.undo(deleted);
    expect((await collection(p)).deleted).toBe(false);
    expect(await collection(c)).toMatchObject({ parent: q, name: "C (P)" });
    expect(tally(outcomes)).toEqual({ undone: 1, reasons: { changed: 1 } });
    expect(await liveNamed("C")).toHaveLength(2);
  });

  test("a redo of a delete leaves the delete undone when a collection inside would end up beside one with its name", async () => {
    const [p, c] = [replica.newId(), replica.newId()];
    await act([create(p, "P"), create(c, "C", p), create(replica.newId(), "C")]);
    const deleted = await act(must(deleteCollectionChanges(p, await replica.collections(), [])));
    const undo = await replica.undo(deleted);
    tick();
    expect(await collection(c)).toMatchObject({ parent: p, name: "C" });
    await act([create(replica.newId(), "C (P)")]);
    const redo = await replica.undo(undo.group);
    // Moving C up would clash as "C (P)", and leaving it inside a deleted P would show it as "C" at the top, so all three parts stay.
    expect(tally(redo.outcomes)).toEqual({ undone: 0, reasons: { name: 3 } });
    expect((await collection(p)).deleted).toBe(false);
    expect(await collection(c)).toMatchObject({ parent: p, name: "C" });
  });

  test("undoing a collection's create deletes it as a delete does, and its redo puts all of it back", async () => {
    const inbox = replica.newId();
    const created = await act([create(inbox, "Inbox")]);
    const child = replica.newId();
    await act([create(child, "Work", inbox), { kind: "bookmark", type: "update", id: at(0), add: { collections: [inbox] } }]);
    const undo = await replica.undo(created);
    tick();
    expect(tally(undo.outcomes)).toEqual({ undone: 1, reasons: {} });
    expect(new Set(undo.applied.entries.map((entry) => entry.group))).toEqual(new Set([undo.group]));
    expect((await collection(inbox)).deleted).toBe(true);
    expect(await collection(child)).toMatchObject({ parent: null, name: "Work (Inbox)" });
    expect(values(at(0)).collections).toEqual([work]);
    const redo = await replica.undo(undo.group);
    expect(tally(redo.outcomes)).toEqual({ undone: redo.outcomes.length, reasons: {} });
    expect((await collection(inbox)).deleted).toBe(false);
    expect(await collection(child)).toMatchObject({ parent: inbox, name: "Work" });
    expect(values(at(0)).collections).toEqual([inbox, work].sort());
  });

  test("undoing a group that created a collection and one inside it deletes both, and a collection made inside since moves to the top", async () => {
    const [outer, inner, later] = [replica.newId(), replica.newId(), replica.newId()];
    const created = await act(
      [create(outer, "Reading"), create(inner, "Later", outer), { kind: "bookmark", type: "update", id: at(0), add: { collections: [inner] } }],
      { type: "rule", rule: replica.newId() },
    );
    await act([create(later, "Work", inner)]);
    const undo = await replica.undo(created);
    tick();
    expect(tally(undo.outcomes)).toEqual({ undone: 3, reasons: {} });
    expect([(await collection(outer)).deleted, (await collection(inner)).deleted]).toEqual([true, true]);
    expect(await collection(later)).toMatchObject({ parent: null, name: "Work (Later)", deleted: false });
    expect(values(at(0)).collections).toEqual([work]);
    const redo = await replica.undo(undo.group);
    expect(tally(redo.outcomes)).toEqual({ undone: redo.outcomes.length, reasons: {} });
    expect(await collection(inner)).toMatchObject({ parent: outer, deleted: false });
    expect(await collection(later)).toMatchObject({ parent: inner, name: "Work" });
  });
});

describe("undo entries from another device", () => {
  test("merge in any order to the state the undoing device has, keeping the link to the group they undid", async () => {
    const random = seededRandom(7);
    const edit = await act([
      { kind: "bookmark", type: "update", id: at(0), set: { title: "Mine" }, add: { tags: ["a"] } },
      { kind: "bookmark", type: "delete", id: at(1) },
      { kind: "bookmark", type: "update", id: at(2), remove: { collections: [work] } },
    ]);
    const undo = await replica.undo(edit);
    tick();
    await act([{ kind: "bookmark", type: "update", id: at(0), set: { notes: "Between" } }]);
    await replica.undo(undo.group);
    for (const [device, seed] of [
      [deviceB, 3],
      [deviceC, 4],
    ] as const) {
      const other = new Replica(device, seed);
      other.time = replica.time;
      const sent = synced(replica.log);
      for (let i = 0; i < sent.length; i += 3) await other.merge(shuffled(sent, random.int).slice(0, i + 3));
      await other.merge(shuffled(sent, random.int));
      expect(other.snapshot()).toBe(replica.snapshot());
      expect(other.log.filter((entry) => entry.undoes === edit).map((entry) => entry.group)).toEqual(replica.log.filter((entry) => entry.undoes === edit).map((entry) => entry.group));
    }
  });

  test.each<[string, (entry: SyncedEntry) => unknown]>([
    ["an undoes that isn't an id", (entry) => ({ ...entry, undoes: "group" })],
    ["an undoes naming its own group", (entry) => ({ ...entry, undoes: entry.group })],
    ["restores without undoes", (entry) => Object.fromEntries(Object.entries(entry).filter(([key]) => key !== "undoes"))],
    ["empty restores", (entry) => ({ ...entry, restores: [] })],
    ["restores of a part the entry doesn't write", (entry) => ({ ...entry, restores: [["notes", null, null]] })],
    ["restores of a part the record doesn't have", (entry) => ({ ...entry, restores: [["color", null, null]] })],
    ["restores of a stamp as new as the entry", (entry) => ({ ...entry, restores: [["title", null, entry.stamp]] })],
    ["restores of a malformed stamp", (entry) => ({ ...entry, restores: [["title", null, "yesterday"]] })],
    ["restores with an element on a field", (entry) => ({ ...entry, restores: [["title", "x", null]] })],
  ])("merge rejects %s", async (_, corrupt) => {
    const edit = await act([{ kind: "bookmark", type: "update", id: at(0), set: { title: "Mine" } }]);
    await replica.undo(edit);
    const other = new Replica(deviceB, 2);
    other.time = replica.time;
    const sent = synced(replica.log);
    const error = await other.merge([...sent.slice(0, -1), corrupt(must(sent.at(-1))) as SyncedEntry]).catch((thrown: unknown) => thrown);
    expect((error as OpError).code).toBe("invalid");
    expect(other.log).toEqual([]);
  });

  test("an entry that differs from a logged one only in undoes or restores is a conflict", async () => {
    const edit = await act([{ kind: "bookmark", type: "update", id: at(0), set: { title: "Mine" } }]);
    await replica.undo(edit);
    const last = must(synced(replica.log).at(-1));
    const unlinked = { ...last };
    delete unlinked.undoes;
    delete unlinked.restores;
    const unrestored = { ...last };
    delete unrestored.restores;
    for (const entry of [unlinked, unrestored]) {
      const error = await replica.merge([entry]).catch((thrown: unknown) => thrown);
      expect((error as OpError).code).toBe("conflict");
    }
  });
});
