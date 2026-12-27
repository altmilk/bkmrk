// The shapes must match core's `BookmarkDetails`.
import type { IconName } from "./icons/icons.ts";

export type DetailsType = "article" | "product" | "recipe" | "post" | "video" | "repository" | "snippet" | "paper" | "question" | "discussion" | "book" | "movie" | "podcast" | "music" | "event" | "place" | "app" | "job";
export type Duration = { minutes: number } | { text: string };
export type Availability = "in-stock" | "out-of-stock" | "preorder" | "unknown";

export interface Rating {
  /** On a scale of 0 to 5. */
  value: number;
  count?: number;
}

export interface Price {
  text: string;
  amount: number;
}

export interface ArticleDetails {
  type: "article";
  headline?: string;
  description?: string;
  authors?: string[];
  publisher?: string;
  published?: number;
  modified?: number;
  section?: string;
  wordCount?: number;
}

export interface ProductDetails {
  type: "product";
  name?: string;
  brand?: string;
  description?: string;
  price?: Price;
  currency?: string;
  lowPrice?: number;
  highPrice?: number;
  availability?: Availability;
  rating?: Rating;
  sku?: string;
  gtin?: string;
  priceReadAt?: number;
  previousPrice?: { text: string; amount: number; currency?: string; readAt: number };
}

export interface RecipeDetails {
  type: "recipe";
  name?: string;
  description?: string;
  authors?: string[];
  yield?: string;
  prep?: Duration;
  cook?: Duration;
  total?: Duration;
  ingredients?: string[];
  steps?: string[];
  sections?: { name: string; start: number }[];
  cuisine?: string[];
  category?: string[];
  keywords?: string[];
  calories?: string;
  rating?: Rating;
}

export type PostSite = "x" | "bluesky" | "mastodon" | "threads" | "reddit" | "hackernews" | "linkedin" | "other";

export interface PostDetails {
  type: "post";
  site: PostSite;
  /** `handle` has no leading `@`. */
  author: { name?: string; handle: string };
  text?: string;
  truncated?: true;
  published?: number;
  permalink: string;
  quoted?: { author?: { name?: string; handle?: string }; text?: string; truncated?: true; permalink?: string };
  replyTo?: { handle?: string; permalink?: string };
  counts?: { replies?: number; reposts?: number; likes?: number; views?: number; readAt?: number };
  media?: { images?: number; videos?: number; alt?: string[] };
  lang?: string;
}

export interface VideoDetails {
  type: "video";
  channel?: string;
  /** In seconds. */
  duration?: number;
  published?: number;
  description?: string;
  views?: number;
  viewsReadAt?: number;
}

export interface RepositoryDetails {
  type: "repository";
  /** A GitLab project's groups joined by `/`. */
  owner: string;
  name: string;
  description?: string;
  language?: string;
  license?: string;
  topics?: string[];
  stars?: number;
  forks?: number;
  defaultBranch?: string;
  archived?: true;
  fork?: true;
  countsReadAt?: number;
}

export interface SnippetFile {
  /** Without a folder. */
  name: string;
  language?: string;
  lines?: number;
  bytes?: number;
  /** How many lines its text takes in the page text, after its name's line and a blank line. */
  textLines?: number;
}

/** The line a snippet's page text ends with when its files were cut; must match core's `SNIPPET_CUT_LINE`. */
export const SNIPPET_CUT_LINE = "bkmrk cut the rest of the files here.";

export interface SnippetDetails {
  type: "snippet";
  owner?: string;
  description?: string;
  files?: SnippetFile[];
  moreFiles?: number;
  visibility?: "public" | "secret" | "internal" | "private";
  stars?: number;
  forks?: number;
  created?: number;
  updated?: number;
  countsReadAt?: number;
}

export interface PaperDetails {
  type: "paper";
  title: string;
  /** As the page writes them: "Ferro, Ana" or "Ana Ferro". */
  authors?: string[];
  /** How many authors the page lists, when that is more than `authors` holds. */
  authorCount?: number;
  venue?: string;
  /** "2017", "2017-06", or "2017-06-12". */
  date?: string;
  abstract?: string;
  doi?: string;
  arxiv?: string;
  volume?: string;
  issue?: string;
  pages?: string;
}

export interface QuestionBlock {
  text: string;
  code?: true;
}

export interface QuestionAnswer {
  body?: QuestionBlock[];
  truncated?: true;
  author?: string;
  published?: number;
  /** Votes, which can be negative. */
  score?: number;
  accepted?: true;
  /** Set when the page's address names it, as an answer's permalink does. */
  linked?: true;
}

export interface QuestionDetails {
  type: "question";
  body?: QuestionBlock[];
  truncated?: true;
  author?: string;
  published?: number;
  tags?: string[];
  answers?: number;
  score?: number;
  /** The accepted answer, else the top-voted one, or the one the page's address names. */
  answer?: QuestionAnswer;
  countsReadAt?: number;
}

export interface DiscussionDetails {
  type: "discussion";
  body?: QuestionBlock[];
  truncated?: true;
  author?: string;
  published?: number;
  forum?: string;
  tags?: string[];
  comments?: number;
  score?: number;
  linkHost?: string;
  countsReadAt?: number;
}

/** A rating on the page's own scale: `value` from 0 to `best`. */
export interface MediaRating {
  value: number;
  best: number;
  count?: number;
}

