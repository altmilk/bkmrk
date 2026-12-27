import { beforeEach, describe, expect, test } from "vitest";
import { expireText, inverse, inverseGroup, pageTexts, TEXT_KEPT_MS } from "./apply.ts";
import { OpError } from "./errors.ts";
import type { Id } from "./id.ts";
import type { Change, LogEntry, SyncedEntry } from "./ops.ts";
import { bulkChanges } from "./organize.ts";
import { isLive, type Bookmark } from "./records.ts";
import { deviceA, deviceB, deviceC, must, Replica, seededRandom, shuffled, synced } from "./test-helpers.ts";

const ADDRESS = "https://example.com/";

function setText(id: Id, text: string): Change {
  return { kind: "bookmark", type: "update", id, set: { text } };
}

function textEntries(replica: Replica, id: Id): LogEntry[] {
  return replica.log.filter((entry) => entry.op.id === id && "set" in entry.op && Object.hasOwn(entry.op.set, "text"));
}

function stored(replica: Replica): string {
  return JSON.stringify({ records: [...replica.records.values()], log: replica.log });
}

/**
 * Fails unless the only page text in the log is each bookmark's current text.
 * An erased entry is older than a text entry, or is the current one, erased by
 * `expireText`.
 */
function expectOnlyCurrentText(replica: Replica): void {
  for (const entry of replica.log) {
    const op = entry.op;
    if (op.kind !== "bookmark" || !("set" in op) || !Object.hasOwn(op.set, "text")) continue;
    const text = (op.set as { text?: string }).text;
    const bookmark = replica.bookmark(op.id);
    if (text !== "") {
      expect(entry.erased).toBeUndefined();
      expect(bookmark.stamps.text).toBe(entry.stamp);
      expect(bookmark.erasedBefore).toBe(entry.stamp);
    } else if (entry.erased === true) {
      expect(must(bookmark.erasedBefore) > entry.stamp || bookmark.stamps.text === entry.stamp).toBe(true);
    }
  }
}

let replica: Replica;
let id: Id;

beforeEach(async () => {
  replica = new Replica(deviceA);
  id = replica.newId();
  await replica.apply([{ kind: "bookmark", type: "create", id, set: { address: ADDRESS, title: "Page" } }]);
  replica.time += 10;
});

