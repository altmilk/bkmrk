import { expect, test } from "vitest";
import { createClock, type Stamp } from "./stamp.ts";
import type { Id } from "./id.ts";
import type { Actor, Change } from "./ops.ts";
import type { Bookmark } from "./records.ts";
import { deviceA, must, Replica, seededRandom } from "./test-helpers.ts";
import { undoGroup, type UndoReader } from "./undo.ts";

function prunedReader(replica: Replica, gone: ReadonlySet<Id>): UndoReader {
  return {
    get: (kind, id) => replica.get(kind, id),
    entries: async (stamps: readonly Stamp[]) => (await replica.entries(stamps)).map((entry) => (entry !== undefined && gone.has(entry.group) ? undefined : entry)),
    bookmarksAtAny: (addresses) => replica.bookmarksAtAny(addresses),
    bookmarksIn: (collection) => replica.bookmarksIn(collection),
    collections: () => replica.collections(),
    filters: () => replica.filters(),
  };
}

async function undone(replica: Replica, reader: UndoReader, target: Id): Promise<Map<Id, Bookmark>> {
  const clock = createClock(replica.device, () => replica.time, replica.log.at(-1)?.stamp);
  const { applied } = await undoGroup(reader, replica.group(target), { clock, now: () => replica.time, actor: { type: "user" }, group: replica.newId(), undoes: target });
  return new Map(applied.records.flatMap(({ kind, record }) => (kind === "bookmark" ? [[record.id, record as Bookmark]] : [])));
}

function parts(bookmark: Bookmark): Map<string, unknown> {
  return new Map<string, unknown>([
    ["title", bookmark.title],
    ["notes", bookmark.notes],
    ["archived", bookmark.archived],
    ["deleted", bookmark.deleted],
    ...["a", "b", "c"].map((tag): [string, unknown] => [`tag:${tag}`, bookmark.tags.includes(tag)]),
  ]);
}

test("an undo whose ownership walks reach entries of pruned groups only leaves parts as they are, never writes another value", async () => {
  const actors: Actor[] = [{ type: "user" }, { type: "rule", rule: "01900000-0000-7000-8000-000000000001" as Id }, { type: "rule", rule: "01900000-0000-7000-8000-000000000002" as Id }];
  let refused = 0;
  let compared = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const random = seededRandom(seed);
    const replica = new Replica(deviceA, seed);
    const ids = [replica.newId(), replica.newId()];
    await replica.apply(ids.map((id, i): Change => ({ kind: "bookmark", type: "create", id, set: { address: `https://example.com/${i}`, title: "Start" } })));
    const groups: Id[] = [];
    for (let step = 0; step < 14; step++) {
      replica.time += 1000;
      const id = must(ids[random.int(ids.length)]);
      const choice = random.int(6);
      if (choice >= 4 && groups.length > 0) {
        const { group } = await replica.undo(must(groups[random.int(groups.length)]));
        if (replica.group(group).length > 0) groups.push(group);
        continue;
      }
      const tag = must(["a", "b", "c"][random.int(3)]);
      const change: Change =
        choice === 0
          ? { kind: "bookmark", type: "update", id, set: { title: `T${step}` } }
          : choice === 1
            ? { kind: "bookmark", type: "update", id, set: { notes: `N${step % 3}`, archived: step % 2 === 0 } }
            : choice === 2
              ? { kind: "bookmark", type: "update", id, add: { tags: [tag] } }
              : { kind: "bookmark", type: "update", id, remove: { tags: [tag] } };
      const group = replica.newId();
      await replica.apply([change], must(actors[random.int(actors.length)]), group);
      if (replica.group(group).length > 0) groups.push(group);
    }
    for (const target of groups) {
      const others = groups.filter((group) => group !== target);
      for (let round = 0; round < 4; round++) {
        const gone = new Set(others.filter(() => random.int(2) === 0));
        const full = await undone(replica, replica, target);
        const pruned = await undone(replica, prunedReader(replica, gone), target);
        for (const id of ids) {
          const before = parts(replica.bookmark(id));
          const whole = parts(full.get(id) ?? replica.bookmark(id));
          for (const [part, value] of parts(pruned.get(id) ?? replica.bookmark(id))) {
            compared++;
            if (value !== before.get(part)) expect(value, `seed ${seed}, ${part}`).toBe(whole.get(part));
            else if (whole.get(part) !== value) refused++;
          }
        }
      }
    }
  }
  expect(refused).toBeGreaterThan(50);
  expect(compared).toBeGreaterThan(10_000);
});