export interface BookDetails {
  type: "book";
  authors?: string[];
  publisher?: string;
  /** "2025", "2025-03", or "2025-03-04". */
  date?: string;
  /** 13 digits. */
  isbn?: string;
  pages?: number;
  edition?: string;
  format?: string;
  series?: string;
  position?: string;
  genres?: string[];
  description?: string;
  rating?: MediaRating;
  ratingReadAt?: number;
}

export interface MovieDetails {
  type: "movie";
  kind: "movie" | "series" | "episode";
  series?: string;
  season?: number;
  episode?: number;
  directors?: string[];
  cast?: string[];
  date?: string;
  /** In whole minutes. */
  runtime?: number;
  genres?: string[];
  contentRating?: string;
  description?: string;
  rating?: MediaRating;
  ratingReadAt?: number;
}

export interface PodcastDetails {
  type: "podcast";
  kind: "episode" | "show";
  show?: string;
  season?: number;
  episode?: number;
  date?: string;
  /** In seconds. */
  duration?: number;
  hosts?: string[];
  description?: string;
}

export interface MusicDetails {
  type: "music";
  kind: "album" | "track";
  artists?: string[];
  album?: string;
  date?: string;
  /** In seconds. */
  duration?: number;
  trackCount?: number;
  tracks?: string[];
  label?: string;
  genres?: string[];
}

export type MediaDetails = BookDetails | MovieDetails | PodcastDetails | MusicDetails;

export type EventStatus = "scheduled" | "cancelled" | "postponed" | "rescheduled";

export interface EventDetails {
  type: "event";
  /** `YYYY-MM-DD`, `YYYY-MM-DDTHH:MM`, or that with `Z` or `±HH:MM`, as the page wrote it. */
  start: string;
  end?: string;
  venue?: string;
  locality?: string;
  region?: string;
  country?: string;
  attendance?: "offline" | "online" | "mixed";
  status?: EventStatus;
  organizer?: string;
  performers?: string[];
  price?: { min: number; max?: number; currency?: string };
  description?: string;
  priceReadAt?: number;
}

export type PlaceKind = "restaurant" | "cafe" | "bar" | "hotel" | "shop" | "attraction" | "other";

/** `day` from 1 (Monday) to 7 (Sunday); `opens` and `closes` as `HH:MM`. */
export interface OpeningHours {
  day: number;
  opens: string;
  closes: string;
}

export interface PlaceDetails {
  type: "place";
  kind: PlaceKind;
  street?: string;
  locality?: string;
  region?: string;
  postalCode?: string;
  country?: string;
  phone?: string;
  hours?: OpeningHours[];
  cuisines?: string[];
  priceRange?: string;
  rating?: MediaRating;
  ratingReadAt?: number;
}

export interface AppDetails {
  type: "app";
  kind: "app" | "game";
  developer?: string;
  publisher?: string;
  platforms?: string[];
  category?: string;
  genres?: string[];
  price?: number;
  currency?: string;
  rating?: MediaRating;
  version?: string;
  released?: string;
  contentRating?: string;
  description?: string;
  priceReadAt?: number;
  ratingReadAt?: number;
}

export type Employment = "full-time" | "part-time" | "contract" | "internship";

export interface JobDetails {
  type: "job";
  organization?: string;
  locations?: { locality?: string; region?: string; country?: string }[];
  remote?: true;
  remoteAreas?: string[];
  employment?: Employment[];
  salary?: { min?: number; max?: number; currency?: string; unit?: "hour" | "day" | "week" | "month" | "year" };
  posted?: string;
  validThrough?: string;
  description?: string;
  salaryReadAt?: number;
}

export type EntityDetails = EventDetails | PlaceDetails | AppDetails | JobDetails;

export type BookmarkDetails = ArticleDetails | ProductDetails | RecipeDetails | PostDetails | VideoDetails | RepositoryDetails | SnippetDetails | PaperDetails | QuestionDetails | DiscussionDetails | MediaDetails | EntityDetails;

export const AVAILABILITY_LABELS: Record<Availability, string | undefined> = { "in-stock": "In stock", "out-of-stock": "Out of stock", preorder: "Preorder", unknown: undefined };

const count = new Intl.NumberFormat();
const score = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const shortDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const longDay = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

