import { describe, expect, test } from "vitest";
import { DETAILS_LIMITS, DETAILS_MAX_LENGTH, detailsAuthors, detailsText, namesRepository, nextDetails, parseAmount, parsePriceRange, parseDate, parseDuration, parseSeconds, plainText, prepareDetails, repositoryPath, snippetAddress, totalMinutes, type BookmarkDetails } from "./details.ts";
import { seededRandom } from "./test-helpers.ts";

describe("plainText", () => {
  test("removes tags, comments, control and direction characters, decodes entities, and collapses whitespace", () => {
    expect(plainText("<b>Lentil</b>\n\tsoup<!-- x --> &amp; bread&#33;", 100)).toBe("Lentil soup & bread!");
    expect(plainText("<script>alert(1)</script>Soup", 100)).toBe("alert(1) Soup");
    expect(plainText("a\u0000b‮c⁦d‏e﻿", 100)).toBe("abcde");
    expect(plainText("&lt;img src=x onerror=alert(1)&gt;", 100)).toBe("<img src=x onerror=alert(1)>");
    expect(plainText("&#xD800;", 100)).toBe("&#xD800;");
    for (const value of ["", "  ", "<br>", 5, null, {}, ["a"]]) expect(plainText(value, 100), JSON.stringify(value)).toBeUndefined();
  });

  test("removes zero-width and invisible format characters, keeping a joiner only between characters it joins outside Latin text", () => {
    const tags = [..."hidden"].map((letter) => String.fromCodePoint(0xe0000 + letter.charCodeAt(0))).join("");
    expect(plainText(`Le\u200Bn\u2060t\u2062i\u206Al\u180E so\uFFF9u\uFFFBp\u{E0001}${tags}\u{E007F}`, 100)).toBe("Lentil soup");
    expect(plainText("so\u200Cu\u200Dp &#x200B;&#8203;bread", 100)).toBe("soup bread");
    for (const text of ["👨\u200D💻", "🏳\uFE0F\u200D🌈", "👩🏽\u200D🚀", "می\u200Cخواهم", "क्\u200Dष"]) expect(plainText(`Soup ${text}`, 100)).toBe(`Soup ${text}`);
    expect(plainText("ب\u200C\u200Cب ب\u200C ب a\u200D👍", 100)).toBe("بب ب ب a👍");
    expect(plainText("بب\u200Cب", 3)).toBe("بب");
    for (const text of ["👨\u200D💻 می\u200Cخواهم", "ب\u200C\u{E0041}ب"]) {
      const once = plainText(text, 100) as string;
      expect(plainText(once, 100)).toBe(once);
    }
    expect(prepareDetails({ type: "recipe", name: `Soup\u200B${tags}`, ingredients: ["1 cup\u2063 lentils", "👨\u200D🍳 salt"] })).toEqual({ type: "recipe", name: "Soup", ingredients: ["1 cup lentils", "👨\u200D🍳 salt"] });
  });

  test("cuts at the limit without splitting a surrogate pair", () => {
    expect(plainText("abcdef", 3)).toBe("abc");
    expect(plainText("ab😀", 3)).toBe("ab");
    expect(plainText(`x${"a".repeat(10_000_000)}`, 5)).toBe("xaaaa");
  });
});

describe("parseDate, parseDuration, parseAmount", () => {
  test("parseDate reads ISO dates and times, as UTC without a zone, from 1900 through 2199", () => {
    expect(parseDate("2026-03-04")).toBe(Date.UTC(2026, 2, 4));
    expect(parseDate("2026-03-04T10:20:30+0200")).toBe(Date.UTC(2026, 2, 4, 8, 20, 30));
    expect(parseDate("2026-03-04 10:20")).toBe(Date.UTC(2026, 2, 4, 10, 20));
    expect(parseDate("2026-03-04T10:20:30.123456Z")).toBe(Date.UTC(2026, 2, 4, 10, 20, 30, 123));
    for (const value of ["March 4, 2026", "1899-12-31", "2200-01-02", "2026-13-01", "", "2026-03-04T10:20:30Z junk", 1700000000000]) expect(parseDate(value), String(value)).toBeUndefined();
  });

  test("parseDuration reads ISO 8601 durations as whole minutes, up to 30 days", () => {
    expect(parseDuration("PT1H30M")).toBe(90);
    expect(parseDuration("pt45m")).toBe(45);
    expect(parseDuration("P1DT2H")).toBe(1560);
    expect(parseDuration("PT90S")).toBe(2);
    expect(parseDuration("PT0.5H")).toBe(30);
    for (const value of ["P", "PT", "45 minutes", "PT-5M", "P99W", "1:30"]) expect(parseDuration(value), value).toBeUndefined();
  });

  test("parseSeconds reads a video's length, an ISO 8601 duration or whole seconds, from 1 second to 30 days", () => {
    expect(parseSeconds("PT3M57S")).toBe(237);
    expect(parseSeconds("PT0M19S")).toBe(19);
    expect(parseSeconds(" 237 ")).toBe(237);
    expect(parseSeconds("PT1H2M5S")).toBe(3725);
    expect(parseSeconds("PT1.6S")).toBe(2);
    expect(parseSeconds("P30D")).toBe(2_592_000);
    const garbage = ["P31D", "P5W", "PT720H1S", "PT0S", "PT0.4S", "0", "-237", "PT-5M", "P-1D", "PT1e9S", "99999999", "3:57", "PT", "P", "NaN", "Infinity", "PT3M57S PT1S", `PT${"9".repeat(40)}S`, ""];
    for (const value of garbage) expect(parseSeconds(value), value).toBeUndefined();
    for (const value of [237, null, undefined, {}, ["PT1S"]]) expect(parseSeconds(value)).toBeUndefined();
  });

  test("parseAmount reads prices with thousands separators and decimal commas, from 0 to a billion", () => {
    const cases: [unknown, number | undefined][] = [
      [129, 129],
      ["129.00", 129],
      ["$ 1,299.50", 1299.5],
      ["1.299,50 €", 1299.5],
      ["12,50", 12.5],
      ["1 299", 1299],
      ["1.000.000", 1_000_000],
      [".99", 0.99],
      ["From $12", 12],
      [-5, undefined],
      ["-5", undefined],
      ["NaN", undefined],
      ["Infinity", undefined],
      [Infinity, undefined],
      [NaN, undefined],
      [2e9, undefined],
      ["1,2,3", undefined],
      ["$10 - $20", undefined],
      ["free", undefined],
    ];
    for (const [value, expected] of cases) expect(parseAmount(value), String(value)).toBe(expected);
  });

  test("parseAmount reads Indian grouping, and a dot before three digits as thousands only in a currency without a minor unit", () => {
    expect(parseAmount("₹1,00,000")).toBe(100_000);
    expect(parseAmount("12,34,567.50")).toBe(1_234_567.5);
    expect(parseAmount("1.500")).toBe(1.5);
    expect(parseAmount("1.500", "EUR")).toBe(1.5);
    expect(parseAmount("1.500", "KWD")).toBe(1.5);
    expect(parseAmount("¥1.500", "JPY")).toBe(1500);
    expect(parseAmount("1.500,00", "EUR")).toBe(1500);
    expect(parseAmount("1,500", "USD")).toBe(1500);
  });

  test("parsePriceRange reads two prices as a low and a high", () => {
    expect(parsePriceRange("$10 - $20")).toEqual({ low: 10, high: 20 });
    expect(parsePriceRange("10–20 €")).toEqual({ low: 10, high: 20 });
    expect(parsePriceRange("From 9,99 € to 19,99 €")).toEqual({ low: 9.99, high: 19.99 });
    for (const value of ["$20 - $10", "$10", "-5", "10-", "call 555-1234", 10]) expect(parsePriceRange(value), String(value)).toBeUndefined();
  });
});

