// Builds bkmrk.dev from a gallery whose one rule tries to add markup through
// every text its author writes, and checks in the browser that each shows as text.
import { expect, type Page, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { serve, type Served } from "./serve.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const TAG = "</title></script><img src=x onerror=run()><script>run()</script>";
/** Ends a table cell, a link, a code span, a comment, and an attribute, and starts each kind of Markdown. */
const hostile = (label: string) => `${label} \`a|${TAG}\` | ${TAG} ](https://evil.example/) [a](https://evil.example/) https://evil.example/ www.evil.example a@evil.example :b[c]{onclick=run()} {run()} "'--> **bold** &lt;b&gt; \\`;

const NAME = `# Name \`a|${TAG}\` ](//evil.example) www.evil.example`;
const DESCRIPTION = hostile(":::danger[x]");
const NOTES = hostile("1. Notes");
const COMMENT = hostile("- Comment");
const CODE = `// ${COMMENT}\nconst SETTING = "\`\`\`\`";\n\nexport default (bookmark) => {\n  // \`\`\`\n  // ${TAG}\n  if (bookmark.hostname === "example.com") return { addTags: [SETTING] };\n};\n`;

let served: Served;
let folder: string;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  // Astro builds only a folder of the repository, whose packages it resolves; Git ignores `dist`.
  mkdirSync(path.join(ROOT, "dist"), { recursive: true });
  folder = mkdtempSync(path.join(ROOT, "dist/gallery-"));
  mkdirSync(path.join(folder, "apps"));
  for (const shared of ["packages", "docs", "BUILDING.md", "package.json", "tsconfig.base.json", "apps/site", "apps/extension"]) symlinkSync(path.join(ROOT, shared), path.join(folder, shared));
  const docs = path.join(folder, "apps/docs");
  cpSync(path.join(ROOT, "apps/docs"), docs, { recursive: true, filter: (file) => !["node_modules", "dist", ".astro"].includes(path.basename(file)) });
  symlinkSync(path.join(ROOT, "apps/docs/node_modules"), path.join(docs, "node_modules"));
  const rule = path.join(folder, "gallery/hostile");
  mkdirSync(rule, { recursive: true });
  writeFileSync(path.join(rule, "rule.js"), CODE);
  writeFileSync(path.join(rule, "rule.json"), JSON.stringify({ name: NAME, description: DESCRIPTION, notes: NOTES, trigger: { type: "save" }, permissions: [], category: "tag", author: "someone" }));
  writeFileSync(
    path.join(rule, "examples.json"),
    JSON.stringify([
      { name: "a", bookmark: { address: "https://example.com/" }, changes: { addTags: ["````"] } },
      { name: "b", bookmark: { address: "https://example.org/" }, changes: {} },
    ]),
  );
  const run = (...args: string[]) => execFileSync(process.execPath, args, { cwd: docs, stdio: "pipe", env: { ...process.env, ASTRO_TELEMETRY_DISABLED: "1" } });
  run("--experimental-transform-types", "--disable-warning=ExperimentalWarning", "scripts/sync.ts");
  run("node_modules/astro/bin/astro.mjs", "build");
  served = await serve(path.join(docs, "dist"));
});

test.afterAll(async () => {
  await served?.close();
  rmSync(folder, { recursive: true, force: true });
});

/** Counts in `window.ran` what the rule's markup runs. */
const watch = (page: Page) => page.addInitScript("window.ran = 0; window.run = () => { window.ran++; };");

async function expectNothingAdded(page: Page): Promise<void> {
  await expect(page.locator("[onerror], [onclick], aside.starlight-aside")).toHaveCount(0);
  expect(await page.locator("a").evaluateAll((links) => links.map((link) => (link as HTMLAnchorElement).href).filter((href) => href.includes("evil")))).toEqual([]);
  expect(await page.evaluate("window.ran")).toBe(0);
}

/** What the page shows for a text, with the typographic apostrophes Markdown makes. */
const shown = (text: string) => text.replace(/`([^`]+)`/g, "$1").replaceAll("'", "’");

for (const pathname of ["/rules/gallery/", "/rules/gallery/hostile/"]) {
  test(`${pathname} shows what a rule's author wrote as text`, async ({ page }) => {
    await watch(page);
    await page.goto(`${served.origin}${pathname}`);
    const own = page.locator(".sl-markdown-content");
    const index = pathname === "/rules/gallery/";
    if (index) {
      const row = own.getByRole("row").filter({ hasText: "evil.example" });
      await expect(row).toHaveCount(1);
      expect(await row.getByRole("cell").allTextContents()).toEqual([shown(NAME), shown(DESCRIPTION)]);
    } else {
      await expect(page).toHaveTitle(`${NAME} | bkmrk docs`);
      await expect(page.locator("h1")).toHaveText(NAME);
      await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", DESCRIPTION);
      expect(await own.locator(":scope > p").evaluateAll((lines) => lines.slice(0, 2).map((line) => line.textContent))).toEqual([shown(DESCRIPTION), shown(NOTES)]);
      expect(await own.getByRole("cell").allTextContents()).toEqual(["SETTING", shown(COMMENT)]);
      expect((await own.locator("pre .ec-line").allTextContents()).map((line) => line.replace(/\n$/, ""))).toEqual(CODE.trimEnd().split("\n"));
      expect(await own.locator("h2").allTextContents()).toEqual(["Settings", "Code"]);
    }
    await expectNothingAdded(page);
  });
}

test("the docs' search shows the rule's name as text", async ({ page }) => {
  await watch(page);
  await page.goto(`${served.origin}/rules/gallery/`);
  await page.getByRole("button", { name: "Search" }).click();
  await page.getByRole("textbox", { name: "Search" }).fill("evil");
  // The page and a section of it.
  await expect(page.locator(".pagefind-ui__result-link").filter({ hasText: NAME })).toHaveCount(2);
  await expectNothingAdded(page);
});
