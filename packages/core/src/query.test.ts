import { describe, expect, test } from "vitest";
import { DETAILS_TYPES, type DetailsType } from "./details.ts";
import { filterTest, resolveFilter, type Facets, type Filter } from "./filter.ts";
import type { Id } from "./id.ts";
import { kindsOf } from "./kinds.ts";
import {
  compileQuery,
  joinQueries,
  LOCAL_CALENDAR,
  parseQuery,
  QUERY_TEXT_LIMIT,
  QUERY_WORD_LIMIT,
  queryHas,
  queryPath,
  querySite,
  queryTerm,
  queryTermAt,
  renderQuery,
  savedMonths,
  searchPlan,
  type Calendar,
  type QueryCollection,
  type QueryNode,
} from "./query.ts";
import { searchWords } from "./search.ts";
import { collectionParents, MAX_COLLECTION_DEPTH } from "./collections.ts";
import type { Collection } from "./records.ts";
import { deepChain, deviceA, must, Replica, seededRandom, zoneCalendar } from "./test-helpers.ts";

const word = (text: string): QueryNode => ({ type: "word", text });
const term = (key: Extract<QueryNode, { type: "term" }>["key"], value: string): QueryNode => ({ type: "term", key, value });
const not = (item: QueryNode): QueryNode => ({ type: "not", item });
const or = (...items: QueryNode[]): QueryNode => ({ type: "or", items });
const and = (...items: QueryNode[]): QueryNode => ({ type: "and", items });
const top = (...items: QueryNode[]) => ({ type: "and", items });

const newId = new Replica(deviceA, 7).newId;
const [work, workProjects, home, homeProjects, readingList] = [newId(), newId(), newId(), newId(), newId()];
const collections: QueryCollection[] = [
  { id: work, name: "Work", parent: null },
  { id: workProjects, name: "Projects", parent: work },
  { id: home, name: "Home", parent: null },
  { id: homeProjects, name: "Projects", parent: home },
  { id: readingList, name: "Reading list", parent: null },
];
const parents = new Map<Id, Id | null>(collections.map((collection) => [collection.id, collection.parent]));

const NOW = Date.UTC(2025, 2, 31, 15, 30);
const UTC = zoneCalendar("UTC");

function compiled(text: string, calendar: Calendar = UTC, now = NOW) {
  return compileQuery(parseQuery(text), { now, calendar, collections });
}

function facets(more: Partial<Facets>): Facets {
  return { id: newId(), archived: false, starred: false, tags: [], collections: [], site: "example.com", created: 0, changed: 0, hasNotes: false, hasText: false, ...more };
}

const matches = (text: string, bookmark: Facets) => filterTest(resolveFilter(compiled(text).filter, parents))(bookmark);

