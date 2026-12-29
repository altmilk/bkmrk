# Recipes

bkmrk comes with these rules. Pick one from New rule, or from the Rules view while you have no rules. It becomes your own rule to edit, and stays off and without network access until you turn them on. You can change its settings at the top of the code.

`packages/rules/src/recipes.test.ts` runs every recipe and checks this page against `packages/rules/src/recipes/`; `WRITE_RECIPES=1 pnpm vitest run --project node recipes` writes it again.

## Tag by site

Tags bookmarks by the site they're on.

Runs when you save a page or update it from the page once you turn it on.

| Setting | What it does |
|---|---|
| `SITES` | The tag for each site. A site covers its subdomains too: `youtube.com` covers `www.youtube.com`. |

```js
// The tag for each site. A site covers its subdomains too: "youtube.com" covers "www.youtube.com".
const SITES = {
  "github.com": "code",
  "stackoverflow.com": "code",
  "news.ycombinator.com": "news",
  "youtube.com": "video",
  "vimeo.com": "video",
};

export default (bookmark) => {
  const host = bookmark.hostname;
  const tags = Object.keys(SITES)
    .filter((site) => host === site || host.endsWith("." + site))
    .map((site) => SITES[site].toLowerCase())
    .filter((tag) => !bookmark.tags.includes(tag));
  if (tags.length > 0) return { addTags: tags };
};
```

## Tag by keyword

Tags bookmarks whose title, notes, or page text mention words you choose.

Runs when you save a page or update it from the page once you turn it on.

| Setting | What it does |
|---|---|
| `KEYWORDS` | The tag for each list of words. A word also matches longer words it starts: "recipe" matches "recipes". A phrase matches across line breaks and extra spaces. |
| `SEARCH_PAGE_TEXT` | Set to false to look at titles only, not notes and page text. |

```js
// The tag for each list of words. A word also matches longer words it starts: "recipe" matches "recipes". A phrase matches across line breaks and extra spaces.
const KEYWORDS = {
  recipe: ["recipe", "ingredients", "tablespoon"],
  travel: ["itinerary", "flight", "hotel"],
  howto: ["how to", "step by step", "tutorial"],
};
// Set to false to look at titles only, not notes and page text.
const SEARCH_PAGE_TEXT = true;

export default (bookmark) => {
  const text = SEARCH_PAGE_TEXT ? [bookmark.title, bookmark.notes, bookmark.text].join("\n") : bookmark.title;
  const tags = Object.keys(KEYWORDS).filter((tag) => !bookmark.tags.includes(tag.toLowerCase()) && KEYWORDS[tag].some((word) => startsWord(text, word)));
  if (tags.length > 0) return { addTags: tags };
};

// Whether `text` holds `word` at the start of a word, ignoring case; the spaces in `word` match any run of white space, line breaks included.
function startsWord(text, word) {
  const parts = word.trim().split(/\s+/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp("(?<![\\p{L}\\p{N}])" + parts.join("\\s+"), "iu").test(text);
}
```

## Auto-tag from your library

Adds the tags bkmrk suggests for a page from your own bookmarks, when it's sure of them.

Suggestions are tags you already use: on bookmarks whose text is like the page's, on the same site, or named by the page itself. You need at least 5 tagged bookmarks before bkmrk suggests any. The tags this rule adds affect later suggestions, so check them now and then. If you remove one, Update from page doesn't add it back. Test, Apply, and Run rule read suggestions for up to 200 bookmarks. With more than that, the rule changes nothing, and the run says why.

Runs when you save a page or update it from the page once you turn it on.

| Setting | What it does |
|---|---|
| `MIN_SCORE` | The lowest score, from 0 to 1, a suggested tag needs. Raise it to get fewer, better tags. |
| `MAX_TAGS` | The most tags one run adds to a bookmark. |

```js
// The lowest score, from 0 to 1, a suggested tag needs. Raise it to get fewer, better tags.
const MIN_SCORE = 0.8;
// The most tags one run adds to a bookmark.
const MAX_TAGS = 1;

export default (bookmark) => {
  const tags = bookmark.suggestedTags
    .filter((suggestion) => suggestion.score >= MIN_SCORE && !bookmark.tags.includes(suggestion.tag))
    .slice(0, MAX_TAGS)
    .map((suggestion) => suggestion.tag);
  if (tags.length > 0) return { addTags: tags };
};
```

## Add to a collection by site

Puts bookmarks from sites you choose into collections.

Runs when you save a page or update it from the page once you turn it on.

