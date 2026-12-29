import type { BookmarkView, HostFetch, ProposedChanges } from "@bkmrk/rules";

// One worked example per recipe, keyed by the recipe's heading under
// "## Examples" in docs/RULE-API.md. `test/recipes.test.ts` runs each recipe
// on its example in the rule sandbox and checks the changes.

export interface RecipeExample {
  bookmark: Partial<BookmarkView>;
  savedDaysAgo?: number;
  /** The rule gets the network permission and `fetch` answers with these headers. */
  responseHeaders?: [string, string][];
  changes: ProposedChanges;
}

export const BASE: BookmarkView = {
  id: "0192f3a0-0000-7000-8000-000000000001",
  address: "https://example.com/",
  origin: "https://example.com",
  protocol: "https:",
  host: "example.com",
  hostname: "example.com",
  port: "",
  pathname: "/",
  search: "",
  hash: "",
  params: [],
  title: "Example",
  notes: "",
  tags: [],
  collections: [],
  text: "",
  archived: false,
  starred: false,
  savedAt: Date.UTC(2026, 0, 1),
  changedAt: Date.UTC(2026, 0, 1),
  type: null,
  kinds: [],
  details: null,
  suggestedTags: [],
  link: null,
};

const page = (address: string): Partial<BookmarkView> => {
  const url = new URL(address);
  return {
    address,
    origin: url.origin,
    host: url.host,
    hostname: url.hostname,
    pathname: url.pathname,
    search: url.search,
    hash: url.hash,
    params: [...url.searchParams],
  };
};

export const RECIPE_EXAMPLES: Record<string, RecipeExample> = {
  "Tag by site": {
    bookmark: page("https://news.ycombinator.com/news"),
    changes: { addTags: ["news"] },
  },
  "Tag by keyword": {
    bookmark: { title: "Weeknight lentil soup recipe", text: "Ingredients: lentils, onion, cumin." },
    changes: { addTags: ["recipe"] },
  },
  "Add to a collection by site": {
    bookmark: page("https://docs.python.org/3/library/asyncio.html"),
    changes: { addCollections: [["Reference", "Docs"]] },
  },
  "Strip tracking parameters": {
    bookmark: page("https://example.com/post?id=7&utm_source=newsletter&utm_medium=email"),
    changes: { address: "https://example.com/post?id=7" },
  },
  "Estimate reading time": {
    bookmark: { text: "word ".repeat(1800), tags: ["2-min"] },
    changes: { addTags: ["8-min"], removeTags: ["2-min"] },
  },
  "Archive when older than N days": {
    bookmark: {},
    savedDaysAgo: 120,
    changes: { archived: true },
  },
  "Tag by page language (needs `network`)": {
    bookmark: page("https://www.spiegel.de/"),
    responseHeaders: [["content-language", "de-DE"]],
    changes: { addTags: ["lang:de-de"] },
  },
};

export function exampleView(example: RecipeExample, now: number): BookmarkView {
  return { ...BASE, ...example.bookmark, ...(example.savedDaysAgo !== undefined && { savedAt: now - example.savedDaysAgo * 24 * 60 * 60 * 1000 }) };
}

export function exampleFetch(example: RecipeExample): HostFetch | undefined {
  const headers = example.responseHeaders;
  if (headers === undefined) return undefined;
  return async (request) => ({ status: 200, statusText: "OK", url: request.url, redirected: false, headers, body: "" });
}

const quote = (value: string) => `“${value}”`;
const list = (values: string[]) => (values.length < 3 ? values.join(" and ") : `${values.slice(0, -1).join(", ")}, and ${values.at(-1)}`);

export function describeChanges(changes: ProposedChanges): string {
  const parts: string[] = [];
  if (changes.addTags?.length) parts.push(`adds the tag${changes.addTags.length > 1 ? "s" : ""} ${list(changes.addTags.map(quote))}`);
  if (changes.removeTags?.length) parts.push(`removes the tag${changes.removeTags.length > 1 ? "s" : ""} ${list(changes.removeTags.map(quote))}`);
  if (changes.addCollections?.length) parts.push(`adds it to ${list(changes.addCollections.map((path) => path.join(" › ")))}`);
  if (changes.removeCollections?.length) parts.push(`removes it from ${list(changes.removeCollections.map((path) => path.join(" › ")))}`);
  if (changes.title !== undefined) parts.push(`sets the title to ${quote(changes.title)}`);
  if (changes.notes !== undefined) parts.push("sets the notes");
  if (changes.address !== undefined) parts.push(`sets the address to \`${changes.address}\``);
  if (changes.archived !== undefined) parts.push(changes.archived ? "archives it" : "unarchives it");
  if (changes.remove) parts.push("removes it");
  return parts.length === 0 ? "changes nothing" : list(parts);
}

export function describeBookmark(example: RecipeExample): string {
  const { address, title, tags, text } = example.bookmark;
  const phrases: string[] = [];
  if (address !== undefined) phrases.push(`at \`${address}\``);
  if (title !== undefined) phrases.push(`titled ${quote(title)}`);
  if (tags !== undefined && tags.length > 0) phrases.push(`tagged ${list(tags.map(quote))}`);
  if (text !== undefined) {
    const words = text.split(/\s+/).filter(Boolean).length;
    phrases.push(words > 20 ? `with ${words.toLocaleString("en-US")} words of page text` : `with the page text ${quote(text)}`);
  }
  if (example.savedDaysAgo !== undefined) phrases.push(`saved ${example.savedDaysAgo} days ago`);
  if (example.responseHeaders !== undefined) {
    phrases.push(`on a server that answers with ${list(example.responseHeaders.map(([name, value]) => `\`${name}: ${value}\``))}`);
  }
  return phrases.join(" ");
}
