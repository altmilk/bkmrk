import type { Id } from "./id.ts";
import { isLive, type Collection } from "./records.ts";

/**
 * Local changes never nest collections deeper, imports merge deeper folders
 * into their ancestor at this depth, and `collectionParents` shows a deeper
 * collection merged from another device at this depth.
 */
export const MAX_COLLECTION_DEPTH = 32;

/**
 * Returns the parent each live collection shows under, `null` at the top
 * level. Moves made on two devices can merge into a cycle or a tree that is too
 * deep. In a cycle, the member with the smallest id is top-level; a collection
 * past `MAX_COLLECTION_DEPTH` shows beside its ancestor at that depth. Devices
 * that hold the same records get the same tree.
 */
export function collectionParents(collections: Iterable<Collection>): Map<Id, Id | null> {
  const parents = new Map<Id, Id | null>();
  for (const collection of collections) {
    if (isLive(collection)) parents.set(collection.id, collection.parent);
  }
  for (const [id, parent] of parents) {
    if (parent !== null && !parents.has(parent)) parents.set(id, null);
  }

  // Each collection has at most one parent, so cycles don't share members,
  // and a walk from any collection ends at a root, a finished collection, or
  // a cycle it entered.
  const finished = new Set<Id>();
  for (const start of parents.keys()) {
    const path: Id[] = [];
    const onPath = new Set<Id>();
    let node: Id | null = start;
    while (node !== null && !finished.has(node) && !onPath.has(node)) {
      path.push(node);
      onPath.add(node);
      node = parents.get(node) ?? null;
    }
    if (node !== null && onPath.has(node)) {
      const cycle = path.slice(path.indexOf(node));
      parents.set(cycle.reduce((least, id) => (id < least ? id : least)), null);
    }
    for (const id of path) finished.add(id);
  }

  const children = childrenOf(parents);
  const queue: Id[] = [];
  const depth = new Map<Id, number>();
  for (const [id, parent] of parents) {
    if (parent === null) {
      queue.push(id);
      depth.set(id, 1);
    }
  }
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i] as Id;
    const at = depth.get(id) as number;
    for (const child of children.get(id) ?? []) {
      if (at >= MAX_COLLECTION_DEPTH) parents.set(child, parents.get(id) ?? null);
      depth.set(child, Math.min(at + 1, MAX_COLLECTION_DEPTH));
      queue.push(child);
    }
  }
  return parents;
}

export function descendants(parents: ReadonlyMap<Id, Id | null>, id: Id): Id[] {
  const children = childrenOf(parents);
  const found = [id];
  for (let i = 0; i < found.length; i++) {
    for (const child of children.get(found[i] as Id) ?? []) found.push(child);
  }
  return found;
}

function childrenOf(parents: ReadonlyMap<Id, Id | null>): Map<Id, Id[]> {
  const children = new Map<Id, Id[]>();
  for (const [child, parent] of parents) {
    if (parent === null) continue;
    const siblings = children.get(parent);
    if (siblings === undefined) children.set(parent, [child]);
    else siblings.push(child);
  }
  return children;
}
