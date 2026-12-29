import { writeFile } from "node:fs/promises";
import { env } from "node:process";
import { beforeAll, expect, test } from "vitest";
import doc from "../../../docs/RECIPES.md?raw";
import type { BookmarkView, HostFetch, ProposedChanges, RuleFetchRequest, RunOptions } from "./contract.ts";
import { MAX_COLLECTION_DEPTH, type Collection } from "@bkmrk/core";
import { deviceA, Replica } from "@bkmrk/core/test-helpers";
import { planChanges } from "./plan.ts";
import { RECIPES, type Recipe } from "./recipes.ts";
import { createSandbox, type Sandbox } from "./sandbox.ts";
import { testView } from "./test-helpers.ts";

let sandbox: Sandbox;

beforeAll(async () => {
  sandbox = await createSandbox();
});

const DAY = 24 * 60 * 60 * 1000;
const words = (count: number) => Array.from({ length: count }, (_, i) => `word${i % 97}`).join(" ");

function statusFetch(statuses: (request: RuleFetchRequest) => number | Error, requests: RuleFetchRequest[] = []): HostFetch {
  return async (request) => {
    requests.push(request);
    const status = statuses(request);
    if (status instanceof Error) throw status;
    return { status, statusText: "", url: request.url, redirected: false, headers: [], body: "" };
  };
}
const network = (fetch: HostFetch): RunOptions => ({ permissions: ["network"], fetch });

const recipe = (id: string): Recipe => {
  const found = RECIPES.find((item) => item.id === id);
  if (found === undefined) throw new Error(`no recipe ${id}`);
  return found;
};

async function changes(id: string, view: Partial<BookmarkView>, options?: RunOptions): Promise<ProposedChanges> {
  const result = await sandbox.run(recipe(id).code, testView(view), options);
  if (!result.ok) throw new Error(`${id} failed: ${result.error.kind}: ${result.error.message}`);
  return result.changes;
}

function located(address: string): Partial<BookmarkView> {
  const url = new URL(address);
  return { address: url.href, origin: url.origin, protocol: url.protocol, host: url.host, hostname: url.hostname, port: url.port, pathname: url.pathname, search: url.search, hash: url.hash, params: [...url.searchParams] };
}

