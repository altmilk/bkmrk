import type { Id } from "@bkmrk/core";
import type { Page } from "@playwright/test";
import { type ChromeApi, expect, expectSaved, holdWrites, listMenu, releaseWrites, test } from "./fixtures.ts";
import { seedLibrary } from "./library.ts";

declare const chrome: ChromeApi;

const AIRSHIP_TEXT = [
  "The return of the airship",
  "Cargo zeppelins cross the Atlantic again, carrying freight at a fraction of the fuel a jet burns.",
  "Crews say the ride is quiet & slow: a crossing takes four days.",
].join("\n");

const LIBRARY = [
  { address: "https://github.com/sveltejs/svelte", title: "Svelte: cybernetically enhanced web apps", age: 5 },
  { address: "https://www.news.example.org/2026/zeppelins", title: "The return of the airship", age: 2, text: AIRSHIP_TEXT },
];

function managerUrl(extensionId: string, search = ""): string {
  return `chrome-extension://${extensionId}/manager.html${search}`;
}

function searchField(manager: Page) {
  return manager.getByRole("combobox", { name: "Search bookmarks" });
}

function paragraphs(manager: Page) {
  return manager.locator(".reader .text > p");
}

function marks(manager: Page) {
  return manager.locator(".reader .text mark");
}

function back(manager: Page, origin = "All") {
  return manager.getByRole("button", { name: `Back to ${origin}` });
}

test("Read in the detail pane opens the text at an address that names the list it came from, and Back, Forward, reload, the Back button, and Escape follow the address rules", async ({ extensionId, openManager, withStore }) => {
  const { bookmarks } = await seedLibrary(withStore, { bookmarks: LIBRARY });
  const id = bookmarks[1] as string;
  const manager = await openManager();
  const length = () => manager.evaluate(() => history.length);
  await searchField(manager).fill("zepp");
  await manager.getByRole("row", { name: /airship/ }).click();
  await expect(manager).toHaveURL(managerUrl(extensionId, `?q=zepp&id=${id}`));
  const pane = manager.getByRole("region", { name: "Bookmark" });
  await expect(pane.getByRole("heading", { name: "Page text · 35 words" })).toBeVisible();
  const start = await length();

  await pane.getByRole("link", { name: "Read" }).click();
  await expect(manager).toHaveURL(managerUrl(extensionId, `?view=read&id=${id}&q=zepp`));
  expect(await length()).toBe(start + 1);
  await expect(manager).toHaveTitle("The return of the airship – bkmrk");
  await expect(manager.getByRole("heading", { name: "The return of the airship", level: 1 })).toBeVisible();
  await expect(paragraphs(manager)).toHaveText(AIRSHIP_TEXT.split("\n"));
  const site = manager.locator(".reader .where a");
  await expect(site).toHaveText("news.example.org/2026/zeppelins");
  await expect(site).toHaveAttribute("href", "https://www.news.example.org/2026/zeppelins");
  await expect(site).toHaveAttribute("target", "_blank");
  await expect(site).toHaveAttribute("rel", "noreferrer");
  await expect(manager.locator(".reader header .meta")).toHaveText("35 words · 1 min read");
  await expect(manager.getByRole("complementary", { name: "Bookmark" }).locator("time")).toBeVisible();
  await expect(manager.locator("#sidebar")).toBeHidden();
  await expect(searchField(manager)).toHaveCount(0);
  await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(0);
  await expect(marks(manager)).toHaveText(["zeppelins"]);
  await expect(back(manager, "Results")).toHaveText(/^Back to Results\s*Esc$/);
  expect(await manager.evaluate(() => (window as unknown as { find(text: string): boolean }).find("fraction") && document.querySelector(".reader .text")?.contains(getSelection()?.anchorNode ?? null))).toBe(true);

  await manager.goBack();
  await expect(manager).toHaveURL(managerUrl(extensionId, `?q=zepp&id=${id}`));
  await expect(searchField(manager)).toHaveValue("zepp");
  await expect(manager.getByLabel("Title")).toHaveValue("The return of the airship");
  await expect(manager.getByRole("row", { name: /airship/ })).toHaveAttribute("aria-selected", "true");
  await manager.goForward();
  await expect(manager).toHaveURL(managerUrl(extensionId, `?view=read&id=${id}&q=zepp`));
  await expect(marks(manager)).toHaveText(["zeppelins"]);

  await manager.reload();
  await expect(paragraphs(manager)).toHaveText(AIRSHIP_TEXT.split("\n"));
  await expect(marks(manager)).toHaveText(["zeppelins"]);

  const reloaded = await length();
  await back(manager, "Results").click();
  await expect(manager).toHaveURL(managerUrl(extensionId, `?q=zepp&id=${id}`));
  expect(await length()).toBe(reloaded + 1);
  await expect(searchField(manager)).toHaveValue("zepp");
  await expect(manager.getByLabel("Title")).toHaveValue("The return of the airship");
  await expect(manager.getByRole("grid")).toBeFocused();
  await expect(manager.getByRole("grid")).toHaveAttribute("aria-activedescendant", `cell-${id}`);

  await manager.keyboard.press("r");
  await expect(manager).toHaveURL(managerUrl(extensionId, `?view=read&id=${id}&q=zepp`));
  await expect(paragraphs(manager)).toHaveCount(3);
  await manager.keyboard.press("Escape");
  await expect(manager).toHaveURL(managerUrl(extensionId, `?q=zepp&id=${id}`));
  await expect(manager.getByRole("grid")).toBeFocused();

  await manager.getByLabel("Title").focus();
  await manager.keyboard.press("End");
  await manager.keyboard.press("r");
  await expect(manager.getByLabel("Title")).toHaveValue("The return of the airshipr");
  await expect(manager).toHaveURL(managerUrl(extensionId, `?q=zepp&id=${id}`));
  await manager.getByLabel("Title").press("Backspace");
  await manager.getByLabel("Title").blur();

  await manager.locator(".key-footer button", { hasText: "Keys" }).click();
  await expect(manager.getByRole("dialog", { name: "Keys" }).getByRole("region", { name: "Bookmark" })).toContainText(/Read\s*R/);
});

test("a reader's address opened cold in a new tab shows the list it names behind Back, with its view, search, and sort", async ({ context, extensionId, withStore }) => {
  const { bookmarks } = await seedLibrary(withStore, {
    bookmarks: [
      { address: "https://example.com/older", title: "Older zeppelin notes", tags: ["air"], age: 3, text: "A zeppelin is a rigid airship." },
      { address: "https://example.com/newer", title: "Newer zeppelin notes", tags: ["air"], age: 1, text: "Zeppelins fly again." },
      { address: "https://example.com/other", title: "Other", age: 2, text: "Nothing about airships." },
    ],
  });
  const id = bookmarks[0] as string;
  const address = managerUrl(extensionId, `?view=read&id=${id}&tag=air&q=zeppelin&sort=oldest`);
  const manager = await context.newPage();
  await manager.goto(address);
  await expect(marks(manager)).toHaveText(["zeppelin"]);
  await expect(manager).toHaveURL(address);
  await back(manager, "Results").click();
  await expect(manager).toHaveURL(managerUrl(extensionId, `?tag=air&q=zeppelin&sort=oldest&id=${id}`));
  await expect(searchField(manager)).toHaveValue("zeppelin");
  await expect(manager.getByRole("row")).toHaveText([/Older zeppelin notes/, /Newer zeppelin notes/]);

  await manager.goto(managerUrl(extensionId, `?view=read&id=${id}&from=starred`));
  await expect(paragraphs(manager)).toHaveText(["A zeppelin is a rigid airship."]);
  await expect(marks(manager)).toHaveCount(0);
  await expect(manager.getByRole("group", { name: "Find" })).toHaveCount(0);
  await back(manager, "Starred").click();
  await expect(manager).toHaveURL(managerUrl(extensionId, `?view=starred&id=${id}`));
});

