import { afterEach, describe, expect, test } from "vitest";
import type { PostCandidate } from "./types.ts";
import { named, posts, stored, unload } from "./testing.ts";

const FIXTURES = import.meta.glob<string>("../../e2e/pages/posts/x/*.html", { query: "?raw", import: "default", eager: true });

function fixture(name: string): string {
  const html = FIXTURES[`../../e2e/pages/posts/x/${name}.html`];
  if (html === undefined) throw new Error(`no fixture ${name}`);
  return html;
}

afterEach(unload);

const T0 = 1_762_183_860_000;
const snowflake = (ms: number) => String(BigInt(ms - 1_288_834_974_657) << 22n);

describe("the React Native Web client", () => {
  test("reads the post a status page names, not the thread around it", async () => {
    const address = `https://x.com/wren/status/${snowflake(T0)}`;
    const found = await named(fixture("status"), address);
    if (typeof found !== "object" || !("post" in found)) throw new Error(`no post: ${JSON.stringify(found)}`);
    const { post } = found;
    expect(post).toEqual({
      site: "x",
      author: { handle: "wren", name: "wren" },
      text: "just setting up my #twttr\n\nmore at https://example.com/notes/first-post 🎉",
      published: T0,
      permalink: address,
      quoted: { author: { name: "Ola", handle: "ola" }, text: "Quoted words with a @rook" },
      replyTo: { handle: "ola" },
      counts: { replies: 3, reposts: 12, likes: 140, views: 2100 },
      lang: "en",
    });
    expect(stored(post, address)).toEqual({ type: "post", ...post });
  });

  test("reads twitter.com's address as the same post", async () => {
    const found = await named(fixture("status"), `https://twitter.com/wren/status/${snowflake(T0)}?s=20`);
    expect(typeof found === "object" && "post" in found && found.post.permalink).toBe(`https://twitter.com/wren/status/${snowflake(T0)}`);
  });

  test("a status page whose post it can't find is missed", async () => {
    expect(await named(fixture("status"), "https://x.com/wren/status/12345678901234")).toEqual({ missed: "x" });
    expect(await named(fixture("status"), "https://x.com/wren")).toBe("none");
  });

  test("reads media, alt text, and a long post, which prepareDetails cuts", async () => {
    const address = `https://x.com/longform/status/${snowflake(T0)}`;
    const found = await named(fixture("status-long"), address);
    if (typeof found !== "object" || !("post" in found)) throw new Error("no post");
    expect(found.post.media).toEqual({ images: 2, videos: 1, alt: ["A cat asleep on a keyboard"] });
    expect(found.post.text?.length).toBeGreaterThan(30_000);
    const details = stored(found.post, address);
    expect(details?.truncated).toBe(true);
    expect(details?.text?.endsWith("word")).toBe(false);
    expect(JSON.stringify(details).length).toBeLessThanOrEqual(32_768);
  });

  test("reads a bookmarks page's posts and skips the promoted one and the deleted one", async () => {
    const found = await posts(fixture("bookmarks"), "https://x.com/i/bookmarks");
    expect(found?.site).toBe("x");
    expect(found?.posts.map((post) => post.author.handle)).toEqual(Array.from({ length: 12 }, (_, i) => `user${i}`));
    for (const post of found?.posts ?? []) expect(stored(post, "https://x.com/i/bookmarks")).toEqual({ type: "post", ...post });
    const [, , quoting, , withPhoto, reposted, , clipped, , reply] = found?.posts ?? [];
    expect(quoting?.quoted).toEqual({ author: { name: "NASA", handle: "nasa" }, text: "Look up tonight" });
    expect(withPhoto?.media).toEqual({ images: 1, alt: ["Chart of launches by year"] });
    expect(reposted?.author.handle).toBe("user5");
    expect(clipped?.text).toBe("Bookmarked post 7\nsecond line");
    expect(reply?.replyTo).toEqual({ handle: "someone" });
  });
});

describe("the newer client", () => {
  test("reads a timeline of bare articles and skips the ad", async () => {
    const found = await posts(fixture("xweb-bookmarks"), "https://x.com/i/bookmarks");
    expect(found?.posts).toHaveLength(12);
    const [first, second, third] = found?.posts ?? [];
    expect(first).toEqual({
      site: "x",
      author: { handle: "NASA", name: "NASA" },
      text: "Apply by Dec. 3: https://go.nasa.gov/astro2026 🤩 Watch it dock to the @Space_Station",
      published: T0,
      permalink: `https://x.com/NASA/status/${snowflake(T0)}`,
      counts: { replies: 22, reposts: 146, likes: 8054, views: 468865 },
      lang: "en",
    });
    expect(second?.quoted).toEqual({
      author: { name: "International Space Station", handle: "Space_Station" },
      text: "Docking confirmed",
      permalink: `https://x.com/Space_Station/status/${snowflake(T0 - 9 * 86_400_000)}`,
    });
    expect(third?.media).toEqual({ images: 1, alt: ["Image description: A barred spiral galaxy"] });
    expect(found?.posts.some((post) => post.author.handle === "advertiser")).toBe(false);
  });

  test("reads the focal post of a status page", async () => {
    const address = `https://x.com/NASA/status/${snowflake(T0)}`;
    const found = await named(fixture("xweb-status"), address);
    if (typeof found !== "object" || !("post" in found)) throw new Error("no post");
    expect(found.post.author.handle).toBe("NASA");
    expect(found.post.quoted?.author?.handle).toBe("Space_Station");
    expect(found.post.media).toEqual({ images: 1, alt: ["A barred spiral galaxy"] });
  });
});

test("a layout without X's own markers still reads", async () => {
  const found = await posts(fixture("changed-layout"), "https://x.com/home");
  expect(found?.posts.map((post) => [post.author.handle, post.text])).toEqual(Array.from({ length: 5 }, (_, i) => [`user${i}`, `Changed layout post ${i}`]));
});

test("hostile pages give text as text, and the background drops what isn't the page's", async () => {
  const address = "https://x.com/home";
  const found = await posts(fixture("hostile"), address);
  const [scripted, huge, elsewhere] = found?.posts ?? [];
  expect(scripted?.author.name).toBe("<img src=x onerror=alert(1)>");
  const details = stored(scripted as PostCandidate, address);
  expect(details?.text).toBe("<script>alert(1)</script> gnp.exe bell");
  expect(huge?.text).toHaveLength(100_000);
  expect(stored(huge as PostCandidate, address)?.truncated).toBe(true);
  expect(elsewhere).toBeUndefined();
  expect(found?.posts).toHaveLength(2);
});
