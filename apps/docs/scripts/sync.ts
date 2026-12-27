// Writes the pages of bkmrk.dev that come from the repository's Markdown into
// src/content/docs/, where .gitignore keeps them out of git.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BRANCH, REPOSITORY } from "../../site/src/config.ts";
import { GENERATED, type Generated } from "./pages.ts";
import { linkPublished, readDoc, rewriteLinks, withoutSourceNotes } from "./sources.ts";

const contentDir = path.resolve(import.meta.dirname, "../src/content/docs");

function frontmatter(page: Generated): string {
  const edit = REPOSITORY === undefined ? "false" : JSON.stringify(`${REPOSITORY}/edit/${BRANCH}/${page.source}`);
  return `---\ntitle: ${JSON.stringify(page.title)}\ndescription: ${JSON.stringify(page.description)}\neditUrl: ${edit}\n---\n\n`;
}

for (const page of GENERATED) {
  const file = path.join(contentDir, page.file);
  const doc = readDoc(page.source);
  if (doc === undefined) throw new Error(`${page.source} is missing`);
  mkdirSync(path.dirname(file), { recursive: true });
  const body = linkPublished(page.source === "BUILDING.md" ? page.body(doc) : withoutSourceNotes(page.body(doc)));
  writeFileSync(file, `${frontmatter(page)}${rewriteLinks(body, page.source, REPOSITORY, BRANCH)}\n`);
}
