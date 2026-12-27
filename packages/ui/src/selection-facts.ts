import { authorName, TYPES, type BookmarkDetails } from "./details.ts";
import { siteOf } from "./format.ts";

const number = new Intl.NumberFormat();

export interface FactsEntry {
  address: string;
  createdAt: number;
  details?: BookmarkDetails | undefined;
}

export function selectionHeading(entries: readonly FactsEntry[], total: number): string {
  const type = entries[0]?.details?.type;
  const shared = type !== undefined && entries.length === total && entries.every((entry) => entry.details?.type === type);
  const { one, many } = shared ? TYPES[type] : { one: "bookmark", many: "bookmarks" };
  return `${number.format(total)} ${total === 1 ? one : many}`;
}

function authorsOf(details: BookmarkDetails | undefined): string[] {
  if (details?.type === "post") return [`@${details.author.handle.toLocaleLowerCase()}`];
  if (details?.type === "video") return details.channel === undefined ? [] : [details.channel];
  if (details?.type === "repository") return [details.owner];
  if (details?.type === "snippet") return details.owner === undefined ? [] : [details.owner];
  if (details?.type === "paper") return (details.authors ?? []).map((author) => authorName(author).trim()).filter((author) => author !== "");
  if (details?.type === "question" || details?.type === "discussion") return details.author === undefined ? [] : [details.author.trim()];
  if (details?.type === "article" || details?.type === "book") return (details.authors ?? []).map((author) => author.trim()).filter((author) => author !== "");
  if (details?.type === "movie") return details.directors ?? [];
  if (details?.type === "podcast") return details.hosts ?? [];
  if (details?.type === "music") return details.artists ?? [];
  if (details?.type === "event") return details.organizer === undefined ? [] : [details.organizer];
  if (details?.type === "app") return [details.developer, details.publisher].filter((name) => name !== undefined);
  if (details?.type === "job") return details.organization === undefined ? [] : [details.organization];
  return [];
}

function counted(count: number, one: string, many: string): string {
  return `${number.format(count)} ${count === 1 ? one : many}`;
}

export function dayRangeText(times: readonly number[], now: number, withYear = false): string | undefined {
  if (times.length === 0) return undefined;
  const first = Math.min(...times);
  const last = Math.max(...times);
  const year = new Date(now).getFullYear();
  const [from, to] = [new Date(first), new Date(last)];
  const sameDay = from.toDateString() === to.toDateString();
  const sameYear = from.getFullYear() === to.getFullYear();
  const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
  const dayYear = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
  if (!withYear && sameYear && from.getFullYear() === year) return sameDay ? day.format(from) : `${day.format(from)} to ${day.format(to)}`;
  if (sameDay) return dayYear.format(from);
  return sameYear ? `${day.format(from)} to ${dayYear.format(to)}` : `${dayYear.format(from)} to ${dayYear.format(to)}`;
}

export function selectionFacts(entries: readonly FactsEntry[], now: number): string {
  const authors = new Set(entries.flatMap((entry) => authorsOf(entry.details)));
  const sites = new Set(entries.map((entry) => siteOf(entry.address)));
  const parts = [dayRangeText(entries.map((entry) => entry.createdAt), now), authors.size > 0 ? counted(authors.size, "author", "authors") : undefined, sites.size > 0 ? counted(sites.size, "site", "sites") : undefined];
  return parts.filter((part) => part !== undefined).join(" · ");
}

export function starredText(starred: number, total: number): string {
  if (starred === 0) return "None";
  if (starred === total) return "All";
  return `${number.format(starred)} of ${number.format(total)}`;
}

