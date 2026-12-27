// Reads a post's fields from the element that holds it, on any site.
//
// - Author: the `@handle` text nearest the time, else an `author` attribute,
//   else the profile link nearest the time.
// - Address: the link around the time, else one an attribute of the container
//   or of its near ancestors names, else the first link to an item.
// - Text: a title and the largest run of text that holds none of the other
//   fields, no controls, and no links about the post itself.
// - What the structure doesn't give comes from the shape of the container's
//   rendered lines (`shapeFields`).
import { onPostSite } from "@bkmrk/core/posts";
import { all, attr, attributeNames, before, children, closest, contains, contentOf, isElement, isText, matches, nameOf, one, parentOf, rootOf } from "./dom.ts";
import type { SiteHints } from "./hints.ts";
import { absolute, dateText, isCountLine, labelCount, parseCount, parseTime, postText, type ShownTime } from "./text.ts";
import { PostsTimeout, type PostBudget, type PostCandidate } from "./types.ts";

/** Parts of a page that never hold a post. `isComposer` judges forms, and `isExcluded` an `aside`. */
export const EXCLUDED =
  'nav, dialog, header[role="banner"], [role="navigation"], [role="banner"], [role="contentinfo"], [role="complementary"], [role="search"], [role="dialog"], [role="alertdialog"], [aria-hidden="true"], [hidden], [style*="display: none"], [style*="display:none"], template, noscript, script, style, textarea, [contenteditable]:not([contenteditable="false" i]), [role="textbox"]';
export const BUTTONS = 'button, [role="button"]';
export const IGNORED_ATTRIBUTES = new Set(["class", "style", "id", "src", "srcset", "d", "viewbox", "width", "height", "alt", "lang", "dir", "role", "tabindex", "rel", "target", "type", "sizes", "referrerpolicy"]);
const PROFILE = /^\/(?:@[^/]+|(?:u|user|users|profile|people|in|company|channel|c|accounts?|members?)\/[^/]+|[^/@]+)\/?$/i;
const NAMED_PROFILE = /^\/(?:@[^/]+|(?:u|user|users|profile|people|in|company|channel|c|accounts?|members?)\/[^/]+)\/?$/i;
const NOT_PROFILES = /^(?:home|explore|search|settings|notifications|messages|i|hashtag|tags?|login|logout|signup|register|about|help|feed|feeds|lists?|bookmarks|activity|compose|submit|new|top|best|hot|rising|popular|all|privacy|terms|contact|jobs|groups|events|mynetwork|messaging|news|newest|front|ask|show|comments|newcomments|threads|item|from|vote|reply|fave|hide|flag|edit|delete|share|report)$/i;
const HANDLE_TEXT = /^@([\p{L}\p{N}_.-]{1,100}(?:@[\p{L}\p{N}.-]{1,253})?)$/u;
const HANDLE = /^[\p{L}\p{N}_.-]+(?:@[\p{L}\p{N}.-]+)?$/u;
const AD_LABEL = /^(?:ad|ads|promoted|sponsored|promoted by .{1,80}|sponsored by .{1,80})$/i;
const PLACEHOLDER_ALT = /^(?:image|photo|picture|video thumbnail|embedded video|gif|media|attachment|no alt text|image has no alt text)$/i;
const PLACEHOLDER = /^\[?(?:flagged|deleted|removed|dead|blocked|hidden|unavailable)\]?\.?$|^(?:this )?post (?:is unavailable|has been deleted|was deleted|(?:was )?removed(?: by (?:the |its )?author)?|not found|cannot be displayed|is not available)\.?$|^(?:blocked post|deleted post|post unavailable|content unavailable|this post is unavailable|you're blocked|comment deleted by user|comment removed by moderator)\.?$/i;
const INVISIBLE = /[\p{Cf}]/gu;
const COUNT_KINDS: readonly (readonly [Count, RegExp])[] = [
  ["replies", /\b(?:repl(?:y|ies)|comments?|answers?)\b/i],
  ["reposts", /\b(?:reposts?|retweets?|boosts?|reblogs?|shares?)\b/i],
  ["likes", /\b(?:likes?|faves?|favou?rites?|reactions?|points?|upvotes?|votes?|hearts?|stars?)\b/i],
  ["views", /\b(?:views?|impressions?|plays?)\b/i],
];
const COUNT_ATTRIBUTES: readonly (readonly [Count, RegExp])[] = [
  ["replies", /^(?:comments?|replies|reply)$/],
  ["reposts", /^(?:reposts?|shares?|boosts?|reblogs?)$/],
  ["likes", /^(?:score|points|likes?|reactions?|upvotes?|favou?rites?)$/],
  ["views", /^(?:views?)$/],
];
const REPLY_LINE = /^(?:replying to|in reply to|reply to|replied to)\b/i;
const PARENT_WORD = /^(?:parent|in reply to|replying to|reply to)$/i;

type Count = "replies" | "reposts" | "likes" | "views";

/** A post whose address the detector couldn't find has no `permalink`. */
export type Detected = Omit<PostCandidate, "permalink"> & {
  permalink?: string;
  listed: boolean;
  container: Element;
};

export interface FieldOptions {
  /** Relative links resolve against it, and posts must be on its site. */
  address: string;
  hints?: SiteHints | undefined;
  budget: PostBudget;
  now?: number;
}

export interface ReadOptions extends FieldOptions {
  /** Elements that belong to other posts: replies and the quoted post. */
  skip?: readonly Element[];
  time?: { element: Element; shown: ShownTime };
  quote?: Element;
  listed?: boolean;
  /** Returns a placeholder for a post that is gone, marked `gone`, so replies to it can name its author. */
  keepGone?: boolean;
}

const NAV_WORD = /^(?:prev|previous|next|root|parent|context|\[.{1,20}\]|\(\d+ (?:child|children|replies|more)\))$/i;
const REPLIES_LINK = /^\d[\d.,]*[KkMm]?\s*(?:comments?|replies)$/i;
const ACTION_WORD = /^(?:reply|comment|share|crosspost|report|flag|save|unsave|hide|embed|permalink|parent|context|vote|upvote|downvote|like|unlike|favou?rite|retweet|repost|boost|quote|delete|edit|translate|follow|more|\[[–-]\])$/i;

function isAction(link: Element): boolean {
  const words = [tidy(contentOf(link)), attr(link, "aria-label"), attr(link, "title"), ...all(link, "[title], [aria-label]").map((inner) => attr(inner, "title") ?? attr(inner, "aria-label"))];
  return words.some((word) => word !== null && (ACTION_WORD.test(word.trim()) || NAV_WORD.test(word.trim()) || REPLIES_LINK.test(word.trim())));
}

/** Counts buttons, and links that act rather than lead somewhere, as some sites build a post's actions. */
export function actions(element: Element): number {
  let count = all(element, BUTTONS).length;
  for (const link of all(element, "a")) if (isAction(link)) count++;
  return count;
}

export const within = (element: Node, blocks: readonly Element[]): boolean => blocks.some((block) => contains(block, element));

const composers = new WeakMap<Element, boolean>();

/** Whether `form` takes typing. A form that only wraps text, as some sites wrap a post's, is part of the page. */
function isComposer(form: Element): boolean {
  let found = composers.get(form);
  if (found === undefined) {
    found = all(form, 'textarea, [contenteditable]:not([contenteditable="false" i]), [role="textbox"], select, input:not([type="hidden"]):not([type="submit"]):not([type="button"])').length > 0;
    composers.set(form, found);
  }
  return found;
}

export function isExcluded(element: Element): boolean {
  if (closest(element, EXCLUDED) !== null) return true;
  const aside = closest(element, "aside");
  if (aside !== null && (parentOf(aside) === null || closest(parentOf(aside) as Element, "article, section") === null)) return true;
  for (let form = closest(element, "form"); form !== null; form = parentOf(form) === null ? null : closest(parentOf(form) as Element, "form")) if (isComposer(form)) return true;
  return false;
}

const SCREEN_READER = '[class~="visually-hidden"], [class~="visuallyhidden"], [class~="sr-only"], [class~="screen-reader-text"], [class~="screen-reader-only"], [class~="a11y-hidden"], [class~="assistive-text"], [class~="u-hidden-visually"]';

export const screenReaderOnly = (element: Element): boolean => closest(element, SCREEN_READER) !== null;

/** Whether `element` is hidden from screen readers only because a twin beside it reads its words aloud, as "#" beside a hidden "hashtag": it is what the page shows. */
function shownTwin(element: Element): boolean {
  const parent = parentOf(element);
  return attr(element, "aria-hidden") === "true" && parent !== null && children(parent).some((node) => isElement(node) && node !== element && matches(node, SCREEN_READER)) && !isExcluded(parent);
}

export const unseen = (element: Element): boolean => screenReaderOnly(element) || (isExcluded(element) && !shownTwin(element));

/** The text of `element`, or `undefined` past 16 nodes or `max` characters; each text's length is checked before it is read. */
function smallText(element: Element, max: number): string | undefined {
  let text = "";
  let nodes = 0;
  const pending: Node[] = [element];
  while (pending.length > 0) {
    const node = pending.pop() as Node;
    if (++nodes > 16) return undefined;
    if (isText(node)) {
      if (text.length + 1 + node.length > max) return undefined;
      text += ` ${node.data}`;
    } else if (isElement(node)) {
      const inner = children(node);
      for (let i = inner.length - 1; i >= 0; i--) pending.push(inner[i] as Node);
    }
    if (text.length > max) return undefined;
  }
  return text;
}

export const SHORT_TEXT_READ = 16;

/**
 * An element's text, whitespace collapsed, when it is short and in at most
 * four parts, each text or an element holding only text. Checks the length
 * before reading.
 */
export function shortText(element: Element, max = 64): string | undefined {
  const nodes = children(element);
  if (nodes.length > 64) return undefined;
  const readable = SHORT_TEXT_READ * max;
  let read = 0;
  let text = "";
  let parts = 0;
  for (const node of nodes) {
    if (isText(node)) {
      read += node.length;
      if (read > readable) return undefined;
      if (node.data.trim() !== "") parts++;
      text += node.data;
    } else if (isElement(node)) {
      parts++;
      const inner = children(node);
      if (inner.some((child) => !isText(child))) return undefined;
      for (const child of inner) read += (child as Text).length;
      if (read > readable) return undefined;
      text += contentOf(node);
    }
    if (parts > 4) return undefined;
    text = text.replace(/\s+/g, " ");
    if (text.length > max) return undefined;
  }
  return text;
}

const TIME_ATTRIBUTE = /(?:^|[-_])(?:time|timestamp|utime|date|datetime|created|published|posted|ts)$/;

export function timeOf(element: Element, now: number): ShownTime | undefined {
  const name = nameOf(element);
  // A `datetime` names the time in a zone; a `title` beside it often shows it in the viewer's.
  const names = attributeNames(element);
  for (const attribute of [...names.filter((item) => item === "datetime"), ...names.filter((item) => item !== "datetime")]) {
    if (IGNORED_ATTRIBUTES.has(attribute) || attribute === "href") continue;
    const value = (attr(element, attribute) ?? "").trim();
    if (value.length > 64) continue;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) {
      const shown = dateText(value.split(" ")[0] as string, now) ?? (() => {
        const time = parseTime(value);
        return time === undefined ? undefined : { time, exact: true, relative: false };
      })();
      if (shown !== undefined) return shown;
    }
    if (TIME_ATTRIBUTE.test(attribute) && /^\d{10}(?:\d{3})?(?:\.\d+)?$/.test(value)) {
      const number = Number(value);
      const time = value.length >= 13 ? number : number * 1000;
      if (time > Date.UTC(2000, 0, 1) && time < Date.UTC(2200, 0, 1)) return { time: Math.round(time), exact: true, relative: false };
    }
    if (attribute === "title" || attribute === "aria-label" || attribute === "data-tooltip" || attribute === "datetime") {
      const shown = dateText(value, now);
      if (shown !== undefined && !shown.relative) return shown;
    }
  }
  const text = shortText(element);
  if (text === undefined) return undefined;
  // A time can come before a separator and a word or two, as "1d • Edited", and a `<time>` can hold words after its time.
  const clean = text.replace(INVISIBLE, "");
  const [first = "", ...rest] = clean.split(/[·•|]/);
  const lead = name === "time" ? children(element).find((node): node is Text => isText(node) && node.data.trim() !== "") : undefined;
  const shown =
    dateText(clean, now) ??
    (rest.length > 0 && rest.every((part) => part.trim().split(/\s+/).length <= 2) ? dateText(first, now) : undefined) ??
    (lead === undefined ? undefined : dateText(lead.data.replace(INVISIBLE, ""), now));
  if (shown === undefined) return undefined;
  if (name === "time") return shown;
  // A bare relative time or a date without a year is a time only where a page puts one: in a link, or ending in a separator.
  const yearless = !shown.relative && !/\d{4}/.test(text);
  if ((shown.relative || yearless) && closest(element, "a[href]") === null && !/[·•]\s*$/.test(text)) return undefined;
  return shown;
}