test("a reader opened at its address or reloaded keeps the keyboard in its text, and its Back focuses the row once the list arrives", async ({ extensionId, extensionPage, openManager, withStore }) => {
  const long = Array.from({ length: 300 }, (_, i) => `Line ${i} of the text`);
  const { bookmarks } = await seedLibrary(withStore, {
    bookmarks: [
      { address: "https://example.com/newer", title: "Newer", text: "Other text" },
      { address: "https://example.com/long", title: "Long read", age: 1, text: long.join("\n") },
    ],
  });
  const id = bookmarks[1] as string;
  const manager = await openManager();
  const scroller = manager.locator(".reader .scroll");
  const scrolled = () => scroller.evaluate((element) => element.scrollTop);
  const address = managerUrl(extensionId, `?view=read&id=${id}`);
  await manager.goto(address);
  await expect(paragraphs(manager)).toHaveCount(300);
  await expect(scroller).toBeFocused();
  await manager.keyboard.press("PageDown");
  await expect.poll(scrolled).toBeGreaterThan(0);
  const paged = await scrolled();
  await manager.keyboard.press("Space");
  await expect.poll(scrolled).toBeGreaterThan(paged);
  await expect(manager).toHaveURL(address);
  await expect(marks(manager)).toHaveCount(0);

  await manager.reload();
  await expect(paragraphs(manager)).toHaveCount(300);
  await expect(scroller).toBeFocused();
  await manager.keyboard.press("ArrowDown");
  await expect.poll(scrolled).toBeGreaterThan(0);
  await manager.keyboard.press("Escape");
  await expect(manager).toHaveURL(managerUrl(extensionId, `?id=${id}`));
  await expect(manager.getByRole("grid")).toBeFocused();
  await expect(manager.getByRole("grid")).toHaveAttribute("aria-activedescendant", `cell-${id}`);

  await holdWrites(extensionPage, ["bookmarks", "changes", "log"]);
  await manager.goto(address);
  await expect(manager.locator(".reader .loading")).toHaveText("Loading…");
  await back(manager).click();
  await expect(manager).toHaveURL(managerUrl(extensionId, `?id=${id}`));
  await releaseWrites(extensionPage);
  await expect(manager.getByRole("grid")).toBeFocused();
  await expect(manager.getByRole("grid")).toHaveAttribute("aria-activedescendant", `cell-${id}`);
  await manager.keyboard.press("ArrowUp");
  await expect(manager.getByRole("grid")).toHaveAttribute("aria-activedescendant", `cell-${bookmarks[0]}`);
});

test("Back from the reader focuses the list at the selected row, or the search field when no list shows", async ({ extensionId, openManager, withStore }) => {
  const { bookmarks } = await seedLibrary(withStore, { bookmarks: LIBRARY });
  const [svelte, airship] = bookmarks as [string, string];
  const manager = await openManager();
  const grid = manager.getByRole("grid");
  await manager.getByRole("row", { name: /airship/ }).click();
  await manager.getByRole("region", { name: "Bookmark" }).getByRole("link", { name: "Read" }).click();
  await expect(paragraphs(manager)).toHaveCount(3);
  await manager.goBack();
  await expect(manager).toHaveURL(managerUrl(extensionId, `?id=${airship}`));
  await expect(grid).toBeFocused();
  await expect(grid).toHaveAttribute("aria-activedescendant", `cell-${airship}`);
  await manager.keyboard.press("ArrowDown");
  await expect(grid).toHaveAttribute("aria-activedescendant", `cell-${svelte}`);

  await manager.getByRole("row", { name: /airship/ }).click();
  await searchField(manager).fill("nothingmatches");
  await expect(manager.locator(".list .empty-search h2")).toHaveText("No matches");
  await manager.getByRole("region", { name: "Bookmark" }).getByRole("link", { name: "Read" }).click();
  await expect(paragraphs(manager)).toHaveCount(3);
  await manager.goBack();
  await expect(manager).toHaveURL(managerUrl(extensionId, `?q=nothingmatches&id=${airship}`));
  await expect(grid).toBeFocused();
});

test("the Back button and the browser's Back from the reader show the list at the scroll position it had", async ({ openManager, withStore }) => {
  const library = Array.from({ length: 80 }, (_, i) => ({ address: `https://example.com/${i}`, title: `Bookmark ${String(i).padStart(2, "0")}`, age: i, text: `Text of bookmark ${i}` }));
  await seedLibrary(withStore, { bookmarks: library });
  const manager = await openManager();
  const grid = manager.getByRole("grid");
  await expect(grid.getByRole("row").first()).toContainText("Bookmark 00");
  await grid.evaluate((element) => (element.scrollTop = element.scrollHeight / 2 + 7));
  const top = await grid.evaluate((element) => element.scrollTop);
  const row = grid.getByRole("row", { name: /Bookmark 42/ });
  await row.click();
  await expect(row).toHaveAttribute("aria-selected", "true");
  expect(await grid.evaluate((element) => element.scrollTop)).toBe(top);

  await manager.keyboard.press("r");
  await expect(paragraphs(manager)).toHaveText(["Text of bookmark 42"]);
  await back(manager).click();
  await expect(grid).toBeFocused();
  expect(await grid.evaluate((element) => element.scrollTop)).toBe(top);

  await manager.keyboard.press("r");
  await expect(paragraphs(manager)).toHaveText(["Text of bookmark 42"]);
  await manager.goBack();
  await expect(grid).toBeFocused();
  expect(await grid.evaluate((element) => element.scrollTop)).toBe(top);
});

