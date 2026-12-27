/**
 * Copy: one Markdown document from bookmarks, written so that text from web
 * pages can't change its structure. Inline text is escaped, page text sits in
 * code blocks that no line of it can end, and links go only to the bookmark's
 * http(s) address or its post's permalinks.
 */

import { answerLabel, attendanceLabel, authorName, AVAILABILITY_LABELS, blocksText, clockText, durationText, employmentText, episodeText, handleText, hoursRows, jobClosed, kindLabel, offsetText, paperPart, placeKindLabel, secondsMinutes, statusLabel, stepGroups, type AppDetails, type ArticleDetails, type EventDetails, type JobDetails, type MediaDetails, type MediaRating, type PlaceDetails, type BookmarkDetails, type DiscussionDetails, type PaperDetails, type PostDetails, type PostSite, type ProductDetails, type QuestionBlock, type QuestionDetails, type RecipeDetails, type RepositoryDetails, type SnippetDetails, type VideoDetails, snippetFileCount, visibilityLabel } from "./details.ts";
import { quoted as quotedTitle } from "./describe.ts";
import { markdownFile, snippetPieces } from "./reader-text.ts";
import { SITE_NAMES } from "./posts.ts";

export type MarkdownText = "none" | "excerpt" | "full";

export interface MarkdownOptions {
  text: MarkdownText;
  notes: boolean;
  tags: boolean;
  collections: boolean;
  saved: boolean;
  details: boolean;
  counts: boolean;
  layout: "sections" | "links" | "posts";
}

export const MARKDOWN_DEFAULTS: MarkdownOptions = { text: "excerpt", notes: true, tags: true, collections: false, saved: false, details: true, counts: false, layout: "sections" };

export interface MarkdownEntry {
  id: string;
  address: string;
  title: string;
  notes: string;
  tags: readonly string[];
  /** Each collection's path, the names from the top level down. */
  collections: readonly (readonly string[])[];
  /** Milliseconds since the Unix epoch. */
  createdAt: number;
  text: string;
  details?: BookmarkDetails | undefined;
}

export type MarkdownList = { kind: "collection"; path: readonly string[] } | { kind: "tag" | "saved"; name: string };

export const EXCERPT_LENGTH = 1_500;

export const POST_LINE_LENGTH = 500;

export const ASK_BOOKMARKS = 50;
export const ASK_CHARACTERS = 200_000;

export const CLIPBOARD_LIMIT = 5_000_000;

const LIST_KINDS: Record<MarkdownList["kind"], string> = { collection: "Collection", tag: "Tag", saved: "Saved search" };

// Characters that change how text displays or reads without showing: C0 and C1 controls but line feed and tab, DEL, bidi
// marks, embeddings, overrides, and isolates, zero-width spaces and invisible operators, the byte order mark, interlinear
// annotations, the combining grapheme joiner, the Hangul fillers, the Khmer inherent vowels, the blank Braille pattern,
// the tag characters, which can spell text no reader sees, and the variation selectors of the supplement. U+FE0E and
// U+FE0F stay, since they choose how an emoji shows.
const INVISIBLE =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\u2800\u3164\ufeff\uffa0\ufff9-\ufffb]|\u034f|\u17b4|\u17b5|\udb40[\udc00-\udc7f\udd00-\uddef]/g;

// Without the `u` flag a regular expression matches UTF-16 code units, so this finds surrogates that have no partner.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export function cleanText(text: string): string {
  return text
    .replace(LONE_SURROGATE, "\ufffd")
    .replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n")
    .replace(INVISIBLE, "");
}

/**
 * `text` as one line of Markdown that shows as typed: Markdown's syntax is
 * escaped, and GFM's bare links (`://`, `@`, `www.`) are broken, since a bare
 * link would show the backslashes in it. cmark-gfm still links email addresses,
 * and markdown-it's linkify bare domains; each goes to the address its text
 * shows.
 */
export function inline(text: string): string {
  return cleanText(text)
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\`*_[\]()#<>|~&$]/g, "\\$&")
    .replace(/:(?=\/\/)/g, "\\:")
    .replace(/@/g, "\\@")
    .replace(/(www)\./gi, "$1\\.");
}

/** `inline` text for the start of a line, where `-`, `+`, `=`, and a number with `.` or `)` would start a list or a heading. */
export function lineStart(text: string): string {
  return atLineStart(inline(text));
}

function atLineStart(line: string): string {
  return line.replace(/^([-+=])/, "\\$1").replace(/^(\d+)([.)])(?= |$)/, "$1\\$2");
}

// The longest fence `codeBlock` writes. cmark, which GitHub renders with, keeps a fence's length in 8 bits, so a fence of
// 256 backticks reads as a shorter one that a line of the text can close.
const FENCE_LIMIT = 16;

/**
 * `text` in a code block that no line of it can end: a fence longer than any
 * run it holds, or an indented block when both kinds would pass `FENCE_LIMIT`.
 * Put it after a blank line and not after a list item, which would take
 * indented lines as its own. `info` must hold only letters, digits, and `_+#.-`.
 */
export function codeBlock(text: string, info = "text"): string {
  const body = cleanText(text);
  for (const char of ["`", "~"]) {
    const longest = longestRun(body, char);
    if (longest < FENCE_LIMIT) {
      const fence = char.repeat(Math.max(3, longest + 1));
      return `${fence}${info}\n${body}\n${fence}`;
    }
  }
  return body.replace(/^/gm, "    ");
}

function longestRun(text: string, char: string): number {
  let longest = 0;
  let run = 0;
  for (let i = 0; i < text.length; i++) {
    run = text[i] === char ? run + 1 : 0;
    if (run > longest) longest = run;
  }
  return longest;
}

/**
 * An http(s) address as the target of an autolink (`<address>`) or an inline
 * link (`[text](address)`). Percent-encodes each character that could end the
 * link, start a code span, or read as an escape, and the character after an `&`
 * or `&#` that starts an entity reference, which renderers would decode. Throws
 * for any other address.
 */
