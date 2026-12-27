---
title: How it works
description: Where bkmrk keeps your library, how undo works, how search works, and how rules run.
---

## One writer, one log

The extension's background script makes every change. The popup, the manager, and rules send it requests, and it applies each one in a single IndexedDB transaction.

Every change goes into an operation log, with a stamp for each field it sets. Records have time-ordered ids, and a deleted record leaves a marker behind.

## Undo

The changes of one request form a group in the log, and each entry in History is a group. Undo writes a new group that reverts the old one. If a field, tag, or collection changed again after the old group, it keeps its newer value and the undo reports it as skipped. Since an undo is a group too, undoing it redoes the change.

The log keeps 90 days of groups. Past 256 MB, bkmrk removes the oldest rule runs first, then your oldest changes. You can't undo a group that's gone. The entry that holds a bookmark's page text always stays.

## Search

The search index is [Tantivy](https://github.com/quickwit-oss/tantivy), a Rust search library, compiled to WebAssembly. It runs in a worker and keeps its files in the browser's origin private file system. Chrome's background service worker can't start a worker, so there bkmrk starts it from a hidden offscreen page.

The index is a cache of what's in IndexedDB. It catches up on changes before each search, and bkmrk rebuilds it when its files are missing, damaged, or from an older version.

The index files hold the words of your pages but not the text itself. When you erase a page's text, its words leave the files the next time the index merges them.

Results are ranked by BM25, with titles weighted highest.

## Page text

When you save a page, bkmrk reads it in its tab. It drops hidden text and extracts the article with [Mozilla Readability](https://github.com/mozilla/readability), the code behind Firefox's Reader View. If Readability finds no article, bkmrk keeps the page's main content and leaves out menus, sidebars, forms, and cookie dialogs.

Some pages get their own treatment:

- A video keeps its description, unless the page has a longer text such as a transcript.
- A repository on GitLab, Forgejo, or Gitea keeps its README.
- A snippet keeps its files' code, each under its file name.
- A paper keeps its abstract, or the full text when the page has it.
- A question keeps the question and its answer, and a discussion keeps its opening post, along with the rest of the page's text.

bkmrk stores at most 10,000 words of a page, as plain text with one line per paragraph. Code keeps its lines and indentation.

## Automatic runs

A save rule runs once bkmrk has stored the page's text or stopped waiting for it. **Save all tabs** and **Save posts** run it once over all the new bookmarks. It runs again when **Update from page** brings new text or details. A browser alarm wakes bkmrk for scheduled rules.

bkmrk writes down each automatic run in IndexedDB as the save starts. If the browser stops bkmrk partway, the run happens when bkmrk next starts.

## Link checks

With [Check links](/link-health/) on, an hourly browser alarm wakes bkmrk to check the bookmarks that are due. A check sends no cookies, credentials, or referrer, gives up after 15 seconds, and reads at most 32 KB of a page. bkmrk refuses to check local and private addresses and hosts written as numbers. In Firefox, it reads your consent before each request and sends nothing without it.

By default a check doesn't follow redirects. With **Follow redirects** on, the browser follows them, and bkmrk's content security policy blocks a redirect to a local name or a number. A public name that leads into a private network still gets the request.

One bad answer doesn't make a link broken. bkmrk sets results aside when they look like a connection problem or a Wi-Fi sign-in page, and checks those links again later. [Link health](/link-health/) has the details.

The results live in their own table on this device. They aren't in History, exports, backups, or the search index.

## The rule sandbox

Rules run in [QuickJS](https://bellard.org/quickjs/), a small JavaScript engine compiled to WebAssembly, not in the browser's own engine. Each bookmark gets a fresh QuickJS context with JavaScript's built-ins, `console`, and, if you gave the rule network access, `fetch`.

QuickJS runs in a worker inside a sandboxed page. That page has an opaque origin, no extension APIs, no storage, and a content security policy that blocks the network. QuickJS stops a rule that uses too much CPU time, memory, or stack. If it can't, bkmrk ends the whole worker.

A rule never writes to your library. It returns changes, and the background script checks them and applies them as one group in the log. A rule's `fetch` goes through the background script too, which refuses local and private addresses, sends no cookies, and doesn't follow redirects. In Firefox, it also reads your consent before each request.
