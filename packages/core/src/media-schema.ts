import { parseSeconds, plainLines, prepareDetails, type BookmarkDetails } from "./details.ts";
import { isEntity, type EntityDetails } from "./entity.ts";
import { MEDIA_LIMITS, parseIsbn, parseMediaDate, parseMediaSeconds, type MediaDetails } from "./media.ts";
import { paperTitleKey } from "./paper.ts";
import { covers, coversPage, first, firstInteger, isNode, nameOf, own, scaleRating, textOf, typeName, typesOf, values, withoutFragment, type DataPage, type Node, type PageMeta, type Resolve } from "./schema-details.ts";

// Reads a book, a movie, a TV series or episode, a podcast, or music from a
// page's schema.org data, when it is the one work the page is about.

type MediaType = MediaDetails["type"];

const MEDIA_NODES: Readonly<Record<string, readonly [MediaType, string]>> = {
  Book: ["book", "book"],
  Audiobook: ["book", "book"],
  Movie: ["movie", "movie"],
  TVSeries: ["movie", "series"],
  TVEpisode: ["movie", "episode"],
  PodcastSeries: ["podcast", "show"],
  PodcastEpisode: ["podcast", "episode"],
  MusicAlbum: ["music", "album"],
  MusicRelease: ["music", "album"],
  MusicRecording: ["music", "track"],
};

const NOT_MEDIA = new Set(["Product", "IndividualProduct", "ProductModel", "ProductGroup", "SomeProducts", "Person", "Patient", "Order", "OrderItem", "Invoice", "ParcelDelivery"]);

/** Properties that name what a node is about, not what it is: a review's book is no page's book. */
const ABOUT_KEYS = ["itemReviewed", "about", "mentions"];

const OG_KINDS: Readonly<Record<string, string>> = {
  book: "book",
  "books.book": "book",
  "video.movie": "movie",
  "video.tv_show": "series",
  "video.episode": "episode",
  "music.album": "album",
  "music.song": "track",
};

const MEDIA_READ = 50;

const PEOPLE = new Set(["Person", "Organization", "Corporation", "MusicGroup", "PerformingGroup", "TheaterGroup", "DanceGroup"]);
const COMPANIES = new Set(["Organization", "Corporation", "MusicLabel", "Person"]);
const BOOK_SERIES = new Set(["BookSeries", "CreativeWorkSeries", "Periodical"]);
const TV_SERIES = new Set(["TVSeries", "CreativeWorkSeries"]);
const PODCAST_SERIES = new Set(["PodcastSeries", "CreativeWorkSeries"]);
const SEASONS = new Set(["TVSeason", "PodcastSeason", "CreativeWorkSeason"]);
const ALBUMS = new Set(["MusicAlbum", "MusicRelease"]);

const FORMATS: Readonly<Record<string, string>> = {
  hardcover: "Hardcover",
  paperback: "Paperback",
  ebook: "Ebook",
  audiobookformat: "Audiobook",
  graphicnovel: "Graphic novel",
};

export function mediaKind(node: Node): { type: MediaType; kind: string } | undefined {
  const types = typesOf(node);
  if (types.some((name) => NOT_MEDIA.has(name))) return undefined;
  for (const name of types) {
    const found = Object.hasOwn(MEDIA_NODES, name) ? MEDIA_NODES[name] : undefined;
    if (found !== undefined) return { type: found[0], kind: found[1] };
  }
  return undefined;
}

/** Collects works, and what nodes name as their subject. A review's `mainEntity` counts as its subject, so a review's page stays the review. */
export function noteMedia(node: Node, works: Node[], about: Set<unknown>): void {
  if (mediaKind(node) !== undefined) works.push(node);
  const review = typesOf(node).some((name) => name.endsWith("Review"));
  for (const key of review ? [...ABOUT_KEYS, "mainEntity"] : ABOUT_KEYS) {
    for (const item of values(node, key)) {
      about.add(item);
      if (isNode(item)) about.add(own(item, "@id"));
    }
  }
}

