import { addressLike, givenFirst, parsePaperDate } from "./paper.ts";
import { cleanText, defined, postText, scaledRating, time, whole, type BookmarkDetails } from "./details.ts";

/** A rating on the page's own scale: `value` from 0 to `best`, and how many ratings it averages. */
export interface MediaRating {
  value: number;
  best: number;
  count?: number;
}

export interface BookDetails {
  type: "book";
  authors?: string[];
  publisher?: string;
  /** `YYYY`, `YYYY-MM`, or `YYYY-MM-DD` (`parsePaperDate`). */
  date?: string;
  isbn?: string;
  pages?: number;
  edition?: string;
  format?: string;
  series?: string;
  position?: string;
  genres?: string[];
  description?: string;
  rating?: MediaRating;
  /** Milliseconds since the Unix epoch. */
  ratingReadAt?: number;
}

export type MovieKind = "movie" | "series" | "episode";

export interface MovieDetails {
  type: "movie";
  kind: MovieKind;
  series?: string;
  season?: number;
  episode?: number;
  directors?: string[];
  cast?: string[];
  date?: string;
  /** Whole minutes. */
  runtime?: number;
  genres?: string[];
  contentRating?: string;
  description?: string;
  rating?: MediaRating;
  ratingReadAt?: number;
}

export type PodcastKind = "episode" | "show";

export interface PodcastDetails {
  type: "podcast";
  kind: PodcastKind;
  show?: string;
  season?: number;
  episode?: number;
  date?: string;
  /** Whole seconds. */
  duration?: number;
  hosts?: string[];
  description?: string;
}

export type MusicKind = "album" | "track";

export interface MusicDetails {
  type: "music";
  kind: MusicKind;
  artists?: string[];
  album?: string;
  date?: string;
  /** Whole seconds. */
  duration?: number;
  trackCount?: number;
  tracks?: string[];
  label?: string;
  genres?: string[];
}

export type MediaDetails = BookDetails | MovieDetails | PodcastDetails | MusicDetails;

/** List lengths, and text lengths in UTF-16 code units. */
export const MEDIA_LIMITS = {
  people: 10,
  cast: 20,
  tracks: 100,
  track: 200,
  genres: 10,
  genre: 100,
  name: 200,
  part: 40,
  contentRating: 20,
  description: 5_000,
} as const;

const MAX_MINUTES = 30 * 24 * 60;
const MAX_SECONDS = MAX_MINUTES * 60;
const MAX_PAGES = 100_000;
const MAX_NUMBER = 100_000;
const MAX_COUNT = 1e12;
const MAX_TRACKS = 10_000;

export function isMediaType(value: unknown): value is MediaDetails["type"] {
  return value === "book" || value === "movie" || value === "podcast" || value === "music";
}

function digitsOk10(text: string): boolean {
  let sum = 0;
  for (let i = 0; i < 10; i++) sum += (10 - i) * (text[i] === "X" || text[i] === "x" ? 10 : Number(text[i]));
  return sum % 11 === 0;
}

function check13(twelve: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(twelve[i]) * (i % 2 === 0 ? 1 : 3);
  return String((10 - (sum % 10)) % 10);
}

/** Reads an ISBN as its 13 digits. Checks the check digit and converts an ISBN-10 to its 978 form. */
export function parseIsbn(value: unknown): string | undefined {
  const raw = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof raw !== "string" || raw.length > 40) return undefined;
  const text = raw
    .trim()
    .replace(/^(?:urn:isbn:|isbn(?:-?1[03])?:?)\s*/i, "")
    .replace(/[\s‐-–-]/g, "");
  if (/^\d{9}[\dXx]$/.test(text)) {
    if (!digitsOk10(text)) return undefined;
    const twelve = `978${text.slice(0, 9)}`;
    return twelve + check13(twelve);
  }
  if (/^97[89]\d{10}$/.test(text)) return check13(text.slice(0, 12)) === text[12] ? text : undefined;
  return undefined;
}