export function linkTarget(address: string, form: "autolink" | "inline"): string {
  if (!/^https?:\/\/[^/]/i.test(address)) throw new Error("a bookmark's address is not http or https");
  const unsafe = form === "inline" ? /[^\x21-\x7e]|[()<>\\`]/gu : /[^\x21-\x7e]|[<>\\`]/gu;
  return address.replace(unsafe, percent).replace(/(&#?)([A-Za-z0-9])(?=[A-Za-z0-9]*;)/g, (_, start: string, char: string) => `${start}${percent(char)}`);
}

const encoder = new TextEncoder();

function percent(char: string): string {
  return [...encoder.encode(char)].map((byte) => `%${byte.toString(16).toUpperCase().padStart(2, "0")}`).join("");
}

/** Cuts after the last sentence that ends in the second half, or else at the last word end. */
export function excerpt(text: string, limit = EXCERPT_LENGTH): string {
  let body = cleanText(text.slice(0, limit + 2)).trim();
  // `cleanText` removes characters, so a prefix that cleans to `limit` or fewer may not hold the cut.
  for (let read = limit + 2; read < text.length && body.length <= limit; ) {
    read *= 2;
    body = cleanText(text.slice(0, read)).trim();
  }
  if (body.length <= limit) return body;
  let window = body.slice(0, limit);
  // A cut between a surrogate pair would leave half a character.
  if (/[\ud800-\udbff]$/.test(window)) window = window.slice(0, -1);
  const sentences = [...window.matchAll(/[.!?…]["'”’)\]]*(?=\s)/g)].map((match) => match.index + match[0].length);
  const sentence = sentences.findLast((end) => end >= limit / 2);
  const word = window.search(/\s\S*$/);
  const end = sentence ?? (word >= limit / 2 ? word : window.length);
  return `${window.slice(0, end).trimEnd()} …`;
}

export function localDate(time: number): string | undefined {
  const date = new Date(time);
  if (Number.isNaN(date.getTime())) return undefined;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function site(address: string): string {
  return URL.canParse(address) ? new URL(address).hostname.replace(/^www\.(?=[^.]+\.[^.])/, "") : address;
}

const number = new Intl.NumberFormat("en-US");
const bookmarks = (count: number) => `${number.format(count)} ${count === 1 ? "bookmark" : "bookmarks"}`;

/** `inline` text, or a code span when it holds `·` or `separator`, so a reader can tell where the value ends. */
function field(text: string, separator?: string): string {
  const shown = cleanText(text).replace(/\s+/g, " ").trim();
  return shown.includes("·") || (separator !== undefined && shown.includes(separator)) ? codeSpan(shown) : inline(shown);
}

/**
 * A collection's path, its names joined by ` / `. When a name holds a character
 * that separates names or fields, or shows nothing, the path goes in a code
 * span with each `/` and `\` of a name escaped.
 */
function pathField(names: readonly string[]): string {
  const shown = names.map((name) => cleanText(name).replace(/\s+/g, " ").trim());
  if (!shown.some((name) => name === "" || /[/\\;·]/.test(name))) return shown.map(inline).join(" / ");
  return codeSpan(shown.map((name) => name.replace(/[/\\]/g, "\\$&")).join(" / "));
}

function codeSpan(text: string): string {
  const runs = new Set([...text.matchAll(/`+/g)].map((run) => run[0].length));
  let length = 1;
  while (runs.has(length)) length++;
  const fence = "`".repeat(length);
  // Renderers drop one space at each end when both ends have one: a space at each end here keeps a backtick at an end
  // from joining the fence, and keeps the spaces at both ends of `text`.
  const pad = text.startsWith("`") || text.endsWith("`") || (text.startsWith(" ") && text.endsWith(" ")) ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

function header(count: number, list: MarkdownList | undefined, now: number): string {
  const named = list === undefined ? "" : ` · ${LIST_KINDS[list.kind]}: ${list.kind === "collection" ? pathField(list.path) : field(list.name)}`;
  return `# ${bookmarks(count)} from bkmrk${named} · ${localDate(now) ?? ""}`;
}

function webAddress(address: string): boolean {
  return /^https?:\/\/[^/]/i.test(address) && URL.canParse(address);
}

function postOf(entry: MarkdownEntry): PostDetails | undefined {
  return entry.details?.type === "post" ? entry.details : undefined;
}

function linkOf(entry: MarkdownEntry): string {
  const post = postOf(entry);
  return post !== undefined && webAddress(post.permalink) ? post.permalink : entry.address;
}

function genericTitle(title: string, address: string, site: PostSite): boolean {
  const shown = cleanText(title).replace(/\s+/g, " ").trim().toLowerCase();
  const host = URL.canParse(address) ? new URL(address).hostname : "";
  return [address, host, host.replace(/^www\./, ""), SITE_NAMES[site] ?? ""].some((name) => name !== "" && name.toLowerCase() === shown) || shown === "";
}

function postHeading(post: PostDetails): string {
  const handle = handleText(post.site, post.author.handle);
  const line = cleanText(post.text ?? post.quoted?.text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (line === "") return handle;
  if (line.length <= 120) return `${handle}: ${line}`;
  const head = line.slice(0, 120);
  const end = head.lastIndexOf(" ");
  return `${handle}: ${(end > 60 ? head.slice(0, end) : head).trimEnd()}…`;
}

export function headingText(entry: MarkdownEntry): string {
  const post = postOf(entry);
  return post !== undefined && genericTitle(entry.title, entry.address, post.site) ? postHeading(post) : entry.title;
}

function handleSpan(site: PostSite, handle: string): string {
  const shown = cleanText(handle).replace(/\s+/g, " ").trim();
  return shown === "" ? "" : codeSpan(handleText(site, shown));
}

function authorText(site: PostSite, author: { name?: string; handle?: string }): string {
  const name = author.name === undefined ? "" : inline(author.name);
  const handle = author.handle === undefined ? "" : handleSpan(site, author.handle);
  if (name === "") return handle;
  return handle === "" ? `**${name}**` : `**${name}** (${handle})`;
}

function quoted(markdown: string): string {
  return markdown
    .split("\n")
    .map((line) => (line === "" ? ">" : `> ${line}`))
    .join("\n");
}

const CUT_SHORT = "Text cut off on the page.";

const COUNTS = [
  ["replies", "reply", "replies"],
  ["reposts", "repost", "reposts"],
  ["likes", "like", "likes"],
  ["views", "view", "views"],
] as const;

function countsLine(counts: NonNullable<PostDetails["counts"]>): string {
  const parts = COUNTS.flatMap(([key, one, many]) => {
    const value = counts[key];
    return value === undefined ? [] : [`${number.format(value)} ${value === 1 ? one : many}`];
  });
  if (parts.length === 0) return "";
  const day = counts.readAt === undefined ? undefined : localDate(counts.readAt);
  return [...parts, ...(day === undefined ? [] : [`counted ${day}`])].join(" · ");
}

function postBlocks(post: PostDetails, options: MarkdownOptions): string[] {
  const blocks: string[] = [];
  const day = post.published === undefined ? undefined : localDate(post.published);
  const byline = [authorText(post.site, post.author), day ?? ""].filter((part) => part !== "").join(" · ");
  if (byline !== "") blocks.push(byline);
  const text = cleanText(post.text ?? "").trim();
  if (text !== "") blocks.push(codeBlock(text));
  if (post.truncated === true) blocks.push(CUT_SHORT);
  if (post.quoted !== undefined) {
    const quote = post.quoted;
    const by = quote.author === undefined ? "" : authorText(post.site, quote.author);
    const link = quote.permalink !== undefined && webAddress(quote.permalink) ? ` · <${linkTarget(quote.permalink, "autolink")}>` : "";
    const inner = [`Quoting ${by === "" ? "a post" : by}${link}`];
    const quotedText = cleanText(quote.text ?? "").trim();
    if (quotedText !== "") inner.push(codeBlock(quotedText));
    if (quote.truncated === true) inner.push(CUT_SHORT);
    blocks.push(quoted(inner.join("\n\n")));
  }
  const replyTo = post.replyTo?.handle === undefined ? "" : handleSpan(post.site, post.replyTo.handle);
  if (replyTo !== "") blocks.push(`Replying to ${replyTo}`);
  const counts = options.counts && post.counts !== undefined ? countsLine(post.counts) : "";
  if (counts !== "") blocks.push(counts);
  return blocks;
}

function articleBlocks(article: ArticleDetails): string[] {
  const facts: string[] = [];
  const authors = (article.authors ?? []).map((name) => field(name, ",")).filter((name) => name !== "");
  if (authors.length > 0) facts.push(`By ${authors.join(", ")}`);
  const publisher = article.publisher === undefined ? "" : field(article.publisher);
  if (publisher !== "") facts.push(publisher);
  const day = article.published === undefined ? undefined : localDate(article.published);
  if (day !== undefined) facts.push(`published ${day}`);
  const blocks = facts.length > 0 ? [atLineStart(facts.join(" · "))] : [];
  const description = article.description === undefined ? "" : lineStart(article.description);
  if (description !== "") blocks.push(description);
  return blocks;
}

function videoBlocks(video: VideoDetails, options: MarkdownOptions): string[] {
  const facts: string[] = [];
  const channel = video.channel === undefined ? "" : field(video.channel);
  if (channel !== "") facts.push(`By ${channel}`);
  if (video.duration !== undefined) facts.push(clockText(video.duration));
  const day = video.published === undefined ? undefined : localDate(video.published);
  if (day !== undefined) facts.push(`published ${day}`);
  const blocks = facts.length > 0 ? [atLineStart(facts.join(" · "))] : [];
  if (options.counts && video.views !== undefined) {
    const read = video.viewsReadAt === undefined ? undefined : localDate(video.viewsReadAt);
    blocks.push([`${number.format(video.views)} ${video.views === 1 ? "view" : "views"}`, ...(read === undefined ? [] : [`counted ${read}`])].join(" · "));
  }
  const description = cleanText(video.description ?? "").trim();
  if (description !== "") blocks.push(codeBlock(description));
  return blocks;
}

function repositoryBlocks(repository: RepositoryDetails, options: MarkdownOptions): string[] {
  const facts = [field(`${repository.owner}/${repository.name}`)];
  const language = repository.language === undefined ? "" : field(repository.language);
  if (language !== "") facts.push(language);
  const license = repository.license === undefined ? "" : field(repository.license);
  if (license !== "") facts.push(`license ${license}`);
  if (repository.archived === true) facts.push("archived");
  if (repository.fork === true) facts.push("fork");
  const blocks = [atLineStart(facts.join(" · "))];
  const description = repository.description === undefined ? "" : lineStart(repository.description);
  if (description !== "") blocks.push(description);
  const topics = (repository.topics ?? []).map((topic) => field(topic, ",")).filter((topic) => topic !== "");
  if (topics.length > 0) blocks.push(`Topics: ${topics.join(", ")}`);
  if (options.counts && (repository.stars !== undefined || repository.forks !== undefined)) blocks.push(starsLine(repository));
  return blocks;
}

function snippetBlocks(snippet: SnippetDetails, options: MarkdownOptions): string[] {
  const files = snippetFileCount(snippet);
  const language = snippet.files?.find((file) => file.language !== undefined)?.language;
  const facts = [
    snippet.owner === undefined ? "" : field(snippet.owner),
    files === 0 ? "" : `${number.format(files)} ${files === 1 ? "file" : "files"}`,
    language === undefined ? "" : field(language),
    snippet.visibility === undefined || snippet.visibility === "public" ? "" : visibilityLabel(snippet.visibility).toLowerCase(),
  ].filter((fact) => fact !== "");
  const blocks = facts.length > 0 ? [atLineStart(facts.join(" · "))] : [];
  const description = snippet.description === undefined ? "" : lineStart(snippet.description);
  if (description !== "") blocks.push(description);
  if (options.counts && (snippet.stars !== undefined || snippet.forks !== undefined)) blocks.push(starsLine(snippet));
  return blocks;
}

function starsLine(details: { stars?: number; forks?: number; countsReadAt?: number }): string {
  const counts: string[] = [];
  if (details.stars !== undefined) counts.push(`${number.format(details.stars)} ${details.stars === 1 ? "star" : "stars"}`);
  if (details.forks !== undefined) counts.push(`${number.format(details.forks)} ${details.forks === 1 ? "fork" : "forks"}`);
  const read = details.countsReadAt === undefined ? undefined : localDate(details.countsReadAt);
  return [...counts, ...(read === undefined ? [] : [`counted ${read}`])].join(" · ");
}

export function infoString(language: string | undefined): string {
  const token = (language ?? "").trim().toLowerCase();
  return /^[a-z0-9][a-z0-9_+#.-]{0,29}$/.test(token) ? token : "text";
}

function snippetText(text: string, snippet: SnippetDetails, options: MarkdownOptions): string[] {
  if (options.text === "none") return [];
  let room = options.text === "excerpt" ? EXCERPT_LENGTH : Infinity;
  const blocks: string[] = [];
  // The files split by the stored text's lines, before cleaning changes any.
  for (const piece of snippetPieces(text, snippet.files ?? [])) {
    if (room <= 0) break;
    if (piece.cut === true) {
      blocks.push(piece.text);
      continue;
    }
    let code = cleanText(piece.text).replace(/^\n+|\n+$/g, "");
    if (code.length > room) {
      const end = code.lastIndexOf("\n", room);
      code = end > 0 ? code.slice(0, end) : code.slice(0, /[\ud800-\udbff]/.test(code.charAt(room - 1)) ? room - 1 : room);
      room = 0;
    } else room -= code.length;
    if (piece.name !== undefined) blocks.push(codeSpan(piece.name));
    if (code !== "") blocks.push(codeBlock(code, markdownFile(piece) ? "text" : infoString(piece.language)));
  }
  if (room === 0 && options.text === "excerpt") blocks.push("The files go on past this excerpt.");
  return blocks;
}

function paperBlocks(paper: PaperDetails): string[] {
  const blocks: string[] = [];
  const authors = (paper.authors ?? []).map((name) => field(authorName(name), ",")).filter((name) => name !== "");
  const more = Math.max(paper.authorCount ?? 0, paper.authors?.length ?? 0) - (paper.authors?.length ?? 0);
  if (authors.length > 0) blocks.push(atLineStart(`By ${authors.join(", ")}${more > 0 ? `, and ${number.format(more)} more` : ""}`));
  const facts: string[] = [];
  const venue = paper.venue === undefined ? "" : field(paper.venue);
  if (venue !== "") facts.push(venue);
  const part = paperPart(paper);
  if (part !== undefined) facts.push(field(part));
  if (paper.date !== undefined) facts.push(`published ${paper.date}`);
  if (facts.length > 0) blocks.push(atLineStart(facts.join(" · ")));
  const ids = [paper.doi === undefined ? undefined : `DOI ${codeSpan(cleanText(paper.doi))}`, paper.arxiv === undefined ? undefined : `arXiv ${codeSpan(cleanText(paper.arxiv))}`].filter((id) => id !== undefined);
  if (ids.length > 0) blocks.push(ids.join(" · "));
  const abstract = cleanText(paper.abstract ?? "").trim();
  if (abstract !== "") blocks.push(codeBlock(abstract));
  return blocks;
}

const CUT_TO_FIT = "Text cut to fit.";

function textOfBlocks(blocks: readonly QuestionBlock[] | undefined): string[] {
  return (blocks ?? []).flatMap((block) => {
    if (block.code === true) {
      const code = cleanText(block.text).replace(/^\n+|\s+$/g, "");
      return code === "" ? [] : [codeBlock(code)];
    }
    const lines = block.text.split("\n").map(lineStart).filter((line) => line !== "");
    return lines.length === 0 ? [] : [lines.join("\n")];
  });
}

function votes(score: number): string {
  return `${number.format(score)} ${Math.abs(score) === 1 ? "vote" : "votes"}`;
}

function questionBlocks(question: QuestionDetails, options: MarkdownOptions): string[] {
  const blocks: string[] = [];
  const facts: string[] = [];
  const author = question.author === undefined ? "" : field(question.author);
  if (author !== "") facts.push(`By ${author}`);
  const day = question.published === undefined ? undefined : localDate(question.published);
  if (day !== undefined) facts.push(`asked ${day}`);
  if (facts.length > 0) blocks.push(atLineStart(facts.join(" · ")));
  const tags = (question.tags ?? []).map((tag) => field(tag, ",")).filter((tag) => tag !== "");
  if (tags.length > 0) blocks.push(`Tags: ${tags.join(", ")}`);
  if (options.counts && (question.answers !== undefined || question.score !== undefined)) {
    const counts: string[] = [];
    if (question.answers !== undefined) counts.push(`${number.format(question.answers)} ${question.answers === 1 ? "answer" : "answers"}`);
    if (question.score !== undefined) counts.push(votes(question.score));
    const read = question.countsReadAt === undefined ? undefined : localDate(question.countsReadAt);
    blocks.push([...counts, ...(read === undefined ? [] : [`counted ${read}`])].join(" · "));
  }
  blocks.push(...textOfBlocks(question.body));
  if (question.truncated === true) blocks.push(CUT_TO_FIT);
  const answer = question.answer;
  if (answer !== undefined) {
    blocks.push(`### ${answerLabel(answer)}`);
    const by: string[] = [];
    const answerer = answer.author === undefined ? "" : field(answer.author);
    if (answerer !== "") by.push(`By ${answerer}`);
    const answered = answer.published === undefined ? undefined : localDate(answer.published);
    if (answered !== undefined) by.push(`answered ${answered}`);
    if (options.counts && answer.score !== undefined) by.push(votes(answer.score));
    if (by.length > 0) blocks.push(atLineStart(by.join(" · ")));
    blocks.push(...textOfBlocks(answer.body));
    if (answer.truncated === true) blocks.push(CUT_TO_FIT);
  }
  return blocks;
}

function discussionBlocks(thread: DiscussionDetails, options: MarkdownOptions): string[] {
  const blocks: string[] = [];
  const facts: string[] = [];
  const author = thread.author === undefined ? "" : field(thread.author);
  if (author !== "") facts.push(`By ${author}`);
  const day = thread.published === undefined ? undefined : localDate(thread.published);
  if (day !== undefined) facts.push(`posted ${day}`);
  if (facts.length > 0) blocks.push(atLineStart(facts.join(" · ")));
  const forum = thread.forum === undefined ? "" : field(thread.forum);
  if (forum !== "") blocks.push(`Forum: ${forum}`);
  const tags = (thread.tags ?? []).map((tag) => field(tag, ",")).filter((tag) => tag !== "");
  if (tags.length > 0) blocks.push(`Tags: ${tags.join(", ")}`);
  if (thread.linkHost !== undefined) blocks.push(`Links to ${field(thread.linkHost)}`);
  if (options.counts && (thread.comments !== undefined || thread.score !== undefined)) {
    const counts: string[] = [];
    if (thread.comments !== undefined) counts.push(`${number.format(thread.comments)} ${thread.comments === 1 ? "comment" : "comments"}`);
    if (thread.score !== undefined) counts.push(`${number.format(thread.score)} ${Math.abs(thread.score) === 1 ? "point" : "points"}`);
    const read = thread.countsReadAt === undefined ? undefined : localDate(thread.countsReadAt);
    blocks.push([...counts, ...(read === undefined ? [] : [`counted ${read}`])].join(" · "));
  }
  blocks.push(...textOfBlocks(thread.body));
  if (thread.truncated === true) blocks.push(CUT_TO_FIT);
  return blocks;
}

function names(list: readonly string[] | undefined): string {
  return (list ?? []).map((name) => field(name, ",")).filter((name) => name !== "").join(", ");
}

function ratingLine(rating: MediaRating, readAt: number | undefined): string {
  const read = readAt === undefined ? undefined : localDate(readAt);
  return [`Rated ${number.format(rating.value)} of ${number.format(rating.best)}`, ...(rating.count === undefined ? [] : [`${number.format(rating.count)} ${rating.count === 1 ? "rating" : "ratings"}`]), ...(read === undefined ? [] : [`read ${read}`])].join(" · ");
}

function mediaBlocks(work: MediaDetails, options: MarkdownOptions): string[] {
  const blocks: string[] = [];
  const kind = [kindLabel(work)];
  if (work.type === "movie" && work.kind === "episode" && work.series !== undefined) kind.push(field(work.series));
  if (work.type === "podcast" && work.show !== undefined) kind.push(field(work.show));
  const place = work.type === "movie" || work.type === "podcast" ? episodeText(work.season, work.episode) : undefined;
  if (place !== undefined) kind.push(place);
  if (work.type === "music" && work.album !== undefined) kind.push(`from ${field(work.album)}`);
  blocks.push(atLineStart(kind.join(" · ")));
  const people = work.type === "book" ? names(work.authors) : work.type === "movie" ? names(work.directors) : work.type === "podcast" ? names(work.hosts) : names(work.artists);
  if (people !== "") blocks.push(atLineStart(`${work.type === "movie" ? "Directed by" : work.type === "podcast" ? "Hosted by" : "By"} ${people}`));
  const facts: string[] = [];
  const add = (text: string | undefined) => {
    const shown = text === undefined ? "" : field(text);
    if (shown !== "") facts.push(shown);
  };
  if (work.type === "book") [work.publisher, work.format, work.edition].forEach(add);
  if (work.type === "music") add(work.label);
  if (work.date !== undefined) facts.push(`${work.type === "book" || work.type === "podcast" ? "published" : "released"} ${work.date}`);
  if (work.type === "movie" && work.runtime !== undefined) facts.push(durationText({ minutes: work.runtime }));
  if (work.type === "movie") add(work.contentRating);
  if (work.type === "podcast" && work.duration !== undefined) facts.push(durationText({ minutes: secondsMinutes(work.duration) }));
  if (work.type === "music" && work.duration !== undefined) facts.push(clockText(work.duration));
  if (work.type === "music" && work.trackCount !== undefined) facts.push(`${number.format(work.trackCount)} ${work.trackCount === 1 ? "track" : "tracks"}`);
  if (facts.length > 0) blocks.push(atLineStart(facts.join(" · ")));
  if (work.type === "book" && work.series !== undefined) blocks.push(`Series: ${field(work.series)}${work.position === undefined ? "" : `, #${field(work.position)}`}`);
  if (work.type === "movie" && names(work.cast) !== "") blocks.push(`Cast: ${names(work.cast)}`);
  if (work.type !== "podcast" && names(work.genres) !== "") blocks.push(`Genres: ${names(work.genres)}`);
  if (work.type === "book") {
    const ids = [work.isbn === undefined ? undefined : `ISBN ${codeSpan(work.isbn)}`, work.pages === undefined ? undefined : `${number.format(work.pages)} pages`].filter((id) => id !== undefined);
    if (ids.length > 0) blocks.push(ids.join(" · "));
  }
  if (options.counts && (work.type === "book" || work.type === "movie") && work.rating !== undefined) blocks.push(ratingLine(work.rating, work.ratingReadAt));
  if (work.type === "music" && work.tracks !== undefined && work.tracks.length > 0) {
    const tracks = work.tracks.map((track, i) => `${i + 1}. ${lineStart(track) || codeSpan(" ")}`);
    blocks.push(tracks.join("\n"));
  }
  const description = work.type === "music" ? "" : cleanText(work.description ?? "").trim();
  if (description !== "") blocks.push(codeBlock(description));
  return blocks;
}

function amountWithCode(amount: number, currency: string): string | undefined {
  try {
    const digits = new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
    return `${new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(amount)} ${inline(currency.toUpperCase())}`;
  } catch {
    return undefined;
  }
}

function wallParts(time: string): { day: string; clock?: string; offset?: string } {
  const match = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2})(Z|[+-]\d{2}:\d{2})?)?$/.exec(time);
  if (match === null) return { day: time };
  const [, day, clock, zone] = match as unknown as [string, string, string | undefined, string | undefined];
  const offset = zone === undefined ? undefined : offsetText(zone === "Z" ? 0 : (zone.startsWith("-") ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4, 6))));
  return { day, ...(clock !== undefined && { clock }), ...(offset !== undefined && { offset }) };
}

function eventWhenText(event: EventDetails): string {
  const start = wallParts(event.start);
  const end = event.end === undefined ? undefined : wallParts(event.end);
  const at = (part: { day: string; clock?: string }, day: boolean) => [day ? part.day : undefined, part.clock].filter((piece) => piece !== undefined).join(" ");
  if (end === undefined) return [at(start, true), start.offset].filter((piece) => piece !== undefined).join(" ");
  const sameDay = end.day === start.day && end.clock !== undefined;
  const startText = [at(start, true), start.offset !== end.offset ? start.offset : undefined].filter((piece) => piece !== undefined).join(" ");
  return `${startText}${sameDay ? "–" : " – "}${[at(end, !sameDay), end.offset].filter((piece) => piece !== undefined).join(" ")}`;
}

function areaField(area: { locality?: string | undefined; region?: string | undefined; country?: string | undefined }): string {
  return [area.locality, area.region, area.country].map((part) => (part === undefined ? "" : field(part, ","))).filter((part) => part !== "").join(", ");
}

function amountField(amount: number, currency: string | undefined): string {
  return (currency === undefined ? undefined : amountWithCode(amount, currency)) ?? number.format(amount);
}

function eventBlocks(event: EventDetails): string[] {
  const blocks = [["Event", statusLabel(event.status)].filter((part) => part !== undefined).join(" · "), atLineStart(eventWhenText(event))];
  const where = [event.venue === undefined ? "" : field(event.venue), areaField(event), event.attendance === undefined ? "" : attendanceLabel(event.attendance)].filter((part) => part !== "");
  if (where.length > 0) blocks.push(atLineStart(where.join(" · ")));
  if (event.organizer !== undefined && field(event.organizer) !== "") blocks.push(atLineStart(`Organized by ${field(event.organizer)}`));
  if (names(event.performers) !== "") blocks.push(`With ${names(event.performers)}`);
  if (event.price !== undefined) {
    const { min, max, currency } = event.price;
    const low = min === 0 ? "free" : amountField(min, currency);
    const price = max === undefined || max === min ? low : `${low} to ${amountField(max, currency)}`;
    const read = event.priceReadAt === undefined ? undefined : localDate(event.priceReadAt);
    blocks.push([`Tickets: ${price}`, ...(read === undefined ? [] : [`price read ${read}`])].join(" · "));
  }
  const description = cleanText(event.description ?? "").trim();
  if (description !== "") blocks.push(codeBlock(description));
  return blocks;
}

function placeBlocks(place: PlaceDetails, options: MarkdownOptions): string[] {
  const blocks = [placeKindLabel(place.kind)];
  const address = [place.street === undefined ? "" : field(place.street, ","), [place.locality, [place.region, place.postalCode].filter((part) => part !== undefined).join(" ") || undefined, place.country].map((part) => (part === undefined ? "" : field(part, ","))).filter((part) => part !== "").join(", ")].filter((part) => part !== "");
  if (address.length > 0) blocks.push(atLineStart(address.join(", ")));
  if (place.phone !== undefined && field(place.phone) !== "") blocks.push(`Phone: ${field(place.phone)}`);
  const facts = [names(place.cuisines) === "" ? undefined : `Cuisines: ${names(place.cuisines)}`, place.priceRange === undefined || field(place.priceRange) === "" ? undefined : `Price range: ${field(place.priceRange)}`].filter((part) => part !== undefined);
  if (facts.length > 0) blocks.push(facts.join(" · "));
  if (place.hours !== undefined && place.hours.length > 0) blocks.push(`Hours: ${hoursRows(place.hours, (time) => time).map((row) => `${row.days} ${row.hours}`).join("; ")}`);
  if (options.counts && place.rating !== undefined) blocks.push(ratingLine(place.rating, place.ratingReadAt));
  return blocks;
}

function appBlocks(app: AppDetails, options: MarkdownOptions): string[] {
  const blocks = [[app.kind === "game" ? "Game" : "App", app.category === undefined || app.category === "Game" ? "" : field(app.category)].filter((part) => part !== "").join(" · ")];
  const people = [app.developer === undefined || field(app.developer) === "" ? undefined : `By ${field(app.developer)}`, app.publisher === undefined || field(app.publisher) === "" ? undefined : `published by ${field(app.publisher)}`].filter((part) => part !== undefined);
  if (people.length > 0) blocks.push(atLineStart(people.join(" · ")));
  const read = app.priceReadAt === undefined || app.price === undefined ? undefined : localDate(app.priceReadAt);
  const facts = [names(app.platforms), app.price === undefined ? "" : app.price === 0 ? "free" : amountField(app.price, app.currency), read === undefined ? "" : `price read ${read}`, app.version === undefined ? "" : `version ${field(app.version)}`, app.released === undefined ? "" : `released ${app.released}`, app.contentRating === undefined ? "" : field(app.contentRating)].filter((part) => part !== "");
  if (facts.length > 0) blocks.push(atLineStart(facts.join(" · ")));
  if (names(app.genres) !== "") blocks.push(`Genres: ${names(app.genres)}`);
  if (options.counts && app.rating !== undefined) blocks.push(ratingLine(app.rating, app.ratingReadAt));
  const description = cleanText(app.description ?? "").trim();
  if (description !== "") blocks.push(codeBlock(description));
  return blocks;
}

function jobBlocks(job: JobDetails): string[] {
  const blocks = [["Job", job.organization === undefined ? "" : field(job.organization), jobClosed(job) ? "closed" : ""].filter((part) => part !== "").join(" · ")];
  const places = [...(job.locations ?? []).map(areaField).filter((place) => place !== ""), ...(job.remote === true ? [`remote${names(job.remoteAreas) === "" ? "" : ` (${names(job.remoteAreas)})`}`] : [])];
  if (places.length > 0) blocks.push(atLineStart(places.join("; ")));
  const facts = [job.employment === undefined || job.employment.length === 0 ? undefined : employmentText(job.employment)].filter((part) => part !== undefined);
  if (job.salary !== undefined) {
    const { min, max, currency, unit } = job.salary;
    const range = min !== undefined && max !== undefined ? (min === max ? amountField(min, currency) : `${amountField(min, currency)} to ${amountField(max, currency)}`) : min !== undefined ? `from ${amountField(min, currency)}` : max !== undefined ? `up to ${amountField(max, currency)}` : undefined;
    const read = job.salaryReadAt === undefined ? undefined : localDate(job.salaryReadAt);
    if (range !== undefined) facts.push([`${range}${unit === undefined ? "" : ` per ${unit}`}`, ...(read === undefined ? [] : [`pay read ${read}`])].join(" · "));
  }
  if (facts.length > 0) blocks.push(atLineStart(facts.join(" · ")));
  const dates = [job.posted === undefined ? undefined : `posted ${job.posted}`, job.validThrough === undefined ? undefined : `closes ${eventWhenText({ type: "event", start: job.validThrough })}`].filter((part) => part !== undefined);
  if (dates.length > 0) blocks.push(dates.join(" · "));
  const description = cleanText(job.description ?? "").trim();
  if (description !== "") blocks.push(codeBlock(description));
  return blocks;
}

function productBlocks(product: ProductDetails): string[] {
  const facts: string[] = [];
  let price: string | undefined;
  if (product.price !== undefined) price = (product.currency === undefined ? undefined : amountWithCode(product.price.amount, product.currency)) ?? field(product.price.text);
  else if (product.lowPrice !== undefined && product.highPrice !== undefined && product.currency !== undefined) {
    const [low, high] = [amountWithCode(product.lowPrice, product.currency), amountWithCode(product.highPrice, product.currency)];
    if (low !== undefined && high !== undefined) price = `${low} to ${high}`;
  }
  if (price !== undefined && price !== "") facts.push(price);
  const availability = product.availability === undefined ? undefined : AVAILABILITY_LABELS[product.availability];
  if (availability !== undefined) facts.push(availability);
  const brand = product.brand === undefined ? "" : field(product.brand);
  if (brand !== "") facts.push(brand);
  if (product.rating !== undefined) {
    const { value, count } = product.rating;
    facts.push(`rated ${new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).format(value)} of 5`);
    if (count !== undefined) facts.push(`${number.format(count)} ${count === 1 ? "rating" : "ratings"}`);
  }
  const read = product.priceReadAt === undefined || price === undefined ? undefined : localDate(product.priceReadAt);
  if (read !== undefined) facts.push(`price read ${read}`);
  return facts.length > 0 ? [atLineStart(facts.join(" · "))] : [];
}

export function recipeBlocks(details: RecipeDetails, level: number): string[] {
  const blocks: string[] = [];
  const heading = "#".repeat(level);
  const authors = (details.authors ?? []).map((name) => field(name, ",")).filter((name) => name !== "");
  if (authors.length > 0) blocks.push(`By ${authors.join(", ")}`);
  const facts = (
    [
      ["Yield", details.yield],
      ["Prep", details.prep === undefined ? undefined : durationText(details.prep)],
      ["Cook", details.cook === undefined ? undefined : durationText(details.cook)],
      ["Total", details.total === undefined ? undefined : durationText(details.total)],
    ] as const
  ).flatMap(([label, value]) => {
    const shown = value === undefined ? "" : field(value);
    return shown === "" ? [] : [`${label}: ${shown}`];
  });
  if (facts.length > 0) blocks.push(facts.join(" · "));
  const description = details.description === undefined ? "" : lineStart(details.description);
  if (description !== "") blocks.push(description);
  const ingredients = (details.ingredients ?? []).map(lineStart).filter((line) => line !== "");
  if (ingredients.length > 0) blocks.push(`${heading} Ingredients`, ingredients.map((line) => `- ${line}`).join("\n"));
  const groups = stepGroups(details).flatMap((group) => {
    const steps = group.steps.flatMap((step, i) => {
      const shown = lineStart(step);
      return shown === "" ? [] : [`${group.start + i + 1}. ${shown}`];
    });
    return steps.length === 0 ? [] : [{ name: group.name === undefined ? "" : inline(group.name), steps }];
  });
  if (groups.length > 0) {
    blocks.push(`${heading} Steps`);
    for (const group of groups) {
      if (group.name !== "") blocks.push(`${heading}# ${group.name}`);
      blocks.push(group.steps.join("\n"));
    }
  }
  return blocks;
}

function detailsBlocks(details: BookmarkDetails, options: MarkdownOptions): string[] {
  switch (details.type) {
    case "post":
      return postBlocks(details, options);
    case "article":
      return articleBlocks(details);
    case "recipe":
      return recipeBlocks(details, 3);
    case "product":
      return productBlocks(details);
    case "video":
      return videoBlocks(details, options);
    case "repository":
      return repositoryBlocks(details, options);
    case "snippet":
      return snippetBlocks(details, options);
    case "paper":
      return paperBlocks(details);
    case "question":
      return questionBlocks(details, options);
    case "discussion":
      return discussionBlocks(details, options);
    case "book":
    case "movie":
    case "podcast":
    case "music":
      return mediaBlocks(details, options);
    case "event":
      return eventBlocks(details);
    case "place":
      return placeBlocks(details, options);
    case "app":
      return appBlocks(details, options);
    case "job":
      return jobBlocks(details);
  }
}

function postLine(entry: MarkdownEntry): string {
  const post = postOf(entry);
  if (post === undefined) return `- [${inline(entry.title) || inline(entry.address)}](${linkTarget(entry.address, "inline")})`;
  const day = post.published === undefined ? undefined : localDate(post.published);
  const author = handleSpan(post.site, post.author.handle) || (post.author.name === undefined ? "" : inline(post.author.name));
  const text = inline(excerpt(post.text ?? "", POST_LINE_LENGTH));
  const head = [author, day === undefined ? "" : `(${day})`].filter((part) => part !== "").join(" ");
  return `- ${head}${text === "" ? "" : `${head === "" ? "" : ": "}${text}`} <${linkTarget(linkOf(entry), "autolink")}>`;
}

function sectionHead(entry: MarkdownEntry, options: MarkdownOptions): string {
  const blocks = [`## ${inline(headingText(entry)) || inline(entry.address)}`, `<${linkTarget(linkOf(entry), "autolink")}>`];
  const meta = [lineStart(site(entry.address))];
  const saved = options.saved ? localDate(entry.createdAt) : undefined;
  if (saved !== undefined) meta.push(`saved ${saved}`);
  const tags = options.tags ? entry.tags.filter((tag) => cleanText(tag).trim() !== "") : [];
  const paths = options.collections ? entry.collections.filter((path) => path.some((name) => cleanText(name).trim() !== "")) : [];
  if (tags.length > 0) meta.push(`tags: ${tags.map((tag) => field(tag, ",")).join(", ")}`);
  if (paths.length > 0) meta.push(`collections: ${paths.map(pathField).join("; ")}`);
  blocks.push(meta.join(" · "));
  const notes = options.notes ? cleanText(entry.notes).trim() : "";
  if (notes !== "") blocks.push(notes.split("\n").map((line) => (line.trim() === "" ? ">" : `> ${lineStart(line)}`)).join("\n"));
  return blocks.join("\n\n");
}

function ownText(details: BookmarkDetails | undefined): string | undefined {
  switch (details?.type) {
    case "video":
      return details.description;
    case "paper":
      return details.abstract;
    case "question":
      return `${blocksText(details.body)}\n${blocksText(details.answer?.body)}`;
    case "discussion":
      return blocksText(details.body);
    case "book":
    case "movie":
    case "podcast":
    case "event":
    case "app":
    case "job":
      return details.description;
    default:
      return undefined;
  }
}

function textBlock(text: string, options: MarkdownOptions): string {
  const shown = options.text === "full" ? cleanText(text).trim() : options.text === "excerpt" ? excerpt(text) : "";
  return shown === "" ? "" : codeBlock(shown);
}

/**
 * The document in parts, whose concatenation is the document. Entries with the
 * same page text share one part, so a document longer than a string can hold
 * still has parts.
 */
export function markdownParts(entries: readonly MarkdownEntry[], options: MarkdownOptions, context: { list?: MarkdownList | undefined; now: number }): string[] {
  const builder = new MarkdownBuilder(entries.length, options, context);
  for (const entry of entries) builder.add(entry);
  return builder.finish();
}

/**
 * Builds the parts one entry at a time, so a caller can pause between entries.
 * `ends` holds, after each entry, the number of parts so far.
 */
export class MarkdownBuilder {
  readonly parts: string[];
  readonly ends: number[] = [];
  readonly #options: MarkdownOptions;
  readonly #blocks = new Map<string, string>();

  constructor(count: number, options: MarkdownOptions, context: { list?: MarkdownList | undefined; now: number }) {
    this.parts = [header(count, context.list, context.now)];
    this.#options = options;
  }

  add(entry: MarkdownEntry): void {
    const { parts } = this;
    const options = this.#options;
    const first = this.ends.length === 0;
    if (options.layout === "links") {
      parts.push(`${first ? "\n\n" : "\n"}- [${inline(entry.title) || inline(entry.address)}](${linkTarget(entry.address, "inline")})`);
    } else if (options.layout === "posts") {
      parts.push(`${first ? "\n\n" : "\n"}${postLine(entry)}`);
    } else {
      parts.push(`\n\n${sectionHead(entry, options)}`);
      // A "Page text:" line after the details also ends a recipe's list, which would take an indented code block as its own.
      const details = options.details && entry.details !== undefined ? detailsBlocks(entry.details, options) : [];
      if (details.length > 0) parts.push(`\n\n${details.join("\n\n")}`);
      // The page text can be what the details already hold, such as a video's description or a paper's abstract.
      const squash = (text: string) => cleanText(text).replace(/\s+/g, " ").trim();
      const own = ownText(entry.details);
      const described = details.length > 0 && squash(entry.text) !== "" && squash(entry.text) === squash(own ?? "");
      if (entry.details?.type === "snippet") {
        const files = snippetText(entry.text, entry.details, options);
        if (files.length > 0) parts.push(`\n\n${files.join("\n\n")}`);
        this.ends.push(parts.length);
        return;
      }
      let block = described ? "" : this.#blocks.get(entry.text);
      if (block === undefined) {
        block = textBlock(entry.text, options);
        this.#blocks.set(entry.text, block);
      }
      if (block !== "") parts.push(details.length > 0 ? "\n\nPage text:\n\n" : "\n\n", block);
    }
    this.ends.push(parts.length);
  }

  finish(): string[] {
    this.parts.push("\n");
    return this.parts;
  }
}

export function partsLength(parts: readonly string[]): number {
  let length = 0;
  for (const part of parts) length += part.length;
  return length;
}

/**
 * The start of a document of `count` entries for a preview: the first `first`
 * entries, at most `characters` characters, and a line that says what it leaves
 * out. `parts` and `ends` come from `MarkdownBuilder` and may hold only the
 * first entries.
 */
export function documentPreview(parts: readonly string[], ends: readonly number[], count: number, first: number, characters: number): { text: string; more: string | undefined } {
  const whole = ends.length === count;
  const shown = Math.min(first, ends.length);
  const upto = whole && shown === count ? parts.length : (ends[shown - 1] ?? 1);
  let text = "";
  for (let index = 0; index < upto; index++) {
    const part = parts[index] as string;
    if (text.length + part.length > characters) {
      let cut = characters - text.length;
      if (/[\uD800-\uDBFF]/.test(part.charAt(cut - 1))) cut--;
      text += part.slice(0, cut);
      if (whole) return { text, more: `and ${number.format(partsLength(parts) - text.length)} more characters` };
      const done = ends.filter((end) => end <= index).length;
      return { text, more: `and ${number.format(count - done)} more` };
    }
    text += part;
  }
  return { text, more: shown < count ? `and ${number.format(count - shown)} more` : undefined };
}

export function markdownDocument(entries: readonly MarkdownEntry[], options: MarkdownOptions, context: { list?: MarkdownList | undefined; now: number }): string {
  return markdownParts(entries, options, context).join("");
}

export function tickedOrder<T extends { id: string; createdAt: number }>(entries: readonly T[], shown: ReadonlyMap<string, number>): T[] {
  return entries.toSorted((a, b) => {
    const [at, bt] = [shown.get(a.id), shown.get(b.id)];
    if (at !== undefined || bt !== undefined) return (at ?? Infinity) - (bt ?? Infinity);
    return b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
}

export function sizeText(characters: number): string {
  return `${number.format(characters)} ${characters === 1 ? "character" : "characters"} · ${tokensText(characters)}`;
}

export function countText(entries: readonly { details?: BookmarkDetails | undefined }[]): string {
  const posts = entries.length > 0 && entries.every((entry) => entry.details?.type === "post");
  return `${number.format(entries.length)} ${posts ? (entries.length === 1 ? "post" : "posts") : entries.length === 1 ? "bookmark" : "bookmarks"}`;
}

export function tokensText(characters: number): string {
  const tokens = Math.ceil(characters / 4);
  return `about ${number.format(tokens)} ${tokens === 1 ? "token" : "tokens"}`;
}

export function entryName(entry: MarkdownEntry): string {
  return cleanText(headingText(entry)).replace(/\s+/g, " ").trim() || entry.address;
}

export function copiedText(entries: readonly MarkdownEntry[], characters: number): string {
  const [only] = entries;
  const what = entries.length === 1 && only !== undefined ? quotedTitle(entryName(only)) : countText(entries);
  return `Copied ${what} · ${tokensText(characters)}`;
}

export function downloadedText(name: string): string {
  return `Downloaded ${name}`;
}

export function markdownFileName(now: number): string {
  return `bkmrk-${localDate(now) ?? "export"}.md`;
}
