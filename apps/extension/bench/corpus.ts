// Deterministic synthetic bookmarks and benchmark queries. The same options
// produce the same titles, addresses, page text, and queries in every engine.

export interface CorpusOptions {
  size: number;
  seed: number;
  text: boolean;
  textWords?: number;
}

export interface GeneratedBookmark {
  address: string;
  title: string;
  text: string;
  createdAt: number;
}

export interface Query {
  query: string;
  kind: QueryKind;
  band: string;
  form?: "bare" | "after-word";
}

export type QueryKind = "one" | "three" | "prefix1" | "prefix2" | "prefix3";

export interface CorpusSummary {
  bookmarks: number;
  vocabulary: number;
  distinctWords: number;
  words: { median: number; p90: number; p99: number; max: number; total: number };
  /** UTF-16 code units of page text, which equal bytes for this ASCII text. */
  textBytes: number;
  titleWords: { min: number; max: number };
  hosts: number;
}

export const VOCABULARY = 80_000;
/** Words per page: log-normal around this median, clamped to `[MIN_WORDS, MAX_WORDS]`. */
export const MEDIAN_WORDS = 1_500;
export const WORDS_SIGMA = 0.72;
export const MIN_WORDS = 100;
export const MAX_WORDS = 10_000;
/** Zipf–Mandelbrot word weights: 1 / (rank + ZIPF_Q) ^ ZIPF_S. */
export const ZIPF_S = 1;
export const ZIPF_Q = 2.7;
/** Each page draws this share of its words from its own topic words, which makes words repeat within a page as they do in real text. */
const TOPIC_SHARE = 0.06;
const TOPIC_WORDS = 20;
const HOSTS = 4_000;
export const MID_RANK = 1_000;
export const RARE_RANK = 10_000;
export const QUERIES_PER_KIND = 204;

const COMMON = (
  "the of and to a in is that for it as was with be by on not he this are or his from at which but have an they you were her she there been one all " +
  "we their has would when if more will who so no what out up its into than them can only other new some time could these two may then do first any my " +
  "now such like our over man me even most made after also did many before must years back through much where your way well down should because each " +
  "just those people how too state good very make world still own see men work long here get both between life being under never day same another know " +
  "while last might us great old year off come since against go came right used take three"
).split(" ");

// Repeated entries weight the common letters.
const ONSETS = [..."bcdfghklmnprstvwbcdlmnprst", "", "", "", "br", "ch", "cl", "dr", "fl", "gr", "pl", "pr", "sh", "st", "th", "tr"];
const VOWELS = [..."aeiouaeioae", "ai", "ea", "ou", "io", "ee"];
const CODAS = ["", "", "", "", "", "", "n", "r", "s", "t", "l", "m", "nd", "st", "ck", "ng", "x"];
const TLDS = ["com", "com", "com", "com", "org", "org", "net", "io", "dev", "co.uk", "de", "app", "blog", "edu"];
const SUBDOMAINS = ["", "", "", "", "", "blog.", "docs.", "en.", "news.", "www.", "wiki.", "forum."];

/** Mulberry32: a 32-bit seeded generator of numbers in [0, 1). */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(next: () => number, items: readonly T[]): T {
  return items[Math.floor(next() * items.length)] as T;
}

function vocabulary(next: () => number): string[] {
  const words = [...COMMON];
  const seen = new Set(words);
  while (words.length < VOCABULARY) {
    const rank = words.length;
    const syllables = rank < MID_RANK ? 1 + Math.floor(next() * 2) : rank < RARE_RANK ? 2 : 2 + Math.floor(next() * 2);
    let word = "";
    for (let i = 0; i < syllables; i++) word += pick(next, ONSETS) + pick(next, VOWELS) + pick(next, CODAS);
    if (word.length < 2 || seen.has(word)) continue;
    seen.add(word);
    words.push(word);
  }
  return words;
}

function zipf(count: number): Float64Array {
  const cdf = new Float64Array(count);
  let sum = 0;
  for (let r = 0; r < count; r++) {
    sum += 1 / Math.pow(r + ZIPF_Q, ZIPF_S);
    cdf[r] = sum;
  }
  for (let r = 0; r < count; r++) cdf[r] = (cdf[r] as number) / sum;
  return cdf;
}

