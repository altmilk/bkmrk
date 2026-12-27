// Runs each reader the capture reader consults again on the same document,
// with its verdict and why. The store build's readers take no trace, so this
// calls their exported functions one by one.
import { isProbablyReaderable } from "@mozilla/readability";
import { ReadBudget } from "@bkmrk/core/schema-details";
import { discussionHint } from "../lib/discussion-hints.ts";
import { DETAILS_BUDGET_MS } from "../lib/page-details.ts";
import { LIMITS, readPage } from "../lib/page-reader.ts";
import { paperHint } from "../lib/paper-hints.ts";
import { readNamedPost } from "../lib/posts/index.ts";
import { questionHint, stackExchangeQuestion } from "../lib/question-markup.ts";
import { repositoryHint } from "../lib/repository-hints.ts";
import { snippetHint } from "../lib/snippet-hints.ts";
import { videoHint } from "../lib/video-hints.ts";
import type { TraceLine } from "./protocol.ts";
import { traceTypes } from "./type-trace.ts";

export interface CaptureOutcome {
  text: string;
  article: boolean;
  details: unknown;
  unrecognized: boolean;
  posts: number;
  repeated: boolean;
}

const budget = () => new ReadBudget(() => performance.now(), performance.now() + DETAILS_BUDGET_MS);

const count = (value: number) => value.toLocaleString("en-US");

function jsonLdTypes(value: unknown, into: Set<string>, depth = 0): void {
  if (depth > 3 || typeof value !== "object" || value === null) return;
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 50)) jsonLdTypes(item, into, depth + 1);
    return;
  }
  const record = value as Record<string, unknown>;
  const type = record["@type"];
  for (const name of Array.isArray(type) ? type : [type]) if (typeof name === "string") into.add(name);
  if (record["@graph"] !== undefined) jsonLdTypes(record["@graph"], into, depth + 1);
}

