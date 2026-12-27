import { describe, expect, test } from "vitest";
import { FILTER_DEPTH, FILTER_NODES, filterTest, hasLinkFilter, parseFilter, resolveFilter, type Facets, type Filter } from "./filter.ts";
import type { Id } from "./id.ts";
import { deviceA, Replica } from "./test-helpers.ts";
import { viewFilter } from "./views.ts";

const newId = new Replica(deviceA, 3).newId;
const [work, projects, reading, gone] = [newId(), newId(), newId(), newId()];
const parents = new Map<Id, Id | null>([
  [work, null],
  [projects, work],
  [reading, null],
]);

function facets(more: Partial<Facets>): Facets {
  return { id: newId(), archived: false, starred: false, tags: [], collections: [], site: "example.com", created: 0, changed: 0, hasNotes: false, hasText: false, ...more };
}

const matches = (filter: Filter, bookmark: Facets) => filterTest(resolveFilter(filter, parents))(bookmark);

describe("parseFilter", () => {
  const valid: Filter[] = [
    { type: "all" },
    { type: "tag", tag: "news" },
    { type: "collections", ids: [work, reading], descendants: true },
    { type: "site", site: "example.com" },
    { type: "archived" },
    { type: "unfiled" },
    { type: "hasText" },
    { type: "hasNotes" },
    { type: "hasTags" },
    { type: "words", query: "kite surf", prefix: true },
    { type: "saved", after: 1, before: 2 },
    { type: "changed", before: 5 },
    { type: "and", filters: [] },
    { type: "or", filters: [{ type: "not", filter: { type: "archived" } }, { type: "tag", tag: "x" }] },
  ];

  test("accepts every filter shape, returning an equal copy that survives JSON", () => {
    for (const filter of valid) {
      const parsed = parseFilter(JSON.parse(JSON.stringify(filter)));
      expect(parsed, JSON.stringify(filter)).toEqual(filter);
      expect(parsed).not.toBe(filter);
    }
  });

  test.each([
    ["an unknown type", { type: "folder" }],
    ["an extra key", { type: "archived", value: true }],
    ["a tag that isn't a string", { type: "tag", tag: 3 }],
    ["an empty site", { type: "site", site: "" }],
    ["words without prefix", { type: "words", query: "kite" }],
    ["words with an empty query", { type: "words", query: "", prefix: false }],
    ["an unpaired surrogate", { type: "tag", tag: "\ud800" }],
    ["a collection id that isn't an id", { type: "collections", ids: ["work"], descendants: true }],
    ["collections without descendants", { type: "collections", ids: [] }],
    ["a time that isn't finite", { type: "saved", after: Number.NaN }],
    ["a time given as a string", { type: "changed", before: "2026" }],
    ["filters that aren't a list", { type: "and", filters: { type: "all" } }],
    ["an invalid filter inside", { type: "or", filters: [{ type: "all" }, { type: "nope" }] }],
    ["not without a filter", { type: "not" }],
    ["an array", [{ type: "all" }]],
    ["null", null],
  ])("rejects %s", (_what, value) => {
    expect(parseFilter(value)).toBeUndefined();
  });

  test("rejects filters nested deeper than FILTER_DEPTH or with more than FILTER_NODES nodes", () => {
    let deep: Filter = { type: "all" };
    for (let i = 1; i < FILTER_DEPTH; i++) deep = { type: "not", filter: deep };
    expect(parseFilter(deep)).toEqual(deep);
    expect(parseFilter({ type: "not", filter: deep })).toBeUndefined();
    const wide = (n: number): Filter => ({ type: "or", filters: Array.from({ length: n - 1 }, () => ({ type: "archived" })) });
    expect(parseFilter(wide(FILTER_NODES))).toBeDefined();
    expect(parseFilter(wide(FILTER_NODES + 1))).toBeUndefined();
  });
});

