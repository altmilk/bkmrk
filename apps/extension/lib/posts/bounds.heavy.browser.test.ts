// Reads of pages built to be slow, bounded by counts of clock reads and text
// characters, never elapsed time. The pages take about 500 MB in the browser,
// so they run in a browser page of their own (`*.heavy.browser.test.ts`).
import { DETAILS_LIMITS } from "@bkmrk/core";
import { TestClock } from "@bkmrk/core/test-helpers";
import { afterEach, beforeAll, expect, test } from "vitest";
import { HOVER_LIMIT_FACTOR, HOVER_MS, patternOf, pointedChoice, shownPosts } from "../post-patterns.ts";
import { POST_NODES, POSTS_BUDGET_MS, readPosts } from "./index.ts";
import { load, unload } from "./testing.ts";
import { POST_TEXT_READ } from "./text.ts";
import { LIMIT_FACTOR, PostBudget, PROGRESS_NODES } from "./types.ts";

afterEach(unload);

const address = "https://chatter.example/home";

let characters = 0;

function countText(realm: typeof globalThis): void {
  const count = (prototype: object, name: string) => {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, name) as PropertyDescriptor;
    const get = descriptor.get as (this: Node) => string | null;
    Object.defineProperty(prototype, name, {
      ...descriptor,
      get(this: Node) {
        const value = get.call(this);
        characters += value?.length ?? 0;
        return value;
      },
    });
  };
  count(realm.CharacterData.prototype, "data");
  count(realm.Node.prototype, "textContent");
  count(realm.Node.prototype, "nodeValue");
  const substring = realm.CharacterData.prototype.substringData;
  realm.CharacterData.prototype.substringData = function (this: CharacterData, offset: number, count: number) {
    const value = substring.call(this, offset, count);
    characters += value.length;
    return value;
  };
}

// The readers bind this realm's getters on first use, so this runs before any read.
beforeAll(() => countText(globalThis));

async function textPage(count: number, size: number): Promise<Document> {
  const document = await load("<!doctype html><html><body><main></main></body></html>");
  countText(document.defaultView as unknown as typeof globalThis);
  const text = "word ".repeat(size / 5);
  const main = document.querySelector("main") as Element;
  for (let i = 0; i < count; i++) {
    const block = document.createElement("div");
    block.append(document.createTextNode(text));
    main.append(block);
  }
  return document;
}

const budget = (clock: TestClock, nodes = POST_NODES) => new PostBudget(nodes, POSTS_BUDGET_MS, undefined, clock.now);

test("a page of long texts and no posts costs a read a bounded number of characters per node, however long its texts", async () => {
  const document = await textPage(200, 100_000);
  // Shows that the count sees reads.
  characters = 0;
  expect(readPosts(await load("<p><a href='/notes/n1x9'><time datetime='2026-11-27T09:15:00Z'>Nov 27</time></a></p>"), address, { budget: budget(new TestClock()) })).toBeDefined();
  expect(characters).toBeGreaterThan(0);
  characters = 0;
  expect(readPosts(document, address, { budget: budget(new TestClock()) })?.posts).toEqual([]);
  // Reading each of the 200 texts whole would take 20,000,000.
  expect(characters).toBeLessThan(200 * 4_096);
});

test("a read stops at its limit in clock steps, whatever its progress, while a stall within it still gives the read its grace", async () => {
  const document = await textPage(3_000, 1_000);
  // The clock moves 1 ms per check, so the read stops at the limit even without progress.
  const stepping = new TestClock({ step: 1 });
  expect(readPosts(document, address, { budget: budget(stepping) })?.posts).toEqual([]);
  // A few more reads start the read's stages.
  expect(stepping.reads).toBeLessThanOrEqual(LIMIT_FACTOR * POSTS_BUDGET_MS + 8);
  // A thread stalled past the deadline but within the limit still reads the page's 3,000 blocks.
  const stalled = new TestClock({ expiresAfter: 1, expiredAt: POSTS_BUDGET_MS + 1 });
  readPosts(document, address, { budget: budget(stalled) });
  expect(stalled.reads).toBeGreaterThan(3_000);
});

