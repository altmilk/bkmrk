import { createSandbox, type BookmarkView, type HostFetch, type ProposedChanges, type RunOptions, type Sandbox } from "@bkmrk/rules";
import { RECIPES } from "@bkmrk/rules/recipes";
import { readRuleFile } from "@bkmrk/rules/rule-file";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { addressFields, type Example, GALLERY_DIR, type GalleryRule, readGallery, readGalleryRule } from "../scripts/gallery.ts";
import { downloads, galleryEntries, galleryPages, SUBMIT_FORM, prose, RECIPE_FACTS, settings } from "../scripts/gallery-pages.ts";

const rules = readGallery();
const entries = galleryEntries(rules);
const examples = rules.flatMap((rule) => rule.examples.map((example) => [rule.slug, example.name, rule, example] as const));
const each = <T extends { slug: string }>(list: T[]) => list.map((item) => [item.slug, item] as const);

let sandbox: Sandbox;
const scratch = mkdtempSync(path.join(tmpdir(), "gallery-"));

beforeAll(async () => {
  sandbox = await createSandbox();
});

afterAll(() => rmSync(scratch, { recursive: true }));

/** Answers each address with the example's response, and records the addresses it was asked for. */
function stubbed(rule: GalleryRule, example: Example, requested: string[] = []): RunOptions {
  if (rule.permissions.length === 0) return {};
  const fetch: HostFetch = async (request) => {
    requested.push(request.url);
    const response = example.responses.get(request.url);
    if (response === undefined) throw new Error(`the example has no response for ${request.url}`);
    return { ...response, statusText: "", url: request.url, redirected: false };
  };
  return { permissions: rule.permissions, fetch };
}

async function run(code: string, view: BookmarkView, options: RunOptions, on = "the example's bookmark"): Promise<ProposedChanges> {
  const result = await sandbox.run(code, view, options);
  if (!result.ok) {
    const { kind, message, line } = result.error;
    throw new Error(`rule.js failed on ${on}: ${kind} error${line === undefined ? "" : ` on line ${line}`}: ${message}`);
  }
  return result.changes;
}

function applied(view: BookmarkView, changes: ProposedChanges): BookmarkView {
  const { addTags = [], removeTags = [], addCollections = [], removeCollections = [], address, remove, ...fields } = changes;
  expect(remove).toBeUndefined();
  const same = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify(b);
  return {
    ...view,
    ...fields,
    ...(address !== undefined && addressFields(new URL(address))),
    tags: [...new Set([...view.tags, ...addTags])].filter((tag) => !removeTags.includes(tag)).sort(),
    collections: [...view.collections, ...addCollections].filter((names) => !removeCollections.some((removed) => same(removed, names))),
  };
}

const SECOND_RUN = "a second run must return no changes, so the rule has to check what the bookmark already has, such as !bookmark.tags.includes(TAG)";

test.each(examples)("%s: %s, and a second run changes nothing", async (_slug, _name, rule, example) => {
  const view = example.view(Date.now());
  const requested: string[] = [];
  const options = stubbed(rule, example, requested);
  const changes = await run(rule.code, view, options);
  const missing = requested.filter((address) => !example.responses.has(address));
  expect(missing, "addresses the rule requested that the example has no response for").toEqual([]);
  expect([...example.responses.keys()].filter((address) => !requested.includes(address)), "responses the rule didn't request").toEqual([]);
  expect(changes, "rule.js returned other changes than the example lists").toEqual(example.changes);
  expect(await run(rule.code, applied(view, changes), options), SECOND_RUN).toEqual({});
});

const WORDS = "der the och и de ";

test.each(each(rules))("%s compiles, runs within the default limits, and doesn't remove bookmarks", async (_, rule) => {
  expect(await sandbox.compile(rule.code), "rule.js doesn't compile").toEqual({ ok: true });
  const [first] = rule.examples as [Example, ...Example[]];
  const options = stubbed(rule, first);
  const page = first.view(Date.now());
  const large = { title: "t - ".repeat(500), notes: "note ".repeat(10_000), text: WORDS.repeat(6_000), tags: Array.from({ length: 100 }, (_item, i) => `tag-${i}`), savedAt: 0 };
  const untitled = await run(rule.code, { ...page, title: "", text: "", type: null, kinds: [], details: null }, options, "a bookmark without a title or text");
  const long = await run(rule.code, { ...page, ...large }, options, "a bookmark with a long title, notes, and text and 100 tags");
  for (const changes of [untitled, long]) expect(changes.remove, "a gallery rule can't remove bookmarks").toBeUndefined();
});