export const precision = (shown: ShownTime): number => (shown.exact ? 2 : shown.relative ? 0 : 1);

export interface Mark {
  element: Element;
  shown: ShownTime;
  depth: number;
}

/**
 * The times under `root` that aren't in excluded parts, in document order. Of
 * nested times, the innermost element stands for them with the chain's most
 * precise time. With `progress`, a time found counts as progress of the read
 * that `budget` bounds.
 */
export function readMarks(root: Element, now: number, budget: PostBudget, progress = false): Mark[] {
  const marks: Mark[] = [];
  try {
    for (const element of all(root, "*")) {
      budget.spend();
      const shown = timeOf(element, now);
      if (shown === undefined || isExcluded(element)) continue;
      marks.push({ element, shown, depth: 0 });
      if (progress) budget.progressed();
    }
  } catch (error) {
    if (!(error instanceof PostsTimeout)) throw error;
  }
  const byElement = new Map(marks.map((mark) => [mark.element, mark]));
  const inner = new Map<Element, number>();
  const outer = new Set<Element>();
  for (const mark of marks) {
    let depth = 0;
    for (let node = parentOf(mark.element); node !== null; node = parentOf(node)) {
      depth++;
      if (byElement.has(node)) {
        outer.add(node);
        inner.set(node, (inner.get(node) ?? 0) + 1);
      }
    }
    mark.depth = depth;
  }
  for (const mark of marks) {
    if (outer.has(mark.element)) continue;
    // A time nested in times of its own, as "2d" in an `abbr` in a `<time>`, takes the most precise of them while each holds only this chain.
    let passed = 1;
    for (let node = parentOf(mark.element); node !== null; node = parentOf(node)) {
      const holder = byElement.get(node);
      if (holder === undefined) continue;
      if (inner.get(node) !== passed) break;
      passed++;
      if (precision(holder.shown) > precision(mark.shown)) mark.shown = holder.shown;
    }
  }
  return marks.filter((mark) => !outer.has(mark.element));
}

const POST_SEGMENT = /^(?:posts?|status(?:es)?|p|items?|comments?|notes?|threads?|statuses)$/i;
const LISTING = /^(?:search|tags?|hashtags?|explore|topics?|categor(?:y|ies)|lists?)$/i;
const LISTING_KEY = /tag|topic|search|categor|page|^q$/i;

