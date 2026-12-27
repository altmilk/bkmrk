import type { Page } from "@playwright/test";
import { type ChromeApi, databaseRows, expect, test } from "./fixtures.ts";
import { seedLibrary } from "./library.ts";

declare const chrome: ChromeApi;

// The build writes colors in their shortest form.
const LIGHT_BG = expect.stringMatching(/^#fff(fff)?$/);
const DARK_BG = "#17191d";

function recordFirstFrame(): void {
  requestAnimationFrame(() => {
    const root = document.documentElement;
    (globalThis as unknown as { firstFrame: unknown }).firstFrame = { theme: root.dataset.theme, bg: getComputedStyle(root).getPropertyValue("--bg").trim(), body: document.body !== null };
  });
}

const firstFrame = (page: Page) => page.evaluate(() => (globalThis as unknown as { firstFrame?: { theme?: string; bg: string } }).firstFrame);
const shown = (page: Page) => page.evaluate(() => ({ theme: document.documentElement.dataset.theme, bg: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim() }));

async function openSettings(manager: Page): Promise<void> {
  await manager.getByRole("treeitem", { name: "Settings" }).click();
  await expect(manager).toHaveURL(/\?view=settings$/);
  await expect(manager.getByRole("heading", { name: "Settings", level: 2 })).toBeVisible();
}

test("the theme setting applies to the manager and the popup from their first frame, and System follows the system's theme", async ({ context, openManager, openPopup, pageServer, extensionId, extensionPage }) => {
  const manager = await openManager();
  await openSettings(manager);
  const theme = manager.getByRole("group", { name: "Theme" });
  await expect(theme.getByRole("button", { name: "System" })).toHaveAttribute("aria-pressed", "true");
  expect(await shown(manager)).toEqual({ theme: "light", bg: LIGHT_BG });

  await theme.getByRole("button", { name: "Dark" }).click();
  await expect(theme.getByRole("button", { name: "Dark" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => shown(manager)).toEqual({ theme: "dark", bg: DARK_BG });
  await expect.poll(async () => (await databaseRows(extensionPage)).meta).toContainEqual({ key: "settings", value: expect.objectContaining({ theme: "dark" }) });

  await context.addInitScript(recordFirstFrame);
  const next = await openManager();
  await expect.poll(() => firstFrame(next)).toEqual(expect.objectContaining({ theme: "dark", bg: DARK_BG }));
  const popupPage = await context.newPage();
  await popupPage.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect.poll(() => firstFrame(popupPage)).toEqual(expect.objectContaining({ theme: "dark", bg: DARK_BG }));
  await popupPage.close();

  const site = await context.newPage();
  await site.goto(pageServer.url("article.html"));
  const popup = await openPopup(site);
  expect(await shown(popup)).toEqual({ theme: "dark", bg: DARK_BG });

  await theme.getByRole("button", { name: "Light" }).click();
  await expect.poll(() => shown(next)).toEqual({ theme: "light", bg: LIGHT_BG });
  await next.emulateMedia({ colorScheme: "dark" });
  expect(await shown(next)).toEqual({ theme: "light", bg: LIGHT_BG });

  await theme.getByRole("button", { name: "System" }).click();
  await expect.poll(() => shown(next)).toEqual({ theme: "dark", bg: DARK_BG });
  await next.emulateMedia({ colorScheme: "light" });
  await expect.poll(() => shown(next)).toEqual({ theme: "light", bg: LIGHT_BG });

  await next.reload();
  await expect(next.getByRole("treeitem", { name: /^All( [\d,]+)?$/ })).toBeVisible();
  await expect.poll(() => firstFrame(next)).toEqual(expect.objectContaining({ theme: "light" }));
});

test("Settings and Removed have their own addresses, which Back, Forward, and a reload follow", async ({ openManager }) => {
  const manager = await openManager();
  await expect(manager.locator("#manager .status")).toHaveText("0 bookmarks");
  await openSettings(manager);
  await expect(manager).toHaveTitle("Settings – bkmrk");
  await expect(manager.getByRole("treeitem", { name: "Settings" })).toHaveAttribute("aria-selected", "true");

  await manager.getByRole("treeitem", { name: "Removed" }).click();
  await expect(manager).toHaveURL(/\?view=removed$/);
  await expect(manager).toHaveTitle("Removed – bkmrk");
  await expect(manager.getByRole("heading", { name: "Nothing removed" })).toBeVisible();

  await manager.goBack();
  await expect(manager).toHaveURL(/\?view=settings$/);
  await expect(manager.getByRole("heading", { name: "Settings", level: 2 })).toBeVisible();
  await manager.goBack();
  await expect(manager).toHaveURL(/manager\.html$/);
  await expect(manager.getByRole("heading", { name: "All", level: 2 })).toBeVisible();
  await manager.goForward();
  await expect(manager).toHaveURL(/\?view=settings$/);

  await manager.getByRole("treeitem", { name: /^Archive( [\d,]+)?$/ }).click();
  await expect(manager).toHaveURL(/\?view=archived$/);
  await manager.getByRole("treeitem", { name: "Removed" }).click();
  await manager.getByRole("combobox", { name: "Search removed bookmarks" }).fill("news");
  await expect(manager).toHaveURL(/\?view=removed&q=news$/);
  await manager.goBack();
  await expect(manager).toHaveURL(/\?view=removed$/);

  await manager.reload();
  await expect(manager.getByRole("heading", { name: "Nothing removed" })).toBeVisible();
  await expect(manager.getByRole("treeitem", { name: "Removed" })).toHaveAttribute("aria-selected", "true");
  await manager.goto(manager.url().replace("view=removed", "view=settings"));
  await expect(manager.getByRole("heading", { name: "Settings", level: 2 })).toBeVisible();
});

test("each Settings section has its own address, which a reload, a new tab, Back, and Forward follow", async ({ context, openManager }) => {
  const manager = await openManager();
  await openSettings(manager);
  const sections = manager.getByRole("navigation", { name: "Settings sections" });
  await expect(sections.getByRole("link", { name: "General" })).toHaveAttribute("aria-current", "page");
  await expect(manager.getByRole("region", { name: "General" }).getByRole("group", { name: "Theme" })).toBeVisible();

  await sections.getByRole("link", { name: "Backups" }).click();
  await expect(manager).toHaveURL(/\?view=settings&section=backups$/);
  await expect(sections.getByRole("link", { name: "Backups" })).toHaveAttribute("aria-current", "page");
  await expect(manager.getByRole("region", { name: "Backups" }).getByRole("group", { name: "Automatic backups" })).toBeVisible();
  await expect(manager).toHaveTitle("Settings – bkmrk");

  await sections.getByRole("link", { name: "Backups" }).focus();
  await manager.keyboard.press("ArrowDown");
  await expect(sections.getByRole("link", { name: "Link health" })).toBeFocused();
  await manager.keyboard.press("End");
  await expect(sections.getByRole("link", { name: "About" })).toBeFocused();
  await manager.keyboard.press("ArrowDown");
  await expect(sections.getByRole("link", { name: "General" })).toBeFocused();
  await manager.keyboard.press("ArrowUp");
  await expect(sections.getByRole("link", { name: "About" })).toBeFocused();
  await manager.keyboard.press("Home");
  await expect(sections.getByRole("link", { name: "General" })).toBeFocused();
  await manager.keyboard.press("End");
  await manager.keyboard.press("Enter");
  await expect(manager).toHaveURL(/\?view=settings&section=about$/);
  await expect(manager.getByRole("region", { name: "About" }).getByText("Keeps 90 days")).toBeVisible();
  await expect(sections.getByRole("link", { name: "About" })).toBeFocused();

  await manager.goBack();
  await expect(manager).toHaveURL(/\?view=settings&section=backups$/);
  await expect(manager.getByRole("region", { name: "Backups" })).toBeVisible();
  await manager.goBack();
  await expect(manager).toHaveURL(/\?view=settings$/);
  await expect(manager.getByRole("region", { name: "General" })).toBeVisible();
  await manager.goForward();
  await expect(manager).toHaveURL(/\?view=settings&section=backups$/);
  await expect(sections.getByRole("link", { name: "Backups" })).toHaveAttribute("aria-current", "page");

  await manager.reload();
  await expect(manager.getByRole("region", { name: "Backups" }).getByRole("group", { name: "Automatic backups" })).toBeVisible();
  const copied = await context.newPage();
  await copied.goto(manager.url().replace("section=backups", "section=taught-sites"));
  await expect(copied.getByRole("region", { name: "Taught sites" }).getByText(/^None yet\./)).toBeVisible();
  await expect(copied.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Taught sites" })).toHaveAttribute("aria-current", "page");

  for (const section of ["nowhere", "general", ""]) {
    await copied.goto(manager.url().replace("section=backups", `section=${section}`));
    await expect(copied.getByRole("region", { name: "General" })).toBeVisible();
    await expect(copied).toHaveURL(/\?view=settings$/);
  }
  await copied.goBack();
  await expect(copied).toHaveURL(/\?view=settings$/);
  await copied.goBack();
  await expect(copied).toHaveURL(/\?view=settings$/);
  await copied.goBack();
  await expect(copied).toHaveURL(/section=taught-sites$/);
});

test("the old Import and export address opens its Settings section in place of its own history entry", async ({ openManager }) => {
  const manager = await openManager();
  const base = manager.url().replace(/\?.*$/, "");
  await manager.goto(`${base}?view=removed`);
  await expect(manager.getByRole("heading", { name: "Nothing removed" })).toBeVisible();
  await manager.goto(`${base}?view=transfer`);
  await expect(manager).toHaveURL(/\?view=settings&section=import-export$/);
  await expect(manager.getByRole("region", { name: "Import and export" }).getByRole("button", { name: "Import from this browser" })).toBeVisible();
  await manager.goBack();
  await expect(manager).toHaveURL(/\?view=removed$/);
  await manager.goForward();
  await expect(manager).toHaveURL(/\?view=settings&section=import-export$/);
  await expect(manager.getByRole("region", { name: "Import and export" })).toBeVisible();
});

test("in Settings the key footer's Tab moves through the controls and Escape goes back to the list", async ({ openManager }) => {
  const manager = await openManager();
  await openSettings(manager);
  const footer = manager.locator(".key-footer");
  await expect(footer.locator("button.pair").filter({ hasText: /Next$/ })).toBeVisible();
  await expect(footer.locator("button.pair").filter({ hasText: /Back$/ })).toBeVisible();
  await expect(footer.locator("button.pair").filter({ hasText: /Keys$/ })).toBeVisible();

  const sections = manager.getByRole("navigation", { name: "Settings sections" });
  await sections.getByRole("link", { name: "General" }).focus();
  await footer.locator("button.pair").filter({ hasText: /Next$/ }).click();
  await expect(sections.getByRole("link", { name: "Backups" })).toBeFocused();

  await manager.keyboard.press("Escape");
  await expect(manager).toHaveURL(/manager\.html$/);
  await expect(manager.getByRole("heading", { name: "All", level: 2 })).toBeVisible();
  await manager.goBack();
  await expect(manager.getByRole("region", { name: "General" })).toBeVisible();
});

test("a setting whose write fails says so and keeps the stored choice", async ({ openManager, serviceWorker, expectError }) => {
  const manager = await openManager();
  await openSettings(manager);
  const theme = manager.getByRole("group", { name: "Theme" });
  await expect(theme.getByRole("button", { name: "System" })).toHaveAttribute("aria-pressed", "true");
  await serviceWorker.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      if (this.name === "meta" && (value as { key?: unknown } | null)?.key === "settings") throw new DOMException("refused for the test", "DataError");
      return put.call(this, value, key);
    };
  });
  expectError(/setSetting failed/);
  await theme.getByRole("button", { name: "Dark" }).click();
  await expect(manager.getByRole("region", { name: "General" }).getByRole("status")).toHaveText("Couldn't save the setting.");
  await expect(theme.getByRole("button", { name: "System" })).toHaveAttribute("aria-pressed", "true");
});

test("Open source licenses opens the packaged notices in a tab", async ({ openManager, context, extensionId }) => {
  const manager = await openManager();
  await openSettings(manager);
  await manager.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "About" }).click();
  const about = manager.getByRole("region", { name: "About" });
  const [notices] = await Promise.all([context.waitForEvent("page"), about.getByRole("link", { name: "Open source licenses" }).click()]);
  await expect(notices).toHaveURL(`chrome-extension://${extensionId}/THIRD-PARTY-LICENSES.txt`);
  await notices.waitForLoadState("load");
  const text = await notices.locator("body").innerText();
  expect(text).toMatch(/^Third-party software in bkmrk/);
  for (const name of ["svelte", "dexie", "@mozilla/readability", "quickjs-emscripten-core", "tantivy"]) expect(text).toContain(`\n  ${name} `);
});

