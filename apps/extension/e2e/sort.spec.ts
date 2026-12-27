import type { Locator, Page } from "@playwright/test";
import { type ChromeApi, expect, listMenu, test, fileTicks, selectedCount } from "./fixtures.ts";
import { seedLibrary, type SeedBookmark, type WithStore } from "./library.ts";

declare const chrome: ChromeApi;

const LIBRARY: SeedBookmark[] = [
  { address: "https://www.example.com/eclair", title: "Éclair recipes", age: 6 },
  { address: "https://docs.example.com/eclair", title: "eclair basics", age: 5 },
  { address: "https://zeta.test/untitled", title: "", age: 4 },
  { address: "https://www.alpha.test/zebra", title: "Zebra crossing", age: 3 },
  { address: "https://b.test/pie", title: "apple pie", age: 2 },
  { address: "https://www.b.test/apfel", title: "Äpfel", age: 1 },
  { address: "https://a.test/banana", title: "banana", age: 0 },
];

const NEWEST = ["banana", "Äpfel", "apple pie", "Zebra crossing", "https://zeta.test/untitled", "eclair basics", "Éclair recipes"];
const BY_TITLE = ["Äpfel", "apple pie", "banana", "eclair basics", "Éclair recipes", "Zebra crossing", "https://zeta.test/untitled"];
const BY_SITE = ["banana", "Zebra crossing", "Äpfel", "apple pie", "eclair basics", "Éclair recipes", "https://zeta.test/untitled"];

