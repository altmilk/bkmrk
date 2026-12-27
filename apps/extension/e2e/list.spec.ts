import type { Locator, Page } from "@playwright/test";
import { doubleClick, expect, listMenu, listMore, test, selectionBar, selectedCount } from "./fixtures.ts";
import { seedLibrary, type SeedBookmark } from "./library.ts";

const SPREAD: SeedBookmark[] = [
  { address: "https://example.com/a", title: "Alpha", age: 0.01 },
  { address: "https://example.com/b", title: "Bravo", age: 0.02 },
  { address: "https://example.com/c", title: "Charlie", age: 45 },
  { address: "https://example.com/d", title: "Delta", age: 46 },
  { address: "https://example.com/e", title: "Echo", age: 100 },
  { address: "https://example.com/f", title: "Foxtrot", age: 101 },
  { address: "https://example.com/g", title: "Golf", age: 400 },
];
const NEWEST = SPREAD.map((bookmark) => bookmark.title);

const grid = (page: Page) => page.getByRole("grid", { name: "Bookmarks" });
const toast = (page: Page) => page.locator(".toast-text");
const selection = (page: Page) => selectionBar(page);

function row(manager: Page, title: string): Locator {
  return manager.getByRole("row").filter({ has: manager.locator(".title", { hasText: new RegExp(`^${title}$`) }) });
}

function active(manager: Page): Promise<string | undefined> {
  return grid(manager).evaluate((element) => {
    const id = element.getAttribute("aria-activedescendant");
    return id === null ? undefined : (document.getElementById(id)?.closest("[role=row]")?.querySelector(".title")?.textContent ?? undefined);
  });
}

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

test.describe("the list's date groups", () => {
  test("headers sit between rows, and the keys, Shift+click, and x move and tick across them", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { bookmarks: SPREAD });
    const manager = await openManager();
    await expect(manager.getByRole("row")).toHaveCount(SPREAD.length);
    const headers = manager.locator(".group");
    await expect.poll(() => headers.count()).toBeGreaterThanOrEqual(4);
    await expect(headers.first()).toHaveText("This week");

    const layout = await grid(manager).evaluate((element) => {
      const rows = [...element.querySelectorAll<HTMLElement>("[role=row]")].sort((a, b) => Number(a.getAttribute("aria-rowindex")) - Number(b.getAttribute("aria-rowindex")));
      const boxes = rows.map((row) => ({ index: Number(row.getAttribute("aria-rowindex")), title: row.querySelector(".title")?.textContent, ...row.getBoundingClientRect().toJSON() }));
      const groups = [...element.querySelectorAll<HTMLElement>(".group")].map((group) => ({ hidden: group.getAttribute("aria-hidden"), id: group.id, ...group.getBoundingClientRect().toJSON() }));
      const described = rows.flatMap((row) => row.querySelector("[role=gridcell]")?.getAttribute("aria-describedby") ?? []);
      return { count: element.getAttribute("aria-rowcount"), boxes, groups, described };
    });
    expect(layout.count).toBe(String(SPREAD.length));
    expect(layout.boxes.map((box) => box.index)).toEqual(SPREAD.map((_, index) => index + 1));
    expect(layout.boxes.map((box) => box.title)).toEqual(NEWEST);
    expect(layout.described).toEqual(layout.groups.map((group) => group.id));
    for (const group of layout.groups) {
      expect(group.hidden).toBe("true");
      const above = layout.boxes.filter((box) => box.bottom <= group.top + 0.5);
      const below = layout.boxes.filter((box) => box.top >= group.bottom - 0.5);
      expect(above.length + below.length, group.id).toBe(SPREAD.length);
    }

    await grid(manager).focus();
    await manager.keyboard.press("Home");
    const visited = [await active(manager)];
    for (let step = 1; step < SPREAD.length; step++) {
      await manager.keyboard.press(step % 2 === 0 ? "j" : "ArrowDown");
      visited.push(await active(manager));
    }
    expect(visited).toEqual(NEWEST);
    await manager.keyboard.press("k");
    await expect.poll(() => active(manager)).toBe("Foxtrot");
    await manager.keyboard.press("ArrowUp");
    await expect.poll(() => active(manager)).toBe("Echo");
    await manager.keyboard.press("Home");
    await expect.poll(() => active(manager)).toBe("Alpha");
    await manager.keyboard.press("PageDown");
    await expect.poll(() => active(manager)).toBe("Golf");
    await manager.keyboard.press("PageUp");
    await expect.poll(() => active(manager)).toBe("Alpha");
    await manager.keyboard.press("End");
    await expect.poll(() => active(manager)).toBe("Golf");

    await manager.keyboard.press("Home");
    await manager.keyboard.press("x");
    await manager.keyboard.press("j");
    await manager.keyboard.press("j");
    await manager.keyboard.press("x");
    await expect.poll(() => ticked(manager)).toEqual(["Alpha", "Charlie"]);
    await selection(manager).getByRole("button", { name: "Clear" }).click();
    await expect.poll(() => ticked(manager)).toEqual([]);

    await row(manager, "Bravo").getByRole("checkbox").check();
    await row(manager, "Echo").locator(".title").click({ modifiers: ["Shift"] });
    await expect.poll(() => ticked(manager)).toEqual(["Bravo", "Charlie", "Delta", "Echo"]);
    await expect(selectedCount(manager)).toHaveText("4 selected");
  });

  test("only date sorts show headers", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { bookmarks: SPREAD });
    const manager = await openManager();
    await manager.goto(`${manager.url()}?sort=oldest`);
    await expect(manager.locator(".group").first()).toBeVisible();
    await expect(manager.locator(".group").last()).toHaveText("This week");
    await manager.goto(manager.url().replace("sort=oldest", "sort=title"));
    await expect(manager.getByRole("row")).toHaveCount(SPREAD.length);
    await expect(manager.locator(".group")).toHaveCount(0);
    await manager.getByRole("button", { name: "Cards" }).click();
    await manager.goto(manager.url().replace("sort=title", "sort=newest"));
    await expect(manager.getByRole("row")).toHaveCount(SPREAD.length);
    await expect(manager.locator(".group")).toHaveCount(0);
    await manager.getByRole("button", { name: "List" }).click();
    await expect(manager.locator(".group").first()).toHaveText("This week");
  });
});

