import type { Page } from "@playwright/test";
import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { RuleOutcome } from "../lib/protocol.ts";
import { Cdp, databaseRows, expect, expectSaved, test } from "./fixtures.ts";

const GIST = "https://gist.github.com/ana-ferro/3f9c2a7e1b4d5c6a8e0f";
const TITLE = "Print a day of tide times from a CSV of readings · GitHub";
const CODE = [
  "import csv",
  "from datetime import date",
  "",
  "",
  'def tide_heights_for(day: date, path: str = "tides.csv") -> list[tuple[str, float]]:',
  '    """Return the (time, height) rows for one day."""',
  "    rows = []",
  '    with open(path, newline="") as handle:',
  "        for row in csv.DictReader(handle):",
  '            if row["day"] == day.isoformat():',
  '                rows.append((row["time"], float(row["height"])))',
  "    return rows",
  "",
  "",
  'if __name__ == "__main__":',
  "    for time, height in tide_heights_for(date.today()):",
  '        print(f"{time}  {height:5.2f} m")',
].join("\n");

interface DetailsRow {
  id: string;
  details: Record<string, unknown>;
}

async function storedDetails(extensionPage: Page): Promise<DetailsRow[]> {
  return ((await databaseRows(extensionPage))["details"] ?? []) as DetailsRow[];
}

async function send<T>(page: Page, message: unknown): Promise<T> {
  const reply = (await page.evaluate((message) => chrome.runtime.sendMessage(message), message)) as { ok: boolean; result?: T; error?: string };
  if (!reply.ok) throw new Error(`${(message as { type: string }).type} failed: ${reply.error}`);
  return reply.result as T;
}

declare const chrome: { runtime: { sendMessage(message: unknown): Promise<unknown> } };