function people(node: Node, keys: readonly string[], resolve: Resolve, max: number, types: ReadonlySet<string> = PEOPLE): string[] | undefined {
  const found: string[] = [];
  for (const key of keys) {
    for (const value of values(node, key)) {
      const name = nameOf(value, resolve, types);
      if (name !== undefined && !found.includes(name)) found.push(name);
      if (found.length >= max) return found;
    }
  }
  return found.length > 0 ? found : undefined;
}

function partName(node: Node, key: string, resolve: Resolve, types: ReadonlySet<string>): string | undefined {
  for (const value of values(node, key)) {
    const name = nameOf(value, resolve, types);
    if (name !== undefined) return name;
  }
  return undefined;
}

function seasonNumber(node: Node, resolve: Resolve): number | undefined {
  const season = resolve(own(node, "partOfSeason"));
  if (!isNode(season)) return undefined;
  const types = typesOf(season);
  return types.length === 0 || types.some((name) => SEASONS.has(name)) ? firstInteger(season, "seasonNumber") : undefined;
}

function genres(node: Node): string[] | undefined {
  const found = values(node, "genre")
    .flatMap((value) => (typeof value === "string" ? value.split(",") : [textOf(value, 100) ?? ""]))
    .map((text) => text.trim())
    .filter((text) => text !== "" && !/^[a-z][a-z\d+.-]*:/i.test(text));
  return found.length > 0 ? found : undefined;
}

function workDate(node: Node, resolve: Resolve): string | undefined {
  const event = resolve(own(node, "releasedEvent"));
  const candidates = [first(node, "datePublished", 60), isNode(event) ? first(event, "startDate", 60) : undefined, first(node, "startDate", 60), first(node, "dateCreated", 60), first(node, "copyrightYear", 60)];
  for (const candidate of candidates) {
    const date = parseMediaDate(candidate);
    if (date !== undefined) return date;
  }
  return undefined;
}

function description(node: Node): string | undefined {
  return plainLines(
    values(node, "description").find((value) => typeof value === "string"),
    MEDIA_LIMITS.description,
  );
}

