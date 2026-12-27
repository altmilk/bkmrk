import { expect, test } from "vitest";
import { compileQuery, joinQueries, parseQuery, QUERY_KEYS, queryPath, queryPieces, queryProblems, queryTerm, queryTermAt, type QueryCollection, type QueryKey } from "../../core/src/query.ts";
import type { QuerySyntax } from "./source.ts";
import { keyList, keysAt, suggest, type SuggestData } from "./suggest.ts";

const syntax: QuerySyntax = { keys: QUERY_KEYS, termAt: queryTermAt, term: (key, value) => queryTerm(key as QueryKey, value), path: queryPath, join: joinQueries, marks: () => undefined, words: () => [], pieces: queryPieces, problems: (text, collections) => queryProblems(text, 0, collections as unknown as QueryCollection[]) };

const data: SuggestData = {
  tags: [
    ["reading", 9],
    ["news", 4],
    ["to read", 2],
  ],
  sites: [
    ["github.com", 30],
    ["news.example.com", 3],
  ],
  collections: [
    { name: "Projects", path: "Work/Projects", shown: "Work / Projects", ambiguous: true },
    { name: "Projects", path: "Home/Projects", shown: "Home / Projects", ambiguous: true },
    { name: "Work", path: "Work", shown: "Work", ambiguous: false },
  ],
};

function apply(typed: string, index = 0, keys = false, using = data): string {
  const cursor = typed.indexOf("|");
  const text = typed.replace("|", "");
  const chosen = suggest(text, cursor, syntax, using, keys)[index];
  if (chosen === undefined) throw new Error(`no suggestion ${index} for ${typed}`);
  return text.slice(0, chosen.start) + chosen.text + text.slice(chosen.end);
}

const labels = (typed: string, keys = false) => suggest(typed.replace("|", ""), typed.indexOf("|"), syntax, data, keys).map((item) => item.label);

test("plain words and a minus suggest nothing, however they start", () => {
  for (const typed of ["-|", "kite -|", "t|", "a|", "b|", "s|", "be|", "ch|", "-s|", "kite|", "kite |", "|"]) expect(labels(typed), typed).toEqual([]);
});

test("asked for keys, a minus or the start of a key's name suggests keys, and the space between words every key", () => {
  expect(labels("-|", true)).toEqual(keyList(syntax).map(({ key }) => `-${key}:`));
  expect(keyList(syntax).map(({ key }) => key)).toEqual(["tag", "in", "site", "type", "kind", "is", "has", "before", "after", "on", "changed", "by", "price", "rating"]);
  expect(keyList(syntax).map(({ key }) => key).sort()).toEqual(QUERY_KEYS.map(({ key }) => key).sort());
  expect(labels("kite -|", true)).toHaveLength(QUERY_KEYS.length);
  expect(labels("t|", true)).toEqual(["tag:", "type:"]);
  expect(labels("-s|", true)).toEqual(["-site:"]);
  expect(labels("o|", true)).toEqual(["on:"]);
  expect(labels("kite|", true)).toEqual([]);
  expect(labels("tag|", true)).toEqual([]);
  expect(labels("kite |", true)).toHaveLength(QUERY_KEYS.length);
  expect(apply("-ta|", 0, true)).toBe("-tag:");
  expect(apply("kite |", 0, true)).toBe("kite tag:");
});

test("a key suggests its values, those that start with the typed text first, and applying one quotes it as needed", () => {
  expect(labels("tag:|")).toEqual(["reading", "news", "to read"]);
  expect(labels("tag:rea|")).toEqual(["reading", "to read"]);
  expect(apply("tag:rea| kite", 1)).toBe('tag:"to read" kite');
  expect(apply("-tag:ne|")).toBe("-tag:news ");
  expect(labels("site:git|")).toEqual(["github.com"]);
  expect(labels("is:|")).toEqual(["archived", "starred", "unfiled", "broken", "moved"]);
  expect(labels("has:t|")).toEqual(["text", "tags", "notes", "details"]);
  expect(labels("kind:|")).toEqual(["article", "discussion", "video", "media"]);
  expect(apply("-kind:me|")).toBe("-kind:media ");
  expect(labels("before:|")).toEqual([]);
});

test("a lone value the filter already reads as typed opens nothing; values that would change the filter still show", () => {
  for (const typed of ["is:starred|", "-is:archived|", "is:star|red", "has:text|", "tag:news|", 'tag:"to read"|', "site:github.com|", "in:Work/Projects| kite"]) expect(labels(typed), typed).toEqual([]);
  expect(labels("is:starre|")).toEqual(["starred"]);
  expect(labels("tag:read|")).toEqual(["reading", "to read"]);
  expect(labels("collection:work/projects|")).toEqual(["Work / Projects"]);
  expect(labels("in:work|")).toEqual(["Work", "Work / Projects"]);
});

test("a collection shows its path and goes in by name, or by path when another collection has its name", () => {
  expect(labels("in:pro|")).toEqual(["Work / Projects", "Home / Projects"]);
  expect(apply("in:pro|", 1)).toBe("in:Home/Projects ");
  expect(apply("collection:wo|")).toBe("in:Work ");
  expect(labels("in:work/|")).toEqual(["Work / Projects"]);
});

test("a collection goes in by a path that reads back as it, whatever its names and its parents' names hold", () => {
  const collections = [
    { id: "x", name: "X", parent: null },
    { id: "y", name: "Y", parent: null },
    { id: "only", name: "only/one", parent: null },
    { id: "only-a", name: "only", parent: null },
    { id: "only-b", name: "one", parent: "only-a" },
  ];
  for (const name of ["a/b", 'say "hi"', "two words", "c:d", "(e)", "back\\slash", "end/"]) {
    for (const parent of ["x", "y"]) collections.push({ id: `${parent}:${name}`, name, parent });
  }
  const parentName = (id: string | null) => collections.find((collection) => collection.id === id)?.name;
  const using: SuggestData = {
    ...data,
    collections: collections.map((collection) => {
      const names = collection.parent === null ? [collection.name] : [parentName(collection.parent) as string, collection.name];
      return { name: collection.name, path: queryPath(names), shown: names.join(" / "), ambiguous: collections.filter((other) => other.name === collection.name).length > 1 };
    }),
  };
  for (const [index, collection] of collections.entries()) {
    const [chosen] = suggest("in:", 3, syntax, { ...using, collections: [using.collections[index] as SuggestData["collections"][number]] });
    const text = chosen?.text ?? "";
    expect(compileQuery(parseQuery(text), { now: 0, collections: collections as never }).filter, text).toEqual({ type: "collections", ids: [collection.id], descendants: true });
  }
});

test("the suggestion follows the cursor into an earlier filter", () => {
  expect(apply("tag:n| site:x")).toBe("tag:news site:x");
  expect(apply('tag:"to|" x')).toBe('tag:"to read" x');
});

test("the Filter keys button lists every key at the caret, after a space when text comes before it", () => {
  const keys = keyList(syntax).map(({ key }) => `${key}:`);
  for (const [text, inserted] of [
    ["", "tag:"],
    ["soup", "soup tag:"],
    ["soup ", "soup tag:"],
    ["tag:rec", "tag:rec tag:"],
  ] as const) {
    const rows = keysAt(text, text.length, syntax);
    expect(rows.map((row) => row.label), text).toEqual(keys);
    expect(rows.every((row) => row.key && row.meaning !== undefined), text).toBe(true);
    const first = rows[0] as (typeof rows)[number];
    expect(text.slice(0, first.start) + first.text + text.slice(first.end), text).toBe(inserted);
  }
});
