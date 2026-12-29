import type { Locator, Page } from "@playwright/test";
import { type ChromeApi, expect, selectionBar, test } from "./fixtures.ts";
import { seedLibrary, type SeedBookmark } from "./library.ts";

declare const chrome: ChromeApi;

const BOOKMARKS: SeedBookmark[] = [
  { address: "https://example.com/plan", title: "Project plan", tags: ["work"], collections: ["Work"], age: 1, text: "The plan for the project" },
  { address: "https://example.com/papers", title: "Reading papers", tags: ["work"], age: 2 },
  { address: "https://example.com/bread", title: "Sourdough bread", tags: ["food"], age: 3 },
  { address: "https://example.com/soup", title: "Lentil soup", tags: ["food"], age: 4 },
  { address: "https://example.com/loose", title: "Loose page", age: 5 },
];
const COLLECTIONS = [{ name: "Work" }, { name: "Recipes" }];
const MANY: SeedBookmark[] = Array.from({ length: 60 }, (_, i) => ({ address: `https://many.example.com/${i}`, title: `Page ${String(i).padStart(2, "0")}`, age: (i + 1) / 10 }));

const grid = (page: Page) => page.getByRole("grid", { name: "Bookmarks" });
const pane = (page: Page) => page.getByRole("region", { name: "Bookmark" });
const toggle = (page: Page) => page.getByRole("button", { name: "Library", exact: true });
const sidebar = (page: Page) => page.getByRole("navigation", { name: "Library" });
const toast = (page: Page) => page.locator(".toast-text");
const item = (page: Page, label: string): Locator => page.getByRole("treeitem").filter({ has: page.locator(".label", { hasText: new RegExp(`^${label}$`) }) });

function row(page: Page, title: string): Locator {
  return page.getByRole("row").filter({ has: page.locator(".title", { hasText: new RegExp(`^${title}$`) }) });
}

function active(page: Page): Promise<string | undefined> {
  return grid(page).evaluate((element) => {
    const cell = element.getAttribute("aria-activedescendant");
    return cell === null ? undefined : (document.getElementById(cell)?.querySelector(".title")?.textContent ?? undefined);
  });
}

function focusShown(page: Page): Promise<{ shown: boolean; at: string }> {
  return page.evaluate(() => {
    const element = document.activeElement;
    const at = element === null ? "nothing" : `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ""} “${(element.getAttribute("aria-label") ?? element.textContent ?? "").trim().slice(0, 40)}”`;
    if (!(element instanceof HTMLElement) || element === document.body) return { shown: false, at };
    const drawer = document.getElementById("sidebar");
    const drawerClosed = drawer !== null && drawer.contains(element) && !drawer.classList.contains("open") && getComputedStyle(drawer).position === "fixed";
    const shown = element.closest("[inert]") === null && !drawerClosed && element.checkVisibility({ visibilityProperty: true });
    return { shown, at };
  });
}

async function expectFocusShown(page: Page, when: string): Promise<void> {
  await expect.poll(async () => (await focusShown(page)).shown, `focus shows ${when} (${(await focusShown(page)).at})`).toBe(true);
}

const scrollTop = (page: Page) => page.locator(".viewport").evaluate((viewport) => viewport.scrollTop);

