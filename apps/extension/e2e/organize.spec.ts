import type { Locator, Page } from "@playwright/test";
import { type ChromeApi, expect, expectSaved, fileTicks, holdWrites, releaseWrites, selectedCount, selectionBar, selectionMenu, test } from "./fixtures.ts";
import { seedLibrary, type SeedBookmark, type SeedCollection } from "./library.ts";
import { scaleBy, slowdown } from "./yardstick.ts";

declare const chrome: ChromeApi;

interface LogRow {
  stamp: string;
  group: string;
  op: { kind: string; type: string; id: string };
}

const COLLECTIONS: SeedCollection[] = [
  { name: "Work" },
  { name: "Projects", parent: "Work" },
  { name: "bkmrk", parent: "Projects" },
  { name: "Research", parent: "Work" },
  { name: "Cooking" },
];

const BOOKMARKS: SeedBookmark[] = [
  { address: "https://example.com/plan", title: "Project plan", tags: ["planning", "work"], collections: ["bkmrk"], age: 6 },
  { address: "https://example.com/papers", title: "Reading papers", tags: ["research", "work"], collections: ["Research"], age: 5 },
  { address: "https://example.com/bread", title: "Sourdough bread", tags: ["recipe", "baking"], collections: ["Cooking"], age: 4, notes: "Rye flour" },
  { address: "https://example.com/soup", title: "Lentil soup", tags: ["recipe"], collections: ["Cooking"], age: 3 },
  { address: "https://example.com/old", title: "Old roadmap", tags: ["planning"], collections: ["Projects"], archived: true, age: 2 },
  { address: "https://example.com/loose", title: "Loose page", age: 1 },
];

function managerUrl(extensionId: string, search = ""): string {
  return `chrome-extension://${extensionId}/manager.html${search}`;
}

function titles(manager: Page): Promise<string[]> {
  return manager.getByRole("row").evaluateAll((rows) =>
    rows
      .map((row) => ({ index: Number(row.getAttribute("aria-rowindex")), title: row.querySelector(".title")?.textContent ?? "" }))
      .sort((a, b) => a.index - b.index)
      .map((row) => row.title),
  );
}

function tagChips(manager: Page): Locator {
  return manager.getByRole("region", { name: "Selection" }).getByRole("list", { name: "Tags" });
}

function ticked(manager: Page): Promise<string[]> {
  return manager.getByRole("row").evaluateAll((rows) =>
    rows
      .filter((row) => row.querySelector<HTMLInputElement>("input[type=checkbox]")?.checked)
      .map((row) => ({ index: Number(row.getAttribute("aria-rowindex")), title: row.querySelector(".title")?.textContent ?? "" }))
      .sort((a, b) => a.index - b.index)
      .map((row) => row.title),
  );
}

function row(manager: Page, title: string): Locator {
  return manager.getByRole("row").filter({ has: manager.locator(".title", { hasText: new RegExp(`^${title}$`) }) });
}

function item(manager: Page, label: string): Locator {
  return manager.getByRole("treeitem").filter({ has: manager.locator(".label", { hasText: new RegExp(`^${label}$`) }) });
}

async function countOf(manager: Page, label: string): Promise<string> {
  return (await item(manager, label).locator(".count").textContent()) ?? "";
}

function query(manager: Page): string {
  return new URL(manager.url()).search;
}

function live<T extends { deleted: boolean }>(rows: T[]): T[] {
  return rows.filter((row) => !row.deleted);
}

function groups(log: LogRow[]): string[] {
  return [...new Set(log.map((entry) => entry.group))];
}

async function openCountingManager(page: Page, extensionId: string, search = ""): Promise<Page> {
  await page.addInitScript(() => {
    const sent: Record<string, number> = {};
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    Object.assign(window, { sent });
    chrome.runtime.sendMessage = ((message: { type?: string }) => {
      const type = String(message?.type);
      sent[type] = (sent[type] ?? 0) + 1;
      return send(message);
    }) as typeof chrome.runtime.sendMessage;
  });
  await page.goto(managerUrl(extensionId, search));
  return page;
}

function sentCount(manager: Page, type: string): Promise<number> {
  return manager.evaluate((type) => (window as unknown as { sent: Record<string, number> }).sent[type] ?? 0, type);
}

test.describe("the popup", () => {
  test("adds tags with Enter and commas, suggests the most used, and removes them, writing each change while it stays open", async ({
    context,
    openPopup,
    pageServer,
    withStore,
    storedBookmarks,
    storedLog,
  }) => {
    await seedLibrary(withStore, {
      bookmarks: [
        { address: "https://example.com/1", title: "One", tags: ["recipes", "reading"] },
        { address: "https://example.com/2", title: "Two", tags: ["recipes", "research"] },
        { address: "https://example.com/3", title: "Three", tags: ["recipes"] },
      ],
    });
    const address = pageServer.url("article.html");
    const page = await context.newPage();
    await page.goto(address);
    const popup = await openPopup(page);
    await expectSaved(popup);
    const saved = async () => (await storedBookmarks()).find((bookmark) => bookmark.address === address);
    const before = (await storedLog()).length;

    const tags = popup.getByRole("combobox", { name: "Tags" });
    await tags.fill("Long  Read");
    await tags.press("Enter");
    await expect.poll(async () => (await saved())?.tags).toEqual(["long read"]);
    await tags.pressSequentially("news,later,");
    await expect.poll(async () => (await saved())?.tags).toEqual(["later", "long read", "news"]);

    await tags.fill("re");
    const options = popup.getByRole("option");
    await expect(options.locator(".tag")).toHaveText(["recipes", "reading", "research", "New tag “re”"]);
    await tags.press("ArrowDown");
    await tags.press("ArrowDown");
    await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
    await tags.press("Enter");
    await expect.poll(async () => (await saved())?.tags).toEqual(["later", "long read", "news", "reading"]);
    await expect(tags).toHaveValue("");

    await tags.press("Backspace");
    await expect.poll(async () => (await saved())?.tags).toEqual(["later", "long read", "news"]);
    await popup.getByRole("button", { name: "Remove later" }).click();
    await expect.poll(async () => (await saved())?.tags).toEqual(["long read", "news"]);
    await expect(popup.locator(".chip .name")).toHaveText(["long read", "news"]);
    await expect(tags).toBeFocused();

    expect(await storedLog()).toHaveLength(before + 6);
  });

  test("a tag typed just before the popup closes is stored", async ({ context, openPopup, pageServer, storedBookmarks }) => {
    const address = pageServer.url("article.html");
    const page = await context.newPage();
    await page.goto(address);
    const popup = await openPopup(page);
    await expectSaved(popup);
    const tags = popup.getByRole("combobox", { name: "Tags" });
    await tags.fill("quick");
    await tags.press("Enter");
    await popup.close();
    await expect.poll(async () => (await storedBookmarks()).find((bookmark) => bookmark.address === address)?.tags).toEqual(["quick"]);
  });

  test("checks collections in an indented tree, filters them, and stores each change at once", async ({ context, openPopup, pageServer, withStore, storedBookmarks }) => {
    const { collections } = await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: [] });
    const address = pageServer.url("article.html");
    const page = await context.newPage();
    await page.goto(address);
    const popup = await openPopup(page);
    await expectSaved(popup);
    const saved = async () => (await storedBookmarks()).find((bookmark) => bookmark.address === address)?.collections;

    await popup.getByRole("button", { name: "Add to a collection" }).click();
    const filter = popup.getByRole("combobox", { name: "Collections" });
    await expect(filter).toBeFocused();
    const option = (name: string) => popup.getByRole("option").filter({ has: popup.locator(".name").getByText(name, { exact: true }) });
    await expect(popup.getByRole("option")).toHaveCount(5);
    await expect(popup.getByRole("option").locator(".name")).toHaveText(["Cooking", "Work", "Projects", "bkmrk", "Research"]);
    await option("Projects").click();
    await expect.poll(saved).toEqual([collections["Projects"]]);
    await expect(option("Projects")).toHaveAttribute("aria-checked", "true");

    await filter.fill("bk");
    await expect(popup.getByRole("option").locator(".name")).toHaveText(["bkmrk", "New collection “bk”"]);
    await expect(option("bkmrk")).toHaveAttribute("title", "Work / Projects / bkmrk");
    await filter.press("Enter");
    await expect.poll(async () => [...((await saved()) ?? [])].sort()).toEqual([collections["Projects"], collections["bkmrk"]].sort());
    await filter.fill("");
    await option("Projects").click();
    await expect.poll(saved).toEqual([collections["bkmrk"]]);
    await expect(option("bkmrk")).toHaveAttribute("aria-checked", "true");
    await filter.press("Escape");
    await expect(popup.getByRole("group", { name: "Collections" }).locator(".chip-name")).toHaveText(["bkmrk"]);
    await expect(popup.getByRole("button", { name: "Add to a collection" })).toBeFocused();
  });

  test("shows every tag and collection change as stored when the background answers several at once, and the next clicks undo them", async ({
    context,
    extensionPage,
    openPopup,
    pageServer,
    withStore,
    storedBookmarks,
  }) => {
    const { collections } = await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: [] });
    const address = pageServer.url("article.html");
    const page = await context.newPage();
    await page.goto(address);
    const popup = await openPopup(page);
    await expectSaved(popup);
    const saved = async () => (await storedBookmarks()).find((bookmark) => bookmark.address === address);
    const tags = popup.getByRole("combobox", { name: "Tags" });
    const option = (name: string) => popup.getByRole("option").filter({ has: popup.locator(".name").getByText(name, { exact: true }) });

    // Holding the writes makes the background answer the four edits one after another, after the last is sent.
    await holdWrites(extensionPage);
    for (const tag of ["one", "two"]) {
      await tags.fill(tag);
      await tags.press("Enter");
    }
    await popup.getByRole("button", { name: "Add to a collection" }).click();
    await option("Work").click();
    await option("Cooking").click();
    await releaseWrites(extensionPage);
    await expect.poll(async () => (await saved())?.collections.length).toBe(2);
    await expect(option("Work")).toHaveAttribute("aria-checked", "true");
    await expect(option("Cooking")).toHaveAttribute("aria-checked", "true");
    await popup.getByRole("combobox", { name: "Collections" }).press("Escape");
    await expect(popup.locator(".chip .name")).toHaveText(["one", "two"]);
    await expect(popup.getByRole("group", { name: "Collections" }).locator(".chip-name")).toHaveText(["Cooking", "Work"]);
    expect(await saved()).toMatchObject({ tags: ["one", "two"] });
    expect([...((await saved())?.collections ?? [])].sort()).toEqual([collections["Cooking"], collections["Work"]].sort());

    await popup.getByRole("button", { name: "Remove two" }).click();
    await popup.getByRole("button", { name: "Remove from Cooking" }).click();
    await expect.poll(async () => (await saved())?.tags).toEqual(["one"]);
    await expect.poll(async () => (await saved())?.collections).toEqual([collections["Work"]]);
  });
});

