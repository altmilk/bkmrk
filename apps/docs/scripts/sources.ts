// Turns the repository's Markdown files into bkmrk.dev's generated pages.
// `sync.ts` writes them before every build; `test/` checks them.
import { RULE_REFERENCE, type ReferenceField } from "@bkmrk/rules/reference";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describeBookmark, describeChanges, RECIPE_EXAMPLES } from "../src/recipes.ts";

export const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

export interface Section {
  heading: string;
  body: string;
}

export interface Doc {
  source: string;
  title: string;
  intro: string;
  sections: Section[];
}

export function readDoc(source: string): Doc | undefined {
  const file = path.join(REPO_ROOT, source);
  if (!existsSync(file)) return undefined;
  const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const title = /^# (.+)\n/.exec(text)?.[1];
  if (title === undefined) throw new Error(`${source} doesn't start with a # heading`);
  const [intro = "", ...rest] = text.slice(text.indexOf("\n") + 1).split(/^## /m);
  return {
    source,
    title,
    intro: intro.trim(),
    sections: rest.map((part) => ({ heading: part.slice(0, part.indexOf("\n")).trim(), body: part.slice(part.indexOf("\n") + 1).trim() })),
  };
}

export function section(doc: Doc, heading: string): Section | undefined {
  return doc.sections.find((candidate) => candidate.heading === heading);
}

export function requireSection(doc: Doc, heading: string): Section {
  const found = section(doc, heading);
  if (found === undefined) throw new Error(`${doc.source} has no "## ${heading}" section`);
  return found;
}

const render = (part: Section, level = 2) => `${"#".repeat(level)} ${part.heading}\n\n${part.body}`;

export function firstTable(markdown: string): string[][] {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => line.startsWith("|"));
  if (start < 0) return [];
  const rows: string[][] = [];
  for (const line of lines.slice(start + 2)) {
    if (!line.startsWith("|")) break;
    rows.push(line.slice(1, -1).split(" | ").map((cell) => cell.trim()));
  }
  return rows;
}

const fieldTable = (header: [string, string, string], fields: readonly ReferenceField[]) =>
  [`| ${header.join(" | ")} |`, "|---|---|---|", ...fields.map((field) => `| \`${field.name}\` | ${field.type} | ${field.text} |`)].join("\n");

const kindTable = () => ["| Kind | Types | Is |", "|---|---|---|", ...RULE_REFERENCE.kinds.map((kind) => `| \`${kind.name}\` | ${kind.types} | ${kind.text} |`)].join("\n");

const errorTable = () => ["| Kind | When |", "|---|---|", ...RULE_REFERENCE.errors.map((error) => `| \`${error.name}\` | ${error.text} |`)].join("\n");

/** Replaces the first table of `part` with `table`, and throws unless both hold the same rows, so the docs can't disagree with `RULE_REFERENCE`. */
function withTable(doc: Doc, part: Section, table: string): Section {
  const lines = part.body.split("\n");
  const start = lines.findIndex((line) => line.startsWith("|"));
  let end = start;
  while (end < lines.length && lines[end]?.startsWith("|")) end++;
  const expected = firstTable(table);
  const actual = firstTable(part.body);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`The table under "## ${part.heading}" in ${doc.source} differs from RULE_REFERENCE (packages/rules/src/reference.ts)`);
  }
  return { heading: part.heading, body: [...lines.slice(0, start), table, ...lines.slice(end)].join("\n") };
}

export const RULE_API = "docs/RULE-API.md";

export function ruleApi(): Doc {
  const doc = readDoc(RULE_API);
  if (doc === undefined) throw new Error(`${RULE_API} is missing`);
  return doc;
}

export function referencePage(doc = ruleApi()): string {
  const bookmark = withTable(doc, requireSection(doc, "The bookmark"), fieldTable(["Field", "Type", "What it is"], RULE_REFERENCE.bookmark));
  const kinds = withTable(doc, requireSection(doc, "Kinds"), kindTable());
  const changes = withTable(doc, requireSection(doc, "The changes"), fieldTable(["Field", "Type", "Does"], RULE_REFERENCE.changes));
  return [withoutSourceNotes(doc.intro), render(bookmark), render(kinds), render(detailsSection(doc)), render(changes), render(requireSection(doc, "What a rule can use"))].join("\n\n");
}

