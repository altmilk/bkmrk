// Collecting posts as the page adds them: one read of the whole page, then
// reads of only what a `MutationObserver` reports, a few milliseconds at a
// time, so a timeline that keeps every post it loaded costs only what it
// adds. An added element is read by the blocks of a known kind (`patternOf`)
// around or inside it.
import { pathSelector, type PostPattern } from "@bkmrk/core/patterns";
import { blockPosts, patternBlocks, patternOf } from "./post-patterns.ts";
import { all, children, connected, contains, isElement, matches, parentOf, rootOf, sizeOf } from "./posts/dom.ts";
import { heldPosts, MAX_POSTS, POST_NODES, POSTS_BUDGET_MS } from "./posts/index.ts";
import { PostBudget, PostsTimeout, type PostCandidate } from "./posts/types.ts";

export const SLICE_MS = 8;
/** The most elements an added block may hold to be read as one; a larger one is read by the blocks inside it. */
const BLOCK_ELEMENTS = 3_000;
/** How many levels above the nearest block of a known kind an added element's block may sit, as a post sits around the post it quotes. */
const OUTER_LEVELS = 8;
/** How many times a block is read when its reads run out of time, each with twice the time of the last, from `MIN_READ_MS`. */
const READ_TRIES = 4;
const MIN_READ_MS = 4;

export class PostCollection {
  readonly posts = new Map<string, PostCandidate>();
  readonly #document: Document;
  readonly #pattern: PostPattern | undefined;
  readonly #address: () => string;
  readonly now: () => number;
  #taught = false;
  readonly #kinds = new Set<string>();
  #selector = "";
  /** Containers already read: what the page adds inside them is part of a post already held. */
  readonly #read = new WeakSet<Element>();
  #added: Node[] = [];
  #next = 0;
  readonly #roots: Element[] = [];
  readonly #tries = new WeakMap<Element, number>();

  /** `address` is called at each read, since the page can navigate in place. */
  constructor(document: Document, pattern: PostPattern | undefined, address: () => string = () => document.URL, now: () => number = () => performance.now()) {
    this.#document = document;
    this.#pattern = pattern;
    this.#address = address;
    this.now = now;
  }

  get full(): boolean {
    return this.posts.size >= MAX_POSTS;
  }

  get waiting(): boolean {
    return this.#next < this.#added.length || this.#roots.length > 0;
  }

