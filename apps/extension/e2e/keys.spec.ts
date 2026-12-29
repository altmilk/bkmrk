import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { type ChromeApi, expect, expectSaved, holdWrites, listMore, releaseWrites, SAVED_BEFORE, selectedCount, selectionBar, test } from "./fixtures.ts";
import { seedLibrary, type SeedBookmark } from "./library.ts";

declare const chrome: ChromeApi & {
  tabs: {
    getCurrent(): Promise<{ id: number } | undefined>;
    query(query: { active?: boolean }): Promise<{ id: number }[]>;
  };
};

const BOOKMARKS: SeedBookmark[] = [
  { address: "https://example.com/plan", title: "Project plan", tags: ["work"], collections: ["Work"], age: 1, text: "The plan for the project" },
  { address: "https://example.com/papers", title: "Reading papers", tags: ["work"], age: 2 },
  { address: "https://example.com/bread", title: "Sourdough bread", tags: ["food"], age: 3 },
  { address: "https://example.com/soup", title: "Lentil soup", tags: ["food"], age: 4 },
  { address: "https://example.com/loose", title: "Loose page", age: 5 },
];
const COLLECTIONS = [{ name: "Work" }, { name: "Recipes" }];

const LAYOUTS = ["list", "cards"] as const;

const grid = (page: Page) => page.getByRole("grid", { name: "Bookmarks" });
const toast = (page: Page) => page.locator(".toast-text");
const search = (page: Page) => page.getByRole("combobox", { name: "Search bookmarks" });
const pane = (page: Page) => page.getByRole("region", { name: "Bookmark" });
const selection = (page: Page) => selectionBar(page);
const pending = (page: Page) => page.locator(".pending");
const entry = (page: Page, label: string): Locator => page.getByRole("treeitem").filter({ has: page.locator(".label", { hasText: new RegExp(`^${label}$`) }) });
const archived = async (storedBookmarks: () => Promise<{ archived: boolean; title: string }[]>) => (await storedBookmarks()).filter((bookmark) => bookmark.archived).map((bookmark) => bookmark.title);