test.describe("the sidebar's drawer", () => {
  test("opens from the Library button by keyboard below 1100 pixels, keeps Tab inside, and closes with Escape onto the button", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await manager.setViewportSize({ width: 1100, height: 800 });
    await expect(row(manager, "Project plan")).toBeVisible();
    await expect(toggle(manager)).toBeHidden();
    await expect(sidebar(manager)).toBeInViewport();

    await manager.setViewportSize({ width: 1099, height: 800 });
    await expect(sidebar(manager)).not.toBeInViewport();
    await toggle(manager).focus();
    await manager.keyboard.press("Enter");
    await expect(toggle(manager)).toHaveAttribute("aria-expanded", "true");
    await expect(item(manager, "All")).toBeFocused();
    await expect(manager.locator("#manager > .main")).toHaveAttribute("inert", "");
    const inDrawer = () => manager.evaluate(() => document.getElementById("sidebar")?.contains(document.activeElement) ?? false);
    for (const key of ["Tab", "Shift+Tab"]) {
      for (let press = 0; press < 14; press++) {
        await manager.keyboard.press(key);
        expect(await inDrawer(), `${key} ${press + 1}`).toBe(true);
      }
    }
    await manager.keyboard.press("Escape");
    await expect(toggle(manager)).toHaveAttribute("aria-expanded", "false");
    await expect(toggle(manager)).toBeFocused();
    await expect(sidebar(manager)).not.toBeInViewport();
    await expect(manager.locator("#manager > .main")).not.toHaveAttribute("inert");

    await manager.keyboard.press("Space");
    await expect(item(manager, "All")).toBeFocused();
    await item(manager, "Work").focus();
    await manager.keyboard.press("Enter");
    await expect(toggle(manager)).toHaveAttribute("aria-expanded", "false");
    await expect(row(manager, "Project plan")).toBeVisible();
    await expect(row(manager, "Lentil soup")).toHaveCount(0);
    await expect(grid(manager)).toBeFocused();
  });

  test("its backdrop closes it on a click without acting on what is beneath", async ({ openManager, withStore, storedBookmarks }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await manager.setViewportSize({ width: 600, height: 800 });
    await expect(row(manager, "Lentil soup")).toBeVisible();
    const beneath = await row(manager, "Lentil soup").locator(".date").boundingBox();
    if (beneath === null) throw new Error("the row isn't laid out");
    const before = manager.url();
    await toggle(manager).click();
    await expect(sidebar(manager)).toBeInViewport();
    await manager.mouse.click(beneath.x + beneath.width / 2, beneath.y + beneath.height / 2);
    await expect(toggle(manager)).toHaveAttribute("aria-expanded", "false");
    await expect(sidebar(manager)).not.toBeInViewport();
    await expect(pane(manager)).toHaveCount(0);
    expect(manager.url()).toBe(before);
    await expect(selectionBar(manager)).toHaveCount(0);
    expect((await storedBookmarks()).every((bookmark) => !bookmark.archived && !bookmark.deleted && !bookmark.starred)).toBe(true);
    await expectFocusShown(manager, "after the backdrop's click");
  });

  test("while open, no key acts on the list behind it", async ({ openManager, withStore, storedBookmarks }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    const before = await storedBookmarks();
    for (const width of [1000, 600]) {
      await manager.setViewportSize({ width, height: 800 });
      await expect(row(manager, "Project plan")).toBeVisible();
      await grid(manager).focus();
      await toggle(manager).click();
      await expect(item(manager, "All")).toBeFocused();
      for (const key of ["ControlOrMeta+a", "x", "s", "e", "#", "v"]) await manager.keyboard.press(key);
      await expect(selectionBar(manager)).toHaveCount(0);
      await manager.keyboard.press("Escape");
      await expect(toggle(manager)).toBeFocused();
      await expect(grid(manager)).not.toHaveClass(/cards/);
      expect(await storedBookmarks(), `${width} px`).toEqual(before);
    }
    await grid(manager).focus();
    await manager.keyboard.press("ControlOrMeta+a");
    await expect(selectionBar(manager)).toContainText("5 selected");
  });

  test("with reduced motion, opens and closes without sliding", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await manager.emulateMedia({ reducedMotion: "reduce" });
    await manager.setViewportSize({ width: 390, height: 800 });
    await expect(row(manager, "Project plan")).toBeVisible();
    const motion = () =>
      manager.evaluate(() => {
        const nav = document.getElementById("sidebar") as HTMLElement;
        return { transitions: nav.getAnimations().length, duration: getComputedStyle(nav).transitionDuration, transform: getComputedStyle(nav).transform };
      });
    await toggle(manager).click();
    const still = (duration: string) => duration.split(", ").every((part) => part === "0s");
    const opened = await motion();
    expect(opened.transitions).toBe(0);
    expect(opened.transform).toBe("none");
    expect(still(opened.duration), opened.duration).toBe(true);
    await manager.keyboard.press("Escape");
    const closed = await motion();
    expect(closed.transitions).toBe(0);
    expect(closed.transform).not.toBe("none");

    await manager.emulateMedia({ reducedMotion: "no-preference" });
    await toggle(manager).click();
    expect(still((await motion()).duration)).toBe(false);
  });
});

test.describe("Escape", () => {
  test("closes a dialog over the drawer, then the drawer, then the bookmark beside the list", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await manager.setViewportSize({ width: 1000, height: 800 });
    await row(manager, "Reading papers").click();
    await expect(pane(manager).getByLabel("Title")).toHaveValue("Reading papers");
    await toggle(manager).click();
    await manager.getByRole("button", { name: "New collection" }).click();
    const dialog = manager.getByRole("dialog", { name: "New collection" });
    await dialog.getByLabel("Name").fill("Trips");

    await manager.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(toggle(manager)).toHaveAttribute("aria-expanded", "true");
    await expect(item(manager, "All")).toBeFocused();
    await expect(pane(manager)).toBeVisible();

    await manager.keyboard.press("Escape");
    await expect(toggle(manager)).toHaveAttribute("aria-expanded", "false");
    await expect(toggle(manager)).toBeFocused();
    await expect(pane(manager).getByLabel("Title")).toHaveValue("Reading papers");
    await expect(manager).toHaveURL(/[?&]id=/);

    await manager.keyboard.press("Escape");
    await expect(pane(manager)).toHaveCount(0);
    await expect(manager).not.toHaveURL(/[?&]id=/);
    await expect(grid(manager)).toBeFocused();
    await expect.poll(() => active(manager)).toBe("Reading papers");
    await expect(item(manager, "Trips")).toHaveCount(0);
  });

  test("below 800 pixels closes the drawer over the bookmark first, onto the bookmark, then the bookmark, onto the list", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await manager.setViewportSize({ width: 1000, height: 800 });
    await row(manager, "Sourdough bread").click();
    await expect(pane(manager).getByLabel("Title")).toHaveValue("Sourdough bread");
    await toggle(manager).click();
    await expect(item(manager, "All")).toBeFocused();
    await manager.setViewportSize({ width: 600, height: 800 });
    await expect(sidebar(manager)).toBeInViewport();
    await expect(grid(manager)).toBeHidden();

    await manager.keyboard.press("Escape");
    await expect(sidebar(manager)).not.toBeInViewport();
    await expect(pane(manager)).toBeFocused();
    await expect(pane(manager).getByLabel("Title")).toHaveValue("Sourdough bread");

    await manager.keyboard.press("Escape");
    await expect(pane(manager)).toHaveCount(0);
    await expect(grid(manager)).toBeFocused();
    await expect.poll(() => active(manager)).toBe("Sourdough bread");
  });
});

