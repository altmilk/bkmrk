import { CHROME_ROLES, CHROME_TAGS, pageTextOf, snippetPageText, type SnippetFileRuns, type TextRun } from "@bkmrk/core/page-text";
import { isProbablyReaderable, Readability } from "@mozilla/readability";
import { firstOf, nextOf, parentOf } from "./posts/dom.ts";

/** How much of a page `readableText` reads. Readability's work grows with the page's nesting as well as its size. */
export interface ReadLimits {
  /** Pages with more elements than this get no text. */
  elements: number;
  /** Pages whose body holds more UTF-16 code units of text than this get no text. */
  length: number;
  /**
   * Readability skips pages whose elements' nesting depths add up to more
   * than this. It also bounds the deepest nesting: a chain of elements `d`
   * deep adds up to about `d * d / 2`.
   */
  depthSum: number;
  /** Readability skips pages whose deepest nesting times their text's length is more than this. */
  depthText: number;
  /** At most this many elements get their computed style read to find text the page doesn't show. */
  styleChecks: number;
  budgetMs: number;
}

/** The limits the capture script reads with. `budgetMs` stops the slow pages the others don't predict. */
export const LIMITS: ReadLimits = {
  elements: 20_000,
  length: 2_000_000,
  depthSum: 300_000,
  depthText: 30_000_000,
  styleChecks: 10_000,
  budgetMs: 300,
};

const BLOCKS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "BR",
  "CAPTION",
  "DD",
  "DETAILS",
  "DIV",
  "DL",
  "DT",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "SUMMARY",
  "TABLE",
  "TD",
  "TH",
  "TR",
  "UL",
]);

const PREFORMATTED_ELEMENTS = 200;

const KEEPS_SPACE = /^(pre|pre-wrap|break-spaces)$/;

const GUTTER_CLASSES: ReadonlySet<string> = new Set([
  "line-number",
  "line-numbers",
  "linenumber",
  "linenumbers",
  "line-num",
  "linenum",
  "lineno",
  "linenos",
  "linenodiv",
  "gutter",
  "blob-num",
  "hljs-ln-numbers",
  "hljs-ln-n",
  "rouge-gutter",
  "lnt",
  "ln",
]);

const GUTTER_ATTRIBUTES = ["data-line-number"];

const GUTTER_SELECTOR = [...[...GUTTER_CLASSES].map((name) => `.${name}`), ...GUTTER_ATTRIBUTES.map((name) => `[${name}]`), '[aria-hidden="true"]'].join(", ");

const COPY_LABEL = 30;

const PRE_LINES = new Set(["ADDRESS", "ARTICLE", "BLOCKQUOTE", "DD", "DIV", "DL", "DT", "FIGURE", "H1", "H2", "H3", "H4", "H5", "H6", "HR", "LI", "OL", "P", "PRE", "SECTION", "TABLE", "TR", "UL"]);

/**
 * The preformatted blocks of a page, and the line numbers and copy controls
 * around them, which its text leaves out. Only what the page marks as a line
 * number or a copy control goes; other numbers are text.
 */
interface CodeLayout {
  blocks: Map<Element, boolean>;
  gutters: Set<Element>;
}

function lineNumbers(text: string): boolean {
  const numbers = text.trim().split(/\s+/);
  if (numbers.length === 0 || numbers.length > 100_000) return false;
  let previous: number | undefined;
  for (const number of numbers) {
    if (!/^\d{1,6}$/.test(number)) return false;
    const value = Number(number);
    if (previous !== undefined && value !== previous + 1) return false;
    previous = value;
  }
  return true;
}

function gutterMarked(element: Element, view: Window): boolean {
  if (element.getAttribute("aria-hidden") === "true" || GUTTER_ATTRIBUTES.some((name) => element.hasAttribute(name))) return true;
  for (const name of Array.from(element.classList)) if (GUTTER_CLASSES.has(name.toLowerCase())) return true;
  return view.getComputedStyle(element).userSelect === "none";
}

function copyControl(element: Element): boolean {
  if (element.localName === "code") return false;
  const text = element.textContent ?? "";
  if (text.trim().length > COPY_LABEL || text.includes("\n")) return false;
  if (element.localName === "button" || element.getAttribute("role") === "button") return true;
  if (/^copy\b/i.test(element.getAttribute("aria-label") ?? "") || /^copy\b/i.test(element.getAttribute("title") ?? "")) return true;
  return element.getAttributeNames().some((name) => name.startsWith("data-clipboard-"));
}

/** Whether `table` lays out code beside its line numbers: each of its first rows has code in one cell, in the same column, and only line numbers or nothing in the others. */
function codeTable(table: HTMLTableElement, view: Window): boolean {
  const rows = Array.from(table.rows).slice(0, 5);
  if (rows.length === 0) return false;
  let column: number | undefined;
  for (const row of rows) {
    const cells = Array.from(row.cells);
    const code = cells.findIndex((cell) => KEEPS_SPACE.test(view.getComputedStyle(cell).whiteSpace));
    if (code === -1 || (column !== undefined && code !== column)) return false;
    if (cells.some((cell, i) => i !== code && (cell.textContent ?? "").trim() !== "" && !lineNumbers(cell.textContent ?? ""))) return false;
    column = code;
  }
  return true;
}