test("R and Shift+R read the selected bookmark, and neither does while a menu is open", async ({ extensionId, openManager, withStore }) => {
  const { bookmarks } = await seedLibrary(withStore, { bookmarks: [{ ...(LIBRARY[1] as (typeof LIBRARY)[number]), tags: ["air"] }] });
  const id = bookmarks[0] as string;
  const manager = await openManager();
  const listed = managerUrl(extensionId, `?id=${id}`);
  const read = managerUrl(extensionId, `?view=read&id=${id}`);
  await manager.getByRole("row", { name: /airship/ }).click();
  await expect(manager).toHaveURL(listed);

  await listMenu(manager, "Run rule…");
  await expect(manager.getByRole("menuitem").first()).toBeFocused();
  await manager.keyboard.press("r");
  await manager.keyboard.press("Shift+R");
  await expect(manager.getByRole("menu")).toBeVisible();
  await manager.keyboard.press("Escape");
  await expect(manager.getByRole("menu")).toHaveCount(0);

  const tag = manager.getByRole("treeitem").filter({ has: manager.locator(".label", { hasText: /^air$/ }) });
  await tag.focus();
  await manager.keyboard.press("Shift+F10");
  await expect(manager.getByRole("menuitem").first()).toBeFocused();
  await manager.keyboard.press("r");
  await expect(manager.getByRole("menu")).toBeVisible();
  await expect(manager).toHaveURL(listed);
  await manager.keyboard.press("Escape");

  await manager.getByRole("grid").focus();
  await manager.keyboard.press("Shift+R");
  await expect(manager).toHaveURL(read);
  await manager.keyboard.press("Escape");
  await expect(manager).toHaveURL(listed);
  await manager.keyboard.press("R");
  await expect(manager).toHaveURL(read);
});

test("a saved time past what a Date holds shows no date in the list, the pane, the reader, and the popup", async ({ context, openManager, openPopup, pageServer, withStore }) => {
  const address = pageServer.url("capture-article.html");
  // `createdAt` takes any safe integer; a merge from another device can bring one past 8.64e15.
  const age = -100_000_000;
  const { bookmarks } = await seedLibrary(withStore, { bookmarks: [{ address, title: "From the far future", age, text: "Words of the far future" }] });
  const id = bookmarks[0] as string;
  const [stored] = await withStore(async (store, id) => (await store.getMany("bookmark", [id as Id])).map((bookmark) => bookmark?.createdAt), id);
  expect(stored).toBeGreaterThan(8.64e15);
  expect(Number.isSafeInteger(stored)).toBe(true);

  const manager = await openManager();
  const row = manager.getByRole("row", { name: /far future/ });
  await expect(row.locator(".date")).toHaveText("");
  await row.click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const saved = pane.locator(".property", { has: manager.locator("dt", { hasText: /^Saved$/ }) });
  await expect(saved.locator("dd")).toHaveText(/^\s*$/);
  await expect(saved.locator("time")).toHaveCount(0);
  await pane.getByRole("link", { name: "Read" }).click();
  await expect(paragraphs(manager)).toHaveText(["Words of the far future"]);
  const margin = manager.getByRole("complementary", { name: "Bookmark" });
  await expect(margin.locator(".saved p")).toHaveCount(0);
  await expect(margin.locator("time")).toHaveCount(0);
  await expect(manager.locator(".reader header .meta")).toHaveText("5 words · 1 min read");

  const page = await context.newPage();
  await page.goto(address);
  const popup = await openPopup(page);
  await expect(popup.getByRole("status")).toHaveText("Already saved");
});

test("Forward into another bookmark's reader names the page by that bookmark once its text arrives", async ({ extensionId, extensionPage, openManager, withStore }) => {
  const { bookmarks } = await seedLibrary(withStore, { bookmarks: [{ ...(LIBRARY[0] as (typeof LIBRARY)[number]), text: "Svelte compiles components." }, LIBRARY[1] as (typeof LIBRARY)[number]] });
  const [svelte, airship] = bookmarks as [string, string];
  const manager = await openManager();
  const readIn = async (name: RegExp) => {
    await manager.getByRole("row", { name }).click();
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("link", { name: "Read" }).click();
  };
  await readIn(/airship/);
  await expect(manager).toHaveTitle("The return of the airship – bkmrk");
  await back(manager).click();
  await readIn(/Svelte/);
  await expect(manager).toHaveTitle("Svelte: cybernetically enhanced web apps – bkmrk");
  for (let i = 0; i < 3; i++) await manager.goBack();
  await expect(manager).toHaveURL(managerUrl(extensionId, `?view=read&id=${airship}`));
  await expect(manager).toHaveTitle("The return of the airship – bkmrk");

  await holdWrites(extensionPage);
  for (let i = 0; i < 3; i++) await manager.goForward();
  await expect(manager).toHaveURL(managerUrl(extensionId, `?view=read&id=${svelte}`));
  await expect(manager.locator(".reader .loading")).toHaveText("Loading…");
  await expect(manager).toHaveTitle("bkmrk");
  await releaseWrites(extensionPage);
  await expect(paragraphs(manager)).toHaveText(["Svelte compiles components."]);
  await expect(manager).toHaveTitle("Svelte: cybernetically enhanced web apps – bkmrk");
});

test("a bookmark without text has no Read, and its reader and a missing bookmark's show one line", async ({ extensionId, openManager, withStore }) => {
  const { bookmarks } = await seedLibrary(withStore, { bookmarks: LIBRARY });
  const manager = await openManager();
  await manager.getByRole("row", { name: /Svelte/ }).click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  await expect(pane.getByRole("heading", { name: "Page text", exact: true })).toBeVisible();
  await expect(pane.getByText("No page text saved")).toBeVisible();
  await expect(pane.getByRole("link", { name: "Read" })).toHaveCount(0);

  await manager.goto(managerUrl(extensionId, `?view=read&id=${bookmarks[0]}`));
  await expect(manager.getByRole("heading", { name: "Svelte: cybernetically enhanced web apps", level: 1 })).toBeVisible();
  await expect(manager.locator(".reader .text")).toHaveText(/^\s*No saved text\s*This bookmark has no saved text\.\s*Open the page\s*$/);
  await expect(manager.locator(".reader .text").getByRole("link", { name: "Open the page" })).toHaveAttribute("href", "https://github.com/sveltejs/svelte");
  await manager.goto(managerUrl(extensionId, "?view=read&id=nonsense"));
  await expect(manager.locator(".reader .scroll")).toHaveText(/^\s*Bookmark not found\s*It may have been removed\.\s*Open Removed\s*$/);
  await expect(manager).toHaveTitle("bkmrk");
  await back(manager).click();
  await expect(manager).toHaveURL(managerUrl(extensionId, "?id=nonsense"));
  await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveText(/Bookmark not found/);
  await manager.goBack();
  await manager.locator(".reader .scroll").getByRole("button", { name: "Open Removed" }).click();
  await expect(manager).toHaveURL(managerUrl(extensionId, "?view=removed"));
});

