// Finds the posts a page shows from the page's structure alone, with no
// knowledge of the site; hints (`hints.ts`) only refine fields. A post is a
// block that holds a time, the post's own address, its author, and its text.
//
// Each time (`timeOf`) grows into the block it belongs to, one ancestor at a
// time, until the next ancestor would hold another post: a sibling built like
// the block so far, a sibling with buttons of its own when the block has them
// too, or more than one other time. A nested block with buttons of its own, or
// a nested article with a control, is a post of its own (a reply); any other
// is part of the block it sits in (a quoted post).
//
// Navigation, banners, sidebars, composers, editable fields, dialogs, hidden
// parts, ads, and placeholders for posts that are gone give no posts.
import { all, attr, attributeNames, before, children, closest, contains, contentOf, isElement, matches, nameOf, nextOf, parentOf, previousOf, shownElement } from "./dom.ts";
import { actions, IGNORED_ATTRIBUTES, itemOf, profileOf, readFields, readMarks, timeOf, type Detected, type FieldOptions, type Mark, type Read } from "./fields.ts";
import type { SiteHints } from "./hints.ts";
import { PostsTimeout, type PostBudget } from "./types.ts";

export type { Detected } from "./fields.ts";
export { itemOf } from "./fields.ts";

const MOST_POSTS = 2_000;

const BOUNDS = 'html, body, main, [role="main"], [role="feed"], ul, ol';

interface Block {
  element: Element;
  mark: Mark;
  quote?: Element;
  listed: boolean;
}

export interface DetectOptions extends FieldOptions {
  hints?: SiteHints | undefined;
  budget: PostBudget;
  /** An element no block grows past, as when reading only what the page added. */
  within?: Element;
}

const testIdPrefix = (element: Element) => (attr(element, "data-testid") ?? "").replace(/[-_].*$/, "").replace(/\d+$/, "");

function shape(element: Element, levels = 2, top = true): string {
  const own = `${nameOf(element)}#${testIdPrefix(element)}${top ? `.${(attr(element, "class") ?? "").trim().split(/\s+/)[0] ?? ""}` : ""}`;
  if (levels === 0) return own;
  return `${own}(${children(element)
    .filter(isElement)
    .slice(0, 4)
    .map((child) => shape(child, levels - 1, false))
    .join(",")})`;
}

/** Whether `element` stands for a post by itself: an article, or a custom element that names an item's address. */
function isPostElement(element: Element, options: DetectOptions): boolean {
  const name = nameOf(element);
  if (name === "article" || attr(element, "role") === "article") return true;
  if (!name.includes("-")) return false;
  return attributeNames(element).some((attribute) => !IGNORED_ATTRIBUTES.has(attribute) && itemOf(attr(element, attribute), options) !== undefined);
}

class Layout {
  readonly #counts = new Map<Element, number>();
  readonly #shapes = new Map<Element, string>();
  readonly #buttons = new Map<Element, boolean>();

  constructor(marks: readonly Mark[]) {
    for (const mark of marks) for (let node: Element | null = mark.element; node !== null; node = parentOf(node)) this.#counts.set(node, (this.#counts.get(node) ?? 0) + 1);
  }

  count(element: Element): number {
    return this.#counts.get(element) ?? 0;
  }

  shape(element: Element): string {
    let found = this.#shapes.get(element);
    if (found === undefined) {
      found = shape(element);
      this.#shapes.set(element, found);
    }
    return found;
  }

  /** Whether `element` holds three controls or more, as a post's actions do. */
  buttons(element: Element): boolean {
    let found = this.#buttons.get(element);
    if (found === undefined) {
      found = actions(element) >= 3;
      this.#buttons.set(element, found);
    }
    return found;
  }
}

function* siblings(element: Element): Generator<Element> {
  let back = previousOf(element);
  let ahead = nextOf(element);
  while (back !== null || ahead !== null) {
    if (back !== null) {
      yield back;
      back = previousOf(back);
    }
    if (ahead !== null) {
      yield ahead;
      ahead = nextOf(ahead);
    }
  }
}

function nestedPosts(holder: Element, layout: Layout): number {
  let count = 0;
  for (const article of all(holder, 'article, [role="article"]')) {
    if (closest(parentOf(article) as Element, 'article, [role="article"]') === null || !contains(holder, closest(parentOf(article) as Element, 'article, [role="article"]') as Element)) count += layout.count(article);
  }
  return count;
}

