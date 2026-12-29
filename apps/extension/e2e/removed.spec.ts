import type { Page } from "@playwright/test";
import { type ChromeApi, databaseRows, expect, test } from "./fixtures.ts";
import { seedLibrary, type WithStore } from "./library.ts";
import { scaleBy, slowdown } from "./yardstick.ts";

declare const chrome: ChromeApi;

const DAY = 24 * 60 * 60 * 1000;
const bar = (page: Page) => page.getByRole("group", { name: "Last change" });
const selection = (page: Page) => page.getByRole("toolbar", { name: "Selection" });
const grid = (manager: Page) => manager.getByRole("grid", { name: "Removed bookmarks" });
const day = (time: number) => new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(time);
const rowDay = (time: number) =>
  new Intl.DateTimeFormat("en-US", new Date(time).getFullYear() === new Date().getFullYear() ? { month: "short", day: "numeric" } : { month: "short", year: "numeric" }).format(time);
const INFO = "bkmrk keeps the title, address, notes, and tags. It erases the page text, details, icon, and thumbnail after 30 days.";

async function remove(withStore: WithStore, ids: string[]): Promise<void> {
  await withStore(async (store, ids) => {
    for (const id of ids) await store.apply([{ kind: "bookmark", type: "delete", id: id as never }], { actor: { type: "user" } });
  }, ids);
}

async function openRemoved(manager: Page): Promise<void> {
  await manager.getByRole("treeitem", { name: "Removed" }).click();
  await expect(manager).toHaveURL(/\?view=removed$/);
}

const pairs = (page: Page) => page.locator(".key-footer .pair").evaluateAll((elements) => elements.map((element) => (element as HTMLElement).innerText.replace(/\s+/g, " ").trim()));

const liveAddresses = async (page: Page) =>
  ((await databaseRows(page)).bookmarks as { address: string; deleted: boolean }[])
    .filter((bookmark) => !bookmark.deleted)
    .map((bookmark) => bookmark.address)
    .sort();

