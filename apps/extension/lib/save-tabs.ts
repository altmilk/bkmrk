import { browser } from "wxt/browser";
import { TAB_ACCESS, TAB_TEXT_ACCESS, type Result } from "./protocol.ts";
import { resend } from "./request.ts";

/** Leaves out the extension's own pages. Needs no permission. */
export async function countTabs(window: number): Promise<number> {
  const own = browser.runtime.getURL("/");
  return (await browser.tabs.query({ windowId: window })).filter((tab) => !tab.url?.startsWith(own)).length;
}

/** `read` follows the read of the pages' text to its end; it resolves to `undefined` when no read answers. */
export type TabSaveReply = Result<{ type: "saveTabs"; window: number; job: string }> & { read?: () => Promise<{ read: number; unread: number } | undefined> };

/**
 * Saves every tab in `window` through the background. Call it in a click's
 * handler: it asks for the access without awaiting anything first, as browsers
 * require. The background holds the request until it has the access, so the save
 * goes ahead even when the prompt closes the page.
 */
export async function saveTabs(window: number, collection: string | undefined, text = false): Promise<TabSaveReply> {
  const job = crypto.randomUUID();
  const saving = resend({ type: "saveTabs", window, job, ...(collection !== undefined && { collection }), ...(text && { text }) });
  const access = text ? TAB_TEXT_ACCESS : TAB_ACCESS;
  let asked: Promise<boolean>;
  try {
    asked = browser.permissions.request(access);
  } catch (error) {
    asked = Promise.reject(error);
  }
  asked
    // The background can give up an earlier save's access as the browser grants this one, which would leave this save waiting for a grant that already came.
    .then((granted) => granted && browser.permissions.contains(access))
    .catch((error: unknown) => {
      // A browser that can't ask, or a call outside a click, gives no access.
      console.warn("asking for tab access failed:", error);
      return false;
    })
    .then((granted) => (granted ? undefined : resend({ type: "saveTabsRefused", job })))
    .catch((error: unknown) => console.error("ending the tab save failed:", error));
  const result = await saving;
  if (result.status !== "saved" || result.reading !== true) return result;
  return {
    ...result,
    read: async () => {
      const read = await resend({ type: "tabsRead", job });
      return read.status === "read" ? { read: read.read, unread: read.unread } : undefined;
    },
  };
}
