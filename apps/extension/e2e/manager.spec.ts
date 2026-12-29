import type { BrowserContext, Page } from "@playwright/test";
import { REQUEST_PORT } from "../lib/protocol.ts";
import { type ChromeApi, expect, expectSaved, fileTicks, holdWrites, releaseWrites, selectedCount, test } from "./fixtures.ts";
import { seedLibrary } from "./library.ts";

declare const chrome: ChromeApi;

interface Seed {
  address: string;
  title: string;
  text?: string;
  notes?: string;
  tags?: string[];
  /** Days before now. */
  age?: number;
}

const DAY = 24 * 60 * 60 * 1000;

const LIBRARY: Seed[] = [
  { address: "https://github.com/sveltejs/svelte", title: "Svelte: cybernetically enhanced web apps", age: 5 },
  { address: "https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API", title: "IndexedDB API", age: 4, text: "IndexedDB is a low-level API for client-side storage of structured data." },
  { address: "https://example.com/recipes/bread", title: "Sourdough at home", age: 3, tags: ["baking"], notes: "Try with rye flour" },
  { address: "https://www.news.example.org/2026/zeppelins", title: "The return of the airship", age: 2, text: "Cargo zeppelins cross the Atlantic again." },
];

function seed(withStore: <A, R>(body: (store: import("@bkmrk/storage").IndexedDbStore, arg: A) => Promise<R>, arg: A) => Promise<R>, seeds: Seed[]): Promise<string[]> {
  return withStore(
    async (store, { seeds, now, day }) => {
      const ids: string[] = [];
      const changes = seeds.map((item) => {
        const id = store.newId();
        ids.push(id);
        return {
          kind: "bookmark" as const,
          type: "create" as const,
          id,
          createdAt: now - (item.age ?? 0) * day,
          set: { address: item.address, title: item.title, text: item.text ?? "", notes: item.notes ?? "" },
          add: { tags: item.tags ?? [] },
        };
      });
      for (let i = 0; i < changes.length; i += 500) await store.apply(changes.slice(i, i + 500), { actor: { type: "user" } });
      return ids;
    },
    { seeds, now: Date.now(), day: DAY },
  );
}

async function savePage(context: BrowserContext, openPopup: (page: Page) => Promise<Page>, address: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(address);
  const popup = await openPopup(page);
  await expectSaved(popup);
  await popup.close();
  return page;
}

function titles(manager: Page): Promise<string[]> {
  return manager.getByRole("row").evaluateAll((rows) =>
    rows
      .map((row) => ({ index: Number(row.getAttribute("aria-rowindex")), title: row.querySelector(".title")?.textContent ?? "" }))
      .sort((a, b) => a.index - b.index)
      .map((row) => row.title),
  );
}

function searchStats(page: Page): Promise<unknown> {
  return page.evaluate(() => chrome.runtime.sendMessage({ type: "searchStats" }));
}

function shownAddress(page: Page) {
  return page.getByRole("region", { name: "Bookmark" }).locator(".bar .address");
}

async function editAddress(page: Page) {
  await page.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit address…" }).click();
  const field = page.getByRole("dialog", { name: "Edit address" }).getByLabel("Address");
  await expect(field).toBeFocused();
  return field;
}

async function expectNotFound(page: Page): Promise<void> {
  const pane = page.getByRole("region", { name: "Bookmark" });
  await expect(pane.getByRole("heading", { name: "Bookmark not found" })).toBeVisible();
  await expect(pane.getByText("It may have been removed.")).toBeVisible();
  await expect(pane.getByRole("button", { name: "Open Removed" })).toBeVisible();
  await expect(pane.getByRole("button", { name: "Close" })).toHaveCount(2);
}

function managerUrl(extensionId: string, search = ""): string {
  return `chrome-extension://${extensionId}/manager.html${search}`;
}

function searchField(manager: Page) {
  return manager.getByRole("combobox", { name: "Search bookmarks" });
}

async function searchFor(manager: Page, text: string): Promise<void> {
  await searchField(manager).fill(text);
  await expect(manager.locator(".list")).toHaveAttribute("aria-busy", "false");
}

function rowHeight(manager: Page): Promise<number> {
  return manager.getByRole("row").first().evaluate((row) => row.getBoundingClientRect().height);
}

async function rowTop(manager: Page, title: string): Promise<number> {
  const top = () =>
    manager.locator(".rows").evaluate((rows, title) => {
      const found = [...rows.querySelectorAll("[role=row]")].find((row) => row.querySelector(".title")?.textContent === title);
      return found === undefined ? undefined : found.getBoundingClientRect().top - rows.getBoundingClientRect().top;
    }, title);
  await expect.poll(top, { message: title }).toBeDefined();
  return (await top()) as number;
}

function groupHeight(manager: Page): Promise<number> {
  return manager.locator(".group").first().evaluate((group) => group.getBoundingClientRect().height);
}

function pages(spread: boolean): Seed[] {
  return Array.from({ length: 200 }, (_, i) => ({ address: `https://example.com/${i}`, title: `Page ${String(i).padStart(3, "0")}`, age: spread ? 1 + i * 2 : 1 + i / 1000 }));
}

test("lists pages saved through the popup, newest first, with their site and date", async ({ context, openManager, openPopup, pageServer }) => {
  await savePage(context, openPopup, pageServer.url("article.html"));
  await savePage(context, openPopup, pageServer.url("second.html"));
  const manager = await openManager();
  await expect(manager.getByRole("status")).toHaveText("2 bookmarks");
  await expect.poll(() => titles(manager)).toEqual(["A second article", "A test article"]);
  const today = await manager.evaluate(() => [new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(Date.now()), new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(Date.now())]);
  const site = new URL(pageServer.url("article.html")).host;
  await expect(manager.getByRole("row").first()).toHaveText(`A second article ${site} ${today[0]}`);
  await expect(manager.getByRole("row").first().locator(".date")).toHaveAttribute("title", today[1] as string);
  await expect(manager.getByRole("row").first().getByRole("link")).toHaveAttribute("href", pageServer.url("second.html"));
  await expect(searchField(manager)).toBeFocused();
});

test("searches titles, prefixes, addresses, tags, notes, and page text, and says when nothing matches", async ({ openManager, withStore }) => {
  const ids = await seed(withStore, LIBRARY);
  const manager = await openManager();
  await expect(manager.getByRole("status")).toHaveText("4 bookmarks");
  await expect.poll(() => titles(manager)).toEqual(["The return of the airship", "Sourdough at home", "IndexedDB API", "Svelte: cybernetically enhanced web apps"]);
  await expect(manager.getByRole("row").first().locator(".site")).toHaveText("news.example.org");

  const cases: [string, string[]][] = [
    ["airship", ["The return of the airship"]],
    ["sourd", ["Sourdough at home"]],
    ["SVELTE", ["Svelte: cybernetically enhanced web apps"]],
    ["mozilla", ["IndexedDB API"]],
    ["baking", ["Sourdough at home"]],
    ["rye", ["Sourdough at home"]],
    ["atlantic zeppel", ["The return of the airship"]],
    ["structured data", ["IndexedDB API"]],
  ];
  for (const [text, expected] of cases) {
    await searchFor(manager, text);
    await expect(manager.getByRole("status")).toHaveText(`${expected.length} of 4`);
    await expect.poll(() => titles(manager), { message: text }).toEqual(expected);
  }

  await searchFor(manager, "zeppelins bread");
  await expect(manager.getByRole("status")).toHaveText("0 of 4");
  await expect(manager.locator(".empty-search h2")).toHaveText("No matches");
  await expect(manager.locator(".empty-search p")).toHaveText("Nothing has zeppelins bread.");
  await expect(manager.getByRole("grid")).toHaveAccessibleName("Bookmarks: No matches. Nothing has zeppelins bread.");
  await expect(manager.getByRole("row")).toHaveCount(0);

  await searchField(manager).fill("  ");
  await expect(manager.getByRole("status")).toHaveText("4 bookmarks");
  expect(ids).toHaveLength(4);
});

test("selecting a row opens its details, and the title edit is written on Enter and shown in the row", async ({ context, extensionId, openManager, openPopup, pageServer, storedBookmarks, storedLog }) => {
  await savePage(context, openPopup, pageServer.url("article.html"));
  const manager = await openManager();
  await manager.getByRole("row").first().click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const title = pane.getByLabel("Title");
  await expect(title).toHaveValue("A test article");
  await expect(shownAddress(manager)).toHaveText(pageServer.url("article.html").replace(/^http:\/\//, ""));
  await expect(shownAddress(manager)).toHaveAttribute("title", pageServer.url("article.html"));
  await expect(pane.getByRole("link", { name: "Open" })).toHaveAttribute("href", pageServer.url("article.html"));
  await expect(pane.getByRole("link", { name: "Open" })).toHaveAttribute("target", "_blank");
  const [stored] = await storedBookmarks();
  await expect(manager).toHaveURL(managerUrl(extensionId, `?id=${stored?.id}`));
  await expect(manager.getByRole("row").first()).toHaveAttribute("aria-selected", "true");

  const enter = (isComposing: boolean) => title.evaluate((field, isComposing) => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing, bubbles: true, cancelable: true })), isComposing);
  expect(await enter(true)).toBe(true);
  expect(await enter(false)).toBe(false);
  await title.fill("A long title ".repeat(30));
  expect(await title.evaluate((field) => field.scrollHeight <= field.clientHeight)).toBe(true);

  await title.fill("  Renamed   in the manager ");
  await title.press("Enter");
  await expect(title).toHaveValue("Renamed in the manager");
  await expect.poll(() => titles(manager)).toEqual(["Renamed in the manager"]);
  expect(await storedBookmarks()).toMatchObject([{ title: "Renamed in the manager" }]);
  // The save, its page text, and one title update.
  await title.press("Tab");
  expect(await storedLog()).toHaveLength(3);
  await expect(manager).toHaveTitle("Renamed in the manager – bkmrk");

  await manager.reload();
  await expect(manager.getByRole("region", { name: "Bookmark" }).getByLabel("Title")).toHaveValue("Renamed in the manager");
  await expect.poll(() => titles(manager)).toEqual(["Renamed in the manager"]);
});

test("a title typed without Enter is written when the tab closes", async ({ context, openManager, openPopup, pageServer, storedBookmarks, storedLog }) => {
  await savePage(context, openPopup, pageServer.url("article.html"));
  const manager = await openManager();
  await manager.getByRole("row").first().click();
  await manager.getByLabel("Title").press("End");
  await manager.getByLabel("Title").pressSequentially(" typed");
  expect(await storedBookmarks()).toMatchObject([{ title: "A test article" }]);
  await manager.close();
  await expect.poll(async () => (await storedBookmarks())[0]?.title).toBe("A test article typed");
  // The save, its page text, and one title update.
  expect(await storedLog()).toHaveLength(3);
});

test("Escape in the title puts back the stored title and writes nothing, even when the tab closes after", async ({ openManager, storedBookmarks, storedLog, withStore }) => {
  const [svelte] = await seed(withStore, LIBRARY.slice(0, 1));
  const manager = await openManager();
  await manager.getByRole("row").first().click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const title = pane.getByRole("textbox", { name: "Title" });
  await title.press("End");
  await title.pressSequentially(" typed");
  await title.press("Escape");
  await expect(title).toHaveValue(LIBRARY[0]?.title ?? "");
  await expect(title).not.toBeFocused();
  await expect(pane.locator(".detail")).toBeFocused();
  await expect(manager.locator(".toast")).toContainText("Discarded the title edit");
  await manager.close();
  // The background handles the closed tab's port on its own; nothing to poll for a write that must not happen.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect((await storedBookmarks()).find((row) => row.id === svelte)?.title).toBe(LIBRARY[0]?.title);
  expect(await storedLog()).toHaveLength(1);
});