/** "45 min", "1 hr 10 min", or "2 hr"; a duration the page wrote as text stays as written. */
export function durationText(duration: Duration): string {
  if ("text" in duration) return duration.text;
  const { minutes } = duration;
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} hr` : `${hours} hr ${rest} min`;
}

export function totalTime(details: RecipeDetails): Duration | undefined {
  if (details.total !== undefined) return details.total;
  const parts = [details.prep, details.cook].filter((part) => part !== undefined);
  if (parts.length === 0) return undefined;
  if (parts.every((part) => "minutes" in part)) return { minutes: parts.reduce((sum, part) => sum + part.minutes, 0) };
  return parts.length === 1 ? parts[0] : undefined;
}

export function amountText(amount: number, currency: string | undefined): string {
  if (currency !== undefined) {
    try {
      return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(amount);
    } catch {
      // A code Intl doesn't know formats as a plain number.
    }
  }
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(amount);
}

/** "$129.00", or the price as the page wrote it when the currency doesn't format. */
export function moneyText(price: { text: string; amount: number }, currency: string | undefined): string {
  if (currency === undefined) return price.text;
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(price.amount);
  } catch {
    return price.text;
  }
}

export function ratingText(rating: Rating): string {
  const of = `${score.format(rating.value)} of 5`;
  return rating.count === undefined ? of : `${of} · ${count.format(rating.count)} ${rating.count === 1 ? "rating" : "ratings"}`;
}

export function dayLabel(time: number, now = Date.now()): string {
  return new Date(time).getFullYear() === new Date(now).getFullYear() ? shortDay.format(time) : longDay.format(time);
}

/** "Serves 4" for "4" or "4 servings", and the page's words otherwise. */
export function servings(yields: string): string {
  const count = /^(\d+)(?:\s+servings?)?$/iu.exec(yields.trim())?.[1];
  return count === undefined ? yields : `Serves ${count}`;
}

export function initials(name: string): string {
  const letters = name
    .split(/\s+/u)
    .filter((part) => part !== "")
    .slice(0, 2)
    .map((part) => [...part][0] ?? "");
  return letters.join("").toLocaleUpperCase();
}

export function ratingValue(rating: Rating): string {
  return score.format(rating.value);
}

export function handleText(site: PostSite, handle: string): string {
  if (site === "reddit") return `u/${handle}`;
  return site === "hackernews" || site === "linkedin" ? handle : `@${handle}`;
}

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

export function countsText(counts: NonNullable<PostDetails["counts"]>): string {
  const parts: [number | undefined, string, string][] = [
    [counts.replies, "reply", "replies"],
    [counts.reposts, "repost", "reposts"],
    [counts.likes, "like", "likes"],
    [counts.views, "view", "views"],
  ];
  return parts.flatMap(([value, one, many]) => (value === undefined ? [] : [`${compact.format(value)} ${value === 1 ? one : many}`])).join(" · ");
}

export function mediaText(media: NonNullable<PostDetails["media"]>): string {
  const parts: string[] = [];
  if (media.images !== undefined) parts.push(`${count.format(media.images)} ${media.images === 1 ? "image" : "images"}`);
  if (media.videos !== undefined) parts.push(`${count.format(media.videos)} ${media.videos === 1 ? "video" : "videos"}`);
  return parts.join(", ");
}

export function clockText(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = String(seconds % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

export function videoFact(details: VideoDetails): string | undefined {
  const parts = [details.channel, details.duration === undefined ? undefined : clockText(details.duration)].filter((part) => part !== undefined);
  return parts.length === 0 ? undefined : parts.join(" · ");
}

export function viewsText(views: number): string {
  return `${compact.format(views)} ${views === 1 ? "view" : "views"}`;
}

export function starsText(stars: number): string {
  return `${compact.format(stars)} ${stars === 1 ? "star" : "stars"}`;
}

export function repositoryCounts(details: { stars?: number; forks?: number }): string {
  const parts: [number | undefined, string, string][] = [
    [details.stars, "star", "stars"],
    [details.forks, "fork", "forks"],
  ];
  return parts.flatMap(([value, one, many]) => (value === undefined ? [] : [`${count.format(value)} ${value === 1 ? one : many}`])).join(" · ");
}

export function repositoryName(details: RepositoryDetails): string {
  return `${details.owner}/${details.name}`;
}

export function repositoryFact(details: RepositoryDetails): string | undefined {
  const parts = [details.language, details.stars === undefined ? undefined : starsText(details.stars)].filter((part) => part !== undefined);
  return parts.length === 0 ? undefined : parts.join(" · ");
}

export function snippetFileCount(details: SnippetDetails): number {
  return (details.files?.length ?? 0) + (details.moreFiles ?? 0);
}

export function snippetFact(details: SnippetDetails): string | undefined {
  const files = snippetFileCount(details);
  if (files === 1 && details.files?.[0] !== undefined) return details.files[0].name;
  const language = details.files?.find((file) => file.language !== undefined)?.language;
  const parts = [files > 1 ? `${count.format(files)} files` : undefined, language].filter((part) => part !== undefined);
  return parts.length === 0 ? details.owner : parts.join(" · ");
}

export function visibilityLabel(visibility: NonNullable<SnippetDetails["visibility"]>): string {
  return { public: "Public", secret: "Secret", internal: "Internal", private: "Private" }[visibility];
}

export function snippetFileFacts(file: SnippetFile): string {
  const parts = [file.language, file.lines === undefined ? undefined : `${count.format(file.lines)} ${file.lines === 1 ? "line" : "lines"}`, file.bytes === undefined ? undefined : `${count.format(file.bytes)} ${file.bytes === 1 ? "byte" : "bytes"}`];
  return parts.filter((part) => part !== undefined).join(" · ");
}

const SUFFIXES = /^(?:jr|sr|ii|iii|iv)\.?$/i;

/** "Ana Ferro" for a name written family name first as "Ferro, Ana"; other names as written. */
export function authorName(name: string): string {
  const parts = name.split(",").map((part) => part.trim());
  return parts.length === 2 && parts[0] !== "" && parts[1] !== "" && !SUFFIXES.test(parts[1] as string) ? `${parts[1]} ${parts[0]}` : name;
}

/** A name's family name: the part before the comma of "Ferro, Ana", else the last word that isn't a suffix such as "Jr.". */
export function familyName(name: string): string {
  if (authorName(name) !== name) return (name.split(",")[0] as string).trim();
  const words = name.replace(/,/g, " ").split(/\s+/u).filter((word) => word !== "");
  const last = words.length > 1 && SUFFIXES.test(words.at(-1) as string) ? words.at(-2) : words.at(-1);
  return last ?? name;
}

function authorTotal(details: PaperDetails): number {
  return Math.max(details.authorCount ?? 0, details.authors?.length ?? 0);
}

/** A paper's authors by family name, as a citation names them: "Mensah", "Moreau and Sato", "Ferro et al.". */
export function paperAuthors(details: PaperDetails): string | undefined {
  const [first, second] = details.authors ?? [];
  if (first === undefined) return undefined;
  const total = authorTotal(details);
  if (total === 1) return familyName(first);
  return total === 2 && second !== undefined ? `${familyName(first)} and ${familyName(second)}` : `${familyName(first)} et al.`;
}

export function authorNames(details: PaperDetails, shown = Infinity): string {
  return (details.authors ?? []).slice(0, shown).map(authorName).join(", ");
}

export function authorsLeft(details: PaperDetails, shown = Infinity): string {
  return count.format(authorTotal(details) - Math.min(shown, details.authors?.length ?? 0));
}

export function authorList(details: PaperDetails, shown = Infinity): string | undefined {
  const names = authorNames(details, shown);
  if (names === "") return undefined;
  const more = authorTotal(details) - Math.min(shown, details.authors?.length ?? 0);
  return more > 0 ? `${names}, and ${authorsLeft(details, shown)} more` : names;
}

const paperMonth = new Intl.DateTimeFormat(undefined, { month: "short", year: "numeric", timeZone: "UTC" });
const paperDay = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });

/** A paper's date to the precision it has: "2017", "Jun 2017", "Jun 12, 2017". */
export function paperDate(date: string): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number | undefined, number | undefined];
  if (month === undefined) return String(year);
  const time = new Date(Date.UTC(2000, month - 1, day ?? 1));
  time.setUTCFullYear(year);
  return (day === undefined ? paperMonth : paperDay).format(time);
}

export function paperPart(details: PaperDetails): string | undefined {
  const parts = [details.volume === undefined ? undefined : `vol. ${details.volume}`, details.issue === undefined ? undefined : `no. ${details.issue}`, details.pages === undefined ? undefined : /^\d+\s*[-–]\s*\d+$/.test(details.pages) ? `pp. ${details.pages}` : details.pages].filter((part) => part !== undefined);
  return parts.length === 0 ? undefined : parts.join(", ");
}

export function paperIds(details: PaperDetails): string | undefined {
  const parts = [details.doi === undefined ? undefined : `DOI ${details.doi}`, details.arxiv === undefined ? undefined : `arXiv ${details.arxiv}`].filter((part) => part !== undefined);
  return parts.length === 0 ? undefined : parts.join(" · ");
}

export function paperFact(details: PaperDetails): string | undefined {
  const parts = [paperAuthors(details) ?? details.venue, details.date?.slice(0, 4)].filter((part) => part !== undefined);
  return parts.length === 0 ? undefined : parts.join(" · ");
}

export function answersText(answers: number): string {
  return answers === 0 ? "No answers" : `${count.format(answers)} ${answers === 1 ? "answer" : "answers"}`;
}

export function questionFact(details: QuestionDetails): string | undefined {
  const parts: string[] = [];
  if (details.answers !== undefined) parts.push(answersText(details.answers));
  if (details.answer?.accepted === true) parts.push("accepted");
  return parts.length === 0 ? undefined : parts.join(" · ");
}

export function blocksText(blocks: readonly QuestionBlock[] | undefined): string {
  return (blocks ?? []).map((block) => block.text).join("\n\n");
}

export function answerLabel(answer: QuestionAnswer): string {
  if (answer.accepted === true) return "Accepted answer";
  return answer.linked === true ? "Linked answer" : "Top answer";
}

export function votesText(score: number): string {
  return `${count.format(score)} ${Math.abs(score) === 1 ? "vote" : "votes"}`;
}

export function commentsText(comments: number): string {
  return comments === 0 ? "No comments" : `${count.format(comments)} ${comments === 1 ? "comment" : "comments"}`;
}

export function pointsText(score: number): string {
  return `${count.format(score)} ${Math.abs(score) === 1 ? "point" : "points"}`;
}

export function discussionCounts(details: DiscussionDetails): string | undefined {
  const parts = [details.comments === undefined ? undefined : commentsText(details.comments), details.score === undefined ? undefined : pointsText(details.score)].filter((part) => part !== undefined);
  return parts.length === 0 ? undefined : parts.join(" · ");
}

export function discussionFact(details: DiscussionDetails): string | undefined {
  if (details.comments !== undefined) return commentsText(details.comments);
  return details.score === undefined ? details.author : pointsText(details.score);
}

/** In pixels of Inter at the row's 12px: the fact's box is 8rem, 112 pixels at the manager's 14px root, less room for rounding. */
const FACT_WIDTH = 110;

/** Inter's advance widths at 12px, in pixels, for the characters from U+0020 to U+007E, measured with the manager's font features. */
const ADVANCES = [
  3.2, 3.5, 5.6, 7.6, 7.7, 11.8, 7.7, 3.6, 4.7, 4.7, 7.8, 7.8, 3.2, 7.8, 3.2, 4.3, 7.8, 7.8, 7.8, 7.8, 7.8, 7.8, 7.8, 7.8, 7.8, 7.8, 3.2, 3.2, 7.8, 7.8, 7.8, 6.1, 11.6, 8.5, 7.9, 8.8, 8.7, 7.2, 7.1, 9, 8.9, 3.2, 6.9, 8.1, 6.8, 10.8, 9, 9.2, 7.7, 9.2, 7.7, 7.7, 7.7, 8.9, 8.5, 12.1, 8.2, 8.1, 7.5, 4.7, 3.8, 4.7,
  5.7, 5.5, 3.9, 6.7, 7.3, 6.9, 7.3, 7, 4, 7.4, 7.1, 2.9, 2.9, 6.6, 2.9, 10.5, 7.1, 7.2, 7.3, 7.3, 4.7, 6.3, 3.9, 7.1, 6.7, 9.8, 6.6, 6.7, 6.6, 4.7, 4, 4.7, 7.8,
];

const EXTRA_ADVANCES: Readonly<Record<string, number>> = { "·": 3.5, "…": 10.4 };

/** The width of `text` in Inter at 12px, or `undefined` when it holds a character `ADVANCES` doesn't cover, such as CJK or emoji. */
export function factWidth(text: string): number | undefined {
  let width = 0;
  for (const char of text) {
    const extra = EXTRA_ADVANCES[char];
    const base = char.normalize("NFD").codePointAt(0) ?? 0;
    if (extra !== undefined) width += extra;
    else if (base >= 0x20 && base <= 0x7e) width += ADVANCES[base - 0x20] ?? 0;
    else return undefined;
  }
  return width;
}

const TITLE_LIKE = /^(?:the|a|an)\s/iu;

/**
 * A name and the parts after it (`rest`), within `FACT_WIDTH`. When they don't fit, or the name can't be measured, the
 * name stands alone. A person's two-word name too wide even alone shortens to the family name.
 */
function nameFact(name: string | undefined, rest: (string | undefined)[], person = true): string | undefined {
  const tail = rest.filter((part) => part !== undefined);
  if (name === undefined) return tail.length > 0 ? tail.join(" · ") : undefined;
  const joined = [name, ...tail].join(" · ");
  const width = factWidth(joined);
  if (width !== undefined && width <= FACT_WIDTH) return joined;
  const alone = factWidth(name);
  const words = name.replace(/,/gu, " ").split(/\s+/u).filter((word) => word !== "");
  if (person && alone !== undefined && alone > FACT_WIDTH && words.length === 2 && !TITLE_LIKE.test(name)) {
    const family = familyName(name);
    const withTail = [family, ...tail].join(" · ");
    return (factWidth(withTail) ?? Infinity) <= FACT_WIDTH ? withTail : family;
  }
  return name;
}

export function shortMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest === 0 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 60)}h ${rest}m`;
}

