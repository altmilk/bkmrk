import { addressLike, parsePaperDate } from "./paper.ts";
import { cleanText, defined, number, postText, scaledRating, time, whole, type BookmarkDetails } from "./details.ts";
import { contactLike, nameText, siteHost, termList } from "./media.ts";

/** A rating on the page's own scale: `value` from 0 to `best`, and how many ratings it averages. */
export interface EntityRating {
  value: number;
  best: number;
  count?: number;
}

export type EventStatus = "scheduled" | "cancelled" | "postponed" | "rescheduled";
export type EventAttendance = "offline" | "online" | "mixed";

/** `start` and `end` keep the page's precision and UTC offset (`parseEventTime`), never converted. */
export interface EventDetails {
  type: "event";
  start: string;
  end?: string;
  /** The venue's name; never a private residence's. */
  venue?: string;
  locality?: string;
  region?: string;
  country?: string;
  attendance?: EventAttendance;
  status?: EventStatus;
  organizer?: string;
  performers?: string[];
  price?: { min: number; max?: number; currency?: string };
  description?: string;
  /** Milliseconds since the Unix epoch. */
  priceReadAt?: number;
}

export type PlaceKind = "restaurant" | "cafe" | "bar" | "hotel" | "shop" | "attraction" | "other";

/** `day` is 1 (Monday) to 7 (Sunday). `closes` goes up to `24:00`, and is earlier than `opens` when the place closes after midnight. */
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
  /** A weekly table, sorted by day and then by opening time; days without an entry are closed or unknown. */
  hours?: OpeningHours[];
  cuisines?: string[];
  priceRange?: string;
  rating?: EntityRating;
  ratingReadAt?: number;
}

export type AppKind = "app" | "game";

export interface AppDetails {
  type: "app";
  kind: AppKind;
  developer?: string;
  publisher?: string;
  platforms?: string[];
  category?: string;
  genres?: string[];
  price?: number;
  currency?: string;
  rating?: EntityRating;
  version?: string;
  /** `YYYY`, `YYYY-MM`, or `YYYY-MM-DD`. */
  released?: string;
  contentRating?: string;
  description?: string;
  priceReadAt?: number;
  ratingReadAt?: number;
}

export type Employment = "full-time" | "part-time" | "contract" | "internship";
export type SalaryUnit = "hour" | "day" | "week" | "month" | "year";

/** Where a job is: a city, a region, a country; never a street. */
export interface JobLocation {
  locality?: string;
  region?: string;
  country?: string;
}

export interface JobDetails {
  type: "job";
  organization?: string;
  locations?: JobLocation[];
  /** Whether the job can be done from anywhere, or from `remoteAreas`. */
  remote?: true;
  remoteAreas?: string[];
  employment?: Employment[];
  salary?: { min?: number; max?: number; currency?: string; unit?: SalaryUnit };
  /** `YYYY-MM-DD`, or less precise. */
  posted?: string;
  /** When the posting closes, in the form of `EventDetails.start`. */
  validThrough?: string;
  description?: string;
  salaryReadAt?: number;
}

export type EntityDetails = EventDetails | PlaceDetails | AppDetails | JobDetails;

/** List lengths, and text lengths in UTF-16 code units. */
export const ENTITY_LIMITS = {
  name: 200,
  area: 100,
  street: 200,
  postalCode: 20,
  phone: 30,
  performers: 10,
  platforms: 10,
  platform: 60,
  genres: 10,
  genre: 100,
  cuisines: 10,
  cuisine: 60,
  category: 100,
  priceRange: 20,
  version: 40,
  contentRating: 40,
  locations: 10,
  remoteAreas: 10,
  hours: 28,
  description: 5_000,
  jobDescription: 2_000,
} as const;

const MAX_AMOUNT = 1e9;
const MAX_COUNT = 1e12;
const PLACE_KINDS: readonly PlaceKind[] = ["restaurant", "cafe", "bar", "hotel", "shop", "attraction", "other"];
const STATUSES: readonly EventStatus[] = ["scheduled", "cancelled", "postponed", "rescheduled"];
const ATTENDANCES: readonly EventAttendance[] = ["offline", "online", "mixed"];
const EMPLOYMENTS: readonly Employment[] = ["full-time", "part-time", "contract", "internship"];
const UNITS: readonly SalaryUnit[] = ["hour", "day", "week", "month", "year"];