test("a row's verbs act on that row alone and leave the ticks as they are", async ({ openManager, withStore, storedBookmarks }) => {
  await seedLibrary(withStore, { bookmarks: SPREAD.slice(0, 4) });
  const stored = async (title: string) => (await storedBookmarks()).find((bookmark) => bookmark.title === title);
  const manager = await openManager();
  await expect(manager.getByRole("row")).toHaveCount(4);
  await row(manager, "Alpha").getByRole("checkbox").check();
  await row(manager, "Bravo").getByRole("checkbox").check();
  await expect(selectedCount(manager)).toHaveText("2 selected");

  const charlie = row(manager, "Charlie");
  const dateBefore = await charlie.locator(".date").boundingBox();
  await charlie.hover();
  await expect(charlie.getByRole("button", { name: "Archive" })).toBeVisible();
  expect(await charlie.locator(".date").boundingBox()).toEqual(dateBefore);

  await charlie.getByRole("button", { name: "Star" }).click();
  await expect(toast(manager)).toHaveText("Starred “Charlie”");
  await expect.poll(async () => (await stored("Charlie"))?.starred).toBe(true);
  expect((await stored("Alpha"))?.starred).toBe(false);
  expect((await stored("Bravo"))?.starred).toBe(false);
  await expect.poll(() => ticked(manager)).toEqual(["Alpha", "Bravo"]);

  await charlie.hover();
  await charlie.getByRole("button", { name: "Archive" }).click();
  await expect.poll(async () => (await stored("Charlie"))?.archived).toBe(true);
  expect((await stored("Alpha"))?.archived).toBe(false);
  expect((await stored("Bravo"))?.archived).toBe(false);
  await expect(charlie).toHaveCount(0);
  await expect.poll(() => ticked(manager)).toEqual(["Alpha", "Bravo"]);
  await manager.getByRole("group", { name: "Last change" }).getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await stored("Charlie"))?.archived).toBe(false);
  await expect(charlie).toHaveCount(1);

  const delta = row(manager, "Delta");
  await delta.hover();
  await delta.getByRole("button", { name: "More" }).click();
  const menu = manager.getByRole("menu", { name: "Delta" });
  await expect(menu.getByRole("menuitem")).toHaveText(["Read", "Edit title", "Copy address", "Run rule…", "History", "Remove"]);
  await menu.getByRole("menuitem", { name: "Remove" }).click();
  await expect.poll(async () => (await stored("Delta"))?.deleted).toBe(true);
  expect((await stored("Alpha"))?.deleted).toBe(false);
  expect((await stored("Bravo"))?.deleted).toBe(false);
  await expect.poll(() => ticked(manager)).toEqual(["Alpha", "Bravo"]);
  await manager.getByRole("group", { name: "Last change" }).getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await stored("Delta"))?.deleted).toBe(false);
});

