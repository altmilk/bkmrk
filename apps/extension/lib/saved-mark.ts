import { isLive, normalizeAddress } from "@bkmrk/core";
import type { IndexedDbStore } from "@bkmrk/storage";
import { readSettings } from "@bkmrk/ui/settings";
import { browser } from "wxt/browser";
import { onOutcomeCleared, showsOutcome } from "./badge.ts";
import { SETTINGS_KEY } from "./backup.ts";

export const SAVED_MARK = { text: "✓", color: "#59636e", title: "Saved in bkmrk" };

/**
 * Marks the toolbar button on each window's active tab whose page is saved,
 * while the `savedMark` setting is on; with it off, reads no tab. Keeps nothing
 * it read. A save's outcome badge (`showBadge`) shows over the mark.
 */
export class SavedMark {
  readonly #store: () => Promise<IndexedDbStore>;
  #on: Promise<boolean> | undefined;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(store: () => Promise<IndexedDbStore>) {
    this.#store = store;
    onOutcomeCleared((tab) => (tab === undefined ? this.all() : this.tab(tab)));
  }

  on(): Promise<boolean> {
    this.#on ??= this.#store()
      .then(async (store) => readSettings((await store.db.meta.get(SETTINGS_KEY))?.value).savedMark === "on")
      .catch((error: unknown) => {
        this.#on = undefined;
        throw error;
      });
    return this.#on;
  }

  turned(on: boolean): void {
    this.#on = Promise.resolve(on);
    if (on) this.all();
    else this.#serial(() => this.#clear());
  }

  all(): void {
    this.#whileOn(async () => {
      for (const tab of await browser.tabs.query({ active: true })) if (tab.id !== undefined) await this.#show(tab.id, tab.url);
    });
  }

  tab(tab: number): void {
    this.#whileOn(() => this.#active(tab));
  }

  updated(tab: number, change: { url?: string; status?: string }): void {
    this.#whileOn(async () => {
      if (change.url !== undefined || change.status !== undefined) await this.#active(tab);
    });
  }

  async #active(tab: number): Promise<void> {
    const found = await browser.tabs.get(tab).catch(() => undefined);
    if (found?.active === true) await this.#show(tab, found.url);
  }

  async #show(tab: number, url: string | undefined): Promise<void> {
    if (showsOutcome(tab)) return;
    const address = url === undefined ? undefined : normalizeAddress(url);
    const saved = address !== undefined && (await (await this.#store()).bookmarksAt(address)).some(isLive);
    // An outcome that showed during the lookup keeps the button; the mark follows when it clears.
    if (showsOutcome(tab)) return;
    await mark(tab, saved);
  }

  async #clear(): Promise<void> {
    for (const tab of await browser.tabs.query({})) if (tab.id !== undefined && !showsOutcome(tab.id)) await mark(tab.id, false);
  }

  #whileOn(body: () => Promise<void>): void {
    this.#serial(async () => {
      if (await this.on()) await body();
    });
  }

  #serial(body: () => Promise<void>): void {
    const next = this.#queue.then(body);
    this.#queue = next.catch((error: unknown) => console.error("showing the saved mark failed:", error));
  }
}

async function mark(tab: number, saved: boolean): Promise<void> {
  const title = saved ? SAVED_MARK.title : (browser.runtime.getManifest().action?.default_title ?? "bkmrk");
  await Promise.all([
    browser.action.setBadgeText({ tabId: tab, text: saved ? SAVED_MARK.text : "" }),
    ...(saved ? [browser.action.setBadgeBackgroundColor({ tabId: tab, color: SAVED_MARK.color })] : []),
    browser.action.setTitle({ tabId: tab, title }),
  ]).catch(() => {});
}
