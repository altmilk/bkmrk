import { describe, expect, test } from "vitest";
import type { BookmarkDetails } from "./details.ts";
import {
  detailsKeywords,
  SIMILAR_INPUT_TERMS,
  SIMILAR_HITS,
  SIMILAR_TERMS,
  similarInput,
  similarRequest,
  suggestEvidence,
  SUGGEST_SETTINGS,
  suggestTags,
  type SimilarEvidence,
  type SuggestSettings,
} from "./suggest.ts";

const NONE = { docs: 0, tagged: 0, tags: [] };

function evidence(over: Partial<SimilarEvidence> = {}): SimilarEvidence {
  return { docs: 100, tagged: 60, terms: [], hits: [], site: NONE, kind: NONE, keywords: [], ...over };
}

describe("similarInput", () => {
  test("weighs title terms over page text terms and drops one-letter terms and numbers", () => {
    const input = similarInput({ title: "Sourdough bread", address: "https://www.bakery.example/a" }, "bread a 2024 crumb crumb");
    const weights = new Map(input.terms);
    expect(weights.get("sourdough")).toBeCloseTo(1 + Math.log(3));
    expect(weights.get("bread")).toBeCloseTo(1 + Math.log(4));
    expect(weights.get("crumb")).toBeCloseTo(1 + Math.log(2));
    expect(weights.has("a")).toBe(false);
    expect(weights.has("2024")).toBe(false);
    expect(input.site).toBe("bakery.example");
    expect(input.kind).toBe("");
    expect(input.keywords).toEqual([]);
  });

  test("keeps the heaviest terms, ties broken by the term, the same every time", () => {
    const words = Array.from({ length: SIMILAR_INPUT_TERMS + 50 }, (_, index) => `w${index.toString(36)}x`);
    const first = similarInput({ title: "", address: "" }, words.join(" "));
    const second = similarInput({ title: "", address: "" }, [...words].reverse().join(" "));
    expect(first.terms).toHaveLength(SIMILAR_INPUT_TERMS);
    expect(second.terms).toEqual(first.terms);
    const names = first.terms.map(([term]) => term);
    expect(names).toEqual([...names].sort());
  });

  test("reads an empty bookmark as no terms", () => {
    expect(similarInput({ title: "", address: "" }, "")).toEqual({ terms: [], site: "", kind: "", keywords: [] });
  });

  test("takes the details' type and keywords", () => {
    const details = { type: "recipe", name: "Pie", keywords: ["Comfort Food", "Baking"], category: "Dessert" } as unknown as BookmarkDetails;
    const input = similarInput({ title: "Pie", address: "https://pies.example/" }, "", details);
    expect(input.kind).toBe("recipe");
    expect(input.keywords).toEqual(expect.arrayContaining(["comfort food", "comfort-food", "baking", "dessert"]));
  });
});

describe("detailsKeywords", () => {
  test("puts each keyword in a tag's stored form with its spaced and hyphenated variants", () => {
    const details = { type: "repository", topics: ["Machine-Learning", "  Rust "] } as unknown as BookmarkDetails;
    expect(detailsKeywords(details).sort()).toEqual(["machine learning", "machine-learning", "rust"]);
  });

  test("skips values that aren't text or don't make a tag", () => {
    const details = { type: "recipe", keywords: [3, "", null, "ok"], cuisine: { name: "x" } } as unknown as BookmarkDetails;
    expect(detailsKeywords(details)).toEqual(["ok"]);
    expect(detailsKeywords(undefined)).toEqual([]);
  });
});

describe("similarRequest", () => {
  test("names the input, the filter, the excluded ids, and the query's sizes, leaving out an empty site and type", () => {
    const input = { terms: [["bread", 2]] as [string, number][], site: "", kind: "", keywords: ["bread"] };
    expect(similarRequest(input, { type: "all" }, ["a"])).toEqual({
      terms: [["bread", 2]],
      filter: { type: "all" },
      exclude: ["a"],
      keep: SIMILAR_TERMS,
      hits: SIMILAR_HITS,
      keywords: ["bread"],
    });
    expect(similarRequest({ ...input, site: "a.example", kind: "recipe" }, null, [])).toMatchObject({ site: "a.example", kind: "recipe" });
  });
});