export function itemOf(value: string | null, { address, hints }: Pick<FieldOptions, "address" | "hints">): { permalink: string; id: string } | undefined {
  if (value === null || value === "" || value.length > 2_048 || !/^(?:https?:\/\/|\/|\?|[\w.-]+\?)/.test(value)) return undefined;
  const href = absolute(value, address);
  if (href === undefined || !onPostSite(href, address)) return undefined;
  const url = new URL(href);
  if (hints !== undefined) return hints.item(url);
  // A profile's address is never a post's, though a bare name's query can name one, as `/item?id=1176` does.
  if (NAMED_PROFILE.test(url.pathname) || (PROFILE.test(url.pathname) && !/\d{4,}/.test(url.search))) return undefined;
  const segments = url.pathname.split("/").filter((segment) => segment !== "");
  if (LISTING.test(segments[0] ?? "")) return undefined;
  for (let i = segments.length - 1; i >= 1; i--) {
    const segment = segments[i] as string;
    // An id: digits, letters with digits, or any short code after a segment that names a post, as `/post/DeMqtuYgkaL` does.
    const named = POST_SEGMENT.test(segments[i - 1] as string) && /^[\w-]{4,64}$/.test(segment);
    if (named || /^\d{4,20}$/.test(segment) || (/^[\w:.-]{6,64}$/.test(segment) && /\d/.test(segment) && /[a-z]/i.test(segment) && !/^\d+[a-z]{1,2}$/i.test(segment))) {
      return { permalink: `${url.origin}/${segments.slice(0, i + 1).join("/")}`, id: segment };
    }
  }
  if (segments.length <= 1) {
    const found = queryOf(url).find(([key, id]) => /^\d{4,20}$/.test(id) && !LISTING_KEY.test(key));
    if (found !== undefined) return { permalink: `${url.origin}${url.pathname}?${found[0]}=${found[1]}`, id: found[1] };
  }
  return undefined;
}

/** Uses `forEach`, since Firefox's content scripts can't iterate `URLSearchParams`. */
function queryOf(url: URL): [string, string][] {
  const pairs: [string, string][] = [];
  url.searchParams.forEach((value, key) => pairs.push([key, value]));
  return pairs;
}

/** The profile `value` or its path's leading segments name, as `/@alice/1176` names `/@alice`. */
function profileWithin(value: string | null, address: string): { href: string; handle: string } | undefined {
  const href = absolute(value, address);
  if (href === undefined) return undefined;
  const url = new URL(href);
  const segments = url.pathname.split("/").filter((segment) => segment !== "");
  for (let i = segments.length; i >= 1; i--) {
    const found = profileOf(`${url.origin}/${segments.slice(0, i).join("/")}`, address);
    if (found !== undefined) return found;
  }
  return undefined;
}

export function profileOf(value: string | null, address: string): { href: string; handle: string } | undefined {
  const href = absolute(value, address);
  if (href === undefined || !sameSite(href, address)) return undefined;
  const url = new URL(href);
  const fromQuery = url.searchParams.get("id");
  if (/^\/(?:user|users|profile)$/i.test(url.pathname) && fromQuery !== null) return { href: url.origin + url.pathname + `?id=${fromQuery}`, handle: fromQuery };
  // A query beside a path that names a profile's kind, as `/in/ada?miniProfileUrn=…`, only tracks; beside a bare name it can make another page.
  if (!PROFILE.test(url.pathname) || (url.search.length > 0 && !NAMED_PROFILE.test(url.pathname))) return undefined;
  const handle = decodeURIComponent(url.pathname.replace(/\/$/, "").split("/").pop() ?? "").replace(/^@/, "");
  return /^[\p{L}\p{N}_.@-]{1,100}$/u.test(handle) && !NOT_PROFILES.test(handle) && !/\.(?:html?|php|aspx?|jsp|xml|json|txt)$/i.test(handle) ? { href: url.origin.replace(/:\/\/[^.]+\.(?=[^.]+\.[^.]+$)/, "://") + url.pathname.replace(/\/$/, ""), handle } : undefined;
}

/** Counts any subdomain of the page's site. */
function sameSite(href: string, address: string): boolean {
  if (onPostSite(href, address)) return true;
  const host = new URL(href).hostname;
  const page = new URL(address).hostname.replace(/^www\./, "");
  return host.endsWith(`.${page}`);
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const tidy = (text: string) => text.replace(INVISIBLE, "").replace(/[\s\u00a0]+/g, " ").trim();
export const isEmoji = (image: Element): boolean => {
  const alt = attr(image, "alt") ?? "";
  return /emoji/i.test(attr(image, "src") ?? "") || /emoji/i.test(attr(image, "class") ?? "") || /^:[\w+-]+:$/.test(alt) || (alt !== "" && alt.length <= 16 && /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️)+$/u.test(alt));
};

function sharedDepth(a: Element, b: Element): number {
  let depth = 0;
  for (let node: Element | null = a; node !== null; node = parentOf(node)) {
    if (contains(node, b)) {
      for (let up = parentOf(node); up !== null; up = parentOf(up)) depth++;
      return depth;
    }
  }
  return 0;
}

/** Whether `element` sits inside a sentence, as a mention does. An author's handle stands apart or in a short byline. */
function inline(element: Element): boolean {
  const parent = parentOf(element);
  if (parent === null) return false;
  const words = children(parent).flatMap((node) => (isText(node) ? node.data.match(/[\p{L}\p{N}]+/gu) ?? [] : []));
  return words.length >= 4;
}

/** The comments a post's block holds without times of their own: two or more sibling blocks of one kind that each name another author apart from any sentence. */
export function commentsOf(container: Element, skip: readonly Element[], by: Author, time: Element | undefined, options: FieldOptions): Element[] {
  const own = by.handle.toLowerCase().split("@")[0];
  const holdsPost = (element: Element) => (by.anchor !== undefined && contains(element, by.anchor)) || (time !== undefined && contains(element, time)) || by.parts.some((part) => contains(element, part));
  const found = new Set<Element>();
  for (const link of all(container, "a[href]")) {
    if (within(link, skip) || holdsPost(link) || inline(link)) continue;
    const profile = profileOf(attr(link, "href"), options.address);
    if (profile === undefined || profile.handle.toLowerCase().split("@")[0] === own) continue;
    options.budget.spend();
    let block = link;
    for (let parent = parentOf(block); parent !== null && parent !== container && !holdsPost(parent); parent = parentOf(parent)) block = parent;
    if (block !== link && parentOf(block) !== null) found.add(block);
  }
  const kind = (element: Element) => `${nameOf(element)}.${(attr(element, "class") ?? "").trim().split(/\s+/)[0] ?? ""}`;
  return [...found].filter((block) => [...found].some((other) => other !== block && parentOf(other) === parentOf(block) && kind(other) === kind(block)));
}

export interface Author {
  handle: string;
  name?: string;
  parts: Element[];
  anchor?: Element;
}

const sameAsHandle = (name: string, handle: string) => name.replace(/^(?:@|\p{L}\/)/u, "") === handle;

/** The name a link to the author shows. One that only repeats the handle counts only when the page shows the handle apart from it. */
function nameText(link: Element, handle: string, handleShown: Element | undefined, budget: PostBudget): string | undefined {
  const hidden = (element: Element) => (attr(element, "aria-hidden") === "true" && !shownTwin(element)) || matches(element, SCREEN_READER);
  const read = (element: Element) => tidy(postText(element, budget, { image: isEmoji, blocks: new Set(), skip: hidden }));
  // A link that holds a whole byline names the author in its first part.
  let source = link;
  while (read(source).length > 30) {
    const first = children(source).find((node): node is Element => isElement(node) && !hidden(node) && read(node) !== "");
    if (first === undefined) break;
    source = first;
  }
  // The link's own label, such as "(open profile)", isn't part of the name.
  let text = tidy((source === link ? postText(link, budget, { image: isEmoji, blocks: new Set(), skip: (inner) => matches(inner, SCREEN_READER) }) : read(source)).replace(new RegExp(`@${escape(handle)}(?![\\p{L}\\p{N}_.-])`, "iu"), " "));
  for (const label of [attr(link, "title"), attr(link, "aria-label")]) {
    if (label !== null && label.trim() !== "" && tidy(label) !== text) text = tidy(text.replace(new RegExp(`\\(?${escape(label.trim())}\\)?`, "iu"), " "));
  }
  // A separator starts what the page says of the author, as in "Ada Lovelace • 2nd".
  text = (text.split(/\s[·•]\s/u)[0] as string).replace(/^[\s,;·|•]+|[\s,;·|•]+$/gu, "");
  if (text === "" || text.length > 200 || dateText(text, Date.now()) !== undefined) return undefined;
  if (sameAsHandle(text, handle) && (handleShown === undefined || contains(link, handleShown))) return undefined;
  return text;
}

