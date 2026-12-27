// Injected into the top frame of the tab where the user chose "Keep collecting
// as I scroll". It installs `COLLECTOR`, which the background's next injection
// calls. It holds each post once in memory as the user scrolls; bkmrk itself
// never scrolls, clicks, or loads anything. The popup drives it over a
// `COLLECT_PORT` port. Collecting pauses while the page's address leaves the
// origin and path it started on. The collector listens to no message from the
// page, and the page can't read or drive the status line.
import type { PostPattern } from "@bkmrk/core/patterns";
import { normalizeAddress } from "@bkmrk/core/address";
import type { Browser } from "wxt/browser";
import { collectingStatus, PageBar, SAVING } from "../lib/page-bar.ts";
import { sendPosts } from "../lib/page-posts.ts";
import { servePopup, tellBackground } from "../lib/page-session.ts";
import { collectAdded, PostCollection } from "../lib/post-collect.ts";
import { COLLECT_PORT, COLLECTOR, type CollectState, type SessionCommand, type SessionReply } from "../lib/posts-protocol.ts";
import { isPostSaveOptions, type PostSaveOptions } from "../lib/protocol.ts";

const COLLECT_MS = 30 * 60_000;
const ADDRESS_MS = 500;
const COUNT_MS = 1_000;

function place(address: string): string {
  const url = new URL(address);
  return url.origin + url.pathname;
}

class Collector {
  readonly #options: PostSaveOptions;
  readonly #start = place(document.URL);
  readonly #collection: PostCollection;
  readonly #bar = new PageBar();
  readonly #ports = new Set<Browser.runtime.Port>();
  readonly #ends: (() => void)[] = [];
  #stop: (() => void) | undefined;
  #state: CollectState["state"] = "running";
  #running = true;
  #saving = false;
  #told = -1;
  #telling: ReturnType<typeof setTimeout> | undefined;

  constructor(options: PostSaveOptions, pattern: PostPattern | undefined) {
    this.#options = options;
    this.#collection = new PostCollection(document, pattern);
    this.#read();
    const watch = setInterval(() => this.#follow(), ADDRESS_MS);
    const timer = setTimeout(() => this.#halt(), COLLECT_MS);
    const key = (event: KeyboardEvent) => {
      if (event.isTrusted && event.key === "Escape") this.#end();
    };
    const hide = () => this.#unload();
    addEventListener("keydown", key, { capture: true });
    addEventListener("pagehide", hide, { once: true });
    this.#ends.push(
      () => clearInterval(watch),
      () => clearTimeout(timer),
      () => removeEventListener("keydown", key, { capture: true }),
      () => removeEventListener("pagehide", hide),
      servePopup(COLLECT_PORT, (port) => this.#serve(port)),
    );
  }

  get running(): boolean {
    return this.#running;
  }

  #read(): void {
    try {
      this.#collection.readAll();
    } catch {
      // A failed read still leaves the posts the page adds later.
    }
    this.#stop = collectAdded(document, this.#collection, () => this.#changed());
    if (this.#collection.full) this.#halt();
    this.#changed();
  }

  #follow(): void {
    if (this.#state === "stopped" || this.#saving) return;
    const here = place(document.URL) === this.#start;
    if (this.#state === "running" && !here) {
      this.#stop?.();
      this.#state = "paused";
      this.#changed();
    } else if (this.#state === "paused" && here) {
      this.#state = "running";
      this.#read();
    }
  }

  #halt(): void {
    if (!this.#running || this.#state === "stopped") return;
    this.#stop?.();
    this.#state = "stopped";
    this.#changed();
  }

  #view(): CollectState {
    return { type: "state", count: this.#collection.posts.size, state: this.#state, options: this.#options };
  }

  #changed(): void {
    if (!this.#running) return;
    if (this.#collection.full && this.#state === "running") {
      this.#halt();
      return;
    }
    const view = this.#view();
    this.#bar.show();
    this.#bar.status = collectingStatus(view.count, view.state);
    for (const port of this.#ports) port.postMessage(view);
    this.#tell();
  }

  #tell(): void {
    if (this.#telling !== undefined) return;
    const count = this.#collection.posts.size;
    if (count === this.#told) return;
    this.#told = count;
    tellBackground({ type: "postSessionEvent", event: "count", count });
    this.#telling = setTimeout(() => {
      this.#telling = undefined;
      if (this.#running) this.#tell();
    }, COUNT_MS);
  }

  #serve(port: Browser.runtime.Port): void {
    if (!this.#running) {
      port.disconnect();
      return;
    }
    this.#ports.add(port);
    port.onDisconnect.addListener(() => this.#ports.delete(port));
    port.onMessage.addListener((message: SessionCommand) => void this.#command(port, message));
    port.postMessage(this.#view());
  }

  async #command(port: Browser.runtime.Port, message: SessionCommand): Promise<void> {
    if (!this.#running || this.#saving) return;
    if (message?.type === "cancel") this.#end();
    if (message?.type !== "save") return;
    const { count, key, options } = message;
    // Saves exactly what the popup showed: the first `count` posts, in the order they were read.
    if (!Number.isSafeInteger(count) || count < 1 || count > this.#collection.posts.size || typeof key !== "string" || !isPostSaveOptions(options)) {
      reply(port, { type: "changed" });
      return;
    }
    this.#saving = true;
    this.#stop?.();
    this.#bar.status = SAVING;
    const posts = [...this.#collection.posts.values()].slice(0, count);
    const result = await sendPosts(posts, { ...options, key });
    this.#saving = false;
    if (result === undefined) {
      reply(port, { type: "failed" });
      if (this.#state === "running") this.#read();
      else this.#changed();
      return;
    }
    reply(port, { type: "saved", result });
    this.#finish();
  }

  #finish(): void {
    this.#running = false;
    this.#stop?.();
    for (const end of this.#ends) end();
    clearTimeout(this.#telling);
    this.#collection.posts.clear();
    this.#bar.remove();
    for (const port of this.#ports) port.disconnect();
  }

  /** Drops the posts as the page unloads. The tab's session stays when posts were held, so the popup can say they were dropped. */
  #unload(): void {
    if (!this.#running) return;
    const held = this.#collection.posts.size;
    this.#finish();
    if (held === 0) tellBackground({ type: "postSessionEvent", event: "ended" });
  }

  #end(): void {
    if (!this.#running || this.#saving) return;
    this.#finish();
    tellBackground({ type: "postSessionEvent", event: "ended" });
  }
}

function reply(port: Browser.runtime.Port, message: SessionReply): void {
  try {
    port.postMessage(message);
  } catch {
    // The popup may have closed; the toolbar button shows the outcome.
  }
}

export default defineUnlistedScript(() => {
  if (Object.getOwnPropertyDescriptor(globalThis, COLLECTOR) !== undefined) return;
  let collector: Collector | undefined;
  const start = (expected: string, options: PostSaveOptions, pattern: PostPattern | null): boolean => {
    if (normalizeAddress(document.URL) !== expected) return false;
    if (collector?.running !== true) collector = new Collector(options, pattern ?? undefined);
    return true;
  };
  Object.defineProperty(globalThis, COLLECTOR, { value: start, configurable: true });
});
