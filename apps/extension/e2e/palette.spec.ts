import type { Locator, Page } from "@playwright/test";
import { type ChromeApi, expect, test } from "./fixtures.ts";
import { seedLibrary, type SeedBookmark } from "./library.ts";

declare const chrome: ChromeApi;

const BOOKMARKS: SeedBookmark[] = [
  { address: "https://example.com/plan", title: "Project plan", tags: ["work"], age: 1 },
  { address: "https://example.com/papers", title: "Reading papers", tags: ["work"], age: 2 },
  { address: "https://example.com/bread", title: "Sourdough bread", tags: ["food"], age: 3 },
];

const grid = (page: Page) => page.getByRole("grid", { name: "Bookmarks" });
const search = (page: Page) => page.getByRole("combobox", { name: "Search bookmarks" });
const commands = (page: Page) => page.getByRole("dialog", { name: "Commands" });
const field = (page: Page) => page.locator(".palette input[role=combobox]");
const options = (page: Page) => page.locator(".palette [role=option]");
const highlighted = (page: Page) => page.locator(".palette [role=option][aria-selected=true]");
const toast = (page: Page) => page.locator(".toast-text");

function row(page: Page, title: string): Locator {
  return page.getByRole("row").filter({ has: page.locator(".title", { hasText: new RegExp(`^${title}$`) }) });
}

/**
 * Waits until the list's highlight leaves the cell `from`, onto a row the list shows or none. A removed row can stay
 * in the list, highlighted, after its bookmark leaves the view.
 */
async function highlightMoved(page: Page, from: string | null): Promise<void> {
  await expect
    .poll(() =>
      grid(page).evaluate((list, left) => {
        const active = list.getAttribute("aria-activedescendant");
        return active === null || (active !== left && document.getElementById(active) !== null);
      }, from),
    )
    .toBe(true);
}

async function openList(openManager: () => Promise<Page>, first: string): Promise<Page> {
  const manager = await openManager();
  await expect(row(manager, first)).toBeVisible();
  await search(manager).focus();
  await search(manager).press("ArrowDown");
  await expect(grid(manager)).toBeFocused();
  return manager;
}

/** Unlike the `g` sequences, this has no time limit between keys, which a page of thousands of entries can exceed. */
async function openSubList(page: Page, command: string): Promise<void> {
  await page.keyboard.press("ControlOrMeta+k");
  await field(page).fill(command);
  await page.keyboard.press("Enter");
}