export function author(container: Element, skip: readonly Element[], time: Element | undefined, options: FieldOptions): Author | undefined {
  const elements = all(container, "*").filter((element) => !within(element, skip) && !isExcluded(element));
  options.budget.spend(elements.length);
  const near = (element: Element) => (time === undefined ? 0 : sharedDepth(element, time));
  let best: { element: Element; handle: string; depth: number } | undefined;
  for (const element of elements) {
    const text = shortText(element, 360)?.replace(INVISIBLE, "").replace(/[\s\u00a0]+/g, "");
    const match = text === undefined ? null : HANDLE_TEXT.exec(text);
    if (match === null || inline(closest(element, "a[href]") ?? element)) continue;
    const depth = near(element);
    if (best === undefined || depth > best.depth) best = { element, handle: match[1] as string, depth };
  }
  const links = elements.filter((element) => nameOf(element) === "a" && !inline(element)).flatMap((link) => {
    const profile = profileOf(attr(link, "href"), options.address);
    return profile === undefined ? [] : [{ link, ...profile, depth: near(link) }];
  });
  const nearest = links.reduce<(typeof links)[number] | undefined>((found, link) => (found === undefined || link.depth > found.depth ? link : found), undefined);
  let handle = best?.handle;
  if (handle === undefined) handle = attr(container, "author") ?? attr(container, "data-author") ?? undefined;
  if (handle !== undefined && !HANDLE.test(handle.replace(/^@/, ""))) handle = undefined;
  const matching = (link: (typeof links)[number]) => {
    const own = (handle as string).toLowerCase();
    const shown = link.handle.toLowerCase();
    return shown === own || shown === own.split("@")[0] || shown.split("@")[0] === own;
  };
  let own = handle === undefined ? nearest : links.filter(matching).reduce<(typeof links)[number] | undefined>((found, link) => (found === undefined || link.depth > found.depth ? link : found), undefined);
  if (own === undefined && best !== undefined) {
    const link = closest(best.element, "a[href]");
    own = links.find((item) => item.link === link);
  }
  if (handle === undefined && own !== undefined) handle = own.handle;
  if (handle === undefined) return undefined;
  handle = handle.replace(/^@/, "");
  const ownLinks = own === undefined ? [] : links.filter((link) => link.href === own.href).map((link) => link.link);
  const name = ownLinks.map((link) => nameText(link, handle as string, best?.element, options.budget)).find((text) => text !== undefined);
  const anchor = best?.element ?? own?.link;
  return { handle, ...(name !== undefined && { name }), parts: [...ownLinks, ...(best === undefined ? [] : [best.element])], ...(anchor !== undefined && { anchor }) };
}

export function permalinkOf(container: Element, time: Element | undefined, skip: readonly Element[], options: FieldOptions, replies: readonly Element[] = []): { permalink: string; id: string } | undefined {
  const link = time === undefined ? null : closest(time, "a[href]");
  const own = link === null || !contains(container, link) ? undefined : itemOf(attr(link, "href"), options);
  if (own !== undefined) return own;
  for (const item of all(container, "a[href]")) {
    if (within(item, skip) || !/^permalink$/i.test(tidy(contentOf(item)))) continue;
    const found = itemOf(attr(item, "href"), options);
    if (found !== undefined) return found;
  }
  const origin = new URL(options.address).origin;
  const named = (value: string | null) => (value === null ? undefined : options.hints?.named?.(value, origin));
  let weak: { permalink: string; id: string } | undefined;
  for (let element: Element | null = container, i = 0; element !== null && i < 4; element = parentOf(element), i++) {
    // An attribute named for the permalink wins over one that names a post shared, as a crosspost's `data-url` does.
    const names = attributeNames(element);
    for (const attribute of [...names.filter((name) => /permalink/i.test(name)), ...names.filter((name) => !/permalink/i.test(name))]) {
      if (IGNORED_ATTRIBUTES.has(attribute) && attribute !== "id") continue;
      const value = attr(element, attribute);
      const found = (attribute === "id" ? undefined : itemOf(value, options)) ?? named(value);
      if (found !== undefined && !("weak" in found)) return found;
      weak ??= found === undefined ? undefined : { permalink: found.permalink, id: found.id };
    }
  }
  for (const element of all(container, "*")) {
    if (within(element, skip)) continue;
    // A link that acts on the post, as "reply" and "parent" do, names another address.
    const acting = nameOf(element) === "a" && isAction(element);
    for (const attribute of attributeNames(element)) {
      if (IGNORED_ATTRIBUTES.has(attribute) && attribute !== "id") continue;
      const value = attr(element, attribute);
      const found = (attribute === "href" && !acting ? itemOf(value, options) : undefined) ?? named(value);
      if (found !== undefined && !("weak" in found)) return found;
      weak ??= found === undefined ? undefined : { permalink: found.permalink, id: found.id };
    }
  }
  // A reply can name the post it answers where the post names itself only weakly, as a LinkedIn comment's urn does.
  for (const element of replies.flatMap((reply) => [reply, ...all(reply, "*")])) {
    for (const attribute of attributeNames(element)) {
      const found = IGNORED_ATTRIBUTES.has(attribute) && attribute !== "id" ? undefined : named(attr(element, attribute));
      if (found !== undefined && !("weak" in found)) return found;
    }
  }
  return weak;
}

/** Whether `link` acts on the post rather than showing its text: it leads to the post itself, names its id, or names an action. */
function isControl(link: Element, item: { permalink: string; id: string } | undefined, options: FieldOptions): boolean {
  const href = attr(link, "href") ?? "";
  if (href === "" || href.startsWith("#") || /^javascript:/i.test(href)) return isAction(link);
  if (item === undefined) return false;
  const resolved = absolute(href, options.address);
  if (resolved === undefined || !onPostSite(resolved, options.address)) return false;
  if (itemOf(href, options)?.permalink === item.permalink) return true;
  const url = new URL(resolved);
  return url.pathname.split("/").includes(item.id) || queryOf(url).some(([, value]) => value === item.id);
}

/** An outbound link's full address where the page gives one; `undefined` when the link reads as shown. */
function linkText(link: Element, options: FieldOptions): string | undefined {
  const href = absolute(attr(link, "href"), options.address);
  if (href === undefined || sameSite(href, options.address)) {
    if (href === undefined) return undefined;
    // A site's own redirect to another site reads as its target.
    const target = new URL(href).searchParams.get("u");
    return target !== null && /^https?:\/\/\S+$/.test(target) && !sameSite(target, options.address) ? target : undefined;
  }
  const title = attr(link, "title");
  if (title !== null && /^https?:\/\/\S+$/.test(title)) return title;
  const target = new URL(href).searchParams.get("u");
  if (target !== null && /^https?:\/\/\S+$/.test(target)) return target;
  const shown = contentOf(link).replace(/[\s\u00a0]+/g, "");
  // Shown whole, so it reads without what the site adds to the address, as LinkedIn's `?trk=`.
  if (/^https?:\/\/\S+$/.test(shown) && !/(?:…|\.\.\.)$/.test(shown) && bare(href).startsWith(bare(shown))) return undefined;
  const cut = shown.replace(/(?:…|\.\.\.)$/, "");
  // Shown shortened, so it reads as the address it goes to.
  if (cut.length >= 4 && cut.includes(".") && !/\s/.test(cut) && bare(href).startsWith(bare(cut))) return /^https?:\/\//i.test(attr(link, "href") ?? "") ? (attr(link, "href") as string) : href;
  if (/^https?:\/\/\S+$/.test(cut) && cut !== shown) return cut;
  return undefined;
}

