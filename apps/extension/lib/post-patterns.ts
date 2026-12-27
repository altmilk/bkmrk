// Teaching bkmrk a site's posts: finds the repeated blocks around the element
// the user points at, names them by a pattern of tag names, roles, and stable
// attributes (`PostPattern`), and reads the posts a stored pattern finds.
import { pathSelector, PATTERN_ATTRIBUTES, type PatternStep, type PostPattern } from "@bkmrk/core/patterns";
import { all, attr, attributeNames, children, contains, holdsText, isElement, nameOf, one, parentOf, rootOf, shownElement } from "./posts/dom.ts";
import { itemOf, readFields } from "./posts/fields.ts";
import { hintsFor } from "./posts/hints.ts";
import { MAX_POSTS, POST_NODES, POSTS_BUDGET_MS, readPosts, type PagePosts } from "./posts/index.ts";
import { PostBudget, PostsTimeout, type PostCandidate } from "./posts/types.ts";

/** How many of a block's ancestors a pattern names, beside the block itself. */
const ANCESTORS = 2;
/** Attributes whose values name what an element is rather than which one it is. */
const NAMED = new Set(["data-testid", "data-test", "data-qa", "data-type", "data-component", "itemprop", "itemtype"]);
const TAG = /^[a-z][a-z0-9-]{0,63}$/;
const ATTRIBUTE = /^[a-z][a-z0-9_-]{0,63}$/;

/** Whether `value` names one element rather than a kind of element: it holds a run of four digits, or a long run of letters and digits mixed. */
function idLike(value: string): boolean {
  return value.length > 40 || /\d{4}/.test(value) || /(?=[a-z0-9_-]*\d)(?=[a-z0-9_-]*[a-z])[a-z0-9_-]{12,}/i.test(value);
}

/** `element` as a pattern step, never with its class or id, which aren't stable. */
export function stepOf(element: Element): PatternStep {
  const tag = nameOf(element);
  const role = attr(element, "role");
  const attributes: [string, string | null][] = [];
  for (const name of attributeNames(element)) {
    if (attributes.length >= PATTERN_ATTRIBUTES) break;
    if (!ATTRIBUTE.test(name) || !(NAMED.has(name) || name.startsWith("data-"))) continue;
    const value = attr(element, name) ?? "";
    // A data attribute that names this one element still marks the kind of element that carries it.
    attributes.push([name, NAMED.has(name) && !idLike(value) ? value : null]);
  }
  return { tag: TAG.test(tag) ? tag : "div", ...(role !== null && TAG.test(role) && { role }), ...(attributes.length > 0 && { attributes }) };
}

export function patternOf(element: Element): PostPattern {
  const path = [stepOf(element)];
  for (let parent = parentOf(element); parent !== null && path.length <= ANCESTORS && !["html", "body"].includes(nameOf(parent)); parent = parentOf(parent)) path.push(stepOf(parent));
  return { path };
}

export function patternBlocks(root: Element, pattern: PostPattern, budget?: PostBudget): Element[] {
  let found: Element[];
  try {
    found = all(root, pathSelector(pattern.path));
  } catch {
    return [];
  }
  budget?.spend(found.length);
  const blocks: Element[] = [];
  let last: Element | undefined;
  for (const block of found) {
    // In document order, a block inside an earlier one is inside the last one kept.
    if (last !== undefined && contains(last, block)) continue;
    blocks.push(block);
    last = block;
  }
  return blocks;
}

const REPEAT_PARENTS = 5_000;
const REPEAT_MS = 50;

function postLike(block: Element): boolean {
  const links = new Set(all(block, "a[href]").map((link) => attr(link, "href")));
  return links.size >= 2 && holdsText(block, 20);
}

/** Equal for siblings of one kind: the same step and the same tags inside, in order. */
function kindOf(element: Element): string {
  return JSON.stringify([stepOf(element), children(element).filter(isElement).slice(0, 8).map(nameOf)]);
}

export function repeatsBlocks(root: Element, clock: () => number = () => performance.now()): boolean {
  const started = clock();
  // Each parent with three children holds exactly one third child.
  const thirds = all(root, ":nth-child(3)").slice(0, REPEAT_PARENTS);
  for (const third of thirds) {
    const parent = parentOf(third);
    if (parent === null) continue;
    const kinds = new Map<string, number>();
    for (const child of children(parent)) {
      if (clock() - started > REPEAT_MS) return false;
      if (!isElement(child) || !postLike(child)) continue;
      const kind = kindOf(child);
      const count = (kinds.get(kind) ?? 0) + 1;
      if (count === 3) return true;
      kinds.set(kind, count);
    }
  }
  return false;
}

export function namedPatternPost(document: Document, address: string, pattern: PostPattern): PostCandidate | undefined {
  const root = rootOf(document);
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  if (root === null) return undefined;
  const { hints } = hintsFor(document, url);
  const page = itemOf(address, { address, ...(hints !== undefined && { hints }) });
  if (page === undefined) return undefined;
  const budget = new PostBudget(POST_NODES, POSTS_BUDGET_MS);
  try {
    return blockPosts(patternBlocks(root, pattern, budget), document, address, budget)?.posts.find((post) => post.permalink === page.permalink);
  } catch (error) {
    if (!(error instanceof PostsTimeout)) throw error;
    return undefined;
  }
}