async function violations(page: Page, selector: string): Promise<string[]> {
  const results = await new AxeBuilder({ page }).include(selector).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  return results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`);
}

function row(page: Page, title: string): Locator {
  return page.getByRole("row").filter({ has: page.locator(".title", { hasText: new RegExp(`^${title}$`) }) });
}

async function active(page: Page): Promise<string | undefined> {
  // One read, so a row that leaves between reading the attribute and its title can't stall the read.
  return grid(page).evaluate((element) => {
    const cell = element.getAttribute("aria-activedescendant");
    return cell === null ? undefined : (document.getElementById(cell)?.querySelector(".title")?.textContent ?? undefined);
  });
}

async function openList(openManager: () => Promise<Page>, layout: (typeof LAYOUTS)[number], first = "Project plan"): Promise<Page> {
  const manager = await openManager();
  await expect(row(manager, first)).toBeVisible();
  if (layout === "cards") {
    await search(manager).press("Tab");
    await manager.keyboard.press("v");
    await expect(grid(manager)).toHaveClass(/cards/);
  }
  await search(manager).focus();
  await search(manager).press("ArrowDown");
  await expect(grid(manager)).toBeFocused();
  await expect.poll(() => active(manager)).toBe(first);
  return manager;
}

for (const layout of LAYOUTS) {
  test.describe(`in ${layout === "list" ? "List" : "Cards"}`, () => {
    test("j and k move the highlight, x ticks, * a and * n select all and none, and j follows the pane", async ({ openManager, withStore }) => {
      await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
      const manager = await openList(openManager, layout);

      await manager.keyboard.press("j");
      await manager.keyboard.press("j");
      await expect.poll(() => active(manager)).toBe("Sourdough bread");
      await manager.keyboard.press("k");
      await expect.poll(() => active(manager)).toBe("Reading papers");

      await manager.keyboard.press("x");
      await expect(row(manager, "Reading papers")).toHaveAttribute("aria-selected", "true");
      await expect(selectedCount(manager)).toHaveText("1 selected");
      await manager.keyboard.press("j");
      await manager.keyboard.press("x");
      await expect(selectedCount(manager)).toHaveText("2 selected");
      await manager.keyboard.press("x");
      await expect(selectedCount(manager)).toHaveText("1 selected");
      await manager.keyboard.press("*");
      await manager.keyboard.press("a");
      await expect(selectedCount(manager)).toHaveText("5 selected");
      await manager.keyboard.press("*");
      await manager.keyboard.press("n");
      await expect(selection(manager)).toHaveCount(0);

      await expect.poll(() => active(manager)).toBe("Project plan");

      await manager.keyboard.press("Enter");
      await expect(pane(manager).getByLabel("Title")).toHaveValue("Project plan");
      const length = await manager.evaluate(() => history.length);
      await manager.keyboard.press("j");
      await manager.keyboard.press("j");
      await expect(pane(manager).getByLabel("Title")).toHaveValue("Sourdough bread");
      await manager.keyboard.press("k");
      await expect(pane(manager).getByLabel("Title")).toHaveValue("Reading papers");
      expect(await manager.evaluate(() => history.length)).toBe(length);
      await manager.keyboard.press("u");
      await expect(pane(manager)).toHaveCount(0);
      await expect(grid(manager)).toBeFocused();
      await expect.poll(() => active(manager)).toBe("Reading papers");

      await manager.keyboard.press("v");
      await expect(grid(manager)).toHaveClass(layout === "list" ? /cards/ : /^(?!.*cards)/);
    });

    test("e archives and unarchives, #, Delete, and Backspace remove, and z and Ctrl+Z undo, on the highlighted, selected, or ticked bookmarks", async ({ openManager, withStore, storedBookmarks }) => {
      await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
      const manager = await openList(openManager, layout);
      const stored = async (title: string) => (await storedBookmarks()).find((bookmark) => bookmark.title === title);

      await manager.keyboard.press("e");
      await expect(toast(manager)).toHaveText("Archived “Project plan”");
      await expect.poll(async () => (await stored("Project plan"))?.archived).toBe(true);
      await expect(row(manager, "Project plan")).toHaveCount(0);
      await expect.poll(() => active(manager)).toBe("Reading papers");
      await manager.keyboard.press("z");
      await expect.poll(async () => (await stored("Project plan"))?.archived).toBe(false);
      await expect(row(manager, "Project plan")).toBeVisible();

      await expect(grid(manager)).toBeFocused();
      await manager.keyboard.press("Enter");
      await expect(pane(manager).getByLabel("Title")).toHaveValue("Reading papers");
      await manager.keyboard.press("e");
      await expect(pane(manager).getByText("Archived", { exact: true })).toBeVisible();
      await expect(pane(manager).getByRole("button", { name: "Unarchive" })).toHaveAttribute("aria-keyshortcuts", "E");
      await manager.keyboard.press("e");
      await expect(pane(manager).getByRole("button", { name: "Archive" })).toBeVisible();
      await expect.poll(async () => (await stored("Reading papers"))?.archived).toBe(false);

      await manager.keyboard.press("#");
      await expect(toast(manager)).toHaveText("Removed “Reading papers”");
      await expect(pane(manager)).toHaveCount(0);
      await expect.poll(async () => (await stored("Reading papers"))?.deleted).toBe(true);
      await expect(grid(manager)).toBeFocused();
      await expect.poll(() => active(manager)).toBe("Sourdough bread");
      await manager.keyboard.press("ControlOrMeta+z");
      await expect.poll(async () => (await stored("Reading papers"))?.deleted).toBe(false);

      await manager.keyboard.press("Delete");
      await expect.poll(async () => (await stored("Sourdough bread"))?.deleted).toBe(true);
      await expect.poll(() => active(manager)).toBe("Lentil soup");
      await manager.keyboard.press("Backspace");
      await expect.poll(async () => (await stored("Lentil soup"))?.deleted).toBe(true);
      await manager.keyboard.press("z");
      await manager.keyboard.press("z");
      await expect.poll(async () => (await storedBookmarks()).filter((bookmark) => bookmark.deleted).length).toBe(0);
      await expect(manager.getByRole("row")).toHaveCount(5);

      await grid(manager).focus();
      await manager.keyboard.press("Home");
      await manager.keyboard.press("x");
      await manager.keyboard.press("j");
      await manager.keyboard.press("x");
      await expect(selectedCount(manager)).toHaveText("2 selected");
      await manager.keyboard.press("e");
      await expect.poll(async () => (await storedBookmarks()).filter((bookmark) => bookmark.archived).map((bookmark) => bookmark.title).sort()).toEqual(["Project plan", "Reading papers"]);
      await manager.keyboard.press("g");
      await manager.keyboard.press("e");
      await expect(manager).toHaveURL(/view=archived/);
      await expect(manager.getByRole("row")).toHaveCount(2);
      await grid(manager).focus();
      await manager.keyboard.press("*");
      await manager.keyboard.press("a");
      await manager.keyboard.press("e");
      await expect.poll(async () => (await storedBookmarks()).filter((bookmark) => bookmark.archived).length).toBe(0);
      await expect(grid(manager)).toBeFocused();
      await manager.keyboard.press("g");
      await manager.keyboard.press("a");
      await expect(manager.getByRole("row")).toHaveCount(5);
      await grid(manager).focus();
      await manager.keyboard.press("x");
      await manager.keyboard.press("j");
      await manager.keyboard.press("x");
      await manager.keyboard.press("#");
      await manager.getByRole("dialog", { name: "Remove 2 bookmarks?" }).getByRole("button", { name: "Remove" }).click();
      await expect(toast(manager)).toHaveText("Removed 2 bookmarks");
      await expect(manager.getByRole("dialog")).toHaveCount(0);
      await expect.poll(async () => (await storedBookmarks()).filter((bookmark) => bookmark.deleted).length).toBe(2);
      await expect(grid(manager)).toBeFocused();
      await manager.keyboard.press("z");
      await expect.poll(async () => (await storedBookmarks()).filter((bookmark) => bookmark.deleted).length).toBe(0);
    });

    test("a bookmark that leaves the list passes the highlight to the one after it, or the one before it when it was last, whatever the list showed when the key was pressed", async ({ openManager, withStore, storedBookmarks }) => {
      await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
      const manager = await openList(openManager, layout);
      const deleted = async () => (await storedBookmarks()).filter((bookmark) => bookmark.deleted).map((bookmark) => bookmark.title);

      await manager.keyboard.press("j");
      await manager.keyboard.press("Enter");
      await expect(pane(manager).getByLabel("Title")).toHaveValue("Reading papers");
      await manager.keyboard.press("e");
      await expect(row(manager, "Reading papers")).toHaveCount(0);
      await manager.keyboard.press("#");
      await expect(toast(manager)).toHaveText("Removed “Reading papers”");
      await expect(pane(manager)).toHaveCount(0);
      await expect(grid(manager)).toBeFocused();
      await expect.poll(() => active(manager)).toBe("Sourdough bread");

      await manager.keyboard.press("x");
      await manager.keyboard.press("j");
      await manager.keyboard.press("x");
      await manager.keyboard.press("#");
      await manager.getByRole("dialog", { name: "Remove 2 bookmarks?" }).getByRole("button", { name: "Remove" }).click();
      await expect.poll(deleted).toHaveLength(3);
      await expect(grid(manager)).toBeFocused();
      await expect.poll(() => active(manager)).toBe("Loose page");

      const other = await openManager();
      await row(other, "Loose page").click();
      await other.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "More", exact: true }).click();
      await other.getByRole("menuitem", { name: "Remove" }).click();
      await expect(row(manager, "Loose page")).toHaveCount(0);
      await expect.poll(() => active(manager)).toBe("Project plan");
    });

    test("a key that empties the list leaves focus on it, so z undoes at once and the row comes back highlighted", async ({ openManager, withStore, storedBookmarks }) => {
      await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
      const manager = await openList(openManager, layout);
      const stored = async (title: string) => (await storedBookmarks()).find((bookmark) => bookmark.title === title);
      await search(manager).fill("papers");
      await expect(manager.getByRole("row")).toHaveCount(1);
      await search(manager).press("ArrowDown");
      await expect.poll(() => active(manager)).toBe("Reading papers");

      await manager.keyboard.press("e");
      await expect(toast(manager)).toHaveText("Archived “Reading papers”");
      await manager.keyboard.press("z");
      await expect.poll(async () => (await stored("Reading papers"))?.archived).toBe(false);
      await expect(row(manager, "Reading papers")).toBeVisible();
      await expect(search(manager)).toHaveValue("papers");
      await expect(grid(manager)).toBeFocused();
      await expect.poll(() => active(manager)).toBe("Reading papers");

      await manager.keyboard.press("#");
      await expect(manager.locator(".empty-search p")).toHaveText("Nothing has papers.");
      await expect(grid(manager)).toHaveAccessibleName("Bookmarks: No matches. Nothing has papers.");
      await expect(grid(manager)).toBeFocused();
      expect(await violations(manager, ".list")).toEqual([]);
      await manager.keyboard.press("z");
      await expect.poll(async () => (await stored("Reading papers"))?.deleted).toBe(false);
      await expect(row(manager, "Reading papers")).toBeVisible();
      await expect(search(manager)).toHaveValue("papers");
      await expect.poll(() => active(manager)).toBe("Reading papers");

      await manager.keyboard.press("#");
      await expect(manager.locator(".empty-search p")).toHaveText("Nothing has papers.");
      await manager.keyboard.press("/");
      await expect(search(manager)).toBeFocused();
    });

    test("o and Shift+O open the page in a tab in front and behind, c copies the address, and the reader takes o, c, e, and u", async ({ context, openManager, pageServer, withStore, storedBookmarks }) => {
      const address = pageServer.url("article.html");
      await seedLibrary(withStore, { bookmarks: [{ address, title: "Article", text: "Words of the article" }, ...BOOKMARKS.slice(1)] });
      const web = await context.newPage();
      await web.goto(pageServer.url("second.html"));
      await context.grantPermissions(["clipboard-read"], { origin: new URL(web.url()).origin });
      const manager = await openList(openManager, layout, "Article");
      await manager.bringToFront();
      const here = await manager.evaluate(async () => (await chrome.tabs.getCurrent())?.id);
      const activeTab = () => manager.evaluate(async () => (await chrome.tabs.query({ active: true }))[0]?.id);

      const behind = context.waitForEvent("page");
      await manager.keyboard.press("Shift+O");
      const opened = await behind;
      await expect.poll(() => opened.url()).toBe(address);
      expect(await activeTab()).toBe(here);
      await opened.close();

      const front = context.waitForEvent("page");
      await manager.keyboard.press("o");
      const shown = await front;
      await expect.poll(() => shown.url()).toBe(address);
      await expect.poll(activeTab).not.toBe(here);
      await shown.close();
      await manager.bringToFront();

      await manager.keyboard.press("a");
      await expect(toast(manager)).toHaveText("Copied the address");
      expect(await web.evaluate(() => navigator.clipboard.readText())).toBe(address);

      await manager.keyboard.press("x");
      await manager.keyboard.press("j");
      await manager.keyboard.press("x");
      await manager.keyboard.press("a");
      await expect(toast(manager)).toHaveText("Copied 2 addresses");
      expect(await web.evaluate(() => navigator.clipboard.readText())).toBe(`${address}\nhttps://example.com/papers`);
      await manager.keyboard.press("Escape");

      await manager.keyboard.press("k");
      await manager.keyboard.press("r");
      await expect(manager).toHaveURL(/view=read/);
      await expect(manager.locator(".reader .text")).toContainText("Words of the article");
      await manager.keyboard.press("a");
      await expect(toast(manager)).toHaveText("Copied the address");
      await manager.keyboard.press("e");
      await expect.poll(async () => (await storedBookmarks()).find((bookmark) => bookmark.address === address)?.archived).toBe(true);
      const reader = context.waitForEvent("page");
      await manager.keyboard.press("o");
      await expect.poll(async () => (await reader).url()).toBe(address);
      await (await reader).close();
      await manager.bringToFront();
      await manager.keyboard.press("u");
      await expect(manager).not.toHaveURL(/view=read/);
      await expect(pane(manager).getByLabel("Title")).toHaveValue("Article");
    });

    test("t and l open the pane's File picker, n and F2 focus its note and title, each selecting the highlighted bookmark first, and t and l open the selection bar's File picker", async ({ openManager, withStore, storedBookmarks }) => {
      await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
      const manager = await openList(openManager, layout);
      await manager.keyboard.press("j");
      const picker = manager.getByRole("combobox", { name: "Tag or collection" });
      const sections = manager.getByRole("listbox", { name: "Tags and collections" }).getByRole("group");
      await manager.keyboard.press("t");
      await expect(picker).toBeFocused();
      await expect(pane(manager).getByLabel("Title")).toHaveValue("Reading papers");
      await expect(sections.first()).toHaveAccessibleName("Tags");
      await manager.keyboard.type("later");
      await manager.keyboard.press("Enter");
      await expect.poll(async () => (await storedBookmarks()).find((bookmark) => bookmark.title === "Reading papers")?.tags).toEqual(["later", "work"]);

      await grid(manager).focus();
      await expect(picker).toHaveCount(0);
      await manager.keyboard.press("l");
      await expect(picker).toBeFocused();
      await expect(sections.first()).toHaveAccessibleName("Collections");
      await manager.keyboard.type("Recipes");
      await manager.keyboard.press("Enter");
      await expect.poll(async () => (await storedBookmarks()).find((bookmark) => bookmark.title === "Reading papers")?.collections.length).toBe(1);

      await grid(manager).focus();
      await manager.keyboard.press("n");
      await expect(pane(manager).getByRole("textbox", { name: "Note" })).toBeFocused();
      await grid(manager).focus();
      await manager.keyboard.press("F2");
      const title = pane(manager).getByLabel("Title");
      await expect(title).toBeFocused();
      expect(await title.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd])).toEqual([0, "Reading papers".length]);
      await manager.keyboard.type("Papers to read");
      await manager.keyboard.press("Enter");
      await expect.poll(async () => (await storedBookmarks()).some((bookmark) => bookmark.title === "Papers to read")).toBe(true);

      await grid(manager).focus();
      await manager.keyboard.press("x");
      await manager.keyboard.press("j");
      await manager.keyboard.press("x");
      await manager.keyboard.press("t");
      await expect(picker).toBeFocused();
      await expect(sections.first()).toHaveAccessibleName("Tags");
      await manager.keyboard.press("Escape");
      await expect(selection(manager).getByRole("button", { name: "Add to" })).toBeFocused();
      await grid(manager).focus();
      await manager.keyboard.press("l");
      await expect(picker).toBeFocused();
      await expect(sections.first()).toHaveAccessibleName("Collections");
      await manager.keyboard.press("Escape");
      await grid(manager).focus();
      await manager.keyboard.press("n");
      await expect(grid(manager)).toBeFocused();
    });
  });
}

