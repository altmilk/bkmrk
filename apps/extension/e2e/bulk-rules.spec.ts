import type { Page } from "@playwright/test";
import { expect, expectSaved, test } from "./fixtures.ts";
import {
  byAddress,
  gatedServer,
  groupBookmarks,
  historyGroups,
  makeRule,
  recipeCode,
  restartBackground,
  ruleGroups,
  runRecord,
  SAVE,
  saveRows,
  send,
  settle,
  windowOf,
} from "./rule-runs.ts";

const SITE_ACCESS = { origins: ["http://*/*", "https://*/*"] };

const ruleLines = (popup: Page) => popup.getByRole("list", { name: "Rules that ran" }).locator(".rule-text");

function siteAccessHeld(page: Page): Promise<boolean> {
  return page.evaluate((access) => (globalThis as unknown as { chrome: { permissions: { contains(access: object): Promise<boolean> } } }).chrome.permissions.contains(access), SITE_ACCESS);
}

async function openThree(context: import("@playwright/test").BrowserContext, url: (file: string) => string): Promise<{ recipe: string; article: string; plain: string }> {
  const pages = { recipe: url("details/recipe-jsonld.html"), article: url("tab-article.html"), plain: url("second.html") };
  for (const address of Object.values(pages)) await (await context.newPage()).goto(address);
  return pages;
}

async function saveTabs(page: Page, job: string): Promise<{ status: string; saved: number; done?: { group: string } }> {
  return send(page, { type: "saveTabs", window: await windowOf(page), job });
}