describe("parseQuery", () => {
  test("reads words and filters in any order", () => {
    expect(parseQuery("kite tag:news site:github.com before:2025 surf")).toEqual(top(word("kite"), term("tag", "news"), term("site", "github.com"), term("before", "2025"), word("surf")));
    expect(parseQuery("  ")).toEqual(top());
  });

  test("reads keys without regard to case and collection: as in:", () => {
    expect(parseQuery("TAG:News Collection:Work IN:Home")).toEqual(top(term("tag", "News"), term("in", "Work"), term("in", "Home")));
  });

  test("keeps an unknown key:value, an address, and a colon without a key as words", () => {
    expect(parseQuery("node:fs https://example.com/a?b=c :x tag")).toEqual(top(word("node:fs"), word("https://example.com/a?b=c"), word(":x"), word("tag")));
  });

  test("keeps spaces inside double quotes, in values and words, with escapes for quotes and backslashes", () => {
    expect(parseQuery('tag:"to read" in:"Reading list" "exact words" -"not this"')).toEqual(top(term("tag", "to read"), term("in", "Reading list"), word("exact words"), not(word("not this"))));
    expect(parseQuery(String.raw`tag:"say \"hi\"" "back\\slash" "c:\path"`)).toEqual(top(term("tag", 'say "hi"'), word(String.raw`back\slash`), word(String.raw`c:\path`)));
    expect(parseQuery('tag:"to rea')).toEqual(top(term("tag", "to rea")));
  });

  test("a leading - negates a word, a filter, or a group; one inside a word doesn't, and a lone one is ignored", () => {
    expect(parseQuery('-kite -tag:read -site:youtube.com -is:archived -(a b) e-mail - x "-"')).toEqual(
      top(not(word("kite")), not(term("tag", "read")), not(term("site", "youtube.com")), not(term("is", "archived")), not(and(word("a"), word("b"))), word("e-mail"), word("x"), word("-")),
    );
    expect(parseQuery("kite -")).toEqual(top(word("kite")));
  });

  test("OR binds tighter than the space between items, and parentheses group", () => {
    expect(parseQuery("tag:a OR tag:b kite")).toEqual(top(or(term("tag", "a"), term("tag", "b")), word("kite")));
    expect(parseQuery("a b OR c d")).toEqual(top(word("a"), or(word("b"), word("c")), word("d")));
    expect(parseQuery("a OR b OR c")).toEqual(top(or(word("a"), word("b"), word("c"))));
    expect(parseQuery("(a b) OR c")).toEqual(top(or(and(word("a"), word("b")), word("c"))));
    expect(parseQuery("(a OR b) OR (c)")).toEqual(top(or(word("a"), word("b"), word("c"))));
    expect(parseQuery("(tag:x) (y z)")).toEqual(top(term("tag", "x"), word("y"), word("z")));
    expect(parseQuery("(tag:a OR tag:b)")).toEqual(top(or(term("tag", "a"), term("tag", "b"))));
  });

  test("lowercase or is a word, and a quoted OR searches for OR", () => {
    expect(parseQuery("a or b")).toEqual(top(word("a"), word("or"), word("b")));
    expect(parseQuery('a "OR" b')).toEqual(top(word("a"), word("OR"), word("b")));
  });

  test("ignores a stray OR or ), and an unclosed ( ends with the text", () => {
    expect(parseQuery("OR a OR")).toEqual(top(word("a")));
    expect(parseQuery("a OR OR b")).toEqual(top(or(word("a"), word("b"))));
    expect(parseQuery("(a OR b")).toEqual(top(or(word("a"), word("b"))));
    expect(parseQuery("a ) b")).toEqual(top(word("a"), word(")"), word("b")));
    expect(parseQuery("() -() a")).toEqual(top(word("a")));
    expect(parseQuery("(site:a.com)")).toEqual(top(term("site", "a.com")));
  });

  test("keeps at most 8 levels of parentheses and 200 items", () => {
    const deep = parseQuery(`${"-(".repeat(12)}x${")".repeat(12)}`);
    let depth = 0;
    let node: QueryNode | undefined = deep.items[0];
    for (; node?.type === "not"; node = node.item) depth++;
    expect(depth).toBe(9);
    expect(node).toEqual(word("(-(-(-(x"));
    const filters = parseQuery(Array.from({ length: 250 }, (_, i) => `tag:t${i}`).join(" "));
    expect(filters.items).toHaveLength(200);
    expect(filters.cut).toEqual(["items"]);
    expect(parseQuery("a b").cut).toBeUndefined();
  });

  test("keeps the words of the first 64 distinct search terms, merging repeats, and reads the first 4,000 characters", () => {
    const words = Array.from({ length: 100 }, (_, i) => `w${i}`);
    const plain = parseQuery(`${words.join(" ")} tag:x`);
    expect(plain.items).toEqual([...words.slice(0, QUERY_WORD_LIMIT).map(word), term("tag", "x")]);
    expect(plain.cut).toEqual(["words"]);
    const quoted = parseQuery(`"${words.join(" ")}"`);
    expect(quoted.items).toEqual([word(words.slice(0, QUERY_WORD_LIMIT).join(" "))]);
    const han = Array.from({ length: 100 }, (_, i) => String.fromCodePoint(0x4e00 + i)).join("");
    expect(searchWords(renderQuery(parseQuery(han)))?.words).toHaveLength(QUERY_WORD_LIMIT);
    expect(parseQuery("字".repeat(3_000)).cut).toBeUndefined();
    expect(parseQuery(`${"kite ".repeat(150)}surf`).cut).toBeUndefined();
    expect(parseQuery(`${words.join(" ")} w0`).items.at(-1)).toEqual(word("w0"));
    const long = parseQuery(`kite ${"x".repeat(QUERY_TEXT_LIMIT)} tag:x`);
    expect(long.cut).toEqual(["length"]);
    expect(long.items).toEqual([word("kite"), word("x".repeat(QUERY_TEXT_LIMIT - 5))]);
    expect(parseQuery(`${"a".repeat(QUERY_TEXT_LIMIT - 1)}😀`).items).toEqual([word("a".repeat(QUERY_TEXT_LIMIT - 1))]);
  });
});