test("g sequences go to views and show the first key until the second, a second passes, Escape, or a key that acts as itself", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
  const manager = await openList(openManager, "list");
  const views: [string, RegExp][] = [
    ["u", /view=unfiled/],
    ["e", /view=archived/],
    ["h", /view=history/],
    ["r", /view=rules$/],
    [",", /view=settings/],
  ];
  for (const [key, address] of views) {
    await manager.keyboard.press("g");
    await expect(pending(manager)).toHaveText("G then…");
    await manager.keyboard.press(key);
    await expect(manager).toHaveURL(address);
    await expect(pending(manager)).toHaveText("");
  }
  await manager.keyboard.press("g");
  await manager.keyboard.press("a");
  await expect(manager).not.toHaveURL(/view=/);
  await expect(row(manager, "Project plan")).toBeVisible();
  await manager.keyboard.press("g");
  await manager.keyboard.press("i");
  await expect(pending(manager)).toHaveText("");
  await expect(manager).not.toHaveURL(/view=/);

  await manager.keyboard.press("g");
  await manager.keyboard.press("c");
  const collections = manager.getByRole("dialog", { name: "Go to collection" });
  await expect(collections.getByRole("option")).toHaveText([/^Recipes\s*0$/, /^Work\s*1$/]);
  await manager.keyboard.type("wor");
  await manager.keyboard.press("Enter");
  await expect(manager).toHaveURL(/[?&]c=/);
  await expect(manager.getByRole("row")).toHaveCount(1);

  await manager.keyboard.press("g");
  await manager.keyboard.press("t");
  await manager.getByRole("dialog", { name: "Go to tag" }).getByRole("combobox").fill("food");
  await manager.keyboard.press("Enter");
  await expect(manager).toHaveURL(/tag=food/);
  await expect(manager.getByRole("row")).toHaveCount(2);

  await manager.keyboard.press("[");
  await expect(manager.getByRole("row")).toHaveCount(1);
  await expect(entry(manager, "Work")).toHaveAttribute("aria-selected", "true");
  await manager.keyboard.press("]");
  await expect(manager).toHaveURL(/tag=food/);
  await manager.keyboard.press("g");
  await manager.keyboard.press("a");
  await expect(manager.getByRole("row")).toHaveCount(5);

  await grid(manager).focus();
  await manager.keyboard.press("g");
  await expect(pending(manager)).toHaveText("G then…");
  await manager.waitForTimeout(1_200);
  await expect(pending(manager)).toHaveText("");
  await manager.keyboard.press("u");
  await expect(manager).not.toHaveURL(/view=/);

  await manager.keyboard.press("g");
  await manager.keyboard.press("Escape");
  await expect(pending(manager)).toHaveText("");
  await manager.keyboard.press("u");
  await expect(manager).not.toHaveURL(/view=/);

  await expect.poll(() => active(manager)).toBe("Project plan");
  await manager.keyboard.press("g");
  await manager.keyboard.press("j");
  await expect(pending(manager)).toHaveText("");
  await expect.poll(() => active(manager)).toBe("Reading papers");
  await expect(manager).not.toHaveURL(/view=/);
});

test("single keys do nothing in a text field, a dialog, a menu, or the palette, during composition, with Ctrl, Alt, or Meta held, or while Settings turns them off, when Ctrl+K and Ctrl+Z still work", async ({ openManager, withStore, storedBookmarks }) => {
  await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
  const manager = await openList(openManager, "list");
  const nothingArchived = async () => expect(await archived(storedBookmarks)).toEqual([]);

  await search(manager).focus();
  await manager.keyboard.type("ej");
  await expect(search(manager)).toHaveValue("ej");
  await search(manager).fill("");
  await expect(manager.getByRole("row")).toHaveCount(5);

  await grid(manager).focus();
  await manager.keyboard.press("Enter");
  const title = pane(manager).getByLabel("Title");
  await title.focus();
  await manager.keyboard.press("End");
  await manager.keyboard.type("ex");
  await expect(title).toHaveValue("Project planex");
  await expect(selection(manager)).toHaveCount(0);
  await manager.keyboard.press("Backspace");
  await manager.keyboard.press("Backspace");
  await title.press("Enter");

  await grid(manager).focus();
  await manager.keyboard.press("?");
  const shortcuts = manager.getByRole("dialog", { name: "Keys" });
  await expect(shortcuts).toBeVisible();
  await manager.keyboard.press("e");
  await manager.keyboard.press("j");
  await manager.keyboard.press("Escape");
  await expect(shortcuts).toHaveCount(0);

  await entry(manager, "Work").click({ button: "right" });
  const menu = manager.getByRole("menu");
  await expect(menu).toBeVisible();
  await manager.keyboard.press("g");
  await manager.keyboard.press("h");
  await expect(manager).not.toHaveURL(/view=history/);
  await manager.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  await grid(manager).focus();
  await manager.keyboard.press("ControlOrMeta+k");
  const palette = manager.getByRole("dialog", { name: "Commands" });
  await expect(palette.getByRole("combobox")).toBeFocused();
  await manager.keyboard.type("ej");
  await expect(palette.getByRole("combobox")).toHaveValue("ej");
  await manager.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
  await expect(grid(manager)).toBeFocused();

  await grid(manager).evaluate((element) => {
    for (const init of [{ key: "e", isComposing: true }, { key: "Process", keyCode: 229 }]) element.dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true }));
  });
  for (const key of ["Control+e", "Alt+e", "Meta+e", "Control+j", "Alt+j"]) await manager.keyboard.press(key);
  await expect.poll(() => active(manager)).toBe("Project plan");
  await nothingArchived();

  await manager.keyboard.press("g");
  await manager.keyboard.press(",");
  await manager.getByRole("switch", { name: "Single-key shortcuts" }).dblclick();
  await expect(manager.getByRole("switch", { name: "Single-key shortcuts" })).not.toBeChecked();
  await entry(manager, "All").click();
  await expect(manager.getByRole("row")).toHaveCount(5);
  await grid(manager).focus();
  let downloads = 0;
  manager.on("download", () => downloads++);
  for (const key of ["e", "j", "#", "Delete", "x", "g", "a", "c", "Shift+C", "d", "?"]) await manager.keyboard.press(key);
  await expect(manager.getByRole("dialog")).toHaveCount(0);
  await expect(selection(manager)).toHaveCount(0);
  await expect(manager.getByRole("region", { name: "Markdown" })).toHaveCount(0);
  await expect(manager.locator(".toast-text")).not.toHaveText(/^Copied/, { timeout: 5_000 });
  expect(downloads).toBe(0);
  await nothingArchived();
  expect((await storedBookmarks()).filter((bookmark) => bookmark.deleted)).toEqual([]);
  await manager.keyboard.press("ArrowDown");
  await expect.poll(() => active(manager)).toBe("Reading papers");

  await manager.keyboard.press("ControlOrMeta+k");
  await manager.keyboard.type("archive");
  const archiveOptions = manager.getByRole("dialog", { name: "Commands" }).getByRole("option");
  await expect(archiveOptions.nth(1)).toHaveText(/^Archive\s*Go to/);
  await expect(archiveOptions.nth(1)).toHaveAttribute("aria-selected", "true");
  await manager.keyboard.press("ArrowUp");
  await expect(archiveOptions.first()).toHaveAttribute("aria-selected", "true");
  await expect(archiveOptions.first()).toHaveText(/^Archive\s*This bookmark/);
  await manager.keyboard.press("Enter");
  await expect.poll(() => archived(storedBookmarks)).toEqual(["Reading papers"]);
  await grid(manager).focus();
  await manager.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => archived(storedBookmarks)).toEqual([]);

  await expect(manager.locator(".key-footer button", { hasText: "Keys" })).toHaveCount(0);
  await manager.getByRole("button", { name: "Commands" }).click();
  await manager.getByRole("dialog", { name: "Commands" }).getByRole("option", { name: /^Keys/ }).click();
  await expect(shortcuts.getByRole("switch", { name: "Single-key shortcuts" })).not.toBeChecked();
  await expect(shortcuts.getByRole("region", { name: "Search" })).toContainText(/Commands\s*Ctrl\s*K/);
  await expect(shortcuts.getByRole("region", { name: "Bookmark" })).not.toContainText("Archive");
  await expect(shortcuts.getByRole("region", { name: "Bookmark" })).toContainText(/Edit title\s*F2/);
  await shortcuts.getByRole("switch", { name: "Single-key shortcuts" }).click();
  await expect(shortcuts.getByRole("region", { name: "Bookmark" })).toContainText(/Archive\s*E/);
  await manager.keyboard.press("Escape");
  await expect(shortcuts).toHaveCount(0);
  await manager.keyboard.press("g");
  await manager.keyboard.press(",");
  await expect(manager.getByRole("switch", { name: "Single-key shortcuts" })).toBeChecked();
});

