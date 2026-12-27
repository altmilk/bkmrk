// Reads the snippet a GitHub gist, GitLab snippet, or Pastebin page shows, only
// on the snippet's own page. Every value must be tied to the id in the address,
// because after an in-page navigation the document can still show the previous
// snippet. Page-level facts come from outside the files' contents, which the
// snippet's owner writes, and never from page scripts' variables.
import { prepareDetails, snippetFileName, type SnippetDetails, type SnippetVisibility } from "@bkmrk/core/details";
import { covers, type ReadBudget } from "@bkmrk/core/schema-details";
import type { ContentPart } from "./page-reader.ts";

export interface SnippetHint {
  details: SnippetDetails;
  files: ContentPart[];
}

function fileName(name: string | undefined, index: number): string {
  return snippetFileName(name) ?? `file ${index + 1}`;
}

/** In UTF-16 code units; `prepareDetails` caps the text further. */
const HINT_TEXT = 4_000;
const FILES = 1_000;

const USER_CONTENT = '[itemprop="text"], .markdown-body, .blob-viewer, .source';

function text(element: Element | null | undefined): string | undefined {
  const value = element?.textContent?.slice(0, HINT_TEXT).replace(/\s+/g, " ").trim();
  return value === undefined || value === "" ? undefined : value;
}

function own(root: ParentNode, selector: string): Element[] {
  return [...root.querySelectorAll(selector)].filter((element) => element.closest(USER_CONTENT) === null);
}

function meta(document: Document, key: string): string | undefined {
  for (const element of document.head?.getElementsByTagName("meta") ?? []) {
    if ((element.getAttribute("name") ?? element.getAttribute("property")) === key) return element.getAttribute("content") ?? undefined;
  }
  return undefined;
}

/** Reads plain digits, with or without commas; `undefined` for an abbreviation such as "1.2k". */
function exactCount(value: string | null | undefined): number | undefined {
  const digits = value?.trim();
  if (digits === undefined || !/^(?:\d{1,3}(?:,\d{3})+|\d{1,16})$/.test(digits)) return undefined;
  return Number(digits.replace(/,/g, ""));
}

function datetime(element: Element | null | undefined): number | undefined {
  const value = element?.getAttribute("datetime");
  if (value === null || value === undefined || value.length > 40) return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : time;
}

function linkPath(link: Element | null | undefined, origin: string): string | undefined {
  const href = link?.getAttribute("href");
  if (href === null || href === undefined || href.length > 2_000) return undefined;
  try {
    const url = new URL(href, origin);
    return url.origin === origin ? decodeURIComponent(url.pathname) : undefined;
  } catch {
    return undefined;
  }
}

function parts(pathname: string): string[] | undefined {
  try {
    return pathname
      .split("/")
      .filter((part) => part !== "")
      .map((part) => decodeURIComponent(part));
  } catch {
    return undefined;
  }
}

const same = (a: string | undefined, b: string | undefined) => a !== undefined && b !== undefined && a.toLowerCase() === b.toLowerCase();

/** Checks the namespace because `instanceof` fails across frames. */
const html = (element: Element | null | undefined): element is HTMLElement => element !== null && element !== undefined && element.namespaceURI === "http://www.w3.org/1999/xhtml";

