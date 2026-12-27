import { browser, type Browser } from "wxt/browser";
import type { SessionEvent } from "./posts-protocol.ts";

/** Only bkmrk's own pages can connect to this frame with `tabs.connect`; a web page and another extension never can. */
export function servePopup(name: string, serve: (port: Browser.runtime.Port) => void): () => void {
  const listener = (port: Browser.runtime.Port) => {
    const sender = port.sender;
    if (port.name !== name) return;
    if (sender?.id !== browser.runtime.id || sender.url === undefined || !sender.url.startsWith(browser.runtime.getURL("/"))) {
      port.disconnect();
      return;
    }
    serve(port);
  };
  browser.runtime.onConnect.addListener(listener);
  return () => browser.runtime.onConnect.removeListener(listener);
}

/** A background that doesn't answer misses nothing it needs. */
export function tellBackground(event: SessionEvent): void {
  browser.runtime.sendMessage(event).catch(() => {});
}