export function isEntityType(value: unknown): value is EntityDetails["type"] {
  return value === "event" || value === "place" || value === "app" || value === "job";
}

export function isEntity(details: BookmarkDetails): details is EntityDetails {
  return isEntityType(details.type);
}

const TIME = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,]\d{1,9})?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?)?$/i;

/**
 * Reads an ISO 8601 time as a day (`2026-12-12`), a local time without an
 * offset (`2026-12-12T19:30`), or a time with the page's offset
 * (`2026-12-12T19:30-05:00`), never converted to another zone.
 */
export function parseEventTime(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 40) return undefined;
  const match = TIME.exec(value.trim());
  if (match === null) return undefined;
  const [, year, month, day, hour, minute, , zone] = match as unknown as [string, string, string, string, string | undefined, string | undefined, string | undefined, string | undefined];
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (y < 1900 || y > 2199 || m < 1 || m > 12 || d < 1 || new Date(Date.UTC(y, m - 1, d)).getUTCDate() !== d) return undefined;
  const date = `${year}-${month}-${day}`;
  if (hour === undefined || minute === undefined) return date;
  if (Number(hour) > 23 || Number(minute) > 59) return undefined;
  if (zone === undefined) return `${date}T${hour}:${minute}`;
  if (zone.toUpperCase() === "Z") return `${date}T${hour}:${minute}Z`;
  const offset = /^([+-])(\d{2}):?(\d{2})?$/.exec(zone);
  if (offset === null) return undefined;
  const hours = Number(offset[2]);
  const minutes = Number(offset[3] ?? "0");
  if (hours > 14 || minutes % 15 !== 0 || minutes > 45 || (hours === 14 && minutes > 0)) return undefined;
  return `${date}T${hour}:${minute}${offset[1]}${offset[2]}:${String(minutes).padStart(2, "0")}`;
}

/** The instant in milliseconds since the Unix epoch, or `undefined` for a day or a time without an offset. */
export function eventInstant(value: string): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (match === null) return undefined;
  const sign = match[7] === "-" ? -1 : 1;
  const offset = match[6] === "Z" ? 0 : sign * (Number(match[8]) * 60 + Number(match[9]));
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5])) - offset * 60_000;
}

function plainPart(value: unknown, max: number): string | undefined {
  const text = cleanText(value, max);
  return text === undefined || text.includes("@") || /:\/\//.test(text) ? undefined : text;
}

function street(value: unknown): string | undefined {
  const text = plainPart(value, ENTITY_LIMITS.street);
  return text !== undefined && /\p{L}/u.test(text) ? text : undefined;
}

export function parsePhone(value: unknown): string | undefined {
  const text = cleanText(value, ENTITY_LIMITS.phone + 10)?.replace(/^tel:\s*/i, "");
  if (text === undefined || text.length > ENTITY_LIMITS.phone) return undefined;
  if (!/^\+?[\d\s().\-/]+(?:\s*(?:ext\.?|x)\s*\d{1,6})?$/i.test(text)) return undefined;
  const digits = text.replace(/(?:ext\.?|x)\s*\d+$/i, "").replace(/\D/g, "").length;
  return digits >= 7 && digits <= 15 ? text : undefined;
}

