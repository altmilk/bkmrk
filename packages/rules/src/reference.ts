// Types only: the docs scripts run this file under Node's type stripping, which `@bkmrk/core`'s code doesn't pass.
import type { DetailsType } from "@bkmrk/core";
import { DEFAULT_LIMITS, RULE_API_VERSION, SUGGEST_RUN_LIMIT, type BookmarkView, type RuleChanges, type RuleErrorKind } from "./contract.ts";
import { SHARED_KINDS, typesOf } from "./kinds.ts";

// The rule API as the extension shows it to rule authors: the tables of
// `docs/RULE-API.md`, cell for cell, in Markdown with code in backticks.
// `reference.test.ts` checks them against that page and the contract's types.

export interface ReferenceField {
  name: string;
  type: string;
  text: string;
}

const BOOKMARK: { [K in keyof BookmarkView]-?: [type: string, holds: string] } = {
  id: ["string", "The bookmark's id"],
  address: ["string", "The normalized address, such as `https://example.com:8443/a/b?q=caf%C3%A9#top`"],
  origin: ["string", "`https://example.com:8443`"],
  protocol: ["string", "`https:`"],
  host: ["string", "`example.com:8443`"],
  hostname: ["string", "`example.com`"],
  port: ["string", '`8443`, or `""` for the default port'],
  pathname: ["string", "`/a/b`"],
  search: ["string", '`?q=caf%C3%A9`, or `""`'],
  hash: ["string", '`#top`, or `""`'],
  params: ["`[name, value][]`", 'The query\'s pairs, decoded, in address order: `[["q", "café"]]`'],
  title: ["string", "The title"],
  notes: ["string", "The notes"],
  tags: ["string[]", "The tags, sorted. bkmrk stores tags lowercase; another device's tags arrive as it stored them"],
  collections: ["string[][]", 'Each collection that holds the bookmark, as the names from a top-level collection down to it, sorted: `[["Reading", "Later"], ["Work"]]`. Collections nest at most 32 deep; one that changes merged from several devices put deeper shows beside its ancestor at the 32nd level, so a path holds at most 32 names'],
  text: [
    "string",
    'The page\'s readable text that bkmrk saved with the bookmark, a line per paragraph, with each code block\'s lines, indentation, and blank lines as the page shows them, between blank lines; a snippet\'s is each file\'s name on a line, then its code; or `""` when it holds none: the page had none, its capture hadn\'t finished when the rule ran, or the user removed it',
  ],
  archived: ["boolean", "Whether the bookmark is archived"],
  starred: ["boolean", "Whether the bookmark is starred"],
  savedAt: ["number", "When the bookmark was saved, in milliseconds since the Unix epoch"],
  changedAt: ["number", "When the bookmark last changed, in milliseconds since the Unix epoch"],
  type: ["string or `null`", '`"article"`, `"product"`, `"recipe"`, `"post"`, `"video"`, `"repository"`, `"snippet"`, `"paper"`, `"question"`, `"discussion"`, `"book"`, `"movie"`, `"podcast"`, `"music"`, `"event"`, `"place"`, `"app"`, or `"job"`: the type of the details bkmrk read from the page when it was saved or updated from the page, or `null` without details'],
  kinds: ["string[]", '`type`, then each more general kind it belongs to, as under Kinds, such as `["paper", "article"]` for a paper; `[]` without details'],
  details: [
    "object or `null`",
    "The typed details, as described under Details, or `null`. A rule reads them and can't change them",
  ],
  suggestedTags: [
    "`{ tag, score }[]`",
    "Tags you already use that bkmrk suggests for the bookmark from your own library, at most 5, the highest `score` (from 0 to 1) first, never one of `tags`, as under Suggested tags; `[]` when the run doesn't read them or the library gives too little to go on",
  ],
  link: [
    "object or `null`",
    'What this browser\'s link checks last found at the address, while Check links is on: `{ status, checkedAt, finalAddress }`. `status` is `"ok"`, `"broken"` (checks on different days agree the page is gone), `"moved"` (they agree it now redirects to `finalAddress`), `"pending"` (a check found it gone or moved, and a check on another day must agree), `"unknown"` (the last check couldn\'t tell: the site asked for sign-in, turned the check away, had a server error, or didn\'t answer), `"redirects"` (the address redirects, and the checks don\'t follow redirects), or `"skipped"` (a local or private address, never checked); `checkedAt` is when the last check ran, in milliseconds since the Unix epoch; `finalAddress`, where present, is where the address now leads, its origin and path. Only with Follow redirects on do checks find `"moved"` and `finalAddress`. `null` while Check links is off and before the first check. Each browser checks on its own, so another device\'s rule run can read another value',
  ],
};

