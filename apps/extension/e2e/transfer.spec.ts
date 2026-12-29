import type { Id } from "@bkmrk/core";
import type { Download, Page, Worker } from "@playwright/test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type ChromeApi, databaseRows, expect, holdWrites, listMenu, releaseWrites, test } from "./fixtures.ts";
import { type LibraryBookmark, readLibrary as library, seedLibrary, type WithStore } from "./library.ts";
import { deepChain } from "../../../packages/core/src/test-helpers.ts";
import { scaleBy, slowdown } from "./yardstick.ts";

declare const chrome: ChromeApi & {
  permissions: { contains(permissions: { permissions: string[] }): Promise<boolean> };
};

const fixtures = path.resolve(import.meta.dirname, "../../../packages/core/fixtures/import");

interface GroupRow {
  id: string;
  action: { type: string; count?: number; source?: string };
  entries: number;
}

const groups = async (page: Page) => (await databaseRows(page)).groups as GroupRow[];

async function openTransfer(openManager: () => Promise<Page>): Promise<Page> {
  const manager = await openManager();
  await showTransfer(manager);
  return manager;
}

async function showTransfer(manager: Page): Promise<void> {
  await manager.getByRole("treeitem", { name: "Settings" }).click();
  await manager.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Import and export" }).click();
  await expect(manager).toHaveURL(/\?view=settings&section=import-export$/);
  await expect(manager.getByRole("heading", { name: "Import and export" })).toBeVisible();
}

async function choose(manager: Page, name: string, content: string | Buffer, mimeType = "application/octet-stream"): Promise<void> {
  const chooser = manager.waitForEvent("filechooser");
  await manager.getByRole("button", { name: "Choose a file" }).click();
  await (await chooser).setFiles({ name, mimeType, buffer: typeof content === "string" ? Buffer.from(content) : content });
}

async function counts(manager: Page): Promise<{ counts: Record<string, string>; notes: string[] }> {
  const list = manager.getByLabel("What the import does");
  await expect(list).toBeVisible({ timeout: 30_000 });
  const rows = await list.locator("div").evaluateAll((divs) => divs.map((row) => [row.querySelector("dt")?.textContent?.trim() ?? "", row.querySelector("dd")?.textContent?.replace(/\s+/g, " ").trim() ?? ""] as const));
  const notes = await manager.getByRole("region", { name: "Import", exact: true }).locator(".notes p").evaluateAll((lines) => lines.map((line) => (line.textContent ?? "").replace(/\s+/g, " ").trim()));
  return { counts: Object.fromEntries(rows), notes };
}

const importStatus = (manager: Page) => manager.getByRole("region", { name: "Import", exact: true }).getByRole("status");
const exportStatus = (manager: Page) => manager.getByRole("region", { name: "Export", exact: true }).getByRole("status");

async function expectImported(manager: Page, headline: string | RegExp, line: string | RegExp = "", timeout?: number): Promise<void> {
  await expect(importStatus(manager).getByRole("paragraph")).toHaveText([headline, line], timeout === undefined ? {} : { timeout });
}

const bar = (page: Page) => page.getByRole("group", { name: "Last change" });

async function saved(download: Download, directory: string): Promise<string> {
  const file = path.join(directory, download.suggestedFilename());
  await download.saveAs(file);
  return readFile(file, "utf8");
}

const today = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
};

interface FormatCase {
  file: string;
  mimeType: string;
  preview: { counts: Record<string, string>; notes: string[] };
  created: string;
  bookmarks: number;
  source: string;
  sample: Omit<LibraryBookmark, "text" | "notes"> & { notes?: string };
}

const CASES: FormatCase[] = [
  {
    file: "chrome.html",
    mimeType: "text/html",
    preview: { counts: { New: "5", "Updated with tags, collections, or a star": "0", "Already saved": "0", "Skipped, not web pages": "2" }, notes: ["Creates 4 collections. Bookmarks you already have keep their titles and notes."] },
    created: "Created 4 collections.",
    bookmarks: 5,
    source: "a bookmark file",
    sample: { address: "https://food.example.org/soup?a=1&b=2", title: "Soup & Bread – Weeknight", tags: [], collections: ["Recipes"], archived: false, starred: false, savedAt: 1700000210000 },
  },
  {
    file: "firefox.html",
    mimeType: "text/html",
    preview: { counts: { New: "5", "Updated with tags, collections, or a star": "0", "Already saved": "0", "Skipped, not web pages": "1" }, notes: ["Creates 1 collection and 5 tags. Bookmarks you already have keep their titles and notes.", "1 duplicate in the file will be merged."] },
    created: "Created 1 collection and 5 tags.",
    bookmarks: 5,
    source: "a bookmark file",
    sample: { address: "https://essays.example.com/long-read", title: "A Long Read", notes: "Saved for the weekend.", tags: ["essays", "longform", "weekend"], collections: ["Reading"], archived: false, starred: false, savedAt: 1690000100000 },
  },
  {
    file: "safari.html",
    mimeType: "text/html",
    preview: { counts: { New: "4", "Updated with tags, collections, or a star": "0", "Already saved": "0", "Skipped, not web pages": "0" }, notes: ["Creates 3 collections and 1 tag. Bookmarks you already have keep their titles and notes.", "4 bookmarks have no saved date, so they get today's."] },
    created: "Created 3 collections and 1 tag.",
    bookmarks: 4,
    source: "a bookmark file",
    sample: { address: "https://seeds.example.org/tomatoes", title: "Tomatoes", tags: [], collections: ["Projects / Garden"], archived: false, starred: false, savedAt: -1 },
  },
  {
    file: "pinboard.html",
    mimeType: "text/html",
    preview: { counts: { New: "3", "Updated with tags, collections, or a star": "0", "Already saved": "0", "Skipped, not web pages": "0" }, notes: ["Creates 4 tags. Bookmarks you already have keep their titles and notes."] },
    created: "Created 4 tags.",
    bookmarks: 3,
    source: "Pinboard",
    sample: { address: "https://tools.example.com/scraper", title: "Scraper notes", notes: "Selenium & requests, step by step", tags: ["python", "scraping", "toread"], collections: [], archived: false, starred: false, savedAt: 1490230081000 },
  },
  {
    file: "pinboard.json",
    mimeType: "application/json",
    preview: { counts: { New: "3", "Updated with tags, collections, or a star": "0", "Already saved": "0", "Skipped, not web pages": "1" }, notes: ["Creates 4 tags. Bookmarks you already have keep their titles and notes."] },
    created: "Created 4 tags.",
    bookmarks: 3,
    source: "Pinboard",
    sample: { address: "https://tools.example.com/scraper", title: "Scraper notes", notes: "Selenium & requests,\nstep by step", tags: ["python", "scraping", "toread"], collections: [], archived: false, starred: false, savedAt: Date.parse("2017-03-23T00:48:01Z") },
  },
  {
    file: "raindrop.csv",
    mimeType: "text/csv",
    preview: { counts: { New: "4", "Updated with tags, collections, or a star": "0", "Already saved": "0", "Skipped, not web pages": "0" }, notes: ["Creates 3 collections and 3 tags. Bookmarks you already have keep their titles and notes."] },
    created: "Created 3 collections and 3 tags.",
    bookmarks: 4,
    source: "Raindrop",
    sample: { address: "https://studio.example.com/residency", title: "Venture Studio", notes: "Highlight: apply by March", tags: ["founders"], collections: ["Work / Programs"], archived: false, starred: false, savedAt: Date.parse("2026-07-21T18:53:10.890Z") },
  },
  {
    file: "raindrop.html",
    mimeType: "text/html",
    preview: { counts: { New: "3", "Updated with tags, collections, or a star": "0", "Already saved": "0", "Skipped, not web pages": "0" }, notes: ["Creates 1 collection and 4 tags. Bookmarks you already have keep their titles and notes."] },
    created: "Created 1 collection and 4 tags.",
    bookmarks: 3,
    source: "Raindrop",
    sample: { address: "https://forge.example.com/", title: "Example Forge", notes: "The software platform you've been waiting for.", tags: ["forge", "git"], collections: ["Software"], archived: false, starred: true, savedAt: 1708432200000 },
  },
  {
    file: "pocket.csv",
    mimeType: "text/csv",
    preview: { counts: { New: "3", "Updated with tags, collections, or a star": "0", "Already saved": "0", "Skipped, not web pages": "0" }, notes: ["Creates 3 tags. Bookmarks you already have keep their titles and notes."] },
    created: "Created 3 tags.",
    bookmarks: 3,
    source: "Pocket",
    sample: { address: "https://library.example.org/politics", title: "Politics, Language", tags: ["essays", "language"], collections: [], archived: true, starred: false, savedAt: 1549810532000 },
  },
  {
    file: "pocket.html",
    mimeType: "text/html",
    preview: { counts: { New: "3", "Updated with tags, collections, or a star": "0", "Already saved": "0", "Skipped, not web pages": "0" }, notes: ["Creates 3 tags. Bookmarks you already have keep their titles and notes."] },
    created: "Created 3 tags.",
    bookmarks: 3,
    source: "Pocket",
    sample: { address: "https://archive.example.com/old", title: "An Old Story", tags: ["history"], collections: [], archived: true, starred: false, savedAt: 1500000000000 },
  },
];