| Setting | What it does |
|---|---|
| `COLLECTIONS` | The collection for each site. A collection inside another is a list of names, the top one first. A site covers its subdomains too. |
| `ONLY_UNFILED` | Set to false to also file bookmarks that are already in a collection. |

```js
// The collection for each site. A collection inside another is a list of names, the top one first. A site covers its subdomains too.
const COLLECTIONS = {
  "docs.python.org": ["Reference", "Python"],
  "developer.mozilla.org": ["Reference", "Web"],
  "youtube.com": "Watch later",
};
// Set to false to also file bookmarks that are already in a collection.
const ONLY_UNFILED = true;

export default (bookmark) => {
  if (ONLY_UNFILED && bookmark.collections.length > 0) return;
  const host = bookmark.hostname;
  const site = Object.keys(COLLECTIONS).find((site) => host === site || host.endsWith("." + site));
  if (site === undefined) return;
  const path = Array.isArray(COLLECTIONS[site]) ? COLLECTIONS[site] : [COLLECTIONS[site]];
  const filed = bookmark.collections.some((names) => names.length === path.length && names.every((name, i) => name.toLowerCase() === path[i].toLowerCase()));
  if (!filed) return { collection: path };
};
```

## Organize by type

Puts recipes in Recipes and products in Wishlist. Tags articles and papers “to-read”, and videos and movies “to-watch”.

It matches a bookmark's `kinds`, so a paper counts as an article and a movie as a video. The type comes from the page's details, which bkmrk reads when you save the page from its tab or click Update from page. A link saved without its page open has no type, so the rule leaves it alone.

Runs when you save a page or update it from the page once you turn it on.

| Setting | What it does |
|---|---|
| `COLLECTIONS` | Collections by kind; a collection inside another is a list of names, the top one first. Delete an entry to leave that kind alone. |
| `TAGS` | Tags by kind: "article" covers articles and papers, "video" covers videos and movies. A bookmark gets the tag of its most specific kind listed, so an entry for "paper" tags papers apart. |

```js
// Collections by kind; a collection inside another is a list of names, the top one first. Delete an entry to leave that kind alone.
const COLLECTIONS = { recipe: "Recipes", product: "Wishlist" };
// Tags by kind: "article" covers articles and papers, "video" covers videos and movies. A bookmark gets the tag of its most specific kind listed, so an entry for "paper" tags papers apart.
const TAGS = { article: "to-read", video: "to-watch" };

function pathOf(collection) {
  return Array.isArray(collection) ? collection : [collection];
}

function forKinds(table, kinds) {
  const kind = kinds.find((name) => Object.hasOwn(table, name));
  return kind === undefined ? null : table[kind];
}

export default (bookmark) => {
  const collection = forKinds(COLLECTIONS, bookmark.kinds);
  if (collection !== null) {
    const path = pathOf(collection);
    const filed = bookmark.collections.some((names) => names.length === path.length && names.every((name, i) => name.toLowerCase() === path[i].toLowerCase()));
    if (!filed) return { addCollections: [path] };
  }
  const tag = forKinds(TAGS, bookmark.kinds);
  if (tag !== null && !bookmark.tags.includes(tag)) return { addTags: [tag] };
};
```

## Strip tracking parameters

Removes tracking parameters such as utm_source from addresses.

When another bookmark already has the cleaned address, bkmrk leaves this one as it is, and Test lists it as skipped.

Runs when you save a page or update it from the page once you turn it on.

| Setting | What it does |
|---|---|
| `TRACKING` | Query parameters to remove from addresses, by name. |
| `PREFIXES` | Also removes parameters whose names start with one of these. |

```js
// Query parameters to remove from addresses, by name.
const TRACKING = ["fbclid", "gclid", "dclid", "gbraid", "wbraid", "msclkid", "yclid", "mc_cid", "mc_eid", "igshid", "_hsenc", "_hsmi", "mkt_tok"];
// Also removes parameters whose names start with one of these.
const PREFIXES = ["utm_"];

export default (bookmark) => {
  if (bookmark.search === "") return;
  const pairs = bookmark.search.slice(1).split("&");
  const removed = pairs.filter((pair) => isTracking(nameOf(pair)));
  if (removed.length === 0) return;
  // Some servers also split parameters at ";", so a parameter to remove that holds one may hide another: such an address stays as it is.
  if (removed.some((pair) => pair.includes(";"))) return;
  const kept = pairs.filter((pair) => pair !== "" && !isTracking(nameOf(pair)));
  // Everything before the query, sign-in name and port included.
  const start = bookmark.address.slice(0, bookmark.address.indexOf("?"));
  return { address: start + (kept.length > 0 ? "?" + kept.join("&") : "") + bookmark.hash };
};

function isTracking(name) {
  return TRACKING.includes(name) || PREFIXES.some((prefix) => name.startsWith(prefix));
}

// A parameter's name, decoded and lowercase; the address keeps each parameter it doesn't remove as written.
function nameOf(pair) {
  const raw = pair.split("=")[0].replaceAll("+", " ");
  try {
    return decodeURIComponent(raw).toLowerCase();
  } catch {
    return raw.toLowerCase();
  }
}
```

