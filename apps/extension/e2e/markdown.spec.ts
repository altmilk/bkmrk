import { readFile } from "node:fs/promises";
import type { BrowserContext, Download, Locator, Page } from "@playwright/test";
import { type ChromeApi, databaseRows, expect, holdWrites, listMenu, releaseWrites, test, selectionBar, selectedCount } from "./fixtures.ts";
import { seedLibrary, type SeedBookmark } from "./library.ts";

declare const chrome: ChromeApi;

const toast = (page: Page) => page.locator(".toast-text");
const search = (page: Page) => page.getByRole("combobox", { name: "Search bookmarks" });
const pane = (page: Page) => page.getByRole("region", { name: "Bookmark" });
const selection = (page: Page) => selectionBar(page);
const preview = (page: Page) => page.getByRole("region", { name: "Markdown" });
const copyMenu = (page: Page) => page.getByRole("menu", { name: /^Markdown/ });
const markdownMenu = async (page: Page, entry: string) => {
  await listMenu(page, "Copy list");
  await copyMenu(page).getByRole("menuitem", { name: entry, exact: true }).click();
};
const selectionMenu = async (page: Page) => {
  await selection(page).getByRole("button", { name: "Copy", exact: true }).click();
  return copyMenu(page);
};

function tokens(characters: number): string {
  const count = Math.ceil(characters / 4);
  return `about ${count.toLocaleString("en-US")} ${count === 1 ? "token" : "tokens"}`;
}

async function characters(page: Page): Promise<number> {
  return Number(/· ([\d,]+) characters/.exec((await preview(page).getByRole("status").textContent()) ?? "")?.[1]?.replace(/,/g, ""));
}

function row(manager: Page, title: string): Locator {
  return manager.getByRole("row").filter({ has: manager.locator(".title", { hasText: new RegExp(`^${title}$`) }) });
}

function item(manager: Page, label: string): Locator {
  return manager.getByRole("treeitem").filter({ has: manager.locator(".label", { hasText: new RegExp(`^${label}$`) }) });
}

const DAY = 24 * 60 * 60 * 1000;

function day(age = 0): string {
  const date = new Date(Date.now() - age * DAY);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

async function clipboardReader(context: BrowserContext, url: string): Promise<(() => Promise<string>) & { clear(): Promise<void> }> {
  const web = await context.newPage();
  await web.goto(url);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(web.url()).origin });
  return Object.assign(() => web.evaluate(() => navigator.clipboard.readText()), { clear: () => web.evaluate(() => navigator.clipboard.writeText("")) });
}

