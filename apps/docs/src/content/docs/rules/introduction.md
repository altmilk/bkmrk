---
title: Write your first rule
description: From an empty rule editor to a rule that tags your bookmarks, tested and applied.
---

A rule is a JavaScript module whose default export is a function. bkmrk calls the function once for each bookmark with a read-only copy of it, and the function returns the changes to make, or nothing.

## Make a rule

1. Open the manager, choose **Rules** in the sidebar, then **New**, and pick **Blank rule**. The editor opens with an empty rule and its name selected.
2. Type a name, such as `Tag GitHub repositories`, and press <kbd>Enter</kbd>.
3. Replace the code with:

   ```js
   export default (bookmark) => {
     if (bookmark.hostname === "github.com") {
       return { addTags: ["code"] };
     }
   };
   ```

4. In **On**, pick the bookmarks to try it on, and choose **Test**. The results list each bookmark the rule would change and how. Nothing has changed yet.
5. Choose **Apply to _N_**. bkmrk makes the changes as one entry in History, and **Undo** reverts all of them.

If you edit the code, test it again before you apply it. <kbd>Ctrl</kbd>+<kbd>Enter</kbd> (<kbd>Cmd</kbd>+<kbd>Enter</kbd>) runs the test from the code. The editor saves your rule when you click outside the code, apply the rule, or leave with <kbd>Esc</kbd>. <kbd>Ctrl</kbd>+<kbd>S</kbd> (<kbd>Cmd</kbd>+<kbd>S</kbd>) saves it too.

**New** also offers the [recipes](/rules/recipes/) that come with bkmrk, and **Open a rule file** for a rule someone gave you. See [Rule files](/rules/files/).

## Run it on its own

**Runs** sets when the rule runs: **On demand**, **On save**, or **On a schedule**. For the last two, turn on the rule's **On** switch too. A new rule starts off. A scheduled rule runs on the bookmarks picked in **On**, so changing them for a test changes the schedule too. A save rule runs on whatever you save.

You can run any rule yourself with **Run rule…**, in the **More** menu over the bookmark list. It runs on the listed bookmarks, or the ticked ones, without a test first. One **Undo** reverts the run.

[When rules run](/rules/triggers/) covers each trigger, and [Safeguards](/rules/safeguards/) what happens when a run fails.

## What the function receives

These are the fields rules use most. The [reference](/rules/reference/#the-bookmark) lists them all.

| Field | What it is |
|---|---|
| `hostname` | The site, such as `github.com` |
| `pathname` | The path, such as `/sveltejs/svelte` |
| `params` | The query's pairs, such as `[["q", "rust"]]` |
| `title`, `notes` | The title and the notes |
| `text` | The page's text, saved when you saved the page |
| `tags` | The tags, sorted |
| `collections` | Each collection the bookmark is in, as a path of names |
| `archived`, `starred` | Whether the bookmark is archived or starred |
| `savedAt` | When you saved it, in milliseconds since 1970 |

## What it returns

Return an object with the changes, or nothing to leave the bookmark alone:

```js
export default (bookmark) => {
  if (bookmark.pathname.endsWith(".pdf")) {
    return { addTags: ["pdf"], collection: ["Reading", "Papers"] };
  }
};
```

- `addTags` and `removeTags` change tags.
- `collection`, `addCollections`, and `removeCollections` change its collections. bkmrk creates a collection that doesn't exist.
- `title`, `notes`, `address`, `archived`, and `starred` set those fields.
- `remove: true` removes the bookmark.

The [reference](/rules/reference/#the-changes) gives the exact rules for each.

## When something goes wrong

If your rule throws, runs too long, or returns something bkmrk can't apply, the test lists it under **Errors** with the bookmark it failed on. `console.log` writes to the test's **Log**. [Limits and errors](/rules/limits/) explains each error.

## Next

- **Rule API**, in the editor's **More** menu, shows the reference beside your code. So does <kbd>Ctrl</kbd>+<kbd>Space</kbd> in the code.
- **Write with AI**, in the same menu, copies a prompt for the assistant you use. It includes the rule API and the field names and value types of a few of your bookmarks, not their contents.
- [Recipes](/rules/recipes/) are rules to learn from, and the [gallery](/rules/gallery/) has more to download or copy.
- [Network access](/rules/network/) covers `fetch`.