test("the heading's More menu holds Open all, Copy list, Run rule…, and Summary, named for the list", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: SPREAD.slice(0, 3) });
  const manager = await openManager();
  await expect(manager.getByRole("row")).toHaveCount(3);
  await listMore(manager).click();
  const menu = manager.getByRole("menu", { name: "All · 3 bookmarks" });
  await expect(menu.getByRole("menuitem")).toHaveText(["Open all", "Copy list", "Run rule…", "Summary"]);
  await manager.keyboard.press("Escape");
  await expect(listMore(manager)).toBeFocused();

  await listMenu(manager, "Copy list");
  const copy = manager.getByRole("menu", { name: /^Markdown · 3 bookmarks/ });
  await expect(copy.getByRole("menuitem")).toHaveText(["Copy", "Options…", "Download"]);
  await expect(copy).toHaveAccessibleName(/^Markdown · 3 bookmarks · about \d+ tokens$/);
  await manager.keyboard.press("Escape");

  await listMenu(manager, "Run rule…");
  await expect(manager.getByRole("menu", { name: "Run rule · 3 in All" })).toBeVisible();
  await manager.keyboard.press("Escape");

  await listMenu(manager, "Summary");
  await expect(manager.getByRole("region", { name: "Summary" })).toBeVisible();
  await manager.getByRole("button", { name: "Close Summary" }).click();
  await expect(manager.getByRole("region", { name: "Summary" })).toHaveCount(0);

  await row(manager, "Alpha").getByRole("checkbox").check();
  await listMore(manager).click();
  await expect(manager.getByRole("menu", { name: "All · 1 selected" })).toBeVisible();
});