## Flag likely duplicates

Tags addresses that are often another copy of a page “duplicate?”, such as mobile pages, AMP pages, and tracking links.

A rule sees one bookmark at a time, so it can't tell whether you saved the other copy too.

Runs when you save a page or update it from the page once you turn it on.

| Setting | What it does |
|---|---|
| `TAG` | The tag for addresses that are often another copy of a page. |
| `COPY_HOSTS` | Host prefixes of mobile and AMP copies of a site, such as `m.wikipedia.org`. A prefix counts only before a name of two labels or more, so `mobile.de` isn't a copy. |
| `TRACKING` | Query parameters that come from ads and shared links, and don't change the page. |
| `PREFIXES` | Parameters whose names start with one of these count too. |

```js
// The tag for addresses that are often another copy of a page.
const TAG = "duplicate?";
// Host prefixes of mobile and AMP copies of a site, such as "m.wikipedia.org". A prefix counts only before a name of two labels or more, so "mobile.de" isn't a copy.
const COPY_HOSTS = ["m.", "mobile.", "amp."];
// Query parameters that come from ads and shared links, and don't change the page.
const TRACKING = ["fbclid", "gclid", "msclkid", "igshid", "mc_eid"];
// Parameters whose names start with one of these count too.
const PREFIXES = ["utm_"];

export default (bookmark) => {
  if (bookmark.tags.includes(TAG)) return;
  const copyHost = COPY_HOSTS.some((prefix) => bookmark.hostname.startsWith(prefix) && bookmark.hostname.slice(prefix.length).split(".").length >= 2);
  const ampPath = /(^|\/)amp\/?$/.test(bookmark.pathname) || bookmark.params.some(([name]) => name === "amp");
  const indexPage = /\/index\.(html?|php)$/.test(bookmark.pathname);
  const tracked = bookmark.params.some(([name]) => TRACKING.includes(name.toLowerCase()) || PREFIXES.some((prefix) => name.toLowerCase().startsWith(prefix)));
  if (copyHost || ampPath || indexPage || tracked) return { addTags: [TAG] };
};
```

## Flag dead links

Tags pages that are gone “dead-link”. It uses what Check links found, or asks each page's server itself.

With Check links on in Settings, the rule uses what the checks found and sends nothing. It tags broken links, removes the tag from links that work or moved, and leaves the rest alone. For a bookmark not checked yet, or with Check links off, the rule needs Network access and asks the page's server itself. A page counts as gone only when it returns a 404 or 410. Requests carry no cookies, so a page that returns a 404 to visitors who aren't signed in looks gone. `SKIP_SITES` lists code hosts that do that, and the rule skips them. The rule can't tell a redirect, a site that is gone entirely, and a site that doesn't share its responses apart, so it logs the error and changes nothing. Each bookmark takes one or two requests of up to 10 s each, so test it on a collection before a whole library.

Runs only when you run it.

Needs network access: set the editor's Network to On.

| Setting | What it does |
|---|---|
| `TAG` | The tag for pages that are gone. The rule removes it when the page works again. |
| `GONE` | Statuses that mean the page is gone, for the rule's own requests. |
| `SKIP_SITES` | Sites that return a 404 for private pages when you aren't signed in. The rule skips them. A site covers its subdomains too. |

