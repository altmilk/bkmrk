// The gallery's pages and rule files: the recipes the extension ships, from
// `packages/rules/src/recipes.ts`, and the rules in `gallery/`.
import { RECIPES } from "@bkmrk/rules/recipes";
import type { FileTrigger } from "@bkmrk/rules/rule-file";
import { BRANCH, REPOSITORY } from "../../site/src/config.ts";
import { CATEGORIES, type Category, type GalleryRule, readGallery, ruleFile } from "./gallery.ts";

type ChangeField = "addTags" | "removeTags" | "title" | "notes" | "address" | "archived" | "starred" | "addCollections" | "removeCollections";

/** What a rule changes, in the order a page lists it. */
const CHANGE_TEXT: [ChangeField, string][] = [
  ["addTags", "adds tags"],
  ["removeTags", "removes tags"],
  ["addCollections", "adds to collections"],
  ["removeCollections", "removes from collections"],
  ["title", "sets the title"],
  ["notes", "adds to the notes"],
  ["address", "changes the address"],
  ["archived", "archives"],
  ["starred", "stars or unstars"],
];

/** What the gallery says about each recipe that the recipe itself doesn't. */
export const RECIPE_FACTS: Record<string, { category: Category; changes: ChangeField[]; contacts?: string }> = {
  "tag-by-site": { category: "tag", changes: ["addTags"] },
  "tag-by-keyword": { category: "tag", changes: ["addTags"] },
  "auto-tag": { category: "tag", changes: ["addTags"] },
  "reading-time": { category: "tag", changes: ["addTags", "removeTags"] },
  "github-repos": { category: "tag", changes: ["addTags"] },
  "file-into-collection": { category: "file", changes: ["addCollections"] },
  "file-by-type": { category: "file", changes: ["addTags", "addCollections"] },
  "strip-tracking": { category: "tidy", changes: ["address"] },
  "flag-duplicates": { category: "upkeep", changes: ["addTags"] },
  "dead-links": { category: "upkeep", changes: ["addTags", "removeTags"], contacts: "each bookmark's own site, unless Check links has checked the bookmark. Needs network access." },
  "archive-unread": { category: "upkeep", changes: ["archived"] },
  resurface: { category: "upkeep", changes: ["addTags", "removeTags"] },
};

export interface Entry {
  slug: string;
  name: string;
  description: string;
  notes: string | undefined;
  category: Category;
  trigger: FileTrigger;
  permissions: readonly string[];
  changes: ChangeField[];
  /** What the rule sends requests to, as a sentence of Markdown. */
  contacts: string | undefined;
  author: string | undefined;
  code: string;
  shipped: boolean;
  /** The code's file in the repository. */
  source: string;
}

function galleryEntry(rule: GalleryRule): Entry {
  const { examples, hosts, ...rest } = rule;
  const list = (names: string[]) => names.map((host) => prose(`\`${host}\``)).join(", ");
  return {
    ...rest,
    changes: CHANGE_TEXT.map(([field]) => field).filter((field) => examples.some((example) => example.changes[field] !== undefined)),
    contacts: hosts.requested.length === 0 ? undefined : `${list(hosts.requested)}. Needs network access.${hosts.other.length === 0 ? "" : ` The code also names ${list(hosts.other)}.`}`,
    shipped: false,
    source: `gallery/${rule.slug}/rule.js`,
  };
}

function recipeEntries(): Entry[] {
  return RECIPES.map((recipe) => {
    const facts = RECIPE_FACTS[recipe.id];
    if (facts === undefined) throw new Error(`apps/docs/scripts/gallery-pages.ts says nothing about the recipe "${recipe.id}"`);
    const { id, details, trigger, ...rest } = recipe;
    if (trigger.type === "schedule" && trigger.view.type !== "all") throw new Error(`The recipe "${id}" runs on a view the gallery has no words for`);
    return {
      ...rest,
      slug: id,
      notes: details,
      trigger: trigger.type === "schedule" ? { ...trigger, view: { type: "all" } } : trigger,
      ...facts,
      contacts: facts.contacts,
      author: undefined,
      shipped: true,
      source: `packages/rules/src/recipes/${id}.js`,
    };
  });
}

/** Every rule of the gallery, the recipes first. */
export function galleryEntries(rules = readGallery()): Entry[] {
  const entries = [...recipeEntries(), ...rules.map(galleryEntry)];
  for (const key of ["slug", "name"] as const) {
    const seen = new Set<string>();
    for (const entry of entries) {
      const value = entry[key].toLowerCase();
      if (seen.has(value)) throw new Error(`Two rules of the gallery have the ${key === "slug" ? "folder name" : "name"} "${entry[key]}"; the recipes bkmrk ships count too`);
      seen.add(value);
    }
  }
  return entries;
}

/**
 * Text as character references, which neither Markdown nor its extensions nor
 * HTML reads as syntax. The Markdown processor turns addresses into links after
 * it reads the references, so an empty comment splits "www.example.com",
 * "https://example.com", and "a@example.com".
 */