test("the toast's Restore puts the title typing Escape dropped back in the field, unwritten until Enter", async ({ openManager, storedBookmarks, withStore }) => {
  const [svelte] = await seed(withStore, LIBRARY.slice(0, 1));
  const manager = await openManager();
  await manager.getByRole("row").first().click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const title = pane.getByRole("textbox", { name: "Title" });
  const stored = async () => (await storedBookmarks()).find((row) => row.id === svelte)?.title;
  const typed = `${LIBRARY[0]?.title ?? ""} typed`;
  await title.press("End");
  await title.pressSequentially(" typed");
  await title.press("Escape");
  await expect(title).toHaveValue(LIBRARY[0]?.title ?? "");
  const toast = manager.locator(".toast");
  await expect(toast).toContainText("Discarded the title edit");
  await toast.getByRole("button", { name: "Restore" }).click();
  await expect(title).toHaveValue(typed);
  await expect(title).toBeFocused();
  await manager.waitForTimeout(500);
  expect(await stored()).toBe(LIBRARY[0]?.title);
  await title.press("Enter");
  await expect.poll(stored).toBe(typed);

  await manager.keyboard.press("Escape");
  await expect(toast).not.toContainText("Discarded the title edit", { timeout: 5_000 });
});

test("Escape after Enter keeps a title whose write is still under way, and drops only what was typed since", async ({ extensionPage, openManager, storedBookmarks, withStore }) => {
  await seed(withStore, LIBRARY.slice(0, 1));
  const manager = await openManager();
  await manager.getByRole("row").first().click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const title = pane.getByRole("textbox", { name: "Title" });
  const toast = manager.locator(".toast");
  const stored = async () => (await storedBookmarks())[0]?.title;

  await holdWrites(extensionPage);
  await title.fill("Committed");
  await title.press("Enter");
  await title.press("Escape");
  await expect(pane.locator(".detail")).toBeFocused();
  await expect(title).toHaveValue("Committed");
  await expect(toast).not.toContainText("Discarded the title edit");

  await title.press("End");
  await title.pressSequentially(" and more");
  await title.press("Escape");
  await expect(title).toHaveValue("Committed");
  await expect(toast).toContainText("Discarded the title edit");

  await releaseWrites(extensionPage);
  await expect.poll(stored).toBe("Committed");
  await expect(toast).toContainText("Edited “Committed”");
  await expect(title).toHaveValue("Committed");
});

test("Escape after Enter keeps a stored title that the pane hasn't read yet", async ({ openManager, withStore }) => {
  await seed(withStore, LIBRARY.slice(0, 1));
  const manager = await openManager();
  // Holds the page's reads of bookmarks while `readsHeld` is true.
  await manager.addInitScript(() => {
    const connect = chrome.runtime.connect.bind(chrome.runtime);
    chrome.runtime.connect = (info) => {
      const port = connect(info);
      const post = port.postMessage.bind(port);
      port.postMessage = (message) => {
        const send = () => {
          if ((message as { type?: string }).type === "bookmarks" && (globalThis as { readsHeld?: boolean }).readsHeld === true) setTimeout(send, 10);
          else post(message);
        };
        send();
      };
      return port;
    };
  });
  await manager.reload();
  await manager.getByRole("row").first().click();
  const title = manager.getByRole("region", { name: "Bookmark" }).getByRole("textbox", { name: "Title" });
  const toast = manager.locator(".toast");
  const holdReads = (held: boolean) => manager.evaluate((held) => void Object.assign(globalThis, { readsHeld: held }), held);

  await title.fill("Committed");
  await holdReads(true);
  await title.press("Enter");
  await expect(toast).toContainText("Edited “Committed”");
  // The list's row shows the old title until the read is answered.
  await expect(manager.getByRole("row").first()).toContainText(LIBRARY[0]?.title ?? "");
  await title.press("Escape");
  await expect(manager.getByRole("region", { name: "Bookmark" }).locator(".detail")).toBeFocused();
  await expect(title).toHaveValue("Committed");
  await holdReads(false);
  await expect(manager.getByRole("row").first()).toContainText("Committed");
  await expect(title).toHaveValue("Committed");
  await expect(toast).toContainText("Edited “Committed”");
});

for (const [name, field] of [
  ["Title", "title"],
  ["Note", "notes"],
] as const) {
  test(`a ${field === "title" ? "title" : "note"} put back to its old text while its edit is being written ends as the old text`, async ({ extensionPage, openManager, storedBookmarks, storedLog, withStore }) => {
    await seed(withStore, LIBRARY.slice(2, 3));
    const manager = await openManager();
    await manager.getByRole("row").first().click();
    const box = manager.getByRole("region", { name: "Bookmark" }).getByRole("textbox", { name });
    const before = LIBRARY[2]?.[field] ?? "";
    await expect(box).toHaveValue(before);
    const logged = (await storedLog()).length;
    await holdWrites(extensionPage);
    for (const text of ["Edited", before]) {
      await box.fill(text);
      await box.blur();
    }
    await releaseWrites(extensionPage);
    await expect.poll(async () => (await storedLog()).length).toBe(logged + 2);
    expect((await storedBookmarks())[0]?.[field]).toBe(before);
    await expect(manager.locator(".toast")).toContainText("Edited");
    await expect(box).toHaveValue(before);
  });
}

test("a post's title that failed to write stays shown with its failure while another write succeeds, until a commit writes it", async ({ expectError, extensionPage, openManager, storedBookmarks, withStore }) => {
  expectError(/commit failed: ClockError: the clock has no stamps left/);
  const address = "https://x.com/wren/status/20";
  const { bookmarks } = await seedLibrary(withStore, {
    bookmarks: [{ address, title: "wren on X", details: { type: "post", site: "x", author: { handle: "wren" }, text: "just setting up my twttr", published: Date.now() - 86_400_000, permalink: address } }],
  });
  const id = bookmarks[0] as string;
  const stored = async () => (await storedBookmarks()).find((row) => row.id === id);
  const manager = await openManager();
  await manager.getByRole("row").first().click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const title = pane.getByRole("textbox", { name: "Title" });
  await expect(title).toHaveCount(0);
  await pane.getByRole("button", { name: "More", exact: true }).click();
  await manager.getByRole("menuitem", { name: "Edit title" }).click();
  await expect(title).toBeFocused();

  await editLog(extensionPage, "put");
  await title.fill("Typed for the post");
  await title.press("Tab");
  await expect(pane.getByRole("alert")).toHaveText("Couldn't save the title.");
  await editLog(extensionPage, "delete");
  await pane.getByRole("button", { name: "Star" }).click();
  await expect.poll(async () => (await stored())?.starred).toBe(true);
  await expect(title).toHaveValue("Typed for the post");
  await expect(pane.getByRole("alert")).toHaveText("Couldn't save the title.");
  expect((await stored())?.title).toBe("wren on X");

  await title.press("Enter");
  await expect.poll(async () => (await stored())?.title).toBe("Typed for the post");
  await expect(pane.getByRole("alert")).toHaveCount(0);
  await title.press("Tab");
  await expect(title).toHaveCount(0);
});

test("a title typed without Enter is written to its own bookmark when another row is selected, and Enter keeps focus in the field", async ({ openManager, storedBookmarks, withStore }) => {
  const [svelte, indexedDb] = await seed(withStore, LIBRARY.slice(0, 2));
  const manager = await openManager();
  const storedTitle = async (id: string | undefined) => (await storedBookmarks()).find((row) => row.id === id)?.title;
  await manager.getByRole("row", { name: /Svelte/ }).click();
  const title = manager.getByRole("region", { name: "Bookmark" }).getByRole("textbox", { name: "Title" });
  await title.fill("Typed for Svelte");
  await manager.getByRole("row", { name: /IndexedDB/ }).click();
  await expect(title).toHaveValue("IndexedDB API");
  await expect.poll(() => storedTitle(svelte)).toBe("Typed for Svelte");
  expect(await storedTitle(indexedDb)).toBe("IndexedDB API");
  await title.fill("Renamed with Enter");
  await title.press("Enter");
  await expect.poll(() => storedTitle(indexedDb)).toBe("Renamed with Enter");
  await expect(title).toBeFocused();
  expect(await storedTitle(svelte)).toBe("Typed for Svelte");
});

test("a title typed back to its stored text isn't written over a title another tab saves when the tab closes", async ({ openManager, storedBookmarks, withStore }) => {
  const [id] = await seed(withStore, LIBRARY.slice(0, 1));
  const first = await openManager();
  await first.getByRole("row", { name: /Svelte/ }).click();
  const title = first.getByLabel("Title");
  await title.press("End");
  await title.pressSequentially("x");
  await title.press("Backspace");
  const second = await openManager();
  await second.getByRole("row", { name: /Svelte/ }).click();
  await second.getByLabel("Title").fill("Renamed in another tab");
  await second.getByLabel("Title").press("Enter");
  await expect(title).toHaveValue("Renamed in another tab");
  await first.close();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect((await storedBookmarks()).find((row) => row.id === id)?.title).toBe("Renamed in another tab");
});

test("a title typed without Enter is written when Back closes the pane", async ({ openManager, storedBookmarks, withStore }) => {
  const [first] = await seed(withStore, LIBRARY.slice(0, 2));
  const manager = await openManager();
  await manager.getByRole("row", { name: /Svelte/ }).click();
  const title = manager.getByLabel("Title");
  await title.fill("Edited before switching");
  await manager.goBack();
  await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(0);
  await expect.poll(async () => (await storedBookmarks()).find((row) => row.id === first)?.title).toBe("Edited before switching");
});

test("an address edit in its dialog is written normalized on Save, and an invalid or taken address shows why there and keeps the stored one", async ({ openManager, storedBookmarks, storedLog, withStore }) => {
  const [svelte, indexedDb] = await seed(withStore, LIBRARY.slice(0, 2));
  const manager = await openManager();
  await manager.getByRole("row", { name: /Svelte/ }).click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const dialog = manager.getByRole("dialog", { name: "Edit address" });
  const open = pane.getByRole("link", { name: "Open" });
  const stored = async () => (await storedBookmarks()).find((row) => row.id === svelte)?.address;

  let address = await editAddress(manager);
  await expect(address).toHaveValue(LIBRARY[0]?.address ?? "");
  await address.fill("https://svelte.dev/escaped");
  await address.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(pane).toBeVisible();
  await expect(pane.getByRole("button", { name: "More", exact: true })).toBeFocused();
  expect(await stored()).toBe(LIBRARY[0]?.address);
  expect(await storedLog()).toHaveLength(2);

  address = await editAddress(manager);
  await address.fill("  HTTPS://Svelte.DEV/docs ");
  await address.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(shownAddress(manager)).toHaveAttribute("title", "https://svelte.dev/docs");
  await expect(open).toHaveAttribute("href", "https://svelte.dev/docs");
  expect(await stored()).toBe("https://svelte.dev/docs");
  await expect(manager.getByRole("row", { name: /Svelte/ }).getByRole("link")).toHaveAttribute("href", "https://svelte.dev/docs");
  await expect(pane.getByRole("button", { name: "More", exact: true })).toBeFocused();

  address = await editAddress(manager);
  await address.fill("ftp://svelte.dev/");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Enter an http or https address.");
  await expect(address).toHaveAttribute("aria-invalid", "true");
  await expect(address).toHaveAccessibleDescription("Enter an http or https address.");
  await expect(address).toHaveValue("ftp://svelte.dev/");
  expect(await stored()).toBe("https://svelte.dev/docs");
  await expect(open).toHaveAttribute("href", "https://svelte.dev/docs");

  await address.fill(LIBRARY[1]?.address ?? "");
  await address.press("Enter");
  await expect(dialog.getByRole("alert")).toHaveText("Another bookmark has this address.");
  expect(await stored()).toBe("https://svelte.dev/docs");
  expect((await storedBookmarks()).find((row) => row.id === indexedDb)?.address).toBe(LIBRARY[1]?.address);

  await address.pressSequentially("x");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(address).toHaveAttribute("aria-invalid", "false");

  await address.fill(" https://SVELTE.dev/docs");
  await address.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(shownAddress(manager)).toHaveAttribute("title", "https://svelte.dev/docs");

  await withStore((store, id) => store.apply([{ kind: "bookmark", type: "delete", id: id as never }], { actor: { type: "user" } }), indexedDb);
  address = await editAddress(manager);
  await address.fill(LIBRARY[1]?.address ?? "");
  await address.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(shownAddress(manager)).toHaveAttribute("title", LIBRARY[1]?.address ?? "");
  expect(await stored()).toBe(LIBRARY[1]?.address);
});