const DETAILS: Record<DetailsType, Record<string, [type: string, holds: string]>> = {
  article: {
    headline: ["string", "The headline"],
    description: ["string", "The page's summary"],
    authors: ["string[]", "The authors' names"],
    publisher: ["string", "The publisher or site name"],
    published: ["number", "When it was published, in milliseconds since the Unix epoch"],
    modified: ["number", "When it was last modified, in milliseconds since the Unix epoch"],
    section: ["string", "The section it appeared in"],
    wordCount: ["number", "The word count the page states"],
  },
  product: {
    name: ["string", "The product's name"],
    brand: ["string", "The brand"],
    description: ["string", "The description"],
    price: ["`{ text, amount }`", "The price as the page wrote it, and as a number; the lowest of several offers' prices"],
    currency: ["string", "An ISO 4217 code such as `USD`"],
    lowPrice: ["number", "The lowest price, when the page offers several"],
    highPrice: ["number", "The highest price, when the page offers several"],
    availability: ["string", '`"in-stock"`, `"out-of-stock"`, `"preorder"`, or `"unknown"`'],
    rating: ["`{ value, count }`", "The average rating on a scale of 0 to 5, and how many ratings it averages"],
    sku: ["string", "The SKU"],
    gtin: ["string", "The GTIN"],
    priceReadAt: ["number", "When bkmrk read the price, in milliseconds since the Unix epoch"],
    previousPrice: ["`{ text, amount, currency, readAt }`", "The price before the last read that found another one"],
  },
  recipe: {
    name: ["string", "The recipe's name"],
    description: ["string", "The description"],
    authors: ["string[]", "The authors' names"],
    yield: ["string", 'What it makes, such as `"4 servings"`'],
    prep: ["`{ minutes }` or `{ text }`", "The preparation time in minutes, or the page's text when it doesn't read as a duration"],
    cook: ["`{ minutes }` or `{ text }`", "The cooking time"],
    total: ["`{ minutes }` or `{ text }`", "The total time"],
    ingredients: ["string[]", "One line per ingredient"],
    steps: ["string[]", "One entry per step"],
    sections: ["`{ name, start }[]`", "Each named section of the steps, with the index of its first step"],
    cuisine: ["string[]", "Cuisines"],
    category: ["string[]", "Categories, such as `dinner`"],
    keywords: ["string[]", "Keywords"],
    calories: ["string", 'Calories per serving as the page wrote them, such as `"320 kcal"`'],
    rating: ["`{ value, count }`", "The average rating on a scale of 0 to 5, and how many ratings it averages"],
  },
  post: {
    site: ["string", '`"x"`, `"bluesky"`, `"mastodon"`, `"threads"`, `"reddit"`, `"hackernews"`, `"linkedin"`, or `"other"`: the site that showed the post; always present'],
    author: ["`{ name, handle }`", "The name the post shows and the handle without a leading `@`; always present, with `name` optional"],
    text: ["string", "The post's text with its line breaks"],
    truncated: ["boolean", "`true` when bkmrk cut the text to fit"],
    published: ["number", "When it was posted, in milliseconds since the Unix epoch"],
    permalink: ["string", "The post's own address, on the site that showed it; always present"],
    quoted: ["`{ author, text, truncated, permalink }`", "The post it quotes, one level deep; every field is optional"],
    replyTo: ["`{ handle, permalink }`", "The post it replies to; both fields are optional"],
    counts: ["`{ replies, reposts, likes, views, readAt }`", "The counts the page showed, and when bkmrk read them; every field is optional"],
    media: ["`{ images, videos, alt }`", "How many images and videos it holds, and the alt text of those that have one"],
    lang: ["string", "The language the page states for the text, as a BCP 47 tag"],
  },
  video: {
    channel: ["string", "The name of the channel or author that published it"],
    duration: ["number", "Its length in seconds"],
    published: ["number", "When it was uploaded or published, in milliseconds since the Unix epoch"],
    description: ["string", "The description with its line breaks"],
    views: ["number", "How many times the page says it was watched"],
    viewsReadAt: ["number", "When bkmrk read `views`, in milliseconds since the Unix epoch"],
  },
  repository: {
    owner: ["string", "The owner's name, or a GitLab project's groups joined by `/`; always present"],
    name: ["string", "The repository's name; always present"],
    description: ["string", "The description"],
    language: ["string", "The primary language"],
    license: ["string", "The license's SPDX id, such as `MIT`, or its name"],
    topics: ["string[]", "The topics"],
    stars: ["number", "How many stars the page showed"],
    forks: ["number", "How many forks the page showed"],
    countsReadAt: ["number", "When bkmrk read `stars` and `forks`, in milliseconds since the Unix epoch"],
    defaultBranch: ["string", "The default branch's name"],
    archived: ["boolean", "`true` when the page says the repository is archived"],
    fork: ["boolean", "`true` when the page says the repository is a fork"],
  },
  snippet: {
    owner: ["string", "The owner's name or handle, as the page shows it"],
    description: ["string", "The description"],
    files: [
      "`{ name, language, lines, bytes, textLines }[]`",
      "Its first 20 files in the page's order: `name` the file's name without a folder, always present, `language` as the host names it, `lines` how many lines the page shows, `bytes` its size where the page states it exactly, and `textLines` how many lines the file's code takes in `text` after its name's line and a blank line; the files' code is the bookmark's `text`",
    ],
    moreFiles: ["number", "How many files the page lists after the ones in `files`"],
    visibility: ["string", '`"public"`, `"secret"` (anyone with its address), `"internal"` (signed-in users of its host), or `"private"`, as the page states it'],
    stars: ["number", "How many stars the page showed"],
    forks: ["number", "How many forks the page showed"],
    countsReadAt: ["number", "When bkmrk read `stars` and `forks`, in milliseconds since the Unix epoch"],
    created: ["number", "When it was created, in milliseconds since the Unix epoch"],
    updated: ["number", "When it last changed, in milliseconds since the Unix epoch"],
  },
  paper: {
    title: ["string", "The work's title; always present"],
    authors: ["string[]", "Its authors' names in the page's order, as the page writes them, such as `\"Ferro, Ana\"` or `\"Ana Ferro\"`; at most 50"],
    authorCount: ["number", "How many authors the page lists, when that is more than `authors` holds"],
    venue: ["string", "The journal, the conference or proceedings, or the preprint server, such as `\"arXiv\"`"],
    date: ["string", "When it was published, to the precision the page states: `\"2017\"`, `\"2017-06\"`, or `\"2017-06-12\"`"],
    abstract: ["string", "The abstract with its line breaks"],
    doi: ["string", "The DOI, such as `\"10.1371/journal.pmed.0020124\"`"],
    arxiv: ["string", "The arXiv id without a version, such as `\"1706.03762\"`"],
    volume: ["string", "The volume"],
    issue: ["string", "The issue"],
    pages: ["string", "The pages, such as `\"583–589\"`, or a page or article number"],
  },
  question: {
    body: ["`{ text, code }[]`", "The question's text in blocks: paragraphs and lists as plain text with their line breaks, and code blocks with `code: true` and their lines and indentation; the bookmark's title is the question's title"],
    truncated: ["boolean", "`true` when bkmrk cut the question's text to fit"],
    author: ["string", "The asker's name"],
    published: ["number", "When it was asked, in milliseconds since the Unix epoch"],
    tags: ["string[]", "The question's tags"],
    answers: ["number", "How many answers the page says it has"],
    score: ["number", "The question's votes, which can be negative"],
    answer: [
      "`{ body, truncated, author, published, score, accepted, linked }`",
      "One answer: the one the page's address names (`linked: true`), as an answer's permalink does, else the accepted one (`accepted: true`), else the one with the most votes; `body` is in blocks as the question's is",
    ],
    countsReadAt: ["number", "When bkmrk read `answers` and the scores, in milliseconds since the Unix epoch"],
  },
  discussion: {
    body: ["`{ text, code }[]`", "The opening post's text in blocks, as a question's is; the bookmark's title is the thread's title"],
    truncated: ["boolean", "`true` when bkmrk cut the opening post's text to fit"],
    author: ["string", "The opening post's author's name"],
    published: ["number", "When the thread was started, in milliseconds since the Unix epoch"],
    forum: ["string", "The forum, category, or section of the site it was posted in"],
    tags: ["string[]", "The thread's tags"],
    comments: ["number", "How many comments or replies the page says it has"],
    score: ["number", "Its score, points, or likes, which can be negative"],
    linkHost: ["string", "For a link item, the host of the address it links to, such as `\"example.com\"`; never the address"],
    countsReadAt: ["number", "When bkmrk read `comments` and `score`, in milliseconds since the Unix epoch"],
  },
  book: {
    authors: ["string[]", "The authors' names; at most 10"],
    publisher: ["string", "The publisher"],
    date: ["string", "When it was published, to the precision the page states: `\"2025\"`, `\"2025-03\"`, or `\"2025-03-04\"`"],
    isbn: ["string", "The ISBN as 13 digits without hyphens, such as `\"9780306406157\"`; an ISBN-10 reads as its ISBN-13"],
    pages: ["number", "How many pages it has"],
    edition: ["string", "The edition, such as `\"First edition\"`"],
    format: ["string", "`\"Hardcover\"`, `\"Paperback\"`, `\"Ebook\"`, `\"Audiobook\"`, or the page's own word"],
    series: ["string", "The series it belongs to"],
    position: ["string", "Its place in the series, as the page writes it, such as `\"1\"`"],
    genres: ["string[]", "Its genres; at most 10"],
    description: ["string", "The description with its line breaks"],
    rating: ["`{ value, best, count }`", "The average rating on the page's own scale, from 0 to `best`, such as 5 or 100, and how many ratings it averages"],
    ratingReadAt: ["number", "When bkmrk read `rating`, in milliseconds since the Unix epoch"],
  },
  movie: {
    kind: ["string", '`"movie"`, `"series"`, or `"episode"`; always present'],
    series: ["string", "For an episode, the series' name; the bookmark's title is the work's own"],
    season: ["number", "For an episode, its season"],
    episode: ["number", "For an episode, its number in the season"],
    directors: ["string[]", "The directors' names; at most 10"],
    cast: ["string[]", "The first 20 actors the page names"],
    date: ["string", "When it was released or first aired, as a book's `date`"],
    runtime: ["number", "Its running time in whole minutes"],
    genres: ["string[]", "Its genres; at most 10"],
    contentRating: ["string", 'The rating the page names, such as `"PG-13"` or `"TV-MA"`'],
    description: ["string", "The description with its line breaks"],
    rating: ["`{ value, best, count }`", "The average rating on the page's own scale, as a book's is"],
    ratingReadAt: ["number", "When bkmrk read `rating`, in milliseconds since the Unix epoch"],
  },
  podcast: {
    kind: ["string", '`"episode"`, or `"show"` for a podcast\'s own page; always present'],
    show: ["string", "For an episode, the show's name"],
    season: ["number", "For an episode, its season"],
    episode: ["number", "For an episode, its number"],
    date: ["string", "When the episode or the show was published, as a book's `date`"],
    duration: ["number", "For an episode, its length in seconds"],
    hosts: ["string[]", "The hosts' names; at most 10"],
    description: ["string", "The show notes or the show's description, with their line breaks"],
  },
  music: {
    kind: ["string", '`"album"` or `"track"`; always present'],
    artists: ["string[]", "The artists' names; at most 10"],
    album: ["string", "For a track, the album it is on"],
    date: ["string", "When it was released, as a book's `date`"],
    duration: ["number", "For a track, its length in seconds"],
    trackCount: ["number", "For an album, how many tracks it has"],
    tracks: ["string[]", "For an album, its first 100 track names in order"],
    label: ["string", "The record label"],
    genres: ["string[]", "Its genres; at most 10"],
  },
  event: {
    start: ["string", 'When it starts, to the precision and in the UTC offset the page states, never converted: `"2026-12-12"` for a day, `"2026-12-12T19:30"` without an offset, `"2026-12-12T19:30-06:00"` or `"2026-12-12T19:30Z"` with one; always present'],
    end: ["string", "When it ends, as `start`; never before `start`"],
    venue: ["string", "The venue's name; never a home's or a private address's"],
    locality: ["string", "The venue's city"],
    region: ["string", "The venue's region or state"],
    country: ["string", "The venue's country, as the page writes it"],
    attendance: ["string", '`"offline"`, `"online"`, or `"mixed"`'],
    status: ["string", '`"scheduled"`, `"cancelled"`, `"postponed"`, or `"rescheduled"`'],
    organizer: ["string", "The organizer's name, a person's or an organization's"],
    performers: ["string[]", "The performers' names; at most 10"],
    price: ["`{ min, max, currency }`", "The lowest and highest ticket prices; a `min` of 0 is free, and `max` and `currency` are optional"],
    description: ["string", "The description with its line breaks"],
    priceReadAt: ["number", "When bkmrk read `price`, in milliseconds since the Unix epoch"],
  },
  place: {
    kind: ["string", '`"restaurant"`, `"cafe"`, `"bar"`, `"hotel"`, `"shop"`, `"attraction"`, or `"other"`; always present'],
    street: ["string", "The business's street address; never a home's"],
    locality: ["string", "The city"],
    region: ["string", "The region or state"],
    postalCode: ["string", "The postal code; never a home's"],
    country: ["string", "The country, as the page writes it"],
    phone: ["string", "The business's phone number, as the page writes it"],
    hours: ["`{ day, opens, closes }[]`", 'The weekly opening hours, sorted by day and time: `day` from 1 (Monday) to 7 (Sunday), `opens` and `closes` as `"HH:MM"`, `closes` up to `"24:00"` and earlier than `opens` past midnight; a day without an entry is closed or unknown'],
    cuisines: ["string[]", "The cuisines it serves; at most 10"],
    priceRange: ["string", 'Its price range as the page writes it, such as `"$$"`'],
    rating: ["`{ value, best, count }`", "The average rating on the page's own scale, as a book's is"],
    ratingReadAt: ["number", "When bkmrk read `rating`, in milliseconds since the Unix epoch"],
  },
  app: {
    kind: ["string", '`"app"` or `"game"`; always present'],
    developer: ["string", "The developer's name"],
    publisher: ["string", "The publisher's name, when it differs from the developer"],
    platforms: ["string[]", 'The platforms or operating systems, such as `"iOS"` or `"Windows"`; at most 10'],
    category: ["string", 'The store\'s category, such as `"Productivity"` or `"Game"`'],
    genres: ["string[]", "Its genres; at most 10"],
    price: ["number", "The lowest price; 0 is free"],
    currency: ["string", "The price's currency code, such as `\"USD\"`"],
    rating: ["`{ value, best, count }`", "The average rating on the page's own scale, as a book's is"],
    version: ["string", "The version, such as `\"3.2\"`"],
    released: ["string", "When it was released, as a book's `date`"],
    contentRating: ["string", 'The content rating the page names, such as `"4+"` or `"PEGI 12"`'],
    description: ["string", "The description with its line breaks"],
    priceReadAt: ["number", "When bkmrk read `price`, in milliseconds since the Unix epoch"],
    ratingReadAt: ["number", "When bkmrk read `rating`, in milliseconds since the Unix epoch"],
  },
  job: {
    organization: ["string", "The hiring organization's name; the bookmark's title is the job's title"],
    locations: ["`{ locality, region, country }[]`", "Where the job is, each part optional; never a street; at most 10"],
    remote: ["boolean", "`true` when the job can be done remotely"],
    remoteAreas: ["string[]", "For a remote job, the countries or regions it takes applicants from; at most 10"],
    employment: ["string[]", '`"full-time"`, `"part-time"`, `"contract"`, or `"internship"`'],
    salary: ["`{ min, max, currency, unit }`", 'The pay range, each part optional: `unit` is `"hour"`, `"day"`, `"week"`, `"month"`, or `"year"`'],
    posted: ["string", "When it was posted, as a book's `date`"],
    validThrough: ["string", "When the posting closes, as an event's `start`"],
    description: ["string", "The start of the description, at most 2,000 characters, with its line breaks"],
    salaryReadAt: ["number", "When bkmrk read `salary`, in milliseconds since the Unix epoch"],
  },
};