function codeLayout(root: Element, late: () => boolean): CodeLayout {
  const layout: CodeLayout = { blocks: new Map(), gutters: new Set() };
  const view = root.ownerDocument.defaultView;
  if (view === null) return layout;
  let styled = 0;
  const inside = (element: Element) => {
    for (let at = parentOf(element); at !== null && at !== root; at = parentOf(at)) if (layout.blocks.has(at)) return true;
    return false;
  };
  let visited = 0;
  for (const element of Array.from(root.querySelectorAll("pre, code, table"))) {
    if (++visited % CLOCK_EVERY === 0 && late()) return layout;
    if (element.localName === "pre") {
      if (!inside(element)) layout.blocks.set(element, false);
      continue;
    }
    if (styled >= PREFORMATTED_ELEMENTS || inside(element)) continue;
    styled++;
    if (element.localName === "code") {
      const style = view.getComputedStyle(element);
      if (KEEPS_SPACE.test(style.whiteSpace) && style.display !== "inline") layout.blocks.set(element, false);
    } else if (codeTable(element as HTMLTableElement, view)) {
      layout.blocks.set(element, true);
    }
  }
  /** 0 when the element shows no line numbers. Cached because blocks that share a parent look at the same elements. */
  const columns = new Map<Element, number>();
  const columnLength = (element: Element) => {
    let length = columns.get(element);
    if (length === undefined) {
      const text = element.textContent ?? "";
      const numbers = /^\s*\d/.test(text) && lineNumbers(text) && (gutterMarked(element, view) || element.querySelector(GUTTER_SELECTOR) !== null);
      length = numbers ? text.trim().split(/\s+/).length : 0;
      columns.set(element, length);
    }
    return length;
  };
  let looked = 0;
  for (const block of layout.blocks.keys()) {
    if (++looked > PREFORMATTED_ELEMENTS) break;
    for (const element of Array.from(block.querySelectorAll("*"))) {
      if (++visited % CLOCK_EVERY === 0 && late()) return layout;
      if (/^\s*\d{1,6}\s*$/.test(element.textContent ?? "") ? gutterMarked(element, view) : copyControl(element)) layout.gutters.add(element);
    }
    // Beside the block, up to four elements up: a marked column with a number for each of its lines.
    const lines = (block.textContent ?? "").replace(/\n$/, "").split("\n").length;
    let at: Element = block;
    for (let level = 0; level < 4 && at !== root; level++) {
      const parent = parentOf(at);
      if (parent === null) break;
      for (let sibling = firstOf(parent); sibling !== null; sibling = nextOf(sibling)) {
        if (++visited % CLOCK_EVERY === 0 && late()) return layout;
        if (sibling !== at && columnLength(sibling) === lines) layout.gutters.add(sibling);
      }
      at = parent;
    }
  }
  return layout;
}

function withoutLastBreaks(text: string): string {
  let end = text.length;
  while (text[end - 1] === "\n") end--;
  return text.slice(0, end);
}

/**
 * The text a preformatted block shows, with block-level elements on lines of
 * their own. A table of code gives each row on a line. Leaves out the
 * elements `skip` names.
 */