function headings(markdown: string): string[] {
  let fence: string | undefined;
  const found: string[] = [];
  for (const line of markdown.split("\n")) {
    const marker = /^(`{3,})/.exec(line)?.[1];
    if (fence !== undefined) {
      if (marker !== undefined && marker.length >= fence.length && line.trim() === marker) fence = undefined;
    } else if (marker !== undefined) fence = marker;
    else if (line.startsWith("## ")) found.push(line.slice(3));
  }
  return found;
}

async function downloaded(download: Download): Promise<string> {
  const file = test.info().outputPath(download.suggestedFilename());
  await download.saveAs(file);
  return readFile(file, "utf8");
}

const ARTICLE: SeedBookmark = {
  address: "https://example.com/rust-1-80",
  title: "Rust 1.80 [release] notes",
  notes: "Read the LazyCell part.\n# not a heading",
  text: "Rust 1.80 stabilizes LazyCell.\n```\nfn main() {}\n```\nThe end.",
  tags: ["rust", "release"],
  collections: ["Reading"],
  age: 2,
};

test.describe("Copy", () => {
  test("copies one bookmark from the inspector, the reader, and C, which Shift C, D, and A follow, and the palette's Copy list copies the list without a selection", async ({ context, openManager, withStore, pageServer }) => {
    await seedLibrary(withStore, {
      collections: [{ name: "Reading" }],
      bookmarks: [ARTICLE, { address: "https://example.org/soup", title: "Soup", age: 1 }, { address: "https://example.net/bread", title: "", notes: "Rye", age: 3 }],
    });
    const clipboard = await clipboardReader(context, pageServer.url("second.html"));
    const manager = await openManager();
    await manager.bringToFront();
    const expected = [
      `# 1 bookmark from bkmrk · ${day()}`,
      "",
      "## Rust 1.80 \\[release\\] notes",
      "",
      "<https://example.com/rust-1-80>",
      "",
      "example.com · tags: release, rust",
      "",
      "> Read the LazyCell part.\n> \\# not a heading",
      "",
      "````text\nRust 1.80 stabilizes LazyCell.\n```\nfn main() {}\n```\nThe end.\n````",
      "",
    ].join("\n");

    await row(manager, ARTICLE.title.replace(/[[\]]/g, "\\$&")).click();
    const copy = pane(manager).getByRole("button", { name: "Copy", exact: true });
    await expect(copy).toHaveAttribute("aria-keyshortcuts", "C");
    await copy.click();
    await expect(toast(manager)).toHaveText(`Copied “Rust 1.80 [release] notes” · ${tokens(expected.length)}`);
    expect(await clipboard()).toBe(expected);
    const options = manager.locator(".toast").getByRole("button", { name: "Options" });
    await expect(options).toHaveAttribute("aria-keyshortcuts", "Shift+C");
    await options.click();
    await expect(preview(manager).locator(".scope")).toHaveText("Rust 1.80 [release] notes");
    await expect(preview(manager).locator("pre")).toHaveText(expected);
    await preview(manager).getByRole("button", { name: "Close" }).click();
    await expect(preview(manager)).toHaveCount(0);
    await expect(pane(manager)).toBeVisible();

    await pane(manager).getByRole("link", { name: "Read" }).click();
    await expect(manager).toHaveURL(/view=read/);
    await clipboard.clear();
    await manager.getByRole("button", { name: "Copy", exact: true }).click();
    await expect(toast(manager)).toHaveText(`Copied “Rust 1.80 [release] notes” · ${tokens(expected.length)}`);
    await expect.poll(clipboard).toBe(expected);

    await manager.keyboard.press("Escape");
    await expect(manager.getByRole("grid")).toBeFocused();
    await manager.keyboard.press("j");
    await clipboard.clear();
    await manager.keyboard.press("c");
    const bread = `# 1 bookmark from bkmrk · ${day()}\n\n## https\\://example.net/bread\n\n<https://example.net/bread>\n\nexample.net\n\n> Rye\n`;
    await expect(toast(manager)).toHaveText(`Copied “https://example.net/bread” · ${tokens(bread.length)}`);
    await expect.poll(clipboard).toBe(bread);
    await manager.keyboard.press("a");
    await expect(toast(manager)).toHaveText("Copied the address");
    await expect.poll(clipboard).toBe("https://example.net/bread");
    await manager.keyboard.press("Shift+C");
    await expect(preview(manager).locator("pre")).toHaveText(bread);
    await expect(preview(manager).getByRole("button", { name: "Excerpt" })).toBeFocused();
    await expect(manager.locator(".key-footer")).toContainText("↵Copy");
    await manager.keyboard.press("Escape");
    await expect(preview(manager)).toHaveCount(0);
    await expect(manager.getByRole("grid")).toBeFocused();

    await manager.keyboard.press("Escape");
    await expect(pane(manager)).toHaveCount(0);
    await manager.keyboard.press("ControlOrMeta+k");
    const palette = manager.getByRole("dialog", { name: "Commands" });
    await palette.getByRole("combobox", { name: "Command" }).fill("markdown");
    await expect(palette.getByRole("group", { name: "Markdown" }).getByRole("option")).toHaveText([/^Copy\s*C$/, /^Options…\s*Shift C$/, /^Download\s*D$/]);
    await palette.getByRole("combobox", { name: "Command" }).fill("copy list");
    await expect(palette.getByRole("option").first()).toHaveText(/^Copy list$/);
    await manager.keyboard.press("Enter");
    await expect(toast(manager)).toHaveText(/^Copied 3 bookmarks · about [\d,]+ tokens$/);
    const list = await clipboard();
    await expect(toast(manager)).toHaveText(`Copied 3 bookmarks · ${tokens(list.length)}`);
    expect(list.startsWith(`# 3 bookmarks from bkmrk · ${day()}\n`)).toBe(true);
    expect(headings(list)).toEqual(["Soup", "Rust 1.80 \\[release\\] notes", "https\\://example.net/bread"]);
  });

  test("the palette and D download the open bookmark, the pane's Copy copies on Enter and keeps focus, and the selection's Copy menu downloads the bookmarks and gives focus back to its button", async ({
    context,
    openManager,
    withStore,
    pageServer,
  }) => {
    await seedLibrary(withStore, {
      collections: [{ name: "Reading" }],
      bookmarks: [ARTICLE, { address: "https://example.org/soup", title: "Soup", age: 1 }],
    });
    const clipboard = await clipboardReader(context, pageServer.url("second.html"));
    const manager = await openManager();
    await manager.bringToFront();

    await row(manager, "Soup").click();
    await manager.keyboard.press("ControlOrMeta+k");
    const palette = manager.getByRole("dialog", { name: "Commands" });
    await palette.getByRole("combobox", { name: "Command" }).fill("download");
    await expect(palette.getByRole("option").first()).toHaveText(/^Download\s*D$/);
    let download = manager.waitForEvent("download");
    await manager.keyboard.press("Enter");
    let file = await download;
    expect(file.suggestedFilename()).toBe(`bkmrk-${day()}.md`);
    let saved = await downloaded(file);
    expect(saved.startsWith(`# 1 bookmark from bkmrk · ${day()}\n`)).toBe(true);
    expect(headings(saved)).toEqual(["Soup"]);
    await expect(toast(manager)).toHaveText(`Downloaded bkmrk-${day()}.md`);
    await expect(preview(manager)).toHaveCount(0);
    await manager.getByRole("grid").focus();
    download = manager.waitForEvent("download");
    await manager.keyboard.press("d");
    expect(await downloaded(await download)).toBe(saved);

    const button = pane(manager).getByRole("button", { name: "Copy", exact: true });
    await button.focus();
    await manager.keyboard.press("Enter");
    await expect(toast(manager)).toHaveText(/^Copied “Soup” · about \d+ tokens$/);
    await expect(button).toBeFocused();
    expect(headings(await clipboard())).toEqual(["Soup"]);

    const article = row(manager, ARTICLE.title.replace(/[[\]]/g, "\\$&"));
    await article.hover();
    await article.getByRole("button", { name: "Copy", exact: true }).click();
    await expect(toast(manager)).toHaveText(/^Copied “Rust 1\.80 \[release\] notes” · /);
    await article.getByRole("button", { name: "Copy", exact: true }).click({ modifiers: ["Shift"] });
    await expect(preview(manager).locator(".scope")).toHaveText("Rust 1.80 [release] notes");
    await manager.keyboard.press("Escape");
    await expect(preview(manager)).toHaveCount(0);

    await row(manager, ARTICLE.title.replace(/[[\]]/g, "\\$&")).getByRole("checkbox").check();
    await expect(selectedCount(manager)).toHaveText("2 selected");
    const menu = await selectionMenu(manager);
    await expect(menu.getByRole("menuitem")).toHaveText([/^\s*Copy\s*C\s*$/, /^\s*Options…\s*Shift C\s*$/, /^\s*Download\s*D\s*$/]);
    download = manager.waitForEvent("download");
    await menu.getByRole("menuitem", { name: "Download", exact: true }).click();
    file = await download;
    expect(file.suggestedFilename()).toMatch(/\.md$/);
    saved = await downloaded(file);
    expect(saved.startsWith(`# 2 bookmarks from bkmrk · ${day()}\n`)).toBe(true);
    expect(headings(saved).sort()).toEqual(["Rust 1.80 \\[release\\] notes", "Soup"]);
    await expect(selection(manager).getByRole("button", { name: "Copy", exact: true })).toBeFocused();
  });

  test("the selection summary's preview starts with the header Copy writes and says how many entries it leaves out", async ({ context, openManager, withStore, pageServer }) => {
    const titles = ["Apple", "Banana", "Cherry", "Damson", "Elder"];
    const { collections } = await seedLibrary(withStore, {
      collections: [{ name: "Orchard" }],
      bookmarks: titles.map((title, i) => ({ address: `https://example.com/${title.toLowerCase()}`, title, collections: ["Orchard"], age: i + 1 })),
    });
    const clipboard = await clipboardReader(context, pageServer.url("second.html"));
    const manager = await openManager();
    await manager.goto(`${manager.url()}?c=${collections["Orchard"]}`);
    await manager.bringToFront();
    for (const title of titles) await row(manager, title).getByRole("checkbox").check();
    await expect(selectedCount(manager)).toHaveText("5 selected");
    const summary = manager.getByRole("region", { name: "Selection" }).getByRole("region", { name: "Copy preview" });
    await expect(summary.locator(".document")).toContainText("## Apple");
    await expect(summary.locator(".more")).toHaveText("and 2 more");
    await (await selectionMenu(manager)).getByRole("menuitem", { name: "Copy", exact: true }).click();
    await expect(toast(manager)).toHaveText(/^Copied 5 bookmarks · /);
    const copied = await clipboard();
    const shown = (await summary.locator(".document").textContent()) ?? "";
    expect(shown.split("\n")[0]).toBe(copied.split("\n")[0]);
    expect(copied.split("\n")[0]).toBe(`# 5 bookmarks from bkmrk · ${day()}`);
    expect(copied.startsWith(shown)).toBe(true);
    expect(headings(shown)).toEqual(["Apple", "Banana", "Cherry"]);
  });

  test("copies the ticks in the list's order, then hidden ticks newest saved first, and a collection in the list's sort", async ({ context, openManager, withStore, pageServer }) => {
    const bookmarks: SeedBookmark[] = ["Apple", "Banana", "Cherry", "Damson", "Elder"].map((title, i) => ({
      address: `https://example.com/${title.toLowerCase()}`,
      title,
      notes: title === "Banana" || title === "Elder" ? "fruit salad" : "",
      collections: ["Orchard"],
      age: i + 1,
    }));
    await seedLibrary(withStore, { collections: [{ name: "Orchard" }], bookmarks });
    const clipboard = await clipboardReader(context, pageServer.url("second.html"));
    const manager = await openManager();
    await manager.bringToFront();
    for (const title of ["Elder", "Apple", "Banana", "Damson"]) await row(manager, title).getByRole("checkbox").check();
    await search(manager).fill("salad");
    await expect(manager.getByRole("row")).toHaveCount(2);
    await expect(selectedCount(manager)).toHaveText("4 selected, 2 not shown");
    await (await selectionMenu(manager)).getByRole("menuitem", { name: "Copy", exact: true }).click();
    await expect(toast(manager)).toHaveText(/^Copied 4 bookmarks · about \d+ tokens$/);
    expect(headings(await clipboard())).toEqual(["Banana", "Elder", "Apple", "Damson"]);
    await selection(manager).getByRole("button", { name: "Clear" }).click();
    await search(manager).fill("");

    await manager.getByRole("button", { name: /^Sort: / }).click();
    await manager.getByRole("menu", { name: "Sort" }).getByRole("menuitemradio", { name: "Title A–Z" }).click();
    await item(manager, "Orchard").click({ button: "right" });
    await expect(manager.getByRole("menu", { name: "Orchard actions" }).getByRole("menuitem")).toHaveText([/^\s*Open all/, "Copy list", "New collection inside…", /^\s*Rename…/, "Move to…", /^\s*Delete…/]);
    await manager.getByRole("menuitem", { name: "Copy list" }).click();
    await expect(copyMenu(manager).locator(".label")).toHaveText(/^Markdown · 5 bookmarks · about \d+ tokens$/);
    const counted = await copyMenu(manager).locator(".label").textContent();
    await expect(copyMenu(manager).getByRole("menuitem", { name: "Copy", exact: true })).not.toHaveAttribute("aria-keyshortcuts");
    await copyMenu(manager).getByRole("menuitem", { name: "Copy", exact: true }).click();
    await expect(toast(manager)).toHaveText(/^Copied 5 bookmarks · /);
    const orchard = await clipboard();
    expect(counted).toBe(`Markdown · 5 bookmarks · ${tokens(orchard.length)}`);
    await expect(item(manager, "Orchard")).toBeFocused();
    expect(orchard.startsWith(`# 5 bookmarks from bkmrk · Collection: Orchard · ${day()}\n`)).toBe(true);
    expect(headings(orchard)).toEqual(["Apple", "Banana", "Cherry", "Damson", "Elder"]);

    await item(manager, "Orchard").click();
    await manager.getByRole("button", { name: "Sort: Title A–Z" }).click();
    await manager.getByRole("menu", { name: "Sort" }).getByRole("menuitemradio", { name: "Oldest" }).click();
    // The copy follows the list shown, so it waits for the list to show the new sort.
    await expect
      .poll(() => manager.getByRole("row").evaluateAll((rows) => rows.toSorted((a, b) => Number(a.getAttribute("aria-rowindex")) - Number(b.getAttribute("aria-rowindex"))).map((row) => row.querySelector(".title")?.textContent)))
      .toEqual(["Elder", "Damson", "Cherry", "Banana", "Apple"]);
    await listMenu(manager, "Copy list");
    const menu = copyMenu(manager);
    await expect(menu.getByRole("menuitem", { name: "Copy", exact: true })).not.toHaveAttribute("aria-keyshortcuts");
    await menu.getByRole("menuitem", { name: "Copy", exact: true }).click();
    await expect(toast(manager)).toHaveText(/^Copied 5 bookmarks · /);
    // The toast reads as it did after the last copy, so the clipboard tells this copy apart.
    await expect.poll(async () => headings(await clipboard())).toEqual(["Elder", "Damson", "Cherry", "Banana", "Apple"]);
    await row(manager, "Cherry").getByRole("checkbox").check();
    await listMenu(manager, "Copy list");
    await expect(menu.getByRole("menuitem", { name: "Copy", exact: true })).toHaveAttribute("aria-keyshortcuts", "C");
    await expect(menu.getByRole("menuitem", { name: "Copy", exact: true })).toContainText("C");
    await expect(menu.getByRole("menuitem", { name: "Options…", exact: true })).toHaveAttribute("aria-keyshortcuts", "Shift+C");
    await expect(menu.getByRole("menuitem", { name: "Download", exact: true })).toHaveAttribute("aria-keyshortcuts", "D");
    await menu.getByRole("menuitem", { name: "Copy", exact: true }).click();
    await expect(toast(manager)).toHaveText(/^Copied “Cherry” · /);
    expect(headings(await clipboard())).toEqual(["Cherry"]);
  });

  test("the preview's options change the live document and size and stay chosen; more than 50 bookmarks or 200,000 characters open it first; Download saves the file", async ({
    context,
    openManager,
    withStore,
    pageServer,
  }) => {
    const bookmarks: SeedBookmark[] = Array.from({ length: 60 }, (_, i) => ({
      address: `https://example.com/post/${i}`,
      title: `Post ${String(i).padStart(2, "0")}`,
      notes: `Note ${i}`,
      text: `Sentence ${i}. `.repeat(200),
      tags: ["blog"],
      age: 60 - i,
    }));
    bookmarks.push(...["Long one", "Long two", "Long three"].map((title, i) => ({ address: `https://example.org/long/${i}`, title, text: "word ".repeat(16_000), tags: ["long"], age: 100 + i })));
    await seedLibrary(withStore, { bookmarks });
    const clipboard = await clipboardReader(context, pageServer.url("second.html"));
    await context.grantPermissions(["clipboard-write"], { origin: new URL(pageServer.url("second.html")).origin });
    const manager = await openManager();
    await manager.bringToFront();

    await markdownMenu(manager, "Copy");
    const opened = preview(manager);
    await expect(opened.locator(".scope")).toHaveText("All · 63");
    await expect(opened.getByRole("status")).toHaveText(/^63 bookmarks · [\d,]+ characters · about [\d,]+ tokens$/);
    await expect(opened.locator("pre")).toHaveText(/^# 63 bookmarks from bkmrk · \d{4}-\d{2}-\d{2}\n\n## Post 59\n/);
    await expect(opened.locator(".more")).toHaveText(/^and [\d,]+ more characters$/);
    const excerpts = await characters(manager);
    await opened.getByRole("button", { name: "Full" }).click();
    await expect(opened.getByRole("button", { name: "Full" })).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => characters(manager)).toBeGreaterThan(excerpts);
    await opened.getByRole("button", { name: "None" }).click();
    await expect.poll(() => characters(manager)).toBeLessThan(excerpts);
    await expect(opened.locator("pre")).not.toContainText("```");
    const noText = await characters(manager);
    await opened.getByRole("checkbox", { name: "Notes" }).uncheck();
    await expect.poll(() => characters(manager)).toBeLessThan(noText);
    await expect(opened.locator("pre")).not.toContainText("> Note");
    await opened.getByRole("button", { name: "Links" }).click();
    await expect(opened.getByRole("checkbox", { name: "Notes" })).toBeDisabled();
    await expect(opened.getByRole("button", { name: "None" })).toBeDisabled();
    await expect(opened.getByRole("group", { name: "Layout" }).getByRole("button")).toHaveText(["Sections", "Links"]);
    await expect(opened.locator("pre")).toHaveText(/\n\n- \[Post 59\]\(https:\/\/example\.com\/post\/59\)\n- \[Post 58\]/);
    const shown = await opened.locator("pre").textContent();
    await opened.getByRole("button", { name: "Copy", exact: true }).click();
    await expect(opened).toHaveCount(0);
    const links = await clipboard();
    await expect(toast(manager)).toHaveText(`Copied 63 bookmarks · ${tokens(links.length)}`);
    expect(links).toBe(shown);
    expect(links.split("\n")[2]).toBe("- [Post 59](https://example.com/post/59)");
    expect(links.split("\n").filter((line) => line.startsWith("- ["))).toHaveLength(63);

    const again = await openManager();
    await markdownMenu(again, "Download");
    await expect(preview(again).getByRole("status")).toHaveText(/^63 bookmarks · /);
    await expect(preview(again).getByRole("button", { name: "Links" })).toHaveAttribute("aria-pressed", "true");
    await expect(preview(again).getByRole("button", { name: "None" })).toHaveAttribute("aria-pressed", "true");
    await expect(preview(again).getByRole("checkbox", { name: "Notes" })).not.toBeChecked();
    await expect(preview(again).getByRole("checkbox", { name: "Tags" })).toBeChecked();
    await expect(preview(again).getByText("Remembered for next time")).toBeVisible();
    const download = again.waitForEvent("download");
    await preview(again).getByRole("button", { name: "Download" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe(`bkmrk-${day()}.md`);
    expect(await downloaded(file)).toBe(links);
    await expect(toast(again)).toHaveText(`Downloaded bkmrk-${day()}.md`);
    await again.close();

    await manager.bringToFront();
    await markdownMenu(manager, "Options…");
    await preview(manager).getByRole("button", { name: "Sections" }).click();
    await preview(manager).getByRole("button", { name: "Full" }).click();
    await preview(manager).getByRole("button", { name: "Close" }).click();
    await item(manager, "long").click();
    await expect(manager.getByRole("row")).toHaveCount(3);
    await manager.getByRole("row").first().click();
    await pane(manager).getByRole("button", { name: "Copy", exact: true }).click();
    await expect(toast(manager)).toHaveText(/^Copied “Long (one|two|three)” · about 20,\d{3} tokens$/);
    expect((await clipboard()).length).toBeGreaterThan(80_000);
    await manager.keyboard.press("Escape");
    await markdownMenu(manager, "Copy");
    await expect(preview(manager).getByRole("status")).toHaveText(/^3 bookmarks · 24\d,\d{3} characters · about /);
    await expect(preview(manager).locator(".more")).toHaveText(/^and 19\d,\d{3} more characters$/);
    const start = (await preview(manager).locator("pre").textContent()) ?? "";
    expect(start).toHaveLength(50_000);
    expect((await clipboard()).length).toBeLessThan(100_000);
    const full = await characters(manager);
    await preview(manager).getByRole("button", { name: "Copy", exact: true }).click();
    await expect(toast(manager)).toHaveText(`Copied 3 bookmarks · ${tokens(full)}`);
    const long = await clipboard();
    expect(long).toHaveLength(full);
    expect(long.startsWith(start)).toBe(true);
    expect(headings(long)).toEqual(["Long one", "Long two", "Long three"]);

    await manager.getByRole("row").first().getByRole("checkbox").check();
    await (await selectionMenu(manager)).getByRole("menuitem", { name: "Copy", exact: true }).click({ modifiers: ["Shift"] });
    await expect(preview(manager).locator(".scope")).toHaveText("1 bookmark");
    await manager.keyboard.press("Escape");
    await expect(preview(manager)).toHaveCount(0);
    await manager.getByRole("grid").focus();
    await manager.keyboard.press("Shift+C");
    await expect(preview(manager).locator(".scope")).toHaveText("1 bookmark");
    await manager.getByRole("row").nth(1).getByRole("checkbox").check();
    await expect(preview(manager)).toHaveCount(0);
    await expect(selectedCount(manager)).toHaveText("2 selected");
  });

  test("500 bookmarks with page text count with progress and Close; past 5,000,000 characters the clipboard is refused and the download offered", async ({ context, openManager, withStore, extensionPage, pageServer }) => {
    const text = `${"A sentence of saved page text. ".repeat(390)}`.trim();
    await seedLibrary(withStore, { bookmarks: Array.from({ length: 500 }, (_, i) => ({ address: `https://example.com/page/${i}`, title: `Page ${i}`, text, age: i / 100 })) });
    const clipboard = await clipboardReader(context, pageServer.url("second.html"));
    const manager = await openManager();
    await manager.bringToFront();
    await expect(manager.locator(".status")).toHaveText("500 bookmarks");

    await search(manager).press("ArrowDown");
    await manager.keyboard.press("ControlOrMeta+a");
    await expect(selectedCount(manager)).toHaveText("500 selected");
    await holdWrites(extensionPage, ["log"]);
    await (await selectionMenu(manager)).getByRole("menuitem", { name: "Options…" }).click();
    const progress = preview(manager).getByRole("progressbar", { name: "Counting" });
    await expect(progress).toHaveText("Counting…");
    await expect(progress).toHaveAttribute("aria-valuenow", "0");
    await expect(progress).toHaveAttribute("aria-valuemax", "500");
    await expect(preview(manager).getByRole("button", { name: "Copy", exact: true })).toBeDisabled();
    await expect(preview(manager).getByRole("button", { name: "Download" })).toBeDisabled();
    await preview(manager).getByRole("button", { name: "Close" }).click();
    await expect(preview(manager)).toHaveCount(0);
    await releaseWrites(extensionPage);

    const started = Date.now();
    await markdownMenu(manager, "Options…");
    await preview(manager).getByRole("button", { name: "Full" }).click();
    await expect(preview(manager).getByRole("status")).toHaveText(/^500 bookmarks · [\d,]+ characters/, { timeout: 30_000 });
    const fullMs = Date.now() - started;
    const full = await characters(manager);
    expect(full).toBeGreaterThan(5_000_000);
    await expect(preview(manager).getByRole("alert")).toHaveText("Too large for the clipboard. Download it instead.");
    await expect(preview(manager).getByRole("button", { name: "Copy", exact: true })).toBeDisabled();
    const start = (await preview(manager).locator("pre").textContent()) ?? "";
    expect(start).toHaveLength(50_000);
    await expect(preview(manager).locator(".more")).toHaveText(`and ${(full - 50_000).toLocaleString("en-US")} more characters`);
    const download = manager.waitForEvent("download");
    await preview(manager).getByRole("button", { name: "Download" }).click();
    const saved = await downloaded(await download);
    expect(saved.length).toBe(full);
    expect(saved.startsWith(start)).toBe(true);
    expect(headings(saved)).toHaveLength(500);

    await markdownMenu(manager, "Options…");
    await preview(manager).getByRole("button", { name: "Excerpt" }).click();
    await expect(preview(manager).getByRole("status")).toHaveText(/^500 bookmarks · /, { timeout: 30_000 });
    await expect(preview(manager).locator(".more")).toHaveText("and 480 more");
    const first = (await preview(manager).locator("pre").textContent()) ?? "";
    expect(headings(first)).toHaveLength(20);
    await preview(manager).getByRole("button", { name: "Copy", exact: true }).click();
    await expect(toast(manager)).toHaveText(/^Copied 500 bookmarks · /);
    const excerpts = await clipboard();
    await expect(toast(manager)).toHaveText(`Copied 500 bookmarks · ${tokens(excerpts.length)}`);
    expect(excerpts.startsWith(first)).toBe(true);
    expect(headings(excerpts)).toHaveLength(500);
    test.info().annotations.push({ type: "500 bookmarks", description: `opened, read, and built with full text in ${fullMs} ms: ${full} characters; excerpts: ${excerpts.length} characters` });
    console.log(`500 bookmarks: opened, read, and built with full text in ${fullMs} ms, ${full} characters; excerpts ${excerpts.length} characters`);
  });

  test("a copy that waits for the index to build past its deadline opens the preview instead", async ({ context, openManager, withStore, extensionPage, serviceWorker, pageServer }) => {
    await seedLibrary(withStore, {
      bookmarks: [
        { address: "https://example.com/soup", title: "Lentil soup", text: "Simmer the lentils.", tags: ["recipe"], age: 1 },
        { address: "https://example.com/bread", title: "Rye bread", text: "Proof overnight.", tags: ["recipe"], age: 2 },
        ...Array.from({ length: 2_100 }, (_, i) => ({ address: `https://example.org/${i}`, title: `Filler ${i}`, age: 3 + i / 10_000 })),
      ],
    });
    await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "saveSearch", name: "Recipes", query: "tag:recipe", view: { type: "all" } }));
    const clipboard = await clipboardReader(context, pageServer.url("second.html"));
    await clipboard.clear();
    await expect.poll(() => extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "counts" }))).toMatchObject({ ok: true, result: { building: false } });
    await serviceWorker.evaluate(() => chrome.offscreen.closeDocument());
    await expect
      .poll(() =>
        extensionPage.evaluate(async () => {
          try {
            await (await navigator.storage.getDirectory()).removeEntry("search", { recursive: true });
            return true;
          } catch (error) {
            return error instanceof DOMException && error.name === "NotFoundError";
          }
        }),
      )
      .toBe(true);
    // Opening the database reads every store, so a suggestion opens it in the new engine before the hold below.
    // The build reads `groups` and the copy's request doesn't, so the build starts and can't finish until the release.
    // The manager opens after the hold, so none of its requests starts the build sooner.
    const suggested = serviceWorker.evaluate(() => {
      type Omnibox = { onInputChanged: { dispatch(text: string, suggest: (suggestions: unknown[]) => void): void } };
      return new Promise<unknown[]>((resolve) => (globalThis as unknown as { chrome: { omnibox: Omnibox } }).chrome.omnibox.onInputChanged.dispatch("soup", resolve));
    });
    expect(await suggested).toEqual([]);
    await holdWrites(extensionPage, ["groups"]);
    const manager = await openManager();
    await manager.bringToFront();
    await expect(item(manager, "Recipes")).toBeVisible();

    await item(manager, "Recipes").click({ button: "right" });
    await manager.getByRole("menuitem", { name: "Copy list" }).click();
    await copyMenu(manager).getByRole("menuitem", { name: "Copy", exact: true }).click();
    await expect(preview(manager).getByRole("status")).toHaveText("Counting…");
    await expect(preview(manager).locator(".scope")).toHaveText("Recipes");
    expect(await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "searchStats" }))).toMatchObject({ ok: true, result: { status: "building" } });
    expect(await clipboard()).toBe("");
    await releaseWrites(extensionPage);
    await expect(preview(manager).locator(".scope")).toHaveText("Recipes · 2");
    await expect(preview(manager).getByRole("status")).toHaveText(/^2 bookmarks · /);
    await preview(manager).getByRole("button", { name: "Copy", exact: true }).click();
    await expect(toast(manager)).toHaveText(/^Copied 2 bookmarks · /);
    await expect.poll(async () => headings(await clipboard())).toEqual(["Lentil soup", "Rye bread"]);
  });

  test("a copy whose page text reads past its deadline opens the preview with the read in progress, and a second action replaces the first", async ({ context, openManager, withStore, extensionPage, pageServer }) => {
    await seedLibrary(withStore, {
      collections: [{ name: "Reading" }],
      bookmarks: [ARTICLE, { address: "https://example.org/soup", title: "Soup", age: 1 }, { address: "https://example.net/bread", title: "Bread", age: 3 }],
    });
    const clipboard = await clipboardReader(context, pageServer.url("second.html"));
    await clipboard.clear();
    const manager = await openManager();
    await manager.bringToFront();
    await expect(manager.locator(".status")).toHaveText("3 bookmarks");
    await search(manager).press("ArrowDown");
    await expect(manager.getByRole("grid")).toBeFocused();
    await manager.keyboard.press("j");
    await holdWrites(extensionPage, ["log"]);
    await manager.keyboard.press("c");
    const progress = preview(manager).getByRole("progressbar", { name: "Counting" });
    await expect(progress).toHaveAttribute("aria-valuemax", "1");
    await expect(progress).toHaveAttribute("aria-valuenow", "0");
    expect(await clipboard()).toBe("");
    await releaseWrites(extensionPage);
    await expect(preview(manager).getByRole("status")).toHaveText(/^1 bookmark · /);
    await preview(manager).getByRole("button", { name: "Copy", exact: true }).click();
    await expect(toast(manager)).toHaveText(/^Copied “Rust 1\.80 \[release\] notes” · /);
    await expect.poll(async () => headings(await clipboard())).toEqual(["Rust 1.80 \\[release\\] notes"]);
    await clipboard.clear();

    await manager.getByRole("grid").focus();
    await holdWrites(extensionPage, ["log"]);
    await manager.keyboard.press("c");
    await manager.getByRole("row", { name: /Bread/ }).click();
    await pane(manager).getByRole("button", { name: "Copy", exact: true }).click({ modifiers: ["Shift"] });
    await expect(progress).toHaveAttribute("aria-valuenow", "0");
    await manager.waitForTimeout(2_000);
    await expect(preview(manager)).toHaveCount(1);
    await expect(preview(manager).locator(".scope")).toHaveText("Bread");
    expect(await clipboard()).toBe("");
    await releaseWrites(extensionPage);
    await expect(preview(manager).getByRole("status")).toHaveText(/^1 bookmark · /);
    await expect(preview(manager).getByRole("button", { name: "Excerpt" })).toBeFocused();
    await manager.keyboard.press("Enter");
    await expect(toast(manager)).toHaveText(/^Copied “Bread” · /);
    await expect.poll(async () => headings(await clipboard())).toEqual(["Bread"]);
    await expect(preview(manager)).toHaveCount(0);
    await expect(pane(manager).getByRole("button", { name: "Copy", exact: true })).toBeFocused();
  });

  test("the preview and the toast's Options hold only what the page still shows: other ticks of the same count, another bookmark, view, search, or a page with no list end them", async ({
    context,
    openManager,
    withStore,
    pageServer,
  }) => {
    test.slow();
    const titles = ["One", "Two", "Three", "Four", "Five"];
    await seedLibrary(withStore, { bookmarks: titles.map((title, i) => ({ address: `https://example.com/${title.toLowerCase()}`, title, age: i + 1, ...(i === 0 && { starred: true }) })) });
    const clipboard = await clipboardReader(context, pageServer.url("second.html"));
    const manager = await openManager();
    await manager.bringToFront();
    await expect(manager.getByRole("row")).toHaveCount(5);

    await row(manager, "Three").getByRole("checkbox").click();
    await row(manager, "Five").locator(".title").click({ modifiers: ["Shift"] });
    await expect(selectedCount(manager)).toHaveText("3 selected");
    await manager.getByRole("grid").focus();
    await manager.keyboard.press("Shift+C");
    await expect(preview(manager).getByRole("status")).toHaveText(/^3 bookmarks · /);
    expect(headings((await preview(manager).locator("pre").textContent()) ?? "")).toEqual(["Three", "Four", "Five"]);
    await row(manager, "One").locator(".title").click({ modifiers: ["Shift"] });
    await expect(selectedCount(manager)).toHaveText("3 selected");
    await expect.poll(() => manager.getByRole("row", { selected: true }).locator(".title").allTextContents()).toEqual(["One", "Two", "Three"]);
    await expect(preview(manager)).toHaveCount(0);
    await manager.getByRole("grid").focus();
    await manager.keyboard.press("Shift+C");
    await expect(preview(manager).getByRole("status")).toHaveText(/^3 bookmarks · /);
    await preview(manager).getByRole("button", { name: "Copy", exact: true }).click();
    await expect(toast(manager)).toHaveText(/^Copied 3 bookmarks · /);
    expect(headings(await clipboard())).toEqual(["One", "Two", "Three"]);
    await expect(manager.locator(".toast").getByRole("button", { name: "Options" })).toBeVisible();
    await row(manager, "Five").locator(".title").click({ modifiers: ["Shift"] });
    await expect(manager.locator(".toast").getByRole("button", { name: "Options" })).toHaveCount(0);
    await expect(toast(manager)).toHaveText(/^Copied 3 bookmarks · /);
    await manager.getByRole("grid").focus();
    await manager.keyboard.press("Shift+C");
    await expect(preview(manager).getByRole("status")).toHaveText(/^3 bookmarks · /);
    await selection(manager).getByRole("button", { name: "Clear" }).click();
    await expect(preview(manager)).toHaveCount(0);
    await expect(toast(manager)).toHaveText("Cleared 3 selected");
    await manager.locator(".toast").getByRole("button", { name: "Select again" }).click();
    await expect(selectedCount(manager)).toHaveText("3 selected");
    await expect(preview(manager)).toHaveCount(0);
    await selection(manager).getByRole("button", { name: "Clear" }).click();

    const openList = async () => {
      await markdownMenu(manager, "Options…");
      await expect(preview(manager).locator(".scope")).toHaveText(/ · 5$/);
    };
    await openList();
    await item(manager, "Starred").click();
    await expect(manager.getByRole("row")).toHaveCount(1);
    await expect(preview(manager)).toHaveCount(0);
    await item(manager, "All").click();
    await expect(manager.getByRole("row")).toHaveCount(5);
    await openList();
    await search(manager).fill("three");
    await expect(manager.getByRole("row")).toHaveCount(1);
    await expect(preview(manager)).toHaveCount(0);
    await search(manager).fill("");
    await expect(manager.getByRole("row")).toHaveCount(5);
    await openList();
    await manager.getByRole("button", { name: /^Sort: / }).click();
    await manager.getByRole("menu", { name: "Sort" }).getByRole("menuitemradio", { name: "Oldest" }).click();
    await expect(preview(manager)).toHaveCount(0);
    await openList();
    await item(manager, "Rules").click();
    await expect(manager).toHaveURL(/view=rules/);
    await expect(preview(manager)).toHaveCount(0);
    await manager.goBack();
    await expect(manager.getByRole("row")).toHaveCount(5);
    await expect(preview(manager)).toHaveCount(0);

    await row(manager, "Two").click();
    await pane(manager).getByRole("button", { name: "Copy", exact: true }).click({ modifiers: ["Shift"] });
    await expect(preview(manager).locator(".scope")).toHaveText("Two");
    await row(manager, "Four").click();
    await expect(preview(manager)).toHaveCount(0);
    await expect(pane(manager).getByLabel("Title")).toHaveValue("Four");
  });

  test("with a problem in the search, the palette's Copy list, Open all in the list, and Run rule on the list with nothing ticked say why, and a list that answers with a problem says it in the menu, the preview, and the toast", async ({
    context,
    openManager,
    withStore,
    extensionPage,
    pageServer,
  }) => {
    const { collections } = await seedLibrary(withStore, {
      collections: [{ name: "Soon gone" }, { name: "Also gone" }],
      bookmarks: [
        { address: "https://example.com/a", title: "Alpha", collections: ["Soon gone", "Also gone"], age: 1 },
        { address: "https://example.com/b", title: "Beta", age: 2 },
      ],
    });
    for (const name of ["Soon gone", "Also gone"]) {
      await extensionPage.evaluate((query) => chrome.runtime.sendMessage({ type: "saveSearch", name: `${query} search`, query: `in:"${query}"`, view: { type: "all" } }), name);
    }
    const clipboard = await clipboardReader(context, pageServer.url("second.html"));
    await clipboard.clear();
    const manager = await openManager();
    await manager.bringToFront();

    await search(manager).fill("-type:recpie");
    await expect(manager.getByRole("list", { name: "Problems with the search" })).toBeVisible();
    await manager.keyboard.press("ControlOrMeta+k");
    const palette = manager.getByRole("dialog", { name: "Commands" });
    const field = palette.getByRole("combobox", { name: "Command" });
    await field.fill("open all");
    await expect(palette.getByRole("option").first()).toHaveText(/^Open all in the list\s*Fix the search's problem first\.$/);
    await field.fill("rule on the list");
    await expect(palette.getByRole("option").first()).toHaveText(/^Run rule on the list…\s*Fix the search's problem first\.$/);
    await field.fill("copy list");
    await expect(palette.getByRole("option").first()).toHaveText(/^Copy list\s*Fix the search's problem first\.$/);
    await manager.keyboard.press("Enter");
    await expect(toast(manager)).toHaveText("Fix the search's problem first");
    await expect(manager.locator(".toast")).not.toHaveClass(/failed/);
    await expect(preview(manager)).toHaveCount(0);
    expect(await clipboard()).toBe("");
    await manager.getByRole("row").first().getByRole("checkbox").check();
    await manager.getByRole("grid").focus();
    await manager.keyboard.press("c");
    await expect(toast(manager)).toHaveText(/^Copied “(Alpha|Beta)” · /);
    await selection(manager).getByRole("button", { name: "Clear" }).click();
    await search(manager).fill("");
    await clipboard.clear();

    const sidebarMenu = async (name: string, id: string) => {
      await item(manager, name).click({ button: "right" });
      await expect(manager.getByRole("menuitem", { name: "Copy list" })).not.toHaveAttribute("aria-disabled", "true");
      await extensionPage.evaluate((collection) => chrome.runtime.sendMessage({ type: "deleteCollection", id: collection }), id);
      await manager.getByRole("menuitem", { name: "Copy list" }).click();
    };
    await sidebarMenu("Soon gone search", collections["Soon gone"] as string);
    await expect(copyMenu(manager).locator(".label")).toHaveText("Markdown · Fix the search's problem first.");
    await copyMenu(manager).getByRole("menuitem", { name: "Copy", exact: true }).click();
    await expect(toast(manager)).toHaveText("Fix the search's problem first");
    expect(await clipboard()).toBe("");

    await sidebarMenu("Also gone search", collections["Also gone"] as string);
    await copyMenu(manager).getByRole("menuitem", { name: "Options…" }).click();
    await expect(preview(manager).getByRole("alert")).toHaveText("Fix the search's problem first.");
    await expect(preview(manager).getByRole("button", { name: "Copy", exact: true })).toBeDisabled();
  });

  test("Enter while the preview builds copies once the document for the options shown is ready, and a preview a Download opened downloads on Enter", async ({ context, openManager, withStore, pageServer }) => {
    const text = "A sentence of saved page text. ".repeat(40).trim();
    await seedLibrary(withStore, { bookmarks: Array.from({ length: 1_200 }, (_, i) => ({ address: `https://example.com/page/${i}`, title: `Page ${i}`, text, age: i / 100 })) });
    const clipboard = await clipboardReader(context, pageServer.url("second.html"));
    const manager = await openManager();
    await manager.bringToFront();
    await expect(manager.locator(".status")).toHaveText("1,200 bookmarks");

    await markdownMenu(manager, "Options…");
    await expect(preview(manager).getByRole("status")).toHaveText(/^1,200 bookmarks · /, { timeout: 30_000 });
    await preview(manager).getByRole("button", { name: "Links" }).click();
    await expect(preview(manager).getByRole("status")).toHaveText(/^1,200 bookmarks · /);
    await preview(manager).getByRole("button", { name: "Sections" }).click();
    await manager.keyboard.press("Enter");
    await expect(toast(manager)).toHaveText(/^Copied 1,200 bookmarks · /);
    const sections = await clipboard();
    expect(headings(sections)).toHaveLength(1_200);
    await expect(toast(manager)).toHaveText(`Copied 1,200 bookmarks · ${tokens(sections.length)}`);
    await markdownMenu(manager, "Options…");
    await preview(manager).getByRole("button", { name: "Links" }).click();
    await manager.keyboard.press("Enter");
    await expect(toast(manager)).toHaveText(/^Copied 1,200 bookmarks · /);
    await expect.poll(async () => (await clipboard()).split("\n").filter((line) => line.startsWith("- [")).length).toBe(1_200);
    const links = await clipboard();

    await markdownMenu(manager, "Download");
    await expect(preview(manager).getByRole("button", { name: "Links" })).toBeFocused();
    const download = preview(manager).getByRole("button", { name: "Download" });
    await expect(download).toHaveClass(/primary/);
    await expect(download).toHaveAttribute("aria-keyshortcuts", "Enter D");
    await expect(preview(manager).getByRole("button", { name: "Copy", exact: true })).not.toHaveClass(/primary/);
    await expect(preview(manager).getByRole("status")).toHaveText(/^1,200 bookmarks · /, { timeout: 30_000 });
    await expect(manager.locator(".key-footer")).toContainText("↵Download");
    const saved = manager.waitForEvent("download");
    await manager.keyboard.press("Enter");
    expect(await downloaded(await saved)).toBe(links);
    await expect(toast(manager)).toHaveText(`Downloaded bkmrk-${day()}.md`);
  });

  test("a clipboard failure says so in the toast", async ({ openManager, withStore, expectError }) => {
    await seedLibrary(withStore, { collections: [{ name: "Reading" }], bookmarks: [ARTICLE] });
    const manager = await openManager();
    await manager.evaluate(() => {
      navigator.clipboard.writeText = () => Promise.reject(new Error("the clipboard is unavailable"));
    });
    expectError(/the clipboard is unavailable/);
    await manager.getByRole("row").first().click();
    await pane(manager).getByRole("button", { name: "Copy", exact: true }).click();
    await expect(toast(manager)).toHaveText("Couldn't copy");
  });
});

interface StoredPost {
  type: "post";
  author: { name?: string; handle: string };
  text?: string;
  truncated?: true;
  published?: number;
  permalink: string;
  quoted?: { author?: { name?: string; handle?: string }; text?: string };
  replyTo?: { handle?: string };
  counts?: Record<string, number>;
}

function dateOf(time: number): string {
  const date = new Date(time);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function postSection(title: string, post: StoredPost): string {
  const blocks = [`## ${title.replace(/@/g, "\\@")}`, `<${post.permalink}>`, "x.com", `**${post.author.name ?? ""}** (\`@${post.author.handle}\`) · ${dateOf(post.published as number)}`, `\`\`\`text\n${post.text ?? ""}\n\`\`\``];
  if (post.truncated === true) blocks.push("Text cut off on the page.");
  if (post.quoted !== undefined) {
    const handle = `\`@${post.quoted.author?.handle ?? ""}\``;
    const by = post.quoted.author?.name === undefined ? handle : `**${post.quoted.author.name}** (${handle})`;
    blocks.push(`> Quoting ${by}\n>\n> \`\`\`text\n> ${post.quoted.text ?? ""}\n> \`\`\``);
  }
  if (post.replyTo?.handle !== undefined) blocks.push(`Replying to \`@${post.replyTo.handle}\``);
  return blocks.join("\n\n");
}

async function savePosts(context: BrowserContext, openPopup: (page: Page) => Promise<Page>, address: string): Promise<string> {
  const page = await context.newPage();
  await page.goto(address);
  const popup = await openPopup(page);
  await expect(popup.getByRole("status")).toHaveText("Saved");
  await popup.getByRole("button", { name: "Save posts", exact: true }).click();
  const collection = await popup.getByRole("region", { name: "Save posts" }).getByRole("textbox", { name: "New collection's name" }).inputValue();
  await popup.getByRole("button", { name: "Save 12 posts" }).click();
  await expect(popup.getByRole("status")).toHaveText("Saved 12 posts");
  await expect(popup.getByText(`to ${collection}`, { exact: true })).toBeVisible();
  await popup.close();
  await page.close();
  return collection;
}

async function storedPosts(extensionPage: Page): Promise<Map<string, StoredPost>> {
  const rows = await databaseRows(extensionPage);
  const titles = new Map(((rows["bookmarks"] ?? []) as { id: string; title: string }[]).map((bookmark) => [bookmark.id, bookmark.title]));
  return new Map(((rows["details"] ?? []) as { id: string; details: StoredPost }[]).filter((row) => row.details.type === "post").map((row) => [titles.get(row.id) as string, row.details]));
}

const POSTED = new Date(2026, 10, 3, 9, 30).getTime();

test.describe("Copy with typed details", () => {
  test("copies ticked bulk-saved posts and a type:post saved search with each post's author, handle, day, text, quoted post, and permalink in the list's order", async ({
    context,
    openManager,
    openPopup,
    postServer,
    extensionPage,
    pageServer,
  }) => {
    const collection = await savePosts(context, openPopup, postServer.serve("https://x.com/i/bookmarks", "posts/x/bookmarks.html"));
    const posts = await storedPosts(extensionPage);
    expect(posts.size).toBe(12);
    const clipboard = await clipboardReader(context, pageServer.url("second.html"));
    const manager = await openManager();
    await manager.bringToFront();
    await item(manager, collection).click();
    await expect(manager.locator(".status")).toHaveText("12 bookmarks");
    const titles = await manager.getByRole("row").locator(".title").allTextContents();
    expect(titles).toHaveLength(12);
    const expected = [`# 12 bookmarks from bkmrk · ${day()}`, ...titles.map((title) => postSection(title, posts.get(title) as StoredPost))].join("\n\n") + "\n";
    expect(expected).toContain("> Quoting **NASA** (`@nasa`)\n>\n> ```text\n> Look up tonight\n> ```");
    expect(expected).toContain("Replying to `@someone`");
    expect(expected).toContain("Text cut off on the page.");

    await manager.getByRole("grid").focus();
    await manager.keyboard.press("ControlOrMeta+a");
    await expect(selectedCount(manager)).toHaveText("12 selected");
    await manager.keyboard.press("c");
    await expect(toast(manager)).toHaveText(/^Copied 12 posts · /);
    expect(await clipboard()).toBe(expected);
    await expect(toast(manager)).toHaveText(`Copied 12 posts · ${tokens(expected.length)}`);

    await manager.keyboard.press("Escape");
    await search(manager).fill("type:post");
    await search(manager).press("Enter");
    await expect(manager.locator(".status")).toHaveText("12 of 12");
    await manager.getByRole("button", { name: "Save search" }).click();
    const save = manager.getByRole("dialog", { name: "Save search" });
    await save.getByLabel("Name").fill("Posts");
    await save.getByRole("button", { name: "Save" }).click();
    await expect(item(manager, "Posts")).toHaveAttribute("aria-selected", "true");
    await expect(manager.locator(".status")).toHaveText("12 bookmarks");
    const listed = await manager.getByRole("row").locator(".title").allTextContents();
    await clipboard.clear();
    await markdownMenu(manager, "Copy");
    await expect(toast(manager)).toHaveText(/^Copied 12 posts · /);
    expect(await clipboard()).toBe([`# 12 bookmarks from bkmrk · Saved search: Posts · ${day()}`, ...listed.map((title) => postSection(title, posts.get(title) as StoredPost))].join("\n\n") + "\n");
  });

  test("copies a post, an article with page text, a recipe, a product, and a plain link with their details; the preview turns details off, adds counts, writes one line per post, and its count line counts the clipboard", async ({
    context,
    openManager,
    withStore,
    pageServer,
  }) => {
    const post = {
      type: "post",
      site: "x",
      author: { name: "Ada", handle: "ada" },
      text: "Hello world\nfrom Ada",
      published: POSTED,
      permalink: "https://x.com/ada/status/1",
      counts: { replies: 3, likes: 140 },
    };
    const details = [
      post,
      { type: "article", authors: ["Jo Doe"], publisher: "The Paper", published: POSTED, description: "A story." },
      { type: "recipe", yield: "2 servings", total: { minutes: 20 }, ingredients: ["1 egg", "- salt"], steps: ["Beat.", "Cook."] },
      { type: "product", price: { text: "$9.99", amount: 9.99 }, currency: "USD", availability: "in-stock", brand: "Acme", rating: { value: 4.5, count: 10 }, priceReadAt: POSTED },
    ];
    const { bookmarks } = await seedLibrary(withStore, {
      bookmarks: [
        { address: "https://x.com/ada/status/1", title: "X", age: 0 },
        { address: "https://example.com/story", title: "A story", text: "Article body.", age: 1 },
        { address: "https://example.com/eggs", title: "Eggs", age: 2 },
        { address: "https://example.com/pan", title: "Pan", age: 3 },
        { address: "https://example.com/plain", title: "Plain page", age: 4 },
      ],
    });
    await withStore(
      async (store, { ids, addresses, details }) => {
        for (const [i, one] of details.entries()) await store.writeDetails(ids[i] as never, addresses[i] as string, one as never, Date.now());
      },
      { ids: bookmarks, addresses: ["https://x.com/ada/status/1", "https://example.com/story", "https://example.com/eggs", "https://example.com/pan"], details },
    );
    const clipboard = await clipboardReader(context, pageServer.url("second.html"));
    const manager = await openManager();
    await manager.bringToFront();
    await expect(manager.locator(".status")).toHaveText("5 bookmarks");
    await markdownMenu(manager, "Copy");
    const sections = [
      `## \\@ada: Hello world from Ada\n\n<https://x.com/ada/status/1>\n\nx.com\n\n**Ada** (\`@ada\`) · ${dateOf(POSTED)}\n\n\`\`\`text\nHello world\nfrom Ada\n\`\`\``,
      `## A story\n\n<https://example.com/story>\n\nexample.com\n\nBy Jo Doe · The Paper · published ${dateOf(POSTED)}\n\nA story.\n\nPage text:\n\n\`\`\`text\nArticle body.\n\`\`\``,
      "## Eggs\n\n<https://example.com/eggs>\n\nexample.com\n\nYield: 2 servings · Total: 20 min\n\n### Ingredients\n\n- 1 egg\n- \\- salt\n\n### Steps\n\n1. Beat.\n2. Cook.",
      `## Pan\n\n<https://example.com/pan>\n\nexample.com\n\n9.99 USD · In stock · Acme · rated 4.5 of 5 · 10 ratings · price read ${day()}`,
      "## Plain page\n\n<https://example.com/plain>\n\nexample.com",
    ];
    const expected = `${[`# 5 bookmarks from bkmrk · ${day()}`, ...sections].join("\n\n")}\n`;
    await expect(toast(manager)).toHaveText(`Copied 5 bookmarks · ${tokens(expected.length)}`);
    expect(await clipboard()).toBe(expected);

    await markdownMenu(manager, "Options…");
    const opened = preview(manager);
    await expect(opened.locator("pre")).toHaveText(expected);
    await expect(opened.getByRole("checkbox", { name: "Details" })).toBeChecked();
    await expect(opened.getByRole("checkbox", { name: "Counts" })).not.toBeChecked();
    await opened.getByRole("checkbox", { name: "Details" }).uncheck();
    await expect(opened.getByRole("checkbox", { name: "Counts" })).toBeDisabled();
    await expect(opened.getByRole("status")).toHaveText(/^5 bookmarks · [\d,]+ characters · about [\d,]+ tokens$/);
    const plain = await characters(manager);
    await clipboard.clear();
    await opened.getByRole("button", { name: "Copy", exact: true }).click();
    await expect.poll(clipboard).not.toBe("");
    const without = await clipboard();
    expect(without.length).toBe(plain);
    expect(without).toBe(
      `${[`# 5 bookmarks from bkmrk · ${day()}`, "## \\@ada: Hello world from Ada\n\n<https://x.com/ada/status/1>\n\nx.com", "## A story\n\n<https://example.com/story>\n\nexample.com\n\n```text\nArticle body.\n```", "## Eggs\n\n<https://example.com/eggs>\n\nexample.com", "## Pan\n\n<https://example.com/pan>\n\nexample.com", "## Plain page\n\n<https://example.com/plain>\n\nexample.com"].join("\n\n")}\n`,
    );

    await markdownMenu(manager, "Options…");
    await expect(opened.getByRole("checkbox", { name: "Details" })).not.toBeChecked();
    await opened.getByRole("checkbox", { name: "Details" }).check();
    await opened.getByRole("checkbox", { name: "Counts" }).check();
    const counts = `\n\n3 replies · 140 likes · counted ${day()}`;
    await expect.poll(() => characters(manager)).toBe(expected.length + counts.length);
    await clipboard.clear();
    await opened.getByRole("button", { name: "Copy", exact: true }).click();
    await expect.poll(clipboard).not.toBe("");
    expect(await clipboard()).toBe(expected.replace("from Ada\n```", `from Ada\n\`\`\`${counts}`));

    await markdownMenu(manager, "Options…");
    const layout = opened.getByRole("group", { name: "Layout" }).getByRole("button");
    await expect(layout).toHaveText(["Sections", "Links"]);
    await opened.getByRole("button", { name: "Close" }).click();
    await row(manager, "X").click();
    await pane(manager).getByRole("button", { name: "Copy", exact: true }).click({ modifiers: ["Shift"] });
    await expect(opened.locator(".scope")).toHaveText("@ada: Hello world from Ada");
    await expect(layout).toHaveText(["Sections", "Links", "One line each"]);
    await opened.getByRole("button", { name: "One line each" }).click();
    await expect(opened.getByRole("checkbox", { name: "Details" })).toBeDisabled();
    await expect(opened.locator("pre")).toHaveText(`# 1 bookmark from bkmrk · ${day()}\n\n- \`@ada\` (${dateOf(POSTED)}): Hello world from Ada <https://x.com/ada/status/1>\n`);
    const line = `# 1 bookmark from bkmrk · ${day()}\n\n- \`@ada\` (${dateOf(POSTED)}): Hello world from Ada <https://x.com/ada/status/1>\n`;
    await opened.getByRole("button", { name: "Copy", exact: true }).click();
    await expect(toast(manager)).toHaveText(`Copied “@ada: Hello world from Ada” · ${tokens(line.length)}`);
    expect(await clipboard()).toBe(line);

    await manager.keyboard.press("Escape");
    await clipboard.clear();
    await markdownMenu(manager, "Copy");
    await expect.poll(clipboard).not.toBe("");
    const lines = (await clipboard()).length;
    await expect(toast(manager)).toHaveText(`Copied 5 bookmarks · ${tokens(lines)}`);
    await expect.poll(clipboard).not.toBe("");
    expect(await clipboard()).toBe(
      [
        `# 5 bookmarks from bkmrk · ${day()}`,
        "",
        `- \`@ada\` (${dateOf(POSTED)}): Hello world from Ada <https://x.com/ada/status/1>`,
        "- [A story](https://example.com/story)",
        "- [Eggs](https://example.com/eggs)",
        "- [Pan](https://example.com/pan)",
        "- [Plain page](https://example.com/plain)",
        "",
      ].join("\n"),
    );
    await markdownMenu(manager, "Options…");
    await expect(layout).toHaveText(["Sections", "Links", "One line each"]);
    await expect(opened.getByRole("button", { name: "One line each" })).toHaveAttribute("aria-pressed", "true");
    await expect(opened.locator("pre")).toHaveText(await clipboard());
    await expect.poll(() => characters(manager)).toBe(lines);
  });

  test("500 posts copy their text through the preview, which counts the clipboard's length", async ({ context, openManager, withStore, pageServer }) => {
    const count = 500;
    const { bookmarks } = await seedLibrary(withStore, { bookmarks: Array.from({ length: count }, (_, i) => ({ address: `https://x.com/user${i}/status/${1_000 + i}`, title: `@user${i}: Post ${i}`, age: i / 1_000 })) });
    await withStore(
      async (store, { ids, published }) => {
        for (const [i, id] of ids.entries()) {
          const permalink = `https://x.com/user${i}/status/${1_000 + i}`;
          await store.writeDetails(id as never, permalink, { type: "post", site: "x", author: { name: `User ${i}`, handle: `user${i}` }, text: `Post number ${i}\nwith a second line`, published, permalink } as never, Date.now());
        }
      },
      { ids: bookmarks, published: POSTED },
    );
    const clipboard = await clipboardReader(context, pageServer.url("second.html"));
    const manager = await openManager();
    await manager.bringToFront();
    await expect(manager.locator(".status")).toHaveText("500 bookmarks");
    await manager.getByRole("grid").focus();
    await manager.keyboard.press("ControlOrMeta+a");
    await expect(selectedCount(manager)).toHaveText("500 selected");
    const started = Date.now();
    await manager.keyboard.press("c");
    await expect(preview(manager).getByRole("status")).toHaveText(/^500 posts · [\d,]+ characters/, { timeout: 30_000 });
    const readMs = Date.now() - started;
    const size = await characters(manager);
    await expect(preview(manager).getByRole("group", { name: "Layout" }).getByRole("button")).toHaveText(["Sections", "Links", "One line each"]);
    await preview(manager).getByRole("button", { name: "Copy", exact: true }).click();
    await expect(toast(manager)).toHaveText(`Copied 500 posts · ${tokens(size)}`);
    const copied = await clipboard();
    expect(copied.length).toBe(size);
    expect(headings(copied)).toHaveLength(count);
    for (let i = 0; i < count; i++) expect(copied).toContain(`**User ${i}** (\`@user${i}\`) · ${dateOf(POSTED)}\n\n\`\`\`text\nPost number ${i}\nwith a second line\n\`\`\``);
    console.log(`500 posts: the preview read and built the document in ${readMs} ms, ${size} characters`);
  });
});