describe("erasing page text on this device", () => {
  test("a new text erases the old one in the log, in the same batch as the write, and keeps the entry's shape", async () => {
    const { entries: first } = await replica.apply([setText(id, "alpha words")]);
    replica.time += 10;
    const applied = await replica.apply([setText(id, "beta words")]);
    const original = must(first[0]);
    expect(applied.erased).toEqual([{ ...original, op: { ...original.op, set: { text: "" } }, erased: true }]);
    expect(applied.entries.map((entry) => entry.erased)).toEqual([undefined]);
    expect(await replica.text(id)).toBe("beta words");
    expect(stored(replica)).not.toContain("alpha");
    expectOnlyCurrentText(replica);
  });

  test("a batch that sets the text twice keeps only the second", async () => {
    const other = replica.newId();
    const { entries, erased } = await replica.apply([
      { kind: "bookmark", type: "create", id: other, set: { address: "https://example.com/two", text: "first draft" } },
      setText(other, "second draft"),
    ]);
    expect(erased).toEqual([]);
    expect(entries.map((entry) => [entry.op.type, entry.erased])).toEqual([
      ["create", true],
      ["update", undefined],
    ]);
    expect(stored(replica)).not.toContain("first draft");
    expect(await replica.text(other)).toBe("second draft");
  });

  test("removing the text erases it and leaves an empty text that isn't marked erased", async () => {
    await replica.apply([setText(id, "alpha words")]);
    replica.time += 10;
    const { entries, erased } = await replica.apply([setText(id, "")]);
    expect(erased.map((entry) => entry.erased)).toEqual([true]);
    expect(must(entries[0]).erased).toBeUndefined();
    expect(await replica.text(id)).toBe("");
    expect(stored(replica)).not.toContain("alpha");
    expect(textEntries(replica, id).map((entry) => entry.erased)).toEqual([undefined, true, undefined]);
  });

  test("deleting a bookmark keeps its text, and a restore brings the bookmark back with it", async () => {
    const { entries: captured } = await replica.apply([setText(id, "alpha words")]);
    replica.time += 10;
    const { entries, erased } = await replica.apply([{ kind: "bookmark", type: "delete", id }]);
    expect(erased).toEqual([]);
    expect(replica.bookmark(id)).toMatchObject({ erasedBefore: must(captured[0]).stamp, deletedWithText: must(entries[0]).stamp, removed: must(entries[0]).stamp });
    expect(await replica.text(id)).toBe("alpha words");
    replica.time += 10;
    await replica.apply([{ kind: "bookmark", type: "restore", id }]);
    expect(isLive(replica.bookmark(id))).toBe(true);
    expect(replica.bookmark(id).deletedWithText).toBeUndefined();
    expect(replica.bookmark(id).removed).toBeUndefined();
    expect(await replica.text(id)).toBe("alpha words");
    expectOnlyCurrentText(replica);
  });

  test("undo needs no erased text and restores none", async () => {
    const { entries: captured } = await replica.apply([{ kind: "bookmark", type: "update", id, set: { text: "alpha words", title: "Retitled" } }]);
    replica.time += 10;
    await replica.apply([setText(id, "beta words")]);
    const erasedCapture = must(replica.log.find((entry) => entry.stamp === must(captured[0]).stamp));
    expect(erasedCapture.erased).toBe(true);
    replica.time += 10;
    await replica.apply([must(inverse(erasedCapture))]);
    expect(replica.bookmark(id).title).toBe("Page");
    expect(await replica.text(id)).toBe("beta words");

    replica.time += 10;
    const { entries: deleted } = await replica.apply([{ kind: "bookmark", type: "delete", id }]);
    replica.time += 10;
    await replica.apply(must(inverseGroup(deleted)));
    expect(isLive(replica.bookmark(id))).toBe(true);
    expect(await replica.text(id)).toBe("beta words");
    expect(stored(replica)).not.toContain("alpha");
  });

  test("pageTexts and pageText return the current text and never an erased one", async () => {
    const other = replica.newId();
    await replica.apply([{ kind: "bookmark", type: "create", id: other, set: { address: "https://example.com/two", text: "kept words" } }]);
    await replica.apply([setText(id, "alpha words")]);
    replica.time += 10;
    await replica.apply([setText(id, "")]);
    const bookmarks = [replica.bookmark(id), replica.bookmark(other)];
    expect(await pageTexts(replica, bookmarks)).toEqual(["", "kept words"]);
  });
});