test("Removed lists removed bookmarks newest removal first with when their page text goes, and restores one, several in one group with one Undo, and refuses an address a live bookmark has", async ({ openManager, withStore, extensionPage }) => {
  const { bookmarks } = await seedLibrary(withStore, {
    bookmarks: [
      { address: "https://example.com/a", title: "Alpha", text: "Alpha's page text." },
      { address: "https://example.com/b", title: "Bravo", notes: "Keep this note" },
      { address: "https://example.com/c", title: "Charlie" },
      { address: "https://example.com/d", title: "Delta" },
      { address: "https://example.com/live", title: "Live" },
    ],
  });
  const [a, b, c, d] = bookmarks as [string, string, string, string];
  await remove(withStore, [a, b, c, d]);
  await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/d", title: "Delta again" }] });

  const manager = await openManager();
  await openRemoved(manager);
  await expect(manager.getByText(INFO)).toBeVisible();
  const rows = grid(manager).getByRole("row");
  await expect(rows.locator(".title")).toHaveText(["Delta", "Charlie", "Bravo", "Alpha"]);
  await expect(manager.getByRole("status").filter({ hasText: /^4$/ })).toBeVisible();
  const removedAt = Date.now();
  const alphaRow = rows.filter({ has: manager.getByRole("checkbox", { name: "Select Alpha" }) });
  await expect(alphaRow).toContainText(`Text until ${rowDay(removedAt + 30 * DAY)}`);
  await expect(alphaRow.locator("time")).toHaveText(rowDay(removedAt));
  await expect(alphaRow.locator("time")).toHaveAttribute("title", `Removed ${day(removedAt)}`);
  const charlieRow = rows.filter({ has: manager.getByRole("checkbox", { name: "Select Charlie" }) });
  await expect(charlieRow).toContainText("No text");
  await expect(charlieRow).not.toContainText("Text until");
  const deltaRow = rows.filter({ has: manager.getByRole("checkbox", { name: "Select Delta" }) });
  await expect(deltaRow).toContainText("Saved again at this address");
  await expect(manager.getByRole("button", { name: "Restore Delta" })).toBeDisabled();

  await manager.getByRole("button", { name: "Restore Alpha" }).click();
  await expect(bar(manager).locator(".toast-text")).toHaveText("Restored “Alpha”");
  await expect(rows.locator(".title")).toHaveText(["Delta", "Charlie", "Bravo"]);
  expect(await liveAddresses(extensionPage)).toEqual(["https://example.com/a", "https://example.com/d", "https://example.com/live"]);
  const alpha = await withStore((store, id) => store.text(id as never), a);
  expect(alpha).toBe("Alpha's page text.");

  await manager.getByRole("checkbox", { name: "Select Delta" }).check();
  await manager.getByRole("checkbox", { name: "Select Charlie" }).check();
  await manager.getByRole("checkbox", { name: "Select Bravo" }).check();
  await expect(selection(manager)).toContainText("3 selected");
  const barButtons = selection(manager).getByRole("button");
  await expect(barButtons).toHaveCount(2);
  await expect(barButtons.nth(0)).toHaveAccessibleName("Restore");
  await expect(barButtons.nth(1)).toHaveAccessibleName(/^Clear/);
  await selection(manager).getByRole("button", { name: "Restore" }).click();
  await expect(bar(manager).locator(".toast-text")).toHaveText("Restored 2 bookmarks");
  await expect(rows.locator(".title")).toHaveText(["Delta"]);
  await expect(deltaRow).toContainText("Saved again at this address");
  await expect(selection(manager)).toContainText("1 selected");
  const restored = ((await databaseRows(extensionPage)).groups as { action: { type: string; count: number } }[]).filter((group) => group.action.type === "restore");
  expect(restored.map((group) => group.action.count)).toEqual([1, 2]);
  expect(await liveAddresses(extensionPage)).toEqual(["https://example.com/a", "https://example.com/b", "https://example.com/c", "https://example.com/d", "https://example.com/live"]);
  const bravo = ((await databaseRows(extensionPage)).bookmarks as { id: string; notes: string }[]).find((bookmark) => bookmark.id === b);
  expect(bravo?.notes).toBe("Keep this note");
  await selection(manager).getByRole("button", { name: /^Clear/ }).click();
  await expect(selection(manager)).toBeHidden();

  await bar(manager).getByRole("button", { name: "Undo" }).click();
  await expect(rows).toHaveCount(3);
  expect((await rows.locator(".title").allTextContents()).sort()).toEqual(["Bravo", "Charlie", "Delta"]);
  expect(await liveAddresses(extensionPage)).toEqual(["https://example.com/a", "https://example.com/d", "https://example.com/live"]);

  const field = manager.getByRole("combobox", { name: "Search removed bookmarks" });
  await expect(manager.getByTitle("Searches only Removed")).toHaveText("in:\u00a0Removed");
  await expect(manager.getByRole("button", { name: /Remove filter/ })).toHaveCount(0);
  await field.fill("keep THIS");
  await expect(rows.locator(".title")).toHaveText(["Bravo"]);
  await expect(manager).toHaveURL(/\?view=removed&q=keep\+THIS$/);
  await expect(manager.getByRole("status").filter({ hasText: /^1 of 3$/ })).toBeVisible();
  await manager.reload();
  await expect(field).toHaveValue("keep THIS");
  await expect(rows.locator(".title")).toHaveText(["Bravo"]);
  await field.fill("");
  await field.press("Backspace");
  await expect(manager.getByTitle("Searches only Removed")).toBeVisible();
  await expect(manager).toHaveURL(/\?view=removed$/);
  await expect(rows).toHaveCount(3);

  await field.fill("Live");
  await expect(manager.getByText("Nothing removed matches “Live”.")).toBeVisible();
  await manager.getByRole("button", { name: "Clear" }).click();
  await expect(field).toHaveValue("");
  await expect(rows).toHaveCount(3);
  await field.fill("Live");
  await manager.getByRole("link", { name: "Search all" }).click();
  await expect(manager).toHaveURL(/\?q=Live$/);
  await expect(manager.getByRole("combobox", { name: "Search bookmarks" })).toHaveValue("Live");
  await expect(manager.getByTitle("Searches only Removed")).toHaveCount(0);
  await expect(manager.getByRole("grid", { name: "Bookmarks" }).getByRole("row").locator(".title")).toHaveText(["Live"]);
  await manager.getByRole("combobox", { name: "Search bookmarks" }).fill("Bravo");
  await expect(manager.getByText("No matches", { exact: true })).toBeVisible();
  await manager.goBack();
  await manager.goBack();
  await expect(manager).toHaveURL(/\?view=removed&q=Live$/);
  await expect(manager.getByText("Nothing removed matches “Live”.")).toBeVisible();
});

