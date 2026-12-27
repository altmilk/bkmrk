import { deviceA, Replica } from "@bkmrk/core/test-helpers";
import type { Id } from "@bkmrk/core";
import { prepareDetails } from "@bkmrk/core/details";
import { expect, test } from "vitest";
import doc from "../../../docs/RULE-API.md?raw";
import { checkChanges } from "./changes.ts";
import { RULE_ERROR_KINDS } from "./contract.ts";
import { bookmarkShape, RULE_REFERENCE, rulePrompt } from "./reference.ts";
import { testView } from "./test-helpers.ts";
import { bookmarkView } from "./view.ts";

function table(heading: string): string[][] {
  const section = doc.slice(doc.indexOf(`\n${heading}\n`));
  const lines = section.split("\n");
  const start = lines.findIndex((line) => line.startsWith("|"));
  const rows: string[][] = [];
  for (const line of lines.slice(start + 2)) {
    if (!line.startsWith("|")) break;
    rows.push(line.slice(1, -1).split(" | ").map((cell) => cell.trim()));
  }
  return rows;
}

test("the bookmark fields are the RULE-API.md table, cell for cell, and the fields a rule receives", async () => {
  expect(RULE_REFERENCE.bookmark.map((field) => [`\`${field.name}\``, field.type, field.text])).toEqual(table("## The bookmark"));
  const replica = new Replica(deviceA);
  const id = replica.newId();
  await replica.apply([{ kind: "bookmark", type: "create", id, set: { address: "https://example.com/" } }]);
  const view = bookmarkView(replica.bookmark(id as Id), "", await replica.collections());
  expect(RULE_REFERENCE.bookmark.map((field) => field.name)).toEqual(Object.keys(view));
});

test("the suggested tags paragraph is in RULE-API.md", () => {
  expect(doc).toContain(`## Suggested tags\n\n${RULE_REFERENCE.suggested}\n`);
});

test("the kinds are the RULE-API.md table, cell for cell", () => {
  expect(RULE_REFERENCE.kinds.map((kind) => [`\`${kind.name}\``, kind.types, kind.text])).toEqual(table("## Kinds"));
  expect(doc).toContain(RULE_REFERENCE.kindsIntro);
  expect(doc).toContain(RULE_REFERENCE.kindsFuture);
});