test("hostile text and titles render as text, inject no element, and wrap inside the column", async ({ extensionId, openManager, withStore }) => {
  const lines = [
    "<script>window.injected = 1</script>",
    '<img src="x" onerror="window.injected = 2"><iframe src="https://example.com"></iframe>',
    "&amp; &lt;b&gt; &#x3C;i&#x3E; &nbsp; {@html '<b>bold</b>'} <!-- comment -->",
    "‮gnirts desrever‬, ⁦isolated⁩, and a mark‏.",
    "x".repeat(5_000),
  ];
  const title = "<b>Bold</b> &amp; ‮title";
  const { bookmarks } = await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/hostile", title, text: lines.join("\n") }] });
  const manager = await openManager();
  await manager.goto(managerUrl(extensionId, `?view=read&id=${bookmarks[0]}`));
  await expect(paragraphs(manager)).toHaveText(lines);
  await expect(manager.locator(".reader h1")).toHaveText(title);
  const found = await manager.evaluate(() => {
    const scroll = document.querySelector(".reader .scroll") as HTMLElement;
    const tags = (selector: string) => [...new Set([...(document.querySelector(selector) as HTMLElement).querySelectorAll("*")].map((element) => element.tagName))].sort();
    return {
      text: tags(".reader .text"),
      head: tags(".reader .head"),
      injected: (window as { injected?: unknown }).injected,
      overflow: scroll.scrollWidth - scroll.clientWidth,
    };
  });
  expect(found.text).toEqual(["P"]);
  expect(found.head).toEqual(["H1", "HEADER", "P"]);
  expect(found.injected).toBeUndefined();
  expect(found.overflow).toBeLessThanOrEqual(0);
});

test("the list's search marks its words in the text and scrolls the first into view", async ({ openManager, withStore }) => {
  const filler = Array.from({ length: 300 }, (_, i) => `Paragraph ${i} of ordinary filler text about weather and tides.`);
  const text = [...filler, "Cargo zeppelins cross the Atlantic again.", "Atlantis is a myth; zeppelin is a word too."].join("\n");
  await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/long", title: "Long read", text }] });
  const manager = await openManager();
  await searchField(manager).fill("zeppelins atl");
  await manager.getByRole("row", { name: /Long read/ }).click();
  await manager.getByRole("region", { name: "Bookmark" }).getByRole("link", { name: "Read" }).click();
  await expect(marks(manager)).toHaveText(["zeppelins", "Atlantic", "Atlantis"]);
  await expect(marks(manager).first()).toBeInViewport();
  expect(await manager.locator(".reader .scroll").evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(await marks(manager).evaluateAll((elements) => elements.every((mark) => mark.childNodes.length === 1 && mark.firstChild?.nodeType === Node.TEXT_NODE))).toBe(true);
});

test("the reader marks only words the search matches, a saved search's stored words included", async ({ extensionId, extensionPage, openManager, withStore }) => {
  const { bookmarks } = await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/kites", title: "Kites", text: "kite red greenery xylophone" }] });
  const id = bookmarks[0] as string;
  const manager = await openManager();
  const read = async (search: string) => {
    await manager.goto(managerUrl(extensionId, `?q=${encodeURIComponent(search)}&id=${id}`));
    await expect(manager.getByRole("row", { name: /Kites/ })).toHaveCount(1);
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("link", { name: "Read" }).click();
    await expect(paragraphs(manager)).toHaveCount(1);
  };
  await read("kit (red OR green) ,");
  await expect(marks(manager)).toHaveText(["kite", "red"]);
  await read("kite (red OR green)");
  await expect(marks(manager)).toHaveText(["kite", "red", "greenery"]);

  const {
    result: { id: saved },
  } = (await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "saveSearch", name: "Red", query: "red -blue", view: { type: "all" } }))) as { result: { id: string } };
  await manager.goto(managerUrl(extensionId, `?view=saved&f=${saved}&q=kit&id=${id}`));
  await expect(manager.getByRole("row", { name: /Kites/ })).toHaveCount(1);
  await manager.getByRole("region", { name: "Bookmark" }).getByRole("link", { name: "Read" }).click();
  await expect(manager).toHaveURL(managerUrl(extensionId, `?view=read&id=${id}&from=saved&f=${saved}&q=kit`));
  await expect(marks(manager)).toHaveText(["kite", "red"]);
  await manager.reload();
  await expect(marks(manager)).toHaveText(["kite", "red"]);
});

test("text removed while the reader shows it leaves one line, and a title written meanwhile names the page", async ({ context, extensionId, openManager, withStore }) => {
  const { bookmarks } = await seedLibrary(withStore, { bookmarks: LIBRARY });
  const id = bookmarks[1] as string;
  const manager = await openManager();
  await manager.goto(managerUrl(extensionId, `?view=read&id=${id}`));
  await expect(paragraphs(manager)).toHaveCount(3);

  const other = await context.newPage();
  await other.goto(managerUrl(extensionId, `?id=${id}`));
  await other.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Remove saved text" }).click();
  await other.getByRole("region", { name: "Bookmark" }).getByRole("group", { name: "Remove saved text?" }).getByRole("button", { name: "Remove" }).click();
  await expect(manager.locator(".reader .text")).toHaveText(/This bookmark has no saved text\./);

  await other.getByLabel("Title").fill("Airships, again");
  await other.getByLabel("Title").press("Enter");
  await expect(manager).toHaveTitle("Airships, again – bkmrk");
});

test("the reader shows a page the popup saved, one paragraph per line of its stored text, and the text Update from page reads again", async ({ context, extensionId, openManager, openPopup, pageServer, withStore }) => {
  const address = pageServer.url("capture-article.html");
  const page = await context.newPage();
  await page.goto(address);
  await expectSaved(await openPopup(page));
  const [found] = await withStore(async (store, address) => {
    const [bookmark] = (await store.bookmarksAt(address)).filter((item) => !item.deleted);
    return bookmark === undefined ? [] : [{ id: bookmark.id, text: (await store.text(bookmark.id)) ?? "" }];
  }, address);
  expect(found?.text).toContain("\nDiet\n");
  const manager = await openManager();
  await manager.goto(managerUrl(extensionId, `?view=read&id=${found?.id}`));
  await expect(paragraphs(manager)).toHaveText((found?.text ?? "").split("\n"));
  await expect(paragraphs(manager).filter({ hasText: /^Diet$/ })).toHaveCount(1);

  await page.evaluate(() => {
    const added = document.createElement("p");
    added.textContent = "Laterword closes the article after the save.";
    document.querySelector("article")?.append(added);
  });
  const again = await openPopup(page);
  await again.getByRole("button", { name: "Update from page" }).click();
  await expect(again.getByText("Updated")).toBeVisible();
  await expect(paragraphs(manager).last()).toHaveText("Laterword closes the article after the save.");
});