test("in Removed, Enter restores the focused row only and offers Undo, J and K move, X and Ctrl+A tick, Escape clears and Enter then ticks them again as the footer says, and a double click or a held Enter restores once", async ({ openManager, withStore, extensionPage }) => {
  const { bookmarks } = await seedLibrary(withStore, {
    bookmarks: ["One", "Two", "Three", "Four"].map((title) => ({ address: `https://example.com/${title}`, title })),
  });
  await remove(withStore, bookmarks);
  const manager = await openManager();
  await openRemoved(manager);
  const rows = grid(manager).getByRole("row");
  await expect(rows.locator(".title")).toHaveText(["Four", "Three", "Two", "One"]);
  const focusedTitle = () => manager.evaluate(() => document.activeElement?.closest("[role=row]")?.querySelector(".title")?.textContent);

  await manager.getByRole("combobox", { name: "Search removed bookmarks" }).press("ArrowDown");
  expect(await focusedTitle()).toBe("Four");
  await manager.keyboard.press("j");
  await manager.keyboard.press("j");
  expect(await focusedTitle()).toBe("Two");
  await manager.keyboard.press("k");
  expect(await focusedTitle()).toBe("Three");

  await manager.keyboard.press("x");
  await expect(manager.getByRole("checkbox", { name: "Select Three" })).toBeChecked();
  await manager.keyboard.press("j");
  await manager.keyboard.press("Enter");
  await expect(bar(manager).locator(".toast-text")).toHaveText("Restored “Two”");
  await expect(rows.locator(".title")).toHaveText(["Four", "Three", "One"]);
  await expect(manager.getByRole("checkbox", { name: "Select Three" })).toBeChecked();
  await bar(manager).getByRole("button", { name: "Undo" }).click();
  await expect(rows.locator(".title")).toHaveText(["Two", "Four", "Three", "One"]);
  expect(await liveAddresses(extensionPage)).toEqual([]);

  await rows.first().focus();
  await expect.poll(() => pairs(manager)).toContain("↵ Restore");
  await manager.keyboard.press("ControlOrMeta+a");
  await expect(selection(manager)).toContainText("4 selected");
  await manager.keyboard.press("Escape");
  await expect(selection(manager)).toBeHidden();
  await expect(bar(manager).locator(".toast-text")).toHaveText("Cleared 4 selected");
  await expect(bar(manager).getByRole("button", { name: "Select again" })).toBeVisible();
  await expect.poll(() => pairs(manager)).toContain("↵ Select again");
  expect(await pairs(manager)).not.toContain("↵ Restore");
  await manager.keyboard.press("Enter");
  await expect(selection(manager)).toContainText("4 selected");
  await expect(rows).toHaveCount(4);
  await expect.poll(() => pairs(manager)).toContain("↵ Restore");
  await manager.keyboard.press("Escape");
  await expect.poll(() => pairs(manager)).toContain("↵ Select again");
  await manager.keyboard.press("j");
  await expect.poll(() => pairs(manager)).toContain("↵ Restore");
  await manager.keyboard.press("k");
  await manager.keyboard.press("ControlOrMeta+a");
  await expect(selection(manager)).toContainText("4 selected");
  await manager.keyboard.press("Escape");
  await expect(selection(manager)).toBeHidden();
  await bar(manager).getByRole("button", { name: "Select again" }).click();
  await expect(selection(manager)).toContainText("4 selected");
  await expect(manager.getByRole("checkbox", { name: /^Select / })).toHaveCount(4);
  for (const title of ["Two", "Four", "Three", "One"]) await expect(manager.getByRole("checkbox", { name: `Select ${title}` })).toBeChecked();
  await selection(manager).getByRole("button", { name: /^Clear/ }).click();
  await expect(selection(manager)).toBeHidden();

  await manager.getByRole("button", { name: "Restore One" }).dblclick();
  await expect(bar(manager).locator(".toast-text")).toHaveText("Restored “One”");
  await expect(rows.locator(".title")).toHaveText(["Two", "Four", "Three"]);
  const restores = ((await databaseRows(extensionPage)).groups as { action: { type: string; title: string }; depth: number }[]).filter((group) => group.action.type === "restore");
  expect(restores.map((group) => [group.action.title, group.depth])).toEqual([
    ["Two", 0],
    ["Two", 1],
    ["One", 0],
  ]);
  expect(await liveAddresses(extensionPage)).toEqual(["https://example.com/One"]);

  await rows.filter({ hasText: "Four" }).focus();
  for (let press = 0; press < 6; press++) await manager.keyboard.down("Enter");
  await manager.keyboard.up("Enter");
  await expect(bar(manager).locator(".toast-text")).toHaveText("Restored “Four”");
  await expect(rows.locator(".title")).toHaveText(["Two", "Three"]);
  const after = ((await databaseRows(extensionPage)).groups as { action: { type: string; title: string } }[]).filter((group) => group.action.type === "restore");
  expect(after.filter((group) => group.action.title === "Four")).toHaveLength(1);
  expect(after).toHaveLength(4);
  expect(await liveAddresses(extensionPage)).toEqual(["https://example.com/Four", "https://example.com/One"]);
});

