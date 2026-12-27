import type { Page } from "@playwright/test";
import { databaseRows, expect, holdWrites, releaseWrites, SAVED_BEFORE, test, textSaved } from "./fixtures.ts";
import { seedLibrary, type WithStore } from "./library.ts";
import { grants } from "./manifest.ts";
import { scaleBy, slowdown } from "./yardstick.ts";

interface TabsApi {
  extension: { getViews(filter: { type: "popup" }): Window[] };
  runtime: { sendMessage(message: object): Promise<unknown> };
  tabs: { query(info: object): Promise<{ id?: number; url?: string }[]> };
  scripting: { executeScript(injection: { target: { tabId: number }; func: () => unknown }): Promise<{ result?: unknown }[]> };
  permissions: { getAll(): Promise<{ permissions?: string[]; origins?: string[] }> };
}

declare const chrome: TabsApi;

interface LogRow {
  stamp: string;
  op: { id: string; type: string; set?: Record<string, unknown> };
  erased?: true;
}

async function databaseJson(page: Page): Promise<string> {
  return JSON.stringify(await databaseRows(page));
}

async function indexDrops(page: Page, words: readonly string[]): Promise<void> {
  const holds = (term: string) => page.evaluate((term) => chrome.runtime.sendMessage({ type: "searchHolds", term }), term) as Promise<{ ok: true; result: boolean }>;
  for (const word of words) await expect.poll(async () => (await holds(word)).result, { timeout: 15_000 }).toBe(false);
}

function storedText(withStore: WithStore, address: string): Promise<string | undefined> {
  return withStore(
    async (store, address) => {
      const live = (await store.bookmarksAt(address)).filter((bookmark) => !bookmark.deleted);
      return live[0] === undefined ? undefined : store.text(live[0].id);
    },
    address,
  );
}

async function textWrites(storedLog: () => Promise<unknown[]>): Promise<LogRow[]> {
  return ((await storedLog()) as LogRow[]).filter((entry) => entry.op.type === "update" && entry.op.set !== undefined && "text" in entry.op.set);
}

function pageState(page: Page): Promise<{ document: string; mutations: number }> {
  return page.evaluate(() => ({
    document: new XMLSerializer().serializeToString(document),
    mutations: (window as unknown as { mutations: number }).mutations,
  }));
}

async function open(page: Page, address: string): Promise<Page> {
  await page.goto(address);
  return page;
}

/**
 * Keeps `page`'s main thread, which the capture script runs on, busy for `ms`
 * milliseconds, then moves the page to `moveTo` if given. `done` settles when
 * the page is free again. Open the popup with `runAction` meanwhile, since
 * `openPopup` waits for the page.
 */
async function busy(page: Page, ms: number, moveTo?: string): Promise<{ done: Promise<unknown> }> {
  await page.bringToFront();
  const done = page.evaluate(([ms, moveTo]) => (window as unknown as { busy(ms: number, moveTo?: string): void }).busy(ms, moveTo), [ms, moveTo] as const);
  // The evaluation starts at once on the page's idle thread.
  await new Promise((resolve) => setTimeout(resolve, 200));
  return { done };
}

function popupStatus(page: Page): Promise<string | null | undefined> {
  return page.evaluate(() => chrome.extension.getViews({ type: "popup" })[0]?.document.querySelector("[role=status]")?.textContent);
}

function closePopup(page: Page): Promise<void> {
  return page.evaluate(() => {
    for (const popup of chrome.extension.getViews({ type: "popup" })) popup.close();
  });
}

