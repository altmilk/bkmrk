# Rule API, version 14

A rule is a JavaScript module whose default export is a function. bkmrk calls
it once per bookmark with a read-only view of that bookmark. The function
returns the changes to make, or nothing:

```js
export default function (bookmark) {
  if (bookmark.host === "github.com") {
    return { addTags: ["code"], collection: "Repos" };
  }
  if (bookmark.text.length > 12000) {
    return { addTags: ["longread"] };
  }
}
```

The function may be `async` or return a promise, and the module may use
top-level `await`. `packages/rules/src/contract.ts` defines the types and
`RULE_API_VERSION`. `packages/rules/src/contract.test.ts` pins the API's
behavior.

## The bookmark

The function's one argument is a frozen copy of the bookmark. Assigning to it,
or to anything inside it, throws a `TypeError`.

| Field | Type | What it is |
|---|---|---|
| `id` | string | The bookmark's id |
| `address` | string | The normalized address, such as `https://example.com:8443/a/b?q=caf%C3%A9#top` |
| `origin` | string | `https://example.com:8443` |
| `protocol` | string | `https:` |
| `host` | string | `example.com:8443` |
| `hostname` | string | `example.com` |
| `port` | string | `8443`, or `""` for the default port |
| `pathname` | string | `/a/b` |
| `search` | string | `?q=caf%C3%A9`, or `""` |
| `hash` | string | `#top`, or `""` |
| `params` | `[name, value][]` | The query's pairs, decoded, in address order: `[["q", "café"]]` |
| `title` | string | The title |
| `notes` | string | The notes |
| `tags` | string[] | The tags, sorted. bkmrk stores tags lowercase; tags from another device stay as that device stored them |
| `collections` | string[][] | Each collection the bookmark is in, as the names from a top-level collection down to it, sorted: `[["Reading", "Later"], ["Work"]]`. Collections nest at most 32 deep; one that changes merged from several devices put deeper shows beside its ancestor at the 32nd level, so a path holds at most 32 names |
| `text` | string | The page's readable text that bkmrk saved with the bookmark, a line per paragraph, with each code block's lines, indentation, and blank lines as the page shows them, between blank lines; a snippet's is each file's name on a line, then its code; or `""` when there is none: the page had none, its capture hadn't finished when the rule ran, or the user removed it |
| `archived` | boolean | Whether the bookmark is archived |
| `starred` | boolean | Whether the bookmark is starred |
| `savedAt` | number | When the bookmark was saved, in milliseconds since the Unix epoch |
| `changedAt` | number | When the bookmark last changed, in milliseconds since the Unix epoch |
| `type` | string or `null` | `"article"`, `"product"`, `"recipe"`, `"post"`, `"video"`, `"repository"`, `"snippet"`, `"paper"`, `"question"`, `"discussion"`, `"book"`, `"movie"`, `"podcast"`, `"music"`, `"event"`, `"place"`, `"app"`, or `"job"`: the type of the details bkmrk read from the page when it was saved or updated from the page, or `null` without details |
| `kinds` | string[] | `type`, then each more general kind it belongs to, as under Kinds, such as `["paper", "article"]` for a paper; `[]` without details |
| `details` | object or `null` | The typed details, as described under Details, or `null`. A rule reads them and can't change them |
| `suggestedTags` | `{ tag, score }[]` | Tags you already use that bkmrk suggests for the bookmark from your own library, at most 5, the highest `score` (from 0 to 1) first, never one of `tags`, as under Suggested tags; `[]` when the run doesn't read them or the library gives too little to go on |
| `link` | object or `null` | What this browser's link checks last found at the address, while Check links is on: `{ status, checkedAt, finalAddress }`. `status` is `"ok"`, `"broken"` (checks on different days agree the page is gone), `"moved"` (they agree it now redirects to `finalAddress`), `"pending"` (a check found it gone or moved, and a check on another day must agree), `"unknown"` (the last check couldn't tell: the site asked for sign-in, blocked the check, had a server error, or didn't respond), `"redirects"` (the address redirects, and the checks don't follow redirects), or `"skipped"` (a local or private address, never checked); `checkedAt` is when the last check ran, in milliseconds since the Unix epoch; `finalAddress`, where present, is where the address now leads, its origin and path. Only with Follow redirects on do checks find `"moved"` and `finalAddress`. `null` while Check links is off and before the first check. Each browser checks on its own, so another device's rule run can read another value |

## Suggested tags

`suggestedTags` has tags you already use that bkmrk suggests from your own library on this device, never a new tag. They come from the bookmarks whose title, page text, and details are most like this one's, from a tag most of the tagged bookmarks on its site carry (at least 3), from the page's own keywords that are already tags, and, weakly, from bookmarks of its type. A library with fewer than 5 tagged bookmarks suggests nothing. Every save rule's run reads them. A Test, Apply, Run rule, or scheduled run reads them when it covers at most 200 bookmarks and gives every bookmark `[]` when it covers more. Only a rule whose code holds the word `suggestedTags` reads them; any other sees `[]`. When a rule that reads them gets none because its run covers too many bookmarks, the search index is building, or the read failed, the run says why.