test("the palette opens on the bookmark in focus, filters its commands with their keys, runs one, goes to a collection, tag, or saved search, runs a rule, and searches", async ({ extensionPage, openManager, withStore, storedBookmarks }) => {
  await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
  await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "ruleCreate", name: "Tag it", code: `export default () => ({ addTags: ["palette"] })`, permissions: [] }));
  await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "saveSearch", name: "Soups", query: "soup", view: { type: "all" } }));
  const manager = await openList(openManager, "list");
  const palette = manager.getByRole("dialog", { name: "Commands" });
  const field = palette.getByRole("combobox", { name: "Command" });
  const options = palette.getByRole("listbox", { name: "Commands" }).getByRole("option");

  await manager.keyboard.press("ControlOrMeta+k");
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute("aria-expanded", "true");
  await expect(field).toHaveAttribute("aria-controls", "palette-options");
  await expect(field).toHaveAttribute("placeholder", "Type a command");
  await expect(palette.locator(".field .chip")).toHaveText("Project plan");
  await expect(palette.getByRole("group").first()).toHaveAccessibleName("This bookmark: Project plan");
  const groups = palette.getByRole("group");
  await expect(groups).toHaveCount(6);
  for (const [i, name] of ["This bookmark: Project plan", "Markdown", "Select", "Go to", "View", "Tools"].entries()) await expect(groups.nth(i)).toHaveAccessibleName(name);
  await expect(field).toHaveAttribute("aria-activedescendant", "palette-option-0");
  await expect(options.first()).toHaveText(/^Open\s*O$/);
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  expect(await violations(manager, ".palette")).toEqual([]);
  await expect(options.filter({ hasText: /^Archive/ }).first()).toContainText("E");
  await expect(palette.getByRole("group", { name: "Go to" }).getByRole("option", { name: /^All/ })).toContainText(/G\s*A/);
  await expect(palette.locator(".foot")).toHaveText(/↑\s*↓\s*Move\s*↵\s*Run\s*Esc\s*Close/);

  await field.fill("arch");
  await expect(options.first()).toHaveText(/^Archive\s*This bookmark\s*E$/);
  await expect(options.nth(1)).toHaveText(/^Archive\s*Go to/);
  await expect(field).toHaveAttribute("aria-activedescendant", "palette-option-1");
  await manager.keyboard.press("ArrowDown");
  await expect(field).toHaveAttribute("aria-activedescendant", "palette-option-2");
  await manager.keyboard.press("ArrowUp");
  await manager.keyboard.press("ArrowUp");
  await expect(field).toHaveAttribute("aria-activedescendant", "palette-option-0");
  await manager.keyboard.press("Enter");
  await expect(palette).toHaveCount(0);
  await expect.poll(() => archived(storedBookmarks)).toEqual(["Project plan"]);
  await expect(grid(manager)).toBeFocused();

  await manager.keyboard.press("ControlOrMeta+k");
  await field.fill("recip");
  const goTo = palette.getByRole("group", { name: "Go to" }).getByRole("option");
  await expect(goTo).toHaveText([/^Recipes\s*type:recipe$/, /^Recipes\s*0$/]);
  await goTo.nth(1).click();
  await expect(manager).toHaveURL(/[?&]c=/);

  await manager.keyboard.press("ControlOrMeta+k");
  await field.fill("go to tag");
  await expect(options.first()).toHaveText(/^Tag…\s*G\s*T$/);
  await manager.keyboard.press("Enter");
  const tags = manager.getByRole("dialog", { name: "Go to tag" });
  await expect(tags.getByRole("combobox", { name: "Go to tag" })).toHaveAttribute("placeholder", "Filter");
  await expect(tags.getByRole("option")).toHaveText([/^food\s*2$/, /^work\s*1$/]);
  await manager.keyboard.press("ArrowDown");
  await manager.keyboard.press("Enter");
  await expect(manager).toHaveURL(/tag=work/);

  await manager.keyboard.press("ControlOrMeta+k");
  await field.fill("soups");
  await expect(options.first()).toHaveText(/^Soups$/);
  await manager.keyboard.press("Enter");
  await expect(manager).toHaveURL(/view=saved&f=/);
  await expect(manager.getByRole("row")).toHaveCount(1);

  await grid(manager).focus();
  await manager.keyboard.press("g");
  await manager.keyboard.press("a");
  await expect(manager.getByRole("row")).toHaveCount(4);
  await manager.keyboard.press("ControlOrMeta+k");
  await field.fill("rule on the list");
  await manager.keyboard.press("Enter");
  const rules = manager.getByRole("dialog", { name: "Run rule · 4 in All" });
  await expect(rules.getByRole("option")).toHaveText(["Tag it"]);
  await manager.keyboard.press("Enter");
  await expect.poll(async () => (await storedBookmarks()).filter((bookmark) => bookmark.tags.includes("palette")).length).toBe(4);

  await search(manager).focus();
  await manager.keyboard.press("ControlOrMeta+k");
  await field.fill("lentil");
  await expect(options.last()).toHaveText("Search for “lentil”");
  await options.last().click();
  await expect(search(manager)).toHaveValue("lentil");
  await expect(search(manager)).toBeFocused();
  await expect(manager).toHaveURL(/q=lentil/);
  await expect(manager.getByRole("row")).toHaveCount(1);
});

test("the Keys sheet groups every key and passes axe, and buttons and menu items name their keys", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
  const manager = await openList(openManager, "list");
  await manager.keyboard.press("?");
  const shortcuts = manager.getByRole("dialog", { name: "Keys" });
  for (const group of ["Move", "Select", "Bookmark", "Markdown", "Go to", "Search", "View", "Undo", "Rules", "Browser", "Popup"]) await expect(shortcuts.getByRole("region", { name: group })).toBeVisible();
  await expect(shortcuts.getByRole("region", { name: "Markdown" })).toContainText(/^\s*Markdown\s*Copy\s*C\s*Options\s*Shift\s*C\s*Download\s*D\s*$/);
  await expect(shortcuts.getByRole("region", { name: "Bookmark" })).toContainText(/Copy address\s*A/);
  await expect(shortcuts.getByRole("region", { name: "Go to" })).toContainText(/Archive\s*G\s*then\s*E/);
  await expect(shortcuts.getByRole("region", { name: "Bookmark" })).toContainText(/Remove\s*#\s*or\s*Delete\s*or\s*Backspace/);
  await expect(shortcuts.getByRole("region", { name: "Move" })).toContainText(/Next, previous\s*J\s*K/);
  await expect(shortcuts.getByRole("region", { name: "Search" })).toContainText(/Suggestions\s*Ctrl Space\s*or\s*Alt ↓/);
  await expect(shortcuts.getByRole("region", { name: "Search" })).toContainText(/Back to the commands\s*Backspace/);
  await expect(shortcuts.getByRole("region", { name: "Bookmark" })).toContainText(/Restore in Removed\s*↵/);
  await expect(shortcuts.getByRole("region", { name: "Rules" })).toContainText(/Back to Rules\s*Esc/);
  await expect(shortcuts.getByRole("region", { name: "Browser" })).toContainText(/Save this page\s*Alt Shift K/);
  await expect(shortcuts).toContainText("Browser keys are set in the browser's extension shortcuts.");
  expect(await violations(manager, "dialog[open]")).toEqual([]);
  await manager.keyboard.press("Escape");
  await expect(shortcuts).toHaveCount(0);
  await expect(grid(manager)).toBeFocused();

  await grid(manager).focus();
  await manager.keyboard.press("Enter");
  await expect(pane(manager).getByRole("button", { name: "Archive" })).toHaveAttribute("aria-keyshortcuts", "E");
  await expect(pane(manager).getByRole("button", { name: "Archive" })).toHaveAttribute("title", "Archive (E)");
  await pane(manager).getByRole("button", { name: "More", exact: true }).click();
  await expect(pane(manager).getByRole("menuitem", { name: "Remove" })).toHaveAttribute("aria-keyshortcuts", "# Delete Backspace");
  await manager.keyboard.press("Escape");

  await entry(manager, "Work").click({ button: "right" });
  const menu = manager.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "Rename…" })).toHaveAttribute("aria-keyshortcuts", "F2");
  await expect(menu.getByRole("menuitem", { name: "Rename…" })).toContainText("F2");
  await expect(menu.getByRole("menuitem", { name: "Delete…" })).toHaveAttribute("aria-keyshortcuts", "Delete Backspace");
  await manager.keyboard.press("Escape");

  await entry(manager, "Work").focus();
  await manager.keyboard.press("F2");
  const rename = manager.getByRole("dialog", { name: "Rename collection" });
  await expect(rename.getByLabel("Name")).toBeFocused();
  await manager.keyboard.press("ControlOrMeta+a");
  await manager.keyboard.type("Jobs");
  await manager.keyboard.press("Enter");
  await expect(entry(manager, "Jobs")).toBeVisible();
  await entry(manager, "Jobs").focus();
  await manager.keyboard.press("Delete");
  await expect(manager.getByRole("dialog", { name: "Delete Jobs?" })).toBeVisible();
  await manager.keyboard.press("Escape");
  await expect(entry(manager, "Jobs")).toBeVisible();
});

test("n in Rules starts a rule, and in the editor Ctrl+Enter tests and Ctrl+S saves while the code editor keeps every other key", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
  const manager = await openList(openManager, "list");
  await manager.keyboard.press("g");
  await manager.keyboard.press("r");
  await expect(manager).toHaveURL(/view=rules$/);
  await expect(manager.getByRole("button", { name: /^New( N)?$/ })).toBeVisible();
  await manager.keyboard.press("n");
  const picker = manager.getByRole("dialog", { name: "New rule" });
  await expect(picker).toBeVisible();
  await picker.getByRole("button", { name: /^Blank rule/ }).press("Enter");
  const name = manager.getByRole("textbox", { name: "Rule name" });
  await expect(name).toBeFocused();
  await expect(manager.getByRole("button", { name: "Save", exact: true })).toHaveAttribute("aria-keyshortcuts", "Control+S");
  await expect(manager.getByRole("button", { name: "Test", exact: true })).toHaveAttribute("aria-keyshortcuts", "Control+Enter");

  const code = manager.getByRole("textbox", { name: "Rule code" });
  await code.click();
  await manager.keyboard.press("ControlOrMeta+a");
  await manager.keyboard.insertText("export default () => ({ addTags: [] }); ");
  await manager.keyboard.type("// g a ? / z [ ] u");
  await expect(manager).toHaveURL(/view=rules&rule=/);
  await expect(manager.getByRole("dialog")).toHaveCount(0);
  await expect(code).toContainText("// g a ? / z [ ] u");
  await manager.keyboard.press("ControlOrMeta+Enter");
  await expect(manager.getByRole("region", { name: "Test results" }).locator(".facts")).toHaveText(/^5 checked · 5 unchanged · /);
  await expect(code).toContainText("// g a ? / z [ ] u");
  await expect(code.locator(".cm-line")).toHaveCount(1);
  await manager.keyboard.press("ControlOrMeta+s");
  await expect(manager.locator(".bar .status")).toHaveText(/^Saved · tested /);
});

