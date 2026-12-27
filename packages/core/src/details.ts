import { normalizeAddress } from "./address.ts";
import { wellFormed } from "./page-text.ts";
import { addressLike, givenFirst, parseArxivId, parseDoi, parsePaperDate } from "./paper.ts";
import { onPostSite, POST_SITES, type PostSite } from "./posts.ts";
import { fitMedia, isMediaType, mediaAuthors, mediaText, prepareMedia, stampMedia, type MediaDetails } from "./media.ts";
import { entityAuthors, entityText, fitEntity, isEntityType, prepareEntity, stampEntity, type EntityDetails } from "./entity.ts";

export type DetailsType = "article" | "product" | "recipe" | "post" | "video" | "repository" | "snippet" | "paper" | "question" | "discussion" | "book" | "movie" | "podcast" | "music" | "event" | "place" | "app" | "job";

export const DETAILS_TYPES: readonly DetailsType[] = ["article", "product", "recipe", "post", "video", "repository", "snippet", "paper", "question", "discussion", "book", "movie", "podcast", "music", "event", "place", "app", "job"];

/** A rating on a scale of 0 to 5, and how many ratings it averages. */
export interface Rating {
  value: number;
  count?: number;
}

export interface Price {
  text: string;
  amount: number;
}

export type Availability = "in-stock" | "out-of-stock" | "preorder" | "unknown";

export const AVAILABILITIES: readonly Availability[] = ["in-stock", "out-of-stock", "preorder", "unknown"];

/** A duration in whole minutes, or the page's text when it doesn't read as an ISO 8601 duration. */
export type Duration = { minutes: number } | { text: string };

export interface ArticleDetails {
  type: "article";
  headline?: string;
  description?: string;
  authors?: string[];
  publisher?: string;
  /** Milliseconds since the Unix epoch, like every date and read time in this file. */
  published?: number;
  modified?: number;
  section?: string;
  wordCount?: number;
}

export interface ProductDetails {
  type: "product";
  name?: string;
  brand?: string;
  description?: string;
  price?: Price;
  currency?: string;
  lowPrice?: number;
  highPrice?: number;
  availability?: Availability;
  rating?: Rating;
  sku?: string;
  gtin?: string;
  priceReadAt?: number;
  /** The price before the last read that found another one. */
  previousPrice?: { text: string; amount: number; currency?: string; readAt: number };
}

export interface RecipeDetails {
  type: "recipe";
  name?: string;
  description?: string;
  authors?: string[];
  yield?: string;
  prep?: Duration;
  cook?: Duration;
  total?: Duration;
  ingredients?: string[];
  steps?: string[];
  /** Each named section of `steps` and the index of its first step. */
  sections?: { name: string; start: number }[];
  cuisine?: string[];
  category?: string[];
  keywords?: string[];
  calories?: string;
  rating?: Rating;
}

/** A post's author: the name it shows and its handle, without a leading `@`; a Mastodon handle of another instance keeps `@instance`. */
export interface PostAuthor {
  name?: string;
  handle: string;
}

export interface PostDetails {
  type: "post";
  site: PostSite;
  author: PostAuthor;
  text?: string;
  truncated?: true;
  published?: number;
  permalink: string;
  quoted?: { author?: Partial<PostAuthor>; text?: string; truncated?: true; permalink?: string };
  replyTo?: { handle?: string; permalink?: string };
  counts?: { replies?: number; reposts?: number; likes?: number; views?: number; readAt?: number };
  /** `alt` holds only the texts of the images and videos that have one, in order. */
  media?: { images?: number; videos?: number; alt?: string[] };
  /** A BCP 47 tag. */
  lang?: string;
}

/** The video's title is the bookmark's title. */
export interface VideoDetails {
  type: "video";
  channel?: string;
  /** Whole seconds. */
  duration?: number;
  published?: number;
  description?: string;
  views?: number;
  viewsReadAt?: number;
}

export interface RepositoryDetails {
  type: "repository";
  /** The account or group in the address; a GitLab subgroup keeps its groups, as "group/subgroup". */
  owner: string;
  name: string;
  description?: string;
  language?: string;
  /** Its license, as an SPDX identifier or as the host names it. */
  license?: string;
  topics?: string[];
  stars?: number;
  forks?: number;
  defaultBranch?: string;
  archived?: true;
  fork?: true;
  countsReadAt?: number;
}

export interface SnippetFile {
  name: string;
  language?: string;
  lines?: number;
  bytes?: number;
  /** How many lines the file takes in the bookmark's page text, after a line with its name and a blank line. */
  textLines?: number;
}

/** Who can read a snippet: anyone, anyone with its address (`secret`), signed-in users of its host (`internal`), or its owner or project (`private`). */
export type SnippetVisibility = "public" | "secret" | "internal" | "private";

/** A snippet's code is the bookmark's page text, not part of its details. */
export interface SnippetDetails {
  type: "snippet";
  owner?: string;
  description?: string;
  files?: SnippetFile[];
  moreFiles?: number;
  visibility?: SnippetVisibility;
  stars?: number;
  forks?: number;
  created?: number;
  updated?: number;
  countsReadAt?: number;
}

export interface PaperDetails {
  type: "paper";
  title: string;
  /** Its authors' names, in the page's order and as the page writes them ("Ferro, Ana" or "Ana Ferro"). */
  authors?: string[];
  /** How many authors the page lists, when that is more than `authors` holds. */
  authorCount?: number;
  venue?: string;
  /** When it was published, to the precision the page states: "2017", "2017-06", or "2017-06-12". */
  date?: string;
  abstract?: string;
  /** Its DOI, as `10.1371/journal.pmed.0020124`. */
  doi?: string;
  /** Its arXiv id without a version, as `1706.03762`. */
  arxiv?: string;
  volume?: string;
  issue?: string;
  pages?: string;
}

export interface QuestionBlock {
  text: string;
  code?: true;
}

/** The one answer a question's details hold: the accepted one, else the top-voted one, or the one the page's address names. */
export interface QuestionAnswer {
  body?: QuestionBlock[];
  truncated?: true;
  author?: string;
  published?: number;
  score?: number;
  accepted?: true;
  /** Set when the page's address names it, as an answer's permalink does. */
  linked?: true;
}

/** The question's title is the bookmark's title. */
export interface QuestionDetails {
  type: "question";
  body?: QuestionBlock[];
  truncated?: true;
  author?: string;
  published?: number;
  tags?: string[];
  answers?: number;
  score?: number;
  answer?: QuestionAnswer;
  countsReadAt?: number;
}

/** The thread's title is the bookmark's title; its replies stay in the page's text. */
export interface DiscussionDetails {
  type: "discussion";
  body?: QuestionBlock[];
  truncated?: true;
  author?: string;
  published?: number;
  forum?: string;
  tags?: string[];
  comments?: number;
  score?: number;
  /** For a link item, the host of the address it links to; never the address. */
  linkHost?: string;
  countsReadAt?: number;
}

