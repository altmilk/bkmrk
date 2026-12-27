import { expect, test } from "vitest";
import { authorKey, DETAILS_LIMITS, DETAILS_MAX_LENGTH, detailsAuthors, detailsText, nextDetails, prepareDetails, type PostDetails } from "./details.ts";
import { readBkmrkJson } from "./export-json.ts";
import { hostPostSite, onPostSite } from "./posts.ts";
import { schemaDetails } from "./schema-details.ts";

const PAGE = "https://x.com/wren/status/20";
const post = (fields: Record<string, unknown> = {}) => ({
  type: "post",
  site: "x",
  author: { name: "wren", handle: "@wren" },
  text: "just setting up my twttr",
  published: Date.UTC(2006, 2, 21),
  permalink: "https://x.com/wren/status/20",
  ...fields,
});

test("a post keeps its known fields, a handle without @, and its permalink normalized", () => {
  const details = prepareDetails(post({ counts: { likes: 12, replies: 3, bogus: 1 }, media: { images: 2, alt: ["A cat", "", "A dog"] }, lang: "en", extra: "dropped" }), PAGE);
  expect(details).toEqual({
    type: "post",
    site: "x",
    author: { name: "wren", handle: "wren" },
    text: "just setting up my twttr",
    published: Date.UTC(2006, 2, 21),
    permalink: "https://x.com/wren/status/20",
    counts: { likes: 12, replies: 3 },
    media: { images: 2, alt: ["A cat", "A dog"] },
    lang: "en",
  });
  expect(prepareDetails(details, PAGE)).toEqual(details);
});

test("a post needs a handle, a permalink on the page's site, and a time or text", () => {
  expect(prepareDetails(post({ author: { name: "wren" } }), PAGE)).toBeUndefined();
  expect(prepareDetails(post({ author: { handle: "ja ck" } }), PAGE)).toBeUndefined();
  expect(prepareDetails(post({ permalink: "javascript:alert(1)" }), PAGE)).toBeUndefined();
  expect(prepareDetails(post({ permalink: "https://evil.example/wren/status/20" }), PAGE)).toBeUndefined();
  expect(prepareDetails(post({ permalink: "https://x.com.evil.example/wren/status/20" }), PAGE)).toBeUndefined();
  expect(prepareDetails(post({ text: undefined, published: undefined }), PAGE)).toBeUndefined();
  expect(prepareDetails(post({ site: "myspace" }), PAGE)).toBeUndefined();
  expect(prepareDetails(post({ permalink: "https://twitter.com/wren/status/20" }), PAGE)).toMatchObject({ permalink: "https://twitter.com/wren/status/20" });
  expect(onPostSite("https://mastodon.social/@a/1", "https://mastodon.social/home")).toBe(true);
  expect(onPostSite("https://fosstodon.org/@a/1", "https://mastodon.social/home")).toBe(false);
  expect(onPostSite("https://old.reddit.com/r/a/comments/1/", "https://www.reddit.com/")).toBe(true);
  expect(hostPostSite("X.COM.")).toBe("x");
  expect(prepareDetails(post({ quoted: { author: { handle: "a" }, text: "q", permalink: "https://evil.example/" }, replyTo: { permalink: "https://evil.example/" } }), PAGE)).toMatchObject({ quoted: { author: { handle: "a" }, text: "q" } });
});

test("post text keeps its line breaks and loses control, direction, and invisible characters", () => {
  const details = prepareDetails(post({ text: "line one\r\n\r\n\r\n\r\n  line‮ two\u0007​  \n<script>alert(1)</script>" }), PAGE) as PostDetails;
  expect(details.text).toBe("line one\n\nline two\n<script>alert(1)</script>");
  expect(prepareDetails(post({ author: { name: "‮wren\u0000", handle: "wren" } }), PAGE)).toMatchObject({ author: { name: "wren", handle: "wren" } });
});

test("a long post is cut at a word end with truncated set, and fits the cap however it escapes", () => {
  const long = prepareDetails(post({ text: "word ".repeat(20_000) }), PAGE) as PostDetails;
  expect(long.truncated).toBe(true);
  expect((long.text as string).length).toBeLessThanOrEqual(DETAILS_LIMITS.postText);
  expect(long.text?.endsWith("word")).toBe(true);
  expect(prepareDetails(long, PAGE)).toEqual(long);
  const escaped = prepareDetails(post({ text: '"\\ '.repeat(40_000), quoted: { text: "q".repeat(5_000) } }), PAGE) as PostDetails;
  expect(JSON.stringify(escaped).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
  expect(escaped.truncated).toBe(true);
  expect(prepareDetails(escaped, PAGE)).toEqual(escaped);
});

test("a post's counts get the read time, and authors and text reach the index", () => {
  const details = prepareDetails(post({ counts: { likes: 1 }, quoted: { author: { name: "Ola", handle: "ola" }, text: "quoted words" } }), PAGE) as PostDetails;
  expect(nextDetails(details, undefined, 5)).toMatchObject({ counts: { likes: 1, readAt: 5 } });
  expect(detailsText(details)).toBe("wren\nwren\njust setting up my twttr\nOla\nola\nquoted words");
  expect(detailsAuthors(prepareDetails(post({ site: "mastodon", author: { name: "Ève", handle: "eve@fosstodon.org" }, permalink: "https://mastodon.social/@eve@fosstodon.org/1" }), "https://mastodon.social/") as PostDetails)).toEqual([
    "eve@fosstodon.org",
    "eve",
  ]);
  expect(detailsAuthors({ type: "article", authors: ["Jane Doe"] })).toEqual(["jane doe"]);
  expect(authorKey(" @Wrén ")).toBe("wren");
});

test("a SocialMediaPosting reads as a post of the page's site, its author's alternate name as the handle", () => {
  const data = {
    "@context": "https://schema.org",
    "@type": "DiscussionForumPosting",
    url: "https://forum.example/t/1",
    author: { "@type": "Person", name: "Ann", alternateName: "@ann" },
    articleBody: "<p>First</p><p>Second &amp; last</p>",
    datePublished: "2025-01-02T03:04:05Z",
    interactionStatistic: [{ "@type": "InteractionCounter", interactionType: "https://schema.org/LikeAction", userInteractionCount: 7 }],
  };
  expect(schemaDetails([data], { address: "https://forum.example/t/1" })).toEqual({
    type: "post",
    site: "other",
    author: { name: "Ann", handle: "ann" },
    text: "First\nSecond & last",
    published: Date.UTC(2025, 0, 2, 3, 4, 5),
    permalink: "https://forum.example/t/1",
    counts: { likes: 7 },
  });
  expect(schemaDetails([{ ...data, url: "https://elsewhere.example/t/1" }], { address: "https://forum.example/t/1" })).toBeUndefined();
});

test("an imported post keeps its details only when its permalink is on the bookmark's site", () => {
  const file = (address: string) =>
    JSON.stringify({ format: "bkmrk", version: 2, collections: [], bookmarks: [{ address, title: "wren", details: post() }] });
  expect(readBkmrkJson(file("https://x.com/i/bookmarks")).items[0]?.details).toMatchObject({ type: "post", permalink: "https://x.com/wren/status/20" });
  expect(readBkmrkJson(file("https://evil.example/")).items[0]?.details).toBeUndefined();
});