function ancestorsIn(element: Element, container: Element): Element[] {
  const found: Element[] = [];
  for (let node = parentOf(element); node !== null && node !== container; node = parentOf(node)) found.push(node);
  return found;
}

const cards = new WeakMap<Element, boolean>();

function isCard(element: Element, options: FieldOptions): boolean {
  if (nameOf(element) !== "a") return false;
  let found = cards.get(element);
  if (found === undefined) {
    const href = absolute(attr(element, "href"), options.address);
    found =
      href !== undefined &&
      (!sameSite(href, options.address) || linkText(element, options) !== undefined) &&
      (all(element, "div, p, h1, h2, h3, h4, h5, h6").filter((inner) => children(inner).some((node) => isText(node) && node.data.trim() !== "")).length > 1 ||
        (all(element, "img, video").length > 0 && /[\p{L}\p{N}]/u.test(contentOf(element))));
    cards.set(element, found);
  }
  return found;
}

const inCard = (element: Element, options: FieldOptions) => {
  for (let node: Element | null = element; node !== null; node = parentOf(node)) if (isCard(node, options)) return true;
  return false;
};

const TEXT_CONTROL = /^(?:translate|see translation|show (?:more|less|original|translation)|see (?:more|less|original)|read more|more)$/i;

const INLINE = new Set(["span", "small", "font", "b", "i", "em", "strong"]);

interface Body {
  root: Element;
  text: string;
  /** The text is a line about the post, which a title stands in for. */
  aside?: true;
}

const bare = (value: string) => value.replace(/^https?:\/\/(?:www\.)?/, "").replace(/\/$/, "");

/** Whether `root`'s text is all one link's that doesn't read as an address, as a card's title or a menu's entry is. */
function linkOnly(root: Element, text: string, options: FieldOptions): boolean {
  // A link in brackets, as "(self.programming)", is a tag.
  const unbracketed = (value: string) => tidy(value).replace(/^[([]\s*|\s*[)\]]$/g, "");
  const link = nameOf(root) === "a" ? root : closest(root, "a[href]") ?? all(root, "a[href]").find((item) => unbracketed(contentOf(item)) === unbracketed(contentOf(root)));
  if (link === undefined || link === null) return false;
  return !/^https?:\/\//.test(linkText(link, options) ?? "") && unbracketed(text) === unbracketed(contentOf(link));
}

const GALLERY_LINE = /^\d+\s*\/\s*\d+$/;

/** Whether `root` is a few words that end in a link to a place on the site other than a post, as "Crossposted from r/programming". */
function attribution(root: Element, text: string, options: FieldOptions): boolean {
  if (text.length > 60 || text.includes("\n")) return false;
  const links = all(root, "a[href]");
  const last = links[links.length - 1];
  const href = last === undefined ? undefined : absolute(attr(last, "href"), options.address);
  if (last === undefined || href === undefined || !sameSite(href, options.address) || itemOf(attr(last, "href"), options) !== undefined || !tidy(text).endsWith(tidy(contentOf(last)))) return false;
  return tidy(text).slice(0, -tidy(contentOf(last)).length).trim().split(/\s+/).filter((word) => word !== "").length <= 3;
}

const shortens = (text: string, addresses: readonly string[]) => {
  const shown = text.replace(/^[([]\s*|\s*[)\]]$/g, "");
  return shown.length >= 4 && !/\s/.test(shown) && addresses.some((address) => bare(address).startsWith(bare(shown)));
};

function body(container: Element, parts: readonly Element[], skip: readonly Element[], item: { permalink: string; id: string } | undefined, options: FieldOptions, addresses: readonly string[] = [], replies: readonly Element[] = []): Body | undefined {
  const blocked = new Map<Element, boolean>();
  const blocks = (element: Element): boolean => {
    let found = blocked.get(element);
    if (found === undefined) {
      found =
        parts.some((part) => contains(element, part)) ||
        skip.some((part) => contains(element, part)) ||
        all(element, BUTTONS).some((button) => !TEXT_CONTROL.test(tidy(contentOf(button)))) ||
        all(element, '[role="group"], time').length > 0;
      blocked.set(element, found);
    }
    return found;
  };
  // A content warning that a "Show more" button describes isn't the post's words.
  const warnings = all(container, `${BUTTONS}[aria-describedby]`).flatMap((button) => (attr(button, "aria-describedby") ?? "").split(/\s+/)).filter((id) => id !== "");
  const warning = (element: Element) => {
    const id = attr(element, "id");
    return id !== null && warnings.includes(id);
  };
  const firstPart = parts.reduce<Element | undefined>((first, part) => (first === undefined || before(part, first) ? part : first), undefined);
  const firstReply = replies.reduce<Element | undefined>((first, reply) => (first === undefined || before(reply, first) ? reply : first), undefined);
  const roots = new Set<Element>();
  for (const element of all(container, "*")) {
    if (within(element, skip) || within(element, parts) || closest(element, `${BUTTONS}, svg`) !== null || unseen(element) || inCard(element, options)) continue;
    if (warnings.length > 0 && [element, ...ancestorsIn(element, container)].some(warning)) continue;
    if (firstReply !== undefined && before(firstReply, element)) break;
    if (firstPart !== undefined && before(element, firstPart) && !contains(element, firstPart)) continue;
    if (!children(element).some((node) => isText(node) && node.data.trim() !== "")) continue;
    if (blocks(element) || closest(element, "a[href]") !== null && isControl(closest(element, "a[href]") as Element, item, options)) continue;
    let root = element;
    // The post's words end at the element that names their language.
    for (let parent = parentOf(root); parent !== null && parent !== container && contains(container, parent) && !blocks(parent) && attr(root, "lang") === null; parent = parentOf(parent)) root = parent;
    // Inline words beside the author or the time, as "| parent | on: <title>", are the post's byline.
    const line = parentOf(root);
    if (INLINE.has(nameOf(root)) && line !== null && INLINE.has(nameOf(line)) && parts.some((part) => contains(line, part))) continue;
    roots.add(root);
  }
  let best: Body | undefined;
  // A line about the post, such as "Crossposted from r/programming", is its words only when it has no others.
  let aside: Body | undefined;
  const now = options.now ?? Date.now();
  // Where some text names its language, that text is the post's.
  const named = [...roots].some((root) => attr(root, "lang") !== null);
  for (const root of roots) {
    const lines = postText(root, options.budget, {
      link: (link) => (isControl(link, item, options) ? "" : linkText(link, options)),
      image: isEmoji,
      skip: (element) => within(element, skip) || unseen(element) || isCard(element, options) || warning(element) || matches(element, BUTTONS),
    }).split("\n");
    // A placeholder line beside the post's words stands for a quoted post that is gone.
    const extra = (line: string) => line === "" || isCountLine(line) || GALLERY_LINE.test(line) || dateText(line, now) !== undefined || (PLACEHOLDER.test(line) && lines.some((other) => other.trim() !== "" && !PLACEHOLDER.test(other.trim())));
    while (lines.length > 0 && extra((lines[0] as string).trim())) lines.shift();
    while (lines.length > 0 && extra((lines[lines.length - 1] as string).trim())) lines.pop();
    const text = lines.join("\n").trim();
    if (!/[\p{L}\p{N}]/u.test(text) || shortens(text, addresses) || linkOnly(root, text, options)) continue;
    if (attribution(root, text, options)) {
      aside ??= { root, text, aside: true };
      continue;
    }
    if (named && attr(root, "lang") === null) continue;
    if (best === undefined || text.length > best.text.length) best = { root, text };
  }
  return best ?? aside;
}

