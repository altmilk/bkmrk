import type { QuerySyntax } from "./source.ts";

/** Applying it puts `text` in place of the query from `start` to `end`. */
export interface Suggestion {
  label: string;
  /** A value's count, or a key's example. */
  detail: string | undefined;
  meaning?: string;
  /** The key a value follows, as typed with its minus, shown before the value. */
  prefix?: string;
  start: number;
  end: number;
  text: string;
  key: boolean;
}

/**
 * Tags and sites come most used first. Each collection comes with its path as
 * `in:` reads it (`QuerySyntax.path`), its path as the list shows it, and
 * whether another collection has its name.
 */
export interface SuggestData {
  tags: readonly (readonly [tag: string, count: number])[];
  sites: readonly (readonly [site: string, count: number])[];
  collections: readonly { name: string; path: string; shown: string; ambiguous: boolean }[];
}

const SHOWN = 8;

/** In the key list's order. A key with fixed values not named here lists them as its meaning. */
const KEY_HELP: Record<string, { meaning?: string; example: string }> = {
  tag: { meaning: "has the tag", example: "tag:baking" },
  in: { meaning: "in a collection", example: "in:Work/Research" },
  site: { meaning: "from a site", example: "site:sqlite.org" },
  type: { example: "type:recipe" },
  kind: { meaning: "a wider group: article, discussion, video, media", example: "kind:video" },
  is: { meaning: "starred, archived, unfiled, broken, moved", example: "is:starred" },
  has: { meaning: "text, notes, tags, details", example: "has:notes" },
  before: { meaning: "saved before a day, month, or year", example: "before:2026-11" },
  after: { meaning: "saved since, or 7d, 2w, 3m, 1y ago", example: "after:2w" },
  on: { meaning: "saved in a day, month, or year", example: "on:2026-11-27" },
  changed: { meaning: "changed since", example: "changed:7d" },
  by: { meaning: "author or handle", example: "by:@maraokafor" },
  price: { meaning: "a product's price", example: "price:<50" },
  rating: { meaning: "a rating out of 5", example: "rating:>4.5" },
};
const HELP_ORDER = Object.keys(KEY_HELP);

export function keyList(syntax: QuerySyntax): { key: string; meaning: string; example: string | undefined }[] {
  const rank = (key: string) => (HELP_ORDER.includes(key) ? HELP_ORDER.indexOf(key) : HELP_ORDER.length);
  return [...syntax.keys]
    .sort((a, b) => rank(a.key) - rank(b.key))
    .map(({ key, values }) => ({ key, meaning: KEY_HELP[key]?.meaning ?? values?.join(", ") ?? "", example: KEY_HELP[key]?.example }));
}
const number = new Intl.NumberFormat();

function matching<T>(items: readonly T[], typed: string, text: (item: T) => string): T[] {
  const wanted = typed.toLowerCase();
  const starts: T[] = [];
  const holds: T[] = [];
  for (const item of items) {
    const value = text(item).toLowerCase();
    if (value.startsWith(wanted)) starts.push(item);
    else if (wanted !== "" && value.includes(wanted)) holds.push(item);
  }
  return [...starts, ...holds];
}

export function keysAt(text: string, cursor: number, syntax: QuerySyntax): Suggestion[] {
  const space = cursor > 0 && !/\s/u.test(text[cursor - 1] ?? "") ? " " : "";
  return keyList(syntax).map(({ key, meaning, example }) => ({ label: `${key}:`, detail: example, meaning, start: cursor, end: cursor, text: `${space}${key}:`, key: true }));
}

export function suggest(text: string, cursor: number, syntax: QuerySyntax, data: SuggestData, keys = false): Suggestion[] {
  const at = syntax.termAt(text, cursor);
  const keyRow = (key: string, meaning: string, example: string | undefined, minus: string, start: number, end: number): Suggestion => ({ label: `${minus}${key}:`, detail: example, meaning, start, end, text: `${minus}${key}:`, key: true });
  if (at === undefined) {
    return keys ? keyList(syntax).map(({ key, meaning, example }) => keyRow(key, meaning, example, "", cursor, cursor)) : [];
  }
  const { node } = at;
  const spaced = (value: string) => (/\s/u.test(text[at.end] ?? "") ? value : `${value} `);
  if (node.type === "word") {
    if (!keys) return [];
    const lone = !at.negated && node.text === "-";
    const typed = lone ? "" : node.text.toLowerCase();
    if (!lone && !(at.negated && typed === "") && !/^[a-z]+$/u.test(typed)) return [];
    const minus = lone || at.negated ? "-" : "";
    const started = keyList(syntax).filter(({ key }) => key.startsWith(typed) && key !== typed);
    if (started.length === 0 || (typed === "" && minus === "")) return [];
    return started.map(({ key, meaning, example }) => keyRow(key, meaning, example, minus, at.start, at.end));
  }
  const minus = at.negated ? "-" : "";
  const typed = at.valueStart === undefined ? node.value : text.slice(at.valueStart, Math.max(cursor, at.valueStart)).replace(/^"/u, "");
  const prefix = text.slice(at.start, at.valueStart ?? at.end);
  const value = (label: string, inserted: string, detail?: string): Suggestion => ({
    label,
    detail,
    prefix,
    start: at.start,
    end: at.end,
    text: spaced(`${minus}${syntax.term(node.key, inserted)}`),
    key: false,
  });
  const values = valuesOf(node.key, typed, syntax, data, value);
  // A lone value that the filter already reads as typed has nothing to add, so the list stays closed.
  const only = values.length === 1 ? values[0] : undefined;
  return only !== undefined && only.text.trimEnd() === text.slice(at.start, at.end) ? [] : values;
}

function valuesOf(key: string, typed: string, syntax: QuerySyntax, data: SuggestData, value: (label: string, inserted: string, detail?: string) => Suggestion): Suggestion[] {
  switch (key) {
    case "tag":
      return matching(data.tags, typed, ([tag]) => tag)
        .slice(0, SHOWN)
        .map(([tag, count]) => value(tag, tag, number.format(count)));
    case "site":
      return matching(data.sites, typed, ([site]) => site)
        .slice(0, SHOWN)
        .map(([site, count]) => value(site, site, number.format(count)));
    case "in": {
      const byName = matching(data.collections, typed, (collection) => collection.name);
      const byPath = matching(data.collections, typed, (collection) => collection.path).filter((collection) => !byName.includes(collection));
      return [...byName, ...byPath].slice(0, SHOWN).map((collection) => value(collection.shown, collection.ambiguous ? collection.path : syntax.path([collection.name])));
    }
    default: {
      const values = syntax.keys.find((entry) => entry.key === key)?.values ?? [];
      return matching(values, typed, (item) => item).map((item) => value(item, item));
    }
  }
}