export type BookmarkDetails = ArticleDetails | ProductDetails | RecipeDetails | PostDetails | VideoDetails | RepositoryDetails | SnippetDetails | PaperDetails | QuestionDetails | DiscussionDetails | MediaDetails | EntityDetails;

/** In UTF-16 code units of the details written as JSON. */
export const DETAILS_MAX_LENGTH = 32_768;

/** Text lengths in UTF-16 code units, and list lengths. */
export const DETAILS_LIMITS = {
  name: 300,
  short: 200,
  description: 2_000,
  code: 64,
  authors: 10,
  ingredients: 100,
  ingredient: 300,
  steps: 100,
  step: 2_000,
  sections: 20,
  terms: 10,
  keywords: 30,
  term: 100,
  postText: 24_000,
  quotedText: 2_000,
  handle: 100,
  alts: 10,
  alt: 1_000,
  videoDescription: 5_000,
  owner: 200,
  repository: 100,
  topics: 20,
  branch: 200,
  files: 20,
  fileName: 200,
  paperAuthors: 50,
  abstract: 5_000,
  doi: 200,
  part: 40,
  questionText: 10_000,
  answerText: 10_000,
  discussionText: 10_000,
  host: 253,
  blocks: 200,
} as const;

const MAX_AMOUNT = 1e9;
const MAX_COUNT = 1e9;
const MAX_MINUTES = 30 * 24 * 60;
const MAX_SECONDS = MAX_MINUTES * 60;
const EARLIEST = Date.UTC(1900, 0, 1);
const LATEST = Date.UTC(2200, 0, 1);

// Control characters other than tab and line breaks, the characters that override or isolate text direction,
// and the invisible ones that can carry hidden text: zero-width space, word joiner, invisible operators,
// deprecated format characters, interlinear annotation marks, the Mongolian vowel separator, and tag characters.
// eslint-disable-next-line no-control-regex
const UNSHOWN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u180E\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB]|\uDB40[\uDC00-\uDC7F]/g;
const JOINERS = /[\u200C\u200D]+/g;
const JOINS = /[\p{L}\p{M}\p{Extended_Pictographic}\p{Emoji_Modifier}]/u;
const LATIN = /\p{Script=Latin}/u;

/**
 * Removes `UNSHOWN` characters, and zero-width joiners and non-joiners except a
 * single one between two characters it can join, such as the parts of an emoji
 * sequence or two Persian letters. Latin text never needs one.
 */
function shown(text: string): string {
  const kept = text.replace(UNSHOWN, "");
  return kept.replace(JOINERS, (run: string, at: number) => {
    if (run.length > 1) return "";
    const before = String.fromCodePoint(kept.codePointAt(at > 1 && /[\uDC00-\uDFFF]/.test(kept[at - 1] as string) ? at - 2 : at - 1) ?? 0x20);
    const after = String.fromCodePoint(kept.codePointAt(at + 1) ?? 0x20);
    return JOINS.test(before) && JOINS.test(after) && !LATIN.test(before) && !LATIN.test(after) ? run : "";
  });
}
const TAG = /<\/?[A-Za-z][^<>]*>|<!--[^]*?-->/g;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "\u2026", ndash: "\u2013", mdash: "\u2014", lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201C", rdquo: "\u201D" };

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,6});/gi, (match, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[name.toLowerCase()] ?? match;
  });
}

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max).replace(/[\u200C\u200D]$/, "").trimEnd();
}

export function plainText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = cut(shown(decode(wellFormed(value).slice(0, max * 4).replace(TAG, " "))).replace(/\s+/g, " ").trim(), max);
  return text === "" ? undefined : text;
}

export function plainLines(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  return decode(wellFormed(value).slice(0, max * 4).replace(/<br\s*\/?>|<\/p>/gi, "\n").replace(TAG, ""));
}

/** Unlike `plainText`, this decodes no entities and removes no tags, so it returns its own result unchanged. */
function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = cut(shown(wellFormed(value).slice(0, max * 4)).replace(/\s+/g, " ").trim(), max);
  return text === "" ? undefined : text;
}

function list(value: unknown, items: number, max: number, distinct = true): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const found: string[] = [];
  for (const item of value.slice(0, items * 4)) {
    const text = cleanText(item, max);
    if (text !== undefined && !(distinct && found.includes(text))) found.push(text);
    if (found.length === items) break;
  }
  return found.length > 0 ? found : undefined;
}

const isFinite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function number(value: unknown, min: number, max: number): number | undefined {
  return isFinite(value) && value >= min && value <= max ? value : undefined;
}

function time(value: unknown): number | undefined {
  return number(value, EARLIEST, LATEST);
}

/** Returns milliseconds since the Unix epoch. A date without a time zone reads as UTC. */
export function parseDate(value: unknown): number | undefined {
  if (typeof value !== "string" || value.length > 40) return undefined;
  const text = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i.test(text)) return undefined;
  const iso = text.replace(" ", "T").replace(/([+-]\d{2})(\d{2})$/, "$1:$2").replace(/\.(\d{3})\d+/, ".$1");
  const parsed = Date.parse(iso.length === 10 ? `${iso}T00:00:00Z` : /(?:Z|[+-]\d{2}:\d{2})$/i.test(iso) ? iso : `${iso}Z`);
  return time(parsed);
}

function isoSeconds(value: string): number | undefined {
  const match = /^P(?:(\d{1,4}(?:\.\d+)?)W)?(?:(\d{1,4}(?:\.\d+)?)D)?(?:T(?:(\d{1,5}(?:\.\d+)?)H)?(?:(\d{1,6}(?:\.\d+)?)M)?(?:(\d{1,7}(?:\.\d+)?)S)?)?$/i.exec(value.trim());
  if (match === null || match.slice(1).every((part) => part === undefined)) return undefined;
  const [weeks, days, hours, minutes, seconds] = match.slice(1).map((part) => (part === undefined ? 0 : Number(part))) as [number, number, number, number, number];
  return weeks * 604_800 + days * 86_400 + hours * 3600 + minutes * 60 + seconds;
}

export function parseDuration(value: string): number | undefined {
  const seconds = isoSeconds(value);
  if (seconds === undefined) return undefined;
  const total = Math.round(seconds / 60);
  return total <= MAX_MINUTES ? total : undefined;
}

/** Reads a video's length as whole seconds, from an ISO 8601 duration or a number of seconds, as `video:duration` writes it. */
export function parseSeconds(value: unknown): number | undefined {
  if (typeof value !== "string" || value.length > 40) return undefined;
  const text = value.trim();
  const seconds = /^\d{1,7}$/.test(text) ? Number(text) : isoSeconds(text);
  if (seconds === undefined) return undefined;
  const total = Math.round(seconds);
  return total >= 1 && total <= MAX_SECONDS ? total : undefined;
}

