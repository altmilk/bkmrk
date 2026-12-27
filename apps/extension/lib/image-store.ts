// Extension pages read icons and thumbnails from the `images` table
// themselves, since Chrome's messaging carries only JSON, not Blobs. Only the
// background writes it.
import type { BookmarkImages } from "@bkmrk/ui";
import { DATABASE } from "./protocol.ts";

interface ImageRow {
  id: string;
  icon?: { blob: Blob };
  thumbnail?: { blob: Blob };
}

let opening: Promise<IDBDatabase | undefined> | undefined;

/** `undefined` before the background has made the database; opening never makes it. */
function open(): Promise<IDBDatabase | undefined> {
  opening ??= new Promise((resolve) => {
    const request = indexedDB.open(DATABASE);
    request.onupgradeneeded = () => request.transaction?.abort();
    request.onerror = () => {
      opening = undefined;
      resolve(undefined);
    };
    request.onsuccess = () => {
      const db = request.result;
      // Otherwise this connection would block the background's schema upgrade.
      db.onversionchange = () => {
        db.close();
        opening = undefined;
      };
      if (db.objectStoreNames.contains("images")) resolve(db);
      else {
        db.close();
        opening = undefined;
        resolve(undefined);
      }
    };
  });
  return opening;
}

export async function readImages(ids: readonly string[]): Promise<Map<string, BookmarkImages>> {
  const found = new Map<string, BookmarkImages>();
  const db = await open();
  if (db === undefined || ids.length === 0) return found;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("images");
    const table = transaction.objectStore("images");
    for (const id of ids) {
      const read = table.get(id);
      read.onsuccess = () => {
        const row = read.result as ImageRow | undefined;
        if (row === undefined) return;
        found.set(id, { ...(row.icon !== undefined && { icon: row.icon.blob }), ...(row.thumbnail !== undefined && { thumbnail: row.thumbnail.blob }) });
      };
    }
    transaction.oncomplete = () => resolve(found);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}
