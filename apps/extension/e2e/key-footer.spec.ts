import type { Locator, Page } from "@playwright/test";
import { type ChromeApi, expect, test } from "./fixtures.ts";
import { seedLibrary, type SeedBookmark } from "./library.ts";

declare const chrome: ChromeApi;

const BOOKMARKS: SeedBookmark[] = [
  { address: "https://example.com/plan", title: "Project plan", tags: ["work"], collections: ["Work"], age: 1, text: "The plan for the project" },
  { address: "https://example.com/papers", title: "Reading papers", tags: ["work"], age: 2 },
  { address: "https://example.com/bread", title: "Sourdough bread", tags: ["food"], age: 3 },
];
const COLLECTIONS = [{ name: "Work" }];

const grid = (page: Page) => page.getByRole("grid", { name: "Bookmarks" });
const footer = (page: Page) => page.locator(".key-footer");
const pair = (page: Page, label: string): Locator => footer(page).locator("button.pair").filter({ hasText: new RegExp(`${label}$`) });

async function pairs(page: Page): Promise<string[]> {
  return footer(page)
    .locator(".pair")
    .evaluateAll((elements) => elements.map((element) => (element as HTMLElement).innerText.replace(/\s+/g, " ").trim()));
}

async function active(page: Page): Promise<string | undefined> {
  return grid(page).evaluate((element) => {
    const cell = element.getAttribute("aria-activedescendant");
    return cell === null ? undefined : (document.getElementById(cell)?.querySelector(".title")?.textContent ?? undefined);
  });
}

async function openList(openManager: () => Promise<Page>): Promise<Page> {
  const manager = await openManager();
  await expect(manager.getByRole("row").filter({ hasText: "Project plan" })).toBeVisible();
  await manager.getByRole("combobox", { name: "Search bookmarks" }).press("ArrowDown");
  await expect(grid(manager)).toBeFocused();
  await expect.poll(() => active(manager)).toBe("Project plan");
  return manager;
}

test("the key footer shows the keys that work where focus is: the list, a bookmark, the ticks, and a dialog", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
  const manager = await openList(openManager);
  await expect.poll(() => pairs(manager)).toEqual(["J Next", "K Previous", "↵ Details", "X Select", "/ Search", "G Go to", "Ctrl Z Undo", "? Keys"]);

  await manager.keyboard.press("Enter");
  await expect(manager.getByRole("region", { name: "Bookmark" })).toBeVisible();
  await expect(grid(manager)).toBeFocused();
  await expect
    .poll(() => pairs(manager))
    .toEqual(["O Open", "S Star", "T Tag", "L Collection", "C Copy", "E Archive", "R Read", "N Note", "X Select", "Ctrl K All", "Ctrl Z Undo", "? Keys"]);

  await manager.getByRole("region", { name: "Bookmark" }).getByRole("textbox", { name: "Title" }).focus();
  await expect.poll(() => pairs(manager)).toEqual(["Ctrl K All"]);

  await grid(manager).focus();
  await manager.keyboard.press("ArrowDown");
  await manager.keyboard.press("x");
  await expect(manager.getByRole("region", { name: "Selection" })).toBeVisible();
  await expect.poll(() => pairs(manager)).toEqual(["C Copy", "Shift C Options", "D Download", "T Tag", "L Collection", "S Star", "E Archive", "# Remove", "Esc Clear", "Ctrl Z Undo", "? Keys"]);

  await manager.getByRole("button", { name: "New collection" }).click();
  const dialog = manager.getByRole("dialog", { name: "New collection" });
  await expect(dialog).toBeVisible();
  await expect.poll(() => pairs(manager)).toEqual(["↵ Create", "Esc Cancel"]);
  await expect(footer(manager).locator("button")).toHaveCount(0);
  const strip = manager.locator(".key-footer.raised");
  await expect(strip).toBeVisible();
  expect(await strip.evaluate((element) => element.matches(":popover-open"))).toBe(true);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(strip).toHaveCount(0);

  await manager.getByRole("treeitem", { name: /^Work/ }).click({ button: "right" });
  await expect(manager.getByRole("menu", { name: "Work" })).toBeVisible();
  await expect.poll(() => pairs(manager)).toEqual(["↑ ↓ Move", "↵ Run", "Esc Close"]);
  await expect(footer(manager).locator("button")).toHaveCount(0);
  await manager.keyboard.press("Escape");
  await expect(manager.getByRole("menu")).toHaveCount(0);

  await grid(manager).focus();
  await manager.keyboard.press("g");
  await expect(footer(manager).locator(".pending")).toHaveText("G then…");
  await manager.keyboard.press("Escape");
  await expect(footer(manager).locator(".pending")).toHaveText("");
});

