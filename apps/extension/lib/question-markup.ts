// Reads questions and discussion threads from a page's microdata or RDFa. The
// markup can wrap thousands of elements of answers and replies, so the reader
// takes each answer by its own item and never walks into replies. It uses only
// the DOM: no page scripts' variables, and nothing fetched.
import type { ReadBudget } from "@bkmrk/core/schema-details";
import { hiding, isInterface } from "./page-reader.ts";

const QUESTION_ITEMS = 10;
const ANSWER_ITEMS = 200;
const QUESTION_ELEMENTS = 40_000;
const TEXT_LENGTH = 40_000;

/** `text` properties hold what a person wrote, so the reader takes them whole and doesn't look for properties inside. */
interface ItemProperties {
  text: ReadonlySet<string>;
  values: ReadonlySet<string>;
  addresses: ReadonlySet<string>;
}

const QUESTION_PROPERTIES: ItemProperties = {
  text: new Set(["text", "name", "headline"]),
  values: new Set(["upvoteCount", "downvoteCount", "answerCount", "dateCreated", "datePublished", "keywords", "url", "author", "creator", "parentItem"]),
  addresses: new Set(["url", "parentItem"]),
};

const DISCUSSION_PROPERTIES: ItemProperties = {
  text: new Set(["text", "articleBody", "name", "headline"]),
  values: new Set([
    "upvoteCount",
    "downvoteCount",
    "commentCount",
    "dateCreated",
    "datePublished",
    "keywords",
    "articleSection",
    "url",
    "author",
    "creator",
    "mainEntityOfPage",
    "sharedContent",
    "interactionStatistic",
    "interactionType",
    "userInteractionCount",
  ]),
  addresses: new Set(["url", "mainEntityOfPage", "sharedContent"]),
};
const ANSWER_PROPERTIES = new Set(["acceptedAnswer", "suggestedAnswer"]);

const BLOCKS = new Set(["p", "div", "li", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "table", "tr", "section", "article", "details", "summary", "dd", "dt", "dl", "figure", "figcaption", "hr"]);
/** Scripts, controls, editors with their previews, and what MathJax and KaTeX draw for a formula, whose TeX source is read instead. */
const NOT_TEXT = "script, style, template, noscript, button, svg, math, mjx-container, mjx-assistive-mml, .MathJax_Preview, .MathJax, .MathJax_Display, .MathJax_SVG, .MJX_Assistive_MathML, .katex-html, [hidden], form, .wmd-preview, .d-editor-preview";

/** How much of `element` is hidden or not content: `own` means only its own text nodes, since `visibility: hidden` lets children show. */
function unpublished(element: Element): "all" | "own" | "none" {
  if (element.matches(NOT_TEXT) || isInterface(element)) return "all";
  const view = element.ownerDocument.defaultView;
  const hidden = view === null ? undefined : hiding(element, view.getComputedStyle(element));
  return hidden === undefined ? "none" : hidden === "text" ? "own" : "all";
}

function pushChildren(pending: (Node | null)[], element: Element, shown: "own" | "none"): void {
  for (let i = element.childNodes.length - 1; i >= 0; i--) {
    const child = element.childNodes[i] as Node;
    if (shown === "none" || child.nodeType !== Node.TEXT_NODE) pending.push(child);
  }
}

class Visits {
  #left = QUESTION_ELEMENTS;
  readonly #budget: ReadBudget;

  constructor(budget: ReadBudget) {
    this.#budget = budget;
  }