/** Matches "Show more" and "…more". A content warning's "Show more" describes the warning instead. */
const EXPANDS = /^(?:(?:…|\.\.\.)\s*|(?:show|see|read) )more\b(?!\s+\w)/i;

function cutOff(root: Element, container: Element, skip: readonly Element[]): boolean {
  let around = root;
  for (let steps = 0; steps < 2 && parentOf(around) !== null && parentOf(around) !== container && contains(container, parentOf(around) as Element); steps++) around = parentOf(around) as Element;
  return all(around, BUTTONS).some((button) => {
    if (within(button, skip) || attr(button, "aria-describedby") !== null || before(button, root)) return false;
    return EXPANDS.test(tidy(contentOf(button))) || EXPANDS.test(tidy(attr(button, "aria-label") ?? ""));
  });
}

function titleOf(container: Element, skip: readonly Element[], parts: readonly Element[], time: Element | undefined, item: { permalink: string; id: string } | undefined, options: FieldOptions): { element: Element; text: string; address?: string } | undefined {
  // A heading beside paragraphs is a section of the post's words.
  const section = (element: Element) => children(parentOf(element) ?? element).some((node) => isElement(node) && matches(node, "p, pre, ul, ol, blockquote"));
  // A few words before the author that link nowhere, as "Feed post", label the card.
  const label = (element: Element) => parts.some((part) => before(element, part)) && all(element, "a[href]").length === 0 && tidy(contentOf(element)).split(" ").length <= 4;
  const heading = all(container, 'h1, h2, h3, h4, [role="heading"], [slot="title"]').find((element) => !within(element, skip) && !within(element, parts) && !isExcluded(element) && !section(element) && !label(element));
  if (heading !== undefined) {
    const text = postText(heading, options.budget);
    if (text !== "") return { element: heading, text };
  }
  if (time === undefined) return undefined;
  for (const link of all(container, "a[href]")) {
    if (!before(link, time) || contains(link, time)) break;
    if (within(link, skip) || within(link, parts) || isExcluded(link) || all(link, "img, video").length > 0) continue;
    const text = tidy(contentOf(link));
    if (text.split(" ").length < 2 || text.length < 8) continue;
    const href = absolute(attr(link, "href"), options.address);
    if (href === undefined) continue;
    const toPost = item !== undefined && itemOf(attr(link, "href"), options)?.permalink === item.permalink;
    // A title that links to another post, as a crosspost's does, is the post's title too.
    if (toPost || (item !== undefined && itemOf(attr(link, "href"), options) !== undefined && !REPLY_LINE.test(text))) return { element: link, text };
    if (!sameSite(href, options.address)) return { element: link, text: `${text}\n${href}`, address: href };
  }
  return undefined;
}

/** The words of `element`'s `aria-labelledby` labels. A label the page hasn't drawn gives the words of its id, as "tt-1176-reply" names a reply button. */
function labelledBy(element: Element): string {
  const root = rootOf(element.ownerDocument);
  return (attr(element, "aria-labelledby") ?? "")
    .split(/\s+/)
    .filter((id) => id !== "")
    .map((id) => {
      const label = root === null ? null : one(root, `[id="${id.replace(/["\\]/g, "\\$&")}"]`);
      return label === null ? id.replace(/[-_]+/g, " ") : contentOf(label);
    })
    .join(" ");
}