## Kinds

`kinds` names the type and each more general kind it belongs to, so a rule can match a family of types: `bookmark.kinds.includes("article")` matches articles and papers. A type that no row below names has only itself in `kinds`.

| Kind | Types | Is |
|---|---|---|
| `article` | `article`, `paper` | Something written to read: an article or a paper |
| `discussion` | `question`, `discussion` | A thread of replies: a forum thread, a story's comments, or a question and its answers |
| `video` | `video`, `movie` | Something to watch: a video, or a movie, show, or episode |
| `media` | `video`, `movie`, `podcast`, `music` | Something to watch or listen to |

A type's `kinds` never loses or reorders a kind. When bkmrk adds a type that narrows another, its `kinds` starts with itself and ends with the whole `kinds` of the other, as a paper's ends with an article's. A rule that tests `kinds` therefore keeps matching the same pages. No type is ever named `media`.

## Details

`details` has only the fields the page gave. Every field is
optional unless its table says otherwise, and text is plain text. Only a
post's permalinks hold an address, each on the site that showed the post.

bkmrk reads details when you save a page from the toolbar button, the
shortcut, Save page, or Save all tabs with page text, and again on Update from
page. It also reads posts when you save a page's posts. Details come from:

- schema.org data and Open Graph tags, for every type but snippets;
- citation tags, which publishers and preprint servers write for Google
  Scholar, for papers;
- the page itself, for posts, a repository's home page on GitHub, GitLab,
  Forgejo, or Gitea, a GitHub gist, a GitLab snippet, a Pastebin paste, a
  Stack Exchange question, and a Lobsters story.

### Article

| Field | Type | What it is |
|---|---|---|
| `headline` | string | The headline |
| `description` | string | The page's summary |
| `authors` | string[] | The authors' names |
| `publisher` | string | The publisher or site name |
| `published` | number | When it was published, in milliseconds since the Unix epoch |
| `modified` | number | When it was last modified, in milliseconds since the Unix epoch |
| `section` | string | The section it appeared in |
| `wordCount` | number | The word count the page states |

### Product

| Field | Type | What it is |
|---|---|---|
| `name` | string | The product's name |
| `brand` | string | The brand |
| `description` | string | The description |
| `price` | `{ text, amount }` | The price as the page wrote it, and as a number; the lowest of several offers' prices |
| `currency` | string | An ISO 4217 code such as `USD` |
| `lowPrice` | number | The lowest price, when the page offers several |
| `highPrice` | number | The highest price, when the page offers several |
| `availability` | string | `"in-stock"`, `"out-of-stock"`, `"preorder"`, or `"unknown"` |
| `rating` | `{ value, count }` | The average rating on a scale of 0 to 5, and how many ratings it averages |
| `sku` | string | The SKU |
| `gtin` | string | The GTIN |
| `priceReadAt` | number | When bkmrk read the price, in milliseconds since the Unix epoch |
| `previousPrice` | `{ text, amount, currency, readAt }` | The price before the last read that found another one |

### Recipe

| Field | Type | What it is |
|---|---|---|
| `name` | string | The recipe's name |
| `description` | string | The description |
| `authors` | string[] | The authors' names |
| `yield` | string | What it makes, such as `"4 servings"` |
| `prep` | `{ minutes }` or `{ text }` | The preparation time in minutes, or the page's text when it doesn't read as a duration |
| `cook` | `{ minutes }` or `{ text }` | The cooking time |
| `total` | `{ minutes }` or `{ text }` | The total time |
| `ingredients` | string[] | One line per ingredient |
| `steps` | string[] | One entry per step |
| `sections` | `{ name, start }[]` | Each named section of the steps, with the index of its first step |
| `cuisine` | string[] | Cuisines |
| `category` | string[] | Categories, such as `dinner` |
| `keywords` | string[] | Keywords |
| `calories` | string | Calories per serving as the page wrote them, such as `"320 kcal"` |
| `rating` | `{ value, count }` | The average rating on a scale of 0 to 5, and how many ratings it averages |

### Post

| Field | Type | What it is |
|---|---|---|
| `site` | string | `"x"`, `"bluesky"`, `"mastodon"`, `"threads"`, `"reddit"`, `"hackernews"`, `"linkedin"`, or `"other"`: the site that showed the post; always present |
| `author` | `{ name, handle }` | The name the post shows and the handle without a leading `@`; always present, with `name` optional |
| `text` | string | The post's text with its line breaks |
| `truncated` | boolean | `true` when bkmrk cut the text to fit |
| `published` | number | When it was posted, in milliseconds since the Unix epoch |
| `permalink` | string | The post's own address, on the site that showed it; always present |
| `quoted` | `{ author, text, truncated, permalink }` | The post it quotes, one level deep; every field is optional |
| `replyTo` | `{ handle, permalink }` | The post it replies to; both fields are optional |
| `counts` | `{ replies, reposts, likes, views, readAt }` | The counts the page showed, and when bkmrk read them; every field is optional |
| `media` | `{ images, videos, alt }` | How many images and videos it has, and the alt text of those that have one |
| `lang` | string | The language the page states for the text, as a BCP 47 tag |

