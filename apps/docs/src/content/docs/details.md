---
title: Page details
description: The details bkmrk keeps from a recipe, product, article, video, repository, snippet, paper, question, discussion, book, movie, music, event, or job page, and how to update, find, and remove them.
---

Save a recipe and bkmrk keeps its ingredients and steps. Save a product and it keeps the price. These are the bookmark's details. bkmrk reads them from the open tab when you save it.

## What bkmrk reads

bkmrk keeps what the page gives, so a bookmark can have fewer details than its row here.

| Type | Details |
|---|---|
| Recipe | name, description, authors, yield, preparation, cooking, and total time, ingredients, steps, cuisine, category, keywords, calories, rating |
| Product | name, brand, description, price and currency, the lowest and highest price of several offers, availability, rating, SKU, GTIN |
| Article | headline, description, authors, site, published and modified dates, section, word count |
| Video | channel, length, upload date, description, views |
| Repository | owner and name, description, primary language, license, topics, stars and forks, default branch, whether it is archived or a fork |
| Snippet | owner, description, its files' names, languages, line counts, and sizes, whether it is public, secret, internal, or private, stars and forks, the days it was created and last changed |
| Paper | title, authors, venue (a journal, proceedings, or preprint server), publication date, abstract, DOI, arXiv id, volume, issue, pages |
| Question | the question's text, who asked it and when, tags, the number of answers, its score, and one answer |
| Discussion | the opening post's text, who posted it and when, the forum or category, tags, the number of comments, its score or points, and for a link the site it links to |
| Book | authors, publisher, publication date, ISBN, page count, edition and format, series and its number, genres, rating, description |
| Movie or TV | whether it is a movie, a TV series, or an episode, directors, the first 20 actors, release date, running time, genres, content rating such as PG-13, an episode's series, season, and number, rating, description |
| Podcast | whether it is an episode or the show's own page, the show, season and episode number, date, length, hosts, show notes |
| Music | whether it is an album or a track, artists, a track's album, release date, number of tracks, a track's length, label, genres, and an album's track names |
| Event | start and end, venue, city, region, and country, whether it is in person or online, whether it is cancelled, postponed, or rescheduled, the organizer's name, the first 10 performers, ticket prices, description |
| Place | what kind of place it is, street, city, region, postal code, country, phone, weekly opening hours, cuisines, price range such as "$$", rating |
| App or game | whether it is an app or a game, developer, publisher, platforms, store category, genres, price, rating, version, release date, content rating such as "PEGI 12", description |
| Job | employer, cities, regions, and countries, whether it is remote and where from, full-time, part-time, contract, or internship, pay, the day it was posted and the day it closes, the start of the description |

Posts from social sites have details too: see [Posts](/posts/).

bkmrk fetches nothing to get details. It reads no images, links, email fields, or map coordinates for them. It skips order and invoice pages and anything inside a form, so what you bought and the name you're signed in with stay out.

## Keeping and removing them

- To update details, open the page, click the toolbar button, and choose **Update from page**. This also adds details to a bookmark saved without them, such as one from **Save link to bkmrk** or from **Save all tabs** without page text.
- To delete them, click **Remove** at the top right of their block in the bookmark's pane, then confirm. **Undo** can't bring them back.
- Changing a bookmark's address to another page deletes its details. **Undo** puts back the address, not the details.
- When you remove a bookmark, bkmrk keeps its details for 30 days, then erases them.

Details stay on this device. A JSON export and a backup include them; an HTML export doesn't. Importing a JSON file adds details only to bookmarks that have none.

## When a page has no details

The bookmark still saves with its title, address, and page text. You won't get details when:

- The page isn't about one thing. Search results, category pages, charts, playlists, and profiles have none.
- The page is about something else. A restaurant review is an article, and a shop's page for a book is a product.
- The site doesn't publish them. Amazon, Google Books, Netflix, Spotify, Apple Music, Apple Podcasts, MusicBrainz, the App Store, Google Play, and Greenhouse are among these. Most podcast, business, and app pages don't either.
- We can't test the site. Ticketmaster, Yelp, Tripadvisor, OpenTable, LinkedIn's job pages, and Indeed block automated checks, so we don't know what you'll get there.

Some sites switch pages without loading a new one, which can leave details missing or left over from the page before. Reload the page and choose **Update from page**.

## Where they show

- The popup, after a save: a line such as "Recipe · 45 min" or "Movie · 2024 · 1 hr 58 min".
- The list: a fact or two beside the site, such as "$14.95", "12 answers", or "Ada Loom · 2025".
- Cards: the main facts and the first lines of the text.
- The bookmark's pane: the full block, with long lists and texts folded.
- The reader: the main facts under the title. A recipe's ingredients and steps come before the page's text.

Views, stars, votes, and other counts are what the page showed on the day beside them. They don't change until you choose **Update from page**.

## Prices

A product with several offers shows the cheapest one above 0.

