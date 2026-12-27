import type { CollectionProblem, CollectionRow } from "./source.ts";

export const COLLECTION_PROBLEMS: Record<CollectionProblem, string> = {
  invalid: "Names are at most 200 characters.",
  taken: "Another collection there has this name.",
  missing: "That collection no longer exists.",
  cycle: "A collection can't go inside itself.",
  "too-deep": "Collections nest at most 32 deep.",
};

export interface TreeEntry {
  collection: CollectionRow;
  depth: number;
  path: string[];
  /** Whether a collection shows inside this one. */
  parent: boolean;
}

const byName = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/** Matches `MAX_COLLECTION_DEPTH` in core. A deeper collection shows beside its ancestor at this depth. */
const MAX_DEPTH = 32;

/**
 * Orders collections depth first, siblings by name; one whose parent isn't
 * listed shows at the top level. Walks without recursion, so any depth orders.
 */
export function treeOrder(collections: readonly CollectionRow[]): TreeEntry[] {
  const ids = new Set(collections.map((collection) => collection.id));
  const children = new Map<string | null, CollectionRow[]>();
  for (const collection of collections) {
    const parent = collection.parent !== null && ids.has(collection.parent) ? collection.parent : null;
    const siblings = children.get(parent);
    if (siblings === undefined) children.set(parent, [collection]);
    else siblings.push(collection);
  }
  for (const siblings of children.values()) siblings.sort((a, b) => byName.compare(a.name, b.name) || (a.id < b.id ? -1 : 1));
  const result: TreeEntry[] = [];
  const visited = new Set<string>();
  const pending: { collection: CollectionRow; container: TreeEntry | undefined }[] = [];
  const push = (parent: string | null, container: TreeEntry | undefined) => {
    const inside = children.get(parent) ?? [];
    for (let i = inside.length - 1; i >= 0; i--) pending.push({ collection: inside[i] as CollectionRow, container });
  };
  push(null, undefined);
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { collection, container } = next;
    // Parents from `collectionParents` form no cycle; this guards against any that slips through.
    if (visited.has(collection.id)) continue;
    visited.add(collection.id);
    const entry: TreeEntry = { collection, depth: container === undefined ? 0 : container.depth + 1, path: [...(container?.path ?? []), collection.name], parent: false };
    if (container !== undefined) container.parent = true;
    result.push(entry);
    push(collection.id, entry.depth + 1 < MAX_DEPTH ? entry : container);
  }
  return result;
}

export function within(collections: readonly CollectionRow[], id: string): Set<string> {
  const children = new Map<string, string[]>();
  for (const collection of collections) {
    if (collection.parent === null) continue;
    const siblings = children.get(collection.parent);
    if (siblings === undefined) children.set(collection.parent, [collection.id]);
    else siblings.push(collection.id);
  }
  const found = new Set([id]);
  for (const at of found) for (const child of children.get(at) ?? []) found.add(child);
  return found;
}

/** Lowercases a tag and collapses its whitespace, as the background stores a typed tag. */
export function typedTag(text: string): string {
  return text.normalize("NFC").replace(/\s+/gu, " ").trim().toLowerCase().normalize("NFC");
}
