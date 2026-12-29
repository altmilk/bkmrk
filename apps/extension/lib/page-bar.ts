// The status line bkmrk shows inside a web page while it collects posts or
// learns what a post looks like, and the picker's outlines and frame covers,
// all in a closed shadow root. The root isn't a secrecy boundary: the page
// can still find the words, for instance with `window.find`, so they name
// nothing from the user's library. The page may also hide or cover the line,
// so every decision is made in the popup. It loads nothing and uses only
// generic font families, which a page's `@font-face` rules can't replace.

import type { CollectState } from "./posts-protocol.ts";

/** `count` is set in bold, `key` as a key cap. */
export type StatusPart = string | { count: number } | { key: string };

export type Status = StatusPart[][];

const TO_SAVE = "click the toolbar button to save";

export function collectingStatus(count: number, state: CollectState["state"]): Status {
  if (state === "paused") return [["paused"], [{ count }]];
  if (state === "stopped") return [["stopped"], [{ count }], [TO_SAVE]];
  return [["collecting posts"], [{ count }]];
}

export function pickingStatus(chosen: { posts: number; wider: boolean } | undefined, framed: boolean, missed = false): Status {
  if (framed) return [["bkmrk can't pick posts inside a frame"]];
  if (missed) return [["no other posts like that; click inside a post"]];
  if (chosen === undefined) return [["click a post"], [{ key: "Esc" }, " to cancel"]];
  const next = chosen.posts > 0 ? TO_SAVE : chosen.wider ? "click the toolbar button to try Bigger" : "click another post";
  return [[{ count: chosen.posts }, " selected"], [next]];
}

export const SAVING: Status = [["saving posts"]];

export function statusText(status: Status): string {
  const part = (piece: StatusPart) => (typeof piece === "string" ? piece : "count" in piece ? piece.count.toLocaleString("en-US") : piece.key);
  return ["bkmrk", ...status.map((segment) => segment.map(part).join(""))].join(" · ");
}

// Sizes are in pixels, so the page's root font size changes nothing.
const STYLE = `
:host { all: initial; }
.bar { position: fixed; left: 0; right: 0; bottom: 16px; width: fit-content; z-index: 2147483647; pointer-events: none;
  display: flex; align-items: center; flex-wrap: wrap; gap: 0 8px; box-sizing: border-box; min-height: 40px; max-width: calc(100vw - 32px);
  margin: 0 auto; padding: 8px 16px 8px 10px; border: 1px solid rgb(255 255 255 / 0.16); border-radius: 20px; background: #1f2328; color: #f6f8fa;
  font: 400 14px/20px system-ui, sans-serif; letter-spacing: normal; text-align: start; white-space: normal; direction: ltr;
  box-shadow: 0 6px 20px rgb(0 0 0 / 0.28), 0 1px 3px rgb(0 0 0 / 0.2); user-select: none; -webkit-user-select: none; contain: layout style paint; }
.mark { display: block; flex: none; width: 20px; height: 20px; }
.name, .count { font-weight: 600; }
.sep { color: #9198a1; margin: 0 3px; }
.key { display: inline-block; box-sizing: border-box; min-width: 20px; height: 18px; padding: 0 4px; margin-inline-end: 4px; border: 1px solid rgb(255 255 255 / 0.32);
  border-radius: 4px; font: 500 11px/16px system-ui, sans-serif; text-align: center; vertical-align: 1px; }
.box { position: fixed; z-index: 2147483646; pointer-events: none; box-sizing: border-box; border-radius: 6px;
  outline: 2px solid #12998c; outline-offset: 1px; box-shadow: 0 0 0 1px #fff; }
.box.around { outline-style: dashed; }
.box.point { outline: 1px dashed #12998c; outline-offset: 0; box-shadow: none; border-radius: 2px; }
.shield { position: fixed; z-index: 2147483645; pointer-events: auto; cursor: not-allowed; background: rgb(31 35 40 / 0.12); }
@media print { .bar, .box, .shield { display: none; } }
`;

const SVG = "http://www.w3.org/2000/svg";

function mark(): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "mark");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("aria-hidden", "true");
  const square = document.createElementNS(SVG, "rect");
  for (const [name, value] of [["width", "20"], ["height", "20"], ["rx", "5"], ["fill", "#2fb8a7"]] as const) square.setAttribute(name, value);
  const glyph = document.createElementNS(SVG, "path");
  glyph.setAttribute("d", "m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z");
  glyph.setAttribute("transform", "translate(4 4) scale(0.5)");
  for (const [name, value] of [["fill", "none"], ["stroke", "#04201d"], ["stroke-width", "4"], ["stroke-linejoin", "round"]] as const) glyph.setAttribute(name, value);
  svg.append(square, glyph);
  return svg;
}

function span(className: string, text: string): HTMLElement {
  const element = document.createElement("span");
  element.className = className;
  element.textContent = text;
  return element;
}

export class PageBar {
  readonly host = document.createElement("div");
  readonly root: ShadowRoot;
  readonly #line: HTMLElement;
  readonly #words: HTMLElement;

  constructor() {
    this.root = this.host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = STYLE;
    this.#line = document.createElement("div");
    this.#line.className = "bar";
    this.#line.setAttribute("role", "status");
    this.#words = document.createElement("span");
    this.#words.className = "words";
    this.#line.append(mark(), this.#words);
    this.root.append(style, this.#line);
    this.show();
  }

  /** Puts the line back when the page removed it. */
  show(): void {
    if (!this.host.isConnected) document.documentElement.append(this.host);
    // A style attribute's important declarations win over every important declaration of the page's style sheets.
    for (const [name, value] of [
      ["all", "initial"],
      ["display", "block"],
      ["position", "fixed"],
      ["inset", "auto 0 0 0"],
      ["z-index", "2147483647"],
      ["pointer-events", "none"],
    ] as const)
      this.host.style.setProperty(name, value, "important");
  }

  set status(status: Status) {
    const parts: Node[] = [span("name", "bkmrk")];
    for (const segment of status) {
      const sep = span("sep", " · ");
      sep.setAttribute("aria-hidden", "true");
      parts.push(sep);
      for (const piece of segment) {
        if (typeof piece === "string") parts.push(document.createTextNode(piece));
        else if ("count" in piece) parts.push(span("count", piece.count.toLocaleString("en-US")));
        else parts.push(span("key", piece.key));
      }
    }
    this.#words.replaceChildren(...parts);
  }

  holds(node: EventTarget | null): boolean {
    return node === this.host;
  }

  remove(): void {
    this.host.remove();
  }
}
