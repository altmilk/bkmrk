import type { PostSite } from "@bkmrk/core/posts";

/** A post as read from the page, before the background checks it with `prepareDetails`. */
export interface PostCandidate {
  site: PostSite;
  author: { name?: string; handle: string };
  text?: string;
  truncated?: true;
  published?: number;
  permalink: string;
  quoted?: { author?: { name?: string; handle?: string }; text?: string; permalink?: string };
  replyTo?: { handle?: string; permalink?: string };
  counts?: { replies?: number; reposts?: number; likes?: number; views?: number };
  media?: { images?: number; videos?: number; alt?: string[] };
  lang?: string;
}

export class PostsTimeout extends Error {}

/** Nodes a read may visit past its deadline before it makes progress, so a page whose thread stalled still gives its first post. */
export const PROGRESS_NODES = 20_000;

/** The hard limit on a read's time, as a multiple of its deadline, whatever its progress. */
export const LIMIT_FACTOR = 4;

/**
 * What one read of a page's posts may spend, in nodes and milliseconds. The
 * deadline stops a read only after it made progress or visited
 * `PROGRESS_NODES` nodes, counted across all shares; `limitMs` always stops it.
 */
export class PostBudget {
  #nodes: number;
  readonly #deadline: number;
  readonly #parent: PostBudget | undefined;
  readonly #read: PostBudget;
  readonly #clock: () => number;
  #spent = false;
  #progressed = false;
  // Used only on the root budget.
  #visited = 0;
  readonly #limit: number;

  constructor(nodes: number, ms: number, parent?: PostBudget, clock: () => number = parent === undefined ? () => performance.now() : parent.#clock, limitMs = LIMIT_FACTOR * ms) {
    this.#nodes = nodes;
    this.#clock = clock;
    const now = clock();
    this.#deadline = now + ms;
    this.#parent = parent;
    this.#read = parent === undefined ? this : parent.#read;
    this.#limit = parent === undefined ? now + limitMs : parent.#limit;
  }

  spend(count = 1): void {
    this.#read.#visited += count;
    const now = this.#clock();
    if (now > this.#limit) {
      this.#exhaust();
      throw new PostsTimeout("the read of the page's posts ran past its limit");
    }
    this.#charge(count, now);
  }

  /** Marks that this part of the read found something, so its deadline applies from here on. On the root budget, that the read gave a post. */
  progressed(): void {
    this.#progressed = true;
  }

  #charge(count: number, now: number): void {
    this.#nodes -= count;
    if (this.#parent !== undefined) this.#parent.#charge(count, now);
    const read = this.#read;
    const timed = this.#progressed || read.#progressed || read.#visited > PROGRESS_NODES;
    if (this.#nodes < 0 || (timed && now > this.#deadline)) {
      this.#exhaust();
      throw new PostsTimeout("the read of the page's posts ran out of budget");
    }
  }

  get spent(): boolean {
    return this.#spent;
  }

  #exhaust(): void {
    this.#spent = true;
    if (this.#parent !== undefined) this.#parent.#exhaust();
  }

  /** A budget of `fraction` of what is left, which also spends from this one. */
  share(fraction: number): PostBudget {
    return new PostBudget(Math.floor(Math.max(0, this.#nodes) * fraction), Math.max(0, this.#deadline - this.#clock()) * fraction, this);
  }
}