function preText(block: Element, table: boolean, skip: (element: Element) => boolean): string {
  if (table && block.localName === "table") {
    const text = Array.from((block as HTMLTableElement).rows)
      .filter((row) => !skip(row))
      .map((row) =>
        Array.from(row.cells)
          .filter((cell) => !skip(cell))
          .map((cell) => withoutLastBreaks(preText(cell, false, skip)))
          .filter((cell) => cell !== "")
          .join("\t"),
      )
      .join("\n");
    // A table the rows can't read, as after markup around it changed, still gives its text.
    return text.trim() === "" ? preText(block, false, skip) : text;
  }
  const parts: string[] = [];
  const atLineStart = () => parts.at(-1)?.endsWith("\n") ?? true;
  // A number marks the end of a line element whose text started at that index of `parts`.
  const stack: (Node | number)[] = [block];
  while (stack.length > 0) {
    const node = stack.pop() as Node | number;
    if (typeof node === "number") {
      if (parts.length === node || !atLineStart()) parts.push("\n");
      continue;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      if ((node as Text).data !== "") parts.push((node as Text).data);
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const element = node as Element;
    if (element !== block) {
      if (skip(element)) continue;
      if (element.localName === "br") {
        parts.push("\n");
        continue;
      }
      if (PRE_LINES.has(element.tagName)) {
        if (!atLineStart()) parts.push("\n");
        stack.push(parts.length);
      }
    }
    for (let child = element.lastChild; child !== null; child = child.previousSibling) stack.push(child);
  }
  return parts.join("");
}

function startsLine(runs: readonly TextRun[]): boolean {
  const last = runs.at(-1);
  return last === undefined || typeof last !== "string" || last.endsWith("\n");
}

function pushFlowing(runs: TextRun[], data: string): void {
  const spaced = data.replace(/\s+/g, " ");
  const text = startsLine(runs) ? spaced.trimStart() : spaced;
  if (text !== "") runs.push(text);
}

/**
 * The text under `root` as a browser lays it out, with preformatted blocks as
 * they are (`preText`). `textContent` would glue words of separate paragraphs
 * when the markup has no space between them.
 */
function blockText(root: Node, blocks: ReadonlyMap<Element, boolean>): TextRun[] {
  const runs: TextRun[] = [];
  // `null` marks the end of a block element.
  const stack: (Node | null)[] = [root];
  while (stack.length > 0) {
    const node = stack.pop() as Node | null;
    if (node === null) {
      runs.push("\n");
    } else if (node.nodeType === Node.TEXT_NODE) {
      pushFlowing(runs, (node as Text).data);
    } else if (node.nodeType === Node.ELEMENT_NODE || node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
      const element = node as Element;
      if (element.nodeType === Node.ELEMENT_NODE && (element.localName === "pre" || blocks.has(element))) {
        runs.push({ pre: preText(element, blocks.get(element) === true, (inner) => isInterface(inner)) });
        continue;
      }
      if (BLOCKS.has(element.tagName)) {
        runs.push("\n");
        stack.push(null);
      }
      for (let child = node.lastChild; child !== null; child = child.previousSibling) stack.push(child);
    }
  }
  return runs;
}

/** The child indexes from `root` down to `element`, which find the same element in a copy of `root`. */
function pathTo(element: Element, root: Element): number[] | undefined {
  const path: number[] = [];
  for (let at: Element | null = element; at !== root; at = parentOf(at)) {
    const parent = at === null ? null : parentOf(at);
    if (at === null || parent === null) return undefined;
    path.push(Array.prototype.indexOf.call(parent.children, at) as number);
  }
  return path.reverse();
}

function atPath(root: Element, path: readonly number[]): Element | undefined {
  let at: Element | undefined = root;
  for (const index of path) at = at?.children[index];
  return at;
}

function copyLayout(layout: CodeLayout, live: Element, copy: Element): CodeLayout {
  const find = (element: Element) => {
    const path = pathTo(element, live);
    return path === undefined ? undefined : atPath(copy, path);
  };
  const copied: CodeLayout = { blocks: new Map(), gutters: new Set() };
  for (const [block, table] of layout.blocks) {
    const found = find(block);
    if (found !== undefined) copied.blocks.set(found, table);
  }
  for (const gutter of layout.gutters) {
    const found = find(gutter);
    if (found !== undefined) copied.gutters.add(found);
  }
  return copied;
}

function nextElement(element: Element, root: Element, skip = false): Element | null {
  if (!skip && firstOf(element) !== null) return firstOf(element);
  for (let at: Element | null = element; at !== null && at !== root; at = parentOf(at)) {
    if (nextOf(at) !== null) return nextOf(at);
  }
  return null;
}

function nesting(root: Element): { depth: number; depthSum: number } {
  let depth = 0;
  let depthSum = 0;
  let level = 1;
  for (let element = firstOf(root); element !== null; ) {
    depthSum += level;
    if (level > depth) depth = level;
    if (firstOf(element) !== null) {
      element = firstOf(element);
      level++;
      continue;
    }
    let at: Element | null = element;
    while (at !== null && at !== root && nextOf(at) === null) {
      at = parentOf(at);
      level--;
    }
    element = at === null || at === root ? null : nextOf(at);
  }
  return { depth, depthSum };
}

const CLIPS = new Set(["hidden", "clip"]);
const BOXLESS = new Set(["inline", "contents"]);

/**
 * What the page's styles hide of `element`: `element`, all of it;
 * `contents`, everything inside it; `text`, its own text but not children
 * that are visible again; `undefined` when it shows.
 */
export function hiding(element: Element, style: CSSStyleDeclaration): "element" | "contents" | "text" | undefined {
  if (style.display === "none") return "element";
  if (style.contentVisibility === "hidden") return "contents";
  if (
    !BOXLESS.has(style.display) &&
    (CLIPS.has(style.overflowX) || CLIPS.has(style.overflowY)) &&
    "offsetWidth" in element &&
    ((element as HTMLElement).offsetWidth === 0 || (element as HTMLElement).offsetHeight === 0)
  ) {
    return "contents";
  }
  return style.visibility === "hidden" || style.visibility === "collapse" ? "text" : undefined;
}

/**
 * Removes from `clone`, a copy of `live`, the text the page's styles hide.
 * The contents of a closed `<details>` stay, since the user can open it.
 * Off-screen positioning isn't checked: an element scrolled out of view
 * inside a scrolling box sits off-screen too. Elements past `checks` or
 * `deadline` stay.
 */
function dropUnshown(live: Element, clone: Element, checks: number, deadline: number, clock: () => number): void {
  const view = live.ownerDocument.defaultView;
  if (view === null) return;
  const drop: Element[] = [];
  const empty: Element[] = [];
  const unshownText: Element[] = [];
  let checked = 0;
  let a = live.firstElementChild;
  let b = clone.firstElementChild;
  while (a !== null && b !== null && checked < checks && clock() < deadline) {
    checked++;
    const hidden = hiding(a, view.getComputedStyle(a));
    if (hidden === "element") drop.push(b);
    else if (hidden === "contents") empty.push(b);
    else if (hidden === "text") unshownText.push(b);
    const skip = hidden === "element" || hidden === "contents";
    a = nextElement(a, live, skip);
    b = nextElement(b, clone, skip);
  }
  for (const element of unshownText) {
    for (const child of [...element.childNodes]) if (child.nodeType === Node.TEXT_NODE) child.remove();
  }
  for (const element of empty) element.replaceChildren();
  for (const element of drop) element.remove();
}

// An element with the role `button` is chrome unless it holds a block and enough text outside links, as a card the page makes clickable does.

/** Elements that end the chain of elements wrapping the page: a `header` or `footer` inside one belongs to it, not to the page. */
const SECTIONING = new Set(["article", "aside", "main", "nav", "section"]);

const UNRENDERED = new Set(["link", "meta", "noscript", "script", "style", "svg", "template"]);

/** Elements inside a line of text, which the link-density rule never removes on their own. */
const INLINE = new Set([
  "a",
  "abbr",
  "b",
  "bdi",
  "bdo",
  "br",
  "cite",
  "code",
  "data",
  "del",
  "dfn",
  "em",
  "font",
  "i",
  "img",
  "ins",
  "kbd",
  "label",
  "mark",
  "meter",
  "output",
  "picture",
  "progress",
  "q",
  "rp",
  "rt",
  "ruby",
  "s",
  "samp",
  "slot",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "time",
  "u",
  "var",
  "wbr",
]);

/** Never navigation, however many links they hold, and part of the content's flow rather than a block of it. */
const PROSE = new Set([
  "blockquote",
  "caption",
  "dd",
  "dt",
  "figcaption",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "li",
  "p",
  "pre",
  "summary",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
]);

/** The fallback gives no text below these. Words are `Intl.Segmenter`'s, so scripts without spaces count. */
export const FALLBACK_MIN_WORDS = 3;
export const FALLBACK_MIN_LETTERS = 10;
/**
 * On a page whose text weighs at least `CONTENT_MIN`, the fallback reads the
 * deepest block of blocks that holds at least `CONTENT_SHARE` of it and all
 * but less than `CONTENT_REST`. Link text weighs a `LINK_WEIGHT`th, so a page
 * of links still reads its block of links.
 */
const CONTENT_MIN = 500;
const CONTENT_SHARE = 0.8;
const CONTENT_REST = 200;
const LINK_WEIGHT = 4;
/** A block with at least this many links, whose text is more than half of the block's, is navigation-like. */
const DENSE_LINKS = 3;
/** A block other than running text that holds at least this many characters outside links is a content block. */
const CONTENT_BLOCK = 50;
/** A block that keeps fewer characters than this, and less than a quarter of what it held, once navigation inside it went, goes too. */
const CRUMBS = 20;
const CLOCK_EVERY = 256;

interface Tally {
  text: number;
  link: number;
  links: number;
  block: boolean;
  /** Whether it is, or holds, something `judge` and `shownText` must look into: a dropped or navigation-like element, a shadow root, or a slot. */
  marks: boolean;
  time: boolean;
  aside: number;
}

const EMPTY: Tally = { text: 0, link: 0, links: 0, block: false, marks: false, time: false, aside: 0 };
const SPACE = /\s+/g;
const ADDRESS = /^(?:[a-z][a-z\d+.-]*:\/\/|www\.)\S+$|^[\p{L}\d-]+(?:\.[\p{L}\d-]+)+(?:\/\S*)?$/iu;

/** Whether a link shows an address as its text, as a citation does. Such a link counts as the page's text. */
function showsAddress(link: Element, length: number): boolean {
  return length > 0 && length <= 300 && ADDRESS.test((link.textContent ?? "").trim().replace(/…$/, ""));
}

/** The nodes the browser renders in `element`'s place, through open shadow roots and slots. */
function kids(element: Element): ArrayLike<Node> {
  if (element.shadowRoot !== null) return element.shadowRoot.childNodes;
  if (element.localName === "slot") {
    const assigned = (element as HTMLSlotElement).assignedNodes();
    if (assigned.length > 0) return assigned;
  }
  return element.childNodes;
}

function roleOf(element: Element): string | undefined {
  return element.getAttribute("role")?.trim().toLowerCase();
}

function isDialog(element: Element, role: string | undefined): boolean {
  return element.localName === "dialog" || role === "dialog" || role === "alertdialog";
}

/** The elements that wrap the whole page: the body, and each element that is the only child of one, not counting those that show nothing of the page's flow. */
function wrappers(body: Element): Set<Element> {
  const found = new Set<Element>([body]);
  for (let at: Element = body; ; ) {
    let only: Element | undefined;
    let count = 0;
    for (let child = at.firstElementChild; child !== null; child = child.nextElementSibling) {
      const name = child.localName;
      if (child.firstChild === null || UNRENDERED.has(name) || INLINE.has(name) || child.hasAttribute("hidden") || isDialog(child, roleOf(child))) continue;
      only = child;
      count++;
    }
    if (count !== 1 || only === undefined) return found;
    const role = roleOf(only);
    if (SECTIONING.has(only.localName) || only.localName === "header" || only.localName === "footer" || role === "main" || role === "article") return found;
    found.add(only);
    at = only;
  }
}

function isChrome(element: Element, role: string | undefined, wrapping: ReadonlySet<Element>): boolean {
  if (isInterface(element, role)) return true;
  const name = element.localName;
  return (name === "header" || name === "footer") && element.parentElement !== null && wrapping.has(element.parentElement);
}

export function isInterface(element: Element, role = roleOf(element)): boolean {
  if (CHROME_TAGS.has(element.localName)) return true;
  if (role !== undefined && CHROME_ROLES.has(role)) return true;
  const editable = element.getAttribute("contenteditable");
  return editable !== null && editable.trim().toLowerCase() !== "false";
}

interface Pruned {
  /** Chrome and dialogs count as empty in the elements around them. */
  tallies: Map<Element, Tally>;
  dropped: Set<Element>;
  /** Navigation-like blocks: mostly links, outside running text and tables, and holding no `<time>`. */
  navs: Set<Element>;
  dialogs: Element[];
  /** Dialogs that hold a heading, a main region, or an article. */
  marked: Set<Element>;
  mains: [Element, Element | null][];
}

/** Tallies the text under `body` as the browser renders it, through open shadow roots. Throws `OverBudget` past `elements` elements. */
function prune(body: HTMLElement, stop: () => void, elements: number, gutters: ReadonlySet<Element>): Pruned {
  const wrapping = wrappers(body);
  const pruned: Pruned = { tallies: new Map(), dropped: new Set(), navs: new Set(), dialogs: [], marked: new Set(), mains: [] };
  const { tallies, dropped, navs } = pruned;
  // Each element is pushed twice: `false` to visit its children, `true` to tally it once they are done. The rest is whether it sits in a table, its dialog, and its role.
  const stack: [Element, boolean, boolean, Element | null, string | undefined][] = [[body, false, false, null, undefined]];
  let visited = 0;
  while (stack.length > 0) {
    const [element, done, inTable, dialog, role] = stack.pop() as [Element, boolean, boolean, Element | null, string | undefined];
    const name = element.localName;
    if (!done) {
      if (++visited > elements) throw new OverBudget();
      if (visited % CLOCK_EVERY === 0) stop();
      let inside = dialog;
      if (element !== body) {
        if (isChrome(element, role, wrapping) || gutters.has(element)) {
          dropped.add(element);
          continue;
        }
        if (isDialog(element, role)) {
          pruned.dialogs.push(element);
          dropped.add(element);
          inside = element;
        } else if (name === "main" || role === "main") pruned.mains.push([element, dialog]);
        if (dialog !== null && (name === "h1" || name === "main" || name === "article" || role === "main" || role === "article")) pruned.marked.add(dialog);
      }
      stack.push([element, true, inTable, dialog, role]);
      const nested = inTable || name === "table";
      const nodes = kids(element);
      for (let i = nodes.length - 1; i >= 0; i--) {
        const node = nodes[i] as Node;
        if (node.nodeType === Node.ELEMENT_NODE) stack.push([node as Element, false, nested, inside, roleOf(node as Element)]);
      }
      continue;
    }
    const tally: Tally = { text: 0, link: 0, links: 0, block: !INLINE.has(name), marks: element.shadowRoot !== null || name === "slot", time: name === "time", aside: 0 };
    let blocks = false;
    const nodes = kids(element);
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i] as Node;
      if (node.nodeType === Node.TEXT_NODE) tally.text += (node as Text).data.replace(SPACE, "").length;
      else if (node.nodeType === Node.ELEMENT_NODE) {
        if (dropped.has(node as Element)) {
          tally.marks = true;
          continue;
        }
        const child = tallies.get(node as Element) ?? EMPTY;
        tally.text += child.text;
        tally.link += child.link;
        tally.links += child.links;
        if (child.block) blocks = true;
        if (child.marks) tally.marks = true;
        if (child.time) tally.time = true;
        if (child.aside > tally.aside) tally.aside = child.aside;
      }
    }
    if (blocks) tally.block = true;
    // A link around blocks, such as a card that is one link, holds content rather than pointing away.
    if (name === "a" && !blocks && element.hasAttribute("href") && !showsAddress(element, tally.text)) {
      tally.link = tally.text;
      tally.links += 1;
    }
    if (name === "aside" || role === "complementary") tally.aside = Math.max(tally.aside, tally.text - tally.link + tally.link / LINK_WEIGHT);
    tallies.set(element, tally);
    if (element !== body && role === "button" && !(blocks && tally.text - tally.link >= CRUMBS)) {
      dropped.add(element);
      continue;
    }
    if (element !== body && !INLINE.has(name) && !PROSE.has(name) && !inTable && !tally.time && tally.links >= DENSE_LINKS && tally.link * 2 > tally.text) {
      navs.add(element);
      tally.marks = true;
    }
  }
  return pruned;
}