test("the address dialog says beforehand that an address on another page drops the icon, thumbnail, and details, and one on the same page keeps them", async ({ openManager, withStore }) => {
  const [svelte] = await seed(withStore, LIBRARY.slice(0, 1));
  await withStore(async (store, { id, address }) => {
    const canvas = new OffscreenCanvas(16, 16);
    (canvas.getContext("2d") as OffscreenCanvasRenderingContext2D).fillRect(0, 0, 16, 16);
    const blob = await canvas.convertToBlob({ type: "image/png" });
    await store.writeImages(id as never, address, { icon: { blob, width: 16, height: 16, capturedAt: Date.now() }, thumbnail: { blob, width: 16, height: 16, capturedAt: Date.now() } });
    await store.writeDetails(id as never, address, { type: "article", authors: ["Rich Harris"] }, Date.now());
  }, { id: svelte, address: LIBRARY[0]?.address ?? "" });
  const manager = await openManager();
  await manager.getByRole("row", { name: /Svelte/ }).click();
  const address = await editAddress(manager);
  const note = "This is a different page, so bkmrk will remove the icon, thumbnail, and details. Undo won't bring them back. The page text from the old page stays.";
  await expect(address).not.toHaveAccessibleDescription(note);
  await address.fill(`${LIBRARY[0]?.address ?? ""}?ref=feed#intro`);
  await expect(manager.getByRole("dialog", { name: "Edit address" }).getByText(/^This is a different page/)).toHaveCount(0);
  await address.fill("https://svelte.dev/blog");
  await expect(address).toHaveAccessibleDescription(note);
  await address.fill("not an address");
  await expect(manager.getByRole("dialog", { name: "Edit address" }).getByText(/^This is a different page/)).toHaveCount(0);
});

test("an address typed in the dialog is never written without Save, and the title typed before it is written when the tab closes", async ({ openManager, storedBookmarks, storedLog, withStore }) => {
  const [svelte] = await seed(withStore, LIBRARY.slice(0, 1));
  const manager = await openManager();
  await manager.getByRole("row").first().click();
  await manager.getByRole("region", { name: "Bookmark" }).getByRole("textbox", { name: "Title" }).fill("Typed title");
  const address = await editAddress(manager);
  await address.fill("https://svelte.dev/typed-not-saved");
  await manager.close();
  await expect.poll(async () => (await storedBookmarks()).find((row) => row.id === svelte)?.title).toBe("Typed title");
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect((await storedBookmarks())[0]?.address).toBe(LIBRARY[0]?.address);
  // The create and one title update.
  expect(await storedLog()).toHaveLength(2);
});

test("Remove deletes the bookmark, drops its row, and clears the selection", async ({ extensionId, openManager, storedBookmarks, withStore }) => {
  const [svelte] = await seed(withStore, LIBRARY.slice(0, 2));
  const manager = await openManager();
  await manager.getByRole("row", { name: /Svelte/ }).click();
  await expect(manager).toHaveURL(managerUrl(extensionId, `?id=${svelte}`));
  const length = await manager.evaluate(() => history.length);
  await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "More", exact: true }).click();
  await manager.getByRole("menuitem", { name: "Remove" }).click();
  await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(0);
  await expect(manager).toHaveURL(managerUrl(extensionId));
  expect(await manager.evaluate(() => history.length)).toBe(length);
  await expect.poll(() => titles(manager)).toEqual(["IndexedDB API"]);
  await expect(manager.getByRole("status")).toHaveText("1 bookmark");
  await expect(manager.getByRole("grid")).toBeFocused();
  expect((await storedBookmarks()).find((row) => row.id === svelte)?.deleted).toBe(true);
});

test("removing the last listed bookmark keeps focus on the empty list, and emptying the library puts it on Import from this browser", async ({ openManager, withStore }) => {
  await seed(withStore, [LIBRARY[0] as Seed, LIBRARY[2] as Seed]);
  const manager = await openManager();
  await searchFor(manager, "sourd");
  await manager.getByRole("row", { name: /Sourdough/ }).click();
  await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "More", exact: true }).click();
  await manager.getByRole("menuitem", { name: "Remove" }).click();
  await expect(manager.locator(".empty-search p")).toHaveText("Nothing has sourd.");
  await expect(manager.getByRole("grid", { name: "Bookmarks: No matches. Nothing has sourd." })).toBeFocused();

  await searchFor(manager, "");
  await manager.getByRole("row", { name: /Svelte/ }).click();
  await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "More", exact: true }).click();
  await manager.getByRole("menuitem", { name: "Remove" }).click();
  await expect(manager.getByRole("button", { name: "Import from this browser" })).toBeFocused();
  await expect(searchField(manager)).toHaveValue("");
});

test("an open manager follows saves, edits, and removals from other pages and keeps its selection", async ({ context, openManager, openPopup, pageServer }) => {
  await savePage(context, openPopup, pageServer.url("article.html"));
  const manager = await openManager();
  await manager.getByRole("row", { name: /A test article/ }).click();
  await expect(manager.getByLabel("Title")).toHaveValue("A test article");

  await savePage(context, openPopup, pageServer.url("second.html"));
  await expect.poll(() => titles(manager)).toEqual(["A second article", "A test article"]);
  await expect(manager.getByRole("status")).toHaveText("2 bookmarks");
  await expect(manager.getByRole("row", { name: /A test article/ })).toHaveAttribute("aria-selected", "true");

  const other = await openManager();
  await other.getByRole("row", { name: /A test article/ }).click();
  await other.getByLabel("Title").fill("Edited in another tab");
  await other.getByLabel("Title").press("Enter");
  await expect.poll(() => titles(manager)).toEqual(["A second article", "Edited in another tab"]);
  await expect(manager.getByLabel("Title")).toHaveValue("Edited in another tab");

  await manager.getByLabel("Title").fill("Typed here");
  const otherAddress = await editAddress(other);
  await otherAddress.fill(pageServer.url("article.html#edited"));
  await otherAddress.press("Enter");
  await expect(shownAddress(manager)).toHaveAttribute("title", pageServer.url("article.html#edited"));
  await expect(manager.getByLabel("Title")).toHaveValue("Typed here");
  await manager.getByLabel("Title").fill("Edited in another tab");

  await other.getByRole("row", { name: /A second article/ }).click();
  await other.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "More", exact: true }).click();
  await other.getByRole("menuitem", { name: "Remove" }).click();
  await expect.poll(() => titles(manager)).toEqual(["Edited in another tab"]);
  await expect(manager.getByRole("row").first()).toHaveAttribute("aria-selected", "true");

  await other.getByRole("row", { name: /Edited in another tab/ }).click();
  await other.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "More", exact: true }).click();
  await other.getByRole("menuitem", { name: "Remove" }).click();
  await expectNotFound(manager);
  await expect(manager.getByRole("status")).toHaveText("0 bookmarks");
});

for (const [sorted, sort] of [
  ["the date sort", ""],
  ["Title A–Z", "?sort=title"],
] as const) {
  test(`an open manager keeps the row at the top of its scroll in place when a page is saved, in ${sorted}`, async ({ context, openManager, openPopup, pageServer, withStore }) => {
    await seed(withStore, pages(true));
    const manager = await openManager();
    if (sort !== "") await manager.goto(`${manager.url()}${sort}`);
    const grid = manager.getByRole("grid");
    await expect(manager.getByRole("status")).toHaveText("200 bookmarks");
    const row = await rowHeight(manager);
    await grid.evaluate((element, row) => (element.scrollTop = row * 50), row);
    const before = await rowTop(manager, "Page 050");
    if (sort === "") {
      const headers = (before - row * 50) / (await groupHeight(manager));
      expect(Number.isInteger(headers) && headers >= 3, `${headers} headers`).toBe(true);
    } else {
      expect(before).toBe(row * 50);
    }
    await grid.evaluate((element, before) => (element.scrollTop = before + 10), before);
    const top = () =>
      grid.evaluate((element) => {
        const { top } = element.getBoundingClientRect();
        return document.elementFromPoint(element.clientWidth / 2, top + 20)?.closest("[role=row]")?.querySelector(".title")?.textContent;
      });
    await expect.poll(top).toBe("Page 050");
    await savePage(context, openPopup, pageServer.url("article.html"));
    await expect(manager.getByRole("status")).toHaveText("201 bookmarks");
    expect(await top()).toBe("Page 050");
    const after = await rowTop(manager, "Page 050");
    expect(sort === "" ? [row, row + (await groupHeight(manager))] : [row]).toContain(after - before);
    expect(await grid.evaluate((element) => element.scrollTop)).toBe(after + 10);
  });
}

test.describe("the address reflects the view", () => {
  test("for a search: typing replaces one entry, reload and a new tab restore it, Back and Forward walk the views", async ({ context, extensionId, openManager, withStore }) => {
    await seed(withStore, LIBRARY);
    const manager = await openManager();
    await expect(manager.getByRole("status")).toHaveText("4 bookmarks");
    const length = () => manager.evaluate(() => history.length);
    const start = await length();

    await searchField(manager).pressSequentially("airsh");
    await expect(manager).toHaveURL(managerUrl(extensionId, "?q=airsh"));
    await expect.poll(() => titles(manager)).toEqual(["The return of the airship"]);
    expect(await length()).toBe(start + 1);
    await expect(manager).toHaveTitle("airsh – bkmrk");

    await manager.reload();
    await expect(searchField(manager)).toHaveValue("airsh");
    await expect.poll(() => titles(manager)).toEqual(["The return of the airship"]);
    await expect(manager.getByRole("status")).toHaveText("1 of 4");

    const pasted = await context.newPage();
    await pasted.goto(manager.url());
    await expect(searchField(pasted)).toHaveValue("airsh");
    await expect.poll(() => titles(pasted)).toEqual(["The return of the airship"]);

    await searchField(manager).press("Enter");
    await searchField(manager).fill("sourdough at");
    await expect(manager).toHaveURL(managerUrl(extensionId, "?q=sourdough+at"));
    await expect.poll(() => titles(manager)).toEqual(["Sourdough at home"]);

    await manager.goBack();
    await expect(manager).toHaveURL(managerUrl(extensionId, "?q=airsh"));
    await expect(searchField(manager)).toHaveValue("airsh");
    await expect.poll(() => titles(manager)).toEqual(["The return of the airship"]);
    await manager.goBack();
    await expect(manager).toHaveURL(managerUrl(extensionId));
    await expect(searchField(manager)).toHaveValue("");
    await expect(manager.getByRole("status")).toHaveText("4 bookmarks");
    await manager.goForward();
    await manager.goForward();
    await expect(searchField(manager)).toHaveValue("sourdough at");
    await expect.poll(() => titles(manager)).toEqual(["Sourdough at home"]);

    await manager.goBack();
    await expect(searchField(manager)).toHaveValue("airsh");
    await searchField(manager).press("End");
    await searchField(manager).pressSequentially("ip");
    await expect(manager).toHaveURL(managerUrl(extensionId, "?q=airship"));
    await manager.goBack();
    await expect(manager).toHaveURL(managerUrl(extensionId, "?q=airsh"));

    await searchField(manager).fill("airship");
    await searchField(manager).press("Enter");
    await searchField(manager).fill("airships");
    await expect(manager).toHaveURL(managerUrl(extensionId, "?q=airships"));
    await manager.goBack();
    await expect(manager).toHaveURL(managerUrl(extensionId, "?q=airship"));
  });

  test("for a selection: each selection adds an entry, reload and a new tab restore it, Back and Forward walk them", async ({ context, extensionId, openManager, withStore }) => {
    const [svelte, indexedDb] = await seed(withStore, LIBRARY);
    const manager = await openManager();
    await searchFor(manager, "api");
    await manager.getByRole("row").first().click();
    await expect(manager).toHaveURL(managerUrl(extensionId, `?q=api&id=${indexedDb}`));
    await expect(manager.getByLabel("Title")).toHaveValue("IndexedDB API");

    await manager.reload();
    await expect(searchField(manager)).toHaveValue("api");
    await expect(manager.getByLabel("Title")).toHaveValue("IndexedDB API");
    await expect(manager.getByRole("row").first()).toHaveAttribute("aria-selected", "true");

    const pasted = await context.newPage();
    await pasted.goto(managerUrl(extensionId, `?id=${svelte}`));
    await expect(pasted.getByLabel("Title")).toHaveValue("Svelte: cybernetically enhanced web apps");
    await expect(pasted.getByRole("status")).toHaveText("4 bookmarks");

    await searchField(manager).fill("");
    await expect(manager).toHaveURL(managerUrl(extensionId, `?id=${indexedDb}`));
    await manager.getByRole("row", { name: /Svelte/ }).click();
    await expect(manager).toHaveURL(managerUrl(extensionId, `?id=${svelte}`));
    await manager.getByRole("button", { name: "Close" }).click();
    await expect(manager).toHaveURL(managerUrl(extensionId));
    await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(0);

    await manager.goBack();
    await expect(manager.getByLabel("Title")).toHaveValue("Svelte: cybernetically enhanced web apps");
    await manager.goBack();
    await expect(manager.getByLabel("Title")).toHaveValue("IndexedDB API");
    await expect(searchField(manager)).toHaveValue("");
    await manager.goBack();
    await expect(manager).toHaveURL(managerUrl(extensionId, `?q=api&id=${indexedDb}`));
    await expect(searchField(manager)).toHaveValue("api");
    await expect.poll(() => titles(manager)).toEqual(["IndexedDB API"]);
    await manager.goForward();
    await manager.goForward();
    await expect(manager.getByLabel("Title")).toHaveValue("Svelte: cybernetically enhanced web apps");

    await searchFor(manager, "api");
    await manager.getByRole("row").first().click();
    await expect(manager).toHaveURL(managerUrl(extensionId, `?q=api&id=${indexedDb}`));
    const length = await manager.evaluate(() => history.length);
    await manager.getByRole("row").first().click();
    expect(await manager.evaluate(() => history.length)).toBe(length);
    await searchFor(manager, "api ind");
    await expect(manager).toHaveURL(managerUrl(extensionId, `?q=api+ind&id=${indexedDb}`));
    await manager.goBack();
    await expect(manager).toHaveURL(managerUrl(extensionId, `?q=api&id=${indexedDb}`));
  });

  for (const [what, id] of [
    ["a deleted bookmark", "deleted"],
    ["an id that names no bookmark", "0190d4a5-0000-7000-8000-000000000000"],
    ["a malformed id", "nonsense"],
  ] as const) {
    test(`for ${what}: shows the list and a not-found note`, async ({ extensionId, openManager, withStore }) => {
      const [kept, removed] = await seed(withStore, LIBRARY.slice(0, 2));
      await withStore((store, id) => store.apply([{ kind: "bookmark", type: "delete", id: id as never }], { actor: { type: "user" } }), removed);
      const manager = await openManager();
      await manager.goto(managerUrl(extensionId, `?id=${id === "deleted" ? removed : id}`));
      await expectNotFound(manager);
      await expect.poll(() => titles(manager)).toEqual(["Svelte: cybernetically enhanced web apps"]);
      await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Close" }).last().click();
      await expect(manager).toHaveURL(managerUrl(extensionId));
      expect(kept).toBeDefined();
    });
  }
});

