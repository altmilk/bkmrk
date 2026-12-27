import type { BrowserContext, Locator, Page } from "@playwright/test";
import { doubleClick, expect, listMenu, listMore, selectedCount, selectionBar, selectionMenu, test } from "./fixtures.ts";
import { seedLibrary, type SeedBookmark } from "./library.ts";

declare const chrome: {
  tabs: {
    getCurrent(): Promise<{ windowId: number } | undefined>;
    query(info: { windowId: number }): Promise<{ index: number; active: boolean }[]>;
  };
};

function item(manager: Page, label: string): Locator {
  return manager.getByRole("treeitem").filter({ has: manager.locator(".label", { hasText: new RegExp(`^${label}$`) }) });
}

function row(manager: Page, title: string): Locator {
  return manager.getByRole("row").filter({ has: manager.locator(".title", { hasText: new RegExp(`^${title}$`) }) });
}

function titles(manager: Page): Promise<string[]> {
  return manager.getByRole("row").evaluateAll((rows) =>
    rows
      .map((row) => ({ index: Number(row.getAttribute("aria-rowindex")), title: row.querySelector(".title")?.textContent ?? "" }))
      .sort((a, b) => a.index - b.index)
      .map((row) => row.title),
  );
}

function opened(context: BrowserContext, origin: string): Page[] {
  return context.pages().filter((page) => page.url().startsWith(origin));
}

/** Playwright lists pages in the order it attached to them, which load can change, so this sorts by when each navigation started. */
async function openedInOrder(context: BrowserContext, origin: string): Promise<string[]> {
  const started = await Promise.all(opened(context, origin).map(async (page) => ({ url: page.url(), at: await page.evaluate(() => performance.timeOrigin) })));
  return started.sort((a, b) => a.at - b.at).map((page) => page.url);
}

async function closeOpened(context: BrowserContext, origin: string): Promise<void> {
  for (const page of opened(context, origin)) await page.close();
}

