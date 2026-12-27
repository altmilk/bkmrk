import type { BrowserContext, Locator, Page, Worker } from "@playwright/test";
import { type ChromeApi, expect, expectSaved, holdWrites, releaseWrites, test } from "./fixtures.ts";
import { seedLibrary } from "./library.ts";

declare const chrome: ChromeApi;

interface ExtensionApi {
  contextMenus: {
    update(id: string, properties: Record<string, never>): Promise<void>;
    onClicked: { dispatch(info: Record<string, unknown>, tab: unknown): void };
  };
  alarms: { onAlarm: { dispatch(alarm: { name: string }): void } };
  commands: { onCommand: { dispatch(command: string, tab?: unknown): void } };
  action: { getBadgeText(details: { tabId: number }): Promise<string>; getTitle(details: { tabId: number }): Promise<string> };
  permissions: { contains(permissions: { permissions: string[] }): Promise<boolean> };
  tabs: {
    query(info: Record<string, unknown>): Promise<{ id: number; windowId: number; url?: string; pinned: boolean }[]>;
    get(id: number): Promise<unknown>;
    update(id: number, properties: { pinned: boolean }): Promise<unknown>;
  };
}

interface StoredGroup {
  id: string;
  entries: number;
  actor: { type: string };
  action: { type: string; count: number; collection?: string };
}

async function send<T>(page: Page, message: unknown): Promise<T> {
  const reply = (await page.evaluate((message) => chrome.runtime.sendMessage(message), message)) as { ok: boolean; result?: T; error?: string };
  if (!reply.ok) throw new Error(`${(message as { type: string }).type} failed: ${reply.error}`);
  return reply.result as T;
}

async function runningWorker(context: BrowserContext): Promise<Worker> {
  const workers = context.serviceWorkers();
  return workers.at(-1) ?? (await context.waitForEvent("serviceworker"));
}

async function tabOf(page: Page, worker: Worker): Promise<number> {
  await page.bringToFront();
  const [tab] = await worker.evaluate(() => (globalThis as unknown as { chrome: ExtensionApi }).chrome.tabs.query({ active: true, lastFocusedWindow: true }));
  if (tab === undefined) throw new Error("no tab is active");
  return tab.id;
}

async function clickMenu(worker: Worker, info: Record<string, unknown>, tab: number): Promise<void> {
  await worker.evaluate(
    async ({ info, tab }) => {
      const chrome = (globalThis as unknown as { chrome: ExtensionApi }).chrome;
      chrome.contextMenus.onClicked.dispatch({ editable: false, frameId: 0, ...info }, await chrome.tabs.get(tab));
    },
    { info, tab },
  );
}

function badge(worker: Worker, tab: number): Promise<{ text: string; title: string }> {
  return worker.evaluate(async (tabId) => {
    const chrome = (globalThis as unknown as { chrome: ExtensionApi }).chrome;
    return { text: await chrome.action.getBadgeText({ tabId }), title: await chrome.action.getTitle({ tabId }) };
  }, tab);
}

function tabAccess(page: Page): Promise<boolean> {
  return page.evaluate(() => (globalThis as unknown as { chrome: ExtensionApi }).chrome.permissions.contains({ permissions: ["tabs"] }));
}

function groups(page: Page): Promise<StoredGroup[]> {
  return page.evaluate(
    () =>
      new Promise<StoredGroup[]>((resolve, reject) => {
        const request = indexedDB.open("bkmrk");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const read = request.result.transaction("groups").objectStore("groups").getAll();
          read.onsuccess = () => {
            request.result.close();
            resolve(read.result as StoredGroup[]);
          };
          read.onerror = () => reject(read.error);
        };
      }),
  );
}