/** Whether the browser renders `element`, or only its children (`display: contents`). */
function rendered(element: Element): boolean {
  return element.checkVisibility() || element.ownerDocument.defaultView?.getComputedStyle(element).display === "contents";
}

function weigh(tallies: ReadonlyMap<Element, Tally>, element: Element): number {
  const tally = tallies.get(element);
  return tally === undefined ? 0 : tally.text - tally.link + tally.link / LINK_WEIGHT;
}

/**
 * The element whose text the fallback reads. It starts from a dialog that
 * holds the page's content, else the body. Inside it, a main region with more
 * than half the text wins, else the deepest block of blocks that holds nearly
 * all of it and isn't mostly an aside.
 */
function contentRoot(body: Element, pruned: Pruned): Element {
  const weight = (element: Element) => weigh(pruned.tallies, element);
  let base = body;
  for (const dialog of pruned.dialogs) {
    const heavy = weight(dialog) >= CONTENT_MIN && weight(dialog) > weight(body);
    if ((pruned.marked.has(dialog) || heavy) && (base === body || weight(dialog) > weight(base)) && dialog.checkVisibility()) base = dialog;
  }
  if (base !== body) pruned.dropped.delete(base);
  const within = base === body ? null : base;
  let main: Element | undefined;
  for (const [candidate, dialog] of pruned.mains) {
    if (dialog === within && (main === undefined || weight(candidate) > weight(main)) && rendered(candidate)) main = candidate;
  }
  if (main !== undefined && weight(main) * 2 > weight(base)) return main;
  const total = weight(base);
  if (total < CONTENT_MIN) return base;
  // A block that holds only text and inline elements, such as a paragraph, is part of the content, not a block of it.
  const holdsBlocks = (element: Element) => pruned.tallies.get(element)?.block === true && Array.from(kids(element)).some((node) => node.nodeType === Node.ELEMENT_NODE && !INLINE.has((node as Element).localName));
  let at = base;
  for (;;) {
    let best: Element | undefined;
    const nodes = kids(at);
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i] as Node;
      if (node.nodeType !== Node.ELEMENT_NODE || pruned.dropped.has(node as Element)) continue;
      if ((best === undefined || weight(node as Element) > weight(best)) && rendered(node as Element)) best = node as Element;
    }
    // An aside is beside the content, never the content: the descent stops at the block that holds both.
    const aside = best === undefined ? 0 : (pruned.tallies.get(best)?.aside ?? 0);
    if (best === undefined || !holdsBlocks(best) || weight(best) < total * CONTENT_SHARE || total - weight(best) >= CONTENT_REST || aside >= weight(best) * CONTENT_SHARE) return at;
    at = best;
  }
}

