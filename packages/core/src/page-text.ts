import type { BookmarkDetails, QuestionBlock, QuestionDetails } from "./details.ts";

export const MAX_TEXT_WORDS = 10_000;

/** In UTF-16 code units, each run of whitespace counted as one (`storedLength`). */
export const MAX_TEXT_LENGTH = 100_000;

// Without the `u` flag a regular expression matches UTF-16 code units, so these find surrogates that have no partner.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const WORD = /\S+/g;

export function wellFormed(text: string): string {
  return text.replace(LONE_SURROGATE, "\uFFFD");
}

export const CHROME_TAGS: ReadonlySet<string> = new Set([
  "audio",
  "button",
  "canvas",
  "datalist",
  "embed",
  "iframe",
  "input",
  "menu",
  "nav",
  "noscript",
  "object",
  "option",
  "script",
  "select",
  "style",
  "svg",
  "template",
  "textarea",
  "video",
]);

/** Roles that mark the same; `banner` and `contentinfo` mark the page's own header and footer, and `textbox` a field the user types in. */
export const CHROME_ROLES: ReadonlySet<string> = new Set(["banner", "contentinfo", "menu", "menubar", "navigation", "search", "searchbox", "tablist", "textbox", "toolbar", "tooltip"]);

/**
 * Collapses whitespace within each line and drops empty lines. With `stored`,
 * lines of text already in stored form stay as they are, so a code block keeps
 * its indentation, and preparing stored text again changes nothing.
 */
export function normalizePageText(text: string, stored = false): string {
  const lines = text.replace(/\r\n?|[\u2028\u2029]/g, "\n");
  if (stored) return blockLines(lines);
  return lines
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n[\s]*/g, "\n")
    .trim();
}

/** The most spaces and tabs in a row a stored line keeps, at its start or inside it; a tab counts as one. */
export const MAX_INDENT = 64;

export const MAX_BLANK_LINES = 2;

function isSpaceOrTab(unit: number): boolean {
  return unit === 32 || unit === 9;
}

/** Trims the end and caps runs of spaces and tabs, in one pass: `/[\t ]+$/` takes quadratic time on a long run. */
function spacedLine(line: string): string {
  let end = line.length;
  while (end > 0 && isSpaceOrTab(line.charCodeAt(end - 1))) end--;
  let kept = "";
  let from = 0;
  let run = 0;
  for (let i = 0; i < end; i++) {
    if (!isSpaceOrTab(line.charCodeAt(i))) {
      run = 0;
      continue;
    }
    if (++run <= MAX_INDENT) continue;
    kept += line.slice(from, i);
    from = i + 1;
  }
  return from === 0 ? line.slice(0, end) : kept + line.slice(from, end);
}

function blockLines(text: string): string {
  const kept: string[] = [];
  let blank = 0;
  for (const raw of text.replace(/\r\n?|[\u2028\u2029]/g, "\n").split("\n")) {
    const line = spacedLine(raw.replace(/[^\S\n\t ]/g, " "));
    if (line !== "") blank = 0;
    else if (kept.length === 0 || ++blank > MAX_BLANK_LINES) continue;
    kept.push(line);
  }
  while (kept.at(-1) === "") kept.pop();
  return kept.join("\n");
}

export interface PreformattedRun {
  pre: string;
}

export interface StoredRun {
  stored: string;
}

export type TextRun = string | PreformattedRun | StoredRun;

export function pageTextOf(runs: readonly TextRun[]): string {
  return capPageText(joinRuns(runs));
}

/**
 * `pageTextOf` before it is cut. Preformatted blocks stand between blank lines,
 * and so does stored text that holds a blank line, which it has only around a
 * block.
 */
function joinRuns(runs: readonly TextRun[]): string {
  const pieces: { text: string; apart: boolean }[] = [];
  let flowing = "";
  const flush = () => {
    const text = normalizePageText(wellFormed(flowing));
    if (text !== "") pieces.push({ text, apart: false });
    flowing = "";
  };
  for (const run of runs) {
    if (typeof run === "string") {
      flowing += run;
      continue;
    }
    flowing += "\n";
    flush();
    const text = "pre" in run ? blockLines(wellFormed(run.pre)) : normalizePageText(wellFormed(run.stored), true);
    if (text !== "") pieces.push({ text, apart: "pre" in run || text.includes("\n\n") });
  }
  flush();
  let joined = "";
  pieces.forEach((piece, i) => {
    if (i > 0) joined += piece.apart || (pieces[i - 1] as { apart: boolean }).apart ? "\n\n" : "\n";
    joined += piece.text;
  });
  return joined;
}