test("the details fields are the RULE-API.md tables, cell for cell, and the fields prepareDetails keeps", () => {
  for (const [heading, fields] of [["### Article", RULE_REFERENCE.article], ["### Product", RULE_REFERENCE.product], ["### Recipe", RULE_REFERENCE.recipe], ["### Post", RULE_REFERENCE.post], ["### Paper", RULE_REFERENCE.paper], ["### Question", RULE_REFERENCE.question], ["### Discussion", RULE_REFERENCE.discussion], ["### Book", RULE_REFERENCE.book], ["### Movie", RULE_REFERENCE.movie], ["### Podcast", RULE_REFERENCE.podcast], ["### Music", RULE_REFERENCE.music]] as const) {
    expect(fields.map((field) => [`\`${field.name}\``, field.type, field.text])).toEqual(table(heading));
  }
  const samples = {
    article: { headline: "H", description: "D", authors: ["A"], publisher: "P", published: Date.UTC(2026, 0, 1), modified: Date.UTC(2026, 0, 2), section: "S", wordCount: 900 },
    product: {
      name: "N",
      brand: "B",
      description: "D",
      price: { text: "$1.00", amount: 1 },
      currency: "USD",
      lowPrice: 1,
      highPrice: 2,
      availability: "in-stock",
      rating: { value: 4, count: 2 },
      sku: "S",
      gtin: "0123456789012",
      priceReadAt: Date.UTC(2026, 0, 1),
      previousPrice: { text: "$2.00", amount: 2, currency: "USD", readAt: Date.UTC(2025, 0, 1) },
    },
    recipe: {
      name: "N",
      description: "D",
      authors: ["A"],
      yield: "4",
      prep: { minutes: 5 },
      cook: { text: "a while" },
      total: { minutes: 50 },
      ingredients: ["salt"],
      steps: ["Stir."],
      sections: [{ name: "S", start: 0 }],
      cuisine: ["C"],
      category: ["K"],
      keywords: ["W"],
      calories: "300 kcal",
      rating: { value: 5 },
    },
    post: {
      site: "x",
      author: { name: "N", handle: "h" },
      text: "T",
      truncated: true,
      published: Date.UTC(2026, 0, 1),
      permalink: "https://x.com/h/status/1234567890",
      quoted: { author: { handle: "q" }, text: "Q" },
      replyTo: { handle: "r" },
      counts: { likes: 3 },
      media: { images: 1 },
      lang: "en",
    },
    paper: { title: "T", authors: ["A"], authorCount: 3, venue: "V", date: "2017-06", abstract: "B", doi: "10.5555/x", arxiv: "4906.03762", volume: "1", issue: "2", pages: "3–4" },
    question: {
      body: [{ text: "Q" }],
      truncated: true,
      author: "A",
      published: Date.UTC(2026, 0, 1),
      tags: ["t"],
      answers: 2,
      score: -1,
      answer: { body: [{ text: "x()", code: true }], truncated: true, author: "B", published: Date.UTC(2026, 0, 2), score: 4, accepted: true, linked: true },
      countsReadAt: Date.UTC(2026, 0, 3),
    },
    discussion: {
      body: [{ text: "O" }],
      truncated: true,
      author: "A",
      published: Date.UTC(2026, 0, 1),
      forum: "F",
      tags: ["t"],
      comments: 2,
      score: -1,
      linkHost: "example.org",
      countsReadAt: Date.UTC(2026, 0, 3),
    },
  };
  for (const type of ["article", "product", "recipe", "post", "paper", "question", "discussion"] as const) {
    const prepared = prepareDetails({ type, ...samples[type] }, "https://x.com/home");
    expect(Object.keys(prepared ?? {}).slice(1), type).toEqual(RULE_REFERENCE[type].map((field) => field.name));
  }
  const works = {
    book: [{ authors: ["A"], publisher: "P", date: "2025-03", isbn: "9795555550124", pages: 412, edition: "E", format: "Hardcover", series: "S", position: "1", genres: ["G"], description: "D", rating: { value: 4, best: 5, count: 2 }, ratingReadAt: Date.UTC(2026, 0, 1) }],
    movie: [{ kind: "episode", series: "S", season: 2, episode: 5, directors: ["D"], cast: ["C"], date: "2025", runtime: 52, genres: ["G"], contentRating: "TV-14", description: "D", rating: { value: 8, best: 10 }, ratingReadAt: Date.UTC(2026, 0, 1) }],
    podcast: [{ kind: "episode", show: "S", season: 1, episode: 4, date: "2026-11-30", duration: 3_000, hosts: ["H"], description: "D" }],
    music: [
      { kind: "track", artists: ["A"], album: "L", date: "2025", duration: 245 },
      { kind: "album", artists: ["A"], date: "2025", trackCount: 2, tracks: ["T"], label: "B", genres: ["G"] },
    ],
  };
  for (const type of ["book", "movie", "podcast", "music"] as const) {
    const keys = works[type].flatMap((sample) => Object.keys(prepareDetails({ type, ...sample }, "https://x.com/home") ?? {}).slice(1));
    const names = RULE_REFERENCE[type].map((field) => field.name);
    expect(names.filter((name) => keys.includes(name)), type).toEqual(names);
    for (const sample of works[type]) {
      const own = Object.keys(prepareDetails({ type, ...sample }, "https://x.com/home") ?? {}).slice(1);
      expect(own, type).toEqual(names.filter((name) => own.includes(name)));
      expect(own, type).toEqual(Object.keys(sample));
    }
  }
  const answer = prepareDetails({ type: "question", ...samples.question }, "https://x.com/home");
  expect(answer?.type === "question" && Object.keys(answer.answer ?? {})).toEqual(["body", "truncated", "author", "published", "score", "accepted", "linked"]);
});