test("the list works by keyboard: / focuses the search, arrows move, Enter selects, Escape closes", async ({ extensionId, openManager, withStore }) => {
  const ids = await seed(withStore, LIBRARY);
  const manager = await openManager();
  await expect.poll(() => titles(manager)).toHaveLength(4);
  const grid = manager.getByRole("grid");
  await searchField(manager).press("ArrowDown");
  await expect(grid).toBeFocused();
  await expect(grid).toHaveAttribute("aria-activedescendant", `cell-${ids[3]}`);
  await manager.keyboard.press("ArrowDown");
  await manager.keyboard.press("ArrowDown");
  await expect(grid).toHaveAttribute("aria-activedescendant", `cell-${ids[1]}`);
  await manager.keyboard.press("ArrowUp");
  await expect(grid).toHaveAttribute("aria-activedescendant", `cell-${ids[2]}`);
  await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(0);
  await manager.keyboard.press("Enter");
  await expect(manager).toHaveURL(managerUrl(extensionId, `?id=${ids[2]}`));
  await expect(manager.getByLabel("Title")).toHaveValue("Sourdough at home");
  await manager.keyboard.press("End");
  await expect(grid).toHaveAttribute("aria-activedescendant", `cell-${ids[0]}`);
  await manager.keyboard.press("Home");
  await expect(grid).toHaveAttribute("aria-activedescendant", `cell-${ids[3]}`);
  await manager.keyboard.press("Escape");
  await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(0);
  await expect(manager).toHaveURL(managerUrl(extensionId));

  await manager.keyboard.press("/");
  await expect(searchField(manager)).toBeFocused();
  await expect(searchField(manager)).toHaveValue("");
  await manager.getByRole("row").nth(1).click();
  // The pane shows the clicked bookmark before the test focuses its title, so the pane's render doesn't take the focus away.
  await expect(manager.getByLabel("Title")).toHaveValue("Sourdough at home");
  await manager.keyboard.press("ArrowDown");
  await expect(grid).toHaveAttribute("aria-activedescendant", `cell-${ids[1]}`);
  await manager.getByLabel("Title").press("/");
  await expect(manager.getByLabel("Title")).toBeFocused();
  await searchField(manager).press("Escape");
  await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(1);

  await manager.goto(managerUrl(extensionId, `?id=${ids[1]}`));
  await expect.poll(() => titles(manager)).toHaveLength(4);
  await searchField(manager).press("ArrowDown");
  await expect(grid).toHaveAttribute("aria-activedescendant", `cell-${ids[1]}`);
  await manager.keyboard.press("ArrowDown");
  await searchField(manager).focus();
  await searchField(manager).press("ArrowDown");
  await expect(grid).toHaveAttribute("aria-activedescendant", `cell-${ids[0]}`);
});

test("a plain click on a row's title selects it, and a modified click opens the page in a new tab", async ({ context, openManager, openPopup, pageServer }) => {
  await savePage(context, openPopup, pageServer.url("article.html"));
  const manager = await openManager();
  const link = manager.getByRole("row").first().getByRole("link");
  await link.click();
  await expect(manager.getByLabel("Title")).toHaveValue("A test article");
  await expect(manager.getByRole("grid")).toBeFocused();
  await expect(manager).toHaveURL(/manager\.html\?id=/);
  const [opened] = await Promise.all([context.waitForEvent("page"), link.click({ modifiers: ["ControlOrMeta"] })]);
  await expect(opened).toHaveURL(pageServer.url("article.html"));
  await expect(manager).toHaveURL(/manager\.html\?id=/);
});

