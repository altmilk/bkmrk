import type { Locator, Page } from "@playwright/test";
import { type ChromeApi, expect, test, fileTicks, selectionBar, selectionMenu } from "./fixtures.ts";
import { seedLibrary, type SeedBookmark, type WithStore } from "./library.ts";

declare const chrome: ChromeApi;

interface LogRow {
  stamp: string;
  group: string;
  undoes?: string;
  actor: { type: string };
  op: { kind: string; type: string; id: string };
}

const BOOKMARKS: SeedBookmark[] = [
  { address: "https://example.com/plan", title: "Project plan", tags: ["work"], age: 5 },
  { address: "https://example.com/papers", title: "Reading papers", tags: ["work"], age: 4 },
  { address: "https://example.com/bread", title: "Sourdough bread", age: 3 },
  { address: "https://example.com/soup", title: "Lentil soup", age: 2 },
  { address: "https://example.com/loose", title: "Loose page", age: 1 },
];

function titles(manager: Page): Promise<string[]> {
  return manager.getByRole("row").evaluateAll((rows) =>
    rows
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

const bar = (page: Page) => page.getByRole("group", { name: "Last change" });
const toast = (page: Page) => page.locator(".toast-text");
const historyRows = (manager: Page) => manager.getByRole("list", { name: "Changes, newest first" }).locator(":scope > li");
const summaries = (manager: Page) => historyRows(manager).locator(".summary");

async function tagAll(manager: Page, tag: string): Promise<void> {
  await manager.getByRole("row").first().click();
  await manager.keyboard.press("ControlOrMeta+a");
  await fileTicks(manager, tag);
  await manager.keyboard.press("Escape");
}

async function untagFrom(page: Page, ids: string[], tag: string): Promise<void> {
  const reply = await page.evaluate(([ids, tag]) => chrome.runtime.sendMessage({ type: "bulk", ids, action: { type: "removeTag", tag } }), [ids, tag] as const);
  expect(reply).toMatchObject({ ok: true, result: { changed: ids.length } });
}

async function unarchiveFrom(page: Page, id: string): Promise<string> {
  const reply = (await page.evaluate((id) => chrome.runtime.sendMessage({ type: "bulk", ids: [id], action: { type: "unarchive" } }), id)) as { ok: boolean; result: { done: { group: string } } };
  expect(reply).toMatchObject({ ok: true, result: { changed: 1 } });
  return reply.result.done.group;
}

async function undoFrom(page: Page, group: string): Promise<void> {
  const reply = await page.evaluate((group) => chrome.runtime.sendMessage({ type: "undo", group, redo: false }), group);
  expect(reply).toMatchObject({ ok: true, result: { status: "done" } });
}

test.describe("the toast", () => {
  test("names a bulk remove, and its Undo brings every bookmark back as one group linked to the remove", async ({ openManager, withStore, storedBookmarks, storedLog }) => {
    const many = Array.from({ length: 12 }, (_, i): SeedBookmark => ({ address: `https://example.com/${i}`, title: `Page ${i}` }));
    await seedLibrary(withStore, { bookmarks: many });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(12);
    await manager.getByRole("row").first().click();
    await manager.keyboard.press("ControlOrMeta+a");
    await selectionMenu(manager, "Remove…");
    await manager.getByRole("dialog", { name: "Remove 12 bookmarks?" }).getByRole("button", { name: "Remove" }).click();
    await expect(toast(manager)).toHaveText("Removed 12 bookmarks");
    await expect(manager.getByRole("button", { name: "Import from this browser" })).toBeVisible();
    expect((await storedBookmarks()).filter((bookmark) => bookmark.deleted)).toHaveLength(12);

    await bar(manager).getByRole("button", { name: "Undo" }).click();
    await expect(toast(manager)).toHaveText("Undid: Removed 12 bookmarks");
    await expect.poll(() => titles(manager)).toHaveLength(12);
    expect((await storedBookmarks()).filter((bookmark) => bookmark.deleted)).toHaveLength(0);
    const log = (await storedLog()) as LogRow[];
    const removal = log.find((entry) => entry.op.type === "delete")?.group;
    const undo = log.filter((entry) => entry.op.type === "restore");
    expect(undo).toHaveLength(12);
    expect(new Set(undo.map((entry) => entry.group)).size).toBe(1);
    expect(undo.every((entry) => entry.undoes === removal)).toBe(true);

    await bar(manager).getByRole("button", { name: "Redo" }).click();
    await expect(toast(manager)).toHaveText("Redid: Removed 12 bookmarks");
    expect((await storedBookmarks()).filter((bookmark) => bookmark.deleted)).toHaveLength(12);
  });

  test("says how many changes an undo skipped because they changed since", async ({ extensionPage, openManager, withStore, storedBookmarks }) => {
    const { bookmarks } = await seedLibrary(withStore, { bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await tagAll(manager, "later");
    await expect(toast(manager)).toHaveText("Added “later” to 5 bookmarks");
    await untagFrom(extensionPage, bookmarks.slice(0, 3), "later");
    await expect(toast(manager)).toHaveText("Added “later” to 5 bookmarks");
    await bar(manager).getByRole("button", { name: "Undo" }).click();
    await expect(toast(manager)).toHaveText("Undid 2 of 5 changes; 3 were changed since");
    const tags = new Map((await storedBookmarks()).map((bookmark) => [bookmark.id, bookmark.tags]));
    expect(bookmarks.map((id) => tags.get(id)?.includes("later"))).toEqual([false, false, false, false, false]);
  });

  test("leaves after ten seconds, not while the pointer or focus is on it", async ({ context, extensionId, withStore }) => {
    await seedLibrary(withStore, { bookmarks: BOOKMARKS });
    const manager = await context.newPage();
    await manager.clock.install();
    await manager.goto(`chrome-extension://${extensionId}/manager.html`);
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await row(manager, "Loose page").click();
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Archive" }).click();
    await expect(toast(manager)).toHaveText("Archived “Loose page”");
    await manager.clock.runFor(9_000);
    await expect(bar(manager).getByRole("button", { name: "Undo" })).toBeVisible();
    await bar(manager).getByRole("button", { name: "Undo" }).focus();
    await manager.clock.runFor(20_000);
    await expect(bar(manager).getByRole("button", { name: "Undo" })).toBeVisible();
    await manager.getByRole("combobox", { name: "Search bookmarks" }).focus();
    await manager.clock.runFor(10_500);
    await expect(toast(manager)).toHaveText("");
    await expect(bar(manager).getByRole("button")).toHaveCount(0);
  });

  test("returns focus to the list when a failure toast is dismissed by key, and a later toast still leaves after ten seconds", async ({ context, expectError, extensionId, extensionPage, withStore }) => {
    expectError(/bulk failed: ClockError: the clock has no stamps left/);
    await seedLibrary(withStore, { bookmarks: BOOKMARKS });
    const manager = await context.newPage();
    await manager.clock.install();
    await manager.goto(`chrome-extension://${extensionId}/manager.html`);
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await row(manager, "Lentil soup").getByRole("checkbox", { name: "Select" }).check();
    await row(manager, "Loose page").getByRole("checkbox", { name: "Select" }).check();
    const list = manager.getByRole("grid");
    await list.focus();

    await breakClock(extensionPage, true);
    await manager.keyboard.press("s");
    await expect(toast(manager)).toHaveText("Couldn't star the bookmarks");
    await manager.clock.runFor(20_000);
    const dismiss = bar(manager).getByRole("button", { name: "Dismiss" });
    await dismiss.focus();
    await manager.keyboard.press("Enter");
    await expect(toast(manager)).toHaveText("");
    await expect(list).toBeFocused();

    await breakClock(extensionPage, false);
    await manager.keyboard.press("s");
    await expect(toast(manager)).toHaveText("Starred 2 bookmarks");
    await manager.clock.runFor(10_500);
    await expect(toast(manager)).toHaveText("");
  });

  test("shows one toast at a time, with its action's key, and undoes and redoes from the keyboard and the pointer", async ({ openManager, withStore, storedBookmarks }) => {
    await seedLibrary(withStore, { bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    const pane = manager.getByRole("region", { name: "Bookmark" });
    const starred = async () => (await storedBookmarks()).filter((bookmark) => bookmark.starred).map((bookmark) => bookmark.title);

    await row(manager, "Loose page").click();
    await pane.getByRole("button", { name: "Archive" }).click();
    await expect(toast(manager)).toHaveText("Archived “Loose page”");
    await expect(toast(manager)).toHaveAttribute("aria-live", "polite");
    const undo = bar(manager).getByRole("button", { name: "Undo" });
    await expect(undo).toHaveAttribute("aria-keyshortcuts", "Control+Z Z");
    await expect(undo.locator("kbd")).toHaveText("Ctrl Z");

    await row(manager, "Lentil soup").click();
    await pane.getByRole("button", { name: "Star" }).click();
    await expect(toast(manager)).toHaveText("Starred “Lentil soup”");
    await expect(manager.locator(".toast.shown")).toHaveCount(1);
    await expect(bar(manager).getByRole("button")).toHaveCount(1);

    await undo.focus();
    await manager.keyboard.press("Enter");
    await expect(toast(manager)).toHaveText("Undid: Starred “Lentil soup”");
    await expect.poll(starred).toEqual([]);
    const redo = bar(manager).getByRole("button", { name: "Redo" });
    await expect(redo).toHaveAttribute("aria-keyshortcuts", "Control+Shift+Z");
    await expect(redo.locator("kbd")).toHaveText("Ctrl Shift Z");

    await redo.click();
    await expect(toast(manager)).toHaveText("Redid: Starred “Lentil soup”");
    await expect.poll(starred).toEqual(["Lentil soup"]);
    await bar(manager).getByRole("button", { name: "Undo" }).click();
    await expect(toast(manager)).toHaveText("Undid: Starred “Lentil soup”");
    await expect.poll(starred).toEqual([]);

    await manager.getByRole("grid").focus();
    await manager.keyboard.press("Control+Shift+Z");
    await expect(toast(manager)).toHaveText("Redid: Starred “Lentil soup”");
    await expect.poll(starred).toEqual(["Lentil soup"]);
    await manager.keyboard.press("Control+Z");
    await expect(toast(manager)).toHaveText("Undid: Starred “Lentil soup”");
    await expect.poll(starred).toEqual([]);
  });

  test("a held Enter acts once on the toast's Redo, the verb row's Star, and the selection bar's Star", async ({ openManager, withStore, storedBookmarks, storedLog }) => {
    await seedLibrary(withStore, { bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    const groups = async () => new Set(((await storedLog()) as LogRow[]).map((entry) => entry.group)).size;
    const starred = async () => (await storedBookmarks()).filter((bookmark) => bookmark.starred).map((bookmark) => bookmark.title).sort();
    const holdEnter = async () => {
      for (let press = 0; press < 6; press++) await manager.keyboard.down("Enter");
      await manager.keyboard.up("Enter");
    };
    const star = async (title: string) => {
      await row(manager, title).hover();
      await row(manager, title).getByRole("button", { name: "Star" }).click();
      await expect(toast(manager)).toHaveText(`Starred “${title}”`);
    };

    const before = await groups();
    await row(manager, "Reading papers").getByRole("checkbox", { name: "Select" }).check();
    await row(manager, "Project plan").getByRole("checkbox", { name: "Select" }).check();
    await selectionBar(manager).getByRole("button", { name: "Star" }).focus();
    await holdEnter();
    await expect(toast(manager)).toHaveText("Starred 2 bookmarks");
    await expect(selectionBar(manager).getByRole("button", { name: "Unstar" })).toBeVisible();
    await manager.waitForTimeout(500);
    expect(await groups()).toBe(before + 1);
    expect(await starred()).toEqual(["Project plan", "Reading papers"]);
    await selectionBar(manager).getByRole("button", { name: /^Clear/ }).click();

    for (const title of ["Loose page", "Lentil soup", "Sourdough bread"]) await star(title);
    await bar(manager).getByRole("button", { name: "Undo" }).click();
    await expect(toast(manager)).toHaveText("Undid: Starred “Sourdough bread”");
    await bar(manager).getByRole("button", { name: "Redo" }).focus();
    await holdEnter();
    await expect(toast(manager)).toHaveText("Redid: Starred “Sourdough bread”");
    await manager.waitForTimeout(500);
    expect(await groups()).toBe(before + 6);
    expect(await starred()).toEqual(["Lentil soup", "Loose page", "Project plan", "Reading papers", "Sourdough bread"]);

    await row(manager, "Project plan").click();
    const paneStar = manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Star" });
    await expect(paneStar).toHaveAttribute("aria-pressed", "true");
    await paneStar.focus();
    await holdEnter();
    await expect(toast(manager)).toHaveText("Unstarred “Project plan”");
    await manager.waitForTimeout(500);
    expect(await groups()).toBe(before + 7);
    expect(await starred()).toEqual(["Lentil soup", "Loose page", "Reading papers", "Sourdough bread"]);
  });

  test("floats over the list's bottom on one line, with its button in view, and leaves the last row uncovered at every width", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, {
      bookmarks: Array.from({ length: 40 }, (_, index) => ({ address: `https://example.com/page-${index}`, title: `Page ${String(index).padStart(2, "0")}`, age: index + 1 })),
    });
    const manager = await openManager();
    const pane = manager.getByRole("region", { name: "Bookmark" });
    const tag = "a-tag-name-long-enough-to-run-past-the-toast-at-every-width";
    for (const [index, width] of [1280, 600, 390].entries()) {
      await manager.setViewportSize({ width, height: 800 });
      const title = `Page ${String(index).padStart(2, "0")}`;
      await row(manager, title).click();
      await pane.getByRole("button", { name: "Add to", exact: true }).click();
      const field = manager.getByRole("combobox", { name: "Tag or collection" });
      await field.fill(tag);
      await field.press("Enter");
      await expect(toast(manager)).toHaveText(`Added “${tag}” to “${title}”`);
      await field.press("Escape");
      await pane.getByRole("button", { name: width < 800 ? "Back" : "Close" }).click();

      await manager.keyboard.press("End");
      const last = row(manager, "Page 39");
      await expect(last).toBeInViewport();
      const list = await manager.getByRole("grid").boundingBox();
      const rowBox = await last.boundingBox();
      const toastBox = await manager.locator(".toast.shown").boundingBox();
      const undoBox = await bar(manager).getByRole("button", { name: "Undo" }).boundingBox();
      if (list === null || rowBox === null || toastBox === null || undoBox === null) throw new Error(`not laid out at ${width} px`);
      expect(toastBox.height, `${width} px`).toBeLessThanOrEqual(40.5);
      expect(rowBox.y + rowBox.height, `${width} px`).toBeLessThanOrEqual(toastBox.y);
      await expect(toast(manager)).toHaveAttribute("title", `Added “${tag}” to “${title}”`);
      expect(undoBox.x, `${width} px`).toBeGreaterThanOrEqual(toastBox.x);
      expect(undoBox.x + undoBox.width, `${width} px`).toBeLessThanOrEqual(Math.min(toastBox.x + toastBox.width, width));
      expect(Math.abs(toastBox.x + toastBox.width / 2 - (list.x + list.width / 2)), `${width} px`).toBeLessThan(2);
      await manager.keyboard.press("Home");
    }
  });

  test("stays under the open sidebar drawer", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { bookmarks: BOOKMARKS });
    const manager = await openManager();
    await manager.setViewportSize({ width: 390, height: 700 });
    await row(manager, "Loose page").click();
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Archive" }).click();
    await expect(toast(manager)).toHaveText("Archived “Loose page”");
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Back" }).click();
    await manager.getByRole("button", { name: "Library", exact: true }).click();
    await expect(manager.getByRole("navigation", { name: "Library" })).toHaveCSS("transform", "none");
    for (const name of ["Settings", "Removed"]) {
      const control = manager.getByRole("navigation", { name: "Library" }).getByRole("treeitem", { name, exact: true });
      await expect(control).toBeInViewport();
      expect(await control.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return hit !== null && element.contains(hit);
      }), name).toBe(true);
    }
  });

  test("shows the popup's changes in the manager, and the popup undoes its own", async ({ context, pageServer, openPopup, openManager, storedBookmarks }) => {
    const manager = await openManager();
    await expect(manager.getByRole("button", { name: "Import from this browser" })).toBeVisible();
    const article = await context.newPage();
    await article.goto(pageServer.url("article.html"));
    const popup = await openPopup(article);
    await expect(popup.getByRole("status")).toHaveText("Saved");
    await expect(toast(manager)).toHaveText("Saved “A test article”");
    await expect(bar(manager).getByRole("button", { name: "Undo" })).toBeAttached();
    const tags = popup.getByRole("combobox", { name: "Tags" });
    await tags.fill("later");
    await tags.press("Enter");
    await expect(toast(manager)).toHaveText("Added “later” to “A test article”");
    await expect(popup.locator(".chip .name")).toHaveText(["later"]);
    await expect(popup.locator(".toast.shown")).toHaveCount(0, { timeout: 5_000 });
    await popup.getByRole("button", { name: "Undo save" }).click();
    await expect(popup.getByRole("status")).toHaveText("Removed");
    await expect.poll(async () => (await storedBookmarks())[0]?.deleted).toBe(true);
    await expect(toast(manager)).toHaveText("Added “later” to “A test article”");
  });
});

test.describe("undo shortcuts", () => {
  test("Ctrl or Cmd+Z undoes this tab's newest change and Shift redoes it; a text field keeps its own undo", async ({ openManager, withStore, storedBookmarks }) => {
    const { bookmarks } = await seedLibrary(withStore, { bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    const archived = async () => new Map((await storedBookmarks()).map((bookmark) => [bookmark.id, bookmark.archived])).get(bookmarks[4] as string);

    const other = await openManager();
    await expect.poll(() => titles(other)).toHaveLength(5);
    await row(other, "Lentil soup").click();
    await other.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Archive" }).click();
    await expect(toast(other)).toHaveText("Archived “Lentil soup”");

    await manager.bringToFront();
    await expect.poll(() => titles(manager)).toHaveLength(4);
    await row(manager, "Loose page").click();
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Archive" }).click();
    await expect(toast(manager)).toHaveText("Archived “Loose page”");
    expect(await archived()).toBe(true);

    const title = manager.getByLabel("Title");
    await title.fill("Loose page, renamed");
    await title.press("ControlOrMeta+z");
    await expect(title).toHaveValue("Loose page");
    expect(await archived()).toBe(true);

    await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Close" }).click();
    await manager.keyboard.press("ControlOrMeta+z");
    await expect(toast(manager)).toHaveText("Undid: Archived “Loose page”");
    await expect.poll(archived).toBe(false);
    await manager.keyboard.press("ControlOrMeta+Shift+z");
    await expect(toast(manager)).toHaveText("Redid: Archived “Loose page”");
    await expect.poll(archived).toBe(true);
    await manager.keyboard.press("ControlOrMeta+z");
    await expect(toast(manager)).toHaveText("Undid: Archived “Loose page”");
    await manager.keyboard.press("ControlOrMeta+z");
    await expect(toast(manager)).toHaveText("Nothing to undo");
    const soup = (await storedBookmarks()).find((bookmark) => bookmark.title === "Lentil soup");
    expect(soup?.archived).toBe(true);
  });

  test("Ctrl or Cmd+Z twice undoes two edits of one title in turn, and Shift redoes them", async ({ openManager, withStore, storedBookmarks }) => {
    const { bookmarks } = await seedLibrary(withStore, { bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    const stored = async () => (await storedBookmarks()).find((bookmark) => bookmark.id === bookmarks[4])?.title;
    await row(manager, "Loose page").click();
    const title = manager.getByLabel("Title");
    await title.fill("Beta");
    await title.press("Enter");
    await expect(toast(manager)).toHaveText("Edited “Beta”");
    await title.fill("Gamma");
    await title.press("Enter");
    await expect(toast(manager)).toHaveText("Edited “Gamma”");
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Close" }).click();

    await manager.keyboard.press("ControlOrMeta+z");
    await expect(toast(manager)).toHaveText("Undid: Edited “Gamma”");
    await expect.poll(stored).toBe("Beta");
    await manager.keyboard.press("ControlOrMeta+z");
    await expect(toast(manager)).toHaveText("Undid: Edited “Beta”");
    await expect.poll(stored).toBe("Loose page");
    await manager.keyboard.press("ControlOrMeta+z");
    await expect(toast(manager)).toHaveText("Nothing to undo");
    await manager.keyboard.press("ControlOrMeta+Shift+z");
    await expect(toast(manager)).toHaveText("Redid: Edited “Beta”");
    await expect.poll(stored).toBe("Beta");
    await manager.keyboard.press("ControlOrMeta+Shift+z");
    await expect(toast(manager)).toHaveText("Redid: Edited “Gamma”");
    await expect.poll(stored).toBe("Gamma");
  });

  test("Ctrl or Cmd+Z undoes while a button or a checkbox has focus", async ({ openManager, withStore, storedBookmarks }) => {
    const { bookmarks, collections } = await seedLibrary(withStore, { collections: [{ name: "Work" }], bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    const filed = async () => (await storedBookmarks()).find((bookmark) => bookmark.id === bookmarks[4])?.collections;
    await row(manager, "Loose page").click();
    const pane = manager.getByRole("region", { name: "Bookmark" });
    const file = pane.getByRole("button", { name: "Add to", exact: true });
    await file.click();
    await manager.getByRole("option", { name: /^Work/ }).click();
    await expect(toast(manager)).toHaveText("Added “Loose page” to Work");
    await expect.poll(filed).toEqual([collections["Work"]]);
    await manager.keyboard.press("Escape");
    await expect(file).toBeFocused();
    await manager.keyboard.press("ControlOrMeta+z");
    await expect(toast(manager)).toHaveText("Undid: Added “Loose page” to Work");
    await expect.poll(filed).toEqual([]);
    await expect(pane.getByRole("list", { name: "Collections" }).getByRole("listitem")).toHaveCount(0);

    await row(manager, "Lentil soup").getByRole("checkbox", { name: "Select" }).check();
    const fileTicked = selectionBar(manager).getByRole("button", { name: "Add to" });
    await fileTicked.click();
    await manager.getByRole("option", { name: /^Work/ }).click();
    await expect(toast(manager)).toHaveText("Added 2 bookmarks to Work");
    await manager.keyboard.press("Escape");
    await expect(fileTicked).toBeFocused();
    await manager.keyboard.press("ControlOrMeta+z");
    await expect(toast(manager)).toHaveText("Undid: Added 2 bookmarks to Work");
    await expect.poll(async () => (await storedBookmarks()).filter((bookmark) => bookmark.collections.length > 0)).toHaveLength(0);
    await manager.keyboard.press("ControlOrMeta+Shift+z");
    await expect(toast(manager)).toHaveText("Redid: Added 2 bookmarks to Work");
    await expect.poll(filed).toEqual([collections["Work"]]);
  });

  test("a change that another page changed since stays on the stack, and undoes once that page undoes its change", async ({ extensionPage, openManager, withStore, storedBookmarks }) => {
    const { bookmarks } = await seedLibrary(withStore, { bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    const archived = async () => (await storedBookmarks()).find((bookmark) => bookmark.id === bookmarks[4])?.archived;
    await row(manager, "Loose page").click();
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Archive" }).click();
    await expect(toast(manager)).toHaveText("Archived “Loose page”");
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Close" }).click();
    const other = await unarchiveFrom(extensionPage, bookmarks[4] as string);
    await expect.poll(() => titles(manager)).toHaveLength(5);

    await manager.keyboard.press("ControlOrMeta+z");
    await expect(toast(manager)).toHaveText("Nothing undone; it was changed since");
    await manager.keyboard.press("ControlOrMeta+z");
    await expect(toast(manager)).toHaveText("Nothing to undo");
    await undoFrom(extensionPage, other);
    await expect.poll(archived).toBe(true);
    await expect.poll(() => titles(manager)).toHaveLength(4);
    await manager.keyboard.press("ControlOrMeta+z");
    await expect(toast(manager)).toHaveText("Undid: Archived “Loose page”");
    await expect.poll(archived).toBe(false);
  });

  test("the stacks follow a group another tab undid or redid", async ({ openManager, withStore, storedBookmarks }) => {
    const { bookmarks } = await seedLibrary(withStore, { bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    const archived = async () => (await storedBookmarks()).find((bookmark) => bookmark.id === bookmarks[4])?.archived;
    await row(manager, "Loose page").click();
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Archive" }).click();
    await expect(toast(manager)).toHaveText("Archived “Loose page”");
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Close" }).click();
    await manager.keyboard.press("ControlOrMeta+z");
    await expect(toast(manager)).toHaveText("Undid: Archived “Loose page”");

    const other = await openManager();
    await other.goto(other.url() + "?view=history");
    await historyRows(other).nth(1).getByRole("button", { name: "Redo: Archived “Loose page”." }).click();
    await expect(toast(other)).toHaveText("Redid: Archived “Loose page”");
    await expect.poll(archived).toBe(true);

    await manager.bringToFront();
    await manager.keyboard.press("ControlOrMeta+Shift+z");
    await expect(toast(manager)).toHaveText("Already redone");
    await manager.keyboard.press("ControlOrMeta+z");
    await expect(toast(manager)).toHaveText("Undid: Archived “Loose page”");
    await expect.poll(archived).toBe(false);
  });
});

function ruleTags(withStore: WithStore, name: string, ids: string[], tag: string): Promise<unknown> {
  return withStore(
    async (store, { name, ids, tag }) => {
      const rule = store.newId();
      await store.apply([{ kind: "rule", type: "create", id: rule, set: { name } }], { actor: { type: "user" } });
      await store.apply(
        ids.map((id) => ({ kind: "bookmark" as const, type: "update" as const, id: id as never, add: { tags: [tag] } })),
        { actor: { type: "rule", rule } },
      );
    },
    { name, ids, tag },
  );
}

test.describe("the history", () => {
  test("lists groups newest first with who made them, expands their changes, and undoes and redoes from its rows", async ({ openManager, withStore, storedBookmarks }) => {
    const { bookmarks } = await seedLibrary(withStore, { bookmarks: BOOKMARKS });
    await ruleTags(withStore, "Tag reading", bookmarks.slice(0, 3), "reading");
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await row(manager, "Loose page").click();
    const title = manager.getByLabel("Title");
    await title.fill("Loose leaf");
    await title.press("Enter");
    await expect(toast(manager)).toHaveText("Edited “Loose leaf”");
    const list = new URL(manager.url()).search;

    await item(manager, "History").click();
    expect(new URL(manager.url()).search).toBe("?view=history");
    await expect(manager).toHaveTitle("History – bkmrk");
    await expect(item(manager, "History")).toHaveAttribute("aria-selected", "true");
    await expect(summaries(manager)).toHaveText(["Edited “Loose leaf”.", "Added “reading” to 3 bookmarks.", "Created the rule “Tag reading”.", "Saved 5 bookmarks."]);
    await expect(historyRows(manager).nth(1).locator(".meta")).toContainText("Tag reading · 3 changes");
    await expect(historyRows(manager).nth(0).locator(".meta")).toContainText("You · 1 change");

    const edited = historyRows(manager).nth(0);
    await edited.getByRole("button", { name: /^Edited/ }).click();
    await expect(edited.getByRole("button", { name: /^Edited/ })).toHaveAttribute("aria-expanded", "true");
    await expect(edited.locator(".changes .name")).toHaveText(["Loose leaf"]);
    await expect(edited.locator(".changes .what")).toHaveText(["Title: “Loose page” → “Loose leaf”"]);

    const ruled = historyRows(manager).nth(1);
    await ruled.getByRole("button", { name: "Undo: Added “reading” to 3 bookmarks." }).click();
    await expect(toast(manager)).toHaveText("Undid: Added “reading” to 3 bookmarks");
    await expect(summaries(manager).first()).toHaveText("Undid: Added “reading” to 3 bookmarks.");
    const ruledAgain = historyRows(manager).nth(2);
    await expect(ruledAgain.locator(".badge")).toHaveText("Undone");
    expect((await storedBookmarks()).every((bookmark) => !bookmark.tags.includes("reading"))).toBe(true);

    await manager.reload();
    await expect(summaries(manager).first()).toHaveText("Undid: Added “reading” to 3 bookmarks.");
    await expect(historyRows(manager).nth(2).locator(".badge")).toHaveText("Undone");
    await historyRows(manager).nth(2).getByRole("button", { name: "Redo: Added “reading” to 3 bookmarks." }).click();
    await expect(toast(manager)).toHaveText("Redid: Added “reading” to 3 bookmarks");
    await expect(historyRows(manager).nth(3).locator(".badge")).toHaveCount(0);
    await expect(historyRows(manager).nth(3).getByRole("button", { name: "Undo: Added “reading” to 3 bookmarks." })).toBeVisible();
    expect((await storedBookmarks()).filter((bookmark) => bookmark.tags.includes("reading"))).toHaveLength(3);

    await manager.goBack();
    expect(new URL(manager.url()).search).toBe(list);
    await expect(manager.getByLabel("Title")).toHaveValue("Loose leaf");
    await manager.goForward();
    await expect(summaries(manager).first()).toHaveText("Redid: Added “reading” to 3 bookmarks.");

    await historyRows(manager).first().locator(".expand").focus();
    await manager.keyboard.press("ArrowDown");
    await expect(historyRows(manager).nth(1).locator(".expand")).toBeFocused();
    await manager.keyboard.press("End");
    await expect(historyRows(manager).last().locator(".expand")).toBeFocused();
  });

  test("undoes an older edit of a title after the newer one is undone", async ({ openManager, withStore, storedBookmarks }) => {
    const { bookmarks } = await seedLibrary(withStore, { bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    const stored = async () => (await storedBookmarks()).find((bookmark) => bookmark.id === bookmarks[4])?.title;
    await row(manager, "Loose page").click();
    const title = manager.getByLabel("Title");
    await title.fill("Beta");
    await title.press("Enter");
    await expect(toast(manager)).toHaveText("Edited “Beta”");
    await title.fill("Gamma");
    await title.press("Enter");
    await expect(toast(manager)).toHaveText("Edited “Gamma”");
    await item(manager, "History").click();
    await expect(summaries(manager).first()).toHaveText("Edited “Gamma”.");
    await historyRows(manager).first().getByRole("button", { name: "Undo: Edited “Gamma”." }).click();
    await expect(toast(manager)).toHaveText("Undid: Edited “Gamma”");
    await expect.poll(stored).toBe("Beta");
    await expect(summaries(manager)).toHaveText(["Undid: Edited “Gamma”.", "Edited “Gamma”.", "Edited “Beta”.", "Saved 5 bookmarks."]);
    await historyRows(manager).nth(2).getByRole("button", { name: "Undo: Edited “Beta”." }).click();
    await expect(toast(manager)).toHaveText("Undid: Edited “Beta”");
    await expect.poll(stored).toBe("Loose page");
    await expect(summaries(manager)).toHaveText(["Undid: Edited “Beta”.", "Undid: Edited “Gamma”.", "Edited “Gamma”.", "Edited “Beta”.", "Saved 5 bookmarks."]);
    await expect(historyRows(manager).nth(2).locator(".badge")).toHaveText("Undone");
    await expect(historyRows(manager).nth(3).locator(".badge")).toHaveText("Undone");
  });

  test("a row whose undo reverted nothing says why and offers no Undo until a write lands", async ({ extensionPage, openManager, withStore }) => {
    const { bookmarks } = await seedLibrary(withStore, { bookmarks: BOOKMARKS });
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await row(manager, "Loose page").click();
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Archive" }).click();
    await expect(toast(manager)).toHaveText("Archived “Loose page”");
    const other = await unarchiveFrom(extensionPage, bookmarks[4] as string);
    await item(manager, "History").click();
    await expect(summaries(manager)).toHaveText(["Unarchived “Loose page”.", "Archived “Loose page”.", "Saved 5 bookmarks."]);
    const archivedRow = historyRows(manager).filter({ has: manager.locator(".summary", { hasText: /^Archived “Loose page”\.$/ }) });
    const undo = archivedRow.getByRole("button", { name: "Undo: Archived “Loose page”." });
    await undo.click();
    await expect(toast(manager)).toHaveText("Nothing undone; it was changed since");
    await expect(archivedRow.locator(".stuck")).toHaveText("Nothing undone; it was changed since.");
    await expect(undo).toBeDisabled();
    await expect(undo).toHaveAttribute("title", "Nothing undone; it was changed since.");

    await undoFrom(extensionPage, other);
    await expect(summaries(manager).first()).toHaveText("Undid: Unarchived “Loose page”.");
    await expect(archivedRow.locator(".stuck")).toHaveCount(0);
    await undo.click();
    await expect(toast(manager)).toHaveText("Undid: Archived “Loose page”");
  });

  test("lists one bookmark's groups from History in its pane's More menu", async ({ context, openManager, withStore }) => {
    const { bookmarks } = await seedLibrary(withStore, { bookmarks: BOOKMARKS });
    await ruleTags(withStore, "Tag reading", bookmarks.slice(0, 2), "reading");
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await row(manager, "Loose page").click();
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Archive" }).click();
    await expect(toast(manager)).toHaveText("Archived “Loose page”");
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "More", exact: true }).click();
    const history = manager.getByRole("region", { name: "Bookmark" }).getByRole("menuitem", { name: "History" });
    await expect(history).toHaveAttribute("href", new RegExp(`\\?view=history&id=${bookmarks[4]}$`));
    const opened = context.waitForEvent("page");
    await history.click({ button: "middle" });
    expect(new URL((await opened).url()).search).toBe(`?view=history&id=${bookmarks[4]}`);
    await expect(manager.getByRole("menu", { name: "More" })).toHaveCount(0);
    await expect(manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "More", exact: true })).toBeFocused();
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "More", exact: true }).click();
    await history.click();
    expect(new URL(manager.url()).search).toBe(`?view=history&id=${bookmarks[4]}`);
    await expect(manager.locator(".title-bar h2")).toHaveText("History");
    await expect(manager.locator(".title-bar .of")).toHaveText("of");
    await expect(manager.locator(".title-bar .token")).toHaveText("Loose page");
    await expect(manager).toHaveTitle("History of “Loose page” – bkmrk");
    await expect(summaries(manager)).toHaveText(["Archived “Loose page”.", "Saved 5 bookmarks."]);
    await expect(manager.getByRole("region", { name: "Bookmark" }).getByLabel("Title")).toHaveValue("Loose page");
    await expect(manager.getByText("That's everything since you saved it.")).toBeVisible();
    await historyRows(manager).first().getByRole("button", { name: /^Archived/ }).click();
    await expect(historyRows(manager).first().getByRole("list", { name: "What changed" })).toHaveText("Archived");
    await historyRows(manager).nth(1).getByRole("button", { name: /^Saved/ }).click();
    const saved = historyRows(manager).nth(1).getByRole("list", { name: "What changed" });
    await expect(saved.locator(".what")).toHaveText(["Saved", "Saved", "Saved", "Saved", "Saved"]);
    await expect(saved.locator(".name")).toHaveCount(5);
    expect(await saved.locator(".name").allTextContents()).toContain("Loose page");
    await manager.reload();
    await expect(summaries(manager)).toHaveText(["Archived “Loose page”.", "Saved 5 bookmarks."]);
    await manager.getByRole("link", { name: "All changes" }).click();
    expect(new URL(manager.url()).search).toBe("?view=history");
    await expect(summaries(manager)).toHaveCount(4);
    await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(0);
    await expect(manager.getByText("That's everything since you saved it.")).toHaveCount(0);
    await manager.goBack();
    await expect(summaries(manager)).toHaveCount(2);
    await manager.getByRole("link", { name: "Show every change" }).click();
    expect(new URL(manager.url()).search).toBe("?view=history");
    await manager.goBack();
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Close" }).click();
    expect(new URL(manager.url()).search).toBe("?view=history");
    await expect(summaries(manager)).toHaveCount(4);
  });

  test("J and K move between groups under day headings, a group of 60 shows 50 changes and Show all 60, and a double click on Undo or Redo acts once", async ({ openManager, withStore, storedBookmarks }) => {
    const { bookmarks } = await seedLibrary(withStore, { bookmarks: Array.from({ length: 60 }, (_, i) => ({ address: `https://many.example/${i}`, title: `Many ${i}` })) });
    await withStore(
      async (store, ids) => void (await store.apply(ids.map((id) => ({ kind: "bookmark" as const, type: "update" as const, id: id as never, set: { archived: true } })), { actor: { type: "user" } })),
      bookmarks.slice(0, 2),
    );
    const manager = await openManager();
    await manager.goto(`${manager.url()}?view=history`);
    await expect(summaries(manager)).toHaveText(["Archived 2 bookmarks.", "Saved 60 bookmarks."]);
    await expect(manager.getByRole("heading", { name: "Today" })).toHaveCount(1);
    const expanders = historyRows(manager).getByRole("button", { name: /^(Archived|Saved)/ });

    await manager.locator(".title-bar h2").click();
    await manager.keyboard.press("j");
    await expect(expanders.nth(0)).toBeFocused();
    await manager.keyboard.press("j");
    await expect(expanders.nth(1)).toBeFocused();
    await manager.keyboard.press("k");
    await expect(expanders.nth(0)).toBeFocused();
    await manager.keyboard.press("j");
    await manager.keyboard.press("Enter");
    await expect(expanders.nth(1)).toHaveAttribute("aria-expanded", "true");
    const changes = historyRows(manager).nth(1).getByRole("list", { name: "What changed" }).getByRole("listitem");
    await expect(changes).toHaveCount(50);
    await expect(changes.first()).toContainText("Saved");
    await historyRows(manager).nth(1).getByRole("button", { name: "Show all 60" }).click();
    await expect(changes).toHaveCount(60);
    await expect(historyRows(manager).nth(1).getByRole("button", { name: "Show all 60" })).toHaveCount(0);

    await historyRows(manager).first().getByRole("button", { name: "Undo: Archived 2 bookmarks." }).dblclick();
    await expect(toast(manager)).toHaveText("Undid: Archived 2 bookmarks");
    await expect(manager.locator(".toast-text .prefix")).toHaveText("Undid:");
    await expect(summaries(manager)).toHaveText(["Undid: Archived 2 bookmarks.", "Archived 2 bookmarks.", "Saved 60 bookmarks."]);
    expect((await storedBookmarks()).filter((bookmark) => bookmark.archived)).toHaveLength(0);
    await manager.getByRole("group", { name: "Last change" }).getByRole("button", { name: /^Redo/ }).dblclick();
    await expect(toast(manager)).toHaveText("Redid: Archived 2 bookmarks");
    await expect(summaries(manager)).toHaveText(["Redid: Archived 2 bookmarks.", "Undid: Archived 2 bookmarks.", "Archived 2 bookmarks.", "Saved 60 bookmarks."]);
    expect((await storedBookmarks()).filter((bookmark) => bookmark.archived)).toHaveLength(2);
  });

  test("shows a change made in another tab, and pages through older groups", async ({ openManager, withStore }) => {
    const { bookmarks } = await seedLibrary(withStore, { bookmarks: BOOKMARKS });
    await withStore(
      async (store, ids) => {
        for (let i = 0; i < 60; i++) await store.apply([{ kind: "bookmark", type: "update", id: ids[i % ids.length] as never, set: { notes: `note ${i}` } }], { actor: { type: "user" } });
      },
      bookmarks,
    );
    const history = await openManager();
    await history.goto(history.url() + "?view=history");
    await expect(summaries(history)).toHaveCount(50);
    await history.getByRole("button", { name: "Show older" }).click();
    await expect(summaries(history)).toHaveCount(61);
    await expect(summaries(history).last()).toHaveText("Saved 5 bookmarks.");
    await expect(history.getByRole("button", { name: "Show older" })).toHaveCount(0);

    const other = await openManager();
    await expect.poll(() => titles(other)).toHaveLength(5);
    await row(other, "Lentil soup").click();
    await other.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Archive" }).click();
    await expect(summaries(history).first()).toHaveText("Archived “Lentil soup”.");
    await expect(summaries(history)).toHaveCount(61);
    await expect(history.getByRole("button", { name: "Show older" })).toBeVisible();
  });

  test("expands a group of 5,000 changes to its first 50, and each Show more adds 500 of them", async ({ openManager, withStore }) => {
    const many = Array.from({ length: 5000 }, (_, i): SeedBookmark => ({ address: `https://example.com/${i}`, title: `Page ${i}` }));
    const { bookmarks } = await seedLibrary(withStore, { bookmarks: many });
    await withStore(
      async (store, ids) => void (await store.apply(ids.map((id) => ({ kind: "bookmark" as const, type: "update" as const, id: id as never, add: { tags: ["everything"] } })), { actor: { type: "user" } })),
      bookmarks,
    );
    const manager = await openManager();
    await expect(manager.getByRole("status")).toHaveText("5,000 bookmarks");
    await item(manager, "History").click();
    const group = historyRows(manager).first();
    await expect(group.locator(".summary")).toHaveText("Added “everything” to 5,000 bookmarks.");
    await expect(group.locator(".meta")).toContainText("5,000 changes");
    await group.locator(".expand").click();
    const changes = group.locator(".changes li");
    await expect(changes).toHaveCount(50);
    await expect(group.locator(".changes .what").first()).toHaveText("Tagged “everything”");
    await expect(group.locator(".changes .name").first()).toHaveText(/^Page \d+$/);
    const more = group.getByRole("button", { name: "Show 500 more of 5,000" });
    await more.click();
    await expect(changes).toHaveCount(550);
    await more.click();
    await expect(changes).toHaveCount(1050);
    await manager.waitForTimeout(500);
    await expect(changes).toHaveCount(1050);
    await expect(more).toBeEnabled();
    await group.locator(".expand").focus();
    await manager.keyboard.press("?");
    await expect(manager.getByRole("dialog", { name: "Keys" })).toBeVisible();
    await manager.keyboard.press("Escape");
    await expect(manager.getByRole("dialog", { name: "Keys" })).toHaveCount(0);
    const names = await group.locator(".changes .name").allTextContents();
    expect(new Set(names).size).toBe(1050);
  });

  test("keeps focus on a group after its Undo or Redo from the keyboard", async ({ openManager, withStore }) => {
    const { bookmarks } = await seedLibrary(withStore, { bookmarks: BOOKMARKS });
    await withStore(
      async (store, ids) => void (await store.apply(ids.map((id) => ({ kind: "bookmark" as const, type: "update" as const, id: id as never, set: { archived: true } })), { actor: { type: "user" } })),
      bookmarks.slice(0, 2),
    );
    const manager = await openManager();
    await manager.goto(`${manager.url()}?view=history`);
    await expect(summaries(manager)).toHaveText(["Archived 2 bookmarks.", "Saved 5 bookmarks."]);
    const focusedGroup = () => manager.evaluate(() => document.activeElement?.closest<HTMLElement>("li.group")?.querySelector(".summary")?.textContent ?? document.activeElement?.tagName);

    await historyRows(manager).first().getByRole("button", { name: "Undo: Archived 2 bookmarks." }).focus();
    await manager.keyboard.press("Enter");
    await expect(summaries(manager)).toHaveText(["Undid: Archived 2 bookmarks.", "Archived 2 bookmarks.", "Saved 5 bookmarks."]);
    const redo = historyRows(manager).nth(1).getByRole("button", { name: "Redo: Archived 2 bookmarks." });
    await expect(redo).toBeFocused();
    expect(await focusedGroup()).toBe("Archived 2 bookmarks.");

    await manager.keyboard.press("Enter");
    await expect(summaries(manager)).toHaveText(["Redid: Archived 2 bookmarks.", "Undid: Archived 2 bookmarks.", "Archived 2 bookmarks.", "Saved 5 bookmarks."]);
    await expect(historyRows(manager).nth(2).getByRole("button", { name: "Undo: Archived 2 bookmarks." })).toBeFocused();
  });
});

function contrast(a: string, b: string): number {
  const luminance = (color: string) => {
    const [r, g, bl] = (color.match(/[\d.]+/g) ?? []).slice(0, 3).map((part) => {
      const channel = Number(part) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (bl ?? 0);
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

test("the toast and the history have readable text in light and dark color schemes", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openManager();
  await expect.poll(() => titles(manager)).toHaveLength(5);
  await row(manager, "Loose page").click();
  await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Archive" }).click();
  await item(manager, "History").click();
  await historyRows(manager).first().getByRole("button", { name: /^Undo/ }).click();
  await expect(toast(manager)).toHaveText("Undid: Archived “Loose page”");
  await historyRows(manager).nth(1).locator(".expand").click();
  for (const colorScheme of ["light", "dark"] as const) {
    await manager.emulateMedia({ colorScheme });
    const pairs = await manager.evaluate(() => {
      const style = (selector: string) => getComputedStyle(document.querySelector(selector) as Element);
      const page = getComputedStyle(document.body).backgroundColor;
      return {
        toast: [style(".toast").color, style(".toast").backgroundColor],
        action: [style(".toast .action").color, style(".toast").backgroundColor],
        summary: [style(".summary").color, page],
        meta: [style(".meta").color, page],
        badge: [style(".badge").color, style(".badge").backgroundColor],
        change: [style(".changes .what").color, page],
      };
    });
    for (const [name, [text, background]] of Object.entries(pairs)) expect(contrast(text as string, background as string), `${colorScheme} ${name}`).toBeGreaterThanOrEqual(4.5);
  }
  expect(await manager.evaluate(() => [...document.querySelectorAll("[id], [class]")].some((element) => /share/i.test(`${element.id} ${element.getAttribute("class") ?? ""}`)))).toBe(false);
});

test("the background answers history requests from any extension page", async ({ extensionPage, withStore }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS.slice(0, 2) });
  const reply = await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "history", limit: 10 }));
  expect(reply).toMatchObject({ ok: true, result: { more: false, groups: [{ who: { type: "user" }, action: { type: "save", count: 2 }, depth: 0, changes: 2, undone: false, offer: "undo" }] } });
});

// The largest stamp. With it in the log, the store's clock has no later stamp to give, so every write throws.
const LAST_STAMP = "ffffffffffff-ffff-ffffffffffffffff";

function breakClock(page: Page, broken: boolean): Promise<void> {
  return page.evaluate(
    ([broken, stamp]) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("bkmrk");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction("log", "readwrite");
          if (broken) tx.objectStore("log").put({ stamp });
          else tx.objectStore("log").delete(stamp);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    [broken, LAST_STAMP] as const,
  );
}
