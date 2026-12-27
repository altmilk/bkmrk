import { descendants } from "./collections.ts";
import { authorKey, DETAILS_TYPES, type DetailsType } from "./details.ts";
import { isId, type Id } from "./id.ts";
import { wellFormed } from "./page-text.ts";
import { searchWords } from "./search.ts";

/**
 * Which bookmarks a search lists besides the ones its words match.
 * - `collections` names live collections, and with `descendants`, any inside them.
 * - `site` matches subdomains too, but a one-label site such as `localhost`
 *   matches only itself.
 * - `saved` and `changed` run from `after` (inclusive) to `before` (exclusive),
 *   in milliseconds since the Unix epoch.
 * - `words` matches the last word as a prefix with `prefix`.
 * - `link` reads the bookmark's link state on this device.
 * - `price` and `rating` include `min` and `max` unless `exclusive`.
 * - `and` of no filters matches everything, and `or` of none matches nothing.
 */
export type Filter =
  | { type: "all" }
  | { type: "tag"; tag: string }
  | { type: "collections"; ids: Id[]; descendants: boolean }
  | { type: "site"; site: string }
  | { type: "archived" }
  | { type: "starred" }
  | { type: "unfiled" }
  | { type: "hasText" }
  | { type: "hasNotes" }
  | { type: "hasTags" }
  | { type: "hasDetails" }
  | { type: "kind"; kind: DetailsType }
  | { type: "author"; author: string }
  | { type: "price" | "rating"; min?: number; max?: number; exclusive: boolean }
  | { type: "saved"; after?: number; before?: number }
  | { type: "changed"; after?: number; before?: number }
  | { type: "words"; query: string; prefix: boolean }
  | { type: "link"; status: LinkFilterStatus }
  | { type: "and"; filters: Filter[] }
  | { type: "or"; filters: Filter[] }
  | { type: "not"; filter: Filter };

/**
 * A `Filter` resolved against the live collection tree, as the search engine
 * takes it: `collections` names every collection it matches, and `unfiled` is
 * `not` of every live collection.
 */
export type EngineFilter =
  | { type: "all" }
  | { type: "none" }
  | { type: "tag"; tag: string }
  | { type: "collections"; ids: Id[] }
  | { type: "site"; site: string }
  | { type: "archived" }
  | { type: "starred" }
  | { type: "hasText" }
  | { type: "hasNotes" }
  | { type: "hasTags" }
  | { type: "hasDetails" }
  | { type: "kind"; kind: DetailsType }
  | { type: "author"; author: string }
  | { type: "price" | "rating"; min?: number; max?: number; exclusive: boolean }
  | { type: "saved"; after?: number; before?: number }
  | { type: "changed"; after?: number; before?: number }
  | { type: "words"; words: string[]; prefix: boolean }
  | { type: "ids"; ids: Id[] }
  | { type: "and"; filters: EngineFilter[] }
  | { type: "or"; filters: EngineFilter[] }
  | { type: "not"; filter: EngineFilter };

export type LinkFilterStatus = "broken" | "moved";

/** `cut` names the states whose list stopped at its limit. */
export type LinkSets = Readonly<Record<LinkFilterStatus, readonly Id[]>> & { readonly cut?: readonly LinkFilterStatus[] };

export const FILTER_DEPTH = 16;
export const FILTER_NODES = 1_000;
export const FILTER_COLLECTIONS = 10_000;
const STRING_LENGTH = 2_048;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const hasOnly = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).every((key) => keys.includes(key));
const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= STRING_LENGTH && wellFormed(value) === value;
const isTime = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** Returns `undefined` for anything but exactly a filter's shape within the limits. The result shares no objects with `value`. */
export function parseFilter(value: unknown): Filter | undefined {
  let nodes = 0;
  const parse = (value: unknown, depth: number): Filter | undefined => {
    if (!isObject(value) || depth > FILTER_DEPTH || ++nodes > FILTER_NODES) return undefined;
    switch (value["type"]) {
      case "all":
      case "archived":
      case "starred":
      case "unfiled":
      case "hasText":
      case "hasNotes":
      case "hasTags":
      case "hasDetails":
        return hasOnly(value, ["type"]) ? { type: value["type"] } : undefined;
      case "kind": {
        const kind = DETAILS_TYPES.find((type) => type === value["kind"]);
        return hasOnly(value, ["type", "kind"]) && kind !== undefined ? { type: "kind", kind } : undefined;
      }
      case "price":
      case "rating": {
        const { min, max, exclusive } = value;
        if (!hasOnly(value, ["type", "min", "max", "exclusive"]) || typeof exclusive !== "boolean" || (min !== undefined && !isTime(min)) || (max !== undefined && !isTime(max))) return undefined;
        return { type: value["type"], exclusive, ...(min !== undefined && { min }), ...(max !== undefined && { max }) };
      }
      case "words": {
        const { query, prefix } = value;
        return hasOnly(value, ["type", "query", "prefix"]) && isText(query) && typeof prefix === "boolean" ? { type: "words", query, prefix } : undefined;
      }
      case "tag":
        return hasOnly(value, ["type", "tag"]) && isText(value["tag"]) ? { type: "tag", tag: value["tag"] } : undefined;
      case "link":
        return hasOnly(value, ["type", "status"]) && (value["status"] === "broken" || value["status"] === "moved") ? { type: "link", status: value["status"] } : undefined;
      case "author":
        return hasOnly(value, ["type", "author"]) && isText(value["author"]) && authorKey(value["author"]) === value["author"] ? { type: "author", author: value["author"] } : undefined;
      case "site":
        return hasOnly(value, ["type", "site"]) && isText(value["site"]) ? { type: "site", site: value["site"] } : undefined;
      case "collections": {
        const { ids, descendants } = value;
        if (!hasOnly(value, ["type", "ids", "descendants"]) || typeof descendants !== "boolean" || !Array.isArray(ids) || ids.length > FILTER_COLLECTIONS) return undefined;
        return ids.every(isId) ? { type: "collections", ids: [...ids], descendants } : undefined;
      }
      case "saved":
      case "changed": {
        const { after, before } = value;
        if (!hasOnly(value, ["type", "after", "before"]) || (after !== undefined && !isTime(after)) || (before !== undefined && !isTime(before))) return undefined;
        return { type: value["type"], ...(after !== undefined && { after }), ...(before !== undefined && { before }) };
      }
      case "and":
      case "or": {
        const { filters } = value;
        if (!hasOnly(value, ["type", "filters"]) || !Array.isArray(filters)) return undefined;
        const parsed: Filter[] = [];
        for (const filter of filters) {
          const one = parse(filter, depth + 1);
          if (one === undefined) return undefined;
          parsed.push(one);
        }
        return { type: value["type"], filters: parsed };
      }
      case "not": {
        if (!hasOnly(value, ["type", "filter"])) return undefined;
        const filter = parse(value["filter"], depth + 1);
        return filter && { type: "not", filter };
      }
      default:
        return undefined;
    }
  };
  return parse(value, 1);
}

