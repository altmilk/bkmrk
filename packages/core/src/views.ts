import type { Filter } from "./filter.ts";
import type { Id } from "./id.ts";

export type LibraryView =
  | { type: "all" }
  | { type: "unfiled" }
  | { type: "archived" }
  | { type: "starred" }
  | { type: "collection"; id: Id }
  | { type: "tag"; tag: string };

/** A tag, the number of bookmarks not archived that have it, and the number of live bookmarks that have it. */
export type TagCount = [tag: string, count: number, total: number];

/**
 * What the manager's sidebar counts. A collection's count includes the
 * collections inside it. `tags` lists the most used by bookmarks not archived
 * first, then the most used by live bookmarks, then by name.
 */
export interface LibraryCounts {
  all: number;
  unfiled: number;
  archived: number;
  starred: number;
  collections: [id: Id, count: number][];
  tags: TagCount[];
}

/** `ids` are unique and in the order asked. Tags and collections come with the most common first, then by tag or id. */
export interface SelectionSummary {
  ids: Id[];
  bookmarks: number;
  archived: number;
  starred: number;
  listed?: number;
  tags: [tag: string, count: number][];
  collections: [id: Id, count: number][];
}

/** `broken` lists the bookmarks whose links this device found broken. */
export type ListedView = LibraryView | { type: "saved"; id: Id } | { type: "broken" };

/** A collection view includes the collections inside it, and lists nothing when the collection isn't live. `unfiled` lists bookmarks in no live collection. */
export function viewFilter(view: LibraryView, options: { archived?: boolean } = {}): Filter {
  const only = (filter: Filter): Filter => (options.archived ? filter : { type: "and", filters: [{ type: "not", filter: { type: "archived" } }, filter] });
  switch (view.type) {
    case "all":
      return options.archived ? { type: "all" } : { type: "not", filter: { type: "archived" } };
    case "unfiled":
      return only({ type: "unfiled" });
    case "archived":
      return { type: "archived" };
    case "starred":
      return only({ type: "starred" });
    case "collection":
      return only({ type: "collections", ids: [view.id], descendants: true });
    case "tag":
      return only({ type: "tag", tag: view.tag });
  }
}
