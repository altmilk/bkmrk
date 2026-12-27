import type { BrowserContext, Page, Worker } from "@playwright/test";
import { type ChromeApi, expect, holdWrites, releaseWrites, test } from "./fixtures.ts";
import { seedLibrary } from "./library.ts";

declare const chrome: ChromeApi;

interface ExtensionApi {
  action: { getBadgeText(details: { tabId: number }): Promise<string>; getTitle(details: { tabId: number }): Promise<string> };
  contextMenus: { onClicked: { dispatch(info: Record<string, unknown>, tab: unknown): void } };
  permissions: { contains(permissions: { permissions: string[] }): Promise<boolean>; remove(permissions: { permissions: string[] }): Promise<boolean> };
  tabs: { query(info: Record<string, unknown>): Promise<{ id: number }[]>; get(id: number): Promise<unknown> };
}

const SAVED = { text: "✓", title: "Saved in bkmrk" };
const UNSAVED = { text: "", title: "bkmrk" };

async function runningWorker(context: BrowserContext): Promise<Worker> {
  return context.serviceWorkers().at(-1) ?? (await context.waitForEvent("serviceworker"));
}

async function tabOf(page: Page, worker: Worker): Promise<number> {
  await page.bringToFront();
  const [tab] = await worker.evaluate(() => (globalThis as unknown as { chrome: ExtensionApi }).chrome.tabs.query({ active: true, lastFocusedWindow: true }));
  if (tab === undefined) throw new Error("no tab is active");
  return tab.id;
}

function badge(worker: Worker, tab: number): Promise<{ text: string; title: string }> {
  return worker.evaluate(async (tabId) => {
    const chrome = (globalThis as unknown as { chrome: ExtensionApi }).chrome;
    return { text: await chrome.action.getBadgeText({ tabId }), title: await chrome.action.getTitle({ tabId }) };
  }, tab);
}

async function wokeDuring(page: Page, extensionId: string, body: () => Promise<void>): Promise<boolean> {
  const cdp = await page.context().newCDPSession(page);
  const background = `chrome-extension://${extensionId}/background.js`;
  let stopped = false;
  let woke = false;
  const stop = new Promise<void>((resolve) => {
    cdp.on("ServiceWorker.workerVersionUpdated", ({ versions }: { versions: { scriptURL: string; runningStatus: string }[] }) => {
      for (const version of versions.filter((version) => version.scriptURL === background)) {
        if (version.runningStatus === "stopped") {
          stopped = true;
          resolve();
        } else if (stopped) woke = true;
      }
    });
  });
  await cdp.send("ServiceWorker.enable");
  await cdp.send("ServiceWorker.stopAllWorkers");
  await stop;
  await body();
  await page.waitForTimeout(1_000);
  await cdp.detach();
  return woke;
}

function tabAccess(page: Page): Promise<boolean> {
  return page.evaluate(() => (globalThis as unknown as { chrome: ExtensionApi }).chrome.permissions.contains({ permissions: ["tabs"] }));
}

async function send<T>(page: Page, message: unknown): Promise<T> {
  const reply = (await page.evaluate((message) => chrome.runtime.sendMessage(message), message)) as { ok: boolean; result?: T; error?: string };
  if (!reply.ok) throw new Error(`${(message as { type: string }).type} failed: ${reply.error}`);
  return reply.result as T;
}