test.describe("below 800 pixels the bookmark takes the list's place", () => {
  test("with Back, which brings the list back with its highlight and scroll position", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { bookmarks: MANY });
    const manager = await openManager();
    await manager.setViewportSize({ width: 600, height: 800 });
    await expect(row(manager, "Page 00")).toBeVisible();
    await grid(manager).focus();
    await manager.keyboard.press("End");
    for (let press = 0; press < 8; press++) await manager.keyboard.press("k");
    await expect.poll(() => active(manager)).toBe("Page 51");
    const scrolled = await scrollTop(manager);
    expect(scrolled).toBeGreaterThan(500);

    await manager.keyboard.press("Enter");
    await expect(pane(manager).getByLabel("Title")).toHaveValue("Page 51");
    await expect(pane(manager)).toBeFocused();
    await expect(grid(manager)).toBeHidden();
    await expect(manager.locator("#manager > .main")).toHaveAttribute("inert", "");
    await expect(pane(manager).getByRole("button", { name: "Back" })).toBeVisible();
    await expect(pane(manager).getByRole("button", { name: "Close" })).toBeHidden();
    await expect(manager).toHaveURL(/[?&]id=/);
    const box = await pane(manager).boundingBox();
    expect(box?.x).toBe(0);
    expect(box?.width).toBe(600);

    await pane(manager).getByRole("button", { name: "Back" }).click();
    await expect(pane(manager)).toHaveCount(0);
    await expect(manager).not.toHaveURL(/[?&]id=/);
    await expect(grid(manager)).toBeFocused();
    await expect.poll(() => active(manager)).toBe("Page 51");
    expect(Math.abs((await scrollTop(manager)) - scrolled)).toBeLessThanOrEqual(1);
    await expect(row(manager, "Page 51")).toBeInViewport();

    await manager.keyboard.press("Enter");
    await expect(pane(manager).getByLabel("Title")).toHaveValue("Page 51");
    await manager.keyboard.press("j");
    await expect(pane(manager).getByLabel("Title")).toHaveValue("Page 52");
    await manager.keyboard.press("j");
    await expect(pane(manager).getByLabel("Title")).toHaveValue("Page 53");
    await manager.keyboard.press("k");
    await expect(pane(manager).getByLabel("Title")).toHaveValue("Page 52");
    await manager.keyboard.press("Escape");
    await expect(grid(manager)).toBeFocused();
    await expect.poll(() => active(manager)).toBe("Page 52");
    await expect(row(manager, "Page 52")).toBeInViewport();

    await row(manager, "Page 49").click();
    await expect(pane(manager).getByLabel("Title")).toHaveValue("Page 49");
    await expect(pane(manager)).toBeFocused();
    await manager.keyboard.press("u");
    await expect(grid(manager)).toBeFocused();
    await expect.poll(() => active(manager)).toBe("Page 49");
  });

  test("and every key acts on the bookmark it shows, never on a row of the hidden list", async ({ context, openManager, pageServer, withStore, storedBookmarks }) => {
    test.setTimeout(90_000);
    const plan = pageServer.url("article.html");
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS.map((bookmark) => (bookmark.title === "Project plan" ? { ...bookmark, address: plan } : bookmark)) });
    const web = await context.newPage();
    await web.goto(pageServer.url("second.html"));
    await context.grantPermissions(["clipboard-read"], { origin: new URL(web.url()).origin });
    const manager = await openManager();
    await manager.setViewportSize({ width: 1280, height: 800 });
    await row(manager, "Project plan").click();
    await expect(pane(manager).getByLabel("Title")).toHaveValue("Project plan");
    await grid(manager).focus();
    await manager.keyboard.press("ArrowDown");
    await manager.keyboard.press("ArrowDown");
    await expect.poll(() => active(manager)).toBe("Sourdough bread");

    await manager.setViewportSize({ width: 600, height: 800 });
    await expect(grid(manager)).toBeHidden();
    await expect(pane(manager)).toBeFocused();
    const stored = async (title: string) => (await storedBookmarks()).find((bookmark) => bookmark.title === title);

    await manager.keyboard.press("s");
    await expect.poll(async () => (await stored("Project plan"))?.starred).toBe(true);
    expect((await stored("Sourdough bread"))?.starred ?? false).toBe(false);

    await manager.keyboard.press("a");
    await expect(toast(manager)).toHaveText("Copied the address");
    expect(await web.evaluate(() => navigator.clipboard.readText())).toBe(plan);
    await manager.keyboard.press("c");
    await expect(toast(manager)).toHaveText(/^Copied “Project plan”/);
    const markdown = await web.evaluate(() => navigator.clipboard.readText());
    expect(markdown).toContain("## Project plan");
    expect(markdown).toContain(`<${plan}>`);

    const opened = context.waitForEvent("page");
    await manager.keyboard.press("o");
    const tab = await opened;
    await expect.poll(() => tab.url()).toBe(plan);
    await tab.close();
    await manager.bringToFront();
    await pane(manager).focus();

    await manager.keyboard.press("t");
    await expect(manager.getByRole("combobox", { name: "Tag or collection" })).toBeFocused();
    await manager.keyboard.press("Escape");
    await manager.keyboard.press("l");
    await expect(manager.getByRole("combobox", { name: "Tag or collection" })).toBeFocused();
    await manager.keyboard.press("Escape");
    await pane(manager).focus();
    await manager.keyboard.press("n");
    await expect(pane(manager).getByRole("textbox", { name: "Note" })).toBeFocused();
    await manager.keyboard.press("Escape");
    await pane(manager).focus();
    await manager.keyboard.press("F2");
    await expect(pane(manager).getByLabel("Title")).toBeFocused();
    await manager.keyboard.press("Escape");
    await pane(manager).focus();

    await manager.keyboard.press("ControlOrMeta+a");
    await manager.keyboard.press("v");
    await expect(selectionBar(manager)).toHaveCount(0);
    await expect(pane(manager).getByLabel("Title")).toHaveValue("Project plan");
    await expect(manager.getByRole("grid", { name: "Bookmarks", includeHidden: true })).not.toHaveClass(/cards/);

    await manager.keyboard.press("r");
    await expect(manager).toHaveURL(/view=read/);
    await expect(manager.locator(".reader")).toContainText("The plan for the project");
    await manager.keyboard.press("Escape");
    await expect(manager).not.toHaveURL(/view=read/);
    await expect(pane(manager).getByLabel("Title")).toHaveValue("Project plan");
    await expect(pane(manager)).toBeFocused();

    await manager.keyboard.press("e");
    await expect.poll(async () => (await stored("Project plan"))?.archived).toBe(true);
    expect((await stored("Sourdough bread"))?.archived).toBe(false);
    await manager.keyboard.press("ControlOrMeta+z");
    await expect.poll(async () => (await stored("Project plan"))?.archived).toBe(false);

    await expect(pane(manager).getByLabel("Title")).toHaveValue("Project plan");
    await pane(manager).focus();
    await manager.keyboard.press("x");
    await expect(pane(manager)).toHaveCount(0);
    await expect(selectionBar(manager)).toContainText("1 selected");
    await expect(row(manager, "Project plan").getByRole("checkbox")).toBeChecked();
    await manager.keyboard.press("Escape");
    await expect(selectionBar(manager)).toHaveCount(0);

    await row(manager, "Project plan").click();
    await expect(pane(manager)).toBeFocused();
    await manager.keyboard.press("#");
    await expect.poll(async () => (await stored("Project plan"))?.deleted).toBe(true);
    expect((await storedBookmarks()).filter((bookmark) => bookmark.deleted).map((bookmark) => bookmark.title)).toEqual(["Project plan"]);
    await expect(pane(manager)).toHaveCount(0);
    await expect(grid(manager)).toBeFocused();
  });

  test("one bookmark's history shows in its place too, with Back and Escape to the bookmark", async ({ openManager, withStore }) => {
    const { bookmarks } = await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    const heading = manager.locator(".title-bar h2", { hasText: /^History$/ });
    const back = manager.getByRole("link", { name: "Back" });
    const history = `?view=history&id=${bookmarks[3]}`;
    for (const width of [600, 390]) {
      await manager.setViewportSize({ width, height: 800 });
      await manager.goto(manager.url().replace(/(\?.*)?$/, ""));
      await row(manager, "Lentil soup").click();
      await expect(pane(manager)).toBeFocused();
      await pane(manager).getByRole("button", { name: "More", exact: true }).click();
      await pane(manager).getByRole("menuitem", { name: "History" }).click();
      expect(new URL(manager.url()).search, `${width} px`).toBe(history);
      await expect(heading).toBeVisible();
      await expect(manager.locator(".title-bar .token")).toHaveText("Lentil soup");
      await expect(pane(manager)).toHaveCount(0);
      await expectFocusShown(manager, `in the history at ${width}`);

      await expect(back).toHaveAttribute("href", new RegExp(`[?&]id=${bookmarks[3]}`));
      await back.click();
      await expect(pane(manager).getByLabel("Title")).toHaveValue("Lentil soup");
      await expect(pane(manager)).toBeFocused();
      await expect(manager).toHaveURL(/[?&]id=/);
      await expect(manager).not.toHaveURL(/view=history/);

      await manager.goBack();
      await expect(heading).toBeVisible();
      expect(new URL(manager.url()).search).toBe(history);
      await expectFocusShown(manager, `in the history again at ${width}`);
      await manager.keyboard.press("Escape");
      await expect(pane(manager).getByLabel("Title")).toHaveValue("Lentil soup");
      await expect(pane(manager)).toBeFocused();
      await expect(manager).not.toHaveURL(/view=history/);

      await manager.goto(manager.url().replace(/(\?.*)?$/, history));
      await expect(heading).toBeVisible();
      await expect(pane(manager)).toHaveCount(0);
      await expect(back).toBeVisible();
      await manager.keyboard.press("Escape");
      await expect(pane(manager).getByLabel("Title")).toHaveValue("Lentil soup");
      await expect(pane(manager)).toBeFocused();
    }

    await manager.setViewportSize({ width: 600, height: 800 });
    await pane(manager).getByRole("button", { name: "More", exact: true }).click();
    await pane(manager).getByRole("menuitem", { name: "History" }).click();
    await expect(heading).toBeVisible();
    await manager.setViewportSize({ width: 1000, height: 800 });
    await expect(pane(manager).getByLabel("Title")).toHaveValue("Lentil soup");
    await expect(back).toHaveCount(0);
    expect(new URL(manager.url()).search).toBe(history);
    await manager.setViewportSize({ width: 600, height: 800 });
    await expect(pane(manager)).toHaveCount(0);
    await expect(back).toBeVisible();
    await expectFocusShown(manager, "narrowed onto the history");
  });

  test("the palette offers no command for the whole list while the bookmark shows", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await manager.setViewportSize({ width: 600, height: 800 });
    await row(manager, "Lentil soup").click();
    await expect(pane(manager)).toBeFocused();
    const field = manager.getByRole("combobox", { name: "Command" });
    const offered = async (query: string, name: RegExp) => {
      await field.fill(query);
      return manager.getByRole("option").filter({ hasText: name }).count();
    };
    const LIST_COMMANDS: [string, RegExp][] = [
      ["open all", /^Open all in the list/],
      ["run rule on", /^Run rule on the list/],
      ["copy list", /^Copy list/],
      ["sort", /^Sort/],
    ];
    await manager.keyboard.press("ControlOrMeta+k");
    await field.fill("archive");
    await expect(manager.getByRole("option").first()).toBeVisible();
    for (const [query, name] of LIST_COMMANDS) {
      await expect.poll(() => offered(query, name), query).toBe(0);
    }
    await manager.keyboard.press("Escape");
    await expect(pane(manager)).toBeFocused();

    await manager.keyboard.press("Escape");
    await expect(grid(manager)).toBeFocused();
    await manager.keyboard.press("ControlOrMeta+k");
    for (const [query, name] of LIST_COMMANDS) {
      await expect.poll(() => offered(query, name), query).toBe(1);
    }
  });

  test("the Copy preview over the bookmark takes no key of the bookmark's", async ({ openManager, withStore, storedBookmarks }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await manager.setViewportSize({ width: 1000, height: 800 });
    await row(manager, "Project plan").click();
    await expect(pane(manager).getByLabel("Title")).toHaveValue("Project plan");
    await toggle(manager).click();
    await manager.setViewportSize({ width: 600, height: 800 });
    await expect(grid(manager)).toBeHidden();
    await item(manager, "Work").click({ button: "right" });
    await manager.getByRole("menuitem", { name: "Copy list" }).click();
    await manager.getByRole("menu", { name: /^Markdown/ }).getByRole("menuitem", { name: "Options…", exact: true }).click();
    const preview = manager.getByRole("region", { name: "Markdown" });
    await expect(preview).toBeVisible();
    await expect(pane(manager)).toHaveCount(0);
    await expect(preview).not.toHaveAttribute("data-keys");
    await expect(sidebar(manager)).toBeInViewport();
    await manager.keyboard.press("Escape");
    await expect(sidebar(manager)).not.toBeInViewport();
    await expect(preview).toBeVisible();
    await expectFocusShown(manager, "in the preview");
    for (const key of ["s", "e", "#"]) await manager.keyboard.press(key);

    await manager.keyboard.press("Escape");
    await expect(preview).toHaveCount(0);
    await expect(pane(manager).getByLabel("Title")).toHaveValue("Project plan");
    await expectFocusShown(manager, "after the preview");
    await pane(manager).focus();
    await manager.keyboard.press("s");
    const plan = async () => (await storedBookmarks()).find((bookmark) => bookmark.title === "Project plan");
    await expect.poll(async () => (await plan())?.starred).toBe(true);
    expect(await plan()).toMatchObject({ archived: false, deleted: false });
  });

  test("long titles, tags, and collection paths truncate in the pane, the list, and the drawer", async ({ openManager, withStore }) => {
    const long = "A title long enough to run past the width of any pane on any window ".repeat(3).trim();
    const tag = "a-tag-name-long-enough-to-run-past-the-width-of-the-pane";
    await seedLibrary(withStore, {
      collections: [{ name: "A collection with a name far too long for the drawer's width" }, { name: "Inside it, another collection with a long name", parent: "A collection with a name far too long for the drawer's width" }],
      bookmarks: [{ address: `https://a-very-long-subdomain-name.example.com/${"path/".repeat(20)}`, title: long, tags: [tag, "short"], collections: ["Inside it, another collection with a long name"], age: 1 }],
    });
    const manager = await openManager();
    for (const width of [800, 600, 390]) {
      await manager.setViewportSize({ width, height: 800 });
      await expect(manager.getByRole("row")).toHaveCount(1);
      await manager.getByRole("row").click();
      await expect(pane(manager).getByLabel("Title")).toHaveValue(long);
      const overflow = await manager.evaluate(() => {
        const sideways = (element: Element | null) => (element === null ? -1 : element.scrollWidth - element.clientWidth);
        const shown = document.querySelector('section[aria-label="Bookmark"]');
        const edge = shown?.getBoundingClientRect().right ?? 0;
        const past = [...(shown?.querySelectorAll("*") ?? [])]
          .filter((element) => element.getBoundingClientRect().right > edge + 0.5)
          .map((element) => `${element.tagName.toLowerCase()}.${String(element.getAttribute("class"))}`)
          .join(" | ");
        return { page: sideways(document.documentElement), pane: sideways(shown), past };
      });
      expect(overflow, `${width} px`).toEqual({ page: 0, pane: 0, past: "" });
      await manager.keyboard.press("Escape");
      await expect(pane(manager)).toHaveCount(0);
      await toggle(manager).click();
      await expect(sidebar(manager)).toBeInViewport();
      expect(await sidebar(manager).evaluate((nav) => nav.scrollWidth - nav.clientWidth), `${width} px: the drawer`).toBe(0);
      await manager.keyboard.press("Escape");
    }
  });
});

