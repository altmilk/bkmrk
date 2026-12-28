// Reads the posts a page shows. `detect.ts` finds them from the page's
// structure on any site; `hints.ts` refines addresses and times on known sites.
import type { PostSite } from "@bkmrk/core/posts";
import { detectPosts, itemOf, type Detected } from "./detect.ts";
import { rootOf, sizeOf } from "./dom.ts";
import { hintsFor } from "./hints.ts";
import { LIMIT_FACTOR, PostBudget, type PostCandidate } from "./types.ts";

export const MAX_POSTS = 2_000;
export const POST_NODES = 400_000;
export const POSTS_BUDGET_MS = 250;

/** A document of at most this many elements reads well within `POSTS_BUDGET_MS`, so running out means the computer was busy. */
export const QUICK_POST_ELEMENTS = 5_000;

/** What a read of a document's posts may spend. A small document gets the whole time limit, so a busy computer doesn't cut its posts short. */
export function postBudget(document: Document, clock?: () => number): PostBudget {
  const limit = LIMIT_FACTOR * POSTS_BUDGET_MS;
  const root = rootOf(document);
  const quick = root !== null && sizeOf(root) <= QUICK_POST_ELEMENTS;
  return new PostBudget(POST_NODES, quick ? limit : POSTS_BUDGET_MS, undefined, clock, limit);
}

export interface PagePosts {
  site: PostSite;
  posts: PostCandidate[];
}

export interface ReadOptions {
  budget?: PostBudget;
  hints?: boolean;
}

function detected(document: Document, address: string, options: ReadOptions, within?: Element): { site: PostSite; found: Detected[]; url: URL } | undefined {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  const root = within ?? rootOf(document);
  if (root === null) return undefined;
  const { site, hints } = hintsFor(document, url, options.hints ?? true);
  const budget = options.budget ?? postBudget(document);
  return { site, found: detectPosts(root, { address, hints, budget, ...(within !== undefined && { within }) }).map((post) => ({ ...post, site })), url };
}

function candidate(post: Detected & { permalink: string }): PostCandidate {
  const { listed, container, ...rest } = post;
  void listed;
  void container;
  return rest;
}

/** The page's posts that have an address of their own; an address two blocks share names neither. */
export function readPosts(document: Document, address: string, options: ReadOptions = {}): PagePosts | undefined {
  const read = heldPosts(document, address, options);
  return read === undefined ? undefined : { site: read.site, posts: read.posts.map((each) => each.post) };
}

export interface HeldPost {
  post: PostCandidate;
  container: Element;
}

export function heldPosts(document: Document, address: string, options: ReadOptions = {}, within?: Element): { site: PostSite; posts: HeldPost[] } | undefined {
  const read = detected(document, address, options, within);
  if (read === undefined) return undefined;
  const seen = new Map<string, number>();
  for (const post of read.found) if (post.permalink !== undefined) seen.set(post.permalink, (seen.get(post.permalink) ?? 0) + 1);
  const posts = read.found
    .filter((post): post is Detected & { permalink: string } => post.permalink !== undefined && seen.get(post.permalink) === 1)
    .slice(0, MAX_POSTS)
    .map((post) => ({ post: candidate(post), container: post.container }));
  return { site: read.site, posts };
}

/**
 * The post a single post's page is about: the one with the page's address,
 * else the only post without an address. `missed` means the page is a known
 * site's post page but no such post was found; `none` means it isn't one.
 */
export function readNamedPost(document: Document, address: string, options: ReadOptions = {}): { post: PostCandidate } | { missed: PostSite } | "none" {
  const read = detected(document, address, options);
  if (read === undefined || read.site === "other") return "none";
  const { hints } = hintsFor(document, read.url, options.hints ?? true);
  const page = itemOf(address, { address, hints });
  if (page === undefined) return "none";
  const named = read.found.find((post) => post.permalink === page.permalink);
  if (named !== undefined) return { post: candidate(named as Detected & { permalink: string }) };
  const unnamed = read.found.filter((post) => post.permalink === undefined);
  if (unnamed.length === 1) return { post: candidate({ ...(unnamed[0] as Detected), permalink: page.permalink }) };
  return { missed: read.site };
}