When **Update from page** finds a different price, the pane shows both: "Price read Nov 28, was $49.99 on Nov 2". When the page no longer shows a price, the pane keeps the last one.

## Search

- `type:recipe` lists your recipes. Every type in the table works the same way, and `type:movie` includes TV.
- `kind:` lists a wider group: `kind:media` lists videos, movies, podcasts, and music.
- `has:details` lists every bookmark with details.
- `by:"Ana Ferro"` finds an author, channel, director, artist, or employer.
- `price:<50` and `rating:>=4` compare numbers. Ratings count out of 5.

Plain words find details too, such as an ingredient or an actor. Paste a DOI or an arXiv id to find its paper. [Search syntax](/search/) lists what each filter and word matches.

**Summary**, in the **More** menu above the list, counts the list's bookmarks by type.

## Videos

A video's page text is its description, up to 5,000 characters. When the page has a longer text, such as a transcript, bkmrk keeps that instead.

A news story, recipe, or product page with a video in it stays an article, a recipe, or a product.

On YouTube, a video you reached from another YouTube page saves without its length. A Short, or a video on m.youtube.com, that you reached that way saves with no details at all. Reload the page before you save to get them.

## Repositories

bkmrk reads a repository's home page on GitHub, GitLab, Codeberg, and other Forgejo or Gitea servers. Its issues, pull requests, and files save as plain pages. The page text is the README.

GitLab pages give no fork count, and Forgejo and Gitea pages give no license. bkmrk leaves out a count the page shows only rounded, such as "1.3k".

## Snippets

bkmrk reads GitHub gists, GitLab snippets, and Pastebin pastes from their own pages. A raw or embed address gives no details.

The page text is the files' code, with its indentation. It stops at 10,000 words or 100,000 characters, and a last line says so. The details list the first 20 files. Comments aren't saved.

bkmrk stores a secret gist's code like any page's text, on your device and in your backups. Anyone who can open your library can read it.

## Papers

bkmrk reads a paper from its own page on arXiv, PubMed Central, the ACL Anthology, Zenodo, or a journal's site. A news story or blog post about a paper is an article.

The page text is the abstract, or the paper's text when the page has it. bkmrk doesn't read or save the PDF. It keeps the first 50 authors.

## Questions

bkmrk reads a question from Stack Overflow and other Stack Exchange sites, and from other sites that mark up a page as a question, such as some Discourse forums.

It keeps one answer: the one you linked to, or else the accepted one, or else the one with the most votes. To keep a particular answer, open that answer's own link and save it. The question and the answer each stop at 10,000 characters. Comments aren't part of the details.

## Discussions

A discussion is a thread's own page: a Lobsters story, a GitHub issue, or a topic on Flarum and many other forums. Save it from its first page, since later pages don't show the opening post.

The details include the opening post, up to 10,000 characters. The replies are in the page text. For a thread about a link, the details name only the linked site.

A Hacker News story or a post on a social site saves as a [post](/posts/).

## Books, movies, podcasts, and music

bkmrk reads a work from its own page, such as a book on Goodreads, a film on Letterboxd or Rotten Tomatoes, a series on TMDB, or an album on Bandcamp. A review stays an article, and a shop's page stays a product.

It keeps an album's first 100 track names. A rating keeps the page's own scale, such as 4.1 of 5 or 91 of 100.

## Events, places, apps, and jobs

bkmrk reads an event from its page on Eventbrite, Meetup, Luma, or a venue's site, and a job from its posting on Lever, Ashby, Workable, or a company's careers site. A business's or an app's own site can give details too.

An event shows in its own time zone. When yours differs, the pane adds your time under it. A job shows as closed once its closing day has passed. Opening hours leave out holidays.

bkmrk leaves out personal details:

- An event keeps its venue's name only when the page marks it as a public place, such as a theater or a bar, or gives it a web address. Otherwise it keeps only the city, region, and country. A name such as "Sam's house" is always left out.
- An event's organizer is a name only.
- A home or a vacation rental keeps its city, region, and country, with no street, postal code, or phone.
- A job keeps no street address and no recruiter's or hiring manager's name or contact details.

bkmrk keeps a description as the page wrote it, so it can include anything the page put there.

## Recipe exports

[Copy](/copy-as-markdown/) writes a recipe's facts, ingredients, and numbered steps.

To export one recipe for [Cooklang](https://cooklang.org), choose **Cooklang** under **Layout** in the Copy preview. **Copy** puts it on the clipboard, and **Download** saves a file such as `Weeknight Dal.cook`. bkmrk swaps characters that mean something in Cooklang for lookalikes, and keeps the original text in a comment.

## Rules

A rule can read a bookmark's details as `bookmark.details`, its type as `bookmark.type`, and its wider kinds as `bookmark.kinds`. It can't change them. The [Organize by type](/rules/recipes/#organize-by-type) recipe puts recipes and products into collections and tags articles, papers, videos, and movies. The [Rule API reference](/rules/reference/) lists every field.
