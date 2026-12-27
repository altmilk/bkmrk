import type { Id } from "@bkmrk/core";
import { openStore, type IndexedDbStore } from "@bkmrk/storage";
import { afterEach, expect, test } from "vitest";
import { engineSuggest, handle, type Services } from "./background.ts";
import type { Results } from "./protocol.ts";

const user = { type: "user" } as const;
const opened: { store: IndexedDbStore; name: string }[] = [];

afterEach(async () => {
  for (const { store, name } of opened.splice(0)) {
    store.close();
    await new Promise((resolve) => (indexedDB.deleteDatabase(name).onsuccess = resolve));
  }
});

test("pageText reads the bookmark and its text in one transaction", async () => {
  const name = `background-${crypto.randomUUID()}`;
  const store = await openStore(name);
  opened.push({ store, name });
  const id = store.newId();
  await store.apply(
    [{ kind: "bookmark", type: "create", id, createdAt: 1, set: { address: "https://example.com/", title: "Before", notes: "", archived: false, text: "Old text" }, add: { tags: [], collections: [] } }],
    { actor: user },
  );
  // Each read finishes only after a write of the title and the text, so a second read would see that write.
  let wrote: Promise<unknown> | undefined;
  const writing = new Proxy(store, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function" || key === "newId") return value;
      return async (...args: unknown[]) => {
        const result: unknown = await (value as (...args: unknown[]) => Promise<unknown>).apply(target, args);
        wrote ??= target.apply([{ kind: "bookmark", type: "update", id: id as Id, set: { title: "After", text: "New text" }, add: {}, remove: {} }], { actor: user });
        await wrote;
        return result;
      };
    },
  });
  const reply = (await handle({ store: async () => writing } as unknown as Services, { type: "pageText", id })) as Results["pageText"];
  expect(wrote).toBeDefined();
  expect({ title: reply.bookmark?.title, text: reply.text, words: reply.words }).toEqual({ title: "Before", text: "Old text", words: 2 });
});

test("the engine's suggestions are read one bookmark at a time and stop once the run is canceled", async () => {
  const asked: Id[][] = [];
  const controller = new AbortController();
  const engine = {
    request: async (request: { type: string; ids: Id[] }) => {
      asked.push(request.ids);
      if (asked.length === 2) controller.abort({ reason: "canceled", message: "The run was canceled" });
      return { suggestions: request.ids.map((id) => [id, [{ tag: "baking", score: 0.9 }]]), building: false };
    },
  };
  const suggest = engineSuggest(engine as never);
  const ids = ["a", "b", "c", "d"] as Id[];
  await expect(suggest(ids, controller.signal)).rejects.toMatchObject({ reason: "canceled" });
  expect(asked).toEqual([["a"], ["b"]]);
  const all: Id[][] = [];
  const whole = await engineSuggest({ request: async (request: { ids: Id[] }) => (all.push(request.ids), { suggestions: request.ids.map((id) => [id, []]), building: false }) } as never)([...ids, "a" as Id], new AbortController().signal);
  expect(all).toEqual([["a"], ["b"], ["c"], ["d"]]);
  expect([...whole.suggested.keys()]).toEqual(ids);
});