test.describe("the manager's detail pane", () => {
  test("edits tags, collections, notes, and the archived flag, and the row and sidebar follow", async ({ openManager, withStore, storedBookmarks }) => {
    const { bookmarks, collections } = await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toEqual(["Loose page", "Lentil soup", "Sourdough bread", "Reading papers", "Project plan"]);
    await expect(row(manager, "Sourdough bread").locator(".tag")).toHaveText(["baking", "recipe"]);

    await row(manager, "Lentil soup").click();
    const pane = manager.getByRole("region", { name: "Bookmark" });
    const stored = async () => (await storedBookmarks()).find((bookmark) => bookmark.id === bookmarks[3]);

    const file = pane.getByRole("button", { name: "Add to", exact: true });
    await file.click();
    const field = manager.getByRole("combobox", { name: "Tag or collection" });
    await expect(field).toBeFocused();
    await field.fill("Weeknight");
    await manager.getByRole("option", { name: "Tag weeknight" }).click();
    await expect.poll(async () => (await stored())?.tags).toEqual(["recipe", "weeknight"]);
    await expect(row(manager, "Lentil soup").locator(".tag")).toHaveText(["recipe", "weeknight"]);
    await expect(pane.getByRole("list", { name: "Tags" }).getByRole("listitem")).toHaveText(["recipe", "weeknight"]);
    await expect(item(manager, "weeknight")).toHaveCount(0);
    await item(manager, "All tags").click();
    await expect(manager).toHaveURL(/\?view=tags$/);
    await expect(manager.getByRole("list", { name: "Tags" }).getByRole("link", { name: /^weeknight 1$/ })).toBeVisible();
    await expect(field).toHaveCount(0);
    await manager.goBack();
    await expect(pane).toBeVisible();

    await file.click();
    await field.fill("research");
    await manager.getByRole("option", { name: /^Work \/ Research/ }).click();
    await expect.poll(async () => [...((await stored())?.collections ?? [])].sort()).toEqual([collections["Cooking"], collections["Research"]].sort());
    await expect.poll(() => countOf(manager, "Research")).toBe("2");
    await expect.poll(() => countOf(manager, "Work")).toBe("3");
    await field.press("Escape");
    await expect(field).toHaveCount(0);
    await expect(file).toBeFocused();

    const notes = pane.getByRole("textbox", { name: "Note" });
    await notes.click();
    await notes.pressSequentially("Red lentils");
    await notes.press("Enter");
    await notes.pressSequentially("Serves four");
    await file.focus();
    await expect.poll(async () => (await stored())?.notes).toBe("Red lentils\nServes four");

    await pane.getByRole("button", { name: "Archive", exact: true }).click();
    await expect.poll(async () => (await stored())?.archived).toBe(true);
    await expect(pane.getByText("Archived", { exact: true })).toBeVisible();
    await expect.poll(() => titles(manager)).toEqual(["Loose page", "Sourdough bread", "Reading papers", "Project plan"]);
    await expect.poll(() => countOf(manager, "Archive")).toBe("2");

    await pane.getByRole("button", { name: "Unarchive" }).click();
    await expect.poll(async () => (await stored())?.archived).toBe(false);
    await expect.poll(() => titles(manager)).toEqual(["Loose page", "Lentil soup", "Sourdough bread", "Reading papers", "Project plan"]);
  });

  test("a note typed into the pane is written on Escape, a second Escape closes the pane, and searches find it", async ({ openManager, withStore, storedBookmarks }) => {
    const { bookmarks } = await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await row(manager, "Loose page").click();
    const pane = manager.getByRole("region", { name: "Bookmark" });
    const note = pane.getByRole("textbox", { name: "Note" });
    await note.fill("Kestrel sightings");
    await note.press("Escape");
    await expect(note).not.toBeFocused();
    await expect.poll(async () => (await storedBookmarks()).find((bookmark) => bookmark.id === bookmarks[5])?.notes).toBe("Kestrel sightings");
    await expect(pane).toBeVisible();
    await manager.keyboard.press("Escape");
    await expect(pane).toHaveCount(0);
    await manager.getByRole("combobox", { name: "Search bookmarks" }).fill("kestrel");
    await expect.poll(() => titles(manager)).toEqual(["Loose page"]);
  });

  test("the File picker works from the keyboard alone: T opens it on tags, Enter toggles and stays open, # and / narrow it, and Escape keeps what it applied and applies nothing typed", async ({
    openManager,
    withStore,
    storedBookmarks,
  }) => {
    const { bookmarks, collections } = await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const storedCollections = () => withStore(async (store) => (await store.db.collections.toArray()).map(({ id, name, parent, deleted }) => ({ id, name, parent, deleted })), undefined);
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toEqual(["Loose page", "Lentil soup", "Sourdough bread", "Reading papers", "Project plan"]);
    const stored = async () => (await storedBookmarks()).find((bookmark) => bookmark.id === bookmarks[3]);
    const pane = manager.getByRole("region", { name: "Bookmark" });
    const field = manager.getByRole("combobox", { name: "Tag or collection" });
    const options = manager.getByRole("listbox", { name: "Tags and collections" }).getByRole("option");

    await manager.getByRole("combobox", { name: "Search bookmarks" }).focus();
    await manager.keyboard.press("ArrowDown");
    await expect(manager.getByRole("grid")).toBeFocused();
    await manager.keyboard.press("ArrowDown");
    await manager.keyboard.press("t");
    await expect(field).toBeFocused();
    await expect(pane.getByRole("textbox", { name: "Title" })).toHaveValue("Lentil soup");
    await expect(manager.getByRole("group", { name: "Tags" }).first()).toBeVisible();

    await manager.keyboard.type("bak");
    await expect(options.first()).toHaveAccessibleName(/^baking/);
    await expect(options.first()).toHaveAttribute("aria-selected", "true");
    await expect(options.first()).toHaveAttribute("aria-checked", "false");
    await manager.keyboard.press("Enter");
    await expect.poll(async () => (await stored())?.tags).toEqual(["baking", "recipe"]);
    await expect(field).toBeFocused();
    await expect(options.first()).toHaveAttribute("aria-checked", "true");

    await manager.keyboard.press("ControlOrMeta+a");
    await manager.keyboard.type("#re");
    await expect(options).toHaveText([/recipe/, /research/, /Tag re\s*$/]);
    await manager.keyboard.press("Enter");
    await expect.poll(async () => (await stored())?.tags).toEqual(["baking"]);

    await manager.keyboard.press("ControlOrMeta+a");
    await manager.keyboard.type("/r");
    await expect(options.first()).toHaveAccessibleName(/^Work\b/);
    await expect(options.nth(1)).toHaveAccessibleName(/^Work \/ Projects/);
    await manager.keyboard.press("ArrowDown");
    await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
    await manager.keyboard.type("ese");
    await expect(options.first()).toHaveAccessibleName(/^Work \/ Research/);
    await expect(options.first()).toHaveAttribute("aria-selected", "true");
    await manager.keyboard.press("Enter");
    await expect.poll(async () => [...((await stored())?.collections ?? [])].sort()).toEqual([collections["Cooking"], collections["Research"]].sort());

    await manager.keyboard.press("ControlOrMeta+a");
    await manager.keyboard.type("Pantry");
    await expect(options).toHaveText(["Tag pantry", "Collection Pantry"]);
    await manager.keyboard.press("ArrowDown");
    await manager.keyboard.press("Enter");
    await expect(manager.getByRole("dialog")).toHaveCount(0);
    await expect.poll(async () => (await storedCollections()).filter((collection) => !collection.deleted && collection.name === "Pantry").map((collection) => collection.parent)).toEqual([null]);
    const pantry = (await storedCollections()).find((collection) => collection.name === "Pantry")?.id;
    await expect.poll(async () => (await stored())?.collections.includes(pantry ?? "")).toBe(true);
    await expect(field).toHaveValue("");

    await manager.keyboard.type("pending");
    await manager.keyboard.press("Escape");
    await expect(field).toHaveCount(0);
    await expect(manager.getByRole("grid")).toBeFocused();
    await expect(pane).toBeVisible();
    await manager.waitForTimeout(500);
    expect((await stored())?.tags).toEqual(["baking"]);
    expect((await storedCollections()).some((collection) => collection.name.toLowerCase() === "pending")).toBe(false);
    await expect(pane.getByRole("list", { name: "Collections" }).getByRole("listitem")).toHaveText(["Cooking", "Pantry", "Research"]);

    await pane.getByRole("button", { name: "Add to", exact: true }).focus();
    await manager.keyboard.press("Enter");
    await expect(field).toBeFocused();
    await manager.keyboard.press("Tab");
    await expect(field).toHaveCount(0);
    await expect(pane.getByRole("button", { name: "Add to", exact: true })).toBeFocused();
  });

  test("the File picker shows a bookmark in a nested collection checked there and not in the collections around it", async ({ openManager, withStore }) => {
    const { bookmarks } = await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await manager.goto(`${manager.url().split("?")[0]}?id=${bookmarks[0]}`);
    const pane = manager.getByRole("region", { name: "Bookmark" });
    await expect(pane.getByRole("textbox", { name: "Title" })).toHaveValue("Project plan");
    await pane.getByRole("list", { name: "Collections" }).getByRole("button", { name: "bkmrk" }).click();
    const field = manager.getByRole("combobox", { name: "Tag or collection" });
    await expect(field).toBeFocused();
    await field.fill("/");
    const option = (name: RegExp) => manager.getByRole("option", { name });
    await expect(option(/^Work \d/)).toHaveAttribute("aria-checked", "false");
    await expect(option(/^Work \/ Projects \d/)).toHaveAttribute("aria-checked", "false");
    await expect(option(/^Work \/ Projects \/ bkmrk/)).toHaveAttribute("aria-checked", "true");
    await expect(option(/^Work \/ Research/)).toHaveAttribute("aria-checked", "false");
  });

  const usedTags = async (withStore: Parameters<typeof seedLibrary>[0]) => {
    const others = Object.entries({ alpha: 5, bravo: 4, charlie: 3, delta: 2 }).flatMap(([tag, uses]) => Array.from({ length: uses }, () => tag));
    const { bookmarks } = await seedLibrary(withStore, {
      bookmarks: [{ address: "https://example.com/mine", title: "Mine", tags: ["own"] }, ...others.map((tag, i): SeedBookmark => ({ address: `https://example.com/other/${i}`, title: `Other ${i}`, tags: [tag], age: 1 + i / 100 }))],
    });
    return bookmarks[0] as string;
  };

  const openPicker = async (manager: Page, id: string) => {
    await manager.goto(`${manager.url().split("?")[0]}?id=${id}`);
    const pane = manager.getByRole("region", { name: "Bookmark" });
    await expect(pane.getByRole("textbox", { name: "Title" })).toHaveValue("Mine");
    await pane.getByRole("button", { name: "Add to", exact: true }).click();
    const options = manager.getByRole("listbox", { name: "Tags and collections" }).getByRole("option");
    await expect(options).toHaveText([/^\s*own/, /^\s*alpha/, /^\s*bravo/, /^\s*charlie/, /^\s*delta/]);
    return options;
  };

  test("a checked tag keeps its row, so a second click on the same spot unchecks it rather than the row that would move there", async ({ openManager, storedBookmarks, withStore }) => {
    const mine = await usedTags(withStore);
    const manager = await openManager();
    const options = await openPicker(manager, mine);
    const stored = async () => [...((await storedBookmarks()).find((bookmark) => bookmark.id === mine)?.tags ?? [])].sort();
    const box = await options.nth(3).boundingBox();
    if (box === null) throw new Error("charlie's row has no box");
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await manager.mouse.click(x, y);
    await expect.poll(stored).toEqual(["charlie", "own"]);
    await expect(options).toHaveText([/^\s*own/, /^\s*alpha/, /^\s*bravo/, /^\s*charlie/, /^\s*delta/]);
    await expect(options.nth(3)).toHaveAttribute("aria-checked", "true");
    await manager.waitForTimeout(400);
    await manager.mouse.click(x, y);
    await expect.poll(stored).toEqual(["own"]);
    await expect(options.nth(3)).toHaveAttribute("aria-checked", "false");
  });

  test("Enter twice on a highlighted tag checks and unchecks that tag, as the highlight stays on it", async ({ openManager, storedBookmarks, withStore }) => {
    const mine = await usedTags(withStore);
    const manager = await openManager();
    const options = await openPicker(manager, mine);
    const stored = async () => [...((await storedBookmarks()).find((bookmark) => bookmark.id === mine)?.tags ?? [])].sort();
    for (let i = 0; i < 5; i++) await manager.keyboard.press("ArrowDown");
    await expect(options.nth(4)).toHaveAccessibleName(/^delta/);
    await expect(options.nth(4)).toHaveAttribute("aria-selected", "true");
    await manager.keyboard.press("Enter");
    await expect.poll(stored).toEqual(["delta", "own"]);
    await expect(options.nth(4)).toHaveAttribute("aria-selected", "true");
    await manager.keyboard.press("Enter");
    await expect.poll(stored).toEqual(["own"]);
    await expect(options).toHaveText([/^\s*own/, /^\s*alpha/, /^\s*bravo/, /^\s*charlie/, /^\s*delta/]);
  });

  test("unchecking the tag whose chip opened the picker gives focus to Add a tag when the picker closes", async ({ openManager, storedBookmarks, withStore }) => {
    const mine = await usedTags(withStore);
    const manager = await openManager();
    await manager.goto(`${manager.url().split("?")[0]}?id=${mine}`);
    const pane = manager.getByRole("region", { name: "Bookmark" });
    await pane.getByRole("list", { name: "Tags" }).getByRole("button", { name: "own", exact: true }).click();
    const field = manager.getByRole("combobox", { name: "Tag or collection" });
    await expect(field).toBeFocused();
    await manager.getByRole("option", { name: /^own/ }).click();
    await expect.poll(async () => (await storedBookmarks()).find((bookmark) => bookmark.id === mine)?.tags).toEqual([]);
    await expect(pane.getByRole("list", { name: "Tags" }).getByRole("button")).toHaveCount(0);
    await manager.keyboard.press("Escape");
    await expect(field).toHaveCount(0);
    await expect(pane.getByRole("button", { name: "Add a tag" })).toBeFocused();
  });

  test("Create names a collection with a slash as one name at the top level, as the New collection dialog makes it", async ({ openManager, withStore }) => {
    const mine = await usedTags(withStore);
    const storedCollections = () => withStore(async (store) => (await store.db.collections.toArray()).map(({ name, parent, deleted }) => ({ name, parent, deleted })), undefined);
    const manager = await openManager();
    await openPicker(manager, mine);
    await manager.keyboard.type("/Reading/Later");
    const create = manager.getByRole("option", { name: /^Collection Reading\/Later/ });
    await expect(create).toHaveAccessibleName("Collection Reading/Later one name, at the top level");
    await create.click();
    await expect.poll(async () => (await storedCollections()).filter((collection) => !collection.deleted).map((collection) => [collection.name, collection.parent])).toEqual([["Reading/Later", null]]);
  });
});