test("a list row cuts its site down to the first label before it cuts the title, and never cuts a short site", async ({ openManager, withStore }) => {
  const long = "A title long enough to run past the width of any list on any window ".repeat(3).trim();
  const host = `notes.${"a-very-long-subdomain-name-".repeat(3)}site.example`;
  await seedLibrary(withStore, {
    bookmarks: [
      { address: "https://shop.example/knife", title: `${long} one`, age: 1 },
      { address: `https://${host}/page`, title: `${long} two`, age: 2 },
      { address: `https://${host}/short`, title: "Measured input latency", age: 3 },
      { address: "https://notes.a-long-subdomain-name.example/page", title: "Measured input latency", age: 4 },
    ],
  });
  const manager = await openManager();
  for (const [width, opened] of [
    [1280, false],
    [1280, true],
    [1099, false],
    [1000, false],
    [800, false],
  ] as const) {
    await manager.setViewportSize({ width, height: 800 });
    if (opened) await manager.getByRole("row").first().click();
    else if ((await pane(manager).count()) > 0) await manager.keyboard.press("Escape");
    await expect(pane(manager)).toHaveCount(opened ? 1 : 0);
    await expect(manager.getByRole("row")).toHaveCount(4);
    const rows = await manager.getByRole("row").evaluateAll((elements) =>
      elements.map((element) => {
        const part = (selector: string) => element.querySelector(selector) as HTMLElement | null;
        const [title, site, lead, rest] = [part(".title"), part(".site"), part(".site-lead"), part(".site-rest")] as [HTMLElement, HTMLElement, HTMLElement, HTMLElement | null];
        const textWidth = (node: Node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return range.getBoundingClientRect().width;
        };
        const shown = site.getBoundingClientRect().width + 0.5;
        return {
          titleCut: title.scrollWidth > title.clientWidth,
          site: site.checkVisibility(),
          leadWhole: shown >= textWidth(lead),
          whole: shown >= textWidth(site),
          restSpent: rest === null || rest.getBoundingClientRect().width <= parseFloat(getComputedStyle(rest).fontSize) + 0.5,
        };
      }),
    );
    const at = `${width} px${opened ? " with the bookmark open" : ""}`;
    expect(rows.map((shown) => shown.site), at).toEqual([true, true, true, true]);
    for (const [index, shown] of rows.entries()) {
      expect(shown.leadWhole, `${at}, row ${index + 1}: the site keeps its first label`).toBe(true);
      if (shown.titleCut) expect(shown.restSpent, `${at}, row ${index + 1}: the title is cut only once the site is down to its first label`).toBe(true);
    }
    expect(rows[0], `${at}: a short site shows whole beside a cut title`).toMatchObject({ titleCut: true, whole: true });
    expect(rows[1], `${at}: a long site gives way to a long title`).toMatchObject({ titleCut: true, restSpent: true });
    expect(rows[2], `${at}: a long site gives way to a short title`).toMatchObject({ titleCut: false, whole: false, leadWhole: true });
    if (width === 1280 && !opened) expect(rows[3], `${at}: with room for both, both show whole`).toMatchObject({ titleCut: false, whole: true });
  }
});