describe("suggestEvidence", () => {
  test("weighs similar bookmarks' tags by their scores against the top one", () => {
    const found = suggestEvidence(
      evidence({
        hits: [
          ["a", 10, ["bread"]],
          ["b", 5, ["bread", "cake"]],
          ["c", 4, []],
        ],
      }),
    );
    expect(found.get("bread")?.similar).toBeCloseTo(1.5 / (1.5 + SUGGEST_SETTINGS.similarPrior));
    expect(found.get("cake")?.similar).toBeCloseTo(0.5 / (1.5 + SUGGEST_SETTINGS.similarPrior));
  });

  test("needs `minSimilar` tagged similar bookmarks before the similar source counts", () => {
    expect(suggestEvidence(evidence({ hits: [["a", 10, ["bread"]]] })).size).toBe(0);
  });

  test("counts a tag on a site's and a type's bookmarks with their pseudo-counts, and a keyword that is a tag in full", () => {
    const found = suggestEvidence(
      evidence({
        site: { docs: 10, tagged: 8, tags: [["bread", 6]] },
        kind: { docs: 40, tagged: 30, tags: [["food", 30]] },
        keywords: [["baking", 3]],
      }),
    );
    expect(found.get("bread")).toEqual({ site: 6 / (8 + SUGGEST_SETTINGS.sitePrior) });
    expect(found.get("food")).toEqual({ kind: 30 / (30 + SUGGEST_SETTINGS.kindPrior) });
    expect(found.get("baking")).toEqual({ keyword: 1 });
  });

  test("counts a site's tag only when at least 3 of its bookmarks carry it and they are more than half of its tagged ones", () => {
    const site = (tags: [string, number][], tagged: number) => suggestEvidence(evidence({ site: { docs: tagged + 2, tagged, tags } }));
    expect(site([["bread", 2]], 2).get("bread")).toBeUndefined();
    expect(site([["bread", 3]], 3).get("bread")).toEqual({ site: 3 / (3 + SUGGEST_SETTINGS.sitePrior) });
    expect(site([["bread", 4], ["news", 4]], 8).size).toBe(0);
    expect(site([["bread", 5], ["news", 3]], 8).get("bread")).toEqual({ site: 5 / (8 + SUGGEST_SETTINGS.sitePrior) });
    expect(site([["bread", 5], ["news", 3]], 8).get("news")).toBeUndefined();
  });
});

describe("suggestTags", () => {
  const strong = evidence({
    hits: [
      ["a", 9, ["bread", "baking"]],
      ["b", 8, ["bread"]],
      ["c", 7, ["bread", "baking"]],
      ["d", 2, ["travel"]],
    ],
    site: { docs: 6, tagged: 6, tags: [["bread", 5], ["baking", 1]] },
  });

  test("combines the sources as independent chances and orders by score", () => {
    const tags = suggestTags(strong, []);
    expect(tags.map(({ tag }) => tag)).toEqual(["bread", "baking"]);
    const found = suggestEvidence(strong).get("bread") ?? {};
    const expected = 1 - (1 - SUGGEST_SETTINGS.weights.similar * (found.similar ?? 0)) * (1 - SUGGEST_SETTINGS.weights.site * (found.site ?? 0));
    expect(tags[0]?.score).toBe(Math.round(expected * 1000) / 1000);
    for (const { score } of tags) expect(score).toBeGreaterThanOrEqual(SUGGEST_SETTINGS.threshold);
    for (const { score } of tags) expect(score).toBeLessThanOrEqual(1);
  });

  test("never suggests a tag the bookmark has", () => {
    expect(suggestTags(strong, ["bread"]).map(({ tag }) => tag)).toEqual(["baking"]);
  });

  test("suggests nothing below the threshold and nothing from a library with too few tagged candidates", () => {
    expect(suggestTags(strong, [], { ...SUGGEST_SETTINGS, threshold: 1 })).toEqual([]);
    expect(suggestTags({ ...strong, tagged: SUGGEST_SETTINGS.minTagged - 1 }, [])).toEqual([]);
    expect(suggestTags(evidence(), [])).toEqual([]);
  });

  test("a type's tags alone never reach the threshold", () => {
    const kind = evidence({ kind: { docs: 1000, tagged: 1000, tags: [["food", 1000]] } });
    expect(suggestTags(kind, [])).toEqual([]);
  });

  test("breaks equal scores by tag and keeps at most `limit`", () => {
    const settings: SuggestSettings = { ...SUGGEST_SETTINGS, limit: 3 };
    const keywords: [string, number][] = [["zeta", 1], ["alpha", 1], ["mid", 1], ["beta", 1]];
    const tags = suggestTags(evidence({ keywords }), [], settings);
    expect(tags).toEqual([
      { tag: "alpha", score: SUGGEST_SETTINGS.weights.keyword },
      { tag: "beta", score: SUGGEST_SETTINGS.weights.keyword },
      { tag: "mid", score: SUGGEST_SETTINGS.weights.keyword },
    ]);
    expect(suggestTags(evidence({ keywords: [...keywords].reverse() }), [], settings)).toEqual(tags);
  });

  test("gives the same answer for hits in any order", () => {
    const shuffled = { ...strong, hits: [...strong.hits].reverse() };
    expect(suggestTags(shuffled, [])).toEqual(suggestTags(strong, []));
  });
});