/** ISO 4217 currencies without a minor unit. */
const WHOLE_CURRENCIES = new Set(["BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "UYI", "VND", "VUV", "XAF", "XOF", "XPF"]);

/**
 * Reads a price a page wrote as a number or as text (`"1,299.00"`, `"12,50"`,
 * `"₹1,00,000"`). A comma before one or two final digits is a decimal comma.
 * A single dot before exactly three digits separates thousands only in a
 * `currency` without a minor unit (`¥1.500` is 1,500). So `1.500 €` meant as
 * 1,500 reads as 1.5, and `1,500` meant as 1.5 reads as 1,500: nothing in the
 * text tells those apart.
 */
export function parseAmount(value: unknown, currency?: string): number | undefined {
  if (isFinite(value)) return number(value, 0, MAX_AMOUNT);
  if (typeof value !== "string" || value.length > 40) return undefined;
  const digits = value.replace(/[\s\u00A0\u202F']/g, "").replace(/^[^\d.,-]+|[^\d.,]+$/g, "");
  let normal: string;
  if (/^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(digits) || /^\d+,\d{1,2}$/.test(digits)) normal = digits.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(digits) || /^\d{1,2}(?:,\d{2})+,\d{3}(?:\.\d+)?$/.test(digits)) normal = digits.replace(/,/g, "");
  else if (/^\d{1,3}(?:\.\d{3}){2,}$/.test(digits) || (/^\d{1,3}\.\d{3}$/.test(digits) && WHOLE_CURRENCIES.has(currency ?? ""))) normal = digits.replace(/\./g, "");
  else if (/^\d+(?:\.\d+)?$/.test(digits) || /^\.\d+$/.test(digits)) normal = digits;
  else return undefined;
  return number(Number(normal), 0, MAX_AMOUNT);
}

/** Reads a price written as a range (`$10 - $20`, `10–20 €`, `from 10 to 20 USD`); `undefined` for any other text. */
export function parsePriceRange(value: unknown, currency?: string): { low: number; high: number } | undefined {
  if (typeof value !== "string" || value.length > 40) return undefined;
  // Words other than a currency code, "from", and "to" make it something else, such as a phone number.
  if (!(value.match(/\p{L}+/gu) ?? []).every((word) => /^(?:from|to|[A-Za-z]{3})$/i.test(word))) return undefined;
  const match = /^(.*\d.*?)\s*(?:-|–|—|\bto\b)\s*(.*\d.*)$/i.exec(value.trim());
  if (match === null) return undefined;
  const low = parseAmount(match[1], currency);
  const high = parseAmount(match[2], currency);
  return low !== undefined && high !== undefined && low < high ? { low, high } : undefined;
}

function price(value: unknown): Price | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const text = cleanText(raw["text"], 40);
  const amount = number(raw["amount"], 0, MAX_AMOUNT);
  if (text === undefined || amount === undefined) return undefined;
  return { text, amount };
}

function scaledRating(value: unknown, maxCount: number, fixedBest?: number): { value: number; best: number; count?: number } | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const best = fixedBest ?? number(raw["best"], 1, 100);
  if (best === undefined) return undefined;
  const score = number(raw["value"], 0, best);
  if (score === undefined) return undefined;
  const count = whole(raw["count"], 0, maxCount);
  return { value: score, best, ...(count !== undefined && { count }) };
}

function rating(value: unknown): Rating | undefined {
  const read = scaledRating(value, MAX_COUNT, 5);
  return read === undefined ? undefined : { value: read.value, ...(read.count !== undefined && { count: read.count }) };
}

function duration(value: unknown): Duration | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const minutes = number(raw["minutes"], 0, MAX_MINUTES);
  if (minutes !== undefined && Number.isInteger(minutes)) return { minutes };
  const text = cleanText(raw["text"], DETAILS_LIMITS.code);
  return text === undefined ? undefined : { text };
}

const currency = (value: unknown) => (typeof value === "string" && /^[A-Z]{3}$/.test(value) ? value : undefined);
const code = (value: unknown) => {
  const text = cleanText(value, DETAILS_LIMITS.code);
  return text !== undefined && /^[\w.\-/]+$/.test(text) ? text : undefined;
};

function defined<T extends object>(fields: { [K in keyof T]?: T[K] | undefined }): T {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as T;
}

/**
 * Returns `value` as stored details: fields checked and cleaned, unknown
 * fields left out, and the whole cut to `DETAILS_MAX_LENGTH`; `undefined` when
 * too little is left. With `page`, the address it was read from, the details
 * must belong to that page. Returns its own result unchanged, so the page and
 * the background can both run it.
 */