const CASES: Record<string, [Partial<BookmarkView>, ProposedChanges][]> = {
  "tag-by-site": [
    [{ hostname: "www.youtube.com" }, { addTags: ["video"] }],
    [{ hostname: "gist.github.com" }, { addTags: ["code"] }],
    [{ hostname: "github.com", tags: ["code"] }, {}],
    [{ hostname: "notgithub.com" }, {}],
  ],
  "auto-tag": [
    [{ suggestedTags: [{ tag: "baking", score: 0.9 }, { tag: "bread", score: 0.85 }, { tag: "food", score: 0.75 }] }, { addTags: ["baking"] }],
    [{ suggestedTags: [{ tag: "baking", score: 0.9 }, { tag: "bread", score: 0.8 }], tags: ["baking"] }, { addTags: ["bread"] }],
    [{ suggestedTags: [{ tag: "baking", score: 0.79 }] }, {}],
    [{ suggestedTags: [{ tag: "baking", score: 0.8 }] }, { addTags: ["baking"] }],
    [{ suggestedTags: [{ tag: "baking", score: 0.9 }], tags: ["baking"] }, {}],
    [{ suggestedTags: [] }, {}],
  ],
  "tag-by-keyword": [
    [{ title: "Weeknight Recipes" }, { addTags: ["recipe"] }],
    [{ title: "Japan", notes: "", text: "Our itinerary for April" }, { addTags: ["travel"] }],
    [{ title: "How to bake bread", text: "Two tablespoons of salt" }, { addTags: ["howto", "recipe"] }],
    [{ title: "Unflightworthy planes" }, {}],
    [{ title: "Recipe", tags: ["recipe"] }, {}],
    [{ title: "How  to bake" }, { addTags: ["howto"] }],
    [{ title: "Bread", text: "Here is how\nto bake it, step\tby  step." }, { addTags: ["howto"] }],
  ],
  "file-into-collection": [
    [{ hostname: "docs.python.org" }, { addCollections: [["Reference", "Python"]] }],
    [{ hostname: "www.youtube.com" }, { addCollections: [["Watch later"]] }],
    [{ hostname: "docs.python.org", collections: [["Inbox"]] }, {}],
    [{ hostname: "example.com" }, {}],
  ],
  "file-by-type": [
    [{ type: "recipe", details: { type: "recipe", name: "Soup" } }, { addCollections: [["Recipes"]] }],
    [{ type: "recipe", details: { type: "recipe", name: "Soup" }, collections: [["recipes"]] }, {}],
    [{ type: "product", details: { type: "product", name: "Kettle" } }, { addCollections: [["Wishlist"]] }],
    [{ type: "article", details: { type: "article", headline: "News" } }, { addTags: ["to-read"] }],
    [{ type: "article", details: { type: "article", headline: "News" }, tags: ["to-read"] }, {}],
    [{ type: "paper", details: { type: "paper", title: "Lantern Fish", authors: ["Ana Ferro"] } }, { addTags: ["to-read"] }],
    [{ type: "paper", details: { type: "paper", title: "Lantern Fish", authors: ["Ana Ferro"] }, tags: ["to-read"] }, {}],
    [{ type: "video", details: { type: "video", channel: "Envenom" } }, { addTags: ["to-watch"] }],
    [{ type: "movie", details: { type: "movie", kind: "movie" } }, { addTags: ["to-watch"] }],
    [{ type: "movie", details: { type: "movie", kind: "movie" }, tags: ["to-watch"] }, {}],
    [{ type: "podcast", details: { type: "podcast", kind: "episode" } }, {}],
    [{ type: "question", details: { type: "question", body: [{ text: "Why does my kettle whistle?" }], answers: 2 } }, {}],
    [{}, {}],
  ],
  "strip-tracking": [
    [located("https://example.com/a?utm_source=x&id=1&fbclid=y#h"), { address: "https://example.com/a?id=1#h" }],
    [located("https://example.com/a?UTM_Medium=x"), { address: "https://example.com/a" }],
    [located("https://example.com/s?q=a+b%20c&gclid=1&flag"), { address: "https://example.com/s?q=a+b%20c&flag" }],
    [located("https://user:pass@example.com:8080/a?utm_source=x&id=1#h"), { address: "https://user:pass@example.com:8080/a?id=1#h" }],
    [located("https://example.com/a?&utm_source=x"), { address: "https://example.com/a" }],
    [located("https://example.com/a?b=1&utm_source=x;c=2"), {}],
    [located("https://example.com/a?id=1&q=utm_source"), {}],
    [located("https://example.com/a"), {}],
  ],
  "flag-duplicates": [
    [{ hostname: "m.wikipedia.org" }, { addTags: ["duplicate?"] }],
    [{ pathname: "/news/story/amp" }, { addTags: ["duplicate?"] }],
    [{ params: [["utm_source", "x"]] }, { addTags: ["duplicate?"] }],
    [{ pathname: "/blog/index.html" }, { addTags: ["duplicate?"] }],
    [{ hostname: "mail.example.com", pathname: "/amplifier" }, {}],
    [{ hostname: "m.wikipedia.org", tags: ["duplicate?"] }, {}],
    [{ hostname: "mobile.de", pathname: "/cars" }, {}],
    [{ hostname: "amp.dev", pathname: "/" }, {}],
    [{ hostname: "m.me", pathname: "/x" }, {}],
    [{ hostname: "m.example.co.uk", pathname: "/" }, { addTags: ["duplicate?"] }],
  ],
  "archive-unread": [
    [{ savedAt: Date.now() - 31 * DAY }, { archived: true }],
    [{ savedAt: Date.now() - 29 * DAY }, {}],
    [{ savedAt: Date.now() - 31 * DAY, tags: ["read"] }, {}],
    [{ savedAt: Date.now() - 31 * DAY, archived: true }, {}],
  ],
  "reading-time": [
    [{ text: words(900) }, { addTags: ["5-min"] }],
    [{ text: words(2_000), tags: ["5-min", "saved"] }, { addTags: ["10-min"], removeTags: ["5-min"] }],
    [{ text: words(10_000) }, { addTags: ["long-read"] }],
    [{ text: "a few words", tags: ["5-min"] }, {}],
    [{ text: "日本語".repeat(800) }, { addTags: ["10-min"] }],
    [{ text: "这是一个很长的中文句子。".repeat(300) }, { addTags: ["20-min"] }],
    [{ text: "สวัสดีครับ".repeat(330) }, { addTags: ["20-min"] }],
    [{ text: "。、 — ！" }, {}],
    [{ text: "" }, {}],
  ],
  "github-repos": [
    [{ hostname: "github.com", pathname: "/sveltejs/svelte" }, { addTags: ["github", "sveltejs/svelte"] }],
    [{ hostname: "github.com", pathname: "/SvelteJS/Svelte/issues/12" }, { addTags: ["github", "issue", "sveltejs/svelte"] }],
    [{ hostname: "github.com", pathname: "/a/b/pull/3/files", tags: ["github"] }, { addTags: ["a/b", "pull-request"] }],
    [{ hostname: "github.com", pathname: "/sveltejs" }, {}],
    [{ hostname: "github.com", pathname: "/settings/profile" }, {}],
    [{ hostname: "example.com", pathname: "/sveltejs/svelte" }, {}],
    [{ hostname: "github.com", pathname: "/foo/bar.git" }, { addTags: ["foo/bar", "github"] }],
    [{ hostname: "github.com", pathname: "/foo/%E2%9C%93" }, {}],
    [{ hostname: "github.com", pathname: "/-foo/bar" }, {}],
    [{ hostname: "github.com", pathname: `/${"a".repeat(39)}/${"b".repeat(100)}` }, { addTags: ["github"] }],
    ...["users/foo/projects/1", "advisories/GHSA-abcd-efgh-ijkl", "solutions/ci-cd", "resources/articles/ai", "customer-stories/x", "readme/guides/x", "stars/foo/lists/bar", "account/billing", "site/terms", "security/advanced-security", "organizations/x/settings"].map(
      (path): [Partial<BookmarkView>, ProposedChanges] => [{ hostname: "github.com", pathname: `/${path}` }, {}],
    ),
  ],
};