test.describe("resizing across a breakpoint loses nothing and leaves focus where it shows", () => {
  const WIDTHS = [1280, 1000, 600, 390, 1280];

  test("with the drawer open", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await manager.setViewportSize({ width: 1000, height: 800 });
    await toggle(manager).click();
    await item(manager, "Recipes").focus();
    for (const width of [600, 390]) {
      await manager.setViewportSize({ width, height: 800 });
      await expect(toggle(manager)).toHaveAttribute("aria-expanded", "true");
      await expect(item(manager, "Recipes")).toBeFocused();
      await expectFocusShown(manager, `at ${width}`);
    }
    await manager.setViewportSize({ width: 1280, height: 800 });
    await expect(item(manager, "Recipes")).toBeFocused();
    await expectFocusShown(manager, "at 1280");
    await manager.setViewportSize({ width: 1000, height: 800 });
    await expect(toggle(manager)).toBeFocused();
    await expect(toggle(manager)).toHaveAttribute("aria-expanded", "false");
  });

  test("with the bookmark in the list's place", async ({ openManager, withStore, storedBookmarks }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    const starred = async () => (await storedBookmarks()).find((bookmark) => bookmark.title === "Lentil soup")?.starred ?? false;
    let expected = false;
    for (const width of [900, 1000, 1280]) {
      await manager.setViewportSize({ width: 600, height: 800 });
      await manager.goto(manager.url().replace(/(\?.*)?$/, ""));
      await row(manager, "Lentil soup").click();
      await expect(pane(manager)).toBeFocused();
      await manager.setViewportSize({ width, height: 800 });
      await expect(pane(manager).getByLabel("Title")).toHaveValue("Lentil soup");
      await expect(grid(manager)).toBeVisible();
      await expectFocusShown(manager, `widened to ${width}`);
      expect(await manager.evaluate(() => document.activeElement?.closest('[role="grid"], section[aria-label="Bookmark"]') !== null), `${width} px`).toBe(true);
      await manager.keyboard.press("s");
      expected = !expected;
      await expect.poll(starred, `${width} px`).toBe(expected);
    }
  });

  test("with a dialog", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await manager.setViewportSize({ width: 1280, height: 800 });
    await manager.getByRole("button", { name: "New collection" }).click();
    const dialog = manager.getByRole("dialog", { name: "New collection" });
    await dialog.getByLabel("Name").fill("Trips");
    for (const width of WIDTHS.slice(1, -1)) {
      await manager.setViewportSize({ width, height: 800 });
      await expect(dialog.getByLabel("Name")).toHaveValue("Trips");
      await expect(dialog.getByLabel("Name")).toBeFocused();
    }
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await expectFocusShown(manager, "after Cancel at 390");
  });

  test("with the palette", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await manager.setViewportSize({ width: 1280, height: 800 });
    await expect(row(manager, "Project plan")).toBeVisible();
    await grid(manager).focus();
    await manager.keyboard.press("ControlOrMeta+k");
    const field = manager.getByRole("combobox", { name: "Command" });
    await field.pressSequentially("arch");
    for (const width of WIDTHS.slice(1)) {
      await manager.setViewportSize({ width, height: 800 });
      await expect(field).toHaveValue("arch");
      await expect(field).toBeFocused();
    }
    await manager.setViewportSize({ width: 390, height: 800 });
    await manager.keyboard.press("Escape");
    await expect(field).toHaveCount(0);
    await expectFocusShown(manager, "after the palette closes at 390");
  });

  test("with an import held in Settings", async ({ openManager }) => {
    const manager = await openManager();
    await manager.setViewportSize({ width: 1280, height: 800 });
    await manager.goto(manager.url().replace(/(\?.*)?$/, "?view=settings&section=import-export"));
    const file = JSON.stringify({
      format: "bkmrk",
      version: 2,
      exportedAt: "2026-11-27T00:00:00.000Z",
      pageText: false,
      collections: [],
      bookmarks: [1, 2, 3].map((n) => ({ address: `https://held.example.com/${n}`, title: `Held ${n}`, notes: "", tags: [], collections: [], archived: false, starred: false, savedAt: "2026-11-01T00:00:00.000Z" })),
      rules: [],
      searches: [],
    });
    const chooser = manager.waitForEvent("filechooser");
    await manager.getByRole("button", { name: "Choose a file" }).click();
    await (await chooser).setFiles({ name: "held.json", mimeType: "application/json", buffer: Buffer.from(file) });
    const importButton = manager.getByRole("button", { name: "Import 3 bookmarks" });
    await expect(importButton).toBeEnabled({ timeout: 30_000 });
    await importButton.focus();
    for (const width of WIDTHS.slice(1)) {
      await manager.setViewportSize({ width, height: 800 });
      await expect(importButton).toBeEnabled();
      await expect(importButton).toBeFocused();
      await expectFocusShown(manager, `at ${width}`);
      await expect(manager).toHaveURL(/\?view=settings&section=import-export$/);
    }
    await manager.setViewportSize({ width: 390, height: 800 });
    const tabs = manager.getByRole("navigation", { name: "Settings sections" });
    const across = await tabs.locator("ul").evaluate((list) => getComputedStyle(list).flexDirection);
    expect(across).toBe("row");
    await expect(tabs.getByRole("link", { name: "Import and export" })).toBeInViewport();
    await importButton.click();
    await expect(manager.getByText("Imported 3 new bookmarks")).toBeVisible();
  });

  test("with unsaved rule code", async ({ openManager, extensionPage }) => {
    const reply = (await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "ruleCreate", name: "Tag pages", code: "export default () => {};\n", permissions: [] }))) as { ok: boolean; result: { id: string } };
    const manager = await openManager();
    await manager.setViewportSize({ width: 1280, height: 800 });
    await manager.goto(manager.url().replace(/(\?.*)?$/, `?view=rules&rule=${reply.result.id}`));
    const code = manager.locator(".cm-content");
    await expect(code).toContainText("export default");
    await code.click();
    await manager.keyboard.press("ControlOrMeta+End");
    await manager.keyboard.insertText("// typed, not saved");
    const save = manager.getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeEnabled();
    for (const width of WIDTHS.slice(1)) {
      await manager.setViewportSize({ width, height: 800 });
      await expect(code).toContainText("// typed, not saved");
      await expect(save).toBeEnabled();
      await expect(code).toBeFocused();
      await expectFocusShown(manager, `at ${width}`);
    }
  });

  test("with an unsaved note in the bookmark and in the selection", async ({ openManager, withStore, storedBookmarks }) => {
    await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
    const manager = await openManager();
    await manager.setViewportSize({ width: 1280, height: 800 });
    await row(manager, "Lentil soup").click();
    const note = pane(manager).getByRole("textbox", { name: "Note" });
    await note.click();
    await manager.keyboard.insertText("Draft words");
    for (const width of WIDTHS.slice(1)) {
      await manager.setViewportSize({ width, height: 800 });
      await expect(note).toHaveValue("Draft words");
      await expect(note).toBeFocused();
      await expectFocusShown(manager, `at ${width}`);
    }
    await grid(manager).focus();
    await expect.poll(async () => (await storedBookmarks()).find((bookmark) => bookmark.title === "Lentil soup")?.notes).toBe("Draft words");

    await manager.keyboard.press("Escape");
    for (const title of ["Loose page", "Sourdough bread"]) await row(manager, title).getByRole("checkbox", { name: "Select" }).check();
    const selectionNote = manager.getByRole("region", { name: "Selection" }).getByRole("textbox", { name: "Note" });
    await selectionNote.click();
    await manager.keyboard.insertText("For the weekend");
    await manager.setViewportSize({ width: 1000, height: 800 });
    await expect(selectionNote).toHaveCount(0);
    await expectFocusShown(manager, "with the summary hidden");
    await manager.setViewportSize({ width: 1280, height: 800 });
    await expect(selectionNote).toHaveValue("For the weekend");
  });
});