export function prepareDetails(value: unknown, page?: string): BookmarkDetails | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const L = DETAILS_LIMITS;
  let details: BookmarkDetails;
  switch (raw["type"]) {
    case "post": {
      const post = preparePost(raw, page);
      return post === undefined ? undefined : fit(post);
    }
    case "article":
      details = defined<ArticleDetails>({
        type: "article",
        headline: cleanText(raw["headline"], L.name),
        description: cleanText(raw["description"], L.description),
        authors: list(raw["authors"], L.authors, L.short),
        publisher: cleanText(raw["publisher"], L.short),
        published: time(raw["published"]),
        modified: time(raw["modified"]),
        section: cleanText(raw["section"], L.short),
        wordCount: (() => {
          const count = number(raw["wordCount"], 1, 10_000_000);
          return count !== undefined && Number.isInteger(count) ? count : undefined;
        })(),
      });
      break;
    case "product": {
      const previous = raw["previousPrice"];
      const before = typeof previous === "object" && previous !== null ? (previous as Record<string, unknown>) : undefined;
      const prior = before === undefined ? undefined : price(before);
      const priorAt = before === undefined ? undefined : time(before["readAt"]);
      const low = number(raw["lowPrice"], 0, MAX_AMOUNT);
      const high = number(raw["highPrice"], 0, MAX_AMOUNT);
      const range = low !== undefined && high !== undefined && low < high;
      const availability = AVAILABILITIES.find((item) => item === raw["availability"]);
      const current = price(raw["price"]);
      details = defined<ProductDetails>({
        type: "product",
        name: cleanText(raw["name"], L.name),
        brand: cleanText(raw["brand"], L.short),
        description: cleanText(raw["description"], L.description),
        price: current,
        currency: currency(raw["currency"]),
        lowPrice: range ? low : undefined,
        highPrice: range ? high : undefined,
        availability,
        rating: rating(raw["rating"]),
        sku: code(raw["sku"]),
        gtin: code(raw["gtin"]),
        priceReadAt: current === undefined ? undefined : time(raw["priceReadAt"]),
        previousPrice:
          prior === undefined || priorAt === undefined
            ? undefined
            : defined<NonNullable<ProductDetails["previousPrice"]>>({ text: prior.text, amount: prior.amount, currency: before === undefined ? undefined : currency(before["currency"]), readAt: priorAt }),
      });
      break;
    }
    case "video": {
      const views = whole(raw["views"], 0, MAX_POST_COUNT);
      details = defined<VideoDetails>({
        type: "video",
        channel: cleanText(raw["channel"], L.short),
        duration: whole(raw["duration"], 1, MAX_SECONDS),
        published: time(raw["published"]),
        description: postText(raw["description"], L.videoDescription)?.text,
        views,
        viewsReadAt: views === undefined ? undefined : time(raw["viewsReadAt"]),
      });
      break;
    }
    case "repository": {
      const repository = prepareRepository(raw, page);
      return repository === undefined ? undefined : fit(repository);
    }
    case "snippet": {
      const snippet = prepareSnippet(raw, page);
      return snippet === undefined ? undefined : fit(snippet);
    }
    case "paper": {
      const paper = preparePaper(raw);
      return paper === undefined ? undefined : fit(paper);
    }
    case "question": {
      const question = prepareQuestion(raw);
      return question === undefined ? undefined : fit(question);
    }
    case "discussion": {
      const discussion = prepareDiscussion(raw, page);
      return discussion === undefined ? undefined : fit(discussion);
    }
    case "book":
    case "movie":
    case "podcast":
    case "music": {
      const media = prepareMedia(raw, page);
      return media === undefined ? undefined : fit(media);
    }
    case "event":
    case "place":
    case "app":
    case "job": {
      const entity = prepareEntity(raw, page);
      return entity === undefined ? undefined : fit(entity);
    }
    case "recipe": {
      const steps = list(raw["steps"], L.steps, L.step, false);
      const sections = Array.isArray(raw["sections"]) && steps !== undefined ? recipeSections(raw["sections"], steps.length) : undefined;
      details = defined<RecipeDetails>({
        type: "recipe",
        name: cleanText(raw["name"], L.name),
        description: cleanText(raw["description"], L.description),
        authors: list(raw["authors"], L.authors, L.short),
        yield: cleanText(raw["yield"], L.short),
        prep: duration(raw["prep"]),
        cook: duration(raw["cook"]),
        total: duration(raw["total"]),
        ingredients: list(raw["ingredients"], L.ingredients, L.ingredient, false),
        steps,
        sections,
        cuisine: list(raw["cuisine"], L.terms, L.term),
        category: list(raw["category"], L.terms, L.term),
        keywords: list(raw["keywords"], L.keywords, L.term),
        calories: cleanText(raw["calories"], L.code),
        rating: rating(raw["rating"]),
      });
      break;
    }
    default:
      return undefined;
  }
  if (Object.keys(details).length === 1) return undefined;
  return fit(details);
}

const HANDLE = /^[\p{L}\p{N}_.-]+(?:@[\p{L}\p{N}.-]+)?$/u;
const LANG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8}){0,4}$/;
const MAX_PERMALINK = 2_048;
const MAX_POST_COUNT = 1e15;

const record = (value: unknown): Record<string, unknown> | undefined => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined);

function handle(value: unknown): string | undefined {
  const text = cleanText(value, DETAILS_LIMITS.handle)?.replace(/^@/, "");
  return text !== undefined && HANDLE.test(text) ? text : undefined;
}

function permalink(value: unknown, page: string | undefined): string | undefined {
  if (typeof value !== "string" || value.length > MAX_PERMALINK) return undefined;
  const address = normalizeAddress(value);
  if (address === undefined || address.length > MAX_PERMALINK) return undefined;
  return page === undefined || onPostSite(address, page) ? address : undefined;
}

