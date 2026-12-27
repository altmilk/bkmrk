import { DETAILS_LIMITS, parseAmount, parsePriceRange, parseDate, parseDuration, parseSeconds, plainLines, plainText, prepareDetails, repositoryPath, type Availability, type BookmarkDetails, type DetailsType, type DiscussionDetails, type PaperDetails, type QuestionDetails, type VideoDetails } from "./details.ts";
import { addressLike, arxivAbsId, paperTitleKey, parseArxivId, parseDoi, parsePaperDate, titleTies } from "./paper.ts";
import { CHROME_ROLES, CHROME_TAGS } from "./page-text.ts";
import { hostPostSite } from "./posts.ts";
import { mediaOutranks, noteMedia, pageMedia, type PageWork } from "./media-schema.ts";
import type { MediaDetails } from "./media.ts";
import { noteEntity, pageEntity, type EntityMentions, type PageEntity } from "./entity-schema.ts";
import type { EntityDetails } from "./entity.ts";

// Reads typed details from schema.org data, given as plain objects of property
// names. Every value is the page's, so each read checks its type.

const WALK_DEPTH = 8;
const WALK_NODES = 2_000;
const VALUE_DEPTH = 4;
const OFFERS = 50;
export const READ_NODES = 10_000;

export class DetailsTimeout extends Error {}

/** The nodes and time one page read may spend, shared by every `schemaDetails` call of that read. */
export class ReadBudget {
  readonly #now: () => number;
  readonly #deadline: number;
  #left: number;

  constructor(now: () => number = () => 0, deadline = Number.POSITIVE_INFINITY, nodes = READ_NODES) {
    this.#now = now;
    this.#deadline = deadline;
    this.#left = nodes;
  }

  check(): void {
    if (this.#now() > this.#deadline) throw new DetailsTimeout("the read of the page's details ran out of time");
  }

  spend(): boolean {
    this.check();
    if (this.#left <= 0) return false;
    this.#left--;
    return true;
  }
}

/** Types a node's own type names. A question, a discussion, a media work, or an entity reads only when it is the page's own (`pageQuestion`, `pageDiscussion`, `pageMedia`, `pageEntity`). */
type NodeKind = Exclude<DetailsType, "question" | "discussion" | "snippet" | MediaDetails["type"] | EntityDetails["type"]>;

const TYPES: Record<string, NodeKind> = {
  Article: "article",
  NewsArticle: "article",
  BlogPosting: "article",
  TechArticle: "article",
  ScholarlyArticle: "article",
  Report: "article",
  AnalysisNewsArticle: "article",
  OpinionNewsArticle: "article",
  ReportageNewsArticle: "article",
  ReviewNewsArticle: "article",
  BackgroundNewsArticle: "article",
  LiveBlogPosting: "article",
  Product: "product",
  IndividualProduct: "product",
  ProductModel: "product",
  ProductGroup: "product",
  SomeProducts: "product",
  Recipe: "recipe",
  SocialMediaPosting: "post",
  DiscussionForumPosting: "post",
  VideoObject: "video",
  SoftwareSourceCode: "repository",
};

/** Which type wins when a node has several; the lowest wins. */
const RANK: Record<DetailsType, number> = { recipe: 0, product: 1, article: 2, video: 3, repository: 4, post: 5, paper: 6, question: 7, discussion: 8, book: 9, movie: 10, podcast: 11, music: 12, event: 13, place: 14, app: 15, job: 16, snippet: 17 };
/** A video or a repository gives way to these unless the page names it as its `mainEntity`: a news page with a video stays an article. */
const CONTENT = new Set<DetailsType>(["recipe", "product", "article"]);
const PAGES = new Set(["WebPage", "ItemPage"]);

/** Types that describe a person or a transaction: a node with one of them gives no details, whatever other type it has. */
const PERSONAL = new Set(["Person", "Patient", "Order", "OrderItem", "Invoice", "ParcelDelivery"]);
/** Types whose presence makes a page an order or an invoice, which gives no details at all. */
const TRANSACTIONS = new Set(["Order", "OrderItem", "Invoice", "ParcelDelivery"]);
/** Properties that name what a transaction bought or settled; a node they name gives no details. */
const TRANSACTION_KEYS = ["orderedItem", "referencesOrder", "acceptedOffer", "partOfOrder", "partOfInvoice", "itemShipped", "orderItem"];
const BRANDS = new Set(["Brand", "Organization", "Corporation", "LocalBusiness", "OnlineStore", "Store"]);
const PEOPLE = new Set(["Person", "Organization", "Corporation", "NewsMediaOrganization", "EducationalOrganization", "GovernmentOrganization", "NGO"]);
const OFFERS_TYPES = new Set(["Offer", "AggregateOffer"]);

type Node = Record<string, unknown>;

const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && !Array.isArray(value);

/** A node's own property, never one its prototype holds. */
function own(node: Node, key: string): unknown {
  return Object.hasOwn(node, key) ? node[key] : undefined;
}

function values(node: Node, key: string): unknown[] {
  const value = own(node, key);
  return value === undefined || value === null ? [] : Array.isArray(value) ? value.slice(0, 200) : [value];
}

function typeName(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 200) return undefined;
  return value.trim().replace(/^(?:https?:\/\/(?:www\.)?schema\.org\/|schema:)/i, "");
}

function typesOf(node: Node): string[] {
  return values(node, "@type").flatMap((type) => typeName(type) ?? []);
}

function ofType(value: unknown, types: ReadonlySet<string>): boolean {
  if (!isNode(value)) return false;
  const names = typesOf(value);
  return names.length === 0 || names.some((name) => types.has(name));
}

export function nodeKind(node: Node): NodeKind | undefined {
  let found: NodeKind | undefined;
  for (const name of typesOf(node)) {
    if (PERSONAL.has(name)) return undefined;
    const kind = Object.hasOwn(TYPES, name) ? TYPES[name] : undefined;
    if (kind !== undefined && (found === undefined || RANK[kind] < RANK[found])) found = kind;
  }
  return found;
}

function scholarly(node: Node): boolean {
  if (nodeKind(node) !== "article") return false;
  const names = typesOf(node);
  return names.includes("ScholarlyArticle") || (names.every((name) => name === "Article" || !Object.hasOwn(TYPES, name)) && workIds(node, (value) => value).doi !== undefined);
}

function textOf(value: unknown, max: number): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (isNode(value)) return textOf(own(value, "@value"), max);
  return plainText(value, max);
}

function first(node: Node, key: string, max: number): string | undefined {
  for (const value of values(node, key)) {
    const text = textOf(value, max);
    if (text !== undefined) return text;
  }
  return undefined;
}

/** Follows an `@id` reference to its node and spends one node of the budget; `undefined` once it is spent. */
type Resolve = (value: unknown) => unknown;

function nameOf(value: unknown, resolve: Resolve, types: ReadonlySet<string> = PEOPLE): string | undefined {
  const target = resolve(value);
  if (isNode(target) && !ofType(target, types)) return undefined;
  const text = isNode(target) ? first(target, "name", 200) : textOf(target, 200);
  return text === undefined || /^(?:[a-z][a-z\d+.-]*:\/\/|javascript:|data:|vbscript:|mailto:|tel:|sms:)/i.test(text) ? undefined : text;
}

function names(node: Node, keys: readonly string[], resolve: Resolve): string[] | undefined {
  const found: string[] = [];
  for (const key of keys) {
    for (const value of values(node, key)) {
      const name = nameOf(value, resolve);
      if (name !== undefined && !found.includes(name)) found.push(name);
    }
  }
  return found.length > 0 ? found : undefined;
}

function terms(node: Node, key: string): string[] | undefined {
  const found = values(node, key).flatMap((value) => (typeof value === "string" ? value.split(",") : [textOf(value, 100) ?? ""]));
  return found.length > 0 ? found : undefined;
}

function aggregateRating(node: Node, resolve: Resolve): { value: number; best: number; count?: number } | undefined {
  const target = resolve(own(node, "aggregateRating"));
  if (!isNode(target)) return undefined;
  const value = parseAmount(first(target, "ratingValue", 20));
  const best = parseAmount(first(target, "bestRating", 20)) ?? 5;
  if (value === undefined || best < 1 || best > 100 || value > best) return undefined;
  const count = parseAmount(first(target, "ratingCount", 20) ?? first(target, "reviewCount", 20));
  return { value, best, ...(count !== undefined && Number.isInteger(count) && { count }) };
}