export const SNIPPET_CUT_LINE = "bkmrk cut the rest of the files here.";

export interface SnippetFileRuns {
  name: string;
  runs: readonly TextRun[];
}

/**
 * A snippet's page text. `lines` holds the number of lines each file's text
 * takes after its name, which tells the files apart. Text cut to the stored
 * limits ends with `SNIPPET_CUT_LINE`.
 */
export function snippetPageText(files: readonly SnippetFileRuns[]): { text: string; lines: number[] } {
  const lines = files.map((file) => {
    const own = joinRuns(file.runs);
    return own === "" ? 0 : own.split("\n").length;
  });
  const whole = joinRuns(files.flatMap((file) => [{ pre: file.name }, ...file.runs]));
  const cut = capPageText(whole);
  if (cut.length === whole.length) return { text: cut, lines };
  const room = capPageText(whole, MAX_TEXT_WORDS - countWords(SNIPPET_CUT_LINE), MAX_TEXT_LENGTH - SNIPPET_CUT_LINE.length - 2);
  return { text: `${room.trimEnd()}\n\n${SNIPPET_CUT_LINE}`, lines };
}

export function countWords(text: string): number {
  return text.match(WORD)?.length ?? 0;
}

export function truncatePageText(text: string, maxWords = MAX_TEXT_WORDS, maxLength = MAX_TEXT_LENGTH): string {
  let end = 0;
  let words = 0;
  WORD.lastIndex = 0;
  for (let match = WORD.exec(text); match !== null && words < maxWords; match = WORD.exec(text)) {
    const wordEnd = match.index + match[0].length;
    if (wordEnd > maxLength) {
      if (words === 0) end = isLowSurrogate(text.charCodeAt(maxLength)) ? maxLength - 1 : maxLength;
      break;
    }
    end = wordEnd;
    words++;
  }
  WORD.lastIndex = 0;
  return text.slice(0, end);
}

/** The room `text` takes against `MAX_TEXT_LENGTH`: its UTF-16 code units, each run of whitespace counted as one. */
export function storedLength(text: string): number {
  let length = 0;
  let space = false;
  for (let i = 0; i < text.length; i++) {
    const blank = /\s/.test(text.charAt(i));
    if (!blank || !space) length++;
    space = blank;
  }
  return length;
}

/**
 * Cuts stored text at the end of a word. Each run of whitespace counts as one
 * code unit, so a code block's indentation takes no room from its words.
 * `MAX_INDENT` and `MAX_BLANK_LINES` bound the whitespace this doesn't count.
 */
export function capPageText(text: string, maxWords = MAX_TEXT_WORDS, maxLength = MAX_TEXT_LENGTH): string {
  let end = 0;
  let words = 0;
  let room = 0;
  WORD.lastIndex = 0;
  for (let match = WORD.exec(text); match !== null && words < maxWords; match = WORD.exec(text)) {
    const gap = match.index > end ? 1 : 0;
    if (room + gap + match[0].length > maxLength) {
      if (words === 0) {
        const at = match.index + Math.max(0, maxLength - gap);
        end = isLowSurrogate(text.charCodeAt(at)) ? at - 1 : at;
      }
      break;
    }
    room += gap + match[0].length;
    end = match.index + match[0].length;
    words++;
  }
  WORD.lastIndex = 0;
  return text.slice(0, end);
}

function isLowSurrogate(unit: number): boolean {
  return unit >= 0xdc00 && unit <= 0xdfff;
}

/** Turns text into the form a capture stores. Pass `stored` for text already in that form, or to keep each line's spacing. */
export function preparePageText(text: string, stored = false): string {
  return capPageText(normalizePageText(wellFormed(text), stored));
}

