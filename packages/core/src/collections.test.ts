import { describe, expect, test } from "vitest";
import { collectionParents, descendants, MAX_COLLECTION_DEPTH } from "./collections.ts";
import type { OpError } from "./errors.ts";
import type { Id } from "./id.ts";
import type { Collection } from "./records.ts";
import { deepChain, deviceA, deviceB, growth, Replica, synced } from "./test-helpers.ts";

const collections = (replica: Replica) => [...replica.records.values()].filter((record): record is Collection => "parent" in record);

describe("collectionParents", () => {
  test("moves on two devices that merge into a cycle give both devices one tree, rooted at the smallest id", async () => {
    const a = new Replica(deviceA, 1);
    const b = new Replica(deviceB, 2);
    const [first, second, child, gone] = [a.newId(), a.newId(), a.newId(), a.newId()];
    await a.apply([
      { kind: "collection", type: "create", id: first, set: { name: "First" } },
      { kind: "collection", type: "create", id: second, set: { name: "Second" } },
      { kind: "collection", type: "create", id: child, set: { name: "Child", parent: second } },
      { kind: "collection", type: "create", id: gone, set: { name: "Gone" } },
    ]);
    await a.apply([{ kind: "collection", type: "update", id: child, set: { parent: gone } }]);
    await a.apply([{ kind: "collection", type: "delete", id: gone }]);
    await b.merge(synced(a.log));
    a.time += 10;
    b.time += 10;
    await a.apply([{ kind: "collection", type: "update", id: first, set: { parent: second } }]);
    await b.apply([{ kind: "collection", type: "update", id: second, set: { parent: first } }]);
    await a.merge(synced(b.log));
    await b.merge(synced(a.log));

    expect(a.records.get(`collection:${first}`)).toMatchObject({ parent: second });
    expect(a.records.get(`collection:${second}`)).toMatchObject({ parent: first });
    const tree = new Map<Id, Id | null>([
      [first, null],
      [second, first],
      [child, null],
    ]);
    expect(collectionParents(collections(a))).toEqual(tree);
    expect(collectionParents(collections(b).reverse())).toEqual(tree);
  });

  test("local moves around a merged cycle finish, and moving a collection under its own descendant is rejected", async () => {
    const a = new Replica(deviceA, 1);
    const b = new Replica(deviceB, 2);
    const [first, second, outside] = [a.newId(), a.newId(), a.newId()];
    await a.apply([
      { kind: "collection", type: "create", id: first, set: { name: "First" } },
      { kind: "collection", type: "create", id: second, set: { name: "Second" } },
      { kind: "collection", type: "create", id: outside, set: { name: "Outside" } },
    ]);
    await b.merge(synced(a.log));
    a.time += 10;
    b.time += 10;
    await a.apply([{ kind: "collection", type: "update", id: first, set: { parent: second } }]);
    await b.apply([{ kind: "collection", type: "update", id: second, set: { parent: first } }]);
    await a.merge(synced(b.log));

    a.time += 10;
    await a.apply([{ kind: "collection", type: "update", id: outside, set: { parent: second } }]);
    const error = await a.apply([{ kind: "collection", type: "update", id: first, set: { parent: outside } }]).catch((thrown: unknown) => thrown);
    expect((error as OpError).code).toBe("cycle");
  });
});

async function chain(replica: Replica, depth: number, name = "Level"): Promise<Id[]> {
  const ids: Id[] = [];
  for (let i = 0; i < depth; i++) {
    const id = replica.newId();
    await replica.apply([{ kind: "collection", type: "create", id, set: { name: `${name} ${i + 1}`, parent: ids.at(-1) ?? null } }]);
    ids.push(id);
  }
  return ids;
}

const code = async (attempt: Promise<unknown>) => ((await attempt.then(() => undefined, (thrown: unknown) => thrown)) as OpError | undefined)?.code;

