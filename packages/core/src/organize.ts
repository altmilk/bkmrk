import { collectionParents } from "./collections.ts";
import type { Id } from "./id.ts";
import type { Change } from "./ops.ts";
import { isLive, isStarred, normalizeName, normalizeTag, type Bookmark, type Collection, type SavedFilter } from "./records.ts";

export type BulkAction =
  | { type: "addTag"; tag: string }
  | { type: "removeTag"; tag: string }
  | { type: "addToCollection"; collection: Id }
  | { type: "removeFromCollection"; collection: Id }
  | { type: "archive" }
  | { type: "unarchive" }
  | { type: "star" }
  | { type: "unstar" }
  | { type: "addNote"; text: string }
  | { type: "remove" };

/**
 * Returns the changes that apply `action`, skipping bookmarks that aren't live
 * or wouldn't change. `removeTag` removes the tag as given where a bookmark has
 * it, and its normalized form elsewhere, as a local remove does.
 */
export function bulkChanges(bookmarks: readonly (Bookmark | undefined)[], action: BulkAction): Change[] {
  const changes: Change[] = [];
  const seen = new Set<Id>();
  const tag = action.type === "addTag" ? normalizeTag(action.tag) : undefined;
  for (const bookmark of bookmarks) {
    if (bookmark === undefined || !isLive(bookmark) || seen.has(bookmark.id)) continue;
    seen.add(bookmark.id);
    const { id } = bookmark;
    switch (action.type) {
      case "addTag":
        if (!bookmark.tags.includes(tag as string)) changes.push({ kind: "bookmark", type: "update", id, add: { tags: [tag as string] } });
        break;
      case "removeTag":
        if (hasTag(bookmark, action.tag)) changes.push({ kind: "bookmark", type: "update", id, remove: { tags: [action.tag] } });
        break;
      case "addToCollection":
        if (!bookmark.collections.includes(action.collection)) {
          changes.push({ kind: "bookmark", type: "update", id, add: { collections: [action.collection] } });
        }
        break;
      case "removeFromCollection":
        if (bookmark.collections.includes(action.collection)) {
          changes.push({ kind: "bookmark", type: "update", id, remove: { collections: [action.collection] } });
        }
        break;
      case "archive":
      case "unarchive": {
        const archived = action.type === "archive";
        if (bookmark.archived !== archived) changes.push({ kind: "bookmark", type: "update", id, set: { archived } });
        break;
      }
      case "star":
      case "unstar": {
        const starred = action.type === "star";
        if (isStarred(bookmark) !== starred) changes.push({ kind: "bookmark", type: "update", id, set: { starred } });
        break;
      }
      case "addNote": {
        const notes = appendedNote(bookmark.notes, action.text);
        if (notes !== bookmark.notes) changes.push({ kind: "bookmark", type: "update", id, set: { notes } });
        break;
      }
      case "remove":
        changes.push({ kind: "bookmark", type: "delete", id });
        break;
    }
  }
  return changes;
}

export function appendedNote(note: string, added: string): string {
  if (added.trim() === "") return note;
  const text = added.replace(/\s+$/u, "");
  const kept = note.replace(/\s+$/u, "");
  return kept === "" ? text : `${kept}\n\n${text}`;
}

function hasTag(bookmark: Bookmark, tag: string): boolean {
  if (bookmark.tags.includes(tag)) return true;
  try {
    return bookmark.tags.includes(normalizeTag(tag));
  } catch {
    return false;
  }
}