function scaleRating(node: Node, resolve: Resolve): { value: number; best: number; count?: number } | undefined {
  const read = aggregateRating(node, resolve);
  return read === undefined ? undefined : { ...read, value: Math.round(read.value * 100) / 100 };
}

function rating(node: Node, resolve: Resolve): { value: number; count?: number } | undefined {
  const read = aggregateRating(node, resolve);
  if (read === undefined) return undefined;
  return { value: Math.round((read.value / read.best) * 5 * 100) / 100, ...(read.count !== undefined && { count: read.count }) };
}

function duration(node: Node, key: string): { minutes: number } | { text: string } | undefined {
  const text = first(node, key, 64);
  if (text === undefined) return undefined;
  const minutes = parseDuration(text);
  return minutes === undefined ? { text } : { minutes };
}

const AVAILABLE: Record<string, Availability> = {
  instock: "in-stock",
  limitedavailability: "in-stock",
  onlineonly: "in-stock",
  instoreonly: "in-stock",
  outofstock: "out-of-stock",
  soldout: "out-of-stock",
  discontinued: "out-of-stock",
  preorder: "preorder",
  presale: "preorder",
  backorder: "preorder",
};

export function availability(value: unknown): Availability | undefined {
  if (typeof value !== "string" || value.length > 200) return undefined;
  const name = (typeName(value) ?? "").toLowerCase().replace(/[\s_-]/g, "");
  if (name === "") return undefined;
  return Object.hasOwn(AVAILABLE, name) ? AVAILABLE[name] : "unknown";
}

function currencyCode(text: string | undefined): string | undefined {
  const trimmed = text?.trim();
  return trimmed !== undefined && /^[A-Za-z]{3}$/.test(trimmed) ? trimmed.toUpperCase() : undefined;
}

interface Offer {
  text: string;
  amount: number | undefined;
  currency: string | undefined;
  availability: Availability | undefined;
}

/** An offer that references one it is inside of ends there. */
function offers(node: Node, resolve: Resolve): { offers: Offer[]; low?: number; high?: number } {
  const found: Offer[] = [];
  let low: number | undefined;
  let high: number | undefined;
  let read = 0;
  const visit = (value: unknown, depth: number, path: readonly Node[]) => {
    if (depth > VALUE_DEPTH || read >= OFFERS) return;
    const offer = resolve(value);
    if (!isNode(offer) || !ofType(offer, OFFERS_TYPES) || path.includes(offer)) return;
    read++;
    const spec = resolve(own(offer, "priceSpecification"));
    const source = isNode(spec) && own(offer, "price") === undefined ? spec : offer;
    const currency = currencyCode(first(offer, "priceCurrency", 40) ?? (isNode(spec) ? first(spec, "priceCurrency", 40) : undefined));
    const status = availability(first(offer, "availability", 200));
    const text = first(source, "price", 40) ?? first(offer, "lowPrice", 40);
    const range = parsePriceRange(text, currency);
    if (text !== undefined) found.push({ text, amount: range?.low ?? parseAmount(text, currency), currency, availability: status });
    else if (status !== undefined) found.push({ text: "", amount: undefined, currency, availability: status });
    const lowPrice = parseAmount(first(offer, "lowPrice", 40), currency) ?? range?.low;
    const highPrice = parseAmount(first(offer, "highPrice", 40), currency) ?? range?.high;
    if (lowPrice !== undefined) low = Math.min(low ?? lowPrice, lowPrice);
    if (highPrice !== undefined) high = Math.max(high ?? highPrice, highPrice);
    const inside = [...path, offer];
    for (const inner of values(offer, "offers")) visit(inner, depth + 1, inside);
  };
  for (const value of values(node, "offers")) visit(value, 1, [node]);
  return { offers: found, ...(low !== undefined && { low }), ...(high !== undefined && { high }) };
}

function product(node: Node, resolve: Resolve): Record<string, unknown> {
  const read = offers(node, resolve);
  const currency = read.offers.find((offer) => offer.currency !== undefined)?.currency;
  // Only prices in one currency compare; offers in another are left out of the price and its range.
  const comparable = read.offers.filter((offer) => offer.amount !== undefined && (offer.currency === undefined || offer.currency === currency));
  // A price of 0, such as a placeholder or a free add-on, is the price only when no offer has one above it.
  const positive = comparable.some((offer) => (offer.amount as number) > 0);
  const priced = positive ? comparable.filter((offer) => (offer.amount as number) > 0) : comparable;
  const cheapest = priced.reduce<Offer | undefined>((best, offer) => (best === undefined || (offer.amount as number) < (best.amount as number) ? offer : best), undefined);
  const amounts = priced.map((offer) => offer.amount as number);
  const low = Math.min(...amounts, ...(read.low === undefined || (positive && read.low === 0) ? [] : [read.low]));
  const high = Math.max(...amounts, ...(read.high === undefined ? [] : [read.high]));
  const statuses = read.offers.map((offer) => offer.availability).filter((status) => status !== undefined);
  const status = statuses.includes("in-stock") ? "in-stock" : statuses[0];
  const text = cheapest?.text ?? read.offers.find((offer) => offer.text !== "")?.text;
  const amount = cheapest?.amount ?? read.low;
  return {
    type: "product",
    name: first(node, "name", 300),
    brand: nameOf(own(node, "brand"), resolve, BRANDS),
    description: first(node, "description", 2000),
    price: text === undefined && amount === undefined ? undefined : { text: text ?? String(amount), amount: amount ?? parseAmount(text, currency) },
    currency,
    lowPrice: Number.isFinite(low) ? low : undefined,
    highPrice: Number.isFinite(high) ? high : undefined,
    availability: status,
    rating: rating(node, resolve),
    sku: first(node, "sku", 64) ?? first(node, "mpn", 64),
    gtin: first(node, "gtin13", 64) ?? first(node, "gtin12", 64) ?? first(node, "gtin14", 64) ?? first(node, "gtin8", 64) ?? first(node, "gtin", 64),
  };
}

/** A section that references one it is inside of ends there. */
function instructions(node: Node, resolve: Resolve): { steps: string[]; sections: { name: string; start: number }[] } {
  const steps: string[] = [];
  const sections: { name: string; start: number }[] = [];
  const read = (value: unknown, depth: number, path: readonly Node[]) => {
    if (depth > VALUE_DEPTH || steps.length >= 200) return;
    if (typeof value === "string") {
      for (const line of value.split(/\r\n?|\n|<br\s*\/?>|<\/p>/i)) {
        const text = plainText(line, 2000);
        if (text !== undefined) steps.push(text);
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 200)) read(item, depth + 1, path);
      return;
    }
    const step = resolve(value);
    if (!isNode(step) || path.includes(step)) return;
    const items = own(step, "itemListElement");
    if (items !== undefined) {
      const name = first(step, "name", 200);
      if (name !== undefined && sections.length < 20) sections.push({ name, start: steps.length });
      read(items, depth + 1, [...path, step]);
      return;
    }
    const text = first(step, "text", 2000) ?? first(step, "name", 2000);
    if (text !== undefined) steps.push(text);
  };
  read(own(node, "recipeInstructions"), 0, [node]);
  return { steps, sections: sections.filter((section, i) => section.start < steps.length && section.start !== sections[i + 1]?.start) };
}

function recipe(node: Node, resolve: Resolve): Record<string, unknown> {
  const yields = values(node, "recipeYield").map((value) => textOf(value, 200)).filter((text) => text !== undefined);
  const nutrition = resolve(own(node, "nutrition"));
  const steps = instructions(node, resolve);
  const ingredients = [...values(node, "recipeIngredient"), ...values(node, "ingredients")].map((value) => textOf(value, 300));
  return {
    type: "recipe",
    name: first(node, "name", 300) ?? first(node, "headline", 300),
    description: first(node, "description", 2000),
    authors: names(node, ["author", "creator"], resolve),
    yield: yields.find((text) => /\D/.test(text)) ?? yields[0],
    prep: duration(node, "prepTime"),
    cook: duration(node, "cookTime"),
    total: duration(node, "totalTime"),
    ingredients,
    steps: steps.steps,
    sections: steps.sections,
    cuisine: terms(node, "recipeCuisine"),
    category: terms(node, "recipeCategory"),
    keywords: terms(node, "keywords"),
    calories: isNode(nutrition) ? first(nutrition, "calories", 64) : undefined,
    rating: rating(node, resolve),
  };
}