test("100,000 characters of text render, as one line and as many, in no longer a task than building their paragraphs takes", async ({ extensionId, openManager, withStore }) => {
  test.setTimeout(180_000);
  const words = Array.from({ length: 10_000 }, (_, i) => `lorem${String(i % 10_000).padStart(4, "0")}`);
  const oneLine = words.join(" ");
  const manyLines = Array.from({ length: 1_000 }, (_, i) => words.slice(i * 10, i * 10 + 10).join(" ")).join("\n");
  expect(oneLine.length).toBe(99_999);
  const { bookmarks } = await seedLibrary(withStore, {
    bookmarks: [
      { address: "https://example.com/one-line", title: "One line", text: oneLine },
      { address: "https://example.com/many-lines", title: "Many lines", text: manyLines },
    ],
  });
  const manager = await openManager();
  const measure = async (id: string, query: string, paragraphCount: number, markCount: number) => {
    await manager.goto(managerUrl(extensionId, `?id=${id}${query === "" ? "" : `&q=${query}`}`));
    const read = manager.getByRole("region", { name: "Bookmark" }).getByRole("link", { name: "Read" });
    await expect(read).toBeVisible();
    await manager.evaluate(() => {
      const state = { longest: 0, start: performance.now() };
      (window as { readerTiming?: typeof state }).readerTiming = state;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) state.longest = Math.max(state.longest, entry.duration);
      }).observe({ type: "longtask" });
    });
    await read.click();
    await expect(paragraphs(manager)).toHaveCount(paragraphCount);
    await expect(marks(manager)).toHaveCount(markCount);
    const shown = await manager.evaluate(
      () =>
        new Promise<{ longest: number; shown: number }>((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              const state = (window as { readerTiming?: { longest: number; start: number } }).readerTiming as { longest: number; start: number };
              resolve({ longest: state.longest, shown: performance.now() - state.start });
            }),
          ),
        ),
    );
    // The yardstick: the longest task while the same text is built and drawn again beside the reader, which measures this machine's speed.
    const text = manager.locator(".reader .text");
    await expect(text).toBeVisible();
    const yardstick = await text.evaluate(async (shownText: HTMLElement) => {
      const head = shownText.parentElement?.querySelector(":scope > .head") ?? null;
      const parts = [...shownText.querySelectorAll(":scope > p")].map((paragraph) =>
        [...paragraph.childNodes].flatMap((node): ({ mark: string } | { text: string })[] => (node.nodeName === "MARK" ? [{ mark: node.textContent ?? "" }] : node.nodeType === Node.TEXT_NODE ? [{ text: node.textContent ?? "" }] : [])),
      );
      let longest = 0;
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) longest = Math.max(longest, entry.duration);
      });
      observer.observe({ type: "longtask" });
      const copy = await new Promise<HTMLElement>((resolve) =>
        setTimeout(() => {
          const copy = shownText.cloneNode(false) as HTMLElement;
          if (head !== null) copy.append(head.cloneNode(true));
          shownText.after(copy);
          for (const pieces of parts) {
            const paragraph = document.createElement("p");
            paragraph.dir = "auto";
            copy.append(paragraph);
            paragraph.replaceChildren(
              ...pieces.map((piece) => {
                if (!("mark" in piece)) return document.createTextNode(piece.text);
                const mark = document.createElement("mark");
                mark.textContent = piece.mark;
                return mark;
              }),
            );
          }
          resolve(copy);
        }),
      );
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await new Promise((resolve) => setTimeout(resolve));
      for (const entry of observer.takeRecords()) longest = Math.max(longest, entry.duration);
      observer.disconnect();
      copy.remove();
      return longest;
    });
    return { ...shown, yardstick };
  };
  // The fastest of three reads and of three yardsticks, taken in turns, so a pause of the machine during one counts for neither.
  const fastest = async (id: string, query: string, paragraphCount: number, markCount: number) => {
    const runs = [];
    for (let i = 0; i < 3; i++) runs.push(await measure(id, query, paragraphCount, markCount));
    return { longest: Math.min(...runs.map((run) => run.longest)), shown: Math.min(...runs.map((run) => run.shown)), yardstick: Math.min(...runs.map((run) => run.yardstick)) };
  };
  const results = {
    oneLine: await fastest(bookmarks[0] as string, "", 1, 0),
    manyLines: await fastest(bookmarks[1] as string, "", 1_000, 0),
    oneLineMarked: await fastest(bookmarks[0] as string, "lorem", 1, 10_000),
  };
  await expect(manager.getByRole("group", { name: "Find" }).getByRole("status")).toHaveText("1 of 10,000");
  test.info().annotations.push({ type: "timing", description: JSON.stringify(results) });
  console.log("reader timing (ms)", JSON.stringify(results));
  // The browser reports tasks of 50 ms and longer, so a yardstick of none counts as 50 ms.
  for (const { longest, yardstick } of Object.values(results)) expect(longest).toBeLessThan(2.5 * Math.max(yardstick, 50));
});

test("the find control counts the search's matches and moves between them with its arrows, J, and K, and leaves Ctrl+F to the browser", async ({ extensionId, openManager, withStore }) => {
  const filler = Array.from({ length: 200 }, (_, i) => `Paragraph ${i} of filler about weather.`);
  const text = ["A rollback journal comes first.", ...filler.slice(0, 100), "The second rollback sits in the middle.", ...filler.slice(100), "The last rollback ends it."].join("\n");
  const { bookmarks } = await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/wal", title: "Write-ahead logging", text }] });
  const manager = await openManager();
  await manager.goto(managerUrl(extensionId, `?view=read&id=${bookmarks[0]}&q=rollback`));
  const find = manager.getByRole("group", { name: "Find" });
  await expect(find).toContainText("rollback");
  await expect(find.getByRole("status")).toHaveText("1 of 3");
  const current = manager.locator(".reader .text mark.current");
  await expect(current).toHaveCount(1);
  await expect(current).toBeInViewport();
  const currentParagraph = () => current.evaluate((mark) => mark.parentElement?.textContent);

  await find.getByRole("button", { name: "Next match" }).click();
  await expect(find.getByRole("status")).toHaveText("2 of 3");
  expect(await currentParagraph()).toBe("The second rollback sits in the middle.");
  await expect(current).toBeInViewport();

  await manager.locator(".reader .scroll").focus();
  await manager.keyboard.press("j");
  await expect(find.getByRole("status")).toHaveText("3 of 3");
  expect(await currentParagraph()).toBe("The last rollback ends it.");
  await expect(current).toBeInViewport();
  await manager.keyboard.press("j");
  await expect(find.getByRole("status")).toHaveText("1 of 3");
  await manager.keyboard.press("k");
  await expect(find.getByRole("status")).toHaveText("3 of 3");
  await find.getByRole("button", { name: "Previous match" }).click();
  await expect(find.getByRole("status")).toHaveText("2 of 3");
  await expect(find.getByRole("button", { name: "Next match" })).toHaveAttribute("aria-keyshortcuts", "J");

  const prevented = await manager.evaluate(() => {
    const seen: boolean[] = [];
    const listen = (event: KeyboardEvent) => seen.push(event.defaultPrevented);
    window.addEventListener("keydown", listen);
    for (const init of [{ key: "f", code: "KeyF", ctrlKey: true }, { key: "f", code: "KeyF", metaKey: true }, { key: "F3", code: "F3" }]) {
      document.querySelector(".reader .scroll")?.dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true }));
    }
    window.removeEventListener("keydown", listen);
    return seen;
  });
  expect(prevented).toEqual([false, false, false]);

  await manager.goto(managerUrl(extensionId, `?view=read&id=${bookmarks[0]}&q=${encodeURIComponent("weather OR kestrel")}`));
  await expect(find.getByRole("status")).toHaveText("1 of 200");
  await manager.goto(managerUrl(extensionId, `?view=read&id=${bookmarks[0]}&q=logging`));
  await expect(find.getByRole("status")).toHaveText("1 of 1");
  await expect(manager.locator(".reader header h1 mark")).toHaveText(["logging"]);
  await manager.goto(managerUrl(extensionId, `?view=read&id=${bookmarks[0]}&q=kestrel`));
  await expect(find.getByRole("status")).toHaveText("No matches");
  await expect(find.getByRole("button", { name: "Next match" })).toBeDisabled();
});