export function secondsMinutes(seconds: number): number {
  return Math.max(1, Math.round(seconds / 60));
}

export function mediaRatingText(rating: MediaRating): string {
  const of = `${score.format(rating.value)} of ${count.format(rating.best)}`;
  return rating.count === undefined ? of : `${of} · ${count.format(rating.count)} ${rating.count === 1 ? "rating" : "ratings"}`;
}

export function episodeText(season: number | undefined, episode: number | undefined): string | undefined {
  const parts = [season === undefined ? undefined : `S${season}`, episode === undefined ? undefined : `E${episode}`].filter((part) => part !== undefined);
  return parts.length === 0 ? undefined : parts.join(" ");
}

export function workYear(date: string | undefined): string | undefined {
  return date?.slice(0, 4);
}

export function kindLabel(details: MediaDetails): string {
  if (details.type === "book") return "Book";
  if (details.type === "movie") return details.kind === "series" ? "TV series" : details.kind === "episode" ? "Episode" : "Movie";
  if (details.type === "podcast") return details.kind === "show" ? "Podcast show" : "Podcast";
  return details.kind === "track" ? "Track" : "Album";
}

export function bookFact(details: BookDetails): string | undefined {
  return nameFact(details.authors?.[0], [workYear(details.date)]);
}

export function movieFact(details: MovieDetails): string | undefined {
  if (details.kind === "episode") {
    const place = episodeText(details.season, details.episode);
    if (place !== undefined) return place;
  }
  const parts = [workYear(details.date), details.runtime === undefined ? undefined : shortMinutes(details.runtime)].filter((part) => part !== undefined);
  return parts.length === 0 ? undefined : parts.join(" · ");
}