### Video

| Field | Type | What it is |
|---|---|---|
| `channel` | string | The name of the channel or author that published it |
| `duration` | number | Its length in seconds |
| `published` | number | When it was uploaded or published, in milliseconds since the Unix epoch |
| `description` | string | The description with its line breaks |
| `views` | number | How many times the page says it was watched |
| `viewsReadAt` | number | When bkmrk read `views`, in milliseconds since the Unix epoch |

### Repository

| Field | Type | What it is |
|---|---|---|
| `owner` | string | The owner's name, or a GitLab project's groups joined by `/`; always present |
| `name` | string | The repository's name; always present |
| `description` | string | The description |
| `language` | string | The primary language |
| `license` | string | The license's SPDX id, such as `MIT`, or its name |
| `topics` | string[] | The topics |
| `stars` | number | How many stars the page showed |
| `forks` | number | How many forks the page showed |
| `countsReadAt` | number | When bkmrk read `stars` and `forks`, in milliseconds since the Unix epoch |
| `defaultBranch` | string | The default branch's name |
| `archived` | boolean | `true` when the page says the repository is archived |
| `fork` | boolean | `true` when the page says the repository is a fork |

### Snippet

| Field | Type | What it is |
|---|---|---|
| `owner` | string | The owner's name or handle, as the page shows it |
| `description` | string | The description |
| `files` | `{ name, language, lines, bytes, textLines }[]` | Its first 20 files in the page's order: `name` the file's name without a folder, always present, `language` as the host names it, `lines` how many lines the page shows, `bytes` its size where the page states it exactly, and `textLines` how many lines the file's code takes in `text` after its name's line and a blank line; the files' code is the bookmark's `text` |
| `moreFiles` | number | How many files the page lists after the ones in `files` |
| `visibility` | string | `"public"`, `"secret"` (anyone with its address), `"internal"` (signed-in users of its host), or `"private"`, as the page states it |
| `stars` | number | How many stars the page showed |
| `forks` | number | How many forks the page showed |
| `countsReadAt` | number | When bkmrk read `stars` and `forks`, in milliseconds since the Unix epoch |
| `created` | number | When it was created, in milliseconds since the Unix epoch |
| `updated` | number | When it last changed, in milliseconds since the Unix epoch |

### Paper

| Field | Type | What it is |
|---|---|---|
| `title` | string | The work's title; always present |
| `authors` | string[] | Its authors' names in the page's order, as the page writes them, such as `"Ferro, Ana"` or `"Ana Ferro"`; at most 50 |
| `authorCount` | number | How many authors the page lists, when that is more than `authors` has |
| `venue` | string | The journal, the conference or proceedings, or the preprint server, such as `"arXiv"` |
| `date` | string | When it was published, to the precision the page states: `"2017"`, `"2017-06"`, or `"2017-06-12"` |
| `abstract` | string | The abstract with its line breaks |
| `doi` | string | The DOI, such as `"10.1371/journal.pmed.0020124"` |
| `arxiv` | string | The arXiv id without a version, such as `"1706.03762"` |
| `volume` | string | The volume |
| `issue` | string | The issue |
| `pages` | string | The pages, such as `"583–589"`, or a page or article number |

### Question

| Field | Type | What it is |
|---|---|---|
| `body` | `{ text, code }[]` | The question's text in blocks: paragraphs and lists as plain text with their line breaks, and code blocks with `code: true` and their lines and indentation; the bookmark's title is the question's title |
| `truncated` | boolean | `true` when bkmrk cut the question's text to fit |
| `author` | string | The asker's name |
| `published` | number | When it was asked, in milliseconds since the Unix epoch |
| `tags` | string[] | The question's tags |
| `answers` | number | How many answers the page says it has |
| `score` | number | The question's votes, which can be negative |
| `answer` | `{ body, truncated, author, published, score, accepted, linked }` | One answer: the one the page's address names (`linked: true`), as an answer's permalink does, else the accepted one (`accepted: true`), else the one with the most votes; `body` is in blocks as the question's is |
| `countsReadAt` | number | When bkmrk read `answers` and the scores, in milliseconds since the Unix epoch |

### Discussion

