import { detailsText, type BookmarkDetails } from "./details.ts";
import { normalizeTag } from "./records.ts";
import { searchTerms, siteOf } from "./search.ts";

/**
 * Tag suggestions. The search engine's `similar` request gathers the evidence
 * and `suggestTags` weighs it. Nothing here leaves the device.
 */

export interface SuggestedTag {
  tag: string;
  score: number;
}

export interface SimilarInput {
  /** The bookmark's terms with their weights: a field's count times its weight, then `1 + ln` of the sum. */
  terms: [term: string, weight: number][];
  site: string;
  kind: string;
  keywords: string[];
}

export type SimilarHit = [id: string, score: number, tags: string[]];

export interface SimilarGroup {
  docs: number;
  tagged: number;
  tags: [tag: string, count: number][];
}

export interface SimilarEvidence {
  docs: number;
  tagged: number;
  terms: string[];
  hits: SimilarHit[];
  site: SimilarGroup;
  kind: SimilarGroup;
  keywords: [tag: string, count: number][];
}

export type SuggestSource = "similar" | "site" | "keyword" | "kind";

export const SUGGEST_SOURCES: readonly SuggestSource[] = ["similar", "site", "keyword", "kind"];

export interface SuggestSettings {
  /** How much each source's evidence, from 0 to 1, counts; sources combine as independent chances (`1 - Π(1 - weight × evidence)`). */
  weights: Record<SuggestSource, number>;
  threshold: number;
  limit: number;
  minTagged: number;
  minSimilar: number;
  /** Pseudo-counts that keep thin evidence low: a tag on the only similar bookmark, or on one of a site's two bookmarks, isn't certain. */
  similarPrior: number;
  sitePrior: number;
  kindPrior: number;
  /** A tag counts as site evidence only when at least this many of the site's bookmarks carry it, and they are more than `siteShare` of its tagged bookmarks. */
  siteMinCount: number;
  siteShare: number;
}

/** Tuned with `bench:tags`. */
export const SUGGEST_SETTINGS: SuggestSettings = {
  weights: { similar: 0.9, site: 0.6, keyword: 0.5, kind: 0.2 },
  threshold: 0.35,
  limit: 5,
  minTagged: 5,
  minSimilar: 2,
  similarPrior: 1,
  sitePrior: 2,
  kindPrior: 10,
  siteMinCount: 3,
  siteShare: 0.5,
};

/** When off, the popup offers the most used tags and rules read `suggestedTags` as `[]`. */
export const LEARNED_SUGGESTIONS = true;

export const SIMILAR_INPUT_TERMS = 100;
export const SIMILAR_TERMS = 15;
export const SIMILAR_HITS = 20;
const TEXT_TERMS = 3_000;

/** Weights of the fields' terms, as the index boosts the fields. */
const TITLE_WEIGHT = 3;
const DETAILS_WEIGHT = 1.5;
const TEXT_WEIGHT = 1;

const UNSPACED = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u;

function telling(term: string): boolean {
  if (/^\p{N}+$/u.test(term)) return false;
  return term.length >= 2 || UNSPACED.test(term);
}

const KEYWORD_FIELDS = ["keywords", "category", "cuisine", "cuisines", "topics", "tags", "genres", "section"] as const;

export function detailsKeywords(details: BookmarkDetails | undefined): string[] {
  if (details === undefined) return [];
  const raw: string[] = [];
  const fields = details as unknown as Partial<Record<(typeof KEYWORD_FIELDS)[number], unknown>>;
  for (const field of KEYWORD_FIELDS) {
    const value = fields[field];
    if (typeof value === "string") raw.push(value);
    else if (Array.isArray(value)) for (const item of value) if (typeof item === "string") raw.push(item);
  }
  const found = new Set<string>();
  for (const value of raw) {
    let tag: string;
    try {
      tag = normalizeTag(value);
    } catch {
      continue;
    }
    for (const variant of [tag, tag.replaceAll(" ", "-"), tag.replaceAll("-", " ")]) found.add(variant);
  }
  return [...found];
}