const CHANGES: { [K in keyof RuleChanges]-?: [type: string, does: string] } = {
  addTags: ["string[]", "Adds tags. Each tag is trimmed, has its runs of white space collapsed to one space, and is lowercased; it holds 1 to 100 characters"],
  removeTags: [
    "string[]",
    "Removes tags, normalized the same way. A tag the bookmark holds in that form goes; when it doesn't hold that form, each tag it holds that normalizes to it goes, such as a `News` another device stored",
  ],
  title: ["string", "Sets the title, on one line, trimmed; at most 2,000 characters"],
  notes: ["string", "Sets the notes; at most 100,000 characters"],
  address: [
    "string",
    "Sets the address, which must be `http:` or `https:` and at most 8,192 characters. bkmrk normalizes it as it does a saved page's address, dropping a fragment directive such as `#:~:text=`, and skips all of the bookmark's changes when another bookmark has the normalized address",
  ],
  archived: ["boolean", "Archives or unarchives the bookmark"],
  starred: ["boolean", "Stars or unstars the bookmark"],
  collection: ["collection", "Adds the bookmark to one collection"],
  addCollections: ["collection[]", "Adds the bookmark to collections"],
  removeCollections: ["collection[]", "Removes the bookmark from collections"],
  remove: ["boolean", "`true` removes the bookmark as the manager's Remove does, keeping its page text for 30 days; it can't be combined with other fields"],
};