| Field | Type | What it is |
|---|---|---|
| `body` | `{ text, code }[]` | The opening post's text in blocks, as a question's is; the bookmark's title is the thread's title |
| `truncated` | boolean | `true` when bkmrk cut the opening post's text to fit |
| `author` | string | The opening post's author's name |
| `published` | number | When the thread was started, in milliseconds since the Unix epoch |
| `forum` | string | The forum, category, or section of the site it was posted in |
| `tags` | string[] | The thread's tags |
| `comments` | number | How many comments or replies the page says it has |
| `score` | number | Its score, points, or likes, which can be negative |
| `linkHost` | string | For a link item, the host of the address it links to, such as `"example.com"`; never the address |
| `countsReadAt` | number | When bkmrk read `comments` and `score`, in milliseconds since the Unix epoch |

### Book

| Field | Type | What it is |
|---|---|---|
| `authors` | string[] | The authors' names; at most 10 |
| `publisher` | string | The publisher |
| `date` | string | When it was published, to the precision the page states: `"2025"`, `"2025-03"`, or `"2025-03-04"` |
| `isbn` | string | The ISBN as 13 digits without hyphens, such as `"9780306406157"`; an ISBN-10 reads as its ISBN-13 |
| `pages` | number | How many pages it has |
| `edition` | string | The edition, such as `"First edition"` |
| `format` | string | `"Hardcover"`, `"Paperback"`, `"Ebook"`, `"Audiobook"`, or the page's own word |
| `series` | string | The series it belongs to |
| `position` | string | Its place in the series, as the page writes it, such as `"1"` |
| `genres` | string[] | Its genres; at most 10 |
| `description` | string | The description with its line breaks |
| `rating` | `{ value, best, count }` | The average rating on the page's own scale, from 0 to `best`, such as 5 or 100, and how many ratings it averages |
| `ratingReadAt` | number | When bkmrk read `rating`, in milliseconds since the Unix epoch |

### Movie

| Field | Type | What it is |
|---|---|---|
| `kind` | string | `"movie"`, `"series"`, or `"episode"`; always present |
| `series` | string | For an episode, the series' name; the bookmark's title is the work's own |
| `season` | number | For an episode, its season |
| `episode` | number | For an episode, its number in the season |
| `directors` | string[] | The directors' names; at most 10 |
| `cast` | string[] | The first 20 actors the page names |
| `date` | string | When it was released or first aired, as a book's `date` |
| `runtime` | number | Its running time in whole minutes |
| `genres` | string[] | Its genres; at most 10 |
| `contentRating` | string | The rating the page names, such as `"PG-13"` or `"TV-MA"` |
| `description` | string | The description with its line breaks |
| `rating` | `{ value, best, count }` | The average rating on the page's own scale, as a book's is |
| `ratingReadAt` | number | When bkmrk read `rating`, in milliseconds since the Unix epoch |

### Podcast

| Field | Type | What it is |
|---|---|---|
| `kind` | string | `"episode"`, or `"show"` for a podcast's own page; always present |
| `show` | string | For an episode, the show's name |
| `season` | number | For an episode, its season |
| `episode` | number | For an episode, its number |
| `date` | string | When the episode or the show was published, as a book's `date` |
| `duration` | number | For an episode, its length in seconds |
| `hosts` | string[] | The hosts' names; at most 10 |
| `description` | string | The show notes or the show's description, with their line breaks |

### Music

| Field | Type | What it is |
|---|---|---|
| `kind` | string | `"album"` or `"track"`; always present |
| `artists` | string[] | The artists' names; at most 10 |
| `album` | string | For a track, the album it is on |
| `date` | string | When it was released, as a book's `date` |
| `duration` | number | For a track, its length in seconds |
| `trackCount` | number | For an album, how many tracks it has |
| `tracks` | string[] | For an album, its first 100 track names in order |
| `label` | string | The record label |
| `genres` | string[] | Its genres; at most 10 |

### Event

| Field | Type | What it is |
|---|---|---|
| `start` | string | When it starts, to the precision and in the UTC offset the page states, never converted: `"2026-12-12"` for a day, `"2026-12-12T19:30"` without an offset, `"2026-12-12T19:30-06:00"` or `"2026-12-12T19:30Z"` with one; always present |
| `end` | string | When it ends, as `start`; never before `start` |
| `venue` | string | The venue's name; never a home's or a private address's |
| `locality` | string | The venue's city |
| `region` | string | The venue's region or state |
| `country` | string | The venue's country, as the page writes it |
| `attendance` | string | `"offline"`, `"online"`, or `"mixed"` |
| `status` | string | `"scheduled"`, `"cancelled"`, `"postponed"`, or `"rescheduled"` |
| `organizer` | string | The organizer's name, a person's or an organization's |
| `performers` | string[] | The performers' names; at most 10 |
| `price` | `{ min, max, currency }` | The lowest and highest ticket prices; a `min` of 0 is free, and `max` and `currency` are optional |
| `description` | string | The description with its line breaks |
| `priceReadAt` | number | When bkmrk read `price`, in milliseconds since the Unix epoch |

