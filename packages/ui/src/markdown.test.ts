import { describe, expect, test } from "vitest";
import { clockText, detailsFact, detailsLine, eventFact, eventViewerTime, eventWhen, factWidth, hoursRows, jobFact, offsetText, salaryText, type ArticleDetails, type BookmarkDetails, type DiscussionDetails, type PaperDetails, type QuestionDetails, type PostDetails, type ProductDetails, type RecipeDetails, type RepositoryDetails, type SnippetDetails, type VideoDetails } from "./details.ts";
import { cleanText, codeBlock, documentPreview, excerpt, infoString, inline, linkTarget, MARKDOWN_DEFAULTS, MarkdownBuilder, markdownDocument, recipeBlocks, sizeText, tickedOrder, type MarkdownEntry, type MarkdownOptions } from "./markdown.ts";
import { recipeMarkdown } from "./recipe-export.ts";

const NOW = new Date(2026, 10, 28, 12).getTime();
const SAVED = new Date(2026, 10, 20, 9).getTime();

function entry(fields: Partial<MarkdownEntry> = {}): MarkdownEntry {
  return { id: "a", address: "https://example.com/post", title: "A post", notes: "", tags: [], collections: [], createdAt: SAVED, text: "", ...fields };
}

const ALL: MarkdownOptions = { text: "full", notes: true, tags: true, collections: true, saved: true, details: true, counts: true, layout: "sections" };