test.describe("the search index", () => {
  test("search and counts survive a service-worker restart and the offscreen document closing, and the index catches up from its files", async ({ context, extensionPage, openManager, openPopup, pageServer, serviceWorker, stopServiceWorker, withStore }) => {
    await seed(withStore, LIBRARY);
    const manager = await openManager();
    await searchFor(manager, "zeppelins");
    await expect.poll(() => titles(manager)).toEqual(["The return of the airship"]);
    expect(await searchStats(extensionPage)).toMatchObject({ ok: true, result: { status: "ready", loaded: "missing", documents: 4 } });

    await stopServiceWorker();
    expect(await searchStats(extensionPage)).toMatchObject({ ok: true, result: { status: "ready", loaded: "missing", documents: 4 } });
    await savePage(context, openPopup, pageServer.url("article.html"));
    await searchFor(manager, "test article");
    await expect.poll(() => titles(manager)).toEqual(["A test article"]);

    await serviceWorker.evaluate(() => chrome.offscreen.closeDocument());
    expect(await searchStats(extensionPage)).toMatchObject({ ok: true, result: { status: "closed" } });
    await seed(withStore, [{ address: "https://example.com/kestrel", title: "Kestrel sightings" }]);
    await searchFor(manager, "kestrel");
    await expect.poll(() => titles(manager)).toEqual(["Kestrel sightings"]);
    await searchFor(manager, "atlantic");
    await expect.poll(() => titles(manager)).toEqual(["The return of the airship"]);
    expect(await searchStats(extensionPage)).toMatchObject({ ok: true, result: { status: "ready", loaded: "opened", documents: 6 } });
    expect(await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "counts" }))).toMatchObject({ ok: true, result: { all: 6, archived: 0, building: false } });
  });

  test("catches up on a merged entry stamped before every local entry, without a rebuild", async ({ extensionPage, openManager, withStore }) => {
    await seed(withStore, LIBRARY.slice(0, 1));
    const manager = await openManager();
    await expect(manager.getByRole("status")).toHaveText("1 bookmark");
    await withStore(
      async (store, { id, device }) => {
        const stamp = `${(Date.now() - 86_400_000).toString(16).padStart(12, "0")}-0000-${device}`;
        await store.merge([
          {
            v: 1,
            stamp: stamp as never,
            group: id as never,
            actor: { type: "user" },
            op: { kind: "bookmark", type: "create", id: id as never, createdAt: Date.now() - 86_400_000, set: { address: "https://laptop.example/", title: "Merged from the laptop", notes: "", text: "", archived: false } as never, add: {} },
          },
        ]);
      },
      { id: "0190d4a5-0000-7000-8000-000000000001", device: "bbbbbbbbbbbbbbbb" },
    );
    await manager.reload();
    await searchFor(manager, "laptop");
    await expect.poll(() => titles(manager)).toEqual(["Merged from the laptop"]);
    expect(await searchStats(extensionPage)).toMatchObject({ ok: true, result: { status: "ready", loaded: "missing", documents: 2 } });
  });

  test("scrolling and Ctrl+A list every match once while merges and writes change the index between page reads", async ({ extensionPage, openManager, storedBookmarks, withStore }) => {
    test.setTimeout(180_000);
    const text = (i: number, words: number) => Array.from({ length: words }, (_, j) => (i % 10 !== 9 && (i + j) % 5 === 0 ? "common" : "filler")).join(" ");
    // Notes of distinct words make segments too large to merge with the commit that makes them due.
    const notes = (i: number) => Array.from({ length: 800 }, (_, j) => `n${i}x${j}`).join(" ");
    const stats = async () => ((await searchStats(extensionPage)) as { result: { mergesLeft: number; timings: { merges: number } } }).result;
    const manager = await openManager();
    const ids: string[] = [];
    for (let batch = 0; batch < 4; batch++) {
      const seeds = Array.from({ length: 150 }, (_, n) => batch * 150 + n).map((i) => ({ address: `https://example.com/page/${i}`, title: `Page ${i}`, text: text(i, i % 3 === 0 ? 400 : 5 + (i % 23)), notes: notes(i), age: (600 - i) / 100 }));
      ids.push(...(await seed(withStore, seeds)));
      // A request after each batch makes the index commit it as its own segment.
      await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "counts" }));
    }
    await expect.poll(async () => (await stats()).mergesLeft, { timeout: 60_000 }).toBe(0);
    const matching = ids.filter((_, i) => i % 10 !== 9);
    await searchFor(manager, "common");
    await expect(manager.getByRole("status")).toHaveText("540 of 600");
    const settled = await stats();
    // New text for the long pages leaves their old documents deleted in the segments, until the merges that erase the old text.
    await withStore(
      async (store, { ids, texts }) => {
        await store.apply(
          ids.map((id, n) => ({ kind: "bookmark" as const, type: "update" as const, id: id as never, set: { text: texts[n] as string } })),
          { actor: { type: "user" } },
        );
      },
      { ids: ids.filter((_, i) => i % 3 === 0), texts: ids.map((_, i) => i).filter((i) => i % 3 === 0).map((i) => text(i, 5 + (i % 11))) },
    );
    await manager.reload();
    await expect(manager.getByRole("status")).toHaveText("540 of 600");
    await expect.poll(async () => (await stats()).timings.merges, { timeout: 60_000 }).toBeGreaterThan(settled.timings.merges);
    await expect.poll(async () => (await stats()).mergesLeft, { timeout: 60_000 }).toBe(0);

    const grid = manager.getByRole("grid");
    await expect(grid).toHaveAttribute("aria-rowcount", "540");
    const row = await rowHeight(manager);
    const view = Math.floor((await grid.evaluate((element) => element.clientHeight)) / row);
    const shown = () =>
      grid.getByRole("row").evaluateAll((rows) =>
        rows.flatMap((element) => {
          const id = element.querySelector("[role=gridcell][id^=cell-]")?.id.slice("cell-".length);
          return id === undefined ? [] : [[Number(element.getAttribute("aria-rowindex")), id] as [number, string]];
        }),
      );
    const mergeAll = () => extensionPage.evaluate(() => chrome.runtime.sendMessage({ target: "bkmrk-offscreen", type: "engine", request: { type: "mergeAll" } }));
    const seen = new Map<number, string>();
    for (let top = 0; top < 540; top += view) {
      if (top >= 270 && top < 270 + view) await withStore(async (store, id) => void (await store.apply([{ kind: "bookmark", type: "update", id: id as never, set: { title: "Renamed" } }], { actor: { type: "user" } })), ids[9] as string);
      await grid.evaluate((element, at) => (element.scrollTop = at), top * row);
      const end = Math.min(540, top + view);
      await expect.poll(async () => (await shown()).filter(([index]) => index > top && index <= end).length).toBe(end - top);
      for (const [index, id] of await shown()) if (index > top && index <= end) seen.set(index, id);
      await mergeAll();
    }
    expect([...seen.keys()].sort((a, b) => a - b)).toEqual(Array.from({ length: 540 }, (_, i) => i + 1));
    expect(new Set(seen.values()).size).toBe(540);
    expect([...seen.values()].sort()).toEqual([...matching].sort());

    await grid.focus();
    await manager.keyboard.press("ControlOrMeta+a");
    await expect(selectedCount(manager)).toHaveText("540 selected");
    await fileTicks(manager, "everything");
    await expect(manager.locator(".toast-text")).toHaveText("Added “everything” to 540 bookmarks", { timeout: 60_000 });
    const tagged = (await storedBookmarks()).filter((bookmark) => bookmark.tags.includes("everything")).map((bookmark) => bookmark.id);
    expect(tagged.sort()).toEqual([...matching].sort());
  });

  test("the selection keeps its ticks and waits while the index rebuilds", async ({ extensionPage, openManager, serviceWorker, withStore }) => {
    test.setTimeout(120_000);
    await seed(withStore, Array.from({ length: 3000 }, (_, i) => ({ address: `https://example.com/item/${i}`, title: `Item ${i}`, age: (3000 - i) / 1000 })));
    const manager = await openManager();
    await expect(manager.getByRole("status")).toHaveText("3,000 bookmarks", { timeout: 60_000 });
    await expect(manager.getByText(/More results will show up as it goes\./)).toHaveCount(0);
    await manager.getByRole("grid").focus();
    await manager.keyboard.press("ControlOrMeta+a");
    const selection = manager.getByRole("region", { name: "Selection" });
    await expect(selectedCount(manager)).toHaveText("3,000 selected");
    await expect(selection.getByText("Indexing…")).toHaveCount(0);
    // This file marks the index damaged, so the next engine builds it again, in chunks.
    await serviceWorker.evaluate(() => chrome.offscreen.closeDocument());
    await extensionPage.evaluate(async () => void (await (await navigator.storage.getDirectory()).getDirectoryHandle("search")).getFileHandle("damaged", { create: true }));
    const first = manager.getByRole("row").first().getByRole("checkbox", { name: "Select" });
    await first.uncheck();
    await expect(selection.getByText("Indexing…")).toBeVisible();
    await expect(selectedCount(manager)).toHaveText("2,999 selected");
    await expect.poll(() => searchStats(extensionPage), { timeout: 60_000 }).toMatchObject({ ok: true, result: { status: "ready", documents: 3000 } });
    await expect(selection.getByText("Indexing…")).toHaveCount(0);
    await expect(selectedCount(manager)).toHaveText("2,999 selected");
    await expect(first).not.toBeChecked();
    await expect(manager.getByRole("row").nth(1).getByRole("checkbox", { name: "Select" })).toBeChecked();
    await expect(selectedCount(manager)).toHaveText("2,999 selected");
  });

  test("a search in flight when the background stops is answered by the restarted background", async ({ extensionPage, openManager, stopServiceWorker, withStore }) => {
    await seed(withStore, LIBRARY.slice(0, 3));
    // The engine opens the database and builds the index first, since opening the database waits behind the hold below.
    expect(await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "counts" }))).toMatchObject({ ok: true, result: { all: 3 } });
    await seed(withStore, LIBRARY.slice(3));
    await holdWrites(extensionPage);
    const manager = await openManager();
    await manager.waitForTimeout(1_000);
    await expect(manager.getByRole("status")).toHaveText("Loading…");
    await stopServiceWorker();
    await releaseWrites(extensionPage);
    await expect(manager.getByRole("status")).toHaveText("4 bookmarks");
    await expect.poll(() => titles(manager)).toHaveLength(4);
  });

  test("a request port carries one reply, ignores a second request, and closes", async ({ extensionPage }) => {
    const replies = await extensionPage.evaluate(
      (name) =>
        new Promise<unknown[]>((resolve) => {
          const port = chrome.runtime.connect({ name });
          const received: unknown[] = [];
          port.onMessage.addListener((reply) => received.push(reply));
          port.onDisconnect.addListener(() => resolve(received));
          port.postMessage({ type: "counts" });
          port.postMessage({ type: "collections" });
        }),
      REQUEST_PORT,
    );
    expect(replies).toEqual([{ ok: true, result: expect.objectContaining({ all: 0, unfiled: 0 }) }]);
  });

  test("shows a note while the index builds, reads only the pages in view deep in 6,000 matches, and Ctrl+A ticks every match of a search", async ({ openManager, extensionPage, serviceWorker, storedBookmarks, withStore }) => {
    test.setTimeout(180_000);
    const count = 6000;
    await seed(
      withStore,
      Array.from({ length: count }, (_, i) => ({ address: `https://example.com/item/${i}`, title: `${i % 12 === 0 ? "Shallow" : "Deep"} item ${i}`, age: (count - i) / 1000 })),
    );
    const manager = await openManager();
    await expect(manager.getByText(/More results will show up as it goes\./)).toBeVisible();
    await expect(manager.getByRole("status")).toHaveText("6,000 bookmarks", { timeout: 60_000 });
    await expect(manager.getByText(/More results will show up as it goes\./)).toHaveCount(0);
    await expect(manager.getByRole("treeitem").filter({ has: manager.locator(".label", { hasText: /^All$/ }) }).locator(".count")).toHaveText("6,000");
    // The list reads again from the top when a build or merge ends, so wait for the last one before loading more.
    await expect.poll(() => searchStats(extensionPage)).toMatchObject({ ok: true, result: { status: expect.stringMatching(/^(ready|closed)$/) as unknown as string, mergesLeft: 0 } });
    await manager.reload();
    await expect(manager.getByRole("status")).toHaveText("6,000 bookmarks");
    const grid = manager.getByRole("grid");
    await expect(grid).toHaveAttribute("aria-rowcount", "6000");

    await serviceWorker.evaluate((name) => {
      const pages: [number, number][] = [];
      Object.assign(globalThis, { pagesRead: pages });
      chrome.runtime.onConnect.addListener((port) => {
        if (port.name !== name) return;
        port.onMessage.addListener((message) => {
          const request = message as { type: string; offset?: number; limit?: number };
          if (request.type === "search") pages.push([request.offset ?? 0, request.limit ?? 0]);
        });
      });
    }, REQUEST_PORT);
    const pagesRead = () => serviceWorker.evaluate(() => (globalThis as unknown as { pagesRead: [number, number][] }).pagesRead);
    const row = await rowHeight(manager);
    await grid.evaluate((element, row) => (element.scrollTop = row * 4500), row);
    await expect.poll(() => titles(manager)).toContain("Deep item 1499");
    expect(await pagesRead()).toEqual([[4400, 200]]);
    await grid.evaluate((element) => (element.scrollTop = element.scrollHeight));
    await expect.poll(() => titles(manager)).toContain("Shallow item 0");
    await expect(manager.getByRole("row", { name: /Shallow item 0/ })).toHaveAttribute("aria-rowindex", "6000");
    expect((await pagesRead()).every(([offset, limit]) => limit === 200 && (offset === 4400 || offset >= 5600))).toBe(true);

    await searchFor(manager, "deep");
    await expect(manager.getByRole("status")).toHaveText("5,500 of 6,000");
    await grid.focus();
    await manager.keyboard.press("ControlOrMeta+a");
    await expect(selectedCount(manager)).toHaveText("5,500 selected");
    await fileTicks(manager, "deep");
    await expect(manager.locator(".toast-text")).toHaveText("Added “deep” to 5,500 bookmarks", { timeout: 60_000 });
    const stored = await storedBookmarks();
    const tagged = {
      deep: stored.filter((bookmark) => bookmark.title.startsWith("Deep") && bookmark.tags.includes("deep")).length,
      shallow: stored.filter((bookmark) => bookmark.title.startsWith("Shallow") && bookmark.tags.includes("deep")).length,
    };
    expect(tagged).toEqual({ deep: 5500, shallow: 0 });
  });

  test("lists a few thousand bookmarks rendering only the rows in view, scrolls to the oldest, and searches them", async ({ extensionId, openManager, serviceWorker, withStore }) => {
    const count = 3000;
    const ids = await seed(
      withStore,
      Array.from({ length: count }, (_, i) => ({
        address: `https://example.com/item/${i}`,
        title: `Item ${i} of the library`,
        text: i % 100 === 7 ? `rare marker ${i}` : "common page text",
        age: (count - i) / 20,
      })),
    );
    const manager = await openManager();
    await expect(manager.getByRole("status")).toHaveText("3,000 bookmarks", { timeout: 15_000 });
    await expect.poll(() => titles(manager)).toContain("Item 2999 of the library");
    const rendered = () => manager.getByRole("row").count();
    expect(await rendered()).toBeLessThan(60);
    const grid = manager.getByRole("grid");
    await expect(grid).toHaveAttribute("aria-rowcount", "3000");
    const scrollTop = () => grid.evaluate((element) => element.scrollTop);
    const row = await rowHeight(manager);
    await serviceWorker.evaluate((name) => {
      const read: string[] = [];
      Object.assign(globalThis, { rowsRead: read });
      chrome.runtime.onConnect.addListener((port) => {
        if (port.name !== name) return;
        port.onMessage.addListener((message) => {
          const request = message as { type: string; ids: string[] };
          if (request.type === "bookmarks") read.push(...request.ids);
        });
      });
    }, REQUEST_PORT);
    const rowsRead = () => serviceWorker.evaluate(() => (globalThis as unknown as { rowsRead: string[] }).rowsRead);

    await grid.evaluate((element, row) => (element.scrollTop = row * 1000), row);
    await expect.poll(() => titles(manager)).toContain("Item 1999 of the library");
    const first = await grid.evaluate((element) => {
      const { top } = element.getBoundingClientRect();
      const rows = [...element.querySelectorAll("[role=row]")].filter((row) => row.getBoundingClientRect().top >= top - 0.5);
      return Math.min(...rows.map((row) => Number(row.getAttribute("aria-rowindex"))));
    });
    expect(first).toBeLessThan(1000);
    expect(first).toBeGreaterThan(990);
    await grid.focus();
    await expect(grid).toHaveAttribute("aria-activedescendant", `cell-${ids[count - first]}`);
    await manager.keyboard.press("ArrowDown");
    await expect(grid).toHaveAttribute("aria-activedescendant", `cell-${ids[count - first - 1]}`);
    await manager.waitForTimeout(250);
    expect(await scrollTop()).toBe(row * 1000);

    const before = (await rowsRead()).length;
    await grid.evaluate((element, row) => (element.scrollTop = row * 1003), row);
    await expect.poll(async () => (await rowsRead()).length).toBeGreaterThan(before);
    const read = await rowsRead();
    expect(new Set(read).size).toBe(read.length);

    await grid.evaluate((element) => (element.scrollTop = element.scrollHeight));
    await expect.poll(() => titles(manager)).toContain("Item 0 of the library");
    expect(await rendered()).toBeLessThan(60);
    await expect(manager.getByRole("row", { name: /Item 0 of the library/ })).toHaveAttribute("aria-rowindex", "3000");

    await manager.keyboard.press("End");
    const lastCell = `cell-${ids[0]}`;
    await expect(grid).toHaveAttribute("aria-activedescendant", lastCell);
    const page = await grid.evaluate((element, row) => Math.floor(element.clientHeight / row) - 1, row);
    await manager.keyboard.press("PageUp");
    await expect(grid).toHaveAttribute("aria-activedescendant", `cell-${ids[page]}`);
    await expect(manager.locator(`#cell-${ids[page]}`)).toBeInViewport();
    await manager.keyboard.press("PageDown");
    await expect(grid).toHaveAttribute("aria-activedescendant", lastCell);
    await grid.evaluate((element) => (element.scrollTop = 0));
    await expect.poll(() => titles(manager)).toContain("Item 2999 of the library");
    await expect(manager.locator(`#${lastCell}`)).toHaveCount(1);
    await manager.keyboard.press("End");
    await expect(manager.locator(`#${lastCell}`)).toBeInViewport();
    await manager.keyboard.press("Home");
    await expect(manager.locator(`#cell-${ids[2999]}`)).toBeInViewport();

    await grid.evaluate((element, row) => (element.scrollTop = row * 1000), row);
    await searchFor(manager, "item");
    await expect(manager.getByRole("status")).toHaveText("3,000 of 3,000");
    await expect.poll(() => grid.evaluate((element) => element.scrollTop)).toBe(0);

    await searchFor(manager, "rare marker");
    await expect(manager.getByRole("status")).toHaveText("30 of 3,000");
    await searchFor(manager, "item 1234");
    await expect(manager.getByRole("status")).toHaveText("1 of 3,000");
    await expect.poll(() => titles(manager)).toEqual(["Item 1234 of the library"]);

    await manager.goto(managerUrl(extensionId, `?id=${ids[0]}`));
    await expect(manager.getByRole("row", { name: /Item 0 of the library/ })).toBeInViewport();
  });
});