### Place

| Field | Type | What it is |
|---|---|---|
| `kind` | string | `"restaurant"`, `"cafe"`, `"bar"`, `"hotel"`, `"shop"`, `"attraction"`, or `"other"`; always present |
| `street` | string | The business's street address; never a home's |
| `locality` | string | The city |
| `region` | string | The region or state |
| `postalCode` | string | The postal code; never a home's |
| `country` | string | The country, as the page writes it |
| `phone` | string | The business's phone number, as the page writes it |
| `hours` | `{ day, opens, closes }[]` | The weekly opening hours, sorted by day and time: `day` from 1 (Monday) to 7 (Sunday), `opens` and `closes` as `"HH:MM"`, `closes` up to `"24:00"` and earlier than `opens` past midnight; a day without an entry is closed or unknown |
| `cuisines` | string[] | The cuisines it serves; at most 10 |
| `priceRange` | string | Its price range as the page writes it, such as `"$$"` |
| `rating` | `{ value, best, count }` | The average rating on the page's own scale, as a book's is |
| `ratingReadAt` | number | When bkmrk read `rating`, in milliseconds since the Unix epoch |

### App

| Field | Type | What it is |
|---|---|---|
| `kind` | string | `"app"` or `"game"`; always present |
| `developer` | string | The developer's name |
| `publisher` | string | The publisher's name, when it differs from the developer |
| `platforms` | string[] | The platforms or operating systems, such as `"iOS"` or `"Windows"`; at most 10 |
| `category` | string | The store's category, such as `"Productivity"` or `"Game"` |
| `genres` | string[] | Its genres; at most 10 |
| `price` | number | The lowest price; 0 is free |
| `currency` | string | The price's currency code, such as `"USD"` |
| `rating` | `{ value, best, count }` | The average rating on the page's own scale, as a book's is |
| `version` | string | The version, such as `"3.2"` |
| `released` | string | When it was released, as a book's `date` |
| `contentRating` | string | The content rating the page names, such as `"4+"` or `"PEGI 12"` |
| `description` | string | The description with its line breaks |
| `priceReadAt` | number | When bkmrk read `price`, in milliseconds since the Unix epoch |
| `ratingReadAt` | number | When bkmrk read `rating`, in milliseconds since the Unix epoch |

### Job

| Field | Type | What it is |
|---|---|---|
| `organization` | string | The hiring organization's name; the bookmark's title is the job's title |
| `locations` | `{ locality, region, country }[]` | Where the job is, each part optional; never a street; at most 10 |
| `remote` | boolean | `true` when the job can be done remotely |
| `remoteAreas` | string[] | For a remote job, the countries or regions it takes applicants from; at most 10 |
| `employment` | string[] | `"full-time"`, `"part-time"`, `"contract"`, or `"internship"` |
| `salary` | `{ min, max, currency, unit }` | The pay range, each part optional: `unit` is `"hour"`, `"day"`, `"week"`, `"month"`, or `"year"` |
| `posted` | string | When it was posted, as a book's `date` |
| `validThrough` | string | When the posting closes, as an event's `start` |
| `description` | string | The start of the description, at most 2,000 characters, with its line breaks |
| `salaryReadAt` | number | When bkmrk read `salary`, in milliseconds since the Unix epoch |

## The changes

Return an object with any of these fields, or `undefined` or `null` to change
nothing. Any other field, a getter, or a value that isn't plain data (a `Map`,
a class instance, a function) makes the whole result invalid, and nothing
changes.

| Field | Type | Does |
|---|---|---|
| `addTags` | string[] | Adds tags. Each tag is trimmed, has its runs of white space collapsed to one space, and is lowercased; it has 1 to 100 characters |
| `removeTags` | string[] | Removes tags, normalized the same way. If the bookmark has the tag in that form, that tag is removed. If not, every tag it has that normalizes to that form is removed, such as a `News` another device stored |
| `title` | string | Sets the title, on one line, trimmed; at most 2,000 characters |
| `notes` | string | Sets the notes; at most 100,000 characters |
| `address` | string | Sets the address, which must be `http:` or `https:` and at most 8,192 characters. bkmrk normalizes it as it does a saved page's address, dropping a fragment directive such as `#:~:text=`, and skips all of the bookmark's changes when another bookmark has the normalized address |
| `archived` | boolean | Archives or unarchives the bookmark |
| `starred` | boolean | Stars or unstars the bookmark |
| `collection` | collection | Adds the bookmark to one collection |
| `addCollections` | collection[] | Adds the bookmark to collections |
| `removeCollections` | collection[] | Removes the bookmark from collections |
| `remove` | boolean | `true` removes the bookmark as the manager's Remove does, keeping its page text for 30 days; it can't be combined with other fields |