describe("renderQuery", () => {
  test("writes the canonical form", () => {
    const canonical = (text: string) => renderQuery(parseQuery(text));
    expect(canonical("  TAG:News   collection:Work  ")).toBe("tag:News in:Work");
    expect(canonical('tag:"to read" "two words" "-dash" "OR" "tag:x" ""')).toBe('tag:"to read" "two words" "-dash" "OR" "tag:x" ""');
    expect(canonical("(a b) OR c d")).toBe("(a b) OR c d");
    expect(canonical("-(a OR b) -(-a) -(x y)")).toBe("-(a OR b) -(-a) -(x y)");
    expect(canonical('tag:"a\\"b" "c(d"')).toBe('tag:"a\\"b" "c(d"');
  });

  test("parses back to the same query for every query it writes", () => {
    const pieces = ["a", "kite", "tag:x", 'tag:"to read"', "-tag:y", "in:Work/Projects", "site:github.com", "OR", "(", ")", "-(", '"', '"q w"', "-", "is:archived", "before:2025-01", "x:y", "\\", '\\"', "é", "e-mail", "after:7d", "\t"];
    const random = seededRandom(11);
    for (let run = 0; run < 2_000; run++) {
      const text = Array.from({ length: 1 + random.int(10) }, () => must(pieces[random.int(pieces.length)])).join(random.int(4) === 0 ? "" : " ");
      const parsed = parseQuery(text);
      const written = renderQuery(parsed);
      expect(parseQuery(written), `${text} -> ${written}`).toEqual(parsed);
      expect(renderQuery(parseQuery(written))).toBe(written);
    }
  });

  test("queryTerm quotes a value only when it needs quotes", () => {
    expect(queryTerm("tag", "news")).toBe("tag:news");
    expect(queryTerm("tag", "to read")).toBe('tag:"to read"');
    expect(queryTerm("site", "a.com")).toBe("site:a.com");
    expect(queryTerm("in", 'say "hi"')).toBe('in:"say \\"hi\\""');
  });

  test("joinQueries matches what both queries match", () => {
    expect(joinQueries("tag:a OR tag:b", "kite")).toBe("tag:a OR tag:b kite");
    expect(joinQueries("a OR", "b")).toBe("a b");
    expect(joinQueries("", "x")).toBe("x");
  });
});

describe("queryTermAt", () => {
  test("finds the word or filter at the cursor, with where its value starts", () => {
    const text = "kite -tag:ne (in:Wo";
    expect(queryTermAt(text, 2)).toMatchObject({ node: word("kite"), start: 0, end: 4 });
    expect(queryTermAt(text, 4)).toMatchObject({ node: word("kite") });
    expect(queryTermAt(text, 12)).toEqual({ node: term("tag", "ne"), negated: true, start: 5, end: 12, valueStart: 10 });
    expect(queryTermAt(text, 19)).toEqual({ node: term("in", "Wo"), negated: false, start: 14, end: 19, valueStart: 17 });
    expect(queryTermAt("a  b", 2)).toBeUndefined();
  });
});