export function counts(container: Element, skip: readonly Element[], holders: readonly Element[] = []): PostCandidate["counts"] {
  const entries: { kind: Count; value: number; element: Element }[] = [];
  const add = (kind: Count, value: number, element: Element) => {
    if (!entries.some((entry) => entry.kind === kind && entry.element === element)) entries.push({ kind, value, element });
  };
  const labelled = (text: string | null, element: Element) => {
    if (text === null) return;
    for (const [kind, word] of COUNT_KINDS) {
      const value = labelCount(text, word);
      if (value !== undefined) add(kind, value, element);
    }
  };
  for (const element of all(container, '[aria-label], [title], button, [role="button"], a[href], li, span, p, div')) {
    if (within(element, skip) || isExcluded(element)) continue;
    const label = attr(element, "aria-label") ?? attr(element, "title");
    labelled(label, element);
    const text = shortText(element, 40)?.replace(/[\s\u00a0]+/g, " ").trim();
    if (text !== undefined && /^\d/.test(text)) labelled(text, element);
    // A labeled item that shows only a number, such as a "Replies" item that shows "2".
    const kinds = label === null || /\d/.test(label) ? [] : COUNT_KINDS.filter(([, word]) => word.test(label));
    const item = kinds.length === 0 ? undefined : smallText(element, 40);
    const rest = item?.replace(/\p{L}{2,}/gu, " ").replace(/[\s\u00a0]+/g, "");
    const number = rest !== undefined && /^\d[\d.,]*[KkMm]?$/.test(rest) ? parseCount(rest) : undefined;
    if (number !== undefined) for (const [kind] of kinds) add(kind, number, element);
    if (!matches(element, `${BUTTONS}, a[href], li`)) continue;
    // An icon's title, as "Like" in an `svg`, names the control and isn't what it shows.
    const shown = tidy(all(element, "svg").reduce((text, icon) => text.replace(contentOf(icon), " "), contentOf(element)));
    if (shown.length <= 40 && /^\d/.test(shown)) labelled(shown, element);
    if (nameOf(element) === "li") continue;
    // A bare number in a control, such as "12" in a button labeled "Repost".
    const value = /^\d[\d.,\s\u00a0]*[KkMm]?$/.test(shown) ? parseCount(shown) : undefined;
    if (value === undefined) continue;
    const words = [label, labelledBy(element), ...all(element, "[aria-label], [title], title").map((inner) => attr(inner, "aria-label") ?? attr(inner, "title") ?? contentOf(inner))].join(" ");
    for (const [kind, word] of COUNT_KINDS) if (word.test(words)) add(kind, value, element);
  }
  // Inside the post, only `data-num-` attributes name counts; other attributes count only on the post's own elements.
  const numbered = all(container, "*").filter((element) => !within(element, skip) && attributeNames(element).some((name) => name.startsWith("data-num-")));
  for (const holder of [container, ...holders, ...numbered]) {
    for (const attribute of attributeNames(holder)) {
      if (holder !== container && !holders.includes(holder) && !attribute.startsWith("data-num-")) continue;
      const bare = attribute.replace(/^data-/, "").replace(/^num-/, "").replace(/[-_]count$/, "");
      const value = Number(attr(holder, attribute) ?? Number.NaN);
      if (!Number.isInteger(value) || value < 0) continue;
      for (const [kind, pattern] of COUNT_ATTRIBUTES) if (pattern.test(bare)) add(kind, value, holder);
    }
  }
  const result: NonNullable<PostCandidate["counts"]> = {};
  for (const kind of ["replies", "reposts", "likes", "views"] as const) {
    const found = entries.filter((entry) => entry.kind === kind);
    const first = found[0];
    if (first === undefined) continue;
    // Three counts of a kind side by side, one apart, are a vote's states: the middle one is the count.
    const states = found.filter((entry) => parentOf(entry.element) === parentOf(first.element)).map((entry) => entry.value);
    const consecutive = states.length === 3 && states[1] === (states[0] as number) + 1 && states[2] === (states[0] as number) + 2;
    result[kind] = consecutive ? (states[1] as number) : first.value;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

const VIDEO = "video, [poster]";

export function media(container: Element, skip: readonly Element[], authorParts: readonly Element[], words: readonly string[], options: FieldOptions): PostCandidate["media"] {
  const kept = all(container, "img").filter((image) => {
    if (within(image, skip) || within(image, authorParts) || isEmoji(image) || isExcluded(image) || inCard(image, options)) return false;
    const alt = (attr(image, "alt") ?? "").trim();
    if (alt.startsWith("@") || /avatar|profile (?:picture|photo|image)/i.test(alt)) return false;
    const link = closest(image, "a[href]");
    if (link !== null && profileOf(attr(link, "href"), options.address) !== undefined) return false;
    // An image beside a video or inside a player is the video's poster; one beside a text field is the viewer's own picture.
    const box = parentOf(image);
    if (box !== null && (closest(box, VIDEO) !== null || all(box, `${VIDEO}, textarea, [contenteditable]:not([contenteditable="false" i]), [role="textbox"]`).length > 0)) return false;
    const sizes = [attr(image, "width"), attr(image, "height")].filter((value) => value !== null).map((value) => Number.parseFloat(value as string));
    if (sizes.some((size) => Number.isFinite(size) && size <= 64)) return false;
    return !/video thumbnail/i.test(alt);
  });
  // One picture at two sizes, as with a blurred backdrop, is one image: the one with a description, else the first.
  const pictureOf = (image: Element) => {
    const source = attr(image, "src");
    if (source === null || source.trim() === "" || /^data:/i.test(source.trim())) return undefined;
    try {
      const url = new URL(source, options.address);
      return `${url.origin}${url.pathname}`;
    } catch {
      return undefined;
    }
  };
  const described = (image: Element) => (attr(image, "alt") ?? "").trim() !== "";
  const pictures = kept.map(pictureOf);
  const images = kept.filter((image, i) => {
    const picture = pictures[i];
    if (picture === undefined) return true;
    const same = kept.filter((_, j) => pictures[j] === picture);
    const chosen = same.find(described) ?? same[0];
    return chosen === image;
  });
  // A canvas alone in its box stands for an image the page blurs until the viewer asks for it.
  const blurred = all(container, "canvas").filter((canvas) => {
    const box = parentOf(canvas);
    return box !== null && !within(canvas, skip) && !isExcluded(canvas) && !inCard(canvas, options) && all(box, "img, video").length === 0;
  });
  images.push(...blurred);
  // A gallery shows how many more images it holds as "+3" over its last one.
  const more = Math.max(0, ...images.flatMap((image) => {
    const box = parentOf(image);
    return box === null ? [] : children(box).flatMap((node) => {
      const count = isElement(node) ? /^\+\s?(\d{1,3})$/.exec(tidy(contentOf(node)))?.[1] : undefined;
      return count === undefined ? [] : [Number(count)];
    });
  }));
  // A player and the video element inside it are one video.
  const videos = all(container, VIDEO).filter((video) => !within(video, skip) && !isExcluded(video) && closest(parentOf(video) ?? container, VIDEO) === null).length;
  if (images.length === 0 && videos === 0) return undefined;
  const alts = images.map((image) => tidy(attr(image, "alt") ?? ""));
  const shared = (text: string) => alts.filter((other) => other === text).length > 1;
  const alt = alts.filter((text) => text !== "" && !PLACEHOLDER_ALT.test(text) && !shared(text) && !words.some((word) => word.length >= 8 && text.includes(word)));
  return { ...(images.length > 0 && { images: images.length + more }), ...(videos > 0 && { videos }), ...(alt.length > 0 && { alt }) };
}

export function isAd(container: Element, skip: readonly Element[]): boolean {
  if (/(?:^|-)ad(?:-|$)/.test(nameOf(container)) || attr(container, "promoted") !== null || attr(container, "data-promoted") === "true") return true;
  return all(container, "*").some((element) => {
    if (within(element, skip)) return false;
    const label = attr(element, "aria-label");
    if (label !== null && AD_LABEL.test(label.trim())) return true;
    const text = shortText(element, 100)?.replace(/[\s\u00a0·•]+/g, " ").trim();
    return text !== undefined && AD_LABEL.test(text);
  });
}

function replyLine(container: Element, skip: readonly Element[], options: FieldOptions): string | undefined {
  const lines = all(container, "*").filter((element) => {
    if (within(element, skip)) return false;
    const text = tidy(contentOf(element));
    return text.length <= 200 && REPLY_LINE.test(text);
  });
  // The line is the innermost element that reads as one, not a block that starts with it.
  for (const element of lines.filter((line) => !lines.some((other) => other !== line && contains(line, other)))) {
    const text = tidy(contentOf(element));
    const handle = /@([\p{L}\p{N}_.-]{1,100}(?:@[\p{L}\p{N}.-]{1,253})?)/u.exec(text)?.[1];
    if (handle !== undefined) return handle;
    // A link to the author's profile, or to their post, whose address starts with the profile's.
    const link = [element, ...all(element, "a[href]")].filter((item) => matches(item, "a[href]")).map((item) => profileWithin(attr(item, "href"), options.address)).find((item) => item !== undefined);
    return link?.handle;
  }
  return undefined;
}

export function parentReference(container: Element, skip: readonly Element[], options: FieldOptions, owner?: Element): { anchor?: string; id?: string; permalink?: string } | undefined {
  for (const link of all(container, "a[href]")) {
    if (within(link, skip)) continue;
    const label = tidy(attr(link, "aria-label") ?? attr(link, "title") ?? contentOf(link));
    if (!PARENT_WORD.test(label)) continue;
    const href = attr(link, "href") as string;
    if (href.startsWith("#")) return { anchor: href.slice(1) };
    const parent = itemOf(href, options);
    if (parent !== undefined) return { permalink: parent.permalink };
  }
  for (const holder of owner === undefined ? [container] : [container, owner]) {
    for (const attribute of attributeNames(holder)) {
      if (!/parent/.test(attribute) || /positions?$/.test(attribute)) continue;
      const value = attr(holder, attribute);
      if (value !== null && value.length > 0 && value.length <= 128) return { id: value };
    }
  }
  return undefined;
}

const localHandle = (handle: string, options: FieldOptions) => (options.hints?.localHandles === true && !handle.includes("@") ? `${handle}@${new URL(options.address).hostname}` : handle);

function quoted(quote: Element, options: FieldOptions): PostCandidate["quoted"] {
  const marks = readMarks(quote, options.now ?? Date.now(), options.budget);
  const time = marks[0]?.element;
  const by = author(quote, [], time, options);
  const link = marks.map((mark) => closest(mark.element, "a[href]")).find((item) => item !== null);
  const origin = new URL(options.address).origin;
  const values = () => [quote, ...all(quote, "*")].flatMap((element) => attributeNames(element).map((name) => attr(element, name)));
  const address =
    (link === undefined || link === null ? undefined : itemOf(attr(link, "href"), options)) ??
    values().map((value) => itemOf(value, options)).find((item) => item !== undefined) ??
    values().map((value) => (value === null ? undefined : options.hints?.named?.(value, origin))).find((item) => item !== undefined);
  const text = body(quote, [...(by?.parts ?? []), ...marks.map((mark) => mark.element)], [], address, options)?.text;
  // A quote without links to its author shows the name as the line before the handle.
  const shaped = by === undefined || by.name !== undefined ? undefined : shapeFields(quote, [], options);
  const name = by?.name ?? (shaped?.handle?.toLowerCase() === by?.handle.toLowerCase() ? shaped?.name : undefined);
  const result = {
    ...(by !== undefined && { author: { handle: localHandle(by.handle, options), ...(name !== undefined && { name }) } }),
    ...(text !== undefined && { text }),
    ...(address !== undefined && { permalink: address.permalink }),
  };
  // A quote shows words or links to the post it quotes; an author alone is a line such as "Bob boosted".
  return result.text !== undefined || result.permalink !== undefined ? result : undefined;
}

/** A time with milliseconds, from an element between `mark` and `container` or one of the container's five nearest ancestors. */
function stampOf(mark: Element, container: Element, now: number): ShownTime | undefined {
  let steps = 0;
  for (let node = parentOf(mark); node !== null && steps < 6; node = parentOf(node)) {
    if (steps > 0 || node === container) steps++;
    const found = timeOf(node, now);
    if (found !== undefined && found.exact && found.time % 1_000 !== 0) return found;
  }
  return undefined;
}

export interface Read extends Detected {
  /** Kept apart so the detector can drop a title every post repeats. */
  title?: string;
  body?: string;
  parent?: { anchor?: string; id?: string; permalink?: string };
  /** A custom element just around the container that names the post's address and holds the post's attributes. */
  owner?: Element;
  gone?: true;
}

/** `undefined` for an ad, a placeholder, or a container without an author or text. */
export function readFields(container: Element, options: ReadOptions): Read | undefined {
  const skip = [...(options.skip ?? []), ...(options.quote === undefined ? [] : [options.quote])];
  const now = options.now ?? Date.now();
  const time = options.time ?? readMarks(container, now, options.budget).filter((mark) => !within(mark.element, skip)).reduce<Mark | undefined>((best, mark) => (best === undefined || mark.depth < best.depth ? mark : best), undefined);
  if (isAd(container, skip)) return undefined;
  let by = author(container, skip, time?.element, options);
  // Comments without times can name the post they answer, so read the address before leaving them out.
  const address = permalinkOf(container, time?.element, skip, options, options.skip ?? []);
  if (by !== undefined) skip.push(...commentsOf(container, skip, by, time?.element, options));
  const parts = [...(by?.parts ?? []), ...(time === undefined ? [] : [time.element])];
  const title = titleOf(container, skip, parts, time?.element, address, options);
  if (title !== undefined) parts.push(title.element);
  let text = body(container, parts, skip, address, options, title?.address === undefined ? [] : [title.address], options.skip ?? []);
  if (text?.aside === true && title !== undefined) text = undefined;
  if (by === undefined) {
    const shaped = shapeFields(container, skip, options);
    if (shaped.handle !== undefined) by = { handle: shaped.handle, parts: [], ...(shaped.name !== undefined && { name: shaped.name }) };
    // Words that show the author by shape hold the byline's lines too, which the shapes leave out.
    if (title === undefined && shaped.text !== undefined && (text === undefined || shaped.handle !== undefined)) text = { root: container, text: shaped.text };
  }
  const gone = text !== undefined && PLACEHOLDER.test(tidy(text.text));
  // A placeholder can name no author, as "[deleted]" does; it stays to stand for what it held.
  if (gone && options.keepGone === true && (by === undefined || !HANDLE.test(by.handle))) by = { handle: "", parts: [] };
  if (by === undefined || (!HANDLE.test(by.handle) && !gone)) return undefined;
  if (gone && options.keepGone !== true) return undefined;
  options.budget.spend(20);
  const lines = [title?.text, text?.text].filter((line): line is string => line !== undefined && line !== "");
  const fromId = address === undefined ? undefined : options.hints?.idTime?.(address.id);
  // An id that encodes its time names it to the millisecond and in no time zone, so it wins over a shown date.
  // A time attribute around the post's time can add the milliseconds a shown time leaves out.
  const stamped = time === undefined ? undefined : stampOf(time.element, container, now);
  const shown = stamped !== undefined && time !== undefined && time.shown.time % 1_000 === 0 && stamped.time > time.shown.time && stamped.time - time.shown.time < 1_000 ? stamped : time?.shown;
  const published = fromId ?? shown?.time;
  const post: Read = {
    site: options.hints?.site ?? "other",
    author: { handle: localHandle(by.handle, options), ...(by.name !== undefined && { name: by.name }) },
    ...(lines.length > 0 && { text: lines.join("\n") }),
    ...(title !== undefined && { title: title.text }),
    ...(text !== undefined && { body: text.text }),
    ...(text !== undefined && text.aside !== true && cutOff(text.root, container, skip) && { truncated: true as const }),
    ...(published !== undefined && { published }),
    ...(address !== undefined && { permalink: address.permalink }),
    listed: options.listed ?? false,
    container,
    ...(gone && { gone }),
  };
  const quote = options.quote === undefined ? undefined : quoted(options.quote, options);
  if (quote !== undefined) post.quoted = quote;
  const reply = replyLine(container, [...skip, ...(text === undefined ? [] : [text.root])], options);
  if (reply !== undefined) post.replyTo = { handle: localHandle(reply, options) };
  let owner: Element | undefined;
  for (let node = parentOf(container), steps = 0; node !== null && steps < 3 && address !== undefined; node = parentOf(node), steps++) {
    if (nameOf(node).includes("-") && attributeNames(node).some((name) => itemOf(attr(node, name), options)?.permalink === address.permalink)) {
      owner = node;
      post.owner = node;
      break;
    }
  }
  const parent = parentReference(container, skip, options, owner);
  if (parent !== undefined) post.parent = parent;
  // An element around the post's time, or just around the post, that names the post's address holds its counts too.
  const names = (node: Element) => address !== undefined && attributeNames(node).some((name) => itemOf(attr(node, name), options)?.permalink === address.permalink);
  const holders = owner === undefined ? [] : [owner];
  for (let node = time === undefined ? null : parentOf(time.element); node !== null && node !== container && contains(container, node); node = parentOf(node)) if (names(node)) holders.push(node);
  for (let node = parentOf(container), steps = 0; node !== null && steps < 3; node = parentOf(node), steps++) if (node !== owner && names(node)) holders.push(node);
  const shownCounts = counts(container, skip, holders);
  if (shownCounts !== undefined) post.counts = shownCounts;
  const words = [title?.text.split("\n")[0], by.name].filter((word): word is string => word !== undefined);
  const shownMedia = media(container, skip, by.parts, words, options);
  if (shownMedia !== undefined) post.media = shownMedia;
  const lang = text === undefined ? null : (closest(text.root, "[lang]") ?? all(text.root, "[lang]")[0] ?? null);
  const language = lang === null || !contains(container, lang) ? (attr(container, "post-language") ?? attr(container, "data-lang") ?? null) : attr(lang, "lang");
  if (language !== null && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8}){0,4}$/.test(language)) post.lang = language;
  if (gone) return post;
  // A post needs words or media of its own, or a warning that hides them; otherwise a list of titled links would read as posts. Such a list counts when each link shows counts.
  const hidden = all(container, `${BUTTONS}[aria-describedby]`).some((button) => !within(button, skip));
  if (post.text === undefined && post.media === undefined && !hidden) return undefined;
  if (post.listed && text === undefined && post.media === undefined && post.counts === undefined && !hidden) return undefined;
  return post;
}

