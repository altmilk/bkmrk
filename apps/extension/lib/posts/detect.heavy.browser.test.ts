// Pages built to be slow take about 1 GB in the browser, so this file runs in
// a browser page of its own (`*.heavy.browser.test.ts`).
import { growth, TestClock } from "@bkmrk/core/test-helpers";
import { afterEach, expect, test } from "vitest";
import { heldPosts, MAX_POSTS, POST_NODES, POSTS_BUDGET_MS, readPosts } from "./index.ts";
import { load, unload } from "./testing.ts";
import { PostBudget } from "./types.ts";

afterEach(unload);

test("pages built to be slow stay within the read's count, stop when its time runs out, and cost what the budget leaves unbounded in time linear in their size", async () => {
  const address = "https://chatter.example/home";
  const item = (i: number) => `<div><a href="/people/p${i % 97}">P ${i}</a> <a href="/notes/n${i}x9"><time datetime="2026-11-27T09:15:00Z">Nov 27</time></a><p>Words ${i}</p><button>Reply</button><button>Like</button><button>Boost</button></div>`;
  const items = (count: number) => Array.from({ length: count }, (_, i) => item(i)).join("");
  const shapes: [string, (size: number) => string, number][] = [
    ["deep", (levels) => `${"<div>".repeat(levels)}${items(200)}${"</div>".repeat(levels)}`, 4_000],
    ["wide", items, 40_000],
    ["times", (count) => `<div>${Array.from({ length: count }, (_, i) => `<span><a href="/notes/t${i}y7">${(i % 59) + 1}m</a></span>`).join("")}</div>`, 60_000],
  ];
  const read = (within: Element, clock = new TestClock({ expiresAfter: 20_000 })) => heldPosts(within.ownerDocument, address, { budget: new PostBudget(POST_NODES, POSTS_BUDGET_MS, undefined, clock.now) }, within)?.posts.length ?? 0;
  for (const [shape, html, size] of shapes) {
    const document = await load(`<!doctype html><html><body><section>${html(size / 20)}</section><section>${html(size / 5)}</section><section>${html(size)}</section></body></html>`);
    const [small, larger, large] = [...document.querySelectorAll("body > section")] as [Element, Element, Element];
    // Four times the page takes about four times the time, with a clock that runs out after the same number of checks on both.
    expect(await growth(() => read(small), () => read(larger)), shape).toBeLessThan(8);
    expect(read(large, new TestClock({ expiresAfter: 1, expiredAt: POSTS_BUDGET_MS + 1, step: 0.001 })), shape).toBeLessThanOrEqual(1);
    expect(readPosts(document, address)?.posts.length ?? 0, shape).toBeLessThanOrEqual(MAX_POSTS);
    unload();
  }
  // Loading pages this large takes most of the test's time.
}, 60_000);
