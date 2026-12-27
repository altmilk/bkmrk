import { describe, expect, test } from "vitest";
import { DETAILS_LIMITS, DETAILS_MAX_LENGTH, detailsAuthors, detailsText, nextDetails, prepareDetails, type DiscussionDetails } from "./details.ts";
import { detailsPageText, preparePageText, withLinkLine } from "./page-text.ts";
import { laterPage, outranksAs, schemaReads, type DataPage } from "./schema-details.ts";

const PAGE = "https://forum.example/d/4815-show-us-your-workbench";
const TITLE = "Show us your workbench";
const page = (address = PAGE, titles = [`${TITLE} - Workshop Forum`]): DataPage => ({ address, titles, title: titles[0] ?? "" });

const posting = (fields: Record<string, unknown> = {}) => ({
  "@type": "DiscussionForumPosting",
  headline: TITLE,
  url: PAGE,
  text: "Post a photo of your bench.\n\nMine is a door on two trestles.",
  datePublished: "2026-03-02T10:00:00Z",
  author: { "@type": "Person", name: "Tamsin Reed", url: "https://forum.example/u/tamsin" },
  articleSection: "Workshop",
  keywords: "benches, clamps",
  commentCount: 128,
  ...fields,
});

const graph = (...nodes: unknown[]) => [{ "@context": "https://schema.org", "@graph": nodes }];
const reply = (n: number, fields: Record<string, unknown> = {}) => ({
  "@type": "DiscussionForumPosting",
  url: `${PAGE}/${n}`,
  text: `Reply ${n}.`,
  author: { "@type": "Person", name: `Replier ${n}` },
  ...fields,
});

const read = (roots: unknown[], at: DataPage = page()) => schemaReads(roots, at)?.discussion?.details;
const declared = (roots: unknown[], at: DataPage = page()) => schemaReads(roots, at)?.discussion?.declared;

