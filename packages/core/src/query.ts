import { authorKey, DETAILS_TYPES, parseAmount, type DetailsType } from "./details.ts";
import type { Filter } from "./filter.ts";
import type { Id } from "./id.ts";
import { SHARED_KINDS, typesOf, type Kind } from "./kinds.ts";
import { foldName } from "./organize.ts";
import { hostSite, searchWords, type MatchedTerms } from "./search.ts";
import type { LibraryView } from "./views.ts";
import { viewFilter } from "./views.ts";

export type QueryKey = "tag" | "in" | "site" | "before" | "after" | "on" | "changed" | "is" | "has" | "type" | "kind" | "by" | "price" | "rating";

export const QUERY_KEYS: readonly { key: QueryKey; values?: readonly string[] }[] = [
  { key: "tag" },
  { key: "in" },
  { key: "site" },
  { key: "before" },
  { key: "after" },
  { key: "on" },
  { key: "changed" },
  { key: "is", values: ["archived", "starred", "unfiled", "broken", "moved"] },
  { key: "has", values: ["text", "notes", "tags", "details"] },
  { key: "type", values: DETAILS_TYPES },
  { key: "kind", values: SHARED_KINDS.map(({ kind }) => kind) },
  { key: "by" },
  { key: "price" },
  { key: "rating" },
];

const TYPE_ALIASES: Record<string, DetailsType> = { repo: "repository", gist: "snippet", paste: "snippet", qa: "question", thread: "discussion", film: "movie", tv: "movie" };

function typeName(value: string): string {
  const wanted = value.toLowerCase();
  return Object.hasOwn(TYPE_ALIASES, wanted) ? (TYPE_ALIASES[wanted] as string) : wanted;
}

const KEYS = new Map<string, QueryKey>([...QUERY_KEYS.map(({ key }): [string, QueryKey] => [key, key]), ["collection", "in"]]);

/**
 * A parsed query. Text and values are as typed, without their quotes. `and` and
 * `or` never hold one item or an item of their own type, and `and` holds no
 * empty group.
 */
export type QueryNode =
  | { type: "word"; text: string }
  | { type: "term"; key: QueryKey; value: string }
  | { type: "and"; items: QueryNode[] }
  | { type: "or"; items: QueryNode[] }
  | { type: "not"; item: QueryNode };

/** The deepest nesting of parentheses a query keeps; a deeper `(` is text. */
const MAX_DEPTH = 8;
const MAX_ITEMS = 200;
export const QUERY_TEXT_LIMIT = 4_000;
/** The most distinct search terms a query's words hold, counted as `searchWords` splits them; later words are left out. */
export const QUERY_WORD_LIMIT = 64;

export type QueryCut = "length" | "words" | "items";

export type ParsedQuery = Extract<QueryNode, { type: "and" }> & { cut?: QueryCut[] };

type Token = (
  | { type: "open"; negated: boolean }
  | { type: "close" }
  | { type: "or" }
  | { type: "item"; negated: boolean; node: Extract<QueryNode, { type: "word" | "term" }>; valueStart: number | undefined; unclosed?: true }
) & { start: number; end: number; depth: number };

const isSpace = (char: string | undefined) => char !== undefined && /\s/u.test(char);

function readQuoted(text: string, at: number): { value: string; end: number; closed: boolean } {
  let value = "";
  let i = at + 1;
  while (i < text.length) {
    const char = text[i] as string;
    if (char === "\\" && (text[i + 1] === '"' || text[i + 1] === "\\")) {
      value += text[i + 1];
      i += 2;
    } else if (char === '"') {
      return { value, end: i + 1, closed: true };
    } else {
      value += char;
      i++;
    }
  }
  return { value, end: i, closed: false };
}