describe("the text of a removed bookmark", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const remove = (target = id): Change => ({ kind: "bookmark", type: "delete", id: target });
  const restore = (target = id): Change => ({ kind: "bookmark", type: "restore", id: target });

  async function later(ms: number, changes: Change[]) {
    replica.time += ms;
    return replica.apply(changes);
  }

  beforeEach(async () => {
    await later(10, [setText(id, "alpha words")]);
  });

  test("stays until the bookmark has been deleted for 30 days, counted from the delete's stamp, and then is erased for good", async () => {
    const deletedAt = replica.time + 10;
    await later(10, [remove()]);
    replica.time = deletedAt + TEXT_KEPT_MS - 1;
    expect(await replica.expireText()).toEqual({ entries: [], erased: [], records: [] });
    expect(await replica.text(id)).toBe("alpha words");

    replica.time = deletedAt + TEXT_KEPT_MS;
    const applied = await replica.expireText();
    expect(applied.entries).toEqual([]);
    expect(applied.erased.map((entry) => [entry.op.type, entry.erased])).toEqual([["update", true]]);
    expect(applied.records.map(({ record }) => record.id)).toEqual([id]);
    expect(replica.bookmark(id).deletedWithText).toBeUndefined();
    expect(stored(replica)).not.toContain("alpha");
    expectOnlyCurrentText(replica);

    await later(10, [restore()]);
    expect(await replica.text(id)).toBe("");
    expect(stored(replica)).not.toContain("alpha");
  });

  test("erasing again finds nothing to do", async () => {
    await later(10, [remove()]);
    replica.time += TEXT_KEPT_MS;
    expect((await replica.expireText()).erased).toHaveLength(1);
    const log = JSON.stringify(replica.log);
    expect(await replica.expireText()).toEqual({ entries: [], erased: [], records: [] });
    expect(JSON.stringify(replica.log)).toBe(log);
  });

  test("a bookmark restored within the 30 days keeps its text", async () => {
    await later(10, [remove()]);
    await later(29 * DAY, [restore()]);
    replica.time += 10 * DAY;
    expect(await replica.expireText()).toEqual({ entries: [], erased: [], records: [] });
    expect(await replica.text(id)).toBe("alpha words");
  });

  test("a bookmark deleted again starts a new 30 days from the newer delete", async () => {
    await later(10, [remove()]);
    await later(10 * DAY, [restore()]);
    const { entries } = await later(10 * DAY, [remove()]);
    expect(replica.bookmark(id).deletedWithText).toBe(must(entries[0]).stamp);
    replica.time += 15 * DAY;
    expect((await replica.expireText()).erased).toEqual([]);
    expect(await replica.text(id)).toBe("alpha words");
    replica.time += 15 * DAY;
    expect((await replica.expireText()).erased).toHaveLength(1);
    expect(stored(replica)).not.toContain("alpha");
  });

  test("leaves the bookmarks it isn't given as they are", async () => {
    const other = replica.newId();
    await later(10, [{ kind: "bookmark", type: "create", id: other, set: { address: "https://example.com/two", text: "beta words" } }]);
    await later(10, [remove(), remove(other)]);
    replica.time += TEXT_KEPT_MS;
    const applied = await expireText(replica, [replica.bookmark(other)], replica.time);
    replica.commit(applied);
    expect(applied.records.map(({ record }) => record.id)).toEqual([other]);
    expect(await replica.text(id)).toBe("alpha words");
    expect(stored(replica)).not.toContain("beta");
  });

  test("undoing a removal brings the text back, and a redo keeps it for 30 days from the redo", async () => {
    const removed = must((await later(10, [remove()])).entries[0]).group;
    replica.time += 10;
    const undone = await replica.undo(removed);
    expect(await replica.text(id)).toBe("alpha words");
    replica.time += 20 * DAY;
    const redone = await replica.undo(undone.group);
    expect(replica.bookmark(id).deleted).toBe(true);
    replica.time += 20 * DAY;
    expect((await replica.expireText()).erased).toEqual([]);
    await replica.undo(redone.group);
    expect(await replica.text(id)).toBe("alpha words");
  });

  test("undoing a bulk removal brings back the text of each bookmark", async () => {
    const other = replica.newId();
    await later(10, [{ kind: "bookmark", type: "create", id: other, set: { address: "https://example.com/two", text: "beta words" } }]);
    const removed = must((await later(10, bulkChanges([replica.bookmark(id), replica.bookmark(other)], { type: "remove" }))).entries[0]).group;
    replica.time += 10;
    const { outcomes } = await replica.undo(removed);
    expect(outcomes.map((outcome) => outcome.undone)).toEqual([true, true]);
    expect(await pageTexts(replica, [replica.bookmark(id), replica.bookmark(other)])).toEqual(["alpha words", "beta words"]);
  });

  test("a merged delete counts from its own stamp, and text arriving for a long-deleted bookmark is erased by the next run", async () => {
    const b = new Replica(deviceB, 2);
    const c = new Replica(deviceC, 3);
    b.time = c.time = replica.time;
    await b.merge(synced(replica.log));
    await c.merge(synced(replica.log));
    const deleted = synced((await later(10, [remove()])).entries);
    b.time = replica.time + TEXT_KEPT_MS;
    await b.merge(deleted);
    expect((await b.expireText()).erased).toHaveLength(1);
    expect(stored(b)).not.toContain("alpha");

    c.time = replica.time + 10;
    const capture = must(synced((await c.apply([setText(id, "beta words")])).entries)[0]);
    await b.merge([capture]);
    expect(b.bookmark(id).deletedWithText).toBe(must(deleted[0]).stamp);
    expect((await b.expireText()).erased).toHaveLength(1);
    expect(stored(b)).not.toMatch(/alpha|beta/);
  });

  test("removed holds the stamp of the delete that stands, whatever order a device merges the delete and a restore in", async () => {
    const { entries: deleted } = await replica.apply([{ kind: "bookmark", type: "delete", id }]);
    replica.time += 10;
    const { entries: restored } = await replica.apply([{ kind: "bookmark", type: "restore", id }]);
    replica.time += 10;
    const { entries: again } = await replica.apply([{ kind: "bookmark", type: "delete", id }]);
    expect(replica.bookmark(id).removed).toBe(must(again[0]).stamp);
    const created = synced(replica.log.filter((entry) => entry.op.type === "create"));
    for (const order of [[...deleted, ...restored, ...again], [...again, ...restored, ...deleted], [...restored, ...again, ...deleted]]) {
      const other = new Replica(deviceB, 2);
      await other.merge(created);
      for (const entry of synced(order)) await other.merge([entry]);
      expect(other.bookmark(id).removed).toBe(must(again[0]).stamp);
    }
    const partial = new Replica(deviceB, 2);
    await partial.merge([...created, ...synced([...deleted, ...restored])]);
    expect(partial.bookmark(id).removed).toBeUndefined();
  });

  describe("a device that erased after 30 days and one that restored on day 29", () => {
    let a: Replica;
    let b: Replica;
    let restored: SyncedEntry[];
    let erased: SyncedEntry[];
    let before: SyncedEntry[];

    beforeEach(async () => {
      a = replica;
      b = new Replica(deviceB, 2);
      b.time = a.time;
      await b.merge(synced(a.log));
      const deleted = synced((await later(10, [remove()])).entries);
      await b.merge(deleted);
      b.time = a.time + 29 * DAY;
      restored = synced((await b.apply([restore()])).entries);
      a.time += TEXT_KEPT_MS;
      before = synced(a.log);
      erased = synced((await a.expireText()).erased);
      b.time = a.time;
    });

    test.each([
      ["the restore reaches the erasing device first", true],
      ["the erased copy reaches the restoring device first", false],
    ])("converge on the live bookmark without its text when %s", async (_order, restoreFirst) => {
      if (restoreFirst) {
        await a.merge(restored);
        await b.merge(synced(a.log));
      } else {
        await b.merge(erased);
        await a.merge(synced(b.log));
      }
      await a.merge(synced(b.log));
      await b.merge(synced(a.log));
      for (const device of [a, b]) {
        expect(isLive(device.bookmark(id))).toBe(true);
        expect(await device.text(id)).toBe("");
        expect(stored(device)).not.toContain("alpha");
      }
      expect(b.snapshot()).toBe(a.snapshot());
    });

    test("an erasing device that sees the restore before its run keeps the text", async () => {
      const fresh = new Replica(deviceC, 3);
      fresh.time = a.time - TEXT_KEPT_MS + 29 * DAY + 10;
      await fresh.merge(before);
      await fresh.merge(restored);
      fresh.time = a.time;
      expect((await fresh.expireText()).erased).toEqual([]);
      expect(await fresh.text(id)).toBe("alpha words");
    });
  });
});