test("a taught pattern's read and the detector's after it share one grace, not one each", async () => {
  const blocks = Array.from({ length: 8_000 }, (_, i) => `<section data-kind="row"><p>Row ${i}</p><p>More words</p><span>${i}</span></section>`).join("");
  const document = await load(`<!doctype html><html><body><main>${blocks}</main></body></html>`);
  const pattern = patternOf(document.querySelector("section") as Element);
  // Past the deadline from the first check but within the limit, so only the grace ends the read.
  const clock = new TestClock({ expiresAfter: 1, expiredAt: POSTS_BUDGET_MS + 1 });
  expect(shownPosts(document, address, pattern, budget(clock))?.posts).toEqual([]);
  // Each node visited after the pattern's blocks reads the clock once, and one grace is at most PROGRESS_NODES of them.
  expect(clock.reads).toBeLessThanOrEqual(PROGRESS_NODES + 10);
});

test("pointing into a chain 3,000 elements deep, each its own kind, stops at the hover's limit in clock steps, and given the time outlines a repeated block", async () => {
  // Each level's pattern names only itself, so no level repeats and each costs the search a node and a look over the page.
  const rows = Array.from({ length: 10 }, (_, i) => `<article><a href="/u/a${i}">a</a> <a href="/notes/n${i}">b</a> <span>words to point at ${i}</span></article>`).join("");
  const document = await load(`<!doctype html><html><body><main>${rows}</main></body></html>`);
  // Built in the DOM: the HTML parser nests no deeper than 512.
  let deepest = document.body as Element;
  for (let i = 0; i < 3_000; i++) deepest = deepest.appendChild(document.createElement(`c-${i}`));
  deepest.append(document.querySelector("main") as Element);
  const root = document.documentElement;
  const unhurried = new TestClock();
  expect(pointedChoice(deepest, root, HOVER_MS, unhurried.now)).toBeUndefined();
  expect(unhurried.reads).toBeGreaterThan(3_000);
  const stepping = new TestClock({ step: 1 });
  expect(pointedChoice(deepest, root, HOVER_MS, stepping.now)).toBeUndefined();
  expect(stepping.reads).toBeLessThanOrEqual(HOVER_LIMIT_FACTOR * HOVER_MS + 2);
  const target = document.querySelectorAll("span")[4] as Element;
  const given = pointedChoice(target, root, HOVER_MS, new TestClock().now);
  expect(given?.block.contains(target)).toBe(true);
  expect(given?.blocks).toHaveLength(10);
});

async function readLongPosts(texts: number): Promise<{ posts: number; taken: number; shortest: number }> {
  const document = await load("<!doctype html><html><body><main></main></body></html>");
  countText(document.defaultView as unknown as typeof globalThis);
  const text = "word ".repeat(20_000);
  const main = document.querySelector("main") as Element;
  for (let i = 0; i < 10; i++) {
    const block = document.createElement("article");
    block.append(Object.assign(document.createElement("a"), { href: `/u/p${i}`, textContent: "P" }), " ");
    const permalink = Object.assign(document.createElement("a"), { href: `/notes/n${i}x9` });
    permalink.append(Object.assign(document.createElement("time"), { dateTime: "2026-11-27T09:15:00Z", textContent: "Nov 27" }));
    const body = document.createElement("p");
    for (let j = 0; j < texts; j++) body.append(document.createTextNode(text));
    block.append(permalink, body);
    main.append(block);
  }
  characters = 0;
  const found = readPosts(document, address, { budget: budget(new TestClock()) })?.posts ?? [];
  const taken = characters;
  unload();
  return { posts: found.length, taken, shortest: Math.min(...found.map((post) => post.text?.length ?? 0)) };
}

test("a post's text is read up to a fixed multiple of what the background keeps of it, however long the page's text", async () => {
  const [some, more] = [await readLongPosts(20), await readLongPosts(40)];
  expect([some.posts, more.posts]).toEqual([10, 10]);
  expect(Math.min(some.shortest, more.shortest)).toBeGreaterThan(DETAILS_LIMITS.postText);
  expect(more.taken).toBe(some.taken);
  expect(some.taken).toBeLessThan(10 * 2 * POST_TEXT_READ);
});
