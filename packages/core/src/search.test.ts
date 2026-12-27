import { describe, expect, test } from "vitest";
import { resolveFilter, type EngineFilter } from "./filter.ts";
import { compileQuery, parseQuery, querySite, searchPlan, shownWords } from "./query.ts";
import { matchSpans, searchDocument, searchTerms, searchWords, siteOf, textMark } from "./search.ts";
import { stampTime } from "./stamp.ts";
import { deviceA, Replica } from "./test-helpers.ts";

describe("searchDocument", () => {
  test("holds each field's terms, the address without its scheme, www., and escapes, and the values filters read", async () => {
    const replica = new Replica(deviceA);
    const [id, collection] = [replica.newId(), replica.newId()];
    await replica.apply([{ kind: "collection", type: "create", id: collection, set: { name: "Reading", parent: null } }]);
    await replica.apply([
      {
        kind: "bookmark",
        type: "create",
        id,
        createdAt: 7,
        set: { address: "https://www.Example.com/caf%C3%A9?q=1", title: "Title: Ünïcode", notes: "Notes", text: "Body text", archived: true, starred: true },
        add: { tags: ["news", "long read"], collections: [collection] },
      },
    ]);
    const bookmark = replica.bookmark(id);
    expect(searchDocument(bookmark, "Body text")).toEqual({
      id,
      created: 7,
      changed: stampTime(bookmark.changed),
      archived: true,
      starred: true,
      textMark: textMark("Body text"),
      title: "title unicode",
      address: "example com cafe q 1",
      notes: "notes",
      tagText: "long read news",
      text: "body text",
      tags: ["long read", "news"],
      collections: [collection],
      site: "example.com",
      titleKey: "title: unicode",
      details: "",
      kind: "",
      authors: [],
      price: -1,
      rating: -1,
    });
  });

  test("holds the details' words, type, price, and rating", async () => {
    const replica = new Replica(deviceA);
    const id = replica.newId();
    await replica.apply([{ kind: "bookmark", type: "create", id, set: { address: "https://example.com/kettle" } }]);
    const product = { type: "product", name: "Kettle", brand: "Acme", price: { text: "$49.99", amount: 49.99 }, rating: { value: 4.5 } } as const;
    expect(searchDocument(replica.bookmark(id), "", product)).toMatchObject({ details: "kettle acme", kind: "product", price: 49.99, rating: 4.5 });
    const recipe = { type: "recipe", name: "Soup", authors: ["Ada Cook"], ingredients: ["2 cups Lentils"], steps: ["Simmer."], sections: [{ name: "Broth", start: 0 }] } as const;
    expect(searchDocument(replica.bookmark(id), "", { ...recipe, authors: [...recipe.authors], ingredients: [...recipe.ingredients], steps: [...recipe.steps], sections: [...recipe.sections] })).toMatchObject({
      details: "soup ada cook 2 cups lentils simmer broth",
      kind: "recipe",
      price: -1,
    });
  });

  test("adds an internationalized host in Unicode and keeps an address whose escapes don't decode", async () => {
    const replica = new Replica(deviceA);
    const [idn, broken] = [replica.newId(), replica.newId()];
    await replica.apply([
      { kind: "bookmark", type: "create", id: idn, set: { address: "https://bücher.example/reihe" } },
      { kind: "bookmark", type: "create", id: broken, set: { address: "http://example.com/%E0%A4%A" } },
    ]);
    expect(searchDocument(replica.bookmark(idn), "")).toMatchObject({ address: "xn bcher kva example reihe bucher example", site: "xn--bcher-kva.example" });
    expect(searchDocument(replica.bookmark(broken), "")?.address).toBe("example com e0 a4 a");
  });

  test("is undefined for a deleted bookmark", async () => {
    const replica = new Replica(deviceA);
    const id = replica.newId();
    await replica.apply([{ kind: "bookmark", type: "create", id, set: { address: "https://example.com/" } }]);
    await replica.apply([{ kind: "bookmark", type: "delete", id }]);
    expect(searchDocument(replica.bookmark(id), "")).toBeUndefined();
  });
});

describe("siteOf", () => {
  test("writes a host as site: reads it: without a trailing dot, and without www. when two labels follow", () => {
    for (const [address, site] of [
      ["https://example.com./a", "example.com"],
      ["https://www.example.com./", "example.com"],
      ["https://www.com/", "www.com"],
      ["https://www.co.uk/", "co.uk"],
      ["http://localhost:8080/", "localhost"],
      ["https://docs.example.com/", "docs.example.com"],
    ] as const) {
      expect(siteOf(address), address).toBe(site);
      expect(querySite(address), address).toBe(site);
    }
  });
});