const ERRORS: Record<RuleErrorKind, string> = {
  syntax: "The source doesn't parse, or is longer than 100,000 characters",
  export: "The module's default export isn't a function",
  runtime: "The rule threw, its promise rejected or can never settle, or it imported a module",
  timeout: "The rule ran longer than its CPU time, or waited longer than its wall time; bkmrk stopped it from outside, as described under Limits",
  memory: "The rule used more than its memory or stack",
  "invalid-result": "The result isn't changes; the message names the field",
  permission: "The rule used `fetch` without the `network` permission, or fetched an address rules can't fetch",
  internal: "The sandbox failed; the rule may be fine",
};

export interface ReferenceKind {
  name: string;
  types: string;
  text: string;
}

const KINDS: ReferenceKind[] = SHARED_KINDS.map(({ kind, is }) => ({
  name: kind,
  types: typesOf(kind)
    .map((type) => `\`${type}\``)
    .join(", "),
  text: is,
}));

const fields = (table: Record<string, [string, string]>): ReferenceField[] => Object.entries(table).map(([name, [type, text]]) => ({ name, type, text }));

const EXAMPLE = `export default function (bookmark) {
  if (bookmark.host === "github.com") {
    return { addTags: ["code"], collection: "Repos" };
  }
  if (bookmark.text.length > 12000) {
    return { addTags: ["longread"] };
  }
}
`;

