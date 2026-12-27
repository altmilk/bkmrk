import { describe, expect, test } from "vitest";
import { savedBookmark } from "./bookmarks.ts";
import type { Id } from "./id.ts";
import { deviceA, deviceB, must, Replica, synced } from "./test-helpers.ts";

const address = "https://example.com/";

describe("savedBookmark", () => {
  test("skips tombstones and records whose create hasn't arrived", async () => {
    const replica = new Replica(deviceA);
    const [removed, kept] = [replica.newId(), replica.newId()];
    await replica.apply([
      { kind: "bookmark", type: "create", id: removed, createdAt: 1, set: { address } },
      { kind: "bookmark", type: "create", id: kept, createdAt: 2, set: { address } },
    ]);
    await replica.apply([{ kind: "bookmark", type: "delete", id: removed }]);

    const other = new Replica(deviceB, 2);
    const early = other.newId();
    await other.apply([{ kind: "bookmark", type: "create", id: early, createdAt: 0, set: { address } }]);
    other.time += 10;
    await other.apply([{ kind: "bookmark", type: "update", id: early, set: { title: "Early" } }]);
    await replica.merge(synced(other.log).slice(1));

    const all = [early, removed, kept].map((id) => replica.bookmark(id));
    expect(savedBookmark(all)?.id).toBe(kept);
    expect(savedBookmark(all.filter((bookmark) => bookmark.id !== kept))).toBeUndefined();
  });

  test("picks the bookmark saved first, then the smallest id, in any order", async () => {
    const replica = new Replica(deviceA);
    const ids = [replica.newId(), replica.newId(), replica.newId()];
    const [later, first, tied] = ids as [Id, Id, Id];
    await replica.apply([
      { kind: "bookmark", type: "create", id: later, createdAt: 5, set: { address } },
      { kind: "bookmark", type: "create", id: first, createdAt: 3, set: { address } },
      { kind: "bookmark", type: "create", id: tied, createdAt: 3, set: { address } },
    ]);
    const all = ids.map((id) => replica.bookmark(id));
    expect(must(savedBookmark(all)).id).toBe(first);
    expect(must(savedBookmark([...all].reverse())).id).toBe(first);
  });
});
