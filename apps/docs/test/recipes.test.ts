import { createSandbox, type BookmarkView, type ProposedChanges, type Sandbox } from "@bkmrk/rules";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, expect, test } from "vitest";
import { GENERATED } from "../scripts/pages.ts";
import { RECIPES } from "@bkmrk/rules/recipes";
import { builtInRecipesPage, examplesPage, limitsPage, readDoc, recipes, referencePage, ruleApi, triggersPage } from "../scripts/sources.ts";
import { BASE, exampleFetch, exampleView, RECIPE_EXAMPLES } from "../src/recipes.ts";

let sandbox: Sandbox;

beforeAll(async () => {
  sandbox = await createSandbox();
});

async function run(code: string, view: BookmarkView, fetch?: ReturnType<typeof exampleFetch>): Promise<ProposedChanges> {
  const result = await sandbox.run(code, view, fetch === undefined ? {} : { permissions: ["network"], fetch });
  if (!result.ok) throw new Error(`The rule failed: ${JSON.stringify(result.error)}`);
  return result.changes;
}

test("every recipe has an example, and every example a recipe", () => {
  expect(Object.keys(RECIPE_EXAMPLES).sort()).toEqual(recipes().map((recipe) => recipe.heading).sort());
});

test.each(recipes().map((recipe) => [recipe.heading, recipe.code] as const))("the recipe %s makes the changes its page states", async (heading, code) => {
  const example = RECIPE_EXAMPLES[heading];
  if (example === undefined) throw new Error(`No example for ${heading}`);
  expect(await run(code, exampleView(example, Date.now()), exampleFetch(example))).toEqual(example.changes);
});

const contentDir = path.resolve(import.meta.dirname, "../src/content/docs");
const generated = new Set(GENERATED.map((page) => page.file));

function handWrittenBlocks(): Map<string, string> {
  const blocks = new Map<string, string>();
  for (const file of readdirSync(contentDir, { recursive: true, encoding: "utf8" }).sort()) {
    if (!/\.mdx?$/.test(file) || generated.has(file)) continue;
    const text = readFileSync(path.join(contentDir, file), "utf8");
    const found = [...text.matchAll(/^( *)```js\n([\s\S]*?)^\1```/gm)];
    found.forEach((match, index) => {
      const indent = match[1] ?? "";
      const code = (match[2] ?? "").replace(new RegExp(`^${indent}`, "gm"), "");
      blocks.set(`${file} #${index + 1}`, code);
    });
  }
  return blocks;
}

const page = (address: string): Partial<BookmarkView> => {
  const url = new URL(address);
  return { address, origin: url.origin, host: url.host, hostname: url.hostname, pathname: url.pathname };
};

const HAND_WRITTEN: Record<string, [Partial<BookmarkView>, ProposedChanges][]> = {
  "rules/introduction.md #1": [
    [page("https://github.com/sveltejs/svelte"), { addTags: ["code"] }],
    [page("https://example.com/"), {}],
  ],
  "rules/introduction.md #2": [
    [page("https://arxiv.org/pdf/2402.01234.pdf"), { addTags: ["pdf"], addCollections: [["Reading", "Papers"]] }],
    [page("https://example.com/paper.html"), {}],
  ],
};

test("this file runs every JavaScript block of the hand-written pages", () => {
  expect([...handWrittenBlocks().keys()]).toEqual(Object.keys(HAND_WRITTEN));
});

test.each(Object.entries(HAND_WRITTEN))("%s makes the changes its page states", async (name, cases) => {
  const code = handWrittenBlocks().get(name) as string;
  for (const [bookmark, changes] of cases) {
    expect(await run(code, { ...BASE, ...bookmark })).toEqual(changes);
  }
});

test("the generated pages fail when RULE-API.md's tables differ from RULE_REFERENCE", () => {
  const doc = ruleApi();
  expect(() => [referencePage(doc), limitsPage(doc), examplesPage(doc), triggersPage(doc)]).not.toThrow();
  const editRow = (heading: string) => ({
    ...doc,
    sections: doc.sections.map((part) => (part.heading === heading ? { ...part, body: part.body.replace(/^\| `[^`]+` \|/m, "| `renamed` |") } : part)),
  });
  expect(() => referencePage(editRow("The bookmark"))).toThrow(/differs from RULE_REFERENCE/);
  expect(() => referencePage(editRow("Kinds"))).toThrow(/differs from RULE_REFERENCE/);
  expect(() => referencePage(editRow("The changes"))).toThrow(/differs from RULE_REFERENCE/);
  expect(() => limitsPage(editRow("Errors"))).toThrow(/differs from RULE_REFERENCE/);
});

test("the Recipes page shows every recipe the extension ships, with its code", () => {
  const doc = readDoc("docs/RECIPES.md");
  if (doc === undefined) throw new Error("docs/RECIPES.md is missing");
  const page = builtInRecipesPage(doc);
  for (const recipe of RECIPES) {
    expect(page).toContain(`## ${recipe.name}\n`);
    expect(page).toContain(recipe.code.trim());
  }
});
