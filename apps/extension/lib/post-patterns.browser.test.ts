import { checkPattern } from "@bkmrk/core";
import { growth, TestClock } from "@bkmrk/core/test-helpers";
import { afterEach, expect, test } from "vitest";
import xBookmarks from "../e2e/pages/posts/x/bookmarks.html?raw";
import kept from "../e2e/pages/posts/teach/kept.html?raw";
import post from "../e2e/pages/posts/teach/post.html?raw";
import article from "../e2e/pages/capture-article.html?raw";
import { choicesAt, firstChoice, HOVER_LIMIT_FACTOR, HOVER_MS, namedPatternPost, patternOf, patternPosts, pointedChoice, repeatsBlocks, shownPosts } from "./post-patterns.ts";
import { POST_NODES, POSTS_BUDGET_MS, readNamedPost } from "./posts/index.ts";
import { load, unload } from "./posts/testing.ts";
import { PostBudget } from "./posts/types.ts";

afterEach(unload);

test("a pattern names a block by tags, roles, and attributes that say what it is, never by class, id, or a value that names one element", async () => {
  const document = await load(`<main><div class="x1a2b3" id="post-77" role="article" data-testid="tweet" data-row="c0ffee1234beef" data-key="9f3a2c7d81e04b5a" style="color:red"><span>a</span></div></main>`);
  const block = document.querySelector("[data-testid]") as Element;
  const pattern = patternOf(block);
  expect(pattern).toEqual({
    path: [
      { tag: "div", role: "article", attributes: [["data-testid", "tweet"], ["data-row", null], ["data-key", null]] },
      { tag: "main" },
    ],
  });
  expect(JSON.stringify(pattern)).not.toMatch(/x1a2b3|post-77|c0ffee|9f3a2c/);
  expect(checkPattern(pattern)).toEqual(pattern);
});

test("on a page the detector can't read, a click's first choice is the repeated post, and its pattern finds the posts on a later visit", async () => {
  const address = "https://murmur.example/kept";
  const document = await load(kept);
  expect(shownPosts(document, address, undefined)?.posts ?? []).toEqual([]);

  const link = [...document.querySelectorAll("a")].filter((each) => each.textContent === "Open")[3] as Element;
  const choices = choicesAt(link, document.documentElement);
  const chosen = choices[firstChoice(choices)];
  expect(chosen?.blocks).toHaveLength(8);
  expect(chosen?.block.contains(link)).toBe(true);
  const pattern = checkPattern(JSON.parse(JSON.stringify(chosen?.pattern))) as NonNullable<ReturnType<typeof checkPattern>>;
  unload();

  const again = await load(kept);
  const found = shownPosts(again, address, pattern)?.posts ?? [];
  expect(found.map((post) => [post.author.handle, post.permalink])).toEqual([
    ["alice", "https://murmur.example/u/alice/m/7300100"],
    ["bochen", "https://murmur.example/u/bochen/m/7300117"],
    ["cleo", "https://murmur.example/u/cleo/m/7300134"],
    ["devs", "https://murmur.example/u/devs/m/7300151"],
    ["eli", "https://murmur.example/u/eli/m/7300168"],
    ["fayng", "https://murmur.example/u/fayng/m/7300185"],
    ["gus", "https://murmur.example/u/gus/m/7300202"],
    ["hana", "https://murmur.example/u/hana/m/7300219"],
  ]);
  expect(found[0]?.text).toBe("Rebuilt the garden shed with the doors from the old barn. Two weekends, one splinter.");
});

test("a pattern leaves out the blocks the page's styles hide", async () => {
  const address = "https://murmur.example/kept";
  const document = await load(kept);
  const link = [...document.querySelectorAll("a")].filter((each) => each.textContent === "Open")[3] as Element;
  const choices = choicesAt(link, document.documentElement);
  const chosen = choices[firstChoice(choices)];
  const pattern = chosen?.pattern as NonNullable<typeof chosen>["pattern"];
  const blocks = chosen?.blocks ?? [];
  const style = document.createElement("style");
  style.textContent = ".gone{display:none} .unseen{visibility:hidden}";
  document.head.append(style);
  blocks[0]?.classList.add("gone");
  blocks[1]?.classList.add("unseen");
  const found = patternPosts(document, address, pattern)?.posts ?? [];
  expect(found.map((post) => post.author.handle)).toEqual(["cleo", "devs", "eli", "fayng", "gus", "hana"]);
});

