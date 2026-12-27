// Reads link aggregators' thread pages, which publish no structured data, from
// the rendered DOM only: no page script's variables, and nothing fetched.
import { DETAILS_LIMITS, parseDate, prepareDetails, type DiscussionDetails } from "@bkmrk/core/details";
import { textBlocks, type ReadBudget } from "@bkmrk/core/schema-details";
import { writtenText } from "./question-markup.ts";

const HINT_TAGS = 10;

const textOf = (element: Element | null | undefined) => (element?.textContent ?? "").slice(0, 1_000).replace(/\s+/g, " ").trim();

function countBefore(text: string, words: RegExp): number | undefined {
  const match = new RegExp(`^(\\d{1,12})\\s+(?:${words.source})$`, "i").exec(text);
  return match === null ? undefined : Number(match[1]);
}

function linkedAddress(link: Element | null, address: string): URL | undefined {
  const href = link?.getAttribute("href");
  if (href === null || href === undefined || href.length > 2_000) return undefined;
  try {
    const url = new URL(href, address);
    return (url.protocol === "https:" || url.protocol === "http:") && url.hostname !== new URL(address).hostname ? url : undefined;
  } catch {
    return undefined;
  }
}

/** An ISO 8601 time without a zone reads as UTC. */
function timeOf(seconds: string | null | undefined, iso: string | null | undefined): number | undefined {
  if (seconds !== null && seconds !== undefined && /^\d{9,11}$/.test(seconds.trim())) return Number(seconds.trim()) * 1000;
  return parseDate(iso?.trim());
}

function lobsters(document: Document, url: URL, budget: ReadBudget): Record<string, unknown> | undefined {
  const shown = lobstersStory(document, url);
  if (shown === undefined) return undefined;
  const { story, title } = shown;
  budget.check();
  const byline = story.querySelector(".byline");
  const author = textOf(byline?.querySelector("a.u-author") ?? [...(byline?.querySelectorAll("a[href^='/~']") ?? [])].findLast((link) => textOf(link) !== ""));
  const tags: string[] = [];
  for (const tag of story.querySelectorAll(".tags a.tag")) {
    const name = textOf(tag);
    if (name !== "" && !tags.includes(name)) tags.push(name);
    if (tags.length === HINT_TAGS) break;
  }
  const time = byline?.querySelector("time");
  const label = textOf(byline?.querySelector(".comments_label a"));
  const text = [...document.querySelectorAll(".story_text")].find((found) => found.closest(".comments, li.story") === null);
  return {
    type: "discussion",
    body: text === undefined ? undefined : textBlocks(writtenText(text, budget), DETAILS_LIMITS.discussionText),
    author: author === "" ? undefined : author,
    published: timeOf(time?.getAttribute("data-at-unix"), time?.getAttribute("datetime")),
    tags: tags.length > 0 ? tags : undefined,
    comments: /^no comments$/i.test(label) ? 0 : countBefore(label, /comments?/),
    score: countBefore(`${textOf(story.querySelector(".voters .upvoter"))} votes`, /votes/),
    linkHost: linkedAddress(title, url.href)?.hostname,
  };
}

function lobstersStory(document: Document, url: URL): { story: Element; title: Element } | undefined {
  const id = /^\/s\/([a-z0-9]{1,12})(?:\/[^/]*)?\/?$/.exec(url.pathname)?.[1];
  if (id === undefined) return undefined;
  const story = [...document.querySelectorAll("li.story")].find((found) => found.getAttribute("data-shortid") === id && found.closest(".comments") === null);
  const title = story?.querySelector(".link a.u-url, .link > a");
  return story === undefined || title === null || title === undefined ? undefined : { story, title };
}

const HINTS: Readonly<Record<string, (document: Document, url: URL, budget: ReadBudget) => Record<string, unknown> | undefined>> = {
  "lobste.rs": lobsters,
};

export function discussionHint(document: Document, address: string, budget: ReadBudget): DiscussionDetails | undefined {
  budget.check();
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const hint = Object.hasOwn(HINTS, url.hostname) ? HINTS[url.hostname] : undefined;
  const read = hint?.(document, url, budget);
  budget.check();
  const details = read === undefined ? undefined : prepareDetails(read, address);
  return details?.type === "discussion" ? details : undefined;
}

/** The page text needs the link's whole address, since the details hold only its host. */
export function discussionLink(document: Document, address: string): { title: string; address: string } | undefined {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  if (url.hostname !== "lobste.rs" || (url.protocol !== "https:" && url.protocol !== "http:")) return undefined;
  const shown = lobstersStory(document, url);
  const target = shown === undefined ? undefined : linkedAddress(shown.title, url.href);
  const title = shown === undefined ? "" : textOf(shown.title);
  return target === undefined || title === "" ? undefined : { title, address: target.href };
}
