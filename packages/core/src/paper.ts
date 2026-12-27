const DOI_LENGTH = 200;
const DOI = /^10\.\d{4,9}\/[!#-;=?-[\]_a-z~]+$/i;
const DOI_PREFIX = /^(?:doi:\s*|info:doi\/|https?:\/\/(?:dx\.)?doi\.org\/)/i;

export function parseDoi(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > DOI_LENGTH * 3) return undefined;
  let text = value.trim();
  const prefix = DOI_PREFIX.exec(text)?.[0];
  if (prefix !== undefined) {
    text = text.slice(prefix.length);
    if (/^https?:/i.test(prefix)) {
      try {
        text = decodeURIComponent(text.replace(/[?#].*$/, ""));
      } catch {
        return undefined;
      }
    }
  }
  return text.length <= DOI_LENGTH && DOI.test(text) ? text : undefined;
}

/** A new-style arXiv id, `YYMM.NNNN` through 2014 and `YYMM.NNNNN` from 2015. */
const ARXIV_NEW = /^(\d{2})(0[1-9]|1[0-2])\.(\d{4,5})$/;
/** An old-style arXiv id: the archive, an optional subject class, `/`, and `YYMMNNN`. */
const ARXIV_OLD = /^[a-z]{2,8}(?:-[a-z]{2,8})?(?:\.[A-Z]{2})?\/\d{2}(?:0[1-9]|1[0-2])\d{3}$/;

/** Reads an arXiv id without its version, as `1706.03762` or `hep-th/9901001`. Rejects a new-style id its month couldn't have. */
export function parseArxivId(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 60) return undefined;
  const text = value
    .trim()
    .replace(/^arxiv:\s*/i, "")
    .replace(/v\d{1,3}$/, "");
  const match = ARXIV_NEW.exec(text);
  if (match !== null) {
    const month = Number(`${match[1]}${match[2]}`);
    if (month < 704) return undefined;
    return (match[3] as string).length === (month < 1501 ? 4 : 5) ? text : undefined;
  }
  return ARXIV_OLD.test(text) ? text : undefined;
}

const ARXIV_HOSTS = new Set(["arxiv.org", "www.arxiv.org", "export.arxiv.org"]);

export function arxivAbsId(address: string): string | undefined {
  try {
    const url = new URL(address);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || !ARXIV_HOSTS.has(url.hostname.toLowerCase())) return undefined;
    const path = /^\/abs\/(.+?)\/?$/.exec(url.pathname)?.[1];
    return path === undefined ? undefined : parseArxivId(decodeURIComponent(path));
  } catch {
    return undefined;
  }
}

const FIRST_YEAR = 1500;
const LAST_YEAR = 2199;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function monthOf(word: string): number | undefined {
  const name = word.toLowerCase().replace(/\.$/, "");
  const index = MONTHS.indexOf(name.slice(0, 3));
  if (index < 0) return undefined;
  const full = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"][index] as string;
  return name.length === 3 || full === name || (index === 8 && name === "sept") ? index + 1 : undefined;
}

function dateText(year: number, month?: number, day?: number): string | undefined {
  if (!Number.isInteger(year) || year < FIRST_YEAR || year > LAST_YEAR) return undefined;
  if (month === undefined) return String(year);
  if (!Number.isInteger(month) || month < 1 || month > 12) return undefined;
  const yearMonth = `${year}-${String(month).padStart(2, "0")}`;
  if (day === undefined) return yearMonth;
  const date = new Date(Date.UTC(2000, month - 1, day));
  date.setUTCFullYear(year);
  if (!Number.isInteger(day) || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  return `${yearMonth}-${String(day).padStart(2, "0")}`;
}

/**
 * Reads a publication date to the precision the page wrote it: "2017",
 * "2017-06", or "2017-06-12". Takes numeric dates, ISO 8601, and English month
 * names, and keeps the day of a date and time as written.
 */
export function parsePaperDate(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 40) return undefined;
  const text = value.trim().replace(/\s+/g, " ");
  let match = /^(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?(?:[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i.exec(text);
  if (match !== null) return dateText(Number(match[1]), match[2] === undefined ? undefined : Number(match[2]), match[3] === undefined ? undefined : Number(match[3]));
  const named = (year: string, month: string, day?: string) => {
    const number = monthOf(month);
    return number === undefined ? undefined : dateText(Number(year), number, day === undefined ? undefined : Number(day));
  };
  match = /^(\d{4}) ([A-Za-z]{3,9}\.?)(?: (\d{1,2}))?$/.exec(text);
  if (match !== null) return named(match[1] as string, match[2] as string, match[3]);
  match = /^([A-Za-z]{3,9}\.?) (\d{1,2}),? (\d{4})$/.exec(text);
  if (match !== null) return named(match[3] as string, match[1] as string, match[2]);
  match = /^(\d{1,2}) ([A-Za-z]{3,9}\.?),? (\d{4})$/.exec(text);
  if (match !== null) return named(match[3] as string, match[2] as string, match[1]);
  match = /^([A-Za-z]{3,9}\.?),? (\d{4})$/.exec(text);
  if (match !== null) return named(match[2] as string, match[1] as string);
  return undefined;
}

const COMMON_TLDS = "com|org|net|edu|gov|mil|int|info|biz|io|co|ac|uk|us|ca|au|de|fr|nl|it|es|ch|se|no|dk|fi|be|at|pl|cz|ru|cn|jp|kr|in|br|mx|me|dev|app";
const BARE_HOST = new RegExp(`^[a-z\\d-]+(?:\\.[a-z\\d-]+)*\\.(?:${COMMON_TLDS})(?:\\/\\S*)?$`);

/** Whether a name reads as an address rather than a person's name. Initials joined by dots, as in `K.S.Rao` or `St.John`, are names. */
export function addressLike(name: string): boolean {
  const text = name.trim();
  return text.includes("://") || text.includes("@") || /^www\./i.test(text) || BARE_HOST.test(text);
}

const TEX_MATH = /\$\$[\s\S]*?\$\$|\$[^$]*\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]/g;

export function paperTitleKey(title: string): string {
  return title
    .slice(0, 4_000)
    .replace(/<[^>]*>/g, " ")
    .replace(TEX_MATH, " ")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Whether one of the page's titles holds the paper's. A short title can match an unrelated page. */
export function titleTies(title: string, pageTitles: readonly string[]): boolean {
  const key = paperTitleKey(title);
  return key !== "" && pageTitles.some((text) => paperTitleKey(text).includes(key));
}

const SUFFIXES = /^(?:jr|sr|ii|iii|iv)\.?$/i;

export function givenFirst(name: string): string | undefined {
  const parts = name.split(",").map((part) => part.trim());
  if (parts.length !== 2 || parts[0] === "" || parts[1] === "" || SUFFIXES.test(parts[1] as string)) return undefined;
  return `${parts[1]} ${parts[0]}`;
}

export function familyName(name: string): string {
  if (name.includes(",") && givenFirst(name) !== undefined) return (name.split(",")[0] as string).trim();
  const words = name.replace(/,/g, " ").split(/\s+/).filter((word) => word !== "");
  const last = words.length > 1 && SUFFIXES.test(words.at(-1) as string) ? words.at(-2) : words.at(-1);
  return last ?? name;
}