test.describe("the sidebar", () => {
  test("filters the list by view, collection with the ones inside it, and tag, with counts, and the address follows", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    expect(await countOf(manager, "All")).toBe("5");
    expect(await countOf(manager, "Unfiled")).toBe("1");
    expect(await countOf(manager, "Archive")).toBe("1");
    expect(await countOf(manager, "Work")).toBe("2");
    expect(await countOf(manager, "Projects")).toBe("1");
    expect(await countOf(manager, "Cooking")).toBe("2");
    await expect(manager.getByRole("tree", { name: "Tags" }).locator(".label")).toHaveText(["recipe", "work", "planning", "All tags"]);
    await expect(manager.getByRole("tree", { name: "Tags" }).locator(".count")).toHaveText(["2", "2", "1"]);
    await item(manager, "All tags").click();
    const allTags = manager.getByRole("list", { name: "Tags" });
    await expect(allTags.locator(".name")).toHaveText(["recipe", "work", "planning", "baking", "research"]);
    await expect(allTags.locator(".tally")).toHaveText(["2", "2", "1", "1", "1"]);

    await item(manager, "Work").click();
    await expect.poll(() => titles(manager)).toEqual(["Reading papers", "Project plan"]);
    expect(query(manager)).toMatch(/^\?c=[\w-]+$/);
    await expect(manager.getByRole("heading", { name: "Work" })).toBeVisible();
    await expect(manager.getByRole("status")).toHaveText("2 bookmarks");
    await expect(item(manager, "Work")).toHaveAttribute("aria-selected", "true");

    await manager.getByRole("combobox", { name: "Search bookmarks" }).fill("plan");
    await expect.poll(() => titles(manager)).toEqual(["Project plan"]);
    await expect(manager.getByRole("status")).toHaveText("1 of 2");
    expect(query(manager)).toMatch(/^\?c=[\w-]+&q=plan$/);

    await item(manager, "Archive").click();
    await expect.poll(() => titles(manager)).toEqual(["Old roadmap"]);
    expect(query(manager)).toBe("?view=archived&q=plan");
    await manager.getByRole("combobox", { name: "Search bookmarks" }).fill("");

    await item(manager, "Unfiled").click();
    await expect.poll(() => titles(manager)).toEqual(["Loose page"]);
    expect(query(manager)).toBe("?view=unfiled");

    await item(manager, "recipe").click();
    await expect.poll(() => titles(manager)).toEqual(["Lentil soup", "Sourdough bread"]);
    expect(query(manager)).toBe("?tag=recipe");

    await item(manager, "All").click();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    expect(query(manager)).toBe("");
  });

  test("Back and Forward walk the views, a reload keeps the view, and a missing collection or tag shows a note", async ({ openManager, withStore, extensionId }) => {
    const { collections } = await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await item(manager, "Cooking").click();
    await expect.poll(() => titles(manager)).toEqual(["Lentil soup", "Sourdough bread"]);
    await row(manager, "Lentil soup").click();
    expect(query(manager)).toMatch(new RegExp(`^\\?c=${collections["Cooking"]}&id=[\\w-]+$`));
    await item(manager, "planning").click();
    await expect.poll(() => titles(manager)).toEqual(["Project plan"]);
    await expect(manager.getByRole("region", { name: "Bookmark" })).toBeVisible();

    await manager.reload();
    await expect.poll(() => titles(manager)).toEqual(["Project plan"]);
    await expect(item(manager, "planning")).toHaveAttribute("aria-selected", "true");
    await expect(manager.getByLabel("Title")).toHaveValue("Lentil soup");

    await manager.goBack();
    await expect.poll(() => titles(manager)).toEqual(["Lentil soup", "Sourdough bread"]);
    await expect(item(manager, "Cooking")).toHaveAttribute("aria-selected", "true");
    await manager.goBack();
    await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(0);
    await manager.goBack();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await manager.goForward();
    await expect.poll(() => titles(manager)).toEqual(["Lentil soup", "Sourdough bread"]);

    await manager.goto(managerUrl(extensionId, "?c=01a21e4e-98c9-7359-8d0c-1714b47bec24"));
    await expect(manager.locator(".empty")).toHaveText("Collection not found.");
    await manager.goto(managerUrl(extensionId, "?tag=nothing"));
    await expect(manager.locator(".empty")).toHaveText("No bookmarks have the tag “nothing”.");
  });

  test("works from the keyboard as a tree", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await item(manager, "All").focus();
    await manager.keyboard.press("ArrowDown");
    await expect(item(manager, "Starred")).toBeFocused();
    await manager.keyboard.press("ArrowDown");
    await manager.keyboard.press("ArrowDown");
    await expect(item(manager, "Archive")).toBeFocused();
    await manager.keyboard.press("ArrowDown");
    await expect(item(manager, "Removed")).toBeFocused();
    await item(manager, "Rules").focus();
    await manager.keyboard.press("ArrowDown");
    await expect(item(manager, "History")).toBeFocused();
    await manager.keyboard.press("ArrowDown");
    await expect(item(manager, "Settings")).toBeFocused();
    await item(manager, "Removed").focus();
    await manager.keyboard.press("ArrowDown");
    await expect(item(manager, "Cooking")).toBeFocused();
    await manager.keyboard.press("ArrowDown");
    await expect(item(manager, "Work")).toBeFocused();
    await expect(item(manager, "Work")).toHaveAttribute("aria-expanded", "true");
    await manager.keyboard.press("ArrowLeft");
    await expect(item(manager, "Work")).toHaveAttribute("aria-expanded", "false");
    await expect(item(manager, "Projects")).toHaveCount(0);
    await manager.keyboard.press("ArrowRight");
    await manager.keyboard.press("ArrowRight");
    await expect(item(manager, "Projects")).toBeFocused();
    await manager.keyboard.press("ArrowRight");
    await manager.keyboard.press("ArrowRight");
    await expect(item(manager, "bkmrk")).toBeFocused();
    await manager.keyboard.press("ArrowLeft");
    await expect(item(manager, "Projects")).toBeFocused();
    await manager.keyboard.press("Enter");
    await expect.poll(() => titles(manager)).toEqual(["Project plan"]);
    await expect(item(manager, "Projects")).toHaveAttribute("aria-selected", "true");
    await manager.keyboard.press("Shift+F10");
    await expect(manager.getByRole("menu", { name: "Projects actions" })).toBeVisible();
    await expect(manager.getByRole("menuitem").first()).toBeFocused();
    await manager.keyboard.press("Escape");
    await expect(item(manager, "Projects")).toBeFocused();
  });

  test("on a narrow window, the Library button opens the sidebar as a drawer that choosing a view closes", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await manager.setViewportSize({ width: 600, height: 800 });
    await expect.poll(() => titles(manager)).toHaveLength(5);
    const sidebar = manager.getByRole("navigation", { name: "Library" });
    await expect(sidebar).not.toBeInViewport();
    const toggle = manager.getByRole("button", { name: "Library", exact: true });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(sidebar).toBeInViewport();
    await expect(item(manager, "All")).toBeFocused();
    await manager.keyboard.press("Escape");
    await expect(toggle).toBeFocused();
    await expect(sidebar).not.toBeInViewport();
    await toggle.click();
    await item(manager, "Cooking").click();
    await expect.poll(() => titles(manager)).toEqual(["Lentil soup", "Sourdough bread"]);
    await expect(sidebar).not.toBeInViewport();
    for (const name of ["Rules", "History", "Settings", "Removed"]) {
      await toggle.click();
      await item(manager, name).click();
      await expect(sidebar).not.toBeInViewport();
      await expect(toggle).toBeVisible();
    }
    await toggle.click();
    await item(manager, "Rules").click();
    await manager.getByRole("button", { name: /^New( N)?$/ }).click();
    await manager.getByRole("dialog", { name: "New rule" }).getByRole("button", { name: /^Blank rule/ }).click();
    await expect(manager.getByRole("textbox", { name: "Rule name" })).toBeVisible();
    await toggle.click();
    await expect(sidebar).toBeInViewport();
  });

  test("on a phone, the open drawer keeps Tab inside it with the page behind inert, and the view it opens takes focus", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await manager.setViewportSize({ width: 390, height: 800 });
    await expect.poll(() => titles(manager)).toHaveLength(5);
    const toggle = manager.getByRole("button", { name: "Library", exact: true });
    const main = manager.locator("#manager > .main");
    const inDrawer = () => manager.evaluate(() => document.getElementById("sidebar")?.contains(document.activeElement) ?? false);

    await toggle.click();
    await expect(item(manager, "All")).toBeFocused();
    await expect(main).toHaveAttribute("inert", "");
    for (const key of ["Tab", "Shift+Tab"]) {
      for (let press = 0; press < 12; press++) {
        await manager.keyboard.press(key);
        expect(await inDrawer()).toBe(true);
      }
    }

    await item(manager, "Cooking").click();
    await expect.poll(() => titles(manager)).toEqual(["Lentil soup", "Sourdough bread"]);
    await expect(manager.getByRole("grid", { name: "Bookmarks" })).toBeFocused();
    await expect(main).not.toHaveAttribute("inert");
    await toggle.click();
    await item(manager, "Settings").click();
    await expect(manager.getByRole("heading", { name: "Settings", exact: true })).toBeFocused();
    await toggle.click();
    await item(manager, "History").focus();
    await manager.keyboard.press("Enter");
    await expect(manager.getByRole("heading", { name: "History", exact: true })).toBeFocused();
  });
});