  spend(): boolean {
    if (this.#left % 256 === 0) this.#budget.check();
    if (this.#left <= 0) return false;
    this.#left--;
    return true;
  }
}

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The TeX source of a formula MathJax 2 or KaTeX drew, in `$…$`, or `$$…$$` for a display formula. */
function texOf(element: Element): string | undefined {
  if (element.localName === "script") {
    const type = element.getAttribute("type") ?? "";
    if (!/^math\/tex\b/i.test(type)) return undefined;
    const fence = /mode\s*=\s*display/i.test(type) ? "$$" : "$";
    return `${fence}${(element.textContent ?? "").trim()}${fence}`;
  }
  if (element.localName === "annotation" && element.getAttribute("encoding") === "application/x-tex") return `$${(element.textContent ?? "").trim()}$`;
  return undefined;
}

function preText(pre: Element, visits: Visits): string {
  let text = "";
  const pending: (Node | null)[] = [];
  pushChildren(pending, pre, "none");
  while (pending.length > 0 && text.length < TEXT_LENGTH) {
    const node = pending.pop() as Node;
    if (node.nodeType === Node.TEXT_NODE) {
      text += node.textContent ?? "";
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || !visits.spend()) continue;
    const shown = unpublished(node as Element);
    if (shown !== "all") pushChildren(pending, node as Element, shown);
  }
  return text;
}

/** The element's text as markup that `textBlocks` reads: escaped, with `<pre>`, `</p>`, and `<br>` kept, and formulas as TeX. */
function markupText(root: Element, visits: Visits): string {
  let text = "";
  // `null` marks the end of a block element.
  const pending: (Node | null)[] = [];
  const own = unpublished(root);
  if (own !== "all") pushChildren(pending, root, own);
  while (pending.length > 0 && text.length < TEXT_LENGTH) {
    const node = pending.pop() as Node | null;
    if (node === null) {
      text += "</p>";
      continue;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      text += escape(node.textContent ?? "");
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || !visits.spend()) continue;
    const element = node as Element;
    const tex = element.localName === "script" || element.localName === "annotation" ? texOf(element) : undefined;
    if (tex !== undefined) {
      text += escape(tex);
      continue;
    }
    // KaTeX keeps its source in an annotation inside the MathML it hides.
    const annotation = element.matches(".katex") ? element.querySelector('annotation[encoding="application/x-tex"]') : null;
    if (annotation !== null) {
      text += escape(texOf(annotation) ?? "");
      continue;
    }
    const shown = unpublished(element);
    if (shown === "all") continue;
    if (element.localName === "br") {
      text += "<br>";
      continue;
    }
    if (element.localName === "pre") {
      text += `<pre>${escape(preText(element, visits))}</pre>`;
      continue;
    }
    if (BLOCKS.has(element.localName)) {
      text += "</p>";
      pending.push(null);
    }
    pushChildren(pending, element, shown);
  }
  return text.slice(0, TEXT_LENGTH);
}

export interface QuestionMarkup {
  scope: string;
  type: string;
  property: string;
  id?: string;
}

export const MICRODATA_QUESTIONS: QuestionMarkup = { scope: "itemscope", type: "itemtype", property: "itemprop", id: "itemid" };
export const RDFA_QUESTIONS: QuestionMarkup = { scope: "typeof", type: "typeof", property: "property" };

function typesOf(element: Element, markup: QuestionMarkup): string[] {
  return (element.getAttribute(markup.type) ?? "")
    .split(/\s+/)
    .filter((type) => type !== "")
    .map((type) => type.replace(/^(?:https?:\/\/(?:www\.)?schema\.org\/)/i, "").replace(/^schema:/i, ""));
}

function propertiesOf(element: Element, markup: QuestionMarkup): string[] {
  return (element.getAttribute(markup.property) ?? "")
    .split(/\s+/)
    .filter((name) => /^[\w:-]{1,100}$/.test(name))
    .map((name) => name.replace(/^schema:/i, ""))
    .filter((name) => name !== "__proto__");
}

/** A property's value as microdata defines it: `content`, a time's `datetime`, a link's address, else the text. */
function propertyValue(element: Element, name: string, addresses: ReadonlySet<string>): string {
  const content = element.getAttribute("content");
  if (content !== null) return content;
  switch (element.localName) {
    case "meta":
      return "";
    case "time":
      return element.getAttribute("datetime") ?? element.textContent ?? "";
    case "data":
    case "meter":
      return element.getAttribute("value") ?? "";
    case "a":
    case "link": {
      const href = (element.getAttribute("href") ?? "").trim();
      return addresses.has(name) && href.length <= 2_000 && /^(https?:\/\/|\/(?!\/))/i.test(href) ? href : "";
    }
    default:
      return (element.textContent ?? "").slice(0, 1_000);
  }
}

type Item = Record<string, unknown>;

/** Reads an author or a counter as an item one level deep and walks into no other item; answers aren't read here. */
function readItem(scope: Element, markup: QuestionMarkup, visits: Visits, properties: ItemProperties = QUESTION_PROPERTIES, depth = 0): Item {
  const item: Item = Object.create(null) as Item;
  item["@type"] = typesOf(scope, markup);
  const id = markup.id === undefined ? null : scope.getAttribute(markup.id);
  if (id !== null && id.length <= 2_000 && /^https?:\/\//i.test(id)) item["@id"] = id;
  const add = (name: string, value: unknown) => {
    const known = item[name];
    item[name] = known === undefined ? value : Array.isArray(known) ? [...known, value] : [known, value];
  };
  const pending = [...scope.children].reverse();
  while (pending.length > 0 && visits.spend()) {
    const element = pending.pop() as Element;
    if (element.localName === "form") continue;
    const names = propertiesOf(element, markup);
    const nested = element.hasAttribute(markup.scope);
    const text = names.some((name) => properties.text.has(name));
    for (const name of names) {
      if (properties.text.has(name)) add(name, nested ? "" : element.hasAttribute("content") ? escape(element.getAttribute("content") ?? "") : markupText(element, visits));
      else if (properties.values.has(name)) add(name, nested ? (depth < 1 ? readItem(element, markup, visits, properties, depth + 1) : Object.create(null)) : propertyValue(element, name, properties.addresses));
    }
    if (!nested && !text) for (let i = element.children.length - 1; i >= 0; i--) pending.push(element.children[i] as Element);
  }
  return item;
}

const parentItem = (element: Element, markup: QuestionMarkup) => element.parentElement?.closest(`[${markup.scope}]`) ?? null;

/**
 * The page's questions as schema.org nodes for `schemaReads`; `questions` maps
 * each question's element to its node. Skips anything in a `<form>`. Stack
 * Exchange marks its top answer `acceptedAnswer` even when the asker accepted
 * none, so there an answer counts as accepted only with `.accepted-answer`.
 */
export function questionItems(document: Document, budget: ReadBudget, stackExchange = false, markup = MICRODATA_QUESTIONS): { roots: unknown[]; questions: Map<Element, unknown> } {
  const visits = new Visits(budget);
  const roots: unknown[] = [];
  const nodes = new Map<Element, unknown>();
  const scopes = document.querySelectorAll(`[${markup.scope}][${markup.type}]`);
  let questions = 0;
  for (let i = 0; i < scopes.length && questions < QUESTION_ITEMS; i++) {
    if (i % 256 === 0) budget.check();
    const scope = scopes[i] as Element;
    const types = typesOf(scope, markup);
    if (scope.closest("form") !== null) continue;
    if (types.includes("FAQPage")) {
      roots.push({ "@type": ["FAQPage"] });
      continue;
    }
    if (!types.includes("Question")) continue;
    questions++;
    const node = readItem(scope, markup, visits);
    const answers = scope.querySelectorAll(`[${markup.scope}][${markup.property}]`);
    let read = 0;
    for (let j = 0; j < answers.length && read < ANSWER_ITEMS; j++) {
      const answer = answers[j] as Element;
      let names = propertiesOf(answer, markup).filter((name) => ANSWER_PROPERTIES.has(name));
      if (names.length === 0 || parentItem(answer, markup) !== scope) continue;
      if (stackExchange && answer.classList.contains("answer")) names = [answer.classList.contains("accepted-answer") ? "acceptedAnswer" : "suggestedAnswer"];
      read++;
      const value = readItem(answer, markup, visits);
      for (const name of names) node[name] = [...((node[name] as unknown[] | undefined) ?? []), value];
    }
    const page = propertiesOf(scope, markup).includes("mainEntity") ? parentItem(scope, markup) : null;
    roots.push(page !== null && typesOf(page, markup).includes("QAPage") ? { "@type": ["QAPage"], mainEntity: node } : node);
    nodes.set(scope, node);
  }
  return { roots, questions: nodes };
}

const DISCUSSION_ITEMS = 10;

/** The page's discussion threads as schema.org nodes for `schemaReads`, without their replies. Skips anything in a `<form>`. */
export function discussionItems(document: Document, budget: ReadBudget, markup = MICRODATA_QUESTIONS): unknown[] {
  const visits = new Visits(budget);
  const roots: unknown[] = [];
  const scopes = document.querySelectorAll(`[${markup.scope}][${markup.type}]`);
  for (let i = 0; i < scopes.length && roots.length < DISCUSSION_ITEMS; i++) {
    if (i % 256 === 0) budget.check();
    const scope = scopes[i] as Element;
    if (!typesOf(scope, markup).includes("DiscussionForumPosting") || scope.closest("form") !== null) continue;
    const node = readItem(scope, markup, visits, DISCUSSION_PROPERTIES);
    const page = propertiesOf(scope, markup).includes("mainEntity") ? parentItem(scope, markup) : null;
    roots.push(page === null ? node : { "@type": typesOf(page, markup), mainEntity: node });
  }
  return roots;
}

export function questionAround(questions: ReadonlyMap<Element, unknown>, element: Element, markup = MICRODATA_QUESTIONS): unknown {
  for (let at = element.closest(`[${markup.scope}]`); at !== null; at = parentItem(at, markup)) {
    const node = questions.get(at);
    if (node !== undefined) return node;
  }
  return undefined;
}

const STACK_EXCHANGE = /^(?:(?:[a-z]{2}|meta|[a-z]{2}\.meta)\.)?(?:stackoverflow\.com|superuser\.com|serverfault\.com|askubuntu\.com|mathoverflow\.net|stackapps\.com)$|^(?:[a-z\d-]+\.){1,2}stackexchange\.com$/;

export interface QuestionHint {
  element: Element;
  tags: string[];
}

/** Stack Exchange allows five. */
const HINT_TAGS = 10;
/** Holds what users wrote, so hints read nothing from it. */
const USER_CONTENT = ".s-prose, .js-post-body, [itemprop~='text']";

export function stackExchangeQuestion(address: string): string | undefined {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || !STACK_EXCHANGE.test(url.hostname.toLowerCase())) return undefined;
  return /^\/questions\/(\d{1,20})(?:\/|$)/.exec(url.pathname)?.[1];
}

export function questionHint(document: Document, address: string, budget: ReadBudget): QuestionHint | undefined {
  budget.check();
  const id = stackExchangeQuestion(address);
  if (id === undefined) return undefined;
  const element = [...document.querySelectorAll(`[data-questionid="${id}"]`)].find((found) => found.classList.contains("question") && found.closest(USER_CONTENT) === null);
  if (element === undefined) return undefined;
  const tags: string[] = [];
  for (const link of element.querySelectorAll(".post-taglist a.post-tag")) {
    if (link.closest(USER_CONTENT) !== null) continue;
    const tag = (link.textContent ?? "").trim();
    if (tag !== "" && !tags.includes(tag)) tags.push(tag);
    if (tags.length === HINT_TAGS) break;
  }
  budget.check();
  return { element, tags };
}

export function writtenText(element: Element, budget: ReadBudget): string {
  return markupText(element, new Visits(budget));
}
