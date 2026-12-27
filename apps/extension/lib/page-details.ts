// Reads a page's typed details from the schema.org data and meta elements it
// publishes. It runs in the extension's isolated world, fetches nothing, and
// changes nothing in the page. The background checks what it returns again
// (`prepareDetails`).
import { DETAILS_LIMITS, prepareDetails, type BookmarkDetails, type RepositoryDetails } from "@bkmrk/core/details";
import { addressLike } from "@bkmrk/core/paper";
import { DetailsTimeout, metaDetails, metaPaper, outranksAs, paperTies, ReadBudget, sameVideo, schemaReads, withMeta, withPaper, withVideo, type DataPage, type PageMeta, type PageThread, type SchemaRead } from "@bkmrk/core/schema-details";
import type { PaperDetails, QuestionDetails } from "@bkmrk/core/details";
import { mediaOutranks, withMediaMeta, type PageWork } from "@bkmrk/core/media-schema";
import { metaEntity, withEntityMeta, type PageEntity } from "@bkmrk/core/entity-schema";
import { discussionHint } from "./discussion-hints.ts";
import { LIMITS } from "./page-reader.ts";
import { paperHint, withPaperHint } from "./paper-hints.ts";
import { discussionItems, MICRODATA_QUESTIONS, questionAround, questionHint, questionItems, RDFA_QUESTIONS, type QuestionHint, type QuestionMarkup } from "./question-markup.ts";
import { repositoryHint } from "./repository-hints.ts";
import { snippetHint } from "./snippet-hints.ts";
import { videoHint, withHint } from "./video-hints.ts";

/** The lengths are in UTF-16 code units. */
export const JSON_LD_SCRIPTS = 50;
export const JSON_LD_LENGTH = 512 * 1024;
const JSON_LD_TOTAL = 2 * 1024 * 1024;
const MARKUP_ELEMENTS = 5_000;
const MARKUP_DEPTH = 6;
/** A read that runs longer than this gives no details. */
export const DETAILS_BUDGET_MS = 250;
/** High, since a large collaboration's paper writes thousands of `citation_author` elements before its other tags. */
const META_ELEMENTS = 20_000;

/** A script's text inside a CDATA section that block or line comments hide from JavaScript, as Letterboxd and other XHTML-minded pages write JSON-LD. */
const CDATA = /^\s*(?:\/\*\s*<!\[CDATA\[\s*\*\/|\/\/\s*<!\[CDATA\[)([^]*?)(?:\/\*\s*\]\]>\s*\*\/|\/\/\s*\]\]>)\s*$/;

export function jsonLd(document: Document, budget: ReadBudget): unknown[] {
  const roots: unknown[] = [];
  let total = 0;
  const scripts = document.getElementsByTagName("script");
  for (let i = 0; i < scripts.length && roots.length < JSON_LD_SCRIPTS; i++) {
    budget.check();
    const script = scripts[i] as HTMLScriptElement;
    if (!/^\s*application\/ld\+json\s*(?:;|$)/i.test(script.type)) continue;
    const text = script.textContent ?? "";
    if (text.length > JSON_LD_LENGTH || total + text.length > JSON_LD_TOTAL) continue;
    total += text.length;
    try {
      roots.push(JSON.parse(text) as unknown);
    } catch {
      const inner = CDATA.exec(text)?.[1];
      try {
        if (inner !== undefined) roots.push(JSON.parse(inner) as unknown);
      } catch {
        // Not JSON inside either.
      }
    }
  }
  return roots;
}

export interface Markup {
  scope: string;
  type: string;
  property: string;
}

export const MICRODATA: Markup = { scope: "itemscope", type: "itemtype", property: "itemprop" };
export const RDFA: Markup = { scope: "typeof", type: "typeof", property: "property" };

const ADDRESS_PROPERTIES = new Set(["url", "mainEntityOfPage"]);

function propertyValue(element: Element, names: readonly string[]): string {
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
      // An enumeration value such as https://schema.org/InStock, and the address a node names as its own or its page's, the only addresses the reader takes.
      const href = (element.getAttribute("href") ?? "").trim();
      if (/^https?:\/\/schema\.org\/\w{1,40}$/.test(href)) return href;
      const own = names.some((name) => ADDRESS_PROPERTIES.has(name.replace(/^schema:/i, "")));
      return own && href.length <= 2_000 && /^(https?:\/\/|\/(?!\/))/i.test(href) ? href : "";
    }
    case "area":
    case "img":
    case "audio":
    case "video":
    case "source":
      return "";
    default:
      return element.textContent ?? "";
  }
}

