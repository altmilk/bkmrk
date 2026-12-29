# Import and export formats

What each importer reads and each exporter writes, field by field. The parsers
are in `packages/core/src/import-*.ts` and the writers in `export-*.ts`.
`planImport` (`import-plan.ts`) turns what a parser reads into changes. The
fixtures in `packages/core/fixtures/import/` copy the structure of the exports
named below with invented bookmarks.

## What every import does

| Step | Rule |
|---|---|
| Address | `normalizeAddress`. Entries skipped: "not a web address" for a scheme other than http or https (`javascript:`, `place:`, `chrome:`, `file:`, `data:`), "not an address" for text that isn't one, and "unreadable" for an entry without an `href` or `url`. |
| Repeats in the file | Entries with one normalized address merge into the first. It keeps its title, notes, saved time, archived flag, and page text. It gains the others' tags and folders, and a star if any has one. |
| Already saved | A live bookmark at the address gains the entry's tags, collections, and star. Its title, notes, saved time, archived flag, page text, and any star it has stay. |
| Folders | Folders become collections below the chosen collection, or at the top level. A collection whose name matches, ignoring case, is reused. Empty folders become empty collections. An empty name becomes "Untitled folder"; a name over 200 characters is cut. |
| Depth | Collections nest at most 32 deep (`MAX_COLLECTION_DEPTH`), counted from the top level. A folder deeper than that merges into its ancestor at the limit, with its bookmarks and folders. The preview says "N folders too deeply nested were merged into their parent folder." |
| What it writes | Bookmarks, collections, saved searches, and rules. A file without bookmarks still imports the rest, and the button says what ("Import 3 saved searches, 1 rule and 1 collection"). |
| Rules | Imported rules arrive off. Save rules don't run on imported bookmarks. |
| Tags | `normalizeTag`: lowercase, whitespace collapsed. A tag that can't be stored (empty after trimming, over 100 characters, control characters) is dropped and counted. |
| Saved time | The file's time. An entry without one, or with one more than a day ahead, gets the import's time and counts as undated. |
| History | One log group, whose entries carry `imported` (the source), shown as "Imported N bookmarks from …". One Undo removes everything the import created and takes back the tags and collections it added. |

## Limits

A file is untrusted input, so each import reads at most:

| What | Limit | Past it |
|---|---|---|
| File size | 256 MB; a bkmrk JSON export has no limit | "The file is larger than 256 MB, the most bkmrk can import at once." |
| Bookmarks | 250,000, counting entries the import later skips | "The file has more than 250,000 bookmarks, the most bkmrk can import at once." |
| Folders | 250,000, merged ones included | "The file has more than 250,000 folders, …" |
| Rules | 10,000 | "The file has more than 10,000 rules, …" |
| Saved searches | 10,000 | "The file has more than 10,000 saved searches, …" |
| What the page and the background hold | 256 Mi UTF-16 code units of addresses, titles, notes, tags, folder names, rule code, and saved searches' names and queries; page text doesn't count | "The file has more than bkmrk can import at once." |
| One bookmark | 8 Mi UTF-16 code units | "A bookmark in the file is larger than 8 MB, the most bkmrk can import for one." |
| CSV | 256 columns; a Raindrop `folder` cell's first 1,024 names | later columns and names are dropped |
| HTML | lists 1,024 deep | a deeper list's contents count as the list's at that depth |
| JSON | as many objects, arrays, and commas as the limits above allow, counted before the file is parsed | the bookmarks message for objects, the "has more than bkmrk can import" message for the rest |

Parsing, planning, and undoing take time linear in the file's size and the
library's.

- The page reads the file in a worker, which Cancel ends at once. The worker
  reads a bkmrk JSON export a piece at a time (`BkmrkJsonReader`), and other
  formats whole.
- The page sends what it read in messages of at most 1,000 entries and about
  4 Mi code units. The background stages each message's page text in the
  database before it asks for the next, so a large bkmrk export never sits in
  memory whole.
- The background prepares 2,000 bookmarks a turn between its other tasks. It
  plans and writes the import in one transaction, 200 bookmarks at a time.

## Netscape bookmark file (HTML)

