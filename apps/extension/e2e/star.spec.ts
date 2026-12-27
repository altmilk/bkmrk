import type { Locator, Page } from "@playwright/test";
import { expect, expectSaved, selectionBar, test } from "./fixtures.ts";
import { seedLibrary, type SeedBookmark } from "./library.ts";

const BOOKMARKS: SeedBookmark[] = [
  { address: "https://example.com/plan", title: "Project plan", tags: ["work"], age: 5 },
  { address: "https://example.com/soup", title: "Lentil soup", tags: ["recipe"], starred: true, age: 4 },
  { address: "https://example.com/old", title: "Old roadmap", tags: ["work"], archived: true, starred: true, age: 3 },
  { address: "https://example.com/bread", title: "Sourdough bread", tags: ["recipe"], age: 2 },
  { address: "https://example.com/loose", title: "Loose page", age: 1 },
];

const toast = (page: Page) => page.locator(".toast-text");
const bar = (page: Page) => page.getByRole("group", { name: "Last change" });
const search = (manager: Page) => manager.getByRole("combobox", { name: "Search bookmarks" });

function row(manager: Page, title: string): Locator {
  return manager.getByRole("row").filter({ has: manager.locator(".title", { hasText: new RegExp(`^${title}$`) }) });
}

function item(manager: Page, label: string): Locator {
  return manager.getByRole("treeitem").filter({ has: manager.locator(".label", { hasText: new RegExp(`^${label}$`) }) });
}

function titles(manager: Page): Promise<string[]> {
  return manager.getByRole("row").evaluateAll((rows) =>
    rows
      .map((row) => ({ index: Number(row.getAttribute("aria-rowindex")), title: row.querySelector(".title")?.textContent ?? "" }))
      .sort((a, b) => a.index - b.index)
      .map((row) => row.title),
  );
}