test.each(each(rules))("%s keeps its settings in commented constants above the rule", (_, rule) => {
  const head = rule.code.slice(0, rule.code.indexOf("\nexport default"));
  const constants = [...head.matchAll(/^(?:const|let|var) (\w+)/gm)].map((match) => match[1]);
  expect(settings(rule.code).map((setting) => setting.name), "each constant above the rule needs a one-line comment over it; constants that have one").toEqual(constants);
});

const online = rules.filter((rule) => rule.permissions.length > 0);

test.each(each(online))("%s changes nothing when its request fails, and says so without network access", async (_, rule) => {
  const example = rule.examples.find((candidate) => candidate.responses.size > 0) as Example;
  const view = example.view(Date.now());
  const answer = (status: number, body: string): HostFetch => async (request) => ({ status, statusText: "", url: request.url, redirected: false, headers: [], body });
  const failing: HostFetch[] = [
    async () => {
      throw new Error("the connection failed");
    },
    answer(500, "{}"),
    ...["<html>", "null", "[]", "{}"].map((body) => answer(200, body)),
  ];
  for (const fetch of failing) expect(await run(rule.code, view, { permissions: ["network"], fetch }, "a request that fails, where it must return no changes"), "the rule must return no changes when its request fails").toEqual({});
  expect(await sandbox.run(rule.code, view)).toMatchObject({ ok: false, error: { kind: "permission" } });
});

test.each(downloads(entries).map((file, i) => [file.name, file, entries[i]] as const))("%s reads back as the rule it holds", (_, file, entry) => {
  const { name, description, trigger, permissions, code } = entry as (typeof entries)[number];
  expect(readRuleFile(file.text)).toMatchObject({ name, description, trigger, permissions, code });
});

test("the gallery has a page for every recipe and rule, with its whole code, and the index links them all", () => {
  const [index, ...pages] = galleryPages(entries);
  expect(entries.map((entry) => entry.slug)).toEqual([...RECIPES.map((recipe) => recipe.id), ...rules.map((rule) => rule.slug)]);
  pages.forEach((page, i) => {
    expect(page.body).toContain(entries[i]?.code.trimEnd());
    expect(index?.body.split(`](/rules/gallery/${entries[i]?.slug}/)`)).toHaveLength(2);
  });
});

test("the index and gallery/README.md link the form for submitting a rule", () => {
  expect(existsSync(path.join(GALLERY_DIR, "../.github/ISSUE_TEMPLATE", SUBMIT_FORM))).toBe(true);
  for (const text of [galleryPages(entries)[0]?.body, readFileSync(path.join(GALLERY_DIR, "README.md"), "utf8")]) expect(text).toContain(`/issues/new?template=${SUBMIT_FORM})`);
});