export const RULE_REFERENCE = {
  version: RULE_API_VERSION,
  summary:
    "A rule is a JavaScript module whose default export is a function. bkmrk calls it once per bookmark with a frozen copy of the bookmark, and the function returns the changes to make, or `undefined` or `null` to change nothing. The function may be `async`.",
  bookmark: fields(BOOKMARK),
  kindsIntro:
    "`kinds` names the type and each more general kind it belongs to, so a rule can match a family of types: `bookmark.kinds.includes(\"article\")` matches articles and papers. A type that no row below names has only itself in `kinds`.",
  suggested: `\`suggestedTags\` holds tags you already use that bkmrk suggests from your own library on this device, never a new tag. They come from the bookmarks whose title, page text, and details are most like this one's, from a tag most of the tagged bookmarks on its site carry (at least 3), from the page's own keywords that are already tags, and, weakly, from bookmarks of its type. A library with fewer than 5 tagged bookmarks suggests nothing. Every save rule's run reads them. A Test, Apply, Run rule, or scheduled run reads them when it covers at most ${SUGGEST_RUN_LIMIT} bookmarks and gives every bookmark \`[]\` when it covers more. Only a rule whose code holds the word \`suggestedTags\` reads them; any other sees \`[]\`. When a rule that reads them gets none because its run covers too many bookmarks, the search index is building, or the read failed, the run says why.`,
  suggestRunLimit: SUGGEST_RUN_LIMIT,
  kinds: KINDS,
  kindsFuture:
    "A type's `kinds` never loses or reorders a kind. When bkmrk adds a type that narrows another, its `kinds` starts with itself and ends with the whole `kinds` of the other, as a paper's ends with an article's. A rule that tests `kinds` therefore keeps matching the same pages. No type is ever named `media`.",
  details:
    "`details` holds the fields the page stated, and only those. Every field is optional unless its table says otherwise, and text is plain text. Only a post's permalinks hold an address, each on the site that showed the post. bkmrk reads details when the user saves a page from the toolbar button, the shortcut, Save page, or Save all tabs with page text, on Update from page, and, for posts, when the user saves a page's posts.",
  article: fields(DETAILS.article),
  product: fields(DETAILS.product),
  recipe: fields(DETAILS.recipe),
  post: fields(DETAILS.post),
  video: fields(DETAILS.video),
  repository: fields(DETAILS.repository),
  snippet: fields(DETAILS.snippet),
  paper: fields(DETAILS.paper),
  question: fields(DETAILS.question),
  discussion: fields(DETAILS.discussion),
  book: fields(DETAILS.book),
  movie: fields(DETAILS.movie),
  podcast: fields(DETAILS.podcast),
  music: fields(DETAILS.music),
  event: fields(DETAILS.event),
  place: fields(DETAILS.place),
  app: fields(DETAILS.app),
  job: fields(DETAILS.job),
  changes: fields(CHANGES),
  collections:
    'A collection is a top-level collection\'s name, such as `"Repos"`, or the names from a top-level collection down to one inside it, such as `["Reading", "Later"]`. Names match ignoring case. Adding a bookmark to a collection that doesn\'t exist creates it. A result names at most 100 tags in each list, 20 collections in each list, and 10 names in a path.',
  globals:
    "A rule has JavaScript's standard built-ins and `console` (`log`, `info`, `warn`, `error`). It has no `eval`, no `Function` constructor, no `import`, no timers, and no browser APIs. Each bookmark runs in a fresh context. A rule with the network permission also has `fetch` for `GET` and `HEAD` requests to public `http:` and `https:` addresses whose host is a name, not an IP address, without cookies and without following redirects. A rule without it can still set a bookmark's address to any web address, which the browser sends a request to when the user opens the bookmark. Apply runs the rule again, so a rule that reads the clock or `Math.random` can make other changes than Test showed.",
  limits: `Each bookmark's run may take ${DEFAULT_LIMITS.cpuMs} ms of CPU time, ${DEFAULT_LIMITS.wallMs / 1000} s in all, and ${DEFAULT_LIMITS.memoryBytes / 2 ** 20} MiB of memory.`,
  errors: Object.entries(ERRORS).map(([name, text]) => ({ name, text })),
  example: EXAMPLE,
} as const;

