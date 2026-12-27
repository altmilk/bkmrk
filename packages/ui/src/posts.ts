import type { PostSite } from "./details.ts";

const number = new Intl.NumberFormat();
const dateParts = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

export const SITE_NAMES: Record<PostSite, string | undefined> = {
  x: "X",
  bluesky: "Bluesky",
  mastodon: "Mastodon",
  threads: "Threads",
  reddit: "Reddit",
  hackernews: "Hacker News",
  linkedin: "LinkedIn",
  other: undefined,
};

function posts(count: number): string {
  return `${number.format(count)} ${count === 1 ? "post" : "posts"}`;
}

export function shortDay(date: Date): string {
  const part = (type: Intl.DateTimeFormatPartTypes) => dateParts.formatToParts(date).find((item) => item.type === type)?.value ?? "";
  return `${part("month")} ${part("day")}`;
}

export function postsCollection(site: PostSite, host: string, date: Date): string {
  return `${SITE_NAMES[site] ?? host} · ${shortDay(date)}`;
}

export function postsOffer(count: number): string {
  return `${posts(count)} on this page`;
}