test("a long title and many tags truncate before the star mark and the date at every width", async ({ openManager, withStore }) => {
  const long = "A very long title that keeps going well past the width of any row in the list ".repeat(3).trim();
  await seedLibrary(withStore, {
    bookmarks: [
      { address: "https://a-rather-long-subdomain.example.com/page", title: long, tags: ["reading", "longform", "research", "later", "archive-me"], starred: true, age: 0.01 },
      { address: "https://example.com/short", title: "Short", tags: ["one"], age: 0.02 },
    ],
  });
  const manager = await openManager();
  for (const width of [1280, 800, 600, 390]) {
    await manager.setViewportSize({ width, height: 800 });
    await expect(manager.getByRole("row")).toHaveCount(2);
    const boxes = await manager.getByRole("row").evaluateAll((rows) =>
      rows.map((row) => {
        const box = (selector: string) => {
          const element = row.querySelector<HTMLElement>(selector);
          if (element === null || element.offsetParent === null) return undefined;
          const rect = element.getBoundingClientRect();
          return rect.width === 0 ? undefined : { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
        };
        return { row: box(".cell"), title: box(".title"), starred: box(".starred"), date: box(".date") };
      }),
    );
    for (const { row, title, starred, date } of boxes) {
      expect(row, `${width} px`).toBeDefined();
      expect(date, `${width} px`).toBeDefined();
      const cell = row as NonNullable<typeof row>;
      const when = date as NonNullable<typeof date>;
      expect(when.right, `${width} px: date inside its row`).toBeLessThanOrEqual(cell.right + 0.5);
      expect(when.bottom, `${width} px`).toBeLessThanOrEqual(cell.bottom + 0.5);
      if (title !== undefined) expect(title.right, `${width} px: title before the date`).toBeLessThanOrEqual(when.left + 0.5);
      if (starred !== undefined) {
        expect(starred.right, `${width} px: star before the date`).toBeLessThanOrEqual(when.left + 0.5);
        expect(starred.left, `${width} px: star inside its row`).toBeGreaterThanOrEqual(cell.left - 0.5);
      }
    }
    expect(boxes[0]?.starred, `${width} px`).toBeDefined();
    expect(await manager.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${width} px`).toBe(0);
  }
});

test.describe("a double click with a gap between its clicks", () => {
  async function flags(storedBookmarks: () => Promise<{ title: string; starred?: boolean; archived: boolean; deleted: boolean }[]>) {
    return Object.fromEntries((await storedBookmarks()).map(({ title, starred, archived, deleted }) => [title, { starred: starred === true, archived, deleted }]));
  }

  test("on Archive archives the row's bookmark and not the row that slides under the pointer", async ({ openManager, withStore, storedBookmarks }) => {
    await seedLibrary(withStore, { bookmarks: SPREAD.slice(0, 4) });
    const manager = await openManager();
    await expect(manager.getByRole("row")).toHaveCount(4);
    const alpha = row(manager, "Alpha");
    await alpha.hover();
    await doubleClick(manager, alpha.getByRole("button", { name: "Archive" }));
    await expect(alpha).toHaveCount(0);
    await manager.waitForTimeout(500);
    expect(await flags(storedBookmarks)).toMatchObject({ Alpha: { archived: true }, Bravo: { archived: false }, Charlie: { archived: false } });
    await expect.poll(() => titles(manager)).toEqual(["Bravo", "Charlie", "Delta"]);
    await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(0);
    expect(await ticked(manager)).toEqual([]);
  });

  test("on Star in Starred unstars the row's bookmark and not the row that slides under the pointer", async ({ extensionId, openManager, withStore, storedBookmarks }) => {
    await seedLibrary(withStore, { bookmarks: SPREAD.slice(0, 4).map((bookmark) => ({ ...bookmark, starred: true })) });
    const manager = await openManager();
    await manager.goto(`chrome-extension://${extensionId}/manager.html?view=starred`);
    await expect(manager.getByRole("row")).toHaveCount(4);
    const alpha = row(manager, "Alpha");
    await alpha.hover();
    await doubleClick(manager, alpha.getByRole("button", { name: "Star" }));
    await expect(alpha).toHaveCount(0);
    await manager.waitForTimeout(500);
    expect(await flags(storedBookmarks)).toMatchObject({ Alpha: { starred: false }, Bravo: { starred: true }, Charlie: { starred: true } });
    await expect.poll(() => titles(manager)).toEqual(["Bravo", "Charlie", "Delta"]);
    await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(0);
  });

  test("on the detail pane's Star, Archive, and a More menu item acts once", async ({ openManager, withStore, storedBookmarks }) => {
    await seedLibrary(withStore, { bookmarks: SPREAD.slice(0, 2) });
    const manager = await openManager();
    await row(manager, "Alpha").click();
    const pane = manager.getByRole("region", { name: "Bookmark" });
    await expect(pane.getByRole("textbox", { name: "Title" })).toHaveValue("Alpha");

    // The second press lands on the button that now reads Starred, and would unstar.
    await doubleClick(manager, pane.getByRole("button", { name: "Star", exact: true }));
    await expect(pane.getByRole("button", { name: "Starred", exact: true })).toHaveAttribute("aria-pressed", "true");
    await manager.waitForTimeout(500);
    expect(await flags(storedBookmarks)).toMatchObject({ Alpha: { starred: true, archived: false }, Bravo: { starred: false } });

    await doubleClick(manager, pane.getByRole("button", { name: "Archive", exact: true }));
    await expect(pane.getByRole("button", { name: "Unarchive", exact: true })).toBeVisible();
    await manager.waitForTimeout(500);
    expect(await flags(storedBookmarks)).toMatchObject({ Alpha: { archived: true }, Bravo: { archived: false } });

    await pane.getByRole("button", { name: "More", exact: true }).click();
    await doubleClick(manager, manager.getByRole("menuitem", { name: "Remove" }));
    await expect(pane).toHaveCount(0);
    await manager.waitForTimeout(500);
    expect(await flags(storedBookmarks)).toMatchObject({ Alpha: { deleted: true }, Bravo: { starred: false, archived: false, deleted: false } });
    await expect(manager.getByRole("menu")).toHaveCount(0);
  });

  test("on the detail pane's Edit title in More leaves the title to edit and opens nothing", async ({ openManager, withStore, storedBookmarks }) => {
    await seedLibrary(withStore, { bookmarks: SPREAD.slice(0, 2) });
    const manager = await openManager();
    await row(manager, "Alpha").click();
    const pane = manager.getByRole("region", { name: "Bookmark" });
    await pane.getByRole("button", { name: "More", exact: true }).click();
    await doubleClick(manager, manager.getByRole("menuitem", { name: "Edit title" }));
    await expect(manager.getByRole("menu")).toHaveCount(0);
    await expect(manager.getByRole("dialog")).toHaveCount(0);
    await manager.waitForTimeout(500);
    expect(await flags(storedBookmarks)).toMatchObject({ Alpha: { starred: false, archived: false, deleted: false }, Bravo: { deleted: false } });
    await expect(pane.getByRole("textbox", { name: "Title" })).toHaveValue("Alpha");
  });

  test("on Open opens one tab", async ({ context, openManager, withStore, pageServer }) => {
    const origin = new URL(pageServer.url("article.html")).origin;
    await seedLibrary(withStore, { bookmarks: [{ address: pageServer.url("article.html?alpha"), title: "Alpha" }, { address: pageServer.url("article.html?bravo"), title: "Bravo", age: 1 }] });
    const manager = await openManager();
    await expect(manager.getByRole("row")).toHaveCount(2);
    const alpha = row(manager, "Alpha");
    await alpha.hover();
    await doubleClick(manager, alpha.getByRole("button", { name: "Open", exact: true }));
    const opened = () => context.pages().filter((page) => page.url().startsWith(origin));
    await expect.poll(() => opened().length).toBe(1);
    await manager.waitForTimeout(1_000);
    expect(opened().map((page) => page.url())).toEqual([pageServer.url("article.html?alpha")]);
  });

  test("on a row opens its page once, and one whose first click closed a menu opens and selects nothing", async ({ context, openManager, withStore, pageServer }) => {
    const origin = new URL(pageServer.url("article.html")).origin;
    await seedLibrary(withStore, { bookmarks: [{ address: pageServer.url("article.html?alpha"), title: "Alpha" }, { address: pageServer.url("article.html?bravo"), title: "Bravo", age: 1 }] });
    const manager = await openManager();
    await expect(manager.getByRole("row")).toHaveCount(2);
    const opened = () => context.pages().filter((page) => page.url().startsWith(origin));
    await doubleClick(manager, row(manager, "Alpha").locator(".title"));
    await expect.poll(() => opened().length).toBe(1);
    await manager.waitForTimeout(1_000);
    expect(opened().map((page) => page.url())).toEqual([pageServer.url("article.html?alpha")]);
    await opened()[0]?.close();
    await manager.bringToFront();
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Close" }).click();
    await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(0);

    await manager.getByRole("button", { name: /^Sort/ }).click();
    await manager.getByRole("menuitemradio", { name: "Oldest" }).click();
    const title = await row(manager, "Bravo").locator(".title").boundingBox();
    await manager.mouse.move((title?.x ?? 0) + 10, (title?.y ?? 0) + 5);
    await manager.mouse.down({ clickCount: 2 });
    await manager.mouse.up({ clickCount: 2 });
    await manager.waitForTimeout(1_000);
    expect(opened()).toHaveLength(0);
    await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(0);
    await expect(selection(manager)).toHaveCount(0);
  });

  test("on a menu item acts once, and its second click acts on nothing under the pointer", async ({ context, openManager, withStore, storedBookmarks, pageServer }) => {
    const origin = new URL(pageServer.url("article.html")).origin;
    const names = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel"];
    await seedLibrary(withStore, { bookmarks: names.map((title, age) => ({ address: pageServer.url(`article.html?${title}`), title, age })) });
    const manager = await openManager();
    await expect(manager.getByRole("row")).toHaveCount(names.length);
    const before = await flags(storedBookmarks);
    const alpha = row(manager, "Alpha");
    await alpha.hover();
    await alpha.getByRole("button", { name: "More" }).click();
    const item = await manager.getByRole("menu", { name: "Alpha" }).getByRole("menuitem", { name: "Copy address" }).boundingBox();
    if (item === null) throw new Error("the menu item isn't shown");
    await manager.mouse.move(item.x + item.width / 2, item.y + item.height / 2);
    await manager.mouse.down({ clickCount: 1 });
    await manager.mouse.up({ clickCount: 1 });
    await expect(manager.getByRole("menu")).toHaveCount(0);
    const charlie = row(manager, "Charlie");
    await charlie.locator(".title").hover();
    const archive = await charlie.getByRole("button", { name: "Archive" }).boundingBox();
    if (archive === null) throw new Error("Charlie's Archive isn't shown");
    const point = { x: archive.x + archive.width / 2, y: archive.y + archive.height / 2 };
    await manager.mouse.move(point.x, point.y);
    await manager.waitForTimeout(100);
    await manager.mouse.down({ clickCount: 2 });
    await manager.mouse.up({ clickCount: 2 });
    await expect(toast(manager)).toHaveText("Copied the address");
    expect(await manager.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("[role=row]")?.querySelector(".title")?.textContent, point)).toBe("Charlie");
    expect(await manager.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest(".verbs button")?.getAttribute("aria-label"), point)).toBe("Archive");
    await manager.waitForTimeout(1_000);
    expect(await flags(storedBookmarks)).toEqual(before);
    expect(context.pages().filter((page) => page.url().startsWith(origin))).toHaveLength(0);
    await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(0);
    expect(await ticked(manager)).toEqual([]);
    await expect(manager.getByRole("dialog")).toHaveCount(0);
  });
});

