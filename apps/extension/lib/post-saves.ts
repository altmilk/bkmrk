// Saving many posts at once. The background checks every post with
// `prepareDetails` against the page's own address, so a post whose address is
// on another site never lands, and writes the bookmarks and their details in
// one transaction and one group.
import { checkPattern, collectionNameTaken, type Actor, type PostPattern, isLive, nextDetails, normalizeAddress, normalizeName, normalizeTag, postTitle, prepareDetails, savedBookmark, type Change, type Id, type PostDetails, type Stored } from "@bkmrk/core";
import type { IndexedDbStore } from "@bkmrk/storage";
import { POSTS_CHUNK, SAVE_KEY_LENGTH, type CollectorReply } from "./posts-protocol.ts";
import { isPostSaveOptions, type PostSaveOptions, type PostsSaved } from "./protocol.ts";

const USER: Actor = { type: "user" };

export const SAVE_POSTS_LIMIT = 2_000;
/** In UTF-16 code units of the posts written as JSON. */
export const SAVE_POSTS_LENGTH = 16 * 1024 * 1024;

export interface PreparedPost {
  address: string;
  details: PostDetails;
}

export function preparePosts(found: readonly unknown[], page: string): PreparedPost[] {
  const seen = new Set<string>();
  const posts: PreparedPost[] = [];
  for (const item of found.slice(0, SAVE_POSTS_LIMIT)) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const details = prepareDetails({ ...item, type: "post" }, page);
    if (details?.type !== "post") continue;
    const address = normalizeAddress(details.permalink);
    if (address === undefined || seen.has(address)) continue;
    seen.add(address);
    posts.push({ address, details });
  }
  return posts;
}

function tagsOf(options: PostSaveOptions): string[] {
  const tags = new Set<string>();
  for (const tag of options.tags ?? []) {
    try {
      tags.add(normalizeTag(tag.toWellFormed()));
    } catch {
      // A tag that doesn't normalize is left out.
    }
  }
  return [...tags];
}

export function countSaved(store: IndexedDbStore, posts: readonly PreparedPost[]): Promise<number> {
  return store.read(async (reader) => {
    let saved = 0;
    for (const post of posts) if (savedBookmark(await reader.bookmarksAt(post.address)) !== undefined) saved++;
    return saved;
  });
}

/**
 * Saves each of `posts` that no live bookmark has, in one transaction and one
 * group. A post already saved stays as it is, except that text the page had
 * cut off is replaced when this read shows it whole. `before` runs with the
 * write's group just before the write.
 */
export async function savePosts(
  store: IndexedDbStore,
  posts: readonly PreparedPost[],
  options: PostSaveOptions,
  now: number,
  key?: string,
  before?: (group: Id) => Promise<void>,
): Promise<{ saved: number; existing: number; collection?: string; stored: Stored & { detailed: Id[] } } | "missing"> {
  const tags = tagsOf(options);
  let named: string | undefined;
  if (options.newCollection !== undefined) {
    try {
      named = normalizeName(options.newCollection.toWellFormed());
    } catch {
      named = undefined;
    }
  }
  // Bookmarks that hold one of these posts with text the page had cut off.
  const held = await store.read(async (reader) => {
    const ids: Id[] = [];
    for (const post of posts) if (post.details.truncated !== true) {
      const found = savedBookmark(await reader.bookmarksAt(post.address));
      if (found !== undefined) ids.push(found.id);
    }
    return ids;
  });
  const cut = new Set((await store.details(held)).flatMap((row) => (row !== undefined && row.details.type === "post" && row.details.truncated === true ? [row.id] : [])));
  const folder = options.collection ?? store.newId();
  let saved = 0;
  let existing = 0;
  let collection: string | undefined;
  let missing = false;
  const group = store.newId();
  await before?.(group);
  const stored = await store.applyStaged(
    async (reader) => {
      const changes: Change[] = [];
      const details = new Map<Id, PostDetails>();
      saved = existing = 0;
      collection = undefined;
      missing = false;
      if (options.collection !== undefined) {
        const chosen = await reader.get("collection", options.collection);
        if (chosen === undefined || !isLive(chosen)) {
          missing = true;
          return { changes, staged: new Map() };
        }
        collection = chosen.name;
      }
      const into = options.collection !== undefined || named !== undefined;
      for (const post of posts) {
        const before = savedBookmark(await reader.bookmarksAt(post.address));
        if (before !== undefined) {
          existing++;
          if (cut.has(before.id)) details.set(before.id, nextDetails(post.details, undefined, now) as PostDetails);
          continue;
        }
        const id = store.newId();
        changes.push({
          kind: "bookmark",
          type: "create",
          id,
          set: { address: post.address, title: postTitle(post.details) },
          ...((tags.length > 0 || into) && { add: { ...(tags.length > 0 && { tags }), ...(into && { collections: [folder] }) } }),
        });
        details.set(id, nextDetails(post.details, undefined, now) as PostDetails);
      }
      saved = changes.length;
      if (saved > 0 && named !== undefined) {
        const collections = await reader.collections();
        collection = named;
        for (let n = 2; collectionNameTaken(collections, null, collection, folder); n++) collection = `${named} (${n})`;
        changes.unshift({ kind: "collection", type: "create", id: folder, set: { name: collection, parent: null } });
      }
      return { changes, staged: new Map(), details };
    },
    // No page text is staged under this session, so the write reads none.
    `posts:${store.newId()}`,
    { actor: USER, group },
    key === undefined
      ? undefined
      : {
          key: receiptKey(key),
          value: (): SaveReceipt => (missing ? { status: "missing" } : { status: "saved", saved, existing, ...(saved > 0 && collection !== undefined && { collection }), ...(saved > 0 && { group }) }),
        },
  );
  if (missing) return "missing";
  return { saved, existing, ...(saved > 0 && collection !== undefined && { collection }), stored };
}

