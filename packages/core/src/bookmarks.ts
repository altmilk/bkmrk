import type { Bookmark } from "./records.ts";
import { isLive } from "./records.ts";

/**
 * Picks the bookmark an address is saved as: the live one saved first, the
 * smallest id breaking a tie. Saves on two devices can merge into several live
 * bookmarks with one address.
 */
export function savedBookmark(bookmarks: readonly Bookmark[]): Bookmark | undefined {
  let saved: Bookmark | undefined;
  for (const bookmark of bookmarks) {
    if (!isLive(bookmark)) continue;
    if (saved === undefined || bookmark.createdAt < saved.createdAt || (bookmark.createdAt === saved.createdAt && bookmark.id < saved.id)) {
      saved = bookmark;
    }
  }
  return saved;
}