test("a tap on a row's title or site opens it, and a tap on its icon ticks it", async ({ openManager, withStore }) => {
  const seeded = await seedLibrary(withStore, { bookmarks: SPREAD.slice(0, 3) });
  const manager = await openManager();
  await expect(manager.getByRole("row")).toHaveCount(3);
  const cdp = await manager.context().newCDPSession(manager);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  const tap = async (target: Locator) => {
    const box = await target.boundingBox();
    if (box === null) throw new Error("the target isn't shown");
    const point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };

  const alpha = row(manager, "Alpha");
  const pick = await alpha.locator(".pick").boundingBox();
  const box = await alpha.getByRole("checkbox").boundingBox();
  const icon = await alpha.locator(".icon").boundingBox();
  const title = await alpha.locator(".title").boundingBox();
  const cell = await alpha.getByRole("gridcell").boundingBox();
  if (pick === null || box === null || icon === null || title === null || cell === null) throw new Error("the row isn't laid out");
  expect(pick.x).toBeCloseTo(cell.x, 1);
  expect(pick.height).toBeCloseTo(cell.height, 1);
  expect(pick.x + pick.width).toBeGreaterThanOrEqual(icon.x + icon.width);
  expect(pick.x + pick.width).toBeLessThan(title.x);
  expect(Math.abs(box.x + box.width / 2 - (icon.x + icon.width / 2))).toBeLessThan(0.5);

  await tap(alpha.locator(".title"));
  await expect(manager.getByRole("region", { name: "Bookmark" })).toBeVisible();
  await expect(manager).toHaveURL(new RegExp(`[?&]id=${seeded.bookmarks[0]}`));
  await tap(row(manager, "Bravo").locator(".site"));
  await expect(manager).toHaveURL(new RegExp(`[?&]id=${seeded.bookmarks[1]}`));
  await expect(selection(manager)).toHaveCount(0);
  await tap(row(manager, "Charlie").locator(".icon"));
  await expect(selection(manager)).toBeVisible();
  await expect.poll(() => ticked(manager)).toContain("Charlie");
});

