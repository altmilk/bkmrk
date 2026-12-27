import { TestClock } from "@bkmrk/core/test-helpers";
import { afterEach, expect, test } from "vitest";
import xBookmarks from "../e2e/pages/posts/x/bookmarks.html?raw";
import xwebBookmarks from "../e2e/pages/posts/x/xweb-bookmarks.html?raw";
import { collectAdded, PostCollection, SLICE_MS } from "./post-collect.ts";
import { MAX_POSTS, readPosts } from "./posts/index.ts";
import { load, unload } from "./posts/testing.ts";
import type { PostCandidate } from "./posts/types.ts";

afterEach(unload);

const ADDRESS = "https://x.com/i/bookmarks";

function copyOf(cell: Element, post: PostCandidate, id: string): Element {
  const own = /\/status\/(\d+)/.exec(post.permalink)?.[1] as string;
  const copy = cell.cloneNode(true) as Element;
  for (const link of copy.querySelectorAll(`[href*="${own}"], [data-href*="${own}"]`)) {
    for (const name of ["href", "data-href"]) {
      const value = link.getAttribute(name);
      if (value !== null) link.setAttribute(name, value.replace(own, id));
    }
  }
  return copy;
}

async function drain(collection: PostCollection, records: () => MutationRecord[]): Promise<number[]> {
  await Promise.resolve();
  collection.note(records());
  const slices: number[] = [];
  for (let more = true; more; ) {
    const started = collection.now();
    more = collection.work(started + SLICE_MS);
    slices.push(collection.now() - started);
  }
  return slices;
}

function postIn(row: Element, first: readonly PostCandidate[]): PostCandidate | undefined {
  return first.find((post) => row.querySelector(`[href="${new URL(post.permalink).pathname}"]`) !== null);
}

function withoutAddress(post: PostCandidate | undefined): unknown {
  if (post === undefined) return undefined;
  const { permalink, published, ...rest } = post;
  void permalink;
  void published;
  return rest;
}

test("a page that keeps every post it loaded: bkmrk reads only what it adds, a few milliseconds at a time, and reads each added post as a read of the whole page does", async () => {
  const document = await load(xBookmarks);
  void (document.body as HTMLElement).offsetHeight;
  const first = readPosts(document, ADDRESS)?.posts ?? [];
  expect(first).toHaveLength(12);
  // Each deadline check stands for 10 µs of work, so the slices' lengths don't depend on the machine's speed.
  const clock = new TestClock({ step: 0.01 });
  const collection = new PostCollection(document, undefined, () => ADDRESS, clock.now);
  collection.readAll();
  expect([...collection.posts.keys()]).toEqual(first.map((post) => post.permalink));

  const records: MutationRecord[] = [];
  const observer = new MutationObserver((batch) => records.push(...batch));
  observer.observe(document.documentElement, { childList: true, subtree: true });
  const cells = [...document.querySelectorAll('[data-testid="cellInnerDiv"]')].filter((cell) => postIn(cell, first) !== undefined);
  expect(cells).toHaveLength(12);
  const list = cells[0]?.parentElement as Element;
  const slices: number[] = [];
  const work: number[] = [];
  for (let batch = 0; batch < 20; batch++) {
    for (let i = batch * 100; i < (batch + 1) * 100; i++) {
      const cell = cells[i % cells.length] as Element;
      list.append(copyOf(cell, postIn(cell, first) as PostCandidate, String(10n ** 18n + BigInt(i))));
    }
    void (document.body as HTMLElement).offsetHeight;
    const before = clock.reads;
    slices.push(...(await drain(collection, () => records.splice(0))));
    work.push(clock.reads - before);
  }
  observer.disconnect();
  expect(collection.posts.size).toBe(MAX_POSTS);
  // A slice ends once its time is up, past it by at most one block's read.
  slices.sort((a, b) => a - b);
  expect(slices[Math.floor(slices.length / 2)]).toBeLessThan(SLICE_MS * 2);
  // The 18th batch, on a page 9 times as long, costs about what the 2nd does.
  expect((work[17] as number) / (work[1] as number)).toBeLessThan(1.5);
  for (let i = 0; i < 24; i++) {
    const original = postIn(cells[i % cells.length] as Element, first) as PostCandidate;
    const added = collection.posts.get(original.permalink.replace(/\d+$/, String(10n ** 18n + BigInt(i))));
    expect(withoutAddress(added)).toEqual(withoutAddress(original));
  }
});

test("a timeline that swaps its rows as the user scrolls: bkmrk keeps the posts the page took out and adds the ones it put in", async () => {
  const address = "https://x.com/i/bookmarks";
  const document = await load(xwebBookmarks);
  const first = readPosts(document, address)?.posts ?? [];
  expect(first).toHaveLength(12);
  // Time never passes on this clock, so each slice reads all the page added, however busy the machine.
  const collection = new PostCollection(document, undefined, () => address, new TestClock().now);
  collection.readAll();
  const list = document.querySelector("ul") as Element;
  const rows = [...list.children];
  const byRow = rows.map((row) => postIn(row, first));
  let changed = 0;
  const stop = collectAdded(document, collection, () => changed++);
  let next = 0;
  let added = 0;
  for (let step = 0; step < 30; step++) {
    for (const row of [...list.children].slice(0, 4)) row.remove();
    for (let i = 0; i < 4; i++, next++) {
      const source = next % rows.length;
      const post = byRow[source];
      if (post === undefined) list.append(rows[source]?.cloneNode(true) as Element);
      else {
        list.append(copyOf(rows[source] as Element, post, String(10n ** 18n + BigInt(next))));
        added++;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  await expect.poll(() => collection.posts.size, { timeout: 10_000 }).toBe(12 + added);
  expect(changed).toBeGreaterThan(0);
  for (const post of first) expect(collection.posts.has(post.permalink)).toBe(true);
  stop();
});