```js
// The tag for pages that are gone. The rule removes it when the page works again.
const TAG = "dead-link";
// Statuses that mean the page is gone, for the rule's own requests.
const GONE = [404, 410];
// Sites that return a 404 for private pages when you aren't signed in. The rule skips them. A site covers its subdomains too.
const SKIP_SITES = ["github.com", "githubusercontent.com", "gitlab.com", "bitbucket.org", "codeberg.org", "gitea.com"];

export default async (bookmark) => {
  const tagged = bookmark.tags.includes(TAG);
  // With Check links on, the checks' findings decide, and the rule sends nothing.
  if (bookmark.link !== null) {
    if (bookmark.link.status === "broken") return tagged ? undefined : { addTags: [TAG] };
    if ((bookmark.link.status === "ok" || bookmark.link.status === "moved") && tagged) return { removeTags: [TAG] };
    return;
  }
  const host = bookmark.hostname;
  if (SKIP_SITES.some((site) => host === site || host.endsWith("." + site))) return;
  let response;
  try {
    response = await fetch(bookmark.address, { method: "HEAD" });
    // A GET confirms a page that seems gone, and answers servers that refuse HEAD.
    if (!response.ok) response = await fetch(bookmark.address);
  } catch (error) {
    // Without Network access the rule has no fetch: show that error.
    if (error instanceof ReferenceError) throw error;
    // A redirect, a site that doesn't share its responses, or a failed connection: the rule can't tell which, so it changes nothing.
    console.log(error.message);
    return;
  }
  if (GONE.includes(response.status)) return tagged ? undefined : { addTags: [TAG] };
  if (response.ok && tagged) return { removeTags: [TAG] };
};
```

## Archive unread after 30 days

Archives bookmarks saved over 30 days ago unless they're tagged “read”.

bkmrk doesn't know which pages you opened, so tag the ones you've read “read”. The first run archives every other bookmark older than 30 days, in one change that Undo reverts. Archived bookmarks stay in the Archive view and in search.

Runs daily on All bookmarks once you turn it on.

| Setting | What it does |
|---|---|
| `DAYS` | How many days to wait before archiving an unread bookmark. |
| `READ_TAG` | The tag that marks a bookmark as read. Read bookmarks stay where they are. |

```js
// How many days to wait before archiving an unread bookmark.
const DAYS = 30;
// The tag that marks a bookmark as read. Read bookmarks stay where they are.
const READ_TAG = "read";

export default (bookmark) => {
  const age = Date.now() - bookmark.savedAt;
  if (!bookmark.archived && !bookmark.tags.includes(READ_TAG) && age > DAYS * 24 * 60 * 60 * 1000) {
    return { archived: true };
  }
};
```

## Reading time

Tags each page with its reading time from its saved text, from “5-min” to “long-read”.

bkmrk saves up to 10,000 words of a page, so a longer page counts as 10,000. A bookmark without saved text gets no tag.

Runs when you save a page or update it from the page once you turn it on.

| Setting | What it does |
|---|---|
| `WORDS_PER_MINUTE` | Words a minute you read. |
| `CHARACTERS_PER_MINUTE` | Characters a minute you read in scripts written without spaces between words: Chinese, Japanese, Thai, Lao, Khmer, and Burmese. |
| `BUCKETS` | Each tag and the most minutes of reading it covers, shortest first. |
| `LONG_TAG` | The tag for pages longer than the last bucket. |

```js
// Words a minute you read.
const WORDS_PER_MINUTE = 230;
// Characters a minute you read in scripts written without spaces between words: Chinese, Japanese, Thai, Lao, Khmer, and Burmese.
const CHARACTERS_PER_MINUTE = 300;
// Each tag and the most minutes of reading it covers, shortest first.
const BUCKETS = { "5-min": 5, "10-min": 10, "20-min": 20, "30-min": 30 };
// The tag for pages longer than the last bucket.
const LONG_TAG = "long-read";

export default (bookmark) => {
  const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/gu;
  const characters = (bookmark.text.match(unspaced) ?? []).length;
  const words = bookmark.text
    .replace(unspaced, " ")
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
  if (words === 0 && characters === 0) return;
  const minutes = words / WORDS_PER_MINUTE + characters / CHARACTERS_PER_MINUTE;
  const tag = Object.keys(BUCKETS).find((name) => minutes <= BUCKETS[name]) ?? LONG_TAG;
  const stale = [...Object.keys(BUCKETS), LONG_TAG].filter((name) => name !== tag && bookmark.tags.includes(name));
  const changes = {};
  if (!bookmark.tags.includes(tag)) changes.addTags = [tag];
  if (stale.length > 0) changes.removeTags = stale;
  return changes;
};
```

## Tag GitHub repositories

Tags GitHub repository pages “github”, with the repository's name, and with the part, such as “issue”.

Runs when you save a page or update it from the page once you turn it on.