export function isbn10(isbn: string): string | undefined {
  if (!/^978\d{10}$/.test(isbn)) return undefined;
  const nine = isbn.slice(3, 12);
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += (10 - i) * Number(nine[i]);
  const check = (11 - (sum % 11)) % 11;
  return nine + (check === 10 ? "X" : String(check));
}

/** Reads what `parsePaperDate` does, and also a year written as a number and a date with a time after it ("04 Mar 2011 00:00:00 GMT"). */
export function parseMediaDate(value: unknown): string | undefined {
  if (typeof value === "number") return Number.isInteger(value) ? parsePaperDate(String(value)) : undefined;
  if (typeof value !== "string" || value.length > 60) return undefined;
  return parsePaperDate(value.trim().replace(/\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:GMT|UTC|Z)?$/i, ""));
}

/** Reads an ISO 8601 duration as whole seconds. A bare number reads as nothing, since it names no unit. */
export function parseMediaSeconds(value: unknown): number | undefined {
  if (typeof value !== "string" || value.length > 40) return undefined;
  let text = value.trim().toUpperCase();
  if (!text.startsWith("P")) return undefined;
  // `P00H03M35S` leaves out the `T` before its hours; a minute after an hour or before seconds is a minute, never a month.
  const loose = /^P(\d{1,5}H)?(\d{1,6}M)?(\d{1,7}(?:\.\d+)?S)?$/.exec(text);
  if (loose !== null && !text.includes("T") && (loose[1] !== undefined || loose[3] !== undefined)) text = `PT${text.slice(1)}`;
  const match = /^P(?:(\d{1,4})D)?(?:T(?:(\d{1,5}(?:\.\d+)?)H)?(?:(\d{1,6}(?:\.\d+)?)M)?(?:(\d{1,7}(?:\.\d+)?)S)?)?$/.exec(text);
  if (match === null || match.slice(1).every((part) => part === undefined)) return undefined;
  const [days, hours, minutes, seconds] = match.slice(1).map((part) => (part === undefined ? 0 : Number(part))) as [number, number, number, number];
  const total = Math.round(days * 86_400 + hours * 3600 + minutes * 60 + seconds);
  return total >= 1 && total <= MAX_SECONDS ? total : undefined;
}

function siteHost(page: string | undefined): string | undefined {
  if (page === undefined) return undefined;
  try {
    const url = new URL(page);
    return url.protocol === "https:" || url.protocol === "http:" ? url.hostname.replace(/\.$/, "").replace(/^www\./, "") : undefined;
  } catch {
    return undefined;
  }
}

function nameText(value: unknown, host: string | undefined): string | undefined {
  const name = cleanText(value, MEDIA_LIMITS.name);
  if (name === undefined || addressLike(name) || /:\/\//.test(name)) return undefined;
  return host !== undefined && name.toLowerCase().replace(/^www\./, "") === host ? undefined : name;
}

function nameList(value: unknown, max: number, host: string | undefined): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const found: string[] = [];
  for (const item of value.slice(0, max * 4)) {
    const name = nameText(item, host);
    if (name !== undefined && !found.includes(name)) found.push(name);
    if (found.length === max) break;
  }
  return found.length > 0 ? found : undefined;
}

function contactLike(text: string): boolean {
  return text.includes("@") || text.includes("://") || /(?:\d[\s().\-/]*){7}/.test(text);
}

function termList(value: unknown, max: number, length: number): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const found: string[] = [];
  for (const item of value.slice(0, max * 4)) {
    const term = cleanText(item, length);
    if (term !== undefined && !contactLike(term) && !found.includes(term)) found.push(term);
    if (found.length === max) break;
  }
  return found.length > 0 ? found : undefined;
}