test.describe("collections", () => {
  test("are created inside the chosen one, renamed, refused a name taken beside them, and moved", async ({ openManager, withStore, storedLog }) => {
    const { collections } = await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await item(manager, "Cooking").click();

    await manager.getByRole("button", { name: "New collection" }).click();
    const dialog = manager.getByRole("dialog", { name: "New collection" });
    await expect(dialog.getByLabel("Inside")).toHaveValue(collections["Cooking"] as string);
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("Enter a name.");
    await dialog.getByLabel("Name").fill("  Baking  ");
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(item(manager, "Baking")).toHaveAttribute("aria-level", "2");
    await expect(item(manager, "Baking")).toBeFocused();

    await manager.getByRole("button", { name: "New collection" }).click();
    await dialog.getByLabel("Name").fill("BAKING");
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("Another collection there has this name.");
    await dialog.getByLabel("Inside").selectOption("");
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(item(manager, "BAKING")).toHaveAttribute("aria-level", "1");

    await item(manager, "BAKING").click({ button: "right" });
    await manager.getByRole("menuitem", { name: "Rename…" }).click();
    const rename = manager.getByRole("dialog", { name: "Rename collection" });
    await rename.getByLabel("Name").fill("Cooking");
    await rename.getByRole("button", { name: "Rename" }).click();
    await expect(rename.getByRole("alert")).toHaveText("Another collection there has this name.");
    await rename.getByLabel("Name").fill("Bakeries");
    await rename.getByRole("button", { name: "Rename" }).click();
    await expect(item(manager, "Bakeries")).toBeVisible();

    await item(manager, "Work").click({ button: "right" });
    await manager.getByRole("menuitem", { name: "Move to…" }).click();
    const move = manager.getByRole("dialog", { name: "Move Work" });
    await expect(move.getByRole("option")).toHaveCount(4);
    await move.getByLabel("Move to").selectOption(collections["Cooking"] as string);
    await move.getByRole("button", { name: "Move" }).click();
    await expect(item(manager, "Work")).toHaveAttribute("aria-level", "2");
    await expect(item(manager, "bkmrk")).toHaveAttribute("aria-level", "4");
    await expect.poll(() => countOf(manager, "Cooking")).toBe("4");

    expect((await storedLog()).slice(-4).map((entry) => (entry as LogRow).op.type)).toEqual(["create", "create", "update", "update"]);
  });

  test("nest at most 32 deep: a create and a move that go deeper are refused with the reason", async ({ openManager, withStore, storedLog }) => {
    const levels = Array.from({ length: 32 }, (_, i): SeedCollection => ({ name: `Level ${i + 1}`, ...(i > 0 && { parent: `Level ${i}` }) }));
    const { collections } = await seedLibrary(withStore, { collections: [...levels, { name: "Top" }, { name: "Inner", parent: "Top" }], bookmarks: [] });
    const manager = await openManager();
    await expect(item(manager, "Level 32")).toHaveAttribute("aria-level", "32");
    const before = (await storedLog()).length;

    await item(manager, "Level 32").click();
    await manager.getByRole("button", { name: "New collection" }).click();
    const dialog = manager.getByRole("dialog", { name: "New collection" });
    await dialog.getByLabel("Name").fill("Deeper");
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("Collections nest at most 32 deep.");
    await dialog.getByRole("button", { name: "Cancel" }).click();

    await item(manager, "Top").click({ button: "right" });
    await manager.getByRole("menuitem", { name: "Move to…" }).click();
    const move = manager.getByRole("dialog", { name: "Move Top" });
    await move.getByLabel("Move to").selectOption(collections["Level 31"] as string);
    await move.getByRole("button", { name: "Move" }).click();
    await expect(move.getByRole("alert")).toHaveText("Collections nest at most 32 deep.");
    expect(await storedLog()).toHaveLength(before);
    await move.getByLabel("Move to").selectOption(collections["Level 30"] as string);
    await move.getByRole("button", { name: "Move" }).click();
    await expect(item(manager, "Inner")).toHaveAttribute("aria-level", "32");
  });

  test("delete keeps the bookmarks, moves the collections inside up one level, and is one undoable group", async ({ openManager, withStore, storedBookmarks, storedLog }) => {
    const { collections, bookmarks } = await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await item(manager, "Projects").click();
    await expect.poll(() => titles(manager)).toEqual(["Project plan"]);
    const before = (await storedLog()).length;

    await item(manager, "Projects").click({ button: "right" });
    await manager.getByRole("menuitem", { name: "Delete…" }).click();
    const dialog = manager.getByRole("dialog", { name: "Delete Projects?" });
    await expect(dialog).toContainText("Its bookmarks stay. Collections inside it move up one level.");
    await dialog.getByRole("button", { name: "Delete" }).click();

    await expect(item(manager, "Work")).toHaveAttribute("aria-selected", "true");
    expect(query(manager)).toBe(`?c=${collections["Work"]}`);
    await expect(item(manager, "Projects")).toHaveCount(0);
    await expect(item(manager, "bkmrk")).toHaveAttribute("aria-level", "2");

    const stored = await storedBookmarks();
    expect(live(stored)).toHaveLength(BOOKMARKS.length);
    expect(stored.find((bookmark) => bookmark.id === bookmarks[0])?.collections).toEqual([collections["bkmrk"]]);
    expect(stored.find((bookmark) => bookmark.id === bookmarks[4])?.collections).toEqual([]);

    const log = ((await storedLog()) as LogRow[]).slice(before);
    expect(groups(log)).toHaveLength(1);
    expect(log.map((entry) => `${entry.op.kind} ${entry.op.type}`).sort()).toEqual(["bookmark update", "collection delete", "collection update"]);
  });

  test("delete renames a collection moving up beside one with its name, and says so first", async ({ openManager, withStore }) => {
    const { collections } = await seedLibrary(withStore, { collections: [...COLLECTIONS, { name: "research", parent: "Projects" }], bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await item(manager, "Projects").click({ button: "right" });
    await manager.getByRole("menuitem", { name: "Delete…" }).click();
    const dialog = manager.getByRole("dialog", { name: "Delete Projects?" });
    await expect(dialog).toContainText("Work already has a collection named research, so the one moving up gets “(Projects)” added to its name.");
    await dialog.getByRole("button", { name: "Delete" }).click();
    await expect(item(manager, "research \\(Projects\\)")).toHaveAttribute("aria-level", "2");
    await expect(item(manager, "Research")).toHaveAttribute("aria-level", "2");
    const stored = await withStore(async (store, id) => (await store.db.collections.get(id as never))?.name, collections["research"]);
    expect(stored).toBe("research (Projects)");
  });
});

test.describe("tags", () => {
  test("rename everywhere, merging into a tag a bookmark has, and remove from all, each as one group", async ({ openManager, withStore, storedBookmarks, storedLog }) => {
    const { bookmarks } = await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await item(manager, "planning").click();
    await expect.poll(() => titles(manager)).toEqual(["Project plan"]);
    let before = (await storedLog()).length;

    await item(manager, "planning").click({ button: "right" });
    await manager.getByRole("menuitem", { name: "Rename…" }).click();
    const rename = manager.getByRole("dialog", { name: "Rename tag" });
    await rename.getByLabel("Name").fill("Work");
    await rename.getByRole("button", { name: "Rename" }).click();
    await expect(rename).toHaveCount(0);
    await expect.poll(() => query(manager)).toBe("?tag=work");
    await expect.poll(() => titles(manager)).toEqual(["Reading papers", "Project plan"]);
    await expect(item(manager, "planning")).toHaveCount(0);

    let stored = await storedBookmarks();
    expect(stored.find((bookmark) => bookmark.id === bookmarks[0])?.tags).toEqual(["work"]);
    expect(stored.find((bookmark) => bookmark.id === bookmarks[4])?.tags).toEqual(["work"]);
    let log = ((await storedLog()) as LogRow[]).slice(before);
    expect(groups(log)).toHaveLength(1);
    expect(log).toHaveLength(2);

    before = (await storedLog()).length;
    await item(manager, "work").click({ button: "right" });
    await manager.getByRole("menuitem", { name: "Remove from all…" }).click();
    const remove = manager.getByRole("dialog", { name: "Remove work from all bookmarks?" });
    await expect(remove).toContainText("3 bookmarks have it.");
    await remove.getByRole("button", { name: "Remove" }).click();
    await expect.poll(() => query(manager)).toBe("");
    await expect(item(manager, "work")).toHaveCount(0);
    stored = await storedBookmarks();
    expect(stored.filter((bookmark) => bookmark.tags.includes("work"))).toEqual([]);
    expect(live(stored)).toHaveLength(BOOKMARKS.length);
    log = ((await storedLog()) as LogRow[]).slice(before);
    expect(groups(log)).toHaveLength(1);
    expect(log).toHaveLength(3);
  });

  test("removing a tag another device sent in capitals leaves its lowercase twin", async ({ openManager, withStore, storedBookmarks }) => {
    const { bookmarks } = await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/news", title: "Front page", tags: ["news"] }] });
    await withStore(
      async (store, { id, group }) => {
        const stamp = `${Date.now().toString(16).padStart(12, "0")}-0000-bbbbbbbbbbbbbbbb`;
        await store.merge([{ v: 1, stamp: stamp as never, group: group as never, actor: { type: "user" }, op: { kind: "bookmark", type: "update", id: id as never, set: {}, add: { tags: ["News"] }, remove: {} } }]);
      },
      { id: bookmarks[0], group: "0190d4a5-0000-7000-8000-000000000002" },
    );
    const manager = await openManager();
    await expect(item(manager, "News")).toHaveCount(1);
    await expect(item(manager, "news")).toHaveCount(1);
    await item(manager, "News").click({ button: "right" });
    await manager.getByRole("menuitem", { name: "Remove from all…" }).click();
    await manager.getByRole("dialog", { name: "Remove News from all bookmarks?" }).getByRole("button", { name: "Remove" }).click();
    await expect(item(manager, "News")).toHaveCount(0);
    await expect(item(manager, "news")).toHaveCount(1);
    expect((await storedBookmarks())[0]?.tags).toEqual(["news"]);
  });

  test("the Archived view lists the tags of archived bookmarks, and a tag only they have says so", async ({ extensionId, openManager, withStore, storedBookmarks }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: [...BOOKMARKS, { address: "https://example.com/attic", title: "Attic", tags: ["attic"], archived: true }] });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await expect(item(manager, "recipe")).toHaveCount(1);
    await expect(item(manager, "attic")).toHaveCount(0);

    await item(manager, "Archive").click();
    await expect.poll(() => titles(manager)).toEqual(["Attic", "Old roadmap"]);
    expect(await countOf(manager, "attic")).toBe("1");
    expect(await countOf(manager, "planning")).toBe("1");
    await expect(item(manager, "recipe")).toHaveCount(0);

    await item(manager, "attic").click({ button: "right" });
    await manager.getByRole("menuitem", { name: "Rename…" }).click();
    const rename = manager.getByRole("dialog", { name: "Rename tag" });
    await rename.getByLabel("Name").fill("loft");
    await rename.getByRole("button", { name: "Rename" }).click();
    await expect(item(manager, "loft")).toHaveCount(1);
    expect((await storedBookmarks()).find((bookmark) => bookmark.address === "https://example.com/attic")?.tags).toEqual(["loft"]);

    await manager.goto(managerUrl(extensionId, "?tag=loft"));
    await expect(manager.locator(".empty")).toHaveText("Only archived bookmarks have the tag “loft”.");
    await expect(item(manager, "loft")).toHaveAttribute("aria-selected", "true");
  });
});

