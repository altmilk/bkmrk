import { collectionParents, isStarred, prepareDetails, stampTime, type Bookmark, type BookmarkDetails, type Collection, type Id, type LinkView } from "@bkmrk/core";
import type { BookmarkView, RuleLink, SuggestedTag } from "./contract.ts";
import { kindsOf } from "./kinds.ts";

/**
 * Returns the view a rule receives of a bookmark. `collections` must hold every
 * collection record, since paths come from it. Prepares `details` again, since
 * the read times and earlier price `nextDetails` adds can take stored ones past
 * `DETAILS_MAX_LENGTH`.
 */
export function bookmarkView(bookmark: Bookmark, text: string, collections: readonly Collection[], details?: BookmarkDetails, suggestedTags: readonly SuggestedTag[] = [], link?: LinkView): BookmarkView {
  const url = new URL(bookmark.address);
  const paths = collectionPaths(collections);
  const prepared = details === undefined ? undefined : prepareDetails(details);
  return {
    id: bookmark.id,
    address: bookmark.address,
    origin: url.origin,
    protocol: url.protocol,
    host: url.host,
    hostname: url.hostname,
    port: url.port,
    pathname: url.pathname,
    search: url.search,
    hash: url.hash,
    params: [...url.searchParams],
    title: bookmark.title,
    notes: bookmark.notes,
    tags: [...bookmark.tags].sort(),
    collections: bookmark.collections
      .map((id) => paths.get(id))
      .filter((path) => path !== undefined)
      .map((path) => [...path])
      .sort(comparePaths),
    text,
    archived: bookmark.archived,
    starred: isStarred(bookmark),
    savedAt: bookmark.createdAt,
    changedAt: stampTime(bookmark.changed),
    type: prepared?.type ?? null,
    kinds: kindsOf(prepared?.type ?? null),
    details: prepared ?? null,
    suggestedTags: suggestedTags.map(({ tag, score }) => ({ tag, score })),
    link: ruleLink(link),
  };
}

function ruleLink(link: LinkView | undefined): RuleLink | null {
  if (link === undefined || link.status === "unchecked" || link.checkedAt === undefined) return null;
  return { status: link.status, checkedAt: link.checkedAt, ...(link.finalAddress !== undefined && { finalAddress: link.finalAddress }) };
}

export function collectionPaths(collections: readonly Collection[]): Map<Id, string[]> {
  const parents = collectionParents(collections);
  const byId = new Map(collections.map((collection) => [collection.id, collection]));
  const paths = new Map<Id, string[]>();
  const pathOf = (id: Id): string[] => {
    const known = paths.get(id);
    if (known !== undefined) return known;
    const parent = parents.get(id) ?? null;
    const path = [...(parent === null ? [] : pathOf(parent)), (byId.get(id) as Collection).name];
    paths.set(id, path);
    return path;
  };
  for (const id of parents.keys()) pathOf(id);
  return paths;
}

function comparePaths(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i] as string;
    const y = b[i] as string;
    if (x !== y) return x < y ? -1 : 1;
  }
  return a.length - b.length;
}