function postText(value: unknown, max: number): { text: string; truncated: boolean } | undefined {
  if (typeof value !== "string") return undefined;
  const text = shown(wellFormed(value).slice(0, max * 4))
    .split(/\r\n?|\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (text === "") return undefined;
  return text.length <= max ? { text, truncated: false } : { text: cutWords(text, max), truncated: true };
}

function cutWords(text: string, max: number): string {
  const head = cut(text, max);
  if (/\s/.test(text[head.length] ?? " ")) return head;
  const end = head.search(/\s\S*$/);
  return (end > max / 2 ? head.slice(0, end) : head).trimEnd();
}

function whole(value: unknown, min: number, max: number): number | undefined {
  const found = number(value, min, max);
  return found !== undefined && Number.isInteger(found) ? found : undefined;
}

const count = (value: unknown) => whole(value, 0, MAX_POST_COUNT);

function preparePost(raw: Record<string, unknown>, page: string | undefined): PostDetails | undefined {
  const L = DETAILS_LIMITS;
  const site = POST_SITES.find((item) => item === raw["site"]);
  const author = record(raw["author"]);
  const authorHandle = author === undefined ? undefined : handle(author["handle"]);
  const link = permalink(raw["permalink"], page);
  const text = postText(raw["text"], L.postText);
  const published = time(raw["published"]);
  if (site === undefined || author === undefined || authorHandle === undefined || link === undefined || (text === undefined && published === undefined)) return undefined;
  const quotedRaw = record(raw["quoted"]);
  let quoted: PostDetails["quoted"];
  if (quotedRaw !== undefined) {
    const by = record(quotedRaw["author"]);
    const byline = by === undefined ? {} : defined<Partial<PostAuthor>>({ name: cleanText(by["name"], L.short), handle: handle(by["handle"]) });
    const said = postText(quotedRaw["text"], L.quotedText);
    const found = defined<NonNullable<PostDetails["quoted"]>>({
      author: Object.keys(byline).length > 0 ? byline : undefined,
      text: said?.text,
      truncated: said?.truncated === true || (said !== undefined && quotedRaw["truncated"] === true) ? true : undefined,
      permalink: permalink(quotedRaw["permalink"], page),
    });
    if (found.text !== undefined || found.author?.handle !== undefined) quoted = found;
  }
  const replyRaw = record(raw["replyTo"]);
  const replyTo = replyRaw === undefined ? undefined : defined<NonNullable<PostDetails["replyTo"]>>({ handle: handle(replyRaw["handle"]), permalink: permalink(replyRaw["permalink"], page) });
  const countsRaw = record(raw["counts"]);
  const counts =
    countsRaw === undefined
      ? undefined
      : defined<NonNullable<PostDetails["counts"]>>({ replies: count(countsRaw["replies"]), reposts: count(countsRaw["reposts"]), likes: count(countsRaw["likes"]), views: count(countsRaw["views"]), readAt: time(countsRaw["readAt"]) });
  const mediaRaw = record(raw["media"]);
  const media =
    mediaRaw === undefined
      ? undefined
      : defined<NonNullable<PostDetails["media"]>>({
          images: whole(mediaRaw["images"], 1, 1000),
          videos: whole(mediaRaw["videos"], 1, 1000),
          alt: list(mediaRaw["alt"], L.alts, L.alt, false),
        });
  const lang = typeof raw["lang"] === "string" && LANG.test(raw["lang"]) ? raw["lang"] : undefined;
  return defined<PostDetails>({
    type: "post",
    site,
    author: defined<PostAuthor>({ name: cleanText(author["name"], L.short), handle: authorHandle }),
    text: text?.text,
    truncated: text?.truncated === true || (text !== undefined && raw["truncated"] === true) ? true : undefined,
    published,
    permalink: link,
    quoted,
    replyTo: replyTo !== undefined && Object.keys(replyTo).length > 0 ? replyTo : undefined,
    counts: counts !== undefined && Object.keys(counts).some((key) => key !== "readAt") ? counts : undefined,
    media: media !== undefined && (media.images !== undefined || media.videos !== undefined) ? media : undefined,
    lang,
  });
}

/** sourcehut writes an owner with a leading `~`. */
const PATH_PART = /^~?[\p{L}\p{N}_.-]+$/u;
const OWNER_PARTS = 20;

const pathPart = (part: string) => PATH_PART.test(part) && part !== "." && part !== ".." && part !== "~";

function pathParts(address: string): string[] | undefined {
  try {
    const url = new URL(address);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    return url.pathname
      .split("/")
      .filter((part) => part !== "")
      .map((part) => decodeURIComponent(part));
  } catch {
    return undefined;
  }
}

export function repositoryPath(address: string): { owner: string; name: string } | undefined {
  const parts = pathParts(address);
  if (parts === undefined || parts.length < 2 || parts.length > OWNER_PARTS + 1 || !parts.every(pathPart) || (parts.at(-1) as string).startsWith("~")) return undefined;
  return { owner: parts.slice(0, -1).join("/"), name: parts.at(-1) as string };
}

/** GitHub shows a branch's files at `/owner/name/tree/…`, which counts as the home page. */
export function namesRepository(address: string, owner: string, name: string): boolean {
  const parts = pathParts(address)?.map((part) => part.toLowerCase());
  if (parts === undefined) return false;
  const repository = [...owner.split("/"), name].map((part) => part.toLowerCase());
  if (parts.length < repository.length || !repository.every((part, i) => parts[i] === part)) return false;
  return parts.length === repository.length || (parts[repository.length] === "tree" && parts.length > repository.length + 1);
}

function prepareRepository(raw: Record<string, unknown>, page: string | undefined): RepositoryDetails | undefined {
  const L = DETAILS_LIMITS;
  const owner = cleanText(raw["owner"], L.owner);
  const name = cleanText(raw["name"], L.repository);
  if (owner === undefined || name === undefined || owner !== raw["owner"] || name !== raw["name"]) return undefined;
  const ownerParts = owner.split("/");
  if (ownerParts.length > OWNER_PARTS || !ownerParts.every(pathPart) || !pathPart(name) || name.startsWith("~")) return undefined;
  if (page !== undefined && !namesRepository(page, owner, name)) return undefined;
  const stars = count(raw["stars"]);
  const forks = count(raw["forks"]);
  return defined<RepositoryDetails>({
    type: "repository",
    owner,
    name,
    description: cleanText(raw["description"], L.description),
    language: cleanText(raw["language"], L.term),
    license: cleanText(raw["license"], L.term),
    topics: list(raw["topics"], L.topics, L.term),
    stars,
    forks,
    defaultBranch: cleanText(raw["defaultBranch"], L.branch),
    archived: raw["archived"] === true ? true : undefined,
    fork: raw["fork"] === true ? true : undefined,
    // Last, where `nextDetails` stamps it, so a stamped read is in stored form.
    countsReadAt: stars === undefined && forks === undefined ? undefined : time(raw["countsReadAt"]),
  });
}

/** A gist's id: 20 or 32 hexadecimal digits, or the decimal number older gists have. */
const GIST_ID = /^(?:[0-9a-f]{20}|[0-9a-f]{32}|\d{1,12})$/;
const PASTE_ID = /^[A-Za-z0-9]{8}$/;

/**
 * Whether `address` is a snippet's own page: a gist, a GitLab snippet on any
 * host (`/-/snippets/id`), or a paste. A gist's revisions, stars, and forks, a
 * user's list, and embed and raw addresses aren't.
 */
export function snippetAddress(address: string): boolean {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  const parts = pathParts(address);
  if (parts === undefined) return false;
  const host = url.hostname.toLowerCase();
  if (host === "gist.github.com") return parts.length === 2 && pathPart(parts[0] as string) && GIST_ID.test(parts[1] as string);
  if (host === "pastebin.com") return parts.length === 1 && PASTE_ID.test(parts[0] as string);
  const at = parts.length - 3;
  return at >= 0 && parts[at] === "-" && parts[at + 1] === "snippets" && /^\d{1,12}$/.test(parts[at + 2] as string) && parts.slice(0, at).every(pathPart);
}

const VISIBILITIES: readonly SnippetVisibility[] = ["public", "secret", "internal", "private"];
const MAX_LINES = 1e9;
const MAX_BYTES = 1e13;
const FILE_LOOKS = 200;

export function snippetFileName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const base = value.slice(0, DETAILS_LIMITS.fileName * 4);
  const name = cleanText(base.slice(Math.max(base.lastIndexOf("/"), base.lastIndexOf("\\")) + 1), DETAILS_LIMITS.fileName);
  return name === undefined || name === "." || name === ".." ? undefined : name;
}

function snippetFile(value: unknown): SnippetFile | undefined {
  const raw = record(value);
  const name = raw === undefined ? undefined : snippetFileName(raw["name"]);
  if (raw === undefined || name === undefined) return undefined;
  return defined<SnippetFile>({ name, language: cleanText(raw["language"], DETAILS_LIMITS.term), lines: whole(raw["lines"], 0, MAX_LINES), bytes: whole(raw["bytes"], 0, MAX_BYTES), textLines: whole(raw["textLines"], 0, MAX_LINES) });
}

function prepareSnippet(raw: Record<string, unknown>, page: string | undefined): SnippetDetails | undefined {
  const L = DETAILS_LIMITS;
  if (page !== undefined && !snippetAddress(page)) return undefined;
  const listed = Array.isArray(raw["files"]) ? (raw["files"] as unknown[]) : [];
  const files: SnippetFile[] = [];
  let looked = 0;
  for (; looked < listed.length && looked < FILE_LOOKS && files.length < L.files; looked++) {
    const file = snippetFile(listed[looked]);
    if (file !== undefined) files.push(file);
  }
  const more = Math.min((whole(raw["moreFiles"], 0, MAX_COUNT) ?? 0) + (listed.length - looked), MAX_COUNT);
  const owner = cleanText(raw["owner"], L.short);
  if (files.length === 0 && owner === undefined) return undefined;
  const stars = count(raw["stars"]);
  const forks = count(raw["forks"]);
  return defined<SnippetDetails>({
    type: "snippet",
    owner,
    description: cleanText(raw["description"], L.description),
    files: files.length === 0 ? undefined : files,
    moreFiles: more > 0 ? more : undefined,
    visibility: VISIBILITIES.find((item) => item === raw["visibility"]),
    stars,
    forks,
    created: time(raw["created"]),
    updated: time(raw["updated"]),
    countsReadAt: stars === undefined && forks === undefined ? undefined : time(raw["countsReadAt"]),
  });
}