test("in Removed, a refused restore says why and keeps the row, from its Restore, from Enter, and from the bar, when the address was saved again after the list loaded", async ({ openManager, withStore, extensionPage }) => {
  const { bookmarks } = await seedLibrary(withStore, {
    bookmarks: ["Echo", "Foxtrot", "Golf", "Hotel"].map((title) => ({ address: `https://example.com/${title}`, title })),
  });
  await remove(withStore, bookmarks);
  const manager = await openManager();
  await openRemoved(manager);
  const rows = grid(manager).getByRole("row");
  await expect(rows.locator(".title")).toHaveText(["Hotel", "Golf", "Foxtrot", "Echo"]);
  const row = (title: string) => rows.filter({ has: manager.getByRole("checkbox", { name: `Select ${title}` }) });
  await expect(rows.filter({ hasText: "Saved again at this address" })).toHaveCount(0);
  await seedLibrary(withStore, { bookmarks: ["Echo", "Foxtrot", "Golf"].map((title) => ({ address: `https://example.com/${title}`, title: `${title} again` })) });
  const live = ["https://example.com/Echo", "https://example.com/Foxtrot", "https://example.com/Golf"];
  expect(await liveAddresses(extensionPage)).toEqual(live);
  await expect(manager.getByRole("button", { name: "Restore Echo" })).toBeEnabled();

  await manager.getByRole("button", { name: "Restore Echo" }).click();
  await expect(row("Echo")).toContainText("Saved again at this address");
  await expect(manager.getByRole("button", { name: "Restore Echo" })).toBeDisabled();
  await expect(rows.locator(".title")).toHaveText(["Hotel", "Golf", "Foxtrot", "Echo"]);

  await row("Foxtrot").focus();
  await expect.poll(() => pairs(manager)).toContain("↵ Restore");
  await manager.keyboard.press("Enter");
  await expect(row("Foxtrot")).toContainText("Saved again at this address");
  await expect(manager.getByRole("button", { name: "Restore Foxtrot" })).toBeDisabled();
  await expect.poll(() => pairs(manager)).not.toContain("↵ Restore");
  await expect(rows.locator(".title")).toHaveText(["Hotel", "Golf", "Foxtrot", "Echo"]);

  await manager.getByRole("checkbox", { name: "Select Golf" }).check();
  await manager.getByRole("checkbox", { name: "Select Hotel" }).check();
  await selection(manager).getByRole("button", { name: "Restore" }).click();
  await expect(bar(manager).locator(".toast-text")).toHaveText("Restored “Hotel”");
  await expect(rows.locator(".title")).toHaveText(["Golf", "Foxtrot", "Echo"]);
  await expect(row("Golf")).toContainText("Saved again at this address");
  await expect(manager.getByRole("checkbox", { name: "Select Golf" })).toBeChecked();
  await expect(selection(manager)).toContainText("1 selected");
  expect(await liveAddresses(extensionPage)).toEqual([...live, "https://example.com/Hotel"].sort());
  const restores = ((await databaseRows(extensionPage)).groups as { action: { type: string; count: number } }[]).filter((group) => group.action.type === "restore");
  expect(restores.map((group) => group.action.count)).toEqual([1]);
});