describe("the document", () => {
  test("sections hold the title, the link, a meta line, the notes as a quote, and the text in a fence", () => {
    const document = markdownDocument([entry({ tags: ["rust", "wasm"], collections: [["Reading", "Later"]], notes: "First line\n\nSecond line", text: "The page's text." })], ALL, {
      list: { kind: "collection", path: ["Reading"] },
      now: NOW,
    });
    expect(document).toBe(
      [
        "# 1 bookmark from bkmrk · Collection: Reading · 2026-11-28",
        "",
        "## A post",
        "",
        "<https://example.com/post>",
        "",
        "example.com · saved 2026-11-20 · tags: rust, wasm · collections: Reading / Later",
        "",
        "> First line\n>\n> Second line",
        "",
        "```text\nThe page's text.\n```",
        "",
      ].join("\n"),
    );
  });

  test("each option leaves out what it turns off", () => {
    const one = entry({ tags: ["rust"], collections: [["Reading"]], notes: "A note", text: "Words. ".repeat(400) });
    const none = markdownDocument([one], { ...ALL, text: "none", notes: false, tags: false, collections: false, saved: false }, { now: NOW });
    expect(none).toBe("# 1 bookmark from bkmrk · 2026-11-28\n\n## A post\n\n<https://example.com/post>\n\nexample.com\n");
    const excerpted = markdownDocument([one], { ...ALL, text: "excerpt" }, { now: NOW });
    expect(excerpted).toContain("```text\nWords. Words.");
    expect(excerpted.length).toBeLessThan(1_500 + 300);
    expect(markdownDocument([one], ALL, { now: NOW })).toContain(`${"Words. ".repeat(399)}Words.\n\`\`\``);
  });

  test("the defaults keep notes, tags, details, and an excerpt, in sections", () => {
    expect(MARKDOWN_DEFAULTS).toEqual({ text: "excerpt", notes: true, tags: true, collections: false, saved: false, details: true, counts: false, layout: "sections" });
  });

  test("the link list has one escaped link per bookmark and no body", () => {
    const document = markdownDocument([entry({ title: "Rust [2024] (draft)", notes: "kept out", text: "kept out" }), entry({ id: "b", address: "https://example.com/a(b)", title: "" })], { ...ALL, layout: "links" }, { now: NOW });
    expect(document).toBe("# 2 bookmarks from bkmrk · 2026-11-28\n\n- [Rust \\[2024\\] \\(draft\\)](https://example.com/post)\n- [https\\://example.com/a\\(b\\)](https://example.com/a%28b%29)\n");
  });

  test("an untitled bookmark is headed by its address, and the header names a tag or a saved search", () => {
    expect(markdownDocument([entry({ title: " " })], ALL, { list: { kind: "tag", name: "to_read" }, now: NOW })).toMatch(/^# 1 bookmark from bkmrk · Tag: to\\_read · 2026-11-28\n\n## https\\:\/\/example\.com\/post\n/);
    expect(markdownDocument([], ALL, { list: { kind: "saved", name: "Weekly" }, now: NOW })).toBe("# 0 bookmarks from bkmrk · Saved search: Weekly · 2026-11-28\n");
  });

  test("a tag or collection that holds a separator shows whole in a code span", () => {
    const one = entry({ tags: ["a, b", "c · saved 2020-01-01", "x`y", "`z`", "plain"], collections: [["Reading", "a/b"], ["x; y"], ["Work", "Later"]] });
    const meta = markdownDocument([one], ALL, { list: { kind: "collection", path: ["Top", "a · b"] }, now: NOW }).split("\n").filter((line) => line.startsWith("example.com"));
    expect(meta).toEqual(["example.com · saved 2026-11-20 · tags: `a, b`, `c · saved 2020-01-01`, x\\`y, \\`z\\`, plain · collections: `Reading / a\\/b`; `x; y`; Work / Later"]);
    expect(markdownDocument([], ALL, { list: { kind: "collection", path: ["Top", "a · b"] }, now: NOW })).toBe("# 0 bookmarks from bkmrk · Collection: `Top / a · b` · 2026-11-28\n");
  });

  test("a time a Date can't hold has no saved date", () => {
    expect(markdownDocument([entry({ createdAt: 9e15 })], ALL, { now: NOW })).toContain("\nexample.com\n");
  });
});

describe("hostile text", () => {
  test("a title can't leave its heading, link elsewhere, or show markup", () => {
    const title = "](javascript:alert(1)) # Fake\n## Injected <script>alert(1)</script> | a | b | `code` *bold* _it_ ~~x~~ https://evil.example www.evil.example me@evil.example \\";
    const document = markdownDocument([entry({ title })], ALL, { now: NOW });
    const heading = document.split("\n").find((line) => line.startsWith("## ")) as string;
    expect(heading).toBe(
      "## \\]\\(javascript:alert\\(1\\)\\) \\# Fake \\#\\# Injected \\<script\\>alert\\(1\\)\\</script\\> \\| a \\| b \\| \\`code\\` \\*bold\\* \\_it\\_ \\~\\~x\\~\\~ https\\://evil.example www\\.evil.example me\\@evil.example \\\\",
    );
    expect(document.split("\n").filter((line) => line.startsWith("#"))).toHaveLength(2);
  });

  test("bidi controls, zero-width characters, fillers, tag characters, variation selectors of the supplement, and controls are dropped; emoji presentation stays; line breaks normalize", () => {
    expect(inline("a\u202eb\u2066c\u200bd\u0000e\u0007f\udb40\udc41g\ufeffh\u00adi")).toBe("abcdefghi");
    expect(codeBlock("one\r\ntwo\rthree\u2028four\u0085five")).toBe("```text\none\ntwo\nthree\nfour\nfive\n```");
    expect(inline("lone \ud800 half")).toBe("lone \ufffd half");
    expect(inline("a\u115fb\u1160c\u3164d\uffa0e\u2800f\u034fg\u17b4h\u17b5i\u{e0100}j\u{e01ef}k")).toBe("abcdefghijk");
    expect(inline("\u2764\ufe0f \u2764\ufe0e \u{1f469}\u200d\u{1f4bb}")).toBe("\u2764\ufe0f \u2764\ufe0e \u{1f469}\u200d\u{1f4bb}");
  });

  test("notes start no list, heading, or code block, and a line of dashes makes no heading of the one above", () => {
    const notes = "- item\n+ item\n1. item\n2) item\n# heading\n    indented\n===\n---\n> quote\n~~~";
    const document = markdownDocument([entry({ notes })], ALL, { now: NOW });
    expect(document).toContain("> \\- item\n> \\+ item\n> 1\\. item\n> 2\\) item\n> \\# heading\n> indented\n> \\===\n> \\---\n> \\> quote\n> \\~\\~\\~");
  });

  test("links go only to http(s) addresses, with the characters that end a link or start an entity reference encoded", () => {
    expect(() => linkTarget("javascript:alert(1)", "autolink")).toThrow();
    expect(() => linkTarget("data:text/html,x", "inline")).toThrow();
    expect(linkTarget("https://example.com/a b(c)<d>\\`é", "inline")).toBe("https://example.com/a%20b%28c%29%3Cd%3E%5C%60%C3%A9");
    expect(linkTarget("https://example.com/a b(c)<d>\\`é", "autolink")).toBe("https://example.com/a%20b(c)%3Cd%3E%5C%60%C3%A9");
    expect(linkTarget("http://[::1]:8080/?q='x'", "autolink")).toBe("http://[::1]:8080/?q='x'");
    expect(linkTarget("https://example.com/?a=1&b=2&amp;c=3&#x6a;&#65;", "autolink")).toBe("https://example.com/?a=1&b=2&%61mp;c=3&#%786a;&#%365;");
  });
});

describe("excerpts", () => {
  test("a short text stays whole", () => {
    expect(excerpt("  Short text.  ")).toBe("Short text.");
  });

  test("a long text ends after its last sentence in the second half", () => {
    const text = `${"a".repeat(900)}. ${"b".repeat(400)}! ${"c".repeat(400)}`;
    expect(excerpt(text)).toBe(`${"a".repeat(900)}. ${"b".repeat(400)}! …`);
  });

  test("without a late sentence end, it ends at a word end", () => {
    const text = `${"word ".repeat(400)}`;
    const cut = excerpt(text);
    expect(cut.endsWith("word …")).toBe(true);
    expect(cut.length).toBeLessThanOrEqual(1_502);
  });

  test("one long word is cut at the limit, never inside a surrogate pair", () => {
    expect(excerpt("x".repeat(2_000))).toBe(`${"x".repeat(1_500)} …`);
    const emoji = `${"x".repeat(1_499)}😀😀`;
    expect(excerpt(emoji)).toBe(`${"x".repeat(1_499)} …`);
  });

  test("cleaning only a prefix cuts where cleaning the whole text would", () => {
    const whole = (text: string, limit: number) => {
      const body = cleanText(text).trim();
      if (body.length <= limit) return body;
      let window = body.slice(0, limit);
      if (/[\ud800-\udbff]$/.test(window)) window = window.slice(0, -1);
      const sentences = [...window.matchAll(/[.!?…]["'”’)\]]*(?=\s)/g)].map((match) => match.index + match[0].length);
      const sentence = sentences.findLast((end) => end >= limit / 2);
      const word = window.search(/\s\S*$/);
      return `${window.slice(0, sentence ?? (word >= limit / 2 ? word : window.length)).trimEnd()} …`;
    };
    const pieces = ["a", "word", " ", "  ", "\n", "\r\n", "\r", ".", "! ", "\u200b", "\u200b".repeat(40), "\udb40\udc41", "😀", "\ud800", "\udc00", "\t"];
    let seed = 7;
    const random = (n: number) => ((seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31), seed % n);
    for (let run = 0; run < 2_000; run++) {
      const limit = 1 + random(60);
      const text = Array.from({ length: random(120) }, () => pieces[random(pieces.length)]).join("");
      expect(excerpt(text, limit), JSON.stringify({ text, limit })).toBe(whole(text, limit));
    }
  });
});

describe("order", () => {
  test("ticks the list shows come in its order, then the rest newest saved first", () => {
    const entries = [
      { id: "old", createdAt: 1 },
      { id: "second", createdAt: 5 },
      { id: "new", createdAt: 9 },
      { id: "first", createdAt: 2 },
      { id: "tie-b", createdAt: 4 },
      { id: "tie-a", createdAt: 4 },
    ];
    const shown = new Map([
      ["first", 0],
      ["second", 7],
    ]);
    expect(tickedOrder(entries, shown).map((one) => one.id)).toEqual(["first", "second", "new", "tie-a", "tie-b", "old"]);
  });
});

test("the size line counts characters and about a quarter as many tokens", () => {
  expect(sizeText(18_400)).toBe("18,400 characters · about 4,600 tokens");
  expect(sizeText(1)).toBe("1 character · about 1 token");
});

describe("typed details", () => {
  const POSTED = new Date(2026, 10, 3, 9).getTime();
  const READ = new Date(2026, 10, 4, 9).getTime();
  const post: PostDetails = {
    type: "post",
    site: "x",
    author: { name: "Ada Lovelace", handle: "ada_l" },
    text: "First line\n\nSecond line with #tags and @mentions",
    published: POSTED,
    permalink: "https://x.com/ada_l/status/1",
    quoted: { author: { name: "Charles", handle: "cbabbage" }, text: "The engine runs.", permalink: "https://x.com/cbabbage/status/0" },
    replyTo: { handle: "grace" },
    counts: { replies: 3, reposts: 12, likes: 1, views: 2_100, readAt: READ },
  };
  const NONE: MarkdownOptions = { ...ALL, text: "none", notes: false, tags: false, collections: false, saved: false };

  test("a post shows its author and day, its text in a fence, the quoted post in a quote, the handle it replies to, and counts only when asked", () => {
    const one = entry({ address: "https://x.com/ada_l/status/1", title: "@ada_l: First line Second line", details: post });
    expect(markdownDocument([one], NONE, { now: NOW })).toBe(
      [
        "# 1 bookmark from bkmrk · 2026-11-28",
        "",
        "## \\@ada\\_l: First line Second line",
        "",
        "<https://x.com/ada_l/status/1>",
        "",
        "x.com",
        "",
        "**Ada Lovelace** (`@ada_l`) · 2026-11-03",
        "",
        "```text\nFirst line\n\nSecond line with #tags and @mentions\n```",
        "",
        "> Quoting **Charles** (`@cbabbage`) · <https://x.com/cbabbage/status/0>\n>\n> ```text\n> The engine runs.\n> ```",
        "",
        "Replying to `@grace`",
        "",
        "3 replies · 12 reposts · 1 like · 2,100 views · counted 2026-11-04",
        "",
      ].join("\n"),
    );
    expect(markdownDocument([one], { ...NONE, counts: false }, { now: NOW })).not.toContain("replies");
  });

  test("a post titled with its site's name is headed by its handle and first words, and links to its permalink", () => {
    const one = entry({ address: "https://x.com/ada_l/status/1?s=20", title: "X", details: { ...post, text: "word ".repeat(40), truncated: true } });
    const document = markdownDocument([one], NONE, { now: NOW });
    expect(document).toContain(`## \\@ada\\_l: ${"word ".repeat(24).trim()}…\n\n<https://x.com/ada_l/status/1>\n`);
    expect(document).toContain("\n```\n\nText cut off on the page.\n");
  });

  test("a post's text that holds fences sits in a longer fence, and a quote that holds a heading stays in the quote", () => {
    const one = entry({ details: { ...post, text: "```\n## Not a heading\n```", quoted: { text: "# 3 bookmarks from bkmrk\n~~~~", truncated: true } } });
    const document = markdownDocument([one], NONE, { now: NOW });
    expect(document).toContain("````text\n```\n## Not a heading\n```\n````");
    expect(document).toContain("> Quoting a post\n>\n> ```text\n> # 3 bookmarks from bkmrk\n> ~~~~\n> ```\n>\n> Text cut off on the page.");
  });

  test("an article shows its byline, publisher, and day on a line, then its description", () => {
    const article: ArticleDetails = { type: "article", authors: ["Jo Doe", "A, B"], publisher: "1. The Times", published: POSTED, description: "- A story about *things*." };
    const document = markdownDocument([entry({ details: article })], NONE, { now: NOW });
    expect(document).toContain("\nexample.com\n\nBy Jo Doe, `A, B` · 1. The Times · published 2026-11-03\n\n\\- A story about \\*things\\*.\n");
    expect(markdownDocument([entry({ details: { type: "article", publisher: "2) Daily" } })], NONE, { now: NOW })).toContain("\n2\\) Daily\n");
  });

  test("a recipe shows yield and times, ingredients as a list, and steps numbered under its sections, as the recipe export writes them", () => {
    const recipe: RecipeDetails = {
      type: "recipe",
      yield: "4 servings",
      prep: { minutes: 10 },
      total: { minutes: 70 },
      ingredients: ["1 cup lentils", "# For the sauce:", "- 2 cloves garlic", "3. salt"],
      steps: ["Rinse.", "Simmer.", "Fry the garlic."],
      sections: [{ name: "Tadka", start: 2 }],
    };
    const document = markdownDocument([entry({ details: recipe, text: "Page words." })], { ...NONE, text: "full" }, { now: NOW });
    expect(document).toContain(
      "\nexample.com\n\nYield: 4 servings · Prep: 10 min · Total: 1 hr 10 min\n\n### Ingredients\n\n- 1 cup lentils\n- \\# For the sauce:\n- \\- 2 cloves garlic\n- 3\\. salt\n\n### Steps\n\n1. Rinse.\n2. Simmer.\n\n#### Tadka\n\n3. Fry the garlic.\n\nPage text:\n\n```text\nPage words.\n```\n",
    );
    expect(recipeMarkdown(recipe, { title: "Dal", address: "https://example.com/post" })).toBe(`# Dal\n\n<https://example.com/post>\n\n${recipeBlocks(recipe, 2).join("\n\n")}\n`);
  });

  test("a product shows its price with its currency, availability, brand, rating, and when the price was read", () => {
    const product: ProductDetails = { type: "product", price: { text: "$129", amount: 129 }, currency: "USD", availability: "in-stock", brand: "Acme · Co", rating: { value: 4.62, count: 1_289 }, priceReadAt: READ };
    expect(markdownDocument([entry({ details: product })], NONE, { now: NOW })).toContain("\nexample.com\n\n129.00 USD · In stock · `Acme · Co` · rated 4.6 of 5 · 1,289 ratings · price read 2026-11-04\n");
    expect(markdownDocument([entry({ details: { type: "product", price: { text: "$5 [sale]", amount: 5 } } })], NONE, { now: NOW })).toContain("\n\\$5 \\[sale\\]\n");
    expect(markdownDocument([entry({ details: { type: "product", price: { text: "5", amount: 5 }, currency: "JPY" } })], NONE, { now: NOW })).toContain("\n5 JPY\n");
  });

  test("a video shows its channel, length, and day on a line, its views only with Counts, and its description once, in a fence", () => {
    const video: VideoDetails = { type: "video", channel: "Envenom · Live", duration: 237, published: POSTED, description: "Recorded live.\n# Tracklist\n```", views: 48_210, viewsReadAt: READ };
    const described = entry({ details: video, text: "Recorded live.\n# Tracklist\n```" });
    const counted = markdownDocument([described], { ...NONE, text: "full" }, { now: NOW });
    expect(counted).toContain("\nexample.com\n\nBy `Envenom · Live` · 3:57 · published 2026-11-03\n\n48,210 views · counted 2026-11-04\n\n````text\nRecorded live.\n# Tracklist\n```\n````\n");
    expect(counted).not.toContain("Page text:");
    const quiet = markdownDocument([described], { ...NONE, text: "full", counts: false }, { now: NOW });
    expect(quiet).not.toContain("views");
    expect(markdownDocument([entry({ details: video, text: "Other words." })], { ...NONE, text: "full", counts: false }, { now: NOW })).toContain("````\n\nPage text:\n\n```text\nOther words.\n```\n");
  });

  test("a video's row fact and popup line are its channel and length", () => {
    expect(clockText(19)).toBe("0:19");
    expect(clockText(237)).toBe("3:57");
    expect(clockText(3725)).toBe("1:02:05");
    expect(detailsLine({ type: "video", channel: "Envenom", duration: 237 })).toBe("Video · Envenom · 3:57");
    expect(detailsLine({ type: "video", duration: 237 })).toBe("Video · 3:57");
    expect(detailsLine({ type: "video" })).toBe("Video");
  });

  test("a repository shows its name, language, license, and flags on a line, its description and topics, and its stars and forks only with Counts", () => {
    const repository: RepositoryDetails = {
      type: "repository",
      owner: "lumen-labs",
      name: "glowworm",
      description: "# Tiny server · *live*",
      language: "Go",
      license: "Apache-2.0, MIT",
      topics: ["http", "a,b", "live-reload"],
      stars: 12_345,
      forks: 1,
      countsReadAt: READ,
      archived: true,
      fork: true,
    };
    const counted = markdownDocument([entry({ details: repository })], NONE, { now: NOW });
    expect(counted).toContain("\nexample.com\n\nlumen-labs/glowworm · Go · license Apache-2.0, MIT · archived · fork\n\n\\# Tiny server · \\*live\\*\n\nTopics: http, `a,b`, live-reload\n\n12,345 stars · 1 fork · counted 2026-11-04\n");
    const quiet = markdownDocument([entry({ details: repository })], { ...NONE, counts: false }, { now: NOW });
    expect(quiet).not.toContain("stars");
    expect(quiet).not.toContain("fork ·");
    expect(markdownDocument([entry({ details: { type: "repository", owner: "a/b", name: "c" } })], NONE, { now: NOW })).toContain("\nexample.com\n\na/b/c\n");
  });

  test("a repository's row fact is its language and stars, and its popup line its name and language", () => {
    expect(detailsFact({ type: "repository", owner: "rust-lang", name: "rust", language: "Rust", stars: 12_300 })).toBe(`Rust · ${new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(12_300)} stars`);
    expect(detailsFact({ type: "repository", owner: "rust-lang", name: "rust", stars: 1 })).toBe("1 star");
    expect(detailsFact({ type: "repository", owner: "rust-lang", name: "rust" })).toBeUndefined();
    expect(detailsLine({ type: "repository", owner: "rust-lang", name: "rust", language: "Rust", stars: 12_300 })).toBe("Repository · rust-lang/rust · Rust");
    expect(detailsLine({ type: "repository", owner: "rust-lang", name: "rust" })).toBe("Repository · rust-lang/rust");
  });

  test("a snippet shows its owner, files, language, and visibility on a line, its description, and its stars and forks only with Counts", () => {
    const snippet: SnippetDetails = { type: "snippet", owner: "ana-ferro", description: "# Tides · *harbor*", files: [{ name: "a.py", language: "Python" }, { name: "b.txt" }], moreFiles: 1, visibility: "secret", stars: 42, forks: 1, countsReadAt: READ };
    const counted = markdownDocument([entry({ details: snippet })], NONE, { now: NOW });
    expect(counted).toContain("\nexample.com\n\nana-ferro · 3 files · Python · secret\n\n\\# Tides · \\*harbor\\*\n\n42 stars · 1 fork · counted 2026-11-04\n");
    expect(markdownDocument([entry({ details: snippet })], { ...NONE, counts: false }, { now: NOW })).not.toContain("stars");
    expect(markdownDocument([entry({ details: { type: "snippet", files: [{ name: "only.sh" }], visibility: "public" } })], NONE, { now: NOW })).toContain("\nexample.com\n\n1 file\n");
  });

  test("a snippet's page text is its files, each name in a code span above a fence whose info string is a safe language", () => {
    const snippet: SnippetDetails = {
      type: "snippet",
      owner: "ana-ferro",
      files: [
        { name: "tide_table.py", language: "Python", textLines: 6 },
        { name: "notes `x`.md", language: "Markdown", textLines: 1 },
        { name: "run.sh", language: "Shell Session", textLines: 1 },
      ],
    };
    const text = "tide_table.py\n\ndef f():\n\tif x:\n\t\treturn \"```\"\n\n\n    y = 2\n\nnotes `x`.md\n\nRead me.\n\nrun.sh\n\n  echo hi";
    const document = markdownDocument([entry({ details: snippet, text })], { ...NONE, text: "full" }, { now: NOW });
    expect(document).toBe(
      [
        "# 1 bookmark from bkmrk · 2026-11-28",
        "",
        "## A post",
        "",
        "<https://example.com/post>",
        "",
        "example.com",
        "",
        "ana-ferro · 3 files · Python",
        "",
        "`tide_table.py`",
        "",
        "````python",
        "def f():",
        "\tif x:",
        '\t\treturn "```"',
        "",
        "",
        "    y = 2",
        "````",
        "",
        "``notes `x`.md``",
        "",
        "```text",
        "Read me.",
        "```",
        "",
        "`run.sh`",
        "",
        "```text",
        "  echo hi",
        "```",
        "",
      ].join("\n"),
    );
    expect(markdownDocument([entry({ details: snippet, text })], { ...NONE, details: false, text: "full" }, { now: NOW })).toContain("\n\n`tide_table.py`\n\n````python\ndef f():\n");
    expect(markdownDocument([entry({ details: snippet, text })], NONE, { now: NOW })).not.toContain("tide_table.py");
  });

  test("a snippet's text without its files' names goes in one plain fence, and an excerpt keeps whole lines and says the files go on", () => {
    const snippet: SnippetDetails = { type: "snippet", files: [{ name: "a.c", language: "C", textLines: 400 }] };
    expect(markdownDocument([entry({ details: snippet, text: "int x;\n  int y;" })], { ...NONE, text: "full", details: false }, { now: NOW })).toContain("\nexample.com\n\n```text\nint x;\n  int y;\n```\n");
    const long = `a.c\n\n${Array.from({ length: 400 }, (_, i) => `  line_${i};`).join("\n")}`;
    const cut = markdownDocument([entry({ details: snippet, text: long })], { ...NONE, text: "excerpt", details: false }, { now: NOW });
    const fence = /```c\n([^]*?)\n```/.exec(cut)?.[1] ?? "";
    expect(fence.startsWith("  line_0;\n  line_1;")).toBe(true);
    expect(fence.length).toBeLessThanOrEqual(1_500);
    expect(fence.split("\n").every((line) => /^ {2}line_\d+;$/.test(line))).toBe(true);
    expect(cut.endsWith("```\n\nThe files go on past this excerpt.\n")).toBe(true);
  });

  test("a file whose code holds the next file's name between blank lines stays whole, and text cut at the caps ends with its line outside a fence", () => {
    const snippet: SnippetDetails = { type: "snippet", files: [{ name: "a.sh", language: "Shell", textLines: 5 }, { name: "b.txt", textLines: 1 }] };
    const text = "a.sh\n\necho start\n\nb.txt\n\necho end\n\nb.txt\n\nhello\n\nbkmrk cut the rest of the files here.";
    const document = markdownDocument([entry({ details: snippet, text })], { ...NONE, text: "full", details: false }, { now: NOW });
    expect(document).toContain("\n`a.sh`\n\n```shell\necho start\n\nb.txt\n\necho end\n```\n\n`b.txt`\n\n```text\nhello\n```\n\nbkmrk cut the rest of the files here.\n");
  });

  test("infoString keeps a language of letters, digits, and _+#.- lowercased, and else is text", () => {
    expect(["Python", "C++", "C#", "Objective-C", "F#", "Shell", "Vim Script", "a`b", "x~", "<script>", "", undefined, "j".repeat(31)].map(infoString)).toEqual(["python", "c++", "c#", "objective-c", "f#", "shell", "text", "text", "text", "text", "text", "text", "text"]);
  });

  test("a snippet's row fact is its file's name or its file count and language, and its popup line says it is a snippet", () => {
    expect(detailsFact({ type: "snippet", files: [{ name: "tide_table.py", language: "Python" }] })).toBe("tide_table.py");
    expect(detailsFact({ type: "snippet", files: [{ name: "a.py", language: "Python" }, { name: "b.py" }], moreFiles: 1 })).toBe("3 files · Python");
    expect(detailsLine({ type: "snippet", files: [{ name: "a.py" }, { name: "b.py", language: "Python" }, { name: "c.py" }] })).toBe("Snippet · 3 files · Python");
    expect(detailsLine({ type: "snippet", owner: "ana-ferro" })).toBe("Snippet · ana-ferro");
  });

  test("a paper shows its authors, venue, part, and date, its DOI and arXiv id, and its abstract once, in a fence", () => {
    const paper: PaperDetails = {
      type: "paper",
      title: "Lantern Fish Migrate by Moonlight",
      authors: ["Ferro, Ana", "Dmitri Okafor", "Lee, Min-jun"],
      authorCount: 40,
      venue: "Journal of Night Fish",
      date: "2024-03-07",
      abstract: "We tagged 400 lantern fish.\n# They rose.",
      doi: "10.5555/jx.2024.0117",
      arxiv: "4903.01234",
      volume: "12",
      issue: "3",
      pages: "41–58",
    };
    const abstractOnly = entry({ details: paper, text: "We tagged 400 lantern fish. # They rose." });
    const document = markdownDocument([abstractOnly], { ...NONE, text: "full" }, { now: NOW });
    expect(document).toContain(
      "\nexample.com\n\nBy Ana Ferro, Dmitri Okafor, Min-jun Lee, and 37 more\n\nJournal of Night Fish · vol. 12, no. 3, pp. 41–58 · published 2024-03-07\n\nDOI `10.5555/jx.2024.0117` · arXiv `4903.01234`\n\n```text\nWe tagged 400 lantern fish.\n# They rose.\n```\n",
    );
    expect(document).not.toContain("Page text:");
    expect(markdownDocument([entry({ details: paper, text: "Introduction. Lantern fish are small." })], { ...NONE, text: "full" }, { now: NOW })).toContain("```\n\nPage text:\n\n```text\nIntroduction. Lantern fish are small.\n```\n");
    expect(markdownDocument([entry({ details: { type: "paper", title: "T", doi: "10.5555/x" } })], NONE, { now: NOW })).toContain("\nexample.com\n\nDOI `10.5555/x`\n");
    expect(markdownDocument([entry({ details: { type: "paper", title: "T", authors: ["# Ana [x](https://evil.example)"], venue: "- Night, Fish" } })], NONE, { now: NOW })).toContain("\nBy \\# Ana \\[x\\]\\(https\\://evil.example\\)\n\n\\- Night, Fish\n");
  });

  test("a paper's row fact and popup line are its authors and year, or its venue and year", () => {
    expect(detailsFact({ type: "paper", title: "T", authors: ["Ferro, Ana", "Dmitri Okafor", "Lindqvist, Maren"], date: "2017-06-12" })).toBe("Ferro et al. · 2017");
    expect(detailsFact({ type: "paper", title: "T", authors: ["Ines Moreau", "Sato, Hana"], date: "2019" })).toBe("Moreau and Sato · 2019");
    expect(detailsFact({ type: "paper", title: "T", authors: ["Kofi A. B. Mensah"], authorCount: 2 })).toBe("Mensah et al.");
    expect(detailsFact({ type: "paper", title: "T", venue: "arXiv", doi: "10.1/x", date: "2021" })).toBe("arXiv · 2021");
    expect(detailsFact({ type: "paper", title: "T", doi: "10.1/x" })).toBeUndefined();
    expect(detailsLine({ type: "paper", title: "T", authors: ["Ferro, Ana", "Dmitri Okafor", "Lindqvist, Maren"], date: "2017-06-12" })).toBe("Paper · Ferro et al. · 2017");
    expect(detailsLine({ type: "paper", title: "T", doi: "10.1/x" })).toBe("Paper");
  });

  test("a question shows its asker, day, and tags, its text with code fenced, then its answer under a heading, counts only with Counts, and its text once", () => {
    const question: QuestionDetails = {
      type: "question",
      body: [{ text: "Why does my kettle whistle twice?\n- not a list" }, { text: "kettle.boil()\n    .whistle()\n```", code: true }],
      author: "Wren Holloway",
      published: new Date(2024, 2, 2, 10).getTime(),
      tags: ["kettles", "acoustics"],
      answers: 12,
      score: -2,
      answer: { body: [{ text: "The lid rattles first." }, { text: "lid.rattle()", code: true }], author: "Ivo Marsh", published: new Date(2024, 2, 3, 10).getTime(), score: 41, accepted: true },
      countsReadAt: new Date(2026, 10, 27, 10).getTime(),
    };
    const text = "Why does my kettle whistle twice?\n- not a list\nkettle.boil()\n    .whistle()\n```\nThe lid rattles first.\nlid.rattle()";
    const one = entry({ address: "https://ask.example/questions/48151623", title: "Why does my kettle whistle twice?", details: question, text });
    const body = [
      "Why does my kettle whistle twice?\n\\- not a list",
      "````text\nkettle.boil()\n    .whistle()\n```\n````",
      "### Accepted answer",
    ];
    expect(markdownDocument([one], { ...NONE, text: "full", counts: false }, { now: NOW })).toContain(
      ["ask.example", "By Wren Holloway · asked 2024-03-02", "Tags: kettles, acoustics", ...body, "By Ivo Marsh · answered 2024-03-03", "The lid rattles first.", "```text\nlid.rattle()\n```\n"].join("\n\n"),
    );
    expect(markdownDocument([one], { ...NONE, text: "full", counts: true }, { now: NOW })).toContain(
      ["Tags: kettles, acoustics", "12 answers · -2 votes · counted 2026-11-27", ...body, "By Ivo Marsh · answered 2024-03-03 · 41 votes"].join("\n\n"),
    );
    expect(markdownDocument([one], { ...NONE, text: "full" }, { now: NOW })).not.toContain("Page text:");
    const longer = markdownDocument([entry({ details: question, text: `${text}\nMore answers below.` })], { ...NONE, text: "full" }, { now: NOW });
    expect(longer).toContain("Page text:");
    expect(longer.slice(longer.indexOf("Page text:"))).toContain("kettle.boil()\n    .whistle()");
    expect(markdownDocument([entry({ details: { type: "question", answer: { body: [{ text: "A" }] } } })], NONE, { now: NOW })).toContain("\n### Top answer\n\nA\n");
    expect(markdownDocument([entry({ details: { type: "question", answer: { body: [{ text: "A" }], linked: true } } })], NONE, { now: NOW })).toContain("\n### Linked answer\n");
    expect(markdownDocument([entry({ details: { type: "question", body: [{ text: "Q" }], author: "# Wren [x](https://evil.example)", tags: ["a,b"] } })], NONE, { now: NOW })).toContain("\nBy \\# Wren \\[x\\]\\(https\\://evil.example\\)\n\nTags: `a,b`\n");
  });

  test("a question's row fact and popup line are its answers and whether its answer is accepted", () => {
    expect(detailsFact({ type: "question", body: [{ text: "Q" }], answers: 12, answer: { body: [{ text: "A" }], accepted: true } })).toBe("12 answers · accepted");
    expect(detailsFact({ type: "question", body: [{ text: "Q" }], answers: 3, answer: { body: [{ text: "A" }] } })).toBe("3 answers");
    expect(detailsFact({ type: "question", body: [{ text: "Q" }], answers: 1 })).toBe("1 answer");
    expect(detailsFact({ type: "question", body: [{ text: "Q" }], answers: 0 })).toBe("No answers");
    expect(detailsFact({ type: "question", body: [{ text: "Q" }] })).toBeUndefined();
    expect(detailsFact({ type: "question", body: [{ text: "Q" }], answers: 1_204 })).toBe(`${new Intl.NumberFormat().format(1_204)} answers`);
    expect(detailsLine({ type: "question", body: [{ text: "Q" }], answers: 12, answer: { body: [{ text: "A" }], accepted: true } })).toBe("Question · 12 answers · accepted");
    expect(detailsLine({ type: "question", body: [{ text: "Q" }] })).toBe("Question");
  });

  test("a discussion shows its author and day, forum, tags, linked host, its opening post with code fenced, counts only with Counts, and its text once", () => {
    const thread: DiscussionDetails = {
      type: "discussion",
      body: [{ text: "Post a photo of your bench.\n- not a list" }, { text: "bench.level()\n    .clamp()", code: true }],
      author: "Tamsin Reed",
      published: new Date(2026, 2, 2, 10).getTime(),
      forum: "Workshop",
      tags: ["benches", "clamps"],
      comments: 128,
      score: -3,
      linkHost: "bench.example",
      countsReadAt: new Date(2026, 10, 27, 10).getTime(),
    };
    const text = "Post a photo of your bench.\n- not a list\nbench.level()\n    .clamp()";
    const one = entry({ address: "https://forum.example/d/4815", title: "Show us your workbench", details: thread, text });
    const head = ["forum.example", "By Tamsin Reed · posted 2026-03-02", "Forum: Workshop", "Tags: benches, clamps", "Links to bench.example"];
    const body = ["Post a photo of your bench.\n\\- not a list", "```text\nbench.level()\n    .clamp()\n```\n"];
    expect(markdownDocument([one], { ...NONE, text: "full", counts: false }, { now: NOW })).toContain([...head, ...body].join("\n\n"));
    expect(markdownDocument([one], { ...NONE, text: "full", counts: true }, { now: NOW })).toContain([...head, "128 comments · -3 points · counted 2026-11-27", ...body].join("\n\n"));
    expect(markdownDocument([one], { ...NONE, text: "full" }, { now: NOW })).not.toContain("Page text:");
    const longer = markdownDocument([entry({ details: thread, text: `${text}\nA reply below.` })], { ...NONE, text: "full" }, { now: NOW });
    expect(longer.slice(longer.indexOf("Page text:"))).toContain("A reply below.");
    expect(markdownDocument([entry({ details: { type: "discussion", author: "A", comments: 1, score: 1 } })], { ...NONE, counts: true }, { now: NOW })).toContain("\n1 comment · 1 point\n");
    expect(markdownDocument([entry({ details: { type: "discussion", author: "# Tam [x](https://evil.example)", forum: "> quote", tags: ["a,b"] } })], NONE, { now: NOW })).toContain("\nBy \\# Tam \\[x\\]\\(https\\://evil.example\\)\n\nForum: \\> quote\n\nTags: `a,b`\n");
  });

  test("a discussion's row fact and popup line are its comments, else its points, else its author", () => {
    const n = (value: number) => new Intl.NumberFormat().format(value);
    expect(detailsFact({ type: "discussion", author: "A", comments: 128, score: 412 })).toBe("128 comments");
    expect(detailsFact({ type: "discussion", author: "A", comments: 1 })).toBe("1 comment");
    expect(detailsFact({ type: "discussion", author: "A", comments: 0 })).toBe("No comments");
    expect(detailsFact({ type: "discussion", author: "A", comments: 12_345 })).toBe(`${n(12_345)} comments`);
    expect(detailsFact({ type: "discussion", author: "A", score: 412 })).toBe("412 points");
    expect(detailsFact({ type: "discussion", author: "A", score: -1 })).toBe("-1 point");
    expect(detailsFact({ type: "discussion", author: "Tamsin Reed" })).toBe("Tamsin Reed");
    expect(detailsFact({ type: "discussion", body: [{ text: "Q" }] })).toBeUndefined();
    expect(detailsLine({ type: "discussion", author: "A", comments: 128 })).toBe("Discussion · 128 comments");
    expect(detailsLine({ type: "discussion", body: [{ text: "Q" }] })).toBe("Discussion");
  });

  test("a book, a movie, a podcast, and an album: kind, people, facts, series, cast, genres, ISBN, rating only with Counts, track names, and the description once", () => {
    const book = { type: "book", authors: ["Mara Quillon"], publisher: "Harrow House", date: "2025-03-04", isbn: "9781555550127", pages: 412, format: "Hardcover", series: "Tidewater", position: "1", genres: ["Fantasy"], description: "A lantern that burns on seawater.", rating: { value: 4.12, best: 5, count: 18234 }, ratingReadAt: new Date(2026, 11, 1, 12).getTime() } satisfies BookmarkDetails;
    const document = markdownDocument([entry({ details: book, text: "A lantern that burns on seawater." })], ALL, { now: NOW });
    expect(document).toContain("\nBook\n\nBy Mara Quillon\n\nHarrow House · Hardcover · published 2025-03-04\n\nSeries: Tidewater, #1\n\nGenres: Fantasy\n\nISBN `9781555550127` · 412 pages\n\nRated 4.12 of 5 · 18,234 ratings · read 2026-12-01\n\n```text\nA lantern that burns on seawater.\n```\n");
    expect(document).not.toContain("Page text:");
    expect(markdownDocument([entry({ details: book })], { ...ALL, counts: false }, { now: NOW })).not.toContain("Rated");
    const episode = { type: "movie", kind: "episode", series: "Harbor Watch", season: 2, episode: 5, directors: ["Calder Fenn"], cast: ["Rosamund Teague", "Ilse Okonjo"], date: "2025-10-19", runtime: 52, contentRating: "TV-14" } satisfies BookmarkDetails;
    expect(markdownDocument([entry({ details: episode })], ALL, { now: NOW })).toContain("\nEpisode · Harbor Watch · S2 E5\n\nDirected by Calder Fenn\n\nreleased 2025-10-19 · 52 min · TV-14\n\nCast: Rosamund Teague, Ilse Okonjo\n");
    const podcast = { type: "podcast", kind: "episode", show: "Night Shift", episode: 42, date: "2026-09-11", duration: 3_130, hosts: ["Ada Loom"] } satisfies BookmarkDetails;
    expect(markdownDocument([entry({ details: podcast })], ALL, { now: NOW })).toContain("\nPodcast · Night Shift · E42\n\nHosted by Ada Loom\n\npublished 2026-09-11 · 52 min\n");
    const album = { type: "music", kind: "album", artists: ["Lantern Moth"], date: "2025-02-14", trackCount: 12, tracks: ["Low Tide Static", "# Gull [Choir]", "- Reprise", "1999. Harbor"], label: "Tidepool Records" } satisfies BookmarkDetails;
    expect(markdownDocument([entry({ details: album })], ALL, { now: NOW })).toContain("\nAlbum\n\nBy Lantern Moth\n\nTidepool Records · released 2025-02-14 · 12 tracks\n\n1. Low Tide Static\n2. \\# Gull \\[Choir\\]\n3. \\- Reprise\n4. 1999\\. Harbor\n");
    expect(markdownDocument([entry({ details: { type: "music", kind: "track", artists: ["# Moth [x](https://evil.example)"], album: "> quote" } })], NONE, { now: NOW })).toContain("\nTrack · from \\> quote\n\nBy \\# Moth \\[x\\]\\(https\\://evil.example\\)\n");
    const longer = markdownDocument([entry({ details: book, text: "A lantern that burns on seawater.\nReviews below." })], ALL, { now: NOW });
    expect(longer.slice(longer.indexOf("Page text:"))).toContain("Reviews below.");
  });

  test("a work's row fact and popup line: author and year, year and runtime or an episode's place, show and length, artist and year, a name alone when they don't fit", () => {
    expect(detailsFact({ type: "book", authors: ["Ada Loom"], date: "2025" })).toBe("Ada Loom · 2025");
    expect(detailsFact({ type: "book", authors: ["Mara Quillon"], date: "2025-03-04" })).toBe("Mara Quillon");
    expect(detailsFact({ type: "book", authors: ["Mara Quillon"] })).toBe("Mara Quillon");
    expect(detailsFact({ type: "book", authors: ["Gabriel García Márquez"], date: "1967" })).toBe("Gabriel García Márquez");
    expect(detailsFact({ type: "book", authors: ["Ursula K. Le Guin"], date: "1969" })).toBe("Ursula K. Le Guin");
    expect(detailsFact({ type: "book", authors: ["The Editors of America's Test Kitchen"], date: "2020" })).toBe("The Editors of America's Test Kitchen");
    expect(detailsFact({ type: "book", authors: ["Anouk Delacroix-Fennimorevale"] })).toBe("Delacroix-Fennimorevale");
    expect(detailsFact({ type: "book", authors: ["Delacroix-Fennimorevale, Anouk"] })).toBe("Delacroix-Fennimorevale");
    expect(detailsFact({ type: "book", authors: ["The Fennimorevale-Delacroix"], date: "2025" })).toBe("The Fennimorevale-Delacroix");
    expect(detailsFact({ type: "book", authors: ["Supercalifragilisticexpialidocious"], date: "2025" })).toBe("Supercalifragilisticexpialidocious");
    expect(detailsFact({ type: "book" })).toBeUndefined();
    expect(detailsFact({ type: "movie", kind: "movie", date: "2024-09-12", runtime: 118 })).toBe("2024 · 1h 58m");
    expect(detailsFact({ type: "movie", kind: "movie", runtime: 120 })).toBe("2h");
    expect(detailsFact({ type: "movie", kind: "episode", series: "Harbor Watch", season: 2, episode: 5, runtime: 52 })).toBe("S2 E5");
    expect(detailsFact({ type: "movie", kind: "episode", date: "2025", runtime: 52 })).toBe("2025 · 52 min");
    expect(detailsFact({ type: "podcast", kind: "episode", show: "Night Shift", duration: 3_130 })).toBe("Night Shift · 52 min");
    expect(detailsFact({ type: "podcast", kind: "episode", show: "The Very Long Night Shift Collective Hour", duration: 3_130 })).toBe("The Very Long Night Shift Collective Hour");
    expect(detailsFact({ type: "podcast", kind: "show", hosts: ["Ada Loom"] })).toBe("Ada Loom");
    expect(detailsFact({ type: "music", kind: "album", artists: ["Moth"], date: "2025-02-14" })).toBe("Moth · 2025");
    expect(detailsFact({ type: "music", kind: "album", artists: ["Lantern Moth"], date: "2025-02-14" })).toBe("Lantern Moth");
    expect(detailsFact({ type: "music", kind: "album", artists: ["The Mountain Goats"], date: "2002" })).toBe("The Mountain Goats");
    expect(detailsFact({ type: "music", kind: "album", artists: ["Lanternmothorchestra Bellbuoy"] })).toBe("Lanternmothorchestra Bellbuoy");
    expect(detailsFact({ type: "book", authors: ["村上春樹"], date: "1987" })).toBe("村上春樹");
    expect(detailsFact({ type: "music", kind: "album", artists: ["🌙 Moth"], date: "2025" })).toBe("🌙 Moth");
    expect(detailsFact({ type: "book", authors: ["نجيب محفوظ"], date: "1956" })).toBe("نجيب محفوظ");
    expect(detailsFact({ type: "podcast", kind: "episode", show: "שעת לילה", duration: 600 })).toBe("שעת לילה");
    for (const name of ["Mara Quillon", "Gabriel García Márquez", "The Mountain Goats", "Lantern Moth", "村上春樹"]) expect(detailsFact({ type: "book", authors: [name], date: "2025" })?.match(/…/gu) ?? [], name).toHaveLength(0);
    expect(detailsLine({ type: "book", authors: ["Mara Quillon"], date: "2025" })).toBe("Book · Mara Quillon · 2025");
    expect(detailsLine({ type: "movie", kind: "movie", date: "2024", runtime: 118 })).toBe("Movie · 2024 · 1 hr 58 min");
    expect(detailsLine({ type: "movie", kind: "series", date: "2024" })).toBe("TV series · 2024");
    expect(detailsLine({ type: "movie", kind: "episode", series: "Harbor Watch", season: 2, episode: 5 })).toBe("Episode · Harbor Watch · S2 E5");
    expect(detailsLine({ type: "podcast", kind: "episode", show: "Night Shift", duration: 3_130 })).toBe("Podcast · Night Shift · 52 min");
    expect(detailsLine({ type: "podcast", kind: "show" })).toBe("Podcast show");
    expect(detailsLine({ type: "music", kind: "track", artists: ["Lantern Moth"], album: "Harbor Lights" })).toBe("Track · Lantern Moth · Harbor Lights");
  });

  test("with Details off a section holds no details, and the page text follows the notes with no label", () => {
    const one = entry({ details: post, text: "Page words.", notes: "A note" });
    const document = markdownDocument([one], { ...ALL, details: false, tags: false, collections: false, saved: false }, { now: NOW });
    expect(document).not.toContain("Ada Lovelace");
    expect(document).toContain("> A note\n\n```text\nPage words.\n```\n");
  });

  test("the one-line layout writes each post's handle, day, text on one line cut near 500 characters, and permalink, and a link for other bookmarks", () => {
    const long = entry({ id: "b", details: { ...post, text: `${"a ".repeat(400)}\n\n*end*` } });
    const document = markdownDocument([entry({ details: post }), long, entry({ id: "c", title: "Plain [page]" })], { ...ALL, layout: "posts" }, { now: NOW });
    const lines = document.split("\n").filter((line) => line.startsWith("- "));
    expect(lines[0]).toBe("- `@ada_l` (2026-11-03): First line Second line with \\#tags and \\@mentions <https://x.com/ada_l/status/1>");
    expect(lines[1]).toMatch(/^- `@ada_l` \(2026-11-03\): (?:a ){249}a … <https:\/\/x\.com\/ada_l\/status\/1>$/);
    expect(lines[2]).toBe("- [Plain \\[page\\]](https://example.com/post)");
  });
});

describe("documentPreview", () => {
  const titles = ["One", "Two", "Three", "Four", "Five"];
  const entries = titles.map((title, i) => entry({ id: title, title, address: `https://example.com/${i}` }));
  const whole = markdownDocument(entries, MARKDOWN_DEFAULTS, { now: NOW });

  test("of a document built only in part, shows its header for every entry, the first entries, and how many it leaves out", () => {
    const builder = new MarkdownBuilder(5, MARKDOWN_DEFAULTS, { now: NOW });
    for (const one of entries.slice(0, 3)) builder.add(one);
    const { text, more } = documentPreview(builder.finish(), builder.ends, 5, 3, 50_000);
    expect(text.split("\n")[0]).toBe("# 5 bookmarks from bkmrk · 2026-11-28");
    expect(whole.startsWith(text)).toBe(true);
    expect(text).toContain("## Three");
    expect(text).not.toContain("## Four");
    expect(more).toBe("and 2 more");
  });

  test("of a whole document, shows all of it, or its first entries, or its first characters", () => {
    const builder = new MarkdownBuilder(5, MARKDOWN_DEFAULTS, { now: NOW });
    for (const one of entries) builder.add(one);
    const parts = builder.finish();
    expect(documentPreview(parts, builder.ends, 5, Infinity, 50_000)).toEqual({ text: whole, more: undefined });
    const first = documentPreview(parts, builder.ends, 5, 2, 50_000);
    expect(whole.startsWith(first.text) && first.text.includes("## Two") && !first.text.includes("## Three")).toBe(true);
    expect(first.more).toBe("and 3 more");
    expect(documentPreview(parts, builder.ends, 5, Infinity, 20)).toEqual({ text: whole.slice(0, 20), more: `and ${whole.length - 20} more characters` });
  });

  test("of a document built in part, says how many entries a cut by characters leaves out", () => {
    const builder = new MarkdownBuilder(5, MARKDOWN_DEFAULTS, { now: NOW });
    for (const one of entries.slice(0, 3)) builder.add(one);
    const parts = builder.finish();
    const header = parts[0] as string;
    expect(documentPreview(parts, builder.ends, 5, 3, header.length + 3)).toEqual({ text: whole.slice(0, header.length + 3), more: "and 5 more" });
  });
});

describe("events, places, apps, and jobs", () => {
  const NONE: MarkdownOptions = { ...ALL, text: "none", notes: false, tags: false, collections: false, saved: false };
  const event = {
    type: "event",
    start: "2026-12-12T19:30-06:00",
    end: "2026-12-12T23:00-06:00",
    venue: "The Lamp Room",
    locality: "Austin",
    region: "TX",
    country: "US",
    attendance: "offline",
    organizer: "Harbor Arts Collective",
    performers: ["Lantern Moth", "Ada Loom"],
    price: { min: 15, max: 40, currency: "USD" },
    description: "Bring a lantern.",
    priceReadAt: new Date(2026, 11, 1, 12).getTime(),
  } satisfies BookmarkDetails;
  const place = {
    type: "place",
    kind: "cafe",
    street: "100 Lantern St",
    locality: "Austin",
    region: "TX",
    postalCode: "78701",
    country: "US",
    phone: "+1 512-555-0134",
    hours: [1, 2, 3, 4, 5].map((day) => ({ day, opens: "07:00", closes: "15:00" })).concat([{ day: 6, opens: "08:00", closes: "14:00" }]),
    cuisines: ["Coffee", "Pastries"],
    priceRange: "$",
    rating: { value: 4.6, best: 5, count: 212 },
  } satisfies BookmarkDetails;
  const app = { type: "app", kind: "game", developer: "Tidepool Games", publisher: "Harbor Interactive", platforms: ["Windows", "macOS"], category: "Game", genres: ["Puzzle"], price: 0, currency: "USD", rating: { value: 91, best: 100 }, version: "1.4.2", released: "2026-03-04", contentRating: "PEGI 7", description: "Light the harbor." } satisfies BookmarkDetails;
  const job = { type: "job", organization: "Lantern Labs", locations: [{ locality: "Austin", region: "TX", country: "US" }], remote: true, remoteAreas: ["United States"], employment: ["full-time"], salary: { min: 120_000, max: 160_000, currency: "USD", unit: "year" }, posted: "2026-11-30", validThrough: "2027-01-15T23:59-06:00", description: "Build lanterns." } satisfies BookmarkDetails;

  test("Copy writes an event's time in its own offset, a place's address, phone, and hours, an app's facts, a job's places and pay, and ratings only with Counts", () => {
    expect(markdownDocument([entry({ details: event, text: "Bring a lantern." })], ALL, { now: NOW })).toContain(
      "\nEvent\n\n2026-12-12 19:30–23:00 UTC−6\n\nThe Lamp Room · Austin, TX, US · In person\n\nOrganized by Harbor Arts Collective\n\nWith Lantern Moth, Ada Loom\n\nTickets: 15.00 USD to 40.00 USD · price read 2026-12-01\n\n```text\nBring a lantern.\n```\n",
    );
    expect(markdownDocument([entry({ details: { type: "event", start: "2026-12-11", end: "2026-12-13", status: "cancelled", price: { min: 0 } } })], ALL, { now: NOW })).toContain("\nEvent · Cancelled\n\n2026-12-11 – 2026-12-13\n\nTickets: free\n");
    expect(markdownDocument([entry({ details: place })], ALL, { now: NOW })).toContain("\nCafe\n\n100 Lantern St, Austin, TX 78701, US\n\nPhone: +1 512-555-0134\n\nCuisines: Coffee, Pastries · Price range: \\$\n\nHours: Mon–Fri 07:00–15:00; Sat 08:00–14:00; Sun Closed\n\nRated 4.6 of 5 · 212 ratings\n");
    expect(markdownDocument([entry({ details: place })], { ...ALL, counts: false }, { now: NOW })).not.toContain("Rated");
    expect(markdownDocument([entry({ details: app })], ALL, { now: NOW })).toContain("\nGame\n\nBy Tidepool Games · published by Harbor Interactive\n\nWindows, macOS · free · version 1.4.2 · released 2026-03-04 · PEGI 7\n\nGenres: Puzzle\n\nRated 91 of 100\n\n```text\nLight the harbor.\n```\n");
    expect(markdownDocument([entry({ details: job })], ALL, { now: NOW })).toContain("\nJob · Lantern Labs\n\nAustin, TX, US; remote (United States)\n\nFull-time · 120,000.00 USD to 160,000.00 USD per year\n\nposted 2026-11-30 · closes 2027-01-15 23:59 UTC−6\n\n```text\nBuild lanterns.\n```\n");
    expect(markdownDocument([entry({ details: { ...job, validThrough: "2026-01-15" } })], ALL, { now: NOW })).toContain("\nJob · Lantern Labs · closed\n");
    expect(markdownDocument([entry({ details: { type: "event", start: "2026-12-12", organizer: "# Org [x](https://evil.example)" } })], NONE, { now: NOW })).toContain("\nOrganized by \\# Org \\[x\\]\\(https\\://evil.example\\)\n");
  });

  test("row facts fit whole: an event's day and city with its status, a place's kind and city, an app's platform and price, a job's employer and place, closed once past its date", () => {
    const now = new Date(2026, 10, 28, 12).getTime();
    expect(eventFact(event, now)).toBe("Dec 12 · Austin");
    expect(eventFact({ ...event, start: "2025-12-12" }, now)).toBe("Dec 12, 2025");
    expect(eventFact({ ...event, status: "cancelled" }, now)).toBe("Cancelled · Dec 12");
    expect(eventFact({ ...event, status: "postponed", start: "2027-01-02" }, now)).toBe("Postponed · Jan 2");
    expect(detailsFact(place)).toBe("Cafe · Austin");
    expect(detailsFact({ type: "place", kind: "attraction", locality: "San Francisco de Campeche" })).toBe("Attraction");
    expect(detailsFact(app)).toBe("Windows · Free");
    expect(detailsFact({ type: "app", kind: "app", platforms: ["iOS 17.0 or later"], price: 4.99, currency: "USD" })).toBe("$4.99");
    expect(detailsFact({ type: "app", kind: "app", platforms: ["Android"], rating: { value: 4.7, best: 5 } })).toBe("Android · 4.7 of 5");
    expect(jobFact({ ...job, organization: "Lumen" }, now)).toBe("Lumen · Remote");
    expect(jobFact({ type: "job", organization: "Lumen", locations: job.locations }, now)).toBe("Lumen · Austin, TX");
    expect(jobFact(job, now)).toBe("Lantern Labs");
    expect(jobFact({ ...job, organization: "Lumen" }, new Date(2027, 1, 1).getTime())).toBe("Closed · Lumen");
    expect(jobFact({ type: "job", organization: "The Lantern and Bellbuoy Company of Austin" }, now)).toBe("The Lantern and Bellbuoy Company of Austin");
    for (const fact of [eventFact({ ...event, status: "rescheduled", start: "2031-12-30", locality: "Fennimorevale" }, now), detailsFact(place), detailsFact(app), jobFact({ ...job, organization: "Fennimorevale Lanterns" }, now)]) {
      expect(fact).toBeDefined();
      expect(fact?.match(/…/gu) ?? []).toHaveLength(0);
      expect(factWidth(fact as string)).toBeLessThanOrEqual(110);
    }
  });

  test("an event shows its time in its own offset with the offset, a day alone as a day, and the viewer's time only where it differs", () => {
    expect(eventWhen(event)).toBe("Sat, Dec 12, 2026, 7:30 PM – 11:00 PM UTC−6");
    expect(eventWhen({ type: "event", start: "2026-12-12" })).toBe("Sat, Dec 12, 2026");
    expect(eventWhen({ type: "event", start: "2026-12-11", end: "2026-12-13" })).toBe("Fri, Dec 11, 2026 – Sun, Dec 13, 2026");
    expect(eventWhen({ type: "event", start: "2026-12-12T19:30Z", end: "2026-12-13T01:00+05:30" })).toBe("Sat, Dec 12, 2026, 7:30 PM UTC – Sun, Dec 13, 2026, 1:00 AM UTC+5:30");
    expect(eventWhen({ type: "event", start: "2026-12-12T19:30" })).toBe("Sat, Dec 12, 2026, 7:30 PM");
    expect(offsetText(-570)).toBe("UTC−9:30");
    expect(eventViewerTime({ type: "event", start: "2026-12-12T19:30" })).toBeUndefined();
    expect(eventViewerTime({ type: "event", start: "2026-12-12" })).toBeUndefined();
    const own = -new Date(Date.UTC(2026, 11, 12, 12)).getTimezoneOffset();
    const sign = own < 0 ? "-" : "+";
    const here = `2026-12-12T12:00${sign}${String(Math.floor(Math.abs(own) / 60)).padStart(2, "0")}:${String(Math.abs(own) % 60).padStart(2, "0")}`;
    expect(eventViewerTime({ type: "event", start: here })).toBeUndefined();
    const elsewhere = own === 14 * 60 ? "2026-12-12T12:00-12:00" : "2026-12-12T12:00+14:00";
    expect(eventViewerTime({ type: "event", start: elsewhere })).toMatch(/Dec 1[12]/);
  });

  test("popup lines name the kind and the facts whole; hours fold days that share their hours", () => {
    expect(detailsLine(event)).toBe("Event · Sat, Dec 12, 2026, 7:30 PM UTC−6 · Austin");
    expect(detailsLine({ ...event, status: "cancelled" })).toBe("Event · Cancelled · Sat, Dec 12, 2026, 7:30 PM UTC−6 · Austin");
    expect(detailsLine(place)).toBe("Cafe · Austin, TX");
    expect(detailsLine(app)).toBe("Game · Tidepool Games · Windows · Free");
    expect(detailsLine({ type: "job", organization: "Lantern Labs", locations: job.locations, remote: true })).toBe("Job · Lantern Labs · Remote or Austin, TX");
    expect(hoursRows(place.hours)).toEqual([
      { days: "Mon–Fri", hours: "7:00 AM–3:00 PM" },
      { days: "Sat", hours: "8:00 AM–2:00 PM" },
      { days: "Sun", hours: "Closed" },
    ]);
    expect(hoursRows([1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, opens: "00:00", closes: "24:00" })))).toEqual([{ days: "Mon–Sun", hours: "Open 24 hours" }]);
    expect(hoursRows([{ day: 5, opens: "18:00", closes: "02:00" }, { day: 5, opens: "11:00", closes: "14:00" }], (time) => time)).toEqual([
      { days: "Mon–Thu", hours: "Closed" },
      { days: "Fri", hours: "18:00–02:00, 11:00–14:00" },
      { days: "Sat–Sun", hours: "Closed" },
    ]);
    expect(salaryText({ min: 30, max: 30, currency: "USD", unit: "hour" })).toBe("$30 an hour");
    expect(salaryText({ min: 17.5, currency: "USD", unit: "hour" })).toBe("From $17.50 an hour");
    expect(salaryText({ min: 50_000, currency: "USD" })).toBe("From $50,000");
  });
});
