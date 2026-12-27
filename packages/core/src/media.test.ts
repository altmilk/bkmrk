import { describe, expect, test } from "vitest";
import { DETAILS_MAX_LENGTH, detailsAuthors, detailsText, nextDetails, prepareDetails, type BookmarkDetails } from "./details.ts";
import { isbn10, parseIsbn, parseMediaDate, parseMediaSeconds, type MediaDetails } from "./media.ts";
import { mediaOutranks, mediaTies } from "./media-schema.ts";
import { detailsPageText, MAX_TEXT_LENGTH, preparePageText } from "./page-text.ts";
import { schemaDetails, schemaReads, type DataPage } from "./schema-details.ts";

const graph = (...nodes: unknown[]) => [{ "@context": "https://schema.org", "@graph": nodes }];
const at = (address: string, title: string, headings: string[] = [], og: { ogType?: string; ogUrl?: string } = {}): DataPage => ({ address, title, titles: [title, ...headings], ...og });
const media = (roots: unknown[], page: DataPage) => schemaReads(roots, page)?.media?.details;

const random = (seed: number) => () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 2_147_483_648;
};

describe("ISBNs, dates, and lengths", () => {
  test("an ISBN-10 or ISBN-13 whose check digit holds reads as 13 digits, hyphens, spaces, and labels aside", () => {
    expect(parseIsbn("978-0-306-40615-7")).toBe("9780306406157");
    expect(parseIsbn("0-306-40615-2")).toBe("9780306406157");
    expect(parseIsbn("ISBN-13: 978 0 306 40615 7")).toBe("9780306406157");
    expect(parseIsbn("urn:isbn:0306406152")).toBe("9780306406157");
    expect(parseIsbn(9781555550127)).toBe("9781555550127");
    expect(parseIsbn("080442957X")).toBe("9780804429573");
    expect(parseIsbn("9798123456781")).toBe("9798123456781");
    expect(isbn10("9780306406157")).toBe("0306406152");
    expect(isbn10("9780804429573")).toBe("080442957X");
    expect(isbn10("9798123456781")).toBeUndefined();
  });

  test("a bad check digit, a wrong length, another prefix, letters, or a huge input reads as nothing", () => {
    for (const bad of ["9780306406158", "0306406153", "97803064061", "9770306406157", "X306406152", "97803064061577", "978-0-306-40615-7-1", "isbn", "", "9".repeat(1_000), 1.5, Number.MAX_VALUE, null, {}, ["9780306406157"]]) expect(parseIsbn(bad), String(bad)).toBeUndefined();
  });

  test("a work's date reads from ISO text, a year as a number, and a day with a GMT time; garbage reads as nothing", () => {
    expect(parseMediaDate("1994-09-23")).toBe("1994-09-23");
    expect(parseMediaDate("2008-01-20T00:00:00Z")).toBe("2008-01-20");
    expect(parseMediaDate(1987)).toBe("1987");
    expect(parseMediaDate("04 Mar 2011 00:00:00 GMT")).toBe("2011-03-04");
    expect(parseMediaDate("2011-9-1")).toBe("2011-09-01");
    for (const bad of ["yesterday", "1994-13-01", "1994-02-30", "0001", "99999", 1987.5, -44, "2".repeat(100), "", null]) expect(parseMediaDate(bad), String(bad)).toBeUndefined();
  });

  test("a length reads from ISO 8601, with or without the T before hours; a bare number, a placeholder, and garbage read as nothing", () => {
    expect(parseMediaSeconds("PT2H22M")).toBe(8_520);
    expect(parseMediaSeconds("PT50M30S")).toBe(3_030);
    expect(parseMediaSeconds("P00H03M35S")).toBe(215);
    expect(parseMediaSeconds("PT04M44S")).toBe(284);
    expect(parseMediaSeconds("P1DT1H")).toBe(90_000);
    for (const bad of ["P0D", "PT0S", "237", "3:35", "P3M", "P31D", "PT9999999H", "PTXS", "", "P".repeat(50), 215, null]) expect(parseMediaSeconds(bad), String(bad)).toBeUndefined();
  });
});