/**
 * Writes a bookmark's field names with a placeholder of its type for each
 * value, so the result holds none of the bookmark's content. Empty strings and
 * `null` stay, and arrays keep their length up to 5 items.
 */
export function bookmarkShape(view: BookmarkView): string {
  const shape = (value: unknown): string => {
    if (value === null) return "null";
    if (typeof value === "string") return value === "" ? '""' : '"<string>"';
    if (typeof value === "number") return "<number>";
    if (typeof value === "boolean") return "<boolean>";
    if (Array.isArray(value)) {
      const items = value.slice(0, 5).map(shape);
      if (value.length > 5) items.push("…");
      return `[${items.join(", ")}]`;
    }
    if (typeof value === "object") return `{ ${Object.entries(value).map(([name, item]) => `${name}: ${shape(item)}`).join(", ")} }`;
    return "<unknown>";
  };
  const lines = Object.keys(BOOKMARK).map((name) => `  ${name}: ${shape(view[name as keyof BookmarkView])},`);
  return `{\n${lines.join("\n")}\n}`;
}

const row = (field: ReferenceField) => `| \`${field.name}\` | ${field.type} | ${field.text} |`;

const kindRow = (kind: ReferenceKind) => `| \`${kind.name}\` | ${kind.types} | ${kind.text} |`;