test.describe("importing a file", () => {
  for (const format of CASES) {
    test(`${format.file}: the preview counts, the import writes one group, and Undo takes it all back`, async ({ openManager, withStore, extensionPage }) => {
      const before = await library(withStore);
      const started = Date.now();
      const manager = await openTransfer(openManager);
      await choose(manager, format.file, await readFile(path.join(fixtures, format.file)), format.mimeType);
      expect(await counts(manager)).toEqual(format.preview);
      await manager.getByRole("button", { name: `Import ${format.bookmarks} bookmarks` }).click();
      await expectImported(manager, `Imported ${format.bookmarks} new bookmarks`, format.created);
      await expect(bar(manager).locator(".toast-text")).toHaveText(`Imported ${format.bookmarks} bookmarks from ${format.source}`);

      const after = await library(withStore);
      expect(after.bookmarks).toHaveLength(format.bookmarks);
      const sample = after.bookmarks.find((bookmark) => bookmark.address === format.sample.address);
      const { savedAt, ...fields } = format.sample;
      expect(sample).toMatchObject({ notes: "", ...fields, text: "" });
      if (savedAt === -1) expect(sample?.savedAt).toBeGreaterThanOrEqual(started);
      else expect(sample?.savedAt).toBe(savedAt);

      const imports = (await groups(extensionPage)).filter((group) => group.action.type === "import");
      expect(imports).toHaveLength(1);
      const [group] = imports;
      const log = (await databaseRows(extensionPage)).log as { group: string; imported?: string }[];
      expect(log.filter((entry) => entry.group === group?.id).length).toBe(group?.entries);
      expect(log.every((entry) => entry.group === group?.id && entry.imported !== undefined)).toBe(true);

      await bar(manager).getByRole("button", { name: "Undo" }).click();
      await expect(bar(manager)).toContainText(/Undid/);
      expect(await library(withStore)).toEqual(before);
    });
  }

  test("into a library that has some of the bookmarks: they gain tags and collections, keep their titles and notes, and Undo restores the library exactly", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, {
      collections: [{ name: "reading" }, { name: "Elsewhere" }],
      bookmarks: [
        { address: "https://essays.example.com/long-read", title: "My title", notes: "My notes", tags: ["mine"], collections: ["Elsewhere"], archived: true, age: 30, text: "Words of the page." },
        { address: "https://mail.example.com/", title: "Mail", tags: [], age: 10 },
        { address: "https://untouched.example.com/", title: "Untouched", tags: ["kept"], collections: ["reading"], age: 5 },
      ],
    });
    const before = await library(withStore);
    const manager = await openTransfer(openManager);
    await choose(manager, "firefox.html", await readFile(path.join(fixtures, "firefox.html")), "text/html");
    expect(await counts(manager)).toEqual({
      counts: { New: "3", "Updated with tags, collections, or a star": "1", "Already saved": "1", "Skipped, not web pages": "1" },
      notes: ["Creates 5 tags. Bookmarks you already have keep their titles and notes.", "1 duplicate in the file will be merged."],
    });
    await expect(manager.locator(".sample tbody tr").first()).toContainText("My title");
    await expect(manager.locator(".sample tbody tr").first()).toContainText("Update");
    await manager.getByRole("button", { name: "Import 4 bookmarks" }).click();
    await expectImported(manager, "Imported 3 new bookmarks", "1 bookmark you already had got tags, collections, or a star. Created 5 tags.");

    const merged = (await library(withStore)).bookmarks.find((bookmark) => bookmark.address === "https://essays.example.com/long-read");
    expect(merged).toEqual({
      ...before.bookmarks.find((bookmark) => bookmark.address === "https://essays.example.com/long-read"),
      tags: ["essays", "longform", "mine", "weekend"],
      collections: ["Elsewhere", "reading"],
    });

    await bar(manager).getByRole("button", { name: "Undo" }).click();
    await expect(bar(manager)).toContainText(/Undid/);
    expect(await library(withStore)).toEqual(before);
  });

  test("the same file a second time adds nothing, and a file of the same bookmarks from another service merges into them", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { collections: [{ name: "Pins" }], bookmarks: [] });
    const manager = await openTransfer(openManager);
    await choose(manager, "pinboard.json", await readFile(path.join(fixtures, "pinboard.json")), "application/json");
    await manager.getByRole("button", { name: "Import 3 bookmarks" }).click();
    await expectImported(manager, "Imported 3 new bookmarks", "Created 4 tags.");
    const first = await library(withStore);

    await manager.getByRole("button", { name: "Import another" }).click();
    await choose(manager, "pinboard.json", await readFile(path.join(fixtures, "pinboard.json")), "application/json");
    expect((await counts(manager)).counts).toMatchObject({ New: "0", "Updated with tags, collections, or a star": "0", "Already saved": "3" });
    await expect(manager.getByRole("button", { name: "Nothing to import" })).toBeDisabled();
    await manager.getByRole("button", { name: "Cancel" }).click();

    await choose(manager, "pinboard.html", await readFile(path.join(fixtures, "pinboard.html")), "text/html");
    await expect(manager.getByLabel("What the import does")).toBeVisible();
    await manager.getByLabel("Into").selectOption({ label: "Pins" });
    expect((await counts(manager)).counts).toMatchObject({ New: "0", "Updated with tags, collections, or a star": "3" });
    await manager.getByRole("button", { name: "Import 3 bookmarks" }).click();
    await expectImported(manager, "Imported 0 new bookmarks", "3 bookmarks you already had got tags, collections, or a star.");
    const second = await library(withStore);
    expect(second.bookmarks).toEqual(first.bookmarks.map((bookmark) => ({ ...bookmark, collections: ["Pins"] })));
  });

  test("a file that only stars a saved bookmark counts it as gaining a star, stars it, and Undo takes the star back", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { collections: [], bookmarks: [{ address: "https://star.example.com/", title: "Star me", age: 3 }] });
    const before = await library(withStore);
    const file = JSON.stringify({
      format: "bkmrk",
      version: 2,
      exportedAt: "2026-11-27T00:00:00.000Z",
      collections: [],
      bookmarks: [{ address: "https://star.example.com/", title: "Star me", notes: "", tags: [], collections: [], archived: false, starred: true, savedAt: "2026-11-01T00:00:00.000Z" }],
      rules: [],
      searches: [],
    });
    const manager = await openTransfer(openManager);
    await choose(manager, "starred.json", file, "application/json");
    expect(await counts(manager)).toEqual({
      counts: { New: "0", "Updated with tags, collections, or a star": "1", "Already saved": "0", "Skipped, not web pages": "0" },
      notes: ["Bookmarks you already have keep their titles and notes."],
    });
    await manager.getByRole("button", { name: "Import 1 bookmark" }).click();
    await expectImported(manager, "Imported 0 new bookmarks", "1 bookmark you already had got tags, collections, or a star.");
    expect((await library(withStore)).bookmarks).toEqual(before.bookmarks.map((bookmark) => ({ ...bookmark, starred: true })));

    await manager.getByRole("region", { name: "Import", exact: true }).getByRole("button", { name: /^Undo/ }).click();
    await expect(bar(manager)).toContainText(/Undid/);
    expect(await library(withStore)).toEqual(before);
  });

  test("a file with entries skipped for different reasons names each reason", async ({ openManager }) => {
    const entry = (address: string) => ({ address, title: address, notes: "", tags: [], collections: [], archived: false, starred: false, savedAt: "2026-11-01T00:00:00.000Z" });
    const file = JSON.stringify({
      format: "bkmrk",
      version: 2,
      exportedAt: "2026-11-27T00:00:00.000Z",
      collections: [],
      bookmarks: [entry("https://kept.example.com/"), entry("javascript:void(0)"), entry("not an address"), { title: "No address" }],
      rules: [],
      searches: [],
    });
    const manager = await openTransfer(openManager);
    await choose(manager, "mixed.json", file, "application/json");
    expect(await counts(manager)).toEqual({
      counts: { New: "1", "Updated with tags, collections, or a star": "0", "Already saved": "0", Skipped: "3" },
      notes: ["Bookmarks you already have keep their titles and notes.", "Skipped: 1 not a web address, 1 not an address, 1 unreadable."],
    });
  });

  test("a file that isn't valid shows why and writes nothing; choosing a format reads it again", async ({ openManager, extensionPage, storedBookmarks }) => {
    const manager = await openTransfer(openManager);
    await choose(manager, "export.json", "[{\"href\": ", "application/json");
    await expect(manager.getByRole("region", { name: "Import", exact: true }).getByRole("alert")).toHaveText("export.json: The file isn't valid JSON.");

    await choose(manager, "notes.txt", "Remember to buy milk.\n", "text/plain");
    await expect(manager.getByRole("region", { name: "Import", exact: true }).getByRole("alert")).toHaveText("notes.txt: bkmrk doesn't recognize this file. If you know its format, choose it below.");
    await manager.getByLabel("Format").selectOption({ label: "Pocket (CSV)" });
    await expect(manager.getByRole("region", { name: "Import", exact: true }).getByRole("alert")).toHaveText("notes.txt: The file has no url column, so it isn't a Pocket export.");

    await choose(manager, "empty.html", "<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<H1>Bookmarks</H1>\n<DL><p>\n</DL><p>\n", "text/html");
    await expect(manager.getByRole("region", { name: "Import", exact: true }).getByRole("alert")).toHaveText("empty.html: There are no bookmarks in this file.");

    expect(await storedBookmarks()).toEqual([]);
    expect((await databaseRows(extensionPage)).log).toEqual([]);
  });

  test("Cancel and closing the tab before the import writes leave nothing; a tab closed while it writes leaves all of it", async ({ openManager, extensionPage, withStore }) => {
    const items = Array.from({ length: 2500 }, (_, i) => ({ href: `https://many.example.com/${i}`, description: `Page ${i}`, extended: "", time: "2020-01-01T00:00:00Z", tags: "bulk" }));
    const file = JSON.stringify(items);

    let manager = await openTransfer(openManager);
    await choose(manager, "many.json", file, "application/json");
    await expect(manager.getByLabel("What the import does")).toBeVisible();
    await manager.getByRole("button", { name: "Cancel" }).click();
    await choose(manager, "many.json", file, "application/json");
    await expect(manager.getByLabel("What the import does")).toBeVisible();
    await manager.close();
    await expect.poll(async () => (await databaseRows(extensionPage)).log).toEqual([]);

    manager = await openTransfer(openManager);
    await choose(manager, "many.json", file, "application/json");
    await expect(manager.getByLabel("What the import does")).toBeVisible();
    await holdWrites(extensionPage, ["bookmarks", "log"]);
    await manager.getByRole("button", { name: "Import 2,500 bookmarks" }).click();
    await expect(importStatus(manager)).toHaveText("Saving…");
    await manager.close();
    await releaseWrites(extensionPage);
    await expect.poll(async () => (await library(withStore)).bookmarks.length).toBe(2500);
    expect((await groups(extensionPage)).filter((group) => group.action.type === "import")).toHaveLength(1);
  });
});