/** Leaves out numbers and terms of one character (other than Han, Hiragana, and Katakana), which tell nothing. */
export function similarInput(bookmark: { title: string; address: string }, text: string, details?: BookmarkDetails): SimilarInput {
  const counts = new Map<string, number>();
  const add = (source: string, weight: number, limit = Infinity) => {
    let seen = 0;
    for (const term of searchTerms(source).split(" ")) {
      if (seen++ >= limit) break;
      if (term !== "" && telling(term)) counts.set(term, (counts.get(term) ?? 0) + weight);
    }
  };
  add(bookmark.title, TITLE_WEIGHT);
  if (details !== undefined) add(detailsText(details), DETAILS_WEIGHT);
  add(text, TEXT_WEIGHT, TEXT_TERMS);
  const terms = [...counts]
    .map(([term, count]): [string, number] => [term, 1 + Math.log(count)])
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, SIMILAR_INPUT_TERMS);
  return { terms, site: siteOf(bookmark.address), kind: details?.type ?? "", keywords: detailsKeywords(details) };
}

export function similarRequest<F>(input: SimilarInput, filter: F, exclude: readonly string[]) {
  return {
    terms: input.terms,
    filter,
    exclude: [...exclude],
    keep: SIMILAR_TERMS,
    hits: SIMILAR_HITS,
    ...(input.site !== "" && { site: input.site }),
    ...(input.kind !== "" && { kind: input.kind }),
    keywords: input.keywords,
  };
}

export function suggestEvidence(evidence: SimilarEvidence, settings: SuggestSettings = SUGGEST_SETTINGS): Map<string, Partial<Record<SuggestSource, number>>> {
  const found = new Map<string, Partial<Record<SuggestSource, number>>>();
  const put = (tag: string, source: SuggestSource, value: number) => {
    if (!(value > 0)) return;
    const entry = found.get(tag) ?? {};
    entry[source] = Math.min(1, value);
    found.set(tag, entry);
  };
  const tagged = evidence.hits.filter(([, score, tags]) => tags.length > 0 && score > 0);
  const top = tagged.reduce((most, [, score]) => Math.max(most, score), 0);
  if (tagged.length >= settings.minSimilar && top > 0) {
    let mass = 0;
    const sums = new Map<string, number>();
    for (const [, score, tags] of tagged) {
      const weight = score / top;
      mass += weight;
      for (const tag of new Set(tags)) sums.set(tag, (sums.get(tag) ?? 0) + weight);
    }
    for (const [tag, sum] of sums) put(tag, "similar", sum / (mass + settings.similarPrior));
  }
  const { site } = evidence;
  for (const [tag, count] of site.tags) if (count >= settings.siteMinCount && count > settings.siteShare * site.tagged) put(tag, "site", count / (site.tagged + settings.sitePrior));
  if (evidence.kind.tagged > 0) for (const [tag, count] of evidence.kind.tags) put(tag, "kind", count / (evidence.kind.tagged + settings.kindPrior));
  for (const [tag] of evidence.keywords) put(tag, "keyword", 1);
  return found;
}

export function suggestTags(evidence: SimilarEvidence, has: readonly string[], settings: SuggestSettings = SUGGEST_SETTINGS): SuggestedTag[] {
  if (evidence.tagged < settings.minTagged) return [];
  const own = new Set(has);
  const scored: SuggestedTag[] = [];
  for (const [tag, sources] of suggestEvidence(evidence, settings)) {
    if (own.has(tag)) continue;
    let miss = 1;
    for (const source of SUGGEST_SOURCES) miss *= 1 - settings.weights[source] * (sources[source] ?? 0);
    const score = Math.round((1 - miss) * 1000) / 1000;
    if (score >= settings.threshold) scored.push({ tag, score });
  }
  scored.sort((a, b) => b.score - a.score || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  return scored.slice(0, settings.limit);
}