test.describe("All tags", () => {
  test("lists every tag with the count its view lists, a tag only archived bookmarks have included, and filters and sorts them", async ({ extensionId, openManager, withStore }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: [...BOOKMARKS, { address: "https://example.com/attic", title: "Attic", tags: ["attic"], archived: true }] });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await item(manager, "All tags").click();
    await expect.poll(() => query(manager)).toBe("?view=tags");
    await expect(manager.locator(".tags-view h2")).toHaveText("Tags");
    await expect(manager.locator(".tags-view .count")).toHaveText("6");
    const filter = manager.getByRole("searchbox", { name: "Filter tags" });
    await expect(filter).toBeFocused();
    const list = manager.getByRole("list", { name: "Tags" });
    await expect(list.locator(".name")).toHaveText(["recipe", "work", "planning", "baking", "research", "attic"]);
    await expect(list.locator(".tally")).toHaveText(["2", "2", "1", "1", "1", "0 · 1 archived"]);

    for (const [tag, rows] of [
      ["planning", ["Project plan"]],
      ["work", ["Reading papers", "Project plan"]],
    ] as const) {
      await list.getByRole("link", { name: new RegExp(`^${tag} `) }).click();
      await expect.poll(() => query(manager)).toBe(`?tag=${tag}`);
      await expect.poll(() => titles(manager)).toEqual(rows);
      await manager.goBack();
      await expect(list).toBeVisible();
    }
    await list.getByRole("link", { name: /^attic / }).click();
    await expect(manager.locator(".empty")).toHaveText("Only archived bookmarks have the tag “attic”.");
    await manager.goto(managerUrl(extensionId, "?view=tags"));
    await expect(filter).toBeFocused();

    await filter.fill("r");
    await expect(list.locator(".name")).toHaveText(["recipe", "work", "research"]);
    await filter.fill("rec");
    await filter.press("Enter");
    await expect.poll(() => query(manager)).toBe("?tag=recipe");
    await manager.goBack();
    await filter.fill("nothing");
    await expect(manager.getByText("No tags have “nothing”")).toBeVisible();
    await filter.fill("");

    await manager.getByRole("button", { name: "Sort: Most used" }).click();
    await manager.getByRole("menuitemradio", { name: "A–Z" }).click();
    await expect(list.locator(".name")).toHaveText(["attic", "baking", "planning", "recipe", "research", "work"]);
  });

  test("works from the keyboard, and renames and removes a tag with a confirmation and Undo", async ({ extensionId, openManager, withStore, storedBookmarks }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await manager.goto(managerUrl(extensionId, "?view=tags"));
    const filter = manager.getByRole("searchbox", { name: "Filter tags" });
    await expect(filter).toBeFocused();
    const list = manager.getByRole("list", { name: "Tags" });
    await expect(list.locator(".name")).toHaveText(["recipe", "work", "planning", "baking", "research"]);
    const focused = () => manager.evaluate(() => document.activeElement?.getAttribute("data-tag"));

    await filter.press("ArrowDown");
    await expect.poll(focused).toBe("recipe");
    await manager.keyboard.press("ArrowRight");
    await expect.poll(focused).toBe("work");
    await manager.keyboard.press("j");
    await expect.poll(focused).toBe("planning");
    await manager.keyboard.press("k");
    await expect.poll(focused).toBe("work");
    await manager.keyboard.press("End");
    await expect.poll(focused).toBe("research");
    await manager.keyboard.press("Home");
    await expect.poll(focused).toBe("recipe");
    await manager.keyboard.press("ArrowUp");
    await expect(filter).toBeFocused();
    await manager.keyboard.press("Tab");
    await expect.poll(focused).toBe("recipe");
    await manager.keyboard.press("ArrowDown");
    await expect.poll(focused).toBe("work");

    await manager.keyboard.press("j");
    await expect.poll(focused).toBe("planning");
    await manager.keyboard.press("F2");
    const rename = manager.getByRole("dialog", { name: "Rename tag" });
    await expect(rename.getByLabel("Name")).toHaveValue("planning");
    await rename.getByLabel("Name").fill("roadmap");
    await rename.getByRole("button", { name: "Rename" }).click();
    await expect(rename).toHaveCount(0);
    await expect(list.locator(".name")).toHaveText(["recipe", "work", "roadmap", "baking", "research"]);
    await expect.poll(focused).toBe("roadmap");
    expect((await storedBookmarks()).filter((bookmark) => bookmark.tags.includes("roadmap")).map((bookmark) => bookmark.title).sort()).toEqual(["Old roadmap", "Project plan"]);
    await manager.getByRole("group", { name: "Last change" }).getByRole("button", { name: "Undo" }).click();
    await expect(list.locator(".name")).toHaveText(["recipe", "work", "planning", "baking", "research"]);
    await expect.poll(async () => (await storedBookmarks()).filter((bookmark) => bookmark.tags.includes("planning")).length).toBe(2);

    await list.getByRole("link", { name: /^planning / }).focus();
    await manager.keyboard.press("Delete");
    let remove = manager.getByRole("dialog", { name: "Remove planning from all bookmarks?" });
    await expect(remove).toContainText("2 bookmarks have it.");
    await remove.getByRole("button", { name: "Cancel" }).click();
    await expect(remove).toHaveCount(0);
    await expect.poll(focused).toBe("planning");
    await expect(list.locator(".name")).toHaveText(["recipe", "work", "planning", "baking", "research"]);

    await manager.keyboard.press("Shift+F10");
    await manager.getByRole("menu", { name: "planning actions" }).getByRole("menuitem", { name: "Remove from all…" }).click();
    remove = manager.getByRole("dialog", { name: "Remove planning from all bookmarks?" });
    await remove.getByRole("button", { name: "Remove" }).click();
    await expect(list.locator(".name")).toHaveText(["recipe", "work", "baking", "research"]);
    await expect.poll(focused).toBe("baking");
    expect((await storedBookmarks()).filter((bookmark) => bookmark.tags.includes("planning"))).toEqual([]);
    await manager.getByRole("group", { name: "Last change" }).getByRole("button", { name: "Undo" }).click();
    await expect(list.locator(".name")).toHaveText(["recipe", "work", "planning", "baking", "research"]);
  });
});