describe("compileQuery", () => {
  test("keeps the words that rank apart from the filter", () => {
    const result = compiled("kite tag:news surf");
    expect(result.words).toBe("kite surf");
    expect(result.filter).toEqual({ type: "tag", tag: "news" });
    expect(result.problems).toEqual([]);
  });

  test("turns negated words and alternatives into word filters, the query's last word as a prefix", () => {
    expect(compiled("kite -surf").filter).toEqual({ type: "not", filter: { type: "words", query: "surf", prefix: false } });
    expect(compiled("kite OR surf").filter).toEqual({ type: "or", filters: [{ type: "words", query: "kite", prefix: false }, { type: "words", query: "surf", prefix: true }] });
    expect(compiled("kite OR surf").words).toBe("");
  });

  test("only a plain word that ends the query matches as a prefix", () => {
    const prefix = (text: string) => compiled(text).prefix;
    expect(prefix("rye")).toBe(true);
    expect(prefix("tag:x rye")).toBe(true);
    expect(prefix("rye -bread")).toBe(false);
    expect(prefix("rye tag:x")).toBe(false);
    expect(prefix("rye OR bread")).toBe(false);
    expect(prefix("rye -(bread")).toBe(false);
    expect(compiled("-(-rye)").filter).toEqual({ type: "not", filter: { type: "not", filter: { type: "words", query: "rye", prefix: true } } });
    expect(compiled("rye bread -soup").filter).toEqual({ type: "not", filter: { type: "words", query: "soup", prefix: false } });
  });

  test("an unfinished filter, group, quote, OR, or minus at the end changes nothing until it is finished", () => {
    for (const tail of ["-", "tag:", "in:", "-tag:", '"', '-"', "(", "-(", "OR", "-tag:", "site:", '""']) {
      const typed = compiled(`tag:x rye ${tail}`);
      expect({ ...typed, problems: typed.problems }, tail).toEqual(compiled("tag:x rye"));
    }
    expect(compiled("-").filter).toEqual({ type: "and", filters: [] });
    expect(compiled("tag:x -").filter).toEqual({ type: "tag", tag: "x" });
  });

  test("tag matches the stored lowercase form", () => {
    expect(compiled('tag:"To  Read"').filter).toEqual({ type: "tag", tag: "to read" });
    expect(matches("tag:news", facets({ tags: ["news"] }))).toBe(true);
    expect(matches("-tag:read", facets({ tags: ["read"] }))).toBe(false);
  });

  test("in: matches a name ignoring case wherever it is, a path from its end, and the collections inside", () => {
    expect(compiled("in:work").filter).toEqual({ type: "collections", ids: [work], descendants: true });
    expect(compiled("in:PROJECTS").filter).toEqual({ type: "collections", ids: [workProjects, homeProjects], descendants: true });
    expect(compiled("in:Home/Projects").filter).toEqual({ type: "collections", ids: [homeProjects], descendants: true });
    expect(compiled('in:"reading list"').filter).toEqual({ type: "collections", ids: [readingList], descendants: true });
    expect(matches("in:Work", facets({ collections: [workProjects] }))).toBe(true);
    expect(matches("in:Work", facets({ collections: [homeProjects] }))).toBe(false);
  });

  test("in: with a name no live collection has matches nothing and says so", () => {
    for (const text of ["in:Nowhere", "in:Work/Home"]) {
      const result = compiled(text);
      expect(result.filter).toEqual({ type: "collections", ids: [], descendants: true });
      expect(result.problems).toEqual([`No collection named “${text.slice(3)}”`]);
    }
    expect(compileQuery(parseQuery("in:Work"), { now: NOW }).problems).toEqual(["No collection named “Work”"]);
  });

  test("a name with a slash matches as a whole name too", () => {
    const slashed = { id: newId(), name: "A/B", parent: null };
    expect(compileQuery(parseQuery("in:a/b"), { now: NOW, collections: [...collections, slashed] }).filter).toEqual({ type: "collections", ids: [slashed.id], descendants: true });
  });

  test("a path that queryPath writes names exactly its collection, whatever its names hold", () => {
    const names = ["a/b", 'say "hi"', "two words", "c:d", "(e)", "back\\slash", "end\\", "/", "f\\/g"];
    const x = { id: newId(), name: "X", parent: null };
    const y = { id: newId(), name: "Y", parent: null };
    const tree: QueryCollection[] = [x, y];
    const wanted: [names: string[], id: Id][] = [];
    for (const name of names) {
      for (const parent of [x, y]) {
        const child = { id: newId(), name, parent: parent.id };
        tree.push(child);
        wanted.push([[parent.name, name], child.id]);
        const grandchild = { id: newId(), name, parent: child.id };
        tree.push(grandchild);
        wanted.push([[parent.name, name, name], grandchild.id]);
      }
    }
    for (const [path, id] of wanted) {
      const text = queryTerm("in", queryPath(path));
      expect(compileQuery(parseQuery(text), { now: NOW, collections: tree }).filter, text).toEqual({ type: "collections", ids: [id], descendants: true });
      expect(compileQuery(parseQuery(renderQuery(parseQuery(`kite ${text}`))), { now: NOW, collections: tree }).filter, text).toEqual({ type: "collections", ids: [id], descendants: true });
    }
    expect(queryPath(["X", "a/b"])).toBe("X/a\\/b");
  });

  test("in: reads a library merged deeper than the limit as collectionParents shows it, and walks long paths without recursion", async () => {
    const replica = new Replica(deviceA);
    const { entries, ids } = await deepChain(MAX_COLLECTION_DEPTH + 3);
    replica.time += 10_000;
    await replica.merge(entries);
    const stored = [...replica.records.values()].filter((record): record is Collection => "parent" in record);
    const parents = collectionParents(stored);
    const tree: QueryCollection[] = stored.map((collection) => ({ id: collection.id, name: collection.name, parent: parents.get(collection.id) ?? null }));
    const levels = (count: number) => Array.from({ length: count }, (_, i) => `Level ${i + 1}`);
    const deepest = must(ids.at(-1));
    expect(compileQuery(parseQuery(queryTerm("in", queryPath([...levels(31), `Level ${MAX_COLLECTION_DEPTH + 3}`]))), { now: NOW, collections: tree }).filter).toEqual({ type: "collections", ids: [deepest], descendants: true });
    expect(compileQuery(parseQuery(queryTerm("in", queryPath(levels(MAX_COLLECTION_DEPTH + 3)))), { now: NOW, collections: tree }).problems).toHaveLength(1);
    const resolved = resolveFilter(compileQuery(parseQuery(queryTerm("in", queryPath(levels(31)))), { now: NOW, collections: tree }).filter, parents);
    expect(resolved.type === "collections" && new Set(resolved.ids)).toEqual(new Set(ids.slice(30)));
    const long = Array.from({ length: 5000 }, (_, i) => `n${i}`);
    expect(compileQuery(parseQuery(queryTerm("in", queryPath(long))), { now: NOW, collections: tree }).problems.length).toBeGreaterThan(0);
  });

  test("site: reads a host or an address, without www., in ASCII, and matches subdomains", () => {
    for (const value of ["github.com", "GitHub.com", "www.github.com", "https://www.github.com/a/b?c", "github.com.", "www.github.com."]) expect(querySite(value), value).toBe("github.com");
    expect(querySite("bücher.de")).toBe("xn--bcher-kva.de");
    for (const value of ["", "https://", "a b", "user@host"]) expect(querySite(value), value).toBeUndefined();
    expect(matches("site:example.com", facets({ site: "docs.example.com" }))).toBe(true);
    expect(matches("site:example.com", facets({ site: "example.com" }))).toBe(true);
    expect(matches("site:example.com", facets({ site: "notexample.com" }))).toBe(false);
    expect(matches("-site:example.com", facets({ site: "a.example.com" }))).toBe(false);
    expect(compiled("site:a b").problems).toEqual([]);
    expect(compiled('site:"a b"').problems).toEqual(["site: expects a site like example.com"]);
    expect(compiled("site:x..y").problems).toEqual(["site: expects a site like example.com"]);
    expect(compiled("site:.example.com").problems).toEqual(["site: expects a site like example.com"]);
  });

  test("site: drops www. only when two labels follow it, and a single label matches only itself", () => {
    expect(querySite("www.com")).toBe("www.com");
    expect(querySite("www.co.uk")).toBe("co.uk");
    expect(querySite("www")).toBe("www");
    expect(matches("site:www.com", facets({ site: "example.com" }))).toBe(false);
    expect(matches("site:www.com", facets({ site: "www.com" }))).toBe(true);
    expect(matches("site:com", facets({ site: "example.com" }))).toBe(false);
    expect(matches("site:localhost", facets({ site: "localhost" }))).toBe(true);
    expect(matches("site:localhost", facets({ site: "dev.localhost" }))).toBe(false);
  });

  test("is: and has: take fixed values, and -is:archived negates", () => {
    expect(compiled("is:archived is:UNFILED has:text has:notes has:tags").filter).toEqual({
      type: "and",
      filters: [{ type: "archived" }, { type: "unfiled" }, { type: "hasText" }, { type: "hasNotes" }, { type: "hasTags" }],
    });
    expect(compiled("is:archived").archived).toBe(true);
    expect(compiled("-is:archived").archived).toBe(false);
    expect(compiled("-(-is:archived)").archived).toBe(true);
    expect(compiled("is:archived OR tag:x").archived).toBe(true);
    expect(compiled("-(is:archived OR tag:x)").archived).toBe(false);
    expect(compiled("has:tags").archived).toBe(false);
    expect(matches("has:tags", facets({ tags: ["a"] }))).toBe(true);
    expect(matches("has:notes", facets({ hasNotes: false }))).toBe(false);
    expect(compiled("is:read has:pics").problems).toEqual(["is: expects archived, starred, unfiled, broken, or moved", "has: expects text, notes, tags, or details"]);
  });

  test("is:broken and is:moved compile to link filters, which the engine's host resolves from this device's link checks", () => {
    expect(compiled("is:broken").filter).toEqual({ type: "link", status: "broken" });
    expect(compiled("-is:MOVED tag:x").filter).toEqual({ type: "and", filters: [{ type: "not", filter: { type: "link", status: "moved" } }, { type: "tag", tag: "x" }] });
    expect(compiled("is:broken").archived).toBe(false);
  });

  test("type:, has:details, price:, and rating: compile to the engine's details filters", () => {
    expect(compiled("type:Recipe has:details").filter).toEqual({ type: "and", filters: [{ type: "kind", kind: "recipe" }, { type: "hasDetails" }] });
    expect(compiled("price:<50").filter).toEqual({ type: "price", max: 50, exclusive: true });
    expect(compiled("price:>=100").filter).toEqual({ type: "price", min: 100, exclusive: false });
    expect(compiled("price:$1,299.50").filter).toEqual({ type: "price", min: 1299.5, max: 1299.5, exclusive: false });
    expect(compiled("price:<=12,5").filter).toEqual({ type: "price", max: 12.5, exclusive: false });
    expect(compiled("rating:>4").filter).toEqual({ type: "rating", min: 4, exclusive: true });
    expect(compiled("-type:article").filter).toEqual({ type: "not", filter: { type: "kind", kind: "article" } });
    expect(compiled("type:post by:@Wrén").filter).toEqual({ type: "and", filters: [{ type: "kind", kind: "post" }, { type: "author", author: "wren" }] });
    expect(compiled('by:"Jane  Doe"').filter).toEqual({ type: "author", author: "jane doe" });
    expect(compiled("-type:video").filter).toEqual({ type: "not", filter: { type: "kind", kind: "video" } });
    expect(compiled("type:repository").filter).toEqual({ type: "kind", kind: "repository" });
    expect(compiled("type:Repo").filter).toEqual({ type: "kind", kind: "repository" });
    expect(compiled("type:Paper").filter).toEqual({ type: "kind", kind: "paper" });
    for (const alias of ["snippet", "Gist", "paste"]) expect(compiled(`type:${alias}`).filter).toEqual({ type: "kind", kind: "snippet" });
    expect(compiled("type:gist by:Ana-Ferro").filter).toEqual({ type: "and", filters: [{ type: "kind", kind: "snippet" }, { type: "author", author: "ana-ferro" }] });
    for (const type of ["book", "movie", "podcast", "music"] as const) expect(compiled(`type:${type}`).filter).toEqual({ type: "kind", kind: type });
    for (const type of ["event", "place", "app", "job"] as const) expect(compiled(`type:${type}`).filter).toEqual({ type: "kind", kind: type });
    expect(compiled("type:game").problems).toHaveLength(1);
    expect(compiled("type:restaurant").problems).toHaveLength(1);
    expect(compiled("type:film").filter).toEqual({ type: "kind", kind: "movie" });
    expect(compiled("type:TV").filter).toEqual({ type: "kind", kind: "movie" });
    expect(compiled("type:album").problems).toHaveLength(1);
    expect(compiled("type:repos").problems).toEqual(["type: expects article, product, recipe, post, video, repository, snippet, paper, question, discussion, book, movie, podcast, music, event, place, app, or job"]);
    expect(compiled("type:12 price:cheap rating:>=").problems).toEqual([
      "type: expects article, product, recipe, post, video, repository, snippet, paper, question, discussion, book, movie, podcast, music, event, place, app, or job",
      "price: expects a number like <50 or >=100",
      "rating: expects a number like >=4",
    ]);
  });

  test("kind: compiles to the types of that kind, for every kind, ignoring case and with type:'s short names", () => {
    const kind = (type: DetailsType): Filter => ({ type: "kind", kind: type });
    const kinds = [...new Set(DETAILS_TYPES.flatMap((type) => kindsOf(type)))];
    for (const wanted of kinds) {
      const result = compiled(`kind:${wanted}`);
      expect(result.problems, wanted).toEqual([]);
      const listed = result.filter.type === "or" ? result.filter.filters : [result.filter];
      expect(listed, wanted).toEqual(expect.arrayContaining(DETAILS_TYPES.filter((type) => kindsOf(type).includes(wanted)).map(kind)));
      expect(listed, wanted).toHaveLength(DETAILS_TYPES.filter((type) => kindsOf(type).includes(wanted)).length);
    }
    const article: Filter = { type: "or", filters: [kind("article"), kind("paper")] };
    expect(compiled("kind:Article").filter).toEqual(article);
    expect(compiled("kind:recipe").filter).toEqual(kind("recipe"));
    expect(compiled("kind:Film").filter).toEqual(kind("movie"));
    expect(compiled("kind:thread").filter).toEqual(compiled("kind:discussion").filter);
    expect(compiled("-kind:article").filter).toEqual({ type: "not", filter: article });
    expect(compiled("kind:article OR tag:x").filter).toEqual({ type: "or", filters: [article, { type: "tag", tag: "x" }] });
    expect(compiled("-(kind:article tag:x)").filter).toEqual({ type: "not", filter: { type: "and", filters: [article, { type: "tag", tag: "x" }] } });
    expect(renderQuery(parseQuery('-KIND:"Article" (kind:media OR tag:x)'))).toBe("-kind:Article kind:media OR tag:x");
    expect(compiled("kind:game kind:constructor tag:x")).toMatchObject({ filter: { type: "tag", tag: "x" }, problems: ["kind: expects article, discussion, video, media, or a type like recipe"] });
    expect(compiled("kind:")).toMatchObject({ filter: { type: "and", filters: [] }, problems: [] });
  });

  test("is:starred matches starred bookmarks and keeps the view's leaving out of archived ones", () => {
    expect(compiled("is:Starred").filter).toEqual({ type: "starred" });
    expect(compiled("is:starred").archived).toBe(false);
    expect(matches("is:starred", facets({ starred: true }))).toBe(true);
    expect(matches("is:starred", facets({ starred: false }))).toBe(false);
    expect(matches("-is:starred", facets({ starred: false }))).toBe(true);
    expect(matches("is:starred is:archived", facets({ starred: true, archived: true }))).toBe(true);
  });

  test("a filter with a bad value is left out with a note, and the rest still runs", () => {
    const result = compiled("kite before:yesterday tag:a OR after:2025-13 on:7d");
    expect(result.problems).toEqual(["before: expects a date like 2025-01-31", "after: expects a date like 2025-01-31", "on: expects a date like 2025-01-31"]);
    expect(result.words).toBe("kite");
    expect(result.filter).toEqual({ type: "tag", tag: "a" });
    expect(compiled("-before:x").filter).toEqual({ type: "and", filters: [] });
  });

  test("an empty value is left out without a note", () => {
    expect(compiled("tag: in: site: is: before:")).toEqual({ words: "", prefix: false, filter: { type: "and", filters: [] }, problems: [], archived: false });
  });
});

