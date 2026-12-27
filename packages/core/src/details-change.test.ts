import { describe, expect, test } from "vitest";
import { COUNT_FIELDS, detailsSubstance } from "./details-change.ts";
import { DETAILS_TYPES, nextDetails, type BookmarkDetails } from "./details.ts";

const same = (a: BookmarkDetails, b: BookmarkDetails) => detailsSubstance(a) === detailsSubstance(b);

describe("COUNT_FIELDS", () => {
  test("names each type's counts", () => {
    expect(COUNT_FIELDS).toEqual({
      article: [],
      product: ["rating.count"],
      recipe: ["rating.count"],
      post: ["counts"],
      video: ["views"],
      repository: ["stars", "forks"],
      snippet: ["stars", "forks"],
      paper: [],
      question: ["answers", "score", "answer.score"],
      discussion: ["comments", "score"],
      book: ["rating.count"],
      movie: ["rating.count"],
      podcast: ["rating.count"],
      music: [],
      event: [],
      place: ["rating.count"],
      app: ["rating.count"],
      job: [],
    });
    expect(Object.keys(COUNT_FIELDS).sort()).toEqual([...DETAILS_TYPES].sort());
  });
});

describe("detailsSubstance", () => {
  test("a post read again with the same counts reads the same", () => {
    const read = { type: "post", site: "x", handle: "@a", permalink: "https://x.com/a/status/1", text: "hi", counts: { likes: 3, replies: 1 } } as unknown as BookmarkDetails;
    const first = nextDetails(read, undefined, 1000);
    expect(same(first, nextDetails(read, first, 2000))).toBe(true);
  });

  test("a video read again with the same views reads the same", () => {
    const read = { type: "video", name: "Clip", views: 10 } as unknown as BookmarkDetails;
    expect(same(nextDetails(read, undefined, 1), nextDetails(read, undefined, 2))).toBe(true);
  });

  test("a product read without its price, which keeps the stored price in another key order, reads the same", () => {
    const priced = nextDetails({ type: "product", name: "Kettle", price: { text: "$20", amount: 20 }, currency: "USD", availability: "InStock" } as unknown as BookmarkDetails, undefined, 1000);
    const again = nextDetails({ type: "product", name: "Kettle", availability: "InStock" } as unknown as BookmarkDetails, priced, 2000);
    expect(JSON.stringify(Object.keys(again))).not.toBe(JSON.stringify(Object.keys(priced)));
    expect(same(priced, again)).toBe(true);
  });

  test("read times nested at any depth don't count", () => {
    const a = { type: "product", name: "Kettle", price: { text: "$18", amount: 18 }, priceReadAt: 5, previousPrice: { text: "$20", amount: 20, readAt: 1 } } as unknown as BookmarkDetails;
    const b = { type: "product", name: "Kettle", price: { text: "$18", amount: 18 }, priceReadAt: 9, previousPrice: { text: "$20", amount: 20, readAt: 3 } } as unknown as BookmarkDetails;
    expect(same(a, b)).toBe(true);
  });

  test("counts alone changing reads the same", () => {
    const post = (likes: number) => ({ type: "post", site: "x", handle: "@a", permalink: "https://x.com/a/status/1", text: "hi", counts: { likes, views: likes * 10 } }) as unknown as BookmarkDetails;
    expect(same(post(3), post(4))).toBe(true);
    expect(same({ type: "video", name: "Clip", views: 10 } as unknown as BookmarkDetails, { type: "video", name: "Clip", views: 11 } as unknown as BookmarkDetails)).toBe(true);
    expect(same({ type: "repository", owner: "o", name: "r", stars: 1, forks: 1 } as unknown as BookmarkDetails, { type: "repository", owner: "o", name: "r", stars: 2, forks: 3 } as unknown as BookmarkDetails)).toBe(true);
    expect(
      same(
        { type: "question", name: "Q", answers: 1, score: 2, answer: { score: 3, blocks: [{ text: "a" }] } } as unknown as BookmarkDetails,
        { type: "question", name: "Q", answers: 2, score: 5, answer: { score: 9, blocks: [{ text: "a" }] } } as unknown as BookmarkDetails,
      ),
    ).toBe(true);
    expect(same({ type: "discussion", name: "T", comments: 1, score: 1 } as unknown as BookmarkDetails, { type: "discussion", name: "T", comments: 8, score: 4 } as unknown as BookmarkDetails)).toBe(true);
    expect(same({ type: "book", name: "B", rating: { value: 4, best: 5, count: 10 } } as unknown as BookmarkDetails, { type: "book", name: "B", rating: { value: 4, best: 5, count: 11 } } as unknown as BookmarkDetails)).toBe(true);
    expect(same({ type: "product", name: "K", rating: { value: 4, count: 10 } } as unknown as BookmarkDetails, { type: "product", name: "K", rating: { value: 4, count: 12 } } as unknown as BookmarkDetails)).toBe(true);
  });

  test("anything else changing reads as changed", () => {
    const product = (amount: number, availability = "InStock") => ({ type: "product", name: "Kettle", price: { text: `$${amount}`, amount }, availability }) as unknown as BookmarkDetails;
    expect(same(product(20), product(18))).toBe(false);
    expect(same(product(20), product(20, "OutOfStock"))).toBe(false);
    expect(same({ type: "event", kind: "event", name: "Gig", status: "scheduled" } as unknown as BookmarkDetails, { type: "event", kind: "event", name: "Gig", status: "cancelled" } as unknown as BookmarkDetails)).toBe(false);
    expect(same({ type: "job", name: "Cook", validThrough: "2026-12-01" } as unknown as BookmarkDetails, { type: "job", name: "Cook", validThrough: "2026-11-01" } as unknown as BookmarkDetails)).toBe(false);
    expect(same({ type: "book", name: "B", rating: { value: 4, count: 10 } } as unknown as BookmarkDetails, { type: "book", name: "B", rating: { value: 3.9, count: 10 } } as unknown as BookmarkDetails)).toBe(false);
    expect(same({ type: "post", site: "x", handle: "@a", permalink: "https://x.com/a/status/1", text: "hi" } as unknown as BookmarkDetails, { type: "post", site: "x", handle: "@a", permalink: "https://x.com/a/status/1", text: "hi (edited)" } as unknown as BookmarkDetails)).toBe(false);
    expect(same({ type: "question", name: "Q", answer: { score: 3, accepted: true, blocks: [] } } as unknown as BookmarkDetails, { type: "question", name: "Q", answer: { score: 3, blocks: [] } } as unknown as BookmarkDetails)).toBe(false);
    expect(same({ type: "article", headline: "A" } as unknown as BookmarkDetails, { type: "recipe", headline: "A" } as unknown as BookmarkDetails)).toBe(false);
  });

  test("details and none differ", () => {
    expect(detailsSubstance(undefined)).not.toBe(detailsSubstance({ type: "article" } as unknown as BookmarkDetails));
  });
});