export function podcastFact(details: PodcastDetails): string | undefined {
  return nameFact(details.show ?? details.hosts?.[0], [details.duration === undefined ? undefined : shortMinutes(secondsMinutes(details.duration))], details.show === undefined);
}

export function musicFact(details: MusicDetails): string | undefined {
  return nameFact(details.artists?.[0], [workYear(details.date)], false);
}

function mediaLine(details: MediaDetails): string {
  const year = workYear(details.date);
  const parts =
    details.type === "book"
      ? [details.authors?.[0], year]
      : details.type === "movie"
        ? details.kind === "episode"
          ? [details.series, episodeText(details.season, details.episode)]
          : [year, details.runtime === undefined ? undefined : durationText({ minutes: details.runtime })]
        : details.type === "podcast"
          ? [details.show ?? details.hosts?.[0], details.duration === undefined ? undefined : durationText({ minutes: secondsMinutes(details.duration) })]
          : [details.artists?.[0], details.kind === "track" ? details.album : year];
  return [kindLabel(details), ...parts.filter((part) => part !== undefined)].join(" · ");
}

/** `wall` holds the time as the page wrote it in a UTC instant, so formatting in UTC shows it unchanged; the offset is in minutes. */
interface WallTime {
  wall: number;
  clock: boolean;
  offset?: number;
}