describe("resolveFilter and filterTest", () => {
  test("a collection matches the collections inside it only with descendants, and a collection that isn't live matches nothing", () => {
    const inProjects = facets({ collections: [projects] });
    expect(matches({ type: "collections", ids: [work], descendants: true }, inProjects)).toBe(true);
    expect(matches({ type: "collections", ids: [work], descendants: false }, inProjects)).toBe(false);
    expect(resolveFilter({ type: "collections", ids: [gone], descendants: true }, parents)).toEqual({ type: "none" });
    expect(matches({ type: "collections", ids: [gone], descendants: true }, facets({ collections: [gone] }))).toBe(false);
  });

  test("unfiled matches bookmarks in no live collection", () => {
    for (const id of parents.keys()) expect(matches({ type: "unfiled" }, facets({ collections: [id] })), id).toBe(false);
    expect(matches({ type: "unfiled" }, facets({ collections: [gone] }))).toBe(true);
    expect(matches({ type: "unfiled" }, facets({ collections: [] }))).toBe(true);
    expect(matches({ type: "unfiled" }, facets({ collections: [gone, reading] }))).toBe(false);
    expect(resolveFilter({ type: "unfiled" }, new Map())).toEqual({ type: "all" });
  });

  test("a link filter resolves to the ids the device's link checks found, and to nothing without them", () => {
    const links = { broken: [reading as string], moved: [] } as never;
    expect(resolveFilter({ type: "link", status: "broken" }, parents, links)).toEqual({ type: "ids", ids: [reading] });
    expect(resolveFilter({ type: "link", status: "moved" }, parents, links)).toEqual({ type: "none" });
    expect(resolveFilter({ type: "not", filter: { type: "link", status: "broken" } }, parents)).toEqual({ type: "not", filter: { type: "none" } });
    expect(hasLinkFilter({ type: "and", filters: [{ type: "tag", tag: "x" }, { type: "not", filter: { type: "link", status: "moved" } }] })).toBe(true);
    expect(hasLinkFilter({ type: "tag", tag: "x" })).toBe(false);
    expect(parseFilter({ type: "link", status: "broken" })).toEqual({ type: "link", status: "broken" });
    expect(parseFilter({ type: "link", status: "gone" })).toBeUndefined();
  });

  test("time ranges include `after` and exclude `before`", () => {
    const saved = facets({ created: 100, changed: 200 });
    expect(matches({ type: "saved", after: 100, before: 101 }, saved)).toBe(true);
    expect(matches({ type: "saved", before: 100 }, saved)).toBe(false);
    expect(matches({ type: "changed", after: 200.5 }, saved)).toBe(false);
    expect(matches({ type: "changed", after: 199.5 }, saved)).toBe(true);
  });

  test("and, or, and not combine; and of none matches everything and or of none matches nothing", () => {
    const tagged = facets({ tags: ["news"], site: "news.example" });
    expect(matches({ type: "and", filters: [] }, tagged)).toBe(true);
    expect(matches({ type: "or", filters: [] }, tagged)).toBe(false);
    expect(matches({ type: "and", filters: [{ type: "tag", tag: "news" }, { type: "not", filter: { type: "site", site: "example.com" } }] }, tagged)).toBe(true);
    expect(matches({ type: "or", filters: [{ type: "archived" }, { type: "hasText" }] }, tagged)).toBe(false);
  });

  test("words resolve to the query's terms; a query of no words matches nothing, and a blank one everything", () => {
    expect(resolveFilter({ type: "words", query: "Café surf", prefix: false }, parents)).toEqual({ type: "words", words: ["cafe", "surf"], prefix: false });
    expect(resolveFilter({ type: "words", query: "!!", prefix: true }, parents)).toEqual({ type: "none" });
    expect(resolveFilter({ type: "words", query: " ", prefix: true }, parents)).toEqual({ type: "all" });
  });

  test("a site matches itself and its subdomains", () => {
    expect(matches({ type: "site", site: "example.com" }, facets({ site: "a.b.example.com" }))).toBe(true);
    expect(matches({ type: "site", site: "example.com" }, facets({ site: "badexample.com" }))).toBe(false);
  });

  test("a hasText filter on facets that don't say throws", () => {
    const unknown: Facets = facets({});
    delete unknown.hasText;
    expect(() => matches({ type: "hasText" }, unknown)).toThrow(/page text/);
  });

  test("each view's filter lists what the view holds", () => {
    const view = (bookmark: Facets) => ({
      all: matches(viewFilter({ type: "all" }), bookmark),
      unfiled: matches(viewFilter({ type: "unfiled" }), bookmark),
      archived: matches(viewFilter({ type: "archived" }), bookmark),
      work: matches(viewFilter({ type: "collection", id: work }), bookmark),
      plan: matches(viewFilter({ type: "tag", tag: "plan" }), bookmark),
    });
    expect(view(facets({ tags: ["plan"], collections: [projects] }))).toEqual({ all: true, unfiled: false, archived: false, work: true, plan: true });
    expect(view(facets({ tags: ["plan"], collections: [work], archived: true }))).toEqual({ all: false, unfiled: false, archived: true, work: false, plan: false });
    expect(view(facets({ collections: [gone] }))).toEqual({ all: true, unfiled: true, archived: false, work: false, plan: false });
  });
});