function blockRuns(blocks: readonly QuestionBlock[] | undefined): TextRun[] {
  return (blocks ?? []).map((block) => (block.code === true ? { pre: block.text } : `\n${block.text}\n`));
}

export function questionPageText(details: QuestionDetails): string {
  return pageTextOf([...blockRuns(details.body), ...blockRuns(details.answer?.body)]);
}

/** How much of the start of a text the reader's text must hold to count as holding it, whitespace collapsed. */
export const HELD_LENGTH = 200;

function squashed(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function heldText(blocks: readonly (readonly QuestionBlock[] | undefined)[], pageText: string): string {
  const parts = blocks.map(blockRuns).filter((runs) => runs.length > 0);
  const page = squashed(pageText);
  const missing = parts.filter((runs) => {
    const text = pageTextOf(runs);
    return text !== "" && (pageText === "" || !page.includes(squashed(text).slice(0, HELD_LENGTH)));
  });
  return pageTextOf([...missing.flat(), { stored: pageText }]);
}

/** A work's description goes before the reader's text only when that text has at most this many words; longer text is the page itself. */
export const LEAD_TEXT_WORDS = 100;

/** How much of the start of a work's description the reader's text must hold to count as holding it. */
export const LEAD_HELD_LENGTH = 60;

const EXCERPT_END = /\s*\[?(?:…|\.{3})\]?\s*$/u;

export function leadText(own: string | undefined, pageText: string): string {
  const lead = preparePageText(own ?? "");
  if (lead === "") return pageText;
  if (pageText === "") return lead;
  if (countWords(pageText) > LEAD_TEXT_WORDS) return pageText;
  const start = squashed(lead.replace(EXCERPT_END, "")).slice(0, LEAD_HELD_LENGTH).toLowerCase();
  if (start === "" || squashed(pageText).toLowerCase().includes(start)) return pageText;
  if (countWords(lead) + countWords(pageText) > MAX_TEXT_WORDS || storedLength(lead) + 1 + storedLength(pageText) > MAX_TEXT_LENGTH) return pageText;
  return pageTextOf([lead, { stored: pageText }]);
}

/** A video page's own text replaces its description only when it holds more than this many words, as a transcript or a write-up does. */
export const VIDEO_TEXT_WORDS = 100;

/** A page without an article keeps its own text in place of a paper's abstract only when it has more than this many words, as full text does. */
export const PAPER_TEXT_WORDS = 500;

export function ownPageText(own: string | undefined, pageText: string, words: number): string {
  const defined = preparePageText(own ?? "");
  if (defined === "") return pageText;
  return countWords(pageText) > words && pageText.length > defined.length ? pageText : defined;
}

/**
 * The text a page with `details` keeps, given the text the reader found and
 * whether it found an article. `pageText` is in the stored form (`pageTextOf`).
 */
export function detailsPageText(details: BookmarkDetails | undefined, pageText: string, article: boolean): string {
  if (details?.type === "book" || details?.type === "movie" || details?.type === "podcast" || details?.type === "event" || details?.type === "app" || details?.type === "job") return leadText(details.description, pageText);
  if (details?.type === "question") return heldText([details.body, details.answer?.body], pageText);
  if (details?.type === "discussion") return heldText([details.body], pageText);
  if (details?.type === "video" && !article) return ownPageText(details.description, pageText, VIDEO_TEXT_WORDS);
  if (details?.type === "paper" && !article) return ownPageText(details.abstract, pageText, PAPER_TEXT_WORDS);
  if (details?.type === "paper") {
    const abstract = preparePageText(details.abstract ?? "");
    return abstract.length > pageText.length ? abstract : pageText;
  }
  return pageText;
}

export function withLinkLine(pageText: string, title: string, address: string): string {
  const link = squashed(address);
  if (link === "" || /\s/.test(link) || pageText.includes(link)) return pageText;
  const name = squashed(title);
  const lines = pageText === "" ? [] : pageText.split("\n");
  const at = name === "" ? -1 : lines.findIndex((line) => squashed(line) === name);
  const joined = at === -1 ? [...(name === "" ? [] : [name]), link, ...lines] : [...lines.slice(0, at + 1), link, ...lines.slice(at + 1)];
  return preparePageText(joined.join("\n"), true);
}