test.describe("menus", () => {
  test("the menu items exist after the service worker restarts, and a click after the restart saves", async ({ context, extensionPage, pageServer, stopServiceWorker }) => {
    const exists = (worker: Worker) =>
      worker.evaluate(async () => {
        const menus = (globalThis as unknown as { chrome: ExtensionApi }).chrome.contextMenus;
        const found: Record<string, boolean> = {};
        for (const id of ["save-link", "save-page"]) found[id] = await menus.update(id, {}).then(() => true, () => false);
        return found;
      });
    expect(await exists(await runningWorker(context))).toEqual({ "save-link": true, "save-page": true });

    await stopServiceWorker();
    await send(extensionPage, { type: "bookmarks", ids: [] });
    const worker = await runningWorker(context);
    expect(await exists(worker)).toEqual({ "save-link": true, "save-page": true });

    const page = await context.newPage();
    await page.goto(pageServer.url("article.html"));
    const link = pageServer.url("second.html");
    await clickMenu(worker, { menuItemId: "save-link", linkUrl: link, pageUrl: page.url() }, await tabOf(page, worker));
    await expect.poll(async () => (await send<{ matches: number }>(extensionPage, { type: "search", query: "", limit: 10 })).matches).toBe(1);
  });

  test("Save link saves the address as the user in one group, without a title or text, runs save rules, and says what happened on the badge", async ({
    context,
    extensionPage,
    openManager,
    pageServer,
    serviceWorker,
    storedBookmarks,
  }) => {
    const { id: rule } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name: "Linked", code: `export default () => ({ addTags: ["linked"] });`, permissions: [] });
    await extensionPage.evaluate(
      (id) =>
        new Promise<void>((resolve) => {
          const port = chrome.runtime.connect({ name: "rule-edit" });
          port.onMessage.addListener(() => {
            port.disconnect();
            resolve();
          });
          port.postMessage({ type: "trigger", id, trigger: { type: "save" }, enabled: true, seq: 1 });
        }),
      rule,
    );
    const manager = await openManager();
    await expect(manager.getByRole("button", { name: "Import from this browser" })).toBeVisible();

    const page = await context.newPage();
    await page.goto(pageServer.url("article.html"));
    const tab = await tabOf(page, serviceWorker);
    const link = pageServer.url("second.html");
    await clickMenu(serviceWorker, { menuItemId: "save-link", linkUrl: link, pageUrl: page.url() }, tab);

    await expect.poll(async () => (await storedBookmarks()).map(({ address, title, tags }) => ({ address, title, tags }))).toEqual([{ address: link, title: "", tags: ["linked"] }]);
    expect(await badge(serviceWorker, tab)).toEqual({ text: "✓", title: "Saved to bkmrk" });
    await expect(manager.getByRole("link", { name: link })).toBeVisible();
    const [saved] = await storedBookmarks();
    expect(await send(extensionPage, { type: "textWords", id: saved?.id })).toEqual({ words: 0 });
    const user = (await groups(extensionPage)).filter((group) => group.actor.type === "user" && group.action.type === "save");
    expect(user).toEqual([expect.objectContaining({ entries: 1, action: { type: "save", count: 1, title: link } })]);

    await expect.poll(() => badge(serviceWorker, tab), { timeout: 10_000 }).toEqual({ text: "", title: "bkmrk" });

    await clickMenu(serviceWorker, { menuItemId: "save-link", linkUrl: link, pageUrl: page.url() }, tab);
    await expect.poll(() => badge(serviceWorker, tab)).toEqual({ text: "✓", title: "Already saved in bkmrk" });
    await clickMenu(serviceWorker, { menuItemId: "save-link", linkUrl: "javascript:void(0)", pageUrl: page.url() }, tab);
    await expect.poll(() => badge(serviceWorker, tab)).toEqual({ text: "✕", title: "bkmrk can't save this address" });
    expect(await storedBookmarks()).toHaveLength(1);
  });

  test("Save page saves the tab's address and title and captures its text, as the toolbar button does", async ({ context, extensionPage, openPopup, pageServer, serviceWorker, storedBookmarks }) => {
    const page = await context.newPage();
    await page.goto(pageServer.url("article.html"));
    // Chrome grants activeTab on the menu click; the toolbar action grants it here, and Remove takes its save back.
    const popup = await openPopup(page);
    await expectSaved(popup);
    await popup.getByRole("button", { name: "More" }).click();
    await popup.getByRole("menuitem", { name: "Remove", exact: true }).click();
    await expect(popup.getByRole("status")).toHaveText("Removed");
    const tab = await tabOf(page, serviceWorker);

    await clickMenu(serviceWorker, { menuItemId: "save-page", pageUrl: page.url() }, tab);
    await expect.poll(async () => (await storedBookmarks()).filter((row) => !row.deleted).map(({ address, title }) => ({ address, title }))).toEqual([
      { address: page.url(), title: await page.title() },
    ]);
    const live = (await storedBookmarks()).find((row) => !row.deleted);
    await expect.poll(async () => (await send<{ words: number }>(extensionPage, { type: "textWords", id: live?.id })).words).toBeGreaterThan(0);
    expect(await badge(serviceWorker, tab)).toEqual({ text: "✓", title: "Saved to bkmrk" });
  });

  test("the open-manager command opens the manager", async ({ context, serviceWorker }) => {
    const opened = context.waitForEvent("page", (page) => page.url().endsWith("/manager.html"));
    await serviceWorker.evaluate(() => (globalThis as unknown as { chrome: ExtensionApi }).chrome.commands.onCommand.dispatch("open-manager"));
    await expect((await opened).getByRole("combobox", { name: "Search bookmarks" })).toBeVisible();
  });
});

