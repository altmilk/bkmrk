import { normalizeAddress } from "./address.ts";
import { detailsAuthors, detailsText, type BookmarkDetails } from "./details.ts";
import type { Facets } from "./filter.ts";
import type { Id } from "./id.ts";
import { mediaStars } from "./media.ts";
import { entityStars } from "./entity.ts";
import { parseArxivId, parseDoi } from "./paper.ts";
import { unicodeHost } from "./punycode.ts";
import { isLive, isStarred, type Bookmark } from "./records.ts";
import { titleKey } from "./sort.ts";
import { stampTime } from "./stamp.ts";

/**
 * The version of the rules that turn bookmarks and queries into terms. An
 * index built under another version is rebuilt.
 */
export const SEARCH_TOKENIZER = 4;

/** What the search index holds for one live bookmark. The text fields hold terms separated by spaces. */
export interface SearchDocument {
  id: Id;
  /** Milliseconds since the Unix epoch. */
  created: number;
  changed: number;
  archived: boolean;
  starred: boolean;
  textMark: number;
  title: string;
  /**
   * The address without its scheme and a leading `www.`, with percent-escapes
   * decoded, followed by its host in Unicode when the host has Punycode labels.
   */
  address: string;
  notes: string;
  tagText: string;
  text: string;
  tags: string[];
  collections: Id[];
  site: string;
  titleKey: string;
  details: string;
  kind: string;
  authors: string[];
  /** -1 when the details hold none. The price ignores its currency; the rating is on a scale of 0 to 5. */
  price: number;
  rating: number;
}

/** Every word must match, the last as a prefix when `prefix` is set. No words match every bookmark. */
export interface SearchWords {
  words: string[];
  prefix: boolean;
}

/** 0 for empty text; otherwise a number from its length and 32-bit FNV-1a hash, to detect changed text. */
export function textMark(text: string): number {
  if (text === "") return 0;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return text.length * 2 ** 32 + (hash >>> 0);
}

// Han, Hiragana, and Katakana text has no spaces between words, so each of
// their characters is a term; a query of several characters matches them in any order.
const UNSPACED = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}`;
const WORDS = new RegExp(String.raw`[${UNSPACED}]|(?:(?![${UNSPACED}])[\p{L}\p{N}\p{M}])+`, "gu");

function terms(text: string): string[] {
  const found: string[] = [];
  for (const [term] of text.matchAll(WORDS)) {
    for (const piece of term.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().split(/\s+/)) if (piece !== "") found.push(piece);
  }
  return found;
}

export function searchTerms(text: string): string {
  return terms(text).join(" ");
}

function addressText(text: string): string {
  const rest = text.replace(/^https?:\/\//i, "").replace(/^www\./i, "");
  try {
    return decodeURIComponent(rest);
  } catch {
    return rest;
  }
}

function addressWords(address: string): string {
  const text = addressText(address);
  const host = URL.canParse(address) ? unicodeHost(new URL(address).hostname) : undefined;
  return host === undefined ? text : `${text} ${host}`;
}

/** Drops a leading `www.` only when at least two labels follow it, so `www.com` stays `www.com`. */
export function hostSite(hostname: string): string {
  const host = hostname.replace(/\.$/, "");
  return /^www\.[^.]+\.[^.]/.test(host) ? host.slice(4) : host;
}

export function siteOf(address: string): string {
  return URL.canParse(address) ? hostSite(new URL(address).hostname) : "";
}

/**
 * Prepares a query piece the way stored addresses and paper ids are held: DOIs
 * and arXiv ids lose their prefixes, and addresses go through
 * `normalizeAddress` and read in Unicode, so partly typed hosts match.
 */
function queryText(piece: string): string {
  const id = parseDoi(piece) ?? parseArxivId(piece);
  if (id !== undefined) return id;
  const address = normalizeAddress(piece);
  if (address === undefined) return addressText(piece);
  const { hostname } = new URL(address);
  const text = addressText(address);
  const host = unicodeHost(hostname);
  return host === undefined ? text : text.replace(hostname.replace(/^www\./, ""), host.replace(/^www\./, ""));
}

const ADDRESS_PREFIXES = new Set(["http", "https", "www"]);

/**
 * The words a search for `query` looks for: `undefined` when it has characters
 * but no words, which matches nothing; no words for an empty query, which
 * matches every bookmark. `http`, `https`, and `www` are dropped unless they
 * are all there is.
 */
export function searchWords(query: string): SearchWords | undefined {
  if (query.trim() === "") return { words: [], prefix: false };
  const kept = query
    .split(/\s+/)
    .map(queryText)
    .filter((piece) => !terms(piece).every((term) => ADDRESS_PREFIXES.has(term)));
  const words = terms(kept.join(" "));
  const found = words.length > 0 ? words : terms(query);
  const last = new Map(found.map((word, i) => [word, i]));
  const unique = found.filter((word, i) => last.get(word) === i);
  return unique.length > 0 ? { words: unique, prefix: true } : undefined;
}

export interface MatchedTerms {
  whole: string[];
  prefixes: string[];
}

export function matchSpans(text: string, matched: MatchedTerms): [start: number, end: number][] {
  const whole = new Set(matched.whole);
  const { prefixes } = matched;
  const spans: [number, number][] = [];
  if (whole.size === 0 && prefixes.length === 0) return spans;
  for (const match of text.matchAll(WORDS)) {
    if (terms(match[0]).some((term) => whole.has(term) || prefixes.some((prefix) => term.startsWith(prefix)))) spans.push([match.index, match.index + match[0].length]);
  }
  return spans;
}

export function bookmarkFacets(bookmark: Bookmark): Facets {
  return {
    id: bookmark.id,
    archived: bookmark.archived,
    starred: isStarred(bookmark),
    tags: bookmark.tags,
    collections: bookmark.collections,
    site: siteOf(bookmark.address),
    created: bookmark.createdAt,
    changed: stampTime(bookmark.changed),
    hasNotes: terms(bookmark.notes).length > 0,
  };
}

export function searchDocument(bookmark: Bookmark, text: string, details?: BookmarkDetails): SearchDocument | undefined {
  if (!isLive(bookmark)) return undefined;
  return {
    id: bookmark.id,
    created: bookmark.createdAt,
    changed: stampTime(bookmark.changed),
    archived: bookmark.archived,
    starred: isStarred(bookmark),
    textMark: textMark(text),
    title: searchTerms(bookmark.title),
    address: searchTerms(addressWords(bookmark.address)),
    notes: searchTerms(bookmark.notes),
    tagText: searchTerms(bookmark.tags.join(" ")),
    text: searchTerms(text),
    tags: [...bookmark.tags],
    collections: [...bookmark.collections],
    site: siteOf(bookmark.address),
    titleKey: titleKey(bookmark.title),
    details: details === undefined ? "" : searchTerms(detailsText(details)),
    kind: details?.type ?? "",
    authors: details === undefined ? [] : detailsAuthors(details),
    price: details?.type === "product" ? (details.price?.amount ?? -1) : -1,
    rating: details?.type === "product" || details?.type === "recipe" ? (details.rating?.value ?? -1) : details?.type === "book" || details?.type === "movie" ? (mediaStars(details) ?? -1) : details?.type === "place" || details?.type === "app" ? (entityStars(details) ?? -1) : -1,
  };
}