describe("undo and redo with erased text", () => {
  async function group(changes: Change[]): Promise<Id> {
    replica.time += 10;
    return must((await replica.apply(changes)).entries[0]).group;
  }

  async function undo(target: Id) {
    replica.time += 10;
    return replica.undo(target);
  }

  test("undoing a capture whose text a newer capture erased skips it as text and writes nothing", async () => {
    const first = await group([setText(id, "alpha words")]);
    await group([setText(id, "beta words")]);
    expect(replica.group(first).map((entry) => entry.erased)).toEqual([true]);
    const { applied, outcomes } = await undo(first);
    expect(outcomes.map(({ undone, reason }) => [undone, reason])).toEqual([[false, "text"]]);
    expect(applied.entries).toEqual([]);
    expect(await replica.text(id)).toBe("beta words");
    expect(stored(replica)).not.toContain("alpha");
  });

  test("undoing Remove text skips it as text, and the text stays removed", async () => {
    await group([setText(id, "alpha words")]);
    const removed = await group([setText(id, "")]);
    const { applied, outcomes } = await undo(removed);
    expect(outcomes.map(({ undone, reason }) => [undone, reason])).toEqual([[false, "text"]]);
    expect(applied.entries).toEqual([]);
    expect(await replica.text(id)).toBe("");
    expect(stored(replica)).not.toContain("alpha");
  });

  test("ownership follows a part through an erased entry by the values it still holds, and never through text", async () => {
    const other = replica.newId();
    await group([{ kind: "bookmark", type: "create", id: other, set: { address: "https://example.com/two", title: "First", text: "alpha words" } }]);
    const created = must(replica.log.find((entry) => entry.op.id === other));
    await group([setText(other, "beta words")]);
    expect(must(replica.log.find((entry) => entry.stamp === created.stamp)).erased).toBe(true);
    const retitled = await group([{ kind: "bookmark", type: "update", id: other, set: { title: "Second", text: "gamma words" } }]);

    const undone = await undo(retitled);
    expect(undone.outcomes.map(({ undone }) => undone)).toEqual([true]);
    expect(undone.applied.entries.map((entry) => entry.restores)).toEqual([[["title", null, created.stamp]]]);
    expect(replica.bookmark(other).title).toBe("First");
    expect(await replica.text(other)).toBe("gamma words");

    const redone = await undo(undone.group);
    expect(redone.outcomes.map(({ undone }) => undone)).toEqual([true]);
    expect(replica.bookmark(other).title).toBe("Second");
    const again = await undo(redone.group);
    expect(again.outcomes.map(({ undone }) => undone)).toEqual([true]);
    expect(replica.bookmark(other).title).toBe("First");
    expect(await replica.text(other)).toBe("gamma words");
    expect(replica.log.flatMap((entry) => entry.restores ?? []).some(([field]) => field === "text")).toBe(false);
    expect(stored(replica)).not.toMatch(/alpha|beta/);
  });

  test("a merged undo entry can't restore page text", async () => {
    const b = new Replica(deviceB, 2);
    b.time = replica.time + 100;
    await b.merge(synced(replica.log));
    const captured = await group([setText(id, "alpha words")]);
    const entry: SyncedEntry = {
      ...must(synced(replica.group(captured))[0]),
      stamp: `${(replica.time + 50).toString(16).padStart(12, "0")}-0000-${deviceA}` as SyncedEntry["stamp"],
      group: replica.newId(),
      undoes: captured,
      restores: [["text", null, null]],
    };
    const error = await b.merge([entry]).catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({ code: "invalid", message: expect.stringMatching(/restores names a part the record doesn't have/) });
  });
});

describe("erasing page text in a merge", () => {
  let a: Replica;
  let b: Replica;
  let original: SyncedEntry;
  let erasedCopy: SyncedEntry;
  let superseding: SyncedEntry;

  beforeEach(async () => {
    a = replica;
    b = new Replica(deviceB, 2);
    b.time = a.time;
    await b.merge(synced(a.log));
    original = must(synced((await a.apply([setText(id, "alpha words")])).entries)[0]);
    a.time += 10;
    superseding = must(synced((await a.apply([setText(id, "beta words")])).entries)[0]);
    erasedCopy = must(synced(a.log).find((entry) => entry.stamp === original.stamp));
    expect(erasedCopy.erased).toBe(true);
    b.time = a.time;
  });

  test("an erased copy of an entry the log holds erases it", async () => {
    await b.merge([original]);
    expect(await b.text(id)).toBe("alpha words");
    const applied = await b.merge([erasedCopy]);
    expect(applied.entries).toEqual([]);
    expect(applied.erased).toEqual([{ ...erasedCopy, prior: null }]);
    expect(stored(b)).not.toContain("alpha");
    await b.merge([superseding]);
    expect(b.snapshot()).toBe(a.snapshot());
  });

  test("an original arriving after its erased copy doesn't bring the text back", async () => {
    await b.merge([erasedCopy]);
    expect(await b.merge([original])).toEqual({ entries: [], erased: [], records: [] });
    expect(stored(b)).not.toContain("alpha");
    await b.merge([superseding, original]);
    expect(b.snapshot()).toBe(a.snapshot());
  });

  test("an original and its erased copy in one batch are stored erased, in either order", async () => {
    for (const batch of [
      [original, erasedCopy],
      [erasedCopy, original],
    ]) {
      const fresh = new Replica(deviceC);
      fresh.time = a.time;
      await fresh.merge(synced(a.log.filter((entry) => entry.op.type === "create")));
      const { entries } = await fresh.merge(batch);
      expect(entries.map((entry) => entry.erased)).toEqual([true]);
      expect(stored(fresh)).not.toContain("alpha");
    }
  });

  test("an entry arriving after a newer text is stored erased", async () => {
    await b.merge([superseding]);
    const { entries, erased } = await b.merge([original]);
    expect(entries.map((entry) => entry.erased)).toEqual([true]);
    expect(erased).toEqual([]);
    expect(await b.text(id)).toBe("beta words");
    expect(stored(b)).not.toContain("alpha");
    expect(b.snapshot()).toBe(a.snapshot());
  });

  test("a text arriving after a newer delete and restore is the bookmark's text", async () => {
    a.time += 10;
    const deleted = synced((await a.apply([{ kind: "bookmark", type: "delete", id }])).entries);
    a.time += 10;
    const restored = synced((await a.apply([{ kind: "bookmark", type: "restore", id }])).entries);
    await b.merge([...deleted, ...restored]);
    await b.merge([superseding]);
    expect(await b.text(id)).toBe("beta words");
    await b.merge([original]);
    expect(stored(b)).not.toContain("alpha");
    expect(b.snapshot()).toBe(a.snapshot());
  });

  test("entries that differ in more than their text still conflict with an erased copy", async () => {
    const retitled = { ...erasedCopy, op: { ...erasedCopy.op, set: { text: "", title: "Other" } } } as SyncedEntry;
    await b.merge([original]);
    for (const batch of [[retitled], [original, retitled]]) {
      const error = await b.merge(batch).catch((thrown: unknown) => thrown);
      expect((error as OpError).code).toBe("conflict");
    }
    const otherText = { ...original, op: { ...original.op, set: { text: "other words" } } } as SyncedEntry;
    expect(((await b.merge([otherText]).catch((thrown: unknown) => thrown)) as OpError).code).toBe("conflict");
  });

  test("an erased entry must hold no text and set the text", async () => {
    const holding = { ...erasedCopy, op: original.op };
    const create = must(synced(a.log)[0]);
    const notText = { ...create, stamp: original.stamp, op: { ...original.op, set: { title: "x" } }, erased: true } as SyncedEntry;
    const notTrue = { ...original, erased: false } as unknown as SyncedEntry;
    for (const entry of [holding, notText, notTrue]) {
      const error = await b.merge([entry]).catch((thrown: unknown) => thrown);
      expect((error as OpError).code).toBe("invalid");
    }
  });
});

describe("convergence with page text", () => {
  const WORDS = ["", "alpha", "beta", "gamma", "delta"];

  async function simulate(seed: number) {
    const random = seededRandom(seed);
    const pick = <T>(items: readonly T[]): T => must(items[random.int(items.length)]);
    const devices = [new Replica(deviceA, seed * 3), new Replica(deviceB, seed * 3 + 1), new Replica(deviceC, seed * 3 + 2)];
    const made: SyncedEntry[] = [];
    for (let step = 0; step < 80; step++) {
      const device = pick(devices);
      device.time += random.int(50) - 10;
      if (random.int(5) === 0) {
        await pick(devices).merge(synced(device.log));
        continue;
      }
      const bookmarks = [...device.records.values()].filter((record): record is Bookmark => "address" in record && record.createdAt > 0);
      const live = bookmarks.filter((record) => isLive(record));
      const deleted = bookmarks.filter((record) => record.deleted);
      const action = random.int(8);
      let change: Change;
      if (action === 0 || live.length === 0) {
        const text = `${pick(WORDS)} s${step}`.trim();
        change = { kind: "bookmark", type: "create", id: device.newId(), set: { address: `https://example.com/${step}`, text } };
      } else if (action === 1) {
        change = { kind: "bookmark", type: "delete", id: pick(live).id };
      } else if (action === 2 && deleted.length > 0) {
        change = { kind: "bookmark", type: "restore", id: pick(deleted).id };
      } else if (action === 3) {
        change = setText(pick(live).id, "");
      } else if (action === 4) {
        change = { kind: "bookmark", type: "update", id: pick(live).id, set: { title: `t${step}` } };
      } else {
        change = setText(pick(live).id, `${pick(WORDS)} s${step}`.trim());
      }
      made.push(...synced((await device.apply([change])).entries));
    }
    return { devices, made };
  }

  test.each(Array.from({ length: 25 }, (_, i) => i + 1))(
    "every order and batching of the entries and their erased copies gives the same records and log, with only current text (seed %i)",
    async (seed) => {
      const { devices, made } = await simulate(seed);
      const copies = synced(devices.flatMap((device) => device.log));
      for (const device of devices) await device.merge(copies);
      const expected = must(devices[0]).snapshot();
      for (const device of devices) {
        expect(device.snapshot()).toBe(expected);
        expectOnlyCurrentText(device);
      }

      const random = seededRandom(seed + 1000);
      const everything = [...made, ...copies];
      for (let trial = 0; trial < 5; trial++) {
        const order = shuffled(everything, random.int);
        const fresh = new Replica(deviceC);
        fresh.time = Math.max(...devices.map((device) => device.time));
        while (order.length > 0) await fresh.merge(order.splice(0, 1 + random.int(5)));
        expect(fresh.snapshot()).toBe(expected);
      }
    },
  );
});