describe("prepareDetails for a discussion", () => {
  const raw = {
    type: "discussion",
    body: [{ text: "Post a photo of your bench." }, { text: "\n\nbench.level()\n    .clamp()   \n\n", code: true }],
    author: "Tamsin Reed",
    published: Date.UTC(2026, 2, 2),
    forum: "Workshop",
    tags: ["benches", "clamps"],
    comments: 128,
    score: -3,
    linkHost: "bench.example",
    countsReadAt: Date.UTC(2026, 2, 4),
  };

  test("keeps the known fields in their order, code lines with their indentation, and returns its own result unchanged", () => {
    const prepared = prepareDetails({ ...raw, title: "dropped", replies: [{ text: "dropped" }], avatar: "https://forum.example/a.png", link: "https://bench.example/a/b?c=d" }, PAGE);
    expect(prepared).toEqual({
      type: "discussion",
      body: [{ text: "Post a photo of your bench." }, { text: "bench.level()\n    .clamp()", code: true }],
      author: "Tamsin Reed",
      published: Date.UTC(2026, 2, 2),
      forum: "Workshop",
      tags: ["benches", "clamps"],
      comments: 128,
      score: -3,
      linkHost: "bench.example",
      countsReadAt: Date.UTC(2026, 2, 4),
    });
    expect(Object.keys(prepared ?? {})).toEqual(["type", "body", "author", "published", "forum", "tags", "comments", "score", "linkHost", "countsReadAt"]);
    expect(prepareDetails(prepared, PAGE)).toEqual(prepared);
    expect(JSON.stringify(prepareDetails(JSON.parse(JSON.stringify(prepared)), PAGE))).toBe(JSON.stringify(prepared));
  });

  test("needs the opening post's text or its author", () => {
    expect(prepareDetails({ type: "discussion", comments: 4, score: 2, forum: "Workshop", linkHost: "bench.example" })).toBeUndefined();
    expect(prepareDetails({ type: "discussion", author: "Tamsin Reed", comments: 4 })).toEqual({ type: "discussion", author: "Tamsin Reed", comments: 4 });
    expect(prepareDetails({ type: "discussion", body: [{ text: "Bench?" }] })).toEqual({ type: "discussion", body: [{ text: "Bench?" }] });
    expect(prepareDetails({ type: "discussion", body: [{ text: "  " }], author: "https://evil.example/x" })).toBeUndefined();
  });

  test("keeps counts that are whole and not negative and a score that is whole and in range, negative ones too", () => {
    for (const bad of [-1, -1e16, 1e16, 1.5, Number.NaN, Infinity, "12", null]) {
      const prepared = prepareDetails({ type: "discussion", author: "A", comments: bad, score: typeof bad === "number" && bad === -1 ? 1e16 : bad, countsReadAt: 5 });
      expect(prepared, String(bad)).toEqual({ type: "discussion", author: "A" });
    }
    expect(prepareDetails({ type: "discussion", author: "A", comments: 0, score: -1e15 })).toEqual({ type: "discussion", author: "A", comments: 0, score: -1e15 });
    expect(prepareDetails({ type: "discussion", author: "A", comments: 1e12 })).toMatchObject({ comments: 1e12 });
    expect(prepareDetails({ type: "discussion", author: "A", comments: 1e16 })).toEqual({ type: "discussion", author: "A" });
  });

  test("keeps a link host only as a host name, never an address, and never the page's own host", () => {
    const host = (linkHost: unknown, at?: string) => (prepareDetails({ type: "discussion", author: "A", linkHost }, at) as DiscussionDetails | undefined)?.linkHost;
    expect(host("bench.example")).toBe("bench.example");
    expect(host("xn--bcher-kva.example")).toBe("xn--bcher-kva.example");
    for (const bad of ["https://bench.example/", "bench.example/path", "bench.example:8080", "Bench.Example", "localhost", "bench..example", "-bench.example", "user@bench.example", "bench.example ", "bücher.example", `${"a".repeat(64)}.example`, 5, ["bench.example"]]) {
      expect(host(bad), String(bad)).toBeUndefined();
    }
    expect(host("forum.example", PAGE)).toBeUndefined();
    expect(host("other.example", PAGE)).toBe("other.example");
  });

  test("strips markup characters of no meaning, direction and invisible characters, and keeps code's fences and tags as text", () => {
    const tags = [..."hidden"].map((letter) => String.fromCodePoint(0xe0000 + letter.charCodeAt(0))).join("");
    const code = "```sh\n<script>alert(1)</script>\n```";
    const prepared = prepareDetails({
      type: "discussion",
      body: [{ text: `My\u202E bench\u200B is${tags} <b>level</b>.` }, { text: code, code: true }],
      author: "Tamsin\u2066 Reed",
      forum: "Work\u0000shop\u202D",
      tags: ["ben\u200Bches", "\u2067clamps"],
    });
    expect(prepared).toEqual({
      type: "discussion",
      body: [{ text: "My bench is <b>level</b>." }, { text: code, code: true }],
      author: "Tamsin Reed",
      forum: "Workshop",
      tags: ["benches", "clamps"],
    });
  });

  test("caps the opening post, the blocks, the forum, and the tags, marks a cut text, and fits the stored size", () => {
    const prepared = prepareDetails({
      type: "discussion",
      body: Array.from({ length: 1_000 }, (_, i) => (i % 2 === 0 ? { text: `Block ${i}.` } : { text: `line ${i}\n    indented`, code: true })),
      forum: "f".repeat(5_000),
      tags: Array.from({ length: 50 }, (_, i) => `tag-${i}-${"x".repeat(200)}`),
    }) as DiscussionDetails;
    expect(prepared.body?.length).toBeLessThanOrEqual(DETAILS_LIMITS.blocks);
    expect(prepared.truncated).toBe(true);
    expect(prepared.forum?.length).toBeLessThanOrEqual(DETAILS_LIMITS.short);
    expect(prepared.tags?.length).toBeLessThanOrEqual(DETAILS_LIMITS.terms);
    for (const tag of prepared.tags ?? []) expect(tag.length).toBeLessThanOrEqual(DETAILS_LIMITS.term);
    expect(JSON.stringify(prepared).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
    expect(prepareDetails(prepared)).toEqual(prepared);
  });

  test("cuts a 10 MB opening post at a word end within its cap", () => {
    const prepared = prepareDetails({ type: "discussion", body: [{ text: "sawdust ".repeat(1_300_000) }], author: "Tamsin Reed" }) as DiscussionDetails;
    expect(prepared.truncated).toBe(true);
    expect(prepared.body?.[0]?.text.length).toBeLessThanOrEqual(DETAILS_LIMITS.discussionText);
    expect(prepared.body?.[0]?.text.endsWith("sawdust")).toBe(true);
    expect(prepareDetails(prepared)).toEqual(prepared);
  });

  test("fits text that JSON escapes heavily by cutting the opening post from its end, then the tags, the same way every time", () => {
    const quotes = '"\\'.repeat(5_000);
    const raw = { type: "discussion", body: [{ text: quotes, code: true }, { text: quotes }], tags: ["benches"], author: "A" };
    const prepared = prepareDetails(raw) as DiscussionDetails;
    expect(prepared.truncated).toBe(true);
    expect(JSON.stringify(prepared).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
    expect(prepareDetails(raw)).toEqual(prepared);
    expect(prepareDetails(prepared)).toEqual(prepared);
    expect(Object.keys(prepared)).toEqual(["type", "body", "truncated", "author", "tags"]);
  });

  test("searches the author, forum, tags, opening post, and link host; by: matches the author; counts carry their read time", () => {
    const prepared = prepareDetails(raw) as DiscussionDetails;
    expect(detailsText(prepared)).toBe("Tamsin Reed\nWorkshop\nbenches\nclamps\nPost a photo of your bench.\n\nbench.level()\n    .clamp()\nbench.example");
    expect(detailsAuthors(prepared)).toEqual(["tamsin reed"]);
    const unread: DiscussionDetails = { ...prepared };
    delete unread.countsReadAt;
    expect(nextDetails(unread, undefined, 99)).toMatchObject({ countsReadAt: 99 });
    expect(Object.keys(nextDetails(unread, undefined, 99)).at(-1)).toBe("countsReadAt");
    const bare = prepareDetails({ type: "discussion", body: [{ text: "Bench?" }] }) as DiscussionDetails;
    expect(nextDetails(bare, undefined, 99)).toEqual(bare);
  });
});

describe("fitting a discussion to DETAILS_MAX_LENGTH", () => {
  const random = (seed: number) => () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };

  test("prepares a generated discussion near the cap once: a second pass deep-equals and JSON-equals the first", () => {
    const next = random(11);
    const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)] as T;
    const text = (length: number) => Array.from({ length: Math.max(1, Math.round(length / 10)) }, () => pick(['"""""""""', '"""""""""', "\\\\\\\\\\", "plain word", "line\nbreak", "  indent  "])).join(" ");
    let fitted = 0;
    let whole = 0;
    for (let i = 0; i < 400; i++) {
      const count = 1 + Math.floor(next() * 4);
      const total = 9_000 + next() * 2_000;
      const raw = {
        type: "discussion",
        body: Array.from({ length: count }, () => ({ text: text(total / count), ...(next() < 0.3 && { code: true }) })),
        ...(next() < 0.5 && { author: "Tamsin Reed" }),
        ...(next() < 0.5 && { forum: "Workshop" }),
        ...(next() < 0.5 && { tags: ["benches", "clamps", "vises"] }),
        ...(next() < 0.7 && { comments: Math.floor(next() * 400) }),
        ...(next() < 0.5 && { score: Math.floor(next() * 100) - 20 }),
        ...(next() < 0.5 && { linkHost: "bench.example" }),
        ...(next() < 0.5 && { countsReadAt: Date.UTC(2026, 10, 27) }),
      };
      const once = prepareDetails(raw, PAGE);
      if (once === undefined) continue;
      if (once.type === "discussion" && once.truncated === true) fitted++;
      else whole++;
      const twice = prepareDetails(once, PAGE);
      expect(twice, `case ${i}`).toEqual(once);
      expect(JSON.stringify(twice), `case ${i}`).toBe(JSON.stringify(once));
      expect(JSON.stringify(prepareDetails(once)), `case ${i} without the page`).toBe(JSON.stringify(once));
      expect(JSON.stringify(once).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
    }
    expect(fitted).toBeGreaterThan(20);
    expect(whole).toBeGreaterThan(20);
  });
});