/**
 * Removes the interface left inside `root` into `pruned.dropped`, and returns
 * the elements whose text `shownText` must read part by part.
 *
 * A navigation-like block goes when a content block sits beside it or beside
 * an element around it, as a sidebar sits beside an article. It stays when it
 * or one of those elements has a sibling of its shape, as a post's author
 * line in a thread does. One that stays keeps the blocks inside it, and so
 * does the root: a page that is mostly links keeps its links.
 */
function judge(root: Element, pruned: Pruned, stop: () => void): Set<Element> {
  const { tallies, dropped, navs } = pruned;
  const holding = new Set<Element>();
  const tallyOf = (element: Element) => tallies.get(element) ?? EMPTY;
  const outsideLinks = (element: Element) => tallyOf(element).text - tallyOf(element).link;
  const block = (element: Element) => !INLINE.has(element.localName) && !PROSE.has(element.localName);
  const isContent = (element: Element) => block(element) && !navs.has(element) && outsideLinks(element) >= CONTENT_BLOCK;
  // An element with an `id` and no `class` has a shape of its own.
  const shape = (element: Element) => {
    const name = element.getAttribute("class");
    return name === null && element.hasAttribute("id") ? undefined : `${element.localName} ${name ?? ""}`;
  };
  // For each element looked into or removed: the characters that went, and those that went as navigation.
  const removed = new Map<Element, number>();
  const lost = new Map<Element, number>();
  // Each element is pushed twice, as in `prune`, with whether it or an element around it repeats a sibling's shape, whether a content block sits beside it or one around it, whether it sits in navigation that stays, and whether it repeats a sibling's shape itself.
  const stack: [Element, boolean, boolean, boolean, boolean, boolean][] = [[root, false, false, false, false, false]];
  let visited = 0;
  while (stack.length > 0) {
    const [element, done, series, beside, inNav, repeats] = stack.pop() as [Element, boolean, boolean, boolean, boolean, boolean];
    if (!done) {
      if (++visited % CLOCK_EVERY === 0) stop();
      stack.push([element, true, series, beside, inNav, repeats]);
      const children: Element[] = [];
      let marked = false;
      const nodes = kids(element);
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i] as Node;
        if (node.nodeType !== Node.ELEMENT_NODE || dropped.has(node as Element)) continue;
        children.push(node as Element);
        if (tallyOf(node as Element).marks) marked = true;
      }
      if (!marked) continue;
      const shapes = new Map<string, number>();
      let contents = 0;
      let first: Element | undefined;
      let second = 0;
      if (children.length > 1) {
        for (const child of children) {
          const key = shape(child);
          if (key !== undefined) shapes.set(key, (shapes.get(key) ?? 0) + 1);
          if (isContent(child)) contents++;
          else if (navs.has(child) && block(child) && outsideLinks(child) >= CONTENT_BLOCK) {
            if (first === undefined || outsideLinks(child) > outsideLinks(first)) {
              second = first === undefined ? 0 : outsideLinks(first);
              first = child;
            } else if (outsideLinks(child) > second) second = outsideLinks(child);
          }
        }
      }
      for (let i = children.length - 1; i >= 0; i--) {
        const child = children[i] as Element;
        if (!tallyOf(child).marks) continue;
        const key = children.length > 1 ? shape(child) : undefined;
        const repeated = key !== undefined && (shapes.get(key) ?? 0) > 1;
        const inSeries = series || repeated;
        const heaviest = first === undefined ? 0 : child === first ? second : outsideLinks(first);
        const besideContent = beside || contents - (children.length > 1 && isContent(child) ? 1 : 0) > 0 || heaviest > 2 * outsideLinks(child);
        const nav = !inNav && navs.has(child);
        if (nav && !inSeries && besideContent) {
          dropped.add(child);
          removed.set(child, tallyOf(child).text);
          lost.set(child, tallyOf(child).text);
          continue;
        }
        stack.push([child, false, inSeries, besideContent, inNav || nav, repeated]);
      }
      continue;
    }
    let less = 0;
    let gone = 0;
    let holds = element.shadowRoot !== null || element.localName === "slot";
    const nodes = kids(element);
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i] as Node;
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const child = node as Element;
      if (dropped.has(child) || holding.has(child)) holds = true;
      less += removed.get(child) ?? 0;
      gone += lost.get(child) ?? 0;
    }
    const keeps = tallyOf(element).text - less;
    if (element !== root && !INLINE.has(element.localName) && !repeats && gone > 0 && keeps < CRUMBS && keeps * 4 < keeps + gone) {
      // Crumbs count as lost for the blocks around them only when navigation went from them, so a short block never takes its parent with it.
      dropped.add(element);
      removed.set(element, tallyOf(element).text);
      continue;
    }
    removed.set(element, less);
    lost.set(element, gone);
    if (holds) holding.add(element);
  }
  return holding;
}