test.describe("leaving an import", () => {
  const withText = JSON.stringify({
    format: "bkmrk",
    version: 2,
    exportedAt: "2026-11-27T00:00:00.000Z",
    pageText: true,
    collections: [],
    bookmarks: [1, 2, 3].map((n) => ({ address: `https://held.example.com/${n}`, title: `Held ${n}`, notes: "", tags: [], collections: [], archived: false, starred: false, savedAt: "2026-11-01T00:00:00.000Z", text: `Words of page ${n}.` })),
    rules: [],
    searches: [],
  });
  const stagedRows = (withStore: WithStore) => withStore((store) => store.db.staged.count(), null);
  const toast = (manager: Page) => bar(manager).locator(".toast-text");
  const noLeftToast = (page: Page) => expect(toast(page).getByText(/^(Import canceled|The import was interrupted)/)).toHaveCount(0, { timeout: 5_000 });

  test("another Settings section keeps the preview; leaving Settings or reloading drops it, writes nothing, and says so", async ({ openManager, withStore, extensionPage }) => {
    const manager = await openTransfer(openManager);
    const sections = manager.getByRole("navigation", { name: "Settings sections" });
    await choose(manager, "held.json", withText, "application/json");
    expect((await counts(manager)).counts).toMatchObject({ New: "3" });
    await expect.poll(() => stagedRows(withStore)).toBe(3);
    await expect(manager.getByRole("button", { name: "Choose a file" })).toHaveCount(0);
    await expect(manager.getByRole("button", { name: "Import from this browser" })).toHaveCount(0);

    await sections.getByRole("link", { name: "Backups" }).click();
    await expect(manager.getByRole("region", { name: "Backups" })).toBeVisible();
    await sections.getByRole("link", { name: "Import and export" }).click();
    expect((await counts(manager)).counts).toMatchObject({ New: "3" });
    await expect(manager.getByRole("button", { name: "Import 3 bookmarks" })).toBeEnabled();

    await manager.keyboard.press("ControlOrMeta+k");
    const palette = manager.getByRole("dialog", { name: "Commands" });
    await expect(palette.getByRole("option", { name: /^All/ })).toBeVisible();
    await expect(palette.locator("[role=option][aria-selected=true]")).toHaveText(/^Keys/);
    await manager.keyboard.press("Enter");
    await expect(manager.getByRole("dialog", { name: "Keys" })).toBeVisible();
    await manager.keyboard.press("Escape");
    await manager.keyboard.press("ControlOrMeta+k");
    await manager.getByRole("combobox", { name: "Command" }).fill("zzq");
    await expect(palette.getByRole("option", { name: "Search for “zzq”" })).toBeVisible();
    await expect(palette.locator("[role=option][aria-selected=true]")).toHaveCount(0);
    await manager.keyboard.press("Enter");
    await expect(palette).toBeVisible();
    await manager.keyboard.press("Escape");
    await expect(palette).toHaveCount(0);
    await expect(manager).toHaveURL(/\?view=settings&section=import-export$/);
    await expect(manager.getByRole("button", { name: "Import 3 bookmarks" })).toBeEnabled();

    await manager.getByRole("treeitem", { name: /^All( [\d,]+)?$/ }).click();
    await expect(toast(manager)).toHaveText("Import canceled. Nothing was imported");
    await expect.poll(() => stagedRows(withStore)).toBe(0);
    expect((await databaseRows(extensionPage)).log).toEqual([]);
    await manager.goBack();
    await expect(manager).toHaveURL(/\?view=settings&section=import-export$/);
    await expect(manager.getByRole("button", { name: "Choose a file" })).toBeVisible();
    await expect(manager.getByLabel("What the import does")).toHaveCount(0);

    await choose(manager, "held.json", withText, "application/json");
    await expect.poll(() => stagedRows(withStore)).toBe(3);
    await manager.reload();
    await expect(toast(manager)).toHaveText("Import canceled. Nothing was imported");
    await expect(manager.getByRole("button", { name: "Choose a file" })).toBeVisible();
    await expect.poll(() => stagedRows(withStore)).toBe(0);
    expect((await databaseRows(extensionPage)).log).toEqual([]);
    expect((await library(withStore)).bookmarks).toEqual([]);

    const later = await openManager();
    await expect(later.getByRole("heading", { name: "All", level: 2 })).toBeVisible();
    await expect(later.getByText(/^Import canceled/)).toHaveCount(0);
  });

  test("a reload while the import writes leaves the whole import, and the reloaded page says to look at the history", async ({ openManager, withStore, extensionPage }) => {
    const manager = await openTransfer(openManager);
    await choose(manager, "held.json", withText, "application/json");
    await expect(manager.getByRole("button", { name: "Import 3 bookmarks" })).toBeEnabled();
    await holdWrites(extensionPage, ["bookmarks", "log"]);
    await manager.getByRole("button", { name: "Import 3 bookmarks" }).click();
    await expect(importStatus(manager)).toHaveText("Saving…");
    await manager.reload();
    await expect(toast(manager)).toHaveText("The import was interrupted. Check History to see if it finished");
    await releaseWrites(extensionPage);
    await expect.poll(async () => (await library(withStore)).bookmarks.map((bookmark) => [bookmark.title, bookmark.text])).toEqual([
      ["Held 1", "Words of page 1."],
      ["Held 2", "Words of page 2."],
      ["Held 3", "Words of page 3."],
    ]);
    expect((await groups(extensionPage)).filter((group) => group.action.type === "import")).toHaveLength(1);
  });

  test("an import written while the page is away from Settings goes on: coming back shows the write and no way to start another, and a reload says to look at the history", async ({ openManager, withStore, extensionPage }) => {
    const manager = await openTransfer(openManager);
    await choose(manager, "held.json", withText, "application/json");
    await expect(manager.getByRole("button", { name: "Import 3 bookmarks" })).toBeEnabled();
    await holdWrites(extensionPage, ["bookmarks", "log"]);
    await manager.getByRole("button", { name: "Import 3 bookmarks" }).click();
    await expect(importStatus(manager)).toHaveText("Saving…");

    await manager.getByRole("treeitem", { name: /^All( [\d,]+)?$/ }).click();
    await expect(manager.getByRole("heading", { name: "All", level: 2 })).toBeVisible();
    await noLeftToast(manager);
    await manager.goBack();
    await expect(manager).toHaveURL(/\?view=settings&section=import-export$/);
    await expect(importStatus(manager)).toHaveText("Saving…");
    await expect(manager.getByRole("group", { name: "Bookmark file" })).toHaveCount(0);
    await expect(manager.getByRole("button", { name: "Choose a file" })).toHaveCount(0);
    await expect(manager.getByRole("button", { name: "Import from this browser" })).toHaveCount(0);
    await expect(manager.locator("input[type=file]")).toHaveCount(0);

    await manager.reload();
    await expect(toast(manager)).toHaveText("The import was interrupted. Check History to see if it finished");
    await releaseWrites(extensionPage);
    await expect.poll(async () => (await library(withStore)).bookmarks.map((bookmark) => bookmark.title)).toEqual(["Held 1", "Held 2", "Held 3"]);
    expect((await groups(extensionPage)).filter((group) => group.action.type === "import")).toHaveLength(1);
  });

  test("an import that finishes away from Settings says so with Undo in the toast, and one that finishes after coming back shows its done state", async ({ openManager, withStore, extensionPage }) => {
    const manager = await openTransfer(openManager);
    await choose(manager, "held.json", withText, "application/json");
    await expect(manager.getByRole("button", { name: "Import 3 bookmarks" })).toBeEnabled();
    await holdWrites(extensionPage, ["bookmarks", "log"]);
    await manager.getByRole("button", { name: "Import 3 bookmarks" }).click();
    await expect(importStatus(manager)).toHaveText("Saving…");
    await manager.keyboard.press("Escape");
    await expect(manager.getByRole("heading", { name: "All", level: 2 })).toBeVisible();
    await noLeftToast(manager);
    await releaseWrites(extensionPage);
    await expect(toast(manager)).toHaveText(/^Imported 3 bookmarks from /);
    await expect(bar(manager).getByRole("button", { name: "Undo" })).toBeVisible();
    expect((await library(withStore)).bookmarks).toHaveLength(3);
    await manager.goBack();
    await expect(manager.getByRole("button", { name: "Choose a file" })).toBeVisible();

    const other = withText.replaceAll("held.example.com", "later.example.com");
    await choose(manager, "later.json", other, "application/json");
    await expect(manager.getByRole("button", { name: "Import 3 bookmarks" })).toBeEnabled();
    await holdWrites(extensionPage, ["bookmarks", "log"]);
    await manager.getByRole("button", { name: "Import 3 bookmarks" }).click();
    await expect(importStatus(manager)).toHaveText("Saving…");
    await manager.getByRole("treeitem", { name: /^All( [\d,]+)?$/ }).click();
    await expect(manager.getByRole("heading", { name: "All", level: 2 })).toBeVisible();
    await manager.goBack();
    await expect(importStatus(manager)).toHaveText("Saving…");
    await releaseWrites(extensionPage);
    await expectImported(manager, "Imported 3 new bookmarks");
    await expect(manager.getByRole("region", { name: "Import", exact: true }).getByText("From later.json")).toBeVisible();
    expect((await library(withStore)).bookmarks).toHaveLength(6);
    expect((await groups(extensionPage)).filter((group) => group.action.type === "import")).toHaveLength(2);
  });

  test("a tab duplicated from a page that holds or writes an import says nothing about it, and the page's own reload still does", async ({ context, openManager, extensionPage }) => {
    const manager = await openTransfer(openManager);
    const duplicate = async () => {
      const storage = await manager.evaluate(() => Object.entries(sessionStorage));
      const copy = await context.newPage();
      await copy.addInitScript((entries) => {
        for (const [key, value] of entries) sessionStorage.setItem(key, value);
      }, storage);
      await copy.goto(manager.url());
      await expect(copy.getByRole("heading", { name: "Import and export" })).toBeVisible();
      await expect(copy.getByRole("button", { name: "Choose a file" })).toBeVisible();
      await noLeftToast(copy);
      await copy.close();
    };

    await choose(manager, "held.json", withText, "application/json");
    await expect(manager.getByRole("button", { name: "Import 3 bookmarks" })).toBeEnabled();
    await duplicate();
    await holdWrites(extensionPage, ["bookmarks", "log"]);
    await manager.getByRole("button", { name: "Import 3 bookmarks" }).click();
    await expect(importStatus(manager)).toHaveText("Saving…");
    await duplicate();
    await manager.reload();
    await expect(toast(manager)).toHaveText("The import was interrupted. Check History to see if it finished");
    await releaseWrites(extensionPage);
  });

  test("with the sidebar's drawer open, Escape closes the drawer and keeps the import; the next Escape leaves Settings and drops it", async ({ openManager, withStore }) => {
    const manager = await openManager();
    await manager.setViewportSize({ width: 600, height: 800 });
    await manager.goto(manager.url().replace(/(\?.*)?$/, "?view=settings&section=import-export"));
    await choose(manager, "held.json", withText, "application/json");
    expect((await counts(manager)).counts).toMatchObject({ New: "3" });
    await expect.poll(() => stagedRows(withStore)).toBe(3);
    const drawer = manager.getByRole("button", { name: "Library", exact: true });
    await drawer.click();
    await expect(drawer).toHaveAttribute("aria-expanded", "true");

    await manager.keyboard.press("Escape");
    await expect(drawer).toHaveAttribute("aria-expanded", "false");
    await expect(manager).toHaveURL(/\?view=settings&section=import-export$/);
    await expect(manager.getByRole("button", { name: "Import 3 bookmarks" })).toBeEnabled();
    await noLeftToast(manager);
    expect(await stagedRows(withStore)).toBe(3);

    await manager.keyboard.press("Escape");
    await expect(manager.getByRole("heading", { name: "All", level: 2 })).toBeVisible();
    await expect(toast(manager)).toHaveText("Import canceled. Nothing was imported");
    await expect.poll(() => stagedRows(withStore)).toBe(0);
  });

  test("the done state's Undo takes the import back, Import another shows the drop zone, and Show in All lists the bookmarks", async ({ openManager, withStore }) => {
    const before = await library(withStore);
    const manager = await openTransfer(openManager);
    const importRegion = manager.getByRole("region", { name: "Import", exact: true });
    await choose(manager, "pinboard.json", await readFile(path.join(fixtures, "pinboard.json")), "application/json");
    await manager.getByRole("button", { name: "Import 3 bookmarks" }).click();
    await expectImported(manager, "Imported 3 new bookmarks", "Created 4 tags.");
    await expect(importRegion.getByText("From pinboard.json")).toBeVisible();
    await expect(importRegion.getByRole("button", { name: /^Undo/ })).toHaveAttribute("aria-keyshortcuts", /Control\+Z/);

    await importRegion.getByRole("button", { name: /^Undo/ }).click();
    await expect(toast(manager)).toHaveText("Undid: Imported 3 bookmarks from Pinboard");
    expect(await library(withStore)).toEqual(before);
    await expect(manager.getByRole("button", { name: "Choose a file" })).toBeFocused();

    await choose(manager, "pinboard.json", await readFile(path.join(fixtures, "pinboard.json")), "application/json");
    await manager.getByRole("button", { name: "Import 3 bookmarks" }).click();
    await expectImported(manager, "Imported 3 new bookmarks", "Created 4 tags.");
    await importRegion.getByRole("button", { name: "Import another" }).click();
    await expect(manager.getByRole("button", { name: "Choose a file" })).toBeFocused();
    await expect(importStatus(manager)).toHaveCount(0);
    expect((await library(withStore)).bookmarks).toHaveLength(3);

    await choose(manager, "pinboard.html", await readFile(path.join(fixtures, "pinboard.html")), "text/html");
    await expect(manager.getByRole("button", { name: "Nothing to import" })).toBeDisabled();
    await manager.getByRole("button", { name: "Cancel" }).click();
    await choose(manager, "chrome.html", await readFile(path.join(fixtures, "chrome.html")), "text/html");
    await manager.getByRole("button", { name: "Import 5 bookmarks" }).click();
    await expectImported(manager, "Imported 5 new bookmarks", "Created 4 collections.");
    await importRegion.getByRole("link", { name: "Show in All" }).click();
    await expect(manager).toHaveURL(/manager\.html$/);
    await expect(manager.getByRole("heading", { name: "All", level: 2 })).toBeVisible();
    await expect(manager.getByRole("row", { name: /Soup & Bread/ })).toBeVisible();
    await expect(manager.locator("#manager .status")).toHaveText("8 bookmarks");
  });
});