test("the change fields are the RULE-API.md table, cell for cell, and each is a field a rule may return", () => {
  expect(RULE_REFERENCE.changes.map((field) => [`\`${field.name}\``, field.type, field.text])).toEqual(table("## The changes"));
  const samples: Record<string, unknown> = {
    addTags: ["a"],
    removeTags: ["b"],
    title: "T",
    notes: "N",
    address: "https://example.org/",
    archived: true,
    collection: "C",
    addCollections: ["D"],
    removeCollections: ["E"],
  };
  for (const { name } of RULE_REFERENCE.changes) {
    const changes = name === "remove" ? { remove: true } : { [name]: samples[name] };
    expect(checkChanges(changes), name).toMatchObject({ ok: true });
  }
});

test("the errors are the RULE-API.md table and the engine's error kinds", () => {
  expect(RULE_REFERENCE.errors.map((error) => [`\`${error.name}\``, error.text])).toEqual(table("## Errors"));
  expect(RULE_REFERENCE.errors.map((error) => error.name)).toEqual(RULE_ERROR_KINDS);
});

test("the example is the first rule on RULE-API.md", () => {
  expect(doc).toContain(`\`\`\`js\n${RULE_REFERENCE.example}\`\`\``);
  expect(doc.indexOf(RULE_REFERENCE.example)).toBeLessThan(doc.indexOf("```js") + 10);
});

test("a shape keeps field names and array lengths and none of the values", () => {
  const view = testView({
    title: "Secret title",
    notes: "secret notes",
    tags: ["alpha", "beta"],
    collections: [["Reading", "Later"]],
    params: [["q", "secret"]],
    search: "?q=secret",
    text: "secret page text",
    archived: true,
  });
  const shape = bookmarkShape(view);
  for (const value of ["Secret", "secret", "alpha", "beta", "Reading", "Later", "github", "svelte", "true", "2026", String(view.savedAt)]) expect(shape).not.toContain(value);
  expect(shape).toContain('  tags: ["<string>", "<string>"],');
  expect(shape).toContain('  collections: [["<string>", "<string>"]],');
  expect(shape).toContain('  port: "",');
  expect(shape).toContain("  archived: <boolean>,");
  expect(shape.match(/^ {2}\w+:/gm)?.map((line) => line.trim().slice(0, -1))).toEqual(RULE_REFERENCE.bookmark.map((field) => field.name));
  const recipe = bookmarkShape(testView({ type: "recipe", details: { type: "recipe", name: "Secret soup", ingredients: ["secret salt", "alpha"], total: { minutes: 45 } } }));
  for (const value of ["Secret", "secret", "alpha", "45", "\"recipe\""]) expect(recipe).not.toContain(value);
  expect(recipe).toContain('  type: "<string>",');
  expect(recipe).toContain('  details: { type: "<string>", name: "<string>", ingredients: ["<string>", "<string>"], total: { minutes: <number> } },');
  expect(shape).toContain("  details: null,");
  expect(bookmarkShape(testView({ tags: ["a", "b", "c", "d", "e", "f"] }))).toContain('  tags: ["<string>", "<string>", "<string>", "<string>", "<string>", …],');
});

test("the prompt holds the request to fill in, every field, and the shapes it is given", () => {
  const prompt = rulePrompt([bookmarkShape(testView())]);
  expect(prompt).toContain("[describe what it should do]");
  for (const field of [...RULE_REFERENCE.bookmark, ...RULE_REFERENCE.changes]) expect(prompt).toContain(`| \`${field.name}\` | ${field.type} | ${field.text} |`);
  for (const kind of RULE_REFERENCE.kinds) expect(prompt).toContain(`| \`${kind.name}\` | ${kind.types} | ${kind.text} |`);
  expect(prompt).toContain(RULE_REFERENCE.kindsFuture);
  expect(prompt).toContain(bookmarkShape(testView()));
});
