---
title: Saving pages
description: Save a tab, a link, or every tab in a window, and what each save stores.
---

## The toolbar button and shortcut

Click the bkmrk button in the toolbar, or press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>K</kbd> (<kbd>Control</kbd>+<kbd>Shift</kbd>+<kbd>K</kbd> on a Mac). bkmrk saves the tab right away and opens a popup where you can edit the new bookmark.

If you saved the page before, the popup says when, such as "Saved Nov 28". **Update from page** reads the page again and replaces the saved text, icon, thumbnail, and [details](/details/).

## The popup

- **Title** and **Note** save as you edit.
- **Star**, **Copy**, **Archive**, and **Read** act on the bookmark.
- **Tags**: press <kbd>Enter</kbd> or type a comma to add each tag. If you close the popup before you finish a tag, bkmrk doesn't add it.
- **Collections**: click **+** to pick collections or type the name of a new one. A bookmark can be in several.
- When a save rule changes the bookmark, a line says what it did, with **Undo**. A lightning mark shows which tags and collections came from a rule.
- **Undo save** removes the bookmark. Closing the popup or pressing <kbd>Esc</kbd> keeps it.
- **More** has **Save all tabs**, **Remove page text**, **Save thumbnails**, and **Remove**.

[Keyboard shortcuts](/keyboard-shortcuts/#in-the-popup) lists the popup's keys.

## Suggested tags

Click into the tags field and bkmrk suggests up to three tags. They're always tags you already use, picked from:

- bookmarks with a similar title and text
- other bookmarks from the same site
- the page's own keywords
- bookmarks of the same type, such as your other recipes

Until at least 5 of your bookmarks have tags, you see your most used tags instead. All of this happens on your device, and nothing is sent anywhere.

In the manager, **Add to** on a single bookmark shows the same suggestions. The [Auto-tag from your library](/rules/recipes/#auto-tag-from-your-library) recipe adds the best matches when you save a page.

## Right-click

- **Save link to bkmrk** saves a link without opening it, so the bookmark has no page text. In Chrome it has no title either, because Chrome doesn't tell bkmrk the link's text.
- **Save page to bkmrk** saves the tab, like the toolbar button.

The toolbar button shows the result for 4 seconds: a green check for a new bookmark, a gray check for one you already had, or a red cross for an address bkmrk can't save, such as a browser settings page.

## The saved mark

Turn on **Mark saved pages on the toolbar button** in Settings to see a check on the button whenever you're on a page you saved.

The browser asks you to let bkmrk read your tabs. bkmrk compares each tab's address with your bookmarks on your device and doesn't send it anywhere. When you turn the mark off, bkmrk gives up that access.

## Save all tabs

To save every web page open in a window, choose **Save all tabs** in the popup's **More** menu or **Save tabs** at the top of the manager's sidebar. bkmrk asks before it saves, and you can put the tabs in a new collection, such as "Tabs · Nov 28".

- bkmrk skips pages you already saved, duplicate tabs, and tabs it can't save, and tells you how many.
- One **Undo** removes all the new bookmarks.
- The browser asks you to let bkmrk read your tabs. bkmrk gives up that access when the save ends.

You get addresses and titles only, unless you turn on **With page text**.

### With page text

**With page text** also stores each tab's text, details, icon, and preview image. The browser asks you to let bkmrk access all sites. bkmrk gives up that access when it's done, unless a rule or [Check links](/link-health/) still needs it.

- Pages you're signed in to are read too, so the saved text can include your inbox or account details.
- bkmrk reads only tabs that are already loaded. It skips a tab the browser put to sleep, a page that's too large, and a page that doesn't respond within 10 seconds. It stops after five minutes.
- A tab bkmrk couldn't read is still saved, without text. The message tells you how many: "Saved 14 tabs. Text from 11 · 3 not read".
- If you say no when the browser asks, nothing is saved. The exception is when bkmrk can already read your tabs, as with the saved mark on: then it saves the tabs without text.

bkmrk remembers this choice on this device.

## What each save stores

| Save | Stores |
|---|---|
| Toolbar button, shortcut, **Save page to bkmrk** | address, title, page text, icon, thumbnail, details |
| **Save link to bkmrk** | address, and the link's text as the title in Firefox |
| **Save all tabs** | address and title |
| **Save all tabs** with page text | address, title, page text, icon, preview image, details |
| [**Save posts**](/posts/#saving-the-posts-on-a-page) | each post's address, title, and details |

**Page text** is at most 10,000 words, as the page showed them when you saved. It changes only when you choose **Update from page**. For some pages it's the part that matters, such as a video's description or a repository's README. See [Page details](/details/).

**Thumbnails** are a picture of the tab, or the page's preview image when bkmrk can't take one. A page with a password field, or with text in the field you were typing in, gets none. To stop taking them, turn off **Save thumbnails** in the popup's **More** menu. To delete one, click the × on it in the bookmark's pane.

To add what a bookmark is missing, open its page, click the toolbar button, and choose **Update from page**.

To read a page's saved text, click **Read** in the bookmark's pane. If you came from a search, the reader marks your words, and <kbd>J</kbd> and <kbd>K</kbd> move between them. **Aa** switches between **Sans** and **Serif**. <kbd>Esc</kbd> goes back to the list.

## Save rules

Rules set to run when a page is saved run on every kind of save above. On **Save all tabs** and **Save posts**, each rule runs once over all the new bookmarks. Importing bookmarks doesn't run them.

**Update from page** runs them again when it brings new text or details, and they keep the changes you made yourself. See [When rules run](/rules/triggers/).
