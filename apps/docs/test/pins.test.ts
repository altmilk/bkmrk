import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { galleryEntries, galleryPages } from "../scripts/gallery-pages.ts";
import { CONTENT_DIR, describePin, handWrittenPages, pinHash, readPins } from "../scripts/pins.ts";
import { REPO_ROOT } from "../scripts/sources.ts";

const pins = readPins();

test("pins.json lists every hand-written page, and only those", () => {
  expect(Object.keys(pins).sort()).toEqual(handWrittenPages());
});

test.each(Object.entries(pins).filter(([, list]) => list.length > 0))("%s agrees with the repository text it restates", (page, list) => {
  const changed = list.filter((pin) => pinHash(pin) !== pin.sha256).map(describePin);
  expect(changed, `${page} restates text that changed. Check the page against it, then run: pnpm --filter @bkmrk/docs pin ${page}`).toEqual([]);
});

const INTERFACE = [
  ...["packages/ui/src", "apps/extension/entrypoints"].flatMap((dir) =>
    readdirSync(path.join(REPO_ROOT, dir), { recursive: true, encoding: "utf8" })
      .filter((file) => /\.(svelte|ts|html)$/.test(file) && !/\.test\.ts$/.test(file))
      .map((file) => readFileSync(path.join(REPO_ROOT, dir, file), "utf8")),
  ),
  readFileSync(path.join(REPO_ROOT, "apps/extension/lib/menus.ts"), "utf8"),
].join("\n");

/** Bold text on the hand-written pages that names no label of bkmrk's interface: emphasis, and the browser's own labels. */
const NOT_LABELS = new Set(["Manage Extension Shortcuts", "Permissions and data", "Without it", "With it", "Addresses.", "Repeats.", "Bookmarks you already have.", "Folders", "Tags", "Saved time.", "Rules and saved searches", "Undo.", "Collections", "Notes", "Archive", "tags"]);

const LABELED: [string, string][] = [
  ...handWrittenPages().map((page): [string, string] => [page, readFileSync(path.join(CONTENT_DIR, page), "utf8")]),
  ...galleryPages(galleryEntries()).map((page): [string, string] => [page.file, page.body]),
];

test.each(LABELED)("every label %s names in bold is in the interface", (_, source) => {
  const text = source.replace(/^ *```[\s\S]*?^ *```/gm, "");
  const missing = [...text.matchAll(/\*\*([^*]+)\*\*/g)]
    .map((match) => match[1] as string)
    .filter((label) => !NOT_LABELS.has(label))
    .filter((label) => !label.split(/_[^_]+_/).every((part) => INTERFACE.includes(part.trim())));
  expect(missing).toEqual([]);
});