test("in Removed, ticks survive a search that hides them: the bar says how many it hides and shows them, and Restore restores every tick and says how many were hidden", async ({ openManager, withStore, extensionPage }) => {
  const { bookmarks } = await seedLibrary(withStore, {
    bookmarks: ["Alpha", "Bravo", "Charlie", "Delta"].map((title) => ({ address: `https://example.com/${title}`, title })),
  });
  await remove(withStore, bookmarks);
  const manager = await openManager();
  await openRemoved(manager);
  const rows = grid(manager).getByRole("row");
  await expect(rows.locator(".title")).toHaveText(["Delta", "Charlie", "Bravo", "Alpha"]);
  await manager.getByRole("checkbox", { name: "Select Alpha" }).check();
  await manager.getByRole("checkbox", { name: "Select Bravo" }).check();
  await manager.getByRole("checkbox", { name: "Select Charlie" }).check();
  await expect(selection(manager)).toContainText("3 selected");

  const field = manager.getByRole("combobox", { name: "Search removed bookmarks" });
  await field.fill("alpha");
  await expect(rows.locator(".title")).toHaveText(["Alpha"]);
  await expect(selection(manager)).toContainText("3 selected");
  const hidden = selection(manager).getByRole("button", { name: "2 not shown" });
  await expect(hidden).toBeVisible();
  await hidden.click();
  await expect(field).toHaveValue("");
  await expect(rows).toHaveCount(4);
  for (const title of ["Alpha", "Bravo", "Charlie"]) await expect(manager.getByRole("checkbox", { name: `Select ${title}` })).toBeChecked();
  await expect(manager.getByRole("checkbox", { name: "Select Delta" })).not.toBeChecked();
  await expect(selection(manager).getByRole("button", { name: /not shown/ })).toHaveCount(0);

  await field.fill("bravo");
  await expect(rows.locator(".title")).toHaveText(["Bravo"]);
  await field.fill("");
  await expect(rows).toHaveCount(4);
  for (const title of ["Alpha", "Bravo", "Charlie"]) await expect(manager.getByRole("checkbox", { name: `Select ${title}` })).toBeChecked();

  await field.fill("charlie");
  await expect(rows.locator(".title")).toHaveText(["Charlie"]);
  await selection(manager).getByRole("button", { name: "Restore" }).click();
  await expect(bar(manager).locator(".toast-text")).toHaveText("Restored 3 bookmarks · 2 not shown");
  await expect(selection(manager)).toBeHidden();
  expect(await liveAddresses(extensionPage)).toEqual(["https://example.com/Alpha", "https://example.com/Bravo", "https://example.com/Charlie"]);
  const restores = ((await databaseRows(extensionPage)).groups as { action: { type: string; count: number } }[]).filter((group) => group.action.type === "restore");
  expect(restores.map((group) => group.action.count)).toEqual([3]);
  await field.fill("");
  await expect(rows.locator(".title")).toHaveText(["Delta"]);
});

