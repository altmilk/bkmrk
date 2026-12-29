# Search syntax

Type words to search titles, addresses, notes, tags, and page text, and
filters to narrow the list. A search covers the view you're in: in a
collection, it finds only that collection's bookmarks.

`parseQuery` (`packages/core/src/query.ts`) parses a query, and `renderQuery`
writes it back as canonical text that parses to the same nodes. `compileQuery`
and `searchPlan` turn it into a `Filter`. The page's address holds the query as
typed (`q=`).

The field shows the filters at the start of the query as tokens. A token is a
filter on its own: a key with a value, no `OR` beside it, and outside
parentheses. A space after a filter, a paste, a chosen suggestion, and leaving
the field turn the filters before the cursor into tokens. The query's text
stays as typed, so the address, Back, and a reload show the same query.
Backspace at the start of the text, or the Left arrow, moves to the last token.
On a token, the arrows move between tokens, Backspace and Delete remove it, and
Enter or F2 puts it back into the text to edit. A paste turns line breaks into
spaces.

## Words

| Example | Matches |
|---|---|
| `sourdough rye` | bookmarks with both words |
| `"rye flour"` | quotes group words into one term; it matches each of them |
| `-soup` | bookmarks without the word `soup` |

A plain word at the end of the query also matches longer words it starts: `rye`
finds `ryegrass`. Every other word matches whole.

The best matches come first. A query with only filters, negated words, or words
inside `OR` lists the newest saved first.

Search reads the first 4,000 characters and the first 64 distinct words, and a
line above the list says when it cut your query. A word that splits into
several, such as `well-known` or a run of Chinese or Japanese text, counts each
part.

## Filters

| Filter | Example | Matches |
|---|---|---|
| `tag:` | `tag:"to read"` | bookmarks with the tag |
| `in:` | `in:Work/Projects` | bookmarks in a collection with that name, or in a collection inside it |
| `collection:` | `collection:Work` | the same as `in:` |
| `site:` | `site:example.com` | bookmarks from the site or any site under it (`news.example.com`) |
| `before:` | `before:2025-01-31` | saved before the start of the day, month (`2025-01`), or year (`2025`) |
| `after:` | `after:2025-01` | saved on or after the start of the day, month, or year |
| `on:` | `on:2025-03-14` | saved during the day, month, or year |
| `changed:` | `changed:2025` | changed during the day, month, or year |
| `is:archived` | `is:archived` | archived bookmarks |
| `is:starred` | `is:starred` | starred bookmarks |
| `is:unfiled` | `is:unfiled` | bookmarks in no collection |
| `is:broken` | `is:broken` | bookmarks whose links this browser's link checks found broken |
| `is:moved` | `is:moved` | bookmarks whose links this browser's link checks found moved to another page |
| `has:text` | `has:text` | bookmarks with saved page text |
| `has:notes` | `has:notes` | bookmarks with notes |
| `has:tags` | `has:tags` | bookmarks with at least one tag |
| `has:details` | `has:details` | bookmarks with [page details](/details/) of any type |
| `type:` | `type:recipe` | bookmarks with details of that type |
| `kind:` | `kind:video` | a wider group of types |
| `by:` | `by:@wren` | bookmarks by that author, channel, owner, or handle |
| `price:` | `price:<50` | products whose price compares: `<`, `<=`, `>`, `>=`, or none for equal |
| `rating:` | `rating:>=4` | recipes, products, books, movies, places, and apps whose rating, out of 5, compares |

Values ignore case. A value with spaces goes in quotes: `tag:"to read"`. Inside
quotes, `\"` is a quote and `\\` a backslash. A key the syntax doesn't know
(`foo:bar`) is a word.

- **Collections.** When several collections have the name, `in:` matches all of
  them. A path matches from its end: `Work/Projects` is a `Projects` collection
  inside a `Work` collection. Write a slash inside a name as `\/` and a
  backslash as `\\` (`in:AC\/DC`). Suggestions do that for you.
