import { execFileSync } from "node:child_process";
import path from "node:path";
import type { Page } from "@playwright/test";
import { type ChromeApi, expect, test } from "./fixtures.ts";
import { seedLibrary } from "./library.ts";

declare const chrome: ChromeApi;

type WithStore = <A, R>(body: (store: import("@bkmrk/storage").IndexedDbStore, arg: A, bundle: typeof import("./store-bundle.ts")) => Promise<R>, arg: A) => Promise<R>;

const DAY = 24 * 60 * 60 * 1000;

async function send<T>(page: Page, message: unknown): Promise<T> {
  const reply = (await page.evaluate((message) => chrome.runtime.sendMessage(message), message)) as { ok: boolean; result?: T; error?: string };
  if (!reply.ok) throw new Error(`${(message as { type: string }).type} failed: ${reply.error}`);
  return reply.result as T;
}

async function tag(page: Page, ids: string[], tag: string): Promise<string> {
  const { done } = await send<{ done: { group: string } }>(page, { type: "bulk", ids, action: { type: "addTag", tag } });
  return done.group;
}

/**
 * Prunes the log as the background would 100 and 101 days from now. The window
 * pass measures from the pass before it, so only the second finds old groups
 * outside the window.
 */
function pruneLater(withStore: WithStore): Promise<{ groups: number; entries: number }> {
  return withStore(async (store, day, bundle) => {
    const removed = { groups: 0, entries: 0 };
    for (const ahead of [100, 101]) {
      const later = await bundle.openStore("bkmrk", { now: () => Date.now() + ahead * day });
      try {
        const done = await later.pruneLog();
        removed.groups += done.groups;
        removed.entries += done.entries;
      } finally {
        later.close();
      }
    }
    return removed;
  }, DAY);
}

const historyRows = (manager: Page) => manager.getByRole("list", { name: "Changes, newest first" }).locator(":scope > li");
const kept = (manager: Page) => manager.locator("p.kept");