A tag or collection can't be both added and removed. A result can have at most
100 tags in each tag list, 20 collections in each collection list
(`collection` counts toward `addCollections`), and 10 names in a collection's
path. Rules can't set page text or change rules.

### Collections

Write a top-level collection as its name, such as `"Repos"`. Write one inside
another as the names from the top level down, such as `["Reading", "Later"]`.

- Names match ignoring case, so `"Repos"` files into an existing `repos`. When
  several collections in one place match, the exact name wins, then the
  oldest collection.
- Two names in one result that differ only in case name the same collection.
- Adding a bookmark to a collection that doesn't exist creates it, spelled as
  the rule wrote it, along with any missing collections above it. Removing a
  bookmark from one that doesn't exist does nothing.
- Collections nest at most 32 deep. In a tree merged from several devices, a
  path can end up past that. bkmrk then skips all of that bookmark's changes
  and writes the rest of the run.

### Undo

An apply is one entry in History, under the rule's name, and one Undo reverts
it. Each bookmark gets back what the rule changed, and the collections the
rule created go. Anything changed after the rule ran, such as a title you
edited, keeps its later value.

## When a rule runs

You can run any rule yourself. In the editor, Runs can also set it to run on
save or on a schedule.

### On demand

Test and Apply in the editor run the rule on a sidebar view or a saved search.
An apply is one change, which Undo reverts.

Run rule… in the manager offers every rule, and runs the one you pick on the
ticked bookmarks the view lists. With nothing ticked, it runs on every bookmark
in the list when the run starts, including those you haven't scrolled to. A
search typed over the view narrows that list (see `SEARCH-SYNTAX.md`), and so
does a saved search's stored query.

While bkmrk rebuilds its search index, a run on a search or a saved search
waits for it to finish.

### On save

The rule runs on each bookmark you save, once bkmrk has stored the page's text
or waited 10 s for it. `bookmark.text` has the text if the page gave it in
time.

The rule runs again after Update from page if the update stored page text or
details the bookmark didn't have. A new price, availability, or status counts
as new details. Changed counts alone don't: views, stars, forks, votes,
answers, comments, a post's counts, and how many ratings a rating averages.

Save all tabs and Save posts are saves too. The rule runs once over all the
bookmarks they create, right after the write. For Save all tabs with page
text, it waits until bkmrk has read the tabs or stopped trying. That run is one
change in History and has one time budget (see Stopping a whole run). A
network rule that takes more than about a second per bookmark goes over it,
changes nothing, and counts as a failure. The bookmarks stay saved, and you can
use Run rule… on them.

- Save rules run one after another, by name, and each sees the changes of the
  ones before it.
- A rule's changes never start other rules, and importing bookmarks starts no
  save rule.
- Your edits win. If you change a title, notes, address, archived flag, star,
  tag, or collection after the save, rules leave your value alone, including
  on a later Update from page. What your Undo of a rule's run put back counts
  as your edit. A collection the rule names is still created when you took
  that bookmark out of it, for the rest of the rule's changes.
- A value a rule set can be changed by rules on an update until History drops
  that change, after 90 days or sooner to save space. Then it counts as yours.
- A rule doesn't remove a bookmark you changed since the save.

### On a schedule

The rule runs hourly, every 6 hours, daily, or weekly on the bookmarks a
sidebar view or a saved search lists when the run starts.

- The first run comes one interval after you set the schedule, and each next
  run one interval after the last. Runs missed while the browser was closed
  run once when it next starts bkmrk.
- A change you make while the rule runs keeps your value.
- If the collection or saved search is deleted, or the saved search has a
  problem (such as `in:` naming no collection), the rule runs on nothing. The
  run fails and says why.

### Address changes

A new address on the same site, such as one without tracking parameters, is
written in every run. An address with another host name, such as
`www.youtube.com` in place of `m.youtube.com`, moves the bookmark to another
site:

- Test counts the moves ("1 address moves to another site") and lists each
  with both host names. Apply and Run rule… write and count them.
- A save or scheduled run leaves that bookmark as it is and writes the rest.
  The rule's line in the rules list says how many it skipped and why.

Host names that differ only in a trailing dot, or in a leading `www.` with two
or more labels after it, are one site, as for the `site:` filter:
`www.example.com` and `example.com`.

### Turning a rule on

A rule runs on a save or a schedule only while its On switch is on. New rules
start off.

A rule imported from a bkmrk export starts turned off, without network access,
whatever the file says. It keeps its trigger. A schedule on a collection or
saved search from the file uses the one the import created or matched, or All
bookmarks when it isn't in the file. An interval bkmrk doesn't offer
becomes the next longer one, or weekly.

Each run uses the code and permissions stored when it starts. If they change
before it finishes, it changes nothing. Every run that changes something is one
change in History under the rule's name, which Undo reverts.

A save or scheduled run that the browser interrupts, by stopping bkmrk or the
page rules run in, runs once more. A second interruption counts as a failure.