type Shape = "handle" | "time" | "count" | "text";

function shapeOf(line: string, now: number): Shape {
  if (HANDLE_TEXT.test(line.replace(/\s+/g, ""))) return "handle";
  if (dateText(line.replace(/^[·•]\s*|\s*[·•]$/g, ""), now) !== undefined) return "time";
  if (isCountLine(line)) return "count";
  return "text";
}

/** Reads fields from the shape of the container's rendered lines: the `@handle` line, the line before it as the name, and the rest, without times and counts, as the text. */
export function shapeFields(container: Element, skip: readonly Element[], options: FieldOptions): { handle?: string; name?: string; text?: string } {
  const now = options.now ?? Date.now();
  const lines = postText(container, options.budget, { image: isEmoji, skip: (element) => within(element, skip) || unseen(element) || matches(element, BUTTONS) })
    .split("\n")
    .map((line) => tidy(line))
    .filter((line) => line !== "");
  const shapes = lines.map((line) => shapeOf(line, now));
  const at = shapes.indexOf("handle");
  const handle = at < 0 ? undefined : (lines[at] as string).replace(/\s+/g, "").slice(1);
  const name = at > 0 && shapes[at - 1] === "text" && (lines[at - 1] as string).length <= 80 ? lines[at - 1] : undefined;
  const nameAt = name === undefined ? -1 : at - 1;
  const text = lines.filter((_, i) => shapes[i] === "text" && i !== nameAt).join("\n");
  return { ...(handle !== undefined && { handle }), ...(name !== undefined && { name }), ...(text !== "" && { text }) };
}