test("every recipe has cases here", () => {
  expect([...Object.keys(CASES), "dead-links", "resurface"].sort()).toEqual(RECIPES.map((item) => item.id).sort());
});

test.each(Object.entries(CASES).flatMap(([id, cases]) => cases.map(([view, expected]) => [id, JSON.stringify(view), view, expected] as const)))("%s on %s", async (id, _, view, expected) => {
  expect(await changes(id, view)).toEqual(expected);
});

test("dead-links tags pages whose GET answers 404 or 410, confirms a HEAD that says gone with a GET, skips sign-in sites, and takes the tag off a page that answers", async () => {
  const requests: RuleFetchRequest[] = [];
  const statuses = new Map([
    ["https://gone.example.org/", 404],
    ["https://removed.example.org/", 410],
    ["https://back.example.org/", 200],
    ["https://moved.example.org/", 301],
  ]);
  const fetch = statusFetch((request) => {
    if (request.url === "https://nohead.example.org/") return request.method === "HEAD" ? 405 : 410;
    if (request.url === "https://redirect.example.org/") return new Error("the server answered with a redirect, and rules don't follow redirects");
    return statuses.get(request.url) ?? 200;
  }, requests);
  expect(await changes("dead-links", at("https://gone.example.org/"), network(fetch))).toEqual({ addTags: ["dead-link"] });
  expect(await changes("dead-links", at("https://removed.example.org/", ["dead-link"]), network(fetch))).toEqual({});
  expect(await changes("dead-links", at("https://back.example.org/", ["dead-link"]), network(fetch))).toEqual({ removeTags: ["dead-link"] });
  expect(await changes("dead-links", at("https://moved.example.org/", ["dead-link"]), network(fetch))).toEqual({});
  expect(await changes("dead-links", at("https://back.example.org/"), network(fetch))).toEqual({});
  requests.length = 0;
  expect(await changes("dead-links", at("https://nohead.example.org/"), network(fetch))).toEqual({ addTags: ["dead-link"] });
  expect(requests.map((request) => request.method)).toEqual(["HEAD", "GET"]);

  const failed = await sandbox.run(recipe("dead-links").code, testView(at("https://redirect.example.org/")), network(fetch));
  expect(failed).toMatchObject({ ok: true, changes: {}, logs: [{ level: "log", text: "the server answered with a redirect, and rules don't follow redirects" }] });
});