/** Matches text that holds a street address or says a place is a home or kept back, such as "Apt 4B", "Sam's house", or "DM for address". */
const PRIVATE_PLACE =
  /^\d+[a-z]?\s+[\p{L}\d]|\b\d+[a-z]?\s+(?:[\p{L}.'-]+\s+){1,3}(?:st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|ln|lane|way|ct|court|pl|ter|terrace|pkwy|parkway|hwy|highway|cir|circle)\b|(?:\b(?:apt|apartment|unit|suite|ste|flat)\.?|#)\s*#?\d|\p{L}['’]s\s+(?:house|home|apartment|apt|flat|condo|backyard)\b|\b(?:my|our)\s+(?:house|home|place|apartment|flat|backyard)\b|\bprivate\s+(?:residence|home|house|address|location)\b|\baddress\s+(?:shared|provided|given|sent|on request)\b|\bfor\s+(?:the\s+)?(?:address|location)\b/iu;
const PLACEHOLDER = /^(?:(?:location|venue)\s+)?(?:tba|tbd|tbc|(?:to\s+be\s+)?(?:announced|determined|confirmed))$|^secret\s+(?:location|venue)$/i;

export function privateVenue(name: string): boolean {
  return contactLike(name) || PRIVATE_PLACE.test(name) || PLACEHOLDER.test(name.trim().replace(/[.!]+$/, ""));
}

export function remoteArea(value: unknown): boolean {
  return typeof value === "string" && /^\s*(?:(?:fully|100%)\s+)?remote\b|^\s*(?:anywhere|work\s+from\s+home|wfh)\s*$/i.test(value);
}

function priceRangeText(value: unknown): string | undefined {
  const text = cleanText(value, ENTITY_LIMITS.priceRange);
  if (text === undefined || !/^(?:\p{Sc}|[A-Z]{3}|\d|[\s.,\-–—~+/])+$/u.test(text)) return undefined;
  return /\p{Sc}|\d|[A-Z]{3}/u.test(text) ? text : undefined;
}

function clock(value: unknown, end: boolean): string | undefined {
  if (typeof value !== "string" || !/^\d{2}:\d{2}$/.test(value)) return undefined;
  const [hours, minutes] = value.split(":").map(Number) as [number, number];
  if (minutes > 59) return undefined;
  return hours < 24 || (end && hours === 24 && minutes === 0) ? value : undefined;
}

function hoursTable(value: unknown): OpeningHours[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > ENTITY_LIMITS.hours) return undefined;
  const found: OpeningHours[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return undefined;
    const raw = item as Record<string, unknown>;
    const day = whole(raw["day"], 1, 7);
    const opens = clock(raw["opens"], false);
    const closes = clock(raw["closes"], true);
    if (day === undefined || opens === undefined || closes === undefined || opens === closes) return undefined;
    if (!found.some((entry) => entry.day === day && entry.opens === opens && entry.closes === closes)) found.push({ day, opens, closes });
  }
  return found.sort((a, b) => a.day - b.day || (a.opens < b.opens ? -1 : a.opens > b.opens ? 1 : 0));
}

function rating(value: unknown): EntityRating | undefined {
  return scaledRating(value, MAX_COUNT);
}

function currency(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Z]{3}$/.test(value) ? value : undefined;
}

function eventPrice(value: unknown): EventDetails["price"] | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const min = number(raw["min"], 0, MAX_AMOUNT);
  if (min === undefined) return undefined;
  const max = number(raw["max"], 0, MAX_AMOUNT);
  return defined<NonNullable<EventDetails["price"]>>({ min, max: max !== undefined && max > min ? max : undefined, currency: currency(raw["currency"]) });
}

function salary(value: unknown): JobDetails["salary"] | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const min = number(raw["min"], Number.MIN_VALUE, MAX_AMOUNT);
  const max = number(raw["max"], Number.MIN_VALUE, MAX_AMOUNT);
  if ((min === undefined && max === undefined) || (min !== undefined && max !== undefined && min > max)) return undefined;
  return defined<NonNullable<JobDetails["salary"]>>({ min, max, currency: currency(raw["currency"]), unit: UNITS.find((unit) => unit === raw["unit"]) });
}

function jobLocations(value: unknown): JobLocation[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const found: JobLocation[] = [];
  for (const item of value.slice(0, ENTITY_LIMITS.locations * 4)) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const raw = item as Record<string, unknown>;
    if (remoteArea(raw["locality"])) continue;
    const place = defined<JobLocation>({ locality: plainPart(raw["locality"], ENTITY_LIMITS.area), region: plainPart(raw["region"], ENTITY_LIMITS.area), country: plainPart(raw["country"], ENTITY_LIMITS.area) });
    if (Object.keys(place).length > 0 && !found.some((known) => JSON.stringify(known) === JSON.stringify(place))) found.push(place);
    if (found.length === ENTITY_LIMITS.locations) break;
  }
  return found.length > 0 ? found : undefined;
}