test("About shows the extension's version, the docs link, the storage the library uses, and what History keeps", async ({ openManager, serviceWorker }) => {
  const manager = await openManager();
  await openSettings(manager);
  await manager.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "About" }).click();
  const about = manager.getByRole("region", { name: "About" });
  const version = await serviceWorker.evaluate(() => chrome.runtime.getManifest().version as string);
  await expect(about.getByRole("definition").first()).toHaveText(version);
  await expect(about.getByRole("link", { name: "Documentation" })).toHaveAttribute("href", "https://bkmrk.dev");
  await expect(about.getByText(/^[\d.,]+ (bytes|KB|MB|GB) on this device$/)).toBeVisible();
  await expect(about.getByText("Keeps 90 days")).toBeVisible();
});

test("checkboxes, radios, switches, and the layout switch show each state in forced colors, in both themes", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/", title: "Example" }] });
  const manager = await openManager();
  await manager.evaluate(() => {
    const holder = document.createElement("div");
    holder.id = "controls";
    holder.style.cssText = "position: fixed; top: 0; left: 0; z-index: 99; display: flex; gap: 24px; padding: 24px; background: Canvas";
    for (const [id, type, role] of [
      ["box", "checkbox", null],
      ["mixed", "checkbox", null],
      ["dot", "radio", null],
      ["toggle", "checkbox", "switch"],
    ] as const) {
      const input = document.createElement("input");
      input.id = id;
      input.type = type;
      input.ariaLabel = id;
      if (role !== null) input.setAttribute("role", role);
      holder.append(input);
    }
    document.body.append(holder);
  });
  const picture = (id: string) => manager.locator(`#${id}`).screenshot({ animations: "disabled" });
  const layout = manager.getByRole("group", { name: "Layout" });
  for (const theme of ["light", "dark"] as const) {
    await manager.emulateMedia({ colorScheme: theme, forcedColors: "active" });
    for (const id of ["box", "dot", "toggle"]) {
      await manager.locator(`#${id}`).evaluate((input: HTMLInputElement) => (input.checked = false));
      const off = await picture(id);
      await manager.locator(`#${id}`).evaluate((input: HTMLInputElement) => (input.checked = true));
      expect((await picture(id)).equals(off), `${id} in ${theme}`).toBe(false);
    }
    const plain = await picture("mixed");
    await manager.locator("#mixed").evaluate((input: HTMLInputElement) => (input.indeterminate = true));
    expect((await picture("mixed")).equals(plain), `mixed in ${theme}`).toBe(false);
    await manager.locator("#mixed").evaluate((input: HTMLInputElement) => (input.indeterminate = false));
    for (const id of ["box", "dot", "toggle"]) {
      const blurred = await manager.locator("#controls").screenshot({ animations: "disabled" });
      await manager.locator(`#${id}`).focus();
      await manager.keyboard.press("Shift+Tab");
      await manager.keyboard.press("Tab");
      await expect(manager.locator(`#${id}`)).toBeFocused();
      expect((await manager.locator("#controls").screenshot({ animations: "disabled" })).equals(blurred), `focus on ${id} in ${theme}`).toBe(false);
      await manager.locator(`#${id}`).blur();
    }
    const background = (name: string) => layout.getByRole("button", { name }).evaluate((button) => getComputedStyle(button).backgroundColor);
    expect(await background("List"), `layout in ${theme}`).not.toBe(await background("Cards"));
  }
});
