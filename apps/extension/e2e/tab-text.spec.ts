import type { Locator, Page, Worker } from "@playwright/test";
import { expect, holdWrites, releaseWrites, test } from "./fixtures.ts";

interface ExtensionApi {
  runtime: { sendMessage(message: unknown): Promise<unknown> };
  permissions: {
    contains(permissions: { permissions?: string[]; origins?: string[] }): Promise<boolean>;
    request(permissions: { permissions?: string[]; origins?: string[] }): Promise<boolean>;
  };
  alarms: {
    create(name: string, info: { when: number }): Promise<void>;
    get(name: string): Promise<{ scheduledTime: number } | undefined>;
  };
  tabs: {
    query(info: Record<string, unknown>): Promise<{ id: number; index: number; windowId: number; url?: string; discarded: boolean; status?: string }[]>;
    discard(id: number): Promise<{ id: number } | undefined>;
    move(ids: number[], properties: { index: number }): Promise<unknown>;
    remove(id: number): Promise<void>;
    update(id: number, properties: { url: string }): Promise<unknown>;
  };
}

const SITE_ACCESS = { origins: ["http://*/*", "https://*/*"] };

/** How long a test waits for a tab save's read of its pages: each of the first four tabs never finishes loading, so the read gives each the per-tab deadline (10 s) first. */
const READ_WAIT_MS = 40_000;

async function send<T>(page: Page, message: unknown): Promise<T> {
  const reply = (await page.evaluate((message) => (globalThis as unknown as { chrome: ExtensionApi }).chrome.runtime.sendMessage(message), message)) as { ok: boolean; result?: T; error?: string };
  if (!reply.ok) throw new Error(`${(message as { type: string }).type} failed: ${reply.error}`);
  return reply.result as T;
}

function siteAccessHeld(page: Page): Promise<boolean> {
  return page.evaluate((access) => (globalThis as unknown as { chrome: ExtensionApi }).chrome.permissions.contains(access), SITE_ACCESS);
}

function tabAccessHeld(page: Page): Promise<boolean> {
  return page.evaluate(() => (globalThis as unknown as { chrome: ExtensionApi }).chrome.permissions.contains({ permissions: ["tabs"] }));
}

function row(page: Page, table: string, key: string): Promise<unknown> {
  return page.evaluate(
    ({ table, key }) =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open("bkmrk");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const read = request.result.transaction(table).objectStore(table).get(key);
          read.onsuccess = () => {
            request.result.close();
            resolve(read.result);
          };
          read.onerror = () => reject(read.error);
        };
      }),
    { table, key },
  );
}

async function tabSaveRow(page: Page): Promise<Record<string, unknown> | undefined> {
  return ((await row(page, "meta", "tabSave")) as { value?: Record<string, unknown> } | undefined)?.value;
}

async function storedImages(page: Page, id: string): Promise<{ icon: boolean; thumbnail: boolean }> {
  const found = (await row(page, "images", id)) as { icon?: unknown; thumbnail?: unknown } | undefined;
  return { icon: found?.icon !== undefined, thumbnail: found?.thumbnail !== undefined };
}

async function words(page: Page, id: string): Promise<number> {
  return (await send<{ words: number }>(page, { type: "textWords", id })).words;
}

async function textGroups(page: Page): Promise<{ action: { type: string; count: number } }[]> {
  const groups = (await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open("bkmrk");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const read = request.result.transaction("groups").objectStore("groups").getAll();
          read.onsuccess = () => {
            request.result.close();
            resolve(read.result);
          };
          read.onerror = () => reject(read.error);
        };
      }),
  )) as { action: { type: string; count: number } }[];
  return groups.filter((group) => group.action.type === "captureText");
}

async function windowOf(page: Page): Promise<number> {
  const [tab] = await page.evaluate(() => (globalThis as unknown as { chrome: ExtensionApi }).chrome.tabs.query({ lastFocusedWindow: true }));
  if (tab === undefined) throw new Error("the window has no tab");
  return tab.windowId;
}