- **Sites.** `site:` also takes an address (`site:https://www.example.com/a`).
  It ignores a trailing dot, and a leading `www.` when two labels follow it. A
  site of one label (`localhost`, `com`) matches only that site, not the sites
  under it.
- **Dates.** Dates are local time and take `-` or `/` between their parts.
  `7d`, `2w`, `3m`, and `1y` count back from now in days, weeks, months, and
  years: `before:30d` lists what you saved more than 30 days ago, and `after:7d`
  and `changed:7d` what you saved or changed in the last 7 days. `on:` takes no
  relative date.
- **Types.** `type:` takes `recipe`, `product`, `article`, `post`, `video`,
  `repository` (or `repo`), `snippet` (or `gist`, `paste`), `paper`, `question`
  (or `qa`), `discussion` (or `thread`), `book`, `movie` (or `film`, `tv`),
  `podcast`, `music`, `event`, `place`, `app`, and `job`. `movie` and its other
  names list movies, series, and episodes alike.
- **Kinds.** `kind:article` lists articles and papers, `kind:discussion`
  discussions and questions, `kind:video` videos and movies, and `kind:media`
  videos, movies, podcasts, and music. Any other type, by any of its
  names, lists what `type:` lists.
- **Authors.** `by:` matches a whole handle or name, ignoring case, accents, and
  a leading `@`. It reads the author of a post, article, recipe, paper, or book,
  the asker of a question, the opening post's author in a discussion, a video's
  channel, the owner of a repository or snippet, a movie's director, a podcast's
  host, music's artist, an event's organizer, an app's developer or publisher,
  and a job's employer. A Mastodon handle from another instance matches with or
  without its `@instance`. For papers and books, `by:"Ana Ferro"` and
  `by:"Ferro, Ana"` find the same author.
- **Prices and ratings.** `price:` compares a product's lowest price as a number,
  in whatever currency the page used, and takes a sign (`price:<$50`). `rating:`
  scales a book's, movie's, place's, or app's rating to 5, so 91 of 100 counts
  as 4.55.
- **Link status.** `is:broken` and `is:moved` read what Check links found on this
  device, and find nothing on a device that never checked. A saved search with
  `is:broken` can list other bookmarks on another device.
- **Archived bookmarks.** The All, Starred, collection, and tag views leave
  archived bookmarks out. `is:archived` anywhere in the query brings them in:
  `in:Work is:archived` lists the archived bookmarks in Work, and
  `is:archived OR tag:recipe` every archived bookmark and every recipe.
  `-is:archived` keeps them out.

Words also search page details:

| Type | Fields words match |
|---|---|
| Recipe | name, authors, ingredients, steps and their sections, cuisine, category, keywords |
| Product | name, brand |
| Article | headline, authors, site, section |
| Post | author, text, quoted post |
| Video | channel |
| Repository | owner, name, description, language, topics |
| Snippet | owner, description, files' names and languages |
| Paper | title, authors, venue, DOI, arXiv id |
| Question | asker, tags, text, the answer's author |
| Discussion | author, forum, tags, opening post, linked site |
| Book | authors, publisher, series, genres, ISBN |
| Movie | series, directors, cast, genres |
| Podcast | show, hosts |
| Music | artists, album, label, genres, track names |
| Event | venue, city, organizer, performers |
| Place | street, city, region, cuisines |
| App | developer, publisher, platforms, category, genres |
| Job | employer, places, remote areas |

Paste a DOI (`10.5555/x`, `doi:10.5555/x`, or a `doi.org` address) or an arXiv
id (`arXiv:1706.03762` or `1706.03762v5`) to find its paper.

## Combining

| Example | Matches |
|---|---|
| `tag:recipe site:example.com` | both filters: everything typed must match |
| `-tag:done` | a leading `-` negates any word, filter, or group |
| `tag:a OR tag:b` | either one; `OR` is uppercase |
| `tag:a OR tag:b kite` | `OR` binds tighter than the spaces around it: `(tag:a OR tag:b) kite` |
| `(tag:recipe OR tag:home) -soup` | parentheses group, up to 8 deep |

## Problems