function article(node: Node, resolve: Resolve): Record<string, unknown> {
  const publisher = resolve(own(node, "publisher"));
  const words = parseAmount(first(node, "wordCount", 20));
  return {
    type: "article",
    headline: first(node, "headline", 300) ?? first(node, "name", 300),
    description: first(node, "description", 2000),
    authors: names(node, ["author", "creator"], resolve),
    publisher: isNode(publisher) ? (ofType(publisher, PEOPLE) ? first(publisher, "name", 200) : undefined) : nameOf(publisher, resolve),
    published: parseDate(first(node, "datePublished", 40)),
    modified: parseDate(first(node, "dateModified", 40)),
    section: first(node, "articleSection", 200),
    wordCount: words,
  };
}

const INTERACTIONS: Record<string, "replies" | "reposts" | "likes" | "views"> = {
  CommentAction: "replies",
  ReplyAction: "replies",
  ShareAction: "reposts",
  LikeAction: "likes",
  ViewAction: "views",
  WatchAction: "views",
  ReadAction: "views",
};

function interactions(node: Node, resolve: Resolve): Partial<Record<"replies" | "reposts" | "likes" | "views", number>> {
  const counts: Partial<Record<"replies" | "reposts" | "likes" | "views", number>> = {};
  for (const value of values(node, "interactionStatistic").slice(0, 20)) {
    const counter = resolve(value);
    if (!isNode(counter)) continue;
    const kind = own(counter, "interactionType");
    const action = typeName(typeof kind === "string" ? kind : isNode(kind) ? own(kind, "@type") : undefined);
    const amount = parseAmount(first(counter, "userInteractionCount", 20));
    const key = action !== undefined && Object.hasOwn(INTERACTIONS, action) ? INTERACTIONS[action] : undefined;
    if (key !== undefined && amount !== undefined && Number.isInteger(amount)) counts[key] = amount;
  }
  return counts;
}

function post(node: Node, resolve: Resolve, page: string | undefined): Record<string, unknown> {
  const by = values(node, "author").map(resolve).find((value) => isNode(value) && ofType(value, PEOPLE));
  const author = isNode(by) ? by : undefined;
  const handle = author === undefined ? undefined : (first(author, "alternateName", 100) ?? first(author, "identifier", 100));
  const body = [...values(node, "articleBody"), ...values(node, "text")].find((value) => typeof value === "string");
  const link = [own(node, "url"), own(node, "@id")].find((value): value is string => typeof value === "string" && value.length <= 2_000);
  let permalink: string | undefined;
  try {
    permalink = link === undefined ? (page !== undefined && claimsPage(node, page) ? page : undefined) : new URL(link, page).href;
  } catch {
    permalink = undefined;
  }
  const counts = interactions(node, resolve);
  let site = "other";
  if (page !== undefined && URL.canParse(page)) site = hostPostSite(new URL(page).hostname) ?? "other";
  return {
    type: "post",
    site,
    author: { name: author === undefined ? undefined : first(author, "name", 200), handle },
    text: plainLines(body, DETAILS_LIMITS.postText),
    published: parseDate(first(node, "datePublished", 40)),
    permalink,
    counts: Object.keys(counts).length > 0 ? counts : undefined,
    lang: first(node, "inLanguage", 40),
  };
}

function video(node: Node, resolve: Resolve): Record<string, unknown> {
  const description = values(node, "description").find((value) => typeof value === "string");
  const duration = first(node, "duration", 40);
  return {
    type: "video",
    channel: names(node, ["author", "creator"], resolve)?.[0],
    duration: duration !== undefined && /^\s*P/i.test(duration) ? parseSeconds(duration) : undefined,
    published: parseDate(first(node, "uploadDate", 40)) ?? parseDate(first(node, "datePublished", 40)),
    description: plainLines(description, DETAILS_LIMITS.videoDescription),
    views: interactions(node, resolve).views,
  };
}

/** `MIT` for `https://spdx.org/licenses/MIT.html`. */
const LICENSE_ADDRESS = /^https?:\/\/(?:www\.)?(?:spdx\.org\/licenses|opensource\.org\/licenses?)\/([A-Za-z0-9.+-]{1,64}?)(?:\.html|\.json|\.php)?\/?$/i;

/** A license given as text, a license's address on the SPDX list or the Open Source Initiative's site (as its identifier), or a node's name; never another address. */
function licenseOf(value: unknown, resolve: Resolve): string | undefined {
  const target = resolve(value);
  const text = isNode(target) ? first(target, "name", 100) : textOf(target, 300);
  if (text === undefined) return undefined;
  const listed = LICENSE_ADDRESS.exec(text)?.[1];
  if (listed !== undefined) return listed;
  return /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(text) ? undefined : text;
}

function repository(node: Node, resolve: Resolve, page: string | undefined): Record<string, unknown> {
  const path = page === undefined ? undefined : repositoryPath(page);
  const language = values(node, "programmingLanguage").map(resolve).map((value) => (isNode(value) ? first(value, "name", 100) : textOf(value, 100))).find((text) => text !== undefined);
  return {
    type: "repository",
    owner: path?.owner,
    name: path?.name,
    description: first(node, "description", 2000),
    language,
    license: values(node, "license").map((value) => licenseOf(value, resolve)).find((text) => text !== undefined),
    topics: terms(node, "keywords"),
  };
}

const doiOf = (value: unknown) => (typeof value === "string" ? parseDoi(value) : undefined);
const arxivOf = (value: unknown) => (typeof value === "string" ? (/^https?:/i.test(value.trim()) ? arxivAbsId(value.trim()) : parseArxivId(value)) : undefined);

function workIds(node: Node, resolve: Resolve): { doi?: string; arxiv?: string } {
  let doi: string | undefined;
  let arxiv: string | undefined;
  for (const value of values(node, "identifier").slice(0, 20)) {
    const item = resolve(value);
    if (isNode(item)) {
      const scheme = first(item, "propertyID", 40)?.toLowerCase();
      const text = first(item, "value", 300);
      if (scheme === "doi") doi ??= doiOf(text);
      else if (scheme === "arxiv") arxiv ??= arxivOf(text);
    } else {
      doi ??= doiOf(item);
      arxiv ??= /^arxiv:/i.test(typeof item === "string" ? item.trim() : "") ? arxivOf(item) : undefined;
    }
  }
  for (const value of [...values(node, "sameAs").slice(0, 20), own(node, "url"), own(node, "@id")]) {
    if (typeof value !== "string" || !/^https?:/i.test(value.trim())) continue;
    doi ??= doiOf(value.trim());
    arxiv ??= arxivAbsId(value.trim());
  }
  return { ...(doi !== undefined && { doi }), ...(arxiv !== undefined && { arxiv }) };
}

const CONTAINERS = new Set(["Periodical", "PublicationVolume", "PublicationIssue", "Book", "BookSeries", "CreativeWorkSeries", "Collection"]);

function container(node: Node, resolve: Resolve): { venue?: string; volume?: string; issue?: string } {
  const found: { venue?: string; volume?: string; issue?: string } = {};
  let current: Node = node;
  for (let depth = 0; depth < VALUE_DEPTH; depth++) {
    const parent = resolve(values(current, "isPartOf")[0]);
    if (!isNode(parent) || !ofType(parent, CONTAINERS) || parent === node) break;
    const volume = found.volume ?? first(parent, "volumeNumber", 40);
    const issue = found.issue ?? first(parent, "issueNumber", 40);
    if (volume !== undefined) found.volume = volume;
    if (issue !== undefined) found.issue = issue;
    const types = typesOf(parent);
    const name = first(parent, "name", 300);
    if (name !== undefined && (found.venue === undefined || types.includes("Periodical"))) found.venue = name;
    if (types.includes("Periodical")) break;
    current = parent;
  }
  return found;
}

function pageRange(start: string | undefined, end: string | undefined): string | undefined {
  if (start === undefined) return end;
  return end === undefined || end === start ? start : `${start}–${end}`;
}

