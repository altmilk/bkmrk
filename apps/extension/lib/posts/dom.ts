// DOM reads that a page can't redirect. A page can shadow a document's or a
// form's properties with named elements (`<img name="querySelectorAll">`),
// so readers call the prototypes' methods and getters on the nodes instead
// of reading properties of the nodes themselves.

/** Read on first use, so importing this module touches no DOM global. */
let bound:
  | {
      select: typeof Element.prototype.querySelectorAll;
      selectOne: typeof Element.prototype.querySelector;
      getAttribute: typeof Element.prototype.getAttribute;
      hasAttribute: typeof Element.prototype.hasAttribute;
      getAttributeNames: typeof Element.prototype.getAttributeNames;
      contains: typeof Node.prototype.contains;
      compare: typeof Node.prototype.compareDocumentPosition;
      closest: typeof Element.prototype.closest;
      matches: typeof Element.prototype.matches;
      documentElement: (this: Document) => Element | null;
      localName: (this: Element) => string;
      childNodes: (this: Node) => NodeListOf<ChildNode>;
      firstChild: (this: Node) => Node | null;
      nextNode: (this: Node) => Node | null;
      nodeType: (this: Node) => number;
      textContent: (this: Node) => string | null;
      previousSibling: (this: Element) => Element | null;
      nextSibling: (this: Element) => Element | null;
      firstElement: (this: Element) => Element | null;
      parentElement: (this: Node) => Element | null;
      connected: (this: Node) => boolean;
      byTag: typeof Element.prototype.getElementsByTagName;
    }
  | undefined;

function dom(): NonNullable<typeof bound> {
  if (bound === undefined) {
    const getter = <T>(prototype: object, name: string) => Object.getOwnPropertyDescriptor(prototype, name)?.get as T;
    bound = {
      select: Element.prototype.querySelectorAll,
      selectOne: Element.prototype.querySelector,
      getAttribute: Element.prototype.getAttribute,
      hasAttribute: Element.prototype.hasAttribute,
      getAttributeNames: Element.prototype.getAttributeNames,
      contains: Node.prototype.contains,
      compare: Node.prototype.compareDocumentPosition,
      closest: Element.prototype.closest,
      matches: Element.prototype.matches,
      documentElement: getter(Document.prototype, "documentElement"),
      localName: getter(Element.prototype, "localName"),
      childNodes: getter(Node.prototype, "childNodes"),
      firstChild: getter(Node.prototype, "firstChild"),
      nextNode: getter(Node.prototype, "nextSibling"),
      nodeType: getter(Node.prototype, "nodeType"),
      textContent: getter(Node.prototype, "textContent"),
      previousSibling: getter(Element.prototype, "previousElementSibling"),
      nextSibling: getter(Element.prototype, "nextElementSibling"),
      firstElement: getter(Element.prototype, "firstElementChild"),
      parentElement: getter(Node.prototype, "parentElement"),
      connected: getter(Node.prototype, "isConnected"),
      byTag: Element.prototype.getElementsByTagName,
    };
  }
  return bound;
}

export function rootOf(document: Document): Element | null {
  return dom().documentElement.call(document);
}

/** Indexes the list: Firefox's content scripts see a page's lists through Xray wrappers, which deny their iterator. */
function listed<T>(list: { readonly length: number; readonly [index: number]: T }): T[] {
  const out: T[] = [];
  for (let i = 0; i < list.length; i++) out.push(list[i] as T);
  return out;
}

export function connected(node: Node): boolean {
  return dom().connected.call(node);
}

export function sizeOf(root: Element): number {
  return dom().byTag.call(root, "*").length;
}

export function all(root: Element, selector: string): Element[] {
  return listed(dom().select.call(root, selector));
}

export function one(root: Element, selector: string): Element | null {
  return dom().selectOne.call(root, selector);
}

export function attr(element: Element, name: string): string | null {
  return dom().getAttribute.call(element, name);
}