test.describe("Open all", () => {
  test("opens a collection's, a tag's, a saved search's, and the list's bookmarks as tabs in the list's order, the first in front", async ({ context, openManager, withStore, pageServer }) => {
    const origin = new URL(pageServer.url("article.html")).origin;
    const address = (name: string) => pageServer.url(`article.html?${name}`);
    const bookmarks: SeedBookmark[] = [
      { address: address("plan"), title: "Garden plan", tags: ["garden"], collections: ["Garden"], age: 4 },
      { address: address("seeds"), title: "Seed list", tags: ["garden"], collections: ["Garden"], age: 3 },
      { address: address("soil"), title: "Soil notes", tags: ["garden"], collections: ["Garden"], age: 2 },
      { address: address("bread"), title: "Bread", tags: ["recipe"], age: 1 },
      { address: address("old"), title: "Old garden", tags: ["garden"], collections: ["Garden"], archived: true, age: 5 },
    ];
    await seedLibrary(withStore, { collections: [{ name: "Garden" }], bookmarks });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toEqual(["Bread", "Soil notes", "Seed list", "Garden plan"]);
    const newestFirst = [address("soil"), address("seeds"), address("plan")];
    const expectOpened = async (addresses: string[]) => {
      await expect.poll(() => opened(context, origin).length).toBe(addresses.length);
      await expect.poll(() => openedInOrder(context, origin)).toEqual(addresses);
      const active = await manager.evaluate(async (count) => {
        const current = await chrome.tabs.getCurrent();
        const tabs = await chrome.tabs.query({ windowId: current?.windowId ?? -1 });
        return tabs.sort((a, b) => a.index - b.index).slice(-count).map((tab) => tab.active);
      }, addresses.length);
      expect(active).toEqual(addresses.map((_, index) => index === 0));
      await closeOpened(context, origin);
    };

    await item(manager, "Garden").click({ button: "right" });
    await manager.getByRole("menuitem", { name: "Open all" }).click();
    await expectOpened(newestFirst);

    await item(manager, "garden").click({ button: "right" });
    await manager.getByRole("menuitem", { name: "Open all" }).click();
    await expectOpened(newestFirst);

    const search = manager.getByRole("combobox", { name: "Search bookmarks" });
    await search.fill("tag:garden seed");
    await expect.poll(() => titles(manager)).toEqual(["Seed list"]);
    await search.fill("garden OR bread");
    await expect.poll(() => titles(manager)).toHaveLength(4);
    const ranked = await titles(manager);
    const byTitle = new Map(bookmarks.map((bookmark) => [bookmark.title, bookmark.address]));
    await listMenu(manager, "Open all");
    await expectOpened(ranked.map((title) => byTitle.get(title) as string));

    await search.fill("tag:garden -seed");
    await manager.getByRole("button", { name: "Save search" }).click();
    const save = manager.getByRole("dialog", { name: "Save search" });
    await save.getByLabel("Name").fill("Garden but seeds");
    await save.getByRole("button", { name: "Save" }).click();
    await expect(item(manager, "Garden but seeds")).toBeVisible();
    await item(manager, "Garden but seeds").click({ button: "right" });
    await manager.getByRole("menuitem", { name: "Open all" }).click();
    await expectOpened([address("soil"), address("plan")]);

    await item(manager, "All").click();
    await expect.poll(() => titles(manager)).toEqual(["Bread", "Soil notes", "Seed list", "Garden plan"]);
    await row(manager, "Garden plan").getByRole("checkbox").check();
    await row(manager, "Bread").getByRole("checkbox").check();
    await row(manager, "Seed list").getByRole("checkbox").check();
    await selectionBar(manager).getByRole("button", { name: "Open all", exact: true }).click();
    await expectOpened([address("bread"), address("seeds"), address("plan")]);
    await listMenu(manager, "Open all");
    await expectOpened([address("bread"), address("seeds"), address("plan")]);
  });

  test("opens in the list's sort: the list, a sidebar menu's view, and the ticks, which follow the shown ranking while a search ranks them", async ({ context, openManager, withStore, pageServer }) => {
    const origin = new URL(pageServer.url("article.html")).origin;
    const address = (name: string) => pageServer.url(`article.html?${name}`);
    const bookmarks: SeedBookmark[] = [
      { address: address("banana"), title: "banana", tags: ["fruit"], notes: "fruit", age: 3 },
      { address: address("apple"), title: "apple fruit", tags: ["fruit"], age: 2 },
      { address: address("cherry"), title: "cherry", tags: ["fruit"], notes: "fruit", age: 1 },
    ];
    await seedLibrary(withStore, { bookmarks });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toEqual(["cherry", "apple fruit", "banana"]);
    const expectOpened = async (names: string[]) => {
      await expect.poll(() => opened(context, origin).length).toBe(names.length);
      await expect.poll(() => openedInOrder(context, origin)).toEqual(names.map(address));
      await closeOpened(context, origin);
    };
    await manager.getByRole("button", { name: /^Sort: / }).click();
    await manager.getByRole("menu", { name: "Sort" }).getByRole("menuitemradio", { name: "Title A–Z" }).click();
    await expect.poll(() => titles(manager)).toEqual(["apple fruit", "banana", "cherry"]);
    await listMenu(manager, "Open all");
    await expectOpened(["apple", "banana", "cherry"]);
    await item(manager, "fruit").click({ button: "right" });
    await manager.getByRole("menuitem", { name: "Open all" }).click();
    await expectOpened(["apple", "banana", "cherry"]);
    await row(manager, "cherry").getByRole("checkbox").check();
    await row(manager, "apple fruit").getByRole("checkbox").check();
    await selectionBar(manager).getByRole("button", { name: "Open all", exact: true }).click();
    await expectOpened(["apple", "cherry"]);
    await selectionBar(manager).getByRole("button", { name: "Clear" }).click();

    const search = manager.getByRole("combobox", { name: "Search bookmarks" });
    await search.fill("fruit");
    await manager.getByRole("button", { name: /^Sort: / }).click();
    await manager.getByRole("menu", { name: "Sort" }).getByRole("menuitemradio", { name: "Best match" }).click();
    await expect.poll(() => titles(manager)).toEqual(["apple fruit", "cherry", "banana"]);
    await listMenu(manager, "Open all");
    await expectOpened(["apple", "cherry", "banana"]);
    await row(manager, "cherry").getByRole("checkbox").check();
    await row(manager, "apple fruit").getByRole("checkbox").check();
    await listMenu(manager, "Open all");
    await expectOpened(["apple", "cherry"]);
  });

  test("a double click opens the tabs once, from the heading's More menu and from the selection bar", async ({ context, openManager, withStore, pageServer }) => {
    const origin = new URL(pageServer.url("article.html")).origin;
    const bookmarks: SeedBookmark[] = Array.from({ length: 16 }, (_, index) => ({ address: pageServer.url(`article.html?n=${index}`), title: `Page ${index}`, age: index }));
    await seedLibrary(withStore, { bookmarks });
    const manager = await openManager();
    await expect(manager.getByRole("row")).toHaveCount(16);
    const openedOnce = async (count: number) => {
      await expect.poll(() => opened(context, origin).length).toBe(count);
      await manager.waitForTimeout(1_000);
      expect(opened(context, origin)).toHaveLength(count);
      await closeOpened(context, origin);
    };
    await listMore(manager).click();
    await doubleClick(manager, manager.getByRole("menuitem", { name: "Open all" }));
    const ask = manager.getByRole("dialog", { name: "Open 16 tabs?" });
    await expect(ask).toBeVisible();
    await manager.waitForTimeout(500);
    await expect(manager.getByRole("dialog")).toHaveCount(1);
    expect(opened(context, origin)).toHaveLength(0);
    await doubleClick(manager, ask.getByRole("button", { name: "Open" }));
    await expect(ask).toHaveCount(0);
    await openedOnce(16);
    await row(manager, "Page 0").getByRole("checkbox").check();
    await row(manager, "Page 1").getByRole("checkbox").check();
    await doubleClick(manager, selectionBar(manager).getByRole("button", { name: "Open all", exact: true }));
    await openedOnce(2);
  });

  test("asks before opening more than 15 tabs, and opens at most 100", { tag: "@heavy" }, async ({ context, openManager, withStore, pageServer }) => {
    const origin = new URL(pageServer.url("article.html")).origin;
    const bookmarks: SeedBookmark[] = Array.from({ length: 105 }, (_, index) => ({
      address: pageServer.url(`article.html?n=${index}`),
      title: `Page ${index}`,
      tags: index < 20 ? ["twenty"] : [],
      age: 200 - index,
    }));
    await seedLibrary(withStore, { bookmarks });
    const manager = await openManager();
    await expect(item(manager, "All").locator(".count")).toHaveText("105");

    await item(manager, "twenty").click({ button: "right" });
    await manager.getByRole("menuitem", { name: "Open all" }).click();
    const ask = manager.getByRole("dialog", { name: "Open 20 tabs?" });
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: "Cancel" }).click();
    await expect(ask).toHaveCount(0);
    expect(opened(context, origin)).toHaveLength(0);
    await item(manager, "twenty").click({ button: "right" });
    await manager.getByRole("menuitem", { name: "Open all" }).click();
    await ask.getByRole("button", { name: "Open" }).click();
    await expect.poll(() => opened(context, origin).length).toBe(20);
    await expect(ask).toHaveCount(0);
    await closeOpened(context, origin);

    await listMenu(manager, "Open all");
    const capped = manager.getByRole("dialog", { name: "Open 100 tabs?" });
    await expect(capped.locator(".message")).toHaveText("bkmrk opens at most 100 tabs at once: the first 100 of 105 bookmarks.");
    await capped.getByRole("button", { name: "Open" }).click();
    const newest = bookmarks.toReversed().slice(0, 100).map((bookmark) => bookmark.address);
    await expect.poll(() => opened(context, origin).length, { timeout: 30_000 }).toBe(100);
    await expect.poll(() => openedInOrder(context, origin)).toEqual(newest);
    await closeOpened(context, origin);
  });

  test("over ticks a search leaves out, names how many aren't shown in its question and its toast", async ({ context, openManager, withStore, pageServer }) => {
    const origin = new URL(pageServer.url("article.html")).origin;
    const bookmarks: SeedBookmark[] = Array.from({ length: 20 }, (_, index) => ({
      address: pageServer.url(`article.html?n=${index}`),
      title: `Page ${index}`,
      tags: [],
      notes: index % 2 === 1 ? "odd" : "",
      age: 100 - index,
    }));
    await seedLibrary(withStore, { bookmarks });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(20);
    const search = manager.getByRole("combobox", { name: "Search bookmarks" });
    const openTicks = async () => {
      const button = selectionBar(manager).getByRole("button", { name: "Open all", exact: true });
      if (await button.isVisible()) await button.click();
      else await selectionMenu(manager, "Open all");
    };

    await manager.getByRole("row").first().click();
    await manager.keyboard.press("ControlOrMeta+a");
    await search.fill("odd");
    await expect(selectedCount(manager)).toHaveText("20 selected, 10 not shown");
    await openTicks();
    const ask = manager.getByRole("dialog", { name: "Open 20 tabs?" });
    await expect(ask.locator(".message")).toHaveText("10 of them aren't shown.");
    await ask.getByRole("button", { name: "Cancel" }).click();
    expect(opened(context, origin)).toHaveLength(0);

    await selectionBar(manager).getByRole("button", { name: "Clear" }).click();
    await search.fill("");
    await expect.poll(() => titles(manager)).toHaveLength(20);
    for (const title of ["Page 1", "Page 2", "Page 4"]) await row(manager, title).getByRole("checkbox").check();
    await search.fill("odd");
    await expect(selectedCount(manager)).toHaveText("3 selected, 2 not shown");
    await openTicks();
    await expect.poll(() => opened(context, origin).length).toBe(3);
    await expect(manager.locator(".toast-text")).toHaveText("Opened 3 tabs · 2 not shown");
    await closeOpened(context, origin);
  });
});
