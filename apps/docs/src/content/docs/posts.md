---
title: Posts
description: Save a social post with its author and text, save every post a page shows at once, collect posts as you scroll, and show bkmrk a site's posts.
---

Save a post from X, Bluesky, Mastodon, Threads, Reddit, Hacker News, LinkedIn, or another site, and bkmrk keeps its author, text, and time. On a page of posts, such as a feed or your X bookmarks, it can save them all at once.

## What bkmrk reads

| Detail | What it holds |
|---|---|
| Author | the name and handle; for a repost, the person who wrote it, not who reposted it |
| Text | the post's text, at most 24,000 characters |
| Time | when it was posted |
| Permalink | the post's own address |
| Quote | the author and text of the post it quotes |
| Reply | the handle it replies to |
| Counts | replies, reposts, likes, and views, as the page showed them |
| Media | how many images and videos it holds, and their alt text |

bkmrk reads only what the open tab shows. It doesn't scroll, click, or load anything, and asks no site for data. It skips ads.

## Saving one post

Open the post's own page and save it as you save any page. The popup shows "Post · @handle".

If it says "Saved as a link. bkmrk didn't recognize this post.", you have a plain bookmark with the page's text.

When the page hid part of a long post behind **Show more**, the bookmark says "Text cut off on the page". Open the post's own page and save it again, or choose **Update from page**, to get the whole text.

## Posts, discussions, and questions

A post is one message. A forum topic or a Lobsters story saves as a [discussion](/details/#discussions), with its replies in the page text. A page on a Q&A site saves as a [question](/details/#questions) with one answer.

## Saving the posts on a page

When a page shows more than one post, the popup says "14 posts on this page". Click **Save posts** to choose:

- **Collection**: a **New** one, such as "X · Nov 28", an **Existing** one, or **None**.
- **Tags**, which go on every post.

Then click "Save 14 posts". Each post becomes its own bookmark, titled with its handle and first words, such as "@wren: just setting up my twttr". It has the post's details and no page text, thumbnail, or icon.

- Posts you saved before stay as they are. If one's text was cut off and this page shows all of it, bkmrk fills in the rest.
- If the page changed while you were choosing, bkmrk saves nothing and says "The page changed. Look again."
- One **Undo** removes all the new bookmarks.
- One save takes at most 2,000 posts.

Stack Exchange question pages don't offer this, unless you [showed bkmrk](#showing-bkmrk-a-post) the site's posts.

## Collecting as you scroll

Many sites load more posts as you scroll. To save those too:

1. In the **Save posts** panel, turn on **Keep collecting as I scroll** and click **Start collecting**.
2. Scroll the page. A line at the bottom counts the posts: "bkmrk · collecting posts · 87".
3. Click the toolbar button, then **Stop and save**. **Cancel**, or <kbd>Esc</kbd> in the page, drops the posts.

Reloading the page, leaving the site, or closing the tab before you save loses the posts. Closing the popup doesn't.

Opening a post or a profile in the same tab pauses collecting. Go back to where you started to continue. Collecting stops by itself after 30 minutes or 2,000 posts, and holds the posts until you save them.

The page can tell that bkmrk is running and can read the line, which only counts the page's own posts. It learns nothing about your library.

## Showing bkmrk a post

When bkmrk misses the posts on a page, you can point one out:

1. In the popup, click **Show bkmrk a post**, or **Not these? Show bkmrk a post** in the **Save posts** panel. Then click **Pick a post**.
2. Click a post on the page. bkmrk outlines every post like it.
3. Click the toolbar button. If the outline is too small or too big, use **Wider** or **Narrower**.
4. Choose a collection and tags, and click "Save 8 posts".

<kbd>Esc</kbd> in the page or **Cancel** in the popup ends it without saving. bkmrk can't pick posts inside a frame, a page embedded in another page.

From then on, bkmrk finds posts on that site by itself. It remembers how the site builds a post, not what any post says, and keeps that on this device. **Taught sites** in Settings lists these sites, and **Remove** forgets one. A JSON export includes them.

## Search

`type:post` lists your posts, and `by:@wren` lists the posts by a handle or a name. Plain words find a post's text, its author, and the post it quotes. See [Search syntax](/search/).

## Rules

A rule reads a post's details as `bookmark.details`, and its `bookmark.type` is `"post"`. It can't change them. The [Rule API reference](/rules/reference/) lists every field.

## Where they show

The list shows the handle beside the site, and cards show the post's text and author. The bookmark's pane and the reader show the whole post with its quote, image descriptions, and counts.

[Copy](/copy-as-markdown/) writes each post's text and author, so you can paste a set of posts into a document or an AI assistant.

[Page details](/details/#keeping-and-removing-them) covers how to update and remove a post's details.