function readBare(text: string, at: number, depth: number): number {
  let i = at;
  while (i < text.length && !isSpace(text[i]) && !(depth > 0 && text[i] === ")")) i++;
  return i;
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    if (isSpace(text[i])) {
      i++;
      continue;
    }
    const start = i;
    if (text[i] === ")" && depth > 0) {
      depth--;
      tokens.push({ type: "close", start, end: i + 1, depth });
      i++;
      continue;
    }
    const negated = text[i] === "-" && i + 1 < text.length && !isSpace(text[i + 1]);
    const body = negated ? i + 1 : i;
    if (text[body] === "(" && depth < MAX_DEPTH) {
      tokens.push({ type: "open", negated, start, end: body + 1, depth });
      depth++;
      i = body + 1;
      continue;
    }
    const key = /^([A-Za-z]+):/.exec(text.slice(body, body + 12))?.[1];
    const known = key === undefined ? undefined : KEYS.get(key.toLowerCase());
    if (known !== undefined && key !== undefined) {
      const valueStart = body + key.length + 1;
      const quoted = text[valueStart] === '"' ? readQuoted(text, valueStart) : undefined;
      const end = quoted?.end ?? readBare(text, valueStart, depth);
      const unclosed = quoted !== undefined && !quoted.closed;
      tokens.push({ type: "item", negated, node: { type: "term", key: known, value: quoted?.value ?? text.slice(valueStart, end) }, start, end, depth, valueStart, ...(unclosed && { unclosed }) });
      i = end;
      continue;
    }
    if (text[body] === '"') {
      const quoted = readQuoted(text, body);
      tokens.push({ type: "item", negated, node: { type: "word", text: quoted.value }, start, end: quoted.end, depth, valueStart: undefined, ...(!quoted.closed && { unclosed: true as const }) });
      i = quoted.end;
      continue;
    }
    const end = readBare(text, body, depth);
    const piece = text.slice(body, end);
    if (piece === "OR" && !negated) tokens.push({ type: "or", start, end, depth });
    else tokens.push({ type: "item", negated, node: { type: "word", text: piece }, start, end, depth, valueStart: undefined });
    i = end;
  }
  return tokens;
}

function and(items: QueryNode[]): QueryNode {
  const flat = items.flatMap((item) => (item.type === "and" ? item.items : [item]));
  return flat.length === 1 ? (flat[0] as QueryNode) : { type: "and", items: flat };
}

function or(items: QueryNode[]): QueryNode {
  const flat = items.flatMap((item) => (item.type === "or" ? item.items : [item]));
  return flat.length === 1 ? (flat[0] as QueryNode) : { type: "or", items: flat };
}

function capWords(items: readonly QueryNode[]): { items: QueryNode[]; cut: boolean } {
  const seen = new Set<string>();
  let cut = false;
  const cap = (node: QueryNode): QueryNode | undefined => {
    switch (node.type) {
      case "term":
        return node;
      case "word": {
        const found = searchWords(node.text)?.words ?? [];
        if (seen.size + found.filter((word) => !seen.has(word)).length <= QUERY_WORD_LIMIT) {
          for (const word of found) seen.add(word);
          return node;
        }
        cut = true;
        const kept: string[] = [];
        for (const word of found) {
          if (!seen.has(word) && seen.size >= QUERY_WORD_LIMIT) break;
          seen.add(word);
          kept.push(word);
        }
        return kept.length === 0 ? undefined : { type: "word", text: kept.join(" ") };
      }
      case "and":
      case "or": {
        const kept = node.items.flatMap((item) => cap(item) ?? []);
        if (kept.length === 0) return undefined;
        return node.type === "and" ? and(kept) : or(kept);
      }
      case "not": {
        const item = cap(node.item);
        return item === undefined ? undefined : { type: "not", item };
      }
    }
  };
  return { items: items.flatMap((item) => cap(item) ?? []).flatMap((item) => (item.type === "and" ? item.items : [item])), cut };
}

/**
 * Parses a query: words and filters (`key:value`), all of which must match.
 * `OR` binds tighter than the space between items, so `tag:a OR tag:b kite` is
 * `(tag:a OR tag:b) kite`. A leading `-` negates a word, a filter, or a group.
 * Double quotes keep spaces, and `\"` and `\\` inside them stand for `"` and `\`.
 *
 * Any text parses. A `key:` the query doesn't know is a word, so addresses and
 * `node:fs` search as text. A stray `)`, `OR`, or `-` is ignored, and an
 * unclosed `(` ends with the text. `cut` says what the limits left out.
 */