test.describe("the history's retention", () => {
  test("History ends with how far back it goes, and says so when the cap dropped rule runs", async ({ withStore, extensionPage, openManager }) => {
    const { bookmarks } = await seedLibrary(withStore, { bookmarks: [0, 1, 2].map((i) => ({ address: `https://kept.example/${i}`, title: `Kept ${i}` })) });
    const manager = await openManager();
    await manager.goto(`${manager.url()}?view=history`);
    await expect(manager.locator(".title-bar")).toContainText("Keeps 90 days");
    await expect(kept(manager)).toHaveCount(0);

    const { id: rule } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name: "Stamp notes", code: "export default (b) => ({ notes: b.notes + 'x' })", permissions: [] });
    const runs: string[] = [];
    for (let run = 0; run < 2; run++) runs.push((await send<{ done: { group: string } }>(extensionPage, { type: "ruleRun", rule, ids: bookmarks })).done.group);
    const removed = await withStore(async (store, older) => {
      const total = (await store.db.logState.get("bytes"))?.value as number;
      const bytes = (await store.groupInfo(older as never))?.bytes as number;
      return store.pruneLog({ keptBytes: total - bytes });
    }, runs[0]);
    expect(removed).toEqual({ groups: 1, entries: 3 });
    expect(await send(extensionPage, { type: "undo", group: runs[0], redo: false })).toEqual({ status: "dropped" });
    await manager.reload();
    await expect(historyRows(manager).first()).toContainText("Stamp notes");
    await expect(historyRows(manager)).toHaveCount(3);
    await expect(manager.locator(".title-bar")).toContainText("Keeps 90 days");
    await expect(kept(manager)).toHaveText("Older rule runs were deleted to save space.");
  });

  test("Undo on a group the history removed since the list loaded says it's too old", async ({ withStore, extensionPage, openManager }) => {
    const { bookmarks } = await seedLibrary(withStore, { bookmarks: [0, 1].map((i) => ({ address: `https://old.example/${i}`, title: `Old ${i}` })) });
    await tag(extensionPage, bookmarks, "first");
    await tag(extensionPage, bookmarks, "second");
    const manager = await openManager();
    await manager.goto(`${manager.url()}?view=history`);
    const older = historyRows(manager).filter({ hasText: "“first”" });
    await expect(older.getByRole("button", { name: /^Undo/ })).toBeEnabled();

    await pruneLater(withStore);
    await older.getByRole("button", { name: /^Undo/ }).click();
    await expect(manager.getByRole("group", { name: "Last change" }).locator(".toast-text")).toHaveText("That change is too old to undo");
    await expect(older.getByRole("button", { name: /^Undo/ })).toBeDisabled();
    await expect(older.getByRole("button", { name: /^Undo/ })).toHaveAttribute("title", "That change is too old to undo.");
    expect((await withStore((store, id) => store.get("bookmark", id as never), bookmarks[0]))?.tags).toEqual(["first", "second"]);
  });

  test("bookmarks keep their page text after its groups go: search indexing and export read it", async ({ withStore, extensionPage }) => {
    const words = "quokka marsupial island";
    const { bookmarks } = await seedLibrary(withStore, { bookmarks: [{ address: "https://text.example/", title: "Rottnest", text: words }] });
    await tag(extensionPage, bookmarks, "first");
    const pruned = await pruneLater(withStore);
    const exported = await extensionPage.evaluate(
      () =>
        new Promise<string>((resolve, reject) => {
          const port = chrome.runtime.connect({ name: "export" });
          const parts: string[] = [];
          port.onMessage.addListener((message) => {
            const reply = message as { type: string; data?: string; done?: boolean; error?: string };
            if (reply.type !== "chunk") return reject(new Error(reply.error ?? reply.type));
            parts.push(reply.data ?? "");
            if (reply.done === true) {
              port.disconnect();
              resolve(parts.join(""));
            } else port.postMessage({ type: "next" });
          });
          port.postMessage({ type: "start", format: "json", text: true });
          port.postMessage({ type: "next" });
        }),
    );
    expect((JSON.parse(exported) as { bookmarks: { text?: string }[] }).bookmarks.map((bookmark) => bookmark.text)).toEqual([words]);
    // A write makes the index read the bookmark again, its page text included.
    await tag(extensionPage, bookmarks, "second");
    await expect.poll(async () => (await send<{ ids: string[] }>(extensionPage, { type: "search", query: "marsupial" })).ids).toEqual(bookmarks);
    // The save's group went, and its entry stayed: it holds the page text.
    expect(pruned).toEqual({ groups: 1, entries: 0 });
  });

  test("an Apply tested before the history removed a later change answers changed", async ({ withStore, extensionPage }) => {
    const { bookmarks } = await seedLibrary(withStore, { bookmarks: [{ address: "https://apply.example/", title: "Apply" }] });
    const { id: rule } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name: "Tag it", code: "export default () => ({ addTags: ['tested'] })", permissions: [] });
    const { rule: stored } = await send<{ rule: { digest: string } }>(extensionPage, { type: "rule", id: rule });
    const { token } = await send<{ token: string }>(extensionPage, { type: "ruleScope", view: { type: "all" } });
    await tag(extensionPage, bookmarks, "edited");
    await send(extensionPage, { type: "ruleCreate", name: "Another rule", code: "export default () => ({})", permissions: [] });
    await pruneLater(withStore);
    expect(await send(extensionPage, { type: "ruleApply", rule, ids: bookmarks, tested: { digest: stored.digest, token } })).toEqual({ status: "changed" });
    expect((await withStore((store, id) => store.get("bookmark", id as never), bookmarks[0]))?.tags).toEqual(["edited"]);
  });
});

test.describe("the history's disk use", () => {
  test.setTimeout(180_000);
  test("removing rule runs from the log shrinks the profile's IndexedDB directory", async ({ withStore, extensionPage, userDataDir }) => {
    const { bookmarks } = await seedLibrary(withStore, { bookmarks: Array.from({ length: 50 }, (_, i) => ({ address: `https://disk.example/${i}`, title: `Disk ${i}` })) });
    // Random notes of about 98,000 characters, which LevelDB can't compress away.
    const code = "export default () => ({ notes: Array.from({ length: 7000 }, () => Math.random().toString(36).slice(2, 16)).join('') })";
    const { id: rule } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name: "Churn notes", code, permissions: [] });
    const size = () => Number(execFileSync("du", ["-sb", path.join(userDataDir, "Default", "IndexedDB")], { encoding: "utf8" }).split("\t")[0]);
    for (let run = 0; run < 8; run++) await send(extensionPage, { type: "ruleRun", rule, ids: bookmarks });
    const grown = size();
    const { total, removed } = await withStore(async (store) => {
      const total = (await store.db.logState.get("bytes"))?.value as number;
      const newest = (await store.db.groups.orderBy("last").last())?.bytes as number;
      return { total, removed: await store.pruneLog({ keptBytes: newest }) };
    }, undefined);
    // The seed's group and seven of the eight runs; the rule's create is the user's newest group.
    expect(removed.groups).toBe(8);
    await expect.poll(size, { timeout: 60_000 }).toBeLessThan(grown / 3);
    console.log(`IndexedDB: ${grown} bytes with ${total} bytes of log, ${size()} after pruning`);
  });
});