A save or scheduled run changes nothing and counts as a failure when it:

- fails on every bookmark;
- stops early (see Stopping a whole run);
- has too many changes to apply;
- would remove more than 50 bookmarks.

A rule's scheduled runs also remove at most 50 bookmarks in 24 hours. A run
that would go over that changes nothing, which doesn't count as a failure, and
the next run tries again.

After 3 failed runs in a row, bkmrk pauses the rule on that device. It then
runs only when you run it, until you click Resume. Changing when it runs, or
turning it off and on, leaves it paused. So does saving new code, which also
restarts the count of failures; the editor then offers Resume. The rules list
and the editor show each rule's last save or scheduled run on this device, and
why a paused rule paused.

## What a rule can use

A rule has JavaScript's standard built-ins and `console`. It has no:

- `eval` or `Function` constructor: calling it, or the constructor of any
  function, throws a `TypeError`;
- `import` of other modules;
- timers;
- `WebAssembly`;
- browser or extension APIs.

Each bookmark's run starts in a fresh JavaScript context, so nothing a rule
stores in a global or a prototype reaches the next bookmark.

`console.log`, `info`, `warn`, and `error` record lines that bkmrk shows with
the run's result.

Test and Apply each run the rule's code. A rule that reads the clock
(`Date.now()`) or `Math.random()` can make other changes on Apply than Test
showed.

### fetch

A rule has `fetch` only when you grant it the `network` permission. It can then
send anything it reads, including the bookmark, its notes, and its page text,
to any public web address. Grant it only to rules you trust with that.

A rule without the permission can still leak data through an address it sets.
If it puts words of the page text in the query, the browser sends them when you
open the bookmark, and bkmrk does when Check links checks it.

```js
const response = await fetch(address, { method: "GET", headers: { accept: "text/html" } });
```

#### Request

`address` is an `http:` or `https:` address as a string. `method`
is `GET` or `HEAD`. A request takes at most 20 headers and carries no cookies
or other credentials. In Firefox, the extension's content security policy
upgrades `http:` requests to `https:`.

#### Response

The response has `ok`, `status`, `statusText`, `url` (the address the rule
requested), `redirected` (always `false`), `text()`, and `json()`.
`headers.get(name)` and `headers.has(name)` read `content-language`,
`content-length`, `content-type`, `etag`, and `last-modified` only.

#### Failures

A refused or failed request rejects with a `TypeError` that the
rule can catch.

#### Redirects

Rules don't follow redirects. The request fails with "the server
answered with a redirect, and rules don't follow redirects", and nothing is
sent to the redirect's target. The browser doesn't tell bkmrk the redirect's
status or address, so request the final address itself.

#### Refused addresses

Rules can't reach this device or a local or private
network. These fail with a `permission` error:

- an address of any scheme but `http:` and `https:`;
- a host written as an IP address, public ones included, in any notation the
  address parser accepts;
- a name without a dot;
- a name whose last label isn't a public top-level domain, such as
  `jenkins.svc` or `kubernetes.default.svc`. bkmrk includes IANA's list, and
  checks a name in another script by its punycode form, such as `xn--p1ai` for
  `рф`;
- a name that is or ends in `localhost`, `localdomain`, `localdomain6`,
  `local`, `internal`, `arpa` (which holds `home.arpa`), `alt`, `test`,
  `example`, `invalid`, `onion`, `lan`, `home`, `corp`, `intranet`, or
  `private`, in any case and with or without trailing dots.

bkmrk checks the address as written, so a public name that resolves to a
private address isn't refused.

#### Access to all sites

When you turn on a rule's network access, the browser
asks you to give bkmrk access to all sites. With it, the rule reads any public
server's status and response. Without it, a server that doesn't allow other
origins to read its responses gives the rule an error whatever its status, so
the rule can't tell a page that is there from one that isn't. The access
doesn't change which addresses rules can fetch or how redirects fail. bkmrk
gives it up once no rule has network access, Check links is off, and no
Save all tabs is reading pages.

Firefox also asks for your consent to the data a rule can send. Without it, a
rule with network access doesn't run.

## Errors

A run that doesn't return changes ends with one of these errors. `line` and
`column` point into the rule's source when they apply.

| Kind | When |
|---|---|
| `syntax` | The source doesn't parse, or is longer than 100,000 characters |
| `export` | The module's default export isn't a function |
| `runtime` | The rule threw, its promise rejected or can never settle, or it imported a module |
| `timeout` | The rule ran longer than its CPU time, or waited longer than its wall time; bkmrk stopped it from outside, as described under Limits |
| `memory` | The rule used more than its memory or stack |
| `invalid-result` | The result isn't changes; the message names the field |
| `permission` | The rule used `fetch` without the `network` permission, or fetched an address rules can't fetch |
| `internal` | The sandbox failed; the rule may be fine |

