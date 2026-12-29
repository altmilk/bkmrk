import path from "node:path";
import { type ChromeApi, expect, expectSaved, holdWrites, listMenu, listMore, releaseWrites, test } from "./fixtures.ts";
import { seedLibrary } from "./library.ts";
import type { Page } from "@playwright/test";

declare const chrome: ChromeApi & { permissions: { contains(permissions: { permissions: string[] }): Promise<boolean> } };

const importFiles = path.resolve(import.meta.dirname, "../../../packages/core/fixtures/import");

const importButton = (manager: Page) => manager.getByRole("button", { name: "Import from this browser" });
const sidebarItem = (manager: Page, label: string) => manager.getByRole("treeitem").filter({ has: manager.locator(".label", { hasText: new RegExp(`^${label}$`) }) });
const emptyLine = (manager: Page) => manager.locator(".list .empty");
const noMatch = (manager: Page) => manager.locator(".list .empty-search");

async function holdAll(page: Page): Promise<void> {
  const stores = await page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const request = indexedDB.open("bkmrk");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const names = [...request.result.objectStoreNames];
          request.result.close();
          resolve(names);
        };
      }),
  );
  await holdWrites(page, stores);
}

function contrasts(page: Page, selector: string): Promise<{ text: string; ratio: number }[]> {
  return page.evaluate((selector) => {
    const channels = (color: string) => (color.match(/[\d.]+/g) ?? []).map(Number);
    const luminance = (color: string) => {
      const [r = 0, g = 0, b = 0] = channels(color).map((value) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const background = (element: Element | null): string => {
      for (let at = element; at !== null; at = at.parentElement) {
        const color = getComputedStyle(at).backgroundColor;
        if ((channels(color)[3] ?? 1) > 0) return color;
      }
      return "rgb(255, 255, 255)";
    };
    return [...document.querySelectorAll(selector)].map((element) => {
      const [light, dark] = [luminance(getComputedStyle(element).color), luminance(background(element))].sort((a, b) => b - a) as [number, number];
      return { text: element.textContent?.trim() ?? "", ratio: Math.round(((light + 0.05) / (dark + 0.05)) * 100) / 100 };
    });
  }, selector);
}

test.describe("the first-run screen", () => {
  test("the empty library offers import, saving with the shortcut the browser reports, and rules, shows how to pin the button, says where the data stays, and focuses the import action", async ({ openManager, serviceWorker }) => {
    const manager = await openManager();
    await expect(importButton(manager)).toBeFocused();
    await expect(manager).toHaveURL(/manager\.html$/);
    await expect(manager.getByRole("heading", { level: 1 })).toHaveText("bkmrk");
    await expect(manager.locator(".content").getByRole("heading")).toHaveText(["All", "Your library is empty", "Import your bookmarks", "Save a page", "Organize with rules"]);
    await expect(manager.locator(".content .view-heading")).toHaveClass(/visually-hidden/);
    await expect(manager.locator(".first-run h3")).toHaveText(["Import your bookmarks", "Save a page", "Organize with rules"]);

    const commands = await serviceWorker.evaluate(() => chrome.commands.getAll());
    const shortcut = commands.find((command) => command.name === "_execute_action")?.shortcut;
    expect(shortcut).toBeTruthy();
    await expect(manager.locator(".first-run .step kbd")).toHaveText((shortcut as string).replaceAll("+", " "));
    await expect(manager.locator(".first-run :is(h2, .lead, .step h3, .step p, .step button, .step a, .local)")).toHaveText([
      "Your library is empty",
      "Here are three ways to get started.",
      "Import your bookmarks",
      "Bring them in from this browser, or from a file you exported somewhere else.",
      "Import from this browser",
      "Choose a file instead",
      "Save a page",
      "Click the bkmrk button in the toolbar on any page. bkmrk saves its text too, so you can search for it later.",
      `Or press ${(shortcut as string).replaceAll("+", " ")}`,
      "Organize with rules",
      "Rules are small scripts that tag and organize bookmarks as you save them. Start from a recipe, or write your own.",
      "Browse rules",
      "Everything stays on this device.",
    ]);
    const pin = manager.getByRole("complementary", { name: "Keep bkmrk in the toolbar" });
    await expect(pin.getByRole("listitem")).toHaveText(["Extensions", "Pin bkmrk"]);
    await expect(manager.locator(".indexing")).toHaveCount(0);
    await expect(listMore(manager)).toHaveCount(0);
    await expect(manager.getByRole("button", { name: "Close Summary" })).toHaveCount(0);

    await manager.keyboard.press("Tab");
    await expect(manager.getByRole("button", { name: "Choose a file instead" })).toBeFocused();
    await manager.keyboard.press("Tab");
    await expect(manager.getByRole("link", { name: "Browse rules" })).toBeFocused();

    for (const scheme of ["light", "dark"] as const) {
      await manager.emulateMedia({ colorScheme: scheme });
      await expect(manager.locator("html")).toHaveAttribute("data-theme", scheme);
      // The theme's colors change over a transition; a frame read during it holds colors of both schemes.
      await manager.evaluate(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
      });
      const low = (await contrasts(manager, ".first-run h2, .first-run h3, .first-run p, .first-run li, .first-run button, .first-run a, .first-run kbd")).filter(({ ratio }) => ratio < 4.5);
      expect(low, `text under 4.5:1 in the ${scheme} scheme`).toEqual([]);
    }
    await manager.emulateMedia({ colorScheme: null });

    await pin.getByRole("button", { name: "Dismiss" }).click();
    await expect(pin).toHaveCount(0);

    await expect(manager.getByRole("link", { name: "Browse rules" })).toHaveAttribute("href", "/manager.html?view=rules");
    await manager.getByRole("link", { name: "Browse rules" }).click();
    await expect(manager).toHaveURL(/\?view=rules$/);
    await expect(manager.getByText("Rules are small scripts that tag and organize your bookmarks. They can run when you save, on a schedule, or when you run them yourself.")).toBeVisible();
    await manager.goBack();
    await expect(manager).toHaveURL(/manager\.html$/);
    await expect(importButton(manager)).toBeVisible();
  });

  test("Import from this browser asks during the click and shows the read in Import and export", async ({ openManager, extensionPage }) => {
    const manager = await openManager();
    await importButton(manager).click();
    await expect(manager).toHaveURL(/\?view=settings&section=import-export$/);
    await expect(manager.getByRole("heading", { name: "Import and export" })).toBeVisible();
    // Chromium has no switch that answers the permission prompt, so the read waits at it; a request outside the click fails at once.
    await manager.waitForTimeout(1000);
    await expect(manager.getByRole("region", { name: "Import", exact: true }).getByRole("status")).toHaveText("Reading this browser's bookmarks…");
    expect(await extensionPage.evaluate(() => chrome.permissions.contains({ permissions: ["bookmarks"] }))).toBe(false);
    await manager.goBack();
    await expect(manager).toHaveURL(/manager\.html$/);
    await expect(importButton(manager)).toBeVisible();
    await expect(manager.getByRole("group", { name: "Last change" }).locator(".toast-text")).toHaveText("Import canceled. Nothing was imported");
  });

  test("Choose a file instead opens the file chooser and previews the chosen file in Import and export", async ({ openManager }) => {
    const manager = await openManager();
    const [chooser] = await Promise.all([manager.waitForEvent("filechooser"), manager.getByRole("button", { name: "Choose a file instead" }).click()]);
    await chooser.setFiles(path.join(importFiles, "chrome.html"));
    await expect(manager).toHaveURL(/\?view=settings&section=import-export$/);
    await expect(manager.getByRole("region", { name: "Import", exact: true }).getByText("chrome.html", { exact: true })).toBeVisible();
    await expect(manager.getByLabel("What the import does").getByRole("definition").first()).toHaveText("5");
    await expect(manager.getByRole("button", { name: /^Import \d+ bookmarks$/ })).toBeEnabled();
    await manager.goBack();
    await expect(importButton(manager)).toBeVisible();
    await expect(manager.getByRole("group", { name: "Last change" }).locator(".toast-text")).toHaveText("Import canceled. Nothing was imported");
    await manager.goForward();
    await expect(manager.getByRole("button", { name: "Choose a file" })).toBeVisible();
    await expect(manager.locator(".preview")).toHaveCount(0);
  });
});

test.describe("empty states", () => {
  test("each view of an empty library says so in one line; the sidebar's lists too", async ({ openManager }) => {
    const manager = await openManager();
    await expect(importButton(manager)).toBeVisible();
    const sidebar = manager.locator("#sidebar");
    await expect(sidebar.locator(".none")).toHaveText(["None yet", "None yet", "None yet"]);
    for (const [label, address, text] of [
      ["Unfiled", "?view=unfiled", "No unfiled bookmarks."],
      ["Archive", "?view=archived", "No archived bookmarks."],
    ] as const) {
      await sidebarItem(manager, label).click();
      await expect(manager).toHaveURL(new RegExp(`\\${address}$`));
      await expect(emptyLine(manager)).toHaveText(text);
    }
    await sidebarItem(manager, "History").click();
    await expect(manager.locator(".history").getByRole("heading")).toHaveText("No changes yet");
    await sidebarItem(manager, "All").click();
    await expect(importButton(manager)).toBeVisible();
    await manager.getByRole("combobox", { name: "Search bookmarks" }).fill("anything");
    await expect(noMatch(manager).getByRole("heading")).toHaveText("No matches");
    await expect(noMatch(manager).locator("p")).toHaveText("Nothing has anything.");
    await expect(noMatch(manager).getByRole("link")).toHaveCount(0);
    await expect(noMatch(manager).getByRole("button")).toHaveText(["Clear"]);
  });

  test("each view of a library says what it lacks, and its one action goes where it says", async ({ openManager, withStore, extensionPage }) => {
    const { collections, bookmarks } = await seedLibrary(withStore, {
      collections: [{ name: "Filed" }, { name: "Empty" }],
      bookmarks: [{ address: "https://example.com/kept", title: "Kept away", tags: ["old"], collections: ["Filed"], archived: true }],
    });
    const saved = (await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "saveSearch", name: "Nothing", query: "zeppelin", view: { type: "all" } }))) as {
      result: { id: string };
    };
    const manager = await openManager();

    await expect(emptyLine(manager)).toHaveText("Every bookmark is archived. Show archived");
    const archived = emptyLine(manager).getByRole("link", { name: "Show archived" });
    await expect(archived).toHaveAttribute("href", "/manager.html?view=archived");
    await archived.click();
    await expect(manager).toHaveURL(/\?view=archived$/);
    await expect(manager.getByRole("row")).toHaveCount(1);

    await sidebarItem(manager, "Unfiled").click();
    await expect(emptyLine(manager)).toHaveText("No unfiled bookmarks.");
    await sidebarItem(manager, "Empty").click();
    await expect(manager).toHaveURL(new RegExp(`\\?c=${collections.Empty}$`));
    await expect(emptyLine(manager)).toHaveText("No bookmarks in this collection.");
    await manager.goto(manager.url().replace(/\?.*$/, "?tag=old"));
    await expect(emptyLine(manager)).toHaveText("Only archived bookmarks have the tag “old”.");
    await manager.goto(manager.url().replace(/\?.*$/, "?tag=nowhere"));
    await expect(emptyLine(manager)).toHaveText("No bookmarks have the tag “nowhere”.");
    await sidebarItem(manager, "Nothing").click();
    await expect(manager).toHaveURL(new RegExp(`\\?view=saved&f=${saved.result.id}$`));
    await expect(noMatch(manager).getByRole("heading")).toHaveText("No matches");
    await expect(noMatch(manager).locator("p")).toHaveText("Nothing matches this saved search.");
    await expect(noMatch(manager).getByRole("button")).toHaveCount(0);

    const kept = bookmarks[0];
    await manager.goto(manager.url().replace(/\?.*$/, `?id=${kept}`));
    await expect(manager.getByRole("region", { name: "Bookmark" })).toBeVisible();
    await expect(emptyLine(manager)).toHaveText("Every bookmark is archived. Show archived");
    await expect(archived).toHaveAttribute("href", `/manager.html?view=archived&id=${kept}`);
    await archived.click();
    await expect(manager).toHaveURL(new RegExp(`\\?view=archived&id=${kept}$`));

    await manager.goto(manager.url().replace(/\?.*$/, `?c=${collections.Filed}&q=zeppelin&id=${kept}`));
    await expect(noMatch(manager).getByRole("heading")).toHaveText("No matches in Filed");
    await expect(noMatch(manager).locator("p")).toHaveText("Nothing here has zeppelin.");
    const everywhere = noMatch(manager).getByRole("link", { name: "Search all" });
    await expect(everywhere).toHaveAttribute("href", `/manager.html?q=zeppelin&id=${kept}`);
    await everywhere.click();
    await expect(manager).toHaveURL(new RegExp(`\\?q=zeppelin&id=${kept}$`));
    await expect(manager.locator(".view-heading h2")).toHaveText("All");
    await expect(noMatch(manager).getByRole("heading")).toHaveText("No matches");
    await expect(noMatch(manager).locator("p")).toHaveText("Nothing has zeppelin.");
    await manager.goBack();
    await expect(manager).toHaveURL(new RegExp(`\\?c=${collections.Filed}&q=zeppelin&id=${kept}$`));
    await noMatch(manager).getByRole("button", { name: "Clear" }).click();
    await expect(manager).toHaveURL(new RegExp(`\\?c=${collections.Filed}&id=${kept}$`));
    await expect(manager.getByRole("combobox", { name: "Search bookmarks" })).toBeFocused();
  });

  test("the Run rule… menu closes when another page removes the last bookmark and the first-run screen shows", async ({ openManager, withStore, extensionPage }) => {
    const { bookmarks } = await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/last", title: "Last one" }] });
    const manager = await openManager();
    await expect(manager.getByRole("row")).toHaveCount(1);
    await listMenu(manager, "Run rule…");
    const menu = manager.getByRole("menu", { name: "Run rule · 1 in All" });
    await expect(menu).toBeVisible();

    await extensionPage.evaluate((id) => chrome.runtime.sendMessage({ type: "bulk", ids: [id], action: { type: "remove" } }), bookmarks[0]);
    await expect(manager.locator(".first-run")).toBeVisible();
    await expect(menu).toHaveCount(0);
    await manager.keyboard.press("Escape");
    await manager.keyboard.press("Tab");
  });

  test("no view shows an empty state before its reply arrives", async ({ context, extensionId, extensionPage }) => {
    const base = `chrome-extension://${extensionId}/manager.html`;
    const manager = await context.newPage();
    for (const view of ["", "?view=unfiled", "?view=archived", "?view=history", "?view=rules"]) {
      await holdAll(extensionPage);
      await manager.goto(base + view);
      await expect(manager.locator("#manager")).toBeVisible();
      const counted = !view.includes("history") && !view.includes("rules");
      if (counted) await expect(manager.locator(".status")).toHaveText("Loading…");
      else await expect(manager.locator(".title-bar h2")).toBeVisible();
      await expect(manager.locator(".first-run, .empty, .empty-search, .state-block, .note:not(:text('Loading…')), .lead, #sidebar .none")).toHaveCount(0);
      await releaseWrites(extensionPage);
      await expect(manager.locator(".first-run, .list .empty, .history .state-block, .lead").first()).toBeVisible();
      if (counted) await expect(manager.locator(".status")).toHaveText("0 bookmarks");
      else await expect(manager.locator(".status")).toHaveCount(0);
      await expect(manager.locator("#sidebar .none")).toHaveCount(3);
    }

    await manager.goto(`${base}?view=archived`);
    await expect(emptyLine(manager)).toHaveText("No archived bookmarks.");
    await holdAll(extensionPage);
    await sidebarItem(manager, "Unfiled").click();
    await expect(manager.locator(".view-heading h2")).toHaveText("Unfiled");
    await expect(emptyLine(manager)).toHaveCount(0);
    await releaseWrites(extensionPage);
    await expect(emptyLine(manager)).toHaveText("No unfiled bookmarks.");
  });
});

test.describe("the popup on an empty library", () => {
  test("the first save shows the bookmark with no tags and no collections", async ({ context, openPopup, pageServer }) => {
    const page = await context.newPage();
    await page.goto(pageServer.url("article.html"));
    const popup = await openPopup(page);
    await expect(popup.getByRole("status")).toHaveText("Saved");
    await expect(popup.getByRole("group", { name: "Collections" }).getByRole("button")).toHaveCount(1);
    await expect(popup.getByRole("group", { name: "Collections" }).getByRole("button")).toHaveAccessibleName("Add to a collection");
    await expect(popup.getByPlaceholder("Add a tag")).toBeVisible();
    await expect(popup.getByRole("list", { name: "Rules that ran" })).toHaveCount(0);
    await expectSaved(popup);
  });
});