function preparePaper(raw: Record<string, unknown>): PaperDetails | undefined {
  const L = DETAILS_LIMITS;
  const title = cleanText(raw["title"], L.name);
  // Two authors can share a name, so repeats stay.
  const named = Array.isArray(raw["authors"]) ? raw["authors"].slice(0, L.paperAuthors * 4).filter((name) => typeof name === "string" && !addressLike(name.trim())) : undefined;
  const authors = list(named, L.paperAuthors, L.short, false)?.filter((name) => !addressLike(name));
  const doi = parseDoi(raw["doi"]);
  const arxiv = parseArxivId(raw["arxiv"]);
  const listed = authors === undefined || authors.length === 0 ? undefined : authors;
  if (title === undefined || (listed === undefined && doi === undefined && arxiv === undefined)) return undefined;
  const authorCount = whole(raw["authorCount"], 1, 1e6);
  return defined<PaperDetails>({
    type: "paper",
    title,
    authors: listed,
    authorCount: listed !== undefined && authorCount !== undefined && authorCount > listed.length ? authorCount : undefined,
    venue: cleanText(raw["venue"], L.name),
    date: parsePaperDate(raw["date"]),
    abstract: postText(raw["abstract"], L.abstract)?.text,
    doi,
    arxiv,
    volume: cleanText(raw["volume"], L.part),
    issue: cleanText(raw["issue"], L.part),
    pages: cleanText(raw["pages"], L.part),
  });
}

const MAX_SCORE = 1e15;

function questionBlocks(value: unknown, max: number): { blocks: QuestionBlock[]; truncated: boolean } | undefined {
  if (!Array.isArray(value)) return undefined;
  const blocks: QuestionBlock[] = [];
  let left = max;
  let truncated = false;
  for (const item of value.slice(0, DETAILS_LIMITS.blocks * 4)) {
    const raw = record(item);
    if (raw === undefined || typeof raw["text"] !== "string") continue;
    if (blocks.length === DETAILS_LIMITS.blocks || left <= 0) {
      truncated = true;
      break;
    }
    const code = raw["code"] === true;
    const text = code ? codeText(raw["text"], left) : postText(raw["text"], left);
    if (text === undefined) continue;
    blocks.push(code ? { text: text.text, code: true } : { text: text.text });
    left -= text.text.length;
    if (text.truncated) {
      truncated = true;
      break;
    }
  }
  return blocks.length > 0 ? { blocks, truncated } : undefined;
}

function codeText(value: string, max: number): { text: string; truncated: boolean } | undefined {
  const lines = shown(wellFormed(value).slice(0, max * 4))
    .split(/\r\n?|\n/)
    .map((line) => line.trimEnd());
  while (lines.length > 0 && lines[0] === "") lines.shift();
  while (lines.length > 0 && lines.at(-1) === "") lines.pop();
  const text = lines.join("\n");
  if (text === "") return undefined;
  if (text.length <= max) return { text, truncated: false };
  const head = cut(text, max);
  const line = head.lastIndexOf("\n");
  return { text: (line > max / 2 ? head.slice(0, line) : cutWords(text, max)).trimEnd(), truncated: true };
}

function personName(value: unknown): string | undefined {
  const name = cleanText(value, DETAILS_LIMITS.short);
  return name === undefined || addressLike(name) ? undefined : name;
}

function prepareQuestion(raw: Record<string, unknown>): QuestionDetails | undefined {
  const L = DETAILS_LIMITS;
  const body = questionBlocks(raw["body"], L.questionText);
  const answerRaw = record(raw["answer"]);
  let answer: QuestionAnswer | undefined;
  if (answerRaw !== undefined) {
    const text = questionBlocks(answerRaw["body"], L.answerText);
    const found = defined<QuestionAnswer>({
      body: text?.blocks,
      truncated: text?.truncated === true || (text !== undefined && answerRaw["truncated"] === true) ? true : undefined,
      author: personName(answerRaw["author"]),
      published: time(answerRaw["published"]),
      score: whole(answerRaw["score"], -MAX_SCORE, MAX_SCORE),
      accepted: answerRaw["accepted"] === true ? true : undefined,
      linked: answerRaw["linked"] === true ? true : undefined,
    });
    if (found.body !== undefined) answer = found;
  }
  if (body === undefined && answer === undefined) return undefined;
  const answers = count(raw["answers"]);
  const score = whole(raw["score"], -MAX_SCORE, MAX_SCORE);
  return defined<QuestionDetails>({
    type: "question",
    body: body?.blocks,
    truncated: body?.truncated === true || (body !== undefined && raw["truncated"] === true) ? true : undefined,
    author: personName(raw["author"]),
    published: time(raw["published"]),
    tags: list(raw["tags"], L.terms, L.term),
    answers,
    score,
    answer,
    countsReadAt: answers === undefined && score === undefined && answer?.score === undefined ? undefined : time(raw["countsReadAt"]),
  });
}

function hostName(value: unknown): string | undefined {
  const text = cleanText(value, DETAILS_LIMITS.host);
  if (text === undefined || text !== value || !/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(text)) return undefined;
  try {
    return new URL(`https://${text}/`).hostname === text ? text : undefined;
  } catch {
    return undefined;
  }
}

function pageHost(page: string): string | undefined {
  try {
    const url = new URL(page);
    return url.protocol === "https:" || url.protocol === "http:" ? url.hostname.replace(/\.$/, "") : undefined;
  } catch {
    return undefined;
  }
}

function prepareDiscussion(raw: Record<string, unknown>, page: string | undefined): DiscussionDetails | undefined {
  const L = DETAILS_LIMITS;
  const body = questionBlocks(raw["body"], L.discussionText);
  const author = personName(raw["author"]);
  if (body === undefined && author === undefined) return undefined;
  const host = hostName(raw["linkHost"]);
  const comments = count(raw["comments"]);
  const score = whole(raw["score"], -MAX_SCORE, MAX_SCORE);
  return defined<DiscussionDetails>({
    type: "discussion",
    body: body?.blocks,
    truncated: body?.truncated === true || (body !== undefined && raw["truncated"] === true) ? true : undefined,
    author,
    published: time(raw["published"]),
    forum: cleanText(raw["forum"], L.short),
    tags: list(raw["tags"], L.terms, L.term),
    comments,
    score,
    linkHost: host !== undefined && (page === undefined || host !== pageHost(page)) ? host : undefined,
    countsReadAt: comments === undefined && score === undefined ? undefined : time(raw["countsReadAt"]),
  });
}