export function has(element: Element, name: string): boolean {
  return dom().hasAttribute.call(element, name);
}

export function closest(element: Element, selector: string): Element | null {
  return dom().closest.call(element, selector);
}

export function matches(element: Element, selector: string): boolean {
  return dom().matches.call(element, selector);
}

export function nameOf(element: Element): string {
  return dom().localName.call(element);
}

export function children(node: Node): ChildNode[] {
  return listed(dom().childNodes.call(node));
}

export function isElement(node: Node): node is Element {
  return dom().nodeType.call(node) === 1;
}

export function isText(node: Node): node is Text {
  return dom().nodeType.call(node) === 3;
}

export function contentOf(node: Node): string {
  return dom().textContent.call(node) ?? "";
}

const TEXT_NODES = 1_000;
const TEXT_READ = 4_096;

/**
 * Whether `element`'s trimmed text runs to at least `min` characters, judged
 * from its first `TEXT_NODES` nodes and `TEXT_READ` characters, so a long
 * text costs no more than a short one.
 */
export function holdsText(element: Element, min: number): boolean {
  const { firstChild, nextNode } = dom();
  let nodes = 0;
  let read = 0;
  let start = -1;
  for (let node = firstChild.call(element); node !== null && nodes < TEXT_NODES && read < TEXT_READ; nodes++) {
    if (isText(node)) {
      const end = Math.min(node.length, TEXT_READ - read);
      const data = node.substringData(0, end);
      for (let i = 0; i < end; i++) {
        if (/\s/.test(data.charAt(i))) continue;
        if (start < 0) start = read + i;
        if (read + i - start + 1 >= min) return true;
      }
      read += end;
    }
    let next = isElement(node) ? firstChild.call(node) : null;
    for (let at: Node | null = node; next === null && at !== null && at !== element; at = parentOf(at)) next = nextNode.call(at);
    node = next;
  }
  return false;
}

export function parentOf(node: Node): Element | null {
  return dom().parentElement.call(node);
}

export function attributeNames(element: Element): string[] {
  return dom().getAttributeNames.call(element);
}

export function contains(node: Node, other: Node): boolean {
  return dom().contains.call(node, other);
}

export function before(node: Node, other: Node): boolean {
  return (dom().compare.call(node, other) & 4) !== 0;
}

export function displayOf(element: Element): string | undefined {
  try {
    return getComputedStyle(element).display || undefined;
  } catch {
    return undefined;
  }
}

export function previousOf(element: Element): Element | null {
  return dom().previousSibling.call(element);
}

export function firstOf(element: Element): Element | null {
  return dom().firstElement.call(element);
}

export function nextOf(element: Element): Element | null {
  return dom().nextSibling.call(element);
}

const CLIPS = new Set(["hidden", "clip"]);
const BOXLESS = new Set(["inline", "contents"]);

/**
 * Whether the page shows `element`, by the rule the page-text reader follows.
 * The contents of a closed `<details>` count as shown, since the user can
 * open it. `hiding` caches whether an element hides what it holds, so posts
 * that share parents read each parent's style once.
 */
export function shownElement(element: Element, hiding: Map<Element, boolean>): boolean {
  try {
    const own = getComputedStyle(element);
    if (own.visibility === "hidden" || own.visibility === "collapse") return false;
    for (let node: Element | null = element; node !== null; node = parentOf(node)) {
      let hides = hiding.get(node);
      if (hides === undefined) {
        const style = getComputedStyle(node);
        hides =
          style.display === "none" ||
          style.contentVisibility === "hidden" ||
          (!BOXLESS.has(style.display) && (CLIPS.has(style.overflowX) || CLIPS.has(style.overflowY)) && "offsetWidth" in node && ((node as HTMLElement).offsetWidth === 0 || (node as HTMLElement).offsetHeight === 0));
        hiding.set(node, hides);
      }
      if (hides) return false;
    }
    return true;
  } catch {
    // An element whose style can't be read, as in a document without a view, counts as shown.
    return true;
  }
}