function description(value: unknown, max: number): string | undefined {
  return postText(value, max)?.text;
}

/**
 * Returns `raw` as stored entity details, or `undefined` when it lacks a
 * required field. No field keeps an email or a web address. Keys stand in a
 * fixed order, read times last, where `nextDetails` stamps them. Returns its
 * own result unchanged.
 */
export function prepareEntity(raw: Record<string, unknown>, page: string | undefined): EntityDetails | undefined {
  const L = ENTITY_LIMITS;
  const host = siteHost(page);
  switch (raw["type"]) {
    case "event": {
      const start = parseEventTime(raw["start"]);
      if (start === undefined) return undefined;
      const end = parseEventTime(raw["end"]);
      const price = eventPrice(raw["price"]);
      return defined<EventDetails>({
        type: "event",
        start,
        end: end !== undefined && !endsBefore(end, start) ? end : undefined,
        venue: venueText(raw["venue"], host),
        locality: plainPart(raw["locality"], L.area),
        region: plainPart(raw["region"], L.area),
        country: plainPart(raw["country"], L.area),
        attendance: ATTENDANCES.find((item) => item === raw["attendance"]),
        status: STATUSES.find((item) => item === raw["status"]),
        organizer: nameText(raw["organizer"], host),
        performers: nameListOf(raw["performers"], L.performers, host),
        price,
        description: description(raw["description"], L.description),
        priceReadAt: price === undefined ? undefined : time(raw["priceReadAt"]),
      });
    }
    case "place": {
      const kind = PLACE_KINDS.find((item) => item === raw["kind"]);
      if (kind === undefined) return undefined;
      const stars = rating(raw["rating"]);
      return defined<PlaceDetails>({
        type: "place",
        kind,
        street: street(raw["street"]),
        locality: plainPart(raw["locality"], L.area),
        region: plainPart(raw["region"], L.area),
        postalCode: plainPart(raw["postalCode"], L.postalCode),
        country: plainPart(raw["country"], L.area),
        phone: parsePhone(raw["phone"]),
        hours: hoursTable(raw["hours"]),
        cuisines: termList(raw["cuisines"], L.cuisines, L.cuisine),
        priceRange: priceRangeText(raw["priceRange"]),
        rating: stars,
        ratingReadAt: stars === undefined ? undefined : time(raw["ratingReadAt"]),
      });
    }
    case "app": {
      const kind = raw["kind"] === "app" || raw["kind"] === "game" ? raw["kind"] : undefined;
      if (kind === undefined) return undefined;
      const price = number(raw["price"], 0, MAX_AMOUNT);
      const stars = rating(raw["rating"]);
      return defined<AppDetails>({
        type: "app",
        kind,
        developer: nameText(raw["developer"], host),
        publisher: nameText(raw["publisher"], host),
        platforms: termList(raw["platforms"], L.platforms, L.platform),
        category: termList([raw["category"]], 1, L.category)?.[0],
        genres: termList(raw["genres"], L.genres, L.genre),
        price,
        currency: price === undefined ? undefined : currency(raw["currency"]),
        rating: stars,
        version: plainPart(raw["version"], L.version),
        released: typeof raw["released"] === "string" ? parsePaperDate(raw["released"]) : undefined,
        contentRating: plainPart(raw["contentRating"], L.contentRating),
        description: description(raw["description"], L.description),
        priceReadAt: price === undefined ? undefined : time(raw["priceReadAt"]),
        ratingReadAt: stars === undefined ? undefined : time(raw["ratingReadAt"]),
      });
    }
    case "job": {
      const pay = salary(raw["salary"]);
      const employment = Array.isArray(raw["employment"]) ? EMPLOYMENTS.filter((item) => (raw["employment"] as unknown[]).includes(item)) : [];
      const remote = raw["remote"] === true || (Array.isArray(raw["locations"]) && raw["locations"].some((item) => typeof item === "object" && item !== null && remoteArea((item as Record<string, unknown>)["locality"])));
      const remoteAreas = remote ? termList(raw["remoteAreas"], L.remoteAreas, L.area)?.filter((area) => !addressLike(area)) : undefined;
      return defined<JobDetails>({
        type: "job",
        organization: nameText(raw["organization"], host),
        locations: jobLocations(raw["locations"]),
        remote: remote ? true : undefined,
        remoteAreas: remoteAreas !== undefined && remoteAreas.length > 0 ? remoteAreas : undefined,
        employment: employment.length > 0 ? employment : undefined,
        salary: pay,
        posted: typeof raw["posted"] === "string" ? parsePaperDate(raw["posted"]) : undefined,
        validThrough: parseEventTime(raw["validThrough"]),
        description: description(raw["description"], L.jobDescription),
        salaryReadAt: pay === undefined ? undefined : time(raw["salaryReadAt"]),
      });
    }
    default:
      return undefined;
  }
}

