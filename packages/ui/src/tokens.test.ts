import { describe, expect, test } from "vitest";
import { compileQuery, parseQuery, queryPieces, renderQuery, type QueryCollection } from "../../core/src/query.ts";
import { joinText, removeToken, segment, tokenEnd, type Segments } from "./tokens.ts";

const COLLECTIONS: QueryCollection[] = [
  { id: "w" as never, name: "Work", parent: null },
  { id: "p" as never, name: "Projects", parent: "w" as never },
  { id: "s" as never, name: "AC/DC", parent: null },
  { id: "r" as never, name: "Read later", parent: null },
];
const NOW = Date.UTC(2026, 10, 30, 12);

const searched = (text: string) => JSON.stringify(compileQuery(parseQuery(text), { now: NOW, collections: COLLECTIONS }));

const segments = (text: string, caret?: number, keep?: number): Segments => {
  const pieces = queryPieces(text);
  return segment(text, pieces, tokenEnd(text, pieces, caret, keep));
};

const shown = (text: string, { tokens, rest }: Segments) => [...tokens.map((token) => token.text), text.slice(rest)].filter((part) => part !== "").join(" ");

function random(seed: number) {
  let state = seed >>> 0 || 1;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 2 ** 32;
  };
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
  return { next, pick };
}

const WORDS = ["sourdough", "rye", "kitch", "שלום", "مرحبا", "café", "日本語", "a/b", "x:y", "foo:bar", "OR", "-", '"', "(", ")", "naïve", "😀", "über"];
const VALUES = ["baking", "to read", "Work/Projects", "AC\\/DC", "Read later", 'say "hi"', "back\\\\slash", "2026-11", "13-40", "7d", "starred", "archived", "<50", ">=4.5", "@maraokafor", "example.com", "", "קריאה", "قراءة"];
const KEYS = ["tag", "in", "site", "before", "after", "on", "changed", "is", "has", "type", "kind", "by", "price", "rating", "collection", "TAG", "foo"];
const SPACES = [" ", " ", " ", "  ", "\t", "  "];

function quote(value: string): string {
  return `"${value.replace(/[\\"]/g, (char) => `\\${char}`)}"`;
}