const at = (address: string, tags: string[] = []) => ({ address, hostname: new URL(address).hostname, tags });

test("dead-links follows Check links' findings when the bookmark has them, and sends nothing", async () => {
  const requests: RuleFetchRequest[] = [];
  const fetch = network(statusFetch(() => 200, requests));
  const checked = (status: "ok" | "broken" | "moved" | "pending" | "unknown" | "redirects" | "skipped", tags: string[] = []) => ({ ...at("https://example.org/page", tags), link: { status, checkedAt: Date.UTC(2026, 0, 2) } });
  expect(await changes("dead-links", checked("broken"), fetch)).toEqual({ addTags: ["dead-link"] });
  expect(await changes("dead-links", checked("broken", ["dead-link"]), fetch)).toEqual({});
  expect(await changes("dead-links", checked("ok", ["dead-link"]), fetch)).toEqual({ removeTags: ["dead-link"] });
  expect(await changes("dead-links", checked("moved", ["dead-link"]), fetch)).toEqual({ removeTags: ["dead-link"] });
  for (const status of ["pending", "unknown", "redirects", "skipped"] as const) expect(await changes("dead-links", checked(status, ["dead-link"]), fetch), status).toEqual({});
  expect(requests).toEqual([]);
  expect(await sandbox.run(recipe("dead-links").code, testView(checked("broken")))).toMatchObject({ ok: true, changes: { addTags: ["dead-link"] } });
});

test("dead-links tags a page only when a GET answers 404 or 410, whatever a HEAD answered", async () => {
  const requests: RuleFetchRequest[] = [];
  expect(await changes("dead-links", at("https://gone.example.org/"), network(statusFetch(() => 404, requests)))).toEqual({ addTags: ["dead-link"] });
  expect(requests.map((request) => request.method)).toEqual(["HEAD", "GET"]);
  expect(await changes("dead-links", at("https://flaky.example.org/"), network(statusFetch((request) => (request.method === "HEAD" ? 404 : 200))))).toEqual({});
  expect(await changes("dead-links", at("https://flaky.example.org/"), network(statusFetch((request) => (request.method === "HEAD" ? 410 : 200))))).toEqual({});
});

test("dead-links leaves sites that answer 404 for private pages alone, and sends them nothing", async () => {
  const requests: RuleFetchRequest[] = [];
  const notFound = network(statusFetch(() => 404, requests));
  expect(await changes("dead-links", at("https://github.com/me/private"), notFound)).toEqual({});
  expect(await changes("dead-links", at("https://gist.github.com/me/1"), notFound)).toEqual({});
  expect(await changes("dead-links", at("https://gitlab.com/me/private"), notFound)).toEqual({});
  expect(requests).toEqual([]);
});

test("resurface tags about one in 50 old bookmarks for the week, the same ones on every run, and takes the tag off the rest", async () => {
  const fnv = (text: string) => {
    let value = 2166136261;
    for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 16777619) >>> 0;
    return value;
  };
  const views = Array.from({ length: 600 }, (_, i) => testView({ id: `01000000-0000-7000-8000-${String(i).padStart(12, "0")}`, savedAt: Date.now() - 200 * DAY }));
  const week = Math.floor(Date.now() / (7 * DAY));
  const expected = new Set(views.filter((view) => fnv(`${view.id}:${week}`) % 50 === 0).map((view) => view.id));
  const code = recipe("resurface").code;
  const first = await sandbox.runMany(code, views);
  const picked = views.filter((_, i) => first[i]?.ok === true && JSON.stringify((first[i] as { changes: ProposedChanges }).changes) === '{"addTags":["resurface"]}').map((view) => view.id);
  expect(new Set(picked)).toEqual(expected);
  expect(picked.length).toBeGreaterThan(0);
  expect(picked.length).toBeLessThan(40);
  expect(first.every((result) => result.ok)).toBe(true);

  const again = await sandbox.runMany(code, views.map((view) => ({ ...view, tags: expected.has(view.id) ? ["resurface"] : [] })));
  expect(again.every((result) => result.ok && Object.keys(result.changes).length === 0)).toBe(true);
  expect(await changes("resurface", { id: views[0]?.id as string, savedAt: Date.now() - 200 * DAY, tags: ["resurface"] })).toEqual(expected.has(views[0]?.id as string) ? {} : { removeTags: ["resurface"] });
  const young = await sandbox.runMany(code, views.map((view) => ({ ...view, savedAt: Date.now() - 10 * DAY })));
  expect(young.every((result) => result.ok && Object.keys(result.changes).length === 0)).toBe(true);
}, 60_000);

