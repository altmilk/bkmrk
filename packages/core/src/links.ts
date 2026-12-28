import type { Id } from "./id.ts";
import { hostSite } from "./search.ts";

/**
 * What one check of a bookmark's address found.
 *
 * - `ok`: answered 2xx. `variant` names the variant of the address that
 *   answered when the address redirects and redirects aren't followed.
 * - `gone`: 404 or 410, except a 404 from a site in `HIDING_HOSTS`.
 * - `moved`: redirects ended at another page that answers 2xx.
 * - `replaced`: redirects ended at a home page, or the domain is parked.
 * - `soft404`: 2xx with a not-found title.
 * - `signin`: 401, 403 without bot-wall markers, a 404 from a site in
 *   `HIDING_HOSTS`, or redirects to a sign-in page.
 * - `blocked`: 429, or 403 or 5xx with bot-wall markers.
 * - `error`: 5xx, or a 4xx not named above.
 * - `unreachable`: no answer. Browsers report every network failure the same
 *   way. `https`: Firefox sent an http address over https, so the site may
 *   only lack https. `barred`: the site is in `BARRED_HOSTS`.
 * - `redirect`: following a redirect failed, or it led to a local or private
 *   address.
 * - `redirects`: the address redirects, redirects aren't followed, and no
 *   variant answered.
 * - `skipped`: never checked, since the address is local, private, or a number.
 *
 * A `final` address holds only the origin and path.
 */
export type LinkOutcome =
  | { type: "ok"; final?: string; variant?: string }
  | { type: "gone"; status: number; final?: string }
  | { type: "moved"; final: string }
  | { type: "replaced"; why: "home" | "site" | "parked"; final?: string }
  | { type: "soft404"; final?: string }
  | { type: "signin"; status?: number; final?: string }
  | { type: "blocked"; status: number }
  | { type: "error"; status: number }
  | { type: "unreachable"; timeout?: true; https?: true; barred?: true }
  | { type: "redirect" }
  | { type: "redirects" }
  | { type: "skipped"; why: "local" | "number" };

export type BrokenOutcome = Extract<LinkOutcome, { type: "gone" | "replaced" | "soft404" }>;

/**
 * `pending` is a broken finding that checks on other days haven't confirmed.
 * `unknown` means the newest check couldn't tell. `redirects` means the address
 * redirects and checks don't follow redirects.
 */
export type LinkStatus = "unchecked" | "ok" | "pending" | "broken" | "moved" | "unknown" | "redirects" | "skipped";

/**
 * A run of consecutive findings, with the local days of its checks, oldest
 * first. In a broken run, `hard` holds the days with a finding that doesn't
 * rest on a page's title (`titleFinding`).
 */
export interface LinkStreak<T extends LinkOutcome = LinkOutcome> {
  days: string[];
  since: number;
  last: T;
  hard?: string[];
}

/**
 * One bookmark's link state, kept on this device only. `address` is the one its
 * checks used; the row doesn't apply once the bookmark has another address.
 */
export interface LinkRow {
  id: Id;
  address: string;
  status: LinkStatus;
  due: number;
  checkedAt?: number;
  okAt?: number;
  outcome?: LinkOutcome;
  broken?: LinkStreak<BrokenOutcome>;
  /** Consecutive checks without an answer that could mean the site is gone (`noAnswer`). */
  dead?: LinkStreak<Extract<LinkOutcome, { type: "unreachable" }>>;
  moved?: LinkStreak<Extract<LinkOutcome, { type: "moved" }>>;
  tries?: number;
}