describe("a discussion from structured data", () => {
  test("reads the thread's opening post, author, day, section as its forum, keywords as tags, and comment count", () => {
    expect(read(graph(posting()))).toEqual({
      type: "discussion",
      body: [{ text: "Post a photo of your bench." }, { text: "Mine is a door on two trestles." }],
      author: "Tamsin Reed",
      published: Date.parse("2026-03-02T10:00:00Z"),
      forum: "Workshop",
      tags: ["benches", "clamps"],
      comments: 128,
    });
  });

  test("reads the score as votes less downvotes, else a like counter, and the comments from a counter without commentCount", () => {
    expect(read(graph(posting({ upvoteCount: 40, downvoteCount: 3 })))).toMatchObject({ score: 37 });
    const counted = posting({ commentCount: undefined, interactionStatistic: [{ "@type": "InteractionCounter", interactionType: "https://schema.org/LikeAction", userInteractionCount: 9 }, { "@type": "InteractionCounter", interactionType: "https://schema.org/CommentAction", userInteractionCount: 14 }] });
    expect(read(graph(counted))).toMatchObject({ score: 9, comments: 14 });
    expect(read(graph(posting({ commentCount: -5 })))?.comments).toBeUndefined();
    expect(read(graph(posting({ commentCount: 1e17 })))?.comments).toBeUndefined();
  });

  test("keeps the host of a shared link on another site, and nothing of a link on the page's own site", () => {
    expect(read(graph(posting({ sharedContent: { "@type": "WebPage", url: "https://bench.example/plans/door?ref=1" } })))).toMatchObject({ linkHost: "bench.example" });
    expect(read(graph(posting({ sharedContent: "https://bench.example/plans" })))).toMatchObject({ linkHost: "bench.example" });
    expect(read(graph(posting({ sharedContent: "https://forum.example/d/1-other" })))?.linkHost).toBeUndefined();
    expect(read(graph(posting({ sharedContent: "javascript:alert(1)" })))?.linkHost).toBeUndefined();
  });

  test("counts only a thread the page declares: its own address without a fragment, the page's main entity, or one naming the page as its own", () => {
    const bare = posting({ url: undefined });
    expect(read(graph(bare))).toBeUndefined();
    expect(read([{ "@type": "WebPage", mainEntity: bare }])).toMatchObject({ type: "discussion" });
    expect(read(graph(posting({ url: undefined, mainEntityOfPage: PAGE })))).toMatchObject({ type: "discussion" });
    expect(read(graph(posting({ url: `${PAGE}#post-1` })))).toBeUndefined();
    expect(read(graph(posting({ url: undefined, "@id": `${PAGE}#thread`, mainEntityOfPage: { "@id": PAGE } })))).toMatchObject({ type: "discussion" });
    expect(read(graph(posting({ url: undefined, "@id": "_:b0" })))).toBeUndefined();
  });

  test("gives nothing for a posting from another thread, or one whose own address is another page's even when it claims this one", () => {
    expect(read(graph(posting({ url: "https://forum.example/d/77-a-different-thread" })))).toBeUndefined();
    expect(read(graph(posting({ url: "https://forum.example/d/77-a-different-thread", mainEntityOfPage: PAGE })))).toBeUndefined();
    expect(read([{ "@type": "WebPage", mainEntity: posting({ url: "https://other.example/t/1" }) }])).toBeUndefined();
  });

  test("ties a thread by its headline equal to the document's title without a site's name, a section, or a tag, or to a main heading, never by containment", () => {
    for (const title of [TITLE, `${TITLE} - Workshop Forum`, `Workshop - ${TITLE} - Workshop Forum`, `Workshop Forum | ${TITLE}`]) {
      expect(read(graph(posting()), page(PAGE, [title])), title).toMatchObject({ type: "discussion" });
    }
    expect(read(graph(posting()), { address: PAGE, title: "Workshop Forum", titles: ["Workshop Forum", TITLE] })).toMatchObject({ type: "discussion" });
    expect(read(graph(posting()), page(PAGE, [`${TITLE} and why it wobbles - Workshop Forum`]))).toBeUndefined();
    expect(read(graph(posting({ headline: "Bench" })), page(PAGE, ["Bench clamps compared"]))).toBeUndefined();
    expect(read(graph(posting({ headline: undefined, name: TITLE })))).toMatchObject({ type: "discussion" });
    expect(read(graph(posting({ headline: undefined })))).toBeUndefined();
    expect(read(graph(posting()), { address: PAGE })).toBeUndefined();
  });

  test("takes the main entity of several declared threads, and none of several without one", () => {
    const other = posting({ headline: "Another thread", url: undefined, mainEntityOfPage: PAGE });
    expect(read(graph(posting(), other))).toBeUndefined();
    expect(read([{ "@type": "WebPage", mainEntity: posting() }, other])).toMatchObject({ type: "discussion", author: "Tamsin Reed" });
    expect(read([{ "@type": "WebPage", mainEntity: [posting(), other] }])).toBeUndefined();
  });

  test("reads the opening post among 10,000 replies within its limits, and gives a 10 MB opening post cut to its cap", () => {
    const replies = Array.from({ length: 10_000 }, (_, i) => reply(i + 2));
    const found = read(graph(posting({ comment: replies.slice(0, 20) }), ...replies));
    expect(found).toMatchObject({ type: "discussion", author: "Tamsin Reed", comments: 128 });
    const long = read(graph(posting({ text: `${"sawdust ".repeat(1_300_000)}` })));
    expect(long?.truncated).toBe(true);
    expect(long?.body?.[0]?.text.length).toBeLessThanOrEqual(DETAILS_LIMITS.discussionText);
    expect(JSON.stringify(long).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
  });

  test("strips markup, direction, and invisible characters from the data", () => {
    const found = read(graph(posting({ text: "<p>Level\u202E <b>it</b>\u200B first.</p><pre><code>bench.level()\n    .clamp()</code></pre>", author: { "@type": "Person", name: "Tam\u2066sin" } })));
    expect(found?.body).toEqual([{ text: "Level it first." }, { text: "bench.level()\n    .clamp()", code: true }]);
    expect(found?.author).toBe("Tamsin");
  });

  test("gives nothing on a later page of the thread, which doesn't show the opening post", () => {
    for (const address of [`${PAGE}?page=2`, `${PAGE}?start=20`, `${PAGE}?offset=40`, `${PAGE}?page=2#post-41`]) {
      expect(read(graph(posting({ url: PAGE })), page(address)), address).toBeUndefined();
      expect(read([{ "@type": "WebPage", mainEntity: posting({ url: undefined }) }], page(address)), address).toBeUndefined();
    }
    expect(read(graph(posting({ url: `${PAGE}?page=1` })), page(`${PAGE}?page=1`))).toMatchObject({ type: "discussion" });
    expect(read(graph(posting()), page(`${PAGE}/2`))).toBeUndefined();
    expect(laterPage(`${PAGE}?page=1`)).toBe(false);
    expect(laterPage(`${PAGE}?start=0`)).toBe(false);
    expect(laterPage(`${PAGE}?page=`)).toBe(false);
    expect(laterPage(`${PAGE}?page=3`)).toBe(true);
    expect(laterPage("not an address")).toBe(false);
  });

  test("gives nothing for a posting a transaction names or a person's profile", () => {
    expect(read([{ "@type": "Order", orderedItem: posting() }])).toBeUndefined();
    expect(read(graph({ ...posting(), "@type": ["DiscussionForumPosting", "Person"] }))).toBeUndefined();
  });

  test("leaves the page's other reads as they are, and outranks only nothing, an article, or a post", () => {
    const reads = schemaReads(graph(posting({ author: { "@type": "Person", name: "Tamsin Reed", alternateName: "tamsin" } })), page());
    expect(reads?.read?.details.type).toBe("post");
    expect(reads?.discussion?.details.type).toBe("discussion");
    const recipe = { "@type": "Recipe", name: TITLE, recipeIngredient: ["tea"] };
    const withRecipe = schemaReads(graph(posting(), recipe), page());
    expect(withRecipe?.read?.details.type).toBe("recipe");
    expect(outranksAs(withRecipe?.read?.details)).toBe(false);
    expect(outranksAs(reads?.read?.details)).toBe(true);
    expect(schemaReads(graph({ "@type": "Article", headline: TITLE }), page())?.discussion).toBeUndefined();
  });

  test("says whether the page declares the thread or the thread names only itself by its address", () => {
    expect(declared(graph(posting()))).toBe(false);
    expect(declared(graph({ "@type": "DiscussionForumPosting", "@id": PAGE, headline: TITLE, author: { "@type": "Person", name: "Tamsin Reed" } }))).toBe(false);
    expect(declared([{ "@context": "https://schema.org", "@type": "WebPage", url: PAGE, mainEntity: posting() }])).toBe(true);
    expect(declared(graph(posting({ url: undefined, mainEntityOfPage: PAGE })))).toBe(true);
    expect(declared(graph(posting({ mainEntityOfPage: { "@type": "WebPage", "@id": PAGE } })))).toBe(true);
  });
});

describe("a discussion's page text", () => {
  const details = prepareDetails({ type: "discussion", body: [{ text: "Post a photo of your bench." }, { text: "bench.level()\n    .clamp()\n\tdone()", code: true }], author: "Tamsin Reed" }) as DiscussionDetails;
  const OPENING = "Post a photo of your bench.\n\nbench.level()\n    .clamp()\n\tdone()";

  test("is the opening post alone only when the reader found none", () => {
    expect(detailsPageText(details, "", false)).toBe(OPENING);
    expect(detailsPageText(prepareDetails({ type: "discussion", author: "Tamsin Reed" }) as DiscussionDetails, "", false)).toBe("");
  });

  test("puts the opening post before the reader's text only when the reader's text lacks it, and keeps the reader's text whole", () => {
    expect(detailsPageText(details, "Reply one.\nReply two.", false)).toBe(`${OPENING}\n\nReply one.\nReply two.`);
    const held = `Workshop\n${OPENING}\nReply one.`;
    expect(detailsPageText(details, held, true)).toBe(held);
    const spaced = "Post a  photo of\nyour bench.\u00A0bench.level() .clamp() done()\nReply one.";
    expect(detailsPageText(details, spaced, true)).toBe(preparePageText(spaced, true));
  });
});

describe("a link item's page text", () => {
  const TARGET = "https://drift.example/2026/floats?from=lobsters";

  test("holds the target address on a line after the title", () => {
    expect(withLinkLine("31\nWhere glass floats drift\nscience\nvia saltmarsh", "Where glass floats drift", TARGET)).toBe(`31\nWhere glass floats drift\n${TARGET}\nscience\nvia saltmarsh`);
  });

  test("puts the title and the address in front when no line is the title, and adds nothing when the text holds the address", () => {
    expect(withLinkLine("science\nvia saltmarsh", "Where glass floats drift", TARGET)).toBe(`Where glass floats drift\n${TARGET}\nscience\nvia saltmarsh`);
    expect(withLinkLine("", "Where glass floats drift", TARGET)).toBe(`Where glass floats drift\n${TARGET}`);
    const held = `Where glass floats drift\nRead it at ${TARGET} today`;
    expect(withLinkLine(held, "Where glass floats drift", TARGET)).toBe(held);
  });

  test("keeps the code lines' indentation and never takes an address with spaces", () => {
    expect(withLinkLine("Floats\ndef drift():\n    return 1", "Floats", TARGET)).toBe(`Floats\n${TARGET}\ndef drift():\n    return 1`);
    expect(withLinkLine("Floats", "Floats", "https://drift.example/a b")).toBe("Floats");
  });
});