test("stars from a row, the pane, the s key, and the bulk pane, with undo, History, the Starred view, and is:starred", async ({ openManager, withStore, storedBookmarks, storedLog }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const starredOf = async (title: string) => (await storedBookmarks()).find((bookmark) => bookmark.title === title)?.starred;
  const manager = await openManager();
  await expect.poll(() => titles(manager)).toEqual(["Loose page", "Sourdough bread", "Lentil soup", "Project plan"]);
  await expect(item(manager, "Starred").locator(".count")).toHaveText("1");

  const loose = row(manager, "Loose page").getByRole("button", { name: "Star" });
  await manager.locator("h1").hover();
  await expect(loose).toBeHidden();
  await expect(row(manager, "Lentil soup").locator(".starred")).toBeVisible();
  await expect(row(manager, "Loose page").locator(".starred")).toHaveCount(0);
  await expect(row(manager, "Lentil soup").locator(".verb.star")).toHaveAttribute("aria-pressed", "true");
  await row(manager, "Loose page").hover();
  await expect(loose).toBeVisible();
  await expect(loose).toHaveAttribute("aria-pressed", "false");
  await loose.click();
  await expect(toast(manager)).toHaveText("Starred “Loose page”");
  await expect.poll(() => starredOf("Loose page")).toBe(true);
  await expect(loose).toHaveAttribute("aria-pressed", "true");
  await expect(row(manager, "Loose page").locator(".starred")).toBeVisible();
  await expect(item(manager, "Starred").locator(".count")).toHaveText("2");
  await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(0);

  await bar(manager).getByRole("button", { name: "Undo" }).click();
  await expect(toast(manager)).toHaveText("Undid: Starred “Loose page”");
  await expect.poll(() => starredOf("Loose page")).toBe(false);
  await expect(item(manager, "Starred").locator(".count")).toHaveText("1");

  await row(manager, "Project plan").click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const paneStar = pane.getByRole("button", { name: "Star" });
  const grid = manager.getByRole("grid", { name: "Bookmarks" });
  await expect(grid).toBeFocused();
  await expect(paneStar).toHaveAttribute("aria-pressed", "false");
  await expect(paneStar).toHaveAttribute("aria-keyshortcuts", "S");
  await manager.keyboard.press("s");
  await expect(toast(manager)).toHaveText("Starred “Project plan”");
  await expect.poll(() => starredOf("Project plan")).toBe(true);
  await expect(paneStar).toHaveAttribute("aria-pressed", "true");
  await paneStar.click();
  await expect(toast(manager)).toHaveText("Unstarred “Project plan”");
  await expect.poll(() => starredOf("Project plan")).toBe(false);
  await manager.keyboard.press("s");
  await manager.waitForTimeout(300);
  expect(await starredOf("Project plan")).toBe(false);
  await grid.focus();
  await manager.keyboard.down("s");
  await manager.keyboard.down("s");
  await manager.keyboard.down("s");
  await manager.keyboard.up("s");
  await expect(toast(manager)).toHaveText("Starred “Project plan”");
  await manager.waitForTimeout(500);
  expect(await starredOf("Project plan")).toBe(true);
  await manager.keyboard.press("s");
  await expect.poll(() => starredOf("Project plan")).toBe(false);
  const ticked = async () => [await starredOf("Project plan"), await starredOf("Loose page"), await starredOf("Lentil soup")];
  await row(manager, "Loose page").getByRole("checkbox").check();
  await row(manager, "Lentil soup").getByRole("checkbox").check();
  await grid.focus();
  await manager.keyboard.press("s");
  await expect(toast(manager)).toHaveText("Starred 2 bookmarks");
  await expect.poll(ticked).toEqual([true, true, true]);
  await manager.keyboard.press("s");
  await expect(toast(manager)).toHaveText("Unstarred 3 bookmarks");
  await expect.poll(ticked).toEqual([false, false, false]);
  await bar(manager).getByRole("button", { name: "Undo" }).click();
  await expect.poll(ticked).toEqual([true, true, true]);
  await manager.keyboard.press("ControlOrMeta+z");
  await expect.poll(ticked).toEqual([false, false, true]);
  await selectionBar(manager).getByRole("button", { name: "Clear" }).click();
  await row(manager, "Project plan").click();
  await pane.getByRole("textbox", { name: "Note" }).fill("");
  await pane.getByRole("textbox", { name: "Note" }).press("s");
  expect(await starredOf("Project plan")).toBe(false);
  await pane.getByRole("textbox", { name: "Note" }).press("Escape");

  await row(manager, "Project plan").getByRole("checkbox").check();
  await row(manager, "Sourdough bread").getByRole("checkbox").check();
  const selection = manager.getByRole("region", { name: "Selection" });
  const starredRow = selection.locator(".property").filter({ hasText: "Starred" }).locator("dd");
  const star = selectionBar(manager).getByRole("button", { name: /^(Star|Unstar)$/ });
  await expect(star).toHaveText("Star");
  await expect(starredRow).toHaveText("None");
  const before = (await storedLog()).length;
  await star.click();
  await expect(toast(manager)).toHaveText("Starred 2 bookmarks");
  expect((await storedLog()).length).toBe(before + 2);
  await expect(star).toHaveText("Unstar");
  await expect(star).toHaveAccessibleDescription(/^Unstar all 2\b/);
  await expect(starredRow).toHaveText("All");
  await star.click();
  await expect(toast(manager)).toHaveText("Unstarred 2 bookmarks");
  await expect.poll(async () => [await starredOf("Project plan"), await starredOf("Sourdough bread")]).toEqual([false, false]);
  await row(manager, "Lentil soup").click();
  await expect(starredRow).toHaveText("1 of 3");
  await expect(star).toHaveText("Star");
  await expect(star).toHaveAccessibleDescription(/^Star all 3 · 1 already starred\b/);
  await star.click();
  await expect(toast(manager)).toHaveText("Starred 2 bookmarks");
  await expect(star).toHaveText("Unstar");
  await bar(manager).getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => [await starredOf("Project plan"), await starredOf("Sourdough bread"), await starredOf("Lentil soup")]).toEqual([false, false, true]);
  await expect(star).toHaveText("Star");
  await star.click();
  await expect(toast(manager)).toHaveText("Starred 2 bookmarks");
  await selectionBar(manager).getByRole("button", { name: "Clear" }).click();

  await item(manager, "Starred").click();
  expect(new URL(manager.url()).search).toBe("?view=starred");
  await expect.poll(() => titles(manager)).toEqual(["Sourdough bread", "Lentil soup", "Project plan"]);
  await expect(item(manager, "Starred").locator(".count")).toHaveText("3");
  await manager.reload();
  await expect.poll(() => titles(manager)).toEqual(["Sourdough bread", "Lentil soup", "Project plan"]);
  await item(manager, "All").click();
  await search(manager).fill("is:starred recipe");
  await expect.poll(() => titles(manager)).toEqual(["Sourdough bread", "Lentil soup"]);
  await search(manager).fill("is:starred is:archived");
  await expect.poll(() => titles(manager)).toEqual(["Old roadmap"]);
  await search(manager).fill("-is:starred");
  await expect.poll(() => titles(manager)).toEqual(["Loose page"]);
  await search(manager).fill("");

  await item(manager, "History").click();
  const summaries = manager.getByRole("list", { name: "Changes, newest first" }).locator(":scope > li .summary");
  await expect(summaries.nth(0)).toHaveText("Starred 2 bookmarks.");
  await expect(summaries.nth(1)).toHaveText("Undid: Starred 2 bookmarks.");
  await expect(summaries.nth(2)).toHaveText("Starred 2 bookmarks.");
  await expect(summaries.nth(3)).toHaveText("Unstarred 2 bookmarks.");
  await expect(summaries.nth(4)).toHaveText("Starred 2 bookmarks.");
  await expect(summaries.nth(5)).toHaveText("Edited “Project plan”.");
  await expect(summaries.nth(6)).toHaveText("Undid: Starred 2 bookmarks.");
  await expect(summaries.nth(7)).toHaveText("Undid: Unstarred 3 bookmarks.");
  const starred = manager.getByRole("list", { name: "Changes, newest first" }).locator(":scope > li", { has: manager.locator(".summary", { hasText: /^Unstarred “Project plan”\.$/ }) }).first();
  await starred.getByRole("button", { name: /^Unstarred/ }).click();
  await expect(starred.locator(".changes .what")).toHaveText(["Unstarred"]);
});