test("a saved gist is a snippet in the popup, the list, search, the card, the pane, the reader, Copy, a rule, and an export that imports back, and its page text is its code", async ({
  context,
  extensionPage,
  openManager,
  openPopup,
  pageServer,
  postServer,
  userDataDir,
  withStore,
}) => {
  const address = postServer.serve(GIST, "details/snippet-gist.html");
  const page = await context.newPage();
  await page.goto(address);
  const popup = await openPopup(page);
  await expectSaved(popup);
  await expect(popup.getByText("Snippet · tide_table.py", { exact: true })).toBeVisible();
  await expect(popup.getByText(/posts on this page/)).toHaveCount(0);
  await popup.close();

  await expect.poll(async () => (await storedDetails(extensionPage)).length).toBe(1);
  const [row] = await storedDetails(extensionPage);
  const details = row?.details;
  expect(details).toEqual({
    type: "snippet",
    owner: "ana-ferro",
    description: "Print a day of tide times from a CSV of readings",
    files: [{ name: "tide_table.py", language: "python", lines: 17, textLines: 17 }],
    stars: 42,
    forks: 7,
    created: Date.parse("2026-03-14T09:26:53Z"),
    countsReadAt: expect.any(Number),
  });
  const storedText = () =>
    withStore(async (store, address) => {
      const [bookmark] = (await store.bookmarksAt(address)).filter((bookmark) => !bookmark.deleted);
      return bookmark === undefined ? undefined : store.text(bookmark.id);
    }, address);
  await expect.poll(storedText).toBe(`tide_table.py\n\n${CODE}`);

  const manager = await openManager();
  const listed = manager.getByRole("row", { name: /tide times/ });
  await expect(listed.locator(".detail")).toHaveText("tide_table.py");
  await expect(listed.locator(".detail")).toHaveAttribute("title", "Snippet · tide_table.py");
  const search = manager.getByRole("combobox", { name: "Search bookmarks" });
  const titles = manager.getByRole("row").locator(".title");
  for (const query of ["type:snippet", "type:gist", "by:ana-ferro", "tide_heights_for", "tide_table.py"]) {
    await search.fill(query);
    await expect(titles, query).toHaveText([TITLE]);
  }
  await search.fill("-type:snippet");
  await expect(titles).toHaveCount(0);
  await search.press("Escape");

  await listed.click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const snippet = pane.getByRole("region", { name: "Snippet" });
  await expect(snippet.locator(".byline")).toHaveText("ana-ferro · Created Mar 14, 2026");
  await expect(snippet.locator(".description")).toHaveText("Print a day of tide times from a CSV of readings");
  await expect(snippet.getByRole("list", { name: "1 file" }).getByRole("listitem")).toHaveText(["tide_table.py python · 17 lines"]);
  await expect(snippet.locator("p.muted")).toHaveText(/^42 stars · 7 forks · read \w+/);
  await pane.getByRole("link", { name: "Read" }).click();
  await expect(manager.locator(".reader header .meta")).toHaveText(/^Snippet · ana-ferro · tide_table\.py · \d+ words · 1 min read$/);
  await expect(manager.locator(".reader .text > p").first()).toHaveText("tide_table.py");
  await expect(manager.locator(".reader .text pre.code")).toHaveCount(1);
  expect(await manager.locator(".reader .text pre.code").evaluate((block) => block.textContent)).toBe(CODE);
  await manager.goBack();

  await manager.getByRole("button", { name: "Cards" }).click();
  const card = manager.locator(".viewport.cards [role=row]").filter({ hasText: "tide times" });
  await expect(card.locator(".facts")).toHaveText("ana-ferro · tide_table.py");
  await expect(card.locator(".blurb")).toHaveText("Print a day of tide times from a CSV of readings");
  await expect.poll(() => card.locator("pre.code-lines").evaluate((block) => block.textContent)).toBe(CODE.split("\n").slice(0, 5).join("\n"));
  await manager.getByRole("button", { name: "List" }).click();

  const web = await context.newPage();
  await web.goto(pageServer.url("article.html"));
  await context.grantPermissions(["clipboard-read"], { origin: new URL(web.url()).origin });
  const clipboard = async () => {
    await web.bringToFront();
    return web.evaluate(() => navigator.clipboard.readText());
  };
  await manager.bringToFront();
  await manager.getByRole("row", { name: /tide times/ }).click();
  const copy = pane.getByRole("button", { name: "Copy", exact: true });
  await copy.click({ modifiers: ["Shift"] });
  const preview = manager.getByRole("region", { name: "Markdown" });
  await preview.getByRole("group", { name: "Text" }).getByRole("button", { name: "Full" }).click();
  await preview.getByRole("checkbox", { name: "Counts" }).check();
  await preview.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(preview).toHaveCount(0);
  const markdown = await clipboard();
  expect(markdown).toMatch(/\ngist\.github\.com\n\nana-ferro · 1 file · python\n\nPrint a day of tide times from a CSV of readings\n\n42 stars · 7 forks · counted \d{4}-\d{2}-\d{2}\n\n`tide_table\.py`\n\n```python\n/);
  expect(markdown).toContain(`\`\`\`python\n${CODE}\n\`\`\`\n`);

  const id = row?.id as string;
  const rule = `export default function (bookmark) {
    if (bookmark.type === "snippet" && bookmark.text.includes("\\n    rows = []\\n") && bookmark.details.files[0].language === "python") return { addTags: [bookmark.details.owner, bookmark.details.files[0].name] };
  }`;
  const [outcome] = await send<{ results: RuleOutcome[] }>(extensionPage, { type: "ruleDryRun", source: rule, permissions: [], ids: [id] }).then(({ results }) => results);
  expect(outcome).toMatchObject({ status: "ran", result: { ok: true, changes: { addTags: ["ana-ferro", "tide_table.py"] } } });

  await manager.bringToFront();
  await manager.getByRole("treeitem", { name: "Settings" }).click();
  await manager.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Import and export" }).click();
  // Once a popup's connection has taken over the browser's downloads, Playwright gets none and Chrome writes them to the
  // home's Downloads folder. This sets the folder through a connection that stays open until the file is written.
  const folder = test.info().outputPath("downloads");
  await mkdir(folder, { recursive: true });
  const cdp = await Cdp.connect(userDataDir);
  let exported = "";
  try {
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: folder, eventsEnabled: true });
    await manager.getByRole("button", { name: "JSON", exact: true }).click();
    await expect(manager.getByRole("status").filter({ hasText: /^Saved bkmrk-/ })).toBeVisible();
    await expect
      .poll(async () => {
        const [file] = await readdir(folder);
        exported = file === undefined ? "" : await readFile(path.join(folder, file), "utf8");
        return exported.trimEnd().endsWith("}");
      })
      .toBe(true);
  } finally {
    cdp.close();
  }
  expect(exported).toContain('"owner":"ana-ferro"');
  await withStore(async (store) => {
    const live = (await store.db.bookmarks.toArray()).filter((record) => !record.deleted);
    await store.apply(
      live.map((record) => ({ kind: "bookmark" as const, type: "delete" as const, id: record.id })),
      { actor: { type: "user" } },
    );
  }, null);
  const liveIds = () => withStore(async (store, address) => (await store.bookmarksAt(address)).filter((bookmark) => !bookmark.deleted).map((bookmark) => bookmark.id as string), address);
  await expect.poll(liveIds).toEqual([]);
  const chooser = manager.waitForEvent("filechooser");
  await manager.getByRole("button", { name: "Choose a file" }).click();
  await (await chooser).setFiles({ name: "bkmrk.json", mimeType: "application/json", buffer: Buffer.from(exported) });
  await manager.getByRole("button", { name: /^Import/ }).last().click();
  await expect.poll(async () => (await liveIds()).length).toBe(1);
  const [imported] = await liveIds();
  expect(imported).not.toBe(id);
  await expect.poll(async () => (await storedDetails(extensionPage)).find((stored) => stored.id === imported)?.details).toEqual(details);
});