test("a click on an open menu's button closes the menu, and a double click's second press leaves it open and acts on nothing", async ({ openManager, storedLog, withStore }) => {
  await seedLibrary(withStore, { bookmarks: SPREAD.slice(0, 3) });
  const manager = await openManager();
  await expect(manager.getByRole("row")).toHaveCount(3);
  const menus = manager.getByRole("menu");
  const written = (await storedLog()).length;
  const toggles = async (button: Locator, hover?: Locator) => {
    const address = manager.url();
    await hover?.hover();
    await button.click();
    await expect(menus).toHaveCount(1);
    // Past the double-click window, a click on the button closes the menu and doesn't open it again.
    await manager.waitForTimeout(700);
    await button.click();
    await expect(menus).toHaveCount(0);
    await manager.waitForTimeout(700);
    await hover?.hover();
    await doubleClick(manager, button, 150);
    await expect(menus).toHaveCount(1);
    await expect(manager).toHaveURL(address);
    await manager.keyboard.press("Escape");
    await expect(menus).toHaveCount(0);
  };

  const alpha = row(manager, "Alpha");
  await toggles(alpha.getByRole("button", { name: "More" }), alpha);

  await alpha.click();
  await toggles(manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "More", exact: true }));

  await row(manager, "Bravo").getByRole("checkbox").check();
  await row(manager, "Charlie").getByRole("checkbox").check();
  await toggles(selection(manager).getByRole("button", { name: "More" }));

  expect((await storedLog()).length).toBe(written);
});