test("in Removed, / and Ctrl+A select the typed words but never the fixed token, Backspace clears only the words, the field offers no filter keys, and the bar holds Restore and Clear at 390 pixels", async ({ openManager, withStore }) => {
  const { bookmarks } = await seedLibrary(withStore, {
    bookmarks: ["Alpha notes", "Beta notes", "Gamma"].map((title, i) => ({ address: `https://example.com/${i}`, title })),
  });
  await remove(withStore, bookmarks);
  const manager = await openManager();
  await openRemoved(manager);
  const field = manager.getByRole("combobox", { name: "Search removed bookmarks" });
  const token = manager.getByTitle("Searches only Removed");
  const selected = () => field.evaluate((input: HTMLInputElement) => input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0));
  await field.fill("notes");
  await expect(grid(manager).getByRole("row").locator(".title")).toHaveText(["Beta notes", "Alpha notes"]);
  await expect(manager).toHaveURL(/\?view=removed&q=notes$/);

  await grid(manager).getByRole("row").first().focus();
  await manager.keyboard.press("/");
  await expect(field).toBeFocused();
  expect(await selected()).toBe("notes");
  await expect(manager.locator(".field.whole")).toHaveCount(0);
  await manager.keyboard.press("Backspace");
  await expect(field).toHaveValue("");
  await expect(token).toHaveText("in:\u00a0Removed");
  await expect(manager).toHaveURL(/\?view=removed$/);
  await expect(grid(manager).getByRole("row")).toHaveCount(3);

  await field.fill("Gamma");
  await field.press("ControlOrMeta+a");
  expect(await selected()).toBe("Gamma");
  await field.press("Backspace");
  await field.press("Backspace");
  await expect(field).toHaveValue("");
  await expect(token).toBeVisible();

  await expect(manager.getByRole("button", { name: "Filter keys" })).toHaveCount(0);
  await field.press("Alt+ArrowDown");
  await field.press("Control+Space");
  await expect(manager.getByRole("listbox")).toHaveCount(0);

  await manager.setViewportSize({ width: 390, height: 800 });
  for (const title of ["Gamma", "Beta notes"]) await grid(manager).getByRole("checkbox", { name: `Select ${title}` }).check();
  await expect(selection(manager)).toContainText("2 selected");
  const buttons = selection(manager).getByRole("button");
  await expect(buttons).toHaveCount(2);
  await expect(buttons.first()).toHaveAccessibleName("Restore");
  await expect(buttons.last()).toHaveAccessibleName(/^Clear/);
  expect(await selection(manager).evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
});

test("Removed pages through 5,000 removed bookmarks in removal order, and Ctrl+A with the bar's Restore restores the shown ones as one group", async ({ openManager, withStore, extensionPage }) => {
  test.setTimeout(120_000);
  const count = 5_000;
  await withStore(
    async (store, count) => {
      const ids = Array.from({ length: count }, () => store.newId());
      for (let i = 0; i < count; i += 500) {
        await store.apply(
          ids.slice(i, i + 500).map((id, j) => ({ kind: "bookmark" as const, type: "create" as const, id, set: { address: `https://example.com/${i + j}`, title: `Page ${i + j}`, notes: "", archived: false }, add: { tags: [], collections: [] } })),
          { actor: { type: "user" } },
        );
      }
      await store.apply(ids.map((id) => ({ kind: "bookmark" as const, type: "delete" as const, id })), { actor: { type: "user" } });
    },
    count,
  );
  const manager = await openManager();
  await openRemoved(manager);
  const titles = grid(manager).getByRole("row").locator(".title");
  await expect(titles).toHaveCount(100);
  await expect(titles.first()).toHaveText("Page 4999");
  await expect(titles.nth(99)).toHaveText("Page 4900");
  for (let shown = 100; shown < 300; shown += 100) {
    await manager.getByRole("button", { name: "Show more" }).click();
    await expect(titles).toHaveCount(shown + 100);
  }
  await expect(titles.nth(299)).toHaveText("Page 4700");

  const seen = await extensionPage.evaluate(async () => {
    const send = async (message: unknown) => (await chrome.runtime.sendMessage(message)) as { ok: boolean; result: { items: { title: string }[]; next?: string } };
    const titles: string[] = [];
    let before: string | undefined;
    do {
      const reply = await send({ type: "removed", limit: 200, ...(before !== undefined && { before }) });
      titles.push(...reply.result.items.map((item) => item.title));
      before = reply.result.next;
    } while (before !== undefined);
    return titles;
  });
  expect(seen).toEqual(Array.from({ length: count }, (_, i) => `Page ${count - 1 - i}`));

  await grid(manager).getByRole("row").first().focus();
  await manager.keyboard.press("ControlOrMeta+a");
  await expect(selection(manager)).toContainText("300 selected");
  await selection(manager).getByRole("button", { name: "Restore" }).click();
  await expect(bar(manager).locator(".toast-text")).toHaveText("Restored 300 bookmarks");
  await expect(titles.first()).toHaveText("Page 4699");
  const live = ((await databaseRows(extensionPage)).bookmarks as { deleted: boolean }[]).filter((bookmark) => !bookmark.deleted);
  expect(live).toHaveLength(300);
});

