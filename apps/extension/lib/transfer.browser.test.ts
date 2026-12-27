import { HISTORY_KEPT_MS, planPrepared, prepareImport, readBkmrkJson, type BookmarkDetails, type Change } from "@bkmrk/core";
import { openStore, PRUNE_INTERVAL_MS, type IndexedDbStore } from "@bkmrk/storage";
import { afterEach, expect, test } from "vitest";
import { jsonExport } from "./transfer.ts";

const user = { type: "user" } as const;
const opened: { store: IndexedDbStore; name: string }[] = [];

afterEach(async () => {
  for (const { store, name } of opened.splice(0)) {
    store.close();
    await new Promise((resolve) => (indexedDB.deleteDatabase(name).onsuccess = resolve));
  }
});

async function exported(store: IndexedDbStore, now: number): Promise<{ file: string; stamp: string | undefined }> {
  const { chunks, stamp } = await jsonExport(store, { now, text: true });
  let file = "";
  for await (const chunk of chunks) file += chunk;
  return { file, stamp };
}

test("a JSON export with page text reads the same file and newest stamp before, during, and after a prune that removes the groups holding the text", { timeout: 30_000 }, async () => {
  const clock = { time: Date.UTC(2026, 0, 1) };
  const name = `transfer-${crypto.randomUUID()}`;
  const store = await openStore(name, { now: () => clock.time });
  opened.push({ store, name });
  const ids = Array.from({ length: 1200 }, () => store.newId());
  for (let i = 0; i < ids.length; i += 400) {
    const changes = ids.slice(i, i + 400).map((id, j): Change => ({ kind: "bookmark", type: "create", id, set: { address: `https://example.com/${i + j}`, title: `Page ${i + j}`, text: `words of page ${i + j}` } }));
    await store.apply(changes, { actor: user });
  }
  // Enough groups that the prune, one transaction per group, keeps running through the export.
  for (let i = 0; i < ids.length; i += 20) await store.apply(ids.slice(i, i + 20).map((id): Change => ({ kind: "bookmark", type: "update", id, add: { tags: ["tagged"] } })), { actor: user });
  const groups = await store.db.groups.count();
  const before = await exported(store, 0);
  expect(before.stamp).toBe((await store.db.log.reverse().limit(1).primaryKeys())[0]);

  // The first pass sets the window's start; the pass a day later removes every group but the user's newest.
  clock.time += HISTORY_KEPT_MS + PRUNE_INTERVAL_MS;
  await store.pruneLog();
  clock.time += PRUNE_INTERVAL_MS;
  let pruning = true;
  const pruned = store.pruneLog({ batchEntries: 1 }).finally(() => (pruning = false));
  while (pruning && (await store.db.groups.count()) === groups) await new Promise((resolve) => setTimeout(resolve, 0));
  const during = await exported(store, 0);
  const left = await store.db.groups.count();
  expect(pruning).toBe(true);
  expect(left).toBeGreaterThan(1);
  expect(left).toBeLessThan(groups);
  expect(during).toEqual(before);

  expect((await pruned).groups).toBe(groups - 1);
  expect(await exported(store, 0)).toEqual(before);
  const texts = (JSON.parse(before.file) as { bookmarks: { text?: string }[] }).bookmarks.map((bookmark) => bookmark.text);
  expect(texts.sort()).toEqual(ids.map((_, i) => `words of page ${i}`).sort());
});


test("a JSON export, and so a backup, holds each bookmark's details, and importing it into an empty library brings them back", async () => {
  const stores = await Promise.all(
    ["from", "to"].map(async (label) => {
      const name = `transfer-${label}-${crypto.randomUUID()}`;
      const store = await openStore(name);
      opened.push({ store, name });
      return store;
    }),
  );
  const [from, to] = stores as [IndexedDbStore, IndexedDbStore];
  const [recipe, product, plain] = [from.newId(), from.newId(), from.newId()];
  await from.apply(
    [recipe, product, plain].map((id, i): Change => ({ kind: "bookmark", type: "create", id, set: { address: `https://example.com/${i}`, title: `Page ${i}` } })),
    { actor: user },
  );
  const soup: BookmarkDetails = { type: "recipe", name: "Soup", ingredients: ["1 cup lentils", "1 cup lentils"], steps: ["Simmer."], sections: [{ name: "Pot", start: 0 }], total: { text: "a while" } };
  await from.writeDetails(recipe, "https://example.com/0", soup, Date.UTC(2026, 10, 1));
  await from.writeDetails(product, "https://example.com/1", { type: "product", name: "Kettle", price: { text: "$49.99", amount: 49.99 }, currency: "USD" }, Date.UTC(2026, 10, 1));
  await from.writeDetails(product, "https://example.com/1", { type: "product", name: "Kettle", price: { text: "$39.99", amount: 39.99 }, currency: "USD" }, Date.UTC(2026, 10, 28));
  const stored = (await from.details([recipe, product, plain])).map((row) => row?.details);

  const { file } = await exported(from, 0);
  const parsed = readBkmrkJson(file);
  const prepared = await prepareImport(parsed);
  await to.applyStaged((reader) => planPrepared(reader, prepared, { parent: null, newId: () => to.newId(), now: Date.now() }), "one", { actor: user, imported: "bkmrk" });
  const byAddress = new Map((await to.db.bookmarks.toArray()).map((bookmark) => [bookmark.address, bookmark.id]));
  const restored = (await to.details(["https://example.com/0", "https://example.com/1", "https://example.com/2"].map((address) => byAddress.get(address) as never))).map((row) => row?.details);
  expect(restored).toEqual(stored);
  expect(stored[1]).toMatchObject({ previousPrice: { text: "$49.99", readAt: Date.UTC(2026, 10, 1) }, priceReadAt: Date.UTC(2026, 10, 28) });

});