test("the Keys sheet lists s and g s", async ({ openManager }) => {
  const manager = await openManager();
  await manager.locator("h1").click();
  await manager.keyboard.press("?");
  const dialog = manager.getByRole("dialog", { name: "Keys" });
  await expect(dialog.getByRole("definition").filter({ hasText: /^S$/ })).toHaveCount(1);
  await expect(dialog.locator("dt", { hasText: /^Star$/ })).toHaveCount(1);
  await expect(dialog.getByRole("region", { name: "Go to" })).toContainText(/Starred\s*G\s*then\s*S/);
});

test("the popup stars the page it saved, and shows the star when the page is saved again", async ({ context, openPopup, pageServer, storedBookmarks }) => {
  const page = await context.newPage();
  await page.goto(pageServer.url("article.html"));
  const popup = await openPopup(page);
  await expectSaved(popup);
  const star = popup.getByRole("button", { name: "Star" });
  await expect(star).toHaveAttribute("aria-pressed", "false");
  await star.click();
  await expect.poll(async () => (await storedBookmarks())[0]?.starred).toBe(true);
  await expect(star).toHaveAttribute("aria-pressed", "true");
  await expect(star).toHaveText("Starred");
  await popup.close();
  const again = await openPopup(page);
  await expect(again.getByRole("button", { name: "Star" })).toHaveAttribute("aria-pressed", "true");
});