test.describe("exporting", () => {
  test("JSON and HTML downloads hold the library, and importing them into an emptied library gives it back, saved searches and rules' triggers included", async ({ openManager, withStore, extensionPage }) => {
    const { collections } = await seedLibrary(withStore, {
      collections: [{ name: "Work" }, { name: "Plans", parent: "Work" }, { name: "Home" }],
      bookmarks: [
        { address: "https://example.com/plan", title: "Project plan", notes: 'Notes & <marks>\n"quoted"', tags: ["work", "q3"], collections: ["Plans", "Home"], age: 40, text: "The plan's page text." },
        { address: "https://example.com/old", title: "Old page", tags: ["done"], collections: ["Work"], archived: true, age: 20 },
        { address: "https://example.com/loose", title: "Loose page", age: 1 },
      ],
    });
    await withStore(async (store, plans) => {
      const [work, plansSearch] = [store.newId(), store.newId()];
      await store.apply(
        [
          { kind: "rule", type: "create", id: store.newId(), set: { name: "Tag news", code: "export default () => ({ addTags: ['news'] })" } },
          { kind: "filter", type: "create", id: work, set: { name: "Work tags", query: "tag:work -tag:done", view: { type: "all" } } },
          { kind: "filter", type: "create", id: plansSearch, set: { name: "Plans pages", query: "plan", view: { type: "collection", id: plans as Id } } },
          {
            kind: "rule",
            type: "create",
            id: store.newId(),
            set: { name: "Hourly plans", code: "export default () => ({})", trigger: { type: "schedule", everyMinutes: 60, view: { type: "saved", id: plansSearch } }, enabled: true },
            add: { permissions: ["network"] },
          },
          { kind: "rule", type: "create", id: store.newId(), set: { name: "Daily plans", code: "export default () => ({})", trigger: { type: "schedule", everyMinutes: 1440, view: { type: "collection", id: plans as Id } } } },
        ],
        { actor: { type: "user" } },
      );
    }, collections["Plans"] as string);
    const original = await library(withStore);
    expect(original.searches).toEqual([
      { name: "Plans pages", query: "plan", view: { type: "collection", path: "Work / Plans" } },
      { name: "Work tags", query: "tag:work -tag:done", view: { type: "all" } },
    ]);
    const directory = await mkdtemp(path.join(os.tmpdir(), "bkmrk-export-"));
    try {
      const manager = await openTransfer(openManager);
      const pageText = manager.getByRole("switch", { name: "Page text in JSON" });
      await expect(pageText).toBeEnabled();
      await expect(pageText).toHaveAccessibleDescription(/^About \d+ bytes\.$/);
      await pageText.check();
      let download = manager.waitForEvent("download");
      await manager.getByRole("button", { name: "JSON", exact: true }).click();
      const json = await download;
      expect(json.suggestedFilename()).toBe(`bkmrk-${today()}.json`);
      const jsonText = await saved(json, directory);
      await expect(exportStatus(manager)).toHaveText(new RegExp(`^Saved bkmrk-${today()}\\.json \\(\\d+ (bytes|KB)\\)\\.$`));
      expect(JSON.parse(jsonText)).toMatchObject({ format: "bkmrk", version: 2, pageText: true });

      download = manager.waitForEvent("download");
      await manager.getByRole("button", { name: "HTML", exact: true }).click();
      const html = await download;
      expect(html.suggestedFilename()).toBe(`bkmrk-${today()}.html`);
      const htmlText = await saved(html, directory);
      expect(htmlText).toContain('TAGS="q3,work">Project plan</A>');

      const empty = async () => {
        await withStore(async (store) => {
          const live = (record: { deleted: boolean }) => !record.deleted;
          const changes = [
            ...(await store.db.bookmarks.toArray()).filter(live).map((record) => ({ kind: "bookmark" as const, type: "delete" as const, id: record.id })),
            ...(await store.db.rules.toArray()).filter(live).map((record) => ({ kind: "rule" as const, type: "delete" as const, id: record.id })),
            ...(await store.db.filters.toArray()).filter(live).map((record) => ({ kind: "filter" as const, type: "delete" as const, id: record.id })),
            ...(await store.db.collections.toArray()).filter(live).map((record) => ({ kind: "collection" as const, type: "delete" as const, id: record.id })),
          ];
          await store.apply(changes, { actor: { type: "user" } });
        }, null);
        expect((await library(withStore)).bookmarks).toEqual([]);
      };

      await empty();
      await choose(manager, json.suggestedFilename(), jsonText, "application/json");
      expect(await counts(manager)).toMatchObject({ counts: { New: "3" }, notes: expect.arrayContaining(["Creates 3 collections, 3 tags, 2 saved searches, and 3 rules. Bookmarks you already have keep their titles and notes."]) as unknown as string[] });
      await expect(manager.getByText("Imported rules start turned off, without network access. They won't run on their own until you turn them on.")).toBeVisible();
      await manager.getByRole("button", { name: "Import 3 bookmarks" }).click();
      await expectImported(manager, "Imported 3 new bookmarks", "Created 3 collections, 3 tags, 2 saved searches, and 3 rules.");
      await expect(bar(manager).locator(".toast-text")).toHaveText("Imported 3 bookmarks from a bkmrk export");
      expect(await library(withStore)).toEqual({ ...original, rules: original.rules.map((rule) => ({ ...rule, enabled: false, permissions: [] })) });
      await expect(manager.getByRole("treeitem", { name: /Plans pages/ })).toBeVisible();

      await empty();
      await manager.getByRole("button", { name: "Import another" }).click();
      await choose(manager, html.suggestedFilename(), htmlText, "text/html");
      await manager.getByRole("button", { name: "Import 3 bookmarks" }).click();
      await expectImported(manager, "Imported 3 new bookmarks", "Created 3 collections and 3 tags.");
      const fromHtml = await library(withStore);
      // A bookmark file holds times in seconds and no page text, saved searches, or rules.
      expect(fromHtml).toEqual({
        collections: original.collections,
        bookmarks: original.bookmarks.map((bookmark) => ({ ...bookmark, savedAt: Math.floor(bookmark.savedAt / 1000) * 1000, text: "" })),
        rules: [],
        searches: [],
      });
      expect((await groups(extensionPage)).filter((group) => group.action.type === "import")).toHaveLength(2);

      const often = { ...JSON.parse(jsonText), rules: [{ name: "Often", code: "export default () => {}", trigger: { type: "schedule", everyMinutes: 1, view: { type: "all" } }, enabled: true, permissions: [] }] };
      await manager.getByRole("button", { name: "Import another" }).click();
      await choose(manager, "often.json", JSON.stringify(often), "application/json");
      await expect(manager.getByText("1 rule runs on a schedule bkmrk doesn't have. It will run on the next longer one, or weekly.")).toBeVisible();
      await manager.getByRole("button", { name: /^Import/ }).click();
      await expect(importStatus(manager).getByRole("paragraph").first()).toHaveText(/^Imported/);
      expect((await library(withStore)).rules.find((rule) => rule.name === "Often")?.trigger).toEqual({ type: "schedule", everyMinutes: 60, view: { type: "all" } });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

test.describe("exporting without the search index", () => {
  const exportOnPort = (page: Page) =>
    page.evaluate(
      () =>
        new Promise<string>((resolve, reject) => {
          const port = chrome.runtime.connect({ name: "export" });
          const parts: string[] = [];
          port.onMessage.addListener((message) => {
            const reply = message as { type: string; data?: string; done?: boolean; error?: string };
            if (reply.type !== "chunk") return reject(new Error(reply.error ?? reply.type));
            parts.push(reply.data ?? "");
            if (reply.done === true) {
              port.disconnect();
              resolve(parts.join(""));
            } else port.postMessage({ type: "next" });
          });
          port.postMessage({ type: "start", format: "json", text: true });
          port.postMessage({ type: "next" });
        }),
    );

  test("an export reads the store: it never starts the engine, and one during a build holds every bookmark", async ({ withStore, extensionPage }) => {
    await seedLibrary(withStore, { bookmarks: Array.from({ length: 3000 }, (_, i) => ({ address: `https://export.example.com/${i}`, title: `Export ${i}`, text: `words of page ${i}`, age: i / 1000 })) });
    const exported = (json: string) => (JSON.parse(json) as { bookmarks: { text?: string }[] }).bookmarks;

    let bookmarks = exported(await exportOnPort(extensionPage));
    expect(bookmarks).toHaveLength(3000);
    expect(bookmarks.every((bookmark) => bookmark.text?.startsWith("words of page "))).toBe(true);
    expect(await send(extensionPage, { type: "searchStats" })).toMatchObject({ status: "closed" });

    // A library of more than 2,000 bookmarks builds between requests, which reply with `building` meanwhile.
    expect(await send(extensionPage, { type: "search", query: "" })).toMatchObject({ building: true });
    bookmarks = exported(await exportOnPort(extensionPage));
    expect(bookmarks).toHaveLength(3000);
    await expect.poll(() => send(extensionPage, { type: "counts" }), { timeout: 60_000 }).toMatchObject({ all: 3000, building: false });
  });
});

test.describe("5,000 bookmarks", () => {
  test("import and export finish in seconds and keep the page responsive", async ({ openManager, withStore }) => {
    test.setTimeout(120_000);
    const lines = ["<!DOCTYPE NETSCAPE-Bookmark-file-1>", "<DL><p>"];
    for (let folder = 0; folder < 50; folder++) {
      lines.push(`<DT><H3>Folder ${folder}</H3>`, "<DL><p>");
      for (let i = 0; i < 100; i++) {
        const n = folder * 100 + i;
        lines.push(`<DT><A HREF="https://scale.example.com/${n}" ADD_DATE="${1600000000 + n}" TAGS="t${n % 40},scale">Page ${n} &amp; more</A>`, `<DD>Notes for ${n}`);
      }
      lines.push("</DL><p>");
    }
    lines.push("</DL><p>");

    const manager = await openTransfer(openManager);
    const before = await slowdown(manager);
    await manager.evaluate(() => {
      const state = { longest: 0 };
      Object.assign(window, { longTasks: state });
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) state.longest = Math.max(state.longest, entry.duration);
      }).observe({ type: "longtask" });
    });
    const longest = () => manager.evaluate(() => (window as unknown as { longTasks: { longest: number } }).longTasks.longest);

    let start = Date.now();
    await choose(manager, "scale.html", lines.join("\n"), "text/html");
    await expect(manager.getByLabel("What the import does")).toBeVisible({ timeout: 30_000 });
    const previewMs = Date.now() - start;
    start = Date.now();
    await manager.getByRole("button", { name: "Import 5,000 bookmarks" }).click();
    await expectImported(manager, "Imported 5,000 new bookmarks", "Created 50 collections and 41 tags.", 60_000);
    const importMs = Date.now() - start;
    const importLongestTask = await longest();
    expect((await library(withStore)).bookmarks).toHaveLength(5000);

    start = Date.now();
    const download = manager.waitForEvent("download");
    await manager.getByRole("button", { name: "JSON", exact: true }).click();
    await download;
    const exportJsonMs = Date.now() - start;
    start = Date.now();
    const htmlDownload = manager.waitForEvent("download");
    await manager.getByRole("button", { name: "HTML", exact: true }).click();
    await htmlDownload;
    const exportHtmlMs = Date.now() - start;
    const exportLongestTask = await longest();

    test.info().annotations.push({ type: "timing", description: JSON.stringify({ previewMs, importMs, importLongestTask, exportJsonMs, exportHtmlMs, exportLongestTask }) });
    console.log(`5,000 bookmarks: ${JSON.stringify({ previewMs, importMs, importLongestTask, exportJsonMs, exportHtmlMs, exportLongestTask })}`);
    const scale = scaleBy(before, await slowdown(manager));
    expect(previewMs).toBeLessThan(15_000 * scale);
    expect(importMs).toBeLessThan(30_000 * scale);
    expect(exportJsonMs).toBeLessThan(15_000 * scale);
    expect(exportHtmlMs).toBeLessThan(15_000 * scale);
    expect(exportLongestTask).toBeLessThan(500 * scale);
  });
});

async function longestTurn(worker: Worker, stop: Promise<unknown>): Promise<number> {
  let done = false;
  void stop.finally(() => (done = true));
  let longest = 0;
  while (!done) {
    const started = Date.now();
    await worker.evaluate(() => 0);
    longest = Math.max(longest, Date.now() - started);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return longest;
}

const HOSTILE = [
  {
    name: "deep.html",
    mimeType: "text/html",
    content: () => `<DL><p>${"<DT><H3>a</H3><DL><p>".repeat(40_000)}<DT><A HREF="https://deep.example.com/">Deep</A>`,
    bookmarks: 1,
    flattened: "39,968 folders are nested too deep and will be merged into the one above.",
  },
  {
    name: "chain.json",
    mimeType: "application/json",
    content: () => {
      const collections = Array.from({ length: 4000 }, (_, i) => ({ id: `c${i}`, name: `n${i}`, parent: i === 0 ? null : `c${i - 1}` }));
      const bookmarks = [{ address: "https://chain.example.com/", title: "Chain", notes: "", tags: [], collections: ["c3999"], archived: false, savedAt: "2026-01-01T00:00:00.000Z" }];
      return JSON.stringify({ format: "bkmrk", version: 1, exportedAt: "2026-11-27T00:00:00.000Z", pageText: false, collections, bookmarks, rules: [] });
    },
    bookmarks: 1,
    flattened: "3,968 folders are nested too deep and will be merged into the one above.",
  },
  {
    name: "links.html",
    mimeType: "text/html",
    content: () => {
      let html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<DL><p>\n${"<DT><H3>f</H3>\n<DL><p>\n".repeat(1000)}`;
      for (let n = 0; n < 20_000; n++) html += `<DT><A HREF="https://links.example.com/${n}" ADD_DATE="${1600000000 + n}">Page ${n}</A>\n`;
      return html;
    },
    bookmarks: 20_000,
    flattened: "968 folders are nested too deep and will be merged into the one above.",
  },
  {
    name: "raindrop.csv",
    mimeType: "text/csv",
    content: () =>
      `id,title,note,excerpt,url,folder,tags,created,cover,highlights,favorite\n1,Deep,,,https://raindrop.example.com/,${Array.from({ length: 4000 }, (_, i) => `f${i}`).join("/")},,2026-01-01T00:00:00Z,,,\n`,
    bookmarks: 1,
    flattened: "992 folders are nested too deep and will be merged into the one above.",
  },
];

test.describe("untrusted files", () => {
  for (const file of HOSTILE) {
    test(`${file.name}, nested thousands deep: the import creates 32 levels, says how many folders merged, and the background keeps answering`, { tag: "@heavy" }, async ({ openManager, withStore, serviceWorker }) => {
      test.setTimeout(240_000);
      const manager = await openTransfer(openManager);
      const before = await slowdown(serviceWorker);
      let started = Date.now();
      await choose(manager, file.name, file.content(), file.mimeType);
      const previewed = counts(manager);
      const whilePlanning = await longestTurn(serviceWorker, previewed);
      expect(await previewed).toMatchObject({ counts: { New: number(file.bookmarks) }, notes: expect.arrayContaining([expect.stringMatching(/^Creates 32 collections/)]) as unknown as string[] });
      const previewMs = Date.now() - started;
      await expect(manager.getByText(file.flattened)).toBeVisible();
      started = Date.now();
      await manager.getByRole("button", { name: `Import ${number(file.bookmarks)} ${file.bookmarks === 1 ? "bookmark" : "bookmarks"}` }).click();
      const imported = expectImported(manager, `Imported ${number(file.bookmarks)} new ${file.bookmarks === 1 ? "bookmark" : "bookmarks"}`, /^Created 32 collections( and [\d,]+ tags?)?\.$/, 120_000);
      const whileWriting = await longestTurn(serviceWorker, imported);
      await imported;
      const importMs = Date.now() - started;
      const stored = await library(withStore);
      expect(stored.collections).toHaveLength(32);
      expect(Math.max(...stored.collections.map((collection) => collection.split(" / ").length))).toBe(32);
      const timing = { previewMs, importMs, whilePlanning, whileWriting };
      test.info().annotations.push({ type: "timing", description: JSON.stringify(timing) });
      console.log(`${file.name}: ${JSON.stringify(timing)}`);
      expect(Math.max(whilePlanning, whileWriting)).toBeLessThan(1000 * scaleBy(before, await slowdown(serviceWorker)));
    });
  }

  test("a file of more than 250,000 bookmarks is refused with a plain message, and one of 200,000 previews", { tag: "@heavy" }, async ({ openManager, extensionPage }) => {
    test.setTimeout(180_000);
    const manager = await openTransfer(openManager);
    const rows = (count: number) => `title,url,time_added,tags,status\n${Array.from({ length: count }, (_, i) => `Page ${i},https://many.example.com/${i},1600000000,,unread`).join("\n")}\n`;
    await choose(manager, "too-many.csv", rows(250_001), "text/csv");
    await expect(manager.getByRole("region", { name: "Import", exact: true }).getByRole("alert")).toHaveText("too-many.csv: The file has more than 250,000 bookmarks, the most bkmrk can import at once.");
    const started = Date.now();
    await choose(manager, "many.csv", rows(200_000), "text/csv");
    await expect(manager.locator(".preview")).toHaveAttribute("aria-busy", "false", { timeout: 60_000 });
    expect(await counts(manager)).toMatchObject({ counts: { New: "200,000" } });
    const previewMs = Date.now() - started;
    await expect(manager.getByRole("button", { name: "Import 200,000 bookmarks" })).toBeEnabled();
    test.info().annotations.push({ type: "timing", description: JSON.stringify({ previewMs }) });
    console.log(`200,000 bookmarks: ${JSON.stringify({ previewMs })}`);
    expect((await databaseRows(extensionPage)).log).toEqual([]);
  });

  test("Cancel while the file reads ends the worker and imports nothing", async ({ openManager, extensionPage }) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "bkmrk-read-"));
    try {
      const file = path.join(directory, "slow.html");
      await writeFile(file, `<DL><p>${"<DL><p>".repeat(25_000_000)}`);
      const manager = await openTransfer(openManager);
      const started = manager.waitForEvent("worker");
      const chooser = manager.waitForEvent("filechooser");
      await manager.getByRole("button", { name: "Choose a file" }).click();
      await (await chooser).setFiles(file);
      const worker = await started;
      const ended = new Promise<void>((resolve) => worker.once("close", () => resolve()));
      await expect(importStatus(manager)).toHaveText("Reading slow.html…");
      await manager.getByRole("button", { name: "Cancel" }).click();
      await expect(importStatus(manager)).toHaveText("Import canceled. Nothing was imported.");
      await ended;
      expect(manager.workers()).toEqual([]);
      expect((await databaseRows(extensionPage)).log).toEqual([]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("a backup restored into a library that still has its bookmarks brings their details, and keeps the details a bookmark has", async ({ extensionPage, openManager, withStore }) => {
    const { bookmarks } = await seedLibrary(withStore, {
      bookmarks: [
        { address: "https://food.example/dal", title: "Dal", tags: [] },
        { address: "https://food.example/soup", title: "Soup", tags: [] },
      ],
    });
    const kept = { type: "recipe", name: "Soup as read from the page" };
    await withStore(async (store, [id, details]) => void (await store.writeDetails(id as Id, "https://food.example/soup", details as never, Date.now())), [bookmarks[1] as string, kept] as const);
    const entry = (address: string, name: string) => ({ address, title: name, notes: "", tags: [], collections: [], archived: false, starred: false, savedAt: "2026-11-01T00:00:00.000Z", details: { type: "recipe", name, ingredients: ["1 cup lentils"] } });
    const file = JSON.stringify({
      format: "bkmrk",
      version: 2,
      exportedAt: "2026-11-27T00:00:00.000Z",
      pageText: false,
      collections: [],
      bookmarks: [entry("https://food.example/dal", "Dal from the backup"), entry("https://food.example/soup", "Soup from the backup")],
      rules: [],
      searches: [],
    });
    const manager = await openTransfer(openManager);
    await choose(manager, "backup.json", file, "application/json");
    expect(await counts(manager)).toEqual({
      counts: { New: "0", "Updated with tags, collections, or a star": "0", "Already saved": "1", "Skipped, not web pages": "0" },
      notes: ["Bookmarks you already have keep their titles and notes.", "1 bookmark you already have gets only page details."],
    });
    await manager.getByRole("button", { name: "Import 1 bookmark" }).click();
    await expectImported(manager, "Imported 0 new bookmarks", "1 bookmark you already had got page details.");
    const rows = ((await databaseRows(extensionPage))["details"] ?? []) as { id: string; details: { name: string } }[];
    expect(Object.fromEntries(rows.map((row) => [row.id, row.details.name]))).toEqual({ [bookmarks[0] as string]: "Dal from the backup", [bookmarks[1] as string]: "Soup as read from the page" });
    const list = await openManager();
    await expect(list.getByRole("row", { name: /Dal/ }).locator(".detail")).toHaveText("Recipe");
  });

  test("a bkmrk export with only a rule and an empty collection imports them", async ({ openManager, withStore }) => {
    const file = JSON.stringify({
      format: "bkmrk",
      version: 1,
      exportedAt: "2026-11-27T00:00:00.000Z",
      pageText: false,
      collections: [{ id: "c1", name: "Empty", parent: null }],
      bookmarks: [],
      rules: [{ name: "Tag news", code: "export default () => ({ addTags: ['news'] })", trigger: { type: "manual" }, enabled: true, permissions: [] }],
    });
    const manager = await openTransfer(openManager);
    await choose(manager, "rule.json", file, "application/json");
    expect(await counts(manager)).toMatchObject({ counts: { New: "0" }, notes: expect.arrayContaining(["Creates 1 collection and 1 rule. Bookmarks you already have keep their titles and notes."]) as unknown as string[] });
    await manager.getByRole("button", { name: "Import 1 rule and 1 collection" }).click();
    await expectImported(manager, "Imported 1 rule and 1 collection");
    expect(await library(withStore)).toMatchObject({ collections: ["Empty"], bookmarks: [], rules: [{ name: "Tag news", enabled: false }] });
  });
});

test.describe("a library merged 5,000 collections deep", () => {
  test("the sidebar shows it 32 levels deep, the move dialog lists it, and both exports finish", { tag: "@heavy" }, async ({ openManager, withStore }) => {
    test.setTimeout(180_000);
    const { entries, ids } = await deepChain(5000);
    await withStore(async (store, arg) => {
      await store.merge(arg.entries);
      await store.apply([{ kind: "bookmark", type: "create", id: store.newId(), set: { address: "https://deepest.example.com/", title: "Deepest" }, add: { collections: [arg.deepest] } }], { actor: { type: "user" } });
    }, { entries, deepest: ids.at(-1) as Id });
    const manager = await openManager();
    const level = (name: string) => manager.getByRole("treeitem").filter({ has: manager.locator(".label", { hasText: new RegExp(`^${name}$`) }) });
    await expect(level("Level 32")).toHaveAttribute("aria-level", "32", { timeout: 30_000 });
    await expect(level("Level 5000")).toHaveAttribute("aria-level", "32");
    await level("Level 5000").click();
    await expect.poll(() => titles(manager)).toEqual(["Deepest"]);

    await level("Level 4000").click({ button: "right" });
    await manager.getByRole("menuitem", { name: "Move to…" }).click();
    const move = manager.getByRole("dialog", { name: "Move Level 4000" });
    await expect(move.getByRole("option")).toHaveCount(5000);
    await move.getByRole("button", { name: "Cancel" }).click();

    await showTransfer(manager);
    const directory = await mkdtemp(path.join(os.tmpdir(), "bkmrk-export-"));
    try {
      let download = manager.waitForEvent("download");
      await manager.getByRole("button", { name: "JSON", exact: true }).click();
      const json = JSON.parse(await saved(await download, directory)) as { collections: unknown[] };
      expect(json.collections).toHaveLength(5000);
      download = manager.waitForEvent("download");
      await manager.getByRole("button", { name: "HTML", exact: true }).click();
      expect((await saved(await download, directory)).match(/<H3 /g)).toHaveLength(5000);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

test.describe("the bookmarks permission", () => {
  test.use({ bookmarksGranted: true });

  test("a grant left from an earlier session is given up when the background starts", async ({ extensionPage }) => {
    await expect.poll(() => extensionPage.evaluate(() => chrome.permissions.contains({ permissions: ["bookmarks"] }))).toBe(false);
  });

  test("an import of the browser's bookmarks gives the permission up when its port closes, and a file's import doesn't ask to", async ({ serviceWorker, extensionPage }) => {
    await serviceWorker.evaluate(() => {
      const permissions = (globalThis as unknown as { chrome: { permissions: { remove(value: { permissions: string[] }): Promise<boolean> } } }).chrome.permissions;
      const remove = permissions.remove.bind(permissions);
      const calls: string[][] = [];
      Object.assign(globalThis, { bookmarkReleases: calls });
      permissions.remove = (value) => {
        calls.push(value.permissions);
        return remove(value);
      };
    });
    const releases = () => serviceWorker.evaluate(() => (globalThis as unknown as { bookmarkReleases: string[][] }).bookmarkReleases);
    const importOn = (format: string, source: string) =>
      extensionPage.evaluate(
        ({ format, source }) =>
          new Promise<void>((resolve) => {
            const port = chrome.runtime.connect({ name: "import" });
            port.postMessage({ type: "begin", meta: { format, source, flattened: 0, unreadable: 0 } });
            port.postMessage({ type: "items", seq: 1, items: [{ address: "https://one.example.com/", title: "", notes: "", tags: [], folders: [-1], archived: false }] });
            setTimeout(() => {
              port.disconnect();
              resolve();
            }, 100);
          }),
        { format, source },
      );
    await importOn("html", "file");
    await importOn("browser", "browser");
    await expect.poll(releases).toEqual([["bookmarks"]]);
  });
});

test.describe("the bookmarks permission and access to all sites", () => {
  test.use({ bookmarksGranted: true, siteAccess: { rule: "export default () => ({})" } });

  test("both start granted from one profile; each release gives up only its own grant", async ({ serviceWorker, extensionPage }) => {
    const holds = () =>
      extensionPage.evaluate(async () => {
        const permissions = (globalThis as unknown as { chrome: { permissions: { contains(value: { permissions?: string[]; origins?: string[] }): Promise<boolean> } } }).chrome.permissions;
        return { bookmarks: await permissions.contains({ permissions: ["bookmarks"] }), sites: await permissions.contains({ origins: ["http://*/*", "https://*/*"] }) };
      });
    await expect.poll(holds).toEqual({ bookmarks: false, sites: true });

    await serviceWorker.evaluate(() => {
      const permissions = (globalThis as unknown as { chrome: { permissions: { remove(value: object): Promise<boolean> } } }).chrome.permissions;
      const remove = permissions.remove.bind(permissions);
      const calls: object[] = [];
      Object.assign(globalThis, { removals: calls });
      permissions.remove = (value) => {
        calls.push(value);
        return remove(value);
      };
    });
    const removals = () => serviceWorker.evaluate(() => (globalThis as unknown as { removals: object[] }).removals);
    await extensionPage.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const port = chrome.runtime.connect({ name: "import" });
          port.postMessage({ type: "begin", meta: { format: "browser", source: "browser", flattened: 0, unreadable: 0 } });
          setTimeout(() => {
            port.disconnect();
            resolve();
          }, 100);
        }),
    );
    await expect.poll(removals).toEqual([{ permissions: ["bookmarks"] }]);
    expect(await holds()).toEqual({ bookmarks: false, sites: true });

    const { rules } = await send<{ rules: { id: string; name: string }[] }>(extensionPage, { type: "rules" });
    const rule = rules.find((item) => item.name === "Network rule")?.id as string;
    expect(await ruleEdit(extensionPage, { type: "network", id: rule, granted: false })).toMatchObject({ status: "saved" });
    await expect.poll(removals).toEqual([{ permissions: ["bookmarks"] }, { origins: ["http://*/*", "https://*/*"] }]);
    await expect.poll(holds).toEqual({ bookmarks: false, sites: false });
  });
});

test.describe("imports and rules", () => {
  test("an import starts no rule: 1,000 bookmarks from a file and the browser's bookmarks with a save rule on run none, and a save then does", async ({ openManager, extensionPage, withStore }) => {
    const rule = await makeRule(extensionPage, "Tag saves", "export default () => ({ addTags: ['by-rule'] })", { type: "save" });
    const manager = await openTransfer(openManager);
    let links = "";
    for (let i = 0; i < 1000; i++) links += `<DT><A HREF="https://many.example.com/${i}" ADD_DATE="${1600000000 + i}">Page ${i}</A>\n`;
    await choose(manager, "many.html", `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<DL><p>\n${links}</DL><p>\n`, "text/html");
    await manager.getByRole("button", { name: "Import 1,000 bookmarks" }).click();
    await expectImported(manager, "Imported 1,000 new bookmarks");

    // Chromium can't grant the permission the page asks for, so this sends what the page would.
    const reply = await extensionPage.evaluate(
      () =>
        new Promise<{ type: string }>((resolve) => {
          const port = chrome.runtime.connect({ name: "import" });
          port.onMessage.addListener((message) => {
            if ((message as { type: string }).type === "held") return;
            port.disconnect();
            resolve(message as { type: string });
          });
          port.postMessage({ type: "begin", meta: { format: "browser", source: "browser", flattened: 0, unreadable: 0 } });
          port.postMessage({ type: "items", seq: 1, items: [{ address: "https://toolbar.example.com/", title: "Toolbar page", notes: "", tags: [], folders: [-1], archived: false }] });
          port.postMessage({ type: "commit", seq: 2, parent: null });
        }),
    );
    expect(reply).toMatchObject({ type: "imported" });
    await expect.poll(async () => (await library(withStore)).bookmarks.length).toBe(1001);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const ruleGroups = () => withStore(async (store) => (await store.db.groups.toArray()).filter((group) => group.actor.type === "rule").length, null);
    expect(await ruleGroups()).toBe(0);
    expect(await withStore(async (store, key) => ((await store.db.meta.get(key))?.value as { last?: unknown } | undefined)?.last ?? null, `ruleRun:${rule}`)).toBeNull();
    expect((await library(withStore)).bookmarks.filter((bookmark) => bookmark.tags.includes("by-rule"))).toEqual([]);

    await send(extensionPage, { type: "save", address: "https://saved.example.com/", title: "Saved page" });
    await expect.poll(async () => (await library(withStore)).bookmarks.find((bookmark) => bookmark.address === "https://saved.example.com/")?.tags).toEqual(["by-rule"]);
    expect(await ruleGroups()).toBe(1);
  });

  test("imported bookmarks show under typed filters and in saved searches, and the counts follow", async ({ openManager, extensionPage, withStore }) => {
    await seedLibrary(withStore, { bookmarks: [{ address: "https://jam.example.com/before", title: "Before", tags: ["jam"], age: 5 }] });
    await send(extensionPage, { type: "saveSearch", name: "Jam pages", query: "tag:jam", view: { type: "all" } });
    const manager = await openManager();
    const jam = sidebarItem(manager, "Jam pages");
    await expect(jam.locator(".count")).toHaveText("1");
    await listMenu(manager, "Summary");
    const summaryCount = (tag: string) => manager.getByRole("region", { name: "Summary" }).getByRole("listitem").filter({ has: manager.getByRole("button", { name: tag, exact: true }) }).locator(".count");
    await expect(summaryCount("jam")).toHaveText("1");

    await showTransfer(manager);
    const page = (n: number, tags: string) => `<DT><A HREF="https://jam.example.com/${n}" ADD_DATE="${1700000000 + n}" TAGS="${tags}">Jam ${n}</A>`;
    await choose(manager, "jam.html", `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<DL><p>\n${page(1, "jam")}\n${page(2, "jam,toast")}\n${page(3, "toast")}\n</DL><p>\n`, "text/html");
    await manager.getByRole("button", { name: "Import 3 bookmarks" }).click();
    await expectImported(manager, "Imported 3 new bookmarks", "Created 1 tag.");
    await expect(jam.locator(".count")).toHaveText("3");

    await jam.click();
    await expect(manager).toHaveURL(/\?view=saved&f=/);
    await expect.poll(() => titles(manager)).toEqual(["Before", "Jam 2", "Jam 1"]);
    await sidebarItem(manager, "All").click();
    await searchFor(manager, "tag:toast");
    await expect.poll(() => titles(manager)).toEqual(["Jam 3", "Jam 2"]);
    await searchFor(manager, "");
    await expect(summaryCount("jam")).toHaveText("3");
    await expect(summaryCount("toast")).toHaveText("2");
  });
});

test.describe("importing the browser's bookmarks", () => {
  // Chromium has no switch that answers its permission prompt, so this test
  // stops at the prompt; firefox:smoke runs the rest with Firefox's prompts off.
  test("asks for the bookmarks permission during the click and waits for the answer", async ({ openManager, extensionPage }) => {
    const manager = await openTransfer(openManager);
    await manager.getByRole("button", { name: "Import from this browser" }).click();
    // A request outside a user's action fails at once with an error the page would show.
    await manager.waitForTimeout(1000);
    await expect(importStatus(manager)).toHaveText("Reading this browser's bookmarks…");
    expect(await extensionPage.evaluate(() => chrome.permissions.contains({ permissions: ["bookmarks"] }))).toBe(false);
  });
});

const number = (count: number) => count.toLocaleString("en-US");

async function send<T>(page: Page, message: unknown): Promise<T> {
  const reply = (await page.evaluate((message) => chrome.runtime.sendMessage(message), message)) as { ok: boolean; result?: T; error?: string };
  if (!reply.ok) throw new Error(`${(message as { type: string }).type} failed: ${reply.error}`);
  return reply.result as T;
}

async function ruleEdit(page: Page, edit: Record<string, unknown>): Promise<{ status: string }> {
  const reply = (await page.evaluate(
    (edit) =>
      new Promise<unknown>((resolve) => {
        const port = chrome.runtime.connect({ name: "rule-edit" });
        port.onMessage.addListener((reply: unknown) => {
          port.disconnect();
          resolve(reply);
        });
        port.postMessage({ ...edit, seq: 1 });
      }),
    edit,
  )) as { ok: boolean; result?: { status: string }; error?: string };
  if (!reply.ok) throw new Error(`the ${String(edit.type)} edit failed: ${reply.error}`);
  return reply.result as { status: string };
}

async function makeRule(page: Page, name: string, code: string, trigger: Record<string, unknown>): Promise<string> {
  const { id } = await send<{ id: string }>(page, { type: "ruleCreate", name, code, permissions: [] });
  expect(await ruleEdit(page, { type: "trigger", id, trigger, enabled: true })).toMatchObject({ status: "saved" });
  return id;
}

const found = async (page: Page, query: string) => (await send<{ ids: string[] }>(page, { type: "search", query })).ids;

const sidebarItem = (manager: Page, label: string) => manager.getByRole("treeitem").filter({ has: manager.locator(".label", { hasText: new RegExp(`^${label}$`) }) });

function titles(manager: Page): Promise<string[]> {
  return manager.getByRole("row").evaluateAll((rows) =>
    rows
      .map((row) => ({ index: Number(row.getAttribute("aria-rowindex")), title: row.querySelector(".title")?.textContent ?? "" }))
      .sort((a, b) => a.index - b.index)
      .map((row) => row.title),
  );
}

async function searchFor(manager: Page, text: string): Promise<void> {
  await manager.getByRole("combobox", { name: "Search bookmarks" }).fill(text);
  await expect(manager.locator(".list")).toHaveAttribute("aria-busy", "false");
}

async function engineState(page: Page): Promise<{ catchUp: number | undefined; documents: number }> {
  const stats = await send<{ documents: number; timings: { catchUp?: number } }>(page, { type: "searchStats" });
  return { catchUp: stats.timings.catchUp, documents: stats.documents };
}

function bookmarkFile(folders: number, each: number, marked: number): string {
  const lines = ["<!DOCTYPE NETSCAPE-Bookmark-file-1>", "<DL><p>"];
  for (let folder = 0; folder < folders; folder++) {
    lines.push(`<DT><H3>Folder ${folder}</H3>`, "<DL><p>");
    for (let i = 0; i < each; i++) {
      const n = folder * each + i;
      lines.push(`<DT><A HREF="https://indexed.example.com/${n}" ADD_DATE="${1600000000 + n}" TAGS="t${n % 20}">Page ${n}${n === marked ? " zeppelin" : ""}</A>`);
    }
    lines.push("</DL><p>");
  }
  lines.push("</DL><p>");
  return lines.join("\n");
}

async function emptyLibrary(withStore: WithStore): Promise<void> {
  await withStore(async (store) => {
    const live = (record: { deleted: boolean }) => !record.deleted;
    const changes = [
      ...(await store.db.bookmarks.toArray()).filter(live).map((record) => ({ kind: "bookmark" as const, type: "delete" as const, id: record.id })),
      ...(await store.db.rules.toArray()).filter(live).map((record) => ({ kind: "rule" as const, type: "delete" as const, id: record.id })),
      ...(await store.db.collections.toArray()).filter(live).map((record) => ({ kind: "collection" as const, type: "delete" as const, id: record.id })),
    ];
    await store.apply(changes, { actor: { type: "user" } });
  }, null);
}

test.describe("imports in the search index", () => {
  test("a file of 3,000 bookmarks: search finds them by a title word, the counts, a collection view, and the list follow, and Undo and Redo take them out and back", async ({ openManager, withStore, extensionPage }) => {
    test.setTimeout(120_000);
    await seedLibrary(withStore, {
      bookmarks: [
        { address: "https://kept.example.com/1", title: "Kept one", age: 2 },
        { address: "https://kept.example.com/2", title: "Kept two", age: 1 },
      ],
    });
    const manager = await openTransfer(openManager);
    const all = sidebarItem(manager, "All").locator(".count");
    await expect(all).toHaveText("2");
    await choose(manager, "indexed.html", bookmarkFile(3, 1000, 1500), "text/html");
    expect(await counts(manager)).toMatchObject({ counts: { New: "3,000" }, notes: expect.arrayContaining(["Creates 3 collections and 20 tags. Bookmarks you already have keep their titles and notes."]) as unknown as string[] });
    await manager.getByRole("button", { name: "Import 3,000 bookmarks" }).click();
    await expectImported(manager, "Imported 3,000 new bookmarks", "Created 3 collections and 20 tags.", 60_000);
    // The pointer on the toast holds it, so its Undo and Redo stay however long the checks between them take.
    await bar(manager).hover();
    await expect(all).toHaveText("3,002");
    await expect(sidebarItem(manager, "Folder 1").locator(".count")).toHaveText("1,000");
    const imported = await engineState(extensionPage);
    expect(imported.documents).toBe(3002);
    test.info().annotations.push({ type: "timing", description: `catch-up after the import: ${imported.catchUp} ms` });
    console.log(`catch-up after importing 3,000 bookmarks: ${imported.catchUp} ms`);

    await bar(manager).getByRole("button", { name: "Undo" }).click();
    await expect(bar(manager).locator(".toast-text")).toHaveText("Undid: Imported 3,000 bookmarks from a bookmark file", { timeout: 30_000 });
    await expect(all).toHaveText("2");
    await expect(sidebarItem(manager, "Folder 1")).toHaveCount(0);
    expect(await found(extensionPage, "zeppelin")).toEqual([]);
    expect(await found(extensionPage, "page")).toEqual([]);
    expect(await send(extensionPage, { type: "counts" })).toMatchObject({ all: 2, unfiled: 2, collections: [] });
    const undone = await engineState(extensionPage);
    expect(undone.documents).toBe(2);
    console.log(`catch-up after undoing the import: ${undone.catchUp} ms`);

    await bar(manager).getByRole("button", { name: "Redo" }).click();
    await expect(bar(manager)).toContainText("Redid", { timeout: 30_000 });
    await expect(all).toHaveText("3,002");
    expect(await found(extensionPage, "zeppelin")).toHaveLength(1);
    expect(await send(extensionPage, { type: "counts" })).toMatchObject({ all: 3002, unfiled: 2 });

    await sidebarItem(manager, "All").click();
    await searchFor(manager, "zeppelin");
    await expect(manager.getByRole("status")).toHaveText("1 of 3,002");
    await expect.poll(() => titles(manager)).toEqual(["Page 1500 zeppelin"]);
    await searchFor(manager, "");
    await expect(manager.getByRole("status")).toHaveText("3,002 bookmarks");

    await sidebarItem(manager, "Folder 1").click();
    await expect(manager.getByRole("status")).toHaveText("1,000 bookmarks");
    const grid = manager.getByRole("grid");
    await expect(grid).toHaveAttribute("aria-rowcount", "1000");
    await expect.poll(() => titles(manager)).toContain("Page 1999");
    await grid.evaluate((element) => (element.scrollTop = element.scrollHeight / 2));
    await expect.poll(() => titles(manager)).toContain("Page 1500 zeppelin");
    await grid.evaluate((element) => (element.scrollTop = element.scrollHeight));
    await expect(manager.getByRole("row").filter({ has: manager.locator(".title", { hasText: /^Page 1000$/ }) })).toHaveAttribute("aria-rowindex", "1000");
  });

  test("a bkmrk export with page text and a rule: its bookmarks are found by their page text and counted, its rule arrives off, and Undo takes them out", async ({ openManager, withStore, extensionPage }) => {
    await seedLibrary(withStore, {
      collections: [{ name: "Work" }, { name: "Plans", parent: "Work" }],
      bookmarks: [
        { address: "https://example.com/plan", title: "Project plan", tags: ["work"], collections: ["Plans"], age: 3, text: "The quarterly marmalade forecast." },
        { address: "https://example.com/old", title: "Old page", collections: ["Work"], archived: true, age: 2 },
        { address: "https://example.com/loose", title: "Loose page", age: 1 },
      ],
    });
    await withStore(async (store) => {
      await store.apply([{ kind: "rule", type: "create", id: store.newId(), set: { name: "Tag news", code: "export default () => ({ addTags: ['news'] })" } }], { actor: { type: "user" } });
    }, null);
    const manager = await openTransfer(openManager);
    await expect(manager.getByRole("switch", { name: "Page text in JSON" })).toBeEnabled();
    await manager.getByRole("switch", { name: "Page text in JSON" }).check();
    const download = manager.waitForEvent("download");
    await manager.getByRole("button", { name: "JSON", exact: true }).click();
    const directory = await mkdtemp(path.join(os.tmpdir(), "bkmrk-export-"));
    let json: string;
    try {
      json = await saved(await download, directory);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }

    await emptyLibrary(withStore);
    expect(await found(extensionPage, "marmalade")).toEqual([]);
    await choose(manager, "export.json", json, "application/json");
    expect(await counts(manager)).toMatchObject({ counts: { New: "3" }, notes: expect.arrayContaining(["Creates 2 collections, 1 tag, and 1 rule. Bookmarks you already have keep their titles and notes."]) as unknown as string[] });
    await manager.getByRole("button", { name: "Import 3 bookmarks" }).click();
    await expectImported(manager, "Imported 3 new bookmarks", "Created 2 collections, 1 tag, and 1 rule.");
    await expect(sidebarItem(manager, "All").locator(".count")).toHaveText("2");
    await expect(sidebarItem(manager, "Archive").locator(".count")).toHaveText("1");

    expect(await found(extensionPage, "marmalade")).toHaveLength(1);
    expect(await send(extensionPage, { type: "counts" })).toMatchObject({ all: 2, archived: 1, unfiled: 1, tags: [["work", 1, 1]] });
    await sidebarItem(manager, "All").click();
    await searchFor(manager, "marmalade");
    await expect(manager.getByRole("status")).toHaveText("1 of 2");
    await expect.poll(() => titles(manager)).toEqual(["Project plan"]);
    await searchFor(manager, "");
    await sidebarItem(manager, "Work").click();
    await expect.poll(() => titles(manager)).toEqual(["Project plan"]);
    expect((await library(withStore)).rules).toEqual([{ name: "Tag news", code: "export default () => ({ addTags: ['news'] })", enabled: false, permissions: [], trigger: { type: "manual" } }]);
    await sidebarItem(manager, "Rules").click();
    await expect(manager.getByRole("link", { name: "Tag news" })).toBeVisible();

    await bar(manager).getByRole("button", { name: "Undo" }).click();
    await expect(bar(manager).locator(".toast-text")).toHaveText("Undid: Imported 3 bookmarks from a bkmrk export");
    expect(await found(extensionPage, "marmalade")).toEqual([]);
    expect(await send(extensionPage, { type: "counts" })).toMatchObject({ all: 0, archived: 0, tags: [] });
    expect(await library(withStore)).toEqual({ collections: [], bookmarks: [], rules: [], searches: [] });
  });

  test("an import between a rule's test and its Apply marks the test stale, and the background refuses the apply the test allowed", async ({ openManager, withStore, extensionPage }) => {
    await seedLibrary(withStore, {
      collections: [{ name: "Pins" }],
      bookmarks: [
        { address: "https://one.example.com/", title: "One", age: 2 },
        { address: "https://two.example.com/", title: "Two", age: 1 },
      ],
    });
    const editor = await openManager();
    await sidebarItem(editor, "Rules").click();
    await editor.getByRole("button", { name: /^New( N)?$/ }).click();
    await editor.getByRole("dialog", { name: "New rule" }).getByRole("button", { name: /^Blank rule/ }).click();
    await expect(editor).toHaveURL(/view=rules&rule=/);
    const rule = new URL(editor.url()).searchParams.get("rule") as string;
    await editor.getByRole("textbox", { name: "Rule code" }).click();
    await editor.keyboard.press("ControlOrMeta+a");
    await editor.keyboard.insertText("export default () => ({ addTags: ['ruled'] });");
    await editor.keyboard.press("ControlOrMeta+s");
    await expect(editor.locator(".bar .status")).toHaveText("Saved · not tested");
    const results = editor.getByRole("region", { name: "Test results" });

    const tested = async (bookmarks: number) => {
      await editor.getByRole("button", { name: "Test", exact: true }).click();
      await expect(editor.getByRole("button", { name: `Apply to ${bookmarks}`, exact: true })).toBeVisible();
      const { rule: stored } = await send<{ rule: { digest: string } }>(extensionPage, { type: "rule", id: rule });
      const { token, ids } = await send<{ token: string; ids: string[] }>(extensionPage, { type: "ruleScope", view: { type: "all" } });
      return { type: "ruleApply", rule, ids, tested: { digest: stored.digest, token } };
    };
    const ruled = async () => (await library(withStore)).bookmarks.filter((bookmark) => bookmark.tags.includes("ruled")).length;

    let request = await tested(2);
    const importer = await openTransfer(openManager);
    await choose(importer, "pinboard.json", await readFile(path.join(fixtures, "pinboard.json")), "application/json");
    await importer.getByRole("button", { name: "Import 3 bookmarks" }).click();
    await expectImported(importer, "Imported 3 new bookmarks", "Created 4 tags.");
    await expect(results).toContainText("Bookmarks changed since this test");
    await expect(editor.getByRole("button", { name: /apply to/i })).toHaveCount(0);
    await expect(editor.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();
    expect(await send(extensionPage, request)).toEqual({ status: "changed" });
    expect(await ruled()).toBe(0);

    request = await tested(5);
    await importer.getByRole("button", { name: "Import another" }).click();
    await choose(importer, "pinboard.html", await readFile(path.join(fixtures, "pinboard.html")), "text/html");
    await expect(importer.getByLabel("What the import does")).toBeVisible();
    await importer.getByLabel("Into").selectOption({ label: "Pins" });
    expect((await counts(importer)).counts).toMatchObject({ New: "0", "Updated with tags, collections, or a star": "3" });
    await importer.getByRole("button", { name: "Import 3 bookmarks" }).click();
    await expectImported(importer, "Imported 0 new bookmarks", "3 bookmarks you already had got tags, collections, or a star.");
    await expect(results).toContainText("Bookmarks changed since this test");
    expect(await send(extensionPage, request)).toEqual({ status: "changed" });
    expect(await ruled()).toBe(0);

    expect(await send(extensionPage, await tested(5))).toMatchObject({ status: "applied", totals: { changed: 5 } });
    expect(await ruled()).toBe(5);
  });
});

test.describe("staged page text", () => {
  test("goes when its port closes, and a background that stopped during an import leaves none once the next one starts", async ({ extensionPage, withStore, stopServiceWorker }) => {
    const stagedRows = () => withStore((store) => store.db.staged.count(), null);
    const stage = (count: number) =>
      extensionPage.evaluate(
        (count) =>
          new Promise<void>((resolve, reject) => {
            const port = chrome.runtime.connect({ name: "import" });
            (globalThis as unknown as { importPort: typeof port }).importPort = port;
            port.onMessage.addListener((message) => {
              const reply = message as { type: string; error?: string };
              if (reply.type === "held") resolve();
              else reject(new Error(reply.error ?? reply.type));
            });
            port.postMessage({ type: "begin", meta: { format: "bkmrk-json", source: "bkmrk", flattened: 0, unreadable: 0 } });
            const items = Array.from({ length: count }, (_, i) => ({ address: `https://staged.example/${i}`, title: `Staged ${i}`, notes: "", tags: [], folders: [], archived: false, text: `word${i} `.repeat(10_000) }));
            port.postMessage({ type: "items", seq: 1, items });
          }),
        count,
      );

    await stage(50);
    expect(await stagedRows()).toBe(50);
    await extensionPage.evaluate(() => (globalThis as unknown as { importPort: { disconnect(): void } }).importPort.disconnect());
    await expect.poll(stagedRows).toBe(0);

    // The stopped background never sees its port close, so its rows stay until the next background starts.
    await stage(50);
    await stopServiceWorker();
    expect(await stagedRows()).toBe(50);
    await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "settings" }));
    await expect.poll(stagedRows).toBe(0);
  });
});