/** Without `links`, a `link` filter matches nothing. */
export function resolveFilter(filter: Filter, parents: ReadonlyMap<Id, Id | null>, links?: LinkSets): EngineFilter {
  switch (filter.type) {
    case "collections": {
      const live = filter.ids.filter((id) => parents.has(id));
      const ids = filter.descendants ? new Set(live.flatMap((id) => descendants(parents, id))) : new Set(live);
      return ids.size === 0 ? { type: "none" } : { type: "collections", ids: [...ids] };
    }
    case "unfiled":
      return parents.size === 0 ? { type: "all" } : { type: "not", filter: { type: "collections", ids: [...parents.keys()] } };
    case "and":
    case "or":
      return { type: filter.type, filters: filter.filters.map((one) => resolveFilter(one, parents, links)) };
    case "not":
      return { type: "not", filter: resolveFilter(filter.filter, parents, links) };
    case "link": {
      const ids = links?.[filter.status] ?? [];
      return ids.length === 0 ? { type: "none" } : { type: "ids", ids: [...ids] };
    }
    case "words": {
      const found = searchWords(filter.query);
      if (found === undefined) return { type: "none" };
      return found.words.length === 0 ? { type: "all" } : { type: "words", words: found.words, prefix: filter.prefix };
    }
    default:
      return filter;
  }
}

export function hasLinkFilter(filter: Filter): boolean {
  switch (filter.type) {
    case "link":
      return true;
    case "and":
    case "or":
      return filter.filters.some(hasLinkFilter);
    case "not":
      return hasLinkFilter(filter.filter);
    default:
      return false;
  }
}

export interface Facets {
  id: Id;
  archived: boolean;
  starred: boolean;
  tags: readonly string[];
  collections: readonly Id[];
  site: string;
  created: number;
  changed: number;
  hasNotes: boolean;
  /** Absent when the caller doesn't know; a `hasText` filter then throws. */
  hasText?: boolean;
}

const within = (time: number, after: number | undefined, before: number | undefined) => (after === undefined || time >= after) && (before === undefined || time < before);

/** Must match the same bookmarks as the search engine. */
export function filterTest(filter: EngineFilter): (facets: Facets) => boolean {
  switch (filter.type) {
    case "all":
      return () => true;
    case "none":
      return () => false;
    case "tag":
      return (facets) => facets.tags.includes(filter.tag);
    case "collections": {
      const ids = new Set(filter.ids);
      return (facets) => facets.collections.some((id) => ids.has(id));
    }
    case "site": {
      const below = filter.site.includes(".") ? `.${filter.site}` : undefined;
      return (facets) => facets.site === filter.site || (below !== undefined && facets.site.endsWith(below));
    }
    case "archived":
      return (facets) => facets.archived;
    case "starred":
      return (facets) => facets.starred;
    case "hasText":
      return (facets) => {
        if (facets.hasText === undefined) throw new Error("a hasText filter needs to know whether the bookmark has page text");
        return facets.hasText;
      };
    case "hasNotes":
      return (facets) => facets.hasNotes;
    case "hasTags":
      return (facets) => facets.tags.length > 0;
    case "words":
    case "hasDetails":
    case "kind":
    case "author":
    case "price":
    case "rating":
      return () => {
        throw new Error(`a ${filter.type} filter needs the search index`);
      };
    case "saved":
      return (facets) => within(facets.created, filter.after, filter.before);
    case "changed":
      return (facets) => within(facets.changed, filter.after, filter.before);
    case "ids": {
      const ids = new Set(filter.ids);
      return (facets) => ids.has(facets.id);
    }
    case "and": {
      const tests = filter.filters.map(filterTest);
      return (facets) => tests.every((test) => test(facets));
    }
    case "or": {
      const tests = filter.filters.map(filterTest);
      return (facets) => tests.some((test) => test(facets));
    }
    case "not": {
      const test = filterTest(filter.filter);
      return (facets) => !test(facets);
    }
  }
}