test("a click on a footer key runs its action where focus is, as the key does", async ({ openManager, withStore, storedBookmarks }) => {
  await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
  const manager = await openList(openManager);

  await pair(manager, "Next").click();
  await expect.poll(() => active(manager)).toBe("Reading papers");
  await expect(grid(manager)).toBeFocused();
  await pair(manager, "Previous").click();
  await expect.poll(() => active(manager)).toBe("Project plan");

  await pair(manager, "Details").click();
  await expect(manager.getByRole("region", { name: "Bookmark" }).getByRole("textbox", { name: "Title" })).toHaveValue("Project plan");
  await expect(grid(manager)).toBeFocused();
  await pair(manager, "Star").click();
  await expect.poll(async () => (await storedBookmarks()).find((bookmark) => bookmark.title === "Project plan")?.starred).toBe(true);

  await manager.keyboard.press("ArrowDown");
  await pair(manager, "Select").click();
  await expect(manager.getByRole("region", { name: "Selection" })).toBeVisible();
  await expect(manager.getByRole("checkbox", { name: "Select", checked: true })).toHaveCount(2);
  await pair(manager, "Clear").click();
  await expect(manager.getByRole("region", { name: "Selection" })).toHaveCount(0);

  await pair(manager, "Undo").click();
  await expect.poll(async () => (await storedBookmarks()).find((bookmark) => bookmark.title === "Project plan")?.starred).toBe(false);

  await pair(manager, "Go to").click();
  await expect(footer(manager).locator(".pending")).toHaveText("G then…");
  await manager.keyboard.press("e");
  await expect(manager.getByRole("treeitem", { name: /^Archive/ })).toHaveAttribute("aria-selected", "true");

  await pair(manager, "Keys").click();
  await expect(manager.getByRole("dialog", { name: "Keys" })).toBeVisible();
});

test("a double click on a footer key acts twice only for a key that repeats when held", async ({ openManager, withStore, storedBookmarks }) => {
  await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
  const manager = await openList(openManager);

  await pair(manager, "Next").dblclick();
  await expect.poll(() => active(manager)).toBe("Sourdough bread");
  await pair(manager, "Previous").dblclick();
  await expect.poll(() => active(manager)).toBe("Project plan");

  await manager.keyboard.press("Enter");
  await expect(manager.getByRole("region", { name: "Bookmark" })).toBeVisible();
  await pair(manager, "Archive").dblclick();
  await expect.poll(async () => (await storedBookmarks()).filter((bookmark) => bookmark.archived).map((bookmark) => bookmark.title)).toEqual(["Project plan"]);
  await expect(manager.getByRole("row").filter({ hasText: "Reading papers" })).toBeVisible();
  expect((await storedBookmarks()).find((bookmark) => bookmark.title === "Reading papers")?.archived).toBe(false);
});

test("below 480 pixels the footer hides its pairs and still shows and announces a sequence's first key", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
  const manager = await openList(openManager);
  await manager.setViewportSize({ width: 390, height: 800 });
  await expect(footer(manager).locator(".pair").first()).toBeHidden();
  await expect(footer(manager).locator(".pending")).toHaveAttribute("aria-live", "polite");
  await manager.keyboard.press("g");
  await expect(footer(manager).locator(".pending")).toBeVisible();
  await expect(footer(manager).locator(".pending")).toHaveText("G then…");
  await expect(footer(manager).locator(".pending")).toBeInViewport({ ratio: 1 });
  await manager.keyboard.press("Escape");
  await expect(footer(manager).locator(".pending")).toHaveText("");
});

test("with single-key shortcuts off, the footer shows only keys with a modifier, the arrows, Enter, Space, and Escape", async ({ openManager, withStore, extensionPage }) => {
  await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
  await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "setSetting", key: "singleKeys", value: "off" }));
  const manager = await openList(openManager);
  await expect.poll(() => pairs(manager)).toEqual(["↵ Details", "Space Select", "Ctrl Z Undo"]);

  await manager.keyboard.press("Enter");
  await expect(manager.getByRole("region", { name: "Bookmark" })).toBeVisible();
  await expect.poll(() => pairs(manager)).toEqual(["Space Select", "Ctrl K All", "Ctrl Z Undo"]);
  await manager.keyboard.press("ArrowDown");
  await pair(manager, "Select").click();
  await expect(manager.getByRole("region", { name: "Selection" })).toBeVisible();
  await expect.poll(() => pairs(manager)).toEqual(["Esc Clear", "Ctrl Z Undo"]);
});