  readAll(): void {
    const root = rootOf(this.#document);
    if (root === null) return;
    const address = this.#address();
    // A page that keeps every post it loaded grows past the node limit; the time limit alone bounds the read.
    const budget = new PostBudget(Number.POSITIVE_INFINITY, POSTS_BUDGET_MS, undefined, this.now);
    try {
      if (this.#pattern !== undefined) {
        const blocks = patternBlocks(root, this.#pattern, budget);
        const read = blockPosts(blocks, this.#document, address, budget)?.posts ?? [];
        if (read.length > 0) {
          this.#taught = true;
          this.#learn(pathSelector(this.#pattern.path));
          for (const block of blocks) this.#read.add(block);
          this.#hold(read);
          return;
        }
      }
      const read = heldPosts(this.#document, address, { budget })?.posts ?? [];
      for (const { container } of read) {
        this.#learn(pathSelector(patternOf(container).path));
        this.#read.add(container);
      }
      this.#hold(read.map((each) => each.post));
    } catch (error) {
      if (!(error instanceof PostsTimeout)) throw error;
    }
  }

  note(records: readonly MutationRecord[]): void {
    if (this.full) return;
    for (const record of records) for (let i = 0; i < record.addedNodes.length; i++) this.#added.push(record.addedNodes[i] as Node);
  }

  /** Reads what the page added until `deadline`, at least one element or block; returns whether some is left. */
  work(deadline: number): boolean {
    const address = this.#address();
    let steps = 0;
    while (!this.full && (steps++ === 0 || this.now() < deadline)) {
      if (this.#next < this.#added.length) {
        this.#place(this.#added[this.#next++] as Node);
        if (this.#next === this.#added.length) {
          this.#added = [];
          this.#next = 0;
        }
        continue;
      }
      const root = this.#roots.shift();
      if (root === undefined) break;
      if (!connected(root) || this.#within(root)) continue;
      this.#readRoot(root, address, deadline);
    }
    if (this.full) {
      this.#added = [];
      this.#next = 0;
      this.#roots.length = 0;
    }
    return this.waiting;
  }

  #learn(selector: string): void {
    if (this.#kinds.has(selector)) return;
    const root = rootOf(this.#document);
    try {
      // A selector the page's engine can't read names no kind.
      if (root !== null) matches(root, selector);
    } catch {
      return;
    }
    this.#kinds.add(selector);
    this.#selector = [...this.#kinds].join(", ");
  }

  #hold(posts: readonly PostCandidate[]): void {
    for (const post of posts) {
      if (this.full) break;
      if (!this.posts.has(post.permalink)) this.posts.set(post.permalink, post);
    }
  }

  #within(element: Element): boolean {
    for (let node: Element | null = element; node !== null; node = parentOf(node)) if (this.#read.has(node)) return true;
    return false;
  }

  #place(node: Node): void {
    if (!isElement(node) || !connected(node) || this.#within(node)) return;
    if (this.#selector !== "") {
      const block = this.#blockAround(node);
      if (block !== undefined) {
        this.#roots.push(block);
        return;
      }
      const inner = all(node, this.#selector);
      if (inner.length > 0) {
        let last: Element | undefined;
        for (const each of inner) {
          // In document order, a block inside an earlier one is inside the last one kept.
          if (last !== undefined && contains(last, each)) continue;
          this.#roots.push(each);
          last = each;
        }
        return;
      }
    }
    if (this.#taught || all(node, "a[href]").length === 0) return;
    if (sizeOf(node) > BLOCK_ELEMENTS) {
      for (const child of children(node)) if (isElement(child)) this.#added.push(child);
      return;
    }
    this.#roots.push(node);
  }

  /** The outermost block of a known kind within `OUTER_LEVELS` of the nearest that holds no more than `BLOCK_ELEMENTS` elements. */
  #blockAround(element: Element): Element | undefined {
    let found: Element | undefined;
    let levels = 0;
    for (let node: Element | null = element; node !== null && (found === undefined || levels < OUTER_LEVELS); node = parentOf(node)) {
      if (found !== undefined) levels++;
      if (!matches(node, this.#selector)) continue;
      if (found !== undefined && sizeOf(node) > BLOCK_ELEMENTS) break;
      found = node;
      levels = 0;
    }
    return found;
  }

  #readRoot(root: Element, address: string, deadline: number): void {
    // At least a few milliseconds, so a block that starts late in a slice still reads whole, and more after each read that ran out of time.
    const tries = this.#tries.get(root) ?? 0;
    const budget = new PostBudget(POST_NODES, Math.max(MIN_READ_MS << tries, deadline - this.now()), undefined, this.now);
    try {
      if (this.#taught) {
        this.#hold(blockPosts([root], this.#document, address, budget)?.posts ?? []);
        if (!budget.spent) this.#read.add(root);
      } else {
        const read = heldPosts(this.#document, address, { budget }, root)?.posts ?? [];
        for (const { container } of read) {
          this.#learn(pathSelector(patternOf(container).path));
          this.#read.add(container);
        }
        this.#hold(read.map((each) => each.post));
        if (read.length > 0 && !budget.spent) this.#read.add(root);
      }
    } catch (error) {
      if (!(error instanceof PostsTimeout)) throw error;
    }
    if (budget.spent && tries + 1 < READ_TRIES) {
      this.#tries.set(root, tries + 1);
      this.#roots.push(root);
    }
  }
}

export function collectAdded(document: Document, collection: PostCollection, changed: () => void): () => void {
  let pending = false;
  let stopped = false;
  const idle = (run: (deadline: number) => void) => {
    if (typeof requestIdleCallback === "function") requestIdleCallback((deadline) => run(collection.now() + Math.max(1, Math.min(SLICE_MS, deadline.timeRemaining()))), { timeout: 1_000 });
    else setTimeout(() => run(collection.now() + SLICE_MS), 50);
  };
  const slice = (deadline: number) => {
    if (stopped) return;
    const before = collection.posts.size;
    const more = collection.work(deadline);
    if (collection.posts.size !== before) changed();
    if (collection.full) observer.disconnect();
    if (more && !collection.full) idle(slice);
    else pending = false;
  };
  const observer = new MutationObserver((records) => {
    collection.note(records);
    if (pending || stopped) return;
    pending = true;
    // The first slice runs at once, before a page that swaps its rows can take these out again; the rest waits for idle time.
    slice(collection.now() + SLICE_MS);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  return () => {
    stopped = true;
    observer.disconnect();
  };
}
