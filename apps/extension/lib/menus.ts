import { browser, type Browser } from "wxt/browser";
import type { Request } from "./protocol.ts";

export const SAVE_LINK = "save-link";
export const SAVE_PAGE = "save-page";
export const SAVE_TABS_HASH = "#save-tabs";

let creating: Promise<void> = Promise.resolve();

/** Calls run one after another, since the browser refuses an id it already holds. */
export function createMenus(): Promise<void> {
  creating = creating
    .catch(() => {})
    .then(async () => {
      await browser.contextMenus.removeAll();
      browser.contextMenus.create({ id: SAVE_LINK, title: "Save link to bkmrk", contexts: ["link"] });
      browser.contextMenus.create({ id: SAVE_PAGE, title: "Save page to bkmrk", contexts: ["page", "frame"] });
    });
  return creating;
}

/**
 * The `save` request a menu click makes. Only Firefox reports a link's text
 * (`linkText`), so elsewhere the title is empty. A click on a page grants
 * activeTab for its tab, so the background can capture its text.
 */
export function menuSave(info: Browser.contextMenus.OnClickData, tab: Browser.tabs.Tab | undefined): Extract<Request, { type: "save" }> | undefined {
  if (info.menuItemId === SAVE_LINK) {
    const text = (info as { linkText?: unknown }).linkText;
    return { type: "save", address: info.linkUrl, title: typeof text === "string" ? text : "" };
  }
  if (info.menuItemId === SAVE_PAGE) return { type: "save", address: tab?.url ?? info.pageUrl, title: tab?.title, ...(tab?.id !== undefined && tab.id >= 0 && { tab: tab.id }) };
  return undefined;
}