test.describe("saving a page", () => {
  test("stores the article's readable text in a second write, without the page's navigation, sidebar, or footer, and leaves the page unchanged", async ({
    context,
    openPopup,
    pageServer,
    storedLog,
    withStore,
  }) => {
    const address = pageServer.url("capture-article.html");
    const page = await open(await context.newPage(), address);
    const before = await pageState(page);
    const popup = await openPopup(page);
    await expect(popup.getByRole("status")).toHaveText("Saved");
    await expect(textSaved(popup)).toBeVisible();

    const text = (await storedText(withStore, address)) ?? "";
    expect(text).toContain("The quokka is a small macropod about the size of a domestic cat.");
    expect(text).toContain("The study of marsupialism on the island has a long history");
    expect(text).toContain("Diet\nQuokkas browse");
    expect(text).toContain("fresh growth.\nVisitors are asked");
    for (const boilerplate of ["Navigationlinks", "Subscribe", "Sidebarpromo", "Related stories", "Footerboilerplate"]) expect(text).not.toContain(boilerplate);
    expect(text).toContain("Visitors are asked");
    expect(text).toContain("Returnedword");
    for (const hidden of ["Sheethiddenword", "Ghostword", "Ariahiddenword"]) expect(text).not.toContain(hidden);
    expect(text).not.toMatch(/[ \t]{2}|\n\n|^\s|\s$/);

    const log = (await storedLog()) as LogRow[];
    expect(log.map((entry) => entry.op.type)).toEqual(["create", "update"]);
    expect(log[0]?.op.set?.["text"]).toBe("");
    expect(Object.keys(log[1]?.op.set ?? {})).toEqual(["text"]);

    expect(await pageState(page)).toEqual(before);
  });

  test("saves a page opened through a text-fragment link at its address without the directive, with its text, and Update from page works there", async ({
    context,
    openPopup,
    pageServer,
    storedBookmarks,
    withStore,
  }) => {
    const address = pageServer.url("capture-article.html");
    const page = await open(await context.newPage(), `${address}#:~:text=quokka`);
    // Chrome removes the directive from the page's own address and keeps it in the tab's.
    expect(await page.evaluate(() => document.URL)).toBe(address);
    const popup = await openPopup(page);
    await expect(textSaved(popup)).toBeVisible();
    expect((await storedBookmarks()).map((bookmark) => bookmark.address)).toEqual([address]);
    expect(await storedText(withStore, address)).toContain("The quokka is a small macropod");
    await popup.close();

    const again = await openPopup(page);
    await expect(again.getByRole("status")).toHaveText(SAVED_BEFORE);
    await again.getByRole("button", { name: "Update from page" }).click();
    await expect(again.getByText("Updated", { exact: true })).toBeVisible();
    await again.close();

    await page.goto(address);
    await expect((await openPopup(page)).getByRole("status")).toHaveText(SAVED_BEFORE);
    expect(await storedBookmarks()).toHaveLength(1);
  });

  test("loads nothing when Readability parses the page's HTML again", async ({ context, openPopup, pageServer, withStore }) => {
    const address = pageServer.url("capture-retry.html");
    const page = await open(await context.newPage(), address);
    await page.locator("img").evaluate((image: HTMLImageElement) => image.complete || new Promise((resolve) => image.addEventListener("error", resolve)));
    expect(pageServer.requests("pixel.png?retry")).toBe(1);
    await expect(textSaved(await openPopup(page))).toBeVisible();
    // The text from inside the comment thread shows that Readability's second pass ran on the restored HTML.
    expect(await storedText(withStore, address)).toContain("turn pink in late summer: retrywordalpha.");
    expect(pageServer.requests("pixel.png?retry")).toBe(1);
  });

  test("writes the bookmark before the text, which arrives once the page is free, also after the popup closes", async ({
    context,
    extensionPage,
    pageServer,
    runAction,
    storedBookmarks,
    withStore,
  }) => {
    const address = pageServer.url("capture-busy.html");
    const page = await open(await context.newPage(), address);
    const { done } = await busy(page, 4_000);
    await runAction(page);
    await expect.poll(() => popupStatus(extensionPage)).toBe("Saved");
    expect(await storedBookmarks()).toMatchObject([{ address, title: "A page that keeps its thread busy" }]);
    expect(await storedText(withStore, address)).toBe("");
    await closePopup(extensionPage);
    await done;
    await expect.poll(() => storedText(withStore, address)).toBe("A page whose text the capture reads only once its thread is free: busybodyword.");
  });

  const nested: [string, number, number, number][] = [
    ["1,000 nested levels with 1,000,000 characters", 1000, 1, 1000],
    ["400 nested levels with 400,000 characters", 400, 1, 1000],
    ["60 nested levels of 30 paragraphs of 1,000 characters", 60, 30, 1000],
    ["390 nested levels of 40 paragraphs of 4 characters", 390, 40, 4],
  ];
  for (const [what, levels, per, size] of nested) {
    test(`saves a page of ${what} with its visible text, holding the page's thread under 750 milliseconds`, async ({ context, openPopup, pageServer, storedBookmarks, withStore }) => {
      const address = pageServer.url(`capture-nested.html?levels=${levels}&per=${per}&size=${size}`);
      const page = await open(await context.newPage(), address);
      await page.waitForTimeout(200);
      const before = await slowdown(page);
      await page.evaluate(() => Object.assign(window, { longestBlock: 0 }));
      const popup = await openPopup(page);
      await expect(popup.getByRole("status")).toHaveText("Saved");
      await expect(textSaved(popup)).toBeVisible();
      const longestBlock = await page.evaluate(() => (window as unknown as { longestBlock: number }).longestBlock);
      expect(longestBlock).toBeLessThan(750 * scaleBy(before, await slowdown(page)));
      expect((await storedBookmarks()).map((bookmark) => bookmark.address)).toEqual([address]);
      expect(await storedText(withStore, address)).toMatch(/^nestedword lorem/);
    });
  }

  test("falls back to the shown text of a page without an article", async ({ context, openPopup, pageServer, withStore }) => {
    const address = pageServer.url("capture-plain.html");
    const popup = await openPopup(await open(await context.newPage(), address));
    await expect(textSaved(popup)).toBeVisible();
    expect(await storedText(withStore, address)).toBe("Catalog\nTeapot\nSaucer\nLadle\nKettle Strainer");
  });

  test("stores a dashboard's main region without its navigation, menus, and controls", async ({ context, openPopup, pageServer, withStore }) => {
    const address = pageServer.url("fallback/dashboard.html");
    const popup = await openPopup(await open(await context.newPage(), address));
    await expect(textSaved(popup)).toBeVisible();
    const text = (await storedText(withStore, address)) ?? "";
    expect(text).toMatch(/^Overview\n/);
    expect(text).toContain("$48,210, up 12% from last month.");
    for (const chrome of ["Ledgerly", "Upgrade", "Sign out", "Export"]) expect(text).not.toContain(chrome);
  });

  test("stores the items of a page of links without its masthead and footer", async ({ context, openPopup, pageServer, withStore }) => {
    const address = pageServer.url("fallback/feed.html");
    const popup = await openPopup(await open(await context.newPage(), address));
    await expect(textSaved(popup)).toBeVisible();
    const text = (await storedText(withStore, address)) ?? "";
    expect(text).toMatch(/^1\.\nStory number 1 about building small tools that last/);
    for (const chrome of ["Linkpile", "submit", "Guidelines"]) expect(text).not.toContain(chrome);
  });

  test("stores no text for a page with fewer than three words besides its interface", async ({ context, openPopup, pageServer, withStore }) => {
    const address = pageServer.url("fallback/player.html");
    const popup = await openPopup(await open(await context.newPage(), address));
    await expect(popup.getByText("Page saved as a link")).toBeVisible();
    expect((await storedText(withStore, address)) ?? "").toBe("");
  });

  test("keeps the first 10,000 words of a longer page", async ({ context, openPopup, pageServer, withStore }) => {
    const address = pageServer.url("capture-huge.html");
    const popup = await openPopup(await open(await context.newPage(), address));
    await expect(textSaved(popup)).toBeVisible();
    const text = (await storedText(withStore, address)) ?? "";
    const words = text.split(/\s+/);
    expect(words).toHaveLength(10_000);
    expect(words.slice(0, 2)).toEqual(["w0", "w1"]);
    expect(words.at(-1)).toBe("w9999.");
  });

  test("makes text with an unpaired surrogate well-formed", async ({ context, openPopup, pageServer, withStore }) => {
    const address = pageServer.url("capture-surrogate.html");
    const popup = await openPopup(await open(await context.newPage(), address));
    await expect(textSaved(popup)).toBeVisible();
    // Chrome replaces the surrogate in the script's result too, so the unit tests cover `wellFormed` itself.
    expect(await storedText(withStore, address)).toBe("Before lone � surrogate");
  });

  const unreadable: [string, string][] = [
    ["a PDF in the built-in viewer", "capture.pdf"],
    ["a page of frames", "capture-frames.html"],
    ["a page that never finishes loading", "stall/capture-article.html"],
  ];
  for (const [what, file] of unreadable) {
    test(`saves ${what} without text and without an error`, async ({ context, openPopup, pageServer, storedLog, withStore }) => {
      test.slow();
      const address = pageServer.url(file);
      const page = await context.newPage();
      await page.goto(address, { waitUntil: file.startsWith("stall/") ? "commit" : "load" });
      const settled = async (popup: Page) => {
        await expect(popup.getByRole("status")).not.toHaveText("Saving…");
        return popup.getByRole("status").textContent();
      };
      let popup = await openPopup(page);
      // In the first second or two of a page that is still loading, Chrome
      // sometimes shows the popup no address for the tab, so it can't save.
      for (let attempt = 1; attempt < 10 && (await settled(popup)) === "Only web pages can be saved"; attempt++) {
        await popup.close();
        await page.waitForTimeout(500);
        popup = await openPopup(page);
      }
      await expect(popup.getByRole("status")).toHaveText("Saved");
      await expect(textSaved(popup)).toHaveCount(0);
      await popup.close();
      // Update from page runs a capture after the one the save started, so its answer comes after that one's end.
      const again = await openPopup(page);
      await expect(again.getByRole("status")).toHaveText(SAVED_BEFORE);
      await again.getByRole("button", { name: "Update from page" }).click();
      await expect(again.getByText("Couldn't read this page's text")).toBeVisible({ timeout: 20_000 });
      expect(await storedText(withStore, address)).toBe("");
      expect(await textWrites(storedLog)).toEqual([]);
    });
  }

  test("doesn't read the page again when the popup opens on it later; Update from page does", async ({ context, openPopup, pageServer, storedLog, withStore }) => {
    const address = pageServer.url("capture-plain.html");
    const page = await open(await context.newPage(), address);
    await expect(textSaved(await openPopup(page))).toBeVisible();
    await page.evaluate(() => document.body.append(" Laterword"));
    const again = await openPopup(page);
    await expect(again.getByRole("status")).toHaveText(SAVED_BEFORE);
    await expect(textSaved(again)).toHaveText("6 words of page text");
    // A capture would land within this time; the test's other pages take well under it.
    await again.waitForTimeout(1_500);
    expect(await textWrites(storedLog)).toHaveLength(1);
    await again.getByRole("button", { name: "Update from page" }).click();
    await expect(again.getByText("Updated", { exact: true })).toBeVisible();
    expect(await storedText(withStore, address)).toBe("Catalog\nTeapot\nSaucer\nLadle\nKettle Strainer\nLaterword");
    expect((await textWrites(storedLog)).map((entry) => [entry.op.set?.["text"], entry.erased])).toEqual([
      ["", true],
      ["Catalog\nTeapot\nSaucer\nLadle\nKettle Strainer\nLaterword", undefined],
    ]);
    expect(JSON.stringify(await databaseRows(again)).split("Saucer")).toHaveLength(2);
  });

  test("stores the saved tab's text when the user switches to another tab before the capture starts", async ({ context, extensionPage, pageServer, runAction, storedBookmarks, withStore }) => {
    const address = pageServer.url("capture-busy.html");
    const page = await open(await context.newPage(), address);
    // Opening the database waits behind the hold below, so the background opens it first.
    await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "bookmarks", ids: [] }));
    await holdWrites(extensionPage);
    await page.bringToFront();
    await runAction(page);
    await page.waitForTimeout(1_000);
    const other = await open(await context.newPage(), pageServer.url("capture-plain.html"));
    await other.bringToFront();
    await releaseWrites(extensionPage);
    await expect.poll(() => storedText(withStore, address)).toContain("busybodyword");
    expect(await storedText(withStore, address)).not.toContain("Teapot");
    expect((await storedBookmarks()).map((bookmark) => bookmark.address)).toEqual([address]);
  });

  test("stores no text when the page's address changes before the capture reads it", async ({ context, extensionPage, openPopup, pageServer, runAction, storedBookmarks, withStore }) => {
    const address = pageServer.url("capture-busy.html");
    const moved = pageServer.url("capture-moved.html");
    const page = await open(await context.newPage(), address);
    const { done } = await busy(page, 3_000, moved);
    await runAction(page);
    await expect.poll(storedBookmarks).toMatchObject([{ address }]);
    await closePopup(extensionPage);
    await done;
    await expect.poll(() => page.url()).toBe(moved);
    // Captures in one tab run in order, so the first one has ended when the second one's text arrives.
    await expect(textSaved(await openPopup(page))).toBeVisible();
    expect(await storedText(withStore, moved)).toContain("busybodyword");
    expect(await storedText(withStore, address)).toBe("");
  });

  test("loses the text and nothing else when the background stops during the capture", async ({
    context,
    extensionPage,
    openPopup,
    pageServer,
    runAction,
    stopServiceWorker,
    storedBookmarks,
    withStore,
  }) => {
    const address = pageServer.url("capture-busy.html");
    const page = await open(await context.newPage(), address);
    const { done } = await busy(page, 3_000);
    await runAction(page);
    await expect.poll(storedBookmarks).toMatchObject([{ address, deleted: false }]);
    await stopServiceWorker();
    await closePopup(extensionPage);
    await done;
    await page.evaluate(() => 0);
    expect(await storedText(withStore, address)).toBe("");
    const again = await openPopup(page);
    await expect(again.getByRole("status")).toHaveText(SAVED_BEFORE);
    await again.getByRole("button", { name: "Update from page" }).click();
    await expect(again.getByText("Updated", { exact: true })).toBeVisible();
    expect(await storedText(withStore, address)).toContain("busybodyword");
  });
});

