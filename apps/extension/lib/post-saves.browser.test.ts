import { normalizeAddress, type Change, type Id } from "@bkmrk/core";
import { openStore, type IndexedDbStore } from "@bkmrk/storage";
import { afterEach, expect, test } from "vitest";
import { preparePosts, SAVE_POSTS_LIMIT, savedBefore, savePosts, serveCollector, type CollectorPort, type PreparedPost } from "./post-saves.ts";
import { POSTS_CHUNK, type CollectorReply } from "./posts-protocol.ts";
import type { PostSaveOptions, PostsSaved } from "./protocol.ts";

const opened: { store: IndexedDbStore; name: string }[] = [];

afterEach(async () => {
  for (const { store, name } of opened.splice(0)) {
    store.close();
    await new Promise((resolve) => (indexedDB.deleteDatabase(name).onsuccess = resolve));
  }
});

async function store(): Promise<IndexedDbStore> {
  const name = `post-saves-${crypto.randomUUID()}`;
  const opened_ = await openStore(name);
  opened.push({ store: opened_, name });
  return opened_;
}

const PAGE = "https://x.com/i/bookmarks";

function post(i: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { site: "x", author: { handle: `user${i}`, name: `User ${i}` }, text: `Post number ${i}`, permalink: `https://x.com/user${i}/status/${10n ** 17n + BigInt(i)}`, ...extra };
}

test("checks each post against the page: drops another site's, a malformed one, and repeats", () => {
  const prepared = preparePosts([post(0), post(1, { permalink: "https://evil.example/user1/status/1" }), "text", null, post(0), post(2, { author: "nobody" })], PAGE);
  expect(prepared.map((each) => each.details.author.handle)).toEqual(["user0"]);
  expect(prepared[0]?.address).toBe(normalizeAddress(post(0)["permalink"] as string));
  expect(preparePosts(Array.from({ length: SAVE_POSTS_LIMIT + 50 }, (_, i) => post(i)), PAGE)).toHaveLength(SAVE_POSTS_LIMIT);
});

test("saves the new posts in one group with their details, tags, and a new collection, and counts the saved ones", async () => {
  const db = await store();
  const posts = preparePosts([post(0), post(1), post(2)], PAGE);
  const existing = db.newId();
  await db.apply([{ kind: "bookmark", type: "create", id: existing, set: { address: posts[1]?.address as string, title: "Saved before" } } satisfies Change], { actor: { type: "user" } });
  const groupsBefore = await db.db.groups.count();

  const result = await savePosts(db, posts, { tags: ["Posts", " posts "], newCollection: "X bookmarks, Nov 28 2026" }, 1_000);
  if (result === "missing") throw new Error("missing");
  expect(result).toMatchObject({ saved: 2, existing: 1, collection: "X bookmarks, Nov 28 2026" });
  expect(await db.db.groups.count()).toBe(groupsBefore + 1);
  const collection = (await db.db.collections.toArray()).find((row) => row.name === "X bookmarks, Nov 28 2026");
  const created = (await db.db.bookmarks.toArray()).filter((row) => row.id !== existing);
  expect(created.map((row) => row.title).sort()).toEqual(["@user0: Post number 0", "@user2: Post number 2"]);
  for (const row of created) {
    expect(row.tags).toEqual(["posts"]);
    expect(row.collections).toEqual([collection?.id]);
  }
  const details = await db.details(created.map((row) => row.id));
  expect(details.map((row) => row?.details.type)).toEqual(["post", "post"]);

  const again = await savePosts(db, preparePosts([post(3)], PAGE), { newCollection: "X bookmarks, Nov 28 2026" }, 2_000);
  expect(again !== "missing" && again.collection).toBe("X bookmarks, Nov 28 2026 (2)");
  const groups = await db.db.groups.count();
  expect(await savePosts(db, posts, {}, 3_000)).toMatchObject({ saved: 0, existing: 3 });
  expect(await db.db.groups.count()).toBe(groups);
  expect(await savePosts(db, posts, { collection: db.newId() }, 3_000)).toBe("missing");
});

test("saving posts again replaces a saved post's text the page cut off when this read shows it whole, and leaves every other saved post as it was", async () => {
  const db = await store();
  const [cut, whole, bare] = preparePosts([post(0, { text: "Post number 0 starts", truncated: true }), post(1), post(2)], PAGE) as [PreparedPost, PreparedPost, PreparedPost];
  const ids: [Id, Id, Id] = [db.newId(), db.newId(), db.newId()];
  await db.apply(
    [cut, whole, bare].map((each, i): Change => ({ kind: "bookmark", type: "create", id: ids[i] as Id, set: { address: each.address, title: `Saved ${i}` } })),
    { actor: { type: "user" } },
  );
  await db.writeDetails(ids[0], cut.address, cut.details, 1_000);
  await db.writeDetails(ids[1], whole.address, { ...whole.details, text: "Post number 1, as saved" }, 1_000);
  expect((await db.details([ids[0]]))[0]?.details).toMatchObject({ truncated: true });

  expect(await savePosts(db, preparePosts([post(0, { text: "Post number 0 starts", truncated: true })], PAGE), {}, 2_000)).toMatchObject({ saved: 0, existing: 1 });
  expect((await db.details([ids[0]]))[0]?.details).toMatchObject({ text: "Post number 0 starts", truncated: true });

  const result = await savePosts(db, preparePosts([post(0, { text: "Post number 0 starts and goes on to the end" }), post(1), post(2)], PAGE), { tags: ["again"] }, 3_000);
  if (result === "missing") throw new Error("missing");
  expect(result).toMatchObject({ saved: 0, existing: 3 });
  expect(result.stored.detailed).toEqual([ids[0]]);
  const after = await db.details(ids);
  expect(after[0]?.details).toMatchObject({ text: "Post number 0 starts and goes on to the end" });
  expect(after[0]?.details).not.toHaveProperty("truncated");
  expect(after[1]?.details).toMatchObject({ text: "Post number 1, as saved" });
  expect(after[2]).toBeUndefined();
  expect((await db.db.bookmarks.bulkGet(ids)).map((row) => [row?.title, row?.tags])).toEqual([["Saved 0", []], ["Saved 1", []], ["Saved 2", []]]);
});