function fileInto(path: string[], onlyUnfiled = true): string {
  const code = recipe("file-into-collection").code;
  const edited = code.replace('["Reference", "Python"]', JSON.stringify(path)).replace("ONLY_UNFILED = true", `ONLY_UNFILED = ${onlyUnfiled}`);
  expect(edited).not.toBe(code);
  return edited;
}

test("file-into-collection files a bookmark held 32 deep, and a path of 10 names plans and applies while one of 11 fails", async () => {
  const deep = Array.from({ length: MAX_COLLECTION_DEPTH }, (_, i) => `Level ${i + 1}`);
  const filed = await sandbox.run(fileInto(["Reference", "Python"], false), testView({ hostname: "docs.python.org", collections: [deep] }));
  expect(filed).toMatchObject({ ok: true, changes: { addCollections: [["Reference", "Python"]] } });

  const ten = Array.from({ length: 10 }, (_, i) => `Shelf ${i + 1}`);
  const tooLong = await sandbox.run(fileInto([...ten, "Shelf 11"]), testView({ hostname: "docs.python.org", collections: [] }));
  expect(tooLong).toMatchObject({ ok: false, error: { message: expect.stringContaining("collection must hold at most 10 names") } });

  const result = await sandbox.run(fileInto(ten), testView({ hostname: "docs.python.org", collections: [] }));
  if (!result.ok) throw new Error(result.error.message);
  const replica = new Replica(deviceA);
  const [rule, bookmark] = [replica.newId(), replica.newId()];
  await replica.apply([
    { kind: "rule", type: "create", id: rule, set: { name: "Add to a collection by site" } },
    { kind: "bookmark", type: "create", id: bookmark, set: { address: "https://docs.python.org/3/" } },
  ]);
  const plan = await planChanges(replica, [{ bookmark, changes: result.changes }], replica.newId);
  expect(plan.skipped).toEqual([]);
  await replica.apply(plan.changes, { type: "rule", rule });
  const collections = [...replica.records.values()].filter((record): record is Collection => "parent" in record);
  const shelf = (name: string) => collections.find((collection) => collection.name === name);
  expect((await replica.get("bookmark", bookmark))?.collections).toEqual([shelf("Shelf 10")?.id]);
  expect(ten.map((name) => shelf(name)?.parent ?? null)).toEqual([null, ...ten.slice(0, -1).map((name) => shelf(name)?.id)]);
});

const STRESS: BookmarkView[] = [
  testView(),
  testView({ address: "https://example.com/", origin: "https://example.com", host: "example.com", hostname: "example.com", pathname: "/", title: "", text: "" }),
  testView({
    title: "t".repeat(2_000),
    notes: "note ".repeat(20_000),
    text: words(10_000).padEnd(100_000, " filler"),
    tags: Array.from({ length: 100 }, (_, i) => `tag-${i}`),
    collections: Array.from({ length: 20 }, (_, i) => Array.from({ length: MAX_COLLECTION_DEPTH }, (_, j) => `C${i}-${j}`)),
    search: "?" + Array.from({ length: 200 }, (_, i) => `utm_${i}=x&k${i}=v`).join("&"),
    params: Array.from({ length: 200 }, (_, i) => [`k${i}`, "v"] as [string, string]),
    pathname: "/" + "a/".repeat(500),
    savedAt: 0,
  }),
];

test("file-by-type tags a paper apart when its tags name the paper's kind, and leaves a kind out when its entry goes", async () => {
  const code = recipe("file-by-type").code;
  const apart = code.replace('const TAGS = { article: "to-read",', 'const TAGS = { paper: "papers", article: "to-read",').replace('const COLLECTIONS = { recipe: "Recipes", product: "Wishlist" }', 'const COLLECTIONS = { recipe: "Recipes" }');
  expect(apart).not.toBe(code);
  const paper = testView({ type: "paper", details: { type: "paper", title: "Lantern Fish" } });
  expect(await sandbox.run(apart, paper)).toMatchObject({ ok: true, changes: { addTags: ["papers"] } });
  expect(await sandbox.run(apart, testView({ type: "article", details: { type: "article", headline: "News" } }))).toMatchObject({ ok: true, changes: { addTags: ["to-read"] } });
  expect(await sandbox.run(apart, testView({ type: "product", details: { type: "product", name: "Kettle" } }))).toMatchObject({ ok: true, changes: {} });
});

