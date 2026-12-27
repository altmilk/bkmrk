import type { BookmarkDetails, DetailsType } from "./details.ts";

/**
 * Fields that change on nearly every read, so a read that changes only these
 * brings nothing new. A dotted path names a field inside another.
 */
export const COUNT_FIELDS: { readonly [T in DetailsType]: readonly string[] } = {
  article: [],
  product: ["rating.count"],
  recipe: ["rating.count"],
  post: ["counts"],
  video: ["views"],
  repository: ["stars", "forks"],
  snippet: ["stars", "forks"],
  paper: [],
  question: ["answers", "score", "answer.score"],
  discussion: ["comments", "score"],
  book: ["rating.count"],
  movie: ["rating.count"],
  podcast: ["rating.count"],
  music: [],
  event: [],
  place: ["rating.count"],
  app: ["rating.count"],
  job: [],
};

const isReadTime = (key: string) => key === "readAt" || key.endsWith("ReadAt");

function substance(value: unknown, path: string, counts: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.map((item) => substance(item, path, counts));
  if (value === null || typeof value !== "object") return value;
  const kept: [string, unknown][] = [];
  for (const key of Object.keys(value).sort()) {
    const at = path === "" ? key : `${path}.${key}`;
    if (isReadTime(key) || counts.has(at)) continue;
    kept.push([key, substance((value as Record<string, unknown>)[key], at, counts)]);
  }
  return Object.fromEntries(kept);
}

export function detailsSubstance(details: BookmarkDetails | undefined): string {
  if (details === undefined) return "null";
  return JSON.stringify(substance(details, "", new Set(COUNT_FIELDS[details.type])));
}