function wallTime(text: string | undefined): WallTime | undefined {
  const match = text === undefined ? null : /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(Z|[+-]\d{2}:\d{2})?)?$/.exec(text);
  if (match === null) return undefined;
  const [, year, month, day, hour, minute, zone] = match as unknown as [string, string, string, string, string | undefined, string | undefined, string | undefined];
  const wall = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour ?? 0), Number(minute ?? 0));
  const offset = zone === undefined ? undefined : zone === "Z" ? 0 : (zone.startsWith("-") ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4, 6)));
  return { wall, clock: hour !== undefined, ...(offset !== undefined && { offset }) };
}

const wallDay = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const wallShortDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
const wallYearDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const wallClock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
const viewerTime = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });

export function offsetText(minutes: number): string {
  if (minutes === 0) return "UTC";
  const size = Math.abs(minutes);
  const rest = size % 60;
  return `UTC${minutes < 0 ? "−" : "+"}${Math.floor(size / 60)}${rest === 0 ? "" : `:${String(rest).padStart(2, "0")}`}`;
}

export function eventDay(time: string): string {
  const parts = wallTime(time);
  return parts === undefined ? time : wallDay.format(parts.wall);
}

export function eventClock(time: string, offset = true): string | undefined {
  const parts = wallTime(time);
  if (parts === undefined || !parts.clock) return undefined;
  const clock = wallClock.format(parts.wall);
  return offset && parts.offset !== undefined ? `${clock} ${offsetText(parts.offset)}` : clock;
}

/** "Sat, Dec 12, 2026, 7:30 PM – 11:00 PM UTC−6": the event's own offset, never converted. */
export function eventWhen(details: EventDetails): string {
  const start = wallTime(details.start);
  const end = wallTime(details.end);
  if (start === undefined) return details.start;
  const sameDay = end !== undefined && wallDay.format(end.wall) === wallDay.format(start.wall);
  const startClock = eventClock(details.start, end === undefined || !end.clock || end.offset !== start.offset);
  const head = startClock === undefined ? eventDay(details.start) : `${eventDay(details.start)}, ${startClock}`;
  if (end === undefined || details.end === undefined) return head;
  const endClock = eventClock(details.end);
  if (sameDay) return endClock === undefined ? head : `${head} – ${endClock}`;
  return `${head} – ${endClock === undefined ? eventDay(details.end) : `${eventDay(details.end)}, ${endClock}`}`;
}

/** An event's start in the viewer's own time zone; `undefined` when the page names no offset or the viewer's clock reads the same one. */
export function eventViewerTime(details: EventDetails): string | undefined {
  const start = wallTime(details.start);
  if (start?.offset === undefined || !start.clock) return undefined;
  const instant = start.wall - start.offset * 60_000;
  if (-new Date(instant).getTimezoneOffset() === start.offset) return undefined;
  return viewerTime.format(instant);
}

export function eventShortDay(time: string, now = Date.now()): string {
  const parts = wallTime(time);
  if (parts === undefined) return time;
  return new Date(parts.wall).getUTCFullYear() === new Date(now).getFullYear() ? wallShortDay.format(parts.wall) : wallYearDay.format(parts.wall);
}

export function statusLabel(status: EventStatus | undefined): string | undefined {
  return status === "cancelled" ? "Cancelled" : status === "postponed" ? "Postponed" : status === "rescheduled" ? "Rescheduled" : undefined;
}

export function attendanceLabel(attendance: NonNullable<EventDetails["attendance"]>): string {
  return attendance === "online" ? "Online" : attendance === "mixed" ? "In person and online" : "In person";
}

export function areaText(area: { locality?: string | undefined; region?: string | undefined; country?: string | undefined }): string | undefined {
  const parts = [area.locality, area.region ?? (area.locality === undefined ? undefined : area.country)].filter((part) => part !== undefined);
  if (parts.length === 0) return area.country;
  return parts.join(", ");
}

export function ticketText(price: NonNullable<EventDetails["price"]>): string {
  if (price.min === 0 && (price.max === undefined || price.max === 0)) return "Free";
  const low = price.min === 0 ? "Free" : amountText(price.min, price.currency);
  return price.max === undefined || price.max === price.min ? low : `${low}–${amountText(price.max, price.currency)}`;
}

const PLACE_KINDS: Readonly<Record<PlaceKind, string>> = { restaurant: "Restaurant", cafe: "Cafe", bar: "Bar", hotel: "Hotel", shop: "Shop", attraction: "Attraction", other: "Place" };