/** Whether a sibling before `block` holds controls and no time, as the actions of a post `block` answers do. */
function answers(block: Element, layout: Layout): boolean {
  for (let sibling = previousOf(block); sibling !== null; sibling = previousOf(sibling)) if (layout.count(sibling) === 0 && layout.buttons(sibling)) return true;
  return false;
}

function grow(mark: Mark, layout: Layout, options: DetectOptions): Block {
  let block = mark.element;
  let quote: Element | undefined;
  let listed = false;
  if (isPostElement(block, options)) return { element: block, mark, listed };
  for (let parent = parentOf(block); parent !== null && !matches(parent, BOUNDS) && (options.within === undefined || contains(options.within, parent)); parent = parentOf(parent)) {
    options.budget.spend();
    let left = layout.count(parent) - layout.count(block);
    let stop = false;
    let found: Element | undefined;
    if (left > 0) {
      const own = layout.shape(block);
      const ownButtons = layout.buttons(block);
      const into = isPostElement(parent, options);
      for (const holder of siblings(block)) {
        const count = layout.count(holder);
        if (count === 0) continue;
        // Replies in articles of their own leave the article to its own time.
        if (into && nestedPosts(holder, layout) === count) {
          left -= count;
          if (left <= 0) break;
          continue;
        }
        options.budget.spend();
        left -= count;
        const buttons = layout.buttons(holder);
        if (layout.shape(holder) === own || (buttons && ownButtons)) {
          // Posts side by side are a list; a thread of them beside a post is not.
          listed = count === 1;
          stop = true;
        } else if (!buttons) {
          // One other time in a block without buttons of its own is a quoted post. More times, a second such block, or a block with buttons below another's buttons, as a reply sits, are other posts.
          if (count > 1 || found !== undefined || quote !== undefined || (ownButtons && answers(block, layout))) stop = true;
          found = holder;
        }
        if (stop || left <= 0) break;
      }
    }
    if (stop) break;
    if (found !== undefined) quote = found;
    block = parent;
    if (isPostElement(block, options)) break;
  }
  return { element: block, mark, ...(quote !== undefined && { quote }), listed };
}

function partial(step: () => void): boolean {
  try {
    step();
    return false;
  } catch (error) {
    if (error instanceof PostsTimeout) return true;
    throw error;
  }
}

/**
 * The posts under `root`, in document order. A read that runs out of budget
 * keeps the posts it read. Time stops each step only after its first result
 * (`PostBudget.progressed`), so a read that starts past its deadline still
 * gives its first post.
 */