test("a keyboard-only journey searches, selects, tags, files, archives, undoes, reads, and goes back without a pointer event", async ({ openManager, withStore, storedBookmarks }) => {
  await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
  const manager = await openManager();
  await manager.evaluate(() => {
    const counted = { pointer: 0 };
    Object.assign(window, { counted });
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) window.addEventListener(type, () => counted.pointer++, true);
  });
  const stored = async () => (await storedBookmarks()).find((bookmark) => bookmark.title === "Reading papers");
  await expect(search(manager)).toBeFocused();
  await manager.keyboard.type("papers");
  await expect(manager.getByRole("row")).toHaveCount(1);
  await manager.keyboard.press("ArrowDown");
  await manager.keyboard.press("Enter");
  await expect(pane(manager).getByLabel("Title")).toHaveValue("Reading papers");

  await manager.keyboard.press("t");
  await manager.keyboard.type("later");
  await manager.keyboard.press("Enter");
  await expect.poll(async () => (await stored())?.tags).toEqual(["later", "work"]);
  await manager.keyboard.press("Escape");
  await expect(grid(manager)).toBeFocused();
  await manager.keyboard.press("l");
  await manager.keyboard.type("recipes");
  await manager.keyboard.press("Enter");
  await expect.poll(async () => (await stored())?.collections.length).toBe(1);
  await manager.keyboard.press("Escape");
  await manager.keyboard.press("Escape");
  await expect(grid(manager)).toBeFocused();

  await manager.keyboard.press("Enter");
  await manager.keyboard.press("e");
  await expect.poll(async () => (await stored())?.archived).toBe(true);
  await manager.keyboard.press("z");
  await expect.poll(async () => (await stored())?.archived).toBe(false);

  await manager.keyboard.press("r");
  await expect(manager).toHaveURL(/view=read/);
  await manager.keyboard.press("u");
  await expect(manager).not.toHaveURL(/view=read/);
  await expect(pane(manager).getByLabel("Title")).toHaveValue("Reading papers");
  await expect(grid(manager)).toBeFocused();
  await expect.poll(() => active(manager)).toBe("Reading papers");
  expect(await manager.evaluate(() => (window as unknown as { counted: { pointer: number } }).counted.pointer)).toBe(0);
});

/** Presses a key that closes the popup; the popup can close before the key's release reaches it. */
async function pressClosing(popup: Page, key: string): Promise<void> {
  await Promise.all([
    popup.waitForEvent("close"),
    popup.keyboard.press(key).catch((error: unknown) => {
      if (!popup.isClosed()) throw error;
    }),
  ]);
}

test("the popup opens in its selected title, Tab reaches the actions and then the tags, Ctrl+Enter saves the typing and the notes and closes, and Delete outside a field removes with Undo", async ({ context, openPopup, pageServer, storedBookmarks }) => {
  const article = await context.newPage();
  const address = pageServer.url("article.html");
  await article.goto(address);
  const popup = await openPopup(article);
  await expectSaved(popup);
  const title = popup.getByLabel("Title");
  await expect(title).toBeFocused();
  await popup.keyboard.type("Typed title");
  for (const name of ["Star", "Copy", "Archive", "Read"]) {
    await popup.keyboard.press("Tab");
    await expect(popup.getByRole("button", { name, exact: true })).toBeFocused();
  }
  await popup.keyboard.press("Tab");
  await expect(popup.getByRole("combobox", { name: "Tags" })).toBeFocused();
  await popup.keyboard.type("keyed");
  await popup.keyboard.press("Delete");
  await pressClosing(popup, "ControlOrMeta+Enter");
  await expect.poll(async () => (await storedBookmarks()).map(({ title, tags, deleted }) => ({ title, tags, deleted }))).toEqual([{ title: "Typed title", tags: ["keyed"], deleted: false }]);

  const notes = await openPopup(article);
  await expect(notes.getByRole("status").first()).toHaveText(SAVED_BEFORE);
  await notes.getByLabel("Note").click();
  await notes.keyboard.type("Typed notesx");
  await notes.keyboard.press("ArrowLeft");
  await notes.keyboard.press("Delete");
  await pressClosing(notes, "ControlOrMeta+Enter");
  await expect.poll(async () => (await storedBookmarks()).map(({ notes, deleted }) => ({ notes, deleted }))).toEqual([{ notes: "Typed notes", deleted: false }]);

  const again = await openPopup(article);
  await expect(again.getByRole("status").first()).toHaveText(SAVED_BEFORE);
  await again.getByRole("button", { name: "More" }).click();
  await expect(again.getByRole("menuitem", { name: "Remove", exact: true })).toHaveAttribute("aria-keyshortcuts", "Delete");
  await again.getByRole("button", { name: "More" }).click();
  await expect(again.getByRole("menu")).toHaveCount(0);
  await again.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await again.keyboard.press("Delete");
  await expect(again.getByRole("status").first()).toHaveText("Removed");
  await expect.poll(async () => (await storedBookmarks())[0]?.deleted).toBe(true);
  const undo = again.getByRole("button", { name: "Undo" });
  await undo.focus();
  await again.keyboard.press("Enter");
  await expect.poll(async () => (await storedBookmarks())[0]?.deleted).toBe(false);
});

