import type { BrowserContext, Page } from "@playwright/test";
import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { RuleOutcome } from "../lib/protocol.ts";
import { Cdp, databaseRows, expect, expectSaved, test } from "./fixtures.ts";
import type { WithStore } from "./library.ts";

export interface DetailsRow {
  id: string;
  details: Record<string, unknown>;
}

declare const chrome: { runtime: { sendMessage(message: unknown): Promise<unknown> } };

export async function storedDetails(extensionPage: Page): Promise<DetailsRow[]> {
  return ((await databaseRows(extensionPage))["details"] ?? []) as DetailsRow[];
}

export function storedText(withStore: WithStore, address: string): Promise<string | undefined> {
  return withStore(async (store, address) => {
    const [bookmark] = (await store.bookmarksAt(address)).filter((bookmark) => !bookmark.deleted);
    return bookmark === undefined ? undefined : store.text(bookmark.id);
  }, address);
}

export async function save(context: BrowserContext, openPopup: (page: Page) => Promise<Page>, address: string, line: string | RegExp): Promise<Page> {
  const page = await context.newPage();
  await page.goto(address);
  const popup = await openPopup(page);
  await expectSaved(popup);
  if (typeof line === "string") await expect(popup.getByText(line, { exact: true }), address).toBeVisible();
  else await expect(popup.getByText(line), address).toHaveCount(0);
  await popup.close();
  return page;
}

export async function dryRun(extensionPage: Page, rule: string, id: string): Promise<RuleOutcome | undefined> {
  const reply = (await extensionPage.evaluate((message) => chrome.runtime.sendMessage(message), { type: "ruleDryRun", source: rule, permissions: [], ids: [id] })) as { ok: boolean; result?: { results: RuleOutcome[] }; error?: string };
  if (!reply.ok) throw new Error(`ruleDryRun failed: ${reply.error}`);
  return reply.result?.results[0];
}

export async function clipboardReader(context: BrowserContext, url: string): Promise<() => Promise<string>> {
  const web = await context.newPage();
  await web.goto(url);
  await context.grantPermissions(["clipboard-read"], { origin: new URL(web.url()).origin });
  return async () => {
    await web.bringToFront();
    return web.evaluate(() => navigator.clipboard.readText());
  };
}

export async function exportAndImport(manager: Page, extensionPage: Page, userDataDir: string, withStore: WithStore): Promise<string> {
  await manager.bringToFront();
  await manager.getByRole("treeitem", { name: "Settings" }).click();
  await manager.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Import and export" }).click();
  // Once a popup's connection has taken the browser's downloads, Playwright gets none; the export goes to the test's own folder through a connection of its own.
  const folder = test.info().outputPath("downloads");
  await mkdir(folder, { recursive: true });
  const cdp = await Cdp.connect(userDataDir);
  let exported = "";
  try {
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: folder, eventsEnabled: true });
    await manager.getByRole("button", { name: "JSON", exact: true }).click();
    await expect(manager.getByRole("status").filter({ hasText: /^Saved bkmrk-/ })).toBeVisible();
    await expect
      .poll(async () => {
        const file = (await readdir(folder)).find((name) => !name.endsWith(".crdownload"));
        exported = file === undefined ? "" : await readFile(path.join(folder, file), "utf8");
        return exported.trimEnd().endsWith("}");
      })
      .toBe(true);
  } finally {
    cdp.close();
  }
  const before = await storedDetails(extensionPage);
  const liveCount = () => withStore(async (store) => (await store.db.bookmarks.toArray()).filter((record) => !record.deleted).length, null);
  const count = await liveCount();
  await withStore(async (store) => {
    const live = (await store.db.bookmarks.toArray()).filter((record) => !record.deleted);
    await store.apply(
      live.map((record) => ({ kind: "bookmark" as const, type: "delete" as const, id: record.id })),
      { actor: { type: "user" } },
    );
  }, null);
  await expect.poll(liveCount).toBe(0);
  const chooser = manager.waitForEvent("filechooser");
  await manager.getByRole("button", { name: "Choose a file" }).click();
  await (await chooser).setFiles({ name: "bkmrk.json", mimeType: "application/json", buffer: Buffer.from(exported) });
  await manager.getByRole("button", { name: /^Import/ }).last().click();
  await expect.poll(liveCount).toBe(count);
  const order = (a: Record<string, unknown>, b: Record<string, unknown>) => JSON.stringify(a).localeCompare(JSON.stringify(b));
  await expect
    .poll(async () =>
      (await storedDetails(extensionPage))
        .filter((stored) => !before.some((earlier) => earlier.id === stored.id))
        .map((stored) => stored.details)
        .sort(order),
    )
    .toEqual(before.map((stored) => stored.details).sort(order));
  return exported;
}
