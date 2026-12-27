// The 5,000-post page takes about 800 MB in the browser, so this file runs in
// a browser page of its own (`*.heavy.browser.test.ts`).
import { TestClock } from "@bkmrk/core/test-helpers";
import { afterEach, expect, test } from "vitest";
import bookmarks from "../../e2e/pages/posts/x/bookmarks.html?raw";
import { MAX_POSTS, POST_NODES, POSTS_BUDGET_MS, readPosts } from "./index.ts";
import { load, unload } from "./testing.ts";
import { LIMIT_FACTOR, PostBudget } from "./types.ts";

afterEach(unload);

test("a page of 5,000 posts gives at most MAX_POSTS, the posts read before the read's time runs out, a post when its thread stalls past its deadline, and none past its limit", async () => {
  const page = await load(bookmarks);
  const cell = page.querySelector('[data-testid="cellInnerDiv"]') as Element;
  const list = cell.parentElement as Element;
  for (let i = 0; i < 5_000; i++) {
    const copy = cell.cloneNode(true) as Element;
    for (const link of copy.querySelectorAll('a[href*="/status/"]')) link.setAttribute("href", `/user0/status/${10n ** 17n + BigInt(i)}`);
    list.append(copy);
  }
  // Forces layout, which a page in a tab has already done.
  void (page.body as HTMLElement).offsetHeight;
  const read = (clock: TestClock) => readPosts(page, "https://x.com/home", { budget: new PostBudget(POST_NODES, POSTS_BUDGET_MS, undefined, clock.now) })?.posts.length ?? 0;
  const whole = read(new TestClock());
  expect(whole).toBeGreaterThan(0);
  expect(whole).toBeLessThanOrEqual(MAX_POSTS);
  const stalled = (expiresAfter: number) => new TestClock({ expiresAfter, expiredAt: POSTS_BUDGET_MS + 1, step: 0.001 });
  const cut = read(stalled(1_000));
  expect(cut).toBeGreaterThan(0);
  expect(cut).toBeLessThan(whole);
  // Time is past the deadline from the first check, as on a page whose thread stalled.
  expect(read(stalled(1))).toBeGreaterThan(0);
  expect(read(new TestClock({ expiresAfter: 1, expiredAt: LIMIT_FACTOR * POSTS_BUDGET_MS + 1 }))).toBe(0);
  const timed = readPosts(page, "https://x.com/home")?.posts.length ?? 0;
  expect(timed).toBeGreaterThan(0);
  expect(timed).toBeLessThanOrEqual(MAX_POSTS);
});