// The largest stamp: with it in the log, the clock has no later one to give, so
// every write throws ClockError. With `breakSearch`, a malformed `changes` row
// also makes every search throw until it's deleted.
const LAST_STAMP = "ffffffffffff-ffff-ffffffffffffffff";
const BROKEN_CHANGE = 1_000_000_000;

function editLog(page: Page, edit: "put" | "delete", breakSearch = false): Promise<void> {
  return page.evaluate(
    ([edit, stamp, seq, breakSearch]) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("bkmrk");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(["log", "changes"], "readwrite");
          if (edit === "put") {
            tx.objectStore("log").put({ stamp });
            if (breakSearch) tx.objectStore("changes").put({ seq, bookmarks: [{}], collections: false });
          } else {
            tx.objectStore("log").delete(stamp);
            tx.objectStore("changes").delete(seq);
          }
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    [edit, LAST_STAMP, BROKEN_CHANGE, breakSearch] as const,
  );
}

test("shows failed searches, edits, and removals, and recovers", async ({ expectError, extensionPage, openManager, storedBookmarks, withStore }) => {
  expectError(/search failed: Error: Failed to execute 'get' on 'IDBObjectStore': The parameter is not a valid key/);
  // The pane reads the bookmark's suggested tags a moment after it shows, which fails if the broken log is in place by then.
  expectError(/suggestTags failed: Error: Failed to execute 'get' on 'IDBObjectStore': The parameter is not a valid key/, [0, 1]);
  // Enter in the title commits, and so does leaving it, and Save in the address dialog commits: three fail.
  expectError(/commit failed: ClockError: the clock has no stamps left/, 3);
  expectError(/remove failed: ClockError: the clock has no stamps left/);
  const [svelte] = await seed(withStore, LIBRARY.slice(0, 1));
  const manager = await openManager();
  await manager.getByRole("row").first().click();
  await editLog(extensionPage, "put", true);

  await searchField(manager).fill("svelte");
  await expect(manager.getByRole("status")).toHaveText("Couldn't search.");
  const title = manager.getByLabel("Title");
  await title.fill("Renamed");
  await title.press("Enter");
  await expect(manager.getByRole("alert")).toHaveText("Couldn't save the title.");
  await expect(title).toHaveAccessibleDescription("Couldn't save the title.");
  let address = await editAddress(manager);
  await address.fill("https://svelte.dev/");
  await address.press("Enter");
  await expect(manager.getByRole("dialog", { name: "Edit address" }).getByRole("alert")).toHaveText("Couldn't save the address.");
  await expect(address).toHaveAccessibleDescription(/^Couldn't save the address\. This is a different page, so /);
  await address.press("Escape");
  await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "More", exact: true }).click();
  await manager.getByRole("menuitem", { name: "Remove" }).click();
  await expect(manager.getByText("Couldn't remove the bookmark.")).toBeVisible();
  expect(await storedBookmarks()).toMatchObject([{ id: svelte, title: LIBRARY[0]?.title, address: LIBRARY[0]?.address, deleted: false }]);

  await editLog(extensionPage, "delete");
  address = await editAddress(manager);
  await address.fill("https://svelte.dev/");
  await address.press("Enter");
  await expect(manager.getByRole("dialog")).toHaveCount(0);
  await expect(manager.getByRole("alert")).toHaveCount(0);
  expect(await storedBookmarks()).toMatchObject([{ title: "Renamed", address: "https://svelte.dev/" }]);
  await searchField(manager).fill("renamed");
  await expect(manager.getByRole("status")).toHaveText("1 of 1");
});

test("a title that failed to write doesn't carry over to the next bookmark edited", async ({ countErrors, expectError, extensionPage, openManager, storedBookmarks, withStore }) => {
  const failed = /commit failed: ClockError: the clock has no stamps left/;
  // Enter commits, and so does the pane as it closes with the failed draft.
  expectError(failed, 2);
  await seed(withStore, LIBRARY.slice(0, 2));
  const manager = await openManager();
  await expect.poll(() => titles(manager)).toHaveLength(2);
  await manager.getByRole("row", { name: /Svelte/ }).click();
  await editLog(extensionPage, "put");
  // Text set without focusing the field fires no change event when the next row is selected, so only Enter and the closing pane commit.
  await manager.evaluate(() => {
    const field = document.getElementById("bookmark-title") as HTMLTextAreaElement;
    field.value = "Typed for Svelte";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  await expect(manager.getByRole("alert")).toHaveText("Couldn't save the title.");

  await manager.getByRole("row", { name: /IndexedDB/ }).click();
  const title = manager.getByLabel("Title");
  await expect(title).toHaveValue("IndexedDB API");
  await expect.poll(() => countErrors(failed)).toBe(2);
  await editLog(extensionPage, "delete");
  const address = await editAddress(manager);
  await address.fill("https://developer.mozilla.org/docs/IndexedDB");
  await address.press("Enter");
  await expect.poll(async () => (await storedBookmarks())[1]?.address).toBe("https://developer.mozilla.org/docs/IndexedDB");
  expect(await storedBookmarks()).toMatchObject([{ title: LIBRARY[0]?.title }, { title: LIBRARY[1]?.title }]);
});

test("arrow keys stop at the ends of the list, modified keys pass through, and a row without a title shows its address", async ({ openManager, withStore }) => {
  const [untitled, titled] = await seed(withStore, [
    { address: "https://example.com/untitled", title: "", age: 1 },
    { address: "https://example.com/titled", title: "Titled" },
  ]);
  const manager = await openManager();
  await expect.poll(() => titles(manager)).toEqual(["Titled", "https://example.com/untitled"]);
  const grid = manager.getByRole("grid");
  await searchField(manager).press("ArrowDown");
  await expect(grid).toHaveAttribute("aria-activedescendant", `cell-${titled}`);
  await manager.keyboard.press("ArrowUp");
  await expect(grid).toHaveAttribute("aria-activedescendant", `cell-${titled}`);
  await manager.keyboard.press("Control+ArrowDown");
  await expect(grid).toHaveAttribute("aria-activedescendant", `cell-${titled}`);
  await manager.keyboard.press("ArrowDown");
  await manager.keyboard.press("ArrowDown");
  await expect(grid).toHaveAttribute("aria-activedescendant", `cell-${untitled}`);
});

test("the pane writes its unwritten draft when it closes, a failed one included", async ({ expectError, extensionPage, openManager, storedBookmarks, withStore }) => {
  expectError(/commit failed: ClockError: the clock has no stamps left/);
  const [svelte, indexedDb] = await seed(withStore, LIBRARY.slice(0, 2));
  const manager = await openManager();
  const storedTitle = async (id: string | undefined) => (await storedBookmarks()).find((row) => row.id === id)?.title;
  // Text set without focusing the field fires no change event when the pane closes, so only the pane's own commit writes it.
  const type = (value: string, enter: boolean) =>
    manager.evaluate(
      ([value, enter]) => {
        const field = document.getElementById("bookmark-title") as HTMLTextAreaElement;
        field.value = value;
        field.dispatchEvent(new Event("input", { bubbles: true }));
        if (enter) field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      },
      [value, enter] as const,
    );

  await manager.getByRole("row", { name: /Svelte/ }).click();
  await type("Closed with the pane", false);
  await manager.getByRole("button", { name: "Close" }).click();
  await expect.poll(() => storedTitle(svelte)).toBe("Closed with the pane");

  await manager.getByRole("row", { name: /IndexedDB/ }).click();
  await editLog(extensionPage, "put");
  await type("Failed, then closed", true);
  await expect(manager.getByRole("alert")).toHaveText("Couldn't save the title.");
  await editLog(extensionPage, "delete");
  await manager.getByRole("button", { name: "Close" }).click();
  await expect.poll(() => storedTitle(indexedDb)).toBe("Failed, then closed");
});

test("a pasted address finds its bookmark, with an uppercase host, its default port, or dot segments too, http, https, and www don't keep a search from matching, and a query of punctuation matches nothing", async ({ context, openManager, openPopup, pageServer, withStore }) => {
  await seed(withStore, LIBRARY);
  const saved = pageServer.url("article.html?ref=feed&page=2#part-3");
  await savePage(context, openPopup, saved);
  const manager = await openManager();
  await expect(manager.getByRole("status")).toHaveText("5 bookmarks");

  const cases: [string, string[]][] = [
    [saved, ["A test article"]],
    [LIBRARY[0]?.address ?? "", ["Svelte: cybernetically enhanced web apps"]],
    ["https://EXAMPLE.com:443/./recipes/../recipes/bread", ["Sourdough at home"]],
    [`  ${LIBRARY[3]?.address ?? ""} `, ["The return of the airship"]],
    ["www.news", ["The return of the airship"]],
    ["zeppelins www", ["The return of the airship"]],
  ];
  for (const [text, expected] of cases) {
    await searchFor(manager, text);
    await expect(manager.getByRole("status"), text).toHaveText(`${expected.length} of 5`);
    await expect.poll(() => titles(manager), { message: text }).toEqual(expected);
  }

  await searchFor(manager, "!!!");
  await expect(manager.getByRole("status")).toHaveText("0 of 5");
  await expect(manager.locator(".empty-search p")).toHaveText("Nothing has !!!.");
});

test("a rejected address in the dialog writes nothing and leaves with the dialog, and the title written after it, on Enter, Tab, or the pane closing, keeps the stored address", async ({
  openManager,
  storedBookmarks,
  storedLog,
  withStore,
}) => {
  const [svelte] = await seed(withStore, LIBRARY.slice(0, 2));
  const manager = await openManager();
  await manager.getByRole("row", { name: /Svelte/ }).click();
  const title = manager.getByRole("region", { name: "Bookmark" }).getByRole("textbox", { name: "Title" });
  const dialog = manager.getByRole("dialog", { name: "Edit address" });
  const stored = async () => (await storedBookmarks()).find((row) => row.id === svelte);
  const logged = (await storedLog()).length;
  const reject = async (rejected: string, reason: string) => {
    const address = await editAddress(manager);
    await address.fill(rejected);
    await address.press("Enter");
    await expect(dialog.getByRole("alert")).toHaveText(reason);
    await expect(address).toHaveAttribute("aria-invalid", "true");
    await expect(address).toHaveValue(rejected);
    await address.press("Escape");
    await expect(dialog).toHaveCount(0);
  };

  for (const [rejected, reason, key, renamed] of [
    ["not an address", "Enter an http or https address.", "Enter", "Renamed after an invalid address"],
    [LIBRARY[1]?.address ?? "", "Another bookmark has this address.", "Tab", "Renamed after a taken address"],
  ] as const) {
    await reject(rejected, reason);
    await title.fill(renamed);
    await title.press(key);
    await expect.poll(async () => (await stored())?.title, { message: key }).toBe(renamed);
    await expect(shownAddress(manager)).toHaveAttribute("title", LIBRARY[0]?.address ?? "");
    expect((await stored())?.address).toBe(LIBRARY[0]?.address);
  }

  await reject("not an address", "Enter an http or https address.");
  await title.fill("Typed before closing");
  await manager.getByRole("button", { name: "Close" }).click();
  await expect.poll(async () => (await stored())?.title).toBe("Typed before closing");
  expect((await stored())?.address).toBe(LIBRARY[0]?.address);
  // Three title updates; the rejected addresses wrote nothing.
  expect(await storedLog()).toHaveLength(logged + 3);
  await manager.getByRole("row", { name: /Typed before closing/ }).click();
  const address = await editAddress(manager);
  await expect(address).toHaveValue(LIBRARY[0]?.address ?? "");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
});

test("Escape in the search field clears it as typing does, and Escape during an input method's composition does nothing", async ({ extensionId, openManager, withStore }) => {
  await seed(withStore, LIBRARY);
  const manager = await openManager();
  await expect(manager.getByRole("status")).toHaveText("4 bookmarks");
  const length = () => manager.evaluate(() => history.length);
  const escape = (target: "#bookmark-title" | "input[type=search]", isComposing: boolean) =>
    manager.locator(target).evaluate((field, isComposing) => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing, bubbles: true, cancelable: true })), isComposing);

  await searchFor(manager, "airsh");
  await searchField(manager).press("Enter");
  const committed = await length();
  expect(await escape("input[type=search]", true)).toBe(true);
  await expect(searchField(manager)).toHaveValue("airsh");
  expect(await escape("input[type=search]", false)).toBe(false);
  await expect(searchField(manager)).toHaveValue("");
  await expect(manager).toHaveURL(managerUrl(extensionId));
  await expect(manager.getByRole("status")).toHaveText("4 bookmarks");
  expect(await length()).toBe(committed + 1);
  await manager.goBack();
  await expect(searchField(manager)).toHaveValue("airsh");

  // Chrome draws its own clear button about 18 pixels in from a search field's right edge; a click there must leave the text.
  const box = await searchField(manager).boundingBox();
  await searchField(manager).click({ position: { x: (box?.width ?? 0) - 18, y: (box?.height ?? 0) / 2 } });
  await expect(searchField(manager)).toHaveValue("airsh");
  await searchField(manager).press("Escape");
  await expect(searchField(manager)).toHaveValue("");
  await expect(manager).toHaveURL(managerUrl(extensionId));
  expect(await length()).toBe(committed + 1);
  await manager.goBack();
  await expect(searchField(manager)).toHaveValue("airsh");
  await searchField(manager).fill("tag:x airsh");
  await searchField(manager).blur();
  await expect(manager.getByRole("button", { name: "Edit filter tag:x" })).toBeVisible();
  await searchField(manager).press("Escape");
  await expect(searchField(manager)).toHaveValue("");
  await expect(manager.getByRole("button", { name: /^Edit filter / })).toHaveCount(0);
  await manager.goBack();
  await expect(searchField(manager)).toHaveValue("airsh");

  await manager.getByRole("row").first().click();
  await expect(manager.getByLabel("Title")).toHaveValue("The return of the airship");
  expect(await escape("#bookmark-title", true)).toBe(true);
  await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(1);
  await manager.getByLabel("Title").press("Escape");
  await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(1);
  await expect(manager.getByLabel("Title")).not.toBeFocused();
  await manager.keyboard.press("Escape");
  await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(0);
});