export function detectPosts(root: Element, options: DetectOptions): Detected[] {
  const now = options.now ?? Date.now();
  let marks: Mark[] = [];
  const finding = options.budget.share(0.5);
  partial(() => {
    marks = readMarks(root, now, finding, true);
  });
  const layout = new Layout(marks);
  const groups = new Map<Element, Block[]>();
  const growing = options.budget.share(0.5);
  partial(() => {
    for (const mark of marks) {
      const block = grow(mark, layout, { ...options, budget: growing });
      groups.set(block.element, [...(groups.get(block.element) ?? []), block]);
      growing.progressed();
    }
  });
  // The quote starts after the quoting post's own words: go down through wrappers to the first text before its time that names no one.
  const narrow = (holder: Element): Element => {
    const mark = marks.find((item) => contains(holder, item.element))?.element;
    if (mark === undefined) return holder;
    const profile = (link: Element) => matches(link, "a[href]") && profileOf(attr(link, "href"), options.address) !== undefined;
    const names = (element: Element) => {
      const text = contentOf(element).replace(/\p{Cf}/gu, "").trim();
      return !/[\p{L}\p{N}]/u.test(text) || (text.length <= 80 && ([element, ...all(element, "a[href]")].some(profile) || /(?:^|\s)@[\p{L}\p{N}_.-]/u.test(text)));
    };
    for (let node = holder; !matches(node, 'article, [role="article"], [role="link"]'); ) {
      const inner = children(node).find((child): child is Element => isElement(child) && contains(child, mark));
      if (inner === undefined || inner === mark) return holder;
      for (let after = nextOf(inner); after !== null; after = nextOf(after)) if (/\p{L}/u.test(contentOf(after)) && actions(after) < 3) return node;
      for (let sibling = previousOf(inner); sibling !== null; sibling = previousOf(sibling)) if (!names(sibling)) return inner;
      node = inner;
    }
    return holder;
  };
  const blocks = new Map<Element, Block>();
  for (const [element, group] of groups) {
    // A block's own time is the shallowest that links to a post, else the shallowest. Another belongs to a quoted post or a line such as "boosted 2h".
    const linked = (item: Block) => {
      const link = closest(item.mark.element, "a[href]");
      return link !== null && itemOf(attr(link, "href"), options) !== undefined;
    };
    const own = group.reduce((best, item) => (linked(item) !== linked(best) ? (linked(item) ? item : best) : item.mark.depth < best.mark.depth ? item : best));
    let quote = own.quote;
    for (const other of group) {
      if (other === own || quote !== undefined) continue;
      let holder = other.mark.element;
      for (let parent = parentOf(holder); parent !== null && parent !== element && !contains(parent, own.mark.element); parent = parentOf(parent)) holder = parent;
      if (!contains(holder, own.mark.element)) quote = holder;
    }
    if (quote !== undefined) quote = narrow(quote);
    blocks.set(element, { ...own, ...(quote !== undefined && { quote }), listed: group.some((item) => item.listed) });
  }
  const enclosing = (element: Element) => {
    for (let node = parentOf(element); node !== null; node = parentOf(node)) {
      const block = blocks.get(node);
      if (block !== undefined) return block;
    }
    return undefined;
  };
  const nested = new Map<Element, Element[]>();
  const posts: Block[] = [];
  for (const block of blocks.values()) {
    const outer = enclosing(block.element);
    if (outer !== undefined && !layout.buttons(block.element) && !(isPostElement(block.element, options) && actions(block.element) > 0)) {
      if (outer.quote === undefined) outer.quote = narrow(block.element);
      continue;
    }
    posts.push(block);
    for (let node = outer; node !== undefined; node = enclosing(node.element)) nested.set(node.element, [...(nested.get(node.element) ?? []), block.element]);
  }
  posts.sort((a, b) => (before(a.element, b.element) ? -1 : 1));
  const read: Read[] = [];
  const clipping = new Map<Element, boolean>();
  partial(() => {
    for (const block of posts) {
      if (read.length >= MOST_POSTS) break;
      options.budget.spend(10);
      if (!shownElement(block.element, clipping)) continue;
      const post = readFields(block.element, {
        ...options,
        now,
        skip: nested.get(block.element) ?? [],
        time: block.mark,
        ...(block.quote !== undefined && { quote: block.quote }),
        listed: block.listed,
        keepGone: true,
      });
      if (post !== undefined) {
        read.push(post);
        options.budget.progressed();
      }
      // What a placeholder holds as a quote is a reply to the post that is gone.
      if (post?.gone === true && block.quote !== undefined) {
        const inner = readFields(block.quote, { ...options, now, skip: [], listed: block.listed, keepGone: true });
        if (inner !== undefined) read.push(inner);
      }
    }
  });
  // A post inside another that names only the other's address, as a comment inside its post can, has no address of its own.
  const byAddress = new Map<string, Read[]>();
  for (const post of read) if (post.permalink !== undefined) byAddress.set(post.permalink, [...(byAddress.get(post.permalink) ?? []), post]);
  for (const same of byAddress.values()) for (const post of same) if (same.some((other) => other !== post && contains(other.container, post.container))) delete post.permalink;
  // A post's own page shows the post without a link to itself.
  const page = itemOf(options.address, options);
  if (page !== undefined && !read.some((post) => post.permalink === page.permalink)) {
    const shown = read.find((post) => post.permalink === undefined && post.gone !== true);
    if (shown !== undefined) {
      shown.permalink = page.permalink;
      const stamped = options.hints?.idTime?.(page.id);
      if (stamped !== undefined) shown.published = stamped;
    }
  }
  return link(read, root, now, page?.permalink);
}

const DEPTH = "[depth], [indent], [level], [data-depth], [data-indent], [data-level], [style*='margin-left'], [style*='padding-left']";

/** How deep `container` sits in a thread the page indents: a depth attribute's value, or an inline left margin in pixels. */
function depthOf(container: Element, nested: readonly Element[]): { kind: string; value: number } | undefined {
  for (const element of [container, ...all(container, DEPTH)]) {
    if (element !== container && nested.some((other) => other !== container && contains(other, element) && contains(container, other))) continue;
    for (const name of ["depth", "indent", "level", "data-depth", "data-indent", "data-level"]) {
      const value = attr(element, name);
      if (value !== null && /^\d{1,3}$/.test(value.trim())) return { kind: name, value: Number(value) };
    }
    const margin = /(?:^|;)\s*(margin-left|padding-left)\s*:\s*(\d{1,4})px/i.exec(attr(element, "style") ?? "");
    if (margin !== null) return { kind: (margin[1] as string).toLowerCase(), value: Number(margin[2]) };
  }
  return undefined;
}

