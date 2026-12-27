// Injected into the top frame of the tab where the user chose "Show bkmrk a
// post". It installs `PICKER`, which the background's next injection calls. A
// click chooses the repeated block under the pointer and every block built like
// it (`lib/post-patterns.ts`); the popup drives it over a `PICK_PORT` port.
// The picker acts only on the user's own input (`isTrusted`), listens to no
// message from the page, keeps its outlines in a closed shadow root, and hides
// the clicks it takes from the page. It covers frames, whose posts it can't read.
import { normalizeAddress } from "@bkmrk/core/address";
import type { Browser } from "wxt/browser";
import { PageBar, pickingStatus, SAVING } from "../lib/page-bar.ts";
import { sendPosts } from "../lib/page-posts.ts";
import { servePopup, tellBackground } from "../lib/page-session.ts";
import { blockPosts, choicesAt, firstChoice, pointedChoice, type Choice } from "../lib/post-patterns.ts";
import { rootOf } from "../lib/posts/dom.ts";
import type { PostCandidate } from "../lib/posts/types.ts";
import { PICK_PORT, PICKER, type PickState, type SessionCommand, type SessionReply } from "../lib/posts-protocol.ts";
import { isPostSaveOptions, type PostSaveOptions } from "../lib/protocol.ts";

const ADDRESS_MS = 500;
const OUTLINES = 400;
const FRAMES = 100;

const rectOf = (element: Element): DOMRect => Element.prototype.getBoundingClientRect.call(element);

class Picker {
  readonly #options: PostSaveOptions;
  readonly #bar = new PageBar();
  readonly #start = document.URL;
  readonly #point: HTMLElement;
  readonly #around: HTMLElement;
  readonly #outlines: HTMLElement[] = [];
  readonly #shields: HTMLElement[] = [];
  readonly #listeners: [string, (event: Event) => void][] = [];
  readonly #ports = new Set<Browser.runtime.Port>();
  readonly #ends: (() => void)[] = [];
  #pending: Element | undefined;
  #pointed: Element | undefined;
  #pointedChoice: Element | undefined;
  #framed = false;
  #choices: Choice[] = [];
  #index = 0;
  #posts: PostCandidate[] = [];
  #frame = 0;
  #running = true;
  #saving = false;
  #missed = false;

