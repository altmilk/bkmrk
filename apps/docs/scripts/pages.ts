import {
  builtInRecipesPage,
  type Doc,
  examplesPage,
  limitsPage,
  referencePage,
  RULE_API,
  savedSearchesPage,
  searchPage,
  triggersPage,
  wholePage,
} from "./sources.ts";

export interface Generated {
  file: string;
  source: string;
  title: string;
  description: string;
  body(doc: Doc): string;
}

export const GENERATED: Generated[] = [
  {
    file: "search.md",
    source: "docs/SEARCH-SYNTAX.md",
    title: "Search syntax",
    description: "Words, filters, and how they combine in the manager's search field.",
    body: searchPage,
  },
  {
    file: "saved-searches.md",
    source: "docs/SEARCH-SYNTAX.md",
    title: "Saved searches",
    description: "Keep a search under a name in the sidebar, and run rules on it.",
    body: savedSearchesPage,
  },
  {
    file: "rules/reference.md",
    source: RULE_API,
    title: "Rule API reference",
    description: "What a rule receives, what it returns, and what it can use.",
    body: referencePage,
  },
  {
    file: "rules/triggers.md",
    source: RULE_API,
    title: "When rules run",
    description: "Run a rule yourself, when you save or update a page, or on a schedule.",
    body: triggersPage,
  },
  {
    file: "rules/limits.md",
    source: RULE_API,
    title: "Limits and errors",
    description: "The errors a run can end with, the limits on each run, and the sandbox rules run in.",
    body: limitsPage,
  },
  {
    file: "rules/recipes.md",
    source: "docs/RECIPES.md",
    title: "Recipes",
    description: "The rules that come with bkmrk, with their settings and code.",
    body: builtInRecipesPage,
  },
  {
    file: "rules/examples.md",
    source: RULE_API,
    title: "Short examples",
    description: "Short rules that each show one part of the API, with a worked example.",
    body: examplesPage,
  },
  {
    file: "building.md",
    source: "BUILDING.md",
    title: "Building from source",
    description: "Build the Chrome and Firefox extensions from the repository.",
    body: (doc) => wholePage(doc).replace("From the directory that holds this file:", "From the repository's root:"),
  },
];

export function slug(page: Generated): string {
  return page.file.replace(/\.md$/, "");
}

/** Whether `sync.ts` writes the page `file` of `src/content/docs/`: one of `GENERATED`, or a page of the rule gallery. */
export function isGenerated(file: string): boolean {
  return file === "rules/gallery.md" || file.startsWith("rules/gallery/") || GENERATED.some((page) => page.file === file);
}

export const DOCS_TITLE = "bkmrk docs";