test("a pattern that finds no posts on a page leaves the detector's posts", async () => {
  const address = "https://x.com/i/bookmarks";
  const document = await load(xBookmarks);
  const detected = shownPosts(document, address, undefined)?.posts.length ?? 0;
  expect(detected).toBeGreaterThan(1);
  expect(patternPosts(document, address, { path: [{ tag: "marquee" }] })?.posts).toEqual([]);
  expect(shownPosts(document, address, { path: [{ tag: "marquee" }] })?.posts).toHaveLength(detected);
});

test("a page repeats blocks as a list of posts does when three siblings of one kind each hold links to two addresses and some text", async () => {
  for (const [html, repeats] of [
    [kept, true],
    [xBookmarks, true],
    [article, false],
    [`<div><header><a href="/">Home</a> <a href="/about">About us and the team</a></header><div><p>Welcome to the site, read on.</p><a href="/a">A</a><a href="/b">B</a></div><footer><a href="/terms">Terms of use</a> <a href="/privacy">Privacy policy</a></footer></div>`, false],
    [`<ul>${Array.from({ length: 6 }, (_, i) => `<li><a href="/docs/${i}">Chapter ${i}: how the parts fit together</a></li>`).join("")}</ul>`, false],
  ] as const) {
    const document = await load(html);
    // Time never passes on this clock, so a busy machine can't end the search early.
    expect(repeatsBlocks(document.documentElement, new TestClock().now)).toBe(repeats);
    unload();
  }
});

test("on a taught site, a post's own page shows the block whose address is the page's", async () => {
  const address = "https://murmur.example/u/ivy/m/7300300";
  const document = await load(post);
  expect(readNamedPost(document, address)).toBe("none");
  const pattern = { path: [{ tag: "div" }, { tag: "main" }] };
  const shown = namedPatternPost(document, address, pattern);
  expect([shown?.author.handle, shown?.permalink, shown?.text]).toEqual(["ivy", address, "Planted the tulip bulbs a month late. We'll see who wins, me or the squirrels."]);
  expect(namedPatternPost(document, "https://murmur.example/u/ivy/m/7300999", pattern)).toBeUndefined();
});

test("pointing at a page of 6,000 repeated blocks outlines the repeated block, an outline when its thread stalls past its deadline and none past its limit, and costs time linear in the page's blocks", async () => {
  const filled = (count: number) => kept.replace("<main>", `<main><div id="filler">${Array.from({ length: count }, (_, i) => `<div><div><div><span>filler ${i} some words here to read</span> <a href="/u/x${i}">a</a> <a href="/u/y${i}">b</a></div></div></div>`).join("")}</div>`);
  const document = await load(filled(6_000));
  const filler = document.getElementById("filler") as Element;
  const real = [...document.querySelectorAll("a")].filter((each) => each.textContent === "Open")[3] as Element;
  const root = document.documentElement;
  const unbounded = () => new PostBudget(POST_NODES, POSTS_BUDGET_MS, undefined, new TestClock().now);
  for (const [target, count] of [[filler.querySelectorAll("span")[5] as Element, 6_000], [real, 9]] as const) {
    const choices = choicesAt(target, root, unbounded());
    const unhurried = pointedChoice(target, root, HOVER_MS, new TestClock().now);
    expect(unhurried?.block).toBe(choices[firstChoice(choices, unbounded())]?.block);
    expect(unhurried?.blocks).toHaveLength(count);
    // Time past the deadline from the first check, as on a stalled thread, stops the search at the first choice it found.
    const stalled = pointedChoice(target, root, HOVER_MS, new TestClock({ expiresAfter: 1, expiredAt: HOVER_MS + 1, step: 0.0001 }).now);
    expect(stalled?.block).toBe(choices[0]?.block);
    expect(stalled?.block.contains(target)).toBe(true);
    expect(pointedChoice(target, root, HOVER_MS, new TestClock({ expiresAfter: 1, expiredAt: HOVER_LIMIT_FACTOR * HOVER_MS + 1 }).now)).toBeUndefined();
    expect(pointedChoice(target, root)?.block.contains(target)).toBe(true);
  }
  // The filler's first choice is the span and a click's is the block around it, which shows that the stalled search stopped.
  expect(firstChoice(choicesAt(filler.querySelectorAll("span")[5] as Element, root, unbounded()), unbounded())).toBeGreaterThan(0);

  // Four times the blocks take about four times the time.
  const more = (await load(filled(24_000))).getElementById("filler") as Element;
  const point = (within: Element) => () => pointedChoice(within.querySelectorAll("span")[5] as Element, (within.ownerDocument as Document).documentElement, HOVER_MS, new TestClock().now);
  expect(await growth(point(filler), point(more))).toBeLessThan(8);
});