test.describe("bulk edit", () => {
  test("the summary's note field adds its text after any note each ticked bookmark has, never replacing one, in one group that Undo reverts", async ({ openManager, withStore, storedBookmarks, storedLog }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await row(manager, "Sourdough bread").getByRole("checkbox", { name: "Select" }).check();
    await row(manager, "Lentil soup").getByRole("checkbox", { name: "Select" }).check();
    const note = manager.getByRole("region", { name: "Selection" }).getByRole("textbox", { name: "Note" });
    await expect(note).toHaveAttribute("placeholder", "Add a note to all 2");
    await expect(note).toHaveAccessibleDescription(/^This goes after any note already there\./);
    const notes = async () => Object.fromEntries((await storedBookmarks()).filter((bookmark) => ["Sourdough bread", "Lentil soup"].includes(bookmark.title)).map((bookmark) => [bookmark.title, bookmark.notes]));
    const groups = async () => new Set(((await storedLog()) as LogRow[]).map((entry) => entry.group)).size;
    const before = await groups();

    await note.fill("   ");
    await note.press("Enter");
    expect(await notes()).toEqual({ "Sourdough bread": "Rye flour", "Lentil soup": "" });

    await note.fill("Check the oven");
    await note.press("Shift+Enter");
    await note.pressSequentially("at 220");
    await note.press("Enter");
    await expect(manager.locator(".toast-text")).toHaveText("Edited 2 bookmarks");
    expect(await notes()).toEqual({ "Sourdough bread": "Rye flour\n\nCheck the oven\nat 220", "Lentil soup": "Check the oven\nat 220" });
    await expect(note).toHaveValue("");
    expect(await groups()).toBe(before + 1);

    await manager.getByRole("group", { name: "Last change" }).getByRole("button", { name: "Undo" }).click();
    await expect.poll(notes).toEqual({ "Sourdough bread": "Rye flour", "Lentil soup": "" });
  });

  test("a note typed on while the one before it is written stays in the field", async ({ extensionPage, openManager, withStore, storedBookmarks }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    for (const title of ["Loose page", "Lentil soup"]) await row(manager, title).getByRole("checkbox", { name: "Select" }).check();
    const note = manager.getByRole("region", { name: "Selection" }).getByRole("textbox", { name: "Note" });
    await note.fill("First");
    await holdWrites(extensionPage);
    await note.press("Enter");
    await note.fill("Second");
    await releaseWrites(extensionPage);
    await expect(manager.locator(".toast-text")).toHaveText("Edited 2 bookmarks");
    expect((await storedBookmarks()).find((bookmark) => bookmark.title === "Loose page")?.notes).toBe("First");
    await expect(note).toHaveValue("Second");
  });

  test("clearing more than one tick says so with Select again, which ticks again the ones that still exist, and the footer says what Enter does then", async ({ extensionPage, openManager, withStore }) => {
    const { bookmarks } = await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    const three = ["Loose page", "Lentil soup", "Sourdough bread"];
    const tick = async (titles: string[]) => {
      for (const title of titles) await row(manager, title).getByRole("checkbox", { name: "Select" }).check();
      await expect.poll(() => ticked(manager)).toEqual(titles);
    };
    const restore = manager.getByRole("group", { name: "Last change" }).getByRole("button", { name: "Select again" });
    const pairs = () => manager.locator(".key-footer .pair").evaluateAll((elements) => elements.map((element) => (element as HTMLElement).innerText.replace(/\s+/g, " ").trim()));

    await tick(three);
    await manager.getByRole("grid").focus();
    await manager.keyboard.press("Escape");
    await expect.poll(() => ticked(manager)).toEqual([]);
    await expect(manager.locator(".toast-text")).toHaveText("Cleared 3 selected");
    await expect.poll(pairs).toContain("↵ Details");
    const highlighted = await manager.getByRole("grid").evaluate((element) => document.getElementById(element.getAttribute("aria-activedescendant") ?? "")?.querySelector(".title")?.textContent);
    await manager.keyboard.press("Enter");
    await expect(manager.getByRole("region", { name: "Bookmark" }).getByRole("textbox", { name: "Title" })).toHaveValue(highlighted ?? "");
    await expect(selectionBar(manager)).toHaveCount(0);
    await restore.click();
    await expect.poll(() => ticked(manager)).toEqual(three);
    await expect(selectedCount(manager)).toHaveText("3 selected");

    await selectionBar(manager).getByRole("button", { name: "Clear" }).click();
    await expect(manager.locator(".toast-text")).toHaveText("Cleared 3 selected");
    const soup = bookmarks[BOOKMARKS.findIndex((bookmark) => bookmark.title === "Lentil soup")];
    expect(await extensionPage.evaluate((message) => chrome.runtime.sendMessage(message), { type: "bulk", ids: [soup], action: { type: "remove" } })).toMatchObject({ ok: true });
    await expect.poll(() => titles(manager)).toHaveLength(4);
    await restore.click();
    await expect.poll(() => ticked(manager)).toEqual(["Loose page", "Sourdough bread"]);
    await expect(selectedCount(manager)).toHaveText("2 selected");

    await selectionBar(manager).getByRole("button", { name: "Clear" }).click();
    await expect(manager.locator(".toast-text")).toHaveText("Cleared 2 selected");
    await tick(["Loose page"]);
    await manager.getByRole("grid").focus();
    await manager.keyboard.press("Escape");
    await expect.poll(() => ticked(manager)).toEqual([]);
    await expect(manager.locator(".toast-text")).not.toHaveText(/Cleared 1/, { timeout: 5_000 });
  });

  test("Escape in the summary's note field drops the typing with Restore, then leaves the field, and only an Escape outside it clears the ticks", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    for (const title of ["Sourdough bread", "Lentil soup"]) await row(manager, title).getByRole("checkbox", { name: "Select" }).check();
    const note = manager.getByRole("region", { name: "Selection" }).getByRole("textbox", { name: "Note" });

    await note.fill("  Check the oven");
    await note.press("Escape");
    await expect(note).toHaveValue("");
    await expect(note).toBeFocused();
    await expect(manager.locator(".toast-text")).toHaveText("Discarded the note");
    await manager.getByRole("group", { name: "Last change" }).getByRole("button", { name: "Restore" }).click();
    await expect(note).toHaveValue("  Check the oven");
    await expect(note).toBeFocused();

    await note.press("Escape");
    await expect(note).toHaveValue("");
    await note.press("Escape");
    await expect(note).not.toBeFocused();
    await expect(manager.getByRole("grid")).toBeFocused();
    await expect(selectedCount(manager)).toHaveText("2 selected");

    await manager.keyboard.press("Escape");
    await expect.poll(() => ticked(manager)).toEqual([]);
    await expect(manager.locator(".toast-text")).toHaveText("Cleared 2 selected");
  });

  test("the toast shows clear of the File picker over the ticks, so its Undo takes a click with the picker open", async ({ openManager, withStore, storedBookmarks }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await manager.setViewportSize({ width: 1280, height: 800 });
    await expect.poll(() => titles(manager)).toHaveLength(5);
    for (const title of ["Loose page", "Lentil soup", "Sourdough bread"]) await row(manager, title).getByRole("checkbox", { name: "Select" }).check();
    const picker = await fileTicks(manager, "later");
    await expect(manager.locator(".toast-text")).toHaveText("Added “later” to 3 bookmarks");
    await expect(picker).toBeVisible();
    const undo = manager.getByRole("group", { name: "Last change" }).getByRole("button", { name: "Undo" });
    const box = await undo.boundingBox();
    if (box === null) throw new Error("Undo isn't laid out.");
    const hit = await undo.evaluate((button, [x, y]) => button.contains(document.elementFromPoint(x, y)), [box.x + box.width / 2, box.y + box.height / 2] as const);
    expect(hit).toBe(true);
    const shown = await manager.locator(".file-picker").boundingBox();
    if (shown === null) throw new Error("The picker isn't laid out.");
    expect(box.y + box.height).toBeLessThanOrEqual(shown.y);
    const tagged = async () => (await storedBookmarks()).filter((bookmark) => bookmark.tags.includes("later")).length;
    expect(await tagged()).toBe(3);
    await undo.click();
    await expect.poll(tagged).toBe(0);

    await manager.setViewportSize({ width: 1280, height: 420 });
    await fileTicks(manager, "short");
    await expect(manager.locator(".toast-text")).toHaveText("Added “short” to 3 bookmarks");
    await manager.waitForTimeout(300);
    const placed = await manager.evaluate(() => {
      const toast = document.querySelector(".toast")?.getBoundingClientRect();
      const picker = document.querySelector(".file-picker")?.getBoundingClientRect();
      if (toast === undefined || picker === undefined) return undefined;
      const overlaps = toast.left < picker.right && toast.right > picker.left && toast.top < picker.bottom && toast.bottom > picker.top;
      return { inWindow: toast.top >= 0 && toast.bottom <= window.innerHeight && toast.left >= 0 && toast.right <= window.innerWidth, overlaps, toast: toast.toJSON(), picker: picker.toJSON() };
    });
    expect(placed?.inWindow).toBe(true);
    const shortBox = await undo.boundingBox();
    if (shortBox === null) throw new Error("Undo isn't laid out.");
    expect(await undo.evaluate((button, [x, y]) => button.contains(document.elementFromPoint(x, y)), [shortBox.x + shortBox.width / 2, shortBox.y + shortBox.height / 2] as const)).toBe(true);
  });

  test("the selection bar covers no row, the toast, or the key footer at 1280, 800, 600, 480, 390, and 320 pixels", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { bookmarks: Array.from({ length: 40 }, (_, i) => ({ address: `https://example.com/${i}`, title: `Page ${i}`, age: 40 - i })) });
    const manager = await openManager();
    const grid = manager.getByRole("grid");
    await expect(grid).toHaveAttribute("aria-rowcount", "40");
    await grid.focus();
    await manager.keyboard.press("ControlOrMeta+a");
    const overlaps = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    for (const width of [1280, 800, 600, 480, 390, 320]) {
      await manager.setViewportSize({ width, height: 800 });
      await grid.focus();
      await manager.keyboard.press("s");
      await expect(manager.locator(".toast-text")).toContainText("40 bookmarks");
      await grid.evaluate((element) => (element.scrollTop = element.scrollHeight));
      await expect(manager.getByRole("row", { name: /Page 0\b/ })).toBeInViewport();
      await manager.waitForTimeout(400);
      const covered = await manager.evaluate(() => {
        const box = (element: Element | null) => element?.getBoundingClientRect();
        const bar = box(document.querySelector("[role=toolbar][aria-label=Selection]"));
        const last = [...document.querySelectorAll("[role=row]")].at(-1);
        const footer = [...document.querySelectorAll(".key-footer")].find((element) => element.checkVisibility());
        return { bar, row: box(last ?? null), toast: box(document.querySelector(".toast")), footer: footer && box(footer) };
      });
      const { bar: barBox, ...rest } = covered;
      expect(barBox, `${width}`).toBeDefined();
      for (const [name, other] of Object.entries(rest)) if (other !== undefined && barBox !== undefined) expect(overlaps(barBox, other), `${width}: the bar covers the ${name}`).toBe(false);
      expect(covered.toast, `${width}`).toBeDefined();
    }
  });

  test("the selection bar fits from 1280 down to 320 pixels with a four-digit count and ticks the search leaves out, folding actions into More", async ({ openManager, withStore }) => {
    test.setTimeout(90_000);
    await seedLibrary(withStore, { bookmarks: Array.from({ length: 1200 }, (_, i) => ({ address: `https://example.com/${i}`, title: `Page ${i}`, age: 1200 - i })) });
    const manager = await openManager();
    const grid = manager.getByRole("grid");
    await expect(grid).toHaveAttribute("aria-rowcount", "1200");
    await grid.focus();
    await manager.keyboard.press("ControlOrMeta+a");
    await expect(selectedCount(manager)).toHaveText("1,200 selected");
    await manager.getByRole("combobox", { name: "Search bookmarks" }).fill("7");
    await expect(selectedCount(manager)).toHaveText(/^1,200 selected, [\d,]+ not shown$/);
    const bar = selectionBar(manager);
    const more = bar.getByRole("button", { name: "More" });
    for (const width of [1280, 800, 600, 480, 390, 320]) {
      await manager.setViewportSize({ width, height: 800 });
      await manager.waitForTimeout(400);
      const fit = await manager.evaluate(() => {
        const bar = document.querySelector<HTMLElement>("[role=toolbar][aria-label=Selection]");
        const inside = (element: Element | null | undefined) => {
          const box = element?.getBoundingClientRect();
          return box !== undefined && box.width > 0 && box.left >= 0 && box.right <= window.innerWidth;
        };
        const named = (name: string) => [...(bar?.querySelectorAll("button") ?? [])].find((button) => button.getAttribute("aria-label") === name || button.textContent?.trim().startsWith(name));
        return {
          page: document.documentElement.scrollWidth <= window.innerWidth,
          bar: bar !== null && bar.scrollWidth <= bar.clientWidth + 1 && inside(bar),
          count: inside(bar?.querySelector(".count")),
          more: inside(named("More")),
          clear: inside(named("Clear")),
        };
      });
      expect(fit, `${width}`).toEqual({ page: true, bar: true, count: true, more: true, clear: true });
    }
    await more.click();
    const items = manager.getByRole("menu", { name: "More" }).getByRole("menuitem");
    await expect(items.filter({ hasText: "Open all" })).toHaveCount(1);
    const unlisted = (await bar.getByRole("button", { name: /not shown$/ }).count()) + (await items.filter({ hasText: /Show [\d,]+ not shown/ }).count());
    expect(unlisted).toBe(1);
    await manager.keyboard.press("Escape");
  });

  test("at 1280 pixels beside the summary, the selection bar shows every action with a two- and a three-digit count, dropping Clear's Esc first", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { bookmarks: Array.from({ length: 150 }, (_, i) => ({ address: `https://example.com/${i}`, title: `Page ${i}`, notes: i < 12 ? "few" : "", age: 150 - i })) });
    const manager = await openManager();
    await manager.setViewportSize({ width: 1280, height: 800 });
    const grid = manager.getByRole("grid");
    const search = manager.getByRole("combobox", { name: "Search bookmarks" });
    await expect(grid).toHaveAttribute("aria-rowcount", "150");
    await search.fill("few");
    await expect(grid).toHaveAttribute("aria-rowcount", "12");
    await grid.focus();
    await manager.keyboard.press("ControlOrMeta+a");
    await search.fill("");
    await expect(grid).toHaveAttribute("aria-rowcount", "150");
    const bar = selectionBar(manager);
    for (const shown of ["12 selected", "150 selected"]) {
      if (shown === "150 selected") {
        await grid.focus();
        await manager.keyboard.press("ControlOrMeta+a");
      }
      await expect(selectedCount(manager)).toHaveText(shown);
      await expect(manager.getByRole("region", { name: "Selection" })).toBeVisible();
      for (const name of ["Open all", "Star", "Add to", "Copy", "Archive", "More", "Clear"]) await expect(bar.getByRole("button", { name, exact: true }), `${shown}: ${name}`).toBeVisible();
      expect(await bar.evaluate((element) => element.scrollWidth <= element.clientWidth + 1), shown).toBe(true);
      await expect(bar.locator(".esc"), shown).toBeHidden();
    }
  });

  test("a double click on the selection bar's Star and Archive acts once", async ({ openManager, withStore, storedBookmarks, storedLog }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await row(manager, "Sourdough bread").getByRole("checkbox", { name: "Select" }).check();
    await row(manager, "Lentil soup").getByRole("checkbox", { name: "Select" }).check();
    const bar = selectionBar(manager);
    const picked = async () => (await storedBookmarks()).filter((bookmark) => ["Sourdough bread", "Lentil soup"].includes(bookmark.title));
    const groups = async () => new Set(((await storedLog()) as LogRow[]).map((entry) => entry.group)).size;
    const before = await groups();

    // A second press would unstar them again, since Star reads Unstar once all are starred.
    await bar.getByRole("button", { name: "Star" }).dblclick();
    await expect(bar.getByRole("button", { name: "Unstar" })).toBeVisible();
    expect((await picked()).map((bookmark) => bookmark.starred)).toEqual([true, true]);
    expect(await groups()).toBe(before + 1);

    await bar.getByRole("button", { name: "Archive" }).dblclick();
    await expect(manager.locator(".toast-text")).toHaveText("Archived 2 bookmarks");
    await expect.poll(async () => (await picked()).map((bookmark) => bookmark.archived)).toEqual([true, true]);
    expect(await groups()).toBe(before + 2);
  });

  for (const layout of ["list", "cards"] as const) {
    test(`Shift, Ctrl, the checkboxes, Ctrl+A, and Escape pick rows, and the address leaves the pick out, in the ${layout}`, async ({ extensionPage, openManager, withStore }) => {
      await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
      await extensionPage.evaluate((layout) => localStorage.setItem("bkmrk.layout", layout), layout);
      const next = layout === "cards" ? "ArrowRight" : "ArrowDown";
      const previous = layout === "cards" ? "ArrowLeft" : "ArrowUp";
      const manager = await openManager();
      await expect(manager.locator(".viewport.cards")).toHaveCount(layout === "cards" ? 1 : 0);
      await expect.poll(() => titles(manager)).toEqual(["Loose page", "Lentil soup", "Sourdough bread", "Reading papers", "Project plan"]);
      const selection = manager.getByRole("region", { name: "Selection" });

      await row(manager, "Lentil soup").click();
      await row(manager, "Reading papers").click({ modifiers: ["Shift"] });
      await expect(selectedCount(manager)).toHaveText("3 selected");
      expect(query(manager)).toBe("");
      await row(manager, "Sourdough bread").click({ modifiers: ["ControlOrMeta"] });
      await expect(selectedCount(manager)).toHaveText("2 selected");
      await row(manager, "Loose page").getByRole("checkbox", { name: "Select" }).check();
      await expect(selectedCount(manager)).toHaveText("3 selected");
      await expect(manager.getByRole("row", { selected: true })).toHaveCount(3);

      await row(manager, "Project plan").click({ modifiers: ["Shift"] });
      await expect(selectedCount(manager)).toHaveText("5 selected");

      await manager.keyboard.press("Escape");
      await expect(selection).toHaveCount(0);
      await expect(manager.getByRole("row", { selected: true })).toHaveCount(0);

      await row(manager, "Lentil soup").click();
      await manager.keyboard.press("ControlOrMeta+a");
      await expect(selectedCount(manager)).toHaveText("5 selected");
      await manager.keyboard.press("Escape");

      await row(manager, "Loose page").click();
      await manager.keyboard.press(`Shift+${next}`);
      await manager.keyboard.press(`Shift+${next}`);
      await expect(selectedCount(manager)).toHaveText("3 selected");
      await manager.keyboard.press(`Shift+${previous}`);
      await expect(selectedCount(manager)).toHaveText("2 selected");
    });
  }

  test("while rows are ticked, a plain click anywhere on a row ticks or unticks only that row, and only Escape, Clear, or unticking the last row clears them", async ({
    context,
    openManager,
    withStore,
  }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toEqual(["Loose page", "Lentil soup", "Sourdough bread", "Reading papers", "Project plan"]);
    const selection = manager.getByRole("region", { name: "Selection" });
    const detail = manager.getByRole("region", { name: "Bookmark" });
    const box = (title: string) => row(manager, title).getByRole("checkbox", { name: "Select" });
    const three = ["Loose page", "Lentil soup", "Sourdough bread"];
    const tickThree = async () => {
      for (const title of three) await box(title).check();
      await expect.poll(() => ticked(manager)).toEqual(three);
    };
    const pages = context.pages().length;

    await box("Loose page").check();
    await expect(selectedCount(manager)).toHaveText("1 selected");
    await expect(detail).toHaveCount(0);
    await row(manager, "Lentil soup").click();
    await expect(selectedCount(manager)).toHaveText("2 selected");
    await box("Sourdough bread").check();
    await expect.poll(() => ticked(manager)).toEqual(three);

    const fourth = row(manager, "Reading papers");
    const beside = async (dx: number, dy: number) => {
      const rect = await box("Reading papers").boundingBox();
      if (rect === null) throw new Error("The checkbox isn't laid out.");
      return { x: rect.x + rect.width / 2 + dx, y: rect.y + rect.height / 2 + dy };
    };
    const gestures: [string, () => Promise<void>][] = [
      [
        "the row's body",
        async () => {
          const rect = await fourth.boundingBox();
          if (rect === null) throw new Error("The row isn't laid out.");
          await fourth.click({ position: { x: rect.width - 6, y: rect.height / 2 } });
        },
      ],
      ["its title", () => fourth.getByRole("link").click()],
      ["its date", () => fourth.locator(".date").click()],
      [
        "beside its checkbox",
        async () => {
          const { x, y } = await beside(13, 0);
          await manager.mouse.click(x, y);
        },
      ],
      [
        "below its checkbox",
        async () => {
          const { x, y } = await beside(0, 13);
          await manager.mouse.click(x, y);
        },
      ],
    ];
    for (const [where, click] of gestures) {
      await click();
      await expect.poll(() => ticked(manager), where).toEqual([...three, "Reading papers"]);
      await expect(selectedCount(manager), where).toHaveText("4 selected");
      await click();
      await expect.poll(() => ticked(manager), where).toEqual(three);
    }
    await expect(detail).toHaveCount(0);
    expect(query(manager)).toBe("");
    expect(new URL(manager.url()).pathname).toBe("/manager.html");
    expect(context.pages()).toHaveLength(pages);

    await manager.keyboard.press("ArrowDown");
    await manager.keyboard.press("Enter");
    await expect.poll(() => ticked(manager)).toEqual([...three, "Project plan"]);
    await manager.keyboard.press(" ");
    await expect.poll(() => ticked(manager)).toEqual(three);

    const grid = manager.getByRole("grid");
    const gridRect = await grid.boundingBox();
    if (gridRect === null) throw new Error("The grid isn't laid out.");
    await grid.click({ position: { x: gridRect.width / 2, y: gridRect.height - 10 } });
    await manager.locator(".view-heading").click();
    await grid.focus();
    for (const key of ["ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]) await manager.keyboard.press(key);
    await selectionBar(manager).getByRole("button", { name: "Add to" }).click();
    await manager.keyboard.press("Escape");
    await manager.getByRole("combobox", { name: "Search bookmarks" }).click();
    await manager.keyboard.press("Tab");
    await expect(selectedCount(manager)).toHaveText("3 selected");
    expect(await ticked(manager)).toEqual(three);

    await grid.focus();
    await manager.keyboard.press("Escape");
    await expect(selection).toHaveCount(0);
    await expect.poll(() => ticked(manager)).toEqual([]);

    await tickThree();
    await selectionBar(manager).getByRole("button", { name: "Clear" }).click();
    await expect(selection).toHaveCount(0);
    await expect.poll(() => ticked(manager)).toEqual([]);

    await tickThree();
    await box("Loose page").uncheck();
    await row(manager, "Lentil soup").click();
    await expect(selectedCount(manager)).toHaveText("1 selected");
    await row(manager, "Sourdough bread").click();
    await expect(selection).toHaveCount(0);
    await expect(detail).toHaveCount(0);
    await expect(manager.getByRole("row", { selected: true })).toHaveCount(0);

    await row(manager, "Lentil soup").click();
    await expect(detail.getByLabel("Title")).toHaveValue("Lentil soup");
    await expect(manager).toHaveURL(/manager\.html\?id=/);
  });

  test("a row's checkbox takes clicks across the row's height and from its left edge", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    const detail = manager.getByRole("region", { name: "Bookmark" });

    const target = await row(manager, "Loose page").evaluate((element) => {
      const checkbox = element.querySelector("input[type=checkbox]") as HTMLInputElement;
      const rowRect = element.getBoundingClientRect();
      const boxRect = checkbox.getBoundingClientRect();
      const ticks = (x: number, y: number) => {
        const hit = document.elementFromPoint(x, y);
        return hit === checkbox || [...(checkbox.labels ?? [])].some((label) => label.contains(hit));
      };
      const [left, right, top, bottom] = [rowRect.left + 0.5, rowRect.left + 40.5, rowRect.top + 0.5, rowRect.bottom - 1.5];
      return {
        missed: [
          [left, top],
          [right, top],
          [left, bottom],
          [right, bottom],
        ].filter(([x, y]) => !ticks(x as number, y as number)),
        rowHeight: rowRect.height,
        box: { width: boxRect.width, height: boxRect.height },
      };
    });
    expect(target.missed).toEqual([]);
    expect(target.rowHeight).toBeGreaterThanOrEqual(36);
    expect(target.box.width).toBeLessThan(20);
    expect(target.box.height).toBeLessThan(20);

    for (const [title, dx, dy] of [
      ["Loose page", 8, 0],
      ["Lentil soup", 0, 10],
      ["Sourdough bread", -10, -10],
    ] as const) {
      const rect = await row(manager, title).getByRole("checkbox", { name: "Select" }).boundingBox();
      if (rect === null) throw new Error("The checkbox isn't laid out.");
      await manager.mouse.click(rect.x + rect.width / 2 + dx, rect.y + rect.height / 2 + dy);
      await expect.poll(() => ticked(manager), title).toEqual([title]);
      await expect(selectedCount(manager)).toHaveText("1 selected");
      await expect(detail).toHaveCount(0);
      await manager.keyboard.press("Escape");
      await expect.poll(() => ticked(manager)).toEqual([]);
    }
  });

  test("ticks stay across searches in a view, the pane counts the ones not shown, and actions and summaries cover all of them", async ({
    extensionPage,
    openManager,
    withStore,
    storedBookmarks,
  }) => {
    const { bookmarks } = await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const [papers, bread, soup] = [bookmarks[1], bookmarks[2], bookmarks[3]] as [string, string, string];
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    const heading = selectedCount(manager);
    const search = manager.getByRole("combobox", { name: "Search bookmarks" });
    const box = (title: string) => row(manager, title).getByRole("checkbox", { name: "Select" });

    await box("Lentil soup").check();
    await box("Sourdough bread").check();
    await search.fill("work");
    await expect.poll(async () => (await titles(manager)).sort()).toEqual(["Project plan", "Reading papers"]);
    await expect(heading).toHaveText("2 selected, 2 not shown");
    await box("Reading papers").check();
    await expect(heading).toHaveText("3 selected, 2 not shown");
    expect(query(manager)).toBe("?q=work");

    await expect(tagChips(manager).locator(".name")).toHaveText(["recipe", "baking", "research", "work"]);
    await expect(tagChips(manager).locator(".count")).toHaveText(["2", "1", "1", "1"]);
    await fileTicks(manager, "picked");
    await expect(manager.locator(".toast-text")).toHaveText("Added “picked” to 3 bookmarks · 2 not shown");
    await manager.keyboard.press("Escape");
    const tagged = (await storedBookmarks()).filter((bookmark) => bookmark.tags.includes("picked")).map((bookmark) => bookmark.id);
    expect(tagged.sort()).toEqual([papers, bread, soup].sort());

    await selectionBar(manager).getByRole("button", { name: "2 not shown" }).click();
    await expect(search).toHaveValue("");
    await expect(search).toBeFocused();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await expect.poll(() => ticked(manager)).toEqual(["Lentil soup", "Sourdough bread", "Reading papers"]);
    await expect(heading).toHaveText("3 selected");
    expect(query(manager)).toBe("");

    await manager.goBack();
    await expect(search).toHaveValue("work");
    await expect.poll(() => ticked(manager)).toEqual(["Reading papers"]);
    await expect(heading).toHaveText("3 selected, 2 not shown");
    await manager.goForward();
    await expect.poll(() => ticked(manager)).toEqual(["Lentil soup", "Sourdough bread", "Reading papers"]);
    await search.fill("work");
    await expect(heading).toHaveText("3 selected, 2 not shown");

    const send = (message: unknown) => extensionPage.evaluate((message) => chrome.runtime.sendMessage(message), message);
    expect(await send({ type: "bulk", ids: [soup], action: { type: "remove" } })).toMatchObject({ ok: true, result: { changed: 1 } });
    await expect(heading).toHaveText("2 selected, 1 not shown");
    expect(await send({ type: "bulk", ids: [bread], action: { type: "archive" } })).toMatchObject({ ok: true, result: { changed: 1 } });
    await expect(heading).toHaveText("1 selected");
    await search.fill("");
    await expect.poll(() => ticked(manager)).toEqual(["Reading papers"]);
  });

  test("Ctrl+A and ranges under a search add to the ticks, and choosing another view clears them", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    const selection = manager.getByRole("region", { name: "Selection" });
    const heading = selectedCount(manager);
    const search = manager.getByRole("combobox", { name: "Search bookmarks" });

    await row(manager, "Loose page").getByRole("checkbox", { name: "Select" }).check();
    await search.fill("recipe");
    await expect.poll(async () => (await titles(manager)).sort()).toEqual(["Lentil soup", "Sourdough bread"]);
    await expect(heading).toHaveText("1 selected, 1 not shown");
    await manager.getByRole("grid").focus();
    await manager.keyboard.press("ControlOrMeta+a");
    await expect(heading).toHaveText("3 selected, 1 not shown");

    await search.fill("work");
    await expect.poll(async () => (await titles(manager)).sort()).toEqual(["Project plan", "Reading papers"]);
    await expect(heading).toHaveText("3 selected, 3 not shown");
    const [first, second] = (await titles(manager)) as [string, string];
    await row(manager, first).click();
    await row(manager, second).click({ modifiers: ["Shift"] });
    await expect(heading).toHaveText("5 selected, 3 not shown");
    await manager.keyboard.press("Shift+ArrowUp");
    await expect(heading).toHaveText("4 selected, 3 not shown");
    await expect.poll(() => ticked(manager)).toEqual([first]);

    await item(manager, "Unfiled").click();
    await expect(manager.locator(".view-heading h2")).toHaveText("Unfiled");
    await expect(selection).toHaveCount(0);
    await manager.goBack();
    await expect(manager.locator(".view-heading h2")).toHaveText("All");
    await expect.poll(async () => (await titles(manager)).sort()).toEqual(["Project plan", "Reading papers"]);
    await expect(selection).toHaveCount(0);
    expect(await ticked(manager)).toEqual([]);
  });

  test("a bulk request with a view changes only the live bookmarks the view lists", async ({ extensionPage, withStore, storedBookmarks }) => {
    const { bookmarks, collections } = await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const reply = await extensionPage.evaluate(
      (message) => chrome.runtime.sendMessage(message),
      { type: "bulk", ids: bookmarks, action: { type: "addTag", tag: "filed" }, view: { type: "collection", id: collections["Work"] } },
    );
    expect(reply).toMatchObject({ ok: true, result: { changed: 2 } });
    const tagged = (await storedBookmarks()).filter((bookmark) => bookmark.tags.includes("filed")).map((bookmark) => bookmark.id);
    expect(tagged.sort()).toEqual([bookmarks[0], bookmarks[1]].sort());
  });

  test("each action is one request and one group, and leaves the rest of the library alone", async ({ context, extensionId, withStore, storedBookmarks, storedLog }) => {
    const { bookmarks, collections } = await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openCountingManager(await context.newPage(), extensionId);
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await row(manager, "Sourdough bread").click();
    await row(manager, "Project plan").click({ modifiers: ["Shift"] });
    const selection = manager.getByRole("region", { name: "Selection" });
    await expect(selectedCount(manager)).toHaveText("3 selected");
    const picked = [bookmarks[2], bookmarks[1], bookmarks[0]];
    const others = [bookmarks[3], bookmarks[4], bookmarks[5]];
    const byId = async () => new Map((await storedBookmarks()).map((bookmark) => [bookmark.id, bookmark]));
    const othersBefore = [...(await byId()).values()].filter((bookmark) => others.includes(bookmark.id));

    const run = async (action: () => Promise<void>, announced: string, entries: number) => {
      const before = (await storedLog()).length;
      const requests = await sentCount(manager, "bulk");
      await action();
      await expect(manager.locator(".toast-text")).toHaveText(announced);
      expect(await sentCount(manager, "bulk")).toBe(requests + 1);
      const log = ((await storedLog()) as LogRow[]).slice(before);
      expect(groups(log)).toHaveLength(1);
      expect(log).toHaveLength(entries);
    };

    await expect(tagChips(manager).locator(".name")).toHaveText(["work", "baking", "planning", "recipe", "research"]);
    await expect(tagChips(manager).locator(".count")).toHaveText(["2", "1", "1", "1", "1"]);
    await run(() => fileTicks(manager, "Shared").then(() => undefined), "Added “shared” to 3 bookmarks", 3);
    await manager.keyboard.press("Escape");
    // The chips settle before the pointer goes to one, since a new tag moves the others along.
    await expect(tagChips(manager).locator(".name")).toHaveText(["shared", "work", "baking", "planning", "recipe", "research"]);
    await tagChips(manager).getByRole("listitem").filter({ hasText: "work" }).hover();
    await run(() => selection.getByRole("button", { name: "Remove work" }).click(), "Removed “work” from 2 bookmarks", 2);
    await selectionBar(manager).getByRole("button", { name: "Add to" }).click();
    const cooking = manager.getByRole("option", { name: "Cooking" });
    await expect(cooking).toHaveAttribute("aria-checked", "mixed");
    await expect(cooking).toHaveAccessibleDescription("Add to all 3 · 1 has it");
    await run(() => cooking.click(), "Added 2 bookmarks to Cooking", 2);
    await expect(cooking).toHaveAttribute("aria-checked", "true");
    await expect(cooking).toHaveAccessibleDescription("Remove from all 3");
    await run(() => cooking.click(), "Removed 3 bookmarks from Cooking", 3);
    await expect(cooking).toHaveAttribute("aria-checked", "false");
    await manager.keyboard.press("Escape");
    await run(() => selectionBar(manager).getByRole("button", { name: "Archive" }).click(), "Archived 3 bookmarks", 3);

    const stored = await byId();
    for (const id of picked) {
      const bookmark = stored.get(id as string);
      expect(bookmark?.tags).toContain("shared");
      expect(bookmark?.tags).not.toContain("work");
      expect(bookmark?.collections).not.toContain(collections["Cooking"]);
      expect(bookmark?.archived).toBe(true);
    }
    expect([...stored.values()].filter((bookmark) => others.includes(bookmark.id))).toEqual(othersBefore);

    await expect(selection).toHaveCount(0);
    await item(manager, "Archive").click();
    await expect.poll(() => titles(manager)).toHaveLength(4);
    await manager.keyboard.press("ControlOrMeta+a");
    await expect(selectedCount(manager)).toHaveText("4 selected");
    await run(
      async () => {
        await selectionMenu(manager, "Remove…");
        const dialog = manager.getByRole("dialog", { name: "Remove 4 bookmarks?" });
        await expect(dialog).toContainText("They stay in Removed until you restore them.");
        await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
        await dialog.getByRole("button", { name: "Remove" }).click();
      },
      "Removed 4 bookmarks",
      4,
    );
    expect(live(await storedBookmarks()).map((bookmark) => bookmark.id).sort()).toEqual([bookmarks[3], bookmarks[5]].sort());
    await expect(manager.locator(".empty")).toHaveText("No archived bookmarks.");
  });

  test("rows can't be picked, and a bulk action does nothing, until the list answers the view and search shown", async ({ extensionPage, openManager, withStore, storedBookmarks, storedLog }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    const selection = manager.getByRole("region", { name: "Selection" });
    const before = (await storedLog()).length;

    await holdWrites(extensionPage, ["collections", "changes"]);
    await item(manager, "Archive").click();
    await expect(manager.locator(".view-heading h2")).toHaveText("Archive");
    await manager.keyboard.press("ControlOrMeta+a");
    await row(manager, "Lentil soup").click({ modifiers: ["ControlOrMeta"] });
    await row(manager, "Loose page").click({ modifiers: ["Shift"] });
    await expect(selection).toHaveCount(0);
    await releaseWrites(extensionPage);
    await expect.poll(() => titles(manager)).toEqual(["Old roadmap"]);
    await expect(selection).toHaveCount(0);

    await item(manager, "All").click();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await manager.keyboard.press("ControlOrMeta+a");
    await expect(selectedCount(manager)).toHaveText("5 selected");
    // Every engine request reads the changes first, so the search waits; the log holds any write the action makes.
    await holdWrites(extensionPage, ["log", "changes"]);
    await manager.getByRole("combobox", { name: "Search bookmarks" }).fill("sourdough");
    await selectionBar(manager).getByRole("button", { name: "Archive" }).click();
    await expect(manager.locator(".toast-text")).toHaveText("Wait for the list to load, then try again");
    await releaseWrites(extensionPage);
    await expect.poll(() => titles(manager)).toEqual(["Sourdough bread"]);

    expect((await storedLog()).length).toBe(before);
    expect((await storedBookmarks()).filter((bookmark) => bookmark.archived)).toHaveLength(1);
  });

  test("Backspace in the File picker's empty field over the ticks removes no tag", async ({ openManager, withStore, storedBookmarks, storedLog }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await row(manager, "Lentil soup").click();
    await manager.keyboard.press("ControlOrMeta+a");
    await expect(selectedCount(manager)).toHaveText("5 selected");
    const tagsBefore = (await storedBookmarks()).map((bookmark) => bookmark.tags);
    const before = (await storedLog()).length;

    await selectionBar(manager).getByRole("button", { name: "Add to" }).click();
    const tags = manager.getByRole("combobox", { name: "Tag or collection" });
    await tags.press("Backspace");
    await tags.press("Backspace");
    // A later tag add's reply comes after any write the Backspaces sent.
    await fileTicks(manager, "later");
    await expect(manager.locator(".toast-text")).toHaveText("Added “later” to 5 bookmarks");
    await expect(tagChips(manager).locator(".name")).toContainText(["work"]);
    expect((await storedLog()).length).toBe(before + 5);
    expect((await storedBookmarks()).map((bookmark) => bookmark.tags.filter((tag) => tag !== "later"))).toEqual(tagsBefore);
  });

  test("tags 5,000 bookmarks in one group without the page stalling", async ({ openManager, withStore, storedLog }) => {
    test.setTimeout(180_000);
    const many: SeedBookmark[] = Array.from({ length: 5000 }, (_, i) => ({ address: `https://example.com/page/${i}`, title: `Page ${i}`, tags: ["bulk"] }));
    await seedLibrary(withStore, { bookmarks: many });
    const manager = await openManager();
    await expect(manager.getByRole("status")).toHaveText("5,000 bookmarks");
    await manager.getByRole("row").first().click();
    await manager.keyboard.press("ControlOrMeta+a");
    await expect(selectedCount(manager)).toHaveText("5,000 selected");
    const before = (await storedLog()).length;
    await selectionBar(manager).getByRole("button", { name: "Add to" }).click();
    const tags = manager.getByRole("combobox", { name: "Tag or collection" });
    await tags.fill("everything");
    await expect(manager.getByRole("option", { name: "Tag everything" })).toHaveAttribute("aria-selected", "true");
    const loaded = await slowdown(manager);
    const started = Date.now();
    await tags.press("Enter");

    const stalls: number[] = [];
    while (!(await manager.locator(".toast-text").textContent())?.startsWith("Added")) {
      const asked = Date.now();
      await manager.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
      stalls.push(Date.now() - asked);
    }
    const took = Date.now() - started;
    await expect(manager.locator(".toast-text")).toHaveText("Added “everything” to 5,000 bookmarks");
    test.info().annotations.push({ type: "bulk tag of 5,000", description: `${took} ms; longest frame wait ${Math.max(0, ...stalls)} ms` });
    const scale = scaleBy(loaded, await slowdown(manager));
    expect(took).toBeLessThan(30_000 * scale);
    expect(Math.max(0, ...stalls)).toBeLessThan(1000 * scale);

    const log = ((await storedLog()) as LogRow[]).slice(before);
    expect(log).toHaveLength(5000);
    expect(groups(log)).toHaveLength(1);
    await expect.poll(() => countOf(manager, "everything")).toBe("5,000");
  });
});

test("a tag added in the popup shows in an open manager's row and sidebar", async ({ context, openManager, openPopup, pageServer }) => {
  const manager = await openManager();
  const page = await context.newPage();
  await page.goto(pageServer.url("article.html"));
  const popup = await openPopup(page);
  await expectSaved(popup);
  const tags = popup.getByRole("combobox", { name: "Tags" });
  await tags.fill("fresh");
  await tags.press("Enter");
  await expect(popup.locator(".chip .name")).toHaveText(["fresh"]);
  await expect(item(manager, "fresh")).toBeVisible();
  await expect(manager.getByRole("row").locator(".tag")).toHaveText(["fresh"]);
  await expect(item(manager, "Unfiled").locator(".count")).toHaveText("1");
});