export function placeKindLabel(kind: PlaceKind): string {
  return PLACE_KINDS[kind];
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** A clock time `HH:MM` as the viewer's locale writes it; "24:00" as midnight. */
function hourText(time: string): string {
  const [hour, minute] = time.split(":").map(Number) as [number, number];
  return time === "24:00" ? "Midnight" : wallClock.format(Date.UTC(2000, 0, 1, hour, minute));
}

export function hoursRows(hours: readonly OpeningHours[], clock: (time: string) => string = hourText): { days: string; hours: string }[] {
  const byDay = WEEKDAYS.map((_, i) => {
    const intervals = hours.filter((entry) => entry.day === i + 1);
    if (intervals.length === 0) return "Closed";
    return intervals.map((entry) => (entry.opens === "00:00" && entry.closes === "24:00" ? "Open 24 hours" : `${clock(entry.opens)}–${clock(entry.closes)}`)).join(", ");
  });
  const rows: { days: string; hours: string }[] = [];
  let from = 0;
  for (let i = 1; i <= 7; i++) {
    if (i < 7 && byDay[i] === byDay[from]) continue;
    rows.push({ days: i - 1 === from ? (WEEKDAYS[from] as string) : `${WEEKDAYS[from] as string}–${WEEKDAYS[i - 1] as string}`, hours: byDay[from] as string });
    from = i;
  }
  return rows;
}

export function appPrice(details: AppDetails): string | undefined {
  return details.price === undefined ? undefined : details.price === 0 ? "Free" : amountText(details.price, details.currency);
}

export function scaleRating(rating: MediaRating): string {
  return `${score.format(rating.value)} of ${count.format(rating.best)}`;
}

export function employmentText(employment: readonly Employment[]): string {
  const words: Readonly<Record<Employment, string>> = { "full-time": "Full-time", "part-time": "Part-time", contract: "Contract", internship: "Internship" };
  return employment.map((kind) => words[kind]).join(" · ");
}

function wholeAmount(amount: number, currency: string | undefined): string {
  if (currency !== undefined) {
    try {
      return new Intl.NumberFormat(undefined, { style: "currency", currency, minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(amount);
    } catch {
      // A code Intl doesn't know formats as a plain number.
    }
  }
  return amountText(amount, currency);
}

export function salaryText(salary: NonNullable<JobDetails["salary"]>): string | undefined {
  const per = salary.unit === undefined ? "" : salary.unit === "hour" ? " an hour" : ` a ${salary.unit}`;
  const money = (amount: number) => (Number.isInteger(amount) ? wholeAmount(amount, salary.currency) : amountText(amount, salary.currency));
  if (salary.min !== undefined && salary.max !== undefined) return salary.min === salary.max ? `${money(salary.min)}${per}` : `${money(salary.min)}–${money(salary.max)}${per}`;
  if (salary.min !== undefined) return `From ${money(salary.min)}${per}`;
  return salary.max === undefined ? undefined : `Up to ${money(salary.max)}${per}`;
}

export function jobPlace(details: JobDetails): string | undefined {
  const [first, ...rest] = (details.locations ?? []).map(areaText).filter((place) => place !== undefined);
  if (details.remote === true) return first === undefined ? "Remote" : `Remote or ${first}`;
  if (first === undefined) return undefined;
  return rest.length === 0 ? first : `${first} and ${count.format(rest.length)} more`;
}

/** A time with an offset is that instant, one without an offset is in the viewer's local time, and a day alone is its end. */
function momentOf(time: string): number | undefined {
  const parts = wallTime(time);
  if (parts === undefined) return undefined;
  if (parts.offset !== undefined) return parts.wall - parts.offset * 60_000;
  const wall = new Date(parts.wall);
  const local = new Date(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate(), wall.getUTCHours(), wall.getUTCMinutes());
  local.setFullYear(wall.getUTCFullYear());
  return parts.clock ? local.getTime() : local.getTime() + 86_400_000;
}

export function jobClosed(details: JobDetails, now = Date.now()): boolean {
  const end = details.validThrough === undefined ? undefined : momentOf(details.validThrough);
  return end !== undefined && end < now;
}

function fitted(choices: readonly (readonly (string | undefined)[])[]): string | undefined {
  const texts = choices.map((choice) => choice.filter((part) => part !== undefined)).filter((parts) => parts.length > 0).map((parts) => parts.join(" · "));
  const fits = texts.find((text) => (factWidth(text) ?? Infinity) <= FACT_WIDTH);
  if (fits !== undefined) return fits;
  return texts.every((text) => factWidth(text) !== undefined) ? undefined : texts.reduce<string | undefined>((short, text) => (short === undefined || text.length < short.length ? text : short), undefined);
}

export function eventFact(details: EventDetails, now = Date.now()): string | undefined {
  const status = statusLabel(details.status);
  const day = eventShortDay(details.start, now);
  const wall = wallTime(details.start)?.wall;
  const bare = wall === undefined ? day : wallShortDay.format(wall);
  return fitted([[status, day, details.locality], [status, day], [status, bare], [status]]);
}

export function placeFact(details: PlaceDetails): string | undefined {
  return fitted([[placeKindLabel(details.kind), details.locality], [placeKindLabel(details.kind)]]);
}

export function appFact(details: AppDetails): string | undefined {
  const value = appPrice(details) ?? (details.rating === undefined ? undefined : scaleRating(details.rating));
  const platform = details.platforms?.[0];
  return fitted([[platform, value], [value], [platform], [details.developer]]);
}

export function jobFact(details: JobDetails, now = Date.now()): string | undefined {
  const closed = jobClosed(details, now) ? "Closed" : undefined;
  const place = details.remote === true ? "Remote" : areaText(details.locations?.[0] ?? {});
  const found = fitted([[closed, details.organization, place], [closed, details.organization], [closed, place], [closed]]);
  return found ?? details.organization;
}

function entityLine(details: EntityDetails): string {
  const parts =
    details.type === "event"
      ? ["Event", statusLabel(details.status), eventClock(details.start) === undefined ? eventDay(details.start) : `${eventDay(details.start)}, ${eventClock(details.start) as string}`, details.locality]
      : details.type === "place"
        ? [placeKindLabel(details.kind), areaText(details)]
        : details.type === "app"
          ? [details.kind === "game" ? "Game" : "App", details.developer, details.platforms?.[0], appPrice(details)]
          : ["Job", jobClosed(details) ? "Closed" : undefined, details.organization, jobPlace(details)];
  return parts.filter((part) => part !== undefined).join(" · ");
}

interface TypeInfo<T extends BookmarkDetails> {
  label: string;
  one: string;
  many: string;
  icon: IconName;
  fact(details: T): string | undefined;
  line?(details: T): string;
}

/** The interface lists the types in this order. */
export const TYPES: { readonly [K in DetailsType]: TypeInfo<Extract<BookmarkDetails, { type: K }>> } = {
  recipe: {
    label: "Recipe",
    one: "recipe",
    many: "recipes",
    icon: "utensils",
    fact: (details) => {
      const time = totalTime(details);
      return time === undefined ? undefined : durationText(time);
    },
  },
  product: { label: "Product", one: "product", many: "products", icon: "tag", fact: (details) => (details.price === undefined ? undefined : moneyText(details.price, details.currency)) },
  article: { label: "Article", one: "article", many: "articles", icon: "newspaper", fact: (details) => details.authors?.[0] ?? details.publisher },
  post: { label: "Post", one: "post", many: "posts", icon: "message-square", fact: (details) => handleText(details.site, details.author.handle) },
  video: { label: "Video", one: "video", many: "videos", icon: "circle-play", fact: videoFact },
  repository: {
    label: "Repository",
    one: "repository",
    many: "repositories",
    icon: "folder-git-2",
    fact: repositoryFact,
    line: (details) => [repositoryName(details), details.language].filter((part) => part !== undefined).join(" · "),
  },
  snippet: { label: "Snippet", one: "snippet", many: "snippets", icon: "file-code", fact: snippetFact },
  paper: { label: "Paper", one: "paper", many: "papers", icon: "graduation-cap", fact: paperFact },
  question: { label: "Question", one: "question", many: "questions", icon: "message-circle-question-mark", fact: questionFact },
  discussion: { label: "Discussion", one: "discussion", many: "discussions", icon: "messages-square", fact: discussionFact },
  book: { label: "Book", one: "book", many: "books", icon: "book", fact: bookFact, line: mediaLine },
  movie: { label: "Movie or TV", one: "movie or show", many: "movies and shows", icon: "clapperboard", fact: movieFact, line: mediaLine },
  podcast: { label: "Podcast", one: "podcast", many: "podcasts", icon: "podcast", fact: podcastFact, line: mediaLine },
  music: { label: "Music", one: "album or track", many: "albums and tracks", icon: "music", fact: musicFact, line: mediaLine },
  event: { label: "Event", one: "event", many: "events", icon: "calendar", fact: (details) => eventFact(details), line: entityLine },
  place: { label: "Place", one: "place", many: "places", icon: "map-pin", fact: placeFact, line: entityLine },
  app: { label: "App or game", one: "app or game", many: "apps and games", icon: "app-window", fact: appFact, line: entityLine },
  job: { label: "Job", one: "job", many: "jobs", icon: "briefcase", fact: (details) => jobFact(details), line: entityLine },
};

export const TYPE_ORDER = Object.keys(TYPES) as DetailsType[];

export function isMediaDetails(details: BookmarkDetails): details is MediaDetails {
  return details.type === "book" || details.type === "movie" || details.type === "podcast" || details.type === "music";
}

export function isEntityDetails(details: BookmarkDetails): details is EntityDetails {
  return details.type === "event" || details.type === "place" || details.type === "app" || details.type === "job";
}

export function typeLabel(type: DetailsType): string {
  return TYPES[type].label;
}

export function detailsFact(details: BookmarkDetails): string | undefined {
  return (TYPES[details.type].fact as (details: BookmarkDetails) => string | undefined)(details);
}

export function detailsLine(details: BookmarkDetails): string {
  const line = TYPES[details.type].line as ((details: BookmarkDetails) => string) | undefined;
  if (line !== undefined && (isMediaDetails(details) || isEntityDetails(details))) return line(details);
  const fact = line === undefined ? detailsFact(details) : line(details);
  return fact === undefined ? typeLabel(details.type) : `${typeLabel(details.type)} · ${fact}`;
}

/** Steps before the first named section form a group without a name. */
export function stepGroups(details: RecipeDetails): { name: string | undefined; start: number; steps: string[] }[] {
  const steps = details.steps ?? [];
  const sections = (details.sections ?? []).filter((section) => section.start < steps.length);
  const groups: { name: string | undefined; start: number; steps: string[] }[] = [];
  const firstStart = sections[0]?.start ?? steps.length;
  if (firstStart > 0) groups.push({ name: undefined, start: 0, steps: steps.slice(0, firstStart) });
  sections.forEach((section, i) => groups.push({ name: section.name, start: section.start, steps: steps.slice(section.start, sections[i + 1]?.start ?? steps.length) }));
  return groups;
}