test("the reader marks the search's words in a post's and a recipe's own text and counts them, and a recipe's page text follows under Page text", async ({ extensionId, openManager, withStore }) => {
  const post = "https://x.com/wren/status/20";
  const postText = "just setting up my twttr";
  const { bookmarks } = await seedLibrary(withStore, {
    bookmarks: [
      { address: post, title: "wren on X", text: postText, details: { type: "post", site: "x", author: { name: "wren", handle: "wren" }, text: postText, published: Date.now(), permalink: post } },
      {
        address: "https://cooking.example/lentil-soup",
        title: "Lentil soup",
        age: 1,
        text: "A pot of lentils feeds a crowd.",
        details: { type: "recipe", name: "Lentil soup", ingredients: ["2 cups lentils", "1 onion"], steps: ["Rinse the lentils.", "Simmer for 30 minutes."] },
      },
    ],
  });
  const manager = await openManager();
  const find = manager.getByRole("group", { name: "Find" });

  await manager.goto(managerUrl(extensionId, `?view=read&id=${bookmarks[0]}&q=twttr`));
  await expect(manager.locator(".reader header .body")).toHaveText(postText);
  await expect(manager.locator(".reader header .body mark")).toHaveText(["twttr"]);
  await expect(find.getByRole("status")).toHaveText("1 of 1");
  await expect(paragraphs(manager)).toHaveCount(0);
  await expect(manager.locator(".reader .text").getByRole("heading", { name: "Page text" })).toHaveCount(0);

  await manager.goto(managerUrl(extensionId, `?view=read&id=${bookmarks[1]}&q=lentils`));
  await expect(manager.locator(".reader mark")).toHaveText(["lentils", "lentils", "lentils"]);
  await expect(manager.locator(".reader header.recipe .ingredients mark")).toHaveCount(1);
  await expect(manager.locator(".reader header.recipe .steps mark")).toHaveCount(1);
  await expect(find.getByRole("status")).toHaveText("1 of 3");
  await expect(manager.locator(".reader .ingredients mark.current")).toHaveCount(1);
  await find.getByRole("button", { name: "Next match" }).click();
  await expect(find.getByRole("status")).toHaveText("2 of 3");
  await expect(manager.locator(".reader .steps mark.current")).toHaveCount(1);
  await find.getByRole("button", { name: "Next match" }).click();
  await expect(manager.locator(".reader .text mark.current")).toHaveCount(1);
  await expect(manager.locator(".reader .text").getByRole("heading", { name: "Page text", level: 2 })).toBeVisible();
  await expect(paragraphs(manager)).toHaveText(["A pot of lentils feeds a crowd."]);
});