test("search finds a word of the page text, ranked below title and tag matches", async ({ context, openManager, openPopup, pageServer, withStore }) => {
  await seedLibrary(withStore, {
    bookmarks: [
      { address: "https://example.com/tagged", title: "A tagged page", tags: ["marsupialism"], age: 2 },
      { address: "https://example.com/titled", title: "Marsupialism explained", age: 1 },
    ],
  });
  const address = pageServer.url("capture-article.html");
  await expect(textSaved(await openPopup(await open(await context.newPage(), address)))).toBeVisible();
  const manager = await openManager();
  await manager.getByRole("combobox", { name: "Search bookmarks" }).fill("marsupialism");
  await expect(manager.getByRole("row").locator(".title")).toHaveText(["Marsupialism explained", "A tagged page", "Field notes on the quokka"]);
});

test("the detail pane shows the text's length, and Remove saved text clears it from the bookmark, from search, and from the database", async ({
  context,
  extensionPage,
  openManager,
  openPopup,
  pageServer,
  storedLog,
  withStore,
}) => {
  const address = pageServer.url("capture-article.html");
  await expect(textSaved(await openPopup(await open(await context.newPage(), address)))).toBeVisible();
  const words = ((await storedText(withStore, address)) ?? "").split(/\s+/).length;
  const manager = await openManager();
  const search = manager.getByRole("combobox", { name: "Search bookmarks" });
  await search.fill("marsupialism");
  await expect(manager.getByRole("row")).toHaveCount(1);
  await manager.getByRole("row").click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  await expect(pane.getByRole("heading", { name: `Page text · ${words.toLocaleString("en-US")} words` })).toBeVisible();
  await pane.getByRole("button", { name: "Remove saved text" }).click();
  await pane.getByRole("group", { name: "Remove saved text?" }).getByRole("button", { name: "Remove" }).click();
  await expect(pane.getByText("No page text saved")).toBeVisible();
  await expect(pane.getByRole("button", { name: "Remove saved text" })).toHaveCount(0);
  expect(await storedText(withStore, address)).toBe("");
  expect((await textWrites(storedLog)).map((entry) => [entry.op.set?.["text"], entry.erased])).toEqual([
    ["", true],
    ["", undefined],
  ]);
  await search.fill("quokka");
  await expect(manager.getByRole("row").locator(".title")).toHaveText(["Field notes on the quokka"]);
  const erased = ["marsupialism", "rottnest", "settlers", "joey"];
  const stored = (await databaseJson(extensionPage)).toLowerCase();
  for (const word of erased) expect(stored).not.toContain(word);
  await indexDrops(extensionPage, erased);
  await search.fill("marsupialism");
  await expect(manager.locator(".empty-search p")).toHaveText("Nothing has marsupialism.");
});