test("Removed reads 5 removed bookmarks among 50,000 live ones about as fast as among 500, and reads again only after a write that removes or restores", { tag: "@heavy" }, async ({ openManager, withStore, extensionPage, serviceWorker }) => {
  test.setTimeout(300_000);
  const small = 500;
  const count = 50_000;
  const add = (from: number, to: number, removed: boolean) =>
    withStore(
      async (store, { from, to, removed }) => {
        const user = { actor: { type: "user" as const } };
        const end = removed ? to + 5 : to;
        for (let i = from; i < end; i += 1_000) {
          const numbers = Array.from({ length: Math.min(1_000, end - i) }, (_, j) => i + j);
          const ids = numbers.map(() => store.newId());
          await store.apply(
            ids.map((id, j) => ({ kind: "bookmark" as const, type: "create" as const, id, set: { address: `https://example.com/${numbers[j]}`, title: `Page ${numbers[j]}`, notes: "", archived: false }, add: { tags: [], collections: [] } })),
            user,
          );
          await store.apply(ids.flatMap((id, j) => ((numbers[j] as number) < to ? [] : [{ kind: "bookmark" as const, type: "delete" as const, id }])), user);
        }
      },
      { from, to, removed },
    );
  const fastestRead = () =>
    extensionPage.evaluate(async () => {
      const times: number[] = [];
      for (let run = 0; run < 9; run++) {
        const started = performance.now();
        const reply = (await chrome.runtime.sendMessage({ type: "removed", limit: 100 })) as { result: { items: unknown[] } };
        times.push(performance.now() - started);
        if (reply.result.items.length !== 5) throw new Error(`read ${reply.result.items.length} removed bookmarks`);
      }
      return Math.min(...times.slice(1));
    });
  const unloadedRead = async () => {
    const before = await slowdown(extensionPage, serviceWorker);
    const read = await fastestRead();
    return read / scaleBy(before, await slowdown(extensionPage, serviceWorker));
  };
  await add(0, small, true);
  const amongFew = await unloadedRead();
  await add(small + 5, count + 5, false);
  const amongMany = await unloadedRead();
  const manager = await openManager();
  await openRemoved(manager);
  const titles = grid(manager).getByRole("row").locator(".title");
  await expect(titles).toHaveText([`Page ${small + 4}`, `Page ${small + 3}`, `Page ${small + 2}`, `Page ${small + 1}`, `Page ${small}`]);
  console.log(`removed among ${small} live: ${amongFew.toFixed(1)} ms; among ${count}: ${amongMany.toFixed(1)} ms`);
  test.info().annotations.push({ type: "removed-read", description: `${amongFew.toFixed(1)} ms among ${small}, ${amongMany.toFixed(1)} ms among ${count}` });
  // A hundred times the live bookmarks take about as long; a read that walked them would take tens of times longer.
  // The small library's time counts as at least 2 ms, above the messaging round trip, so the ratio compares reads rather than noise.
  expect(amongMany / Math.max(amongFew, 2)).toBeLessThan(4);

  await manager.evaluate(() => {
    type Port = { postMessage(message: { type?: string }): void };
    const runtime = chrome.runtime as { connect(info: { name: string }): Port };
    const connect = runtime.connect.bind(runtime);
    Object.assign(globalThis, { removedReads: 0 });
    runtime.connect = (info) => {
      const port = connect(info);
      const post = port.postMessage.bind(port);
      port.postMessage = (message) => {
        if (message.type === "removed") (globalThis as unknown as { removedReads: number }).removedReads++;
        post(message);
      };
      return port;
    };
  });
  const reads = () => manager.evaluate(() => (globalThis as unknown as { removedReads: number }).removedReads);
  await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "save", address: "https://example.com/saved", title: "Saved" }));
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  expect(await reads()).toBe(0);
  await manager.getByRole("button", { name: `Restore Page ${small + 4}` }).click();
  await expect(titles).toHaveCount(4);
  expect(await reads()).toBeGreaterThan(0);
});