const written = (text: string) =>
  text
    .split(/(?<=\S)(?=[.:@]\S)/)
    .map((part) => part.replace(/[^\p{L}\p{N} ,'’“”]/gu, (sign) => `&#${sign.codePointAt(0)};`))
    .join("<!---->");

/** Text a rule's author wrote, as Markdown that shows it as written, except that backticks mark code. */
export function prose(text: string): string {
  return text
    .split(/(`[^`]+`)/)
    .map((part, i) => (i % 2 === 1 ? `<code>${written(part.slice(1, -1))}</code>` : written(part)))
    .join("");
}

const VIEW_NAMES = { all: "All bookmarks", starred: "Starred", unfiled: "Unfiled", archived: "Archive" };

export function triggerText(trigger: FileTrigger): string {
  if (trigger.type === "manual") return "only when you run it";
  if (trigger.type === "save") return "when you save a page or update it from the page";
  const every = { 60: "hourly", 360: "every 6 hours", 1440: "daily", 10080: "weekly" }[trigger.everyMinutes];
  if (every === undefined) throw new Error(`No words for a schedule of ${trigger.everyMinutes} minutes`);
  return `${every} on ${VIEW_NAMES[trigger.view?.type ?? "all"]}`;
}

/** The constants above the rule, each with the comment above it. */
export function settings(code: string): { name: string; text: string }[] {
  const head = code.slice(0, code.indexOf("\nexport default"));
  return [...`\n${head}`.matchAll(/\n\/\/ (.+)\nconst ([A-Z][A-Z0-9_]*) = /g)].map((match) => ({ name: match[2] as string, text: match[1] as string }));
}

/** The code in a fence longer than any run of backticks it holds. */
function codeBlock(code: string): string {
  const longest = Math.max(2, ...(code.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}js\n${code.trimEnd()}\n${fence}`;
}

export const downloadName = (entry: Entry) => `${entry.slug}.bkmrk-rule.json`;

export function rulePage(entry: Entry): string {
  const changes = CHANGE_TEXT.filter(([field]) => entry.changes.includes(field)).map(([, text]) => text);
  const constants = settings(entry.code);
  return [
    prose(entry.description),
    ...(entry.notes === undefined ? [] : [prose(entry.notes)]),
    [
      `- Suggested run: ${triggerText(entry.trigger)}`,
      `- Changes: ${changes.join(", ")}`,
      `- Contacts: ${entry.contacts ?? "no site"}`,
      ...(entry.author === undefined ? [] : [`- Written by: [${prose(entry.author)}](https://github.com/${entry.author})`]),
    ].join("\n"),
    `<a href="/rules/gallery/${downloadName(entry)}" download>Download ${downloadName(entry)}</a>, or copy the code below. [Add a rule](/rules/gallery/#add-a-rule) says what to do with either.${entry.shipped ? " This rule also comes with bkmrk: in **Rules**, choose **New** and pick it." : ""}`,
    ...(constants.length === 0
      ? []
      : ["## Settings", "The settings are the constants at the top of the code.", ["| Constant | Sets |", "|---|---|", ...constants.map(({ name, text }) => `| \`${name}\` | ${prose(text.replace(/"([\w.-]+\.\w+)"/g, "`$1`"))} |`)].join("\n")]),
    "## Code",
    codeBlock(entry.code),
  ].join("\n\n");
}

const HOW_TO_ADD = `## Add a rule

To add a rule you downloaded, open **Rules** in bkmrk's manager, choose **New**, then **Open a rule file**, and pick the file.

To add one you copied, choose **New**, then **Blank rule**. Type a name, replace the code with the rule's, and set **Runs** to the run its page suggests.

An added rule arrives switched off and without network access. Read its code, change its settings if you like, and choose **Test** to see what it would change. Then turn on its **On** switch, and **Network** if its page says it needs network access.

[Rule files](/rules/files/) covers the files, and [Network access](/rules/network/) what a rule can send.`;

/** The file in `.github/ISSUE_TEMPLATE/` the index links to. */
export const OFFER_FORM = "gallery-rule.yml";

const HOW_TO_OFFER =
  REPOSITORY === undefined
    ? []
    : [
        "## Offer a rule",
        `If you wrote a rule other people could use, you can offer it for this page. Fill in the [Offer a rule form](${REPOSITORY}/issues/new?template=${OFFER_FORM}) on GitHub, or [open a pull request](${REPOSITORY}/blob/${BRANCH}/gallery/README.md#offer-a-rule). Both are public.`,
        `We read and run each rule before we add it, and we may say no. A rule you offer is under [bkmrk's license](${REPOSITORY}/blob/${BRANCH}/LICENSE), AGPL-3.0-only.`,
      ];

export function indexPage(entries: Entry[]): string {
  const groups = (Object.keys(CATEGORIES) as Category[]).flatMap((category) => {
    const rules = entries.filter((entry) => entry.category === category);
    if (rules.length === 0) return [];
    const rows = rules.map((entry) => `| [${prose(entry.name)}](/rules/gallery/${entry.slug}/) | ${prose(entry.description)}${entry.permissions.length > 0 ? " Needs network access." : ""} |`);
    return [`## ${CATEGORIES[category]}`, ["| Rule | What it does |", "|---|---|", ...rows].join("\n")];
  });
  return ["Each rule's page shows its settings and code, with a file to download. [Add a rule](#add-a-rule) says how to put one in bkmrk.", ...groups, HOW_TO_ADD, ...HOW_TO_OFFER].join("\n\n");
}

export interface GalleryPage {
  file: string;
  title: string;
  description: string;
  /** The file of the repository the page's edit link opens. */
  source?: string;
  body: string;
}

export function galleryPages(entries: Entry[]): GalleryPage[] {
  return [
    { file: "rules/gallery.md", title: "Gallery", description: "Rules to add to bkmrk, with what each one does, its settings, and its code.", body: indexPage(entries) },
    ...entries.map((entry) => ({ file: `rules/gallery/${entry.slug}.md`, title: entry.name, description: entry.description, source: entry.source, body: rulePage(entry) })),
  ];
}

/** The rule files, by the name each is downloaded as. */
export function downloads(entries: Entry[]): { name: string; text: string }[] {
  return entries.map((entry) => ({ name: downloadName(entry), text: ruleFile(entry) }));
}