/**
 * `element`'s rendered text (`innerText`) as runs. Each preformatted block is
 * found in it by its own rendered text, in order; one that isn't found stays
 * in the flowing text.
 */
function renderedRuns(element: HTMLElement, layout: CodeLayout, skip: (element: Element) => boolean): TextRun[] {
  const text = element.innerText;
  const runs: TextRun[] = [];
  let at = 0;
  for (const [block, table] of layout.blocks) {
    if (block === element || !element.contains(block) || !("innerText" in block)) continue;
    const shown = (block as HTMLElement).innerText;
    const found = shown.trim() === "" ? -1 : text.indexOf(shown, at);
    if (found === -1) continue;
    runs.push(text.slice(at, found), { pre: preText(block, table, skip) });
    at = found + shown.length;
  }
  runs.push(text.slice(at));
  return runs;
}

/**
 * The text a browser shows under `root` without the dropped elements. Parts
 * that hold no dropped element, shadow root, or slot are read whole with
 * `innerText`; the others are walked.
 */
function shownText(root: Element, dropped: ReadonlySet<Element>, holding: ReadonlySet<Element>, layout: CodeLayout, stop: () => void): TextRun[] {
  const runs: TextRun[] = [];
  const view = root.ownerDocument.defaultView;
  const skip = (element: Element) => layout.gutters.has(element) || dropped.has(element) || isInterface(element) || !element.checkVisibility();
  // An element, a text node with whether its element shows text, or `null` for the end of a block.
  const stack: (Element | [Text, boolean] | null)[] = [root];
  let visited = 0;
  while (stack.length > 0) {
    const entry = stack.pop() as Element | [Text, boolean] | null;
    if (entry === null) {
      runs.push("\n");
      continue;
    }
    if (Array.isArray(entry)) {
      if (entry[1]) pushFlowing(runs, entry[0].data);
      continue;
    }
    const element = entry;
    if (++visited % CLOCK_EVERY === 0) stop();
    if (dropped.has(element)) continue;
    if (!element.checkVisibility()) {
      if (!rendered(element)) continue;
    } else if (layout.blocks.has(element)) {
      runs.push({ pre: preText(element, layout.blocks.get(element) === true, skip) });
      continue;
    } else if (!holding.has(element)) {
      if ("innerText" in element) runs.push("\n", ...renderedRuns(element as HTMLElement, layout, skip), "\n");
      else runs.push("\n", (element.textContent ?? "").replace(/(^|\n)[^\S\n]+/g, "$1"), "\n");
      continue;
    }
    const style = view?.getComputedStyle(element);
    const shown = style === undefined || style.visibility === "visible";
    if (!INLINE.has(element.localName)) {
      runs.push("\n");
      stack.push(null);
    }
    const nodes = kids(element);
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i] as Node;
      if (node.nodeType === Node.TEXT_NODE) stack.push([node as Text, shown]);
      else if (node.nodeType === Node.ELEMENT_NODE) stack.push(node as Element);
    }
  }
  return runs;
}

