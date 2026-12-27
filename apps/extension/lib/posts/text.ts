import { DETAILS_LIMITS } from "@bkmrk/core";
import { attr, children, displayOf, isElement, isText, nameOf } from "./dom.ts";
import type { PostBudget } from "./types.ts";

export const BLOCKS: ReadonlySet<string> = new Set(["p", "div", "li", "ul", "ol", "blockquote", "pre", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "table", "section", "article", "header", "footer", "figure", "details", "summary"]);
const SKIPPED = new Set(["script", "style", "template", "noscript", "svg", "button", "input", "textarea", "select", "video", "audio", "iframe", "object", "canvas"]);

export interface TextOptions {
  link?: (link: Element) => string | undefined;
  skip?: (element: Element) => boolean;
  image?: (image: Element) => boolean;
  /** `BLOCKS` when omitted. A site that lays text out in inline `div`s passes none. */
  blocks?: ReadonlySet<string>;
}

/** Far more than the background keeps of a post's text, so this cut never shows, while a long page stays cheap to read. */
export const POST_TEXT_READ = 16 * DETAILS_LIMITS.postText;

export function postText(root: Element, budget: PostBudget, options: TextOptions = {}): string {
  let text = "";
  let read = 0;
  const pending: (Node | "\n")[] = [root];
  while (pending.length > 0 && read < POST_TEXT_READ) {
    const node = pending.pop() as Node | "\n";
    if (node === "\n") {
      text += "\n";
      continue;
    }
    budget.spend();
    if (isText(node)) {
      const taken = node.length > POST_TEXT_READ - read ? node.substringData(0, POST_TEXT_READ - read) : node.data;
      read += taken.length;
      text += taken;
      continue;
    }
    if (!isElement(node)) continue;
    const name = nameOf(node);
    if (name === "br") {
      text += "\n";
      continue;
    }
    if (name === "img") {
      if (options.image?.(node) === true) text += attr(node, "alt") ?? "";
      continue;
    }
    if (SKIPPED.has(name) || (node !== root && options.skip?.(node) === true)) continue;
    if (name === "a" && options.link !== undefined) {
      const link = options.link(node);
      if (link !== undefined) {
        text += link;
        continue;
      }
    }
    const block = node !== root && (options.blocks ?? BLOCKS).has(name) && displayOf(node)?.startsWith("inline") !== true;
    if (block) {
      text += "\n";
      pending.push("\n");
    }
    const inner = children(node);
    for (let i = inner.length - 1; i >= 0; i--) pending.push(inner[i] as Node);
  }
  return text
    .split("\n")
    .map((line) => line.replace(/[^\S\n]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const SCALES: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9 };

/** Reads a count at the start of the text: "1,234", "1 234", "1.2K", "3.4M", "12k". */
export function parseCount(text: string | null | undefined): number | undefined {
  if (text === null || text === undefined) return undefined;
  const match = /^\s*(\d{1,3}(?:[,\u00a0\u202f ]\d{3})+|\d+(?:[.,]\d+)?)\s*([KkMmBb])?(?![\p{L}\d])/u.exec(text);
  if (match === null) return undefined;
  const [, digits = "", scale] = match;
  const grouped = /[,\u00a0\u202f ]\d{3}/.test(digits) && scale === undefined;
  const value = Number(grouped ? digits.replace(/[,\u00a0\u202f ]/g, "") : digits.replace(",", "."));
  if (!Number.isFinite(value)) return undefined;
  return Math.round(value * (scale === undefined ? 1 : (SCALES[scale.toLowerCase()] as number)));
}

export function labelCount(label: string | null, word: RegExp): number | undefined {
  if (label === null) return undefined;
  const match = new RegExp(String.raw`(\d(?:[\d.,\u00a0\u202f ]*\d)?\s*[KkMmBb]?)\s+${word.source}`, "i").exec(label);
  return match === null ? undefined : parseCount(match[1]);
}

export function absolute(href: string | null, base: string): string | undefined {
  if (href === null || href.length > 2_048) return undefined;
  try {
    const url = new URL(href, base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** The time in a Twitter or LinkedIn id, whose top bits count milliseconds from `epoch`. */
export function snowflakeTime(id: string, epoch: number): number | undefined {
  if (!/^\d{10,20}$/.test(id)) return undefined;
  const time = Number(BigInt(id) >> 22n) + epoch;
  return time > Date.UTC(2006, 0, 1) && time < Date.UTC(2200, 0, 1) ? time : undefined;
}

export function parseTime(value: string | null): number | undefined {
  if (value === null || value.length > 64) return undefined;
  const time = Date.parse(value.trim().replace(/(\.\d{3})\d+/, "$1").replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isFinite(time) ? time : undefined;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const UNITS: Record<string, number> = { s: 1e3, m: 6e4, h: 36e5, d: 864e5, w: 6048e5, mo: 2_592e6, y: 31_536e6 };

function unit(word: string): number | undefined {
  if (/^(?:s|secs?|seconds?)$/.test(word)) return UNITS["s"];
  if (/^(?:m|mins?|minutes?)$/.test(word)) return UNITS["m"];
  if (/^(?:h|hrs?|hours?)$/.test(word)) return UNITS["h"];
  if (/^(?:d|days?)$/.test(word)) return UNITS["d"];
  if (/^(?:w|wks?|weeks?)$/.test(word)) return UNITS["w"];
  if (/^(?:mo|mos|months?)$/.test(word)) return UNITS["mo"];
  if (/^(?:y|yrs?|years?)$/.test(word)) return UNITS["y"];
  return undefined;
}

const CJK_UNITS: Record<string, number> = {
  秒: 1e3, 초: 1e3,
  分: 6e4, 分钟: 6e4, 분: 6e4,
  小时: 36e5, 時間: 36e5, 시간: 36e5,
  天: 864e5, 日: 864e5, 일: 864e5,
  周: 6048e5, 週: 6048e5, 週間: 6048e5, 주: 6048e5,
  个月: 2_592e6, か月: 2_592e6, ヶ月: 2_592e6, 개월: 2_592e6,
  年: 31_536e6, 년: 31_536e6,
};
const CJK_RELATIVE = new RegExp(`^(\\d{1,3}) ?(${Object.keys(CJK_UNITS).join("|")}) ?(?:前|전)?$`, "u");

/** `exact`: the text named the time to the minute or better. */
export interface ShownTime {
  time: number;
  exact: boolean;
  relative: boolean;
}

/**
 * Reads a time as pages show it: "5m", "3 hours ago", "yesterday", "3 小时",
 * "Nov 3", "3 Nov 2025", "8:50 PM · Nov 3, 2025", or an ISO 8601 date. A date
 * without a year falls in the year before `now` when it would be later.
 */
export function dateText(value: string, now: number): ShownTime | undefined {
  const text = value.replace(/[\s\u00a0]+/g, " ").replace(/^[\s·•|,-]+|[\s·•|,-]+$/g, "").toLowerCase();
  if (text.length === 0 || text.length > 64) return undefined;
  if (/^\d{4}-\d{2}-\d{2}(?:[t ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:z|[+-]\d{2}:?\d{2})?)?$/.test(text)) {
    const iso = text.toUpperCase().replace(" ", "T");
    const time = parseTime(/T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(iso) ? `${iso}Z` : iso);
    return time === undefined ? undefined : { time, exact: iso.includes("T"), relative: false };
  }
  if (text === "now" || text === "just now") return { time: now, exact: false, relative: true };
  if (text === "yesterday") return { time: now - (UNITS["d"] as number), exact: false, relative: true };
  const relative = /^(\d{1,3}) ?([a-z]{1,7})(?: ago)?$/.exec(text);
  if (relative !== null) {
    const size = unit(relative[2] as string);
    return size === undefined ? undefined : { time: now - Number(relative[1]) * size, exact: false, relative: true };
  }
  const cjk = CJK_RELATIVE.exec(text);
  if (cjk !== null) return { time: now - Number(cjk[1]) * (CJK_UNITS[cjk[2] as string] as number), exact: false, relative: true };
  const clock = /(\d{1,2}):(\d{2})(?::\d{2})? ?([ap])\.?m\.?/.exec(text) ?? /\b(\d{1,2}):(\d{2})\b()/.exec(text);
  const rest = clock === null ? text : text.replace(clock[0], " ");
  const named = /\b([a-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?\b/.exec(rest) ?? /\b(\d{1,2}) ([a-z]{3,9})\.?(?:,? (\d{4}))?\b/.exec(rest);
  if (named === null) return undefined;
  const [first = "", second = ""] = /^\d/.test(named[1] as string) ? [named[2], named[1]] : [named[1], named[2]];
  const month = MONTHS.indexOf(first.slice(0, 3));
  if (month < 0 || (first.length > 3 && !"january february march april may june july august september october november december sept".split(" ").some((name) => name.startsWith(first)))) return undefined;
  const leftover = rest.replace(named[0], " ").replace(/\b(?:at|on)\b/g, " ").replace(/[\s·•|,]+/g, "");
  if (leftover !== "") return undefined;
  let hours = clock === null ? 0 : Number(clock[1]) % (clock[3] === "" ? 24 : 12);
  if (clock?.[3] === "p") hours += 12;
  const minutes = clock === null ? 0 : Number(clock[2]);
  const day = Number(second);
  const year = named[3] === undefined ? new Date(now).getFullYear() : Number(named[3]);
  let time = new Date(year, month, day, hours, minutes).getTime();
  if (named[3] === undefined && time > now + (UNITS["d"] as number)) time = new Date(year - 1, month, day, hours, minutes).getTime();
  return Number.isFinite(time) && day >= 1 && day <= 31 ? { time, exact: clock !== null, relative: false } : undefined;
}

const COUNT_WORD = String.raw`(?:repl(?:y|ies)|comments?|answers?|reposts?|retweets?|boosts?|reblogs?|shares?|quotes?|likes?|faves?|favou?rites?|reactions?|points?|upvotes?|votes?|hearts?|stars?|views?|impressions?|plays?|bookmarks?|saves?|followers?|subscribers?|members?)`;
const COUNT_PIECE = new RegExp(String.raw`(\d[\d.,]*(?:[KM]|\s+[KM](?=\s+${COUNT_WORD}))?)|(${COUNT_WORD})|[\s·•|,]+`, "iuy");

/**
 * Whether a line holds only counts and separators, such as "56 comments · 7
 * reposts". Scans once, so its time stays linear in the line's length.
 */
export function isCountLine(line: string): boolean {
  let numbers = 0;
  // Whether the last number or word still has no partner, and whether only space follows it.
  let number = false;
  let word = false;
  let spaced = false;
  COUNT_PIECE.lastIndex = 0;
  while (COUNT_PIECE.lastIndex < line.length) {
    const piece = COUNT_PIECE.exec(line);
    if (piece === null) return false;
    if (piece[1] !== undefined) {
      if (word && !spaced) return false;
      numbers++;
      number = !word;
      word = false;
      spaced = false;
    } else if (piece[2] !== undefined) {
      if (word) return false;
      word = !(number && spaced);
      number = false;
      spaced = false;
    } else {
      spaced = piece[0].trim() === "";
      if (!spaced) {
        if (word) return false;
        number = false;
      }
    }
  }
  return numbers > 0 && !word;
}