test.each(RECIPES.map((item) => [item.id, item] as const))("%s compiles, runs within the default limits, and declares only the permissions it uses", async (_, item) => {
  expect(await sandbox.compile(item.code)).toEqual({ ok: true });
  const uses = /\bfetch\s*\(/.test(item.code);
  expect(item.permissions).toEqual(uses ? ["network"] : []);
  const options = uses ? network(statusFetch(() => 200)) : {};
  for (const view of STRESS) {
    const result = await sandbox.run(item.code, view, options);
    expect(result, `${item.id} on a bookmark at ${view.address}`).toMatchObject({ ok: true });
  }
  if (uses) {
    const without = await sandbox.run(item.code, testView({ address: "https://example.com/", hostname: "example.com" }));
    expect(without).toMatchObject({ ok: false, error: { kind: "permission" } });
  }
});

test.each(RECIPES.map((item) => [item.id, item] as const))("%s keeps its settings in commented constants above the rule", (id, item) => {
  const head = item.code.slice(0, item.code.indexOf("\nexport default"));
  const lines = head.split("\n");
  const constants = settings(item);
  expect(constants.length).toBeGreaterThan(0);
  lines.forEach((line, i) => {
    if (!line.startsWith("const ")) return;
    expect(line, `${id} line ${i + 1}`).toMatch(/^const [A-Z][A-Z0-9_]* = /);
    expect(lines[i - 1], `the line above ${id}'s ${line}`).toMatch(/^\/\/ \S/);
  });
  expect(item.description).not.toContain("\n");
});

function settings(item: Recipe): { name: string; text: string }[] {
  return [...item.code.matchAll(/^\/\/ (.+)\nconst ([A-Z][A-Z0-9_]*) = /gm)].map((match) => ({ name: match[2] as string, text: match[1] as string }));
}

function triggerText(item: Recipe): string {
  const { trigger } = item;
  if (trigger.type !== "schedule") return "when you save a page or update it from the page";
  const every = trigger.everyMinutes === 24 * 60 ? "daily" : trigger.everyMinutes === 7 * 24 * 60 ? "weekly" : `every ${trigger.everyMinutes} minutes`;
  if (trigger.view.type !== "all") throw new Error(`${item.id}: describe its view here`);
  return `${every} on All bookmarks`;
}

function recipesPage(): string {
  const intro = [
    "# Recipes",
    "",
    "bkmrk comes with these rules. Pick one from New rule, or from the Rules view while you have no rules. It becomes your own rule to edit, and stays off and without network access until you turn them on. You can change its settings at the top of the code.",
    "",
    "`packages/rules/src/recipes.test.ts` runs every recipe and checks this page against `packages/rules/src/recipes/`; `WRITE_RECIPES=1 pnpm vitest run --project node recipes` writes it again.",
  ];
  const sections = RECIPES.map((item) => {
    const lines = [`## ${item.name}`, "", item.description, ""];
    if (item.details !== undefined) lines.push(item.details, "");
    lines.push(item.trigger.type === "manual" ? "Runs only when you run it." : `Runs ${triggerText(item)} once you turn it on.`, "");
    if (item.permissions.includes("network")) lines.push("Needs network access: set the editor's Network to On.", "");
    lines.push("| Setting | What it does |", "|---|---|", ...settings(item).map(({ name, text }) => `| \`${name}\` | ${text.replace(/"([\w.-]+\.\w+)"/g, "`$1`")} |`), "");
    lines.push("```js", item.code.trimEnd(), "```");
    return lines.join("\n");
  });
  return `${[intro.join("\n"), ...sections].join("\n\n")}\n`;
}

test("docs/RECIPES.md lists every recipe with its description, trigger, constants, and code", async () => {
  const page = recipesPage();
  if (env.WRITE_RECIPES === "1") await writeFile(new URL("../../../docs/RECIPES.md", import.meta.url), page);
  else expect(doc).toBe(page);
});