export function parseQuery(text: string): ParsedQuery {
  const cuts: QueryCut[] = [];
  let read = text;
  if (read.length > QUERY_TEXT_LIMIT) {
    read = read.slice(0, QUERY_TEXT_LIMIT);
    if (/[\uD800-\uDBFF]$/.test(read)) read = read.slice(0, -1);
    cuts.push("length");
  }
  const tokens = tokenize(read);
  let at = 0;
  let kept = 0;

  const unary = (): QueryNode | undefined => {
    const token = tokens[at++] as Token;
    if (token.type === "open") {
      const inner = sequence(true);
      if (inner.length === 0) return undefined;
      const node = and(inner);
      return token.negated ? { type: "not", item: node } : node;
    }
    if (token.type !== "item" || (!token.negated && token.node.type === "word" && token.node.text === "-" && token.end - token.start === 1)) return undefined;
    if (++kept > MAX_ITEMS) {
      if (!cuts.includes("items")) cuts.push("items");
      return undefined;
    }
    return token.negated ? { type: "not", item: token.node } : token.node;
  };

  const sequence = (inGroup: boolean): QueryNode[] => {
    const items: QueryNode[] = [];
    while (at < tokens.length) {
      const token = tokens[at] as Token;
      if (token.type === "close") {
        at++;
        if (inGroup) return items;
        continue;
      }
      if (token.type === "or") {
        at++;
        continue;
      }
      const chain: QueryNode[] = [];
      const first = unary();
      if (first !== undefined) chain.push(first);
      while (tokens[at]?.type === "or") {
        while (tokens[at]?.type === "or") at++;
        const next = tokens[at];
        if (next === undefined || next.type === "close") break;
        const item = unary();
        if (item !== undefined) chain.push(item);
      }
      if (chain.length > 0) items.push(or(chain));
    }
    return items;
  };

  const capped = capWords(sequence(false));
  if (capped.cut) cuts.push("words");
  return { type: "and", items: capped.items, ...(cuts.length > 0 && { cut: cuts }) };
}

