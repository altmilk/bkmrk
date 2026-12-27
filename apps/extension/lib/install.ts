import type { IndexedDbStore } from "@bkmrk/storage";
import { browser, type Browser } from "wxt/browser";

export const OPEN_MANAGER_ON_INSTALL = true;

export const INSTALL_OPENED_KEY = "installOpened";

// Install events open the manager one after another, so a second event finds the row the first wrote.
let opening = Promise.resolve();

/**
 * Opens the manager after an install, once per database: Chrome reports
 * `install` at every browser start for an extension loaded from the command
 * line, and Firefox for a temporary add-on. The row is written once the tab
 * opens, so a tab that fails to open is tried again.
 */
export function openOnInstall({ reason }: Browser.runtime.InstalledDetails, store: () => Promise<IndexedDbStore>): Promise<void> {
  if (!OPEN_MANAGER_ON_INSTALL || reason !== "install") return Promise.resolve();
  const opened = opening.then(async () => {
    const { db } = await store();
    if ((await db.meta.get(INSTALL_OPENED_KEY)) !== undefined) return;
    await browser.tabs.create({ url: browser.runtime.getURL("/manager.html") });
    await db.meta.put({ key: INSTALL_OPENED_KEY, value: Date.now() });
  });
  opening = opened.catch(() => undefined);
  return opened;
}