  constructor(options: PostSaveOptions) {
    this.#options = options;
    this.#point = this.#box("box point");
    this.#around = this.#box("box around");
    this.#listen("pointermove", (event) => this.#pointAt(event));
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "auxclick", "dblclick", "contextmenu"]) this.#listen(type, (event) => this.#hold(event));
    this.#listen("click", (event) => this.#click(event));
    this.#listen("keydown", (event) => this.#key(event as KeyboardEvent));
    this.#listen("scroll", () => this.#redraw());
    this.#listen("resize", () => this.#redraw());
    const watch = setInterval(() => {
      if (document.URL !== this.#start) this.#end();
    }, ADDRESS_MS);
    const hide = () => this.#end();
    addEventListener("pagehide", hide, { once: true });
    this.#ends.push(
      () => clearInterval(watch),
      () => removeEventListener("pagehide", hide),
      servePopup(PICK_PORT, (port) => this.#serve(port)),
    );
    this.#shown();
    this.#redraw();
  }

  get running(): boolean {
    return this.#running;
  }

  #listen(type: string, listener: (event: Event) => void): void {
    this.#listeners.push([type, listener]);
    addEventListener(type, listener, { capture: true });
  }

  #box(className: string): HTMLElement {
    const box = document.createElement("div");
    box.className = className;
    box.hidden = true;
    this.#bar.root.append(box);
    return box;
  }

  /** `undefined` for bkmrk's own elements, events the page made, and nodes that aren't elements. */
  #aim(event: Event): Element | undefined {
    if (!event.isTrusted || !this.#running || this.#saving || this.#bar.holds(event.target)) return undefined;
    return event.target instanceof Element ? event.target : undefined;
  }

  #hold(event: Event): void {
    if (!event.isTrusted || !this.#running) return;
    if (this.#aim(event) === undefined && !this.#bar.holds(event.target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  #pointAt(event: Event): void {
    if (!event.isTrusted || !this.#running) return;
    const framed = this.#bar.holds(event.target);
    if (framed !== this.#framed) {
      this.#framed = framed;
      this.#shown();
    }
    const element = this.#aim(event);
    if (element === undefined || element === this.#pending) return;
    this.#pending = element;
    this.#redraw();
  }

  #click(event: Event): void {
    if (event.isTrusted && this.#running && this.#bar.holds(event.target)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const element = this.#aim(event);
    if (element === undefined) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const root = rootOf(document);
    this.#choices = root === null ? [] : choicesAt(element, root);
    this.#missed = this.#choices.length === 0;
    if (this.#missed) {
      this.#posts = [];
      this.#shown();
      this.#redraw();
      return;
    }
    this.#choose(firstChoice(this.#choices));
  }

  #key(event: KeyboardEvent): void {
    if (!event.isTrusted || !this.#running || this.#saving || event.key !== "Escape") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.#end();
  }

  #move(step: number): void {
    const index = this.#index + step;
    if (index >= 0 && index < this.#choices.length) this.#choose(index);
  }

  #choose(index: number): void {
    this.#index = index;
    const { blocks } = this.#choices[index] as Choice;
    let posts: PostCandidate[] = [];
    try {
      posts = blockPosts(blocks, document, document.URL)?.posts ?? [];
    } catch {
      // Blocks the reader can't read give no posts.
    }
    // Save sends the posts as they were when the user chose them.
    this.#posts = posts;
    this.#shown();
    this.#redraw();
  }

  #view(): PickState {
    const choice = this.#choices[this.#index];
    return {
      type: "state",
      ...(choice !== undefined && {
        chosen: { blocks: choice.blocks.length, posts: this.#posts.length, index: this.#index, wider: this.#index < this.#choices.length - 1, narrower: this.#index > 0 },
      }),
      ...(this.#missed && { missed: true }),
      options: this.#options,
    };
  }

  #shown(): void {
    if (!this.#running) return;
    const view = this.#view();
    this.#bar.status = pickingStatus(view.chosen, this.#framed, this.#missed);
    for (const port of this.#ports) port.postMessage(view);
  }

  #redraw(): void {
    if (this.#frame !== 0) return;
    this.#frame = requestAnimationFrame(() => {
      this.#frame = 0;
      if (!this.#running) return;
      if (this.#pending !== this.#pointed) {
        this.#pointed = this.#pending;
        const root = rootOf(document);
        this.#pointedChoice = root === null || this.#pointed === undefined ? undefined : pointedChoice(this.#pointed, root)?.block;
      }
      this.#bar.show();
      const chosen = this.#choices[this.#index]?.blocks ?? [];
      this.#place(this.#point, chosen.length === 0 ? this.#pointed : undefined);
      this.#place(this.#around, chosen.length === 0 ? this.#pointedChoice : undefined);
      const shown = chosen.filter((block) => {
        const rect = rectOf(block);
        return rect.bottom > 0 && rect.top < innerHeight;
      });
      while (this.#outlines.length < Math.min(shown.length, OUTLINES)) this.#outlines.push(this.#box("box chosen"));
      this.#outlines.forEach((outline, i) => this.#place(outline, shown[i]));
      this.#cover();
    });
  }

  /** Covers frames, so the picker's clicks never reach a page inside one. */
  #cover(): void {
    const frames: Element[] = [];
    for (const tag of ["iframe", "frame", "embed", "object"])
      for (const frame of document.getElementsByTagName(tag)) {
        if (frames.length >= FRAMES) break;
        const rect = rectOf(frame);
        if (rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight) frames.push(frame);
      }
    while (this.#shields.length < frames.length) this.#shields.push(this.#box("shield"));
    this.#shields.forEach((shield, i) => this.#place(shield, frames[i]));
  }

  #place(box: HTMLElement, element: Element | undefined): void {
    box.hidden = element === undefined;
    if (element === undefined) return;
    const rect = rectOf(element);
    box.style.left = `${rect.left}px`;
    box.style.top = `${rect.top}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;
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
    else if (message?.type === "wider") this.#move(1);
    else if (message?.type === "narrower") this.#move(-1);
    if (message?.type !== "save") return;
    const { count, index, key, options } = message;
    const choice = this.#choices[this.#index];
    if (choice === undefined || index !== this.#index || count !== this.#posts.length || count === 0 || typeof key !== "string" || !isPostSaveOptions(options)) {
      reply(port, { type: "changed" });
      return;
    }
    this.#saving = true;
    this.#bar.status = SAVING;
    const result = await sendPosts(this.#posts, { ...options, pattern: choice.pattern, key });
    this.#saving = false;
    if (result === undefined) {
      reply(port, { type: "failed" });
      this.#shown();
      return;
    }
    reply(port, { type: "saved", result });
    this.#stop();
  }

  #stop(): void {
    this.#running = false;
    for (const [type, listener] of this.#listeners) removeEventListener(type, listener, { capture: true });
    for (const end of this.#ends) end();
    cancelAnimationFrame(this.#frame);
    this.#bar.remove();
    for (const port of this.#ports) port.disconnect();
  }

  #end(): void {
    if (!this.#running || this.#saving) return;
    this.#stop();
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
  if (Object.getOwnPropertyDescriptor(globalThis, PICKER) !== undefined) return;
  let picker: Picker | undefined;
  const start = (expected: string, options: PostSaveOptions): boolean => {
    if (normalizeAddress(document.URL) !== expected) return false;
    if (picker?.running !== true) picker = new Picker(options);
    return true;
  };
  Object.defineProperty(globalThis, PICKER, { value: start, configurable: true });
});