export function questionText(blocks: readonly QuestionBlock[] | undefined): string {
  return (blocks ?? []).map((block) => block.text).join("\n\n");
}

function recipeSections(value: readonly unknown[], steps: number): RecipeDetails["sections"] {
  const found: { name: string; start: number }[] = [];
  for (const item of value.slice(0, DETAILS_LIMITS.sections)) {
    if (typeof item !== "object" || item === null) continue;
    const raw = item as Record<string, unknown>;
    const name = cleanText(raw["name"], DETAILS_LIMITS.short);
    const start = raw["start"];
    if (name === undefined || typeof start !== "number" || !Number.isInteger(start) || start < 0 || start >= steps) continue;
    if (found.length > 0 && start <= (found.at(-1) as { start: number }).start) continue;
    found.push({ name, start });
  }
  return found.length > 0 ? found : undefined;
}

const length = (details: BookmarkDetails) => JSON.stringify(details).length;

function fit(details: BookmarkDetails): BookmarkDetails | undefined {
  if (length(details) <= DETAILS_MAX_LENGTH) return details;
  if (details.type === "book" || details.type === "movie" || details.type === "podcast" || details.type === "music") return fitMedia(details, DETAILS_MAX_LENGTH);
  if (details.type === "event" || details.type === "place" || details.type === "app" || details.type === "job") return fitEntity(details, DETAILS_MAX_LENGTH);
  const copy = structuredCopy(details);
  if (copy.type === "post") {
    const extras = [() => delete copy.media, () => delete copy.quoted, () => delete copy.replyTo];
    while (length(copy) > DETAILS_MAX_LENGTH) {
      const kept = copy.text === undefined ? "" : cutWords(copy.text, Math.max(0, copy.text.length - (length(copy) - DETAILS_MAX_LENGTH) - 16));
      if (kept !== "") {
        copy.text = kept;
        copy.truncated = true;
        continue;
      }
      const extra = extras.shift();
      if (extra !== undefined) extra();
      else if (copy.text !== undefined) delete copy.text;
      else break;
    }
    if (copy.text === undefined) delete copy.truncated;
    if (copy.text === undefined && copy.published === undefined) return undefined;
    return length(copy) > DETAILS_MAX_LENGTH ? undefined : copy;
  }
  if (copy.type === "recipe") {
    while (copy.steps !== undefined && length(copy) > DETAILS_MAX_LENGTH) {
      copy.steps.pop();
      if (copy.steps.length === 0) delete copy.steps;
    }
    const kept = copy.steps?.length ?? 0;
    if (copy.sections !== undefined) {
      copy.sections = copy.sections.filter((section) => section.start < kept);
      if (copy.sections.length === 0) delete copy.sections;
    }
    while (copy.ingredients !== undefined && length(copy) > DETAILS_MAX_LENGTH) {
      copy.ingredients.pop();
      if (copy.ingredients.length === 0) delete copy.ingredients;
    }
    if (length(copy) > DETAILS_MAX_LENGTH) delete copy.keywords;
  }
  if (copy.type === "repository" && length(copy) > DETAILS_MAX_LENGTH) delete copy.topics;
  if (copy.type === "discussion") {
    cutBlocks(copy, copy);
    if (length(copy) > DETAILS_MAX_LENGTH) delete copy.tags;
    if (copy.body === undefined && copy.author === undefined) return undefined;
    // Prepared again, so the keys `truncated` added stand in their stored order and a second pass returns the same object.
    return length(copy) > DETAILS_MAX_LENGTH ? undefined : prepareDiscussion(copy as unknown as Record<string, unknown>, undefined);
  }
  if (copy.type === "question") {
    for (const holder of [copy.answer, copy] as const) if (holder !== undefined) cutBlocks(copy, holder);
    if (copy.answer !== undefined && copy.answer.body === undefined) delete copy.answer;
    if (length(copy) > DETAILS_MAX_LENGTH) delete copy.tags;
    if (copy.body === undefined && copy.answer === undefined) return undefined;
    if (copy.answers === undefined && copy.score === undefined && copy.answer?.score === undefined) delete copy.countsReadAt;
    return length(copy) > DETAILS_MAX_LENGTH ? undefined : prepareQuestion(copy as unknown as Record<string, unknown>);
  }
  if (copy.type === "paper") {
    const listed = copy.authors?.length ?? 0;
    while (copy.authors !== undefined && copy.authors.length > 1 && length(copy) > DETAILS_MAX_LENGTH) copy.authors.pop();
    if (copy.authors !== undefined && copy.authors.length < listed) copy.authorCount = Math.max(copy.authorCount ?? 0, listed);
    if (length(copy) > DETAILS_MAX_LENGTH) delete copy.abstract;
    return length(copy) > DETAILS_MAX_LENGTH ? undefined : copy;
  }
  if (length(copy) > DETAILS_MAX_LENGTH) delete copy.description;
  return length(copy) > DETAILS_MAX_LENGTH ? undefined : copy;
}

function cutBlocks(details: BookmarkDetails, holder: { body?: QuestionBlock[]; truncated?: true }): void {
  while (holder.body !== undefined && length(details) > DETAILS_MAX_LENGTH) {
    const last = holder.body.at(-1) as QuestionBlock;
    const over = length(details) - DETAILS_MAX_LENGTH;
    const kept = last.text.length > over + 16 ? (last.code === true ? codeText(last.text, last.text.length - over - 16) : postText(last.text, last.text.length - over - 16))?.text : undefined;
    if (kept !== undefined && kept !== "") last.text = kept;
    else holder.body.pop();
    holder.truncated = true;
    if (holder.body.length === 0) {
      delete holder.body;
      delete holder.truncated;
    }
  }
}

function structuredCopy<T extends BookmarkDetails>(details: T): T {
  return JSON.parse(JSON.stringify(details)) as T;
}

export function completes(read: BookmarkDetails | undefined, before: BookmarkDetails | undefined): boolean {
  return read?.type === "post" && before?.type === "post" && before.truncated === true && read.truncated !== true && read.text !== undefined && read.permalink === before.permalink;
}

/**
 * The details to store after a read at `now`, given the ones the bookmark
 * held. When a product's price changed, the old one becomes `previousPrice`; a
 * read that finds no price keeps the old one with its read time. A post whose
 * text `read` shows cut off keeps the whole text `before` holds.
 */
