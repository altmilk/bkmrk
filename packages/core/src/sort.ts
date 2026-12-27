import type { Id } from "./id.ts";
import type { Bookmark } from "./records.ts";
import { siteOf } from "./search.ts";
import { stampTime } from "./stamp.ts";

/**
 * Every order breaks ties by save time, newest first, then by id. The search
 * engine's `Sort` (`packages/search-engine/crate/src/collect.rs`) and
 * `compareListed` must order the same way.
 */
export type ListSort = "best" | "newest" | "oldest" | "changed" | "title" | "site";

export const LIST_SORTS: readonly ListSort[] = ["best", "newest", "oldest", "changed", "title", "site"];

export function isListSort(value: unknown): value is ListSort {
  return LIST_SORTS.includes(value as ListSort);
}

export const TITLE_KEY_LENGTH = 100;

/**
 * Compatibility-decomposes the title, drops combining marks and case, and
 * collapses whitespace, so "Éclair" and "eclair" share a key. Keys compare by
 * code point, which no locale changes. A change here needs a new
 * `SEARCH_TOKENIZER`.
 */
export function titleKey(title: string): string {
  const folded = title.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/gu, " ").trim();
  let end = 0;
  let points = 0;
  for (const point of folded) {
    if (points === TITLE_KEY_LENGTH) break;
    end += point.length;
    points++;
  }
  return folded.slice(0, end);
}

/** Orders strings by code point, as UTF-8 bytes order. */
export function compareCodePoints(a: string, b: string): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x !== y) return pointOrder(x) - pointOrder(y);
  }
  return a.length - b.length;
}

/** Moves surrogates above the rest of the Basic Multilingual Plane, where the code points they encode sort. */
function pointOrder(unit: number): number {
  if (unit < 0xd800) return unit;
  return unit < 0xe000 ? unit + 0x2000 : unit - 0x800;
}

function indexed(time: number): number {
  return Number.isFinite(time) && time > 0 ? Math.floor(time) : 0;
}

export interface SortFields {
  id: Id;
  created: number;
  changed: number;
  title: string;
  site: string;
}

export function sortFields(bookmark: Bookmark): SortFields {
  return { id: bookmark.id, created: indexed(bookmark.createdAt), changed: indexed(stampTime(bookmark.changed)), title: titleKey(bookmark.title), site: siteOf(bookmark.address) };
}

function byKey(a: string, b: string): number {
  if (a === "" || b === "") return (a === "" ? 1 : 0) - (b === "" ? 1 : 0);
  return compareCodePoints(a, b);
}

function newest(a: SortFields, b: SortFields): number {
  return b.created - a.created || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

export function compareListed(sort: ListSort): (a: SortFields, b: SortFields) => number {
  switch (sort) {
    case "best":
    case "newest":
      return newest;
    case "oldest":
      return (a, b) => newest(b, a);
    case "changed":
      return (a, b) => b.changed - a.changed || newest(a, b);
    case "title":
      return (a, b) => byKey(a.title, b.title) || newest(a, b);
    case "site":
      return (a, b) => byKey(a.site, b.site) || newest(a, b);
  }
}

export function sortListed<T extends Bookmark>(bookmarks: readonly T[], sort: ListSort): T[] {
  const keyed = bookmarks.map((bookmark) => ({ bookmark, fields: sortFields(bookmark) }));
  const compare = compareListed(sort);
  keyed.sort((a, b) => compare(a.fields, b.fields));
  return keyed.map(({ bookmark }) => bookmark);
}
