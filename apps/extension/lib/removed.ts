import { isCreated, isLive, stampTime, TEXT_KEPT_MS, type Bookmark, type Change, type Id, type Stamp, type Store } from "@bkmrk/core";
import type { IndexedDbStore } from "@bkmrk/storage";
import type { RemovedView, Request, Result } from "./protocol.ts";

export const REMOVED_PAGE = 200;

function view(bookmark: Bookmark, text: "kept" | "erased" | "none", savedAgain: boolean): RemovedView {
  const removed = bookmark.removed as Stamp;
  return {
    id: bookmark.id,
    address: bookmark.address,
    title: bookmark.title,
    notes: bookmark.notes,
    removedAt: stampTime(removed),
    ...(text === "kept" ? bookmark.deletedWithText !== undefined && { textUntil: stampTime(bookmark.deletedWithText) + TEXT_KEPT_MS } : { text }),
    ...(savedAgain && { savedAgain: true }),
  };
}

/**
 * Lists removed bookmarks from the records, since the search index holds none.
 * A bookmark has page text when the log entry `stamps.text` names set text that
 * isn't erased.
 */
export async function removedPage(store: IndexedDbStore, message: Extract<Request, { type: "removed" }>): Promise<Result<typeof message>> {
  const bookmarks = store.db.bookmarks;
  const limit = Math.min(Math.max(message.limit, 1), REMOVED_PAGE);
  const needle = message.query?.trim().toLowerCase() ?? "";
  const removed = (bookmark: Bookmark) => bookmark.deleted && isCreated(bookmark);
  const range = message.before === undefined ? bookmarks.orderBy("removed") : bookmarks.where("removed").below(message.before);
  const found = await range
    .reverse()
    .filter((bookmark) => removed(bookmark) && (needle === "" || [bookmark.title, bookmark.address, bookmark.notes].some((text) => text.toLowerCase().includes(needle))))
    .limit(limit + 1)
    .toArray();
  const total = await bookmarks.orderBy("removed").filter(removed).count();
  const page = found.slice(0, limit);
  const stamps = page.flatMap((bookmark) => (bookmark.stamps.text !== undefined ? [bookmark.stamps.text] : []));
  const entries = new Map((await store.db.log.bulkGet(stamps)).flatMap((entry) => (entry === undefined ? [] : [[entry.stamp, entry] as const])));
  const textOf = (bookmark: Bookmark): "kept" | "erased" | "none" => {
    const entry = bookmark.stamps.text === undefined ? undefined : entries.get(bookmark.stamps.text);
    if (entry === undefined) return "none";
    if (entry.erased) return "erased";
    const text = (entry.op as { set?: { text?: unknown } }).set?.text;
    return typeof text === "string" && text !== "" && bookmark.deletedWithText !== undefined ? "kept" : "none";
  };
  const items = await Promise.all(
    page.map(async (bookmark) => {
      const holders = await bookmarks.where("address").equals(bookmark.address).toArray();
      return view(bookmark, textOf(bookmark), holders.some((holder) => holder.id !== bookmark.id && isLive(holder)));
    }),
  );
  const last = found[limit - 1];
  return { items, total, ...(found.length > limit && last !== undefined && { next: last.removed as string }) };
}

export async function restoreRemoved(store: Store, ids: readonly Id[]): Promise<{ stored: Awaited<ReturnType<Store["applyPlanned"]>>; taken: Id[] }> {
  const taken: Id[] = [];
  const stored = await store.applyPlanned(
    async (reader) => {
      taken.length = 0;
      const changes: Change[] = [];
      const claimed = new Set<string>();
      for (const id of new Set(ids)) {
        const bookmark = await reader.get("bookmark", id);
        if (bookmark === undefined || !bookmark.deleted || !isCreated(bookmark)) continue;
        const holders = await reader.bookmarksAt(bookmark.address);
        if (claimed.has(bookmark.address) || holders.some((holder) => holder.id !== id && isLive(holder))) {
          taken.push(id);
          continue;
        }
        claimed.add(bookmark.address);
        changes.push({ kind: "bookmark", type: "restore", id });
      }
      return changes;
    },
    { actor: { type: "user" } },
  );
  return { stored, taken };
}