function seconds(node: Node, resolve: Resolve): number | undefined {
  const length = parseMediaSeconds(first(node, "duration", 40));
  if (length !== undefined) return length;
  for (const key of ["associatedMedia", "audio"]) {
    const media = resolve(values(node, key)[0]);
    if (isNode(media)) {
      const found = parseMediaSeconds(first(media, "duration", 40));
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

function bookFormat(value: string | undefined): string | undefined {
  const name = typeName(value);
  if (name === undefined || name === "") return undefined;
  const known = FORMATS[name.toLowerCase()];
  if (known !== undefined) return known;
  return /:/.test(name) ? undefined : name;
}

function book(node: Node, resolve: Resolve): Record<string, unknown> {
  const isbn = values(node, "isbn")
    .map((value) => parseIsbn(isNode(value) ? own(value, "@value") : value))
    .find((value) => value !== undefined);
  const series = partName(node, "isPartOf", resolve, BOOK_SERIES) ?? partName(node, "partOfSeries", resolve, BOOK_SERIES);
  return {
    type: "book",
    authors: people(node, ["author", "creator"], resolve, MEDIA_LIMITS.people),
    publisher: partName(node, "publisher", resolve, COMPANIES),
    date: workDate(node, resolve),
    isbn,
    pages: firstInteger(node, "numberOfPages"),
    edition: first(node, "bookEdition", MEDIA_LIMITS.genre),
    format: bookFormat(first(node, "bookFormat", 200)),
    series,
    position: series === undefined ? undefined : first(node, "position", MEDIA_LIMITS.part),
    genres: genres(node),
    description: description(node),
    rating: scaleRating(node, resolve),
  };
}

function contentRating(node: Node, resolve: Resolve): string | undefined {
  const value = resolve(values(node, "contentRating")[0]);
  if (isNode(value)) return first(value, "ratingValue", MEDIA_LIMITS.contentRating) ?? first(value, "name", MEDIA_LIMITS.contentRating);
  return textOf(value, MEDIA_LIMITS.contentRating);
}

function movie(node: Node, kind: string, resolve: Resolve): Record<string, unknown> {
  const runtime = parseMediaSeconds(first(node, "duration", 40));
  const episode = kind === "episode";
  return {
    type: "movie",
    kind,
    series: episode ? partName(node, "partOfSeries", resolve, TV_SERIES) : undefined,
    season: episode ? seasonNumber(node, resolve) : undefined,
    episode: episode ? firstInteger(node, "episodeNumber") : undefined,
    directors: people(node, ["director", "directors"], resolve, MEDIA_LIMITS.people),
    cast: people(node, ["actor", "actors"], resolve, MEDIA_LIMITS.cast),
    date: workDate(node, resolve),
    runtime: runtime === undefined ? undefined : Math.max(1, Math.round(runtime / 60)),
    genres: genres(node),
    contentRating: contentRating(node, resolve),
    description: description(node),
    rating: scaleRating(node, resolve),
  };
}

function podcast(node: Node, kind: string, resolve: Resolve): Record<string, unknown> {
  const episode = kind === "episode";
  return {
    type: "podcast",
    kind,
    show: episode ? partName(node, "partOfSeries", resolve, PODCAST_SERIES) : undefined,
    season: episode ? seasonNumber(node, resolve) : undefined,
    episode: episode ? firstInteger(node, "episodeNumber") : undefined,
    date: parseMediaDate(first(node, "datePublished", 60)),
    duration: episode ? seconds(node, resolve) : undefined,
    hosts: people(node, ["author", "creator", "actor"], resolve, MEDIA_LIMITS.people),
    description: description(node),
  };
}

function trackNames(node: Node, resolve: Resolve): { names: string[]; listed?: number } {
  const names: string[] = [];
  let entries = 0;
  let declared: number | undefined;
  const add = (value: unknown) => {
    entries++;
    if (names.length >= MEDIA_LIMITS.tracks) return;
    const name = typeof value === "string" ? textOf(value, MEDIA_LIMITS.track) : isNode(value) ? first(value, "name", MEDIA_LIMITS.track) : undefined;
    if (name !== undefined) names.push(name);
  };
  for (const key of ["track", "tracks"]) {
    for (const value of values(node, key)) {
      const target = resolve(value);
      if (isNode(target) && typesOf(target).includes("ItemList")) {
        declared ??= firstInteger(target, "numberOfItems");
        for (const element of values(target, "itemListElement")) {
          const item = resolve(element);
          add(isNode(item) && typesOf(item).includes("ListItem") ? resolve(own(item, "item")) : item);
        }
      } else add(target);
    }
  }
  // `values` reads at most 200 items of a list, so a longer one gives no count of its own.
  const whole = entries < 200 && entries === names.length;
  return { names, ...(declared !== undefined ? { listed: declared } : whole && names.length > 0 && { listed: names.length }) };
}

function music(node: Node, kind: string, resolve: Resolve): Record<string, unknown> {
  const release = resolve(own(node, "releaseOf"));
  const artists = people(node, ["byArtist"], resolve, MEDIA_LIMITS.people) ?? (isNode(release) ? people(release, ["byArtist"], resolve, MEDIA_LIMITS.people) : undefined) ?? people(node, ["creditedTo"], resolve, MEDIA_LIMITS.people);
  if (kind === "track") {
    return {
      type: "music",
      kind,
      artists,
      album: partName(node, "inAlbum", resolve, ALBUMS),
      date: workDate(node, resolve),
      duration: seconds(node, resolve),
      genres: genres(node),
    };
  }
  const { names, listed } = trackNames(node, resolve);
  return {
    type: "music",
    kind,
    artists,
    date: workDate(node, resolve),
    trackCount: firstInteger(node, "numTracks") ?? listed,
    tracks: names,
    label: partName(node, "recordLabel", resolve, COMPANIES),
    genres: genres(node),
  };
}

export const TITLE_PARTS = /\s+(?:[-–—|·»•]|::)\s+/;
const TITLE_PARTS_READ = 12;
const TRAILING_GROUP = /\s*\([^()]*\)\s*$/;

function titleForms(text: string): string[] {
  const forms: string[] = [];
  for (const form of [text, text.replace(/\s+(?:directed\s+)?by\s+.*$/i, "")]) {
    let shortened = form;
    forms.push(shortened);
    for (let i = 0; i < 4 && TRAILING_GROUP.test(shortened); i++) {
      shortened = shortened.replace(TRAILING_GROUP, "");
      forms.push(shortened);
    }
  }
  return forms;
}

function mediaTitles(page: DataPage): Set<string> {
  const keys = new Set<string>();
  const add = (text: string) => {
    for (const form of titleForms(text)) keys.add(paperTitleKey(form));
  };
  for (const title of page.titles ?? []) add(title);
  const parts = (page.title ?? "").split(TITLE_PARTS).slice(0, TITLE_PARTS_READ);
  for (let start = 0; start < parts.length; start++) {
    for (let end = start + 1; end <= parts.length; end++) add(parts.slice(start, end).join(" - "));
  }
  keys.delete("");
  return keys;
}

/**
 * Whether a work's name is the page's, allowing for bylines and groups in
 * parentheses: "Dune (Dune, #1)" matches a heading "Dune", and "The Film"
 * matches "The Film (1994) directed by A. Person • Site". A single-page app
 * whose title moved on to another work matches nothing.
 */
export function mediaTies(name: string, page: DataPage): boolean {
  const titles = mediaTitles(page);
  let bare = name;
  for (let i = 0; i < 4 && TRAILING_GROUP.test(bare); i++) bare = bare.replace(TRAILING_GROUP, "");
  return [name, bare, name.split(/:\s/)[0] ?? ""].some((form) => {
    const key = paperTitleKey(form);
    return key !== "" && titles.has(key);
  });
}

function claimsWork(node: Node, address: string | undefined): boolean {
  const claim = own(node, "mainEntityOfPage");
  if (claim === true) return true;
  if (typeof claim !== "string" && !isNode(claim)) return false;
  if (isNode(claim) && own(claim, "@id") === undefined && own(claim, "url") === undefined) return true;
  return address === undefined || coversPage(claim, address);
}

function ogKind(page: { ogType?: string | undefined; ogUrl?: string | undefined }, address: string | undefined): string | undefined {
  const type = page.ogType;
  if (type === undefined || !Object.hasOwn(OG_KINDS, type) || page.ogUrl === undefined || address === undefined || !covers(page.ogUrl, address)) return undefined;
  return OG_KINDS[type];
}

const READERS: Readonly<Record<MediaType, (node: Node, kind: string, resolve: Resolve) => Record<string, unknown>>> = {
  book: (node, _kind, resolve) => book(node, resolve),
  movie,
  podcast,
  music,
};

/**
 * The work the data describes as the page's: one that another node's
 * `mainEntity`, its own `mainEntityOfPage`, or the page's `og:type` declares.
 * Of several, it takes the main entity, else the only one whose address covers
 * the page. Its name must also be the page's. A node's own address never
 * declares it.
 */
export function pageMedia(nodes: readonly Node[], isMain: (node: Node) => boolean, about: ReadonlySet<unknown>, resolve: Resolve, page: DataPage): PageWork | undefined {
  const address = page.address === undefined ? undefined : withoutFragment(page.address);
  const og = ogKind(page, address);
  const candidates = nodes.slice(0, MEDIA_READ).flatMap((node) => {
    const found = mediaKind(node);
    if (found === undefined || about.has(node) || about.has(own(node, "@id"))) return [];
    return isMain(node) || claimsWork(node, address) || found.kind === og ? [{ node, ...found }] : [];
  });
  let chosen = candidates;
  if (chosen.length > 1) chosen = candidates.filter(({ node }) => isMain(node));
  if (chosen.length === 0 && candidates.length > 1 && address !== undefined) chosen = candidates.filter(({ node }) => coversPage(node, address));
  const [pick] = chosen;
  if (chosen.length !== 1 || pick === undefined) return undefined;
  const name = first(pick.node, "name", 300) ?? first(pick.node, "headline", 300);
  if (name === undefined || !mediaTies(name, page)) return undefined;
  const details = prepareDetails(READERS[pick.type](pick.node, pick.kind, resolve), address);
  if (details === undefined || !isMedia(details)) return undefined;
  return { details, og: !isMain(pick.node) && !claimsWork(pick.node, address) };
}

export interface PageWork<T extends BookmarkDetails = MediaDetails> {
  details: T;
  og: boolean;
}

export function isMedia(details: BookmarkDetails): details is MediaDetails {
  return details.type === "book" || details.type === "movie" || details.type === "podcast" || details.type === "music";
}

/**
 * Whether the page's work or entity replaces `details`, what the page reads as
 * without those types. The order, highest first: a recipe, a product, or a
 * repository; an event, a place, an app, or a job; a movie, a podcast, or music;
 * a video; a paper; a book; a question; a discussion; an article or a post.
 *
 * The exceptions: nothing replaces a video the data names as the page's main
 * entity (`videoMain`). A weakly declared one (`og`) counts only where the page
 * is `open`. A place or an app never replaces an article the data declares
 * (`articleMain`), since a site's business or app node rides along on its posts.
 */
export function mediaOutranks(work: MediaDetails | EntityDetails, details: BookmarkDetails | undefined, { og = false, videoMain = false, open = false, articleMain = false }: { og?: boolean; videoMain?: boolean; open?: boolean; articleMain?: boolean } = {}): boolean {
  if (details === undefined) return true;
  if (articleMain && details.type === "article" && (work.type === "place" || work.type === "app")) return false;
  if (og) return open;
  if (details.type === "recipe" || details.type === "product" || details.type === "repository") return false;
  if (isEntity(details)) return false;
  if (details.type === "video") return !videoMain && (isEntity(work) || work.type !== "book");
  if (isEntity(work)) return true;
  if (details.type === "paper") return work.type !== "book";
  return true;
}

/**
 * Fills gaps in media details from the page's Open Graph properties, when they
 * declare the same kind of work. Never reads the profiles that `book:author`,
 * `video:director`, and `music:musician` name as addresses.
 */
export function withMediaMeta(media: MediaDetails, meta: PageMeta, address: string | undefined): MediaDetails {
  const kind = ogKind({ ogType: meta.ogType, ogUrl: meta.url }, address === undefined ? undefined : withoutFragment(address));
  const same = kind !== undefined && (media.type === "book" ? kind === "book" : "kind" in media && media.kind === kind);
  if (!same) return media;
  const filled: Record<string, unknown> = { ...media };
  if (media.type === "book") {
    filled["isbn"] ??= parseIsbn(meta.isbn);
    filled["date"] ??= parseMediaDate(meta.bookReleased);
  } else if (media.type === "movie") {
    const length = parseSeconds(meta.videoDuration);
    filled["runtime"] ??= length === undefined ? undefined : Math.max(1, Math.round(length / 60));
    filled["date"] ??= parseMediaDate(meta.videoReleased);
  } else if (media.type === "music") {
    filled["duration"] ??= parseSeconds(meta.musicDuration) ?? parseMediaSeconds(meta.musicDuration);
    filled["date"] ??= parseMediaDate(meta.musicReleased);
  }
  const joined = prepareDetails(filled, address);
  return joined !== undefined && isMedia(joined) ? joined : media;
}