function markupTypes(document: Document, selector: string, attribute: string): string[] {
  const types = new Set<string>();
  for (const element of document.querySelectorAll(selector)) {
    for (const value of (element.getAttribute(attribute) ?? "").split(/\s+/)) {
      const name = value.replace(/\/+$/, "").split(/[/:#]/).pop();
      if (name) types.add(name);
    }
    if (types.size >= 20) break;
  }
  return [...types];
}

export function traceReaders(document: Document, address: string, outcome: CaptureOutcome): TraceLine[] {
  const lines: TraceLine[] = [];
  const line = (reader: string, verdict: TraceLine["verdict"], reason: string) => lines.push({ reader, verdict, reason });
  const attempt = <T>(reader: string, body: () => T): T | undefined => {
    try {
      return body();
    } catch (error) {
      line(reader, "error", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
      return undefined;
    }
  };

  const elements = document.getElementsByTagName("*").length;
  const length = (document.body?.textContent ?? "").length;
  if (elements > LIMITS.elements) line("limits", "rejected", `${count(elements)} elements, over the limit of ${count(LIMITS.elements)}`);
  else if (length > LIMITS.length) line("limits", "rejected", `${count(length)} characters of text, over the limit of ${count(LIMITS.length)}`);
  else line("limits", "accepted", `${count(elements)} elements and ${count(length)} characters of text`);

  const repository = attempt("repositoryHint", () => repositoryHint(document, address, budget()));
  if (repository !== undefined) line("repositoryHint", "accepted", `repository ${repository.details.owner}/${repository.details.name}${repository.readme !== undefined ? ", README found" : ", no README"}${repository.anyHost === true ? ", markers read on any host" : ""}`);
  else if (!lines.some((each) => each.reader === "repositoryHint")) line("repositoryHint", "rejected", "not a code host's repository home");

  const readme = repository?.readme;
  const type = (outcome.details as { type?: unknown } | undefined)?.type;
  const snippet = readme === undefined ? attempt("snippetHint", () => snippetHint(document, address, budget())) : undefined;
  if (snippet !== undefined) {
    const names = (snippet.details.files ?? []).map((file) => file.name).slice(0, 5);
    line("snippetHint", "accepted", `snippet${snippet.details.owner !== undefined ? ` by ${snippet.details.owner}` : ""}, ${snippet.files.length} files${names.length > 0 ? ` (${names.join(", ")})` : ""}${type === "snippet" ? "" : `; the page reads as ${typeof type === "string" ? type : "nothing"}, so the whole page's text stands`}`);
  } else if (readme !== undefined) line("snippetHint", "skipped", "a repository's README stands in for the page");
  else if (!lines.some((each) => each.reader === "snippetHint")) line("snippetHint", "rejected", "not a gist's, a GitLab snippet's, or a paste's own page");
  const files = type === "snippet" ? snippet?.files : undefined;
  const content = readme ?? files;
  const standIn = readme !== undefined ? "the README" : "the snippet's files";
  // `readPage` reads the README or the files alone when they give text, else the whole page, so such a read differs from the whole page's.
  const page = attempt("readPage", () => readPage(document, LIMITS, undefined, content));
  const whole = content === undefined ? page : attempt("readPage", () => readPage(document));
  const readmeUsed = content !== undefined && page !== undefined && whole !== undefined && page.text !== whole.text;
  const readerable = attempt("readability", () => isProbablyReaderable(document));
  if (readmeUsed) line("readability", "skipped", `${standIn} stand${readme !== undefined ? "s" : ""} in for the page`);
  else if (page?.article === true) line("readability", "accepted", `found an article, ${count(page.text.length)} characters`);
  else if (readerable === false) line("readability", "rejected", "isProbablyReaderable says the page isn't an article");
  else if (readerable === true) line("readability", "rejected", "found no article with text, or the page's nesting or the time limit kept it from reading");
  if (page !== undefined) {
    if (readmeUsed) line("fallbackText", "accepted", `read ${standIn} alone, ${count(page.text.length)} characters`);
    else if (page.article) line("fallbackText", "skipped", "Readability found an article");
    else if (page.text !== "") line("fallbackText", "accepted", `read the page's shown text, ${count(page.text.length)} characters`);
    else line("fallbackText", "rejected", "gave no text: fewer than three words or ten letters, or over the element, length, or time limits");
  }

  const scripts = document.querySelectorAll('script[type="application/ld+json"]');
  const ldTypes = new Set<string>();
  let parsed = 0;
  for (const script of [...scripts].slice(0, 50)) {
    try {
      jsonLdTypes(JSON.parse(script.textContent ?? ""), ldTypes);
      parsed++;
    } catch {
      // A script that doesn't parse adds no types.
    }
  }
  if (scripts.length === 0) line("jsonLd", "rejected", "no JSON-LD scripts");
  else if (ldTypes.size === 0) line("jsonLd", "rejected", `${scripts.length} scripts, ${parsed} parse, no types`);
  else line("jsonLd", "accepted", `${scripts.length} scripts, types ${[...ldTypes].slice(0, 20).join(", ")}`);
  const microdata = markupTypes(document, "[itemscope][itemtype]", "itemtype");
  line("microdata", microdata.length > 0 ? "accepted" : "rejected", microdata.length > 0 ? `types ${microdata.join(", ")}` : "no items");
  const rdfa = markupTypes(document, "[typeof]", "typeof");
  line("rdfa", rdfa.length > 0 ? "accepted" : "rejected", rdfa.length > 0 ? `types ${rdfa.join(", ")}` : "no items");
  const ogType = document.querySelector('meta[property="og:type"]')?.getAttribute("content");
  const citations = document.querySelectorAll('meta[name^="citation_" i]').length;
  const meta = [...(ogType ? [`og:type ${ogType}`] : []), ...(citations > 0 ? [`${citations} citation tags`] : [])];
  line("meta", meta.length > 0 ? "accepted" : "rejected", meta.length > 0 ? meta.join(", ") : "no og:type or citation tags");

  const video = attempt("videoHint", () => videoHint(document, address, budget()));
  if (video !== undefined) line("videoHint", "accepted", `video "${video.name}"${video.details.channel !== undefined ? ` by ${video.details.channel}` : ""}`);
  else if (!lines.some((each) => each.reader === "videoHint")) line("videoHint", "rejected", "not a YouTube watch page, or the page shows none of the elements the hint reads");
  const paper = attempt("paperHint", () => paperHint(document, address, budget()));
  if (paper !== undefined) line("paperHint", "accepted", `arXiv ${paper.arxiv}${paper.abstract !== undefined ? ", abstract shown" : ", no abstract"}`);
  else if (!lines.some((each) => each.reader === "paperHint")) line("paperHint", "rejected", "not an arXiv abstract page");
  if (stackExchangeQuestion(address) === undefined) line("questionHint", "skipped", "not a Stack Exchange question's address");
  else {
    const question = attempt("questionHint", () => questionHint(document, address, budget()));
    if (question !== undefined) line("questionHint", "accepted", `question shown${question.tags.length > 0 ? `, tags ${question.tags.join(", ")}` : ""}`);
    else if (!lines.some((each) => each.reader === "questionHint")) line("questionHint", "rejected", "the page shows no question for the address's id");
  }
  const discussion = attempt("discussionHint", () => discussionHint(document, address, budget()));
  if (discussion !== undefined) line("discussionHint", "accepted", `thread${discussion.forum !== undefined ? ` on ${discussion.forum}` : ""}${discussion.comments !== undefined ? `, ${count(discussion.comments)} comments` : ""}`);
  else if (!lines.some((each) => each.reader === "discussionHint")) line("discussionHint", "rejected", "not a link aggregator's item page");
  const named = attempt("readNamedPost", () => readNamedPost(document, address));
  if (named !== undefined) {
    if (named === "none") line("readNamedPost", "skipped", "the address names no post");
    else if ("post" in named) line("readNamedPost", "accepted", `post by @${named.post.author.handle}`);
    else line("readNamedPost", "rejected", `a ${named.missed} post's address, but the page shows no such post`);
  }

  if (typeof type === "string") line("readDetails", "accepted", `type ${type}`);
  else line("readDetails", "rejected", outcome.unrecognized ? "no typed details; the page is a post's own page and no post was found" : "no typed details");
  lines.push(...traceTypes(document, address, outcome.article, outcome.details));
  if (page !== undefined) {
    if (outcome.text !== page.text) line("detailsPageText", "accepted", `the stored text comes from the ${typeof type === "string" ? type : "page"}'s details, ${count(outcome.text.length)} characters`);
    else line("detailsPageText", "skipped", "the page's text stands");
  }
  if (outcome.posts > 0) line("shownPosts", "accepted", `${count(outcome.posts)} posts${outcome.repeated ? ", blocks repeat" : ""}`);
  else line("shownPosts", outcome.repeated ? "accepted" : "rejected", outcome.repeated ? "no posts, but blocks repeat as posts do" : "no posts");
  return lines;
}