test.describe("a stray key changes nothing the user didn't aim at", () => {
  const settle = (page: Page) => page.waitForTimeout(600);
  const deleted = async (storedBookmarks: () => Promise<{ deleted: boolean; title: string }[]>) => (await storedBookmarks()).filter((bookmark) => bookmark.deleted).map((bookmark) => bookmark.title);

  test("keys on bookmarks act only from the list or the reader: a focused button, checkbox, or chip keeps them, Backspace or Delete on a chip removes its tag, and the bare page takes none", async ({ openManager, withStore, storedBookmarks }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openList(openManager, "list");
    const plan = async () => (await storedBookmarks()).find((bookmark) => bookmark.title === "Project plan");
    await manager.keyboard.press("Enter");
    await expect(pane(manager).getByLabel("Title")).toHaveValue("Project plan");

    await pane(manager).getByRole("button", { name: "Remove work" }).focus();
    await manager.keyboard.press("Backspace");
    await expect.poll(async () => (await plan())?.tags).toEqual([]);
    for (const control of [pane(manager).getByRole("button", { name: "Archive" }), pane(manager).getByRole("list", { name: "Collections" }).getByRole("button").first()]) {
      await control.focus();
      for (const key of ["Delete", "Backspace", "#", "e", "x", "t", "n", "F2", "z"]) await manager.keyboard.press(key);
    }
    await settle(manager);
    expect(await plan()).toMatchObject({ deleted: false, archived: false, tags: [], title: "Project plan" });
    expect((await plan())?.collections).toHaveLength(1);
    await expect(pane(manager).getByLabel("Title")).not.toBeFocused();

    await manager.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const address = manager.url();
    const pages = manager.context().pages().length;
    for (const key of ["Delete", "e", "x", "z", "n", "r", "o", "Shift+O"]) await manager.keyboard.press(key);
    await settle(manager);
    expect(manager.url()).toBe(address);
    expect(manager.context().pages()).toHaveLength(pages);
    expect(await plan()).toMatchObject({ deleted: false, archived: false, tags: [] });
    await expect(pane(manager).getByRole("textbox", { name: "Note" })).not.toBeFocused();

    await grid(manager).focus();
    await manager.keyboard.press("x");
    await manager.keyboard.press("j");
    await manager.keyboard.press("x");
    await selection(manager).getByRole("button", { name: "Archive" }).focus();
    await manager.keyboard.press("Delete");
    await manager.keyboard.press("Backspace");
    await settle(manager);
    expect(await deleted(storedBookmarks)).toEqual([]);
    await expect(manager.getByRole("dialog")).toHaveCount(0);
  });

  test("Delete and Backspace in the sidebar never reach the list: a collection, tag, or saved search asks to delete it, and other entries do nothing", async ({ openManager, withStore, storedBookmarks }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openList(openManager, "list");
    await manager.keyboard.press("Enter");
    await expect(pane(manager).getByLabel("Title")).toHaveValue("Project plan");
    for (const label of ["All", "Unfiled", "History"]) {
      await entry(manager, label).focus();
      await manager.keyboard.press("Delete");
      await manager.keyboard.press("Backspace");
    }
    await settle(manager);
    expect(await deleted(storedBookmarks)).toEqual([]);
    await expect(manager.getByRole("dialog")).toHaveCount(0);

    for (const [label, title] of [
      ["Recipes", "Delete Recipes?"],
      ["food", "Remove food from all bookmarks?"],
    ] as const) {
      for (const key of ["Backspace", "Delete"]) {
        await entry(manager, label).focus();
        await manager.keyboard.press(key);
        await expect(manager.getByRole("dialog", { name: title })).toBeVisible();
        await manager.keyboard.press("Escape");
        await expect(manager.getByRole("dialog")).toHaveCount(0);
      }
    }
    expect(await deleted(storedBookmarks)).toEqual([]);
  });

  test("a held key acts once, except j, k, [, and ], which move on each repeat", async ({ openManager, withStore, storedBookmarks }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openList(openManager, "list");
    const hold = async (key: string, times: number) => {
      for (let i = 0; i < times; i++) {
        await manager.keyboard.down(key);
        await manager.waitForTimeout(30);
      }
      await manager.keyboard.up(key);
    };
    await hold("Backspace", 5);
    await settle(manager);
    expect(await deleted(storedBookmarks)).toEqual(["Project plan"]);
    await hold("e", 5);
    await settle(manager);
    expect(await archived(storedBookmarks)).toEqual(["Reading papers"]);
    await hold("z", 5);
    await settle(manager);
    expect(await archived(storedBookmarks)).toEqual([]);
    expect(await deleted(storedBookmarks)).toEqual(["Project plan"]);
    await expect.poll(() => active(manager)).toBe("Sourdough bread");
    await hold("j", 3);
    await expect.poll(() => active(manager)).toBe("Loose page");
    let downloads = 0;
    manager.on("download", () => downloads++);
    await hold("d", 5);
    await expect.poll(() => downloads).toBe(1);
    await settle(manager);
    expect(downloads).toBe(1);
  });

  test("with more than one bookmark ticked, the remove keys and the palette's Remove ask first, naming the count and those not shown", async ({ openManager, withStore, storedBookmarks }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openList(openManager, "list");
    await manager.keyboard.press("x");
    await manager.keyboard.press("j");
    await manager.keyboard.press("x");
    await manager.keyboard.press("Delete");
    const ask = manager.getByRole("dialog", { name: "Remove 2 bookmarks?" });
    await expect(ask).toBeVisible();
    await manager.keyboard.press("Escape");
    await expect(ask).toHaveCount(0);
    expect(await deleted(storedBookmarks)).toEqual([]);

    await manager.keyboard.press("ControlOrMeta+k");
    await manager.getByRole("combobox", { name: "Command" }).fill("remove");
    await expect(manager.getByRole("dialog", { name: "Commands" }).getByRole("option").first()).toHaveText(/^Remove 2 bookmarks…/);
    await manager.keyboard.press("Enter");
    await expect(ask).toBeVisible();
    await manager.keyboard.press("Escape");

    await search(manager).fill("papers");
    await expect(manager.getByRole("row")).toHaveCount(1);
    await grid(manager).focus();
    await manager.keyboard.press("Backspace");
    await expect(ask).toContainText("1 of them isn't shown.");
    await ask.getByRole("button", { name: "Remove" }).click();
    await expect.poll(() => deleted(storedBookmarks)).toEqual(["Project plan", "Reading papers"]);
  });

  test("with the list focused, keys act on the highlighted row, not the bookmark the pane shows", async ({ openManager, withStore, storedBookmarks }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openList(openManager, "list");
    await manager.keyboard.press("Enter");
    await expect(pane(manager).getByLabel("Title")).toHaveValue("Project plan");
    await manager.keyboard.press("ArrowDown");
    await manager.keyboard.press("ArrowDown");
    await expect.poll(() => active(manager)).toBe("Sourdough bread");
    await manager.keyboard.press("e");
    await expect.poll(() => archived(storedBookmarks)).toEqual(["Sourdough bread"]);
    await expect(row(manager, "Sourdough bread")).toHaveCount(0);
    await expect.poll(() => active(manager)).toBe("Lentil soup");
    await manager.keyboard.press("Delete");
    await expect.poll(() => deleted(storedBookmarks)).toEqual(["Lentil soup"]);
    expect((await storedBookmarks()).find((bookmark) => bookmark.title === "Project plan")).toMatchObject({ deleted: false, archived: false });
  });

  test("single keys stay off until the settings say they are on", async ({ extensionPage, openManager, withStore, storedBookmarks }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "setSetting", key: "singleKeys", value: "off" }));
    // A first manager starts the search engine; with the settings' store held, a second one lists bookmarks before the settings arrive.
    const first = await openManager();
    await expect(row(first, "Project plan")).toBeVisible();
    await holdWrites(extensionPage, ["meta"]);
    const manager = await openManager();
    await expect(row(manager, "Project plan")).toBeVisible();
    await grid(manager).focus();
    await manager.keyboard.press("e");
    await manager.keyboard.press("Delete");
    await settle(manager);
    await releaseWrites(extensionPage);
    await manager.keyboard.press("e");
    await settle(manager);
    expect(await archived(storedBookmarks)).toEqual([]);
    expect(await deleted(storedBookmarks)).toEqual([]);
  });

  test("in the popup, Delete removes only from outside a control, the star included, and Delete or Backspace on a tag chip removes the tag", async ({ context, openPopup, pageServer, storedBookmarks }) => {
    const article = await context.newPage();
    await article.goto(pageServer.url("article.html"));
    const popup = await openPopup(article);
    await expectSaved(popup);
    const tags = popup.getByRole("combobox", { name: "Tags" });
    for (const tag of ["one", "two"]) {
      await tags.fill(tag);
      await tags.press("Enter");
    }
    await expect.poll(async () => (await storedBookmarks())[0]?.tags).toEqual(["one", "two"]);
    await popup.getByRole("button", { name: "Remove one" }).focus();
    await popup.keyboard.press("Delete");
    await expect.poll(async () => (await storedBookmarks())[0]?.tags).toEqual(["two"]);
    await popup.getByRole("button", { name: "Remove two" }).focus();
    await popup.keyboard.press("Backspace");
    await expect.poll(async () => (await storedBookmarks())[0]?.tags).toEqual([]);
    await popup.getByRole("button", { name: "Open bkmrk" }).focus();
    await popup.keyboard.press("Delete");
    await popup.getByRole("button", { name: "Star" }).focus();
    await popup.keyboard.press("Delete");
    await settle(popup);
    expect((await storedBookmarks())[0]?.deleted).toBe(false);
    await popup.keyboard.press("Enter");
    await expect.poll(async () => (await storedBookmarks())[0]?.starred).toBe(true);
    await popup.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    for (let i = 0; i < 3; i++) {
      await popup.keyboard.down("Delete");
      await popup.waitForTimeout(20);
    }
    await popup.keyboard.up("Delete");
    await expect.poll(async () => (await storedBookmarks())[0]?.deleted).toBe(true);
    await expect(popup.getByRole("status").first()).toHaveText("Removed");
  });

  test("s stars only from the list or the reader, once when held, and g s goes to Starred", async ({ openManager, withStore, storedBookmarks }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openList(openManager, "list");
    const starred = async () => (await storedBookmarks()).filter((bookmark) => bookmark.starred).map((bookmark) => bookmark.title);
    for (let i = 0; i < 4; i++) {
      await manager.keyboard.down("s");
      await manager.waitForTimeout(30);
    }
    await manager.keyboard.up("s");
    await settle(manager);
    expect(await starred()).toEqual(["Project plan"]);
    await manager.getByRole("button", { name: "Cards" }).focus();
    await manager.keyboard.press("s");
    await settle(manager);
    expect(await starred()).toEqual(["Project plan"]);
    await grid(manager).focus();
    await manager.keyboard.press("j");
    await manager.keyboard.press("r");
    await expect(manager).toHaveURL(/view=read/);
    await manager.keyboard.press("s");
    await expect.poll(starred).toEqual(["Project plan", "Reading papers"]);
    await manager.keyboard.press("u");
    await expect(grid(manager)).toBeFocused();
    await manager.keyboard.press("g");
    await manager.keyboard.press("s");
    await expect(manager).toHaveURL(/\?view=starred(&|$)/);
    await expect(manager.getByRole("row")).toHaveCount(2);
  });

  test("o with ticks opens them through Open all, asking first above 15, and the palette opens the list and sorts it", async ({ context, openManager, withStore, pageServer }) => {
    const origin = new URL(pageServer.url("article.html")).origin;
    const pages = Array.from({ length: 16 }, (_, index): SeedBookmark => ({ address: pageServer.url(`article.html?n=${index}`), title: `Page ${String(index).padStart(2, "0")}`, tags: index < 3 ? ["few"] : [], age: index }));
    await seedLibrary(withStore, { bookmarks: pages });
    const opened = () => context.pages().filter((page) => page.url().startsWith(origin));
    const closeOpened = async () => {
      for (const page of opened()) await page.close();
    };
    const manager = await openList(openManager, "list", "Page 00");
    const openAll = manager.getByRole("menu", { name: / · / }).getByRole("menuitem", { name: "Open all", exact: true });
    await listMore(manager).click();
    await expect(openAll).not.toHaveAttribute("aria-keyshortcuts");
    await manager.keyboard.press("Escape");
    await manager.keyboard.press("*");
    await manager.keyboard.press("a");
    await expect(selectedCount(manager)).toHaveText("16 selected");
    await listMore(manager).click();
    await expect(openAll).toHaveAttribute("aria-keyshortcuts", "O");
    await manager.keyboard.press("Escape");
    await expect(selection(manager).getByRole("button", { name: "Open all" })).toHaveAttribute("aria-keyshortcuts", "O");
    await grid(manager).focus();
    await manager.keyboard.press("o");
    const ask = manager.getByRole("dialog", { name: "Open 16 tabs?" });
    await expect(ask).toBeVisible();
    await manager.keyboard.press("Escape");
    await expect(ask).toHaveCount(0);
    expect(opened()).toHaveLength(0);
    await expect(selectedCount(manager)).toHaveText("16 selected");
    await grid(manager).focus();
    await manager.keyboard.press("o");
    await ask.getByRole("button", { name: "Open" }).click();
    await expect.poll(() => opened().length).toBe(16);
    await closeOpened();
    await grid(manager).focus();
    await manager.keyboard.press("Escape");
    await expect(selection(manager)).toHaveCount(0);

    const palette = manager.getByRole("dialog", { name: "Commands" });
    const field = palette.getByRole("combobox", { name: "Command" });
    const options = palette.getByRole("listbox", { name: "Commands" }).getByRole("option");
    await search(manager).fill("tag:few");
    await expect(manager.getByRole("row")).toHaveCount(3);
    await manager.keyboard.press("ControlOrMeta+k");
    await field.fill("open all");
    await expect(options.first()).toHaveText(/^Open all in the list/);
    await manager.keyboard.press("Enter");
    await expect.poll(() => opened().length).toBe(3);
    await closeOpened();

    await manager.keyboard.press("ControlOrMeta+k");
    await field.fill("sort");
    await expect(options.first()).toHaveText(/^Sort…\s*Best match$/);
    await manager.keyboard.press("Enter");
    const sorts = manager.getByRole("dialog", { name: "Sort" }).getByRole("option");
    await expect(sorts.filter({ hasText: /Current$/ })).toHaveText([/^Best match\s*Current$/]);
    await expect(sorts.filter({ hasText: /^Oldest$/ })).toHaveCount(1);
    await expect(sorts.first()).toHaveAttribute("aria-selected", "true");
    await manager.getByRole("combobox", { name: "Sort" }).fill("oldest");
    await manager.keyboard.press("Enter");
    await expect(manager).toHaveURL(/sort=oldest/);
    await expect(manager.getByRole("row").first()).toContainText("Page 02");
  });
});