test("a removed bookmark keeps its text for an Undo, and 30 days after the removal the text leaves the database", async ({
  context,
  extensionPage,
  openManager,
  openPopup,
  pageServer,
  serviceWorker,
  withStore,
}) => {
  const address = pageServer.url("capture-article.html");
  await expect(textSaved(await openPopup(await open(await context.newPage(), address)))).toBeVisible();
  const text = await storedText(withStore, address);
  const manager = await openManager();
  const search = manager.getByRole("combobox", { name: "Search bookmarks" });
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const bar = manager.getByRole("group", { name: "Last change" });
  const words = ["marsupialism", "rottnest", "settlers", "joey"];
  const remove = async () => {
    await search.fill("marsupialism");
    await manager.getByRole("row").click();
    await pane.getByRole("button", { name: "More", exact: true }).click();
    await pane.getByRole("menuitem", { name: "Remove" }).click();
    await expect(manager.getByRole("row")).toHaveCount(0);
  };

  await remove();
  await bar.getByRole("button", { name: "Undo" }).click();
  await expect(bar.locator(".toast-text")).toHaveText("Undid: Removed “Field notes on the quokka”");
  await expect(manager.getByRole("row").locator(".title")).toHaveText(["Field notes on the quokka"]);
  expect(await storedText(withStore, address)).toBe(text);
  await search.fill("rottnest");
  await expect(manager.getByRole("row").locator(".title")).toHaveText(["Field notes on the quokka"]);

  await remove();
  expect((await databaseJson(extensionPage)).toLowerCase()).toContain("rottnest");
  await serviceWorker.evaluate((days) => {
    const now = Date.now;
    Date.now = () => now() + days * 86_400_000;
  }, 31);
  // A write lets the background erase the text of bookmarks removed 30 days ago.
  await (await openPopup(await open(await context.newPage(), pageServer.url("article.html")))).close();
  await expect.poll(async () => JSON.stringify(await databaseRows(extensionPage)).toLowerCase().includes("rottnest")).toBe(false);
  const stored = JSON.stringify(await databaseRows(extensionPage)).toLowerCase();
  for (const word of words) expect(stored).not.toContain(word);
  await indexDrops(extensionPage, words);
});

