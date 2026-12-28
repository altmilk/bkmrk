// Checks the detector against every site's fixtures and their
// `expected.json`. Both sides go through `prepareDetails` first, so they
// compare as the background stores them.
import type { PostDetails } from "@bkmrk/core";
import type { PostSite } from "@bkmrk/core/posts";
import { TestClock } from "@bkmrk/core/test-helpers";
import { afterAll, afterEach, describe, expect, test } from "vitest";
import { detectPosts } from "./detect.ts";
import { rootOf } from "./dom.ts";
import { HINTS, hintsFor } from "./hints.ts";
import bookmarks from "../../e2e/pages/posts/x/bookmarks.html?raw";
import { POST_NODES, postBudget, POSTS_BUDGET_MS, QUICK_POST_ELEMENTS, readNamedPost, readPosts } from "./index.ts";
import { load, stored, unload } from "./testing.ts";
import { PostBudget, type PostCandidate } from "./types.ts";

interface ExpectedPost {
  handle: string;
  name?: string;
  permalink: string;
  published?: number;
  text?: string;
  truncated?: true;
  /** The fixtures list a quoted post's author by handle alone. */
  quoted?: { handle?: string; text?: string; permalink?: string };
  replyTo?: NonNullable<PostCandidate["replyTo"]>;
  counts?: NonNullable<PostCandidate["counts"]>;
  media?: NonNullable<PostCandidate["media"]>;
  lang?: string;
}

interface Fixture {
  address: string;
  named?: string;
  posts: ExpectedPost[];
}

const PAGES = import.meta.glob<string>("../../e2e/pages/posts/*/*.html", { query: "?raw", import: "default", eager: true });
const EXPECTED = import.meta.glob<Record<string, Fixture>>("../../e2e/pages/posts/*/expected.json", { import: "default", eager: true });

const FIELDS = ["handle", "name", "text", "published", "permalink", "quoted", "replyTo", "counts", "media"] as const;
type Field = (typeof FIELDS)[number];

/** The fields the detector gets right on a site only with the site's hints, and why. Without hints every other field must match. */
const HINTED: Partial<Record<string, readonly Field[]>> = {
  // LinkedIn's signed-in feed links to no post, its public pages link to a post under another address, and its times are relative. The hint reads the address from a post's urn and the time from its id.
  linkedin: ["permalink", "published", "quoted"],
  // A Mastodon page shows a local account's handle without its domain; only the hint knows it belongs to the page's host.
  mastodon: ["handle", "quoted", "replyTo"],
  // Reddit's permalinks carry a title slug and a trailing slash; without the hint the detector keeps another form of the same address.
  reddit: ["permalink"],
  // X's newer client shows a date without a year or a time of day; only the hint reads the time a post's id encodes.
  x: ["published"],
};

const siteOf = (directory: string): PostSite => (directory === "generic" ? "other" : (directory as PostSite));

function candidateOf(site: PostSite, post: ExpectedPost): PostCandidate {
  const { handle, name, quoted, ...rest } = post;
  const candidate: PostCandidate = { site, author: { handle, ...(name !== undefined && { name }) }, ...rest };
  if (quoted !== undefined) {
    const { handle: by, ...said } = quoted;
    candidate.quoted = { ...(by !== undefined && { author: { handle: by } }), ...said };
  }
  return candidate;
}

function withoutQuotedName(post: PostCandidate): PostCandidate {
  const author = post.quoted?.author;
  if (post.quoted === undefined || author?.name === undefined) return post;
  const { name, ...handle } = author;
  void name;
  return { ...post, quoted: { ...post.quoted, author: handle } };
}

function view(details: PostDetails | undefined, lang: boolean): Record<string, unknown> | undefined {
  if (details === undefined) return undefined;
  const { type, site, lang: language, ...rest } = details;
  void type;
  void site;
  return lang ? { ...rest, lang: language } : rest;
}

/**
 * Takes a time read from a date shown in the viewer's zone as the expected
 * time: the fixtures show those dates in UTC, and the browser that runs the
 * tests can be in any zone.
 */
function zoned(found: PostDetails | undefined, want: PostDetails | undefined): PostDetails | undefined {
  if (found?.published === undefined || want?.published === undefined) return found;
  const shift = new Date(want.published).getTimezoneOffset() * 60_000;
  return found.published === want.published + shift ? { ...found, published: want.published } : found;
}