describe("collection depth", () => {
  test(`local changes nest at most ${MAX_COLLECTION_DEPTH} deep: a create, a move, and a restore that go deeper are rejected`, async () => {
    const a = new Replica(deviceA, 1);
    const ids = await chain(a, MAX_COLLECTION_DEPTH);
    const deepest = ids.at(-1) as Id;
    expect(await code(a.apply([{ kind: "collection", type: "create", id: a.newId(), set: { name: "Too deep", parent: deepest } }]))).toBe("too-deep");

    const [top, inner] = await chain(a, 2, "Moved");
    expect(await code(a.apply([{ kind: "collection", type: "update", id: top as Id, set: { parent: ids[30] as Id } }]))).toBe("too-deep");
    await a.apply([{ kind: "collection", type: "update", id: top as Id, set: { parent: ids[29] as Id } }]);
    expect(collectionParents(collections(a)).get(inner as Id)).toBe(top);

    const loose = a.newId();
    await a.apply([{ kind: "collection", type: "create", id: loose, set: { name: "Loose", parent: ids[29] as Id } }]);
    const child = a.newId();
    await a.apply([{ kind: "collection", type: "create", id: child, set: { name: "Child", parent: loose } }]);
    await a.apply([{ kind: "collection", type: "delete", id: loose }]);
    const grandchild = a.newId();
    await a.apply([{ kind: "collection", type: "create", id: grandchild, set: { name: "Grandchild", parent: child } }]);
    expect(await code(a.apply([{ kind: "collection", type: "restore", id: loose }]))).toBe("too-deep");
    await a.apply([{ kind: "collection", type: "delete", id: grandchild }]);
    await a.apply([{ kind: "collection", type: "restore", id: loose }]);
    expect(collectionParents(collections(a)).get(child)).toBe(loose);
  });

  test("an undo whose restore would nest too deep skips it as changed and applies the rest", async () => {
    const a = new Replica(deviceA, 1);
    const ids = await chain(a, MAX_COLLECTION_DEPTH - 2);
    const [outer, inner, other] = [a.newId(), a.newId(), a.newId()];
    await a.apply([
      { kind: "collection", type: "create", id: outer, set: { name: "Outer", parent: ids.at(-1) as Id } },
      { kind: "collection", type: "create", id: inner, set: { name: "Inner", parent: outer } },
      { kind: "collection", type: "create", id: other, set: { name: "Other" } },
    ]);
    const deleted = a.newId();
    await a.apply(
      [
        { kind: "collection", type: "delete", id: outer },
        { kind: "collection", type: "delete", id: other },
      ],
      { type: "user" },
      deleted,
    );
    await a.apply([{ kind: "collection", type: "create", id: a.newId(), set: { name: "Deepest", parent: inner } }]);
    const undone = await a.undo(deleted);
    expect(undone.outcomes.map((outcome) => outcome.undone)).toEqual([false, true]);
    expect(undone.outcomes[0]?.reason).toBe("changed");
    const parents = collectionParents(collections(a));
    expect(parents.has(outer)).toBe(false);
    expect(parents.get(other)).toBeNull();
    expect(parents.get(inner)).toBeNull();
  });

  test("a chain merged deeper than the limit shows its collections past it beside their ancestor at the limit, in time linear in its length", { timeout: 30_000 }, async () => {
    const merged = async (depth: number) => {
      const replica = new Replica(deviceA, 1);
      const chain = await deepChain(depth);
      replica.time += 10_000;
      await replica.merge(chain.entries);
      return { replica, ids: chain.ids };
    };
    const { replica: a, ids } = await merged(5000);
    const parents = collectionParents(collections(a));
    const shorter = (await merged(1250)).replica;
    // Memory caches make linear work take more than four times as long at four times the length,
    // so the check divides by the growth of linear work over the same keys.
    const [short, long] = [collections(shorter), collections(a)];
    const linear = (list: Collection[]) => () => {
      const parent = new Map(list.map((collection) => [collection.id, collection.parent]));
      const seen = new Set<Id>();
      for (const collection of list) if (parent.get(collection.parent as Id) !== undefined) seen.add(collection.id);
      return new Map([...seen].map((id) => [id, parent.get(id)]));
    };
    const parentsGrowth = await growth(() => collectionParents(short), () => collectionParents(long));
    const linearGrowth = await growth(linear(short), linear(long));
    expect(parentsGrowth / linearGrowth).toBeLessThan(2);
    const limit = MAX_COLLECTION_DEPTH;
    expect(parents.get(ids[0] as Id)).toBeNull();
    expect(parents.get(ids[limit - 1] as Id)).toBe(ids[limit - 2]);
    for (const id of ids.slice(limit - 1)) expect(parents.get(id)).toBe(ids[limit - 2]);
    expect(descendants(parents, ids[0] as Id)).toHaveLength(5000);

    a.time += 10;
    await a.apply([{ kind: "collection", type: "update", id: ids[100] as Id, set: { parent: null } }]);
    expect(await code(a.apply([{ kind: "collection", type: "update", id: ids[100] as Id, set: { parent: ids[0] as Id } }]))).toBe("too-deep");
    expect(await code(a.apply([{ kind: "collection", type: "create", id: a.newId(), set: { name: "Deeper", parent: ids[4000] as Id } }]))).toBe("too-deep");
  });
});