function sample(cdf: Float64Array, u: number): number {
  let lo = 0;
  let hi = cdf.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((cdf[mid] as number) < u) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Standard normal by Box–Muller. */
function normal(next: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function percentile(sorted: readonly number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] as number;
}

/** `queries` and `summary` read the word counts that generating `bookmarks` gathers, so call them after the last batch. */
export function corpus(options: CorpusOptions) {
  const next = random(options.seed);
  const words = vocabulary(next);
  const cdf = zipf(VOCABULARY);
  const titleFrom = 60;
  const hostNames: string[] = [];
  for (let i = 0; i < HOSTS; i++) {
    const name = words[200 + Math.floor(next() * 20_000)] as string;
    const second = next() < 0.3 ? `-${words[200 + Math.floor(next() * 5_000)]}` : "";
    hostNames.push(`${pick(next, SUBDOMAINS)}${name}${second}.${pick(next, TLDS)}`);
  }
  const hostCdf = zipf(HOSTS);
  const usedHosts = new Set<number>();

  const df = new Int32Array(VOCABULARY);
  const seenIn = new Int32Array(VOCABULARY).fill(-1);
  const kept = new Uint8Array(VOCABULARY);
  const wordCounts: number[] = [];
  let textBytes = 0;
  let titleMin = Infinity;
  let titleMax = 0;
  const sampled = new Map<number, number[]>();
  const sampleNext = random(options.seed ^ 0x9e3779b9);
  for (let i = 0; i < QUERIES_PER_KIND * 2; i++) sampled.set(Math.floor(sampleNext() * options.size), []);

  const start = Date.UTC(2019, 0, 1);
  const span = Date.UTC(2026, 0, 1) - start;

  function count(rank: number, doc: number) {
    if (seenIn[rank] === doc) return;
    seenIn[rank] = doc;
    df[rank] = (df[rank] as number) + 1;
    sampled.get(doc)?.push(rank);
  }

  function one(doc: number): GeneratedBookmark {
    const topic: number[] = [];
    for (let i = 0; i < TOPIC_WORDS; i++) topic.push(500 + Math.floor(next() * (VOCABULARY - 500)));

    const titleLength = 5 + Math.floor(next() * 8);
    titleMin = Math.min(titleMin, titleLength);
    titleMax = Math.max(titleMax, titleLength);
    const title: string[] = [];
    const slug: string[] = [];
    for (let i = 0; i < titleLength; i++) {
      const roll = next();
      let rank: number;
      if (roll < 0.2 && i > 0) rank = Math.floor(next() * titleFrom);
      else if (roll < 0.5) rank = pick(next, topic);
      else rank = titleFrom + sample(cdf, next() * (1 - (cdf[titleFrom - 1] as number)) + (cdf[titleFrom - 1] as number)) - titleFrom;
      rank = Math.min(rank, VOCABULARY - 1);
      count(rank, doc);
      kept[rank] = 1;
      const word = words[rank] as string;
      title.push(rank < titleFrom && i > 0 ? word : capitalize(word));
      slug.push(word);
    }

    const hostIndex = sample(hostCdf, next());
    usedHosts.add(hostIndex);
    const host = hostNames[hostIndex] as string;
    const id = doc.toString(36);
    const dashed = slug.slice(0, 6).join("-");
    const createdAt = start + Math.floor(next() * span);
    const date = new Date(createdAt);
    let path: string;
    switch (Math.floor(next() * 6)) {
      case 0:
        path = `/${dashed}-${id}`;
        break;
      case 1:
        path = `/${date.getUTCFullYear()}/${String(date.getUTCMonth() + 1).padStart(2, "0")}/${dashed}-${id}`;
        break;
      case 2:
        path = `/docs/${slug[0]}/${slug[1]}/${id}`;
        break;
      case 3:
        path = `/wiki/${title.slice(0, 3).join("_")}_${id}`;
        break;
      case 4:
        path = `/item?id=${doc + 10_000}`;
        break;
      default:
        path = `/questions/${doc + 100_000}/${dashed}`;
    }

    let text = "";
    if (options.text) {
      const total = Math.round(Math.min(MAX_WORDS, Math.max(MIN_WORDS, MEDIAN_WORDS * Math.exp(WORDS_SIGMA * normal(next)))));
      const keep = Math.min(total, options.textWords ?? total);
      wordCounts.push(keep);
      const parts: string[] = [];
      let sentence = 0;
      let sentenceLength = 8 + Math.floor(next() * 18);
      let sentences = 0;
      for (let w = 0; w < total; w++) {
        let word: string;
        if (next() < 0.01) {
          word = String(Math.floor(next() * 2_100));
        } else {
          const rank = next() < TOPIC_SHARE ? pick(next, topic) : sample(cdf, next());
          count(rank, doc);
          if (w < keep) kept[rank] = 1;
          word = words[rank] as string;
        }
        if (sentence === 0) word = capitalize(word);
        sentence++;
        if (sentence === sentenceLength || w === total - 1) {
          sentences++;
          parts.push(word + (sentences % 6 === 0 ? ".\n\n" : ". "));
          sentence = 0;
          sentenceLength = 8 + Math.floor(next() * 18);
        } else {
          parts.push(word + (next() < 0.06 ? ", " : " "));
        }
      }
      text = parts.slice(0, keep).join("").trimEnd();
      textBytes += text.length;
    }
    return { address: `https://${host}${path}`, title: title.join(" "), text, createdAt };
  }

  function* bookmarks(batch: number): Generator<GeneratedBookmark[]> {
    for (let doc = 0; doc < options.size; doc += batch) {
      const items: GeneratedBookmark[] = [];
      for (let i = doc; i < Math.min(options.size, doc + batch); i++) items.push(one(i));
      yield items;
    }
  }

  function queries(): Query[] {
    const q = random(options.seed ^ 0x51ed270b);
    const present = (lo: number, hi: number) => {
      const ranks: number[] = [];
      for (let r = lo; r < hi; r++) if ((df[r] as number) > 0) ranks.push(r);
      return ranks;
    };
    const bands: [string, number[]][] = [
      ["common", present(0, MID_RANK)],
      ["mid", present(MID_RANK, RARE_RANK)],
      ["rare", present(RARE_RANK, VOCABULARY)],
    ];
    const bandOf = (rank: number) => (rank < MID_RANK ? "common" : rank < RARE_RANK ? "mid" : "rare");
    const docs = [...sampled.values()].filter((ranks) => ranks.length >= 3);
    const result: Query[] = [];
    const perBand = QUERIES_PER_KIND / bands.length;

    for (const [band, ranks] of bands) {
      for (let i = 0; i < perBand; i++) result.push({ kind: "one", band, query: words[pick(q, ranks)] as string });
    }

    for (let i = 0; i < QUERIES_PER_KIND; i++) {
      const ranks = docs[i % docs.length] as number[];
      const chosen: number[] = [];
      for (const [band] of bands) {
        const inBand = ranks.filter((rank) => bandOf(rank) === band && !chosen.includes(rank));
        if (inBand.length > 0) chosen.push(pick(q, inBand));
      }
      while (chosen.length < 3) {
        const rank = pick(q, ranks);
        if (!chosen.includes(rank)) chosen.push(rank);
      }
      result.push({ kind: "three", band: "mixed", query: chosen.map((rank) => words[rank]).join(" ") });
    }

    for (const length of [1, 2, 3] as const) {
      const kind = `prefix${length}` as const;
      for (const [band, ranks] of bands) {
        const longer = ranks.filter((rank) => (words[rank] as string).length > length);
        for (let i = 0; i < perBand / 2; i++) result.push({ kind, band, form: "bare", query: (words[pick(q, longer)] as string).slice(0, length) });
      }
      for (let i = 0; i < QUERIES_PER_KIND / 2; i++) {
        const ranks = docs[(i * 7 + length) % docs.length] as number[];
        const full = pick(q, ranks);
        const longer = ranks.filter((rank) => rank !== full && (words[rank] as string).length > length);
        const partial = longer.length > 0 ? pick(q, longer) : full;
        result.push({ kind, band: "mixed", form: "after-word", query: `${words[full]} ${(words[partial] as string).slice(0, length)}` });
      }
    }

    // Interleaves the kinds so that load changes during a run reach all of them alike.
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(q() * (i + 1));
      [result[i], result[j]] = [result[j] as Query, result[i] as Query];
    }
    return result;
  }

  function summary(): CorpusSummary {
    const sorted = [...wordCounts].sort((a, b) => a - b);
    let distinct = 0;
    for (let r = 0; r < VOCABULARY; r++) if (kept[r] === 1) distinct++;
    return {
      bookmarks: options.size,
      vocabulary: VOCABULARY,
      distinctWords: distinct,
      words:
        sorted.length === 0
          ? { median: 0, p90: 0, p99: 0, max: 0, total: 0 }
          : { median: percentile(sorted, 0.5), p90: percentile(sorted, 0.9), p99: percentile(sorted, 0.99), max: sorted.at(-1) as number, total: sorted.reduce((a, b) => a + b, 0) },
      textBytes,
      titleWords: { min: titleMin, max: titleMax },
      hosts: usedHosts.size,
    };
  }

  return { bookmarks, queries, summary };
}