test.describe("save rules on bulk saves", () => {
  test.describe("with tab access a waiting save holds", () => {
    test.use({ tabsGranted: "held" });

    test("Save all tabs in the popup runs each save rule once over the new bookmarks in a group of its own, which the panel lists and undoes; a title the user edits first keeps the user's value; Undo of the save removes the bookmarks", async ({
      context,
      extensionPage,
      openPopup,
      pageServer,
      withStore,
    }) => {
      const server = await gatedServer();
      try {
        const filer = await makeRule(extensionPage, "Organize by type", recipeCode("file-by-type"), { trigger: SAVE, enabled: true });
        const tagger = await makeRule(extensionPage, "Tagger", `export default async (bookmark) => { await fetch(${JSON.stringify(server.url)}); return { addTags: ["batch"], title: "Ruled " + bookmark.title }; }`, {
          trigger: SAVE,
          enabled: true,
          network: true,
        });
        const page = await context.newPage();
        const opened = pageServer.url("article.html");
        await page.goto(opened);
        const pages = await openThree(context, pageServer.url);

        const popup = await openPopup(page);
        await expectSaved(popup);
        await expect.poll(() => server.hits()).toBe(1);
        server.release();
        await expect(ruleLines(popup)).toHaveText(["Tagger changed the title and added batch"]);
        server.hold();

        await popup.getByRole("button", { name: "More" }).click();
        await popup.getByRole("menuitem", { name: "Save all tabs" }).click();
        await popup.getByRole("button", { name: /^Save \d+ tabs/ }).click();
        await expect(popup.getByRole("status")).toHaveText("Saved 3 tabs");
        await expect(popup.getByText(/^1 already saved/)).toBeVisible();

        await expect.poll(() => server.hits()).toBeGreaterThan(1);
        const plain = (await withStore(async (store, address) => (await store.db.bookmarks.toArray()).find((row) => row.address === address)?.id, pages.plain)) as string;
        await withStore(async (store, id) => void (await store.apply([{ kind: "bookmark", type: "update", id: id as never, set: { title: "Typed by hand" } }], { actor: { type: "user" } })), plain);
        server.release();

        await expect(ruleLines(popup)).toHaveText([/^Tagger: /]);
        const groups = await ruleGroups(withStore, tagger);
        expect(groups).toHaveLength(2);
        const batch = groups[1]?.id as string;
        const ids = await withStore(async (store, addresses) => (await store.db.bookmarks.toArray()).filter((row) => addresses.includes(row.address)).map((row) => row.id as string).sort(), Object.values(pages));
        expect(await groupBookmarks(withStore, batch)).toEqual(ids);
        expect(await byAddress(withStore)).toEqual({
          [opened]: { title: "Ruled A test article", tags: ["batch"], collections: [] },
          [pages.recipe]: { title: "Ruled Weeknight Dal", tags: ["batch"], collections: [] },
          [pages.article]: { title: "Ruled Tide pools at dawn", tags: ["batch"], collections: [] },
          [pages.plain]: { title: "Typed by hand", tags: ["batch"], collections: [] },
        });
        // Without page text the bookmarks have no type, so Organize by type ran and changed nothing.
        expect(await ruleGroups(withStore, filer)).toEqual([]);
        expect(await runRecord(withStore, filer)).toMatchObject({ last: { trigger: "save", outcome: "applied", changed: 0, failed: 0 } });
        expect(await runRecord(withStore, tagger)).toMatchObject({ last: { trigger: "save", outcome: "applied", group: batch, changed: 3, failed: 0 }, failures: [] });
        expect(await saveRows(withStore)).toBe(0);

        await popup.getByRole("list", { name: "Rules that ran" }).getByRole("button", { name: "Undo" }).click();
        await expect.poll(async () => (await byAddress(withStore))[pages.article]).toEqual({ title: "Tide pools at dawn", tags: [], collections: [] });
        expect((await byAddress(withStore))[pages.plain]).toEqual({ title: "Typed by hand", tags: [], collections: [] });
        expect((await byAddress(withStore))[opened]?.tags).toEqual(["batch"]);

        await popup.getByRole("button", { name: "Undo", exact: true }).last().click();
        await expect(popup.getByRole("button", { name: "Redo" })).toBeVisible();
        await expect.poll(async () => Object.keys(await byAddress(withStore))).toEqual([opened]);
        const history = await historyGroups(extensionPage);
        expect(history.find((group) => group.id === batch)).toMatchObject({ who: { type: "rule", name: "Tagger" }, undone: true });
        expect(history.filter((group) => group.who.type === "rule" && group.who.name === "Tagger")).toHaveLength(2);
        expect(history.find((group) => group.action.type === "save" && group.action.count === 3)).toMatchObject({ undone: true });
      } finally {
        await server.close();
      }
    });

    test("a save rule that times out on every bookmark of a bulk save writes nothing and counts one failure, and the rule after it runs", async ({ context, extensionPage, pageServer, withStore }) => {
      const looper = await makeRule(extensionPage, "1 Looper", "export default () => { for (;;) {} }", { trigger: SAVE, enabled: true });
      const tagger = await makeRule(extensionPage, "2 Tagger", `export default () => ({ addTags: ["tagged"] })`, { trigger: SAVE, enabled: true });
      await openThree(context, pageServer.url);
      expect(await saveTabs(extensionPage, "timeouts")).toMatchObject({ status: "saved", saved: 3 });
      await expect.poll(async () => (await runRecord(withStore, tagger))?.last).toMatchObject({ outcome: "applied", changed: 3 });
      expect(await runRecord(withStore, looper)).toMatchObject({ failures: ["timeout"], last: { trigger: "save", outcome: "failed", changed: 0 } });
      expect(await ruleGroups(withStore, looper)).toEqual([]);
      expect(Object.values(await byAddress(withStore)).map((bookmark) => bookmark.tags)).toEqual([["tagged"], ["tagged"], ["tagged"]]);
    });

    test("a background stopped while a save rule runs over a bulk save runs the rule once more and writes one group", async ({ context, extensionPage, pageServer, stopServiceWorker, withStore }) => {
      const server = await gatedServer();
      try {
        const rule = await makeRule(extensionPage, "Gate", `export default async () => { await fetch(${JSON.stringify(server.url)}); return { addTags: ["gated"] }; }`, { trigger: SAVE, enabled: true, network: true });
        await openThree(context, pageServer.url);
        expect(await saveTabs(extensionPage, "stopped once")).toMatchObject({ status: "saved", saved: 3 });
        await expect.poll(() => server.hits()).toBeGreaterThan(0);
        expect(await withStore(async (store) => (await store.db.meta.where("key").startsWith("ruleSaveBatch:").toArray()).map((row) => row.value), null)).toMatchObject([
          { bookmarks: expect.arrayContaining([expect.any(String)]), rules: [{ rule, attempts: 1 }] },
        ]);
        const before = server.hits();
        await restartBackground(extensionPage, stopServiceWorker);
        await expect.poll(() => server.hits()).toBeGreaterThan(before);
        server.release();
        await expect.poll(async () => (await runRecord(withStore, rule))?.last).toMatchObject({ trigger: "save", outcome: "applied", changed: 3 });
        expect((await runRecord(withStore, rule))?.failures).toEqual([]);
        const groups = await ruleGroups(withStore, rule);
        expect(groups).toHaveLength(1);
        expect(await groupBookmarks(withStore, groups[0]?.id as string)).toHaveLength(3);
        expect(await saveRows(withStore)).toBe(0);
      } finally {
        await server.close();
      }
    });

    test("a background stopped twice while a save rule runs over a bulk save counts one interruption and writes nothing", async ({ context, extensionPage, pageServer, stopServiceWorker, withStore }) => {
      const server = await gatedServer();
      try {
        const rule = await makeRule(extensionPage, "Gate", `export default async () => { await fetch(${JSON.stringify(server.url)}); return { addTags: ["gated"] }; }`, { trigger: SAVE, enabled: true, network: true });
        await openThree(context, pageServer.url);
        expect(await saveTabs(extensionPage, "stopped twice")).toMatchObject({ status: "saved", saved: 3 });
        await expect.poll(() => server.hits()).toBeGreaterThan(0);
        const first = server.hits();
        await restartBackground(extensionPage, stopServiceWorker);
        await expect.poll(() => server.hits()).toBeGreaterThan(first);
        await restartBackground(extensionPage, stopServiceWorker);
        await expect.poll(async () => (await runRecord(withStore, rule))?.failures).toEqual(["interrupted"]);
        expect((await runRecord(withStore, rule))?.last).toMatchObject({ trigger: "save", outcome: "failed", message: "The browser stopped the run twice before it finished" });
        expect(await saveRows(withStore)).toBe(0);
        server.release();
        await settle();
        expect(await ruleGroups(withStore, rule)).toEqual([]);
        expect(Object.values(await byAddress(withStore)).filter((bookmark) => bookmark.tags.includes("gated"))).toEqual([]);
      } finally {
        await server.close();
      }
    });
  });

  test.describe("with tab access and access to all sites a waiting save holds", () => {
    test.use({ tabsGranted: "held", siteAccess: {} });

    test("with page text, save rules run once the read ends and the access is given up, see each page's text and details, and write a group each", async ({
      context,
      extensionPage,
      openManager,
      pageServer,
      withStore,
    }) => {
      const filer = await makeRule(extensionPage, "Organize by type", recipeCode("file-by-type"), { trigger: SAVE, enabled: true });
      const reader = await makeRule(extensionPage, "Reader", `export default (bookmark) => ({ addTags: [bookmark.text.length > 0 ? "has-text" : "no-text"] })`, { trigger: SAVE, enabled: true });
      const pages = await openThree(context, pageServer.url);
      const manager = await openManager();
      await manager.getByRole("button", { name: "Save tabs" }).click();
      const dialog = manager.getByRole("dialog", { name: "Save all tabs" });
      await dialog.getByRole("switch", { name: "With page text" }).check();
      await dialog.getByRole("button", { name: "Save" }).click();
      await expect(manager.locator(".toast .toast-text")).toHaveText(/^Saved 3 tabs\. (\d+ can't be saved\. )?Text from 3 tabs$/, { timeout: 20_000 });

      await expect.poll(async () => (await runRecord(withStore, reader))?.last).toMatchObject({ trigger: "save", outcome: "applied", changed: 3 });
      expect(await runRecord(withStore, filer)).toMatchObject({ last: { trigger: "save", outcome: "applied", changed: 2 } });
      const recipes = (await withStore(async (store) => (await store.db.collections.toArray()).find((collection) => collection.name === "Recipes" && !collection.deleted)?.id, null)) as string;
      expect(await byAddress(withStore)).toEqual({
        [pages.recipe]: { title: "Weeknight Dal", tags: ["has-text"], collections: [recipes] },
        [pages.article]: { title: "Tide pools at dawn", tags: ["has-text", "to-read"], collections: [] },
        [pages.plain]: { title: "A second article", tags: ["has-text"], collections: [] },
      });
      expect(await ruleGroups(withStore, filer)).toHaveLength(1);
      expect(await ruleGroups(withStore, reader)).toHaveLength(1);
      expect(await siteAccessHeld(extensionPage)).toBe(false);
    });
  });

  test("Save posts runs the save rules once over the saved posts, and the popup lists the run with Undo", async ({ context, extensionPage, openPopup, postServer, withStore }) => {
    const rule = await makeRule(extensionPage, "Tagger", `export default (bookmark) => ({ addTags: [bookmark.type === "post" ? "post" : "page"] })`, { trigger: SAVE, enabled: true });
    const address = postServer.serve("https://x.com/i/bookmarks", "posts/x/bookmarks.html");
    const page = await context.newPage();
    await page.goto(address);
    const popup = await openPopup(page);
    await expect(popup.getByRole("status")).toHaveText("Saved");
    await popup.getByRole("button", { name: "Save posts", exact: true }).click();
    await popup.getByRole("button", { name: "Save 12 posts" }).click();
    await expect(popup.getByRole("status")).toHaveText("Saved 12 posts");
    await expect(ruleLines(popup)).toHaveText(["Tagger: Added “post” to 12 bookmarks."]);
    const groups = await ruleGroups(withStore, rule);
    expect(groups).toHaveLength(2);
    expect(await groupBookmarks(withStore, groups[1]?.id as string)).toHaveLength(12);
    expect(await runRecord(withStore, rule)).toMatchObject({ last: { trigger: "save", outcome: "applied", group: groups[1]?.id, changed: 12 } });

    await popup.getByRole("list", { name: "Rules that ran" }).getByRole("button", { name: "Undo" }).click();
    await expect.poll(async () => Object.values(await byAddress(withStore)).filter((bookmark) => bookmark.tags.includes("post"))).toHaveLength(0);
    expect(Object.values(await byAddress(withStore))).toHaveLength(13);
  });
});