describe("dates", () => {
  const utc = (...parts: [number, number, number?, number?, number?]) => Date.UTC(parts[0], parts[1], parts[2] ?? 1, parts[3] ?? 0, parts[4] ?? 0);

  test("a year, a month, or a day means its whole span", () => {
    expect(compiled("on:2024").filter).toEqual({ type: "saved", after: utc(2024, 0), before: utc(2025, 0) });
    expect(compiled("on:2024-02").filter).toEqual({ type: "saved", after: utc(2024, 1), before: utc(2024, 2) });
    expect(compiled("on:2024-2-29").filter).toEqual({ type: "saved", after: utc(2024, 1, 29), before: utc(2024, 2, 1) });
    expect(compiled("on:2024/12/31").filter).toEqual({ type: "saved", after: utc(2024, 11, 31), before: utc(2025, 0, 1) });
    expect(compiled("changed:2024-12").filter).toEqual({ type: "changed", after: utc(2024, 11), before: utc(2025, 0) });
  });

  test("before: is before the date's start and after: is from its start", () => {
    expect(compiled("after:2025-01 before:2025-02").filter).toEqual({ type: "and", filters: [{ type: "saved", after: utc(2025, 0) }, { type: "saved", before: utc(2025, 1) }] });
    expect(matches("after:2025-01-01", facets({ created: utc(2025, 0, 1) }))).toBe(true);
    expect(matches("before:2025-01-01", facets({ created: utc(2025, 0, 1) }))).toBe(false);
    expect(matches("before:2025-01-01", facets({ created: utc(2025, 0, 1) - 1 }))).toBe(true);
  });

  test("rejects dates that don't exist", () => {
    for (const value of ["2023-02-29", "2025-04-31", "2025-00", "2025-13", "999", "20250", "2025-1-1-1", "-1d", "1h", "yesterday"]) {
      expect(compiled(`on:${value}`).problems, value).toEqual(["on: expects a date like 2025-01-31"]);
    }
  });

  test("relative dates count back in calendar units from now, across month and year boundaries", () => {
    // NOW is 2025-03-31 15:30 UTC.
    expect(compiled("after:7d").filter).toEqual({ type: "saved", after: utc(2025, 2, 24, 15, 30) });
    expect(compiled("after:2w").filter).toEqual({ type: "saved", after: utc(2025, 2, 17, 15, 30) });
    expect(compiled("after:31d").filter).toEqual({ type: "saved", after: utc(2025, 1, 28, 15, 30) });
    expect(compiled("after:1m").filter).toEqual({ type: "saved", after: utc(2025, 1, 28, 15, 30) });
    expect(compiled("after:3m").filter).toEqual({ type: "saved", after: utc(2024, 11, 31, 15, 30) });
    expect(compiled("after:4m").filter).toEqual({ type: "saved", after: utc(2024, 10, 30, 15, 30) });
    expect(compiled("before:1y").filter).toEqual({ type: "saved", before: utc(2024, 2, 31, 15, 30) });
    expect(compiled("changed:1y").filter).toEqual({ type: "changed", after: utc(2024, 2, 31, 15, 30) });
    const leap = Date.UTC(2024, 1, 29, 8);
    expect(compiled("after:1y", UTC, leap).filter).toEqual({ type: "saved", after: Date.UTC(2023, 1, 28, 8) });
    expect(compiled("after:12m", UTC, leap).filter).toEqual({ type: "saved", after: Date.UTC(2023, 1, 28, 8) });
    expect(compiled("after:0d").filter).toEqual({ type: "saved", after: NOW });
  });

  test("dates are local to the calendar's time zone", () => {
    const newYork = zoneCalendar("America/New_York");
    expect(compiled("on:2025-01-01", newYork).filter).toEqual({ type: "saved", after: utc(2025, 0, 1, 5), before: utc(2025, 0, 2, 5) });
    // The day clocks move forward has 23 hours there.
    expect(compiled("on:2025-03-09", newYork).filter).toEqual({ type: "saved", after: utc(2025, 2, 9, 5), before: utc(2025, 2, 10, 4) });
    const kolkata = zoneCalendar("Asia/Kolkata");
    expect(compiled("on:2025-03", kolkata).filter).toEqual({ type: "saved", after: utc(2025, 1, 28, 18, 30), before: utc(2025, 2, 31, 18, 30) });
    const chatham = zoneCalendar("Pacific/Chatham");
    expect(compiled("before:2025", chatham).filter).toEqual({ type: "saved", before: Date.UTC(2024, 11, 31, 10, 15) });
    // Santiago skips midnight on the day clocks move forward; the day starts at 1:00.
    const santiago = zoneCalendar("America/Santiago");
    expect(compiled("on:2024-09-08", santiago).filter).toEqual({ type: "saved", after: utc(2024, 8, 8, 4), before: utc(2024, 8, 9, 3) });
  });

  test("the summary's months are the spans on: gives each label, in local time", () => {
    for (const zone of ["America/Los_Angeles", "Asia/Kolkata", "Pacific/Chatham", "UTC"]) {
      const calendar = zoneCalendar(zone);
      const { starts, labels } = savedMonths(calendar, Date.UTC(2025, 2, 15));
      expect(labels[0]).toBe("1970-01");
      expect(labels.at(-1)).toBe("2025-04");
      expect(starts).toHaveLength(labels.length + 1);
      labels.forEach((label, i) => {
        expect(compiled(`on:${label}`, calendar).filter, `${zone} ${label}`).toEqual({ type: "saved", after: starts[i], before: starts[i + 1] });
      });
    }
  });

  test("a relative date keeps the local time of day across a change of clocks", () => {
    const newYork = zoneCalendar("America/New_York");
    // 2025-03-10 12:00 in New York, the day after clocks moved forward.
    const now = utc(2025, 2, 10, 16);
    expect(compiled("after:1d", newYork, now).filter).toEqual({ type: "saved", after: utc(2025, 2, 9, 16) });
    expect(compiled("after:2d", newYork, now).filter).toEqual({ type: "saved", after: utc(2025, 2, 8, 17) });
  });

  test("the local calendar agrees with the time zone the tests run in", () => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const intl = zoneCalendar(zone);
    for (const [year, month, day] of [
      [2025, 0, 1],
      [2025, 2, 9],
      [2025, 10, 2],
      [1999, 11, 31],
    ] as const) {
      expect(LOCAL_CALENDAR.time(year, month, day)).toBe(intl.time(year, month, day));
    }
    expect(LOCAL_CALENDAR.parts(NOW)).toEqual(intl.parts(NOW));
  });
});