const QUOTED_WORD = /[\s"()]|^-|^$/u;
const QUOTED_VALUE = /[\s"()]/u;

function quote(text: string): string {
  return `"${text.replace(/[\\"]/g, (char) => `\\${char}`)}"`;
}

function renderWord(text: string): string {
  const key = /^([A-Za-z]+):/.exec(text)?.[1];
  const reads = QUOTED_WORD.test(text) || text === "OR" || (key !== undefined && KEYS.has(key.toLowerCase()));
  return reads ? quote(text) : text;
}

export function queryTerm(key: QueryKey, value: string): string {
  return `${key}:${value === "" || !QUOTED_VALUE.test(value) ? value : quote(value)}`;
}

export function renderQuery(node: QueryNode): string {
  switch (node.type) {
    case "word":
      return renderWord(node.text);
    case "term":
      return queryTerm(node.key, node.value);
    case "and":
      return node.items.map(renderQuery).join(" ");
    case "or":
      return node.items.map((item) => (item.type === "and" ? `(${renderQuery(item)})` : renderQuery(item))).join(" OR ");
    case "not":
      return node.item.type === "word" || node.item.type === "term" ? `-${renderQuery(node.item)}` : `-(${renderQuery(node.item)})`;
  }
}

export function joinQueries(first: string, second: string): string {
  return renderQuery(and([parseQuery(first), parseQuery(second)].flatMap((node) => node.items)));
}

/** The word or filter at position `cursor`. A position right after one is in it. */
export function queryTermAt(
  text: string,
  cursor: number,
): { node: Extract<QueryNode, { type: "word" | "term" }>; negated: boolean; start: number; end: number; valueStart: number | undefined } | undefined {
  for (const token of tokenize(text)) {
    if (token.type === "item" && token.start <= cursor && cursor <= token.end) return { node: token.node, negated: token.negated, start: token.start, end: token.end, valueStart: token.valueStart };
  }
  return undefined;
}

/** A piece of a query with its position. `depth` is the number of groups it is inside, and `unclosed` marks quotes that don't close. */
export type QueryPiece =
  | { type: "open" | "close" | "or"; start: number; end: number; depth: number }
  | { type: "item"; node: Extract<QueryNode, { type: "word" | "term" }>; negated: boolean; start: number; end: number; depth: number; valueStart: number | undefined; unclosed?: true };

export function queryPieces(text: string): QueryPiece[] {
  return tokenize(text).map((token) => (token.type === "open" ? { type: "open", start: token.start, end: token.end, depth: token.depth } : token));
}

export function queryProblems(text: string, now: number, collections: readonly QueryCollection[]): string[] {
  return compileQuery(parseQuery(text), { now, collections }).problems;
}

export function queryHas(node: QueryNode, key: QueryKey): boolean {
  switch (node.type) {
    case "word":
      return false;
    case "term":
      return node.key === key && node.value !== "";
    case "and":
    case "or":
      return node.items.some((item) => queryHas(item, key));
    case "not":
      return queryHas(node.item, key);
  }
}

/** Local dates and times. `month` counts from 0; `time` carries fields out of range over as `Date` does. */
export interface Calendar {
  time(year: number, month: number, day: number, hours?: number, minutes?: number, seconds?: number, ms?: number): number;
  parts(time: number): { year: number; month: number; day: number; hours: number; minutes: number; seconds: number; ms: number };
}

export const LOCAL_CALENDAR: Calendar = {
  time(year, month, day, hours = 0, minutes = 0, seconds = 0, ms = 0) {
    const date = new Date(2000, 0, 1);
    date.setFullYear(year, month, day);
    date.setHours(hours, minutes, seconds, ms);
    return date.getTime();
  },
  parts(time) {
    const date = new Date(time);
    return { year: date.getFullYear(), month: date.getMonth(), day: date.getDate(), hours: date.getHours(), minutes: date.getMinutes(), seconds: date.getSeconds(), ms: date.getMilliseconds() };
  },
};

/**
 * The months a summary counts saves by, from January 1970 through the month
 * after `now`'s. `starts` has one more item than `labels`: the end of the last
 * month. A label is written as `on:` reads it (`2025-02`), so `on:` with it
 * lists what its month counts.
 */
export function savedMonths(calendar: Calendar, now: number): { starts: number[]; labels: string[] } {
  const { year, month } = calendar.parts(now);
  const starts: number[] = [];
  const labels: string[] = [];
  for (let at = 1970 * 12; at <= year * 12 + month + 2; at++) {
    const [y, m] = [Math.floor(at / 12), at % 12];
    starts.push(calendar.time(y, m, 1));
    labels.push(`${y}-${String(m + 1).padStart(2, "0")}`);
  }
  return { starts, labels: labels.slice(0, -1) };
}

export interface QueryCollection {
  id: Id;
  name: string;
  parent: Id | null;
}

export interface QueryContext {
  now: number;
  calendar?: Calendar;
  collections?: readonly QueryCollection[];
  /** With `false`, every word matches whole words, as a saved search's do; defaults to `true`. */
  prefix?: boolean;
}

/**
 * What a query searches for. `words` holds the words that rank the matches:
 * those that aren't negated or alternatives of an `OR`. `filter` holds the rest.
 * `problems` has a line for each filter that doesn't apply and for what the
 * parser left out. `archived` is set by an `is:archived` that isn't negated.
 */
export interface CompiledQuery {
  words: string;
  prefix: boolean;
  filter: Filter;
  problems: string[];
  archived: boolean;
}

const daysIn = (year: number, month: number) => [31, (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month] as number;

type DateValue = { start: number; end: number } | { since: number };

function readDate(value: string, calendar: Calendar, now: number): DateValue | undefined {
  const relative = /^(\d{1,4})([dwmy])$/i.exec(value);
  if (relative !== null) {
    const count = Number(relative[1]);
    const unit = (relative[2] as string).toLowerCase();
    const at = calendar.parts(now);
    if (unit === "d" || unit === "w") return { since: calendar.time(at.year, at.month, at.day - count * (unit === "w" ? 7 : 1), at.hours, at.minutes, at.seconds, at.ms) };
    const months = at.year * 12 + at.month - count * (unit === "y" ? 12 : 1);
    const [year, month] = [Math.floor(months / 12), ((months % 12) + 12) % 12];
    return { since: calendar.time(year, month, Math.min(at.day, daysIn(year, month)), at.hours, at.minutes, at.seconds, at.ms) };
  }
  const absolute = /^(\d{4})(?:[-/](\d{1,2})(?:[-/](\d{1,2}))?)?$/.exec(value);
  if (absolute === null) return undefined;
  const year = Number(absolute[1]);
  const month = absolute[2] === undefined ? undefined : Number(absolute[2]) - 1;
  const day = absolute[3] === undefined ? undefined : Number(absolute[3]);
  if (year < 1000 || (month !== undefined && (month < 0 || month > 11))) return undefined;
  if (month === undefined) return { start: calendar.time(year, 0, 1), end: calendar.time(year + 1, 0, 1) };
  if (day === undefined) return { start: calendar.time(year, month, 1), end: calendar.time(year, month + 1, 1) };
  if (day < 1 || day > daysIn(year, month)) return undefined;
  return { start: calendar.time(year, month, day), end: calendar.time(year, month, day + 1) };
}

export function querySite(value: string): string | undefined {
  const host = value.replace(/^[a-z][a-z\d+.-]*:\/\//i, "").split(/[/?#]/)[0] ?? "";
  if (host === "" || /[\s@]/u.test(host) || !URL.canParse(`http://${host}`)) return undefined;
  const hostname = hostSite(new URL(`http://${host}`).hostname);
  return hostname === "" || hostname.split(".").includes("") ? undefined : hostname;
}

export function queryPath(names: readonly string[]): string {
  return names.map((name) => name.replace(/[\\/]/g, (char) => `\\${char}`)).join("/");
}

function pathNames(value: string): string[] {
  const names = [""];
  for (let i = 0; i < value.length; i++) {
    const char = value[i] as string;
    const next = value[i + 1];
    if (char === "\\" && (next === "/" || next === "\\")) {
      names[names.length - 1] += next;
      i++;
    } else if (char === "/") {
      names.push("");
    } else {
      names[names.length - 1] += char;
    }
  }
  return names;
}

/** The ids of the collections a name or a path names, ignoring case. A path (`Work/Projects`) matches from its end. */
function namedCollections(value: string, collections: readonly QueryCollection[]): Id[] {
  const byId = new Map(collections.map((collection) => [collection.id, collection]));
  const names = pathNames(value);
  const path = names.map((name) => foldName(name)).filter((name) => name !== "");
  const whole = foldName(names.join("/"));
  return collections
    .filter((collection) => {
      if (foldName(collection.name) === whole) return true;
      let node: QueryCollection | undefined = collection;
      for (let i = path.length - 1; i >= 0; i--) {
        if (node === undefined || foldName(node.name) !== path[i]) return false;
        node = node.parent === null ? undefined : byId.get(node.parent);
      }
      return path.length > 0;
    })
    .map((collection) => collection.id);
}

function readMeasure(key: "price" | "rating", value: string): Filter | undefined {
  const match = /^(<=|>=|<|>|=)?(.+)$/.exec(value.trim());
  if (match === null) return undefined;
  const amount = parseAmount(match[2]);
  if (amount === undefined) return undefined;
  switch (match[1]) {
    case "<":
      return { type: key, max: amount, exclusive: true };
    case "<=":
      return { type: key, max: amount, exclusive: false };
    case ">":
      return { type: key, min: amount, exclusive: true };
    case ">=":
      return { type: key, min: amount, exclusive: false };
    default:
      return { type: key, min: amount, max: amount, exclusive: false };
  }
}

const DATE_PROBLEM = (key: string) => `${key}: expects a date like 2025-01-31`;

const CUT_PROBLEMS: Record<QueryCut, string> = {
  length: `Search uses the first ${QUERY_TEXT_LIMIT.toLocaleString("en-US")} characters.`,
  words: `Search uses the first ${QUERY_WORD_LIMIT} words.`,
  items: `Search uses the first ${MAX_ITEMS} words and filters.`,
};

function prefixWord(query: QueryNode): QueryNode | undefined {
  const last = (node: QueryNode, negated: boolean): { node: QueryNode; negated: boolean } | undefined => {
    switch (node.type) {
      case "word":
        return node.text.trim() === "" ? undefined : { node, negated };
      case "term":
        return node.value === "" ? undefined : { node, negated };
      case "and":
      case "or":
        for (let i = node.items.length - 1; i >= 0; i--) {
          const found = last(node.items[i] as QueryNode, negated);
          if (found !== undefined) return found;
        }
        return undefined;
      case "not":
        return last(node.item, !negated);
    }
  };
  const found = last(query, false);
  return found?.node.type === "word" && !found.negated ? found.node : undefined;
}

/**
 * Turns a parsed query into what a search runs. A filter whose value doesn't
 * read is left out with a problem, so the rest of the query still runs. A
 * collection name that names no live collection matches nothing, with a problem.
 *
 * `before:` ends at the start of the date, and `after:` begins there. A relative
 * date (`7d`, `2w`, `3m`, `1y`) counts back from `context.now`.
 */
export function compileQuery(query: ParsedQuery, context: QueryContext): CompiledQuery {
  const calendar = context.calendar ?? LOCAL_CALENDAR;
  const problems: string[] = [];
  let archived = false;
  const problem = (text: string) => {
    if (!problems.includes(text)) problems.push(text);
  };
  for (const cut of query.cut ?? []) problem(CUT_PROBLEMS[cut]);
  const prefixed = context.prefix === false ? undefined : prefixWord(query);

  const term = (key: QueryKey, value: string, negated: boolean): Filter | undefined => {
    if (value === "") return undefined;
    switch (key) {
      case "tag":
        return { type: "tag", tag: value.normalize("NFC").replace(/\s+/gu, " ").trim().toLowerCase() };
      case "in": {
        const ids = namedCollections(value, context.collections ?? []);
        if (ids.length === 0) problem(`No collection named “${value}”`);
        return { type: "collections", ids, descendants: true };
      }
      case "site": {
        const site = querySite(value);
        if (site === undefined) problem("site: expects a site like example.com");
        return site === undefined ? undefined : { type: "site", site };
      }
      case "before":
      case "after":
      case "on":
      case "changed": {
        const date = readDate(value, calendar, context.now);
        if (date === undefined || (key === "on" && "since" in date)) {
          problem(DATE_PROBLEM(key));
          return undefined;
        }
        if ("since" in date) return key === "before" ? { type: "saved", before: date.since } : { type: key === "changed" ? "changed" : "saved", after: date.since };
        if (key === "before") return { type: "saved", before: date.start };
        if (key === "after") return { type: "saved", after: date.start };
        return { type: key === "changed" ? "changed" : "saved", after: date.start, before: date.end };
      }
      case "is": {
        const wanted = value.toLowerCase();
        if (wanted === "archived") {
          if (!negated) archived = true;
          return { type: "archived" };
        }
        if (wanted === "starred") return { type: "starred" };
        if (wanted === "unfiled") return { type: "unfiled" };
        if (wanted === "broken" || wanted === "moved") return { type: "link", status: wanted };
        problem("is: expects archived, starred, unfiled, broken, or moved");
        return undefined;
      }
      case "has": {
        const wanted = value.toLowerCase();
        if (wanted === "text") return { type: "hasText" };
        if (wanted === "notes") return { type: "hasNotes" };
        if (wanted === "tags") return { type: "hasTags" };
        if (wanted === "details") return { type: "hasDetails" };
        problem("has: expects text, notes, tags, or details");
        return undefined;
      }
      case "type": {
        const wanted = typeName(value);
        const kind = DETAILS_TYPES.find((type) => type === wanted);
        if (kind === undefined) problem("type: expects article, product, recipe, post, video, repository, snippet, paper, question, discussion, book, movie, podcast, music, event, place, app, or job");
        return kind === undefined ? undefined : { type: "kind", kind };
      }
      case "kind": {
        const filters = typesOf(typeName(value) as Kind).map((kind): Filter => ({ type: "kind", kind }));
        if (filters.length === 0) problem("kind: expects article, discussion, video, media, or a type like recipe");
        return filters.length > 1 ? { type: "or", filters } : filters[0];
      }
      case "by": {
        const author = authorKey(value);
        if (author === "") problem("by: expects a name or a handle");
        return author === "" ? undefined : { type: "author", author };
      }
      case "price":
      case "rating": {
        const measure = readMeasure(key, value);
        if (measure === undefined) problem(`${key}: expects a number like ${key === "price" ? "<50 or >=100" : ">=4"}`);
        return measure;
      }
    }
  };

  const compile = (node: QueryNode, negated: boolean): Filter | undefined => {
    switch (node.type) {
      case "word":
        return node.text.trim() === "" ? undefined : { type: "words", query: node.text, prefix: !negated && node === prefixed };
      case "term":
        return term(node.key, node.value, negated);
      case "and": {
        const filters = node.items.flatMap((item) => compile(item, negated) ?? []);
        return filters.length === 0 ? undefined : filters.length === 1 ? filters[0] : { type: "and", filters };
      }
      case "or": {
        const filters = node.items.flatMap((item) => compile(item, negated) ?? []);
        return filters.length === 0 ? undefined : filters.length === 1 ? filters[0] : { type: "or", filters };
      }
      case "not": {
        const filter = compile(node.item, !negated);
        return filter === undefined ? undefined : { type: "not", filter };
      }
    }
  };

  const words: string[] = [];
  const filters: Filter[] = [];
  for (const item of query.items) {
    if (item.type === "word") {
      if (item.text.trim() !== "") words.push(item.text);
      continue;
    }
    const filter = compile(item, false);
    if (filter !== undefined) filters.push(filter);
  }
  const prefix = prefixed !== undefined && query.items.includes(prefixed);
  return { words: words.join(" "), prefix, filter: filters.length === 1 ? (filters[0] as Filter) : { type: "and", filters }, problems, archived };
}

export interface SearchPlan {
  query: string;
  prefix: boolean;
  filter: Filter;
  problems: string[];
}

/**
 * Combines a view, a typed query, and a saved search's stored query, compiled
 * with `prefix: false`. The saved query's words filter without ranking and match
 * whole words. A query with an `is:archived` that isn't negated lifts the view's
 * leaving out of archived bookmarks. Without a view, archived bookmarks count.
 */
export function searchPlan(view: LibraryView | undefined, typed: CompiledQuery, saved?: CompiledQuery): SearchPlan {
  const archived = typed.archived || saved?.archived === true;
  const filters: Filter[] = [view === undefined ? { type: "all" } : viewFilter(view, { archived }), typed.filter];
  if (saved !== undefined) {
    filters.push(saved.filter);
    if (saved.words.trim() !== "") filters.push({ type: "words", query: saved.words, prefix: false });
  }
  const kept = filters.filter((filter) => !(filter.type === "and" && filter.filters.length === 0) && filter.type !== "all");
  return {
    query: typed.words,
    prefix: typed.prefix,
    filter: kept.length === 1 ? (kept[0] as Filter) : { type: "and", filters: kept },
    problems: [...(saved?.problems ?? []), ...typed.problems.filter((problem) => !saved?.problems.includes(problem))],
  };
}

export function shownWords(query: string, saved?: string): MatchedTerms {
  const typed = compileQuery(parseQuery(query), { now: 0 });
  const plan = searchPlan(undefined, typed, saved === undefined ? undefined : compileQuery(parseQuery(saved), { now: 0, prefix: false }));
  const whole = new Set<string>();
  const prefixes = new Set<string>();
  const add = (text: string, prefix: boolean) => {
    const found = searchWords(text)?.words ?? [];
    found.forEach((word, i) => (prefix && i === found.length - 1 ? prefixes : whole).add(word));
  };
  const walk = (filter: Filter, negated: boolean) => {
    if (filter.type === "words") {
      if (!negated) add(filter.query, filter.prefix);
    } else if (filter.type === "and" || filter.type === "or") {
      for (const item of filter.filters) walk(item, negated);
    } else if (filter.type === "not") {
      walk(filter.filter, !negated);
    }
  };
  add(plan.query, plan.prefix);
  walk(plan.filter, false);
  return { whole: [...whole], prefixes: [...prefixes] };
}