test("the search field's placeholder drops whole hints, then its words, and never shows one cut", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
  const manager = await openManager();
  const placeholder = () =>
    manager.locator(".placeholder").evaluate((element) => ({
      text: [...element.children].filter((part) => part.checkVisibility()).map((part) => part.textContent.replaceAll(" ", " ")),
      cut: element.scrollWidth > element.clientWidth,
    }));
  const shown: Record<string, string[]> = {};
  for (const [width, open] of [
    [1280, false],
    [1280, true],
    [1000, false],
    [800, true],
    [600, false],
    [390, false],
  ] as const) {
    await manager.setViewportSize({ width, height: 800 });
    await manager.goto(manager.url().replace(/(\?.*)?$/, ""));
    await expect(row(manager, "Lentil soup")).toBeVisible();
    if (open) await row(manager, "Project plan").click();
    else await grid(manager).focus();
    await manager.evaluate(() => document.fonts.ready);
    const { text, cut } = await placeholder();
    const at = `${width}${open ? " beside the bookmark" : ""}`;
    expect(cut, at).toBe(false);
    expect(text[0], at).toMatch(/^Search( titles, notes, and page text)?$/);
    expect(["tag:  in:  is:starred", "tag:  in:", "tag:", undefined], at).toContain(text[1]);
    shown[at] = text;
  }
  expect(shown["1280"]).toEqual(["Search titles, notes, and page text", "tag:  in:  is:starred"]);
});