function tabSaveRow(page: Page): Promise<unknown> {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open("bkmrk");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const read = request.result.transaction("meta").objectStore("meta").get("tabSave");
          read.onsuccess = () => {
            request.result.close();
            resolve((read.result as { value?: unknown } | undefined)?.value);
          };
          read.onerror = () => reject(read.error);
        };
      }),
  );
}

function putTabSaveRow(page: Page, row: unknown): Promise<void> {
  return page.evaluate(
    (row) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("bkmrk");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const transaction = request.result.transaction("meta", "readwrite");
          transaction.objectStore("meta").put({ key: "tabSave", value: row });
          transaction.oncomplete = () => {
            request.result.close();
            resolve();
          };
          transaction.onerror = () => reject(transaction.error);
        };
      }),
    row,
  );
}

async function windowOf(page: Page): Promise<number> {
  const [tab] = await page.evaluate(() => (globalThis as unknown as { chrome: ExtensionApi }).chrome.tabs.query({ lastFocusedWindow: true }));
  if (tab === undefined) throw new Error("the window has no tab");
  return tab.windowId;
}

function overlaps(a: { x: number; y: number; width: number; height: number } | null, b: { x: number; y: number; width: number; height: number } | null): boolean {
  if (a === null || b === null) throw new Error("an element has no box");
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

test.describe("save all tabs", () => {
  test.describe("with tab access a waiting save holds", () => {
    test.use({ tabsGranted: "held" });

    test("saves every new http(s) tab in the window in one group, into a new collection, counts every tab it skips, gives the access up, and undoes as one", async ({
      context,
      extensionPage,
      openManager,
      pageServer,
      serviceWorker,
      stopServiceWorker,
      storedBookmarks,
      withStore,
    }) => {
      expect(await tabAccess(extensionPage)).toBe(true);
      await seedLibrary(withStore, { bookmarks: [{ address: pageServer.url("second.html"), title: "Saved before" }] });
      const pages = ["article.html", "second.html", "long.html", "article.html"].map((file) => pageServer.url(file));
      for (const address of pages) await (await context.newPage()).goto(address);
      const manager = await openManager();
      const window = await serviceWorker.evaluate(() => (globalThis as unknown as { chrome: ExtensionApi }).chrome.tabs.query({ lastFocusedWindow: true }));
      const article = window.find((tab) => tab.url === pages[0]);
      await serviceWorker.evaluate((id) => (globalThis as unknown as { chrome: ExtensionApi }).chrome.tabs.update(id, { pinned: true }), article?.id as number);
      const own = window.filter((tab) => tab.url?.startsWith("chrome-extension://")).length;
      const unsaveable = window.filter((tab) => !/^https?:/.test(tab.url ?? "")).length - own;

      await stopServiceWorker();
      await send(extensionPage, { type: "bookmarks", ids: [] });
      expect(await tabAccess(extensionPage)).toBe(true);

      await manager.getByRole("button", { name: "Save tabs" }).click();
      const dialog = manager.getByRole("dialog", { name: "Save all tabs" });
      expect(2 + 1 + 1 + unsaveable).toBe(window.length - own);
      await expect(dialog.getByText(`Save the ${window.length - own} tabs in this window?`)).toBeVisible();
      const into = dialog.getByRole("checkbox");
      await expect(into).not.toBeChecked();
      const label = (await dialog.locator(".check", { hasText: "Into a new collection" }).textContent()) ?? "";
      const collection = label.replace("Into a new collection, ", "");
      expect(collection).toMatch(/^Tabs · [A-Z][a-z]{2} \d{1,2}$/);
      await into.check();
      await dialog.getByRole("button", { name: "Save" }).click();

      const bar = manager.locator(".toast");
      await expect(bar.locator(".toast-text")).toHaveText(`Saved 2 tabs to ${collection}. 1 already saved, 1 duplicate${unsaveable > 0 ? `, ${unsaveable} can't be saved` : ""}`);
      expect(overlaps(await bar.boundingBox(), await manager.locator("#sidebar").boundingBox())).toBe(false);
      await expect.poll(() => tabAccess(extensionPage)).toBe(false);
      const rows = (await storedBookmarks()).filter((row) => !row.deleted);
      expect(rows.map((row) => row.address).sort()).toEqual([pages[0], pages[1], pages[2]].sort());
      const made = rows.filter((row) => row.address !== pages[1]);
      expect(new Set(made.map((row) => row.collections.join()))).toHaveProperty("size", 1);
      expect(made.find((row) => row.address === pages[2])?.title).toBe(await context.pages().find((page) => page.url() === pages[2])?.title());
      const saves = (await groups(extensionPage)).filter((group) => group.action.collection !== undefined);
      expect(saves).toEqual([expect.objectContaining({ entries: 3, action: { type: "save", count: 2, collection } })]);
      await expect(manager.getByRole("treeitem", { name: new RegExp(collection) })).toBeVisible();

      await bar.getByRole("button", { name: "Undo" }).click();
      await expect(bar.locator(".toast-text")).toHaveText(`Undid: Saved 2 bookmarks to ${collection}`);
      expect((await storedBookmarks()).filter((row) => !row.deleted).map((row) => row.address)).toEqual([pages[1]]);
      await expect(manager.getByRole("treeitem", { name: new RegExp(collection) })).toHaveCount(0);
    });

    test("the popup saves all tabs without a collection by default, shows the outcome on the toolbar button, and its Undo reverts them", async ({
      context,
      extensionPage,
      openPopup,
      pageServer,
      serviceWorker,
      storedBookmarks,
    }) => {
      const page = await context.newPage();
      await page.goto(pageServer.url("article.html"));
      await (await context.newPage()).goto(pageServer.url("second.html"));
      const popup = await openPopup(page);
      await expectSaved(popup);
      await popup.getByRole("button", { name: "More" }).click();
      await popup.getByRole("menuitem", { name: "Save all tabs" }).click();
      const confirmation = popup.getByRole("region", { name: "Save all tabs" });
      await expect(confirmation.getByRole("radio", { name: "None" })).toBeChecked();
      await popup.getByRole("button", { name: /^Save \d+ tabs/ }).click();
      await expect(popup.getByRole("status")).toHaveText("Saved 1 tab");
      await expect(popup.getByText(/^1 already saved/)).toBeVisible();
      expect((await storedBookmarks()).map((row) => row.collections)).toEqual([[], []]);
      await expect.poll(() => tabAccess(extensionPage)).toBe(false);
      const [active] = await serviceWorker.evaluate(() => (globalThis as unknown as { chrome: ExtensionApi }).chrome.tabs.query({ active: true, lastFocusedWindow: true }));
      expect(await badge(serviceWorker, active?.id as number)).toEqual({ text: "✓", title: "Saved to bkmrk" });
      await popup.getByRole("button", { name: "Undo" }).click();
      await expect(popup.locator(".toast").locator(".toast-text")).toHaveText("Undid: Saved “A second article”");
      await expect(popup.getByRole("button", { name: "Redo" })).toBeVisible();
      expect((await storedBookmarks()).filter((row) => !row.deleted).map((row) => row.address)).toEqual([pageServer.url("article.html")]);
    });

    test("a failure to give the access up leaves the save's reply as it was", async ({ context, expectError, extensionPage, pageServer, serviceWorker, storedBookmarks }) => {
      expectError(/giving up tab access failed/);
      await (await context.newPage()).goto(pageServer.url("article.html"));
      await serviceWorker.evaluate(() => {
        (globalThis as unknown as { chrome: { permissions: { remove(): Promise<boolean> } } }).chrome.permissions.remove = () => Promise.reject(new Error("refused"));
      });
      const result = await send<{ status: string; saved: number }>(extensionPage, { type: "saveTabs", window: await windowOf(extensionPage), job: "unremoved" });
      expect(result).toMatchObject({ status: "saved", saved: 1 });
      expect(await storedBookmarks()).toHaveLength(1);
    });

    test("a save that starts while another writes keeps the access until both end", async ({ context, extensionPage, pageServer, storedBookmarks }) => {
      await (await context.newPage()).goto(pageServer.url("article.html"));
      const window = await windowOf(extensionPage);
      await holdWrites(extensionPage);
      const first = send<{ status: string; collection?: string }>(extensionPage, { type: "saveTabs", window, job: "first", collection: "First" });
      await expect.poll(() => tabSaveRow(extensionPage)).toMatchObject({ job: "first", state: "running" });
      const second = send<{ status: string; collection?: string }>(extensionPage, { type: "saveTabs", window, job: "second", collection: "Second" });
      await expect.poll(() => tabSaveRow(extensionPage)).toMatchObject({ job: "second", state: "running" });
      expect(await tabAccess(extensionPage)).toBe(true);
      await releaseWrites(extensionPage);
      const results = await Promise.all([first, second]);
      expect(results.map((result) => result.status)).toEqual(["saved", "saved"]);
      expect(await storedBookmarks()).toHaveLength(1);
      await expect.poll(() => tabAccess(extensionPage)).toBe(false);
    });

    test("a save saves the tabs although the background was already giving up an earlier save's access when it arrived", async ({ context, extensionPage, pageServer, serviceWorker, storedBookmarks }) => {
      const address = pageServer.url("article.html");
      await (await context.newPage()).goto(address);
      const window = await windowOf(extensionPage);
      await putTabSaveRow(extensionPage, { job: "earlier", replaced: [], state: "done", result: { status: "denied" } });
      await holdWrites(extensionPage, ["meta"]);
      // The alarm's release waits for the held store, then the save arrives.
      await serviceWorker.evaluate(() => (globalThis as unknown as { chrome: ExtensionApi }).chrome.alarms.onAlarm.dispatch({ name: "tab-access" }));
      const saved = send(extensionPage, { type: "saveTabs", window, job: "later" });
      // Messages arrive in order, so this reply follows the save's arrival.
      await send(extensionPage, { type: "collections" });
      await releaseWrites(extensionPage);
      expect(await saved).toMatchObject({ status: "saved", saved: 1 });
      expect((await storedBookmarks()).map((row) => row.address)).toEqual([address]);
      await expect.poll(() => tabAccess(extensionPage)).toBe(false);
    });
  });

  test.describe("with tab access no save holds", () => {
    test.use({ tabsGranted: "unheld" });

    test("the background gives the access up when it starts", async ({ extensionPage }) => {
      await expect.poll(() => tabAccess(extensionPage)).toBe(false);
    });
  });

  test("without tab access, a save the user doesn't grant saves nothing and says so", async ({ context, extensionPage, openPopup, pageServer, storedBookmarks }) => {
    const page = await context.newPage();
    await page.goto(pageServer.url("article.html"));
    await (await context.newPage()).goto(pageServer.url("second.html"));
    const popup = await openPopup(page);
    await expectSaved(popup);
    await popup.getByRole("button", { name: "More" }).click();
    await popup.getByRole("menuitem", { name: "Save all tabs" }).click();
    await expect(popup.getByRole("region", { name: "Save all tabs" })).toBeVisible();
    // A scripted click after the last real click's activation runs out (5 s) carries no user gesture, so Chrome refuses the request, as a No to its prompt would.
    await popup.waitForTimeout(5_500);
    const cdp = await popup.context().newCDPSession(popup);
    await cdp.send("Runtime.evaluate", { expression: `document.querySelector("footer .primary").click()`, userGesture: false });
    await cdp.detach();
    await expect(popup.getByRole("alert")).toHaveText("bkmrk needs access to your tabs to save them.");
    expect(await storedBookmarks()).toHaveLength(1);
    expect(await tabAccess(extensionPage)).toBe(false);
  });

  test("a newer save replaces a waiting one, a waiting save outlives a background stop, and a late answer times out", async ({ extensionPage, stopServiceWorker }) => {
    const window = await windowOf(extensionPage);
    const alpha = send(extensionPage, { type: "saveTabs", window, job: "alpha", collection: "Alpha" });
    await expect.poll(() => tabSaveRow(extensionPage)).toMatchObject({ job: "alpha", state: "waiting" });
    const beta = send(extensionPage, { type: "saveTabs", window, job: "beta", collection: "Beta" });
    expect(await alpha).toEqual({ status: "replaced" });
    expect(await send(extensionPage, { type: "saveTabs", window, job: "alpha", collection: "Alpha" })).toEqual({ status: "replaced" });

    const lost = beta.then(
      () => "answered",
      () => "lost",
    );
    await stopServiceWorker();
    expect(await lost).toBe("lost");
    expect(await tabSaveRow(extensionPage)).toMatchObject({ job: "beta", state: "waiting", options: { window, collection: "Beta" } });
    const again = send(extensionPage, { type: "saveTabs", window, job: "beta", collection: "Beta" });
    await send(extensionPage, { type: "saveTabsRefused", job: "beta" });
    expect(await again).toEqual({ status: "denied" });

    await putTabSaveRow(extensionPage, { job: "late", replaced: [], state: "waiting", deadline: Date.now() - 1, options: { window, popup: false } });
    expect(await send(extensionPage, { type: "saveTabs", window, job: "late" })).toEqual({ status: "timeout" });
  });

  test("the save-tabs command opens the manager's Save all tabs confirmation", async ({ context, serviceWorker }) => {
    const opened = context.waitForEvent("page", (page) => page.url().includes("/manager.html"));
    await serviceWorker.evaluate(() => (globalThis as unknown as { chrome: ExtensionApi }).chrome.commands.onCommand.dispatch("save-tabs"));
    const manager = await opened;
    await expect(manager.getByRole("dialog", { name: "Save all tabs" })).toBeVisible();
    expect(new URL(manager.url()).hash).toBe("");
  });
});

test.describe("keyboard shortcuts", () => {
  test("? and the key footer open the Keys sheet with the browser's commands, and / focuses the search field", async ({ openManager }) => {
    const manager = await openManager();
    const search = manager.getByRole("combobox", { name: "Search bookmarks" });
    await expect(search).toBeFocused();
    await manager.keyboard.press("?");
    await expect(search).toHaveValue("?");
    await search.fill("");
    await manager.locator("h1").click();
    await manager.keyboard.press("?");
    const dialog = manager.getByRole("dialog", { name: "Keys" });
    const browserKeys = dialog.getByRole("definition").first();
    await expect(browserKeys).toBeVisible();
    await expect(dialog.getByRole("region", { name: "Browser" })).toHaveText(/^\s*Browser\s*Save this page\s*Alt Shift K\s*Open bkmrk\s*Alt Shift L\s*Save all tabs\s*Not set\s*$/);
    await expect(dialog.getByRole("region", { name: "Search" })).toContainText(/Search\s*\//);
    await manager.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    await manager.locator(".key-footer button", { hasText: "Keys" }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);

    await manager.locator("h1").click();
    await manager.keyboard.press("/");
    await expect(search).toBeFocused();
  });

  test("? opens nothing while another dialog is open", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { collections: [{ name: "Reading" }], bookmarks: [] });
    const manager = await openManager();
    const reading = manager.getByRole("treeitem", { name: /Reading/ });
    await reading.click({ button: "right" });
    await manager.getByRole("menuitem", { name: "Delete…" }).click();
    const confirm = manager.getByRole("dialog", { name: "Delete Reading?" });
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Delete" }).focus();
    await manager.keyboard.press("?");
    await expect(confirm).toBeVisible();
    await expect(manager.getByRole("dialog", { name: "Keys" })).toHaveCount(0);
  });

  test("? opens nothing over the New rule picker, and the Keys sheet keeps New rule from opening the picker over it", async ({ openManager }) => {
    const manager = await openManager();
    await manager.getByRole("treeitem", { name: /^Rules/ }).click();
    const newRule = manager.getByRole("button", { name: /^New( N)?$/ });
    await newRule.click();
    const picker = manager.getByRole("dialog", { name: "New rule" });
    await expect(picker).toBeVisible();
    await picker.getByRole("button", { name: "Cancel" }).focus();
    await manager.keyboard.press("?");
    await expect(manager.getByRole("dialog", { name: "Keys" })).toHaveCount(0);
    await manager.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);

    await manager.locator("h1").click();
    await manager.keyboard.press("?");
    const shortcuts = manager.getByRole("dialog", { name: "Keys" });
    await expect(shortcuts).toBeVisible();
    await newRule.click({ force: true, timeout: 2000 }).catch(() => undefined);
    await expect(picker).toHaveCount(0);
    await expect(shortcuts).toBeVisible();
  });
});