function titles(manager: Page): Promise<string[]> {
  return manager.getByRole("row").evaluateAll((rows) =>
    rows
      .map((row) => ({ index: Number(row.getAttribute("aria-rowindex")), title: row.querySelector(".title")?.textContent ?? "" }))
      .sort((a, b) => a.index - b.index)
      .map((row) => row.title),
  );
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

function sortButton(manager: Page): Locator {
  return manager.getByRole("button", { name: /^Sort: / });
}

async function sortBy(manager: Page, label: string): Promise<void> {
  await sortButton(manager).click();
  await manager.getByRole("menu", { name: "Sort" }).getByRole("menuitemradio", { name: label }).click();
}

function query(manager: Page): string {
  return new URL(manager.url()).search;
}

async function send<T>(page: Page, message: unknown): Promise<T> {
  const reply = (await page.evaluate((message) => chrome.runtime.sendMessage(message), message)) as { ok: boolean; result?: T; error?: string };
  if (!reply.ok) throw new Error(`${(message as { type: string }).type} failed: ${reply.error}`);
  return reply.result as T;
}

function titlesAt(withStore: WithStore, address: string): Promise<string[]> {
  return withStore(async (store, address) => (await store.db.bookmarks.toArray()).filter((bookmark) => !bookmark.deleted && bookmark.address === address).map((bookmark) => bookmark.title), address);
}

test.describe("the list's sort", () => {
  test("lists each order, names it in the address, and keeps it through a reload, Back, and Forward", async ({ openManager, withStore }) => {
    const seeded = await seedLibrary(withStore, { bookmarks: LIBRARY });
    const edit = (id: string, notes: string) =>
      withStore(async (store, { id, notes }) => void (await store.apply([{ kind: "bookmark", type: "update", id: id as never, set: { notes } }], { actor: { type: "user" } })), { id, notes });
    await edit(seeded.bookmarks[4] as string, "first edit");
    await edit(seeded.bookmarks[3] as string, "second edit");
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toEqual(NEWEST);
    await expect(sortButton(manager)).toHaveText("Newest");
    const length = () => manager.evaluate(() => history.length);
    const start = await length();

    await sortButton(manager).click();
    const menu = manager.getByRole("menu", { name: "Sort" });
    await expect(menu.getByRole("menuitemradio")).toHaveText(["Newest", "Oldest", "Recently changed", "Title A–Z", "Site A–Z"]);
    await expect(menu.getByRole("menuitemradio", { name: "Newest" })).toBeFocused();
    await expect(menu.getByRole("menuitemradio", { name: "Newest" })).toHaveAttribute("aria-checked", "true");
    await menu.getByRole("menuitemradio", { name: "Title A–Z" }).click();
    await expect.poll(() => titles(manager)).toEqual(BY_TITLE);
    await expect(sortButton(manager)).toHaveText("Title A–Z");
    expect(query(manager)).toBe("?sort=title");
    expect(await length()).toBe(start + 1);

    await sortBy(manager, "Site A–Z");
    await expect.poll(() => titles(manager)).toEqual(BY_SITE);
    expect(query(manager)).toBe("?sort=site");
    await sortBy(manager, "Oldest");
    await expect.poll(() => titles(manager)).toEqual([...NEWEST].reverse());
    expect(query(manager)).toBe("?sort=oldest");

    await sortButton(manager).focus();
    await manager.keyboard.press("Enter");
    await expect(menu.getByRole("menuitemradio", { name: "Oldest" })).toBeFocused();
    await manager.keyboard.press("ArrowDown");
    await manager.keyboard.press("Enter");
    await expect(menu).toHaveCount(0);
    const changed = ["Zebra crossing", "apple pie", ...NEWEST.filter((title) => title !== "Zebra crossing" && title !== "apple pie")];
    await expect.poll(() => titles(manager)).toEqual(changed);
    expect(query(manager)).toBe("?sort=changed");
    expect(await length()).toBe(start + 1);

    await manager.reload();
    await expect.poll(() => titles(manager)).toEqual(changed);
    await expect(sortButton(manager)).toHaveText("Recently changed");
    await manager.goBack();
    expect(query(manager)).toBe("");
    await expect.poll(() => titles(manager)).toEqual(NEWEST);
    await expect(sortButton(manager)).toHaveText("Newest");
    await manager.goForward();
    await expect.poll(() => titles(manager)).toEqual(changed);

    await sortBy(manager, "Newest");
    expect(query(manager)).toBe("");
    await sortBy(manager, "Title A–Z");
    await row(manager, "banana").click();
    expect(query(manager)).toBe(`?sort=title&id=${seeded.bookmarks[6] as string}`);
    await expect.poll(() => titles(manager)).toEqual(BY_TITLE);
  });

  test("a search lists best match first, and another sort keeps the search", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, {
      bookmarks: [
        ...LIBRARY,
        { address: "https://example.com/eclair-notes", title: "Notes", notes: "eclair", age: 7 },
      ],
    });
    const manager = await openManager();
    const search = manager.getByRole("combobox", { name: "Search bookmarks" });
    await search.fill("eclair");
    await expect.poll(() => titles(manager)).toHaveLength(3);
    await expect(sortButton(manager)).toHaveText("Best match");
    expect((await titles(manager)).at(-1)).toBe("Notes");
    await sortButton(manager).click();
    const menu = manager.getByRole("menu", { name: "Sort" });
    await expect(menu.getByRole("menuitemradio")).toHaveText(["Best match", "Newest", "Oldest", "Recently changed", "Title A–Z", "Site A–Z"]);
    await expect(menu.getByRole("menuitemradio", { name: "Best match" })).toHaveAttribute("aria-checked", "true");
    await menu.getByRole("menuitemradio", { name: "Oldest" }).click();
    await expect.poll(() => titles(manager)).toEqual(["Notes", "Éclair recipes", "eclair basics"]);
    expect(query(manager)).toBe("?q=eclair&sort=oldest");
    await sortBy(manager, "Newest");
    await expect.poll(() => titles(manager)).toEqual(["eclair basics", "Éclair recipes", "Notes"]);
    expect(query(manager)).toBe("?q=eclair&sort=newest");
    await sortBy(manager, "Best match");
    expect(query(manager)).toBe("?q=eclair");
    await sortBy(manager, "Title A–Z");
    await expect.poll(() => titles(manager)).toEqual(["eclair basics", "Éclair recipes", "Notes"]);

    await search.fill("");
    await expect.poll(() => titles(manager)).toEqual(["Äpfel", "apple pie", "banana", "eclair basics", "Éclair recipes", "Notes", "Zebra crossing", "https://zeta.test/untitled"]);
    expect(query(manager)).toBe("?sort=title");
    await expect(sortButton(manager)).toHaveText("Title A–Z");
  });

  test("the Starred view and is:starred list in every sort", async ({ openManager, withStore }) => {
    const STARRED = new Set(["Éclair recipes", "https://zeta.test/untitled", "apple pie", "banana"]);
    const seeded = await seedLibrary(withStore, {
      bookmarks: [
        ...LIBRARY.map((bookmark) => ({ ...bookmark, starred: STARRED.has(bookmark.title || bookmark.address) })),
        { address: "https://a.test/archived", title: "Archived star", archived: true, starred: true, age: 7 },
      ],
    });
    await withStore(async (store, id) => void (await store.apply([{ kind: "bookmark", type: "update", id: id as never, set: { notes: "edited" } }], { actor: { type: "user" } })), seeded.bookmarks[0] as string);
    const only = (order: string[]) => order.filter((title) => STARRED.has(title));
    const orders: [string, string, string[]][] = [
      ["Newest", "newest", only(NEWEST)],
      ["Oldest", "oldest", only([...NEWEST].reverse())],
      ["Recently changed", "changed", only(["Éclair recipes", ...NEWEST.filter((title) => title !== "Éclair recipes")])],
      ["Title A–Z", "title", only(BY_TITLE)],
      ["Site A–Z", "site", only(BY_SITE)],
    ];
    const manager = await openManager();
    const starred = manager.getByRole("treeitem").filter({ has: manager.locator(".label", { hasText: /^Starred$/ }) });
    await starred.click();
    await expect.poll(() => titles(manager)).toEqual(only(NEWEST));
    for (const [label, sort, expected] of orders) {
      await sortBy(manager, label);
      await expect.poll(() => titles(manager), label).toEqual(expected);
      expect(query(manager)).toBe(sort === "newest" ? "?view=starred" : `?view=starred&sort=${sort}`);
    }
    await manager.reload();
    await expect.poll(() => titles(manager)).toEqual(only(BY_SITE));
    await manager.getByRole("treeitem").filter({ has: manager.locator(".label", { hasText: /^All$/ }) }).click();
    const search = manager.getByRole("combobox", { name: "Search bookmarks" });
    await search.fill("is:starred");
    await expect(manager.getByRole("listbox", { name: "Suggestions" })).toBeHidden();
    for (const [label, , expected] of orders) {
      await sortBy(manager, label);
      await expect.poll(() => titles(manager), label).toEqual(expected);
    }
    await sortBy(manager, "Best match");
    await expect.poll(() => titles(manager)).toEqual(only(NEWEST));
    await search.fill("is:starred is:archived");
    await expect.poll(() => titles(manager)).toEqual(["Archived star"]);
  });

  test("Shift ranges, Ctrl+A, bulk edit, and Run rule… follow the order shown", async ({ extensionPage, openManager, withStore, storedBookmarks }) => {
    await seedLibrary(withStore, { bookmarks: LIBRARY });
    await send(extensionPage, { type: "ruleCreate", name: "Claim", code: `export default () => ({ address: "https://example.com/claimed" })`, permissions: [] });
    const manager = await openManager();
    await manager.goto(`${manager.url()}?sort=title`);
    await expect.poll(() => titles(manager)).toEqual(BY_TITLE);
    const heading = selectedCount(manager);

    await row(manager, "Äpfel").getByRole("checkbox", { name: "Select" }).check();
    await row(manager, "banana").click({ modifiers: ["Shift"] });
    await expect.poll(() => ticked(manager)).toEqual(["Äpfel", "apple pie", "banana"]);
    await manager.keyboard.press("Shift+ArrowDown");
    await expect.poll(() => ticked(manager)).toEqual(["Äpfel", "apple pie", "banana", "eclair basics"]);
    await fileTicks(manager, "first");
    await expect(manager.locator(".toast-text")).toHaveText("Added “first” to 4 bookmarks");
    expect((await storedBookmarks()).filter((bookmark) => bookmark.tags.includes("first")).map((bookmark) => bookmark.title).sort()).toEqual(["Äpfel", "apple pie", "banana", "eclair basics"].sort());
    await manager.keyboard.press("Escape");
    await expect(heading).toHaveText("4 selected");
    await manager.keyboard.press("Escape");
    await expect(heading).toHaveCount(0);

    await manager.getByRole("grid").focus();
    await manager.keyboard.press("ControlOrMeta+a");
    await expect(heading).toHaveText("7 selected");
    await row(manager, "apple pie").click({ modifiers: ["Shift"] });
    await expect.poll(() => ticked(manager)).toEqual(["Äpfel", "apple pie"]);
    await manager.keyboard.press("Escape");

    const run = async (label: string) => {
      await listMenu(manager, "Run rule…");
      await manager.getByRole("menu", { name: label }).getByRole("menuitem", { name: "Claim" }).click();
      await expect(manager.locator(".toast-text")).toHaveText("Claim changed 1 bookmark. 1 address moved to another site");
    };
    const undo = async () => {
      await manager.getByRole("group", { name: "Last change" }).getByRole("button", { name: "Undo" }).click();
      await expect(manager.locator(".toast-text")).toContainText("Undid");
    };
    await run("Run rule · 7 in All");
    expect(await titlesAt(withStore, "https://example.com/claimed")).toEqual(["Äpfel"]);
    await undo();
    await sortBy(manager, "Site A–Z");
    await expect.poll(() => titles(manager)).toEqual(BY_SITE);
    await run("Run rule · 7 in All");
    expect(await titlesAt(withStore, "https://example.com/claimed")).toEqual(["banana"]);
    await undo();
    await sortBy(manager, "Title A–Z");
    await expect.poll(() => titles(manager)).toEqual(BY_TITLE);
    await row(manager, "Zebra crossing").getByRole("checkbox", { name: "Select" }).check();
    await row(manager, "eclair basics").getByRole("checkbox", { name: "Select" }).check();
    await run("Run rule · 2 selected");
    expect(await titlesAt(withStore, "https://example.com/claimed")).toEqual(["eclair basics"]);
    await undo();
    await sortBy(manager, "Oldest");
    await expect.poll(() => titles(manager)).toEqual([...NEWEST].reverse());
    await run("Run rule · 2 selected");
    expect(await titlesAt(withStore, "https://example.com/claimed")).toEqual(["eclair basics"]);
    await undo();
    await sortBy(manager, "Newest");
    await run("Run rule · 2 selected");
    expect(await titlesAt(withStore, "https://example.com/claimed")).toEqual(["Zebra crossing"]);
  });

  test("pages read as the list scrolls join into one order, and Shift+End ranges to the last row", async ({ openManager, withStore }) => {
    const bookmarks = Array.from({ length: 450 }, (_, i) => {
      const n = (i * 211) % 450;
      return { address: `https://example.com/${n}`, title: `Item ${String(n).padStart(3, "0")}`, age: i / 1000 };
    });
    await seedLibrary(withStore, { bookmarks });
    const manager = await openManager();
    await manager.goto(`${manager.url()}?sort=title`);
    const grid = manager.getByRole("grid");
    await expect.poll(async () => (await titles(manager))[0]).toBe("Item 000");
    await row(manager, "Item 000").getByRole("checkbox", { name: "Select" }).check();
    await grid.focus();
    await manager.keyboard.press("Shift+End");
    await expect(selectedCount(manager)).toHaveText("450 selected");
    await expect.poll(async () => (await titles(manager)).at(-1)).toBe("Item 449");
    const shown = await titles(manager);
    const expected = Array.from({ length: shown.length }, (_, i) => `Item ${String(450 - shown.length + i).padStart(3, "0")}`);
    expect(shown).toEqual(expected);
  });

  test("another sort or a new search shows the selected row again, in List and in Cards", async ({ openManager, withStore }) => {
    const bookmarks = Array.from({ length: 450 }, (_, i) => {
      const n = (i * 211) % 450;
      return { address: `https://s${(n * 7) % 450}.example/${n}`, title: `Item ${String(n).padStart(3, "0")}`, notes: "common", age: i / 1000 };
    });
    const seeded = await seedLibrary(withStore, { bookmarks });
    const manager = await openManager();
    const target = seeded.bookmarks[200] as string;
    await manager.goto(`${manager.url()}?sort=title&id=${target}`);
    const selected = manager.locator(`[role=row][data-id="${target}"]`);
    const pane = manager.getByRole("region", { name: "Bookmark" });
    await expect(selected).toBeInViewport();

    for (const layout of ["List", "Cards"]) {
      await manager.getByRole("button", { name: layout }).click();
      await expect(selected).toBeInViewport();
      for (const label of ["Oldest", "Site A–Z", "Title A–Z"]) {
        await sortBy(manager, label);
        await expect(sortButton(manager)).toHaveText(new RegExp(label));
        await expect(selected, `${layout}, ${label}`).toBeInViewport();
        await expect(pane).toBeVisible();
      }
      await manager.getByRole("combobox", { name: "Search bookmarks" }).fill("common");
      await expect.poll(() => query(manager)).toContain("q=common");
      await expect(selected, `${layout}, a search`).toBeInViewport();
      await manager.getByRole("combobox", { name: "Search bookmarks" }).fill("");
      await expect.poll(() => query(manager)).not.toContain("q=");
      await expect(selected, `${layout}, no search`).toBeInViewport();
    }
  });
});