export function renameTagChanges(bookmarks: readonly Bookmark[], from: string, to: string): Change[] {
  const target = normalizeTag(to);
  if (target === from) return [];
  // A local remove names the tag in its normalized form too, so a remove of
  // `from` and an add of `target` in one update conflict when they normalize alike.
  const together = normalizeTag(from) !== target;
  return bookmarks
    .filter((bookmark) => isLive(bookmark) && bookmark.tags.includes(from))
    .flatMap((bookmark): Change[] =>
      together
        ? [{ kind: "bookmark", type: "update", id: bookmark.id, remove: { tags: [from] }, add: { tags: [target] } }]
        : [
            { kind: "bookmark", type: "update", id: bookmark.id, remove: { tags: [from] } },
            { kind: "bookmark", type: "update", id: bookmark.id, add: { tags: [target] } },
          ],
    );
}

export function removeTagChanges(bookmarks: readonly Bookmark[], tag: string): Change[] {
  return bookmarks
    .filter((bookmark) => isLive(bookmark) && bookmark.tags.includes(tag))
    .map((bookmark) => ({ kind: "bookmark", type: "update", id: bookmark.id, remove: { tags: [tag] } }));
}

/**
 * Returns the changes that delete a collection, or `undefined` when it isn't
 * live. Its bookmarks stay, and the collections inside it move to its parent.
 * One whose name is taken there gets the deleted collection's name added: Notes
 * in Projects becomes "Notes (Projects)".
 */
export function deleteCollectionChanges(id: Id, collections: readonly Collection[], members: readonly Bookmark[]): Change[] | undefined {
  const parents = collectionParents(collections);
  if (!parents.has(id)) return undefined;
  const parent = parents.get(id) ?? null;
  const deleted = collections.find((collection) => collection.id === id) as Collection;
  const taken = new Set(
    collections.filter((collection) => collection.id !== id && parents.has(collection.id) && parents.get(collection.id) === parent).map((collection) => foldName(collection.name)),
  );
  const changes: Change[] = [];
  for (const child of collections) {
    if (!parents.has(child.id) || parents.get(child.id) !== id) continue;
    const name = taken.has(foldName(child.name)) ? freeName(child.name, deleted.name, taken) : undefined;
    taken.add(foldName(name ?? child.name));
    changes.push({ kind: "collection", type: "update", id: child.id, set: name === undefined ? { parent } : { parent, name } });
  }
  for (const bookmark of members) {
    if (isLive(bookmark) && bookmark.collections.includes(id)) {
      changes.push({ kind: "bookmark", type: "update", id: bookmark.id, remove: { collections: [id] } });
    }
  }
  changes.push({ kind: "collection", type: "delete", id });
  return changes;
}

/** Compares names normalized and ignoring case. Throws when `name` isn't valid. */
export function collectionNameTaken(collections: readonly Collection[], parent: Id | null, name: string, except?: Id): boolean {
  const wanted = normalizeName(name).toLowerCase();
  const parents = collectionParents(collections);
  return collections.some(
    (collection) => collection.id !== except && parents.has(collection.id) && parents.get(collection.id) === parent && foldName(collection.name) === wanted,
  );
}

/** Compares names normalized and ignoring case. Throws when `name` isn't valid. */
export function savedSearchNameTaken(filters: readonly SavedFilter[], name: string, except?: Id): boolean {
  const wanted = normalizeName(name).toLowerCase();
  return filters.some((filter) => filter.id !== except && isLive(filter) && foldName(filter.name) === wanted);
}

const MAX_NAME = 200;
const MAX_FROM = 50;

function freeName(name: string, from: string, taken: ReadonlySet<string>): string {
  const label = cut(from, MAX_FROM);
  for (let n = 1; ; n++) {
    const suffix = ` (${n === 1 ? label : `${label} ${n}`})`;
    const candidate = `${cut(name, MAX_NAME - suffix.length)}${suffix}`;
    if (!taken.has(foldName(candidate))) return candidate;
  }
}

function cut(text: string, length: number): string {
  const head = text.slice(0, length);
  return /[\uD800-\uDBFF]$/.test(head) ? head.slice(0, -1) : head;
}

export function foldName(name: string): string {
  try {
    return normalizeName(name).toLowerCase();
  } catch {
    return name.toLowerCase();
  }
}