/**
 * `covered` is whether `bar` covers `target` once it is scrolled into view, or
 * the end of the scrolling ancestor's content once that is scrolled to its end.
 */
async function scrollsAboveBar(target: Locator, bar: Locator): Promise<{ nested: boolean; pageScrolls: boolean; covered: boolean }> {
  const result = await target.evaluate((element) => {
    let scrollers = 0;
    let scroller: Element | undefined;
    for (let node = element.parentElement; node !== null && node !== document.body; node = node.parentElement) {
      const overflow = getComputedStyle(node).overflowY;
      if ((overflow === "auto" || overflow === "scroll") && node.scrollHeight > node.clientHeight + 1) {
        scrollers++;
        scroller ??= node;
      }
    }
    const page = document.scrollingElement;
    let end: number | undefined;
    if (scroller !== undefined) {
      scroller.scrollTop = scroller.scrollHeight;
      end = scroller.getBoundingClientRect().bottom - parseFloat(getComputedStyle(scroller).paddingBottom);
    }
    element.scrollIntoView({ block: "nearest" });
    return { scrollers, pageScrolls: page !== null && page.scrollHeight > page.clientHeight + 1, end };
  });
  const barBox = await bar.boundingBox();
  const targetBox = await target.boundingBox();
  if (barBox === null || targetBox === null) throw new Error("an element has no box");
  return { nested: result.scrollers > 1, pageScrolls: result.pageScrolls, covered: overlaps(targetBox, barBox) || (result.end ?? 0) > barBox.y + 0.5 };
}