function venueText(value: unknown, host: string | undefined): string | undefined {
  const name = nameText(value, host);
  return name === undefined || privateVenue(name) ? undefined : name;
}

function nameListOf(value: unknown, max: number, host: string | undefined): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const found: string[] = [];
  for (const item of value.slice(0, max * 4)) {
    const name = nameText(item, host);
    if (name !== undefined && !found.includes(name)) found.push(name);
    if (found.length === max) break;
  }
  return found.length > 0 ? found : undefined;
}

/** Compares by instant when both name one, else by text, which sorts as time does for a day or a local time. */
function endsBefore(end: string, start: string): boolean {
  const a = eventInstant(end);
  const b = eventInstant(start);
  if (a !== undefined && b !== undefined) return a < b;
  const shared = Math.min(end.length, start.length, 16);
  return end.slice(0, shared) < start.slice(0, shared);
}

const length = (details: EntityDetails) => JSON.stringify(details).length;

export function fitEntity(details: EntityDetails, max: number): EntityDetails | undefined {
  if (length(details) <= max) return details;
  let copy = JSON.parse(JSON.stringify(details)) as Record<string, unknown>;
  for (const key of ["description", "performers", "hours", "cuisines", "genres", "platforms", "remoteAreas", "locations"]) {
    if (length(copy as unknown as EntityDetails) <= max) break;
    copy = Object.fromEntries(Object.entries(copy).filter(([name]) => name !== key));
  }
  const prepared = prepareEntity(copy, undefined);
  return prepared === undefined || length(prepared) > max ? undefined : prepared;
}

export function stampEntity(read: EntityDetails, now: number): EntityDetails {
  const stamped: Record<string, unknown> = { ...read };
  const keys: [string, string][] = read.type === "event" ? [["price", "priceReadAt"]] : read.type === "place" ? [["rating", "ratingReadAt"]] : read.type === "app" ? [["price", "priceReadAt"], ["rating", "ratingReadAt"]] : [["salary", "salaryReadAt"]];
  for (const [field, at] of keys) stamped[at] = stamped[field] === undefined ? undefined : now;
  return (prepareEntity(stamped, undefined) ?? read) as EntityDetails;
}

export function entityText(details: EntityDetails): string {
  const parts: (string | undefined)[] = [];
  switch (details.type) {
    case "event":
      parts.push(details.venue, details.locality, details.region, details.country, details.organizer, ...(details.performers ?? []));
      break;
    case "place":
      parts.push(details.street, details.locality, details.region, details.country, ...(details.cuisines ?? []));
      break;
    case "app":
      parts.push(details.developer, details.publisher, ...(details.platforms ?? []), details.category, ...(details.genres ?? []));
      break;
    case "job":
      parts.push(details.organization, ...(details.locations ?? []).flatMap((place) => [place.locality, place.region, place.country]), ...(details.remoteAreas ?? []));
      break;
  }
  return [...new Set(parts.filter((part) => part !== undefined && part !== ""))].join("\n");
}

export function entityAuthors(details: EntityDetails): (string | undefined)[] {
  switch (details.type) {
    case "event":
      return [details.organizer];
    case "app":
      return [details.developer, details.publisher];
    case "job":
      return [details.organization];
    case "place":
      return [];
  }
}

export function entityStars(details: BookmarkDetails): number | undefined {
  if ((details.type !== "place" && details.type !== "app") || details.rating === undefined) return undefined;
  return Math.round((details.rating.value / details.rating.best) * 5 * 100) / 100;
}