Format `html`. A tokenizer (`html-tokens.ts`) reads the file as text and never builds a document.

| Element or attribute | Becomes |
|---|---|
| `<A HREF>` | address |
| link text | title, whitespace collapsed; Pinboard's `[no title]` and a title equal to the address become no title |
| `ADD_DATE` | saved time: seconds, milliseconds, or microseconds, told apart by size |
| `TAGS` | tags, split on commas |
| `DATA-BKMRK-TAGS` (bkmrk's export) | tags, a JSON array of strings, read instead of `TAGS` |
| `DATA-BKMRK-TITLE`, `DATA-BKMRK-NOTES` (bkmrk's export) | the exact title and notes, read instead of the link text and `<DD>` |
| `<DD>` after a link | notes; several `<DD>`s join with a blank line |
| `<H3>` + `<DL>` | folder |
| `<H3 PERSONAL_TOOLBAR_FOLDER>`, `<H3 UNFILED_BOOKMARKS_FOLDER>` | a browser root: its links import in no folder, its folders at the top level |
| Safari's top-level `Favorites`, `Favourites`, `Bookmarks Menu`, `Reading List`, `id="BookmarksBar"`, `id="com.apple.ReadingList"` | a browser root; Reading List links get the tag `toread` |
| `TOREAD="1"` (Pinboard) | tag `toread` |
| `DATA-IMPORTANT="true"` (Raindrop) | starred |
| `DATA-BKMRK-STARRED="true"` (bkmrk's export) | starred |
| Raindrop's top-level `Unsorted` folder | no folder |
| `<H3 DATA-BKMRK="archived">` (bkmrk's export) | its links import archived, its folders as if at the top level |
| `LAST_MODIFIED`, `ICON`, `ICON_URI`, `SHORTCUTURL`, `PRIVATE`, `DATA-COVER`, `<HR>` | not imported |

Numeric entities decode, and so do the named ones browsers write. `&amp`,
`&lt`, `&gt`, `&quot`, `&nbsp`, `&copy`, and `&reg` decode without a semicolon
too, except before a letter, digit, or `=`, so `?a=1&copy=2` in an address
stays.

History names the file's source. `TOREAD` or `PRIVATE` attributes, or "Pinboard"
in `<TITLE>`, mean Pinboard. `DATA-COVER` or `DATA-IMPORTANT`, or "Raindrop" in
`<TITLE>`, mean Raindrop.

| Writer | Checked against | Fixture |
|---|---|---|
| Chrome, Chromium | `chrome/browser/bookmarks/bookmark_html_writer.cc` at Chromium `9534c58243d1` and its golden files `chrome/test/data/bookmark_html_writer/`. CRLF lines, `ADD_DATE` in seconds, no `TAGS` or `<DD>`; "Other bookmarks" and "Mobile bookmarks" contents at the root. | `chrome.html` |
| Firefox | `toolkit/components/places/BookmarkHTMLUtils.sys.mjs` at `ac1fc4756876`, and a real 2023 export. LF lines, sorted `TAGS`, toolbar and unfiled flags, `<HR>` with the next entry on its line, `place:` addresses. Addresses escape `&` as `&amp;`, or leave it raw in exports from before Bug 2071645. | `firefox.html` |
| Safari | No source. Chromium's Safari import fixture and two real exports (2025 "Export Browsing Data" and the older File > Export). No dates, no root `<DL>`, `<H3 FOLDED>`. | `safari.html` |
| Pinboard | Real exports from 2022 and May 2026. `PRIVATE`/`TOREAD` as `"0"`/`"1"` (2022) or `""`/`"1"` (2026); unread items also carry a `toread` tag; `</DL></p>`. | `pinboard.html` |
| Raindrop | Real exports (2020, 2024, 2026). `DATA-COVER`, `DATA-IMPORTANT`, `TAGS`, `<DD>` notes. | `raindrop.html` |

Not verified: Edge's export (no source, no sample); where Raindrop puts
highlights in its HTML; whether `DATA-IMPORTANT` is Raindrop's favorite flag.

## Pocket HTML (`ril_export.html`)

Format `pocket-html`. `<h1>Unread</h1>` and `<h1>Read Archive</h1>` headings
over `<ul>` lists of `<a href time_added tags>`. `href` is the address,
`time_added` the saved time in seconds, and `tags` splits on commas. Links after
"Read Archive" import archived. A title equal to the address becomes no title.
Checked against two real exports (brace-client, wallabag's fixture).

## Pocket CSV

Format `pocket-csv`, one `part_000000.csv` of the export's zip at a time.

| Column | Becomes |
|---|---|
| `url` (required) | address |
| `title` | title; one equal to the address becomes no title |
| `time_added` | saved time, seconds |
| `tags` | tags, split on `\|` |
| `status` | `archive` imports archived; `unread` doesn't |
| `cursor` | not imported |

Columns are found by name, so exports with and without `cursor` read the same.
Highlights (`annotations/*.json`) aren't imported.

Checked against Pocket's server source
(`Pocket/pocket-monorepo` at `5e5268fd92e9`,
`servers/account-data-deleter/src/dataService/listDataExportService.ts`) and
two exports in other projects' tests. Not verified: a real export with several
tags on one item or the `cursor` column.

## Raindrop CSV

Format `raindrop-csv`.

| Column | Becomes |
|---|---|
| `url` (required) | address |
| `title` | title |
| `note`, `highlights` | notes: the note, then the highlights after a blank line |
| `folder` | folder path, names separated by `/`; `Unsorted` is no folder |
| `tags` | tags, split on commas |
| `created` | saved time, ISO 8601 |
| `favorite` | `true` stars the bookmark |
| `id`, `excerpt`, `cover` | not imported |

Checked against a real export from August 2026 and Raindrop's import help
(help.raindrop.io/import), which writes nested folders as
`a/b/c`. Not verified: how the export writes nested collections and the
`highlights` column's inner format.

## Pinboard JSON

Format `pinboard-json`. An array of posts.

| Field | Becomes |
|---|---|
| `href` (required) | address |
| `description` | title |
| `extended` | notes |
| `time` | saved time, ISO 8601 |
| `tags` | tags, split on whitespace |
| `toread` | `yes` adds the tag `toread`, as Pinboard's HTML export does |
| `shared`, `hash`, `meta` | not imported |

Pinboard's XML export isn't read. Checked against Pinboard's API documentation
(pinboard.in/api) and a real 2022 export. Not verified: the export page itself,
which needs an account.

## The browser's bookmarks

Format `browser`. Import from this browser asks for the optional `bookmarks`
permission in the click, reads `bookmarks.getTree()`, and removes the permission
before it plans the import. The background also removes it when the import's
port closes and when it starts, so a page that closed or crashed leaves no
grant.

The tree's roots import as the top level: their links go in no collection, and
their folders become top-level collections. The roots are Chrome's Bookmarks
bar, Other bookmarks, and Mobile bookmarks, and Firefox's menu, toolbar, other,
and mobile folders. `url` is the address, `title` the title, and `dateAdded` the
saved time. Separators are skipped.

## bkmrk JSON export

Format `bkmrk-json`, written by `exportJson`:

```json
{ "format": "bkmrk", "version": 2, "exportedAt": "2026-11-27T12:00:00.000Z", "pageText": false,
  "collections": [{ "id": "c1", "name": "Work", "parent": null }],
  "bookmarks": [{ "address": "https://example.com/", "title": "…", "notes": "…", "tags": ["a"],
                  "collections": ["c1"], "archived": false, "starred": false, "savedAt": "…", "changedAt": "…", "text": "…",
                  "details": { "type": "recipe", "name": "…", "ingredients": ["…"], "steps": ["…"] } }],
  "searches": [{ "id": "s1", "name": "Work news", "query": "news -tag:old", "view": { "type": "collection", "id": "c1" } }],
  "rules": [{ "name": "…", "code": "…", "trigger": { "type": "schedule", "everyMinutes": 60, "view": { "type": "saved", "id": "s1" } },
              "enabled": true, "permissions": ["network"] }],
  "patterns": [{ "host": "x.com", "pattern": { "path": [{ "tag": "article", "attributes": [["data-testid", "tweet"]] }] }, "taught": 1795924132380 }] }
```

| Field | Written | Read |
|---|---|---|
| `collections` | every live collection, parents first; `parent` is the collection it shows under (`collectionParents`), so no chain is deeper than 32 | folder paths through `parent`; a missing parent or a loop puts a collection at the top level |
| `bookmarks[].collections` | ids of live collections | the paths of those ids |
| `savedAt`, `changedAt` | ISO 8601 | `savedAt` is the saved time; `changedAt` isn't imported |
| `text` | page text, only when the export includes it | page text of a new bookmark |
| `details` | the bookmark's details as stored, when it has any | details of a new bookmark, or of one in the library without details, under the same checks and caps as a page's; details that don't read are left out, and a bookmark that has details keeps them |
| `searches` | every live saved search: its id, name, query as typed, and the view it searches in (`all`, `starred`, `unfiled`, `archived`, a `tag`, or a `collection` by id) | created, unless a live saved search has the name, ignoring case; a `collection` view names the collection its id's folder became; an invalid query or view makes the saved search unreadable |
| `rules` | every live rule with its `trigger` (`manual`, `save`, or `schedule` with `everyMinutes` and the `view` it runs on: a view as `searches` writes it, or `saved` with a saved search's id), `enabled`, and `permissions` | created off and without permissions, whatever the file says, with the trigger kept; skipped when a live rule has the same name and code. A schedule's `collection` names the collection its id's folder became, and its `saved` the saved search the import created or the live one with that name. An `everyMinutes` other than 60, 360, 1,440, or 10,080 becomes the next longer of those, or 10,080, and the preview counts it |
| `patterns` | each site the user taught what a post looks like (Pick a post): its host, the pattern (the post's block and its parents as tag names, roles, and attributes that name a kind of element), and when, in milliseconds since the Unix epoch | not imported |

A view that names a collection or saved search the file doesn't hold becomes All
bookmarks. The preview says "N rules or saved searches use a collection or
saved search that isn't in the file. They will use All bookmarks instead."

Automatic backups are this export with page text. Neither this format nor the
HTML one holds deleted records, the history, the search index, icons, or
thumbnails.

The reader takes the top-level fields in any order, but a file larger than 256 MB
must list `collections` before `bookmarks`, as `exportJson` does. Otherwise the
preview says "The file's bookmarks come before its collections. bkmrk can only
read files like this up to 256 MB."

A `version` above 2 is refused ("The file comes from a newer version of
bkmrk."). Version 1 imports too. It has no `searches`, and its schedules name no
view, so they run on All bookmarks.

## bkmrk HTML export

`exportHtml` writes a Netscape bookmark file in Chrome's layout with LF lines.
Page text, details, saved searches, and rules aren't written. Times are whole
seconds.

- **Collections.** Each live collection is an `<H3 ADD_DATE LAST_MODIFIED>`
  folder, nested as the collections show (`collectionParents`, at most 32 deep).
  A bookmark in several collections appears in each folder, and one in none at
  the top level. Archived bookmarks go in a top-level
  `<H3 DATA-BKMRK="archived">Archived</H3>` that repeats their folders.
- **Links.** Each carries `HREF`, `ADD_DATE` (saved), `LAST_MODIFIED` (last
  change), and `TAGS`, with notes in a `<DD>`. A starred link carries
  `DATA-BKMRK-STARRED="true"`.
- **Escapes.** `&`, `<`, `>`, and `"` in text and attributes, and carriage
  returns and line feeds in attributes.

Some values wouldn't read back exactly from a plain bookmark file, so a link
also carries:

| Attribute | When |
|---|---|
| `DATA-BKMRK-TAGS`, a JSON array | a tag holds a comma, or `TAGS` wouldn't read back as the tags |
| `DATA-BKMRK-TITLE` | the title equals the address or is `[no title]`, which a plain file reads as no title, or otherwise wouldn't read back |
| `DATA-BKMRK-NOTES` | the notes have leading or trailing white space or carriage returns, or otherwise wouldn't read back |

By their source, Chromium's importer
(`components/user_data_importer/content/content_bookmark_parser_utils.cc`)
reads folders, links, and `ADD_DATE`, and ignores `TAGS` and `<DD>`. Firefox's
also reads `TAGS`. Not verified: importing an export into Chrome, Firefox, or
Safari.
