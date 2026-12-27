import type { Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, textSaved } from "../../extension/e2e/fixtures.ts";
import { seedLibrary } from "../../extension/e2e/library.ts";
import { ARTICLE, COLLECTIONS, LIBRARY } from "./library.ts";

const OUT = process.env.SHOTS_DIR ?? path.resolve(import.meta.dirname, "../src/assets/screens");
const RULE_API = path.resolve(import.meta.dirname, "../../../docs/RULE-API.md");

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function capture(page: Page, name: string, width: number, height: number, clip?: (page: Page) => Promise<Box>): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  // Action popups take no metrics override; they render at the browser's scale, and the capture scales them.
  const popup = page.url().endsWith("/popup.html");
  if (!popup) await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const box = clip === undefined ? { x: 0, y: 0, width, height } : await clip(page);
    // A popup taller than its window paints below the window only with captureBeyondViewport.
    const { data } = (await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: popup, clip: { ...box, scale: popup ? 2 : 1 } })) as { data: string };
    await writeFile(path.join(OUT, `${name}-${scheme}.png`), Buffer.from(data, "base64"));
  }
  await cdp.detach();
}

async function firstRule(): Promise<string> {
  const doc = await readFile(RULE_API, "utf8");
  const code = /```js\n([\s\S]*?)```/.exec(doc)?.[1];
  if (code === undefined) throw new Error(`${RULE_API} has no JavaScript block`);
  return code.trimEnd();
}

const item = (page: Page, label: string) => page.getByRole("treeitem").filter({ has: page.locator(".label", { hasText: new RegExp(`^${label}$`) }) });

test("screenshots", async ({ context, openManager, openPopup, withStore }) => {
  await seedLibrary(withStore, { collections: COLLECTIONS, bookmarks: LIBRARY });

  await context.route(ARTICLE.address, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: ARTICLE.html }));
  const article = await context.newPage();
  await article.goto(ARTICLE.address);
  const popup = await openPopup(article);
  await expect(popup.getByRole("status")).toHaveText("Saved");
  await expect(textSaved(popup)).toBeVisible();
  const tags = popup.getByRole("combobox", { name: "Tags" });
  for (const tag of ARTICLE.tags) {
    await tags.fill(tag);
    await tags.press("Enter");
  }
  await popup.getByRole("button", { name: "Add to a collection" }).click();
  await popup.getByRole("option").filter({ has: popup.locator(".name").getByText("Later", { exact: true }) }).click();
  await popup.getByRole("combobox", { name: "Collections" }).press("Escape");
  await expect(popup.getByRole("group", { name: "Collections" }).locator(".chip-name")).toHaveText(["Later"]);
  await popup.locator("body").click({ position: { x: 2, y: 2 } });
  // The popup's own box: headless Chromium can draw the popup's window wider than the popup.
  const popupSize = await popup.evaluate(() => {
    const box = (document.querySelector("#popup") as HTMLElement).getBoundingClientRect();
    return { width: Math.ceil(box.width), height: Math.ceil(box.height) };
  });
  await capture(popup, "popup", popupSize.width, popupSize.height);
  await popup.close();

  const manager = await openManager();
  await manager.getByRole("combobox", { name: "Search bookmarks" }).fill("server");
  const grid = manager.getByRole("grid");
  await expect(grid.getByRole("row")).toHaveCount(4);
  await grid.focus();
  await manager.keyboard.press("Enter");
  await expect(manager.getByRole("region", { name: "Bookmark" })).toBeVisible();
  await manager.mouse.move(1270, 5);
  await capture(manager, "search", 1280, 660);

  await manager.getByRole("combobox", { name: "Search bookmarks" }).fill("");
  await expect(manager.getByText(`${LIBRARY.filter((bookmark) => !bookmark.archived).length + 1} bookmarks`, { exact: true })).toBeVisible();
  await item(manager, "Rules").click();
  await manager.getByRole("button", { name: /^New( N)?$/ }).click();
  await manager.getByRole("dialog", { name: "New rule" }).getByRole("button", { name: /^Blank rule/ }).click();
  const name = manager.getByRole("textbox", { name: "Rule name" });
  await expect(name).toBeFocused();
  await name.fill("Code and long reads");
  await name.press("Enter");
  const code = manager.getByRole("textbox", { name: "Rule code" });
  await code.click();
  await manager.keyboard.press("ControlOrMeta+a");
  await manager.keyboard.insertText(await firstRule());
  await manager.keyboard.press("ControlOrMeta+s");
  await expect(manager.locator(".bar .status")).toHaveText("Saved · not tested");
  await manager.getByRole("button", { name: "Test", exact: true }).click();
  const apply = manager.getByRole("button", { name: /^Apply to \d+$/ });
  await expect(apply).toBeVisible();
  await code.blur();
  await expect(manager.locator(".toast.shown")).toHaveCount(0, { timeout: 15_000 });
  await capture(manager, "rule", 1000, 1200, async (page) => {
    const settings = await page.getByRole("group", { name: "Settings" }).boundingBox();
    const results = await page.getByRole("region", { name: "Test results" }).boundingBox();
    if (settings === null || results === null) throw new Error("the rule editor isn't laid out");
    const left = settings.x - 16;
    const top = Math.min(settings.y, results.y) - 16;
    return { x: left, y: top, width: results.x + results.width + 16 - left, height: results.y + results.height + 16 - top };
  });

  await apply.click();
  await expect(manager.locator(".toast-text")).toContainText("Code and long reads changed");
  await item(manager, "History").click();
  const history = manager.getByRole("main");
  await expect(history).toContainText("Code and long reads");
  await history.getByRole("button", { name: /Code and long reads/ }).first().click();
  await manager.mouse.move(1270, 5);
  await expect(manager.locator(".toast.shown")).toHaveCount(0, { timeout: 15_000 });
  await capture(manager, "history", 1280, 720);
});