function trackList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const found: string[] = [];
  for (const item of value.slice(0, MEDIA_LIMITS.tracks * 4)) {
    const name = cleanText(item, MEDIA_LIMITS.track);
    if (name !== undefined) found.push(name);
    if (found.length === MEDIA_LIMITS.tracks) break;
  }
  return found.length > 0 ? found : undefined;
}

function dateText(value: unknown): string | undefined {
  return typeof value === "string" ? parsePaperDate(value) : undefined;
}

function rating(value: unknown): MediaRating | undefined {
  return scaledRating(value, MAX_COUNT);
}

function description(value: unknown): string | undefined {
  return postText(value, MEDIA_LIMITS.description)?.text;
}

/**
 * Returns `raw` as stored media details, or `undefined` when it lacks a
 * required field. Drops fields that belong to another kind, such as an album's
 * tracks on a single track. Keys stand in a fixed order, a rating's read time
 * last, where `nextDetails` stamps it. Returns its own result unchanged.
 */
export function prepareMedia(raw: Record<string, unknown>, page: string | undefined): MediaDetails | undefined {
  const L = MEDIA_LIMITS;
  const host = siteHost(page);
  switch (raw["type"]) {
    case "book": {
      const stars = rating(raw["rating"]);
      return defined<BookDetails>({
        type: "book",
        authors: nameList(raw["authors"], L.people, host),
        publisher: nameText(raw["publisher"], host),
        date: dateText(raw["date"]),
        isbn: parseIsbn(raw["isbn"]),
        pages: whole(raw["pages"], 1, MAX_PAGES),
        edition: cleanText(raw["edition"], L.genre),
        format: cleanText(raw["format"], L.part),
        series: cleanText(raw["series"], L.name),
        position: cleanText(raw["position"], L.part),
        genres: termList(raw["genres"], L.genres, L.genre),
        description: description(raw["description"]),
        rating: stars,
        ratingReadAt: stars === undefined ? undefined : time(raw["ratingReadAt"]),
      });
    }
    case "movie": {
      const kind = raw["kind"] === "movie" || raw["kind"] === "series" || raw["kind"] === "episode" ? raw["kind"] : undefined;
      if (kind === undefined) return undefined;
      const episode = kind === "episode";
      const stars = rating(raw["rating"]);
      return defined<MovieDetails>({
        type: "movie",
        kind,
        series: episode ? cleanText(raw["series"], L.name) : undefined,
        season: episode ? whole(raw["season"], 0, MAX_NUMBER) : undefined,
        episode: episode ? whole(raw["episode"], 0, MAX_NUMBER) : undefined,
        directors: nameList(raw["directors"], L.people, host),
        cast: nameList(raw["cast"], L.cast, host),
        date: dateText(raw["date"]),
        runtime: whole(raw["runtime"], 1, MAX_MINUTES),
        genres: termList(raw["genres"], L.genres, L.genre),
        contentRating: cleanText(raw["contentRating"], L.contentRating),
        description: description(raw["description"]),
        rating: stars,
        ratingReadAt: stars === undefined ? undefined : time(raw["ratingReadAt"]),
      });
    }
    case "podcast": {
      const kind = raw["kind"] === "episode" || raw["kind"] === "show" ? raw["kind"] : undefined;
      if (kind === undefined) return undefined;
      const episode = kind === "episode";
      return defined<PodcastDetails>({
        type: "podcast",
        kind,
        show: episode ? cleanText(raw["show"], L.name) : undefined,
        season: episode ? whole(raw["season"], 0, MAX_NUMBER) : undefined,
        episode: episode ? whole(raw["episode"], 0, MAX_NUMBER) : undefined,
        date: dateText(raw["date"]),
        duration: episode ? whole(raw["duration"], 1, MAX_SECONDS) : undefined,
        hosts: nameList(raw["hosts"], L.people, host),
        description: description(raw["description"]),
      });
    }
    case "music": {
      const kind = raw["kind"] === "album" || raw["kind"] === "track" ? raw["kind"] : undefined;
      if (kind === undefined) return undefined;
      const album = kind === "album";
      const tracks = album ? trackList(raw["tracks"]) : undefined;
      const count = album ? whole(raw["trackCount"], 1, MAX_TRACKS) : undefined;
      return defined<MusicDetails>({
        type: "music",
        kind,
        artists: nameList(raw["artists"], L.people, host),
        album: album ? undefined : cleanText(raw["album"], L.name),
        date: dateText(raw["date"]),
        duration: album ? undefined : whole(raw["duration"], 1, MAX_SECONDS),
        trackCount: count !== undefined && count >= (tracks?.length ?? 0) ? count : undefined,
        tracks,
        label: nameText(raw["label"], host),
        genres: termList(raw["genres"], L.genres, L.genre),
      });
    }
    default:
      return undefined;
  }
}