test("Serif sets the title and text in Newsreader, which loads only then, from the extension, keeps the reading position, survives a reload, and is the Settings choice both ways", async ({ context, extensionId, openManager, withStore }) => {
  const long = Array.from({ length: 200 }, (_, i) => `Paragraph ${i} holds a sentence long enough to wrap across the reading column at least once.`);
  const { bookmarks } = await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/long", title: "A long read", text: long.join("\n") }] });
  const manager = await openManager();
  const address = managerUrl(extensionId, `?view=read&id=${bookmarks[0]}`);
  const requests: string[] = [];
  const cdp = await context.newCDPSession(manager);
  cdp.on("Network.requestWillBeSent", ({ request }) => requests.push(request.url));
  await cdp.send("Network.enable");
  const newsreaderRequests = () => requests.filter((url) => /newsreader/i.test(url));
  const faceStatus = () => manager.evaluate(() => [...document.fonts].filter((face) => face.family === "Newsreader").map((face) => face.status));
  await manager.goto(address);
  await expect(paragraphs(manager)).toHaveCount(200);
  const fontOf = (selector: string) => manager.locator(selector).first().evaluate((element) => getComputedStyle(element).fontFamily);
  const fonts = async () => ({
    text: await fontOf(".reader .text > p"),
    title: await fontOf(".reader h1"),
    margin: await fontOf(".reader .margin"),
    bar: await fontOf(".reader .bar .back"),
  });
  expect((await fonts()).text).toMatch(/^Inter\b/);
  expect((await fonts()).title).toMatch(/^Inter\b/);
  expect(requests.some((url) => url.includes("/assets/inter"))).toBe(true);
  expect(newsreaderRequests()).toEqual([]);
  expect(await faceStatus()).toEqual(["unloaded"]);

  const scroller = manager.locator(".reader .scroll");
  await paragraphs(manager).nth(60).evaluate((element) => element.scrollIntoView({ block: "start" }));
  const topOf = () => paragraphs(manager).nth(60).evaluate((element) => Math.round(element.getBoundingClientRect().top));
  const before = await topOf();

  const typeface = manager.getByRole("button", { name: "Typeface" });
  await expect(typeface).toHaveText("Aa");
  await typeface.click();
  const menu = manager.getByRole("menu", { name: "Typeface" });
  await expect(menu.getByRole("menuitemradio")).toHaveText(["Sans", "Serif"]);
  await expect(menu.getByRole("menuitemradio", { name: "Sans" })).toHaveAttribute("aria-checked", "true");
  await menu.getByRole("menuitemradio", { name: "Serif" }).click();
  await expect.poll(async () => (await fonts()).text).toMatch(/^Newsreader\b/);
  expect(await fonts()).toEqual(expect.objectContaining({ title: expect.stringMatching(/^Newsreader\b/), margin: expect.stringMatching(/^Inter\b/), bar: expect.stringMatching(/^Inter\b/) }));
  expect(Math.abs((await topOf()) - before)).toBeLessThanOrEqual(2);
  const requested = newsreaderRequests();
  expect(await faceStatus()).toEqual(["loaded"]);
  expect(requested).toHaveLength(1);
  expect(requested[0]).toMatch(new RegExp(`^chrome-extension://${extensionId}/.*newsreader-latin-opsz-normal.*\\.woff2$`));
  expect(await scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

  await manager.reload();
  await expect.poll(async () => (await fonts()).text).toMatch(/^Newsreader\b/);
  const settings = await context.newPage();
  await settings.goto(managerUrl(extensionId, "?view=settings"));
  const choice = settings.getByRole("group", { name: "Reader typeface" });
  await expect(choice.getByRole("button", { name: "Serif" })).toHaveAttribute("aria-pressed", "true");

  await choice.getByRole("button", { name: "Sans" }).click();
  await expect.poll(async () => (await fonts()).text).toMatch(/^Inter\b/);
  await typeface.click();
  await expect(menu.getByRole("menuitemradio", { name: "Sans" })).toHaveAttribute("aria-checked", "true");
  await menu.getByRole("menuitemradio", { name: "Serif" }).click();
  await expect(choice.getByRole("button", { name: "Serif" })).toHaveAttribute("aria-pressed", "true");

  await scroller.focus();
  await manager.keyboard.press("Control+k");
  await manager.getByRole("combobox", { name: "Command" }).fill("typeface");
  await expect(manager.getByRole("option", { name: /Reader typeface: Sans/ })).toBeVisible();
  await expect(manager.getByRole("option", { name: /Reader typeface: Serif/ })).toHaveCount(0);
  await manager.keyboard.press("Enter");
  await expect.poll(async () => (await fonts()).text).toMatch(/^Inter\b/);
  await expect(choice.getByRole("button", { name: "Sans" })).toHaveAttribute("aria-pressed", "true");
});

test("the margin edits the note, tags, and collections as the pane does, each in one write, and a note typed before leaving is written", async ({ extensionId, openManager, storedBookmarks, storedLog, withStore }) => {
  const { bookmarks } = await seedLibrary(withStore, { collections: [{ name: "Reading" }], bookmarks: [{ ...(LIBRARY[1] as (typeof LIBRARY)[number]), tags: ["air"] }] });
  const id = bookmarks[0] as string;
  const stored = async () => (await storedBookmarks()).find((bookmark) => bookmark.id === id);
  const manager = await openManager();
  await manager.goto(managerUrl(extensionId, `?view=read&id=${id}`));
  const margin = manager.getByRole("complementary", { name: "Bookmark" });
  await expect(margin.getByRole("heading")).toHaveText(["Tags", "Collections", "Saved"]);
  await expect(margin.getByRole("list", { name: "Tags" }).getByRole("listitem")).toHaveText(["air"]);
  const note = margin.getByRole("textbox", { name: "Note" });
  await expect(margin.getByText("Add a note")).toBeVisible();

  await manager.locator(".reader .scroll").focus();
  const entries = (await storedLog()).length;
  await manager.keyboard.press("n");
  await expect(note).toBeFocused();
  await manager.keyboard.type("tl n");
  await expect(note).toHaveValue("tl n");
  await expect(manager.getByRole("combobox", { name: "Tag or collection" })).toHaveCount(0);
  await expect(margin.getByText("Add a note")).toBeHidden();
  await note.press("Escape");
  await expect(note).not.toBeFocused();
  await expect(manager.locator(".reader .scroll")).toBeFocused();
  await expect.poll(async () => (await stored())?.notes).toBe("tl n");
  expect((await storedLog()).length).toBe(entries + 1);

  await manager.keyboard.press("t");
  const field = manager.getByRole("combobox", { name: "Tag or collection" });
  await expect(field).toBeFocused();
  await field.fill("history");
  await manager.getByRole("option", { name: "Tag history" }).click();
  await expect.poll(async () => (await stored())?.tags).toEqual(["air", "history"]);
  expect((await storedLog()).length).toBe(entries + 2);
  await expect(margin.getByRole("list", { name: "Tags" }).getByRole("listitem")).toHaveText(["air", "history"]);
  await field.press("Escape");
  await expect(manager.locator(".reader .scroll")).toBeFocused();
  await manager.keyboard.press("l");
  await expect(field).toBeFocused();
  await expect(manager.getByRole("listbox", { name: "Tags and collections" }).getByRole("group").first()).toHaveAccessibleName("Collections");
  await field.fill("Reading");
  await manager.getByRole("option", { name: /^Reading/ }).click();
  await expect.poll(async () => (await stored())?.collections.length).toBe(1);
  await field.press("Escape");
  await expect(margin.getByRole("list", { name: "Collections" }).getByRole("listitem")).toHaveText(["Reading"]);

  await margin.getByRole("list", { name: "Tags" }).getByRole("listitem").filter({ hasText: "history" }).hover();
  await margin.getByRole("button", { name: "Remove history" }).click();
  await expect.poll(async () => (await stored())?.tags).toEqual(["air"]);

  await margin.getByRole("button", { name: "Add a tag" }).click();
  await expect(field).toBeFocused();
  await field.press("Escape");
  await expect(margin.getByRole("button", { name: "Add a tag" })).toBeFocused();

  await note.fill("Written on the way out");
  await manager.goBack();
  await expect.poll(async () => (await stored())?.notes).toBe("Written on the way out");
  await manager.goForward();
  await expect(note).toHaveValue("Written on the way out");
  const settled = (await storedLog()).length;
  await note.fill("Written on the way out, again");
  await note.fill("Written on the way out");
  await back(manager).click();
  await expect(manager.getByRole("grid")).toBeFocused();
  expect((await storedLog()).length).toBe(settled);
});

test("the reader's verbs act on its bookmark once per double click, and Remove leaves for the list with Undo", async ({ context, extensionId, openManager, pageServer, storedBookmarks, storedLog, withStore }) => {
  const { bookmarks } = await seedLibrary(withStore, { bookmarks: LIBRARY });
  const [svelte, airship] = bookmarks as [string, string];
  const stored = async (id: string) => (await storedBookmarks()).find((bookmark) => bookmark.id === id);
  const manager = await openManager();
  await searchField(manager).fill("zepp");
  await manager.getByRole("row", { name: /airship/ }).click();
  await manager.getByRole("region", { name: "Bookmark" }).getByRole("link", { name: "Read" }).click();
  await expect(paragraphs(manager)).toHaveCount(3);
  const bar = manager.locator(".reader .bar");
  await expect(bar.getByRole("link", { name: "Open" })).toHaveAttribute("href", "https://www.news.example.org/2026/zeppelins");

  const entries = (await storedLog()).length;
  await bar.getByRole("button", { name: "Star" }).dblclick();
  await expect(bar.getByRole("button", { name: "Starred" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await stored(airship))?.starred).toBe(true);
  await bar.getByRole("button", { name: "Archive" }).dblclick();
  await expect(bar.getByRole("button", { name: "Unarchive" })).toBeVisible();
  await expect.poll(async () => (await stored(airship))?.archived).toBe(true);
  expect((await storedLog()).length).toBe(entries + 2);
  expect((await stored(svelte))?.starred).toBe(false);
  await bar.getByRole("button", { name: "Unarchive" }).click();
  await expect.poll(async () => (await stored(airship))?.archived).toBe(false);

  await bar.getByRole("button", { name: "Add to" }).dblclick();
  await expect(manager.getByRole("combobox", { name: "Tag or collection" })).toBeFocused();
  await manager.keyboard.press("Escape");
  await expect(bar.getByRole("button", { name: "Add to" })).toBeFocused();

  const web = await context.newPage();
  await web.goto(pageServer.url("second.html"));
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(web.url()).origin });
  await bar.getByRole("button", { name: "Copy" }).dblclick();
  await expect(manager.getByRole("group", { name: "Last change" })).toContainText("Copied “The return of the airship”");
  expect(await web.evaluate(() => navigator.clipboard.readText())).toContain("## The return of the airship\n\n<https://www.news.example.org/2026/zeppelins>\n");

  const length = await manager.evaluate(() => history.length);
  await bar.getByRole("button", { name: "More" }).dblclick();
  const more = manager.getByRole("menu", { name: "More" });
  await expect(more.getByRole("menuitem")).toHaveText([/^\s*Copy address\s*A\s*$/, /^\s*Run rule…\s*$/, /^\s*History\s*$/, /^\s*Remove\s*$/]);
  await more.getByRole("menuitem", { name: "Remove" }).dblclick();
  await expect(manager).toHaveURL(managerUrl(extensionId, "?q=zepp"));
  expect(await manager.evaluate(() => history.length)).toBe(length);
  await expect.poll(async () => (await stored(airship))?.deleted).toBe(true);
  await expect(manager.getByRole("grid")).toBeFocused();
  await expect(searchField(manager)).toHaveValue("zepp");
  await manager.getByRole("group", { name: "Last change" }).getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await stored(airship))?.deleted).toBe(false);
  await expect(manager.getByRole("row", { name: /airship/ })).toBeVisible();
  await manager.goBack();
  await expect(manager).toHaveURL(managerUrl(extensionId, `?q=zepp&id=${airship}`));
});