test("the toast covers none of the Rules view's recipe list or the rule editor, and neither scrolls inside another scroller", async ({ openManager }) => {
  const manager = await openManager();
  await manager.setViewportSize({ width: 1100, height: 520 });
  await manager.getByRole("treeitem", { name: /^Rules/ }).click();
  const recipes = manager.getByRole("list", { name: "Start from" }).getByRole("button");
  await expect(recipes).toHaveCount(13);

  const bar = manager.locator(".toast");
  const addCollection = async (name: string) => {
    await manager.getByRole("button", { name: "New collection" }).click();
    const dialog = manager.getByRole("dialog", { name: "New collection" });
    await dialog.getByRole("textbox").fill(name);
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(bar).toContainText(name);
  };
  await addCollection("Reading");
  expect(await scrollsAboveBar(recipes.last(), bar)).toEqual({ nested: false, pageScrolls: false, covered: false });

  await recipes.first().click();
  await expect(manager.getByRole("textbox", { name: "Rule name" })).toHaveValue("Untitled rule");
  await addCollection("Later");
  await manager.setViewportSize({ width: 1100, height: 380 });
  const editor = manager.getByRole("button", { name: "Test", exact: true });
  expect(await scrollsAboveBar(editor, bar)).toEqual({ nested: false, pageScrolls: false, covered: false });
});
