import path from "node:path";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { type ChromeApi, expect, test, selectedCount, selectionBar } from "./fixtures.ts";
import { readLibrary, seedLibrary, type WithStore } from "./library.ts";

declare const chrome: ChromeApi;

function row(manager: Page, title: string): Locator {
  return manager.getByRole("row").filter({ has: manager.locator(".title", { hasText: new RegExp(`^${title}$`) }) });
}

function item(manager: Page, key: string): Locator {
  return manager.locator(`#sidebar [data-key="${key}"]`);
}

const bar = (manager: Page) => manager.getByRole("group", { name: "Last change" });

function targets(manager: Page): Promise<string[]> {
  return manager.locator("#sidebar .drop-target").evaluateAll((found) => found.map((element) => (element as HTMLElement).dataset["key"] ?? (element as HTMLElement).dataset["drop"] ?? ""));
}

async function center(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("not laid out");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Moves the mouse again until `target` is under it, since rows move when the list or the sidebar renders a change. */
async function pointAt(manager: Page, target: Locator, steps: number): Promise<{ x: number; y: number }> {
  let point = { x: 0, y: 0 };
  await expect
    .poll(async () => {
      point = await center(target);
      await manager.mouse.move(point.x, point.y, { steps });
      return target.evaluate((element, { x, y }) => element.contains(document.elementFromPoint(x, y)), point);
    })
    .toBe(true);
  return point;
}

async function dragOnto(manager: Page, from: Locator, to: Locator): Promise<void> {
  const start = await pointAt(manager, from, 1);
  await manager.mouse.down();
  await manager.mouse.move(start.x + 8, start.y + 4, { steps: 2 });
  await hover(manager, to);
}

async function hover(manager: Page, to: Locator): Promise<void> {
  await pointAt(manager, to, 6);
}

async function drop(manager: Page, from: Locator, to: Locator): Promise<void> {
  await dragOnto(manager, from, to);
  await manager.mouse.up();
}

async function filed(withStore: WithStore): Promise<Record<string, { tags: string[]; collections: string[]; archived: boolean }>> {
  const library = await readLibrary(withStore);
  return Object.fromEntries(library.bookmarks.map(({ title, tags, collections, archived }) => [title, { tags, collections, archived }]));
}

function recordTypes(manager: Page): Promise<void> {
  return manager.evaluate(() => {
    const seen: string[][] = [];
    (window as unknown as { dragTypes: string[][] }).dragTypes = seen;
    window.addEventListener("dragstart", (event) => seen.push([...(event.dataTransfer?.types ?? [])]));
  });
}

const dragTypes = (manager: Page) => manager.evaluate(() => (window as unknown as { dragTypes: string[][] }).dragTypes);

type DragItem = { mimeType: string; data: string };

async function dropFromOutside(context: BrowserContext, manager: Page, to: Locator, items: DragItem[], files: string[] = []): Promise<void> {
  const { x, y } = await center(to);
  const cdp = await context.newCDPSession(manager);
  const data = { items, files, dragOperationsMask: 0xffff };
  for (const type of ["dragEnter", "dragOver", "drop"] as const) await cdp.send("Input.dispatchDragEvent", { type, x, y, data });
  await cdp.detach();
}

const PRIVATE = /^application\/x-bkmrk-drag-[0-9a-f-]{36}$/;

function dropOther(manager: Page, key: string, type: string): Promise<boolean> {
  return manager.evaluate(
    ({ key, type }) => {
      const target = document.querySelector(`#sidebar [data-key="${key}"]`);
      if (target === null) throw new Error(`no ${key}`);
      let taken = false;
      document.querySelector("#sidebar")?.addEventListener("drop", (event) => (taken = event.defaultPrevented), { once: true });
      const data = new DataTransfer();
      data.setData(type, "bookmarks");
      for (const name of ["dragenter", "dragover", "drop"]) target.dispatchEvent(new DragEvent(name, { bubbles: true, cancelable: true, dataTransfer: data }));
      return taken;
    },
    { key, type },
  );
}

test.describe("drag and drop", () => {
  test("adds one row or every ticked row to a collection or a tag, archives and unarchives, each in one undo", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, {
      collections: [{ name: "Reading" }, { name: "Work" }],
      bookmarks: [
        { address: "https://a.test/alpha", title: "alpha", age: 6 },
        { address: "https://a.test/bravo", title: "bravo", age: 5 },
        { address: "https://a.test/charlie", title: "charlie", age: 4 },
        { address: "https://a.test/delta", title: "delta", age: 3 },
        { address: "https://a.test/echo", title: "echo", tags: ["news"], age: 2 },
        { address: "https://a.test/golf", title: "golf", archived: true, age: 1 },
      ],
    });
    const before = await filed(withStore);
    const manager = await openManager();
    await expect(row(manager, "alpha")).toBeVisible();
    await expect(item(manager, "t:news")).toBeVisible();
    const reading = manager.locator("#sidebar [role=treeitem]", { hasText: "Reading" });
    await recordTypes(manager);

    await dragOnto(manager, row(manager, "alpha").locator(".title"), reading);
    await expect.poll(() => targets(manager)).toEqual([(await reading.getAttribute("data-key")) as string]);
    await hover(manager, item(manager, "unfiled"));
    await expect.poll(() => targets(manager)).toEqual([]);
    await hover(manager, manager.getByRole("heading", { name: "Collections" }));
    await expect.poll(() => targets(manager)).toEqual([]);
    await hover(manager, reading);
    await manager.mouse.up();
    await expect(bar(manager).locator(".toast-text")).toHaveText("Added “alpha” to Reading");
    await expect(manager.locator("#sidebar .drop-target")).toHaveCount(0);
    expect((await filed(withStore))["alpha"]?.collections).toEqual(["Reading"]);
    expect(await dragTypes(manager)).toEqual([[expect.stringMatching(PRIVATE), "text/uri-list", "text/plain"]]);
    await bar(manager).getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => filed(withStore)).toEqual(before);

    for (const title of ["alpha", "bravo", "charlie"]) await row(manager, title).getByRole("checkbox", { name: "Select" }).check();
    await manager.getByRole("combobox", { name: "Search bookmarks" }).fill("alpha");
    await expect(manager.getByRole("row")).toHaveCount(1);
    await expect(manager.getByText("3 selected, 2 not shown")).toBeVisible();
    await drop(manager, row(manager, "alpha"), reading);
    await expect(bar(manager).locator(".toast-text")).toHaveText("Added 3 bookmarks to Reading");
    const added = await filed(withStore);
    expect(["alpha", "bravo", "charlie", "delta"].map((title) => added[title]?.collections)).toEqual([["Reading"], ["Reading"], ["Reading"], []]);
    const [first, second] = await dragTypes(manager);
    expect(second).toEqual([expect.stringMatching(PRIVATE)]);
    expect(second?.[0]).not.toBe(first?.[0]);
    await bar(manager).getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => filed(withStore)).toEqual(before);

    await manager.getByRole("combobox", { name: "Search bookmarks" }).fill("");
    await manager.getByRole("button", { name: "Cards" }).click();
    await expect(row(manager, "delta")).toBeVisible();
    await drop(manager, row(manager, "bravo"), item(manager, "t:news"));
    await expect(bar(manager).locator(".toast-text")).toHaveText("Added “news” to 3 bookmarks");
    const tagged = await filed(withStore);
    expect(["alpha", "bravo", "charlie", "delta", "echo"].map((title) => tagged[title]?.tags)).toEqual([["news"], ["news"], ["news"], [], ["news"]]);
    await bar(manager).getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => filed(withStore)).toEqual(before);
    await manager.getByRole("button", { name: "List" }).click();

    await dragOnto(manager, row(manager, "delta"), item(manager, "all"));
    await expect.poll(() => targets(manager)).toEqual([]);
    await hover(manager, item(manager, "archived"));
    await expect.poll(() => targets(manager)).toEqual(["archived"]);
    await manager.mouse.up();
    await expect(bar(manager).locator(".toast-text")).toHaveText("Archived “delta”");
    await expect(row(manager, "delta")).toHaveCount(0);
    expect((await filed(withStore))["delta"]?.archived).toBe(true);
    await bar(manager).getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => filed(withStore)).toEqual(before);
    await expect(row(manager, "delta")).toBeVisible();

    await item(manager, "archived").click();
    await expect(row(manager, "golf")).toBeVisible();
    await dragOnto(manager, row(manager, "golf"), item(manager, "archived"));
    await expect.poll(() => targets(manager)).toEqual([]);
    await hover(manager, item(manager, "all"));
    await expect.poll(() => targets(manager)).toEqual(["all"]);
    await manager.mouse.up();
    await expect(bar(manager).locator(".toast-text")).toHaveText("Unarchived “golf”");
    await expect(row(manager, "golf")).toHaveCount(0);
    await bar(manager).getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => filed(withStore)).toEqual(before);

    await item(manager, "all").click();
    await item(manager, "t:news").click();
    await expect(row(manager, "echo")).toBeVisible();
    await dragOnto(manager, row(manager, "echo"), item(manager, "t:news"));
    await expect.poll(() => targets(manager)).toEqual([]);
    await manager.mouse.up();
    await drop(manager, row(manager, "echo"), reading);
    await expect(bar(manager).locator(".toast-text")).toHaveText("Added “echo” to Reading");
    await drop(manager, row(manager, "echo"), reading);
    await expect(bar(manager).locator(".toast-text")).toHaveText("Already in Reading");
    expect((await filed(withStore))["echo"]?.collections).toEqual(["Reading"]);
  });

  test("Starred stars the dragged bookmarks in one undo, a row's star starts no drag and takes no drop, and the bulk pane's Star and Open follow a drop", async ({ context, openManager, withStore, pageServer }) => {
    const origin = new URL(pageServer.url("article.html")).origin;
    await seedLibrary(withStore, {
      bookmarks: ["alpha", "bravo", "charlie", "delta"].map((title, index) => ({ address: pageServer.url(`article.html?${title}`), title, age: 4 - index })),
    });
    const starred = async () => (await readLibrary(withStore)).bookmarks.filter((bookmark) => bookmark.starred).map((bookmark) => bookmark.title).sort();
    const manager = await openManager();
    await expect(row(manager, "alpha")).toBeVisible();
    await recordTypes(manager);

    for (const title of ["alpha", "bravo"]) await row(manager, title).getByRole("checkbox", { name: "Select" }).check();
    await dragOnto(manager, row(manager, "alpha").locator(".title"), item(manager, "starred"));
    await expect.poll(() => targets(manager)).toEqual(["starred"]);
    await manager.mouse.up();
    await expect(bar(manager).locator(".toast-text")).toHaveText("Starred 2 bookmarks");
    expect(await starred()).toEqual(["alpha", "bravo"]);
    await bar(manager).getByRole("button", { name: "Undo" }).click();
    await expect.poll(starred).toEqual([]);

    const selection = selectionBar(manager);
    await selection.getByRole("button", { name: "Star", exact: true }).click();
    await expect.poll(starred).toEqual(["alpha", "bravo"]);
    await selection.getByRole("button", { name: "Open all", exact: true }).click();
    await expect.poll(() => context.pages().filter((page) => page.url().startsWith(origin)).length).toBe(2);
    for (const page of context.pages().filter((page) => page.url().startsWith(origin))) await page.close();
    await selection.getByRole("button", { name: "Clear" }).click();
    await drop(manager, row(manager, "alpha").locator(".title"), item(manager, "starred"));
    await expect(bar(manager).locator(".toast-text")).toHaveText("Already starred");

    const drags = (await dragTypes(manager)).length;
    await row(manager, "charlie").hover();
    const star = row(manager, "charlie").getByRole("button", { name: "Star" });
    await dragOnto(manager, star, item(manager, "starred"));
    await expect.poll(() => targets(manager)).toEqual([]);
    await manager.mouse.up();
    expect(await dragTypes(manager)).toHaveLength(drags);
    await row(manager, "charlie").locator(".title").click();
    await expect(manager.getByRole("region", { name: "Bookmark" })).toBeVisible();
    await drop(manager, row(manager, "delta").locator(".title"), star);
    expect(await dragTypes(manager)).toHaveLength(drags + 1);
    await manager.waitForTimeout(300);
    expect(await starred()).toEqual(["alpha", "bravo"]);
    await manager.getByRole("region", { name: "Bookmark" }).getByRole("button", { name: "Close" }).click();

    await item(manager, "starred").click();
    await expect(row(manager, "alpha")).toBeVisible();
    await dragOnto(manager, row(manager, "alpha").locator(".title"), item(manager, "starred"));
    await expect.poll(() => targets(manager)).toEqual([]);
    await manager.mouse.up();
  });

  test("moves a collection inside another or to the top level, and refuses clashes, depth, and itself", async ({ openManager, withStore }) => {
    const chain = Array.from({ length: 31 }, (_, i) => ({ name: `T${i + 2}`, parent: i === 0 ? "Tall" : `T${i + 1}` }));
    const seeded = await seedLibrary(withStore, {
      collections: [{ name: "Outer" }, { name: "Inner", parent: "Outer" }, { name: "notes", parent: "Outer" }, { name: "Notes" }, { name: "Tall" }, ...chain],
      bookmarks: [{ address: "https://a.test/alpha", title: "alpha", tags: ["news"] }],
    });
    const id = (name: string) => `c:${seeded.collections[name] as string}`;
    const paths = async () => (await readLibrary(withStore)).collections;
    const manager = await openManager();
    await expect(item(manager, id("Tall"))).toBeVisible();
    await item(manager, id("Tall")).locator(".twisty").click();
    await expect(item(manager, id("T2"))).toHaveCount(0);
    const before = await paths();
    const heading = manager.locator("#sidebar [data-drop=collections]");
    const shown = () => manager.locator('#sidebar [role=tree][aria-label="Collections"] .label').allTextContents();
    const tree = await shown();

    await drop(manager, item(manager, id("Inner")), item(manager, id("Notes")));
    await expect(bar(manager).locator(".toast-text")).toHaveText("Moved Inner to Notes");
    expect(await paths()).toContain("Notes / Inner");
    await bar(manager).getByRole("button", { name: "Undo" }).click();
    await expect.poll(paths).toEqual(before);
    await expect.poll(shown).toEqual(tree);

    await dragOnto(manager, item(manager, id("Inner")), heading);
    await expect.poll(() => targets(manager)).toEqual(["collections"]);
    await manager.mouse.up();
    await expect(bar(manager).locator(".toast-text")).toHaveText("Moved Inner to the top level");
    expect(await paths()).toContain("Inner");
    await bar(manager).getByRole("button", { name: "Undo" }).click();
    await expect.poll(paths).toEqual(before);
    await expect.poll(shown).toEqual(tree);

    await drop(manager, item(manager, id("Notes")), item(manager, id("Outer")));
    await expect(bar(manager).locator(".toast-text")).toHaveText("Another collection there has this name");
    await drop(manager, item(manager, id("Tall")), item(manager, id("Outer")));
    await expect(bar(manager).locator(".toast-text")).toHaveText("Collections nest at most 32 deep");
    expect(await paths()).toEqual(before);

    for (const [from, onto] of [
      ["Outer", id("Outer")],
      ["Outer", id("Inner")],
      ["Inner", id("Outer")],
      ["Outer", "t:news"],
      ["Outer", "all"],
    ] as const) {
      await dragOnto(manager, item(manager, id(from)), item(manager, onto));
      await expect.poll(() => targets(manager)).toEqual([]);
      await manager.mouse.up();
    }
    await dragOnto(manager, item(manager, id("Outer")), heading);
    await expect.poll(() => targets(manager)).toEqual([]);
    await manager.mouse.up();
    await dragOnto(manager, row(manager, "alpha"), heading);
    await expect.poll(() => targets(manager)).toEqual([]);
    await manager.mouse.up();
    await expect(bar(manager).locator(".toast-text")).toHaveText("Collections nest at most 32 deep");
    expect(await paths()).toEqual(before);
  });

  test("a drag ends when its row leaves the list, and a drag of another tab does nothing", async ({ extensionPage, openManager, withStore }) => {
    const seeded = await seedLibrary(withStore, {
      collections: [{ name: "Box" }],
      bookmarks: [
        { address: "https://a.test/alpha", title: "alpha", age: 3 },
        { address: "https://a.test/bravo", title: "bravo", age: 2 },
        { address: "https://a.test/charlie", title: "charlie", age: 1 },
      ],
    });
    const box = `c:${seeded.collections["Box"] as string}`;
    const before = await filed(withStore);
    const manager = await openManager();
    await expect(row(manager, "alpha")).toBeVisible();
    await recordTypes(manager);
    for (const title of ["alpha", "bravo"]) await row(manager, title).getByRole("checkbox", { name: "Select" }).check();

    // Another page archives the dragged row, so the list drops it and its `dragend` never reaches the page.
    await dragOnto(manager, row(manager, "alpha").locator(".title"), row(manager, "charlie"));
    const reply = (await extensionPage.evaluate((message) => chrome.runtime.sendMessage(message), { type: "bulk", ids: [seeded.bookmarks[0]], action: { type: "archive" } })) as { ok: boolean };
    expect(reply.ok).toBe(true);
    await expect(row(manager, "alpha")).toHaveCount(0);
    await hover(manager, item(manager, box));
    await expect.poll(() => targets(manager)).toEqual([]);
    await manager.mouse.up();
    const archived = await filed(withStore);
    expect(archived["alpha"]?.archived).toBe(true);

    const [ended] = (await dragTypes(manager))[0] ?? [];
    expect(ended).toMatch(PRIVATE);
    for (const type of [ended as string, "application/x-bkmrk-drag", "application/x-bkmrk-drag-00000000-0000-4000-8000-000000000000"]) expect(await dropOther(manager, box, type), type).toBe(false);
    await expect(manager.locator("#sidebar .drop-target")).toHaveCount(0);
    expect(await filed(withStore)).toEqual(archived);
    expect(archived["bravo"]).toEqual(before["bravo"]);

    await drop(manager, row(manager, "charlie"), item(manager, box));
    await expect(bar(manager).locator(".toast-text")).toHaveText("Added “charlie” to Box");
    expect((await filed(withStore))["charlie"]?.collections).toEqual(["Box"]);
  });

  test("a drag whose dragend the page misses ends at the next click, key, or drag of another tab", async ({ openManager, withStore }) => {
    const seeded = await seedLibrary(withStore, {
      collections: [{ name: "Box" }],
      bookmarks: [
        { address: "https://a.test/alpha", title: "alpha", age: 2 },
        { address: "https://a.test/bravo", title: "bravo", age: 1 },
      ],
    });
    const box = `c:${seeded.collections["Box"] as string}`;
    const before = await filed(withStore);
    const manager = await openManager();
    await expect(row(manager, "alpha")).toBeVisible();
    await recordTypes(manager);
    await manager.evaluate(() => window.addEventListener("dragend", (event) => event.stopPropagation(), true));
    const empty = await manager.getByRole("grid", { name: "Bookmarks" }).boundingBox();
    if (empty === null) throw new Error("not laid out");

    for (const next of ["click", "key", "other drag"] as const) {
      await drop(manager, row(manager, "alpha"), row(manager, "bravo"));
      const types = await dragTypes(manager);
      const [missed] = types[types.length - 1] ?? [];
      expect(missed).toMatch(PRIVATE);
      if (next === "click") await manager.mouse.click(empty.x + empty.width / 2, empty.y + empty.height - 4);
      else if (next === "key") await manager.keyboard.press("Escape");
      else
        await manager.evaluate(() => {
          const data = new DataTransfer();
          data.setData("text/uri-list", "https://a.test/other");
          document.querySelector("#sidebar")?.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: data }));
        });
      expect(await dropOther(manager, box, missed as string), next).toBe(false);
      expect(await filed(withStore), next).toEqual(before);
    }
  });

  test("a link dragged from another page opens nothing, text drops into text fields and the code editor, and a file into Import", async ({ context, openManager, pageServer, withStore }) => {
    await seedLibrary(withStore, { bookmarks: [{ address: "https://a.test/alpha", title: "alpha" }] });
    const manager = await openManager();
    await row(manager, "alpha").click();
    const pane = manager.getByRole("region", { name: "Bookmark" });
    await expect(pane).toBeVisible();
    const link = pageServer.url("second.html?dropped");
    const navigations: string[] = [];
    manager.on("framenavigated", (frame) => {
      if (frame === manager.mainFrame() && !frame.url().startsWith("chrome-extension://")) navigations.push(frame.url());
    });

    const linkItems = [
      { mimeType: "text/uri-list", data: link },
      { mimeType: "text/plain", data: link },
    ];
    for (const to of [row(manager, "alpha"), item(manager, "all")]) await dropFromOutside(context, manager, to, linkItems);
    await expect(manager.locator("#sidebar .drop-target")).toHaveCount(0);

    const search = manager.getByRole("combobox", { name: "Search bookmarks" });
    await dropFromOutside(context, manager, search, [{ mimeType: "text/plain", data: "alpha" }]);
    await expect(search).toHaveValue("alpha");
    await expect(manager).toHaveURL(/q=alpha/);

    await item(manager, "rules").click();
    await manager.getByRole("button", { name: /^New( N)?$/ }).click();
    await manager.getByRole("dialog", { name: "New rule" }).getByRole("button", { name: /^Blank rule/ }).click();
    const code = manager.getByRole("textbox", { name: "Rule code" });
    await expect(code).toBeVisible();
    await dropFromOutside(context, manager, code, [{ mimeType: "text/plain", data: "// dropped" }]);
    await expect(code).toContainText("// dropped");

    const chrome = path.resolve(import.meta.dirname, "../../../packages/core/fixtures/import/chrome.html");
    await item(manager, "settings").click();
    await dropFromOutside(context, manager, manager.getByRole("region", { name: "General" }), [], [chrome]);
    await expect(manager).toHaveURL(/\?view=settings$/);
    await manager.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Import and export" }).click();
    await expect(manager.getByRole("button", { name: "Choose a file" })).toBeVisible();
    await dropFromOutside(context, manager, manager.getByRole("group", { name: "Bookmark file" }), [], [chrome]);
    await expect(manager.getByLabel("What the import does")).toBeVisible();

    expect(navigations).toEqual([]);
    expect(pageServer.requests("second.html?dropped")).toBe(0);
    await expect(manager).toHaveURL(/^chrome-extension:\/\/[a-p]{32}\/manager\.html\?view=settings&section=import-export$/);
  });

  test("Escape cancels a drag and nothing else: the ticks and the pane stay", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, {
      collections: [{ name: "Reading" }],
      bookmarks: [
        { address: "https://a.test/alpha", title: "alpha", age: 2 },
        { address: "https://a.test/bravo", title: "bravo", age: 1 },
      ],
    });
    const before = await filed(withStore);
    const manager = await openManager();
    const reading = manager.locator("#sidebar [role=treeitem]", { hasText: "Reading" });
    const cancel = async (title: string) => {
      await dragOnto(manager, row(manager, title).locator(".title"), reading);
      await expect(reading).toHaveClass(/drop-target/);
      await manager.keyboard.press("Escape");
      await manager.mouse.up();
      await expect(reading).not.toHaveClass(/drop-target/);
      expect(await filed(withStore)).toEqual(before);
      await expect(bar(manager)).toHaveText(/^\s*$/);
    };
    await row(manager, "alpha").getByRole("checkbox", { name: "Select" }).check();
    await cancel("alpha");
    await expect(selectedCount(manager)).toHaveText("1 selected");
    await selectionBar(manager).getByRole("button", { name: "Clear" }).click();
    await row(manager, "bravo").click();
    await expect(manager.getByRole("region", { name: "Bookmark" })).toBeVisible();
    await cancel("alpha");
    await expect(manager.getByRole("region", { name: "Bookmark" })).toBeVisible();
  });

  test("scrolls the list and the sidebar near their edges during a drag", async ({ openManager, withStore }) => {
    const collections = Array.from({ length: 40 }, (_, i) => ({ name: `Shelf ${String(i + 1).padStart(2, "0")}` }));
    await seedLibrary(withStore, {
      collections,
      bookmarks: Array.from({ length: 80 }, (_, i) => ({ address: `https://a.test/${i}`, title: `Page ${String(i).padStart(2, "0")}`, age: i })),
    });
    const manager = await openManager();
    await expect(row(manager, "Page 00")).toBeVisible();
    const grid = manager.getByRole("grid", { name: "Bookmarks" });
    const sidebar = manager.locator("#sidebar .groups");
    const scrolled = (locator: Locator) => locator.evaluate((element) => element.scrollTop);
    expect(await scrolled(sidebar)).toBe(0);

    await dragOnto(manager, row(manager, "Page 00"), grid);
    const list = await grid.boundingBox();
    if (list === null) throw new Error("not laid out");
    // Each move fires a dragover, which keeps the edge scrolling going.
    for (let i = 0; i < 20 && (await scrolled(grid)) === 0; i++) await manager.mouse.move(list.x + list.width / 2, list.y + list.height - 8 - (i % 2));
    await expect.poll(() => scrolled(grid)).toBeGreaterThan(0);

    const side = await sidebar.boundingBox();
    if (side === null) throw new Error("not laid out");
    const last = manager.locator("#sidebar [role=treeitem]", { hasText: "Shelf 40" });
    const hidden = () => last.evaluate((element, bottom) => element.getBoundingClientRect().bottom > bottom, side.y + side.height);
    expect(await hidden()).toBe(true);
    await manager.mouse.move(side.x + side.width / 2, side.y + side.height - 30, { steps: 6 });
    const atEnd = () => sidebar.evaluate((element) => element.scrollTop + element.clientHeight >= element.scrollHeight - 1);
    for (let i = 0; i < 300 && !(await atEnd()); i++) await manager.mouse.move(side.x + side.width / 2, side.y + side.height - 8 - (i % 2));
    expect(await hidden()).toBe(false);
    await hover(manager, last);
    await manager.mouse.up();
    await expect(bar(manager).locator(".toast-text")).toHaveText("Added “Page 00” to Shelf 40");
  });
});
