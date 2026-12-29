---
title: Copy as Markdown
description: Copy one bookmark, the selected ones, or a whole list as one Markdown document, or download it as a file.
---

Copy puts bookmarks on the clipboard as one Markdown document, ready to paste into notes, a document, or a chat. It can include their notes, tags, details, and saved page text. bkmrk doesn't send it anywhere.

## What it copies

- One bookmark: click **Copy** in its pane or in the reader.
- Selected bookmarks: click **Copy** in the selection bar.
- A whole list: choose **Copy list** in the **More** menu above the list, or in the menu of a collection, a tag, or a saved search in the sidebar. The one above the list copies only the selected bookmarks when you have some selected.

With focus in the list or the reader, <kbd>C</kbd> copies, <kbd>Shift</kbd>+<kbd>C</kbd> opens the options, and <kbd>D</kbd> downloads the document. <kbd>A</kbd> copies only the addresses.

**Copy** uses the options you chose last. **Download** saves the document as `bkmrk-YYYY-MM-DD.md` in your downloads folder.

## The preview

Choose **Options…** or <kbd>Shift</kbd>-click **Copy** to see the document before you copy it, with its size in characters and about how many tokens an AI assistant would count. The preview updates as you change the options. A long document shows only its start, but **Copy** takes all of it.

The preview opens by itself for more than 50 bookmarks or a very long document. Over 5,000,000 characters is too much for the clipboard, so you can only download it.

If your search has a problem, **Copy list** waits until you fix it.

## Options

bkmrk remembers these on this device.

- **Text** is the saved page text: **None**, **Excerpt** (about the first 1,500 characters), or **Full**.
- **Include** adds **Details**, **Notes**, **Tags**, **Collections**, **Saved date**, and **Counts**. Details, notes, and tags are on until you turn them off. **Counts** are numbers such as a post's likes, a repository's stars, or a book's rating.
- **Layout** is **Sections**, with a section for each bookmark, or **Links**, with one line for each. When every bookmark is a post, **One line each** puts each post's handle, day, text, and link on a line, and cuts the text near 500 characters.

For one recipe, **Layout** also offers **Cooklang**. See [Recipe exports](/details/#recipe-exports).

## The document

````markdown
# 2 bookmarks from bkmrk · Collection: Reading · 2026-11-28

## Announcing Rust 1.80

<https://blog.rust-lang.org/2024/07/25/Rust-1.80.0.html>

blog.rust-lang.org · tags: release, rust

> Read the LazyCell part.

```text
The Rust team is happy to announce a new version of Rust, 1.80.0. …
```

## Sourdough starter

<https://example.com/sourdough>

example.com
````

Each bookmark gets its title, link, site, and tags, then its notes as a quote, its [details](/details/), and its page text in a code block. When a video's description or a paper's abstract is also its page text, it appears once.

A post's text comes from its details, so posts copy in full with **Text** set to **None**:

````markdown
## wren on X: just setting up my twttr

<https://x.com/wren/status/20>

x.com

**wren** (`@wren`) · 2006-03-21

```text
just setting up my twttr
```
````

A snippet's files each get their name and a code block marked with their language:

````markdown
Tundra Works · 2 files · shell

`build-decks.sh`

```shell
#!/bin/sh
# Build every deck in the folder.
for deck in decks/*.md; do
	sled build "$deck" \
		--theme harbor \
		--out "dist/$(basename "$deck" .md).html"
done
```

`todo.txt`

```text
Decks to rebuild:

- harbor-lights
- winter-schedule
```
````

## Page text stays text

Titles, notes, and page text come from web pages. bkmrk escapes them so they can't change the document's formatting. It also removes invisible characters and links only to the bookmark's own address and its post's.

bkmrk doesn't check what the words say, so read the document before you give it to anyone.
