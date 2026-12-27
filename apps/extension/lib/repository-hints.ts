// Reads the repository a code host's page shows, only on the repository's home
// page. Every value must be tied to the owner and name in the address, because
// after an in-page navigation the document can still show the previous
// repository. Nothing is read from a README or other rendered Markdown, which
// users write, or from page scripts' variables.
import { prepareDetails, type RepositoryDetails } from "@bkmrk/core/details";
import { covers, type ReadBudget } from "@bkmrk/core/schema-details";

/**
 * `readme` is set when the page's text should be the README alone. `anyHost`
 * marks GitLab's and Forgejo's hints: any site can write the markers they
 * trust, so the page's other data outranks them.
 */
export interface RepositoryHint {
  details: RepositoryDetails;
  readme?: HTMLElement;
  anyHost?: true;
}

const HINT_TEXT = 4_000;
/** In UTF-16 code units. */
const EMBEDDED_LENGTH = 2 * 1024 * 1024;
const EMBEDDED_SCRIPTS = 10;
const EMBEDDED_TOTAL = 4 * 1024 * 1024;

/** Regions that hold what the repository's users wrote. */
const USER_CONTENT = '.markdown-body, [itemprop="text"], .readme-holder, .js-markup-content, #readme, .file-view.markup';

function own(root: ParentNode, selector: string): Element[] {
  return [...root.querySelectorAll(selector)].filter((element) => element.closest(USER_CONTENT) === null);
}
const TOPICS = 100;

function text(element: Element | null | undefined): string | undefined {
  const value = element?.textContent?.slice(0, HINT_TEXT).replace(/\s+/g, " ").trim();
  return value === undefined || value === "" ? undefined : value;
}

function meta(document: Document, key: string): string | undefined {
  for (const element of document.head?.getElementsByTagName("meta") ?? []) {
    if ((element.getAttribute("name") ?? element.getAttribute("property")) === key) return element.getAttribute("content") ?? undefined;
  }
  return undefined;
}

/** Reads plain digits, with or without commas; `undefined` for an abbreviation such as "61.8k". */
function exactCount(value: string | undefined): number | undefined {
  const digits = value?.trim();
  if (digits === undefined || !/^(?:\d{1,3}(?:,\d{3})+|\d{1,16})$/.test(digits)) return undefined;
  return Number(digits.replace(/,/g, ""));
}

/** Checks the namespace because `instanceof` fails across frames. */
function readmeOf(element: Element | null | undefined): { readme?: HTMLElement } {
  return element !== null && element !== undefined && element.namespaceURI === "http://www.w3.org/1999/xhtml" ? { readme: element as HTMLElement } : {};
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

function linkPath(link: Element, origin: string): string | undefined {
  const href = link.getAttribute("href");
  if (href === null || href.length > 2_000) return undefined;
  try {
    const url = new URL(href, origin);
    return url.origin === origin ? decodeURIComponent(url.pathname).replace(/\/$/, "") : undefined;
  } catch {
    return undefined;
  }
}

function linkTo(root: ParentNode, selector: string, origin: string, path: string): Element | undefined {
  return own(root, selector).find((link) => same(linkPath(link, origin), path));
}

interface GithubRecord {
  about?: Record<string, unknown>;
  repo?: Record<string, unknown>;
}

const record = (value: unknown): Record<string, unknown> | undefined => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined);

/** The overview GitHub embeds as JSON in its code view; each record counts only when it names `owner/name`. */
function githubRecord(document: Document, owner: string, name: string, budget: ReadBudget | undefined): GithubRecord {
  const found: GithubRecord = {};
  let left = EMBEDDED_TOTAL;
  for (const script of [...document.querySelectorAll('script[type="application/json"][data-target="react-app.embeddedData"]')].slice(0, EMBEDDED_SCRIPTS)) {
    const source = script.textContent ?? "";
    if (source.length > EMBEDDED_LENGTH) continue;
    if (source.length > left) break;
    left -= source.length;
    let payload: Record<string, unknown> | undefined;
    try {
      payload = record(record(JSON.parse(source) as unknown)?.["payload"]);
    } catch {
      continue;
    } finally {
      budget?.check();
    }
    if (payload === undefined) continue;
    const about = record(payload["sidebarAbout"]);
    if (about !== undefined && same(about["ownerLogin"] as string, owner) && same(about["repoName"] as string, name)) found.about ??= about;
    const repo = record(record(payload["codeViewLayoutRoute"])?.["repo"]);
    if (repo !== undefined && same(repo["ownerLogin"] as string, owner) && same(repo["name"] as string, name)) found.repo ??= repo;
  }
  return found;
}