test("the palette's default highlight neither removes nor writes, and a destructive command ranks below an equal match", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openList(openManager, "Project plan");

  await manager.keyboard.press("ControlOrMeta+k");
  await expect(highlighted(manager)).toHaveText(/^Open\s*O$/);
  await field(manager).fill("re");
  await expect(highlighted(manager)).not.toHaveText(/^Remove/);
  const target = manager.getByRole("group", { name: "This bookmark: Project plan" }).getByRole("option");
  const labels = (await target.allTextContents()).map((text) => text.replace(/\s*[A-Z#]?$/, ""));
  expect(labels.indexOf("Remove")).toBeGreaterThan(labels.indexOf("Read"));
  expect(labels.indexOf("Remove")).toBeGreaterThan(labels.indexOf("Edit title"));
  await field(manager).fill("remove");
  await expect(highlighted(manager)).toHaveText(/^Remove\s*#$/);
  await field(manager).fill("s");
  await expect(highlighted(manager)).not.toHaveText(/^Star/);
  await field(manager).fill("archive");
  await expect(highlighted(manager)).toHaveText(/^Archive\s*Go to/);
  await expect(target.filter({ hasText: /^Archive/ })).toHaveText(/^Archive\s*This bookmark/);
  await manager.keyboard.press("Escape");
  await expect(commands(manager)).toHaveCount(0);

  await manager.keyboard.press("x");
  await manager.keyboard.press("j");
  await manager.keyboard.press("x");
  await manager.keyboard.press("ControlOrMeta+k");
  await expect(manager.locator(".palette .field .chip")).toHaveText("2 selected");
  await expect(manager.locator(".palette [role=group]").first()).toHaveAccessibleName("2 selected");
  await expect(options(manager).first()).toHaveText(/^Open all/);
  await expect(highlighted(manager)).toHaveText(/^Tags…\s*T$/);
  await manager.keyboard.press("Escape");

  await search(manager).fill("papers");
  await expect(manager.getByRole("row")).toHaveCount(1);
  await manager.keyboard.press("ControlOrMeta+k");
  await expect(manager.locator(".palette .field .chip")).toHaveText("2 selected · 1 not shown");
  await expect(manager.locator(".palette [role=group]").first()).toHaveAccessibleName("2 selected · 1 not shown");
});

test("a command does nothing when the bookmark in focus changed while the palette was open, and a held Enter runs once", async ({ openManager, withStore, storedBookmarks }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openList(openManager, "Project plan");
  await manager.keyboard.press("ControlOrMeta+k");
  await expect(manager.locator(".palette .field .chip")).toHaveText("Project plan");

  const highlight = await grid(manager).getAttribute("aria-activedescendant");
  expect(highlight).toMatch(/^cell-/);
  const other = await openList(openManager, "Project plan");
  await other.keyboard.press("#");
  await expect(row(manager, "Project plan")).toHaveCount(0);
  await highlightMoved(manager, highlight);
  await manager.bringToFront();
  await field(manager).fill("star");
  await expect(highlighted(manager)).toHaveText(/^Star\s*S$/);
  await manager.keyboard.press("Enter");
  await expect(toast(manager)).toHaveText("Nothing ran. The bookmark in focus changed");
  expect((await storedBookmarks()).filter((bookmark) => bookmark.starred)).toEqual([]);

  await grid(manager).focus();
  await manager.keyboard.press("ControlOrMeta+k");
  await field(manager).fill("star");
  await expect(highlighted(manager)).toHaveText(/^Star\s*S$/);
  for (let i = 0; i < 4; i++) await manager.keyboard.down("Enter");
  await manager.keyboard.up("Enter");
  await expect(commands(manager)).toHaveCount(0);
  await expect.poll(async () => (await storedBookmarks()).filter((bookmark) => bookmark.starred).map((bookmark) => bookmark.title)).toEqual(["Reading papers"]);
  await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(0);
  await expect(grid(manager)).toBeFocused();
});

test("a rule chosen in Run rule… does nothing when the bookmark in focus changed since the palette opened", async ({ openManager, withStore, extensionPage, storedBookmarks }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const created = (await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "ruleCreate", name: "Tag it", code: "export default () => ({ addTags: ['ran'] })", permissions: [] }))) as { ok: boolean };
  expect(created.ok).toBe(true);
  const manager = await openList(openManager, "Project plan");
  await manager.keyboard.press("ControlOrMeta+k");
  await field(manager).fill("run rule…");
  await expect(highlighted(manager)).toHaveText(/^Run rule…/);
  await manager.keyboard.press("Enter");
  const rules = manager.getByRole("dialog", { name: "Run rule · this bookmark" });
  await expect(rules.getByRole("option")).toHaveText([/^Tag it/]);

  const highlight = await grid(manager).getAttribute("aria-activedescendant");
  expect(highlight).toMatch(/^cell-/);
  const other = await openList(openManager, "Project plan");
  await other.keyboard.press("#");
  await expect(row(manager, "Project plan")).toHaveCount(0);
  await highlightMoved(manager, highlight);
  await manager.bringToFront();
  await manager.keyboard.press("Enter");
  await expect(toast(manager)).toHaveText("Nothing ran. The bookmark in focus changed");
  expect((await storedBookmarks()).filter((bookmark) => bookmark.tags.includes("ran"))).toEqual([]);
});