async function recordRequests(page: Page): Promise<() => Promise<unknown[]>> {
  await page.evaluate(() => {
    const chrome = (globalThis as unknown as { chrome: ExtensionApi }).chrome;
    const request = chrome.permissions.request.bind(chrome.permissions);
    const asked: unknown[] = [];
    Object.assign(window, { asked });
    chrome.permissions.request = (permissions) => {
      asked.push(permissions);
      return request(permissions);
    };
  });
  return () => page.evaluate(() => (window as unknown as { asked: unknown[] }).asked);
}

async function openPages(context: import("@playwright/test").BrowserContext, serviceWorker: Worker, url: (file: string) => string) {
  const pages = {
    article: url("tab-article.html"),
    over: url("capture-over.html"),
    moving: url("article.html"),
    discarded: url("second.html"),
    stalled: [1, 2, 3, 4].map((n) => url(`stall/capture-article.html?n=${n}`)),
  };
  for (const address of [pages.article, pages.over, pages.moving, pages.discarded]) await (await context.newPage()).goto(address);
  for (const address of pages.stalled) await (await context.newPage()).goto(address, { waitUntil: "commit" });
  const discardedTab = await serviceWorker.evaluate(
    async ({ stalled, discarded }) => {
      const chrome = (globalThis as unknown as { chrome: ExtensionApi }).chrome;
      const tabs = await chrome.tabs.query({ lastFocusedWindow: true });
      const ids = (addresses: string[]) => addresses.map((address) => tabs.find((tab) => tab.url === address)?.id as number);
      await chrome.tabs.move(ids(stalled), { index: 0 });
      // Discarding can give the tab a new id.
      const tab = await chrome.tabs.discard(ids([discarded])[0] as number);
      return tab?.id as number;
    },
    { stalled: pages.stalled, discarded: pages.discarded },
  );
  return { ...pages, discardedTab };
}

/** A discarded tab never answers the error watcher, which sees it go some time after it closes, so close it well before a test ends. */
async function closeTab(page: Page, id: number): Promise<void> {
  await page.evaluate((id) => (globalThis as unknown as { chrome: ExtensionApi }).chrome.tabs.remove(id), id);
}

function tabAlarm(page: Page): Promise<number | undefined> {
  return page.evaluate(async () => (await (globalThis as unknown as { chrome: ExtensionApi }).chrome.alarms.get("tab-access"))?.scheduledTime);
}

async function openTwice(context: import("@playwright/test").BrowserContext, serviceWorker: Worker, address: string): Promise<number> {
  for (let n = 0; n < 2; n++) await (await context.newPage()).goto(address);
  return serviceWorker.evaluate(async (address) => {
    const chrome = (globalThis as unknown as { chrome: ExtensionApi }).chrome;
    const [first] = (await chrome.tabs.query({ lastFocusedWindow: true })).filter((tab) => tab.url === address).sort((a, b) => a.index - b.index);
    return (await chrome.tabs.discard(first?.id as number))?.id as number;
  }, address);
}

function textSwitch(scope: Page | Locator): Locator {
  return scope.getByRole("switch", { name: "With page text" });
}

