---
title: Import and export
description: What each importer reads and keeps, what each export writes, and the limits on one import.
---

Both are under **Import and export** in **Settings**. bkmrk reads the file you import on this device and doesn't upload it.

## Import

To bring in your browser's own bookmarks, click **Import from this browser**. The browser asks you to let bkmrk read them, and bkmrk gives up that permission when it's done.

To import a file:

1. Click **Choose a file**, or drop one where it says **Drop a file here**. bkmrk detects the format. If it's wrong, change it in **Format**.
2. In **Into**, pick a collection for the file's folders, or leave them at the **Top level**.
3. Check the preview. It counts the bookmarks that are **New**, the ones that get **Updated with tags, collections, or a star**, the ones **Already saved**, and the entries it skips.
4. Click the import button, such as "Import 42 bookmarks". Nothing changes until you do.

**Undo** reverses the whole import. If you leave Settings or reload the page before you click the import button, you'll need to choose the file again. Once an import starts saving bookmarks, it finishes even if you leave.

### What every import does

- **Bookmarks you already have.** They get the file's tags and collections, and its star. Their title, notes, saved time, page text, and archived state stay as they are. A bookmark without details takes the file's.
- **Folders** become collections. A folder with the same name as a collection you have goes into that collection. Folders more than 32 deep merge into their parent.
- **Tags** become lowercase. bkmrk drops a tag it can't store, such as one over 100 characters, and counts it.
- **Repeats.** Entries with the same address become one bookmark with all their tags and folders.
- **Addresses.** bkmrk skips anything that isn't an `http:` or `https:` address, such as `javascript:` or `file:`.
- **Saved time.** Each bookmark keeps its date from the file. Without one, it gets the time of the import.
- **Rules and saved searches** in a bkmrk export come in too. Rules start turned off and without network access, whatever the file says. An import doesn't run your save rules.

### Formats

| Format | From | Kept | Not imported |
|---|---|---|---|
| Bookmark file (HTML) | Chrome, Firefox, Safari, Pinboard, Raindrop, and bkmrk's own HTML export | Address, title, the date added, tags (`TAGS`), notes (`<DD>`), and folders. Pinboard's unread flag and Safari's Reading List add the tag `toread`; Raindrop's favorites import starred | Icons, keywords, the last-modified date, Pinboard's private flag, Raindrop's cover images, separators |
| Pocket (HTML) | Pocket's `ril_export.html` | Address, title, the date added, tags; "Read Archive" imports archived | |
| Pocket (CSV) | One `part_000000.csv` from Pocket's export | Address, title, the date added, tags; `archive` imports archived | `cursor`, and highlights (`annotations/*.json`) |
| Raindrop (CSV) | Raindrop's CSV export | Address, title, notes with highlights after them, folders, tags, the date created; favorites import starred | `id`, `excerpt`, `cover` |
| Pinboard (JSON) | Pinboard's JSON export | Address, title (`description`), notes (`extended`), the date, tags; `toread` adds the tag `toread` | `shared`, `hash`, `meta`; Pinboard's XML export isn't read |
| bkmrk export (JSON) | bkmrk's JSON export | Everything in the export: bookmarks, collections, saved searches, rules, page text when included, and [details](/details/) | When each bookmark last changed, and your [post sites](/posts/#picking-a-post) |

Raindrop's top-level `Unsorted` folder imports as no collection. A title that only repeats the address imports as no title.

From a bkmrk export, bkmrk skips a saved search whose name you already use, and a rule with the same name and code as one of yours. A rule or saved search that ran on a collection that isn't in the file runs on All bookmarks instead.

## Export

**JSON** writes your bookmarks, collections, saved searches, and rules, with [details](/details/) and your [post sites](/posts/#picking-a-post). Turn on **Page text in JSON** to include page text. Use it to move your library to another browser with bkmrk.

**HTML** writes a bookmark file other browsers can import, with folders, tags, and notes. Archived bookmarks go in a folder named Archived. It doesn't include page text, details, saved searches, or rules.

Neither one includes removed bookmarks, History, icons, or thumbnails. [Automatic backups](/backups/) are JSON exports with page text.

## Limits

bkmrk refuses a file past any of these limits and says which one:

| What | Limit |
|---|---|
| File size | 256 MB, except bkmrk's own JSON export, which can be any size |
| Bookmarks | 250,000, counting entries the import skips |
| Folders | 250,000 |
| Rules | 10,000 |
| Saved searches | 10,000 |
| One bookmark | 8 MB |

A CSV file keeps its first 256 columns, and a Raindrop `folder` cell its first 1,024 names. In an HTML file, links in lists more than 1,024 deep go into the folder at that depth.

bkmrk also refuses a JSON export from a newer version of bkmrk than yours.