test("a sub-list goes back to the commands on Backspace in its empty field and on Escape, and Escape there closes the palette and gives focus back", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { collections: [{ name: "Work" }, { name: "Home" }], bookmarks: BOOKMARKS });
  const manager = await openList(openManager, "Project plan");
  await manager.keyboard.press("ControlOrMeta+k");
  await field(manager).fill("collection…");
  await expect(highlighted(manager)).toHaveText(/^Collection…/);
  await manager.keyboard.press("Enter");
  const list = manager.getByRole("dialog", { name: "Go to collection" });
  await expect(list.getByRole("option")).toHaveCount(2);
  await expect(list.locator(".foot")).toHaveText(/Backspace\s*Back\s*Esc\s*Back/);

  await manager.keyboard.type("w");
  await expect(list.getByRole("option")).toHaveText([/^Work/]);
  await manager.keyboard.press("Backspace");
  await expect(list).toBeVisible();
  await manager.keyboard.press("Backspace");
  await expect(commands(manager)).toBeVisible();
  await expect(highlighted(manager)).toHaveText(/^Collection…/);

  await manager.keyboard.press("Enter");
  await expect(list).toBeVisible();
  await manager.keyboard.press("Escape");
  await expect(commands(manager)).toBeVisible();
  await expect(highlighted(manager)).toHaveText(/^Collection…/);
  await manager.keyboard.press("Escape");
  await expect(manager.locator(".palette")).toHaveCount(0);
  await expect(grid(manager)).toBeFocused();
});

test("the open palette's counts and lists follow a write made while it is open", async ({ openManager, withStore, extensionPage }) => {
  const { bookmarks } = await seedLibrary(withStore, { collections: [{ name: "Work" }], bookmarks: BOOKMARKS.map((bookmark) => (bookmark.title === "Project plan" ? { ...bookmark, collections: ["Work"] } : bookmark)) });
  const manager = await openList(openManager, "Project plan");
  const archive = (id: string | undefined) => extensionPage.evaluate((message) => chrome.runtime.sendMessage(message), { type: "bulk", ids: [id], action: { type: "archive" } });
  const all = commands(manager).getByRole("group", { name: "Go to" }).getByRole("option", { name: /^All/ });
  const here = commands(manager).getByRole("group", { name: "Select" }).getByRole("option", { name: /^All/ });

  await manager.keyboard.press("ControlOrMeta+k");
  await expect(all).toHaveText(/^All\s*3/);
  await expect(here).toHaveText(/^All 3 here/);
  expect(await archive(bookmarks[2])).toMatchObject({ ok: true });
  await expect(all).toHaveText(/^All\s*2/);
  await expect(here).toHaveText(/^All 2 here/);
  await manager.keyboard.press("Escape");

  await manager.keyboard.press("ControlOrMeta+k");
  await field(manager).fill("collection…");
  await manager.keyboard.press("Enter");
  const collections = manager.getByRole("dialog", { name: "Go to collection" }).getByRole("option");
  await expect(collections).toHaveText([/^Work\s*1$/]);
  expect(await archive(bookmarks[0])).toMatchObject({ ok: true });
  await expect(collections).toHaveText([/^Work\s*0$/]);
  await manager.keyboard.press("Escape");
  await field(manager).fill("tag…");
  await manager.keyboard.press("Enter");
  const tags = manager.getByRole("dialog", { name: "Go to tag" }).getByRole("option");
  await expect(tags).toHaveText([/^work\s*1$/, /^food\s*0$/]);
  expect(await archive(bookmarks[1])).toMatchObject({ ok: true });
  await expect(tags).toHaveText([/^work\s*0$/, /^food\s*0$/]);
});

test("an input method's Enter runs nothing, and keys typed into the field are text", async ({ openManager, withStore, storedBookmarks }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openList(openManager, "Project plan");
  await manager.keyboard.press("ControlOrMeta+k");
  await field(manager).fill("arch");
  await field(manager).evaluate((element) => {
    for (const init of [{ key: "Enter", isComposing: true }, { key: "Process", keyCode: 229 }, { key: "Enter", keyCode: 229 }]) element.dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true }));
  });
  await expect(commands(manager)).toBeVisible();
  await field(manager).fill("");
  await manager.keyboard.type("e#xsz?");
  await expect(field(manager)).toHaveValue("e#xsz?");
  await expect(manager.getByRole("dialog", { name: "Keys" })).toHaveCount(0);
  const stored = await storedBookmarks();
  expect(stored.filter((bookmark) => bookmark.archived || bookmark.starred || bookmark.deleted)).toEqual([]);
});