/**
 * The items of one markup, as plain objects keyed by property name: the
 * top-level items, each with `@type`, a microdata item's http(s) `itemid` as
 * `@id` (for a video without one, its `url` link's http(s) `href`, which
 * only tells whether the video is the page's), and its properties, a nested
 * item as an object. Visits at most
 * `MARKUP_ELEMENTS` elements, and none inside a `<form>`.
 */
export function items(document: Document, markup: Markup, budget: ReadBudget): unknown[] {
  // A form holds what the person typed or is signed in as, such as a comment form's "Commenting as …", so no item inside one counts.
  const tops = [...document.querySelectorAll(`[${markup.scope}]:not([${markup.property}])`)].filter((top) => top.closest("form") === null);
  let visited = 0;
  const read = (scope: Element, depth: number): Record<string, unknown> => {
    const item: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    const types = (scope.getAttribute(markup.type) ?? "").split(/\s+/).filter((type) => type !== "");
    item["@type"] = types.map((type) => type.replace(/^(?:https?:\/\/(?:www\.)?schema\.org\/)/i, "").replace(/^schema:/i, ""));
    const id = markup === MICRODATA ? scope.getAttribute("itemid") : null;
    if (id !== null && id.length <= 2_000 && /^https?:\/\//i.test(id)) item["@id"] = id;
    const add = (name: string, value: unknown) => {
      const known = item[name];
      item[name] = known === undefined ? value : Array.isArray(known) ? [...known, value] : [known, value];
    };
    const video = markup === MICRODATA && item["@id"] === undefined && (item["@type"] as string[]).includes("VideoObject");
    // Skips the insides of nested items, which give their value whole.
    const pending = [...scope.children].reverse();
    while (pending.length > 0 && visited < MARKUP_ELEMENTS) {
      const element = pending.pop() as Element;
      visited++;
      budget.check();
      if (element.localName === "form") continue;
      const names = (element.getAttribute(markup.property) ?? "").split(/\s+/).filter((name) => /^[\w:-]{1,100}$/.test(name) && name !== "__proto__");
      const nested = element.hasAttribute(markup.scope) && (markup === RDFA || element.hasAttribute(markup.type));
      if (names.length > 0) {
        const value = nested && depth < MARKUP_DEPTH ? read(element, depth + 1) : propertyValue(element, names);
        for (const name of names) add(name.replace(/^schema:/i, ""), value);
        if (video && item["@id"] === undefined && names.includes("url") && (element.localName === "link" || element.localName === "a")) {
          const href = element.getAttribute("href") ?? "";
          if (href.length <= 2_000 && /^https?:\/\//i.test(href)) item["@id"] = href;
        }
      }
      if (!nested) for (let i = element.children.length - 1; i >= 0; i--) pending.push(element.children[i] as Element);
    }
    return item;
  };
  const found: unknown[] = [];
  for (let i = 0; i < tops.length && i < 50 && visited < MARKUP_ELEMENTS; i++) found.push(read(tops[i] as Element, 0));
  return found;
}

/** The most values `metaValues` keeps for one key. A paper's authors get as many as its details hold, plus one. */
const META_VALUES = 20;
const AUTHOR_KEYS = new Set(["citation_author", "dc.creator", "dcterms.creator"]);

interface MetaValues {
  values: Map<string, string[]>;
  citationAuthors: number;
}

function metaValues(document: Document, budget: ReadBudget): MetaValues {
  const values = new Map<string, string[]>();
  let citationAuthors = 0;
  const elements = document.head?.getElementsByTagName("meta") ?? [];
  for (let i = 0; i < elements.length && i < META_ELEMENTS; i++) {
    if (i % 256 === 0) budget.check();
    const element = elements[i] as HTMLMetaElement;
    const key = (element.getAttribute("property") ?? element.getAttribute("name") ?? "").toLowerCase();
    const content = element.getAttribute("content");
    if (key === "" || content === null) continue;
    if (key === "citation_author" && content.trim() !== "" && content.length <= 1_000 && !addressLike(content)) citationAuthors++;
    const known = values.get(key);
    if (known === undefined) values.set(key, [content]);
    else if (known.length < (AUTHOR_KEYS.has(key) ? DETAILS_LIMITS.paperAuthors + 1 : META_VALUES)) known.push(content);
  }
  return { values, citationAuthors };
}

/** Elements of a heading whose text isn't the title's: scripts, styles, and what MathJax, KaTeX, and MathML draw for a formula. */
const NOT_TITLE = "script, style, math, mjx-container, mjx-assistive-mml, .MathJax, .katex";
const PAGE_HEADINGS = 5;
const TITLE_LENGTH = 2_000;

export function pageTitles(document: Document): string[] {
  const titles = [document.title.slice(0, TITLE_LENGTH)];
  const headings = document.getElementsByTagName("h1");
  for (let i = 0; i < headings.length && i < PAGE_HEADINGS; i++) {
    const heading = headings[i] as Element;
    let text = "";
    const pending: Node[] = [...heading.childNodes].reverse();
    while (pending.length > 0 && text.length < TITLE_LENGTH) {
      const node = pending.pop() as Node;
      if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? "";
      else if (node.nodeType === Node.ELEMENT_NODE && !(node as Element).matches(NOT_TITLE)) {
        for (let j = node.childNodes.length - 1; j >= 0; j--) pending.push(node.childNodes[j] as Node);
      }
    }
    titles.push(text.slice(0, TITLE_LENGTH));
  }
  return titles.filter((title) => title.trim() !== "");
}

const SCHOLARLY = /^(?:citation_|dc\.|dcterms\.|prism\.)/;

/** `readable`: whether Readability found an article in the page. */
export function pageMeta(document: Document, readable: boolean, budget: ReadBudget): PageMeta {
  const article = document.querySelector("article");
  const { values: metas, citationAuthors } = metaValues(document, budget);
  const value = (name: string) => metas.get(name)?.[0];
  const found: PageMeta = { article: readable && article !== null };
  const set = <K extends keyof PageMeta>(key: K, text: PageMeta[K] | undefined) => {
    if (text !== undefined) found[key] = text;
  };
  set("ogType", value("og:type")?.trim().toLowerCase());
  set("title", value("og:title"));
  set("description", value("og:description") ?? value("description"));
  set("siteName", value("og:site_name"));
  const authors = [...(metas.get("author") ?? []), ...(metas.get("article:author") ?? [])].slice(0, 20);
  if (authors.length > 0) found.authors = authors;
  set("published", value("article:published_time"));
  set("modified", value("article:modified_time"));
  set("section", value("article:section"));
  set("price", value("product:price:amount") ?? value("og:price:amount"));
  set("currency", value("product:price:currency") ?? value("og:price:currency"));
  set("availability", value("product:availability") ?? value("og:availability"));
  set("brand", value("product:brand"));
  set("time", article?.querySelector("time[datetime]")?.getAttribute("datetime") ?? undefined);
  set("url", value("og:url"));
  set("videoDuration", value("video:duration"));
  set("videoReleased", value("video:release_date"));
  set("isbn", value("book:isbn"));
  set("bookReleased", value("book:release_date"));
  set("musicDuration", value("music:duration"));
  set("musicReleased", value("music:release_date"));
  // A business's own contact properties. Their `email` and `website` are never read.
  const contact: NonNullable<PageMeta["contact"]> = {};
  for (const [key, name] of [["street", "street_address"], ["locality", "locality"], ["region", "region"], ["postalCode", "postal_code"], ["country", "country_name"], ["phone", "phone_number"]] as const) {
    const text = value(`business:contact_data:${name}`) ?? value(`restaurant:contact_info:${name}`);
    if (text !== undefined) contact[key] = text;
  }
  if (Object.keys(contact).length > 0) found.contact = contact;
  set("cuisine", value("restaurant:category"));
  set("priceRating", value("restaurant:price_rating"));
  if (["og:video", "og:video:url", "og:video:secure_url", "video:duration"].some((key) => metas.has(key))) found.video = true;
  const scholarly = new Map([...metas].filter(([key]) => SCHOLARLY.test(key)));
  if (scholarly.size > 0) {
    found.scholarly = scholarly;
    found.citationAuthors = citationAuthors;
  }
  return found;
}

/** Fills the data's gaps from the hint, whose owner and name stand, since it matched them to the address. */
function withRepository(data: RepositoryDetails | undefined, hint: RepositoryDetails): RepositoryDetails {
  if (data === undefined) return hint;
  const joined = prepareDetails({ ...hint, ...data, owner: hint.owner, name: hint.name });
  return joined?.type === "repository" ? joined : hint;
}

/**
 * Reads the typed details a page publishes in its JSON-LD, microdata, and
 * RDFa, in that order, with gaps filled from its meta elements and from what
 * a known host's page shows (the hints).
 *
 * A type counts only when the data describes the page's own subject, by its
 * address, title, or main heading, and it never replaces a more specific
 * reading:
 * - A recipe, a product, or an article outranks a video unless only the
 *   video is the page's main entity.
 * - A paper replaces only nothing, an article, or a post (`outranksAs`); a
 *   question does too, on a page without a paper.
 * - A discussion replaces only nothing or an article the page doesn't
 *   declare as its main entity.
 * - A work (a book, a movie, a podcast, music) or an entity (an event, a
 *   place, an app, a job) that the data declares follows `mediaOutranks`'s
 *   order. One only Open Graph declares, like a snippet, counts only where
 *   the page reads as nothing else or as an article from meta elements alone.
 *
 * `readable` tells whether Readability found an article, and `discussions:
 * false` reads the page as if it had none. `undefined` for a page that
 * publishes no type bkmrk reads, that describes an order or an invoice, or
 * that is over the element limit or `budgetMs`.
 */
export function readDetails(document: Document, readable: boolean, budgetMs = DETAILS_BUDGET_MS, clock: () => number = () => performance.now(), address = document.URL, discussions = true): BookmarkDetails | undefined {
  if (document.getElementsByTagName("*").length > LIMITS.elements) return undefined;
  const budget = new ReadBudget(clock, clock() + budgetMs);
  try {
    const pageInfo = pageMeta(document, readable, budget);
    const page: DataPage = { address, ...(pageInfo.ogType !== undefined && { ogType: pageInfo.ogType }), ...(pageInfo.url !== undefined && { ogUrl: pageInfo.url }), titles: pageTitles(document), title: document.title.slice(0, TITLE_LENGTH) };
    let video: SchemaRead | undefined;
    let other: SchemaRead | undefined;
    let described: PaperDetails | undefined;
    let question: QuestionDetails | undefined;
    let thread: PageThread | undefined;
    let media: PageWork | undefined;
    let entity: PageEntity | undefined;
    let faq = false;
    for (const [source, read] of [() => jsonLd(document, budget), () => items(document, MICRODATA, budget), () => items(document, RDFA, budget)].entries()) {
      const reads = schemaReads(read(), page, budget);
      // An order or an invoice gives nothing, its meta elements included.
      if (reads === null) return undefined;
      described ??= reads.paper;
      media ??= reads.media;
      entity ??= reads.entity;
      faq ||= reads.faq === true;
      // The markup reads stop at `MARKUP_ELEMENTS`, which a question's answers can pass, so `markupQuestion` reads those.
      if (source === 0) {
        question = reads.question;
        thread = reads.discussion;
      }
      const next = reads.read;
      if (next === undefined) continue;
      if (next.details.type !== "video") other ??= next;
      else if (video === undefined) video = next;
      else if (sameVideo(video, next) && video.details.type === "video") {
        video = { ...video, details: withVideo(video.details, next.details), main: video.main || next.main, covers: video.covers ?? next.covers };
      }
      if (other?.main === true && other.details.type !== "post") break;
    }
    budget.check();
    const found = withoutPaper(document, address, pageInfo, video, other, budget);
    // Nothing, or an article read from meta elements alone.
    const open = found === undefined || (other === undefined && video === undefined && found.type === "article");
    const work = media === undefined ? undefined : withMediaMeta(media.details, pageInfo, address);
    const outranks = (details: BookmarkDetails | undefined) => work !== undefined && media !== undefined && mediaOutranks(work, details, { og: media.og, videoMain: video?.main === true, open });
    const declaredWork = media?.og === false ? work : undefined;
    // An entity the data declares comes before any work, but a place or an app never before an article the data declares as the page's own.
    const meta = entity === undefined ? metaEntity(pageInfo, address, page) : undefined;
    const thing = entity !== undefined ? { details: withEntityMeta(entity.details, pageInfo, address), og: entity.og, bare: entity.bare === true } : meta === undefined ? undefined : { details: meta, og: true, bare: false };
    const articleMain = other?.main === true && other.details.type === "article";
    // A job posting that names no address counts only where the page reads as nothing at all.
    const thingOutranks = (details: BookmarkDetails | undefined) => thing !== undefined && (!thing.bare || details === undefined) && mediaOutranks(thing.details, details, { og: thing.og, videoMain: video?.main === true, open, articleMain });
    if (thing !== undefined && !thing.og && thingOutranks(found)) return thing.details;
    if (declaredWork !== undefined && declaredWork.type !== "book" && outranks(found)) return declaredWork;
    const tagged = metaPaper(pageInfo, described !== undefined);
    const own = tagged !== undefined && paperTies(tagged, page) ? withPaper(tagged, described) : described;
    // Gists and pastes declare themselves articles in meta elements, so a snippet replaces only that or nothing.
    const settled = (details: BookmarkDetails | undefined) => (open && details === found ? (snippetHint(document, address, budget)?.details ?? details) : details);
    if (own !== undefined && outranksAs(found)) return withPaperHint(own, paperHint(document, address, budget));
    if (!outranksAs(found)) return settled(found);
    if (declaredWork !== undefined) return declaredWork;
    if (!faq) {
      const hint = questionHint(document, address, budget);
      if (question === undefined) {
        let marked = markupQuestion(document, page, hint, budget, MICRODATA_QUESTIONS);
        if (marked === undefined) marked = markupQuestion(document, page, hint, budget, RDFA_QUESTIONS);
        // `null` is an FAQ page, which gives no question.
        if (marked !== null) question = marked;
      }
      if (question !== undefined) return withQuestionHint(question, hint);
    }
    const rest = work !== undefined && outranks(found) ? work : thing !== undefined && thingOutranks(found) ? thing.details : found;
    if (!discussions) return settled(rest);
    const declaredOver = found === undefined || (found.type === "article" && !(other?.main === true && other.details.type === "article"));
    const counts = (read: PageThread | undefined) => read !== undefined && (read.declared ? declaredOver : open);
    for (const next of [() => thread, () => markupDiscussion(document, page, budget, MICRODATA_QUESTIONS), () => markupDiscussion(document, page, budget, RDFA_QUESTIONS)]) {
      const read = next();
      if (read !== undefined && counts(read)) return read.details;
    }
    return (open ? discussionHint(document, address, budget) : undefined) ?? settled(rest);
  } catch (error) {
    if (error instanceof DetailsTimeout) return undefined;
    throw error;
  }
}

/** The question the page's microdata or RDFa describes as the page's; `null` when that markup describes an FAQ page. */
function markupQuestion(document: Document, page: DataPage, hint: QuestionHint | undefined, budget: ReadBudget, markup: QuestionMarkup): QuestionDetails | null | undefined {
  const { scope, type } = markup;
  if (document.querySelector(`[${scope}][${type}*="Question" i], [${scope}][${type}*="FAQPage" i]`) === null) return undefined;
  const { roots, questions } = questionItems(document, budget, hint !== undefined, markup);
  const tied = hint === undefined ? undefined : questionAround(questions, hint.element, markup);
  const reads = schemaReads(roots, tied === undefined ? page : { ...page, tied: new Set([tied]) }, budget);
  if (reads?.faq === true) return null;
  return reads?.question;
}

function markupDiscussion(document: Document, page: DataPage, budget: ReadBudget, markup: QuestionMarkup): PageThread | undefined {
  const { scope, type } = markup;
  if (document.querySelector(`[${scope}][${type}*="DiscussionForumPosting" i]`) === null) return undefined;
  return schemaReads(discussionItems(document, budget, markup), page, budget)?.discussion;
}

function withQuestionHint(question: QuestionDetails, hint: QuestionHint | undefined): QuestionDetails {
  if (hint === undefined || hint.tags.length === 0 || question.tags !== undefined) return question;
  const joined = prepareDetails({ ...question, tags: hint.tags });
  return joined?.type === "question" ? joined : question;
}

function withoutPaper(document: Document, address: string, pageInfo: PageMeta, video: SchemaRead | undefined, other: SchemaRead | undefined, budget: ReadBudget): BookmarkDetails | undefined {
  const repository = repositoryHint(document, address, budget);
  const described = other?.details.type === "repository" ? other.details : undefined;
  // GitLab's and Forgejo's markers can appear on any site, so there anything the data describes outranks the hint.
  const stands = repository?.anyHost === true ? (other === undefined || described !== undefined || other.details.type === "post") && video === undefined : other === undefined || described !== undefined || other.details.type === "post" || other.main !== true;
  if (repository !== undefined && stands) return withRepository(described, repository.details);
  const outranks = other !== undefined && other.details.type !== "post" && (other.main || video?.main !== true);
  if (outranks && other !== undefined) return withMeta(other.details, pageInfo, address);
  // After an in-page navigation the data can still describe the last video, so the hint reads the one the document shows.
  const hint = videoHint(document, address, budget);
  const found = video !== undefined && video.details.type === "video" ? withHint(video.details, hint, address) : (hint?.details ?? other?.details);
  if (found === undefined) {
    const meta = metaDetails(pageInfo, address);
    return meta?.type === "video" ? withHint(meta, undefined, address) : meta;
  }
  const read = withMeta(found, pageInfo, address);
  return read.type === "video" ? withHint(read, undefined, address) : read;
}