async function settingsPage(context: BrowserContext, extensionId: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/manager.html?view=settings`);
  return page;
}

const markBox = (settings: Page) => settings.getByRole("switch", { name: "Mark saved pages on the toolbar button" });

test.describe("the saved mark", () => {
  test.describe("with the setting on", () => {
    test.use({ tabsGranted: "mark" });

    test("marks the active tab whose page is saved as tabs activate, navigate, save, and lose their bookmark, under a save's badge, and turning it off gives tab access up", async ({
      context,
      extensionId,
      extensionPage,
      pageServer,
      stopServiceWorker,
      withStore,
    }) => {
      const saved = pageServer.url("article.html?saved");
      const other = pageServer.url("second.html?other");
      const [id] = await seedLibrary(withStore, { bookmarks: [{ address: saved, title: "Saved page" }] }).then((library) => library.bookmarks);
      await stopServiceWorker();
      await send(extensionPage, { type: "collections" });
      expect(await tabAccess(extensionPage)).toBe(true);
      let worker = await runningWorker(context);

      const first = await context.newPage();
      await first.goto(saved);
      const second = await context.newPage();
      await second.goto(other);
      const firstTab = await tabOf(first, worker);
      await expect.poll(() => badge(worker, firstTab)).toEqual(SAVED);
      const secondTab = await tabOf(second, worker);
      await expect.poll(() => badge(worker, secondTab)).toEqual(UNSAVED);

      await second.goto(`${saved}#:~:text=page`);
      await expect.poll(() => badge(worker, secondTab)).toEqual(SAVED);
      await second.goto(other);
      await expect.poll(() => badge(worker, secondTab)).toEqual(UNSAVED);

      await worker.evaluate(
        async ({ tab, address }) => {
          const chrome = (globalThis as unknown as { chrome: ExtensionApi }).chrome;
          chrome.contextMenus.onClicked.dispatch({ editable: false, frameId: 0, menuItemId: "save-link", linkUrl: address, pageUrl: address }, await chrome.tabs.get(tab));
        },
        { tab: secondTab, address: other },
      );
      const outcome = { text: "✓", title: "Saved to bkmrk" };
      await expect.poll(() => badge(worker, secondTab)).toEqual(outcome);
      const shown = [];
      for (let sample = 0; sample < 12; sample++) {
        shown.push(await badge(worker, secondTab));
        await second.waitForTimeout(250);
      }
      expect(shown).toEqual(shown.map(() => outcome));
      await expect.poll(() => badge(worker, secondTab), { timeout: 10_000 }).toEqual(SAVED);

      await first.bringToFront();
      await stopServiceWorker();
      await send(extensionPage, { type: "bulk", ids: [id], action: { type: "remove" } });
      worker = await runningWorker(context);
      await expect.poll(() => badge(worker, firstTab)).toEqual(UNSAVED);
      await send(extensionPage, { type: "restore", ids: [id] });
      await expect.poll(() => badge(worker, firstTab)).toEqual(SAVED);

      expect(await wokeDuring(extensionPage, extensionId, () => second.goto(saved).then(() => undefined))).toBe(true);
      worker = await runningWorker(context);
      await second.bringToFront();
      await expect.poll(() => badge(worker, secondTab)).toEqual(SAVED);
      await first.bringToFront();

      const settings = await settingsPage(context, extensionId);
      await expect(markBox(settings)).toBeChecked();
      await markBox(settings).uncheck();
      await expect.poll(() => tabAccess(extensionPage)).toBe(false);
      await expect.poll(() => badge(worker, firstTab)).toEqual(UNSAVED);
      await expect.poll(() => badge(worker, secondTab)).toEqual(UNSAVED);

      // A scripted click after the last real click's activation runs out (5 s) carries no user gesture, so Chrome refuses the request, as a No to its prompt would.
      await settings.waitForTimeout(5_500);
      const cdp = await settings.context().newCDPSession(settings);
      await cdp.send("Runtime.evaluate", { expression: `document.querySelector('[role="switch"][aria-labelledby="setting-savedMark"]').click()`, userGesture: false });
      await cdp.detach();
      const refusal = settings.getByRole("region", { name: "General" }).getByRole("status");
      await expect(refusal.getByRole("paragraph")).toHaveText("Needs permission to read tabs.");
      await expect(refusal.getByRole("button", { name: "Allow" })).toBeVisible();
      await expect(markBox(settings)).not.toBeChecked();
      expect(await send<{ settings: { savedMark: string } }>(extensionPage, { type: "settings" })).toMatchObject({ settings: { savedMark: "off" } });
      await first.bringToFront();
      await expect.poll(() => badge(worker, firstTab)).toEqual(UNSAVED);
    });
  });

  test.describe("with the setting on and its lookup held", () => {
    test.use({ tabsGranted: "mark" });

    test("a save's outcome that shows while the mark looks the page up keeps the button for its 4 seconds", async ({ context, extensionPage, pageServer, serviceWorker, withStore }) => {
      const saved = pageServer.url("article.html?saved");
      await seedLibrary(withStore, { bookmarks: [{ address: saved, title: "Saved page" }] });
      const page = await context.newPage();
      await page.goto(saved);
      const tab = await tabOf(page, serviceWorker);
      await expect.poll(() => badge(serviceWorker, tab)).toEqual(SAVED);
      await holdWrites(extensionPage);
      await extensionPage.bringToFront();
      await page.bringToFront();
      await page.waitForTimeout(300);
      await serviceWorker.evaluate(async (tab) => {
        const chrome = (globalThis as unknown as { chrome: ExtensionApi }).chrome;
        chrome.contextMenus.onClicked.dispatch({ editable: false, frameId: 0, menuItemId: "save-link", linkUrl: "chrome://settings/", pageUrl: "chrome://settings/" }, await chrome.tabs.get(tab));
      }, tab);
      const outcome = { text: "✕", title: "bkmrk can't save this address" };
      await expect.poll(() => badge(serviceWorker, tab)).toEqual(outcome);
      await releaseWrites(extensionPage);
      const shown = [];
      for (let sample = 0; sample < 10; sample++) {
        shown.push(await badge(serviceWorker, tab));
        await page.waitForTimeout(250);
      }
      expect(shown).toEqual(shown.map(() => outcome));
      await expect.poll(() => badge(serviceWorker, tab), { timeout: 10_000 }).toEqual(SAVED);
    });
  });

  test.describe("with the setting on, turned off and on at once", () => {
    test.use({ tabsGranted: "mark" });

    test("turning it on while the release from turning it off is under way refuses the turn and leaves it off", async ({ extensionPage }) => {
      type View = { settings: { savedMark: string } };
      // The page sends "on" after its request found the access granted, which the release that turning off queued removes before the "on" arrives or while it is stored.
      expect((await send<View>(extensionPage, { type: "setSetting", key: "savedMark", value: "off" })).settings.savedMark).toBe("off");
      expect((await send<View>(extensionPage, { type: "setSetting", key: "savedMark", value: "on" })).settings.savedMark).toBe("off");
      await expect.poll(() => tabAccess(extensionPage)).toBe(false);
      await extensionPage.waitForTimeout(500);
      expect((await send<View>(extensionPage, { type: "settings" })).settings.savedMark).toBe("off");
    });
  });

  test("with the setting off, switching tabs, loading pages, and focusing windows don't start the background", async ({ context, extensionId, extensionPage, pageServer, serviceWorker }) => {
    await expect.poll(() => serviceWorker.evaluate(() => (globalThis as unknown as { chrome: { tabs: { onActivated: { hasListeners(): boolean } } } }).chrome.tabs.onActivated.hasListeners())).toBe(false);
    const first = await context.newPage();
    await first.goto(pageServer.url("article.html"));
    const woke = await wokeDuring(extensionPage, extensionId, async () => {
      const second = await context.newPage();
      await second.goto(pageServer.url("second.html"));
      await first.bringToFront();
      await second.bringToFront();
      await second.goto(pageServer.url("article.html?again"));
    });
    expect(woke).toBe(false);
    await send(extensionPage, { type: "collections" });
  });

  test.describe("with tab access a tab save holds", () => {
    test.use({ tabsGranted: "held" });

    test("a double click on the switch turns it on or off once", async ({ context, extensionId, extensionPage }) => {
      type View = { settings: { savedMark: string } };
      const stored = async () => (await send<View>(extensionPage, { type: "settings" })).settings.savedMark;
      const settings = await settingsPage(context, extensionId);
      await markBox(settings).dblclick();
      await expect(markBox(settings)).toBeChecked();
      await expect.poll(stored).toBe("on");
      await settings.waitForTimeout(500);
      expect(await stored()).toBe("on");
      await expect(markBox(settings)).toBeChecked();

      await markBox(settings).dblclick();
      await expect(markBox(settings)).not.toBeChecked();
      await expect.poll(stored).toBe("off");
      await settings.waitForTimeout(500);
      expect(await stored()).toBe("off");
    });

    test("shows no mark while off, keeps the tab save's access when it turns off, and turns off when the access goes", async ({ context, extensionId, extensionPage, pageServer, serviceWorker, withStore }) => {
      const saved = pageServer.url("article.html?saved");
      await seedLibrary(withStore, { bookmarks: [{ address: saved, title: "Saved page" }] });
      const page = await context.newPage();
      await page.goto(saved);
      const tab = await tabOf(page, serviceWorker);
      await page.reload();
      await page.waitForTimeout(500);
      expect(await badge(serviceWorker, tab)).toEqual(UNSAVED);

      const settings = await settingsPage(context, extensionId);
      await markBox(settings).check();
      await expect(markBox(settings)).toBeChecked();
      await page.bringToFront();
      await expect.poll(() => badge(serviceWorker, tab)).toEqual(SAVED);
      await settings.bringToFront();
      await markBox(settings).uncheck();
      await expect.poll(() => badge(serviceWorker, tab)).toEqual(UNSAVED);
      await page.waitForTimeout(500);
      expect(await tabAccess(extensionPage)).toBe(true);

      await markBox(settings).check();
      await page.bringToFront();
      await expect.poll(() => badge(serviceWorker, tab)).toEqual(SAVED);
      await extensionPage.evaluate(() => (globalThis as unknown as { chrome: ExtensionApi }).chrome.permissions.remove({ permissions: ["tabs"] }));
      await expect(markBox(settings)).not.toBeChecked();
      await expect.poll(() => badge(serviceWorker, tab)).toEqual(UNSAVED);
    });
  });
});