/**
 * A GitHub repository's home: `/owner/name`, or `/owner/name/tree/<branch>`
 * for the default branch, where the page's `octolytics-dimension-repository_nwo`
 * meta names the same repository.
 */
function github(document: Document, url: URL, budget: ReadBudget | undefined): RepositoryHint | undefined {
  const path = parts(url.pathname);
  if (path === undefined || !(path.length === 2 || (path.length >= 4 && path[2] === "tree"))) return undefined;
  const nwo = meta(document, "octolytics-dimension-repository_nwo")?.trim();
  if (nwo === undefined || !same(nwo, `${path[0] as string}/${path[1] as string}`)) return undefined;
  const [owner, name] = nwo.split("/") as [string, string];
  const { about, repo } = githubRecord(document, owner, name, budget);
  const defaultBranch = typeof repo?.["defaultBranch"] === "string" ? repo["defaultBranch"] : undefined;
  if (path.length > 2 && path.slice(3).join("/") !== defaultBranch) return undefined;
  const title = meta(document, "og:title");
  const prefix = `GitHub - ${nwo}: `;
  const titled = title !== undefined && title.toLowerCase().startsWith(prefix.toLowerCase()) ? title.slice(prefix.length) : undefined;
  const license = record(record(about?.["repo"])?.["license"]);
  const spdx = typeof license?.["spdxId"] === "string" && license["spdxId"] !== "NOASSERTION" ? license["spdxId"] : undefined;
  // A repository with several licenses names them all on its license button; the record names one.
  const found = /^(.{1,200}) licenses found$/.exec(text(own(document, 'button[data-telemetry-action="code_view.sidebar.open_licenses"]')[0]) ?? "")?.[1];
  const languageLink = linkTo(document, 'ul[class*="languageList"] a[href*="/search?l="]', url.origin, `/${owner}/${name}/search`);
  const language = text(languageLink?.querySelector('[itemprop="keywords"]'));
  const topics = Array.isArray(about?.["topics"]) ? (about["topics"] as unknown[]).slice(0, TOPICS).map((topic) => record(topic)?.["name"]) : undefined;
  const flags = record(about?.["repo"]);
  const details = prepareDetails({
    type: "repository",
    owner,
    name,
    description: typeof about?.["description"] === "string" ? about["description"] : titled,
    language: language === "Other" ? undefined : language,
    license: found !== undefined && spdx !== undefined && found.split(", ").includes(spdx) ? found : (spdx ?? (typeof license?.["name"] === "string" ? license["name"] : undefined)),
    topics,
    stars: about?.["stargazerCount"],
    forks: about?.["forksCount"],
    defaultBranch,
    archived: flags?.["isArchived"] === true || repo?.["isArchived"] === true,
    fork: flags?.["isFork"] === true || repo?.["isFork"] === true || meta(document, "octolytics-dimension-repository_is_fork") === "true",
  });
  return details?.type === "repository" ? { details } : undefined;
}

/**
 * A GitLab project's home on any host: `/group/name` or `/group/subgroup/name`,
 * where the body has `data-page="projects:show"` and that path in
 * `data-project-full-path`.
 */