test.describe("save all tabs with page text", () => {
  test.describe("with tab access a waiting save holds", () => {
    test.use({ tabsGranted: "held" });

    test("with page text off, the save asks only for the tabs, reads no page, and leaves access to all sites alone", async ({ context, extensionPage, openManager, pageServer, storedBookmarks }) => {
      await (await context.newPage()).goto(pageServer.url("tab-article.html"));
      const manager = await openManager();
      const asked = await recordRequests(manager);
      await manager.getByRole("button", { name: "Save tabs" }).click();
      const dialog = manager.getByRole("dialog", { name: "Save all tabs" });
      await expect(textSwitch(dialog)).not.toBeChecked();
      await expect(dialog.getByText("Saves the text of each tab, including pages you're signed in to. Your browser will ask to give bkmrk access to all sites for this save.")).toBeVisible();
      await dialog.getByRole("button", { name: "Save" }).click();
      await expect(manager.locator(".toast .toast-text")).toHaveText(/^Saved 1 tab(\. \d+ can't be saved)?$/);
      expect(await asked()).toEqual([{ permissions: ["tabs"] }]);
      const [saved] = await storedBookmarks();
      expect(await words(extensionPage, saved?.id as string)).toBe(0);
      expect(await tabSaveRow(extensionPage)).toMatchObject({ state: "done", result: { status: "saved", saved: 1 } });
      expect(await tabSaveRow(extensionPage)).not.toHaveProperty("read");
      expect(await storedImages(extensionPage, saved?.id as string)).toEqual({ icon: false, thumbnail: false });
      expect(await siteAccessHeld(extensionPage)).toBe(false);
    });
  });

  test.describe("with tab access and access to all sites a waiting save holds", () => {
    test.use({ tabsGranted: "held", siteAccess: {} });

    test("reads the text, details, and images of loaded tabs after the bookmarks are written, skips the rest and counts them, gives the access up, and undoes the save", async ({
      context,
      extensionPage,
      openManager,
      pageServer,
      serviceWorker,
      storedBookmarks,
    }) => {
      test.slow();
      expect(await siteAccessHeld(extensionPage)).toBe(true);
      const pages = await openPages(context, serviceWorker, pageServer.url);
      const loads = pageServer.requests("second.html");
      const manager = await openManager();
      const asked = await recordRequests(manager);
      await manager.getByRole("button", { name: "Save tabs" }).click();
      const dialog = manager.getByRole("dialog", { name: "Save all tabs" });
      await textSwitch(dialog).check();
      await expect.poll(async () => (await send<{ settings: { tabsText: string } }>(extensionPage, { type: "settings" })).settings.tabsText).toBe("on");
      await dialog.getByRole("button", { name: "Save" }).click();
      const toast = manager.locator(".toast .toast-text");
      await expect(toast).toHaveText(/^Saved 8 tabs\. (\d+ can't be saved\. )?Reading page text…$/);
      expect(await asked()).toEqual([{ permissions: ["tabs"], origins: SITE_ACCESS.origins }]);

      const rows = await storedBookmarks();
      expect(rows.map((bookmark) => bookmark.address).sort()).toEqual([pages.article, pages.over, pages.moving, pages.discarded, ...pages.stalled].sort());
      const id = (address: string) => rows.find((bookmark) => bookmark.address === address)?.id as string;
      for (const bookmark of rows) expect(await words(extensionPage, bookmark.id)).toBe(0);
      expect(await tabSaveRow(extensionPage)).toMatchObject({ state: "reading" });
      expect(await siteAccessHeld(extensionPage)).toBe(true);
      await expect.poll(() => tabAccessHeld(extensionPage)).toBe(false);
      await serviceWorker.evaluate((address) => {
        const chrome = (globalThis as unknown as { chrome: ExtensionApi }).chrome;
        return chrome.tabs.query({}).then((tabs) => chrome.tabs.update(tabs.find((tab) => tab.url === address)?.id as number, { url: `${address}?moved` }));
      }, pages.moving);

      await expect(toast).toHaveText(/^Saved 8 tabs\. (\d+ can't be saved\. )?Text from 1 · 7 not read$/, { timeout: READ_WAIT_MS });
      expect(await words(extensionPage, id(pages.article))).toBeGreaterThan(0);
      for (const address of [pages.over, pages.moving, pages.discarded, ...pages.stalled]) expect(await words(extensionPage, id(address)), address).toBe(0);
      const [article] = (await send<{ bookmarks: { details?: { type: string } }[] }>(extensionPage, { type: "bookmarks", ids: [id(pages.article)] })).bookmarks;
      expect(article?.details?.type).toBe("article");
      await expect.poll(() => storedImages(extensionPage, id(pages.article))).toEqual({ icon: true, thumbnail: true });
      expect(await storedImages(extensionPage, id(pages.moving))).toEqual({ icon: false, thumbnail: false });
      expect(await tabSaveRow(extensionPage)).toMatchObject({ state: "done", read: { read: 1, unread: 7 } });
      expect(await textGroups(extensionPage)).toEqual([expect.objectContaining({ action: expect.objectContaining({ type: "captureText", count: 1 }) })]);
      await expect.poll(() => siteAccessHeld(extensionPage)).toBe(false);
      const discarded = await serviceWorker.evaluate((id) => (globalThis as unknown as { chrome: ExtensionApi }).chrome.tabs.query({}).then((tabs) => tabs.find((tab) => tab.id === id)?.discarded), pages.discardedTab);
      const reloads = pageServer.requests("second.html") - loads;
      await closeTab(extensionPage, pages.discardedTab);
      expect(discarded).toBe(true);
      expect(reloads).toBe(0);

      await manager.locator(".toast").getByRole("button", { name: "Undo" }).click();
      await expect(toast).toHaveText(/^Undid: Saved 8 bookmarks$/);
      expect((await storedBookmarks()).filter((bookmark) => !bookmark.deleted)).toEqual([]);
    });

    test("a background stop during the read ends it with what it stored, leaves no access to all sites, and the counts add up", async ({
      context,
      extensionPage,
      pageServer,
      serviceWorker,
      stopServiceWorker,
      storedBookmarks,
    }) => {
      const pages = await openPages(context, serviceWorker, pageServer.url);
      const window = await windowOf(extensionPage);
      const saved = await send<{ status: string; saved: number; reading?: boolean }>(extensionPage, { type: "saveTabs", window, job: "stopped", text: true });
      expect(saved).toMatchObject({ status: "saved", saved: 8, reading: true });
      expect(await tabSaveRow(extensionPage)).toMatchObject({ job: "stopped", state: "reading" });
      await closeTab(extensionPage, pages.discardedTab);
      await stopServiceWorker();

      const read = await send<{ status: string; read: number; unread: number }>(extensionPage, { type: "tabsRead", job: "stopped" });
      expect(read).toEqual({ status: "read", read: 0, unread: 8 });
      expect(await tabSaveRow(extensionPage)).toMatchObject({ job: "stopped", state: "done", result: { status: "saved", saved: 8 }, read: { read: 0, unread: 8 } });
      await expect.poll(() => siteAccessHeld(extensionPage)).toBe(false);
      await expect.poll(() => tabAccessHeld(extensionPage)).toBe(false);
      const rows = (await storedBookmarks()).filter((bookmark) => !bookmark.deleted);
      expect(rows.map((bookmark) => bookmark.address).sort()).toEqual([pages.article, pages.over, pages.moving, pages.discarded, ...pages.stalled].sort());
      for (const bookmark of rows) expect(await words(extensionPage, bookmark.id)).toBe(0);
      expect(await textGroups(extensionPage)).toEqual([]);
      expect(await send(extensionPage, { type: "tabsRead", job: "stopped" })).toEqual(read);
    });

    test("the tab-access alarm, set for the end of the read's budget, starts a background that stopped during the read and gives up access to all sites", async ({
      context,
      extensionPage,
      pageServer,
      serviceWorker,
      stopServiceWorker,
    }) => {
      const pages = await openPages(context, serviceWorker, pageServer.url);
      const window = await windowOf(extensionPage);
      const before = Date.now();
      const saved = await send<{ status: string; saved: number; reading?: boolean }>(extensionPage, { type: "saveTabs", window, job: "alarmed", text: true });
      expect(saved).toMatchObject({ status: "saved", saved: 8, reading: true });
      // A read of 8 pages may take 68 seconds, and the alarm comes 30 seconds after that.
      expect(await tabAlarm(extensionPage)).toBeGreaterThanOrEqual(before + 98_000);
      await closeTab(extensionPage, pages.discardedTab);
      await stopServiceWorker();
      await extensionPage.waitForTimeout(1_000);
      expect(await siteAccessHeld(extensionPage)).toBe(true);
      expect(await tabSaveRow(extensionPage)).toMatchObject({ job: "alarmed", state: "reading" });

      await extensionPage.evaluate(() => (globalThis as unknown as { chrome: ExtensionApi }).chrome.alarms.create("tab-access", { when: Date.now() }));
      await expect.poll(() => siteAccessHeld(extensionPage)).toBe(false);
      expect(await tabSaveRow(extensionPage)).toMatchObject({ job: "alarmed", state: "done", read: { read: 0, unread: 8 } });
    });

    test("of two tabs at one address, the read reads the loaded one when the first is discarded, and a replaced save's counts stay", async ({ context, extensionPage, pageServer, serviceWorker, storedBookmarks }) => {
      const address = pageServer.url("tab-article.html");
      const discarded = await openTwice(context, serviceWorker, address);
      const window = await windowOf(extensionPage);
      const saved = await send<{ status: string; saved: number; repeated: number; reading?: boolean }>(extensionPage, { type: "saveTabs", window, job: "twice", text: true });
      expect(saved).toMatchObject({ status: "saved", saved: 1, repeated: 1, reading: true });
      const read = await send(extensionPage, { type: "tabsRead", job: "twice" });
      await closeTab(extensionPage, discarded);
      expect(read).toEqual({ status: "read", read: 1, unread: 0 });
      const [bookmark] = (await storedBookmarks()).filter((row) => row.address === address);
      expect(await words(extensionPage, bookmark?.id as string)).toBeGreaterThan(0);

      const newer = send<{ status: string }>(extensionPage, { type: "saveTabs", window, job: "newer" });
      await expect.poll(async () => (await tabSaveRow(extensionPage))?.["job"]).toBe("newer");
      await send(extensionPage, { type: "saveTabsRefused", job: "newer" });
      expect(await newer).toEqual({ status: "denied" });
      expect(await send(extensionPage, { type: "tabsRead", job: "twice" })).toEqual(read);
    });

    test("a save sent again after the background stopped between its write and its read answers with what the write saved", async ({
      context,
      extensionId,
      extensionPage,
      pageServer,
      stopServiceWorker,
      storedBookmarks,
    }) => {
      const address = pageServer.url("tab-article.html");
      await (await context.newPage()).goto(address);
      const window = await windowOf(extensionPage);
      const metaPage = await context.newPage();
      await metaPage.goto(`chrome-extension://${extensionId}/icon/16.png`);
      await holdWrites(extensionPage);
      const first = send(extensionPage, { type: "saveTabs", window, job: "between", text: true }).catch(() => undefined);
      await expect.poll(async () => (await tabSaveRow(extensionPage))?.["note"]).toMatchObject({ addresses: 1 });
      expect(await tabSaveRow(extensionPage)).toMatchObject({ job: "between", state: "running" });
      await holdWrites(metaPage, ["meta"]);
      await releaseWrites(extensionPage);
      await expect.poll(async () => (await storedBookmarks()).filter((row) => row.address === address).length).toBe(1);
      await stopServiceWorker();
      await releaseWrites(metaPage);
      await first;

      const again = await send(extensionPage, { type: "saveTabs", window, job: "between", text: true });
      expect(again).toMatchObject({ status: "saved", saved: 1, existing: 0, repeated: 0, reading: true, done: { group: expect.any(String) } });
      expect(await send(extensionPage, { type: "tabsRead", job: "between" })).toEqual({ status: "read", read: 0, unread: 1 });
      expect(await tabSaveRow(extensionPage)).toMatchObject({ job: "between", state: "done", read: { read: 0, unread: 1 } });
      await expect.poll(() => siteAccessHeld(extensionPage)).toBe(false);
    });
  });

  test.describe("with tab access, and access to all sites that a network rule holds", () => {
    test.use({ tabsGranted: "held", siteAccess: { rule: "export default () => ({})" } });

    test("the popup's save reads the page and keeps the rule's access to all sites", async ({ context, extensionPage, openPopup, pageServer, serviceWorker }) => {
      const page = await context.newPage();
      await page.goto(pageServer.url("article.html"));
      await (await context.newPage()).goto(pageServer.url("tab-article.html"));
      const popup = await openPopup(page);
      await popup.getByRole("button", { name: "More" }).click();
      await popup.getByRole("menuitem", { name: "Save all tabs" }).click();
      const panel = popup.getByRole("region", { name: "Save all tabs" });
      await expect(textSwitch(panel)).not.toBeChecked();
      await textSwitch(panel).check();
      await popup.getByRole("button", { name: /^Save \d+ tabs/ }).click();
      await expect(popup.getByRole("status")).toHaveText("Saved 1 tab");
      await expect(popup.getByText("Text from 1 tab")).toBeVisible({ timeout: READ_WAIT_MS });
      await expect(popup.getByText(/^1 already saved/)).toBeVisible();
      const [active] = await serviceWorker.evaluate(() => (globalThis as unknown as { chrome: ExtensionApi }).chrome.tabs.query({ active: true, lastFocusedWindow: true }));
      await expect
        .poll(() => serviceWorker.evaluate((tabId) => (globalThis as unknown as { chrome: { action: { getTitle(details: { tabId: number }): Promise<string> } } }).chrome.action.getTitle({ tabId }), active?.id as number))
        .toBe("Saved 1 tab · text from 1");
      await expect.poll(async () => (await tabSaveRow(extensionPage))?.["state"]).toBe("done");
      await expect.poll(() => tabAccessHeld(extensionPage)).toBe(false);
      expect(await siteAccessHeld(extensionPage)).toBe(true);
      expect(await row(extensionPage, "meta", "siteGrant")).toMatchObject({ value: { rules: true } });
      expect(await send<{ settings: { tabsText: string } }>(extensionPage, { type: "settings" })).toMatchObject({ settings: { tabsText: "on" } });
    });
  });

  test.describe("with the saved mark holding tab access", () => {
    test.use({ tabsGranted: "mark" });

    test("a save whose prompt for access to all sites the user refuses saves the tabs without page text and says so", async ({ context, extensionPage, openPopup, pageServer, storedBookmarks }) => {
      test.slow();
      const page = await context.newPage();
      await page.goto(pageServer.url("article.html"));
      await (await context.newPage()).goto(pageServer.url("tab-article.html"));
      await send(extensionPage, { type: "setSetting", key: "tabsText", value: "on" });
      const popup = await openPopup(page);
      await popup.getByRole("button", { name: "More" }).click();
      await popup.getByRole("menuitem", { name: "Save all tabs" }).click();
      const panel = popup.getByRole("region", { name: "Save all tabs" });
      await expect(textSwitch(panel)).toBeChecked();
      // A scripted click after the last real click's activation runs out (5 s) carries no user gesture, so Chrome refuses the request, as a No to its prompt would.
      await popup.waitForTimeout(5_500);
      const cdp = await popup.context().newCDPSession(popup);
      await cdp.send("Runtime.evaluate", { expression: `document.querySelector("footer .primary").click()`, userGesture: false });
      await cdp.detach();
      await expect(popup.getByRole("status")).toHaveText("Saved 1 tab");
      await expect(popup.getByText("Page text wasn't saved, because bkmrk didn't get access to all sites.")).toBeVisible();
      const created = (await storedBookmarks()).find((bookmark) => bookmark.address === pageServer.url("tab-article.html"));
      expect(await words(extensionPage, created?.id as string)).toBe(0);
      expect(await tabSaveRow(extensionPage)).toMatchObject({ state: "done", result: { status: "saved", saved: 1, textRefused: true } });
      expect(await siteAccessHeld(extensionPage)).toBe(false);
      expect(await tabAccessHeld(extensionPage)).toBe(true);
    });
  });
});