function paper(node: Node, resolve: Resolve): Record<string, unknown> {
  const authors = names(node, ["author", "creator"], resolve);
  const abstract = [...values(node, "abstract"), ...values(node, "description")].find((value) => typeof value === "string");
  const part = container(node, resolve);
  return {
    type: "paper",
    title: first(node, "headline", 300) ?? first(node, "name", 300),
    authors,
    authorCount: authors?.length,
    venue: part.venue,
    date: parsePaperDate(first(node, "datePublished", 40)),
    abstract: plainLines(abstract, DETAILS_LIMITS.abstract),
    ...workIds(node, resolve),
    volume: first(node, "volumeNumber", 40) ?? part.volume,
    issue: first(node, "issueNumber", 40) ?? part.issue,
    pages: pageRange(first(node, "pageStart", 40), first(node, "pageEnd", 40)) ?? first(node, "pagination", 40),
  };
}

const BLOCK_END = /<\/(?:p|div|li|h[1-6]|blockquote|ul|ol|table|tr|section|article|details|summary|dd|dt|figure|figcaption)\s*>|<(?:hr|p|div|li|h[1-6]|blockquote|ul|ol|table|tr)\b[^>]*>/gi;
const MARKUP = /<\/?[A-Za-z][^<>]*>|<!--[^]*?-->/;
const TAGS = /<(\/?)([A-Za-z][\w-]*)([^<>]*)>|<!--[^]*?-->/g;
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const HIDING_STYLE = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|content-visibility\s*:\s*hidden)\s*(?:;|!|$)/i;

function hidesText(name: string, attributes: string): boolean {
  if (CHROME_TAGS.has(name.toLowerCase())) return true;
  const role = /(?:^|\s)role\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attributes);
  if (role !== null && CHROME_ROLES.has((role[1] ?? role[2] ?? role[3] ?? "").trim().toLowerCase())) return true;
  const editable = /(?:^|\s)contenteditable(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/i.exec(attributes);
  if (editable !== null && (editable[1] ?? editable[2] ?? editable[3] ?? "").trim().toLowerCase() !== "false") return true;
  if (/(?:^|\s)hidden(?:\s|=|\/|$)/i.test(attributes)) return true;
  const style = /(?:^|\s)style\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attributes);
  return style !== null && HIDING_STYLE.test(style[1] ?? style[2] ?? "");
}

function withoutHidden(markup: string): string {
  let kept = "";
  let at = 0;
  let skipping: string | undefined;
  let depth = 0;
  TAGS.lastIndex = 0;
  for (let match = TAGS.exec(markup); match !== null; match = TAGS.exec(markup)) {
    const [whole, closing, rawName, attributes] = match;
    if (rawName === undefined) continue;
    const name = rawName.toLowerCase();
    const empty = VOID.has(name) || (attributes ?? "").trimEnd().endsWith("/");
    if (skipping !== undefined) {
      if (name !== skipping || empty) continue;
      depth += closing === "/" ? -1 : 1;
      if (depth === 0) {
        skipping = undefined;
        at = match.index + whole.length;
      }
      continue;
    }
    if (closing === "/" || !hidesText(name, attributes ?? "")) continue;
    kept += markup.slice(at, match.index);
    at = match.index + whole.length;
    if (!empty) {
      skipping = name;
      depth = 1;
    }
  }
  TAGS.lastIndex = 0;
  return skipping === undefined ? kept + markup.slice(at) : kept;
}

/**
 * Splits a question's or an answer's text into paragraphs and code blocks.
 * Plain text keeps its line breaks; in markup, whitespace collapses as a
 * browser shows it. Reads at most `max` times four UTF-16 code units.
 */
export function textBlocks(value: unknown, max: number): { text: string; code?: true }[] | undefined {
  if (typeof value !== "string") return undefined;
  const sliced = value.slice(0, max * 4);
  const html = MARKUP.test(sliced);
  const source = html ? withoutHidden(sliced) : sliced;
  const blocks: { text: string; code?: true }[] = [];
  const prose = (part: string) => {
    const text = html
      ? (plainLines(part.replace(/\s+/g, " ").replace(BLOCK_END, "\n\n"), max) ?? "")
          .split("\n")
          .map((line) => line.trim())
          .join("\n")
      : (plainLines(part, max) ?? "");
    for (const paragraph of text.split(/\n[^\S\n]*\n\s*/)) if (paragraph.trim() !== "") blocks.push({ text: paragraph });
  };
  if (!html) {
    prose(source);
    return blocks;
  }
  const pre = /<pre\b[^>]*>([^]*?)(?:<\/pre\s*>|$)/gi;
  let at = 0;
  for (let match = pre.exec(source); match !== null; match = pre.exec(source)) {
    prose(source.slice(at, match.index));
    const code = plainLines(match[1] as string, max);
    if (code !== undefined && code.trim() !== "") blocks.push({ text: code, code: true });
    at = match.index + match[0].length;
  }
  prose(source.slice(at));
  return blocks;
}

function integer(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isInteger(value) ? value : undefined;
  if (typeof value !== "string" || value.length > 40) return undefined;
  const text = value.trim().replace(/^\u2212/, "-");
  return /^[-+]?\d{1,16}$/.test(text) ? Number(text) : undefined;
}

function firstInteger(node: Node, key: string): number | undefined {
  for (const value of values(node, key)) {
    const found = integer(isNode(value) ? own(value, "@value") : value);
    if (found !== undefined) return found;
  }
  return undefined;
}

function votes(node: Node): number | undefined {
  const up = firstInteger(node, "upvoteCount");
  const down = firstInteger(node, "downvoteCount");
  return up === undefined ? undefined : down === undefined ? up : up - down;
}

function nodeAddresses(node: Node, page: string): URL[] {
  return [own(node, "url"), own(node, "@id")].flatMap((value) => {
    if (typeof value !== "string" || value.trim() === "" || value.length > 2_000) return [];
    try {
      const url = new URL(value.trim(), page);
      return url.protocol === "https:" || url.protocol === "http:" ? [url] : [];
    } catch {
      return [];
    }
  });
}

/** A Stack Exchange answer's own address, `/a/ID` or `/a/ID/USER`, or a question page's address with the answer's id after its slug. */
const ANSWER_PATH = /^\/a\/(\d{1,20})(?:\/\d{1,20})?\/?$/;
const QUESTION_ANSWER_PATH = /^\/questions\/\d{1,20}\/[^/]+\/(\d{1,20})\/?$/;

function answerIdOf(url: URL): string | undefined {
  const fragment = url.hash.slice(1).replace(/^answer-/i, "");
  if (/^\d{1,20}$/.test(fragment)) return fragment;
  return ANSWER_PATH.exec(url.pathname)?.[1] ?? QUESTION_ANSWER_PATH.exec(url.pathname)?.[1];
}

/** An answer whose address names no id counts when its address is the page's, as a forum's answer has its own page. */
function answerNamed(answer: Node, page: string): boolean {
  let here: URL;
  try {
    here = new URL(page);
  } catch {
    return false;
  }
  const wanted = answerIdOf(here);
  return nodeAddresses(answer, page).some((url) => {
    if (url.hostname !== here.hostname) return false;
    const id = answerIdOf(url);
    if (id !== undefined) return wanted === id;
    return url.pathname.replace(/\/$/, "") === here.pathname.replace(/\/$/, "") && url.search === here.search;
  });
}

function sameNode(one: Node, other: Node, page: string | undefined): boolean {
  if (one === other) return true;
  if (page === undefined) return false;
  const ids = new Set(nodeAddresses(other, page).map((url) => url.href));
  return nodeAddresses(one, page).some((url) => ids.has(url.href));
}

export const QUESTION_ANSWERS = 200;

