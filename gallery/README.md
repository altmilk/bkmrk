# Rule gallery

Each folder here is one rule. <https://bkmrk.dev/rules/gallery/> shows them beside the recipes bkmrk ships, which live in `packages/rules/src/recipes/`.

A folder's name is the rule's address on the site: lowercase letters, digits, and hyphens. It holds three regular files and nothing else; the build refuses links.

## Offer a rule

Anyone can offer a rule, in one of two ways:

- Open a pull request that adds one folder here, with the three files described below. It changes only its own folder: we don't take one that changes anything else.
- Without Git, fill in the [Offer a rule form](https://github.com/altmilk/bkmrk/issues/new?template=gallery-rule.yml) on GitHub. Paste the rule's code or the contents of its rule file.

Both are public, so leave out keys, passwords, and private bookmarks.

We read the code, run the rule, and look at what it changes and which sites it contacts. We may ask for changes, and we may say no. Each rule needs our approval before it goes on bkmrk.dev.

A rule you offer is under bkmrk's license, the GNU Affero General Public License, version 3 only ([LICENSE](../LICENSE)). Offer only code you have the right to license that way.

## `rule.js`

The rule's code, written against the [rule API](../docs/RULE-API.md). Its settings are constants at the top, each under a one-line comment that says what it sets. The site lists them.

```js
// The tag for pages about lighthouses.
const TAG = "lighthouse";

export default (bookmark) => {
  if (/\blighthouses?\b/i.test(bookmark.title) && !bookmark.tags.includes(TAG)) return { addTags: [TAG] };
};
```

A rule in the gallery:

- changes nothing on a second run;
- doesn't remove bookmarks;
- adds to what the user wrote instead of replacing it;
- changes nothing when it's unsure or a request fails;
- requests only what it needs, and names each site it contacts in its notes;
- sends a page's address only when it's plainly public: no user name, password, port, private host, or part that may be a secret;
- writes each request as `fetch("https://host.name/...")`, with the host written out, and every other address with its whole host. An example has a response from each host the code requests, and changes that hold any other host it names.

The site names the hosts the code writes out. The check that finds them reads the text of the code only: it catches mistakes, not a rule that hides what it does. A reviewer reads the whole code of every rule before it's merged.

## `rule.json`

```json
{
  "name": "Tag lighthouses",
  "description": "Tags pages about lighthouses “lighthouse”.",
  "notes": "The rule reads the title only.",
  "trigger": { "type": "save" },
  "permissions": [],
  "category": "tag"
}
```

The site shows every field as plain text, without links or Markdown. No text, in `rule.json` or in the code, holds control characters or characters that change the direction of text.

| Field | Required | Holds |
|---|---|---|
| `name` | Yes | The rule's name, at most 200 characters |
| `description` | Yes | What the rule does, in one sentence of at most 500 characters |
| `notes` | No | What else to know before using it, on one line. Text in backticks shows as code |
| `trigger` | Yes | The run the rule suggests: `{ "type": "manual" }`, `{ "type": "save" }`, or `{ "type": "schedule", "everyMinutes": 1440, "view": { "type": "all" } }`. `everyMinutes` is 60, 360, 1440, or 10080, and the view `all`, `starred`, `unfiled`, or `archived` |
| `permissions` | Yes | `["network"]` for a rule that uses `fetch`, else `[]` |
| `category` | Yes | `tag`, `file`, `tidy`, `upkeep`, or `lookup` (a rule that asks another site) |
| `author` | No | Your GitHub user name, without the `@` |

## `examples.json`

A list of bookmarks, each with the changes the rule must return for it. At least one example is a bookmark the rule changes, and at least one a bookmark it leaves alone, with `"changes": {}`.

```json
[
  {
    "name": "Tags a page about lighthouses",
    "bookmark": { "address": "https://example.com/coast", "title": "Ten lighthouses to visit" },
    "changes": { "addTags": ["lighthouse"] }
  },
  {
    "name": "Leaves other pages",
    "bookmark": { "address": "https://example.com/bread", "title": "Bread at home" },
    "changes": {}
  }
]
```

- `bookmark` needs an `address`. It can also have `title`, `notes`, `tags`, `collections`, `text`, `archived`, `starred`, `details`, `suggestedTags`, and `link`, as the rule API describes them. bkmrk fills in the rest, such as `hostname`.
- `savedAt` is the day the bookmark was saved, such as `"2026-01-31"`. For a rule that looks at a bookmark's age, `savedDaysAgo` is a number of days before the test runs.
- `changes` lists collections in `addCollections` as paths: `[["Reading", "Later"]]`.
- A rule with network access also has `responses`: the answer to each address it requests, by the whole address, as `{ "status": 200, "headers": {}, "body": ... }`. `status` and `headers` are optional, and a `body` that isn't text is sent as JSON.

## Check a rule

With the versions of Node.js and pnpm in [BUILDING.md](../BUILDING.md):

```sh
pnpm install --frozen-lockfile
pnpm --filter @bkmrk/docs test gallery
```

This runs each rule's examples in the sandbox bkmrk runs rules in, runs each a second time to see that nothing more changes, and checks the three files. GitHub runs the same check on a pull request that changes this folder.
