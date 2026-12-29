import { beforeAll, expect, test } from "vitest";
import doc from "../../../docs/RULE-API.md?raw";
import type { BookmarkView, HostFetch, ProposedChanges, RunOptions } from "./contract.ts";
import { createSandbox, type Sandbox } from "./sandbox.ts";
import { testView } from "./test-helpers.ts";

let sandbox: Sandbox;

beforeAll(async () => {
  sandbox = await createSandbox();
});

function examples(): Map<string, string> {
  const blocks = new Map<string, string>();
  const [intro = "", examplesPart = ""] = doc.split("\n## Examples\n");
  const first = /```js\n([\s\S]*?)```/.exec(intro);
  if (first?.[1] !== undefined) blocks.set("introduction", first[1]);
  for (const section of examplesPart.split("\n### ").slice(1)) {
    const heading = section.slice(0, section.indexOf("\n"));
    const code = /```js\n([\s\S]*?)```/.exec(section)?.[1];
    if (code !== undefined) blocks.set(heading, code);
  }
  return blocks;
}

const DAY = 24 * 60 * 60 * 1000;
const languageFetch: HostFetch = async (request) => ({
  status: 200,
  statusText: "OK",
  url: request.url,
  redirected: false,
  headers: [["content-language", "de-DE, en"]],
  body: "",
});

const CASES: Record<string, [Partial<BookmarkView>, ProposedChanges, RunOptions?][]> = {
  introduction: [
    [{ host: "github.com" }, { addTags: ["code"], addCollections: [["Repos"]] }],
    [{ host: "example.com", text: "x".repeat(12001) }, { addTags: ["longread"] }],
    [{ host: "example.com" }, {}],
  ],
  "Tag by site": [
    [{ hostname: "news.ycombinator.com" }, { addTags: ["news"] }],
    [{ hostname: "example.com" }, {}],
  ],
  "Tag by keyword": [
    [{ title: "Weeknight Recipe", text: "Book the flight first." }, { addTags: ["recipe", "travel"] }],
    [{ title: "Nothing", text: "" }, {}],
  ],
  "Add to a collection by site": [
    [{ hostname: "docs.python.org" }, { addCollections: [["Reference", "Docs"]] }],
    [{ hostname: "example.com", pathname: "/docs/intro" }, { addCollections: [["Reference", "Docs"]] }],
    [{ hostname: "example.com", pathname: "/blog" }, {}],
  ],
  "Strip tracking parameters": [
    [
      { origin: "https://example.com", pathname: "/a", hash: "#h", params: [["utm_source", "x"], ["id", "1"], ["fbclid", "y"]] },
      { address: "https://example.com/a?id=1#h" },
    ],
    [{ origin: "https://example.com", pathname: "/a", params: [["utm_medium", "x"]] }, { address: "https://example.com/a" }],
    [{ params: [["id", "1"]] }, {}],
  ],
  "Estimate reading time": [
    [{ text: "word ".repeat(900), tags: ["2-min", "saved"] }, { addTags: ["4-min"], removeTags: ["2-min"] }],
    [{ text: "a few words" }, { addTags: ["1-min"] }],
    [{ text: "" }, {}],
  ],
  "Archive when older than N days": [
    [{ savedAt: Date.now() - 91 * DAY }, { archived: true }],
    [{ savedAt: Date.now() - 89 * DAY }, {}],
    [{ savedAt: Date.now() - 91 * DAY, archived: true }, {}],
  ],
  "Tag by page language (needs `network`)": [[{}, { addTags: ["lang:de-de"] }, { permissions: ["network"], fetch: languageFetch }]],
};

test("the page's examples are the ones this file runs", () => {
  expect([...examples().keys()].sort()).toEqual(Object.keys(CASES).sort());
});

test.each(Object.entries(CASES))("%s", async (name, cases) => {
  const source = examples().get(name) as string;
  for (const [view, changes, options] of cases) {
    const result = await sandbox.run(source, testView(view), options);
    expect(result).toMatchObject({ ok: true });
    if (result.ok) expect(result.changes).toEqual(changes);
  }
});