test("the extension holds no host permissions and can't run a script in a tab the user didn't save", async ({ context, extensionPage, openPopup, pageServer }) => {
  const saved = await open(await context.newPage(), pageServer.url("article.html"));
  const other = await open(await context.newPage(), pageServer.url("second.html"));
  await expect((await openPopup(saved)).getByRole("status")).toHaveText("Saved");
  await other.bringToFront();
  const reached = await extensionPage.evaluate(async () => {
    const reached: unknown[] = [];
    for (const tab of await chrome.tabs.query({})) {
      if (tab.id === undefined) continue;
      try {
        const [injection] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => location.href });
        reached.push(injection?.result);
      } catch {
        // The browser refuses tabs the extension has no access to.
      }
    }
    return reached;
  });
  expect(reached).toEqual([saved.url()]);
  const granted = await extensionPage.evaluate(() => chrome.permissions.getAll());
  expect({ ...granted, permissions: granted.permissions?.sort() }).toEqual({ permissions: [...(grants("chrome").permissions as string[])].sort(), origins: [] });
});

interface ScriptCoverage {
  url: string;
  functions: { ranges: { count: number; startOffset: number }[] }[];
}

test.describe("with access to all sites", () => {
  test.use({ siteAccess: { rule: "export default () => ({})" } });

  test("a capture never reads the page the saved tab moved to before the capture ran, and stores no text", async ({
    context,
    extensionPage,
    openPopup,
    pageServer,
    storedBookmarks,
    withStore,
  }) => {
    // A save rule runs once the capture settles, which tells the test when to look.
    await extensionPage.evaluate(async () => {
      const api = (globalThis as unknown as { chrome: { runtime: { sendMessage(message: object): Promise<{ result: { id: string } }>; connect(info: { name: string }): { postMessage(message: object): void; onMessage: { addListener(listener: () => void): void } } } } }).chrome;
      const { result } = await api.runtime.sendMessage({ type: "ruleCreate", name: "Settled", code: `export default () => ({ addTags: ["settled"] })`, permissions: [] });
      await new Promise<void>((resolve) => {
        const port = api.runtime.connect({ name: "rule-edit" });
        port.onMessage.addListener(() => resolve());
        port.postMessage({ type: "trigger", seq: 1, id: result.id, trigger: { type: "save" }, enabled: true });
      });
    });
    const saved = pageServer.url("article.html");
    const moved = pageServer.url("capture-article.html");
    const page = await open(await context.newPage(), saved);
    await holdWrites(extensionPage);
    await openPopup(page);
    await page.goto(moved);

    const cdp = await context.newCDPSession(page);
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.startPreciseCoverage", { callCount: true, detailed: false });
    await releaseWrites(extensionPage);
    await expect.poll(async () => (await storedBookmarks()).map((row) => [row.address, row.tags])).toEqual([[saved, ["settled"]]]);
    // Taking the coverage resets its counts.
    const ran = async () => {
      const { result } = (await cdp.send("Profiler.takePreciseCoverage")) as { result: ScriptCoverage[] };
      const captures = result.filter((script) => script.url.endsWith("/capture.js"));
      return { injected: captures.length, ran: new Set(captures.flatMap((script) => script.functions.filter((fn) => (fn.ranges[0]?.count ?? 0) > 0).map((fn) => fn.ranges[0]?.startOffset))) };
    };
    const { injected, ran: unread } = await ran();
    expect(injected).toBe(1);
    expect(await storedText(withStore, saved)).toBe("");
    expect(await storedText(withStore, moved)).toBeUndefined();

    await openPopup(page);
    await expect.poll(() => storedText(withStore, moved)).toMatch(/\S/);
    const { ran: read } = await ran();
    await cdp.detach();
    // The reader returned before it read: nothing ran that a read doesn't run, and most of what a read runs didn't.
    expect(unread.size).toBeGreaterThan(0);
    expect([...unread].filter((offset) => !read.has(offset))).toEqual([]);
    expect(read.size).toBeGreaterThan(3 * unread.size);
  });
});