for (const [sorted, sort] of [
  ["the date sort", ""],
  ["Title A–Z", "?sort=title"],
] as const) {
  test(`rows grow with the root font size, show all of their text, and stay in place as the list scrolls, in ${sorted}`, async ({ openManager, withStore }) => {
    await seed(withStore, pages(true));
    const manager = await openManager();
    if (sort !== "") await manager.goto(`${manager.url()}${sort}`);
    await expect(manager.getByRole("status")).toHaveText("200 bookmarks");
    const grid = manager.getByRole("grid");
    // Rows are 36/14 of the root size, so sizes in multiples of 7 pixels keep them on whole pixels.
    for (const size of ["14px", "21px", "28px"]) {
      await manager.evaluate((size) => (document.documentElement.style.fontSize = size), size);
      const rem = Number.parseFloat(size);
      await expect.poll(() => rowHeight(manager), { message: size }).toBeCloseTo((rem * 36) / 14, 1);
      const row = await rowHeight(manager);
      const group = rem * 2;
      if (sort === "") await expect.poll(() => groupHeight(manager), { message: size }).toBeCloseTo(group, 1);
      const overflows = await manager.getByRole("gridcell").evaluateAll((cells) =>
        cells.flatMap((cell) => {
          const bottom = (cell.closest("[role=row]") as HTMLElement).getBoundingClientRect().bottom;
          return [...cell.querySelectorAll(".title, .site, .detail, .chip, .date")].filter((part) => part.getBoundingClientRect().bottom > bottom + 0.01).map(() => cell.textContent);
        }),
      );
      expect(overflows, size).toEqual([]);
      // The list keeps its place when the font size changes, which can undo a scroll made at once.
      await expect(async () => {
        await grid.evaluate((element, row) => (element.scrollTop = row * 120), row);
        await expect(manager.getByRole("row", { name: /Page 120/ })).toBeAttached({ timeout: 1_000 });
      }).toPass();
      const target = await rowTop(manager, "Page 120");
      const above = (target - row * 120) / group;
      expect(Math.abs(above - Math.round(above)) < 0.01 && (sort === "" ? above >= 5 : above === 0), `${above} headers at ${size}`).toBe(true);
      await grid.evaluate((element, target) => (element.scrollTop = target), target);
      await expect
        .poll(() =>
          grid.evaluate((element) => {
            const { top } = element.getBoundingClientRect();
            const found = document.elementFromPoint(element.clientWidth / 2, top + 1)?.closest("[role=row]");
            return { title: found?.querySelector(".title")?.textContent, offset: found && Math.round(found.getBoundingClientRect().top - top) };
          }),
        )
        .toEqual({ title: "Page 120", offset: 0 });
      await expect(grid).toHaveAttribute("aria-rowcount", "200");
      const height = await manager.locator(".rows").evaluate((rows) => rows.getBoundingClientRect().height);
      const groups = (height - row * 200) / group;
      expect(Math.abs(groups - Math.round(groups)) < 0.01 && (sort === "" ? groups >= 13 : groups === 0), `${groups} headers in all at ${size}`).toBe(true);
    }
  });
}

test("a draft typed while another page removes the bookmark writes nothing, and the pane says the bookmark is gone", async ({ openManager, storedBookmarks, storedLog, withStore }) => {
  const [svelte, indexedDb] = await seed(withStore, LIBRARY.slice(0, 2));
  const manager = await openManager();
  await manager.getByRole("row", { name: /Svelte/ }).click();
  await manager.getByLabel("Title").fill("Typed while removed");
  const logged = (await storedLog()).length;

  const other = await openManager();
  await other.getByRole("row", { name: /Svelte/ }).click();
  await other.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "More", exact: true }).click();
  await other.getByRole("menuitem", { name: "Remove" }).click();
  await expectNotFound(manager);
  await expect(manager.getByRole("status")).toHaveText("1 bookmark");

  // The manager's edits run in order on one port, so this title is written after the removed bookmark's draft was answered.
  await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Close" }).last().click();
  await manager.getByRole("row", { name: /IndexedDB/ }).click();
  await manager.getByLabel("Title").fill("Edited after the removal");
  await manager.getByLabel("Title").press("Enter");
  await expect.poll(async () => (await storedBookmarks()).find((row) => row.id === indexedDb)?.title).toBe("Edited after the removal");
  // The removal and the second title; nothing for the removed bookmark's draft.
  expect(await storedLog()).toHaveLength(logged + 2);
  expect((await storedBookmarks()).find((row) => row.id === svelte)).toMatchObject({ title: LIBRARY[0]?.title, deleted: true });
});

test("a selected bookmark that a search leaves out stays open in the pane", async ({ extensionId, openManager, withStore }) => {
  const [, indexedDb] = await seed(withStore, LIBRARY);
  const manager = await openManager();
  await manager.getByRole("row", { name: /IndexedDB/ }).click();
  await searchFor(manager, "zeppelins");
  await expect(manager.getByRole("status")).toHaveText("1 of 4");
  await expect.poll(() => titles(manager)).toEqual(["The return of the airship"]);
  await expect(manager.getByRole("row", { selected: true })).toHaveCount(0);
  await expect(manager.getByLabel("Title")).toHaveValue("IndexedDB API");
  await expect(manager).toHaveURL(managerUrl(extensionId, `?q=zeppelins&id=${indexedDb}`));
});

test("the pane's Open link opens the address in a new tab", async ({ context, openManager, openPopup, pageServer }) => {
  await savePage(context, openPopup, pageServer.url("article.html"));
  const manager = await openManager();
  await manager.getByRole("row").first().click();
  const [opened] = await Promise.all([context.waitForEvent("page"), manager.getByRole("region", { name: "Bookmark" }).getByRole("link", { name: "Open" }).click()]);
  await expect(opened).toHaveURL(pageServer.url("article.html"));
  await expect(opened).toHaveTitle("A test article");
  await expect(manager.getByLabel("Title")).toHaveValue("A test article");
});

test.describe("a removal that finishes late", () => {
  test("after another row is selected leaves that row's pane, address, and history", async ({ extensionId, extensionPage, openManager, storedBookmarks, withStore }) => {
    const [svelte, indexedDb] = await seed(withStore, LIBRARY.slice(0, 2));
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(2);
    await manager.getByRole("row", { name: /Svelte/ }).click();
    await holdWrites(extensionPage);
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "More", exact: true }).click();
    await manager.getByRole("menuitem", { name: "Remove" }).click();
    await manager.getByRole("row", { name: /IndexedDB/ }).click();
    const title = manager.getByLabel("Title");
    await expect(title).toHaveValue("IndexedDB API");
    await expect(manager).toHaveURL(managerUrl(extensionId, `?id=${indexedDb}`));
    const length = await manager.evaluate(() => history.length);
    // The commit runs after the removal on the pane's edit port, so its reply arrives after the removal's.
    await title.fill("  IndexedDB   notes ");
    await title.press("Enter");
    await releaseWrites(extensionPage);
    await expect(title).toHaveValue("IndexedDB notes");
    expect((await storedBookmarks()).find((row) => row.id === svelte)?.deleted).toBe(true);
    await expect.poll(() => titles(manager)).toEqual(["IndexedDB notes"]);
    await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(1);
    await expect(manager).toHaveURL(managerUrl(extensionId, `?id=${indexedDb}`));
    expect(await manager.evaluate(() => history.length)).toBe(length);
  });

  test("after Back leaves the view Back reached and the entry Forward reaches", async ({ extensionId, extensionPage, openManager, withStore }) => {
    const [svelte, indexedDb] = await seed(withStore, LIBRARY.slice(0, 2));
    const manager = await openManager();
    await manager.getByRole("row", { name: /IndexedDB/ }).click();
    await manager.getByRole("row", { name: /Svelte/ }).click();
    await expect(manager).toHaveURL(managerUrl(extensionId, `?id=${svelte}`));
    await holdWrites(extensionPage);
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "More", exact: true }).click();
    await manager.getByRole("menuitem", { name: "Remove" }).click();
    await manager.goBack();
    const title = manager.getByLabel("Title");
    await expect(title).toHaveValue("IndexedDB API");
    // The commit runs after the removal on the page's edit port, so its reply arrives after the removal's.
    await title.fill("  IndexedDB   notes ");
    await title.press("Enter");
    await releaseWrites(extensionPage);
    await expect(title).toHaveValue("IndexedDB notes");
    await expect.poll(() => titles(manager)).toEqual(["IndexedDB notes"]);
    await expect(manager).toHaveURL(managerUrl(extensionId, `?id=${indexedDb}`));
    await manager.goForward();
    await expect(manager).toHaveURL(managerUrl(extensionId, `?id=${svelte}`));
    await expectNotFound(manager);
  });

  test("after Escape closed the pane leaves the focus and history", async ({ extensionId, extensionPage, openManager, withStore }) => {
    await seed(withStore, LIBRARY.slice(0, 2));
    const manager = await openManager();
    await manager.getByRole("row", { name: /Svelte/ }).click();
    await holdWrites(extensionPage);
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "More", exact: true }).click();
    await manager.getByRole("menuitem", { name: "Remove" }).click();
    await manager.keyboard.press("Escape");
    await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(0);
    await manager.keyboard.press("/");
    await expect(searchField(manager)).toBeFocused();
    const length = await manager.evaluate(() => history.length);
    await releaseWrites(extensionPage);
    await expect.poll(() => titles(manager)).toEqual(["IndexedDB API"]);
    await expect(searchField(manager)).toBeFocused();
    await expect(manager).toHaveURL(managerUrl(extensionId));
    expect(await manager.evaluate(() => history.length)).toBe(length);
  });

  test("after focus left the pane closes the pane and leaves the focus", async ({ extensionId, extensionPage, openManager, withStore }) => {
    await seed(withStore, LIBRARY.slice(0, 2));
    const manager = await openManager();
    await manager.getByRole("row", { name: /Svelte/ }).click();
    await holdWrites(extensionPage);
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "More", exact: true }).click();
    await manager.getByRole("menuitem", { name: "Remove" }).click();
    await manager.keyboard.press("/");
    await releaseWrites(extensionPage);
    await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(0);
    await expect(manager).toHaveURL(managerUrl(extensionId));
    await expect(searchField(manager)).toBeFocused();
  });

  test("after the removed row is selected again closes the pane and replaces that entry", async ({ extensionId, extensionPage, openManager, storedBookmarks, withStore }) => {
    const [svelte] = await seed(withStore, LIBRARY.slice(0, 2));
    const manager = await openManager();
    const pane = manager.getByRole("region", { name: "Bookmark" });
    await manager.getByRole("row", { name: /Svelte/ }).click();
    await holdWrites(extensionPage);
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "More", exact: true }).click();
    await manager.getByRole("menuitem", { name: "Remove" }).click();
    await manager.keyboard.press("Escape");
    await expect(pane).toHaveCount(0);
    await manager.getByRole("row", { name: /Svelte/ }).click();
    await expect(manager.getByLabel("Title")).toHaveValue("Svelte: cybernetically enhanced web apps");
    await expect(manager).toHaveURL(managerUrl(extensionId, `?id=${svelte}`));
    const length = await manager.evaluate(() => history.length);
    await releaseWrites(extensionPage);
    await expect(pane).toHaveCount(0);
    await expect(manager).toHaveURL(managerUrl(extensionId));
    expect(await manager.evaluate(() => history.length)).toBe(length);
    await expect.poll(() => titles(manager)).toEqual(["IndexedDB API"]);
    await expect(manager.getByRole("grid")).toBeFocused();
    expect((await storedBookmarks()).find((row) => row.id === svelte)?.deleted).toBe(true);
  });
});