function fieldOf(details: PostDetails | undefined, field: Field): unknown {
  if (details === undefined) return undefined;
  if (field === "handle") return details.author.handle;
  if (field === "name") return details.author.name;
  return details[field];
}

const sites = Object.entries(EXPECTED)
  .map(([path, fixtures]) => [/\/posts\/([^/]+)\/expected\.json$/.exec(path)?.[1] as string, fixtures] as const)
  .sort(([a], [b]) => a.localeCompare(b));

function page(directory: string, name: string): string {
  const html = PAGES[`../../e2e/pages/posts/${directory}/${name}.html`];
  if (html === undefined) throw new Error(`no fixture ${directory}/${name}`);
  return html;
}

const short = (value: unknown) => {
  const text = JSON.stringify(value) ?? "undefined";
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
};

afterEach(unload);

test("no fixture loads a script from another server", () => {
  const external = Object.entries(PAGES).filter(([, html]) => /<script\b[^>]*\bsrc\s*=\s*["']?(?:https?:)?\/\//i.test(html));
  expect(external.map(([path]) => path)).toEqual([]);
});

describe("with hints", () => {
  for (const [directory, fixtures] of sites) {
    const site = siteOf(directory);
    describe(directory, () => {
      for (const [name, fixture] of Object.entries(fixtures)) {
        test(name, async () => {
          const document = await load(page(directory, name));
          const found = readPosts(document, fixture.address)?.posts ?? [];
          const problems: string[] = [];
          for (const post of found) {
            const details = stored(post, fixture.address);
            if (details === undefined) problems.push(`${post.permalink}: the background drops it`);
          }
          const expected = fixture.posts.map((post) => stored(candidateOf(site, post), fixture.address));
          const length = Math.max(found.length, expected.length);
          for (let i = 0; i < length; i++) {
            const want = view(expected[i], fixture.posts[i]?.lang !== undefined);
            const got = view(zoned(found[i] === undefined ? undefined : stored(withoutQuotedName(found[i] as PostCandidate), fixture.address), expected[i]), fixture.posts[i]?.lang !== undefined);
            if (want === undefined || got === undefined) {
              problems.push(`#${i}: expected ${short(want?.["permalink"])}, found ${short(got?.["permalink"])} ${short((got?.["author"] as { handle?: string } | undefined)?.handle)}`);
              continue;
            }
            for (const key of new Set([...Object.keys(want), ...Object.keys(got)])) {
              if (JSON.stringify(want[key]) !== JSON.stringify(got[key])) problems.push(`#${i} ${key}: expected ${short(want[key])}, found ${short(got[key])}`);
            }
          }
          for (const [i, post] of found.entries()) {
            const clean = expected[i] !== undefined && JSON.stringify(expected[i]) === JSON.stringify({ type: "post", ...candidateOf(site, fixture.posts[i] as ExpectedPost) });
            if (clean && JSON.stringify(stored(post, fixture.address)) !== JSON.stringify({ type: "post", ...post })) problems.push(`#${i}: the background changes it`);
          }
          const named = readNamedPost(document, fixture.address);
          if (fixture.named !== undefined) {
            if (typeof named !== "object" || !("post" in named)) problems.push(`named: expected ${fixture.named}, found ${short(named)}`);
            else {
              const want = fixture.posts.find((post) => post.permalink === fixture.named);
              const lang = want?.lang !== undefined;
              const wanted = want === undefined ? undefined : stored(candidateOf(site, want), fixture.address);
              const got = view(zoned(stored(withoutQuotedName(named.post), fixture.address), wanted), lang);
              const expectedView = view(wanted, lang);
              if (JSON.stringify(got) !== JSON.stringify(expectedView)) problems.push(`named: expected ${short(expectedView)}, found ${short(got)}`);
            }
          } else {
            const url = new URL(fixture.address);
            const onItem = site !== "other" && HINTS[site]?.item(url) !== undefined;
            const want = onItem ? { missed: site } : "none";
            if (JSON.stringify(named) !== JSON.stringify(want)) problems.push(`named: expected ${short(want)}, found ${short(named)}`);
          }
          expect(problems).toEqual([]);
        });
      }
    });
  }
});

test("leaves out posts the page's styles hide and the text of editable fields in a post", async () => {
  const address = "https://x.com/i/bookmarks";
  const document = await load(PAGES["../../e2e/pages/posts/x/bookmarks.html"] as string);
  const before = readPosts(document, address)?.posts ?? [];
  expect(before).toHaveLength(12);
  const style = document.createElement("style");
  style.textContent = ".gone { display: none } .unseen { visibility: hidden } .shut { height: 0; overflow: hidden }";
  document.head.append(style);
  const cell = document.querySelector('[data-testid="cellInnerDiv"]') as Element;
  const hidden = ["gone", "unseen", "shut"].map((kind, i) => {
    const copy = cell.cloneNode(true) as Element;
    const id = `19853691231896869${90 + i}`;
    for (const link of copy.querySelectorAll('a[href*="/status/"]')) link.setAttribute("href", `/user0/status/${id}`);
    const text = copy.querySelector('[data-testid="tweetText"]') as Element;
    text.textContent = `Hidden ${kind} words`;
    if (kind === "shut") {
      const wrapper = document.createElement("div");
      wrapper.className = kind;
      wrapper.append(copy);
      cell.parentElement?.append(wrapper);
    } else {
      copy.classList.add(kind);
      cell.parentElement?.append(copy);
    }
    return `https://x.com/user0/status/${id}`;
  });
  for (const [i, value] of ["plaintext-only", "TRUE", ""].entries()) {
    const draft = document.createElement("div");
    draft.setAttribute("contenteditable", value);
    draft.textContent = `Unsent draft ${i}`;
    document.querySelectorAll('[data-testid="tweetText"]')[i]?.after(draft);
  }
  const after = readPosts(document, address)?.posts ?? [];
  expect(after.map((post) => post.permalink)).toEqual(before.map((post) => post.permalink));
  expect(after.map((post) => post.permalink)).not.toEqual(expect.arrayContaining([hidden[0]]));
  expect(JSON.stringify(after)).not.toMatch(/Unsent draft|Hidden/);
});

test.each([
  ["bluesky", "feed", "https://bsky.app/", "Reposted by", "Bob", "frank.example.com"],
  ["mastodon", "v4-home", "https://masto.example/home", "boosted", "Bob", "erin@other.example"],
  ["mastodon", "v5-home", "https://mastodon.social/home", "boosted", "Bob", "erin@other.example"],
  ["threads", "feed", "https://www.threads.com/", "reposted", "orbit_dad", "tidepool.lab"],
  ["linkedin", "feed", "https://www.linkedin.com/feed/", "reposted this", "Grace Hopper", "alan-turing"],
])("on %s's %s page, a repost's author is the post's author, and the account that reposted it isn't stored", async (site, page, address, line, reposter, author) => {
  const document = await load(PAGES[`../../e2e/pages/posts/${site}/${page}.html`] as string);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let marker: Node | null = null;
  while (marker === null && walker.nextNode() !== null) {
    const words = walker.currentNode.textContent?.trim() ?? "";
    if (words.startsWith(line) || words.endsWith(line)) marker = walker.currentNode;
  }
  expect(marker).not.toBeNull();
  const url = new URL(address);
  const found = detectPosts(rootOf(document) as Element, { address, hints: hintsFor(document, url, true).hints, budget: new PostBudget(POST_NODES, POSTS_BUDGET_MS) });
  const reposted = found.find((post) => post.container.contains(marker)) ?? found.find((post) => (marker as Node).compareDocumentPosition(post.container) & Node.DOCUMENT_POSITION_FOLLOWING);
  expect(reposted?.author.handle).toBe(author);
  expect(reposted?.author.name).not.toBe(reposter);
  const { listed, container, ...candidate } = reposted as NonNullable<typeof reposted>;
  void listed;
  void container;
  expect(JSON.stringify(stored({ ...candidate, site: siteOf(site), permalink: candidate.permalink ?? address }, address))).not.toContain(reposter);
});

const accuracy = new Map<string, Map<Column, [number, number]>>();
type Column = Field | "found" | "extra";
const COLUMNS = ["found", "extra", ...FIELDS] as const;

afterAll(() => {
  if (accuracy.size === 0) return;
  const rows = [["site", ...COLUMNS], ...[...accuracy].map(([site, fields]) => [site, ...COLUMNS.map((column) => {
    const [right, total] = fields.get(column) as [number, number];
    return column === "extra" ? String(right) : total === 0 ? "-" : `${right}/${total}`;
  })])];
  const widths = rows[0]?.map((_, i) => Math.max(...rows.map((row) => (row[i] as string).length))) ?? [];
  // Vitest's browser mode forwards `console.log` and not `console.table`.
  console.log(["Without hints, posts found and fields right, and posts found that the page doesn't show:", ...rows.map((row) => row.map((cell, i) => cell.padEnd(widths[i] as number)).join("  "))].join("\n"));
});

/**
 * Every post each fixture shows is found by its author and text, and every
 * field matches but those `HINTED` names, each of which must miss on at least
 * one post so the list stays exact.
 */
describe("without hints", () => {
  for (const [directory, fixtures] of sites) {
    const site = siteOf(directory);
    test(directory, async () => {
      const tally = new Map<Column, [number, number]>(COLUMNS.map((column) => [column, [0, 0]]));
      accuracy.set(directory, tally);
      const count = (column: Column, right: boolean) => {
        const entry = tally.get(column) as [number, number];
        entry[1]++;
        if (right) entry[0]++;
      };
      const problems: string[] = [];
      const local = (handle: string | undefined) => handle?.toLowerCase().split("@")[0];
      for (const [name, fixture] of Object.entries(fixtures)) {
        const document = await load(page(directory, name));
        const found = detectPosts(rootOf(document) as Element, { address: fixture.address, budget: new PostBudget(POST_NODES, POSTS_BUDGET_MS) });
        unload();
        const wanted = fixture.posts.map((post) => ({ post, want: stored(candidateOf(site, post), fixture.address) }));
        const shown = found.map(({ listed, container, ...post }) => {
          void listed;
          void container;
          const like = wanted.find(({ want }) => local(want?.author.handle) === local(post.author.handle))?.post.permalink ?? fixture.address;
          return { post, details: stored(withoutQuotedName({ ...post, site, permalink: post.permalink ?? like }), fixture.address) };
        });
        const matched = new Set<number>();
        for (const { post, want } of wanted) {
          const index = shown.findIndex(({ details }, i) => !matched.has(i) && details?.text === want?.text && local(details?.author.handle) === local(want?.author.handle));
          count("found", index >= 0);
          if (index < 0) {
            problems.push(`${name}: no post by ${post.handle} with ${short(want?.text)}`);
            continue;
          }
          matched.add(index);
          const { post: raw, details } = shown[index] as (typeof shown)[number];
          const match = zoned(details, want);
          for (const field of FIELDS) {
            const right = field === "permalink" ? raw.permalink !== undefined && match?.permalink === want?.permalink : JSON.stringify(fieldOf(match, field)) === JSON.stringify(fieldOf(want, field));
            count(field, right);
            if (!right && HINTED[directory]?.includes(field) !== true) problems.push(`${name} ${post.permalink} ${field}: expected ${short(fieldOf(want, field))}, found ${short(field === "permalink" ? raw.permalink : fieldOf(match, field))}`);
          }
        }
        for (const [i, { post }] of shown.entries()) {
          if (matched.has(i) || post.permalink === undefined || stored({ ...post, site, permalink: post.permalink }, fixture.address) === undefined) continue;
          (tally.get("extra") as [number, number])[0]++;
          problems.push(`${name}: a post the page doesn't show, by ${post.author.handle}: ${short(post.text)}`);
        }
      }
      for (const field of HINTED[directory] ?? []) {
        const [right, total] = tally.get(field) as [number, number];
        if (right === total) problems.push(`${field} needs no hint on ${directory}`);
      }
      expect(problems).toEqual([]);
    });
  }
});

test("a small page gives every post when the computer stalls past the deadline during the read, and a large page the posts read before it", async () => {
  const address = "https://x.com/i/bookmarks";
  const document = await load(bookmarks);
  const read = () => {
    const clock = new TestClock({ expiresAfter: 1_000, expiredAt: POSTS_BUDGET_MS + 1, step: 0.001 });
    return readPosts(document, address, { budget: postBudget(document, clock.now) })?.posts.length ?? 0;
  };
  const whole = readPosts(document, address, { budget: new PostBudget(POST_NODES, POSTS_BUDGET_MS, undefined, new TestClock().now) })?.posts.length ?? 0;
  expect(whole).toBeGreaterThan(1);
  expect(read()).toBe(whole);
  document.head.append(...Array.from({ length: QUICK_POST_ELEMENTS }, () => document.createElement("meta")));
  expect(read()).toBeLessThan(whole);
});

test("a page whose image takes the name of the document's getElementsByTagName gives its posts", async () => {
  const document = await load(bookmarks);
  document.body.append(Object.assign(document.createElement("img"), { name: "getElementsByTagName" }));
  expect(typeof document.getElementsByTagName).not.toBe("function");
  expect(readPosts(document, "https://x.com/i/bookmarks")?.posts.length).toBeGreaterThan(1);
});