## Limits

Each bookmark's run has these limits.

| Limit | Default |
|---|---|
| CPU time | 200 ms |
| Wall time, waits for `fetch` included | 30 s |
| Memory | 64 MiB |
| Stack | 64 KiB |
| Source | 100,000 characters |
| Result, written as JSON, before and after bkmrk normalizes it | 262,144 characters |
| Logged lines | 100 |
| Logged characters, all lines together | 16,384 |
| Requests | 10 |
| One response's body | 1,048,576 characters |
| One request | 10 s |

CPU time counts everything except the time the rule waits idle for a response.
A rule that keeps working while a request is outstanding uses CPU time.

A run that passes its CPU time, memory, or stack ends with a `timeout` or
`memory` error and keeps its logs. Some built-ins can't be interrupted, such as
`Array.prototype.includes` over an array-like object with `2 ** 53 - 1` items.
bkmrk stops a run from outside once it is 1 s past its CPU time or its wall
time. That run ends with a `timeout` error and no logs, and the next bookmark
runs in a new worker.

### Stopping a whole run

A Test, an apply, or a run on a save or a schedule stops before it reaches
every bookmark when:

- the rule times out on 3 bookmarks in a row: "The rule timed out on 3
  bookmarks in a row, so bkmrk stopped it";
- it runs longer than its time budget, 60 s plus 1 s per bookmark, at most 30
  minutes: "The rule ran longer than 260 s, its time for 200 bookmarks", or,
  for a save rule's run over a Save all tabs, "its time for the 200 tabs saved
  together";
- it's canceled, or the extension page that holds the run closes.

A stopped Test shows the results it has and says why it stopped. Any other
stopped run changes nothing.

## Where rules run

Rules run in QuickJS, in a worker inside a sandboxed page with an opaque
origin. They have no network, storage, or extension APIs. In Chrome, the page is
listed under the manifest's `sandbox` key. In Firefox, the background embeds it
in a frame with `sandbox="allow-scripts"`.

The page's content security policy blocks the network, and its workers inherit
that policy and the opaque origin. The browser keeps the page from loading
another site. If the page loads a second time, bkmrk drops it and fails the run
in it. Code that escaped QuickJS would still have to get past the worker, the
page's policy, and the checks the background makes on everything the page
sends.

## Examples

Each example is a whole rule. `packages/rules/src/examples.test.ts` runs them
all.

### Tag by site

```js
const SITES = { "github.com": "code", "news.ycombinator.com": "news", "www.youtube.com": "video" };

export default (bookmark) => {
  const tag = SITES[bookmark.hostname];
  if (tag) return { addTags: [tag] };
};
```

### Tag by keyword

```js
const KEYWORDS = { recipe: ["recipe", "ingredients"], travel: ["itinerary", "flight"] };

export default (bookmark) => {
  const words = (bookmark.title + " " + bookmark.text).toLowerCase();
  const tags = Object.keys(KEYWORDS).filter((tag) => KEYWORDS[tag].some((word) => words.includes(word)));
  return { addTags: tags };
};
```

### Add to a collection by site

```js
export default (bookmark) => {
  if (bookmark.hostname.endsWith("docs.python.org") || bookmark.pathname.startsWith("/docs/")) {
    return { collection: ["Reference", "Docs"] };
  }
};
```

### Strip tracking parameters

```js
const TRACKING = /^(utm_[a-z]+|fbclid|gclid|mc_eid)$/;

export default (bookmark) => {
  const kept = bookmark.params.filter(([name]) => !TRACKING.test(name));
  if (kept.length === bookmark.params.length) return;
  const query = kept.map(([name, value]) => encodeURIComponent(name) + "=" + encodeURIComponent(value)).join("&");
  return { address: bookmark.origin + bookmark.pathname + (query ? "?" + query : "") + bookmark.hash };
};
```

### Estimate reading time

```js
const WORDS_PER_MINUTE = 225;

export default (bookmark) => {
  const words = bookmark.text.split(/\s+/).filter(Boolean).length;
  if (words === 0) return;
  const minutes = Math.max(1, Math.round(words / WORDS_PER_MINUTE));
  const stale = bookmark.tags.filter((tag) => /^\d+-min$/.test(tag) && tag !== minutes + "-min");
  return { addTags: [minutes + "-min"], removeTags: stale };
};
```

### Archive when older than N days

```js
const DAYS = 90;

export default (bookmark) => {
  if (!bookmark.archived && Date.now() - bookmark.savedAt > DAYS * 24 * 60 * 60 * 1000) {
    return { archived: true };
  }
};
```

### Tag by page language (needs `network`)

```js
export default async (bookmark) => {
  const response = await fetch(bookmark.address, { method: "HEAD" });
  const language = response.headers.get("content-language");
  if (language) return { addTags: ["lang:" + language.split(",")[0].trim().toLowerCase()] };
};
```
