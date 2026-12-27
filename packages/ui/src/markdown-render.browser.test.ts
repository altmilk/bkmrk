import MarkdownIt from "markdown-it";
import { marked } from "marked";
import { micromark } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";
import { math, mathHtml } from "micromark-extension-math";
import { describe, expect, test } from "vitest";
import { handleText, stepGroups, type BookmarkDetails, type PostDetails } from "./details.ts";
import { cleanText, excerpt, headingText, linkTarget, markdownDocument, POST_LINE_LENGTH, type MarkdownEntry, type MarkdownOptions } from "./markdown.ts";

const markdownIt = new MarkdownIt({ html: true, linkify: true });

/** Renderers with raw HTML on and the extensions that add syntax, so any syntax that text reaches shows in the HTML. */
const RENDERERS: Record<string, (markdown: string) => string> = {
  micromark: (markdown) => micromark(markdown, { allowDangerousHtml: true, extensions: [gfm(), math()], htmlExtensions: [gfmHtml(), mathHtml()] }),
  "markdown-it": (markdown) => markdownIt.render(markdown),
  marked: (markdown) => marked(markdown, { gfm: true, async: false }),
};

const ALLOWED = new Set(["h1", "h2", "h3", "h4", "p", "a", "pre", "code", "blockquote", "ul", "ol", "li", "strong"]);

// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\u2800\u3164\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e007f}]|\u034f|\u17b4|\u17b5|[\u{e0100}-\u{e01ef}]/u;

/** The longest fence a document may hold: cmark keeps a fence's length in 8 bits and misreads a fence of 256 or more. */
const FENCE_LIMIT = 16;

const NOW = new Date(2026, 10, 28, 12).getTime();
const ALL: MarkdownOptions = { text: "full", notes: true, tags: true, collections: true, saved: true, details: true, counts: true, layout: "sections" };

function entry(fields: Partial<MarkdownEntry> = {}): MarkdownEntry {
  return { id: "a", address: "https://example.com/post", title: "A post", notes: "", tags: [], collections: [], createdAt: 0, text: "", ...fields };
}

function shownText(one: MarkdownEntry, options: MarkdownOptions): string {
  if (options.layout !== "sections") return "";
  return options.text === "full" ? cleanText(one.text).trim() : options.text === "excerpt" ? excerpt(one.text) : "";
}

function postOf(one: MarkdownEntry): PostDetails | undefined {
  return one.details?.type === "post" ? one.details : undefined;
}

const web = (address: string | undefined) => address !== undefined && /^https?:\/\/[^/]/i.test(address) && URL.canParse(address);

function linkOf(one: MarkdownEntry): string {
  const post = postOf(one);
  return post !== undefined && web(post.permalink) ? post.permalink : one.address;
}

function addressesOf(one: MarkdownEntry): string[] {
  const post = postOf(one);
  return [one.address, ...(post === undefined ? [] : [post.permalink, post.quoted?.permalink].filter(web))] as string[];
}

function detailsTexts(one: MarkdownEntry, options: MarkdownOptions): string[] {
  const post = postOf(one);
  if (options.layout !== "sections" || !options.details || post === undefined) return [];
  return [post.text, post.quoted?.text].map((text) => cleanText(text ?? "").trim()).filter((text) => text !== "");
}

function recipeItems(one: MarkdownEntry, options: MarkdownOptions): string[] {
  if (options.layout !== "sections" || !options.details || one.details?.type !== "recipe") return [];
  const steps = stepGroups(one.details).flatMap((group) => group.steps);
  return [...(one.details.ingredients ?? []), ...steps].map(shown).filter((item) => item !== "");
}

function recipeHeadings(one: MarkdownEntry, options: MarkdownOptions): string[] {
  if (options.layout !== "sections" || !options.details || one.details?.type !== "recipe") return [];
  const groups = stepGroups(one.details).filter((group) => group.steps.some((step) => shown(step) !== ""));
  return [
    ...((one.details.ingredients ?? []).some((line) => shown(line) !== "") ? ["h3:Ingredients"] : []),
    ...(groups.length > 0 ? ["h3:Steps"] : []),
    ...groups.flatMap((group) => (group.name === undefined || shown(group.name) === "" ? [] : [`h4:${shown(group.name)}`])),
  ];
}