When a filter's value makes no sense, bkmrk marks its token, leaves it out, and
runs the rest of the query. A line above the list says why, and adds "Ignored
for now.":

- `before: expects a date like 2025-01-31` (and the same for `after:`, `on:`, `changed:`)
- `site: expects a site like example.com`
- `is: expects archived, starred, unfiled, broken, or moved`
- `has: expects text, notes, tags, or details`
- `type: expects article, product, recipe, post, video, repository, snippet, paper, question, discussion, book, movie, podcast, music, event, place, app, or job`
- `kind: expects article, discussion, video, media, or a type like recipe`
- `by: expects a name or a handle`
- `price: expects a number like <50 or >=100` (and `rating: expects a number like >=4`)

Two other problems:

- `No collection named “Garage”`: `in:Garage` matches nothing.
- `Search uses the first 64 words.` (and `the first 4,000 characters.`, and
  `the first 200 words and filters.`): the rest of the query is left out.

A search with a problem can list more than you meant, so actions on the whole
list wait until you fix it: Open all, Copy list, and Run rule… with nothing
ticked, and a saved search's Open all and Markdown items in the sidebar. You can
still act on ticked rows and single bookmarks.

A half-typed query isn't a problem. A lone `-`, `"`, or `(`, a trailing `OR`,
and a key with no value (`tag:`) are left out until they have something to
match.

## Saved searches

Save search keeps the query and the view it narrows under a name. It lists in
the sidebar under Saved searches with its number of matches, and its address is
`?view=saved&f=<id>`. Two saved searches can't have the same name, ignoring
case. Undo and redo skip a change that would give them one.

Type in a saved search to narrow it further. The field then offers Update, which
adds what you typed to the stored query, and Save as new, which stores both as
another saved search and never replaces one.

Every word of a saved query matches whole, so a saved search can list fewer
bookmarks than the search you typed.

A saved search stores collection names as text. After you rename a collection,
`in:` with the old name shows the `No collection named` problem. If the
collection a search was saved in is deleted, or no bookmark has its tag
anymore, a note says so and offers to make it search all bookmarks.

Select all and the bulk actions cover everything the saved search lists. Text you
type on top doesn't narrow them, because ticks stay while the search changes.

### Rules on a search

With nothing ticked, Run rule… runs a rule on every bookmark the list shows for
the view and the typed query. A rule's Test and its schedule can run on a saved
search, as it is when they run. If the saved search is deleted or has a problem,
the rule runs on nothing, and a schedule counts that as a failed run (see
`RULE-API.md`).

## Suggestions

Type a key such as `tag:`, `in:`, `site:`, `is:`, `has:`, `type:`, or `kind:` to
see its values. Plain words open no suggestions, so the arrow keys keep moving to
the list.

Press Ctrl+Space or Alt+Down to list the keys, or the ones that start with what
you typed. The Filter keys button at the field's end lists them all.

| Key | Matches | Example |
|---|---|---|
| `tag:` | has the tag | `tag:baking` |
| `in:` | in a collection | `in:Work/Research` |
| `site:` | from a site | `site:sqlite.org` |
| `type:` | article, product, recipe, post, video, repository, snippet, paper, question, discussion, book, movie, podcast, music, event, place, app, job | `type:recipe` |
| `kind:` | a wider group: article, discussion, video, media | `kind:video` |
| `is:` | starred, archived, unfiled, broken, moved | `is:starred` |
| `has:` | text, notes, tags, details | `has:notes` |
| `before:` | saved before a day, month, or year | `before:2026-11` |
| `after:` | saved since, or 7d, 2w, 3m, 1y ago | `after:2w` |
| `on:` | saved in a day, month, or year | `on:2026-11-27` |
| `changed:` | changed since | `changed:7d` |
| `by:` | author or handle | `by:@maraokafor` |
| `price:` | a product's price | `price:<50` |
| `rating:` | a rating out of 5 | `rating:>4.5` |

## Summary

The summary counts the matches by month saved (in local time), by site, and by
type of details. Click a month to add `on:` with that month, or a type to add
`type:`. A site's count includes the sites under it, as `site:` does.