const WORDS = new Intl.Segmenter(undefined, { granularity: "word" });
const LETTER = /\p{L}/gu;

function enoughText(text: string): boolean {
  let letters = 0;
  LETTER.lastIndex = 0;
  while (letters < FALLBACK_MIN_LETTERS && LETTER.test(text)) letters++;
  if (letters < FALLBACK_MIN_LETTERS) return false;
  let words = 0;
  for (const segment of WORDS.segment(text)) if (segment.isWordLike === true && ++words >= FALLBACK_MIN_WORDS) return true;
  return false;
}

/**
 * The shown text of a page without an article, without its interface, or the
 * empty string when too little is left. Throws `OverBudget` once `deadline` on
 * `clock` has passed or past `elements` elements, shadow roots' included.
 */
function fallbackText(body: HTMLElement, layout: CodeLayout, elements: number, deadline: number, clock: () => number): string {
  const text = pageTextOf(fallbackRuns(body, layout, elements, deadline, clock));
  return enoughText(text) ? text : "";
}

function fallbackRuns(body: HTMLElement, layout: CodeLayout, elements: number, deadline: number, clock: () => number): TextRun[] {
  const stop = () => {
    if (clock() > deadline) throw new OverBudget();
  };
  const pruned = prune(body, stop, elements, layout.gutters);
  const root = contentRoot(body, pruned);
  const holding = judge(root, pruned, stop);
  return shownText(root, pruned.dropped, holding, layout, stop);
}

/**
 * One part of a page that a site's hint names as its content, such as a
 * snippet's file: a preformatted block (`code`), line elements (`lines`), or
 * rendered text (`prose`). A part with none of them is its heading alone.
 */
export interface ContentPart {
  heading: string;
  code?: Element;
  lines?: readonly Element[];
  prose?: HTMLElement;
}