function gitlab(document: Document, url: URL): RepositoryHint | undefined {
  const body = document.body;
  const full = body?.getAttribute("data-project-full-path");
  const path = parts(url.pathname);
  if (body === null || full === null || full === undefined || path === undefined || body.getAttribute("data-page") !== "projects:show" || !same(full, path.join("/")) || full.lastIndexOf("/") <= 0) return undefined;
  const owner = full.slice(0, full.lastIndexOf("/"));
  const name = full.slice(full.lastIndexOf("/") + 1);
  const project = own(document, '[itemscope][itemtype$="schema.org/SoftwareSourceCode"]')[0];
  const ogUrl = meta(document, "og:url");
  const description = text(project === undefined ? undefined : own(project, '[itemprop="description"]')[0]) ?? (ogUrl !== undefined && covers(ogUrl, url.href) ? meta(document, "og:description") : undefined);
  const topics = (project === undefined ? [] : own(project, '[data-testid="project_topic_list"] [itemprop="keywords"]')).slice(0, TOPICS).map((topic) => text(topic));
  const bar = own(document, ".repository-languages-bar .progress-bar[title]")[0]?.getAttribute("title") ?? "";
  const language = /repository-language-bar-tooltip-language">([^<]{1,100})</.exec(bar)?.[1];
  const stars = exactCount(text(linkTo(document, 'a[data-testid="star-count"]', url.origin, `/${full}/-/starrers`)));
  const license = text(project === undefined ? undefined : own(project, '[itemprop="license"] .project-stat-value')[0]);
  const blob = `/${full}/-/blob/`.toLowerCase();
  const holder = [...document.querySelectorAll("article.readme-holder")].find((element) => {
    if ((element.parentElement?.closest(USER_CONTENT) ?? null) !== null) return false;
    const link = element.querySelector(".js-file-title a[href]");
    return link !== null && (linkPath(link, url.origin)?.toLowerCase().startsWith(blob) ?? false);
  });
  const readme = holder?.querySelector('.blob-viewer[data-rich-type="markup"] .js-markup-content');
  const details = prepareDetails({
    type: "repository",
    owner,
    name,
    description,
    language,
    // An undetected license shows its file's name, such as "LICENSE".
    license: license !== undefined && /^[A-Z0-9._-]+$/.test(license) ? undefined : license,
    topics,
    stars,
  });
  return details?.type === "repository" ? { details, ...readmeOf(readme), anyHost: true } : undefined;
}

/**
 * A Forgejo or Gitea repository's home on any host: `/owner/name`, where the
 * header's title links to that path and `og:url` is the page.
 */
function forgejo(document: Document, url: URL): RepositoryHint | undefined {
  const path = parts(url.pathname);
  const ogUrl = meta(document, "og:url");
  if (path === undefined || path.length !== 2 || ogUrl === undefined || !covers(ogUrl, url.href)) return undefined;
  const main = own(document, '[role="main"].page-content.repository')[0];
  const header = main === undefined ? undefined : own(main, ".repo-header")[0];
  const repositoryPath = `/${path.join("/")}`;
  const title = header === null || header === undefined ? undefined : linkTo(header, ".flex-item-title a", url.origin, repositoryPath);
  if (main === undefined || header === undefined || title === undefined) return undefined;
  const [owner, name] = (linkPath(title, url.origin) as string).slice(1).split("/") as [string, string];
  const counted = (part: string) => exactCount(/^\D*(\d{1,16})\D*$/.exec(linkTo(main, `a[href$="/${part}"]`, url.origin, `${repositoryPath}/${part}`)?.getAttribute("aria-label") ?? "")?.[1]);
  const language = own(main, "#language-stats .slice[data-tooltip-content]")[0]?.getAttribute("data-tooltip-content")?.trim();
  const readme = main.querySelector("#readme .file-view.markup");
  const details = prepareDetails({
    type: "repository",
    owner,
    name,
    description: text(own(main, "#repo-desc .description")[0]),
    language: language === "Other" ? undefined : language,
    topics: own(main, "#repo-topics .repo-topic").slice(0, TOPICS).map((topic) => text(topic)),
    stars: counted("stars"),
    forks: counted("forks"),
    archived: own(header, ".octicon-archive").length > 0,
    fork: own(main, ".fork-flag a").length > 0,
  });
  return details?.type === "repository" ? { details, ...readmeOf(readme), anyHost: true } : undefined;
}

export function repositoryHint(document: Document, address: string, budget?: ReadBudget): RepositoryHint | undefined {
  budget?.check();
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const host = url.hostname.toLowerCase();
  const hint = host === "github.com" ? github(document, url, budget) : (gitlab(document, url) ?? forgejo(document, url));
  budget?.check();
  return hint;
}