describe("searchPlan", () => {
  const plan = (view: Parameters<typeof searchPlan>[0], text: string, saved?: string) => searchPlan(view, compiled(text), saved === undefined ? undefined : compiled(saved));
  const notArchived: Filter = { type: "not", filter: { type: "archived" } };

  test("narrows the view with the typed filter", () => {
    expect(plan({ type: "all" }, "tag:x kite")).toEqual({ query: "kite", prefix: true, filter: { type: "and", filters: [notArchived, { type: "tag", tag: "x" }] }, problems: [] });
    expect(plan({ type: "all" }, "")).toEqual({ query: "", prefix: false, filter: notArchived, problems: [] });
  });

  test("a typed is:archived lifts the view's leaving out of archived bookmarks", () => {
    expect(plan({ type: "all" }, "is:archived").filter).toEqual({ type: "archived" });
    expect(plan({ type: "tag", tag: "x" }, "is:archived").filter).toEqual({ type: "and", filters: [{ type: "tag", tag: "x" }, { type: "archived" }] });
    expect(plan({ type: "archived" }, "-is:archived").filter).toEqual({ type: "and", filters: [{ type: "archived" }, { type: "not", filter: { type: "archived" } }] });
    expect(plan({ type: "all" }, "-is:archived").filter).toEqual({ type: "and", filters: [notArchived, notArchived] });
    expect(plan({ type: "all" }, "is:archived OR tag:x").filter).toEqual({ type: "or", filters: [{ type: "archived" }, { type: "tag", tag: "x" }] });
  });

  test("a saved query's words filter without ranking and match whole words, and the typed words rank", () => {
    const result = searchPlan({ type: "collection", id: work }, compiled("surf"), compileQuery(parseQuery("kite -tag:read in:Nowhere"), { now: NOW, calendar: UTC, collections, prefix: false }));
    expect(result.query).toBe("surf");
    expect(result.filter).toEqual({
      type: "and",
      filters: [
        { type: "and", filters: [notArchived, { type: "collections", ids: [work], descendants: true }] },
        {
          type: "and",
          filters: [
            { type: "not", filter: { type: "tag", tag: "read" } },
            { type: "collections", ids: [], descendants: true },
          ],
        },
        { type: "words", query: "kite", prefix: false },
      ],
    });
    expect(result.problems).toEqual(["No collection named “Nowhere”"]);
    expect(result.prefix).toBe(true);
    const nested = compileQuery(parseQuery("tag:a OR rye"), { now: NOW, prefix: false });
    expect(nested.filter).toEqual({ type: "or", filters: [{ type: "tag", tag: "a" }, { type: "words", query: "rye", prefix: false }] });
  });

  test("a saved query and the query an update joins it into list the same bookmarks", () => {
    const viewed = searchPlan({ type: "all" }, compiled("notes"), compileQuery(parseQuery("rye"), { now: NOW, prefix: false }));
    const updated = searchPlan({ type: "all" }, compiled(""), compileQuery(parseQuery(joinQueries("rye", "notes")), { now: NOW, prefix: false }));
    const wholeWords = (plan: ReturnType<typeof searchPlan>) => JSON.stringify(plan.filter).match(/"words","query":"[^"]*","prefix":(true|false)/g);
    expect(wholeWords(viewed)).toEqual(['"words","query":"rye","prefix":false']);
    expect(wholeWords(updated)).toEqual(['"words","query":"rye notes","prefix":false']);
  });
});

test("queryHas finds a key under negations and groups and skips empty values", () => {
  expect(queryHas(parseQuery("a -(b OR in:Work)"), "in")).toBe(true);
  expect(queryHas(parseQuery("in: tag:x"), "in")).toBe(false);
});
