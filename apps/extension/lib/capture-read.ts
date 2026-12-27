// The capture reader, which `entrypoints/capture.ts` installs in the saved
// tab. It reads only when the document's address normalizes to the address it
// was given, so a tab that navigated since the save gives up nothing.
import { checkPattern, type PostPattern } from "@bkmrk/core/patterns";
import { normalizeAddress } from "@bkmrk/core/address";
import { ReadBudget } from "@bkmrk/core/schema-details";
import type { SnippetDetails } from "@bkmrk/core/details";
import { detailsPageText, withLinkLine } from "@bkmrk/core/page-text";
import type { CapturePart } from "./capture-reader.ts";
import { discussionLink } from "./discussion-hints.ts";
import { DETAILS_BUDGET_MS, readDetails } from "./page-details.ts";
import { LIMITS, readPage, type ReadLimits } from "./page-reader.ts";
import { namedPatternPost, repeatsBlocks, shownPosts } from "./post-patterns.ts";
import { rootOf } from "./posts/dom.ts";
import { readNamedPost } from "./posts/index.ts";
import type { PageCapture, PageDetailsCapture, PagePostsCapture } from "./protocol.ts";
import { stackExchangeQuestion } from "./question-markup.ts";
import { repositoryHint, type RepositoryHint } from "./repository-hints.ts";
import { snippetHint, type SnippetHint } from "./snippet-hints.ts";

/** A page of at most this many elements reads well within the time limit, so running out means the computer was busy. */
const QUICK_ELEMENTS = 1_000;

export interface CaptureBudgets {
  limits?: ReadLimits;
  detailsMs?: number;
}

export interface CaptureState {
  article: boolean;
  taken: { address: string; details: unknown } | undefined;
  asked: { address: string; question: boolean } | undefined;
}

function noteQuestion(state: CaptureState, address: string, details: unknown): void {
  state.asked = { address, question: (details as { type?: unknown } | undefined)?.type === "question" };
}

function repository(document: Document, address: string): RepositoryHint | undefined {
  try {
    return repositoryHint(document, address, new ReadBudget(() => performance.now(), performance.now() + DETAILS_BUDGET_MS));
  } catch {
    return undefined;
  }
}

function snippet(document: Document, address: string): SnippetHint | undefined {
  try {
    return snippetHint(document, address, new ReadBudget(() => performance.now(), performance.now() + DETAILS_BUDGET_MS));
  } catch {
    return undefined;
  }
}

/** Adds how many lines each file takes in the page's text, which tells the files apart there. */
function withTextLines(details: SnippetDetails, partLines: readonly number[]): SnippetDetails {
  if (details.files === undefined) return details;
  return { ...details, files: details.files.map((file, i) => (partLines[i] === undefined ? file : { ...file, textLines: partLines[i] })) };
}

function asks(document: Document, state: CaptureState, address: string, detailsMs: number): boolean {
  if (state.asked?.address === address) return state.asked.question;
  try {
    noteQuestion(state, address, readDetails(document, state.article, detailsMs, undefined, address));
  } catch {
    state.asked = { address, question: false };
  }
  return state.asked?.address === address && state.asked.question;
}

/** `missed`: the address names a post the page doesn't show. */
function namedPost(document: Document, address: string, taught: PostPattern | undefined): { named?: unknown; missed: boolean } {
  try {
    const shown = taught === undefined ? undefined : namedPatternPost(document, address, taught);
    const read = shown === undefined ? readNamedPost(document, address) : { post: shown };
    if (typeof read === "object" && "post" in read) return { named: { type: "post", ...read.post }, missed: false };
    return { missed: read !== "none" };
  } catch {
    return { missed: false };
  }
}