test("the gallery states the changes each recipe's code makes", () => {
  expect(Object.keys(RECIPE_FACTS).sort()).toEqual(RECIPES.map((recipe) => recipe.id).sort());
  for (const recipe of RECIPES) {
    const named = [...recipe.code.matchAll(/\b(addTags|removeTags|addCollections|removeCollections)\b|\b(title|notes|address|archived|starred|collection)(?=: )|(?<=return \{ )address\b/g)].map(([field]) => (field === "collection" ? "addCollections" : field));
    expect([...(RECIPE_FACTS[recipe.id]?.changes ?? [])].sort(), recipe.id).toEqual([...new Set(named)].sort());
  }
});

const GOOD = {
  "rule.js": 'export default (bookmark) => {\n  if (bookmark.hostname === "example.com") return { addTags: ["example"] };\n};\n',
  "rule.json": { name: "Tag examples", description: "Tags example pages.", trigger: { type: "save" }, permissions: [], category: "tag" },
  "examples.json": [
    { name: "Tags a page", bookmark: { address: "https://example.com/" }, changes: { addTags: ["example"] } },
    { name: "Leaves another page", bookmark: { address: "https://example.org/" }, changes: {} },
  ],
};

let folders = 0;
function read(files: Record<string, unknown>, slug = "tag-examples"): GalleryRule {
  const folder = path.join(scratch, String(folders++), slug);
  mkdirSync(folder, { recursive: true });
  for (const [name, content] of Object.entries(files)) if (content !== undefined) writeFileSync(path.join(folder, name), typeof content === "string" ? content : JSON.stringify(content));
  return readGalleryRule(folder);
}

const about = (fields: object) => ({ ...GOOD, "rule.json": { ...GOOD["rule.json"], ...fields } });
const example = (fields: object) => ({ ...GOOD, "examples.json": [{ ...GOOD["examples.json"][0], ...fields }, GOOD["examples.json"][1]] });
const CODE = GOOD["rule.js"];
const code = (text: string) => ({ ...GOOD, "rule.js": text });
/** A rule with network access whose one request goes to example.net, with `line` added to its code. */
const network = (line: string, request = 'fetch("https://example.net/tags")') => ({
  "rule.js": `export default async (bookmark) => {\n  if (bookmark.hostname !== "example.com") return;\n  ${line}\n  const response = await ${request};\n  return { addTags: [await response.text()] };\n};\n`,
  "rule.json": { ...GOOD["rule.json"], permissions: ["network"] },
  "examples.json": [{ ...GOOD["examples.json"][0], responses: { "https://example.net/tags": { body: "example" } } }, GOOD["examples.json"][1]],
});
const bookmark = (fields: object) => example({ bookmark: { address: "https://example.com/", ...fields } });

test.each<[string, Record<string, unknown>, string]>([
  ["a missing file", { ...GOOD, "examples.json": undefined }, "gallery/tag-examples: examples.json is missing"],
  ["an extra file", { ...GOOD, "notes.txt": "x" }, "gallery/tag-examples: it can hold only examples.json, rule.js, rule.json, not notes.txt"],
  ["broken JSON", { ...GOOD, "rule.json": "{" }, "gallery/tag-examples/rule.json: it isn't valid JSON"],
  ["an unknown field", about({ tags: [] }), 'rule.json: it has an unknown field "tags"'],
  ["a missing name", about({ name: undefined }), "rule.json: name must be text"],
  ["a long description", about({ description: "x".repeat(501) }), "rule.json: description is 501 characters long, and 500 is the most"],
  ["an unknown trigger", about({ trigger: { type: "daily" } }), 'rule.json: trigger.type must be one of "manual", "save", "schedule"'],
  ["an interval bkmrk doesn't offer", about({ trigger: { type: "schedule", everyMinutes: 5, view: { type: "all" } } }), "rule.json: trigger.everyMinutes must be one of 60, 360, 1440, 10080"],
  ["an unknown category", about({ category: "misc" }), 'rule.json: category must be one of "tag"'],
  ["an author with an @", about({ author: "@someone" }), "rule.json: author must be a GitHub user name, without the @"],
  ["empty code", { ...GOOD, "rule.js": "\n" }, "gallery/tag-examples: The rule has no code."],
  ["an address bkmrk stores another way", bookmark({ address: "https://EXAMPLE.com" }), "examples.json: example 1: bookmark.address must be written as bkmrk stores it: https://example.com/"],
  ["details bkmrk doesn't store", bookmark({ details: { type: "video", duration: 5, length: 5 } }), "example 1: bookmark.details.length isn't a value bkmrk stores for video details"],
  ["a tag in capitals", bookmark({ tags: ["News"] }), 'example 1: bookmark.tags holds "News"; bkmrk stores tags in lowercase'],
  ["a rule that removes bookmarks", example({ changes: { remove: true } }), 'example 1: changes has an unknown field "remove"'],
  ["responses without network access", example({ responses: {} }), 'example 1 has responses, but rule.json doesn\'t ask for the "network" permission'],
  ["a line break in a name", about({ name: "Tag\nexamples" }), "rule.json: name must be one line of text without spaces around it"],
  ["a control character in the notes", about({ notes: "Tags\u0007 pages" }), "rule.json: notes holds a control character or one that changes the direction of text"],
  ["a direction control in a description", about({ description: "Tags \u202Esegap" }), "rule.json: description holds a control character"],
  ["a direction control in the code", code(CODE.replace("example.com", "\u2066example.com")), "rule.js: the code holds a control character"],
  ["code that can remove a bookmark", code(CODE.replace("addTags: [", '"remove": true, addTags: [')), "rule.js: a gallery rule can't remove bookmarks"],
  ["fetch without the permission", code(CODE.replace("return", "fetch(bookmark.address); return")), 'rule.js: the code names fetch, so permissions in rule.json must be ["network"]'],
  ["the permission without a fetch", about({ permissions: ["network"] }), "rule.js: the code has no fetch, so permissions in rule.json must be []"],
  ["a fetch of a variable", network('const address = "https://example.net/tags";', "fetch(address)"), "rule.js: write every fetch as fetch("],
  ["fetch under another name", network("const get = fetch;"), "rule.js: write every fetch as fetch("],
  ["a host that continues after the literal", network("", 'fetch("https://example.net" + bookmark.pathname)'), "rule.js: write every fetch as fetch("],
  ["an address built from parts", network('const other = "https://" + bookmark.notes;'), 'rule.js: the code holds "https://" without a whole host name'],
  ["a host no example uses", network('const other = "https://example.org/tags";'), "examples.json: no example uses example.org, which the code names"],
  ["a request no example answers", network('await fetch("https://example.org/tags");'), "examples.json: no example uses example.org, which the code names"],
  ["a response the code doesn't request", { ...network(""), "examples.json": [{ ...GOOD["examples.json"][0], responses: { "https://example.net/tags": {}, "https://example.org/": {} } }, GOOD["examples.json"][1]] }, "examples.json: an example has a response from example.org"],
  ["no example it leaves alone", { ...GOOD, "examples.json": [GOOD["examples.json"][0]] }, "examples.json: it needs an example the rule leaves alone"],
])("a folder with %s says what's wrong", (_, files, message) => {
  expect(() => read(files)).toThrow(message);
});

test("a folder that follows the layout reads, and one with a bad name doesn't", () => {
  expect(read(GOOD)).toMatchObject({ slug: "tag-examples", name: "Tag examples", examples: [{ name: "Tags a page" }, { name: "Leaves another page" }] });
  expect(() => read(GOOD, "Tag_Examples")).toThrow("gallery/Tag_Examples: name the folder with lowercase letters, digits, and single hyphens");
});

test("a rule with network access names every host its code writes out", () => {
  const files = network('const link = "https://example.org/page";');
  const [changed, left] = files["examples.json"];
  const rule = read({ ...files, "examples.json": [{ ...changed, changes: { notes: "https://example.org/page" } }, left] });
  expect(rule.hosts).toEqual({ requested: ["example.net"], other: ["example.org"] });
  expect(galleryEntries([rule]).at(-1)?.contacts).toBe(`${prose("`example.net`")}. Needs network access. The code also names ${prose("`example.org`")}.`);
});

test("the gallery holds only real folders of real files", () => {
  const gallery = path.join(scratch, "links");
  const outside = path.join(scratch, "outside.js");
  writeFileSync(outside, GOOD["rule.js"]);
  const folder = (name: string) => {
    mkdirSync(path.join(gallery, name), { recursive: true });
    for (const [file, content] of Object.entries(GOOD)) if (file !== "rule.js") writeFileSync(path.join(gallery, name, file), JSON.stringify(content));
    return path.join(gallery, name, "rule.js");
  };
  const refuses = (message: string) => {
    expect(() => readGallery(gallery)).toThrow(message);
    rmSync(gallery, { recursive: true });
  };
  symlinkSync(outside, folder("linked-code"));
  refuses("gallery/linked-code: rule.js must be a regular file, not a link or a folder");
  mkdirSync(folder("code-folder"));
  refuses("gallery/code-folder: rule.js must be a regular file, not a link or a folder");
  writeFileSync(folder("whole"), GOOD["rule.js"]);
  symlinkSync(path.join(gallery, "whole"), path.join(gallery, "copy"));
  refuses("gallery/copy: it must be a folder, not a link or a file");
  mkdirSync(gallery);
  writeFileSync(path.join(gallery, "notes.txt"), "x");
  refuses("gallery/notes.txt: it must be a folder, not a link or a file");
  mkdirSync(gallery);
  symlinkSync(outside, path.join(gallery, "README.md"));
  refuses("gallery/README.md: it must be a regular file, not a link or a folder");
  symlinkSync(GALLERY_DIR, gallery);
  refuses("gallery: it must be a folder, not a link or a file");
});

test("two rules of the gallery can't have one name", () => {
  const [first] = rules as [GalleryRule];
  expect(() => galleryEntries([{ ...first, name: "Tag by site" }])).toThrow('Two rules of the gallery have the name "Tag by site"');
  expect(() => galleryEntries([{ ...first, slug: "tag-by-site" }])).toThrow('Two rules of the gallery have the folder name "tag-by-site"');
});

test("gallery/README.md's example is a rule that reads", () => {
  const readme = readFileSync(path.join(GALLERY_DIR, "README.md"), "utf8");
  const block = (language: string, index = 0) => [...readme.matchAll(new RegExp(`\`\`\`${language}\n([\\s\\S]*?)\`\`\``, "g"))][index]?.[1] ?? "";
  expect(read({ "rule.js": block("js"), "rule.json": block("json"), "examples.json": block("json", 1) }).examples.length).toBeGreaterThan(1);
});