function chosenAnswer(node: Node, resolve: Resolve, page: string | undefined): { answer: Node; accepted: boolean; linked?: true } | undefined {
  const belongs = (value: unknown): value is Node => {
    if (!isNode(value) || !typesOf(value).includes("Answer")) return false;
    const parent = own(value, "parentItem");
    if (parent === undefined || parent === null) return true;
    const target = resolve(parent);
    if (!isNode(target)) return typeof target !== "string" || (page !== undefined && sameNode({ "@id": target }, node, page));
    if (sameNode(target, node, page)) return true;
    // A parent without an address is this question unless it names another.
    const name = first(target, "name", 300);
    return (page === undefined || nodeAddresses(target, page).length === 0) && (name === undefined || name === first(node, "name", 300));
  };
  const accepted = values(node, "acceptedAnswer").slice(0, 5).map(resolve).filter(belongs);
  const suggested = values(node, "suggestedAnswer").slice(0, QUESTION_ANSWERS).map(resolve).filter(belongs);
  const all = [...accepted.map((answer) => ({ answer, accepted: true })), ...suggested.map((answer) => ({ answer, accepted: accepted.includes(answer) }))];
  if (page !== undefined) {
    const named = all.filter(({ answer }) => answerNamed(answer, page));
    const distinct = new Set(named.map(({ answer }) => answer));
    if (distinct.size === 1) return { ...(named[0] as { answer: Node; accepted: boolean }), linked: true };
  }
  if (accepted[0] !== undefined) return { answer: accepted[0], accepted: true };
  let top: Node | undefined;
  let best = -Infinity;
  for (const answer of suggested) {
    const score = votes(answer) ?? 0;
    if (top === undefined || score > best) {
      top = answer;
      best = score;
    }
  }
  return top === undefined ? undefined : { answer: top, accepted: false };
}

function answerOf({ answer, accepted, linked }: { answer: Node; accepted: boolean; linked?: true }, resolve: Resolve): Record<string, unknown> {
  return {
    body: textBlocks(values(answer, "text").find((value) => typeof value === "string"), DETAILS_LIMITS.answerText),
    author: names(answer, ["author", "creator"], resolve)?.[0],
    published: parseDate(first(answer, "dateCreated", 40)) ?? parseDate(first(answer, "datePublished", 40)),
    score: votes(answer),
    accepted: accepted || undefined,
    linked,
  };
}

function question(node: Node, resolve: Resolve, page: string | undefined): Record<string, unknown> {
  const answerCount = firstInteger(node, "answerCount");
  const chosen = chosenAnswer(node, resolve, page);
  return {
    type: "question",
    body: textBlocks(values(node, "text").find((value) => typeof value === "string"), DETAILS_LIMITS.questionText),
    author: names(node, ["author", "creator"], resolve)?.[0],
    published: parseDate(first(node, "dateCreated", 40)) ?? parseDate(first(node, "datePublished", 40)),
    tags: terms(node, "keywords"),
    answers: answerCount !== undefined && answerCount >= 0 ? answerCount : undefined,
    score: votes(node),
    answer: chosen === undefined ? undefined : answerOf(chosen, resolve),
  };
}