const length = (details: MediaDetails) => JSON.stringify(details).length;

export function fitMedia(details: MediaDetails, max: number): MediaDetails | undefined {
  if (length(details) <= max) return details;
  const copy = JSON.parse(JSON.stringify(details)) as MediaDetails;
  if (copy.type === "music" && copy.tracks !== undefined) {
    const listed = copy.tracks.length;
    while (copy.tracks.length > 0 && length(copy) > max) copy.tracks.pop();
    copy.trackCount = Math.max(copy.trackCount ?? 0, listed);
    if (copy.tracks.length === 0) delete copy.tracks;
  }
  if (copy.type === "movie") {
    while (copy.cast !== undefined && copy.cast.length > 0 && length(copy) > max) copy.cast.pop();
    if (copy.cast?.length === 0) delete copy.cast;
  }
  if (copy.type !== "podcast" && length(copy) > max) delete copy.genres;
  if (copy.type !== "music" && length(copy) > max) delete copy.description;
  // Prepared again, so a track count the cut added stands in its stored order and a second pass returns the same object.
  const prepared = prepareMedia(copy as unknown as Record<string, unknown>, undefined);
  return prepared === undefined || length(prepared) > max ? undefined : prepared;
}

export function stampMedia(read: MediaDetails, now: number): MediaDetails {
  if ((read.type !== "book" && read.type !== "movie") || read.rating === undefined) return read;
  const stamped = { ...read };
  delete stamped.ratingReadAt;
  return { ...stamped, ratingReadAt: now };
}

export function mediaText(details: MediaDetails): string {
  const parts: (string | undefined)[] = [];
  switch (details.type) {
    case "book":
      parts.push(...(details.authors ?? []), details.publisher, details.isbn, details.isbn === undefined ? undefined : isbn10(details.isbn), details.series, ...(details.genres ?? []));
      break;
    case "movie":
      parts.push(details.series, ...(details.directors ?? []), ...(details.cast ?? []), ...(details.genres ?? []));
      break;
    case "podcast":
      parts.push(details.show, ...(details.hosts ?? []));
      break;
    case "music":
      parts.push(...(details.artists ?? []), details.album, details.label, ...(details.genres ?? []), ...(details.tracks ?? []));
      break;
  }
  return parts.filter((part) => part !== undefined && part !== "").join("\n");
}

export function mediaAuthors(details: MediaDetails): (string | undefined)[] {
  switch (details.type) {
    case "book":
      return (details.authors ?? []).flatMap((name) => [name, givenFirst(name)]);
    case "movie":
      return details.directors ?? [];
    case "podcast":
      return details.hosts ?? [];
    case "music":
      return details.artists ?? [];
  }
}

export function mediaStars(details: BookmarkDetails): number | undefined {
  if ((details.type !== "book" && details.type !== "movie") || details.rating === undefined) return undefined;
  return Math.round((details.rating.value / details.rating.best) * 5 * 100) / 100;
}

export { contactLike, nameText, siteHost, termList };