test("T, L, and N work in the reader only from its text, and the key footer shows the reader's keys", async ({ extensionId, openManager, withStore }) => {
  const { bookmarks } = await seedLibrary(withStore, { bookmarks: LIBRARY });
  const manager = await openManager();
  await manager.goto(managerUrl(extensionId, `?view=read&id=${bookmarks[1]}`));
  await expect(paragraphs(manager)).toHaveCount(3);
  await expect(manager.locator(".reader .scroll")).toBeFocused();
  const pairs = () => manager.locator(".key-footer .pair").evaluateAll((elements) => elements.map((element) => (element as HTMLElement).innerText.replace(/\s+/g, " ").trim()));
  await expect.poll(pairs).toEqual(["O Open", "S Star", "T Tag", "L Collection", "C Copy", "E Archive", "N Note", "Esc Back", "Ctrl Z Undo", "? Keys"]);

  await manager.locator(".reader .bar").getByRole("button", { name: "Typeface" }).focus();
  for (const key of ["t", "l", "n"]) await manager.keyboard.press(key);
  await expect(manager.getByRole("combobox", { name: "Tag or collection" })).toHaveCount(0);
  await expect(manager.getByRole("textbox", { name: "Note" })).not.toBeFocused();
  await expect.poll(pairs).toEqual(["Esc Back", "Ctrl Z Undo", "? Keys"]);
  await manager.locator(".reader .scroll").focus();
  await manager.locator(".key-footer button.pair").filter({ hasText: /Tag$/ }).click();
  await expect(manager.getByRole("combobox", { name: "Tag or collection" })).toBeFocused();
});

test("in the reader, [ and ] and the remove keys do nothing, g leaves for a list with focus on it, and the text shows a focus ring only when Tab brings focus to it", async ({ extensionId, openManager, storedBookmarks, withStore }) => {
  const { bookmarks } = await seedLibrary(withStore, { bookmarks: LIBRARY });
  const manager = await openManager();
  const address = managerUrl(extensionId, `?view=read&id=${bookmarks[1]}`);
  await manager.goto(address);
  await expect(paragraphs(manager)).toHaveCount(3);
  const scroll = manager.locator(".reader .scroll");
  const outline = () => scroll.evaluate((element) => getComputedStyle(element).outlineStyle);
  await expect(scroll).toBeFocused();
  expect(await outline()).toBe("none");

  for (const key of ["]", "[", "#", "Delete", "Backspace"]) {
    await manager.keyboard.press(key);
    await expect(manager).toHaveURL(address);
    await expect(scroll).toBeFocused();
  }
  expect((await storedBookmarks()).filter((bookmark) => bookmark.deleted)).toEqual([]);

  const more = manager.locator(".reader .bar").getByRole("button", { name: "More" });
  await more.click();
  const remove = manager.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: "Remove" });
  await expect(remove).toHaveText(/^\s*Remove\s*$/);
  await expect(remove).not.toHaveAttribute("aria-keyshortcuts");
  await manager.keyboard.press("Escape");
  await expect(more).toBeFocused();

  await manager.keyboard.press("Tab");
  await expect(scroll).toBeFocused();
  expect(await outline()).toBe("solid");

  await manager.keyboard.press("g");
  await manager.keyboard.press("a");
  await expect(manager.locator(".reader")).toHaveCount(0);
  await expect(manager).not.toHaveURL(/view=read/);
  await expect(manager.getByRole("grid")).toBeFocused();
});

for (const [width, height] of [
  [800, 800],
  [600, 800],
  [390, 800],
] as const) {
  test(`at ${width} pixels the reader keeps the window's width, its verbs keep their names, and the margin sits beside the text or, below 800 pixels, between the header and the text`, async ({ extensionId, openManager, withStore }) => {
    const { bookmarks } = await seedLibrary(withStore, { collections: [{ name: "Reading list" }], bookmarks: [{ ...(LIBRARY[1] as (typeof LIBRARY)[number]), tags: ["longread"], collections: ["Reading list"], notes: "Good framing." }] });
    const manager = await openManager();
    await manager.setViewportSize({ width, height });
    await manager.goto(managerUrl(extensionId, `?view=read&id=${bookmarks[0]}`));
    await expect(paragraphs(manager)).toHaveCount(3);
    const bar = manager.locator(".reader .bar");
    for (const name of ["Star", "Add to", "Copy", "Archive", "More", "Typeface", "Back to All"]) await expect(bar.getByRole("button", { name, exact: true })).toBeVisible();
    await expect(bar.getByRole("link", { name: "Open" })).toBeVisible();
    const boxes = await manager.evaluate(() => {
      const box = (selector: string) => (document.querySelector(selector) as Element).getBoundingClientRect();
      const verbs = [...document.querySelectorAll(".reader .bar .verbs .btn")].map((element) => element.getBoundingClientRect());
      return {
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        bar: box(".reader .bar"),
        verbs,
        head: box(".reader header"),
        margin: box(".reader .margin"),
        text: box(".reader .text"),
      };
    });
    expect(boxes.overflow).toBeLessThanOrEqual(0);
    for (const verb of boxes.verbs) expect(verb.right).toBeLessThanOrEqual(boxes.bar.right);
    if (width >= 800) {
      expect(boxes.margin.left).toBeGreaterThanOrEqual(boxes.text.right);
      expect(boxes.margin.right).toBeLessThanOrEqual(width);
    } else {
      expect(boxes.margin.top).toBeGreaterThanOrEqual(boxes.head.bottom);
      expect(boxes.text.top).toBeGreaterThanOrEqual(boxes.margin.bottom);
    }
    await expect(manager.getByRole("complementary", { name: "Bookmark" }).getByRole("textbox", { name: "Note" })).toHaveValue("Good framing.");
    await expect(manager.getByRole("complementary", { name: "Bookmark" }).getByRole("listitem")).toHaveText(["longread", "Reading list"]);
    if (width < 480) await expect(bar.locator(".where")).toBeHidden();
    else {
      await expect(bar.locator(".where .host")).toHaveText("news.example.org");
      await expect(bar.locator(".where .rest")).toBeHidden();
    }
  });
}