function classLanguage(element: Element | null | undefined): string | undefined {
  const name = /(?:^|\s)type-([\w+#.-]{1,40})(?:\s|$)/.exec(element?.getAttribute("class") ?? "")?.[1];
  return name === undefined || PLAIN.has(name.toLowerCase()) ? undefined : name;
}

const PLAIN = new Set(["text", "plaintext", "plain", "none", "txt"]);

/**
 * A gist's own page, `gist.github.com/owner/id`, whose route is a gist's and
 * whose title links to the same path. Every file's raw link must point into the
 * gist, else nothing is read.
 */
function gist(document: Document, url: URL, budget: ReadBudget | undefined): SnippetHint | undefined {
  const path = parts(url.pathname);
  if (path === undefined || path.length !== 2) return undefined;
  const [owner, id] = path as [string, string];
  if (meta(document, "route-pattern") !== "/:user_id/:gist_id(.:format)" || meta(document, "route-action") !== "show") return undefined;
  const head = own(document, ".gisthead h1")[0];
  const title = head?.querySelector('strong[itemprop="name"] a[href]');
  const prefix = `/${owner}/${id}`;
  if (head === undefined || !same(linkPath(title, url.origin), prefix)) return undefined;
  const author = text(head.querySelector(".author a[href]"));
  if (!same(author, owner)) return undefined;
  const note = own(document, ".gisthead .note")[0];
  const noted = note?.querySelector("relative-time");
  const label = (note?.textContent ?? "").replace(/\s+/g, " ").trim();
  const secret = own(head.parentElement ?? head, ".Label").some((element) => text(element) === "Secret");
  const files: { name: string; language: string | undefined; lines: number | undefined }[] = [];
  const contents: ContentPart[] = [];
  const listed = own(document, ".gist-content .js-gist-file-update-container > .file");
  for (const [index, file] of listed.slice(0, FILES).entries()) {
    budget?.check();
    const name = fileName(text(file.querySelector(".file-header .gist-blob-name")), index);
    const raw = file.querySelector(".file-header .file-actions a[href]");
    if (raw !== null && !(linkPath(raw, url.origin)?.toLowerCase().startsWith(`${prefix}/raw/`.toLowerCase()) ?? false)) return undefined;
    const body = file.querySelector('.blob-wrapper[itemprop="text"]');
    const table = body?.querySelector("table.highlight");
    const prose = file.querySelector('.readme article.markdown-body[itemprop="text"]');
    files.push({ name, language: classLanguage(body), lines: table === null || table === undefined ? undefined : table.querySelectorAll("td.blob-code").length });
    if (table !== null && table !== undefined) contents.push({ heading: name, code: table });
    else if (html(prose)) contents.push({ heading: name, prose });
    else contents.push({ heading: name });
  }
  const details = prepareDetails({
    type: "snippet",
    owner: author,
    description: text(own(document, '.gist-content [itemprop="about"]')[0]),
    files,
    moreFiles: Math.max(0, listed.length - FILES),
    visibility: secret ? "secret" : undefined,
    stars: exactCount(document.querySelector("#gist-star-button .Counter")?.getAttribute("title")),
    forks: exactCount(document.querySelector("#gist-fork-button .Counter")?.getAttribute("title")),
    created: label.startsWith("Created") ? datetime(noted) : undefined,
    updated: label.startsWith("Last active") ? datetime(noted) : undefined,
  }, url.href);
  return details?.type === "snippet" ? { details, files: contents } : undefined;
}

function gitlabVisibility(title: string | null | undefined): SnippetVisibility | undefined {
  if (title === null || title === undefined) return undefined;
  if (title.startsWith("The snippet can be accessed without any authentication")) return "public";
  if (title.startsWith("The snippet is visible to any logged in user")) return "internal";
  if (title.startsWith("The snippet is visible only")) return "private";
  return undefined;
}

/**
 * A GitLab snippet's own page on any host: `/-/snippets/id`, or
 * `/group/project/-/snippets/id` below a project. The body's `data-page`
 * attributes and `og:url` must name the page, and every file's raw link must
 * point into the snippet.
 */
function gitlab(document: Document, url: URL, budget: ReadBudget | undefined): SnippetHint | undefined {
  const body = document.body;
  const path = parts(url.pathname);
  if (body === null || path === undefined || path.length < 3) return undefined;
  const [dash, snippets, id] = path.slice(-3) as [string, string, string];
  const project = path.slice(0, -3).join("/");
  if (dash !== "-" || snippets !== "snippets" || !/^\d{1,12}$/.test(id) || body.getAttribute("data-page-type-id") !== id) return undefined;
  const page = body.getAttribute("data-page");
  if (project === "" ? page !== "snippets:show" : page !== "projects:snippets:show" || !same(body.getAttribute("data-project-full-path") ?? undefined, project)) return undefined;
  const ogUrl = meta(document, "og:url");
  if (ogUrl === undefined || !covers(ogUrl, url.href)) return undefined;
  const root = own(document, ".js-snippet-view")[0];
  if (root === undefined) return undefined;
  const authored = own(root, '[data-testid="authored-message"]')[0];
  const about = own(root, '[data-testid="snippet-description"]')[0];
  const edited = about?.querySelector(".edited-text");
  const raw = `/${project === "" ? "" : `${project}/`}-/snippets/${id}/raw/`.toLowerCase();
  const files: { name: string; language: string | undefined; lines: number | undefined; bytes: number | undefined }[] = [];
  const contents: ContentPart[] = [];
  const listed = own(root, "figure.snippet-file-content");
  for (const [index, file] of listed.slice(0, FILES).entries()) {
    budget?.check();
    const name = fileName(text(file.querySelector('[data-testid="file-title-content"]')), index);
    const link = [...file.querySelectorAll(".file-actions a[href]")].find((element) => /\/raw\//.test(element.getAttribute("href") ?? ""));
    if (link !== undefined && !(linkPath(link, url.origin)?.toLowerCase().startsWith(raw) ?? false)) return undefined;
    const size = /^([\d,]{1,20}) (?:B|bytes?)$/.exec(text(file.querySelector(".file-header-content small")) ?? "")?.[1];
    const code = file.querySelector(".blob-viewer .blob-content pre");
    const prose = file.querySelector('.blob-viewer[data-type="rich"] .md, .blob-viewer[data-type="rich"] .js-markup-content');
    const language = code?.querySelector("[data-lang]")?.getAttribute("data-lang") ?? undefined;
    files.push({ name, language: language === undefined || PLAIN.has(language.toLowerCase()) ? undefined : language, lines: code === null || code === undefined ? undefined : code.querySelectorAll(".line").length, bytes: exactCount(size) });
    if (code !== null && code !== undefined) contents.push({ heading: name, code });
    else if (html(prose)) contents.push({ heading: name, prose });
    else contents.push({ heading: name });
  }
  const details = prepareDetails({
    type: "snippet",
    owner: text(authored?.querySelector("a[href]")),
    // The block holds the rendered description beside its "Edited" line.
    description: text(about?.querySelector(".md")),
    files,
    moreFiles: Math.max(0, listed.length - FILES),
    visibility: gitlabVisibility(own(root, '[data-testid="snippet-container"]')[0]?.getAttribute("title")),
    created: datetime(authored?.querySelector("time")),
    updated: datetime(edited?.querySelector("time")),
  }, url.href);
  return details?.type === "snippet" ? { details, files: contents } : undefined;
}

const ZONES: Record<string, number> = { UTC: 0, GMT: 0, EST: -5, EDT: -4, CST: -6, CDT: -5, MST: -7, MDT: -6, PST: -8, PDT: -7 };
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Reads a Pastebin date tooltip: "Sunday 6th of December 2026 05:44:50 AM CDT". */
function pastebinTime(value: string | null | undefined): number | undefined {
  const found = /^\w+ (\d{1,2})(?:st|nd|rd|th) of (\w+) (\d{4}) (\d{2}):(\d{2}):(\d{2}) (AM|PM) ([A-Z]{3})$/.exec(value?.trim() ?? "");
  if (found === null) return undefined;
  const [, day, month, year, hour, minute, second, half, zone] = found as unknown as [string, string, string, string, string, string, string, string, string];
  const index = MONTHS.indexOf(month);
  const offset = ZONES[zone];
  if (index === -1 || offset === undefined || Number(hour) > 12) return undefined;
  const hours = (Number(hour) % 12) + (half === "PM" ? 12 : 0);
  return Date.UTC(Number(year), index, Number(day), hours - offset, Number(minute), Number(second));
}

/** A paste's own page, `pastebin.com/id`, whose canonical link is that address and whose raw link names the id. A guest's paste has no owner. */
function pastebin(document: Document, url: URL): SnippetHint | undefined {
  const path = parts(url.pathname);
  if (path === undefined || path.length !== 1 || !/^[A-Za-z0-9]{8}$/.test(path[0] as string)) return undefined;
  const id = path[0] as string;
  const canonical = document.head?.querySelector('link[rel="canonical"]')?.getAttribute("href");
  if (canonical === undefined || canonical === null || canonical !== `https://pastebin.com/${id}`) return undefined;
  const view = own(document, ".post-view")[0];
  const code = view?.querySelector(".highlighted-code");
  if (view === undefined || code === null || code === undefined || linkPath(code.querySelector(`.top-buttons a[href="/raw/${id}"]`), url.origin) !== `/raw/${id}`) return undefined;
  const lines = [...code.querySelectorAll(".source > ol > li")];
  const name = fileName(text(view.querySelector(".info-top h1")), 0);
  const language = text(code.querySelector('.top-buttons .left a[href^="/archive/"]'));
  const details = prepareDetails({
    type: "snippet",
    owner: text(view.querySelector(".info-bottom .username a[href^='/u/']")),
    files: [{ name, language: language === undefined || PLAIN.has(language.toLowerCase()) ? undefined : language, lines: lines.length }],
    created: pastebinTime(view.querySelector(".info-bottom .date span[title]")?.getAttribute("title")),
  }, url.href);
  return details?.type === "snippet" ? { details, files: [{ heading: name, lines }] } : undefined;
}

export function snippetHint(document: Document, address: string, budget?: ReadBudget): SnippetHint | undefined {
  budget?.check();
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const host = url.hostname.toLowerCase();
  const hint = host === "gist.github.com" ? gist(document, url, budget) : host === "pastebin.com" ? pastebin(document, url) : gitlab(document, url, budget);
  budget?.check();
  return hint;
}