export function readCapture(
  document: Document,
  state: CaptureState,
  expected: string,
  part: CapturePart,
  pattern: unknown,
  url: () => string = () => document.URL,
  { limits = LIMITS, detailsMs = DETAILS_BUDGET_MS }: CaptureBudgets = {},
): PageCapture | PageDetailsCapture | PagePostsCapture | null {
  const address = url();
  if (normalizeAddress(address) !== expected) return null;
  if (part === "text") {
    let text = "";
    let partLines: number[] | undefined;
    state.taken = undefined;
    const read = (content: Parameters<typeof readPage>[3]) => {
      try {
        const started = performance.now();
        let page = readPage(document, limits, undefined, content);
        const late = performance.now() - started > limits.budgetMs;
        if (late && page.text === "" && document.getElementsByTagName("*").length <= QUICK_ELEMENTS) page = readPage(document, limits, undefined, content);
        ({ text, article: state.article, partLines } = page);
      } catch {
        text = "";
        partLines = undefined;
      }
    };
    const readme = repository(document, address)?.readme;
    const files = readme === undefined ? snippet(document, address)?.files : undefined;
    read(readme ?? files);
    // Some details define the page's text: a video's description, a paper's abstract, a question's or a thread's opening post.
    try {
      let details = readDetails(document, state.article, detailsMs, undefined, address);
      // A snippet's files are the page's text only while the page reads as that snippet.
      if (files !== undefined && details?.type !== "snippet") {
        read(undefined);
        details = readDetails(document, state.article, detailsMs, undefined, address);
      } else if (details?.type === "snippet" && partLines !== undefined) {
        details = withTextLines(details, partLines);
      }
      // A page that shows the post its address names reads as that post, not as a discussion.
      if (details?.type === "discussion" && namedPost(document, address, checkPattern(pattern)).named !== undefined) details = readDetails(document, state.article, detailsMs, undefined, address, false);
      state.taken = { address, details };
      noteQuestion(state, address, details);
      text = detailsPageText(details, text, state.article);
      const link = details?.type === "discussion" && details.linkHost !== undefined ? discussionLink(document, address) : undefined;
      if (link !== undefined) text = withLinkLine(text, link.title, link.address);
    } catch {
      // A page whose structured data the reader can't read keeps the text it gave.
    }
    return { address, text };
  }
  const taught = checkPattern(pattern);
  if (part === "posts") {
    let posts: unknown[] = [];
    let repeated = false;
    try {
      // The detector would read a Stack Exchange question's answers as posts. Discourse isn't checked here: it marks every topic of a solved-enabled category a question, solved or not.
      const asking = stackExchangeQuestion(address) !== undefined && asks(document, state, address, detailsMs);
      const shown = snippet(document, address) !== undefined;
      posts = (asking || shown) && taught === undefined ? [] : (shownPosts(document, address, taught)?.posts ?? []);
      const root = rootOf(document);
      // A repository's home repeats its files, a snippet's page its lines.
      repeated = posts.length <= 1 && root !== null && !asking && !shown && repeatsBlocks(root) && repository(document, address) === undefined;
    } catch {
      // A page the detector can't read gives no posts.
    }
    return { address, posts, ...(repeated && { repeated: true as const }) };
  }
  const shown = namedPost(document, address, taught);
  let details = shown.named;
  const kept = state.taken?.address === address ? state.taken : undefined;
  state.taken = undefined;
  if (details === undefined && kept !== undefined) details = kept.details;
  else if (details === undefined) {
    try {
      details = readDetails(document, state.article, detailsMs, undefined, address);
    } catch {
      // A page whose structured data the reader can't read gives no details.
    }
  }
  noteQuestion(state, address, details);
  const type = (details as { type?: unknown } | undefined)?.type;
  const unrecognized = shown.missed && type !== "post" && type !== "discussion";
  return { address, ...(details !== undefined && { details }), ...(unrecognized && { unrecognized: true as const }) };
}

export function captureReader(document: Document, url?: () => string, budgets?: CaptureBudgets): (expected: string, part: CapturePart, pattern: unknown) => PageCapture | PageDetailsCapture | PagePostsCapture | null {
  const state: CaptureState = { article: false, taken: undefined, asked: undefined };
  return (expected, part, pattern) => readCapture(document, state, expected, part, pattern, url, budgets);
}