const DETAILS_TABLES = [
  ["Article", RULE_REFERENCE.article],
  ["Product", RULE_REFERENCE.product],
  ["Recipe", RULE_REFERENCE.recipe],
  ["Post", RULE_REFERENCE.post],
  ["Video", RULE_REFERENCE.video],
  ["Repository", RULE_REFERENCE.repository],
  ["Snippet", RULE_REFERENCE.snippet],
  ["Paper", RULE_REFERENCE.paper],
  ["Question", RULE_REFERENCE.question],
  ["Discussion", RULE_REFERENCE.discussion],
  ["Book", RULE_REFERENCE.book],
  ["Movie", RULE_REFERENCE.movie],
  ["Podcast", RULE_REFERENCE.podcast],
  ["Music", RULE_REFERENCE.music],
  ["Event", RULE_REFERENCE.event],
  ["Place", RULE_REFERENCE.place],
  ["App", RULE_REFERENCE.app],
  ["Job", RULE_REFERENCE.job],
] as const;

function detailsSection(doc: Doc): Section {
  const part = requireSection(doc, "Details");
  const [intro = "", ...subsections] = part.body.split(/^### /m);
  const headings = subsections.map((sub) => sub.slice(0, sub.indexOf("\n")).trim());
  if (JSON.stringify(headings) !== JSON.stringify(DETAILS_TABLES.map(([heading]) => heading))) {
    throw new Error(`"## Details" in ${doc.source} has the sections ${headings.join(", ")}, not ${DETAILS_TABLES.map(([heading]) => heading).join(", ")}`);
  }
  const bodies = subsections.map((sub, i) => {
    const [heading, fields] = DETAILS_TABLES[i] as (typeof DETAILS_TABLES)[number];
    const checked = withTable(doc, { heading: `Details`, body: sub.slice(sub.indexOf("\n") + 1).trim() }, fieldTable(["Field", "Type", "What it is"], fields));
    return `### ${heading}\n\n${checked.body}`;
  });
  return { heading: part.heading, body: [intro.trim(), ...bodies].join("\n\n") };
}

export function limitsPage(doc = ruleApi()): string {
  const errors = withTable(doc, requireSection(doc, "Errors"), errorTable());
  return [render(errors), render(requireSection(doc, "Limits")), render(requireSection(doc, "Where rules run"))].join("\n\n");
}

const SAFEGUARDS_START = "A save or scheduled run that the browser interrupts";

export function triggersPage(doc = ruleApi()): string {
  const { body } = requireSection(doc, "When a rule runs");
  const paragraphs = body.split("\n\n");
  const end = paragraphs.findIndex((paragraph) => paragraph.startsWith(SAFEGUARDS_START));
  if (end < 0) throw new Error(`"## When a rule runs" in ${doc.source} has no paragraph that starts "${SAFEGUARDS_START}"`);
  return [
    ...paragraphs.slice(0, end),
    "[Safeguards](/rules/safeguards/) covers what happens when an automatic run fails, and [Network access](/rules/network/) what a rule's network access allows.",
  ].join("\n\n");
}

export interface Recipe {
  heading: string;
  code: string;
  intro: string;
}

export function recipes(doc = ruleApi()): Recipe[] {
  const examples = requireSection(doc, "Examples");
  return examples.body
    .split(/^### /m)
    .slice(1)
    .map((part) => {
      const heading = part.slice(0, part.indexOf("\n")).trim();
      const code = /```js\n([\s\S]*?)```/.exec(part)?.[1];
      if (code === undefined) throw new Error(`The example "${heading}" in ${doc.source} has no JavaScript block`);
      const intro = part.slice(part.indexOf("\n") + 1, part.indexOf("```js")).trim();
      return { heading, code, intro };
    });
}

export function examplesPage(doc = ruleApi()): string {
  const parts = ["Each example is a whole rule that shows one part of the API. The built-in [recipes](/rules/recipes/) are longer rules to start from."];
  for (const recipe of recipes(doc)) {
    const example = RECIPE_EXAMPLES[recipe.heading];
    if (example === undefined) throw new Error(`apps/docs/src/recipes.ts has no example for the recipe "${recipe.heading}"`);
    parts.push(
      `## ${recipe.heading}`,
      ...(recipe.intro === "" ? [] : [recipe.intro]),
      `\`\`\`js\n${recipe.code}\`\`\``,
      `For a bookmark ${describeBookmark(example)}, it ${describeChanges(example.changes)}.`,
    );
  }
  return parts.join("\n\n");
}

export function lead(doc: Doc): string {
  return doc.intro.split("\n\n")[0] ?? "";
}

export function builtInRecipesPage(doc: Doc): string {
  if (doc.sections.length === 0) throw new Error(`${doc.source} lists no recipes`);
  return [lead(doc), ...doc.sections.map((part) => render(part))].join("\n\n");
}

export const SEARCH_SECTIONS = ["Words", "Filters", "Combining", "Problems", "Saved searches", "Suggestions", "Summary"];

function searchSections(doc: Doc): void {
  const headings = doc.sections.map((part) => part.heading);
  if (JSON.stringify(headings) !== JSON.stringify(SEARCH_SECTIONS)) {
    throw new Error(`${doc.source} has the sections ${headings.join(", ")}; apps/docs/scripts/sources.ts expects ${SEARCH_SECTIONS.join(", ")}`);
  }
}

export function searchPage(doc: Doc): string {
  searchSections(doc);
  return [
    lead(doc),
    ...doc.sections.filter((part) => part.heading !== "Saved searches").map((part) => render(part)),
    "[Saved searches](/saved-searches/) keeps a query under a name in the sidebar.",
  ].join("\n\n");
}

export function savedSearchesPage(doc: Doc): string {
  searchSections(doc);
  return [requireSection(doc, "Saved searches").body, "[Search syntax](/search/) lists the words and filters a saved search can hold."].join("\n\n");
}

/** Drops the sentences that name a source file, which speak to the repository's developers rather than the site's readers. */
export function withoutSourceNotes(markdown: string): string {
  return markdown
    .split("\n\n")
    .map((paragraph) => {
      if (/^(```|\||- |\d+\. )/.test(paragraph) || !/`(packages|apps)\//.test(paragraph)) return paragraph;
      return paragraph
        .replace(/\n/g, " ")
        .split(/(?<=\.)\s+/)
        .filter((sentence) => !/`(packages|apps)\//.test(sentence))
        .join(" ");
    })
    .filter((paragraph) => paragraph !== "")
    .join("\n\n");
}

const PUBLISHED: Record<string, string> = {
  "SEARCH-SYNTAX.md": "[Search syntax](/search/)",
  "RULE-API.md": "[When rules run](/rules/triggers/)",
  "IMPORT-FORMATS.md": "[Import and export](/import-export/)",
  "RECIPES.md": "[Recipes](/rules/recipes/)",
};

export function linkPublished(markdown: string): string {
  return markdown.replace(/`(?:docs\/)?([A-Z-]+\.md)`/g, (reference, file: string) => PUBLISHED[file] ?? reference);
}

export function wholePage(doc: Doc): string {
  return [doc.intro, ...doc.sections.map((part) => render(part))].filter((part) => part !== "").join("\n\n");
}

/**
 * Rewrites links to other files of the repository: to the file on the
 * repository's site when `repository` is set, and to the link's text otherwise.
 */
export function rewriteLinks(markdown: string, from: string, repository: string | undefined, branch: string): string {
  return markdown.replace(/(?<!!)\[([^\]]+)\]\(([^)\s]+)\)/g, (link, text: string, target: string) => {
    if (/^[a-z]+:|^#|^\//i.test(target)) return link;
    if (repository === undefined) return text;
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(from), target));
    return `[${text}](${repository}/blob/${branch}/${resolved})`;
  });
}