describe("prepareDetails", () => {
  test("keeps only known fields of known types, cleaned, and returns its own result unchanged", () => {
    const raw = {
      type: "product",
      name: " Kettle\u202E\n ",
      brand: "Acme",
      price: { text: "$49.99", amount: 49.99 },
      currency: "USD",
      lowPrice: 40,
      highPrice: 60,
      availability: "in-stock",
      rating: { value: 4.25, count: 12 },
      sku: "K-1/2",
      gtin: "0123456789012",
      priceReadAt: Date.UTC(2026, 10, 28),
      image: "https://example.com/a.png",
      url: "javascript:alert(1)",
      extra: { deep: true },
    };
    const prepared = prepareDetails(raw);
    expect(prepared).toEqual({
      type: "product",
      name: "Kettle",
      brand: "Acme",
      price: { text: "$49.99", amount: 49.99 },
      currency: "USD",
      lowPrice: 40,
      highPrice: 60,
      availability: "in-stock",
      rating: { value: 4.25, count: 12 },
      sku: "K-1/2",
      gtin: "0123456789012",
      priceReadAt: Date.UTC(2026, 10, 28),
    });
    expect(prepareDetails(prepared)).toEqual(prepared);
    const coded = prepareDetails({ type: "article", headline: "&amp;lt;b&amp;gt; <b>x</b>" });
    expect(coded).toEqual({ type: "article", headline: "&amp;lt;b&amp;gt; <b>x</b>" });
    expect(prepareDetails(coded)).toEqual(coded);
    for (const value of [null, "recipe", [], { type: "person", name: "A" }, { type: "recipe" }, { type: "article", headline: "" }]) expect(prepareDetails(value), JSON.stringify(value)).toBeUndefined();
  });

  test("drops numbers that aren't finite and sane, unknown availabilities, currencies, and codes", () => {
    const prepared = prepareDetails({
      type: "product",
      name: "N",
      price: { text: "NaN", amount: Number.NaN },
      lowPrice: -1,
      highPrice: Infinity,
      availability: "maybe",
      currency: "usd",
      rating: { value: 7 },
      sku: "a b",
      priceReadAt: 1,
      previousPrice: { text: "$1", amount: -1, readAt: Date.UTC(2026, 0, 1) },
    });
    expect(prepared).toEqual({ type: "product", name: "N" });
    expect(prepareDetails({ type: "article", headline: "H", wordCount: 1.5, published: Date.UTC(1800, 0, 1), modified: Infinity })).toEqual({ type: "article", headline: "H" });
    expect(prepareDetails({ type: "recipe", name: "R", total: { minutes: 1.5 }, prep: { minutes: -3 }, cook: { text: "overnight" } })).toEqual({ type: "recipe", name: "R", cook: { text: "overnight" } });
  });

  test("leaves a __proto__ key inert", () => {
    const raw = JSON.parse('{"type":"recipe","name":"R","__proto__":{"polluted":true},"ingredients":["a"],"sections":[{"name":"S","start":0,"__proto__":{"x":1}}],"steps":["s"]}') as unknown;
    const prepared = prepareDetails(raw);
    expect(prepared).toEqual({ type: "recipe", name: "R", ingredients: ["a"], steps: ["s"], sections: [{ name: "S", start: 0 }] });
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
    expect(Object.getPrototypeOf(prepared)).toBe(Object.prototype);
  });

  test("caps lists and text, keeps repeated recipe lines, and drops repeated names", () => {
    const prepared = prepareDetails({
      type: "recipe",
      name: "x".repeat(1000),
      authors: ["A", "A", "B", ...Array.from({ length: 50 }, (_, i) => `P${i}`)],
      ingredients: [...Array.from({ length: 10_000 }, (_, i) => `${i} g salt`), "1 tsp salt"],
      steps: ["Stir.", "Stir.", "Bake."],
      sections: [{ name: "One", start: 0 }, { name: "Late", start: 99 }, { name: "Back", start: 0 }],
    }) as Extract<BookmarkDetails, { type: "recipe" }>;
    expect(prepared.name).toHaveLength(DETAILS_LIMITS.name);
    expect(prepared.authors).toHaveLength(DETAILS_LIMITS.authors);
    expect(prepared.authors?.slice(0, 3)).toEqual(["A", "B", "P0"]);
    expect(prepared.ingredients).toHaveLength(DETAILS_LIMITS.ingredients);
    expect(prepared.steps).toEqual(["Stir.", "Stir.", "Bake."]);
    expect(prepared.sections).toEqual([{ name: "One", start: 0 }]);
  });

  test("fits DETAILS_MAX_LENGTH by dropping steps from the end, then ingredients, the same way every time", () => {
    const long = (n: number) => `${n} ${"step text ".repeat(190)}`;
    const raw = {
      type: "recipe",
      name: "Long",
      ingredients: Array.from({ length: 100 }, (_, i) => `${i} ${"ingredient ".repeat(25)}`),
      steps: Array.from({ length: 100 }, (_, i) => long(i)),
      sections: [{ name: "First", start: 0 }, { name: "Last", start: 90 }],
      description: "d".repeat(2000),
    };
    const prepared = prepareDetails(raw) as Extract<BookmarkDetails, { type: "recipe" }>;
    expect(JSON.stringify(prepared).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
    expect(prepared.ingredients).toHaveLength(100);
    expect(prepared.steps?.length).toBeGreaterThan(0);
    expect(prepared.steps?.length).toBeLessThan(15);
    expect(prepared.steps?.[0]).toBe(long(0).trim());
    expect(prepared.sections).toEqual([{ name: "First", start: 0 }]);
    expect(prepared.description).toHaveLength(2000);
    expect(prepareDetails(raw)).toEqual(prepared);
    expect(prepareDetails(prepared)).toEqual(prepared);
  });

  test("fits a post whose characters JSON escapes: cuts its text, then drops its media, quote, and reply before the text's last part", () => {
    const slashes = (n: number) => "\\".repeat(n);
    const long = `https://evil.example/p/${"%5C".repeat(600)}`;
    const raw = {
      type: "post",
      site: "other",
      author: { handle: "a".repeat(100), name: slashes(200) },
      text: slashes(24_000),
      permalink: long,
      quoted: { author: { handle: "b".repeat(100), name: slashes(200) }, text: slashes(2_000), permalink: `${long}1` },
      replyTo: { handle: "c".repeat(100), permalink: `${long}2` },
      media: { images: 5, alt: Array.from({ length: 10 }, (_, i) => slashes(999) + i) },
    };
    const fitted = prepareDetails(raw, "https://evil.example/feed");
    expect(JSON.stringify(fitted).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
    expect(fitted).toMatchObject({ type: "post", truncated: true, text: expect.stringMatching(/^\\+$/) });
    expect(fitted).not.toHaveProperty("media");
    expect(prepareDetails(fitted, "https://evil.example/feed")).toEqual(fitted);
    const words = prepareDetails({ ...raw, text: "\\\\ ".repeat(6_000), media: { images: 5 } }, "https://evil.example/feed");
    expect(JSON.stringify(words).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
    expect(words).toMatchObject({ type: "post", truncated: true, media: { images: 5 } });
    expect(prepareDetails(words, "https://evil.example/feed")).toEqual(words);
  });

  test("never gives details longer than DETAILS_MAX_LENGTH, for any input", () => {
    let seed = 20_261_129;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
    const RUNS = ["\\", '"', "\u0001", "\n", "é", "😀", "a", " ", "<b>", "&amp;", "%5C"];
    const text = (): string => pick(RUNS).repeat(Math.floor(random() ** 4 * 30_000));
    const value = (depth: number): unknown => {
      const kind = random();
      if (depth > 2 || kind < 0.5) return text();
      if (kind < 0.6) return Math.floor(random() * 1e13);
      if (kind < 0.8) return Array.from({ length: Math.floor(random() * 120) }, () => value(depth + 1));
      return Object.fromEntries(["name", "handle", "text", "permalink", "amount", "images", "alt", "start"].map((key) => [key, value(depth + 1)]));
    };
    const FIELDS = ["name", "description", "headline", "authors", "publisher", "ingredients", "steps", "sections", "keywords", "category", "brand", "price", "text", "quoted", "replyTo", "media", "counts", "lang", "channel", "duration", "views", "title", "abstract", "venue", "volume", "issue", "pages"];
    for (let i = 0; i < 300; i++) {
      const type = i % 2 === 0 ? "post" : pick(["recipe", "product", "article", "video", "paper"]);
      const raw: Record<string, unknown> = {
        type,
        site: "other",
        permalink: `https://evil.example/p/${i}/${"%5C".repeat(Math.floor(random() * 700))}`,
        author: { handle: `h${i}`, name: text() },
        text: text(),
        ...(random() < 0.5 && { published: Date.UTC(2026, 0, 1) }),
      };
      for (const field of FIELDS) if (random() < 0.4) raw[field] = field === "text" ? `${text()} ${text()}` : value(0);
      const char = random() < 0.6 ? pick(["\\", '"']) : pick(RUNS);
      const run = (n: number) => char.repeat(Math.floor((0.5 + random() / 2) * n));
      if (type === "post" && random() < 0.5) raw["text"] = run(40_000);
      if (type === "post" && random() < 0.7) {
        raw["quoted"] = { author: { handle: "q", name: run(300) }, text: run(3_000), permalink: `https://evil.example/q/${run(700)}` };
        raw["replyTo"] = { handle: "r", permalink: `https://evil.example/r/${run(700)}` };
        raw["media"] = { images: 4, alt: Array.from({ length: 10 }, (_, n) => run(1_000) + n) };
      }
      const prepared = prepareDetails(raw, "https://evil.example/feed");
      if (prepared !== undefined) expect(JSON.stringify(prepared).length, `input ${i}`).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
    }
  }, 60_000);
});

describe("prepareDetails for a video", () => {
  const NOW = Date.UTC(2026, 11, 4);

  test("keeps the channel, a whole length in seconds, the day, the description with its line breaks, and the views, and returns its own result unchanged", () => {
    const raw = {
      type: "video",
      channel: "  Envenom\u202E ",
      duration: 237,
      published: Date.UTC(2026, 10, 4),
      description: "First line\u200B of it.\r\n\n\n\nSecond   line.\u2066",
      views: 1204,
      viewsReadAt: Date.UTC(2026, 11, 4),
      thumbnail: "https://cdn.example/t.jpg",
      embedUrl: "https://video.example/embed/1",
    };
    const prepared = prepareDetails(raw);
    expect(prepared).toEqual({
      type: "video",
      channel: "Envenom",
      duration: 237,
      published: Date.UTC(2026, 10, 4),
      description: "First line of it.\n\nSecond line.",
      views: 1204,
      viewsReadAt: Date.UTC(2026, 11, 4),
    });
    expect(prepareDetails(prepared)).toEqual(prepared);
  });

  test("drops a length that isn't a whole number of seconds from 1 to 30 days, negative or unsafe views, and a read time without views", () => {
    for (const duration of [0, -5, 1.5, 2_592_001, Number.POSITIVE_INFINITY, Number.NaN, "237", 1e300]) {
      expect(prepareDetails({ type: "video", channel: "C", duration }), String(duration)).toEqual({ type: "video", channel: "C" });
    }
    for (const views of [-1, 0.5, 1e16, "12", Number.NaN]) expect(prepareDetails({ type: "video", channel: "C", views, viewsReadAt: Date.UTC(2026, 0, 1) })).toEqual({ type: "video", channel: "C" });
    expect(prepareDetails({ type: "video", views: 0 })).toEqual({ type: "video", views: 0 });
    expect(prepareDetails({ type: "video", published: Date.UTC(1800, 0, 1) })).toBeUndefined();
    expect(prepareDetails({ type: "video" })).toBeUndefined();
  });

  test("cuts a long description at a word end within its cap", () => {
    const description = "word ".repeat(5_000);
    const prepared = prepareDetails({ type: "video", description });
    expect(prepared?.type === "video" && prepared.description?.length).toBeLessThanOrEqual(DETAILS_LIMITS.videoDescription);
    expect(prepared?.type === "video" && prepared.description?.endsWith("word")).toBe(true);
  });

  test("stamps the views' read time, searches the channel, and gives the channel to by:", () => {
    expect(nextDetails({ type: "video", channel: "C", views: 3, viewsReadAt: 5 }, undefined, NOW)).toEqual({ type: "video", channel: "C", views: 3, viewsReadAt: NOW });
    expect(nextDetails({ type: "video", channel: "C" }, undefined, NOW)).toEqual({ type: "video", channel: "C" });
    expect(detailsText({ type: "video", channel: "Envenom", description: "not searched as details" })).toBe("Envenom");
    expect(detailsAuthors({ type: "video", channel: "Évenom  Live" })).toEqual(["evenom live"]);
    expect(detailsAuthors({ type: "video", duration: 5 })).toEqual([]);
  });
});

describe("prepareDetails for a repository", () => {
  const NOW = Date.UTC(2026, 11, 5);
  const HOME = "https://github.com/rust-lang/rust";

  test("keeps the owner and the name, the description, language, license, topics, counts with their read time, default branch, and flags, and returns its own result unchanged", () => {
    const raw = {
      type: "repository",
      owner: "rust-lang",
      name: "rust",
      description: "  Empowering\u200B everyone\u202E to build\n reliable software. ",
      language: "Rust",
      license: "Apache-2.0, MIT",
      topics: ["compiler", "language", "compiler", " rust ", "", 12],
      stars: 12_345,
      forks: 0,
      countsReadAt: NOW,
      defaultBranch: "master",
      archived: true,
      fork: false,
      readme: "not stored",
      avatar: "https://avatars.example/u/1",
    };
    const prepared = prepareDetails(raw, HOME);
    expect(prepared).toEqual({
      type: "repository",
      owner: "rust-lang",
      name: "rust",
      description: "Empowering everyone to build reliable software.",
      language: "Rust",
      license: "Apache-2.0, MIT",
      topics: ["compiler", "language", "rust"],
      stars: 12_345,
      forks: 0,
      countsReadAt: NOW,
      defaultBranch: "master",
      archived: true,
    });
    expect(prepareDetails(prepared, HOME)).toEqual(prepared);
    expect(prepareDetails(prepared)).toEqual(prepared);
  });

  test("needs an owner and a name that read as a repository's address, and with a page, its home", () => {
    expect(prepareDetails({ type: "repository", owner: "a", name: "b" }, "https://github.com/A/B/")).toEqual({ type: "repository", owner: "a", name: "b" });
    expect(prepareDetails({ type: "repository", owner: "a", name: "b" }, "https://github.com/a/b/tree/main")).toEqual({ type: "repository", owner: "a", name: "b" });
    expect(prepareDetails({ type: "repository", owner: "group/sub", name: "b" }, "https://gitlab.com/group/sub/b")).toEqual({ type: "repository", owner: "group/sub", name: "b" });
    expect(prepareDetails({ type: "repository", owner: "~ana", name: "hare" }, "https://git.sr.ht/~ana/hare")).toEqual({ type: "repository", owner: "~ana", name: "hare" });
    for (const page of ["https://github.com/a/c", "https://github.com/x/a/b", "https://github.com/a/b/issues/1", "https://github.com/a/b/tree", "https://github.com/a", "mailto:a/b"]) {
      expect(prepareDetails({ type: "repository", owner: "a", name: "b", description: "D" }, page), page).toBeUndefined();
    }
    for (const [owner, name] of [
      ["a", undefined],
      [undefined, "b"],
      ["", "b"],
      ["a b", "c"],
      ["a", "b/c"],
      ["a", ".."],
      ["..", "b"],
      ["a", "~b"],
      ["a\u202Eb", "c"],
      ["a", "b\u200B"],
      ["<b>a</b>", "c"],
      [" a", "b"],
      ["a", "x".repeat(101)],
      [Array.from({ length: 21 }, () => "g").join("/"), "b"],
      [7, "b"],
    ]) {
      expect(prepareDetails({ type: "repository", owner, name }), `${String(owner)}/${String(name)}`).toBeUndefined();
    }
  });

  test("drops negative, fractional, or huge counts, a read time without counts, and flags that aren't true", () => {
    for (const stars of [-1, 0.5, 1e16, "12", Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(prepareDetails({ type: "repository", owner: "a", name: "b", stars, countsReadAt: NOW }), String(stars)).toEqual({ type: "repository", owner: "a", name: "b" });
    }
    expect(prepareDetails({ type: "repository", owner: "a", name: "b", forks: 3, countsReadAt: NOW })).toEqual({ type: "repository", owner: "a", name: "b", forks: 3, countsReadAt: NOW });
    expect(prepareDetails({ type: "repository", owner: "a", name: "b", archived: "yes", fork: 1 })).toEqual({ type: "repository", owner: "a", name: "b" });
  });

  test("caps text and topics, and drops the topics, then the description, to fit", () => {
    const prepared = prepareDetails({ type: "repository", owner: "a", name: "b", description: "d".repeat(10_000), language: "L".repeat(500), license: "x".repeat(500), defaultBranch: "m".repeat(500), topics: Array.from({ length: 10_000 }, (_, i) => `topic-${i}`) });
    expect(prepared?.type === "repository" && prepared.description?.length).toBe(DETAILS_LIMITS.description);
    expect(prepared?.type === "repository" && prepared.language?.length).toBe(DETAILS_LIMITS.term);
    expect(prepared?.type === "repository" && prepared.license?.length).toBe(DETAILS_LIMITS.term);
    expect(prepared?.type === "repository" && prepared.defaultBranch?.length).toBe(DETAILS_LIMITS.branch);
    expect(prepared?.type === "repository" && prepared.topics).toEqual(Array.from({ length: DETAILS_LIMITS.topics }, (_, i) => `topic-${i}`));
    expect(JSON.stringify(prepared).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
  });

  test("stamps the counts' read time, searches the owner and name, description, language, and topics, and gives the owner to by:", () => {
    expect(nextDetails({ type: "repository", owner: "a", name: "b", stars: 3, countsReadAt: 5 }, undefined, NOW)).toEqual({ type: "repository", owner: "a", name: "b", stars: 3, countsReadAt: NOW });
    expect(nextDetails({ type: "repository", owner: "a", name: "b", forks: 0 }, undefined, NOW)).toEqual({ type: "repository", owner: "a", name: "b", forks: 0, countsReadAt: NOW });
    expect(nextDetails({ type: "repository", owner: "a", name: "b" }, undefined, NOW)).toEqual({ type: "repository", owner: "a", name: "b" });
    const read = prepareDetails({ type: "repository", owner: "a", name: "b", stars: 3, forks: 1, defaultBranch: "main", archived: true, fork: true });
    const stamped = nextDetails(read as BookmarkDetails, undefined, NOW);
    expect(JSON.stringify(prepareDetails(stamped))).toBe(JSON.stringify(stamped));
    expect(detailsText({ type: "repository", owner: "rust-lang", name: "rust", description: "Reliable software.", language: "Rust", license: "MIT", topics: ["compiler"] })).toBe("rust-lang/rust\nReliable software.\nRust\ncompiler");
    expect(detailsAuthors({ type: "repository", owner: "Rust-Lang", name: "rust" })).toEqual(["rust-lang"]);
  });

  test("repositoryPath reads the owner and the name from a home's address, and namesRepository matches a home and its trees", () => {
    expect(repositoryPath("https://github.com/rust-lang/rust")).toEqual({ owner: "rust-lang", name: "rust" });
    expect(repositoryPath("https://gitlab.com/group/sub/project/")).toEqual({ owner: "group/sub", name: "project" });
    expect(repositoryPath("https://git.example/caf%C3%A9/r%C3%A9po")).toEqual({ owner: "café", name: "répo" });
    for (const address of ["https://github.com/rust-lang", "https://github.com/", "https://github.com/a/%E0%A4%A", "https://github.com/a/b%20c", "ftp://github.com/a/b", "not an address", "https://github.com/a/~b"]) expect(repositoryPath(address), address).toBeUndefined();
    expect(namesRepository("https://github.com/Rust-Lang/Rust/", "rust-lang", "rust")).toBe(true);
    expect(namesRepository("https://github.com/rust-lang/rust/tree/master", "rust-lang", "rust")).toBe(true);
    expect(namesRepository("https://github.com/rust-lang/rust/pulls", "rust-lang", "rust")).toBe(false);
    expect(namesRepository("https://github.com/rust-lang/rust-analyzer", "rust-lang", "rust")).toBe(false);
  });
});

describe("prepareDetails for a paper", () => {
  const paper = {
    type: "paper",
    title: "Tide Pools of the <b>Northern</b> Coast",
    authors: ["Ferro, Ana", "Dmitri Okafor", "mailto:lab@example.org", "lab@example.org", "https://orcid.org/0000-0002", "Ferro, Ana"],
    authorCount: 12,
    venue: "Journal of Shore Studies",
    date: "2017-06-12",
    abstract: "We count snails.\n\n\nThey  move slowly.",
    doi: "10.5555/shore.2017.12",
    arxiv: "4906.01234",
    volume: "4",
    issue: "2",
    pages: "11–29",
    pdf: "https://example.org/paper.pdf",
    citations: 40,
  };

  test("keeps the title, authors that are names, the count, venue, date, abstract with its line breaks, identifiers, and parts, and returns its own result unchanged", () => {
    const prepared = prepareDetails(paper);
    expect(prepared).toEqual({
      type: "paper",
      title: "Tide Pools of the <b>Northern</b> Coast",
      authors: ["Ferro, Ana", "Dmitri Okafor", "Ferro, Ana"],
      authorCount: 12,
      venue: "Journal of Shore Studies",
      date: "2017-06-12",
      abstract: "We count snails.\n\nThey move slowly.",
      doi: "10.5555/shore.2017.12",
      arxiv: "4906.01234",
      volume: "4",
      issue: "2",
      pages: "11–29",
    });
    expect(prepareDetails(prepared)).toEqual(prepared);
  });

  test("needs a title and an author, a DOI, or an arXiv id", () => {
    expect(prepareDetails({ type: "paper", authors: ["Ana Ferro"], doi: "10.5555/x" })).toBeUndefined();
    expect(prepareDetails({ type: "paper", title: "Tide Pools", venue: "Shore", date: "2017" })).toBeUndefined();
    expect(prepareDetails({ type: "paper", title: "Tide Pools", authors: ["ana@example.org", "https://example.org"] })).toBeUndefined();
    expect(prepareDetails({ type: "paper", title: "Tide Pools", doi: "10.12/short", arxiv: "1706.0376" })).toBeUndefined();
    expect(prepareDetails({ type: "paper", title: "Tide Pools", arxiv: "arXiv:4906.03762v2" })).toEqual({ type: "paper", title: "Tide Pools", arxiv: "4906.03762" });
    expect(prepareDetails({ type: "paper", title: "Tide Pools", doi: "https://doi.org/10.5555/x" })).toEqual({ type: "paper", title: "Tide Pools", doi: "10.5555/x" });
  });

  test("drops a malformed date, a count no larger than the authors kept, and direction and invisible characters", () => {
    expect(prepareDetails({ type: "paper", title: "T\u202Eide\u200B Pools", authors: ["A\u2066na", "Bo"], authorCount: 2, date: "9999" })).toEqual({ type: "paper", title: "Tide Pools", authors: ["Ana", "Bo"] });
    expect(prepareDetails({ type: "paper", title: "T", authors: ["A"], authorCount: 1.5, date: "June 2017" })).toEqual({ type: "paper", title: "T", authors: ["A"], date: "2017-06" });
  });

  test("keeps 50 authors of 5,000 and counts them, caps the abstract at a word end, and fits the cap with every field full of characters JSON escapes", () => {
    const many = Array.from({ length: 5_000 }, (_, i) => `Author Number${i}`);
    const prepared = prepareDetails({ type: "paper", title: "Big Physics", authors: many, authorCount: 5_000, abstract: "word ".repeat(2_000_000) }) as Extract<BookmarkDetails, { type: "paper" }>;
    expect(prepared.authors).toHaveLength(DETAILS_LIMITS.paperAuthors);
    expect(prepared.authors?.[49]).toBe("Author Number49");
    expect(prepared.authorCount).toBe(5_000);
    expect(prepared.abstract?.length).toBeLessThanOrEqual(DETAILS_LIMITS.abstract);
    expect(prepared.abstract?.endsWith("word")).toBe(true);
    const quotes = (length: number) => '"'.repeat(length);
    const fitted = prepareDetails({
      type: "paper",
      title: quotes(400),
      authors: Array.from({ length: 60 }, (_, i) => `${quotes(250)}${i}`),
      authorCount: 60,
      venue: quotes(400),
      abstract: quotes(6_000),
      doi: "10.5555/x",
      volume: quotes(50),
      issue: quotes(50),
      pages: quotes(50),
    }) as Extract<BookmarkDetails, { type: "paper" }>;
    expect(JSON.stringify(fitted).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
    expect(fitted.authorCount).toBe(60);
    expect(prepareDetails(fitted)).toEqual(fitted);
  });

  test("searches the title, venue, authors, and identifiers, gives each author to by: both ways round, and stays as read", () => {
    const prepared = prepareDetails(paper) as BookmarkDetails;
    expect(detailsText(prepared)).toBe("Tide Pools of the <b>Northern</b> Coast\nJournal of Shore Studies\nFerro, Ana\nDmitri Okafor\nFerro, Ana\n10.5555/shore.2017.12\narXiv 4906.01234");
    expect(detailsAuthors(prepared)).toEqual(["ferro, ana", "ana ferro", "dmitri okafor"]);
    expect(nextDetails(prepared, undefined, Date.UTC(2026, 11, 5))).toBe(prepared);
  });
});

describe("nextDetails", () => {
  test("a read that shows a post's text cut off keeps the whole text an earlier read found, and a whole read replaces a cut one", () => {
    const post = (text: string, truncated?: true): BookmarkDetails => ({ type: "post", site: "x", author: { handle: "wren" }, permalink: "https://x.com/wren/status/20", text, ...(truncated && { truncated }) });
    const whole = nextDetails(post("just setting up my twttr and the rest"), undefined, 1);
    expect(nextDetails(post("just setting up", true), whole, 2)).toEqual(post("just setting up my twttr and the rest"));
    expect(nextDetails(post("just setting up my twttr and the rest"), post("just setting up", true), 2)).toEqual(post("just setting up my twttr and the rest"));
    expect(nextDetails(post("just setting up", true), { ...post("other words"), permalink: "https://x.com/wren/status/21" } as BookmarkDetails, 2)).toEqual(post("just setting up", true));
  });

  const product = (text: string, amount: number): BookmarkDetails => ({ type: "product", name: "Kettle", price: { text, amount }, currency: "USD" });
  const READ = Date.UTC(2026, 10, 1);
  const NOW = Date.UTC(2026, 10, 28);

  test("stamps the price's read time and keeps the price before as previousPrice when it changed", () => {
    const first = nextDetails(product("$49.99", 49.99), undefined, READ);
    expect(first).toEqual({ ...product("$49.99", 49.99), priceReadAt: READ });
    const second = nextDetails(product("$39.99", 39.99), first, NOW);
    expect(second).toEqual({ ...product("$39.99", 39.99), priceReadAt: NOW, previousPrice: { text: "$49.99", amount: 49.99, currency: "USD", readAt: READ } });
    const same = nextDetails(product("$39.99", 39.99), second, NOW + 1);
    expect(same).toEqual({ ...second, priceReadAt: NOW + 1 });
  });

  test("compares amounts and currencies, not the text, and keeps the last price through a read that finds none", () => {
    const first = nextDetails(product("$49.99", 49.99), undefined, READ);
    expect(nextDetails(product("49.99", 49.99), first, NOW)).toEqual({ ...product("49.99", 49.99), priceReadAt: NOW });
    const noCurrency: BookmarkDetails = { type: "product", name: "Kettle", price: { text: "$49.99", amount: 49.99 } };
    expect(nextDetails(noCurrency, first, NOW)).not.toHaveProperty("previousPrice");
    const euros: BookmarkDetails = { type: "product", name: "Kettle", price: { text: "€49.99", amount: 49.99 }, currency: "EUR" };
    expect(nextDetails(euros, first, NOW)).toMatchObject({ previousPrice: { text: "$49.99", amount: 49.99, currency: "USD", readAt: READ } });
    const second = nextDetails(product("$39.99", 39.99), first, NOW);
    const unpriced = nextDetails({ type: "product", name: "Kettle", availability: "out-of-stock" }, second, NOW + 1);
    expect(unpriced).toEqual({ type: "product", name: "Kettle", availability: "out-of-stock", price: { text: "$39.99", amount: 39.99 }, currency: "USD", priceReadAt: NOW, previousPrice: { text: "$49.99", amount: 49.99, currency: "USD", readAt: READ } });
    expect(nextDetails(product("$39.99", 39.99), unpriced, NOW + 2)).toEqual({ ...second, priceReadAt: NOW + 2 });
  });

  test("ignores a previousPrice or read time the page claims", () => {
    const claimed = { ...product("$1.00", 1), priceReadAt: 5, previousPrice: { text: "$900", amount: 900, readAt: READ } } as BookmarkDetails;
    expect(nextDetails(claimed, undefined, NOW)).toEqual({ ...product("$1.00", 1), priceReadAt: NOW });
  });
});

test("detailsText holds the searchable fields and totalMinutes adds prep and cook without a total", () => {
  expect(detailsText({ type: "article", headline: "H", description: "not searched", authors: ["Jane Doe"], publisher: "Daily" })).toBe("H\nDaily\nJane Doe");
  expect(detailsText({ type: "product", name: "Kettle", brand: "Acme", description: "not searched" })).toBe("Kettle\nAcme");
  expect(detailsText({ type: "recipe", name: "Soup", ingredients: ["2 cups lentils"], steps: ["Simmer."], sections: [{ name: "Broth", start: 0 }], cuisine: ["Indian"] })).toBe(
    "Soup\n2 cups lentils\nSimmer.\nBroth\nIndian",
  );
  expect(totalMinutes({ type: "recipe", total: { minutes: 45 }, prep: { minutes: 5 } })).toBe(45);
  expect(totalMinutes({ type: "recipe", total: { text: "a while" }, prep: { minutes: 5 }, cook: { minutes: 20 } })).toBe(25);
  expect(totalMinutes({ type: "recipe", cook: { text: "overnight" } })).toBeUndefined();
});

describe("prepareDetails for a snippet", () => {
  const NOW = Date.UTC(2026, 11, 6);
  const GIST = "https://gist.github.com/ana-ferro/3f9c2a7e1b4d5c6a8e0f";

  test("keeps the owner, description, files, visibility, counts with their read time, and dates, and returns its own result unchanged", () => {
    const raw = {
      type: "snippet",
      owner: " ana-ferro ",
      description: "Tide\u200B heights\u202E for a harbor\n ",
      files: [
        { name: "tide_table.py", language: "Python", lines: 17, bytes: 412, code: "not stored" },
        { name: "notes.md", language: "Markdown", lines: "4" },
        { name: "", language: "Text" },
        "plain.txt",
      ],
      visibility: "secret",
      stars: 42,
      forks: 7,
      countsReadAt: NOW,
      created: NOW - 1000,
      updated: NOW,
      avatar: "https://avatars.example/u/1",
      url: "https://gist.github.com/ana-ferro/3f9c2a7e1b4d5c6a8e0f",
    };
    const prepared = prepareDetails(raw, GIST);
    expect(prepared).toEqual({
      type: "snippet",
      owner: "ana-ferro",
      description: "Tide heights for a harbor",
      files: [{ name: "tide_table.py", language: "Python", lines: 17, bytes: 412 }, { name: "notes.md", language: "Markdown" }],
      visibility: "secret",
      stars: 42,
      forks: 7,
      created: NOW - 1000,
      updated: NOW,
      countsReadAt: NOW,
    });
    expect(Object.keys(prepared ?? {})).toEqual(["type", "owner", "description", "files", "visibility", "stars", "forks", "created", "updated", "countsReadAt"]);
    expect(prepareDetails(prepared, GIST)).toEqual(prepared);
    expect(prepareDetails(prepared)).toEqual(prepared);
  });

  test("needs a file or an owner, and with a page, a snippet's own page", () => {
    expect(prepareDetails({ type: "snippet", description: "D", stars: 3 })).toBeUndefined();
    expect(prepareDetails({ type: "snippet", owner: "a" })).toEqual({ type: "snippet", owner: "a" });
    expect(prepareDetails({ type: "snippet", files: [{ name: "a.py" }] })).toEqual({ type: "snippet", files: [{ name: "a.py" }] });
    for (const page of ["https://gist.github.com/a/3f9c2a7e1b4d5c6a8e0f/revisions", "https://gist.github.com/a", "https://gist.github.com/a/3f9c2a7e1b4d5c6a8e0f.js", "https://gist.githubusercontent.com/a/3f9c2a7e1b4d5c6a8e0f/raw", "https://pastebin.com/raw/Qm4tX8aZ", "https://gitlab.com/-/snippets/4410021/raw/main/a.yaml", "https://example.com/a"]) {
      expect(prepareDetails({ type: "snippet", owner: "a" }, page), page).toBeUndefined();
    }
  });

  test("snippetAddress takes a gist's, a GitLab snippet's at an instance or a project, and a paste's own page", () => {
    expect(snippetAddress("https://gist.github.com/ana-ferro/3f9c2a7e1b4d5c6a8e0f")).toBe(true);
    expect(snippetAddress("https://gist.github.com/ana-ferro/b7e4c1d09a2f4e6b8c3d5a7f9e1b2c4d")).toBe(true);
    expect(snippetAddress("https://gist.github.com/ana-ferro/1234567")).toBe(true);
    expect(snippetAddress("https://gitlab.com/-/snippets/4410021")).toBe(true);
    expect(snippetAddress("https://gitlab.example/tundra-works/tools/-/snippets/4410022")).toBe(true);
    expect(snippetAddress("https://pastebin.com/Qm4tX8aZ")).toBe(true);
    for (const address of [
      "https://gist.github.com/ana-ferro/3f9c2a7e1b4d5c6a8e0f/revisions",
      "https://gist.github.com/ana-ferro/3f9c2a7e1b4d5c6a8e0f/stargazers",
      "https://gist.github.com/ana-ferro/3f9c2a7e1b4d5c6a8e0f/forks",
      "https://gist.github.com/ana-ferro",
      "https://gist.github.com/ana-ferro/not-an-id",
      "https://gitlab.com/-/snippets/4410021/raw/main/compose.yaml",
      "https://gitlab.com/-/snippets",
      "https://gitlab.com/-/snippets/new",
      "https://pastebin.com/raw/Qm4tX8aZ",
      "https://pastebin.com/u/harborcode",
      "https://pastebin.com/Qm4tX8a",
      "not an address",
    ]) {
      expect(snippetAddress(address), address).toBe(false);
    }
  });

  test("keeps file names alone, read as text: no folder, markup tricks, invisible or direction characters, `.`, or `..`; `?` and `#` stay", () => {
    const prepared = prepareDetails({
      type: "snippet",
      owner: "a",
      files: [
        { name: "../../etc/passwd" },
        { name: "C:\\Users\\a\\run.ps1" },
        { name: "build.sh?raw=1#L3" },
        { name: "notes#1.md" },
        { name: "C#.cs" },
        { name: "?draft" },
        { name: "<img src=x onerror=alert(1)>.html" },
        { name: "evil\u202Etxt.exe" },
        { name: "zero\u200Bwidth\u2066.py" },
        { name: ".." },
        { name: "." },
        { name: "folder/" },
        { name: "n".repeat(10_000_000) },
      ],
    });
    const names = prepared?.type === "snippet" ? prepared.files?.map((file) => file.name) : undefined;
    expect(names?.slice(0, 9)).toEqual(["passwd", "run.ps1", "build.sh?raw=1#L3", "notes#1.md", "C#.cs", "?draft", "<img src=x onerror=alert(1)>.html", "eviltxt.exe", "zerowidth.py"]);
    expect(names?.[9]).toBe("n".repeat(DETAILS_LIMITS.fileName));
    expect(names).toHaveLength(10);
  });

  test("keeps languages and counts only as plain text and whole numbers in range", () => {
    const prepared = prepareDetails({
      type: "snippet",
      owner: "a",
      stars: -3,
      forks: 1e300,
      countsReadAt: NOW,
      created: "yesterday",
      visibility: "hidden",
      files: [
        { name: "a.c", language: "C\u202E```js", lines: -1, bytes: 1.5, textLines: -2 },
        { name: "b.c", language: "x".repeat(500), lines: 1e12, bytes: 1e14, textLines: 1e12 },
        { name: "c.c", lines: Number.NaN, bytes: Infinity, textLines: "3" },
        { name: "d.c", lines: 3, bytes: 40, textLines: 4 },
      ],
    });
    expect(prepared).toEqual({ type: "snippet", owner: "a", files: [{ name: "a.c", language: "C```js" }, { name: "b.c", language: "x".repeat(DETAILS_LIMITS.term) }, { name: "c.c" }, { name: "d.c", lines: 3, bytes: 40, textLines: 4 }] });
  });

  test("keeps the first 20 named files of 10,000 and counts the rest, and a 10 MB file name costs no more than its cap", () => {
    const files = Array.from({ length: 10_000 }, (_, i) => ({ name: i === 3 ? "x".repeat(10_000_000) : `file-${i}.txt`, language: "Text", lines: i }));
    const prepared = prepareDetails({ type: "snippet", owner: "a", files, moreFiles: 5 });
    expect(prepared?.type === "snippet" && prepared.files?.length).toBe(DETAILS_LIMITS.files);
    expect(prepared?.type === "snippet" && prepared.files?.[3]?.name.length).toBe(DETAILS_LIMITS.fileName);
    expect(prepared?.type === "snippet" && prepared.moreFiles).toBe(10_000 - DETAILS_LIMITS.files + 5);
    expect(prepareDetails(prepared)).toEqual(prepared);
  });

  test("keeps at most 20 files, counts every file it drops, and is idempotent, around the cap", () => {
    const random = seededRandom(7);
    for (let run = 0; run < 300; run++) {
      const length = random.int(60);
      const valid: boolean[] = [];
      const files = Array.from({ length }, (_, i) => {
        const named = random.int(5) > 0;
        valid.push(named);
        return named ? { name: `f${i}.py`, lines: random.int(100) } : { name: random.int(2) === 0 ? "" : "..", lines: 1 };
      });
      const moreFiles = random.int(3) === 0 ? random.int(50) : undefined;
      const prepared = prepareDetails({ type: "snippet", owner: "a", files, ...(moreFiles === undefined ? {} : { moreFiles }) });
      const kept = prepared?.type === "snippet" ? (prepared.files ?? []) : [];
      const wanted = files.filter((_, i) => valid[i]).slice(0, DETAILS_LIMITS.files);
      expect(kept.map((file) => file.name)).toEqual(wanted.map((file) => file.name));
      const lastLooked = wanted.length < DETAILS_LIMITS.files ? length : files.indexOf(wanted[DETAILS_LIMITS.files - 1] as (typeof files)[number]) + 1;
      expect(prepared?.type === "snippet" ? (prepared.moreFiles ?? 0) : -1).toBe(length - lastLooked + (moreFiles ?? 0));
      expect(prepareDetails(prepared)).toEqual(prepared);
    }
  });

  test("stamps the counts' read time, and reads its owner as its author and its file names as its text", () => {
    expect(nextDetails({ type: "snippet", owner: "a", stars: 3 }, undefined, NOW)).toEqual({ type: "snippet", owner: "a", stars: 3, countsReadAt: NOW });
    expect(nextDetails({ type: "snippet", owner: "a" }, undefined, NOW)).toEqual({ type: "snippet", owner: "a" });
    expect(detailsAuthors({ type: "snippet", owner: "Ana-Ferro" })).toEqual(["ana-ferro"]);
    expect(detailsAuthors({ type: "snippet", files: [{ name: "a.py" }] })).toEqual([]);
    expect(detailsText({ type: "snippet", owner: "ana-ferro", description: "Tide heights", files: [{ name: "tide_table.py", language: "Python" }, { name: "notes.md" }] })).toBe("ana-ferro\nTide heights\ntide_table.py\nPython\nnotes.md");
  });
});