const idsOf = (element: Element) => attributeNames(element).flatMap((name) => {
  const value = attr(element, name);
  return value !== null && value.length > 0 && value.length <= 128 ? [value] : [];
});

function link(read: readonly Read[], root: Element, now: number, page: string | undefined): Detected[] {
  let found: Map<string, Element> | undefined;
  const anchors = () => {
    if (found === undefined) {
      found = new Map();
      for (const element of all(root, "[id], a[name]")) {
        for (const value of [attr(element, "id"), attr(element, "name")]) if (value !== null && !found.has(value)) found.set(value, element);
      }
    }
    return found;
  };
  const titles = new Map<string, number>();
  for (const post of read) if (post.title !== undefined) titles.set(post.title, (titles.get(post.title) ?? 0) + 1);
  const byId = new Map<string, Read>();
  for (const post of read) for (const id of [...idsOf(post.container), ...(post.owner === undefined ? [] : idsOf(post.owner))]) if (!byId.has(id)) byId.set(id, post);
  const containers = read.map((post) => post.container);
  const depths = read.map((post) => (post.owner === undefined ? undefined : depthOf(post.owner, [])) ?? depthOf(post.container, containers));
  // A post the page indents answers the nearest post before it indented less, or, at the top, the post the page is for.
  const indented = (index: number): Read | undefined => {
    const depth = depths[index];
    if (depth === undefined) return undefined;
    for (let i = index - 1; i >= 0; i--) {
      const other = depths[i];
      if (other?.kind === depth.kind && other.value < depth.value) return read[i]?.gone === true ? undefined : read[i];
    }
    const top = read.find((post) => page !== undefined && post.permalink === page);
    return top !== undefined && read.indexOf(top) < index ? top : undefined;
  };
  // A reply the page nests in a list of children right after its parent's own part, two levels or more above the reply; a post's peers sit closer.
  const beside = (container: Element): Read | undefined => {
    for (let node = parentOf(container), steps = 0; node !== null && steps < 4; node = parentOf(node), steps++) {
      if (steps < 2) continue;
      const previous = previousOf(node);
      const found = previous === null ? undefined : read.find((other) => other.container === previous);
      if (found !== undefined) return found.gone === true ? undefined : found;
    }
    return undefined;
  };
  // An anchor outside every post marks the start of the first post after it in the block two levels up.
  const after = (target: Element): Read | undefined => {
    const block = parentOf(target) === null ? null : parentOf(parentOf(target) as Element);
    return block === null ? undefined : read.find((other) => contains(block, other.container) && before(target, other.container));
  };
  const holder = (element: Element) => read.filter((post) => contains(post.container, element)).reduce<Read | undefined>((inner, post) => (inner === undefined || contains(inner.container, post.container) ? post : inner), undefined);
  return read.flatMap((post, index) => {
    if (post.gone === true) return [];
    const { title, body, parent, owner, ...detected } = post;
    void owner;
    if (title !== undefined && (titles.get(title) ?? 0) > 1) {
      if (body === undefined) delete detected.text;
      else detected.text = body;
    }
    if (detected.replyTo === undefined) {
      let answered: Read | undefined;
      if (parent?.anchor !== undefined) {
        const target = anchors().get(parent.anchor);
        // An anchor that holds a time stands for a post; one that doesn't marks a place in the post that holds it.
        if (target !== undefined) answered = all(target, "*").some((element) => timeOf(element, now) !== undefined) ? read.find((other) => contains(target, other.container)) : (holder(target) ?? after(target));
        if (answered === post) answered = undefined;
      } else if (parent?.permalink !== undefined) {
        answered = read.find((other) => other.permalink === parent.permalink);
        if (answered === undefined) detected.replyTo = { permalink: parent.permalink };
      } else if (parent?.id !== undefined) {
        answered = byId.get(parent.id);
        if (answered === post) answered = undefined;
      }
      // When the page names a parent it doesn't show, the post it sits in isn't the parent.
      if (parent === undefined) answered = (parentOf(post.container) === null ? undefined : holder(parentOf(post.container) as Element)) ?? beside(post.container) ?? indented(index);
      if (answered !== undefined && answered.author.handle !== "") detected.replyTo = { handle: answered.author.handle };
    }
    return [detected];
  });
}