test("sub-lists of 5,000 collections and 5,000 tags render 50 rows and count the rest, and names show as text", { tag: "@heavy" }, async ({ openManager, withStore }) => {
  test.setTimeout(240_000);
  const names = Array.from({ length: 5000 }, (_, i) => `Folder ${String(i).padStart(4, "0")}`);
  const hostile = ["<img src=x onerror=window.hacked=1>", "שלום world", `Long ${"name ".repeat(37)}end`];
  const tags = Array.from({ length: 5000 }, (_, i) => `t${String(i).padStart(4, "0")}`);
  await seedLibrary(withStore, {
    collections: [...hostile, ...names].map((name) => ({ name })),
    bookmarks: [
      ...Array.from({ length: 100 }, (_, i): SeedBookmark => ({ address: `https://example.com/${i}`, title: `Page ${i}`, tags: tags.slice(i * 50, i * 50 + 50), age: i + 1 })),
      { address: "https://example.com/hostile", title: "<b>Bold</b> ‮evil", tags: ["<script>x</script>"], collections: hostile, age: 0 },
    ],
  });
  const manager = await openList(openManager, "<b>Bold</b> ‮evil");

  await manager.keyboard.press("ControlOrMeta+k");
  const chip = manager.locator(".palette .field .chip-text");
  await expect(chip).toHaveText("<b>Bold</b> ‮evil");
  await expect(chip).toHaveAttribute("dir", "auto");
  await manager.keyboard.press("Escape");

  await openSubList(manager, "collection…");
  const collections = manager.getByRole("dialog", { name: "Go to collection" });
  await expect(collections.getByRole("option")).toHaveCount(50);
  await expect(collections.locator("[role=option]")).toHaveCount(50);
  await expect(collections.getByText("4,953 more. Type to narrow the list.")).toBeVisible();
  await manager.keyboard.type("folder 4999");
  await expect(collections.getByRole("option").first()).toHaveText(/^Folder 4999/);
  await expect(collections.getByText(/more\. Type to narrow the list\./)).toHaveCount(0);
  await manager.locator(".palette input").fill("img src");
  const markup = collections.getByRole("option").first();
  await expect(markup).toHaveText(/^<img src=x onerror=window\.hacked=1>/);
  await expect(collections.locator("img")).toHaveCount(0);
  await manager.locator(".palette input").fill("long name");
  const long = collections.getByRole("option").first();
  const [rowBox, listBox] = await Promise.all([long.boundingBox(), collections.locator("[role=listbox]").boundingBox()]);
  if (rowBox === null || listBox === null) throw new Error("the long name's row or the list has no box");
  expect(rowBox.x + rowBox.width).toBeLessThanOrEqual(listBox.x + listBox.width + 1);
  await manager.locator(".palette input").fill("שלום");
  await expect(collections.getByRole("option").first().locator(".label")).toHaveAttribute("dir", "auto");
  await manager.keyboard.press("Escape");
  await manager.keyboard.press("Escape");
  await expect(manager.locator(".palette")).toHaveCount(0);

  await grid(manager).focus();
  await openSubList(manager, "tag…");
  const tagList = manager.getByRole("dialog", { name: "Go to tag" });
  await expect(tagList.locator("[role=option]")).toHaveCount(50);
  await expect(tagList.getByText("4,951 more. Type to narrow the list.")).toBeVisible();
  await manager.locator(".palette input").fill("script");
  await expect(tagList.getByRole("option")).toHaveText([/^<script>x<\/script>/]);
  expect(await manager.evaluate(() => (window as { hacked?: number }).hacked)).toBeUndefined();
});
