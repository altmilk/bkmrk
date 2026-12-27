import type { BookmarkDetails } from "@bkmrk/core";
import type { IndexedDbStore } from "@bkmrk/storage";
import type * as StoreBundle from "./store-bundle.ts";

export type WithStore = <A, R>(body: (store: IndexedDbStore, arg: A, bundle: typeof StoreBundle) => Promise<R>, arg: A) => Promise<R>;

export interface SeedCollection {
  name: string;
  /** The `name` of its parent. */
  parent?: string;
}

export interface SeedBookmark {
  address: string;
  title: string;
  notes?: string;
  text?: string;
  details?: BookmarkDetails;
  tags?: string[];
  /** The `name`s of its collections. */
  collections?: string[];
  archived?: boolean;
  starred?: boolean;
  /** Days before now. */
  age?: number;
}

export interface Seeded {
  /** Bookmark ids in `bookmarks` order. */
  bookmarks: string[];
  collections: Record<string, string>;
}

const DAY = 24 * 60 * 60 * 1000;

export function seedLibrary(withStore: WithStore, library: { collections?: SeedCollection[]; bookmarks: SeedBookmark[] }): Promise<Seeded> {
  return withStore(
    async (store, { library, now, day }, { prepareDetails }) => {
      const user = { type: "user" } as const;
      const collections: Record<string, string> = {};
      const collectionChanges = [];
      for (const item of library.collections ?? []) {
        const id = store.newId();
        collections[item.name] = id;
        collectionChanges.push({
          kind: "collection" as const,
          type: "create" as const,
          id,
          set: { name: item.name, parent: item.parent === undefined ? null : (collections[item.parent] as never) },
        });
      }
      if (collectionChanges.length > 0) await store.apply(collectionChanges, { actor: user });
      const bookmarks: string[] = [];
      const changes = library.bookmarks.map((item) => {
        const id = store.newId();
        bookmarks.push(id);
        return {
          kind: "bookmark" as const,
          type: "create" as const,
          id,
          createdAt: now - (item.age ?? 0) * day,
          set: { address: item.address, title: item.title, notes: item.notes ?? "", archived: item.archived ?? false, starred: item.starred ?? false, ...(item.text !== undefined && { text: item.text }) },
          add: { tags: item.tags ?? [], collections: (item.collections ?? []).map((name) => collections[name] as never) },
        };
      });
      for (let i = 0; i < changes.length; i += 500) await store.apply(changes.slice(i, i + 500), { actor: user });
      for (const [i, item] of library.bookmarks.entries()) {
        if (item.details === undefined) continue;
        // An earlier price goes in as an earlier read, which `writeDetails` keeps as `previousPrice`.
        const details = prepareDetails(item.details, item.address);
        if (details === undefined) throw new Error(`the details of ${item.address} don't check`);
        const saved = now - (item.age ?? 0) * day;
        const reads: [unknown, number][] = [];
        if (details.type === "product" && details.previousPrice !== undefined) {
          const { previousPrice: { text, amount, currency, readAt }, ...current } = details;
          reads.push([{ ...current, price: { text, amount }, currency }, readAt]);
        }
        reads.push([details, (details.type === "product" ? details.priceReadAt : details.type === "post" ? details.counts?.readAt : undefined) ?? saved]);
        for (const [read, at] of reads) {
          const written = await store.writeDetails(bookmarks[i] as never, item.address, read as never, at);
          if (!written) throw new Error(`the details of ${item.address} weren't written`);
        }
      }
      return { bookmarks, collections };
    },
    { library, now: Date.now(), day: DAY },
  );
}

export interface LibraryBookmark {
  address: string;
  title: string;
  notes: string;
  tags: string[];
  collections: string[];
  archived: boolean;
  starred: boolean;
  savedAt: number;
  text: string;
}

type LibraryView = { type: string; path?: string; name?: string; tag?: string };

export interface Library {
  collections: string[];
  bookmarks: LibraryBookmark[];
  rules: { name: string; code: string; enabled: boolean; permissions: string[]; trigger: { type: string; everyMinutes?: number; view?: LibraryView } }[];
  searches: { name: string; query: string; view: LibraryView }[];
}

export function readLibrary(withStore: WithStore): Promise<Library> {
  return withStore(async (store) => {
    const live = (record: { deleted: boolean; stamps: { createdAt?: string } }) => record.stamps.createdAt !== undefined && !record.deleted;
    const collections = (await store.db.collections.toArray()).filter(live);
    const byId = new Map(collections.map((collection) => [collection.id, collection]));
    const path = (id: string): string | undefined => {
      const collection = byId.get(id as never);
      if (collection === undefined) return undefined;
      const parent = collection.parent === null ? "" : path(collection.parent);
      return parent === undefined ? undefined : parent === "" ? collection.name : `${parent} / ${collection.name}`;
    };
    const bookmarks = (await store.db.bookmarks.toArray()).filter(live);
    const texts = new Map((await store.textsOf(bookmarks.map((bookmark) => bookmark.id))).map(({ bookmark, text }) => [bookmark.id, text]));
    const filters = (await store.db.filters.toArray()).filter(live);
    const names = new Map(filters.map((filter) => [filter.id as string, filter.name]));
    const view = (shown: { type: string; id?: string; tag?: string }): LibraryView =>
      shown.type === "collection" ? { type: "collection", path: path(shown.id as string) as string } : shown.type === "saved" ? { type: "saved", name: names.get(shown.id as string) as string } : shown;
    return {
      collections: collections.flatMap((collection) => path(collection.id) ?? []).sort(),
      bookmarks: bookmarks
        .map((bookmark) => ({
          address: bookmark.address,
          title: bookmark.title,
          notes: bookmark.notes,
          tags: [...bookmark.tags].sort(),
          collections: bookmark.collections.flatMap((id) => path(id) ?? []).sort(),
          archived: bookmark.archived,
          starred: bookmark.starred === true,
          savedAt: bookmark.createdAt,
          text: texts.get(bookmark.id) ?? "",
        }))
        .sort((a, b) => (a.address < b.address ? -1 : 1)),
      rules: (await store.db.rules.toArray())
        .filter(live)
        .map((rule) => ({
          name: rule.name,
          code: rule.code,
          enabled: rule.enabled,
          permissions: rule.permissions,
          trigger: rule.trigger.type === "schedule" ? { ...rule.trigger, view: view(rule.trigger.view) } : rule.trigger,
        }))
        .sort((a, b) => (a.name < b.name ? -1 : 1)),
      searches: filters.map((filter) => ({ name: filter.name, query: filter.query, view: view(filter.view) })).sort((a, b) => (a.name < b.name ? -1 : 1)),
    };
  }, null);
}
