import { INSTALL_OPENED_KEY, OPEN_MANAGER_ON_INSTALL } from "../lib/install.ts";
import { type ChromeApi, expect, test, waitForPage } from "./fixtures.ts";

declare const chrome: ChromeApi & { tabs: { create(properties: { url: string }): Promise<unknown> } };

test.describe("installing", () => {
  test.use({ freshProfile: true });
  test.skip(!OPEN_MANAGER_ON_INSTALL, "installing opens no manager");

  // Chrome fires the real `install` event as the browser starts on the empty profile. The later events are simulated:
  // `dispatch` calls the background's listeners with the details the browser would pass.
  test("the install opens the manager once, at the first-run screen with focus on the import action; updates and browser starts open nothing", async ({ context, extensionId, serviceWorker, withStore }) => {
    const url = `chrome-extension://${extensionId}/manager.html`;
    const managers = () => context.pages().filter((page) => page.url() === url).length;
    const manager = await waitForPage(context, url);
    expect(managers()).toBe(1);
    await expect(manager.getByRole("button", { name: "Import from this browser" })).toBeFocused();

    const row = () =>
      withStore(
        // A read-write transaction starts after every transaction the background created before it has finished.
        (store, key) => store.db.transaction("rw", store.db.meta, async () => (await store.db.meta.get(key)) !== undefined),
        INSTALL_OPENED_KEY,
      );
    expect(await row()).toBe(true);
    await withStore((store, key) => store.db.meta.delete(key), INSTALL_OPENED_KEY);

    await serviceWorker.evaluate(() => {
      for (const reason of ["update", "chrome_update", "shared_module_update"]) chrome.runtime.onInstalled.dispatch({ reason, previousVersion: "0.0.0" });
      chrome.runtime.onStartup.dispatch();
    });
    expect(await row()).toBe(false);

    await serviceWorker.evaluate(() => {
      chrome.runtime.onInstalled.dispatch({ reason: "install" });
      chrome.runtime.onInstalled.dispatch({ reason: "install" });
    });
    await expect.poll(managers).toBe(2);
    expect(await row()).toBe(true);
    expect(managers()).toBe(2);
  });

  test("an install whose tab fails to open leaves no row, so the next install opens the manager", async ({ context, extensionId, serviceWorker, withStore, expectError }) => {
    const url = `chrome-extension://${extensionId}/manager.html`;
    const managers = () => context.pages().filter((page) => page.url() === url).length;
    await waitForPage(context, url);
    await withStore((store, key) => store.db.meta.delete(key), INSTALL_OPENED_KEY);
    const row = () => withStore((store, key) => store.db.transaction("rw", store.db.meta, async () => (await store.db.meta.get(key)) !== undefined), INSTALL_OPENED_KEY);

    expectError(/opening the manager failed/);
    await serviceWorker.evaluate(() => {
      const create = chrome.tabs.create;
      chrome.tabs.create = () => {
        chrome.tabs.create = create;
        return Promise.reject(new Error("the browser refused the tab"));
      };
      chrome.runtime.onInstalled.dispatch({ reason: "install" });
    });
    expect(await row()).toBe(false);
    expect(managers()).toBe(1);

    await serviceWorker.evaluate(() => chrome.runtime.onInstalled.dispatch({ reason: "install" }));
    await expect.poll(managers).toBe(2);
    await expect.poll(row).toBe(true);
  });
});