describe("prepareDetails for media", () => {
  const book = {
    type: "book",
    ratingReadAt: Date.UTC(2026, 11, 1),
    rating: { value: 4.12, best: 5, count: 18234 },
    description: "A lighthouse keeper’s daughter.\n\n\n\nShe finds a lantern.",
    genres: ["Fantasy", "Fiction", "Fantasy"],
    position: "1",
    series: "Tidewater",
    format: "Hardcover",
    edition: "First edition",
    pages: 412,
    isbn: "1555550126",
    date: "2025-03-04",
    publisher: "Harrow House",
    authors: ["Mara Quillon", "Mara Quillon", "Tobin Varga"],
    unknown: "dropped",
  };

  test("a book keeps its known fields in a fixed order, its ISBN as 13 digits, and returns its own result unchanged", () => {
    const once = prepareDetails(book, "https://books.example/b/1");
    expect(once).toEqual({
      type: "book",
      authors: ["Mara Quillon", "Tobin Varga"],
      publisher: "Harrow House",
      date: "2025-03-04",
      isbn: "9781555550127",
      pages: 412,
      edition: "First edition",
      format: "Hardcover",
      series: "Tidewater",
      position: "1",
      genres: ["Fantasy", "Fiction"],
      description: "A lighthouse keeper’s daughter.\n\nShe finds a lantern.",
      rating: { value: 4.12, best: 5, count: 18234 },
      ratingReadAt: Date.UTC(2026, 11, 1),
    });
    expect(Object.keys(once ?? {})).toEqual(["type", "authors", "publisher", "date", "isbn", "pages", "edition", "format", "series", "position", "genres", "description", "rating", "ratingReadAt"]);
    expect(JSON.stringify(prepareDetails(once, "https://books.example/b/1"))).toBe(JSON.stringify(once));
    expect(prepareDetails({ type: "book" })).toEqual({ type: "book" });
  });

  test("a movie, a podcast, and music need their kind, and keep only the fields of that kind", () => {
    expect(prepareDetails({ type: "movie", runtime: 90 })).toBeUndefined();
    expect(prepareDetails({ type: "movie", kind: "short" })).toBeUndefined();
    expect(prepareDetails({ type: "podcast", kind: "season" })).toBeUndefined();
    expect(prepareDetails({ type: "music", kind: "single" })).toBeUndefined();
    expect(prepareDetails({ type: "movie", kind: "movie", series: "Harbor Watch", season: 2, episode: 5, runtime: 118 })).toEqual({ type: "movie", kind: "movie", runtime: 118 });
    expect(prepareDetails({ type: "movie", kind: "episode", episode: 5, season: 2, series: "Harbor Watch" })).toEqual({ type: "movie", kind: "episode", series: "Harbor Watch", season: 2, episode: 5 });
    expect(prepareDetails({ type: "podcast", kind: "show", show: "Night Shift", duration: 60, episode: 3, hosts: ["Ada Loom"] })).toEqual({ type: "podcast", kind: "show", hosts: ["Ada Loom"] });
    expect(prepareDetails({ type: "music", kind: "track", tracks: ["A"], trackCount: 1, album: "Harbor Lights", duration: 245 })).toEqual({ type: "music", kind: "track", album: "Harbor Lights", duration: 245 });
    expect(prepareDetails({ type: "music", kind: "album", album: "Other", duration: 245, tracks: ["A", "B", "A"], trackCount: 1 })).toEqual({ type: "music", kind: "album", tracks: ["A", "B", "A"] });
    expect(prepareDetails({ type: "music", kind: "album", tracks: ["A", "B"], trackCount: 12 })).toEqual({ type: "music", kind: "album", trackCount: 12, tracks: ["A", "B"] });
  });

  test("drops a bad ISBN, date, rating, length, page count, and episode number, and a rating's read time without a rating", () => {
    expect(prepareDetails({ type: "book", isbn: "9781555550128", date: "soon", pages: 0, rating: { value: 6, best: 5 }, ratingReadAt: Date.UTC(2026, 0, 1) })).toEqual({ type: "book" });
    expect(prepareDetails({ type: "book", rating: { value: 89, best: 100, count: 1.5 } })).toEqual({ type: "book", rating: { value: 89, best: 100 } });
    expect(prepareDetails({ type: "book", rating: { value: 1, best: 0 } })).toEqual({ type: "book" });
    expect(prepareDetails({ type: "book", rating: { value: 1, best: 1_000 } })).toEqual({ type: "book" });
    for (const rating of [{ value: 1e-300, best: 1e-300 }, { value: 0.5, best: 0.5 }, { value: -1, best: 5 }, { value: Number.NaN, best: 5 }, { value: 1, best: Number.POSITIVE_INFINITY }]) expect(prepareDetails({ type: "book", rating }), JSON.stringify(rating)).toEqual({ type: "book" });
    expect(prepareDetails({ type: "book", rating: { value: 0, best: 1 } })).toEqual({ type: "book", rating: { value: 0, best: 1 } });
    const scaled = (bestRating: string, ratingValue: string) => media(graph(saltLantern({ aggregateRating: { "@type": "AggregateRating", ratingValue, bestRating } })), goodreads);
    expect(scaled("1e-300", "1e-300")).not.toHaveProperty("rating");
    expect(scaled("0.5", "0.5")).not.toHaveProperty("rating");
    expect(scaled("10", "8.4")).toMatchObject({ rating: { value: 8.4, best: 10 } });
    expect(prepareDetails({ type: "movie", kind: "episode", runtime: 0, season: -1, episode: 1.5, date: "1994-02-30" })).toEqual({ type: "movie", kind: "episode" });
    expect(prepareDetails({ type: "podcast", kind: "episode", duration: 31 * 86_400 })).toEqual({ type: "podcast", kind: "episode" });
    expect(prepareDetails({ type: "music", kind: "album", trackCount: 10_001 })).toEqual({ type: "music", kind: "album" });
  });

  test("keeps no name that reads as an address or as the page's own host, and no genre that is an address", () => {
    const found = prepareDetails({ type: "music", kind: "album", artists: ["Lantern Moth", "https://lanternmoth.example", "mail@lantern.example", "lanternmoth.bandcamp.com", "LanternMoth.Bandcamp.com"], label: "www.lanternmoth.bandcamp.com", genres: ["ambient", "https://bandcamp.com/discover/ambient"] }, "https://lanternmoth.bandcamp.com/album/harbor-lights");
    expect(found).toEqual({ type: "music", kind: "album", artists: ["Lantern Moth"], genres: ["ambient"] });
    expect(prepareDetails({ type: "podcast", kind: "show", hosts: ["nightshift.example"] }, "https://nightshift.example/")).toEqual({ type: "podcast", kind: "show" });
  });

  test("strips direction and invisible characters and collapses whitespace in every name and term", () => {
    const found = prepareDetails({ type: "movie", kind: "movie", directors: ["Anouk\u202E Delacroix\u200B-Fenn"], cast: ["  Odile\n\tBrackwater "], genres: ["Dra⁦ma"], contentRating: "PG‍-13" });
    expect(found).toEqual({ type: "movie", kind: "movie", directors: ["Anouk Delacroix-Fenn"], cast: ["Odile Brackwater"], genres: ["Drama"], contentRating: "PG-13" });
  });

  test("caps 10,000 authors, cast, and tracks, and a 10 MB description, within the stored size", () => {
    const names = Array.from({ length: 10_000 }, (_, i) => `Person ${i}`);
    const huge = "word ".repeat(2_000_000);
    const a = prepareDetails({ type: "book", authors: names, genres: names, description: huge }) as MediaDetails & { type: "book" };
    expect(a.authors).toHaveLength(10);
    expect(a.genres).toHaveLength(10);
    expect(a.description?.length).toBeLessThanOrEqual(5_000);
    const m = prepareDetails({ type: "movie", kind: "movie", cast: names, directors: names }) as MediaDetails & { type: "movie" };
    expect(m.cast).toHaveLength(20);
    expect(m.directors).toHaveLength(10);
    const tracks = Array.from({ length: 10_000 }, (_, i) => `${"Track ".repeat(30)}${i}`);
    const album = prepareDetails({ type: "music", kind: "album", tracks, trackCount: 10_000 }) as MediaDetails & { type: "music" };
    expect(album.tracks).toHaveLength(100);
    expect(album.tracks?.every((name) => name.length <= 200)).toBe(true);
    for (const found of [a, m, album]) expect(JSON.stringify(found).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
  });

  test("fits text that JSON escapes heavily by dropping tracks from the end, keeping their count, the same way every time", () => {
    const tracks = Array.from({ length: 100 }, (_, i) => `${'"'.repeat(190)}${i}`);
    const once = prepareDetails({ type: "music", kind: "album", artists: ["Lantern Moth"], tracks, genres: ["ambient"] }) as MediaDetails & { type: "music" };
    expect(JSON.stringify(once).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
    expect(once.tracks?.length).toBeLessThan(100);
    expect(once.trackCount).toBe(100);
    expect(once.tracks?.[0]).toBe(tracks[0]);
    expect(Object.keys(once)).toEqual(["type", "kind", "artists", "trackCount", "tracks", "genres"]);
    expect(JSON.stringify(prepareDetails(once))).toBe(JSON.stringify(once));
    const cast = Array.from({ length: 20 }, (_, i) => `${"\\".repeat(190)}${i}`);
    const film = prepareDetails({ type: "movie", kind: "movie", cast, description: '"'.repeat(5_000), genres: ["Drama"] }) as MediaDetails & { type: "movie" };
    expect(JSON.stringify(film).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
    expect(JSON.stringify(prepareDetails(film))).toBe(JSON.stringify(film));
  });

  test("searches each type's names and terms; by: matches authors, directors, hosts, and artists; a rating carries its read time", () => {
    const b = prepareDetails({ type: "book", authors: ["Quillon, Mara"], isbn: "9780306406157", series: "Tidewater", genres: ["Fantasy"], publisher: "Harrow House" }) as BookmarkDetails;
    expect(detailsText(b).split("\n")).toEqual(["Quillon, Mara", "Harrow House", "9780306406157", "0306406152", "Tidewater", "Fantasy"]);
    expect(detailsAuthors(b)).toEqual(["quillon, mara", "mara quillon"]);
    const film = prepareDetails({ type: "movie", kind: "episode", series: "Harbor Watch", directors: ["Calder Fenn"], cast: ["Rosamund Teague"], genres: ["Drama"], rating: { value: 8.4, best: 10 } }) as BookmarkDetails;
    expect(detailsText(film).split("\n")).toEqual(["Harbor Watch", "Calder Fenn", "Rosamund Teague", "Drama"]);
    expect(detailsAuthors(film)).toEqual(["calder fenn"]);
    expect(nextDetails(film, undefined, 1_000)).toEqual({ ...film, ratingReadAt: 1_000 });
    expect(Object.keys(nextDetails(film, undefined, 1_000)).at(-1)).toBe("ratingReadAt");
    expect(JSON.stringify(prepareDetails(nextDetails(film, undefined, Date.UTC(2026, 0, 1))))).toBe(JSON.stringify(nextDetails(film, undefined, Date.UTC(2026, 0, 1))));
    const show = prepareDetails({ type: "podcast", kind: "episode", show: "Night Shift", hosts: ["Ada Loom"] }) as BookmarkDetails;
    expect(detailsText(show)).toBe("Night Shift\nAda Loom");
    expect(detailsAuthors(show)).toEqual(["ada loom"]);
    expect(nextDetails(show, undefined, 1_000)).toBe(show);
    const album = prepareDetails({ type: "music", kind: "album", artists: ["Lantern Moth"], label: "Tidepool Records", tracks: ["Bellbuoy"] }) as BookmarkDetails;
    expect(detailsText(album)).toBe("Lantern Moth\nTidepool Records\nBellbuoy");
    expect(detailsAuthors(album)).toEqual(["lantern moth"]);
  });
});

describe("fitting media to DETAILS_MAX_LENGTH", () => {
  test("prepares generated media near the cap once: a second pass deep-equals and JSON-equals the first", () => {
    const next = random(23);
    const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)] as T;
    const text = (length: number, escaped = 0.5) => Array.from({ length: Math.max(1, Math.round(length / 11)) }, () => (next() < escaped ? pick(['""""""""""', "\\\\\\\\\\\\\\\\\\\\"]) : "plain word")).join(" ");
    let fitted = 0;
    let whole = 0;
    for (let i = 0; i < 400; i++) {
      const kind = pick(["album", "album", "movie", "book"] as const);
      const size = 150 + next() * 100;
      const escaped = next();
      const names = (count: number) => Array.from({ length: count }, (_, n) => `${text(size, escaped)}${n}`);
      const raw =
        kind === "album"
          ? { type: "music", kind: "album", tracks: names(100), ...(next() < 0.5 && { trackCount: 100 + Math.floor(next() * 50) }), ...(next() < 0.5 && { genres: names(10) }), ...(next() < 0.5 && { artists: ["Lantern Moth"] }) }
          : kind === "movie"
            ? { type: "movie", kind: pick(["movie", "series", "episode"]), cast: names(20), directors: names(10), genres: names(10), description: text(3_000 + next() * 2_000), ...(next() < 0.5 && { rating: { value: 4, best: 5 }, ratingReadAt: Date.UTC(2026, 10, 1) }) }
            : { type: "book", authors: names(10), genres: names(10), description: text(3_000 + next() * 2_000), ...(next() < 0.5 && { isbn: "9795555550124" }), ...(next() < 0.5 && { rating: { value: 4, best: 5 }, ratingReadAt: Date.UTC(2026, 10, 1) }) };
      const once = prepareDetails(raw, "https://media.example/w/1");
      if (once === undefined) continue;
      const kept = once as MediaDetails & { tracks?: string[] };
      if (kind === "album" && (kept.tracks?.length ?? 0) < 100) fitted++;
      else whole++;
      const twice = prepareDetails(once, "https://media.example/w/1");
      expect(twice, `case ${i}`).toEqual(once);
      expect(JSON.stringify(twice), `case ${i}`).toBe(JSON.stringify(once));
      expect(JSON.stringify(prepareDetails(once)), `case ${i} without the page`).toBe(JSON.stringify(once));
      expect(JSON.stringify(once).length).toBeLessThanOrEqual(DETAILS_MAX_LENGTH);
    }
    expect(fitted).toBeGreaterThan(20);
    expect(whole).toBeGreaterThan(20);
  });
});

const GOODREADS = "https://www.goodreads.com/book/show/91234567-the-salt-lantern";
const goodreads = at(GOODREADS, "The Salt Lantern (Tidewater, #1) by Mara Quillon | Goodreads", ["The Salt Lantern"], { ogType: "books.book", ogUrl: GOODREADS });
const saltLantern = (fields: Record<string, unknown> = {}) => ({
  "@type": "Book",
  name: "The Salt Lantern (Tidewater, #1)",
  bookFormat: "Hardcover",
  numberOfPages: 412,
  isbn: "9781555550127",
  author: [{ "@type": "Person", name: "Mara Quillon", url: "https://www.goodreads.com/author/show/1" }],
  aggregateRating: { "@type": "AggregateRating", ratingValue: 4.12, ratingCount: 18234 },
  ...fields,
});

describe("a book from structured data", () => {
  test("reads a book the page's og:type declares, with its authors, format, pages, ISBN, and rating", () => {
    expect(media(graph(saltLantern()), goodreads)).toEqual({ type: "book", authors: ["Mara Quillon"], isbn: "9781555550127", pages: 412, format: "Hardcover", rating: { value: 4.12, best: 5, count: 18234 } });
  });

  test("reads a WebPage's main entity with a plain-text author and publisher and a schema.org format", () => {
    const address = "https://publisher.example/books/735512/orchard-weather/";
    const page = at(address, "Orchard Weather (Anniversary Edition) by Tobin Varga: 9781555550240 | Publisher: Books", ["Orchard Weather (Anniversary Edition)"]);
    const roots = [{ "@type": "WebPage", mainEntity: { "@type": "Book", name: "Orchard Weather (Anniversary Edition)", author: "Tobin Varga", publisher: "Harrow House", isbn: 9781555550240, bookFormat: "https://schema.org/Paperback", datePublished: "2026-04-21", isPartOf: { "@type": "BookSeries", name: "Orchard" }, position: "2", genre: "Literary Fiction, Family" } }];
    expect(media(roots, page)).toEqual({ type: "book", authors: ["Tobin Varga"], publisher: "Harrow House", date: "2026-04-21", isbn: "9781555550240", format: "Paperback", series: "Orchard", position: "2", genres: ["Literary Fiction", "Family"] });
  });

  test("counts only a book the page declares: by mainEntity, mainEntityOfPage, or og:type with og:url covering the page, never by its own address", () => {
    const undeclared = at(GOODREADS, goodreads.title ?? "", ["The Salt Lantern"]);
    expect(media(graph(saltLantern({ url: GOODREADS, "@id": GOODREADS })), undeclared)).toBeUndefined();
    expect(media(graph(saltLantern({ mainEntityOfPage: GOODREADS })), undeclared)?.type).toBe("book");
    expect(media(graph(saltLantern({ mainEntityOfPage: "https://www.goodreads.com/book/show/1-other" })), undeclared)).toBeUndefined();
    expect(media(graph(saltLantern({ mainEntityOfPage: GOODREADS.replace("https:", "http:") })), at(GOODREADS.replace(".com/", ".com:8443/"), goodreads.title ?? "", ["The Salt Lantern"]))?.type).toBe("book");
    expect(media(graph(saltLantern()), { ...goodreads, ogUrl: "https://www.goodreads.com/book/show/1-other" })).toBeUndefined();
    expect(media(graph(saltLantern()), { ...goodreads, ogType: "video.movie" })).toBeUndefined();
  });

  test("ties the name to the title or a heading, with a series in parentheses or a byline aside, and never to another work's title", () => {
    expect(mediaTies("The Salt Lantern (Tidewater, #1)", goodreads)).toBe(true);
    expect(mediaTies("The Salt Lantern", at(GOODREADS, "The Salt Lantern (Tidewater, #1) by Mara Quillon | Goodreads"))).toBe(true);
    expect(mediaTies("Sapiens: A Short History", at(GOODREADS, "Sapiens | Harrow House"))).toBe(true);
    expect(mediaTies("The Salt", goodreads)).toBe(false);
    expect(mediaTies("Lantern", goodreads)).toBe(false);
    expect(mediaTies("The Drowned Bell (Tidewater, #2)", goodreads)).toBe(false);
    expect(mediaTies("", goodreads)).toBe(false);
    expect(media(graph({ "@type": "WebPage", mainEntity: saltLantern() }), at(GOODREADS, "The Drowned Bell (Tidewater, #2) by Mara Quillon | Goodreads", ["The Drowned Bell"]))).toBeUndefined();
  });

  test("a review of a book, a page that names it as its subject, and a book sold as a product give no book", () => {
    const review = at("https://ledger.example/r/1", "Review: The Salt Lantern - Ledger", ["The Salt Lantern"], { ogType: "book", ogUrl: "https://ledger.example/r/1" });
    expect(media(graph({ "@type": "Review", itemReviewed: { "@id": "#book" } }, saltLantern({ "@id": "#book" })), review)).toBeUndefined();
    expect(media(graph({ "@type": "NewsArticle", about: { "@id": "#book" } }, saltLantern({ "@id": "#book" })), review)).toBeUndefined();
    const product = graph(saltLantern({ "@type": ["Product", "Book"], offers: { "@type": "Offer", price: "26.04", priceCurrency: "USD" } }));
    expect(media(product, goodreads)).toBeUndefined();
    expect(schemaDetails(product, goodreads)).toMatchObject({ type: "product", price: { amount: 26.04 } });
    expect(media(graph({ "@type": ["Book", "Person"], name: "The Salt Lantern" }), goodreads)).toBeUndefined();
  });

  test("a listing of books, an author's page, and several main entities give nothing", () => {
    const books = Array.from({ length: 30 }, (_, i) => saltLantern({ name: `Book ${i}`, url: `https://www.goodreads.com/book/show/${i}` }));
    expect(media(graph(...books), at(GOODREADS, "Book 3 | Goodreads", ["Book 3"], { ogType: "books.book", ogUrl: GOODREADS }))).toBeUndefined();
    expect(media([{ "@type": "ItemList", itemListElement: books.map((item) => ({ "@type": "ListItem", item })) }], goodreads)).toBeUndefined();
    expect(media([{ "@type": "Person", name: "Mara Quillon", mainEntityOfPage: GOODREADS, workExample: books }], goodreads)).toBeUndefined();
    expect(media(graph({ "@type": "WebPage", mainEntity: [saltLantern(), saltLantern({ isbn: "9795555550124" })] }), goodreads)).toBeUndefined();
    expect(media(graph(saltLantern({ url: GOODREADS }), saltLantern({ name: "The Drowned Bell", url: "https://www.goodreads.com/book/show/2" })), goodreads)?.type).toBe("book");
  });

  test("a book gives way to a recipe, a product, a repository, a video, and a paper, and outranks an article, a post, a question, a discussion, and nothing", () => {
    const book = prepareDetails({ type: "book", authors: ["Mara Quillon"] }) as MediaDetails;
    const film = prepareDetails({ type: "movie", kind: "movie" }) as MediaDetails;
    const other = (type: string) => ({ type }) as BookmarkDetails;
    for (const type of ["recipe", "product", "repository"]) {
      expect(mediaOutranks(book, other(type)), type).toBe(false);
      expect(mediaOutranks(film, other(type)), type).toBe(false);
    }
    for (const type of ["video", "paper"]) {
      expect(mediaOutranks(book, other(type)), type).toBe(false);
      expect(mediaOutranks(film, other(type)), type).toBe(true);
    }
    for (const type of ["article", "post", "question", "discussion"]) expect(mediaOutranks(book, other(type)), type).toBe(true);
    expect(mediaOutranks(book, undefined)).toBe(true);
    for (const type of ["recipe", "product", "repository", "video", "paper", "question", "discussion", "article", "post"]) expect(mediaOutranks(film, other(type), { og: true }), type).toBe(false);
    expect(mediaOutranks(film, other("article"), { og: true, open: true })).toBe(true);
    expect(mediaOutranks(film, undefined, { og: true })).toBe(true);
    expect(mediaOutranks(film, other("video"), { videoMain: true })).toBe(false);
    const article = { "@type": "Article", headline: "The Salt Lantern", author: { "@type": "Person", name: "Ines Okafor" } };
    expect(schemaDetails(graph(article, saltLantern()), goodreads)?.type).toBe("article");
    expect(schemaDetails(graph(article, saltLantern({ mainEntityOfPage: GOODREADS })), goodreads)?.type).toBe("book");
    expect(schemaDetails(graph({ "@type": "Review", name: "The Salt Lantern", author: { "@type": "Person", name: "Ines Okafor" }, mainEntity: saltLantern() }), { ...goodreads, ogType: "article" })?.type).not.toBe("book");
  });

  test("reads hostile data within its limits: 10,000 authors, a 10 MB description, markup, bidi, and bad ISBNs", () => {
    const authors = Array.from({ length: 10_000 }, (_, i) => ({ "@type": "Person", name: `Author ${i}` }));
    const found = media(graph(saltLantern({ author: authors, description: `<b>Bold</b> \u202Etext\u200B ${"x ".repeat(5_000_000)}`, isbn: ["9781555550128", "nope", "1555550126"] })), goodreads) as MediaDetails & { type: "book" };
    expect(found.authors).toHaveLength(10);
    expect(found.isbn).toBe("9781555550127");
    expect(found.description?.startsWith("Bold text x")).toBe(true);
    expect(found.description?.length).toBeLessThanOrEqual(5_000);
  });
});

const LETTERBOXD = "https://letterboxd.com/film/tidewater-lights/";
const letterboxd = at(LETTERBOXD, "‎Tidewater Lights (2024) directed by Anouk Delacroix-Fenn • Reviews, film + cast • Letterboxd", ["Letterboxd — Your life in film", "Tidewater Lights"], { ogType: "video.movie", ogUrl: LETTERBOXD });
const film = (fields: Record<string, unknown> = {}) => ({
  "@type": "Movie",
  name: "Tidewater Lights",
  url: LETTERBOXD,
  director: [{ "@type": "Person", name: "Anouk Delacroix-Fenn" }],
  actor: Array.from({ length: 30 }, (_, i) => ({ "@type": "Person", name: `Actor ${i}` })),
  dateCreated: "2024-09-12",
  duration: "PT1H58M",
  genre: ["Drama", "Romance"],
  description: "A ferry captain loses his boat.",
  aggregateRating: { "@type": "AggregateRating", ratingValue: 4.1, bestRating: 5, ratingCount: 38211 },
  ...fields,
});

describe("a movie from structured data", () => {
  test("reads a film with its director, its first 20 actors, date, runtime in minutes, genres, description, and rating on the page's scale", () => {
    expect(media(graph(film()), letterboxd)).toEqual({
      type: "movie",
      kind: "movie",
      directors: ["Anouk Delacroix-Fenn"],
      cast: Array.from({ length: 20 }, (_, i) => `Actor ${i}`),
      date: "2024-09-12",
      runtime: 118,
      genres: ["Drama", "Romance"],
      description: "A ferry captain loses his boat.",
      rating: { value: 4.1, best: 5, count: 38211 },
    });
    const rt = media(graph(film({ aggregateRating: { ratingValue: "91", bestRating: "100", ratingCount: 212 }, contentRating: "PG-13", duration: undefined })), letterboxd);
    expect(rt).toMatchObject({ rating: { value: 91, best: 100, count: 212 }, contentRating: "PG-13" });
    expect(media(graph(film({ contentRating: { "@type": "Rating", ratingValue: "R" } })), letterboxd)).toMatchObject({ contentRating: "R" });
  });

  test("reads an episode's series, season, and number, and a series as a series", () => {
    const address = "https://www.themoviedb.org/tv/240117-harbor-watch/season/2/episode/5";
    const page = at(address, "Harbor Watch: S2E5 - The Long Crossing (2025) — The Movie Database (TMDB)", [], { ogType: "video.episode", ogUrl: address });
    const episode = { "@type": "TVEpisode", name: "The Long Crossing", episodeNumber: 5, datePublished: "2025-10-19", duration: "PT52M", partOfSeason: { "@type": "TVSeason", seasonNumber: "2" }, partOfSeries: { "@type": "TVSeries", name: "Harbor Watch" }, aggregateRating: { ratingValue: 8.4, bestRating: 10, ratingCount: 96 } };
    const series = { "@type": "TVSeries", name: "Harbor Watch", url: "https://www.themoviedb.org/tv/240117-harbor-watch" };
    expect(media([series, episode], page)).toEqual({ type: "movie", kind: "episode", series: "Harbor Watch", season: 2, episode: 5, date: "2025-10-19", runtime: 52, rating: { value: 8.4, best: 10, count: 96 } });
    const show = at("https://www.themoviedb.org/tv/240117-harbor-watch", "Harbor Watch (TV Series 2024-2026) — The Movie Database (TMDB)", [], { ogType: "video.tv_show", ogUrl: "https://www.themoviedb.org/tv/240117-harbor-watch" });
    expect(media([{ ...series, startDate: "2024-01-14T00:00:00Z", dateCreated: "2024-02-08T15:19:13Z" }], show)).toEqual({ type: "movie", kind: "series", date: "2024-01-14" });
  });

  test("a season page, a series without a declaration, and a review of a film give nothing", () => {
    const season = "https://www.themoviedb.org/tv/240117-harbor-watch/season/2";
    const page = at(season, "Harbor Watch: Season 2 (2025) — The Movie Database (TMDB)", ["Season 2 (2025)"], { ogType: "video.tv_show", ogUrl: season });
    expect(media([{ "@type": "TVSeason", name: "Season 2", episode: [{ "@type": "TVEpisode", name: "The Long Crossing" }] }, { "@type": "TVSeries", name: "Harbor Watch" }], page)).toBeUndefined();
    expect(media([{ "@type": "TVSeries", name: "Harbor Watch", url: "https://www.netflix.com/title/81990012" }], at("https://www.netflix.com/title/81990012", "Watch Harbor Watch | Netflix", ["Harbor Watch"]))).toBeUndefined();
    expect(media(graph({ "@type": "Review", itemReviewed: { "@id": "#film" } }, film({ "@id": "#film" })), letterboxd)).toBeUndefined();
  });

  test("a film the data declares outranks its trailer's video, a paper, and an article, and gives way to a product and to a video the data names as the page's main entity", () => {
    const trailer = { "@type": "VideoObject", name: "Tidewater Lights trailer", url: LETTERBOXD, duration: "PT2M" };
    expect(schemaDetails(graph(film(), trailer), letterboxd)?.type).toBe("video");
    expect(schemaDetails(graph(film({ mainEntityOfPage: LETTERBOXD }), trailer), letterboxd)?.type).toBe("movie");
    expect(schemaDetails(graph({ "@type": "WebPage", mainEntity: { "@id": "#film" }, video: trailer }, film({ "@id": "#film" })), letterboxd)?.type).toBe("movie");
    expect(schemaDetails(graph({ "@type": "WebPage", mainEntity: trailer }, film({ mainEntityOfPage: LETTERBOXD })), letterboxd)?.type).toBe("video");
    expect(schemaDetails(graph(film(), { "@type": "Product", name: "Tidewater Lights (Blu-ray)", url: LETTERBOXD, offers: { "@type": "Offer", price: "19.99", priceCurrency: "USD" } }), letterboxd)?.type).toBe("product");
    expect(schemaDetails([trailer], { ...letterboxd, ogType: "video.other" })?.type).toBe("video");
  });

  test("reads 10,000 actors and garbage durations and dates within its limits", () => {
    const actor = Array.from({ length: 10_000 }, (_, i) => ({ "@type": "Person", name: `Actor ${i}` }));
    const found = media(graph(film({ actor, duration: "forever", dateCreated: "1994-13-45", genre: "https://example.com/drama" })), letterboxd) as MediaDetails & { type: "movie" };
    expect(found.cast).toHaveLength(20);
    expect(found.runtime).toBeUndefined();
    expect(found.date).toBeUndefined();
    expect(found.genres).toBeUndefined();
  });
});

const EPISODE = "https://nightshift.example/episodes/42-the-lighthouse-keepers";
const episodePage = at(EPISODE, "The Lighthouse Keepers - Night Shift", ["The Lighthouse Keepers"]);
const podcastEpisode = (fields: Record<string, unknown> = {}) => ({
  "@type": "PodcastEpisode",
  name: "The Lighthouse Keepers",
  url: EPISODE,
  mainEntityOfPage: EPISODE,
  datePublished: "2026-11-30",
  episodeNumber: 42,
  partOfSeason: { "@type": "PodcastSeason", seasonNumber: 3 },
  partOfSeries: { "@type": "PodcastSeries", name: "Night Shift", url: "https://nightshift.example/" },
  associatedMedia: { "@type": "MediaObject", contentUrl: "https://cdn.example/42.mp3", duration: "PT52M10S" },
  author: [{ "@type": "Person", name: "Ada Loom" }],
  description: "We spend a night with the last two keepers on the coast.\n\nNotes: tide tables, fog signals.",
  ...fields,
});

describe("a podcast from structured data", () => {
  test("reads an episode's show, season, number, date, length from its audio, hosts, and show notes", () => {
    expect(media(graph(podcastEpisode()), episodePage)).toEqual({
      type: "podcast",
      kind: "episode",
      show: "Night Shift",
      season: 3,
      episode: 42,
      date: "2026-11-30",
      duration: 3_130,
      hosts: ["Ada Loom"],
      description: "We spend a night with the last two keepers on the coast.\n\nNotes: tide tables, fog signals.",
    });
  });

  test("reads a show's own page as the show, its episodes left out", () => {
    const show = "https://nightshift.example/";
    const roots = [{ "@type": "PodcastSeries", name: "Night Shift", mainEntityOfPage: show, author: { "@type": "Person", name: "Ada Loom" }, description: "Stories from people who work while you sleep.", episode: [podcastEpisode({ mainEntityOfPage: undefined })] }];
    expect(media(roots, at(show, "Night Shift - A podcast", ["Night Shift"]))).toEqual({ type: "podcast", kind: "show", hosts: ["Ada Loom"], description: "Stories from people who work while you sleep." });
  });

  test("reads an episode the page's own WebPage names by id in its mainEntityOfPage, as WordPress podcast plugins write it", () => {
    const episode = podcastEpisode({ "@id": `${EPISODE}#/schema/podcast`, mainEntityOfPage: undefined });
    const webPage = (claim: string, url = EPISODE) => ({ "@type": "WebPage", "@id": url, url, mainEntityOfPage: claim });
    expect(media(graph(webPage(`${EPISODE}#/schema/podcast`), { ...episode, description: "Two nights with the keepers&rsquo; logbook. [&hellip;]" }), episodePage)).toMatchObject({ type: "podcast", description: "Two nights with the keepers’ logbook. […]" });
    expect(media(graph(webPage(`${EPISODE}#/schema/podcast`), episode), { ...episodePage, address: EPISODE.replace(".example/", ".example:8443/") })?.type).toBe("podcast");
    expect(media(graph(webPage(`${EPISODE}#/schema/podcast`, "https://nightshift.example/episodes/41"), episode), episodePage)).toBeUndefined();
    expect(media(graph(webPage(`https://nightshift.example/episodes/41#/schema/podcast`), podcastEpisode({ "@id": "https://nightshift.example/episodes/41#/schema/podcast", mainEntityOfPage: undefined })), episodePage)).toBeUndefined();
    expect(media(graph({ "@type": "Article", "@id": EPISODE, url: EPISODE, mainEntityOfPage: `${EPISODE}#/schema/podcast` }, episode), episodePage)).toBeUndefined();
    expect(schemaReads(graph(webPage(`${EPISODE}#post`), { "@type": "BlogPosting", "@id": `${EPISODE}#post`, headline: "The Lighthouse Keepers" }), episodePage)?.read?.main).toBe(false);
  });

  test("an undeclared episode, a list of episodes, and an episode another page names give nothing", () => {
    expect(media(graph(podcastEpisode({ mainEntityOfPage: undefined })), episodePage)).toBeUndefined();
    const episodes = Array.from({ length: 5 }, (_, i) => podcastEpisode({ name: `Episode ${i}`, url: `https://nightshift.example/episodes/${i}`, mainEntityOfPage: `https://nightshift.example/episodes/${i}` }));
    expect(media(graph(...episodes), at("https://nightshift.example/episodes", "Episodes - Night Shift", ["Episodes"]))).toBeUndefined();
    expect(media(graph(podcastEpisode({ mainEntityOfPage: "https://nightshift.example/episodes/41" })), episodePage)).toBeUndefined();
  });

  test("an episode outranks the video or audio object it carries", () => {
    expect(schemaDetails(graph(podcastEpisode(), { "@type": "VideoObject", name: "The Lighthouse Keepers", url: EPISODE }), episodePage)?.type).toBe("podcast");
  });
});

const ALBUM = "https://lanternmoth.bandcamp.com/album/harbor-lights";
const albumPage = at(ALBUM, "Harbor Lights | Lantern Moth");
const album = (fields: Record<string, unknown> = {}) => ({
  "@type": "MusicAlbum",
  "@id": ALBUM,
  mainEntityOfPage: ALBUM,
  name: "Harbor Lights",
  datePublished: "14 Feb 2025 00:00:00 GMT",
  byArtist: { "@type": "MusicGroup", name: "Lantern Moth", "@id": "https://lanternmoth.bandcamp.com" },
  numTracks: 3,
  track: { "@type": "ItemList", numberOfItems: 3, itemListElement: ["Low Tide Static", "Gull Choir", "Bellbuoy"].map((name, i) => ({ "@type": "ListItem", position: i + 1, item: { "@type": "MusicRecording", name, duration: "P00H03M12S" } })) },
  albumRelease: [{ "@type": ["MusicRelease", "Product"], "@id": ALBUM, name: "Harbor Lights", offers: { "@type": "Offer", price: 9 } }],
  ...fields,
});

describe("music from structured data", () => {
  test("reads an album's artist, date, track count, and track names from an item list, its formats for sale left out", () => {
    expect(media(graph(album()), albumPage)).toEqual({ type: "music", kind: "album", artists: ["Lantern Moth"], date: "2025-02-14", trackCount: 3, tracks: ["Low Tide Static", "Gull Choir", "Bellbuoy"] });
    expect(media(graph(album({ numTracks: undefined, track: [{ "@type": "MusicRecording", name: "A" }, { "@type": "MusicRecording", name: "B" }], recordLabel: { "@type": "Organization", name: "Tidepool Records" }, genre: ["Ambient"] })), albumPage)).toEqual({ type: "music", kind: "album", artists: ["Lantern Moth"], date: "2025-02-14", trackCount: 2, tracks: ["A", "B"], label: "Tidepool Records", genres: ["Ambient"] });
  });

  test("reads a track's artist, album, date, and length", () => {
    const track = "https://lanternmoth.bandcamp.com/track/bellbuoy";
    const roots = [{ "@type": "MusicRecording", "@id": track, mainEntityOfPage: track, name: "Bellbuoy", duration: "P00H04M05S", datePublished: "14 Feb 2025 00:00:00 GMT", inAlbum: { "@type": "MusicAlbum", name: "Harbor Lights" }, byArtist: { "@type": "MusicGroup", name: "Lantern Moth" } }];
    expect(media(roots, at(track, "Bellbuoy | Lantern Moth"))).toEqual({ type: "music", kind: "track", artists: ["Lantern Moth"], album: "Harbor Lights", date: "2025-02-14", duration: 245 });
  });

  test("a release sold as a product stays a product, and a chart, a playlist, and an undeclared release give nothing", () => {
    const product = [{ "@type": ["MusicRelease", "Product"], "@id": ALBUM, name: "Harbor Lights", offers: { "@type": "AggregateOffer", lowPrice: "24.99", highPrice: "39.00", priceCurrency: "USD" } }];
    const declared = { ...albumPage, ogType: "music.album", ogUrl: ALBUM };
    expect(media(product, declared)).toBeUndefined();
    expect(schemaDetails(product, declared)?.type).toBe("product");
    const chart = at("https://charts.example/ambient", "Top Ambient Tracks - Charts", ["Top Ambient Tracks"], { ogType: "music.playlist", ogUrl: "https://charts.example/ambient" });
    expect(media([{ "@type": "MusicPlaylist", name: "Top Ambient Tracks", track: [{ "@type": "MusicRecording", name: "Bellbuoy" }] }, { "@type": "MusicRecording", name: "Top Ambient Tracks", url: "https://charts.example/ambient" }], chart)).toBeUndefined();
    expect(media([{ "@type": "MusicRelease", "@id": ALBUM, name: "Harbor Lights" }], albumPage)).toBeUndefined();
  });

  test("reads 10,000 tracks within its limits, without a count it can't know", () => {
    const track = Array.from({ length: 10_000 }, (_, i) => ({ "@type": "MusicRecording", name: `Track ${i}` }));
    const found = media(graph(album({ numTracks: undefined, track })), albumPage) as MediaDetails & { type: "music" };
    expect(found.tracks).toHaveLength(100);
    expect(found.trackCount).toBeUndefined();
  });
});

describe("a work's page text", () => {
  const book = prepareDetails({ type: "book", description: "A lighthouse keeper’s daughter finds a lantern that burns on seawater." }) as BookmarkDetails;

  test("is the description alone only when the reader found none, and the reader's text when the details hold none", () => {
    expect(detailsPageText(book, "", false)).toBe("A lighthouse keeper’s daughter finds a lantern that burns on seawater.");
    expect(detailsPageText(prepareDetails({ type: "book" }), "Reader text.", false)).toBe("Reader text.");
    expect(detailsPageText(prepareDetails({ type: "music", kind: "album", artists: ["Lantern Moth"] }), "Reader text.", false)).toBe("Reader text.");
  });

  test("puts the description before the reader's text only when the reader's text lacks it, and keeps the reader's text whole", () => {
    const reader = preparePageText("Reviews\n\nOne reader loved the lighthouse.");
    expect(detailsPageText(book, reader, true)).toBe(`A lighthouse keeper’s daughter finds a lantern that burns on seawater.\n${reader}`);
    const holding = preparePageText("About the book\n\nA lighthouse keeper’s   daughter finds a lantern that burns on seawater.\n\nReviews");
    expect(detailsPageText(book, holding, true)).toBe(holding);
    const full = "word ".repeat(MAX_TEXT_LENGTH / 5).trim();
    expect(detailsPageText(book, full, false)).toBe(full);
  });

  test("leaves out an excerpt the reader's text opens with, whatever ellipsis closes it", () => {
    const opening = "Most lighthouses on this coast run themselves now. Two still have keepers, and for two nights they let us stay and listen to the fog signal from inside.";
    const reader = preparePageText(`${opening}\n\nThe keepers trade shifts at midnight.`);
    for (const end of [" […]", "[…]", " [...]", "…", "...", " …"]) {
      const excerpt = prepareDetails({ type: "podcast", kind: "episode", description: `${opening.slice(0, 120)}${end}` }) as BookmarkDetails;
      expect(detailsPageText(excerpt, reader, true), end).toBe(reader);
    }
    const shouted = prepareDetails({ type: "book", description: "MOST LIGHTHOUSES ON THIS COAST   RUN THEMSELVES NOW. Two still have keepers…" }) as BookmarkDetails;
    expect(detailsPageText(shouted, reader, true)).toBe(reader);
  });

  test("leaves the description out of a reader's text of more than 100 words, which is the page", () => {
    const long = preparePageText(`Discover reviews, ratings, and trailers.\n\n${"The film follows a ferry captain through one hard winter. ".repeat(11)}`);
    expect(detailsPageText(book, long, true)).toBe(long);
    const short = preparePageText("The film follows a ferry captain through one hard winter. ".repeat(10));
    expect(detailsPageText(book, short, true)).toBe(`A lighthouse keeper’s daughter finds a lantern that burns on seawater.\n${short}`);
  });
});