function query(seed: number): string {
  const { next, pick } = random(seed);
  const parts: string[] = [];
  const count = Math.floor(next() * 7);
  for (let i = 0; i < count; i++) {
    const roll = next();
    const minus = next() < 0.2 ? "-" : "";
    if (roll < 0.5) {
      const value = pick(VALUES);
      const written = /[\s"()]/u.test(value) || value === "" ? (next() < 0.8 ? quote(value) : value) : value;
      parts.push(`${minus}${pick(KEYS)}:${written}`);
    } else if (roll < 0.8) {
      parts.push(`${minus}${pick(WORDS)}`);
    } else if (roll < 0.9) {
      parts.push(next() < 0.5 ? `${minus}(${pick(WORDS)} OR tag:${pick(VALUES.filter((value) => !/[\s"()]/u.test(value)))})` : "OR");
    } else {
      parts.push(quote(pick(WORDS)));
    }
  }
  const lead = next() < 0.2 ? pick(SPACES) : "";
  const trail = next() < 0.3 ? pick(SPACES) : "";
  return lead + parts.map((part, i) => (i === 0 ? part : pick(SPACES) + part)).join("") + trail;
}

const SEEDS = Array.from({ length: 3000 }, (_, i) => i + 1);

describe("tokens render the query, never change it", () => {
  test("parse(render(q)) searches as q does, with and without focus, for generated queries", () => {
    for (const seed of SEEDS) {
      const text = query(seed);
      const { next } = random(seed * 7919);
      const caret = Math.floor(next() * (text.length + 1));
      for (const found of [segments(text), segments(text, caret), segments(text, caret, Math.floor(next() * (text.length + 1)))]) {
        expect(searched(shown(text, found)), `seed ${seed}: ${JSON.stringify(text)}`).toBe(searched(text));
        expect(text.slice(0, found.rest) + text.slice(found.rest)).toBe(text);
        for (const token of found.tokens) expect(text.slice(token.start, token.end)).toBe(token.text);
      }
    }
  });

  test("typing after the tokens adds to the query, and the tokens keep meaning the same", () => {
    for (const seed of SEEDS) {
      const text = query(seed);
      const typed = query(seed + 100_000).trimStart();
      const before = segments(text);
      const joined = joinText(text.slice(0, before.rest), typed);
      expect(joined.startsWith(text.slice(0, before.rest))).toBe(true);
      const pieces = queryPieces(joined);
      const kept = segment(joined, pieces, tokenEnd(joined, pieces, 0, before.tokens.at(-1)?.end ?? 0));
      // Tokens that still show as tokens match alongside the typed text, as if joined with AND.
      if (kept.tokens.length === before.tokens.length) {
        const alone = [...kept.tokens.map((token) => token.text), joined.slice(kept.rest)].map((part) => renderQuery(parseQuery(part))).filter((part) => part !== "");
        expect(searched(alone.join(" ")), `seed ${seed}: ${JSON.stringify(joined)}`).toBe(searched(joined));
      }
    }
  });

  test("removing a token leaves the rest of the query as it was", () => {
    for (const seed of SEEDS) {
      const text = query(seed);
      const found = segments(text);
      found.tokens.forEach((token, i) => {
        const removed = removeToken(text, found, i);
        const others = found.tokens.filter((_, j) => j !== i).map((other) => other.text);
        const expected = [...others, text.slice(found.rest)].filter((part) => part !== "").join(" ");
        expect(searched(removed), `seed ${seed}, token ${i}: ${JSON.stringify(text)}`).toBe(searched(expected));
        expect(removed.includes(token.text) ? removed.split(token.text).length - 1 : 0).toBe(text.split(token.text).length - 2);
      });
    }
  });
});

describe("which filters show as tokens", () => {
  const texts = (text: string, caret?: number, keep?: number) => {
    const found = segments(text, caret, keep);
    return { tokens: found.tokens.map((token) => [token.key, token.value]), rest: text.slice(found.rest) };
  };

  test("the run of plain filters at the start, keys as typed and values without quotes", () => {
    expect(texts('tag:baking -is:starred in:"Read later" in:AC\\/DC sourdough')).toEqual({
      tokens: [
        ["tag:", "baking"],
        ["-is:", "starred"],
        ["in:", "Read later"],
        ["in:", "AC\\/DC"],
      ],
      rest: "sourdough",
    });
    expect(texts("COLLECTION:Work")).toEqual({ tokens: [["COLLECTION:", "Work"]], rest: "" });
  });

  test("a word, a group, an OR, an unknown key, an empty value, or unclosed quotes end the run", () => {
    expect(texts("sourdough tag:baking")).toEqual({ tokens: [], rest: "sourdough tag:baking" });
    expect(texts("tag:a OR tag:b tag:c")).toEqual({ tokens: [], rest: "tag:a OR tag:b tag:c" });
    expect(texts("tag:a tag:b OR tag:c")).toEqual({ tokens: [["tag:", "a"]], rest: "tag:b OR tag:c" });
    expect(texts("tag:a (tag:b OR x)")).toEqual({ tokens: [["tag:", "a"]], rest: "(tag:b OR x)" });
    expect(texts("foo:bar tag:a")).toEqual({ tokens: [], rest: "foo:bar tag:a" });
    expect(texts("tag: x")).toEqual({ tokens: [], rest: "tag: x" });
    expect(texts('tag:a tag:"to rea')).toEqual({ tokens: [["tag:", "a"]], rest: 'tag:"to rea' });
    expect(texts('tag:"a"b')).toEqual({ tokens: [], rest: 'tag:"a"b' });
  });

  test("with focus, the filter being typed stays text until a space after it", () => {
    expect(texts("tag:baking", 10)).toEqual({ tokens: [], rest: "tag:baking" });
    expect(texts("tag:baking ", 11)).toEqual({ tokens: [["tag:", "baking"]], rest: "" });
    expect(texts("tag:baking is:starred", 21)).toEqual({ tokens: [["tag:", "baking"]], rest: "is:starred" });
    expect(texts("tag:baking is:starred", 0, 10)).toEqual({ tokens: [["tag:", "baking"]], rest: "is:starred" });
    expect(texts("tag:baking is:starred", 0)).toEqual({ tokens: [], rest: "tag:baking is:starred" });
  });

  test("text typed after a token at the end of the query gets a space between", () => {
    expect(joinText("tag:a", "b")).toBe("tag:a b");
    expect(joinText("tag:a ", "b")).toBe("tag:a b");
    expect(joinText("tag:a", " b")).toBe("tag:a b");
    expect(joinText("tag:a", "")).toBe("tag:a");
    expect(joinText("", "b")).toBe("b");
  });

  test("removing the last token with nothing typed takes the space before it", () => {
    const text = "tag:a  tag:b ";
    const found = segments(text);
    expect(removeToken(text, found, 1)).toBe("tag:a");
    expect(removeToken(text, found, 0)).toBe("tag:b ");
    expect(removeToken("tag:a  tag:b x", segments("tag:a  tag:b x"), 1)).toBe("tag:a  x");
  });
});