| Setting | What it does |
|---|---|
| `TAG` | The tag for every page of a GitHub repository. |
| `NAME_TAGS` | Set to false to leave out the tag with the repository's name, such as "sveltejs/svelte". |
| `PART_TAGS` | Tags for parts of a repository, by the part of the address after the repository's name. |
| `NOT_ACCOUNTS` | GitHub's own top-level pages, whose addresses look like an account's. |

```js
// The tag for every page of a GitHub repository.
const TAG = "github";
// Set to false to leave out the tag with the repository's name, such as "sveltejs/svelte".
const NAME_TAGS = true;
// Tags for parts of a repository, by the part of the address after the repository's name.
const PART_TAGS = { issues: "issue", pull: "pull-request", discussions: "discussion", releases: "release", wiki: "wiki" };
// GitHub's own top-level pages, whose addresses look like an account's.
const NOT_ACCOUNTS = [
  "about", "account", "accounts", "admin", "advisories", "api", "apps", "articles", "blog", "business", "careers",
  "codespaces", "collections", "community", "contact", "copilot", "customer-stories", "dashboard", "discussions",
  "downloads", "education", "enterprise", "enterprises", "events", "explore", "features", "git-guides", "github",
  "home", "issues", "join", "login", "logout", "marketplace", "mobile", "new", "notifications", "open-source", "orgs",
  "organizations", "partners", "premium-support", "pricing", "pulls", "readme", "repositories", "resources", "search",
  "security", "sessions", "settings", "signup", "site", "sitemap", "solutions", "sponsors", "stars", "status", "team",
  "teams", "topics", "trending", "trust", "users", "watching", "why-github",
];

export default (bookmark) => {
  if (bookmark.hostname !== "github.com" && bookmark.hostname !== "www.github.com") return;
  const [account, name, part] = bookmark.pathname.split("/").filter(Boolean);
  if (account === undefined || name === undefined || NOT_ACCOUNTS.includes(account.toLowerCase())) return;
  const repository = name.replace(/\.git$/i, "");
  // GitHub's naming rules: accounts of up to 39 letters, digits, and single inner hyphens; repositories of up to 100 letters, digits, ".", "-", and "_".
  if (!/^[a-z\d](?:-?[a-z\d]){0,38}$/i.test(account) || !/^[\w.-]{1,100}$/.test(repository) || repository === "." || repository === "..") return;
  const tags = [TAG];
  const named = (account + "/" + repository).toLowerCase();
  // A tag holds at most 100 characters.
  if (NAME_TAGS && named.length <= 100) tags.push(named);
  if (part !== undefined && Object.hasOwn(PART_TAGS, part)) tags.push(PART_TAGS[part]);
  const added = tags.filter((tag) => !bookmark.tags.includes(tag));
  if (added.length > 0) return { addTags: added };
};
```

## Resurface old bookmarks

Every week, tags a few bookmarks you saved over 6 months ago “resurface”, so you see them again.

The number of picks grows with your library: about 1 in 50 of your old bookmarks, so 20 a week if you have 1,000. Each week's run tags the new picks and removes the tag from the last ones.

Runs weekly on All bookmarks once you turn it on.

| Setting | What it does |
|---|---|
| `TAG` | The tag for this week's picks. Click it in the sidebar to see them. |
| `MIN_AGE_DAYS` | Only bookmarks saved at least this many days ago come back. |
| `ONE_IN` | About one in this many old bookmarks comes back each week. |

```js
// The tag for this week's picks. Click it in the sidebar to see them.
const TAG = "resurface";
// Only bookmarks saved at least this many days ago come back.
const MIN_AGE_DAYS = 180;
// About one in this many old bookmarks comes back each week.
const ONE_IN = 50;

export default (bookmark) => {
  const DAY = 24 * 60 * 60 * 1000;
  const old = Date.now() - bookmark.savedAt >= MIN_AGE_DAYS * DAY;
  // The same bookmarks come back all week, and others the next week.
  const week = Math.floor(Date.now() / (7 * DAY));
  const picked = old && hash(bookmark.id + ":" + week) % ONE_IN === 0;
  const tagged = bookmark.tags.includes(TAG);
  if (picked && !tagged) return { addTags: [TAG] };
  if (!picked && tagged) return { removeTags: [TAG] };
};

// A number from the text that changes when any character does (FNV-1a).
function hash(text) {
  let value = 2166136261;
  for (let i = 0; i < text.length; i++) {
    value ^= text.charCodeAt(i);
    value = Math.imul(value, 16777619) >>> 0;
  }
  return value;
}
```