test("a search reply for text the field no longer holds leaves the list as it is", async ({ context, extensionId, extensionPage, withStore }) => {
  await seed(withStore, LIBRARY);
  const manager = await context.newPage();
  await manager.clock.install();
  await manager.goto(managerUrl(extensionId));
  // The first list waits while the engine builds the index and flushes its files, which takes seconds on a busy disk.
  await expect(manager.getByRole("status")).toHaveText("4 bookmarks", { timeout: 30_000 });
  await expect.poll(() => titles(manager)).toHaveLength(4);
  await holdWrites(extensionPage, ["log"]);
  await searchField(manager).fill("zeppelins");
  await searchField(manager).press("Enter");
  await searchField(manager).fill("sourdough");
  await manager.evaluate(() => {
    const shown: string[][] = [];
    Object.assign(window, { shown });
    const list = document.querySelector(".list") as Element;
    new MutationObserver(() => shown.push([...list.querySelectorAll(".title")].map((title) => title.textContent ?? ""))).observe(list, { subtree: true, childList: true, characterData: true });
  });
  await releaseWrites(extensionPage);
  // The background answers searches in order, so the zeppelins reply reaches the page before this one's.
  await manager.clock.runFor(1000);
  await expect.poll(() => titles(manager)).toEqual(["Sourdough at home"]);
  await expect(manager.getByRole("status")).toHaveText("1 of 4");
  const shown = await manager.evaluate(() => (window as unknown as { shown: string[][] }).shown);
  expect(shown).not.toContainEqual(["The return of the airship"]);
});

test("closing the pane with Close or Escape puts focus on the list at the row that was selected", async ({ extensionId, openManager, withStore }) => {
  const ids = await seed(withStore, LIBRARY);
  const manager = await openManager();
  const grid = manager.getByRole("grid");
  await manager.getByRole("row", { name: /Sourdough/ }).click();
  await manager.getByLabel("Title").focus();
  await manager.keyboard.press("Escape");
  await expect(manager.getByRole("region", { name: "Bookmark" })).toBeVisible();
  await manager.keyboard.press("Escape");
  await expect(grid).toBeFocused();
  await expect(grid).toHaveAttribute("aria-activedescendant", `cell-${ids[2]}`);
  await manager.keyboard.press("ArrowDown");
  await manager.keyboard.press("Enter");
  await expect(manager.getByLabel("Title")).toHaveValue("IndexedDB API");
  await manager.getByRole("button", { name: "Close" }).click();
  await expect(grid).toBeFocused();
  await expect(grid).toHaveAttribute("aria-activedescendant", `cell-${ids[1]}`);

  await manager.goto(managerUrl(extensionId, `?id=${ids[0]}`));
  await expect(manager.getByLabel("Title")).toHaveValue("Svelte: cybernetically enhanced web apps");
  await manager.getByRole("button", { name: "Close" }).click();
  await expect(grid).toBeFocused();
  await expect(grid).toHaveAttribute("aria-activedescendant", `cell-${ids[0]}`);

  await manager.goto(managerUrl(extensionId, "?id=nonsense"));
  await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Close" }).last().click();
  await expect(grid).toBeFocused();

  await manager.getByRole("row", { name: /Sourdough/ }).click();
  await searchFor(manager, "nothing matches this");
  await expect(manager.getByRole("row")).toHaveCount(0);
  await manager.getByRole("button", { name: "Close" }).click();
  await expect(grid).toBeFocused();
});

test("a title match is listed above a tag match, and a tag match above a match in the notes or the page text alone", async ({ openManager, withStore }) => {
  await seed(withStore, [
    { address: "https://example.com/guide", title: "Kestrel: a field guide to small falcons of the open country", age: 4 },
    { address: "https://example.com/list", title: "Bird list", tags: ["kestrel", "falcons", "raptors"], age: 3 },
    { address: "https://example.com/notes", title: "Bird notes", notes: "Kestrel, kestrel.", age: 2 },
    { address: "https://example.com/page", title: "Bird page", text: "Kestrel, kestrel, kestrel.", age: 1 },
  ]);
  const manager = await openManager();
  await searchFor(manager, "kestrel");
  await expect(manager.getByRole("status")).toHaveText("4 of 4");
  await expect.poll(async () => (await titles(manager)).slice(0, 2)).toEqual(["Kestrel: a field guide to small falcons of the open country", "Bird list"]);
});

test("a bookmark at an internationalized host is found by its Unicode host, its ASCII form, and its pasted Unicode address", async ({ openManager, storedBookmarks, withStore }) => {
  await seed(withStore, [{ address: "https://bücher.example/reihe", title: "Reading list" }, LIBRARY[0] as Seed]);
  expect((await storedBookmarks()).map((row) => row.address)).toContain("https://xn--bcher-kva.example/reihe");
  const manager = await openManager();
  for (const text of ["bücher", "xn--bcher-kva", "https://bücher.example/reihe"]) {
    await searchFor(manager, text);
    await expect(manager.getByRole("status"), text).toHaveText("1 of 2");
    await expect.poll(() => titles(manager), { message: text }).toEqual(["Reading list"]);
  }
});

test("an empty id in the address shows the list without a pane", async ({ extensionId, openManager, withStore }) => {
  await seed(withStore, LIBRARY.slice(0, 2));
  const manager = await openManager();
  await manager.goto(managerUrl(extensionId, "?id="));
  await expect.poll(() => titles(manager)).toHaveLength(2);
  await expect(manager.getByRole("status")).toHaveText("2 bookmarks");
  await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(0);
  await expect(manager.getByText("Bookmark not found")).toHaveCount(0);
});

test("a new engine opens the index's files and catches up from the log, without reading records the log doesn't name", async ({ extensionPage, openManager, serviceWorker, withStore }) => {
  const [indexed = ""] = await seed(withStore, LIBRARY);
  const manager = await openManager();
  await searchFor(manager, "zeppelins");
  await expect.poll(() => titles(manager)).toEqual(["The return of the airship"]);
  await serviceWorker.evaluate(() => chrome.offscreen.closeDocument());

  const [kestrel = ""] = await seed(withStore, [{ address: "https://example.com/kestrel", title: "Kestrel sightings" }]);
  await extensionPage.evaluate(
    (id) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("bkmrk");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const bookmarks = db.transaction("bookmarks", "readwrite").objectStore("bookmarks");
          const read = bookmarks.get(id);
          read.onsuccess = () => bookmarks.put({ ...read.result, title: "Altered outside the log" });
          bookmarks.transaction.oncomplete = () => {
            db.close();
            resolve();
          };
          bookmarks.transaction.onerror = () => reject(bookmarks.transaction.error);
        };
      }),
    indexed,
  );
  const search = (query: string) => extensionPage.evaluate((query) => chrome.runtime.sendMessage({ type: "search", query }), query);
  expect(await search("kestrel sightings")).toEqual({ ok: true, result: { ids: [kestrel], matches: 1, total: 5, library: 5, building: false, generation: expect.any(String), problems: [] } });
  expect(await search("altered")).toEqual({ ok: true, result: { ids: [], matches: 0, total: 5, library: 5, building: false, generation: expect.any(String), problems: [] } });
  expect(await searchStats(extensionPage)).toMatchObject({ ok: true, result: { status: "ready", loaded: "opened", documents: 5 } });
});

function contrast(a: string, b: string): number {
  const luminance = (color: string) => {
    const [r, g, bl] = (color.match(/[\d.]+/g) ?? []).slice(0, 3).map((part) => {
      const channel = Number(part) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (bl ?? 0);
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

test("light and dark color schemes have readable text, and the focused search field, row, and title field show the focus ring", async ({ openManager, withStore }) => {
  await seed(withStore, LIBRARY);
  const manager = await openManager();
  await expect.poll(() => titles(manager)).toHaveLength(4);
  const colors: Record<string, { background: string; text: string }> = {};
  for (const colorScheme of ["light", "dark"] as const) {
    await manager.emulateMedia({ colorScheme });
    await expect(manager.locator("html")).toHaveAttribute("data-theme", colorScheme);
    const [background, text, muted] = await manager.evaluate(() => [
      getComputedStyle(document.body).backgroundColor,
      getComputedStyle(document.body).color,
      getComputedStyle(document.querySelector("[role=status]") as Element).color,
    ]);
    colors[colorScheme] = { background, text };
    expect(contrast(text, background), `${colorScheme} text`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(muted, background), `${colorScheme} muted text`).toBeGreaterThanOrEqual(4.5);

    const expectOutline = async (selector: string) => {
      const shown = await manager.locator(selector).evaluate((element) => {
        const style = getComputedStyle(element);
        return { style: style.outlineStyle, width: Number.parseFloat(style.outlineWidth), color: style.outlineColor };
      });
      expect(shown.style, `${colorScheme} ${selector}`).toBe("solid");
      expect(shown.width, `${colorScheme} ${selector}`).toBeGreaterThanOrEqual(2);
      expect(contrast(shown.color, background), `${colorScheme} ${selector}`).toBeGreaterThanOrEqual(3);
    };
    await searchField(manager).focus();
    await expectOutline(".field:has(input[type=search])");
    await searchField(manager).press("ArrowDown");
    await expectOutline(".row.active");
    await manager.keyboard.press("Enter");
    await manager.getByLabel("Title").focus();
    await expectOutline("#bookmark-title");
    await manager.keyboard.press("Escape");
  }
  expect(colors["dark"]?.background).not.toBe(colors["light"]?.background);
  expect(colors["dark"]?.text).not.toBe(colors["light"]?.text);
});