test("after the history drops its groups, a bookmark removed 200 days ago shows its removal day and restores, one removed lately keeps its page text, and Ctrl+Z on a restore the cap dropped says so", async ({ openManager, withStore, extensionPage }) => {
  const [old, recent] = await withStore(
    async (store, dayMs, bundle) => {
      const user = { type: "user" } as const;
      const [old, recent] = [store.newId(), store.newId()];
      const at = async (ago: number, changes: Parameters<typeof store.apply>[0]) => {
        const past = await bundle.openStore("bkmrk", { now: () => Date.now() - ago * dayMs });
        try {
          await past.apply(changes, { actor: user });
        } finally {
          past.close();
        }
      };
      await at(200, [
        { kind: "bookmark", type: "create", id: old, set: { address: "https://example.com/old", title: "Old", text: "Words that expire." } },
        { kind: "bookmark", type: "create", id: recent, set: { address: "https://example.com/recent", title: "Recent", text: "Words that stay." } },
      ]);
      await at(200, [{ kind: "bookmark", type: "delete", id: old }]);
      await at(10, [{ kind: "bookmark", type: "delete", id: recent }]);
      return [old, recent];
    },
    DAY,
  );
  const { bookmarks } = await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/live", title: "Live" }] });
  const pruned = await withStore(
    async (store, dayMs, bundle) => {
      const groups = await store.db.groups.count();
      for (const ahead of [0, 1]) {
        const later = await bundle.openStore("bkmrk", { now: () => Date.now() + ahead * dayMs });
        try {
          await later.pruneLog();
          if (ahead === 1) await later.expireText();
        } finally {
          later.close();
        }
      }
      return { groups, after: await store.db.groups.count() };
    },
    DAY,
  );
  expect(pruned.after).toBe(pruned.groups - 2);

  const manager = await openManager();
  await openRemoved(manager);
  const rows = grid(manager).getByRole("row");
  await expect(rows.locator(".title")).toHaveText(["Recent", "Old"]);
  const now = Date.now();
  await expect(rows.nth(0)).toContainText(`Text until ${rowDay(now + 20 * DAY)}`);
  await expect(rows.nth(0).locator("time")).toHaveAttribute("title", `Removed ${day(now - 10 * DAY)}`);
  await expect(rows.nth(1).locator("time")).toHaveAttribute("title", `Removed ${day(now - 200 * DAY)}`);
  await expect(rows.nth(1)).toContainText("Text erased");
  await expect(rows.nth(1)).not.toContainText("Text until");

  await manager.getByRole("checkbox", { name: "Select Recent" }).check();
  await manager.getByRole("checkbox", { name: "Select Old" }).check();
  await selection(manager).getByRole("button", { name: "Restore" }).click();
  await expect(bar(manager).locator(".toast-text")).toHaveText("Restored 2 bookmarks");
  await expect(manager.getByText("Nothing removed", { exact: true })).toBeVisible();
  await expect(manager.getByText("Bookmarks you remove show up here. You can restore them with their title, notes, and tags.")).toBeVisible();
  expect(await withStore(async (store, ids) => Promise.all(ids.map((id) => store.text(id as never))), [old, recent])).toEqual(["", "Words that stay."]);

  await withStore(async (store, id) => void (await store.apply([{ kind: "bookmark", type: "update", id: id as never, add: { tags: ["later"] } }], { actor: { type: "user" } })), bookmarks[0]);
  expect((await withStore((store) => store.pruneLog({ keptBytes: 1 }), null)).groups).toBeGreaterThan(0);
  await manager.keyboard.press("ControlOrMeta+z");
  await expect(bar(manager).locator(".toast-text")).toHaveText("That change was deleted to save space");
  expect(await liveAddresses(extensionPage)).toEqual(["https://example.com/live", "https://example.com/old", "https://example.com/recent"]);
});