type SaveReceipt = { status: "saved"; saved: number; existing: number; collection?: string; group?: Id } | { status: "missing" };

function receiptKey(key: string): string {
  return `posts:${key}`;
}

/** What the save with `key` did; receipts are kept for an hour. */
export async function savedBefore(store: IndexedDbStore, key: string): Promise<PostsSaved | undefined> {
  const kept = (await store.receipt(receiptKey(key))) as SaveReceipt | undefined;
  if (kept === undefined) return undefined;
  if (kept.status === "missing") return kept;
  const { group, ...result } = kept;
  const info = group === undefined ? undefined : await store.db.groups.get(group);
  return { ...result, ...(info !== undefined && info.depth === 0 && { done: { group: info.id, action: info.action } }) };
}

export interface CollectorPort {
  postMessage(message: CollectorReply): void;
  disconnect(): void;
  onMessage: { addListener(listener: (message: unknown) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
}

/**
 * Serves one collector's port: holds its chunks until `save`, then saves the
 * posts that pass their checks. A port past the limits, or with a message that
 * doesn't read, is refused and closed, and nothing is written.
 */
export function serveCollector(
  port: CollectorPort,
  page: string,
  save: (posts: PreparedPost[], options: PostSaveOptions, key: string) => Promise<PostsSaved>,
  learn: (pattern: PostPattern) => Promise<void>,
): void {
  let held: unknown[] = [];
  let length = 0;
  let closed = false;
  const refuse = () => {
    closed = true;
    held = [];
    port.postMessage({ type: "refused" });
    port.disconnect();
  };
  port.onDisconnect.addListener(() => {
    closed = true;
    held = [];
  });
  port.onMessage.addListener((message) => {
    if (closed) return;
    const { type, posts, key } = (typeof message === "object" && message !== null ? message : {}) as Record<string, unknown>;
    if (type === "posts" && Array.isArray(posts) && posts.length <= POSTS_CHUNK) {
      length += JSON.stringify(posts).length;
      held.push(...(posts as unknown[]));
      if (held.length > SAVE_POSTS_LIMIT || length > SAVE_POSTS_LENGTH) refuse();
      else port.postMessage({ type: "held", count: held.length });
      return;
    }
    if (type !== "save" || !isPostSaveOptions(message) || typeof key !== "string" || key === "" || key.length > SAVE_KEY_LENGTH) {
      refuse();
      return;
    }
    closed = true;
    const prepared = preparePosts(held, page);
    held = [];
    const { tags, collection, newCollection, pattern } = message as PostSaveOptions & { pattern?: unknown };
    const options: PostSaveOptions = { ...(tags !== undefined && { tags }), ...(collection !== undefined && { collection }), ...(newCollection !== undefined && { newCollection }) };
    // A pattern that fails its checks isn't stored; the posts it found still save.
    const taught = pattern === undefined ? undefined : checkPattern(pattern);
    (prepared.length === 0 ? Promise.resolve<PostsSaved>({ status: "none" }) : save(prepared, options, key))
      // Stored only once the background kept posts it found.
      .then(async (result) => {
        if (taught !== undefined && result.status === "saved") await learn(taught);
        return result;
      })
      .then((result) => port.postMessage({ type: "saved", result }))
      .catch((error: unknown) => {
        console.error("saving collected posts failed:", error);
        port.disconnect();
      });
  });
}
