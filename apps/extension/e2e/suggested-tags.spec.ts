import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { expect, expectSaved, test, type ChromeApi } from "./fixtures.ts";
import { seedLibrary, type SeedBookmark, type WithStore } from "./library.ts";
import { makeRule, runRecord, SAVE } from "./rule-runs.ts";

declare const chrome: ChromeApi;

const BREAD = "sourdough starter levain crumb proofing flour hydration banneton dough crust";
const TRIPS = "itinerary flights hostel backpacking passport layover luggage visa";

const LIBRARY: SeedBookmark[] = [
  ...Array.from({ length: 8 }, (_, i): SeedBookmark => ({ address: `https://bread-${i}.example/loaf`, title: `Bread notes ${i}`, text: `${BREAD} batch ${i}`, tags: ["baking"], age: 10 + i })),
  ...Array.from({ length: 8 }, (_, i): SeedBookmark => ({ address: `https://trips-${i}.example/plan`, title: `Trip notes ${i}`, text: `${TRIPS} city ${i}`, tags: ["travel"], age: 10 + i })),
  ...Array.from({ length: 4 }, (_, i): SeedBookmark => ({ address: `https://news-${i}.example/story`, title: `Story ${i}`, tags: ["news"], age: 20 + i })),
];

const suggestedRow = (popup: Page) => popup.locator(".suggested");

async function saveLoaf(context: { newPage(): Promise<Page> }, openPopup: (page: Page) => Promise<Page>, address: string) {
  const page = await context.newPage();
  await page.goto(address);
  const popup = await openPopup(page);
  await expectSaved(popup);
  return { page, popup };
}

const tagsOf = async (withStore: WithStore, address: string) =>
  withStore(async (store, address) => (await store.db.bookmarks.toArray()).find((bookmark) => bookmark.address === address && bookmark.deleted !== true)?.tags ?? null, address);

test("the popup suggests the tags of the bookmarks whose text is like the saved page's, and a click adds one", async ({ context, openPopup, pageServer, withStore }) => {
  await seedLibrary(withStore, { bookmarks: LIBRARY });
  const address = pageServer.url("suggest-loaf.html");
  const { popup } = await saveLoaf(context, openPopup, address);
  await popup.getByRole("combobox", { name: "Tags" }).focus();
  const row = suggestedRow(popup);
  await expect(row.getByRole("button").first()).toHaveAccessibleName("Add baking");
  await expect(row.getByRole("button", { name: "Add travel" })).toHaveCount(0);
  await row.getByRole("button", { name: "Add baking" }).click();
  await expect.poll(() => tagsOf(withStore, address)).toEqual(["baking"]);
  await expect(row.getByRole("button", { name: "Add baking" })).toHaveCount(0);
});

const engineStatus = async (page: Page) => ((await page.evaluate(() => chrome.runtime.sendMessage({ type: "searchStats" }))) as { result: { status: string } }).result.status;

test("a save whose tags field never takes focus asks the search engine nothing, and focusing the field reads the suggestions", async ({ context, extensionPage, openPopup, pageServer, withStore }) => {
  await seedLibrary(withStore, { bookmarks: LIBRARY });
  expect(await engineStatus(extensionPage)).toBe("closed");
  const { popup } = await saveLoaf(context, openPopup, pageServer.url("suggest-loaf.html"));
  expect(await engineStatus(extensionPage)).toBe("closed");
  await popup.getByRole("combobox", { name: "Tags" }).focus();
  await expect(suggestedRow(popup).getByRole("button").first()).toHaveAccessibleName("Add baking");
  expect(await engineStatus(extensionPage)).not.toBe("closed");
});

test("with too few tagged bookmarks to learn from, the popup suggests the most used tags as before", async ({ context, openPopup, pageServer, withStore }) => {
  await seedLibrary(withStore, {
    bookmarks: [
      { address: "https://bread.example/a", title: "Bread", text: BREAD, tags: ["baking"] },
      { address: "https://bread.example/b", title: "More bread", text: BREAD, tags: ["baking", "weekend"] },
      { address: "https://news.example/a", title: "Story", tags: ["news"] },
      ...Array.from({ length: 6 }, (_, i): SeedBookmark => ({ address: `https://plain-${i}.example/`, title: `Plain ${i}`, text: BREAD })),
    ],
  });
  const { popup } = await saveLoaf(context, openPopup, pageServer.url("suggest-loaf.html"));
  await popup.getByRole("combobox", { name: "Tags" }).focus();
  await expect(suggestedRow(popup).getByRole("button")).toHaveText(["baking", "news", "weekend"]);
});

test("the File picker lists the suggested tags first, under Suggested", async ({ openManager, withStore }) => {
  const { bookmarks } = await seedLibrary(withStore, { bookmarks: [...LIBRARY, { address: "https://elsewhere.example/loaf", title: "Country loaf", text: BREAD, age: 1 }] });
  const manager = await openManager();
  await manager.goto(`${manager.url().split("?")[0]}?id=${bookmarks[LIBRARY.length]}`);
  const pane = manager.getByRole("region", { name: "Bookmark" });
  await expect(pane.getByRole("textbox", { name: "Title" })).toHaveValue("Country loaf");
  await pane.getByRole("button", { name: "Add to", exact: true }).click();
  const list = manager.getByRole("listbox", { name: "Tags and collections" });
  const suggested = list.getByRole("group", { name: "Suggested" });
  await expect(suggested.getByRole("option").first()).toHaveText(/^\s*baking/);
  await expect(suggested.getByRole("option", { name: /travel/ })).toHaveCount(0);
  await suggested.getByRole("option").first().click();
  await expect.poll(() => tagsOf(withStore, "https://elsewhere.example/loaf")).toEqual(["baking"]);
});

test("the Auto-tag from your library recipe tags a saved page from its suggestions, and leaves a tag the user took off alone on Update from page", async ({ context, extensionPage, openPopup, pageServer, withStore }) => {
  await seedLibrary(withStore, { bookmarks: LIBRARY });
  const code = readFileSync(new URL("../../../packages/rules/src/recipes/auto-tag.js", import.meta.url), "utf8");
  const rule = await makeRule(extensionPage, "Auto-tag from your library", code, { trigger: SAVE, enabled: true });
  const address = pageServer.url("suggest-loaf.html");
  const { page, popup } = await saveLoaf(context, openPopup, address);
  await expect.poll(() => tagsOf(withStore, address)).toEqual(["baking"]);
  await expect(popup.getByRole("list", { name: "Rules that ran" })).toContainText("Auto-tag from your library added baking");
  await popup.getByRole("button", { name: "Remove baking" }).click();
  await expect.poll(() => tagsOf(withStore, address)).toEqual([]);
  await popup.close();
  const ran = (await runRecord(withStore, rule))?.last?.time;

  await page.evaluate(() => document.querySelector("article")?.append(" A rye sourdough levain variation."));
  const again = await openPopup(page);
  await again.getByRole("button", { name: "Update from page" }).click();
  await expect(again.getByText("Updated", { exact: true })).toBeVisible();
  await expect.poll(async () => (await runRecord(withStore, rule))?.last?.time).not.toBe(ran);
  expect(await tagsOf(withStore, address)).toEqual([]);
});
