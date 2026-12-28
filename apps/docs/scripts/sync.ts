// Writes the pages of bkmrk.dev that come from the repository's Markdown and
// from the gallery's rules into src/content/docs/, and the gallery's rule files
// into public/, where .gitignore keeps them out of git.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { BRANCH, REPOSITORY } from "../../site/src/config.ts";
import { DOCS_TITLE, GENERATED } from "./pages.ts";
import { linkPublished, readDoc, rewriteLinks, withoutSourceNotes } from "./sources.ts";

const contentDir = path.resolve(import.meta.dirname, "../src/content/docs");
const downloadDir = path.resolve(import.meta.dirname, "../public/rules/gallery");

function write(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function frontmatter(page: { title: string; description: string; source?: string }): string {
  const edit = REPOSITORY === undefined || page.source === undefined ? "false" : JSON.stringify(`${REPOSITORY}/edit/${BRANCH}/${page.source}`);
  // Starlight writes a page's title into <title> as HTML.
  const html = `${page.title} | ${DOCS_TITLE}`.replace(/[&<>]/g, (character) => `&#${character.charCodeAt(0)};`);
  return `---\ntitle: ${JSON.stringify(page.title)}\ndescription: ${JSON.stringify(page.description)}\neditUrl: ${edit}\nhead: ${JSON.stringify([{ tag: "title", content: html }])}\n---\n\n`;
}

for (const page of GENERATED) {
  const doc = readDoc(page.source);
  if (doc === undefined) throw new Error(`${page.source} is missing`);
  const body = linkPublished(page.source === "BUILDING.md" ? page.body(doc) : withoutSourceNotes(page.body(doc)));
  write(path.join(contentDir, page.file), `${frontmatter(page)}${rewriteLinks(body, page.source, REPOSITORY, BRANCH)}\n`);
}

// `recipes.ts` imports each recipe's code with Vite's `?raw`, which Node doesn't know.
registerHooks({
  load(url, context, next) {
    if (!url.endsWith("?raw")) return next(url, context);
    return { format: "module", shortCircuit: true, source: `export default ${JSON.stringify(readFileSync(new URL(url), "utf8"))};` };
  },
});
const { downloads, galleryEntries, galleryPages } = await import("./gallery-pages.ts");

const entries = galleryEntries();
// A rule that left the gallery leaves its page and file behind.
for (const dir of [path.join(contentDir, "rules/gallery"), downloadDir]) rmSync(dir, { recursive: true, force: true });
for (const page of galleryPages(entries)) write(path.join(contentDir, page.file), `${frontmatter(page)}${page.body}\n`);
for (const { name, text } of downloads(entries)) write(path.join(downloadDir, name), text);
