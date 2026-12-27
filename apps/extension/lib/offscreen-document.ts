import { browser } from "wxt/browser";
import { OFFSCREEN_PAGE } from "./rule-protocol.ts";

let creating: Promise<void> | undefined;

export async function offscreenDocumentOpen(): Promise<boolean> {
  const url = browser.runtime.getURL(OFFSCREEN_PAGE);
  return (await browser.runtime.getContexts({ contextTypes: [browser.runtime.ContextType.OFFSCREEN_DOCUMENT], documentUrls: [url] })).length > 0;
}

/** The extension's one offscreen document embeds the rules' sandboxed page, starts the search worker, and makes the object addresses of backup files. */
export async function ensureOffscreenDocument(): Promise<void> {
  if (creating !== undefined) return creating;
  if (await offscreenDocumentOpen()) return;
  creating ??= browser.offscreen
    .createDocument({
      url: browser.runtime.getURL(OFFSCREEN_PAGE),
      reasons: [browser.offscreen.Reason.WORKERS, browser.offscreen.Reason.IFRAME_SCRIPTING, browser.offscreen.Reason.BLOBS],
      justification: "Runs the search index in a worker and the user's rules in a sandboxed page, and makes the object address of each backup file.",
    })
    .finally(() => {
      creating = undefined;
    });
  await creating;
}