export function nextDetails(read: BookmarkDetails, before: BookmarkDetails | undefined, now: number): BookmarkDetails {
  if (read.type === "post") {
    const next: PostDetails = read.counts === undefined ? { ...read } : { ...read, counts: { ...read.counts, readAt: now } };
    if (completes(before, read) && before?.type === "post" && before.text !== undefined) {
      next.text = before.text;
      delete next.truncated;
    }
    return next;
  }
  if (isMediaType(read.type)) return stampMedia(read as MediaDetails, now);
  if (isEntityType(read.type)) return stampEntity(read as EntityDetails, now);
  if (read.type === "video") return read.views === undefined ? read : { ...read, viewsReadAt: now };
  if (read.type === "question") {
    if (read.answers === undefined && read.score === undefined && read.answer?.score === undefined) return read;
    const stamped = { ...read };
    delete stamped.countsReadAt;
    return { ...stamped, countsReadAt: now };
  }
  if (read.type === "discussion") {
    if (read.comments === undefined && read.score === undefined) return read;
    const stamped = { ...read };
    delete stamped.countsReadAt;
    return { ...stamped, countsReadAt: now };
  }
  if (read.type === "repository" || read.type === "snippet") {
    if (read.stars === undefined && read.forks === undefined) return read;
    const stamped = { ...read };
    delete stamped.countsReadAt;
    return { ...stamped, countsReadAt: now };
  }
  if (read.type !== "product") return read;
  const next: ProductDetails = { ...read };
  delete next.previousPrice;
  delete next.priceReadAt;
  const old = before?.type === "product" && before.price !== undefined && before.priceReadAt !== undefined ? before : undefined;
  if (next.price === undefined) {
    if (old === undefined) return next;
    return defined<ProductDetails>({ ...next, price: old.price, currency: old.currency, lowPrice: old.lowPrice, highPrice: old.highPrice, priceReadAt: old.priceReadAt, previousPrice: old.previousPrice });
  }
  next.priceReadAt = now;
  if (old === undefined) return next;
  const changed = old.price?.amount !== next.price.amount || (old.currency !== undefined && next.currency !== undefined && old.currency !== next.currency);
  if (changed) next.previousPrice = defined<NonNullable<ProductDetails["previousPrice"]>>({ text: (old.price as Price).text, amount: (old.price as Price).amount, currency: old.currency, readAt: old.priceReadAt as number });
  else if (old.previousPrice !== undefined) next.previousPrice = old.previousPrice;
  return next;
}

export function detailsText(details: BookmarkDetails): string {
  switch (details.type) {
    case "article":
      return [details.headline, details.publisher, details.section, ...(details.authors ?? [])].filter((part) => part !== undefined).join("\n");
    case "product":
      return [details.name, details.brand].filter((part) => part !== undefined).join("\n");
    case "video":
      return details.channel ?? "";
    case "repository":
      return [`${details.owner}/${details.name}`, details.description, details.language, ...(details.topics ?? [])].filter((part) => part !== undefined).join("\n");
    case "snippet":
      return [details.owner, details.description, ...(details.files ?? []).flatMap((file) => [file.name, file.language])].filter((part) => part !== undefined).join("\n");
    case "paper":
      return [details.title, details.venue, ...(details.authors ?? []), details.doi, details.arxiv === undefined ? undefined : `arXiv ${details.arxiv}`].filter((part) => part !== undefined).join("\n");
    case "question":
      return [details.author, ...(details.tags ?? []), questionText(details.body), details.answer?.author].filter((part) => part !== undefined && part !== "").join("\n");
    case "discussion":
      return [details.author, details.forum, ...(details.tags ?? []), questionText(details.body), details.linkHost].filter((part) => part !== undefined && part !== "").join("\n");
    case "book":
    case "movie":
    case "podcast":
    case "music":
      return mediaText(details);
    case "event":
    case "place":
    case "app":
    case "job":
      return entityText(details);
    case "post":
      return [
        details.author.name,
        details.author.handle,
        details.text,
        details.quoted?.author?.name,
        details.quoted?.author?.handle,
        details.quoted?.text,
      ]
        .filter((part) => part !== undefined)
        .join("\n");
    case "recipe":
      return [
        details.name,
        ...(details.authors ?? []),
        ...(details.ingredients ?? []),
        ...(details.steps ?? []),
        ...(details.sections ?? []).map((section) => section.name),
        ...(details.cuisine ?? []),
        ...(details.category ?? []),
        ...(details.keywords ?? []),
      ]
        .filter((part) => part !== undefined)
        .join("\n");
  }
}

export function totalMinutes(details: RecipeDetails): number | undefined {
  if (details.total !== undefined && "minutes" in details.total) return details.total.minutes;
  const parts = [details.prep, details.cook].flatMap((part) => (part !== undefined && "minutes" in part ? [part.minutes] : []));
  return parts.length > 0 ? parts.reduce((a, b) => a + b, 0) : undefined;
}

/**
 * The names a `by:` filter matches, as `authorKey` writes them. A paper's
 * author written "Ferro, Ana" also matches as "Ana Ferro", and a Mastodon
 * handle also matches without its instance.
 */
export function detailsAuthors(details: BookmarkDetails): string[] {
  const names =
    details.type === "post"
      ? [details.author.handle, ...(details.author.handle.includes("@") ? [details.author.handle.slice(0, details.author.handle.indexOf("@"))] : []), details.author.name]
      : details.type === "product"
        ? []
        : details.type === "video"
          ? [details.channel]
          : details.type === "repository" || details.type === "snippet"
            ? [details.owner]
            : details.type === "paper"
              ? (details.authors ?? []).flatMap((name) => [name, givenFirst(name)])
              : details.type === "question" || details.type === "discussion"
                ? [details.author]
                : details.type === "book" || details.type === "movie" || details.type === "podcast" || details.type === "music"
                  ? mediaAuthors(details)
                  : details.type === "event" || details.type === "place" || details.type === "app" || details.type === "job"
                    ? entityAuthors(details)
                    : (details.authors ?? []);
  return [...new Set(names.flatMap((name) => (name === undefined ? [] : [authorKey(name)]).filter((key) => key !== "")))];
}

export function authorKey(name: string): string {
  return name.trim().replace(/^@/, "").normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/\s+/g, " ");
}

export function postHandle(site: PostSite, handle: string): string {
  if (site === "reddit") return `u/${handle}`;
  return site === "hackernews" || site === "linkedin" ? handle : `@${handle}`;
}

export function postTitle(post: PostDetails): string {
  const handle = postHandle(post.site, post.author.handle);
  const line = (post.text ?? post.quoted?.text ?? "").replace(/\s+/g, " ").trim();
  if (line === "") return handle;
  if (line.length <= 120) return `${handle}: ${line}`;
  const head = line.slice(0, 120);
  const end = head.lastIndexOf(" ");
  return `${handle}: ${(end > 60 ? head.slice(0, end) : head).trimEnd()}…`;
}

export { cleanText, defined, number, postText, record, scaledRating, time, whole };