export interface LinkView {
  status: LinkStatus;
  checkedAt?: number;
  since?: number;
  outcome?: LinkOutcome;
  finalAddress?: string;
  variant?: string;
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export const LINK_PACING = {
  concurrency: 4,
  hostGapMs: 2_000,
  passLimit: 150,
  passHostLimit: 10,
  passMs: 4 * 60_000,
  dayLimit: 2_000,
  checkNowLimit: 500,
  recheckMs: 30 * DAY,
  /** The jitter on the re-check interval, as a fraction either way. */
  recheckJitter: 0.2,
  newMs: 7 * DAY,
  /** How many first checks a day the spread of a newly turned-on library plans for. */
  spreadPerDay: 1_500,
  /** The delay before a check that confirms a finding, from 20 to 28 hours, so it lands on another day. */
  confirmMs: 20 * HOUR,
  confirmSpreadMs: 8 * HOUR,
  /** The backoff after checks that couldn't tell, by how many in a row, before ±10% jitter. */
  backoffMs: [1 * DAY, 3 * DAY, 7 * DAY, 14 * DAY],
  /** Findings on this many days that don't rest on a page's title confirm a broken link. */
  brokenDays: 2,
  /** Any broken findings on this many days, spanning `titledSpanMs`, confirm a broken link. */
  titledDays: 3,
  titledSpanMs: 7 * DAY,
  /** Redirects to the same page on this many different days confirm a move. */
  movedDays: 2,
  /** Checks without an answer on this many different days, spanning `deadSpanMs`, confirm a link that no longer answers. */
  deadDays: 4,
  deadSpanMs: 10 * DAY,
  /** A broken or no-answer run counts only its days within this long before its newest. */
  streakWindowMs: 30 * DAY,
} as const;

export function localDay(time: number): string {
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** When a bookmark's first check is due. Spreads a library's `pending` first checks over the days they take at `spreadPerDay`. */
export function firstDue(createdAt: number, now: number, pending: number, random: () => number): number {
  const spread = Math.min(LINK_PACING.recheckMs, Math.max(HOUR, (pending / LINK_PACING.spreadPerDay) * DAY));
  return Math.max(createdAt + LINK_PACING.newMs, now) + Math.floor(random() * spread);
}

function jittered(base: number, fraction: number, random: () => number): number {
  return Math.round(base * (1 - fraction + 2 * fraction * random()));
}

/**
 * Findings that may change on a later try, which the backoff spaces out. A
 * redirect not followed is one, since a captive portal or a network's filter can
 * make every site redirect for a while.
 */
function couldntTell(outcome: LinkOutcome): boolean {
  return outcome.type === "signin" || outcome.type === "blocked" || outcome.type === "error" || outcome.type === "unreachable" || outcome.type === "redirect" || outcome.type === "redirects";
}

function isBroken(outcome: LinkOutcome): outcome is BrokenOutcome {
  return outcome.type === "gone" || outcome.type === "replaced" || outcome.type === "soft404";
}

/**
 * A finding read from the title of a page that answered 2xx. A captive portal
 * or a network's filter can answer working pages with such a page, so these
 * findings confirm only over a longer run (`brokenConfirmed`).
 */
export function titleFinding(outcome: LinkOutcome): boolean {
  return outcome.type === "soft404" || (outcome.type === "replaced" && outcome.why === "parked");
}

/** Whether a check got no answer for a reason that could be the site's: not a timeout, an http address sent over https, or a site the browser bars. */
export function noAnswer(outcome: LinkOutcome): outcome is Extract<LinkOutcome, { type: "unreachable" }> {
  return outcome.type === "unreachable" && outcome.timeout !== true && outcome.https !== true && outcome.barred !== true;
}

function inOrder(days: readonly string[], day: string): boolean {
  return days.every((each, i) => each <= day && (i === 0 || (days[i - 1] as string) < each));
}

function recent(days: readonly string[], newest: string | undefined = days.at(-1)): string[] {
  return newest === undefined ? [] : days.filter((each) => span([each, newest]) <= LINK_PACING.streakWindowMs);
}

function extend<T extends LinkOutcome>(streak: LinkStreak<T> | undefined, last: T, day: string, now: number): LinkStreak<T> {
  if (streak === undefined || !inOrder(streak.days, day)) return { days: [day], since: now, last };
  return { days: recent(streak.days.includes(day) ? streak.days : [...streak.days, day], day), since: streak.since, last };
}

/** A run stored without `hard` counts every day when its newest finding doesn't rest on a title, and none otherwise. */
function hardDays(streak: LinkStreak<BrokenOutcome>): string[] {
  return streak.hard ?? (titleFinding(streak.last) ? [] : streak.days);
}

function extendBroken(streak: LinkStreak<BrokenOutcome> | undefined, last: BrokenOutcome, day: string, now: number): LinkStreak<BrokenOutcome> {
  const kept = streak !== undefined && inOrder(streak.days, day) && inOrder(hardDays(streak), day) ? streak : undefined;
  const before = kept === undefined ? [] : hardDays(kept);
  const hard = recent(titleFinding(last) || before.includes(day) ? before : [...before, day], day);
  return { ...extend(kept, last, day, now), hard };
}

function span(days: readonly string[]): number {
  if (days.length === 0) return 0;
  return Date.parse(`${days.at(-1) as string}T00:00:00Z`) - Date.parse(`${days[0] as string}T00:00:00Z`);
}

export function brokenConfirmed(streak: LinkStreak<BrokenOutcome> | undefined): boolean {
  const newest = streak?.days.at(-1);
  if (streak === undefined || newest === undefined || !inOrder(streak.days, newest) || !inOrder(hardDays(streak), newest)) return false;
  if (recent(hardDays(streak), newest).length >= LINK_PACING.brokenDays) return true;
  const days = recent(streak.days);
  return days.length >= LINK_PACING.titledDays && span(days) >= LINK_PACING.titledSpanMs;
}

function deadConfirmed(dead: LinkRow["dead"]): boolean {
  const newest = dead?.days.at(-1);
  if (dead === undefined || newest === undefined || !inOrder(dead.days, newest)) return false;
  const days = recent(dead.days);
  return days.length >= LINK_PACING.deadDays && span(days) >= LINK_PACING.deadSpanMs;
}

export function linkStatus(row: Pick<LinkRow, "outcome" | "broken" | "dead" | "moved">): LinkStatus {
  const { outcome } = row;
  if (outcome === undefined) return "unchecked";
  if (outcome.type === "skipped") return "skipped";
  if (brokenConfirmed(row.broken) || deadConfirmed(row.dead)) return "broken";
  if ((row.moved?.days.length ?? 0) >= LINK_PACING.movedDays) return "moved";
  if (outcome.type === "ok" || outcome.type === "moved") return "ok";
  if (row.broken !== undefined) return "pending";
  return outcome.type === "redirects" ? "redirects" : "unknown";
}

/**
 * The row after a check at `now` found `outcome`. Findings that couldn't tell
 * neither extend nor end a broken run, so a server error between two 404s on
 * different days still confirms. A timeout, or no answer to an http address the
 * browser sent over https, neither extends nor ends the dead run, and no answer
 * from a barred site ends it. A redirect not followed ends a run found through
 * redirects, since only checks that follow them find those.
 */
export function nextLinkRow(row: LinkRow, outcome: LinkOutcome, now: number, random: () => number, day: (time: number) => string = localDay, recheck: number = LINK_PACING.recheckMs): LinkRow {
  const today = day(now);
  const next: LinkRow = { id: row.id, address: row.address, status: row.status, due: row.due, checkedAt: now, outcome };
  if (row.okAt !== undefined) next.okAt = row.okAt;
  const answered = !(outcome.type === "unreachable" || outcome.type === "redirect");
  const ended = outcome.type === "ok" || outcome.type === "moved";
  const redirected = outcome.type === "redirects" && row.broken !== undefined && "final" in row.broken.last && row.broken.last.final !== undefined;
  if (isBroken(outcome)) next.broken = extendBroken(row.broken, outcome, today, now);
  else if (!ended && !redirected && row.broken !== undefined) next.broken = row.broken;
  const barred = outcome.type === "unreachable" && outcome.barred === true;
  if (noAnswer(outcome)) next.dead = extend(row.dead, outcome, today, now);
  else if (!answered && !barred && row.dead !== undefined) next.dead = row.dead;
  if (outcome.type === "moved") next.moved = row.moved?.last.final === outcome.final ? extend(row.moved, outcome, today, now) : extend(undefined, outcome, today, now);
  else if (couldntTell(outcome) && outcome.type !== "redirects" && row.moved !== undefined) next.moved = row.moved;
  if (ended) next.okAt = now;
  const tries = couldntTell(outcome) ? (row.tries ?? 0) + 1 : 0;
  if (tries > 0) next.tries = tries;
  next.status = linkStatus(next);
  const confirming = (next.status === "pending" || (next.moved !== undefined && next.status !== "moved")) && !couldntTell(outcome);
  const backoff = LINK_PACING.backoffMs[Math.min(tries, LINK_PACING.backoffMs.length) - 1];
  const confirmWait = LINK_PACING.confirmMs + Math.floor(random() * LINK_PACING.confirmSpreadMs);
  // A run only a page's title found waits, after its first two recent days, until its recent days can span `titledSpanMs`.
  const days = next.broken === undefined ? [] : recent(next.broken.days);
  const titled = next.status === "pending" && next.broken !== undefined && days.length >= LINK_PACING.titledDays - 1 && recent(hardDays(next.broken), days.at(-1)).length < LINK_PACING.brokenDays - 1;
  const wait = confirming
    ? titled
      ? Math.max(confirmWait, LINK_PACING.titledSpanMs - span(days) + confirmWait)
      : confirmWait
    : backoff !== undefined && next.status !== "broken"
      ? Math.min(jittered(backoff, 0.1, random), recheck)
      : jittered(recheck, LINK_PACING.recheckJitter, random);
  next.due = now + wait;
  return next;
}

export function linkView(row: LinkRow | undefined, address: string): LinkView | undefined {
  if (row === undefined || row.address !== address) return undefined;
  const view: LinkView = { status: row.status };
  if (row.checkedAt !== undefined) view.checkedAt = row.checkedAt;
  const shown = row.status === "broken" ? brokenConfirmed(row.broken) ? row.broken : row.dead : row.status === "moved" || (row.status === "ok" && row.outcome?.type === "moved") ? row.moved : row.status === "pending" ? row.broken : undefined;
  const outcome = shown?.last ?? row.outcome;
  if (shown !== undefined) view.since = shown.since;
  if (outcome !== undefined) view.outcome = outcome;
  const final = outcome !== undefined && "final" in outcome ? outcome.final : undefined;
  if (final !== undefined && final !== address) view.finalAddress = final;
  if (outcome?.type === "ok" && outcome.variant !== undefined) view.variant = outcome.variant;
  return view;
}

export interface LinkResponse {
  status: number;
  url: string;
  type: string;
  /** Headers that mark bot walls, by lowercase name. */
  headers: Record<string, string>;
  prefix?: string;
}

const SIGN_IN_PATH = /(^|\/)(log-?in|sign-?in|sign_in|signon|auth|sso|session(s)?\/new|users\/sign_in|accounts?\/login|oauth2?\/authorize|servicelogin|cas\/login|saml2?)(\/|\.[a-z]+$|$)/i;

const SIGN_IN_HOSTS = ["accounts.google.com", "login.microsoftonline.com", "login.live.com", "login.windows.net", "appleid.apple.com", "id.atlassian.com", "login.salesforce.com", "auth0.com", "okta.com", "onelogin.com", "login.yahoo.com", "signin.aws.amazon.com", "account.proton.me", "sso.godaddy.com"];

/** Sites that answer 404 for a private page, so a 404 there doesn't say the page is gone. */
const HIDING_HOSTS = ["github.com", "githubusercontent.com", "gitlab.com", "bitbucket.org", "codeberg.org", "gitea.com"];

/**
 * Sites that Chrome or Firefox keeps every extension from reaching, whatever
 * access it has, so no answer from one says nothing about the page. Chrome bars
 * its web store's hosts; Firefox bars those in its preference
 * `extensions.webextensions.restrictedDomains`.
 */
const BARRED_HOSTS = new Set([
  "chromewebstore.google.com",
  "chrome.google.com",
  "accounts-static.cdn.mozilla.net",
  "accounts.firefox.com",
  "addons.cdn.mozilla.net",
  "addons.mozilla.org",
  "api.accounts.firefox.com",
  "content.cdn.mozilla.net",
  "discovery.addons.mozilla.org",
  "oauth.accounts.firefox.com",
  "profile.accounts.firefox.com",
  "support.mozilla.org",
  "sync.services.mozilla.com",
]);

export function barredSite(address: string): boolean {
  return URL.canParse(address) && BARRED_HOSTS.has(new URL(address).hostname.replace(/\.$/, ""));
}

export const PARKING_HOSTS = ["sedoparking.com", "sedo.com", "parkingcrew.net", "bodis.com", "above.com", "parklogic.com", "afternic.com", "dan.com", "hugedomains.com", "undeveloped.com", "buydomains.com", "domainmarket.com", "atom.com", "squadhelp.com", "perfectdomain.com", "parkingpage.namecheap.com", "domainnamesales.com", "efty.com", "domainlore.com", "brandbucket.com"];

const PARKED_TITLES = [/\bdomain\b.*\b(is|may be) for sale\b/, /^[a-z0-9-]+(\.[a-z0-9-]+)+ (is|may be) for sale\b/, /\bfor sale\b.*\bdomain\b/, /\bbuy this domain\b/, /\bthis domain (name )?(is|has been) (parked|registered)\b/, /\bparked (free|domain)\b/, /^domain parking$/];

const NOT_FOUND_TITLES = new Set([
  "404",
  "404 not found",
  "404 page not found",
  "404 error",
  "error 404",
  "error 404 not found",
  "not found",
  "page not found",
  "file not found",
  "page does not exist",
  "page doesn't exist",
  "this page does not exist",
  "this page doesn't exist",
  "page cannot be found",
  "page can't be found",
  "the page cannot be found",
  "the page you requested could not be found",
  "oops page not found",
  "sorry page not found",
  "nothing found",
  "error page not found",
]);

const WALL_TITLES = [/^just a moment\b/, /^attention required/, /^access denied$/, /\bare you a (robot|human)\b/, /^robot or human\b/, /\bverify you are (a )?human\b/, /^pardon our interruption\b/, /\bincapsula incident\b/, /\bddos-guard\b/, /^checking your browser\b/, /^security check\b/, /^one more step\b/];

/** Titles of bot walls only on an error page: a page that answers 2xx can be about these. */
const WALL_ERROR_TITLES = [/\bcloudflare\b/, /\bcaptcha\b/];

const WALL_MOVED_TITLES = [/^captcha( (page|check|challenge|verification))?$/];

const WALL_HEADERS: [string, RegExp][] = [
  ["cf-mitigated", /challenge/],
  ["x-datadome", /./],
  ["x-amzn-waf-action", /captcha|challenge|block/],
];

function onHost(host: string, hosts: readonly string[]): boolean {
  return hosts.some((each) => host === each || host.endsWith(`.${each}`));
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'", "#039": "'", mdash: "—", ndash: "–", middot: "·", raquo: "»", laquo: "«" };

export function htmlTitle(prefix: string): string | undefined {
  const match = /<title\b[^>]*>([^<]{0,500})<\/title/i.exec(prefix);
  if (match === null) return undefined;
  return (match[1] as string)
    .replace(/&(#?\w+);/g, (whole, name: string) => ENTITIES[name.toLowerCase()] ?? (/^#\d+$/.test(name) ? String.fromCodePoint(Math.min(Number(name.slice(1)), 0x10ffff)) : whole))
    .replace(/\s+/g, " ")
    .trim();
}

export function metaRefresh(prefix: string, base: string): string | undefined {
  for (const tag of prefix.match(/<meta\b[^>]{0,1000}>/gi) ?? []) {
    if (!/http-equiv\s*=\s*["']?refresh/i.test(tag)) continue;
    const content = /content\s*=\s*(["'])(.*?)\1/i.exec(tag)?.[2] ?? /content\s*=\s*([^\s>]+)/i.exec(tag)?.[1];
    const parts = content === undefined ? null : /^\s*(\d+(?:\.\d+)?)\s*[;,]\s*(?:url\s*=\s*)?['"]?([^'"]+)['"]?\s*$/i.exec(content);
    if (parts === null || Number(parts[1]) > 5) continue;
    const target = URL.canParse(parts[2] as string, base) ? new URL(parts[2] as string, base) : undefined;
    if (target !== undefined && (target.protocol === "http:" || target.protocol === "https:")) return target.href;
  }
  return undefined;
}

export function softNotFound(title: string): boolean {
  const lowered = title.toLowerCase();
  const parts = lowered.split(/\s+[|·•—–\-:»«]+\s+|\s*::\s*/);
  return [lowered, ...parts].some((part) => NOT_FOUND_TITLES.has(part.replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/\s+/g, " ").trim()));
}

export function parkedTitle(title: string): boolean {
  const lowered = title.toLowerCase();
  return PARKED_TITLES.some((pattern) => pattern.test(lowered));
}

/** Whether a response shows a bot wall: its headers, or a title in its prefix; `moved` says a redirect led to it. */
export function botWall(response: Pick<LinkResponse, "status" | "headers" | "prefix">, moved = false): boolean {
  if (WALL_HEADERS.some(([name, pattern]) => pattern.test(response.headers[name] ?? ""))) return true;
  const title = response.prefix === undefined ? undefined : htmlTitle(response.prefix);
  const titles = [...WALL_TITLES, ...(response.status >= 200 && response.status < 300 ? [] : WALL_ERROR_TITLES), ...(moved ? WALL_MOVED_TITLES : [])];
  return title !== undefined && titles.some((pattern) => pattern.test(title.toLowerCase()));
}

export function homePath(path: string): boolean {
  return /^\/?(?:(?:[a-z]{2}(?:[-_][a-z]{2,4})?|home)\/?)?(?:index\.(?:html?|php|asp)|default\.aspx?)?$/i.test(path);
}

/** Whether a redirect keeps the page: the same path on the same site, or any address on it when `from` is a home page. */
export function trivialMove(from: string, to: string): boolean {
  const [a, b] = [new URL(from), new URL(to)];
  if (hostSite(a.hostname) !== hostSite(b.hostname)) return false;
  if (homePath(a.pathname)) return true;
  const path = (url: URL) => url.pathname.replace(/\/+$/, "").toLowerCase();
  return path(a) === path(b);
}

export function signInPage(url: string, bookmark: string): boolean {
  const [to, from] = [new URL(url), new URL(bookmark)];
  if (onHost(to.hostname, SIGN_IN_HOSTS)) return true;
  return registrable(to.hostname) === registrable(from.hostname) && SIGN_IN_PATH.test(to.pathname);
}

/** Approximates the registrable domain without the public suffix list: the last two labels, or three under a short second-level label such as `co.uk`. */
export function registrable(host: string): string {
  const labels = host.toLowerCase().replace(/\.$/, "").split(".");
  const two = labels.slice(-2);
  const short = labels.length >= 3 && (labels.at(-1) as string).length === 2 && /^(co|com|net|org|ac|gov|edu|or|ne|go|gob|nic|mil)$/.test(two[0] as string);
  return (short ? labels.slice(-3) : two).join(".");
}

/** What a check keeps of an address a redirect led to: no query, fragment, user name, or password. */
export function addressPath(address: string): string {
  if (!URL.canParse(address)) return address;
  const url = new URL(address);
  return `${url.origin}${url.pathname}`;
}

/**
 * Variants of `address` that a site may serve while the address itself
 * redirects, fewest changes first: https for http, with or without `www.`, and
 * with or without the final slash.
 *
 * `www.` is added only to a host of two labels, since a name under a deeper host
 * can belong to someone else, such as a bucket under a storage provider's name.
 * The host changes only for an address without a query, since a query can hold a
 * signature meant for the bookmark's own host.
 */
export function addressVariants(address: string): string[] {
  if (!URL.canParse(address)) return [];
  const base = new URL(address);
  base.hash = "";
  const host = base.hostname;
  const labels = host.replace(/\.$/, "").split(".");
  const named = !/^[\d.]+$/.test(host) && !host.startsWith("[");
  const toggles: ((url: URL) => void)[] = [];
  if (base.protocol === "http:") toggles.push((url) => void (url.protocol = "https:"));
  const other = host.startsWith("www.") && labels.length >= 3 ? host.slice(4) : !host.startsWith("www.") && labels.length === 2 ? `www.${host}` : undefined;
  if (named && other !== undefined && base.search === "") toggles.push((url) => void (url.hostname = other));
  // A path of slashes alone has no slash variant, since dropping them leads to the home page.
  if (/[^/]/.test(base.pathname)) toggles.push((url) => void (url.pathname = url.pathname.endsWith("/") ? url.pathname.replace(/\/+$/, "") : `${url.pathname}/`));
  const combos = Array.from({ length: (1 << toggles.length) - 1 }, (_, i) => i + 1).sort((a, b) => bits(a) - bits(b) || a - b);
  const variants: string[] = [];
  for (const combo of combos) {
    const url = new URL(base.href);
    toggles.forEach((toggle, i) => {
      if ((combo & (1 << i)) !== 0) toggle(url);
    });
    if (url.href !== base.href && registrable(url.hostname) === registrable(host) && !variants.includes(url.href)) variants.push(url.href);
  }
  return variants.slice(0, 4);
}

function bits(value: number): number {
  let count = 0;
  for (let rest = value; rest > 0; rest >>= 1) count += rest & 1;
  return count;
}

/** `refused` names addresses the checker never requests, so a meta refresh to one reads as `redirect`. */
export interface ClassifyOptions {
  follow: boolean;
  refused?: (address: string) => boolean;
}

/**
 * Classifies a check's final response for the bookmark at `address`. Never
 * throws: what it can't tell reads as `ok` for a 2xx answer and as `error`
 * otherwise. Without `follow`, the response is the address's own answer, so
 * nothing reads as moved.
 */
export function classifyResponse(address: string, response: LinkResponse, options: ClassifyOptions = { follow: true }): LinkOutcome {
  try {
    return classify(address, response, options);
  } catch {
    return response.status >= 200 && response.status < 300 ? { type: "ok" } : { type: "error", status: response.status };
  }
}

function classify(address: string, response: LinkResponse, options: ClassifyOptions): LinkOutcome {
  const { status } = response;
  const reached = options.follow && URL.canParse(response.url) ? new URL(response.url).href : address;
  const moved = reached !== address;
  const final = addressPath(reached);
  const at = moved ? { final } : {};
  const title = response.prefix === undefined ? undefined : htmlTitle(response.prefix);
  const finalHost = new URL(reached).hostname;
  if (status === 404 && onHost(finalHost, HIDING_HOSTS)) return { type: "signin", status, ...at };
  if (status === 404 || status === 410) return { type: "gone", status, ...at };
  if (status === 429) return { type: "blocked", status };
  if (status === 401) return { type: "signin", status, ...at };
  if (status === 403) return botWall(response) ? { type: "blocked", status } : { type: "signin", status, ...at };
  if (status >= 500) return botWall(response) ? { type: "blocked", status } : { type: "error", status };
  if (status < 200 || status >= 300) return { type: "error", status };
  // A bookmark on a parking service's own site is a page like any other, whatever it is titled or redirects to.
  if (!onHost(new URL(address).hostname, PARKING_HOSTS) && (onHost(finalHost, PARKING_HOSTS) || (title !== undefined && parkedTitle(title)))) return { type: "replaced", why: "parked", ...at };
  if (title !== undefined && botWall(response, moved && !trivialMove(address, reached))) return { type: "blocked", status };
  if (moved && signInPage(reached, address)) return { type: "signin", final };
  if (title !== undefined && softNotFound(title)) return { type: "soft404", ...at };
  if (!options.follow) return { type: "ok" };
  const refresh = response.prefix === undefined ? undefined : metaRefresh(response.prefix, reached);
  if (refresh !== undefined && options.refused?.(refresh) === true) return { type: "redirect" };
  const target = refresh !== undefined && refresh !== reached ? refresh : reached;
  if (target === address || trivialMove(address, target)) return { type: "ok", ...(target !== address && { final: addressPath(target) }) };
  const deep = !homePath(new URL(address).pathname);
  const home = homePath(new URL(target).pathname);
  if (deep && home) return { type: "replaced", why: hostSite(new URL(target).hostname) === hostSite(new URL(address).hostname) ? "home" : "site", final: addressPath(target) };
  if (signInPage(target, address)) return { type: "signin", final: addressPath(target) };
  return { type: "moved", final: addressPath(target) };
}