describe("searchWords", () => {
  test("holds each word once, at its last place, so the last word stays the prefix", () => {
    expect(searchWords("kite surf kite")).toEqual({ words: ["surf", "kite"], prefix: true });
    expect(searchWords("字".repeat(10_000))).toEqual({ words: ["字"], prefix: true });
  });

  test("matches everything for an empty query and nothing for characters without words", () => {
    expect(searchWords(" \t ")).toEqual({ words: [], prefix: false });
    for (const query of ["!!!", "  -- / ", "́"]) expect(searchWords(query), query).toBeUndefined();
  });

  test("reads pasted addresses as stored addresses read, and drops http, https, and www unless they are the only words", () => {
    expect(searchWords("HTTPS://EXAMPLE.COM:443/docs/./old/../page")).toEqual({ words: ["example", "com", "docs", "page"], prefix: true });
    expect(searchWords("https://www.büch")).toEqual({ words: ["buch"], prefix: true });
    expect(searchWords("zeppelins www")).toEqual({ words: ["zeppelins"], prefix: true });
    expect(searchWords("https://www.")).toEqual({ words: ["https", "www"], prefix: true });
  });

  test("finds a paper by a pasted DOI or arXiv id, with doi:, a doi.org address, arXiv:, or a version", async () => {
    const replica = new Replica(deviceA);
    const id = replica.newId();
    await replica.apply([{ kind: "bookmark", type: "create", id, set: { address: "https://journal.example/articles/x" } }]);
    const paper = { type: "paper", title: "Lantern Fish", authors: ["Ana Ferro"], venue: "Journal of Night Fish", doi: "10.5555/jx-2026-0117", arxiv: "4906.03762" } as const;
    const held = new Set(searchDocument(replica.bookmark(id), "", { ...paper, authors: [...paper.authors] })?.details.split(" "));
    for (const query of ["10.5555/jx-2026-0117", "doi:10.5555/jx-2026-0117", "https://doi.org/10.5555/jx-2026-0117", "https://dx.doi.org/10.5555/JX-2026-0117", "4906.03762", "arXiv:4906.03762", "4906.03762v5", "arXiv:4906.03762v5", "arxiv 4906.03762"]) {
      const words = searchWords(query)?.words ?? [];
      expect(words.length, query).toBeGreaterThan(0);
      expect(words.filter((word) => !held.has(word)), query).toEqual([]);
    }
    expect(searchWords("hep-th/9901001v2")?.words).toEqual(["hep", "th", "9901001"]);
  });
});

describe("matchSpans", () => {
  const marked = (text: string, query: string, saved?: string) => matchSpans(text, shownWords(query, saved)).map(([start, end]) => text.slice(start, end));

  function planMatches(query: string, saved: string | undefined, term: string): boolean {
    const plan = searchPlan(undefined, compileQuery(parseQuery(query), { now: 0 }), saved === undefined ? undefined : compileQuery(parseQuery(saved), { now: 0, prefix: false }));
    const sets: { words: string[]; prefix: boolean }[] = [];
    const ranked = searchWords(plan.query);
    if (ranked !== undefined) sets.push({ words: ranked.words, prefix: plan.prefix });
    const walk = (filter: EngineFilter, negated: boolean) => {
      if (filter.type === "words" && !negated) sets.push(filter);
      else if (filter.type === "and" || filter.type === "or") for (const item of filter.filters) walk(item, negated);
      else if (filter.type === "not") walk(filter.filter, !negated);
    };
    walk(resolveFilter(plan.filter, new Map()), false);
    return sets.some(({ words, prefix }) => words.some((word, i) => word === term || (prefix && i === words.length - 1 && term.startsWith(word))));
  }

  test("marks exactly the words whose terms the search's plan matches", () => {
    const text = "kite red greenery xylophone www kit green redder car cafe Café 東 京 c example com";
    const cases: [query: string, saved?: string][] = [
      ["kit (red OR green) ,"],
      ["(www OR x) www"],
      ["kit (red OR green)"],
      ["kite (red OR green)"],
      ["kit (red OR (green tag:x))"],
      ["kit kit"],
      ["-kit red"],
      ["(red OR -green) gre"],
      ["-(-red) gre"],
      ['"red car"'],
      ["c++ kit"],
      ["kit tag:x"],
      ["東京"],
      ["café"],
      ["https://www.example.com/ki"],
      ["www"],
      [""],
      ["OR"],
      ["("],
      ["-"],
      ["ki", "gree (x OR red)"],
      ["", "kit -green"],
      ["(car OR cafe)", "-(kite red)"],
    ];
    const words = text.split(" ");
    for (const [query, saved] of cases) {
      const expected = words.filter((word) => searchTerms(word).split(" ").some((term) => term !== "" && planMatches(query, saved, term)));
      expect(marked(text, query, saved), JSON.stringify([query, saved])).toEqual(expected);
    }
  });

  test("marks a word as a prefix only where the search matches it as one", () => {
    const text = "kite red greenery xylophone";
    expect(marked(text, "kit (red OR green) ,")).toEqual(["kite", "red"]);
    expect(marked(text, "kit (red OR green)")).toEqual(["red", "greenery"]);
    expect(marked(text, "(www OR x) www")).toEqual([]);
    expect(marked("Kites at the CAFÉ; a kit, kiting.", "cafe kit")).toEqual(["Kites", "CAFÉ", "kit", "kiting"]);
    expect(marked("Kites at the CAFÉ; a kit, kiting.", "kit cafe")).toEqual(["CAFÉ", "kit"]);
    expect(marked("東京の地図", "京")).toEqual(["京"]);
  });

  test("marks a saved search's stored words whole, beside the typed ones", () => {
    expect(marked("kite red greenery", "kit", "green")).toEqual(["kite"]);
    expect(marked("kite red greenery", "", "red -kite")).toEqual(["red"]);
    expect(shownWords("tag:kite has:text")).toEqual({ whole: [], prefixes: [] });
  });
});