/** How long finding the block under the pointer may take, so pointing stays within a frame. */
export const HOVER_MS = 12;

/** How many times `HOVER_MS` the search may take while it has found nothing, so a stalled thread still outlines a block, at the cost of one frame. */
export const HOVER_LIMIT_FACTOR = 2;

export interface Choice {
  block: Element;
  pattern: PostPattern;
  blocks: Element[];
}

/**
 * The blocks around `element` that the page repeats, innermost first. With
 * `first`, it stops at the first choice whose sampled blocks each hold a link
 * and some text. Once `budget` runs out, it returns the choices found so far.
 */
export function choicesAt(element: Element, root: Element, budget = new PostBudget(POST_NODES, POSTS_BUDGET_MS), first = false): Choice[] {
  const choices: Choice[] = [];
  try {
    for (let block: Element | null = element; block !== null && !["html", "body"].includes(nameOf(block)); block = parentOf(block)) {
      budget.spend(1);
      const pattern = patternOf(block);
      const blocks = patternBlocks(root, pattern, budget);
      if (blocks.length < 2 || !blocks.includes(block)) continue;
      if (choices.some((choice) => choice.blocks.length === blocks.length && choice.blocks.every((each, i) => contains(each, blocks[i] as Element)))) continue;
      choices.push({ block, pattern, blocks });
      budget.progressed();
      if (first && postBlocks(spread(blocks, SAMPLED), budget)) break;
    }
  } catch (error) {
    if (!(error instanceof PostsTimeout)) throw error;
  }
  return choices;
}

const SAMPLED = 64;

function spread<T>(items: readonly T[], count: number): readonly T[] {
  if (items.length <= count) return items;
  return Array.from({ length: count }, (_, i) => items[Math.round((i * (items.length - 1)) / (count - 1))] as T);
}

function postBlocks(blocks: readonly Element[], budget: PostBudget): boolean {
  return blocks.every((block) => {
    budget.spend(1);
    return one(block, "a[href]") !== null && holdsText(block, 20);
  });
}

export function firstChoice(choices: readonly Choice[], budget = new PostBudget(POST_NODES, POSTS_BUDGET_MS)): number {
  try {
    for (const [i, choice] of choices.entries()) if (postBlocks(choice.blocks, budget)) return i;
  } catch (error) {
    if (!(error instanceof PostsTimeout)) throw error;
  }
  return 0;
}

export function pointedChoice(element: Element, root: Element, ms = HOVER_MS, clock?: () => number): Choice | undefined {
  const budget = new PostBudget(POST_NODES, ms, undefined, clock, HOVER_LIMIT_FACTOR * ms);
  const choices = choicesAt(element, root, budget, true);
  const last = choices[choices.length - 1];
  try {
    // `choicesAt` stops at the first choice that passes, so only the last can.
    return last !== undefined && postBlocks(spread(last.blocks, SAMPLED), budget) ? last : choices[0];
  } catch (error) {
    if (!(error instanceof PostsTimeout)) throw error;
    return choices[0];
  }
}

export function blockPosts(blocks: readonly Element[], document: Document, address: string, budget = new PostBudget(POST_NODES, POSTS_BUDGET_MS)): PagePosts | undefined {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  const { site, hints } = hintsFor(document, url);
  const seen = new Set<string>();
  const posts: PostCandidate[] = [];
  const clipping = new Map<Element, boolean>();
  try {
    for (const block of blocks) {
      budget.spend(10);
      if (!shownElement(block, clipping)) continue;
      if (posts.length >= MAX_POSTS) break;
      const read = readFields(block, { address, hints, budget, listed: true });
      if (read?.permalink === undefined || seen.has(read.permalink)) continue;
      seen.add(read.permalink);
      const { listed, container, title, body, parent, gone, ...post } = read;
      void [listed, container, title, body, parent, gone];
      posts.push({ ...post, site, permalink: read.permalink });
      budget.progressed();
    }
  } catch (error) {
    if (!(error instanceof PostsTimeout)) throw error;
  }
  return { site, posts };
}

export function patternPosts(document: Document, address: string, pattern: PostPattern, budget = new PostBudget(POST_NODES, POSTS_BUDGET_MS)): PagePosts | undefined {
  const root = rootOf(document);
  if (root === null) return undefined;
  let blocks: Element[];
  try {
    blocks = patternBlocks(root, pattern, budget);
  } catch (error) {
    if (!(error instanceof PostsTimeout)) throw error;
    return blockPosts([], document, address, budget);
  }
  return blockPosts(blocks, document, address, budget);
}

export function shownPosts(document: Document, address: string, pattern: PostPattern | undefined, budget = new PostBudget(POST_NODES, POSTS_BUDGET_MS)): PagePosts | undefined {
  if (pattern !== undefined) {
    const taught = patternPosts(document, address, pattern, budget);
    if (taught !== undefined && taught.posts.length > 0) return taught;
  }
  return readPosts(document, address, { budget });
}
