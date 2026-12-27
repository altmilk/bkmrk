import { collectionParents, foldName, hostSite, isLive, MAX_COLLECTION_DEPTH, normalizeTag, type Bookmark, type Change, type Collection, type Id, type RecordReader } from "@bkmrk/core";
import type { ProposedChanges } from "./contract.ts";

export interface PlannedRun {
  bookmark: Id;
  changes: ProposedChanges;
}

/** Why `planChanges` left out a bookmark's changes. `other-site`: its new address is on another site and the plan has `sameHost`. */
export type Skip = { bookmark: Id; reason: "removed" | "address-taken" | "too-deep" | "other-site" };

/** A bookmark whose new address is on another site, as `hostSite` compares them. `from` and `to` are host names. */
export interface Move {
  bookmark: Id;
  from: string;
  to: string;
}

export interface Plan {
  /** Core changes in the order they apply: each new collection before the first update that adds a bookmark to it. */
  changes: Change[];
  skipped: Skip[];
  moved: Move[];
}

function hostOf(address: string): string {
  return new URL(address).hostname;
}

/**
 * Turns the changes rules proposed into core `Change`s. A collection path
 * matches live collections ignoring case: an exact name first, else the
 * smallest id. Adding to a path creates each missing collection once per batch;
 * removing from a missing path changes nothing. Changes `applyChanges` would
 * reject are left out, so the rest of the batch still applies.
 *
 * `claimed` holds the new addresses of a batch planned in parts, and gains this
 * part's. With `sameHost`, changes that move a bookmark to another site are left
 * out; otherwise `moved` lists them.
 */
export async function planChanges(reader: RecordReader, runs: readonly PlannedRun[], newId: () => Id, claimed = new Set<string>(), options: { sameHost?: boolean } = {}): Promise<Plan> {
  const collections = new CollectionTree(await reader.collections(), newId);
  const changes: Change[] = [];
  const skipped: Skip[] = [];
  const moved: Move[] = [];

  for (const { bookmark: id, changes: proposed } of runs) {
    const bookmark = await reader.get("bookmark", id);
    if (bookmark === undefined || !isLive(bookmark)) {
      skipped.push({ bookmark: id, reason: "removed" });
      continue;
    }
    if (proposed.remove === true) {
      changes.push({ kind: "bookmark", type: "delete", id });
      continue;
    }
    if ((proposed.addCollections ?? []).some((path) => !collections.fits(path))) {
      skipped.push({ bookmark: id, reason: "too-deep" });
      continue;
    }
    const { address } = proposed;
    let move: Move | undefined;
    if (address !== undefined && address !== bookmark.address) {
      const [from, to] = [hostOf(bookmark.address), hostOf(address)];
      if (hostSite(from) !== hostSite(to)) {
        if (options.sameHost === true) {
          skipped.push({ bookmark: id, reason: "other-site" });
          continue;
        }
        move = { bookmark: id, from, to };
      }
      const others = (await reader.bookmarksAt(address)).filter((other) => other.id !== id && isLive(other));
      if (others.length > 0 || claimed.has(address)) {
        skipped.push({ bookmark: id, reason: "address-taken" });
        continue;
      }
      claimed.add(address);
    }

    const set: { title?: string; notes?: string; address?: string; archived?: boolean; starred?: boolean } = {};
    if (proposed.title !== undefined) set.title = proposed.title;
    if (proposed.notes !== undefined) set.notes = proposed.notes;
    if (address !== undefined) set.address = address;
    if (proposed.archived !== undefined) set.archived = proposed.archived;
    if (proposed.starred !== undefined) set.starred = proposed.starred;
    const addCollections = (proposed.addCollections ?? []).map((path) => collections.resolve(path, changes));
    const removeCollections = (proposed.removeCollections ?? []).flatMap((path) => collections.find(path) ?? []);
    const add = { ...(proposed.addTags && { tags: proposed.addTags }), ...(addCollections.length > 0 && { collections: addCollections }) };
    const removeTags = (proposed.removeTags ?? []).flatMap((tag) => heldTags(bookmark, tag));
    const remove = { ...(removeTags.length > 0 && { tags: removeTags }), ...(removeCollections.length > 0 && { collections: removeCollections }) };
    if (Object.keys(set).length + Object.keys(add).length + Object.keys(remove).length === 0) continue;
    changes.push({ kind: "bookmark", type: "update", id, set, add, remove });
    if (move !== undefined) moved.push(move);
  }
  return { changes, skipped, moved };
}

/** Falls back to tags that normalize to `tag`, since another device can store one such as `News`. */
function heldTags(bookmark: Bookmark, tag: string): string[] {
  if (bookmark.tags.includes(tag)) return [tag];
  return bookmark.tags.filter((held) => {
    try {
      return normalizeTag(held) === tag;
    } catch {
      return false;
    }
  });
}

class CollectionTree {
  readonly #children = new Map<string, { id: Id; name: string; folded: string }[]>();
  /** Each live collection's stored parent, which a merge can leave deeper than the tree shows it. */
  readonly #stored = new Map<Id, Id | null>();
  readonly #depths = new Map<Id, number>();
  readonly #newId: () => Id;

  constructor(collections: readonly Collection[], newId: () => Id) {
    this.#newId = newId;
    for (const collection of collections) if (isLive(collection)) this.#stored.set(collection.id, collection.parent);
    const parents = collectionParents(collections);
    for (const collection of collections) {
      if (!parents.has(collection.id)) continue;
      this.#add(parents.get(collection.id) ?? null, collection.id, collection.name);
    }
    for (const list of this.#children.values()) list.sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  find(path: readonly string[]): Id | undefined {
    let parent: Id | null = null;
    for (const name of path) {
      const child: Id | undefined = this.#child(parent, name);
      if (child === undefined) return undefined;
      parent = child;
    }
    return parent ?? undefined;
  }

  fits(path: readonly string[]): boolean {
    let parent: Id | null = null;
    for (const [i, name] of path.entries()) {
      const child = this.#child(parent, name);
      if (child === undefined) return (parent === null ? 0 : this.#depth(parent)) + path.length - i <= MAX_COLLECTION_DEPTH;
      parent = child;
    }
    return true;
  }

  resolve(path: readonly string[], changes: Change[]): Id {
    let parent: Id | null = null;
    for (const name of path) {
      let child = this.#child(parent, name);
      if (child === undefined) {
        child = this.#newId();
        changes.push({ kind: "collection", type: "create", id: child, set: { name, parent } });
        this.#add(parent, child, name);
        this.#depths.set(child, (parent === null ? 0 : this.#depth(parent)) + 1);
      }
      parent = child;
    }
    return parent as Id;
  }

  #depth(id: Id): number {
    const known = this.#depths.get(id);
    if (known !== undefined) return known;
    const seen = new Set<Id>();
    let depth = 0;
    for (let at: Id | null | undefined = id; at !== null && at !== undefined && this.#stored.has(at) && !seen.has(at) && depth <= MAX_COLLECTION_DEPTH; depth++) {
      seen.add(at);
      at = this.#stored.get(at);
    }
    this.#depths.set(id, depth);
    return depth;
  }

  #child(parent: Id | null, name: string): Id | undefined {
    const children = this.#children.get(parent ?? "") ?? [];
    const folded = foldName(name);
    return (children.find((child) => child.name === name) ?? children.find((child) => child.folded === folded))?.id;
  }

  #add(parent: Id | null, id: Id, name: string): void {
    const key = parent ?? "";
    const list = this.#children.get(key) ?? [];
    list.push({ id, name, folded: foldName(name) });
    this.#children.set(key, list);
  }
}