/** A prompt that asks an assistant to write a rule. `shapes` come from `bookmarkShape`, so they hold no bookmark content. */
export function rulePrompt(shapes: readonly string[]): string {
  const reference = RULE_REFERENCE;
  const parts = [
    `Write a rule for bkmrk, a bookmark manager. Reply with the whole rule in one JavaScript code block.`,
    `The rule should: [describe what it should do]`,
    `## Rule API, version ${reference.version}`,
    reference.summary,
    `### The bookmark\n\n| Field | Type | Holds |\n|---|---|---|\n${reference.bookmark.map(row).join("\n")}`,
    `### Suggested tags\n\n${reference.suggested}`,
    `### Kinds\n\n${reference.kindsIntro}\n\n| Kind | Types | Is |\n|---|---|---|\n${reference.kinds.map(kindRow).join("\n")}\n\n${reference.kindsFuture}`,
    `### Details\n\n${reference.details}`,
    ...(Object.keys(DETAILS) as DetailsType[]).map((type) => `#### ${type}\n\n| Field | Type | Holds |\n|---|---|---|\n${reference[type].map(row).join("\n")}`),
    `### The changes\n\nAny other field makes the result invalid, and nothing changes.\n\n| Field | Type | Does |\n|---|---|---|\n${reference.changes.map(row).join("\n")}`,
    reference.collections,
    `### What a rule can use\n\n${reference.globals} ${reference.limits}`,
    `### Example\n\n\`\`\`js\n${reference.example}\`\`\``,
  ];
  if (shapes.length > 0) {
    parts.push(`### Shapes of my bookmarks\n\nField names with placeholders for the values; \`""\` is an empty string.\n\n${shapes.map((shape) => `\`\`\`\n${shape}\n\`\`\``).join("\n\n")}`);
  }
  return `${parts.join("\n\n")}\n`;
}