function sharedHost(node: Node, resolve: Resolve, page: string | undefined): string | undefined {
  for (const value of values(node, "sharedContent").slice(0, 5)) {
    const target = resolve(value);
    const link = isNode(target) ? own(target, "url") : target;
    if (typeof link !== "string" || link.length > 2_000 || !/^https?:\/\//i.test(link.trim())) continue;
    try {
      const host = new URL(link.trim()).hostname;
      if (page === undefined || !URL.canParse(page) || new URL(page).hostname !== host) return host;
    } catch {
      // An address that doesn't parse names no host.
    }
  }
  return undefined;
}

function discussion(node: Node, resolve: Resolve, page: string | undefined): Record<string, unknown> {
  const counts = interactions(node, resolve);
  const comments = firstInteger(node, "commentCount") ?? counts.replies;
  return {
    type: "discussion",
    body: textBlocks([...values(node, "articleBody"), ...values(node, "text")].find((value) => typeof value === "string"), DETAILS_LIMITS.discussionText),
    author: names(node, ["author", "creator"], resolve)?.[0],
    published: parseDate(first(node, "datePublished", 40)) ?? parseDate(first(node, "dateCreated", 40)),
    forum: first(node, "articleSection", 200),
    tags: terms(node, "keywords"),
    comments: comments !== undefined && comments >= 0 ? comments : undefined,
    score: votes(node) ?? counts.likes,
    linkHost: sharedHost(node, resolve, page),
  };
}

const READERS: Record<NodeKind, (node: Node, resolve: Resolve, page: string | undefined) => Record<string, unknown>> = {
  recipe: (node, resolve) => recipe(node, resolve),
  product: (node, resolve) => product(node, resolve),
  article: (node, resolve) => article(node, resolve),
  video: (node, resolve) => video(node, resolve),
  repository: repository,
  paper: (node, resolve) => paper(node, resolve),
  post: post,
};

function detailsOf(node: Node, kind: NodeKind, resolve: Resolve, page: string | undefined): BookmarkDetails | undefined {
  return prepareDetails(READERS[kind](node, resolve, page), page);
}

export interface DataPage {
  address?: string;
  ogType?: string;
  ogUrl?: string;
  titles?: readonly string[];
  title?: string;
  /** Question nodes a site's hint matched to the page's address; they count as the page's whatever their title. */
  tied?: ReadonlySet<unknown>;
}

const PRODUCT_OG_TYPES = new Set(["product", "og:product", "product.item"]);

function withoutFragment(address: string, base?: string): string | undefined {
  try {
    const url = new URL(address, base);
    url.hash = "";
    return url.href;
  } catch {
    return undefined;
  }
}

const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"]);
const YOUTUBE_ID = /^[\w-]{6,20}$/;

export function youtubeId(address: string): string | undefined {
  try {
    const url = new URL(address);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    const host = url.hostname.toLowerCase();
    let id: string | null | undefined;
    if (host === "youtu.be") id = url.pathname.split("/")[1];
    else if (YOUTUBE_HOSTS.has(host)) {
      const [, first, second] = url.pathname.split("/");
      if (first === "watch") id = url.searchParams.get("v");
      else if (first === "shorts" || first === "live") id = second;
    }
    return id !== null && id !== undefined && YOUTUBE_ID.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether `address` points at the page or a view of it. Ignores the scheme,
 * the port, and a final slash. Every query parameter of `address` must be in
 * the page's with the same value, so a watch page with a start time added
 * counts and another video doesn't.
 */
export function covers(address: string, page: string): boolean {
  try {
    const node = new URL(address, page);
    const here = new URL(page);
    const video = youtubeId(here.href);
    if (video !== undefined || youtubeId(node.href) !== undefined) return video !== undefined && youtubeId(node.href) === video;
    if (node.hostname !== here.hostname || node.pathname.replace(/\/$/, "") !== here.pathname.replace(/\/$/, "")) return false;
    for (const [key, value] of node.searchParams) if (!here.searchParams.getAll(key).includes(value)) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * `undefined` when the node has no address. A single-page site that changed
 * its address can still hold another video's data, which this keeps out.
 */
function videoCovers(node: Node, page: string | undefined): boolean | undefined {
  const addresses = [own(node, "@id"), own(node, "url")].filter((value): value is string => typeof value === "string" && value.length <= 2_000 && /^(https?:\/\/|\/(?!\/))/i.test(value));
  if (addresses.length === 0) return undefined;
  return page !== undefined && addresses.some((address) => covers(address, page));
}

/**
 * Reads only `codeRepository`, since a package registry's page or a post
 * describes code hosted elsewhere with its own `url` or `@id`.
 */
function repositoryCovers(node: Node, page: string | undefined): boolean {
  const path = page === undefined ? undefined : repositoryPath(page);
  const name = [own(node, "name")].flat().find((value): value is string => typeof value === "string" && value.length <= 200);
  if (page === undefined || path === undefined || name === undefined || name.trim().toLowerCase() !== path.name.toLowerCase()) return false;
  const addresses = values(node, "codeRepository").filter((value): value is string => typeof value === "string" && value.length <= 2_000 && /^(https?:\/\/|\/(?!\/))/i.test(value));
  return addresses.some((address) => covers(address, page));
}

/** An empty address, as microdata reads a link's `url`, names nothing. */
function namesPage(value: unknown, page: string): boolean {
  if (isNode(value)) return namesPage(own(value, "@id"), page) || namesPage(own(value, "url"), page);
  return typeof value === "string" && value.trim() !== "" && value.length <= 2_000 && withoutFragment(value, page) === page;
}

function coversPage(value: unknown, page: string): boolean {
  if (isNode(value)) return coversPage(own(value, "@id"), page) || coversPage(own(value, "url"), page);
  return typeof value === "string" && value.trim() !== "" && value.length <= 2_000 && covers(value, page);
}

function claimsPage(node: Node, page: string | undefined): boolean {
  const claim = own(node, "mainEntityOfPage");
  if (claim === true) return true;
  if (typeof claim !== "string" && !isNode(claim)) return false;
  if (isNode(claim) && own(claim, "@id") === undefined && own(claim, "url") === undefined) return true;
  return page === undefined || namesPage(claim, page);
}

/**
 * Chooses the node a page's schema.org data describes and reads its details.
 * It walks each root, `@graph`, arrays, `mainEntity`, and the one `video` of a
 * page node, nothing else, so a list of products or a channel's videos count
 * for nothing.
 *
 * The page's main entity wins. Without one, an article wins over a product
 * unless `og:type` names a product, since a news page embeds products more
 * often than a product page describes an article. Of several nodes of one
 * type, one must name the page, or that type gives nothing.
 *
 * `null` when the data describes an order, an invoice, or a delivery: such a
 * page gives no details at all.
 */
export function schemaDetails(roots: readonly unknown[], page: DataPage = {}, budget: ReadBudget = new ReadBudget()): BookmarkDetails | null | undefined {
  const reads = schemaReads(roots, page, budget);
  if (reads === null) return null;
  const { read, paper, media, entity } = reads;
  const found = paper !== undefined && outranksAs(read?.details) ? paper : read?.details;
  const videoMain = read?.details.type === "video" && read.main;
  const articleMain = read?.details.type === "article" && read.main;
  if (entity !== undefined && mediaOutranks(entity.details, found, { og: entity.og, videoMain, articleMain })) return entity.details;
  return media !== undefined && mediaOutranks(media.details, found, { og: media.og, videoMain }) ? media.details : found;
}

export function outranksAs(details: BookmarkDetails | undefined): boolean {
  return details === undefined || details.type === "article" || details.type === "post";
}

export interface SchemaRead {
  details: BookmarkDetails;
  main: boolean;
  covers?: boolean | undefined;
  name?: string;
}

export interface SchemaReads {
  read?: SchemaRead | undefined;
  paper?: PaperDetails | undefined;
  question?: QuestionDetails | undefined;
  discussion?: PageThread | undefined;
  media?: PageWork | undefined;
  entity?: PageEntity | undefined;
  faq?: boolean;
}

/** `declared`: a `mainEntity` or a `mainEntityOfPage` ties the thread to the page, not only the thread's own `url` or `@id`. */
export interface PageThread {
  details: DiscussionDetails;
  declared: boolean;
}

export function schemaRead(roots: readonly unknown[], page: DataPage = {}, budget: ReadBudget = new ReadBudget()): SchemaRead | null | undefined {
  const reads = schemaReads(roots, page, budget);
  return reads === null ? null : reads.read;
}

export function paperTies(paper: PaperDetails, page: DataPage): boolean {
  if (paper.arxiv !== undefined && page.address !== undefined && arxivAbsId(page.address) === paper.arxiv) return true;
  return titleTies(paper.title, page.titles ?? []);
}

const PAPER_NODES = 50;

export function schemaReads(roots: readonly unknown[], page: DataPage = {}, budget: ReadBudget = new ReadBudget()): SchemaReads | null {
  const byId = new Map<string, Node>();
  const found: { node: Node; kind: NodeKind }[] = [];
  const questions: Node[] = [];
  const postings: Node[] = [];
  const qaMain = new Set<unknown>();
  const works: Node[] = [];
  const about = new Set<unknown>();
  const things: Node[] = [];
  const mentions: EntityMentions = { about: new Set(), parts: new Set() };
  let faq = false;
  const mainIds = new Set<string>();
  const mainNodes = new Set<Node>();
  const pageClaims: [Node, string][] = [];
  const bought = new Set<unknown>();
  let transaction = false;
  let visited = 0;
  const stack: [unknown, number][] = roots.map((root): [unknown, number] => [root, 0]).reverse();
  while (stack.length > 0 && visited < WALK_NODES) {
    const [value, depth] = stack.pop() as [unknown, number];
    if (depth > WALK_DEPTH) continue;
    if (Array.isArray(value)) {
      for (let i = Math.min(value.length, WALK_NODES) - 1; i >= 0; i--) stack.push([value[i], depth + 1]);
      continue;
    }
    if (!isNode(value)) continue;
    if (!budget.spend()) break;
    visited++;
    const id = own(value, "@id");
    if (typeof id === "string" && id.length <= 2_000 && !byId.has(id) && Object.keys(value).length > 1) byId.set(id, value);
    const kind = nodeKind(value);
    if (kind !== undefined) found.push({ node: value, kind });
    noteMedia(value, works, about);
    noteEntity(value, things, mentions);
    const types = typesOf(value);
    if (types.includes("FAQPage")) faq = true;
    if (types.includes("Question") && !types.some((name) => PERSONAL.has(name))) questions.push(value);
    if (types.includes("DiscussionForumPosting") && !types.some((name) => PERSONAL.has(name))) postings.push(value);
    if (types.includes("QAPage")) {
      for (const target of values(value, "mainEntity")) {
        qaMain.add(target);
        if (isNode(target)) qaMain.add(own(target, "@id"));
      }
    }
    if (typesOf(value).some((name) => TRANSACTIONS.has(name))) transaction = true;
    for (const key of TRANSACTION_KEYS) {
      for (const item of values(value, key)) {
        if (!isNode(item)) continue;
        bought.add(item);
        bought.add(own(item, "@id"));
        for (const inner of TRANSACTION_KEYS.flatMap((name) => values(item, name))) {
          bought.add(inner);
          if (isNode(inner)) bought.add(own(inner, "@id"));
        }
      }
    }
    // A page node whose `mainEntityOfPage` names a node of the data, as WordPress podcast plugins write it.
    const claim = types.some((name) => PAGES.has(name)) ? own(value, "mainEntityOfPage") : undefined;
    if (typeof claim === "string" && claim.includes("#")) pageClaims.push([value, claim]);
    const main = own(value, "mainEntity");
    for (const target of Array.isArray(main) ? main : [main]) {
      if (isNode(target)) {
        const ref = own(target, "@id");
        if (typeof ref === "string") mainIds.add(ref);
        mainNodes.add(target);
      }
    }
    // A page's one video is what the page is about; a page with several, such as a channel, names none.
    const videos = typesOf(value).some((name) => PAGES.has(name)) ? values(value, "video") : [];
    const pushed: unknown[] = [own(value, "@graph"), main, videos.length === 1 ? videos[0] : undefined].filter((child) => child !== undefined);
    for (let i = pushed.length - 1; i >= 0; i--) stack.push([pushed[i], depth + 1]);
  }
  if (transaction) return null;
  bought.delete(undefined);
  const resolve: Resolve = (value) => {
    if (!budget.spend()) return undefined;
    if (!isNode(value)) return value;
    const id = own(value, "@id");
    if (bought.has(value) || bought.has(id)) return undefined;
    return typeof id === "string" && Object.keys(value).length === 1 ? (byId.get(id) ?? value) : value;
  };
  const address = page.address === undefined ? undefined : withoutFragment(page.address);
  const isMain = (node: Node) => {
    const id = own(node, "@id");
    return mainNodes.has(node) || (typeof id === "string" && mainIds.has(id));
  };
  const unbought = found.filter(({ node }) => !bought.has(node) && !bought.has(own(node, "@id")));
  const declared = (node: Node) => isMain(node) || claimsPage(node, address);
  const content = unbought.some(({ kind }) => CONTENT.has(kind));
  const videoPage = page.ogType?.startsWith("video.") === true && page.ogUrl !== undefined && address !== undefined && covers(page.ogUrl, address);
  // A video's own `mainEntityOfPage` is too common in embed snippets to count; only another node naming it does.
  const listed = unbought.filter(({ node, kind }) => {
    if (kind === "repository") return repositoryCovers(node, address) && (!content || isMain(node));
    if (kind !== "video") return true;
    const where = videoCovers(node, address);
    if (where === false || (where === undefined && !isMain(node) && !videoPage)) return false;
    return !content || isMain(node);
  });
  const named = listed.filter(({ node }) => declared(node));
  const chosen: { node: Node; kind: NodeKind }[] = [...named].sort((a, b) => RANK[a.kind] - RANK[b.kind]);
  const order: NodeKind[] = PRODUCT_OG_TYPES.has(page.ogType ?? "") ? ["recipe", "product", "article", "video", "repository", "post"] : ["recipe", "article", "product", "video", "repository", "post"];
  for (const kind of order) {
    const nodes = listed.filter((item) => item.kind === kind);
    const pick =
      nodes.length === 1 || kind === "repository"
        ? nodes[0]
        : address === undefined
          ? undefined
          : nodes.find(({ node }) => (kind === "video" ? videoCovers(node, address) === true : namesPage(node, address)));
    if (pick !== undefined) chosen.push(pick);
  }
  const choose = (): SchemaRead | undefined => {
    for (const { node, kind } of chosen) {
      const details = detailsOf(node, kind, resolve, address);
      if (details === undefined) continue;
      if (kind !== "video" || details.type !== "video") return { details, main: declared(node) };
      // YouTube splits one video over two nodes with its address, one with the date and one with the description.
      let video = details;
      if (videoCovers(node, address) === true) {
        for (const item of listed) {
          if (item.node === node || item.kind !== "video" || videoCovers(item.node, address) !== true) continue;
          const more = detailsOf(item.node, "video", resolve, address);
          if (more?.type === "video") video = withVideo(video, more);
        }
      }
      const name = [own(node, "name")].flat().find((value): value is string => typeof value === "string" && value.trim() !== "");
      return { details: video, main: isMain(node), covers: videoCovers(node, address), ...(name !== undefined && { name: name.trim() }) };
    }
    return undefined;
  };
  const read = choose();
  const papers: { node: Node; details: PaperDetails }[] = [];
  for (const { node } of unbought.filter((item) => scholarly(item.node)).slice(0, PAPER_NODES)) {
    const details = detailsOf(node, "paper", resolve, address);
    if (details?.type === "paper" && paperTies(details, page)) papers.push({ node, details });
  }
  const paper = papers.length === 1 ? papers[0] : (papers.find(({ node }) => declared(node)) ?? (address === undefined ? undefined : papers.find(({ node }) => namesPage(node, address))));
  const thread = pageDiscussion(postings, isMain, declared, bought, resolve, page);
  // Only for a work: the page node must cover the page, and the id it names must be another node of it.
  const claimed = new Set(address === undefined ? [] : pageClaims.filter(([node, id]) => coversPage(node, address) && covers(id, address)).map(([, id]) => id));
  const pageMain = (node: Node) => isMain(node) || claimed.has(own(node, "@id") as string);
  const work = pageMedia(works, pageMain, new Set([...bought, ...about]), resolve, page);
  const entity = pageEntity(things, pageMain, bought, mentions, resolve, page);
  return { read, paper: paper?.details, question: faq ? undefined : pageQuestion(questions, qaMain, declared, bought, resolve, page), ...(thread !== undefined && { discussion: thread }), ...(work !== undefined && { media: work }), ...(entity !== undefined && { entity }), ...(faq && { faq: true }) };
}

const DISCUSSION_NODES = 50;

const PAGE_ADDRESS = /^(?:https?:\/\/|\/(?!\/))/i;

/**
 * `covers` is `undefined` when the node has no address. `names` needs an
 * address without a fragment, since `#post-3` names a reply and not the page.
 */
function threadAddress(node: Node, address: string | undefined): { covers: boolean | undefined; names: boolean } {
  const named = [own(node, "url"), own(node, "@id")].flatMap((value) => (typeof value === "string" && value.length <= 2_000 && PAGE_ADDRESS.test(value.trim()) ? [value.trim()] : []));
  if (named.length === 0) return { covers: undefined, names: false };
  const covering = address === undefined ? [] : named.filter((value) => covers(value, address));
  return { covers: covering.length > 0, names: covering.some((value) => !value.includes("#")) };
}

const PAGINATION: Readonly<Record<string, string>> = { page: "1", start: "0", offset: "0" };

export function laterPage(address: string): boolean {
  try {
    const params = new URL(address).searchParams;
    return Object.entries(PAGINATION).some(([key, first]) => params.has(key) && params.getAll(key).some((value) => value.trim() !== "" && value.trim() !== first));
  } catch {
    return false;
  }
}

export function discussionTies(node: Node, page: DataPage): boolean {
  if (page.tied?.has(node) === true) return true;
  const title = first(node, "headline", 300) ?? first(node, "name", 300);
  return title !== undefined && questionTitles(page).has(paperTitleKey(title));
}

/**
 * The thread the page declares as its own, or none when that is ambiguous.
 * A later page of a thread gives none, since it doesn't show the opening post.
 */
function pageDiscussion(nodes: readonly Node[], isMain: (node: Node) => boolean, declared: (node: Node) => boolean, bought: ReadonlySet<unknown>, resolve: Resolve, page: DataPage): PageThread | undefined {
  const address = page.address === undefined ? undefined : withoutFragment(page.address);
  if (address !== undefined && laterPage(address)) return undefined;
  const threads = nodes.slice(0, DISCUSSION_NODES).filter((node) => {
    if (bought.has(node) || bought.has(own(node, "@id"))) return false;
    const where = threadAddress(node, address);
    return where.covers !== false && (where.names || declared(node));
  });
  const main = threads.length > 1 ? threads.filter(isMain) : threads;
  const [node] = main;
  if (main.length !== 1 || node === undefined || !discussionTies(node, page)) return undefined;
  const details = prepareDetails(discussion(node, resolve, address), address);
  return details?.type === "discussion" ? { details, declared: declared(node) } : undefined;
}

const QUESTION_NODES = 50;

const TITLE_PARTS = /\s+(?:[-\u2013\u2014|\u00B7\u00BB]|::)\s+/;
const TITLE_PARTS_READ = 12;

function questionTitles(page: DataPage): Set<string> {
  const keys = new Set((page.titles ?? []).map(paperTitleKey));
  const parts = (page.title ?? "").split(TITLE_PARTS).slice(0, TITLE_PARTS_READ);
  for (let start = 0; start < parts.length; start++) {
    for (let end = start + 1; end <= parts.length; end++) keys.add(paperTitleKey(parts.slice(start, end).join(" - ")));
  }
  keys.delete("");
  return keys;
}

export function questionTies(node: Node, page: DataPage): boolean {
  if (page.tied?.has(node) === true) return true;
  const name = first(node, "name", 300) ?? first(node, "headline", 300);
  return name !== undefined && questionTitles(page).has(paperTitleKey(name));
}

function pageQuestion(nodes: readonly Node[], qaMain: ReadonlySet<unknown>, declared: (node: Node) => boolean, bought: ReadonlySet<unknown>, resolve: Resolve, page: DataPage): QuestionDetails | undefined {
  const onQaPage = (node: Node) => qaMain.has(node) || (typeof own(node, "@id") === "string" && qaMain.has(own(node, "@id")));
  const pages = nodes.slice(0, QUESTION_NODES).filter((node) => !bought.has(node) && !bought.has(own(node, "@id")) && (page.tied?.has(node) === true || onQaPage(node) || declared(node)));
  const main = pages.length > 1 ? pages.filter(onQaPage) : pages;
  const [node] = main;
  if (main.length !== 1 || node === undefined || !questionTies(node, page)) return undefined;
  const details = prepareDetails(question(node, resolve, page.address));
  return details?.type === "question" ? details : undefined;
}

export interface PageMeta {
  /** `og:type`, lowercase. */
  ogType?: string;
  title?: string;
  description?: string;
  siteName?: string;
  authors?: string[];
  published?: string;
  modified?: string;
  section?: string;
  price?: string;
  currency?: string;
  availability?: string;
  brand?: string;
  time?: string;
  /** `og:url`. */
  url?: string;
  /** `video:duration`, in seconds, and `video:release_date`. */
  videoDuration?: string;
  videoReleased?: string;
  isbn?: string;
  bookReleased?: string;
  musicDuration?: string;
  musicReleased?: string;
  /** From `business:contact_data:` or `restaurant:contact_info:`; the email is never read. */
  contact?: { street?: string; locality?: string; region?: string; postalCode?: string; country?: string; phone?: string };
  /** `restaurant:category` and `restaurant:price_rating` (1 to 4). */
  cuisine?: string;
  priceRating?: string;
  video?: boolean;
  article: boolean;
  /** Highwire Press (`citation_title`), Dublin Core (`dc.creator`), and PRISM (`prism.doi`) meta elements by lowercase name, in document order. */
  scholarly?: ReadonlyMap<string, readonly string[]>;
  /** Counts only the `citation_author` meta elements that name a person: neither empty nor an address (`addressLike`). */
  citationAuthors?: number;
}

/** `urlless` accepts meta elements without an `og:url`, for filling a video the page's data already describes. */
function metaVideo(meta: PageMeta, address: string | undefined, urlless: boolean): Record<string, unknown> | undefined {
  if (meta.url === undefined ? !urlless : address === undefined || !covers(meta.url, address)) return undefined;
  return {
    channel: meta.authors?.find((name) => nameOf(name, (value) => value) !== undefined),
    duration: parseSeconds(meta.videoDuration),
    published: parseDate(meta.videoReleased),
    description: meta.description,
  };
}

export function metaDetails(meta: PageMeta, address?: string): BookmarkDetails | undefined {
  if (meta.ogType?.startsWith("video.") === true && meta.video === true) {
    const fields = metaVideo(meta, address, false);
    return fields === undefined ? undefined : prepareDetails({ type: "video", ...fields });
  }
  if (meta.ogType === "article" && meta.article) {
    return prepareDetails({
      type: "article",
      headline: meta.title,
      description: meta.description,
      authors: meta.authors?.filter((name) => nameOf(name, (value) => value) !== undefined),
      publisher: meta.siteName,
      published: parseDate(meta.published) ?? parseDate(meta.time),
      modified: parseDate(meta.modified),
      section: meta.section,
    });
  }
  if (meta.ogType === "product" || meta.ogType === "og:product" || meta.ogType === "product.item") {
    const amount = parseAmount(meta.price, currencyCode(meta.currency));
    return prepareDetails({
      type: "product",
      name: meta.title,
      description: meta.description,
      brand: nameOf(meta.brand, (value) => value),
      ...(meta.price !== undefined && { price: { text: meta.price, amount } }),
      currency: currencyCode(meta.currency),
      availability: availability(meta.availability),
    });
  }
  return undefined;
}

export function withMeta(details: BookmarkDetails, meta: PageMeta, address?: string): BookmarkDetails {
  const fill: Record<string, unknown> = { ...details };
  const set = (key: string, value: unknown) => {
    if (fill[key] === undefined && value !== undefined) fill[key] = value;
  };
  if (details.type === "video") {
    for (const [key, value] of Object.entries(metaVideo(meta, address, true) ?? {})) set(key, value);
    return prepareDetails(fill) ?? details;
  }
  // A paper's abstract comes only from its own meta elements (`metaPaper`), never from a page's summary.
  if (details.type === "paper") return details;
  if (details.type === "repository") {
    if (meta.url !== undefined && address !== undefined && covers(meta.url, address)) set("description", meta.description);
    return prepareDetails(fill) ?? details;
  }
  set("description", meta.description);
  if (details.type === "article") {
    set("headline", meta.title);
    set("publisher", meta.siteName);
    set("authors", meta.authors?.filter((name) => nameOf(name, (value) => value) !== undefined));
    set("published", parseDate(meta.published) ?? parseDate(meta.time));
    set("modified", parseDate(meta.modified));
    set("section", meta.section);
  } else if (details.type === "product") {
    set("currency", currencyCode(meta.currency));
    if (meta.price !== undefined) set("price", { text: meta.price, amount: parseAmount(meta.price, currencyCode(meta.currency)) });
  }
  return prepareDetails(fill) ?? details;
}

/** By address, else by name. A single-page site can keep stale data for the video it showed first. */
export function sameVideo(one: SchemaRead, other: SchemaRead): boolean {
  if (one.covers === true && other.covers === true) return true;
  return (one.covers === undefined || other.covers === undefined) && one.covers !== false && other.covers !== false && one.name !== undefined && one.name === other.name;
}

export function withVideo(details: VideoDetails, more: VideoDetails): VideoDetails {
  return { ...more, ...details };
}

/** The shortest Dublin Core description that reads as an abstract, in UTF-16 code units; a shorter one is more often a site's tagline. */
const DC_ABSTRACT = 200;

/**
 * The paper a page's scholarly meta elements describe. The Highwire set alone
 * decides whether they describe one, and a title and an author aren't enough:
 * blog citation plugins write both. Dublin Core and PRISM only fill fields of
 * a paper the Highwire set or the page's data (`established`) describes.
 */
export function metaPaper(meta: PageMeta, established = false): PaperDetails | undefined {
  const m = meta.scholarly;
  const titles = m?.get("citation_title") ?? [];
  if (m === undefined || titles.length !== 1) return undefined;
  const all = (...keys: string[]) => keys.flatMap((key) => m.get(key) ?? []);
  const text = (max: number, ...keys: string[]) => all(...keys).map((value) => plainText(value, max)).find((value) => value !== undefined);
  const named = (key: string) => (m.get(key) ?? []).map((name) => plainText(name, 200)).filter((name): name is string => name !== undefined && !addressLike(name));
  const citedDoi = all("citation_doi").map(parseDoi).find((value) => value !== undefined);
  const arxiv = all("citation_arxiv_id").map(parseArxivId).find((value) => value !== undefined);
  const cited = named("citation_author");
  const venue = text(300, "citation_journal_title", "citation_conference_title", "citation_dissertation_institution", "citation_technical_report_institution");
  const volume = text(40, "citation_volume");
  const issue = text(40, "citation_issue");
  const firstPage = text(40, "citation_firstpage");
  const published = m.has("citation_pdf_url") || venue !== undefined || volume !== undefined || issue !== undefined || firstPage !== undefined;
  if (!established && citedDoi === undefined && arxiv === undefined && (cited.length === 0 || !published)) return undefined;
  const authors = cited.length > 0 ? cited : named("dc.creator").length > 0 ? named("dc.creator") : named("dcterms.creator");
  const described = all("dc.description", "dcterms.description").find((value) => value.trim().length >= DC_ABSTRACT);
  const abstract = all("citation_abstract", "dcterms.abstract").find((value) => value.trim() !== "") ?? described;
  const read = prepareDetails({
    type: "paper",
    title: plainText(titles[0], 300),
    authors,
    authorCount: Math.max(authors.length, cited.length > 0 ? (meta.citationAuthors ?? 0) : 0),
    venue: venue ?? text(300, "prism.publicationname") ?? (arxiv === undefined ? undefined : "arXiv"),
    date: all("citation_publication_date", "citation_date", "citation_online_date", "prism.publicationdate", "prism.coverdate", "dc.date", "dcterms.issued", "dcterms.date").map(parsePaperDate).find((value) => value !== undefined),
    abstract: plainLines(abstract, DETAILS_LIMITS.abstract),
    doi: citedDoi ?? all("prism.doi", "dc.identifier", "dcterms.identifier").map(parseDoi).find((value) => value !== undefined),
    arxiv,
    volume: volume ?? text(40, "prism.volume"),
    issue: issue ?? text(40, "prism.number"),
    pages: pageRange(firstPage ?? text(40, "prism.startingpage"), text(40, "citation_lastpage", "prism.endingpage")),
  });
  return read?.type === "paper" ? read : undefined;
}

export function sameWork(one: PaperDetails, other: PaperDetails): boolean {
  if (one.doi !== undefined && other.doi !== undefined) return one.doi.toLowerCase() === other.doi.toLowerCase();
  if (one.arxiv !== undefined && other.arxiv !== undefined) return one.arxiv === other.arxiv;
  return paperTitleKey(one.title) === paperTitleKey(other.title);
}

export function withPaper(paper: PaperDetails, more: PaperDetails | undefined): PaperDetails {
  if (more === undefined || !sameWork(paper, more)) return paper;
  const joined = prepareDetails({ ...more, ...paper, authorCount: Math.max(paper.authorCount ?? paper.authors?.length ?? 0, more.authorCount ?? more.authors?.length ?? 0) });
  return joined?.type === "paper" ? joined : paper;
}

export { coversPage, currencyCode, first, firstInteger, isNode, nameOf, offers, own, scaleRating, textOf, typeName, typesOf, values, withoutFragment, type Node, type Resolve };