test("the address names the view at every width, and a copied address opens the same view at any width", async ({ context, openManager, withStore }) => {
  const { bookmarks, collections } = await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: BOOKMARKS });
  const manager = await openManager();
  const views: { name: string; open(page: Page): Promise<void>; shows(page: Page): Promise<void> }[] = [
    {
      name: "a bookmark",
      open: async (page) => {
        await row(page, "Reading papers").click();
      },
      shows: async (page) => {
        await expect(pane(page).getByLabel("Title")).toHaveValue("Reading papers");
      },
    },
    {
      name: "a collection",
      open: async (page) => {
        if (await toggle(page).isVisible()) await toggle(page).click();
        await item(page, "Work").click();
      },
      shows: async (page) => {
        await expect(page.getByRole("row")).toHaveCount(1);
        await expect(row(page, "Project plan")).toBeVisible();
      },
    },
    {
      name: "a Settings section",
      open: async (page) => {
        if (await toggle(page).isVisible()) await toggle(page).click();
        await item(page, "Settings").click();
        await page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Backups" }).click();
      },
      shows: async (page) => {
        await expect(page.getByRole("heading", { name: "Backups", level: 3 })).toBeVisible();
      },
    },
    {
      name: "the reader",
      open: async (page) => {
        await row(page, "Project plan").click();
        await pane(page).getByRole("link", { name: /^Read/ }).click();
      },
      shows: async (page) => {
        await expect(page.locator(".reader")).toContainText("The plan for the project");
      },
    },
  ];
  expect(bookmarks).toHaveLength(BOOKMARKS.length);
  expect(collections["Work"]).toBeDefined();
  for (const [from, to] of [
    [390, 1280],
    [1280, 390],
    [600, 1000],
  ] as const) {
    for (const view of views) {
      await manager.setViewportSize({ width: from, height: 800 });
      await manager.goto(manager.url().replace(/(\?.*)?$/, ""));
      await expect(row(manager, "Project plan")).toBeVisible();
      await view.open(manager);
      await view.shows(manager);
      const address = manager.url();
      expect(address, `${view.name} at ${from}`).toMatch(/\?./);
      const other = await context.newPage();
      await other.setViewportSize({ width: to, height: 800 });
      await other.goto(address);
      await view.shows(other);
      expect(other.url(), `${view.name} from ${from} at ${to}`).toBe(address);
      await other.close();
    }
  }
});

test("a bookmark's buttons fit its pane at every window width, starred and archived", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/plan", title: "Project plan", age: 1, starred: true, archived: true }] });
  const manager = await openManager();
  await manager.getByRole("treeitem", { name: /^Archive/ }).click();
  await grid(manager).getByText("Project plan").click();
  const more = pane(manager).getByRole("button", { name: "More", exact: true });
  for (const width of [1100, 1280, 1366, 1440, 1600, 1920]) {
    await manager.setViewportSize({ width, height: 800 });
    await expect(more).toBeVisible();
    await expect(pane(manager).getByRole("button", { name: "Starred" })).toBeVisible();
    await expect.poll(() => more.evaluate((button) => button.getBoundingClientRect().right - ((button.closest(".room") as HTMLElement).getBoundingClientRect().right)), { message: `${width} px` }).toBeLessThanOrEqual(1);
  }
});