test.describe("cards of mixed heights", () => {
  function mixed(i: number): SeedBookmark {
    const words = "Local first software keeps working on the train and opens at once ".repeat(1 + (i % 4)).trim();
    const age = i + 1;
    switch (i % 5) {
      case 0: {
        const address = `https://x.com/writer${i}/status/${1000 + i}`;
        return { address, title: `Post ${i}`, age, details: { type: "post", site: "x", author: { name: `Writer ${i}`, handle: `writer${i}` }, text: `Post ${i}. ${words}`, published: Date.now() - age * 86_400_000, permalink: address } };
      }
      case 1:
        return {
          address: `https://cooking.example/recipes/${i}`,
          title: `Recipe ${i}`,
          age,
          details: { type: "recipe", name: `Recipe ${i}`, yield: "4", total: { minutes: 30 + i }, ingredients: Array.from({ length: 2 + (i % 6) }, (_, n) => `Ingredient ${n + 1}`) },
        };
      case 2:
        return { address: `https://shop.example/items/${i}`, title: `Product ${i}`, age, details: { type: "product", name: `Product ${i}`, brand: "Brand", price: { text: `$${i}.00`, amount: i }, currency: "USD", availability: "in-stock" } };
      case 3:
        return { address: `https://news.example/articles/${i}`, title: `Article ${i}: ${words}`, age, details: { type: "article", headline: `Article ${i}`, authors: ["Ines Varga"], wordCount: 1200 } };
      default:
        return { address: `https://pages.example/${i}`, title: `Page ${i}`, age };
    }
  }

  async function picture(withStore: Parameters<typeof seedLibrary>[0], ids: string[], pictured: (i: number) => boolean) {
    await withStore(
      async (store, { ids, picked }) => {
        for (const [i, id] of ids.entries()) {
          if (!picked.includes(i)) continue;
          const canvas = new OffscreenCanvas(480, 300);
          const context = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
          context.fillStyle = `hsl(${(i * 37) % 360} 60% 50%)`;
          context.fillRect(0, 0, 480, 300);
          const blob = await canvas.convertToBlob({ type: "image/webp" });
          const record = await store.db.bookmarks.get(id as never);
          if (!(await store.writeImages(id as never, record?.address ?? "", { thumbnail: { blob, width: 480, height: 300, capturedAt: Date.now() } })).thumbnail) throw new Error("the thumbnail wasn't written");
        }
      },
      { ids, picked: ids.flatMap((_, i) => (pictured(i) ? [i] : [])) },
    );
  }

  const everyOther = (i: number) => i % 5 !== 0 && i % 2 === 1;

  type Card = { id: string; index: number; left: number; top: number; right: number; bottom: number };
  async function read(manager: Page) {
    await expect(manager.locator("[role=row].pending")).toHaveCount(0);
    return grid(manager).evaluate((element) => {
      const outer = element.getBoundingClientRect();
      const end = outer.top + element.clientTop + element.scrollHeight - element.scrollTop - parseFloat(getComputedStyle(element).paddingBottom);
      const cards = [...element.querySelectorAll<HTMLElement>("[role=row]")].map((row) => {
        const box = (row.querySelector(".cell") as HTMLElement).getBoundingClientRect();
        return { id: row.dataset["id"] as string, index: Number(row.getAttribute("aria-rowindex")) - 1, left: Math.round(box.left), top: Math.round(box.top), right: Math.round(box.right), bottom: Math.round(box.bottom) };
      });
      const room = Math.min(outer.bottom, end) - parseFloat(getComputedStyle(element).paddingBottom);
      return { cards, top: outer.top, bottom: Math.min(outer.bottom, end), room: Math.max(room, outer.top), active: element.getAttribute("aria-activedescendant")?.replace(/^cell-/, "") };
    });
  }

  async function clickCard(manager: Page, id: string, modifiers: ("ControlOrMeta" | "Shift")[] = []) {
    const cell = manager.locator(`[role=row][data-id="${id}"] .cell`);
    const box = await cell.boundingBox();
    if (box === null) throw new Error("the card has no box");
    await cell.click({ position: { x: box.width / 2, y: box.height - 3 }, modifiers });
  }

  async function cursorInView(manager: Page) {
    const { cards, top, bottom, active } = await read(manager);
    const card = cards.find((other) => other.id === active);
    return card !== undefined && card.top >= top - 1 && card.bottom <= bottom + 1;
  }

  for (const { width, pane: open } of [
    { width: 1280, pane: false },
    { width: 1280, pane: true },
    { width: 1000, pane: false },
  ]) {
    test(`Right and Down follow the cards as they show on the screen; scrolling leaves no gap or overlap; a refresh and a resize keep the cursor card in view (${width} pixels${open ? ", a bookmark open" : ""})`, async ({ openManager, withStore }) => {
      test.setTimeout(90_000);
      const count = 60;
      const seeded = await seedLibrary(withStore, { bookmarks: Array.from({ length: count }, (_, i) => mixed(i)) });
      await picture(withStore, seeded.bookmarks, everyOther);
      const manager = await openManager();
      await manager.setViewportSize({ width, height: 900 });
      await manager.getByRole("button", { name: "Cards" }).click();
      await expect(grid(manager)).toHaveClass(/cards/);
      await expect(grid(manager)).toHaveAttribute("aria-rowcount", String(count));
      if (open) {
        await grid(manager).focus();
        await manager.keyboard.press("Home");
        await manager.keyboard.press("Enter");
        await expect(pane(manager)).toBeVisible();
      }

      const byIndex = (cards: Card[]) => [...cards].sort((a, b) => a.index - b.index);
      const rightOf = (cards: Card[], card: Card) =>
        [...cards].filter((other) => (other.top === card.top && other.left > card.left) || other.top > card.top).sort((a, b) => a.top - b.top || a.left - b.left)[0];
      const below = (cards: Card[], card: Card) => {
        const next = Math.min(...cards.filter((other) => other.top > card.top).map((other) => other.top));
        if (!Number.isFinite(next)) return undefined;
        return cards.find((other) => other.top === next && other.left === card.left) ?? byIndex(cards).at(-1);
      };

      const first = await read(manager);
      expect(first.cards.map((card) => card.id)).toEqual(byIndex(first.cards).map((card) => card.id));
      const visual = [...first.cards].sort((a, b) => a.top - b.top || a.left - b.left);
      expect(visual.map((card) => card.index)).toEqual(byIndex(first.cards).map((card) => card.index));
      expect(byIndex(first.cards).map((card) => card.id)).toEqual(seeded.bookmarks.slice(0, first.cards.length));
      const columns = visual.filter((card) => card.top === visual[0]?.top).length;
      expect(columns).toBeGreaterThanOrEqual(width === 1280 && !open ? 4 : 2);
      const lineHeights = new Set(visual.map((card) => card.bottom - card.top));
      expect(lineHeights.size, "lines of different heights").toBeGreaterThan(1);

      const hovered = manager.locator(`[role=row][data-id="${first.cards[1]?.id}"]`);
      await expect(hovered.locator(".verbs")).toBeHidden();
      await hovered.locator(".foot").hover();
      await expect(hovered.locator(".verbs")).toBeVisible();
      expect((await read(manager)).cards).toEqual(first.cards);
      await manager.mouse.move(0, 0);

      await grid(manager).focus();
      await manager.keyboard.press("Home");
      for (let step = 0; step < count - 1; step++) {
        const { cards, active } = await read(manager);
        const from = cards.find((card) => card.id === active) as Card;
        const expected = rightOf(cards, from);
        await manager.keyboard.press("ArrowRight");
        await expect.poll(async () => (await read(manager)).active, `Right from ${from.index}`).toBe(expected?.id);
      }
      await manager.keyboard.press("ArrowRight");
      expect((await read(manager)).active).toBe(seeded.bookmarks[count - 1]);

      for (const column of [0, 1, columns - 1]) {
        await manager.keyboard.press("Home");
        for (let i = 0; i < column; i++) await manager.keyboard.press("ArrowRight");
        for (;;) {
          await expect
            .poll(async () => {
              const { cards, active } = await read(manager);
              const at = cards.find((card) => card.id === active);
              return at !== undefined && cards.some((card) => card.top > at.top || card.index === count - 1);
            })
            .toBe(true);
          const { cards, active } = await read(manager);
          const from = cards.find((card) => card.id === active) as Card;
          const expected = below(cards, from);
          await manager.keyboard.press("ArrowDown");
          if (expected === undefined) {
            expect((await read(manager)).active).toBe(from.id);
            break;
          }
          await expect.poll(async () => (await read(manager)).active, `Down from ${from.index}`).toBe(expected.id);
        }
        await manager.keyboard.press("ArrowUp");
        const { cards, active } = await read(manager);
        expect((cards.find((card) => card.id === active)?.index ?? -1) % columns).toBe(column);
      }

      for (const fraction of [0.2, 0.55, 0.9, 1, 0.4]) {
        await grid(manager).evaluate((element, fraction) => (element.scrollTop = fraction * (element.scrollHeight - element.clientHeight)), fraction);
        await expect
          .poll(async () => {
            const { cards, top, bottom } = await read(manager);
            const lines = [...new Map(byIndex(cards).map((card) => [card.top, card])).values()].sort((a, b) => a.top - b.top);
            const covered = (lines[0]?.top ?? Infinity) <= top + 1 || lines[0]?.index === 0;
            const reaches = Math.max(...cards.map((card) => card.bottom)) >= bottom - 1 || cards.some((card) => card.index === count - 1);
            const bottomOf = (line: Card) => Math.max(...cards.filter((card) => card.top === line.top).map((card) => card.bottom));
            // The cursor's card stays rendered while scrolled away, so only lines next to each other in the list count.
            const spaced = lines.every((line, i) => {
              const above = lines[i - 1];
              return above === undefined || Math.floor(line.index / columns) !== Math.floor(above.index / columns) + 1 || Math.abs(line.top - bottomOf(above) - 12) <= 1;
            });
            const apart = cards.every((a) => cards.every((b) => a === b || a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top));
            return { covered, reaches, spaced, apart };
          }, `scrolled to ${fraction}`)
          .toEqual({ covered: true, reaches: true, spaced: true, apart: true });
      }

      await grid(manager).evaluate((element) => (element.scrollTop = 0.5 * (element.scrollHeight - element.clientHeight)));
      await grid(manager).focus();
      const middle = await read(manager);
      const target = byIndex(middle.cards).find((card) => card.top >= middle.top + 12 && card.bottom <= middle.bottom - 120) as Card;
      await clickCard(manager, target.id, ["ControlOrMeta"]);
      await manager.keyboard.press("Escape");
      await expect(selection(manager)).toHaveCount(0);
      await expect.poll(async () => (await read(manager)).active).toBe(target.id);
      const scrolled = await grid(manager).evaluate(async (element) => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return element.scrollTop;
      });
      await manager.keyboard.press("s");
      await expect(manager.locator(`[role=row][data-id="${target.id}"] .foot .starred`)).toBeVisible();
      await expect.poll(async () => (await read(manager)).active).toBe(target.id);
      expect(Math.abs((await grid(manager).evaluate((element) => element.scrollTop)) - scrolled)).toBeLessThanOrEqual(1);

      for (const next of [width - 80, width - 320, width - 580, width]) {
        await manager.setViewportSize({ width: next, height: 900 });
        await expect.poll(() => cursorInView(manager), `at ${next} pixels`).toBe(true);
        expect((await read(manager)).active).toBe(target.id);
      }
    });
  }

  test("the cards settle and stay still with a bookmark open and the cursor's card taller than the view", async ({ openManager, withStore }) => {
    const count = 80;
    const seeded = await seedLibrary(withStore, { bookmarks: Array.from({ length: count }, (_, i) => mixed(i)) });
    await picture(withStore, seeded.bookmarks, (i) => i === 0 || everyOther(i));
    const manager = await openManager();
    await manager.setViewportSize({ width: 1280, height: 320 });
    await manager.getByRole("button", { name: "Cards" }).click();
    await expect(grid(manager)).toHaveAttribute("aria-rowcount", String(count));
    await grid(manager).focus();
    await manager.keyboard.press("Home");
    await manager.keyboard.press("Enter");
    await expect(pane(manager)).toBeVisible();
    await grid(manager).focus();

    const still = (frames: number) =>
      grid(manager).evaluate(async (element, frames) => {
        const boxes = () =>
          `${element.scrollTop} ${[...element.querySelectorAll<HTMLElement>("[role=row]")]
            .map((row) => {
              const box = (row.querySelector(".cell") as HTMLElement).getBoundingClientRect();
              return `${row.dataset["id"]}:${box.top},${box.height}`;
            })
            .join(" ")}`;
        let scrolls = 0;
        const counted = () => scrolls++;
        element.addEventListener("scroll", counted);
        const first = boxes();
        let same = true;
        for (let frame = 0; frame < frames && same; frame++) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          same = boxes() === first;
        }
        element.removeEventListener("scroll", counted);
        return same && scrolls === 0;
      }, frames);

    const tall = async () => {
      const { cards, top, room, active } = await read(manager);
      const card = cards.find((other) => other.id === active);
      return card !== undefined && card.bottom - card.top > room - top;
    };
    await expect.poll(tall, "the cursor's card is taller than the view").toBe(true);

    for (const keys of [[], ["ArrowRight"], ["ArrowDown", "ArrowDown"], ["PageDown"], ["End"], ["PageUp", "PageUp"], ["Home"]]) {
      for (const key of keys) await manager.keyboard.press(key);
      await expect.poll(() => still(10), `settles after ${keys.join(", ") || "opening"}`).toBe(true);
      expect(await still(120), `stays still after ${keys.join(", ") || "opening"}`).toBe(true);
    }
  });

  test("End over cards not yet laid out shows the last card whole, and a key that acts on the cursor's card brings it into view first", async ({ openManager, withStore }) => {
    const count = 120;
    const seeded = await seedLibrary(withStore, { bookmarks: Array.from({ length: count }, (_, i) => mixed(i)) });
    await picture(withStore, seeded.bookmarks, everyOther);
    const manager = await openManager();
    await manager.setViewportSize({ width: 1280, height: 900 });
    await manager.getByRole("button", { name: "Cards" }).click();
    await expect(grid(manager)).toHaveAttribute("aria-rowcount", String(count));
    await grid(manager).focus();
    await manager.keyboard.press("Home");
    for (const key of ["ArrowRight", "ArrowDown", "ArrowRight", "PageDown", "PageDown", "PageUp", "End"]) await manager.keyboard.press(key);
    await expect.poll(async () => (await read(manager)).active).toBe(seeded.bookmarks[count - 1]);
    await expect.poll(() => cursorInView(manager), "after End").toBe(true);
    await manager.waitForTimeout(500);
    expect(await cursorInView(manager)).toBe(true);

    await grid(manager).evaluate((element) => (element.scrollTop = 0));
    await expect.poll(() => cursorInView(manager)).toBe(false);
    await manager.keyboard.press("s");
    await expect.poll(() => cursorInView(manager), "after s").toBe(true);
    await expect(manager.locator(`[role=row][data-id="${seeded.bookmarks[count - 1]}"] .foot .starred`)).toBeVisible();
  });

  test("cards in view stay where they are while the cards around them take their heights, and a pointer resting on a verb stays on it", async ({ openManager, withStore }) => {
    test.setTimeout(180_000);
    const count = 2_000;
    const seeded = await seedLibrary(withStore, { bookmarks: Array.from({ length: count }, (_, i) => mixed(i)) });
    await picture(withStore, seeded.bookmarks, (i) => i % 10 === 3 || i % 10 === 7);
    const manager = await openManager();
    await manager.setViewportSize({ width: 1280, height: 900 });
    await manager.getByRole("button", { name: "Cards" }).click();
    await expect(grid(manager)).toHaveAttribute("aria-rowcount", String(count));
    await grid(manager).focus();
    await manager.keyboard.press("End");
    await expect.poll(() => cursorInView(manager)).toBe(true);
    await grid(manager).evaluate((element) => element.blur());

    const whole = async () => {
      const { cards, top, room } = await read(manager);
      return new Map(cards.filter((card) => card.top >= top && card.bottom <= room).map((card) => [card.id, card.top]));
    };
    const box = await grid(manager).boundingBox();
    if (box === null) throw new Error("the grid has no box");
    await manager.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let step = 0; step < 24; step++) {
      const before = await grid(manager).evaluate((element) => element.scrollTop);
      await manager.mouse.wheel(0, -600);
      await expect.poll(() => grid(manager).evaluate((element) => element.scrollTop)).not.toBe(before);
      await grid(manager).evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const shown = await whole();
      expect(shown.size, `cards in view after step ${step}`).toBeGreaterThan(0);
      await manager.waitForTimeout(600);
      const later = await whole();
      for (const [id, top] of shown) if (later.has(id)) expect(later.get(id), `card ${seeded.bookmarks.indexOf(id)} after step ${step}`).toBe(top);

      if (step % 4 !== 3) continue;
      const id = [...later.keys()][Math.floor(later.size / 2)] as string;
      const card = manager.locator(`[role=row][data-id="${id}"]`);
      await card.locator(".foot").hover();
      const archive = card.getByRole("button", { name: "Archive" });
      await expect(archive).toBeVisible();
      const at = await archive.boundingBox();
      if (at === null) throw new Error("the verb has no box");
      await manager.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
      await manager.waitForTimeout(600);
      const under = await manager.evaluate(({ x, y }) => {
        const element = document.elementFromPoint(x, y);
        return { id: element?.closest<HTMLElement>("[data-id]")?.dataset["id"], label: element?.closest("button")?.getAttribute("aria-label") };
      }, { x: at.x + at.width / 2, y: at.y + at.height / 2 });
      expect(under, `the pointer after step ${step}`).toEqual({ id, label: "Archive" });
      await manager.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    }
  });
});