function ports(): { port: CollectorPort; send(message: unknown): void; replies: CollectorReply[]; closed: () => boolean } {
  const listeners: ((message: unknown) => void)[] = [];
  const replies: CollectorReply[] = [];
  let closed = false;
  return {
    port: {
      postMessage: (message) => replies.push(message),
      disconnect: () => (closed = true),
      onMessage: { addListener: (listener) => listeners.push(listener) },
      onDisconnect: { addListener: () => undefined },
    },
    send: (message) => {
      for (const listener of listeners) listener(message);
    },
    replies,
    closed: () => closed,
  };
}

test("the collector's port holds chunks until save, and refuses a chunk past its limits or a message that doesn't read", async () => {
  const saved: { posts: PreparedPost[]; options: PostSaveOptions; key: string }[] = [];
  const save = (posts: PreparedPost[], options: PostSaveOptions, key: string): Promise<PostsSaved> => {
    saved.push({ posts, options, key });
    return Promise.resolve({ status: "saved", saved: posts.length, existing: 0 });
  };
  const learned: unknown[] = [];
  const learn = (pattern: unknown) => {
    learned.push(pattern);
    return Promise.resolve();
  };

  const good = ports();
  serveCollector(good.port, PAGE, save, learn);
  good.send({ type: "posts", posts: [post(0), post(1, { permalink: "https://evil.example/a/status/1" })] });
  good.send({ type: "posts", posts: [post(2)] });
  good.send({ type: "save", key: "k1", tags: ["read"], page: "https://evil.example/" });
  await expect.poll(() => good.replies.at(-1)?.type).toBe("saved");
  expect(good.replies.slice(0, 2)).toEqual([
    { type: "held", count: 2 },
    { type: "held", count: 3 },
  ]);
  expect(saved[0]?.posts.map((each) => each.details.author.handle)).toEqual(["user0", "user2"]);
  // The page comes from the port's sender, and a field the message adds is dropped.
  expect(saved[0]?.options).toEqual({ tags: ["read"] });
  expect(saved[0]?.key).toBe("k1");

  expect(learned).toEqual([]);

  const taught = ports();
  serveCollector(taught.port, PAGE, save, learn);
  taught.send({ type: "posts", posts: [post(3)] });
  taught.send({ type: "save", key: "k2", pattern: { path: [{ tag: "article", attributes: [["data-testid", "tweet"]], extra: 1 }] } });
  await expect.poll(() => taught.replies.at(-1)?.type).toBe("saved");
  expect(learned).toEqual([{ path: [{ tag: "article", attributes: [["data-testid", "tweet"]] }] }]);

  const unchecked = ports();
  serveCollector(unchecked.port, PAGE, save, learn);
  unchecked.send({ type: "posts", posts: [post(4)] });
  unchecked.send({ type: "save", key: "k3", pattern: { path: [{ tag: "div", attributes: [["class", "x1"]] }] } });
  await expect.poll(() => unchecked.replies.at(-1)).toEqual({ type: "saved", result: { status: "saved", saved: 1, existing: 0 } });
  expect(saved.at(-1)?.posts.map((each) => each.details.author.handle)).toEqual(["user4"]);
  expect(learned).toHaveLength(1);

  for (const message of [
    { type: "posts", posts: Array.from({ length: POSTS_CHUNK + 1 }, (_, i) => post(i)) },
    { type: "save", key: "k4", tags: "read" },
    { type: "save" },
    { type: "save", key: "k".repeat(65) },
    { type: "other" },
    null,
  ]) {
    const refused = ports();
    serveCollector(refused.port, PAGE, save, learn);
    refused.send(message);
    expect(refused.replies).toEqual([{ type: "refused" }]);
    expect(refused.closed()).toBe(true);
  }

  const many = ports();
  serveCollector(many.port, PAGE, save, learn);
  for (let i = 0; i <= SAVE_POSTS_LIMIT / POSTS_CHUNK; i++) many.send({ type: "posts", posts: Array.from({ length: POSTS_CHUNK }, (_, j) => post(i * POSTS_CHUNK + j)) });
  expect(many.replies.at(-1)).toEqual({ type: "refused" });
  many.send({ type: "save", key: "k5" });
  expect(saved).toHaveLength(3);
  expect(learned).toHaveLength(1);
});

test("a save sent again with its key answers with what the first one wrote, not with every post already saved", async () => {
  const opened_ = await store();
  const posts = preparePosts([post(0), post(1), post(2)], PAGE);
  const first = await savePosts(opened_, posts, { newCollection: "Kept" }, Date.now(), "key-1");
  if (first === "missing") throw new Error("missing");
  expect(first.saved).toBe(3);
  const before = await savedBefore(opened_, "key-1");
  expect(before).toEqual({ status: "saved", saved: 3, existing: 0, collection: "Kept", done: { group: first.stored.groups[0]?.id, action: first.stored.groups[0]?.action } });
  expect(await savedBefore(opened_, "key-2")).toBeUndefined();
  const again = await savePosts(opened_, posts, {}, Date.now(), "key-2");
  expect(again).toMatchObject({ saved: 0, existing: 3 });
  expect(await savedBefore(opened_, "key-2")).toEqual({ status: "saved", saved: 0, existing: 3 });
});