function partsText(parts: readonly ContentPart[], body: HTMLElement, layout: CodeLayout, elements: number, deadline: number, clock: () => number): { text: string; lines: number[] } | undefined {
  const skip = (element: Element) => layout.gutters.has(element) || isInterface(element) || !element.checkVisibility();
  const files: SnippetFileRuns[] = [];
  let shown = false;
  for (const part of parts) {
    if (clock() > deadline) throw new OverBudget();
    const element = part.code ?? part.prose ?? part.lines?.[0];
    if (element === undefined) {
      files.push({ name: part.heading, runs: [] });
      continue;
    }
    if (element.ownerDocument !== body.ownerDocument || !body.contains(element) || inChrome(element, body)) return undefined;
    if (part.prose !== undefined) {
      const prose = fallbackRuns(part.prose, layout, elements, deadline, clock);
      shown ||= prose.some((run) => (typeof run === "string" ? run : "pre" in run ? run.pre : run.stored).trim() !== "");
      files.push({ name: part.heading, runs: prose });
      continue;
    }
    const code = part.lines !== undefined ? part.lines.map((line) => withoutLastBreaks(preText(line, false, skip))).join("\n") : preText(element, layout.blocks.get(element) === true, skip);
    shown ||= code.trim() !== "";
    files.push({ name: part.heading, runs: [{ pre: code }] });
  }
  return shown ? snippetPageText(files) : undefined;
}

class OverBudget extends Error {}

/**
 * Makes each of Readability's methods on `reader` throw `OverBudget` once
 * `deadline` on `clock` has passed. Readability has no way to stop a parse,
 * but its work runs through these methods.
 */
function stopAt(reader: object, deadline: number, clock: () => number): void {
  const prototype = Object.getPrototypeOf(reader) as Record<string, unknown>;
  for (const name of Object.getOwnPropertyNames(prototype)) {
    const method = prototype[name];
    if (name === "constructor" || name === "parse" || typeof method !== "function") continue;
    Object.defineProperty(reader, name, {
      value(this: unknown, ...args: unknown[]) {
        if (clock() > deadline) throw new OverBudget();
        return (method as (...args: unknown[]) => unknown).apply(this, args);
      },
    });
  }
}

/** `partLines`: how many lines each content part's text takes. */
export interface PageRead {
  text: string;
  article: boolean;
  partLines?: number[];
}

/**
 * The article text Readability finds, else the page's shown text without its
 * interface (`fallbackText`). Empty for a page over the element or length
 * limits, or when time runs out.
 */
export function readableText(document: Document, limits: ReadLimits = LIMITS, clock?: () => number): string {
  return readPage(document, limits, clock).text;
}

function inChrome(element: Element, body: Element): boolean {
  const wrapping = wrappers(body);
  for (let at: Element | null = element; at !== null && at !== body; at = parentOf(at)) {
    if (isChrome(at, roleOf(at), wrapping)) return true;
  }
  return false;
}

/**
 * Reads the page's text. `content` is what a site's hint names as the page's
 * content: an element, such as a README, or parts, such as a snippet's files.
 * Content that sits in an interface or reads as no text gives way to the
 * whole page.
 */
export function readPage(document: Document, limits: ReadLimits = LIMITS, clock: () => number = () => performance.now(), content?: HTMLElement | readonly ContentPart[]): PageRead {
  const none = { text: "", article: false };
  const deadline = clock() + limits.budgetMs;
  const body = document.body;
  if (body === null) return none;
  if (document.getElementsByTagName("*").length > limits.elements) return none;
  const length = (body.textContent ?? "").length;
  if (length > limits.length) return none;
  const layout = codeLayout(body, () => clock() > deadline);
  if (clock() > deadline) return none;
  if (Array.isArray(content)) {
    let read: ReturnType<typeof partsText>;
    try {
      read = partsText(content, body, layout, limits.elements, deadline, clock);
    } catch (error) {
      if (error instanceof OverBudget) return none;
      throw error;
    }
    if (read !== undefined && read.text !== "") return { text: read.text, article: false, partLines: read.lines };
  } else if (content !== undefined && (content as HTMLElement).ownerDocument === document && body.contains(content as HTMLElement) && !inChrome(content as HTMLElement, body)) {
    let text: string;
    try {
      text = fallbackText(content as HTMLElement, layout, limits.elements, deadline, clock);
    } catch (error) {
      if (error instanceof OverBudget) return none;
      throw error;
    }
    if (text !== "") return { text, article: false };
  }
  const { depth, depthSum } = nesting(body);
  const readable = depthSum <= limits.depthSum && depth * length <= limits.depthText;
  if (readable && isProbablyReaderable(document)) {
    const clone = document.cloneNode(true) as Document;
    let blocks = new Map<Element, boolean>();
    if (clone.body !== null) {
      const copied = copyLayout(layout, body, clone.body);
      dropUnshown(body, clone.body, limits.styleChecks, deadline, clock);
      // Before Readability reads the copy, since it may give their elements new tags.
      for (const gutter of copied.gutters) gutter.remove();
      blocks = copied.blocks;
    }
    // Returns the article's element, so nothing serializes and parses HTML again.
    const reader = new Readability<Node>(clone, { serializer: (node) => node });
    stopAt(reader, deadline, clock);
    let article: ReturnType<typeof reader.parse>;
    try {
      article = reader.parse();
    } catch (error) {
      if (error instanceof OverBudget) return none;
      throw error;
    }
    const text = article?.content ? pageTextOf(blockText(article.content, blocks)) : "";
    if (text !== "") return { text, article: true };
    if (clock() > deadline) return none;
  }
  try {
    return { text: fallbackText(body, layout, limits.elements, deadline, clock), article: false };
  } catch (error) {
    if (error instanceof OverBudget) return none;
    throw error;
  }
}