test("a GitLab snippet of two files copies as two fenced files, and a gist's revisions and a page that still shows another gist save no snippet", async ({ context, extensionPage, openManager, openPopup, pageServer, postServer, withStore }) => {
  const storedText = (address: string) =>
    withStore(async (store, address) => {
      const [bookmark] = (await store.bookmarksAt(address)).filter((bookmark) => !bookmark.deleted);
      return bookmark === undefined ? undefined : store.text(bookmark.id);
    }, address);
  const save = async (address: string, file: string) => {
    const page = await context.newPage();
    await page.goto(postServer.serve(address, file));
    const popup = await openPopup(page);
    await expectSaved(popup);
    return { page, popup };
  };
  const decks = await save("https://gitlab.com/tundra-works/tools/-/snippets/4410022", "details/snippet-gitlab-project.html");
  await expect(decks.popup.getByText("Snippet · 2 files · shell", { exact: true })).toBeVisible();
  await expect(decks.popup.getByText("Posts on this page?")).toHaveCount(0);
  await decks.popup.close();
  const code = '#!/bin/sh\n# Build every deck in the folder.\nfor deck in decks/*.md; do\n\tsled build "$deck" \\\n\t\t--theme harbor \\\n\t\t--out "dist/$(basename "$deck" .md).html"\ndone';
  await expect.poll(() => storedText(decks.page.url())).toBe(`build-decks.sh\n\n${code}\n\ntodo.txt\n\nDecks to rebuild:\n\n- harbor-lights\n- winter-schedule`);

  // Opening a tab closes an open popup, so each popup is checked before the next save.
  for (const [address, file] of [
    ["https://gist.github.com/ana-ferro/3f9c2a7e1b4d5c6a8e0f/revisions", "details/snippet-gist-revisions.html"],
    // The page still shows tide_table.py at another gist's address, as after an in-page navigation.
    ["https://gist.github.com/ana-ferro/0a1b2c3d4e5f60718293", "details/snippet-gist.html"],
  ] as const) {
    const { page, popup } = await save(address, file);
    await expect.poll(async () => (await storedText(page.url())) ?? "").not.toBe("");
    await expect(popup.getByText(/^Snippet/)).toHaveCount(0);
    await popup.close();
    expect(await storedText(page.url())).not.toMatch(/^tide_table\.py\n\n/);
  }
  const rows = await storedDetails(extensionPage);
  expect(rows.map(({ details }) => details["type"])).toEqual(["snippet"]);

  const manager = await openManager();
  const web = await context.newPage();
  await web.goto(pageServer.url("article.html"));
  await context.grantPermissions(["clipboard-read"], { origin: new URL(web.url()).origin });
  await manager.bringToFront();
  await manager.getByRole("combobox", { name: "Search bookmarks" }).fill("type:snippet");
  await manager.getByRole("row", { name: /Build every sled deck/ }).click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  await pane.getByRole("button", { name: "Copy", exact: true }).click({ modifiers: ["Shift"] });
  const preview = manager.getByRole("region", { name: "Markdown" });
  await preview.getByRole("group", { name: "Text" }).getByRole("button", { name: "Full" }).click();
  await preview.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(preview).toHaveCount(0);
  await web.bringToFront();
  const markdown = await web.evaluate(() => navigator.clipboard.readText());
  expect(markdown).toContain(`\n\nTundra Works · 2 files · shell\n\n\`build-decks.sh\`\n\n\`\`\`shell\n${code}\n\`\`\`\n\n\`todo.txt\`\n\n\`\`\`text\nDecks to rebuild:\n\n- harbor-lights\n- winter-schedule\n\`\`\`\n`);
});