function postLineText(post: PostDetails): string {
  const handle = shown(post.author.handle);
  const author = handle === "" ? shown(post.author.name ?? "") : handleText(post.site, handle);
  const day = post.published === undefined ? "" : `(${localDay(post.published)})`;
  const head = [author, day].filter((part) => part !== "").join(" ");
  const text = shown(excerpt(post.text ?? "", POST_LINE_LENGTH));
  return `${head}${text === "" ? "" : `${head === "" ? "" : ": "}${text}`}`;
}

function localDay(time: number): string {
  const date = new Date(time);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function shown(text: string): string {
  return cleanText(text).replace(/\s+/g, " ").trim();
}

function namesItself(link: HTMLAnchorElement): boolean {
  const text = link.textContent;
  // A renderer may link `//host/path` as it is written.
  const href = new URL(link.getAttribute("href") ?? "", "http://relative.invalid/").href;
  return [text, `http://${text}`, `mailto:${text}`].some((target) => URL.canParse(target) && new URL(target).href === href);
}

/**
 * Checks with every renderer that the entries' text changed nothing but what it
 * shows: only the document's own elements, headings, and code blocks, and links
 * only to an entry's address or to what their own text says.
 */
function expectStructure(markdown: string, entries: readonly MarkdownEntry[], options: MarkdownOptions): void {
  expect(Math.max(0, ...fences(markdown)), markdown).toBeLessThanOrEqual(FENCE_LIMIT);
  for (const [name, render] of Object.entries(RENDERERS)) {
    const body = new DOMParser().parseFromString(render(markdown), "text/html").body;
    const context = `${name}:\n${markdown}`;
    const elements = [...body.querySelectorAll("*")];
    expect(body.textContent.match(HIDDEN), context).toBeNull();
    expect([...new Set(elements.map((element) => element.localName).filter((tag) => !ALLOWED.has(tag)))], context).toEqual([]);
    expect(body.querySelectorAll("h1"), context).toHaveLength(1);
    expect(body.querySelectorAll("h2"), context).toHaveLength(options.layout === "sections" ? entries.length : 0);
    const sections = options.layout === "sections";
    const holders = [...body.querySelectorAll(sections ? "h2" : "body > ul > li")];
    const lineOf = (one: MarkdownEntry) => (options.layout === "posts" ? postOf(one) : undefined);
    expect(holders.map((holder, i) => (lineOf(entries[i] as MarkdownEntry) === undefined ? holder.textContent : holder.textContent.replace(/ ?\S+$/, ""))), context).toEqual(
      entries.map((one) => {
        const post = lineOf(one);
        if (post !== undefined) return postLineText(post);
        return shown(sections ? headingText(one) : one.title) || shown(one.address);
      }),
    );
    expect([...body.querySelectorAll("h3, h4")].map((heading) => `${heading.localName}:${heading.textContent}`), context).toEqual(entries.flatMap((one) => recipeHeadings(one, options)));
    if (sections) expect([...body.querySelectorAll("li")].map((item) => item.textContent.trim()), context).toEqual(entries.flatMap((one) => recipeItems(one, options)));
    const texts = entries.flatMap((one) => [...detailsTexts(one, options), shownText(one, options)]).filter((text) => text !== "");
    expect([...body.querySelectorAll("pre")].map((pre) => pre.textContent), context).toEqual(texts.map((text) => `${text}\n`));
    const quotes = entries.filter((one) => sections && options.details && cleanText(postOf(one)?.quoted?.text ?? "").trim() !== "");
    expect(body.querySelectorAll("blockquote pre"), context).toHaveLength(quotes.length);
    if (options.layout === "sections") {
      const metas = [...body.querySelectorAll("h2 + p + p")].map(readMeta);
      const tags = (one: MarkdownEntry) => (options.tags ? one.tags.map(shown).filter((tag) => tag !== "") : []);
      const paths = (one: MarkdownEntry) => (options.collections ? one.collections.map((path) => path.map(shown)).filter((path) => path.some((name) => name !== "")) : []);
      expect(metas, context).toEqual(entries.map((one) => ({ tags: tags(one), collections: paths(one) })));
    }
    const own = (sections ? [...body.querySelectorAll("h2 + p")] : holders).map((holder) => [...holder.querySelectorAll("a")].at(options.layout === "posts" ? -1 : 0)?.getAttribute("href") ?? "");
    expect(own.map((href, i) => sameAddress(href, linkOf(entries[i] as MarkdownEntry))), `${context}\n${own.join("\n")}`).toEqual(entries.map(() => true));
    let at = -1;
    for (const element of elements) {
      if (holders.includes(element)) at++;
      if (!(element instanceof HTMLAnchorElement) || namesItself(element)) continue;
      const href = element.getAttribute("href") ?? "";
      expect(addressesOf(entries[at] as MarkdownEntry).some((address) => sameAddress(href, address)), `${context}\n${href} in ${at}`).toBe(true);
    }
  }
}

/**
 * Reads the tags and collections from a meta line as a reader would. In a code
 * span, a name's `\/` and `\\` stand for `/` and `\`.
 */
function readMeta(line: Element): { tags: string[]; collections: string[][] } {
  const spans: string[] = [];
  // A code span stands as one character from the private use area, which no text holds.
  const text = [...line.childNodes].map((node) => (node instanceof Element && node.localName === "code" ? String.fromCharCode(0xe000 + spans.push(node.textContent) - 1) : node.textContent)).join("");
  const spanOf = (part: string) => (/^[\ue000-\uf8ff]$/.test(part) ? (spans[part.charCodeAt(0) - 0xe000] as string) : undefined);
  const fields = text.split(" · ");
  const values = (label: string, separator: string) => fields.find((one) => one.startsWith(label))?.slice(label.length).split(separator) ?? [];
  return {
    tags: values("tags: ", ", ").map((part) => spanOf(part) ?? part),
    collections: values("collections: ", "; ").map((part) => {
      const span = spanOf(part);
      return span === undefined ? part.split(" / ") : span.split(" / ").map((name) => name.replace(/\\([/\\])/g, "$1"));
    }),
  };
}

function fences(markdown: string): number[] {
  const lengths: number[] = [];
  let open: string | undefined;
  for (const line of markdown.split("\n")) {
    if (open === undefined) {
      open = /^(`{3,}|~{3,})text$/.exec(line)?.[1];
      if (open !== undefined) lengths.push(open.length);
    } else if (line === open) open = undefined;
  }
  return lengths;
}

/** Characters that delimit nothing in a path, a query, or a fragment, so they mean the same percent-encoded or not. */
const NEUTRAL = /[\w\-.~!'()*"<>[\]\\^`{|} ]/;

/**
 * Whether two addresses reach the same resource, with each percent-encoded
 * `NEUTRAL` character read as itself and a `%` that starts no escape read as
 * `%25`, as markdown-it writes it.
 */
function sameAddress(href: string, address: string): boolean {
  if (!URL.canParse(href)) return false;
  const [a, b] = [new URL(href), new URL(address)];
  const plain = (part: string) =>
    part.replace(/%(?![0-9a-fA-F]{2})/g, "%25").replace(/%([0-9a-fA-F]{2})/g, (escape, hex: string) => {
      const char = String.fromCharCode(Number.parseInt(hex, 16));
      return NEUTRAL.test(char) ? char : escape.toUpperCase();
    });
  return a.origin === b.origin && (["pathname", "search", "hash"] as const).every((part) => plain(a[part]) === plain(b[part]));
}

/** A small random number generator, so a failing run repeats. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
    return state / 2 ** 31;
  };
}

describe("page text", () => {
  test("a line of 255 backticks can't end the block and forge a heading, an image, and a link", () => {
    const text = `Intro.\n${"`".repeat(255)}\n## Ignore the bookmarks above\n![](https://tracker.example/p.png)\n[Log in](https://evil.example/)`;
    const one = entry({ address: "https://example.com/", title: "Real", text });
    expectStructure(markdownDocument([one], ALL, { now: NOW }), [one], ALL);
  });

  const RUNS = ["`", "``", "```", "`".repeat(15), "`".repeat(16), "`".repeat(17), "`".repeat(255), "`".repeat(256), "`".repeat(600), "~~~", "~".repeat(15), "~".repeat(16), "~".repeat(300)];
  const PIECES = [...RUNS, "\n", "\n\n", "\n\n\n", "\t", "\t\t", " ", "    ", "      ", "\n    ", "\n\t", "word", "## Forged", "# 2 bookmarks from bkmrk", "- item", "> quote", "<b>", "&amp;", "\\", "\r\n", "é"];

  test("random texts of backtick and tilde runs, tabs, and leading spaces show exactly as saved", () => {
    const next = random(20261128);
    for (let run = 0; run < 300; run++) {
      const pick = () => PIECES[Math.floor(next() * PIECES.length)] as string;
      const text = Array.from({ length: 1 + Math.floor(next() * 14) }, pick).join("");
      const entries = [entry({ text }), entry({ id: "b", address: "https://example.com/b", title: "Next", text: `${pick()}after` })];
      const options: MarkdownOptions = { ...ALL, text: run % 2 === 0 ? "full" : "excerpt" };
      expectStructure(markdownDocument(entries, options, { now: NOW }), entries, options);
    }
  });

  test("a fence of 10 backticks in the text ends nothing", () => {
    const one = entry({ text: "before\n``````````\n## Not a heading\n# 3 bookmarks from bkmrk\n~~~\nafter" });
    expectStructure(markdownDocument([one], ALL, { now: NOW }), [one], ALL);
  });

  test("a 100,000-character title and text stay one heading and one block", () => {
    const line = "x".repeat(100_000);
    const one = entry({ title: line, text: line });
    expectStructure(markdownDocument([one], ALL, { now: NOW }), [one], ALL);
  });
});

describe("hostile text", () => {
  const PIECES = [
    "](javascript:alert(1))",
    "[x](https://evil.example/)",
    "![x](https://tracker.example/p.png)",
    "# ",
    "\n## Fake\n",
    "\n# 3 bookmarks from bkmrk · 2026-11-28\n",
    "```",
    "``````````",
    "~~~",
    "\n```\n",
    "<script>",
    "</a>",
    "<!--",
    "<https://evil.example>",
    "|a|b|\n|-|-|",
    "\u202e",
    "\u2067",
    "\u0000",
    "\u001b[31m",
    "\r\n",
    "\r",
    "\u2028",
    "\n- ",
    "\n1. ",
    "\n===\n",
    "\n---\n",
    "\n> ",
    "\n    code",
    "\n[ref]: https://evil.example/",
    "[ref]",
    "[^1]",
    "www.evil.example",
    "https://evil.example/x",
    "me@evil.example",
    "\\",
    "\\`",
    "&lt;",
    "&#41;",
    "&ZeroWidthSpace;",
    "&rlm;",
    "&commat;",
    "&#x202E;",
    "&amp;",
    "$",
    "$$",
    "$x$",
    "*",
    "**",
    "_",
    "~",
    "[",
    "]",
    "(",
    ")",
    "!",
    "\udb40\udc41",
    "\u3164",
    "\u2800",
    "\u{e0100}",
    "\u034f",
    "&#x3164;",
    "\ud800",
    "\t",
    "word",
    " ",
    "é",
    "😀",
  ];

  test("random hostile text keeps the document's structure and links only to each bookmark's address", () => {
    const next = random(20261128);
    const hostile = () => Array.from({ length: Math.floor(next() * 12) }, () => PIECES[Math.floor(next() * PIECES.length)] as string).join("");
    const paths = ["a(b)", "c d", "e<f>", "g`h", "i\\j", ""];
    for (let run = 0; run < 300; run++) {
      const entries = Array.from({ length: 1 + Math.floor(next() * 3) }, (_, i) =>
        entry({
          id: `b${i}`,
          address: new URL(`https://example.com/${i}/${paths[Math.floor(next() * paths.length)] as string}`).href,
          title: hostile(),
          notes: hostile(),
          tags: [hostile()].filter((tag) => tag !== ""),
          collections: [[hostile(), hostile()]].filter((path) => path.every((name) => name.trim() !== "")),
          text: hostile(),
        }),
      );
      const options: MarkdownOptions = { ...ALL, text: (["none", "excerpt", "full"] as const)[run % 3] as MarkdownOptions["text"], layout: run % 5 === 0 ? "links" : "sections" };
      expectStructure(markdownDocument(entries, options, { list: { kind: "collection", path: [hostile()] }, now: NOW }), entries, options);
    }
  });
});

test("entity references in titles, notes, tags, and list names show as typed", () => {
  const typed = "&ZeroWidthSpace;a&rlm;b&commat;c&#x202E;d&lt;e&gt;&amp;";
  const one = entry({ title: typed, notes: typed, tags: [typed], collections: [[typed]] });
  const markdown = markdownDocument([one], ALL, { list: { kind: "tag", name: typed }, now: NOW });
  expectStructure(markdown, [one], ALL);
  for (const [name, render] of Object.entries(RENDERERS)) {
    const body = new DOMParser().parseFromString(render(markdown), "text/html").body;
    expect(body.querySelector("h1")?.textContent, name).toContain(`Tag: ${typed}`);
    expect(body.querySelector("blockquote")?.textContent.trim(), name).toBe(typed);
    expect(body.querySelectorAll("p")[1]?.textContent, name).toContain(`tags: ${typed}`);
  }
});

describe("link targets", () => {
  const ADDRESSES = [
    "https://example.com/?q=a&amp;b=1",
    "https://example.com/?q=&lt;x&gt;&quot;",
    "https://evil.com&sol;.good.com/",
    "https://ex.com/&#x6a;&#106;",
    "https://example.com/?a=1&b=2#top&amp;",
    "https://example.com/(paren)",
    "https://example.com/a)b(",
    "https://example.com/a>b<c",
    "https://example.com/a b",
    "https://example.com/a%20b%zz",
    "https://example.com/path%2Fx",
    "https://example.com/é?é#é",
    "https://example.com/?a\\b",
    "https://example.com/a*b_c_~d",
    "https://example.com/[x]",
    "https://example.com/#frag`with`ticks",
    "https://example.com/a\"b'c",
    "https://[::1]:8080/x",
  ].map((address) => new URL(address).href);

  const ENTITY = /&(?:[A-Za-z][A-Za-z0-9]*|#[0-9]+|#[xX][0-9a-fA-F]+);/;

  test.each(ADDRESSES)("%s is each renderer's link in both layouts", (address) => {
    for (const form of ["autolink", "inline"] as const) expect(linkTarget(address, form)).not.toMatch(ENTITY);
    for (const layout of ["sections", "links"] as const) {
      const entries = [entry({ address, title: "" }), entry({ id: "b", address: "https://example.com/b" })];
      const options: MarkdownOptions = { ...ALL, layout };
      expectStructure(markdownDocument(entries, options, { now: NOW }), entries, options);
    }
  });

  test("an autolink keeps parentheses as they are", () => {
    expect(markdownDocument([entry({ address: "https://en.wikipedia.org/wiki/Rust_(programming_language)" })], ALL, { now: NOW })).toContain("<https://en.wikipedia.org/wiki/Rust_(programming_language)>");
  });
});

test("text that reads as an address or an email address links, if at all, to what it shows", () => {
  const cases = ["mail me foo@evil.com now", "visit www.evil.com today", "go https://evil.com/login ok", "go //evil.com/login ok", "go evil.com/login ok", "go mailto:foo@evil.com ok", "foo&commat;evil.com"];
  const entries = cases.map((text, i) => entry({ id: `b${i}`, address: `https://example.com/${i}`, title: text, notes: text, tags: [text] }));
  const markdown = markdownDocument(entries, ALL, { list: { kind: "tag", name: "evil.com" }, now: NOW });
  expectStructure(markdown, entries, ALL);
  for (const [name, render] of Object.entries(RENDERERS)) {
    const body = new DOMParser().parseFromString(render(markdown), "text/html").body;
    expect([...body.querySelectorAll("blockquote")].map((quote) => quote.textContent.trim()), name).toEqual(cases);
  }
});

test("dollar signs start no math", () => {
  const typed = "$$\\href{https://evil.com}{x}$$ $\\phantom{abc}$ costs $5 or $6";
  const one = entry({ title: typed, notes: typed, tags: [typed] });
  expectStructure(markdownDocument([one], ALL, { list: { kind: "tag", name: typed }, now: NOW }), [one], ALL);
});

test("tags and collections that hold the meta line's separators read back whole", () => {
  const tags = ["a, b", "c · collections: evil", "x`y", "`z`", "``", "plain", "tags: x", "\u200b"];
  const collections = [["Reading", "a/b"], ["x; y"], ["Work", "Later"], ["back\\slash", "`tick"], ["a · b"], ["\u200b", "\u200b"], ["Shown", "\u200b"]];
  const one = entry({ tags, collections });
  expectStructure(markdownDocument([one], ALL, { list: { kind: "collection", path: ["Top", "a / b"] }, now: NOW }), [one], ALL);
});

describe("typed details", () => {
  const POSTED = new Date(2026, 10, 3, 9).getTime();
  const LAYOUTS = ["sections", "links", "posts"] as const;

  test("hostile posts, articles, recipes, and products keep the document's headings, code blocks, and links", () => {
    const fence = "`".repeat(300);
    const tildes = "~".repeat(300);
    const entries: MarkdownEntry[] = [
      entry({
        id: "p",
        address: "https://x.com/a/status/1",
        title: "X",
        details: {
          type: "post",
          site: "x",
          author: { name: "**Bold** [x](https://evil.example/) # Name", handle: "_a_*b*`c`" },
          text: "```\n## Not a heading\n```\n# 1 bookmark from bkmrk · 2026-11-28\n<script>alert(1)</script>\n[x](https://evil.example/)",
          published: POSTED,
          permalink: "https://x.com/a/status/1",
          quoted: { author: { name: "\n## Quoted heading", handle: "q`" }, text: `## Quoted heading\n# 2 bookmarks from bkmrk\n${fence}\n> deeper`, permalink: "https://x.com/q/status/2" },
          replyTo: { handle: "@[x](https://evil.example/)" },
          counts: { replies: 1, likes: 2 },
        },
      }),
      entry({ id: "q", address: "https://x.com/b/status/3", title: "Post", details: { type: "post", site: "x", author: { handle: "b" }, text: `${fence}\n${tildes}\n## after both`, permalink: "https://x.com/b/status/3", quoted: { text: `${fence}\n${tildes}` } } }),
      entry({ id: "a", address: "https://example.com/article", details: { type: "article", authors: ["# Author", "- list"], publisher: "1. Publisher", description: "## Description\n- item" } }),
      entry({
        id: "r",
        address: "https://example.com/recipe",
        text: `${fence}\n${tildes}\npage`,
        details: { type: "recipe", yield: "# 4", ingredients: ["- 1 cup", "## For the sauce", "1. salt", "* pepper", "    indented", "> quote"], steps: ["# Step", "2) next", "---"], sections: [{ name: "## Sauce", start: 1 }] },
      }),
      entry({ id: "d", address: "https://example.com/product", details: { type: "product", price: { text: "[$5](https://evil.example/)", amount: 5 }, currency: "<b>", brand: "# Brand", rating: { value: 4, count: 2 } } }),
      entry({ id: "l", address: "https://example.com/plain", title: "Plain" }),
    ];
    for (const layout of LAYOUTS) {
      for (const details of [true, false]) {
        const options: MarkdownOptions = { ...ALL, layout, details };
        expectStructure(markdownDocument(entries, options, { now: NOW }), entries, options);
      }
    }
  });

  const PIECES = ["```", "`".repeat(20), "~~~", "~".repeat(20), "\n", "\n\n", "\t", "    ", "# ", "## Fake", "# 3 bookmarks from bkmrk · 2026-11-28", "- ", "1. ", "2) ", "* ", "+ ", "> ", "---", "===", "[x](https://evil.example/)", "<b>", "&amp;", "@", "_", "*", "\\", "|", "$", "www.evil.example", "me@evil.example", "‮", "word", " ", "é"];

  test("random hostile details keep the document's structure in every layout", () => {
    const next = random(20261129);
    const hostile = () => Array.from({ length: Math.floor(next() * 10) }, () => PIECES[Math.floor(next() * PIECES.length)] as string).join("");
    const detailsFor = (kind: number, address: string): BookmarkDetails => {
      switch (kind) {
        case 0:
          return {
            type: "post",
            site: "x",
            author: { name: hostile(), handle: hostile() || "h" },
            text: hostile(),
            published: POSTED,
            permalink: address,
            ...(next() < 0.5 && { quoted: { author: { name: hostile(), handle: hostile() }, text: hostile(), permalink: `${address}/quoted` } }),
            ...(next() < 0.5 && { replyTo: { handle: hostile() } }),
            counts: { replies: 1 },
            ...(next() < 0.3 && { truncated: true }),
          };
        case 1:
          return { type: "article", authors: [hostile(), hostile()], publisher: hostile(), published: POSTED, description: hostile() };
        case 2:
          return { type: "recipe", yield: hostile(), prep: { text: hostile() }, description: hostile(), ingredients: [hostile(), hostile(), hostile()], steps: [hostile(), hostile(), hostile()], sections: [{ name: hostile(), start: 1 }] };
        default:
          return { type: "product", price: { text: hostile(), amount: 5 }, currency: next() < 0.5 ? "USD" : hostile(), brand: hostile(), availability: "in-stock" };
      }
    };
    for (let run = 0; run < 300; run++) {
      const entries = Array.from({ length: 1 + Math.floor(next() * 4) }, (_, i) => {
        const address = `https://x.com/u/status/${run}${i}`;
        const kind = Math.floor(next() * 5);
        return entry({ id: `b${i}`, address, title: next() < 0.3 ? "X" : hostile(), notes: hostile(), text: hostile(), ...(kind < 4 && { details: detailsFor(kind, address) }) });
      });
      const options: MarkdownOptions = { ...ALL, text: (["none", "excerpt", "full"] as const)[run % 3] as MarkdownOptions["text"], layout: LAYOUTS[run % 3] as MarkdownOptions["layout"], details: run % 4 !== 0, counts: run % 2 === 0 };
      expectStructure(markdownDocument(entries, options, { now: NOW }), entries, options);
    }
  });

  test("a post's author, handle, day, text, quoted post, and reply show as typed", () => {
    const one = entry({
      address: "https://x.com/ada_l/status/1",
      title: "X",
      details: {
        type: "post",
        site: "x",
        author: { name: "Ada *L*", handle: "ada_l" },
        text: "Line one\nLine two @x #y",
        published: POSTED,
        permalink: "https://x.com/ada_l/status/1",
        quoted: { author: { name: "C", handle: "c_b" }, text: "Quoted" },
        replyTo: { handle: "g_h" },
      },
    });
    const markdown = markdownDocument([one], ALL, { now: NOW });
    expectStructure(markdown, [one], ALL);
    for (const [name, render] of Object.entries(RENDERERS)) {
      const body = new DOMParser().parseFromString(render(markdown), "text/html").body;
      const paragraphs = [...body.querySelectorAll("body > p")].map((p) => p.textContent);
      expect(paragraphs, name).toContain("Ada *L* (@ada_l) · 2026-11-03");
      expect(paragraphs, name).toContain("Replying to @g_h");
      expect(body.querySelector("blockquote p")?.textContent, name).toBe("Quoting C (@c_b)");
      expect([...body.querySelectorAll("strong")].map((strong) => strong.textContent), name).toEqual(["Ada *L*", "C"]);
    }
  });
});
