import type { Page } from "@playwright/test";
import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { RuleOutcome } from "../lib/protocol.ts";
import { Cdp, databaseRows, expect, expectSaved, test } from "./fixtures.ts";

const WATCH = "https://www.youtube.com/watch?v=Xb7Rk2Lm9Qp";
const TITLE = "Envenom - Blackwater (Live at the Annex) - YouTube";
const CUT = "Blackwater, recorded live at the Annex in Durham on October 30. Mixed by Ana Ruiz. Shot on three cameras by the Annex crew. Thanks to everyone who came out and sang along with...";

interface DetailsRow {
  id: string;
  details: Record<string, unknown>;
}

async function storedDetails(extensionPage: Page): Promise<DetailsRow[]> {
  return ((await databaseRows(extensionPage))["details"] ?? []) as DetailsRow[];
}

async function send<T>(page: Page, message: unknown): Promise<T> {
  const reply = (await page.evaluate((message) => chrome.runtime.sendMessage(message), message)) as { ok: boolean; result?: T; error?: string };
  if (!reply.ok) throw new Error(`${(message as { type: string }).type} failed: ${reply.error}`);
  return reply.result as T;
}

declare const chrome: { runtime: { sendMessage(message: unknown): Promise<unknown> } };

test("a saved watch page is a video in the popup, the list, search, the card, the pane, Copy, a rule, and an export that imports back", async ({
  context,
  extensionPage,
  openManager,
  openPopup,
  pageServer,
  postServer,
  userDataDir,
  withStore,
}) => {
  const address = postServer.serve(WATCH, "details/video-youtube.html");
  const page = await context.newPage();
  await page.goto(address);
  const popup = await openPopup(page);
  await expectSaved(popup);
  await expect(popup.getByText("Video · Envenom · 3:57", { exact: true })).toBeVisible();
  await popup.close();

  await expect.poll(async () => (await storedDetails(extensionPage)).length).toBe(1);
  const [row] = await storedDetails(extensionPage);
  const details = row?.details;
  expect(details).toEqual({ type: "video", channel: "Envenom", duration: 237, published: Date.UTC(2026, 10, 4, 17, 30), description: CUT, views: 48210, viewsReadAt: expect.any(Number) });
  const storedText = () =>
    withStore(async (store, address) => {
      const [bookmark] = (await store.bookmarksAt(address)).filter((bookmark) => !bookmark.deleted);
      return bookmark === undefined ? undefined : store.text(bookmark.id);
    }, address);
  await expect.poll(storedText).toBe(CUT);

  const manager = await openManager();
  const listed = manager.getByRole("row", { name: /Blackwater/ });
  await expect(listed.locator(".detail")).toHaveText("Envenom · 3:57");
  await expect(listed.locator(".detail")).toHaveAttribute("title", "Video · Envenom · 3:57");
  const search = manager.getByRole("combobox", { name: "Search bookmarks" });
  const titles = manager.getByRole("row").locator(".title");
  await search.fill("type:video");
  await expect(titles).toHaveText([TITLE]);
  await search.fill("-type:video");
  await expect(titles).toHaveCount(0);
  await search.fill("envenom");
  await expect(titles).toHaveText([TITLE]);
  await search.press("Escape");

  await listed.click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const video = pane.getByRole("region", { name: "Video" });
  await expect(video.locator(".byline")).toHaveText("Envenom · 3:57 · Nov 4, 2026");
  await expect(video.locator(".muted")).toHaveText(/^48\.2K views · read \w+/);
  await expect(pane.getByRole("region", { name: "Page text" }).getByRole("heading", { name: /^Page text · 33 words$/ })).toBeVisible();
  await pane.getByRole("link", { name: "Read" }).click();
  await expect(manager.locator(".reader header .meta")).toHaveText("Video · Envenom · 3:57 · Nov 4, 2026 · 48.2K views");
  await expect(manager.locator(".reader .text > p")).toHaveText([CUT]);
  await manager.goBack();

  await manager.getByRole("button", { name: "Cards" }).click();
  const card = manager.locator(".viewport.cards [role=row]").filter({ hasText: "Blackwater" });
  await expect(card.locator(".facts")).toHaveText(/^Envenom · 3:57 · \w+/);
  await expect(card.locator(".blurb")).toHaveText(CUT);
  await manager.getByRole("button", { name: "List" }).click();

  const web = await context.newPage();
  await web.goto(pageServer.url("article.html"));
  await context.grantPermissions(["clipboard-read"], { origin: new URL(web.url()).origin });
  const clipboard = async () => {
    await web.bringToFront();
    return web.evaluate(() => navigator.clipboard.readText());
  };
  await manager.bringToFront();
  await manager.getByRole("row", { name: /Blackwater/ }).click();
  const copy = pane.getByRole("button", { name: "Copy", exact: true });
  await copy.click();
  await expect(manager.locator(".toast-text")).toHaveText(/^Copied “Envenom/);
  const markdown = await clipboard();
  expect(markdown).toContain(`\nyoutube.com\n\nBy Envenom · 3:57 · published 2026-11-04\n\n\`\`\`text\n${CUT}\n\`\`\`\n`);
  expect(markdown).not.toContain("views");
  expect(markdown).not.toContain("Page text:");
  await manager.bringToFront();
  await copy.click({ modifiers: ["Shift"] });
  const preview = manager.getByRole("region", { name: "Markdown" });
  await preview.getByRole("checkbox", { name: "Counts" }).check();
  await preview.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(preview).toHaveCount(0);
  expect(await clipboard()).toMatch(/\nBy Envenom · 3:57 · published 2026-11-04\n\n48,210 views · counted \d{4}-\d{2}-\d{2}\n\n```text\n/);

  const id = row?.id as string;
  const rule = `export default function (bookmark) {
    if (bookmark.type === "video" && bookmark.details.duration === 237 && bookmark.details.views === 48210) return { addTags: [bookmark.details.channel] };
  }`;
  const [outcome] = await send<{ results: RuleOutcome[] }>(extensionPage, { type: "ruleDryRun", source: rule, permissions: [], ids: [id] }).then(({ results }) => results);
  expect(outcome).toMatchObject({ status: "ran", result: { ok: true, changes: { addTags: ["envenom"] } } });

  await manager.bringToFront();
  await manager.getByRole("treeitem", { name: "Settings" }).click();
  await manager.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Import and export" }).click();
  // Once a popup's connection has taken over the browser's downloads, Playwright gets none and Chrome writes them to the
  // home's Downloads folder. This sets the folder through a connection that stays open until the file is written.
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
        const [file] = await readdir(folder);
        exported = file === undefined ? "" : await readFile(path.join(folder, file), "utf8");
        return exported.trimEnd().endsWith("}");
      })
      .toBe(true);
  } finally {
    cdp.close();
  }
  expect(exported).toContain('"channel":"Envenom"');
  await withStore(async (store) => {
    const live = (await store.db.bookmarks.toArray()).filter((record) => !record.deleted);
    await store.apply(
      live.map((record) => ({ kind: "bookmark" as const, type: "delete" as const, id: record.id })),
      { actor: { type: "user" } },
    );
  }, null);
  const liveIds = () => withStore(async (store, address) => (await store.bookmarksAt(address)).filter((bookmark) => !bookmark.deleted).map((bookmark) => bookmark.id as string), address);
  await expect.poll(liveIds).toEqual([]);
  const chooser = manager.waitForEvent("filechooser");
  await manager.getByRole("button", { name: "Choose a file" }).click();
  await (await chooser).setFiles({ name: "bkmrk.json", mimeType: "application/json", buffer: Buffer.from(exported) });
  await manager.getByRole("button", { name: /^Import/ }).last().click();
  await expect.poll(async () => (await liveIds()).length).toBe(1);
  const [imported] = await liveIds();
  expect(imported).not.toBe(id);
  await expect.poll(async () => (await storedDetails(extensionPage)).find((stored) => stored.id === imported)?.details).toEqual(details);
});

test("a video page keeps its own text over the description when the text runs longer, and a video without a description keeps the page's text", async ({ context, openPopup, pageServer, withStore }) => {
  const storedText = (address: string) =>
    withStore(async (store, address) => {
      const [bookmark] = (await store.bookmarksAt(address)).filter((bookmark) => !bookmark.deleted);
      return bookmark === undefined ? undefined : store.text(bookmark.id);
    }, address);
  const save = async (file: string) => {
    const page = await context.newPage();
    await page.goto(pageServer.url(file));
    const popup = await openPopup(page);
    await expectSaved(popup);
    await expect(popup.getByText(/^Video · Annex Sessions · /)).toBeVisible();
    await popup.close();
    return page.url();
  };
  const transcript = await save("details/video-transcript.html");
  await expect.poll(() => storedText(transcript)).toMatch(/moved the stage back from the bank/);
  const text = (await storedText(transcript)) ?? "";
  expect(text.split(/\s+/).length).toBeGreaterThan(150);
  expect(text).not.toContain("filmed from the bank");
  expect(text).not.toContain("About");
  const undescribed = await save("details/video-undescribed.html");
  await expect.poll(() => storedText(undescribed)).toBe("Soundcheck\nTwo minutes of the soundcheck before the river set, with the drums still out of tune.");
});
