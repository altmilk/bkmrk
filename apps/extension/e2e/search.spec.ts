import type { Locator, Page } from "@playwright/test";
import { type ChromeApi, expect, listMenu, test } from "./fixtures.ts";
import type { WithStore } from "./library.ts";

declare const chrome: ChromeApi;

const DAY = 24 * 60 * 60 * 1000;

interface Library {
  bookmarks: Record<string, string>;
  collections: Record<string, string>;
}

function seed(withStore: WithStore): Promise<Library> {
  return withStore(
    async (store, { now, day }) => {
      const user = { type: "user" } as const;
      const collections: Record<string, string> = {};
      const tree: [key: string, name: string, parent: string | null][] = [
        ["work", "Work", null],
        ["workProjects", "Projects", "work"],
        ["home", "Home", null],
        ["homeProjects", "Projects", "home"],
        ["cooking", "Cooking", null],
      ];
      for (const [key] of tree) collections[key] = store.newId();
      await store.apply(
        tree.map(([key, name, parent]) => ({
          kind: "collection" as const,
          type: "create" as const,
          id: collections[key] as never,
          set: { name, parent: parent === null ? null : (collections[parent] as never) },
        })),
        { actor: user },
      );
      const items: { title: string; address: string; age: number; tags?: string[]; in?: string; notes?: string; text?: string; archived?: boolean }[] = [
        { title: "Project plan", address: "https://github.com/acme/plan", age: 40, tags: ["planning", "work"], in: "workProjects" },
        { title: "Kitchen remodel", address: "https://www.blog.example.com/kitchen", age: 20, tags: ["home"], in: "homeProjects", notes: "Measure the counters" },
        { title: "Sourdough bread", address: "https://example.com/bread", age: 10, tags: ["recipe", "baking"], in: "cooking", text: "Feed the starter with rye flour." },
        { title: "Lentil soup", address: "https://news.example.com/soup", age: 3, tags: ["recipe"], in: "cooking" },
        { title: "Old roadmap", address: "https://github.com/acme/roadmap", age: 400, tags: ["planning"], in: "work", archived: true },
        { title: "Loose page", address: "https://loose.example.org/", age: 1 },
      ];
      const bookmarks: Record<string, string> = {};
      await store.apply(
        items.map((item) => {
          const id = store.newId();
          bookmarks[item.title] = id;
          return {
            kind: "bookmark" as const,
            type: "create" as const,
            id,
            createdAt: now - item.age * day,
            set: { address: item.address, title: item.title, notes: item.notes ?? "", archived: item.archived ?? false, ...(item.text !== undefined && { text: item.text }) },
            add: { tags: item.tags ?? [], collections: item.in === undefined ? [] : [collections[item.in] as never] },
          };
        }),
        { actor: user },
      );
      return { bookmarks, collections };
    },
    { now: Date.now(), day: DAY },
  );
}

function managerUrl(extensionId: string, search = ""): string {
  return `chrome-extension://${extensionId}/manager.html${search}`;
}

function titles(manager: Page): Promise<string[]> {
  return manager.getByRole("row").evaluateAll((rows) =>
    rows
      .map((row) => ({ index: Number(row.getAttribute("aria-rowindex")), title: row.querySelector(".title")?.textContent ?? "" }))
      .sort((a, b) => a.index - b.index)
      .map((row) => row.title),
  );
}

function searchField(manager: Page): Locator {
  return manager.getByRole("combobox", { name: "Search bookmarks" });
}

function tokens(manager: Page): Promise<string[]> {
  return manager.getByRole("button", { name: /^Edit filter / }).evaluateAll((buttons) => buttons.map((button) => (button.getAttribute("aria-label") ?? "").slice("Edit filter ".length)));
}

async function clear(manager: Page) {
  const field = searchField(manager);
  await field.fill("");
  if ((await tokens(manager)).length > 0) await field.press("Escape");
  await expect.poll(() => tokens(manager)).toEqual([]);
}

function item(manager: Page, label: string): Locator {
  return manager.getByRole("treeitem").filter({ has: manager.locator(".label", { hasText: new RegExp(`^${label}$`) }) });
}

function param(manager: Page, name: string): string | null {
  return new URL(manager.url()).searchParams.get(name);
}

async function search(manager: Page, text: string, expected: string[]) {
  if ((await tokens(manager)).length > 0) await clear(manager);
  await searchField(manager).fill(text);
  await expect.poll(() => titles(manager)).toEqual(expected);
}

function hitsItself(element: Element): boolean {
  const box = element.getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return hit !== null && element.contains(hit);
}

const problems = (manager: Page) => manager.getByRole("list", { name: "Problems with the search" });

test.describe("search filters", () => {
  test("each filter narrows the list, and the address keeps the query as typed", async ({ openManager, withStore, extensionId }) => {
    await seed(withStore);
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toEqual(["Loose page", "Lentil soup", "Sourdough bread", "Kitchen remodel", "Project plan"]);

    await search(manager, "tag:recipe", ["Lentil soup", "Sourdough bread"]);
    await expect(manager.getByRole("status")).toHaveText("2 of 5");
    await search(manager, 'tag:"recipe"', ["Lentil soup", "Sourdough bread"]);
    await search(manager, "site:example.com", ["Lentil soup", "Sourdough bread", "Kitchen remodel"]);
    await search(manager, "site:www.news.example.com", ["Lentil soup"]);
    await search(manager, "site:https://github.com/acme", ["Project plan"]);
    await search(manager, "-tag:recipe site:example.com", ["Kitchen remodel"]);
    await search(manager, "in:projects", ["Kitchen remodel", "Project plan"]);
    await search(manager, "in:Work/Projects", ["Project plan"]);
    await search(manager, "collection:work", ["Project plan"]);
    await search(manager, "in:work is:archived", ["Old roadmap"]);
    await search(manager, "tag:recipe OR tag:home", ["Lentil soup", "Sourdough bread", "Kitchen remodel"]);
    await search(manager, "(tag:recipe OR tag:home) -soup", ["Sourdough bread", "Kitchen remodel"]);
    await search(manager, "has:notes", ["Kitchen remodel"]);
    await search(manager, "has:text", ["Sourdough bread"]);
    await search(manager, "-has:tags", ["Loose page"]);
    await search(manager, "is:unfiled", ["Loose page"]);
    await search(manager, "after:7d", ["Loose page", "Lentil soup"]);
    await search(manager, "before:30d", ["Project plan"]);
    await search(manager, "rye -tag:planning", ["Sourdough bread"]);
    await search(manager, "-rye tag:recipe", ["Lentil soup"]);
    await search(manager, "kitch", ["Kitchen remodel"]);
    await expect(problems(manager)).toBeHidden();

    await search(manager, "kitch -soup", []);
    await search(manager, "kitchen -soup", ["Kitchen remodel"]);
    await search(manager, "tag:recipe -", ["Lentil soup", "Sourdough bread"]);
    await search(manager, "site:www.com", []);
    await search(manager, "site:com", []);
    await search(manager, "-is:archived", ["Loose page", "Lentil soup", "Sourdough bread", "Kitchen remodel", "Project plan"]);
    await expect(manager.getByRole("status")).toHaveText("5 of 5");
    await search(manager, "is:archived OR tag:recipe", ["Lentil soup", "Sourdough bread", "Old roadmap"]);
    await expect(manager.getByRole("status")).toHaveText("3 of 6");

    const many = Array.from({ length: 100 }, (_, i) => `w${i}`).join(" ");
    await manager.goto(managerUrl(extensionId, `?q=${encodeURIComponent(`soup ${many}`)}`));
    await expect(problems(manager)).toHaveText("Search uses the first 64 words.");
    await manager.goto(managerUrl(extensionId));
    await expect.poll(() => titles(manager)).toHaveLength(5);

    await search(manager, "foo:bar", []);
    await expect(manager.getByRole("heading", { name: "No matches", exact: true })).toBeVisible();
    await expect(manager.getByText("Nothing has foo:bar.")).toBeVisible();

    await search(manager, "before:tomorrow tag:recipe", ["Lentil soup", "Sourdough bread"]);
    await expect(problems(manager)).toHaveText("before: expects a date like 2025-01-31. Ignored for now.");
    await searchField(manager).blur();
    await expect.poll(() => tokens(manager)).toEqual(["before:tomorrow", "tag:recipe"]);
    await expect(manager.locator(".token.warn")).toHaveText("before:tomorrow");
    await search(manager, "in:Garage", []);
    await expect(problems(manager)).toHaveText("No collection named “Garage”.");
    await search(manager, "site:x..y is:gone", ["Loose page", "Lentil soup", "Sourdough bread", "Kitchen remodel", "Project plan"]);
    await expect(problems(manager).getByRole("listitem")).toHaveText(["site: expects a site like example.com. Ignored for now.", "is: expects archived, starred, unfiled, broken, or moved. Ignored for now."]);

    const typed = 'tag:"recipe"   -soup';
    await search(manager, typed, ["Sourdough bread"]);
    expect(param(manager, "q")).toBe(typed);
    await manager.reload();
    await expect.poll(() => tokens(manager)).toEqual(['tag:"recipe"']);
    await expect(searchField(manager)).toHaveValue("-soup");
    expect(param(manager, "q")).toBe(typed);
    await expect.poll(() => titles(manager)).toEqual(["Sourdough bread"]);

    await manager.goto(managerUrl(extensionId));
    await item(manager, "Cooking").click();
    await search(manager, "tag:baking", ["Sourdough bread"]);
    expect(param(manager, "c")).not.toBeNull();
    await search(manager, "tag:home", []);
    await item(manager, "Archive").click();
    await expect.poll(() => titles(manager)).toEqual([]);
    await search(manager, "tag:planning", ["Old roadmap"]);
  });

  test("the background refuses a saved view where a saved search's base view goes, and a rule's scope of a missing saved search lists nothing and says why", async ({ extensionPage }) => {
    const send = (message: unknown) => extensionPage.evaluate((message) => chrome.runtime.sendMessage(message), message);
    for (const message of [
      { type: "search", query: "", view: { type: "saved" } },
      { type: "ruleScope", view: { type: "saved" } },
      { type: "saveSearch", name: "A", query: "", view: { type: "saved", id: "x" } },
      { type: "savedSearchCounts", ids: Array.from({ length: 201 }, (_, i) => String(i)) },
    ]) {
      expect(await send(message), JSON.stringify(message)).toBeUndefined();
    }
    expect(await send({ type: "search", query: "", view: { type: "saved", id: "0190d4a5-0000-7000-8000-000000000000" } })).toMatchObject({
      ok: true,
      result: { ids: [], matches: 0 },
    });
    expect(await send({ type: "ruleScope", view: { type: "saved", id: "0190d4a5-0000-7000-8000-000000000000" } })).toMatchObject({
      ok: true,
      result: { ids: [], problem: "The saved search was deleted" },
    });
  });
});

test.describe("search suggestions", () => {
  test("suggest keys and values from the keyboard, and stay out of the way when closed", async ({ openManager, withStore }) => {
    await seed(withStore);
    const manager = await openManager();
    const field = searchField(manager);
    const list = manager.getByRole("listbox");
    const options = list.getByRole("option");
    await expect.poll(() => titles(manager)).toHaveLength(5);

    await field.focus();
    for (const typed of ["a", "s", "be", "ta"]) {
      await field.fill("");
      await manager.keyboard.type(typed);
      await expect.poll(() => field.inputValue()).toBe(typed);
      await expect(list).toBeHidden();
      await expect(field).toHaveAttribute("aria-expanded", "false");
    }
    await manager.keyboard.press("Enter");
    await expect(field).toHaveValue("ta");
    await field.fill("kitchen");
    await expect.poll(() => titles(manager)).toEqual(["Kitchen remodel"]);
    await manager.keyboard.press("ArrowDown");
    await expect(manager.getByRole("grid")).toBeFocused();
    await field.focus();

    await field.fill("ta");
    await manager.keyboard.press("Control+Space");
    await expect(options).toHaveText([/^tag:\s*has the tag\s*tag:baking$/]);
    await expect(field).toHaveAttribute("aria-expanded", "true");
    await expect(field).not.toHaveAttribute("aria-activedescendant");
    await manager.keyboard.press("ArrowDown");
    await expect(field).toHaveAttribute("aria-activedescendant", "suggestion-0");
    await manager.keyboard.press("Enter");
    await expect(field).toHaveValue("tag:");
    await expect(options.first()).toHaveText(/^tag:planning/);
    await expect(options.nth(1)).toHaveText(/^tag:recipe/);
    await manager.keyboard.type("rec");
    await expect(options).toHaveText([/^tag:recipe\s*2$/]);
    await manager.keyboard.press("ArrowDown");
    await manager.keyboard.press("Enter");
    await expect.poll(() => tokens(manager)).toEqual(["tag:recipe"]);
    await expect(field).toHaveValue("");
    expect(param(manager, "q")).toBe("tag:recipe ");
    await expect(list).toBeHidden();
    await expect.poll(() => titles(manager)).toEqual(["Lentil soup", "Sourdough bread"]);

    await manager.keyboard.type("-");
    await expect(list).toBeHidden();
    await expect.poll(() => titles(manager)).toEqual(["Lentil soup", "Sourdough bread"]);
    await manager.keyboard.press("Control+Space");
    await expect(options).toHaveCount(14);
    await expect(options.first()).toHaveText(/^-tag:/);
    await manager.keyboard.press("Enter");
    await expect(list).toBeHidden();
    await expect(field).toHaveValue("-");
    expect(param(manager, "q")).toBe("tag:recipe -");

    await field.fill("");
    await manager.keyboard.type("in:pro");
    await expect(options).toHaveText([/^in:Home \/ Projects\s*$/, /^in:Work \/ Projects\s*$/]);
    await manager.keyboard.press("Escape");
    await expect(list).toBeHidden();
    await expect(field).toHaveValue("in:pro");
    expect(param(manager, "q")).toBe("tag:recipe in:pro");
    await manager.keyboard.press("Escape");
    await expect(field).toHaveValue("");
    await expect.poll(() => tokens(manager)).toEqual([]);
    expect(param(manager, "q")).toBeNull();

    await manager.keyboard.type("in:pro");
    await manager.keyboard.press("ArrowUp");
    await manager.keyboard.press("Enter");
    await expect.poll(() => tokens(manager)).toEqual(["in:Work/Projects"]);
    expect(param(manager, "q")).toBe("in:Work/Projects ");
    await expect.poll(() => titles(manager)).toEqual(["Project plan"]);

    await clear(manager);
    await manager.keyboard.type("site:git");
    await expect(options).toHaveText([/^site:github\.com\s*1$/]);
    await options.first().click();
    await expect.poll(() => tokens(manager)).toEqual(["site:github.com"]);
    await expect(field).toBeFocused();
    await expect.poll(() => titles(manager)).toEqual(["Project plan"]);

    await clear(manager);
    await field.fill("soup");
    await expect(list).toBeHidden();
    await expect.poll(() => titles(manager)).toEqual(["Lentil soup"]);
    await manager.keyboard.press("ArrowDown");
    await expect(manager.getByRole("grid")).toBeFocused();
    await manager.keyboard.press("/");
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("soup");
  });

  test("once Escape closes the list, new suggestion data leaves it closed until the next keystroke", async ({ openManager, withStore }) => {
    const library = await seed(withStore);
    const manager = await openManager();
    const field = searchField(manager);
    const list = manager.getByRole("listbox", { name: "Suggestions" });
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await field.focus();
    await manager.keyboard.type("site:e");
    await expect(list.getByRole("option").first()).toHaveText(/^site:example\.com/);
    await manager.keyboard.press("Escape");
    await expect(list).toBeHidden();

    await manager.evaluate((ids) => chrome.runtime.sendMessage({ type: "bulk", ids, action: { type: "addTag", tag: "zebra" } }), Object.values(library.bookmarks));
    await expect(manager.getByRole("treeitem").filter({ hasText: "zebra" })).toHaveCount(1);
    // Two frames give the page time to show the list, as it would if the new data reopened it.
    await manager.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(list).toHaveCount(0);
    await expect(field).toHaveAttribute("aria-expanded", "false");
    await expect(field).toHaveValue("site:e");

    await manager.keyboard.type("x");
    await expect(list.getByRole("option").first()).toHaveText(/^site:example\.com/);
  });

  test("Ctrl+Space, Alt+Down, and the Filter keys button list every key with its meaning and an example, and the footer says what plain words search and names the operators", async ({ openManager, withStore }) => {
    await seed(withStore);
    const manager = await openManager();
    const field = searchField(manager);
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await field.focus();
    await manager.keyboard.press("Control+Space");
    const keys = manager.getByRole("listbox", { name: "Filter keys" });
    await expect(keys.getByRole("option")).toHaveText([
      /^tag:\s*has the tag\s*tag:baking$/,
      /^in:\s*in a collection\s*in:Work\/Research$/,
      /^site:\s*from a site\s*site:sqlite\.org$/,
      /^type:\s*article, product, recipe, post, video, repository, snippet, paper, question, discussion, book, movie, podcast, music, event, place, app, job\s*type:recipe$/,
      /^kind:\s*a wider group: article, discussion, video, media\s*kind:video$/,
      /^is:\s*starred, archived, unfiled, broken, moved\s*is:starred$/,
      /^has:\s*text, notes, tags, details\s*has:notes$/,
      /^before:\s*saved before a day, month, or year\s*before:2026-11$/,
      /^after:\s*saved since, or 7d, 2w, 3m, 1y ago\s*after:2w$/,
      /^on:\s*saved in a day, month, or year\s*on:2026-11-27$/,
      /^changed:\s*changed since\s*changed:7d$/,
      /^by:\s*author or handle\s*by:@maraokafor$/,
      /^price:\s*a product's price\s*price:<50$/,
      /^rating:\s*a rating out of 5\s*rating:>4\.5$/,
    ]);
    await expect(manager.getByText("Plain words search titles, notes, and page text.")).toBeVisible();
    await expect(manager.getByText("-tag:done leaves out")).toBeVisible();
    await expect(manager.getByText("a OR b either")).toBeVisible();
    await expect(manager.getByText('"two words" a phrase')).toBeVisible();
    await expect(manager.getByText("(a OR b) c groups")).toBeVisible();
    await expect(manager.locator(".key-footer")).toContainText("Move");
    await expect(manager.locator(".key-footer")).toContainText("Add");
    await expect(manager.locator(".key-footer")).toContainText("Close");
    await manager.keyboard.press("Escape");
    await expect(keys).toBeHidden();
    await expect(field).toBeFocused();
    await expect(manager.getByRole("button", { name: "Search syntax" })).toHaveCount(0);

    await manager.keyboard.press("Alt+ArrowDown");
    await expect(keys.getByRole("option")).toHaveCount(14);
    await manager.keyboard.press("Escape");
    await expect(keys).toBeHidden();

    await field.fill("soup");
    await expect.poll(() => titles(manager)).toEqual(["Lentil soup"]);
    const button = manager.getByRole("button", { name: "Filter keys" });
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await button.click();
    await expect(keys.getByRole("option")).toHaveCount(14);
    await expect(button).toHaveAttribute("aria-expanded", "true");
    await expect(field).toBeFocused();
    await keys.getByRole("option", { name: /^tag:/ }).click();
    await expect(field).toHaveValue("soup tag:");
    await expect(manager.getByRole("listbox", { name: "Suggestions" })).toBeVisible();
  });
});

test.describe("saved searches", () => {
  test("the list's heading keeps its name on the first row and wraps its actions, and the field's Update and Save as new stay reachable, at every width", async ({ openManager, withStore, extensionPage }) => {
    const library = await seed(withStore);
    await extensionPage.evaluate((id) => chrome.runtime.sendMessage({ type: "saveSearch", name: "Recipes", query: "tag:recipe", view: { type: "collection", id } }), library.collections["cooking"]);
    const manager = await openManager();
    await item(manager, "Recipes").click();
    const suggestions = manager.getByRole("listbox", { name: "Suggestions" });
    for (const width of [390, 600, 800, 1280]) {
      await manager.setViewportSize({ width, height: 800 });
      await search(manager, "-tag:baking", ["Lentil soup"]);
      await expect(manager.locator(".view-heading .badge", { hasText: "Edited" })).toBeVisible();
      for (const name of ["Update", "Save as new"]) {
        const button = manager.getByRole("button", { name, exact: true });
        await expect(button).toBeVisible();
        expect(await button.evaluate(hitsItself), `${name} at ${width} px`).toBe(true);
      }
      await expect(suggestions).toBeHidden();
      await searchField(manager).fill("-tag:bak");
      await expect(suggestions).toBeVisible();
      expect(await manager.getByRole("button", { name: "Update", exact: true }).evaluate(hitsItself), `${width} px`).toBe(true);
      await suggestions.getByRole("option").first().dispatchEvent("click");
      await expect(searchField(manager)).toHaveValue("-tag:bak");
      await searchField(manager).press("Escape");
      await expect(suggestions).toBeHidden();
      const layout = await manager.evaluate(() => {
        const heading = document.querySelector(".view-heading") as HTMLElement;
        const name = (heading.querySelector("h2") as HTMLElement).getBoundingClientRect();
        const actions = [...heading.querySelectorAll<HTMLElement>(".actions button")].map((button) => {
          const box = button.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return { label: button.textContent, top: box.top, right: box.right, reached: hit !== null && button.contains(hit) };
        });
        const right = heading.getBoundingClientRect().right - parseFloat(getComputedStyle(heading).paddingRight);
        return { scroll: document.documentElement.scrollWidth - document.documentElement.clientWidth, name: name.top, actions, right };
      });
      expect(layout.scroll, `${width} px`).toBe(0);
      expect(layout.actions.filter((action) => !action.reached).map((action) => action.label), `${width} px`).toEqual([]);
      expect(Math.min(...layout.actions.map((action) => action.top)), `${width} px`).toBeGreaterThanOrEqual(layout.name - 8);
      const last = layout.actions.at(-1) as (typeof layout.actions)[number];
      expect(Math.abs(last.right - layout.right), `${width} px`).toBeLessThan(2);
      await searchField(manager).fill("");
    }
  });

  test("save, narrow, update, save as new, rename, delete, and undo, with the address and the sidebar following", async ({ openManager, withStore, extensionPage, context, extensionId }) => {
    const library = await seed(withStore);
    const stored = () => withStore(async (store) => (await store.filters()).filter((record) => !record.deleted).map(({ name, query, view }) => ({ name, query, view })), null);
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await expect(manager.getByRole("tree", { name: "Saved searches" })).toBeHidden();

    await item(manager, "Cooking").click();
    await search(manager, "tag:recipe", ["Lentil soup", "Sourdough bread"]);
    await manager.getByRole("button", { name: "Save search" }).click();
    const dialog = manager.getByRole("dialog");
    await dialog.getByLabel("Name").fill("Recipes");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
    await expect(item(manager, "Recipes")).toHaveAttribute("aria-selected", "true");
    await expect(item(manager, "Recipes").locator(".count")).toHaveText("2");
    await expect(manager.getByRole("heading", { level: 2, name: "Recipes" })).toBeVisible();
    await expect(searchField(manager)).toHaveValue("");
    expect(param(manager, "view")).toBe("saved");
    const recipes = param(manager, "f") as string;
    expect(param(manager, "q")).toBeNull();
    expect(await stored()).toEqual([{ name: "Recipes", query: "tag:recipe", view: { type: "collection", id: library.collections["cooking"] } }]);
    await expect.poll(() => titles(manager)).toEqual(["Lentil soup", "Sourdough bread"]);

    await manager.reload();
    await expect(item(manager, "Recipes")).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => titles(manager)).toEqual(["Lentil soup", "Sourdough bread"]);

    await search(manager, "soup", ["Lentil soup"]);
    expect(param(manager, "f")).toBe(recipes);
    await manager.getByRole("button", { name: "Save as new" }).click();
    await dialog.getByLabel("Name").fill("recipes");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByText("Another saved search has this name.")).toBeVisible();
    await dialog.getByLabel("Name").fill("Soups");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(item(manager, "Soups")).toHaveAttribute("aria-selected", "true");
    const soups = param(manager, "f") as string;
    expect(soups).not.toBe(recipes);
    expect((await stored()).find((search) => search.name === "Soups")).toEqual({ name: "Soups", query: "tag:recipe soup", view: { type: "collection", id: library.collections["cooking"] } });
    await expect.poll(() => titles(manager)).toEqual(["Lentil soup"]);

    await manager.goBack();
    await expect(item(manager, "Recipes")).toHaveAttribute("aria-selected", "true");
    await expect(searchField(manager)).toHaveValue("soup");
    await manager.goBack();
    await expect(searchField(manager)).toHaveValue("");
    await expect.poll(() => titles(manager)).toEqual(["Lentil soup", "Sourdough bread"]);
    await manager.goForward();
    await manager.goForward();
    await expect(item(manager, "Soups")).toHaveAttribute("aria-selected", "true");
    expect(param(manager, "f")).toBe(soups);

    await item(manager, "Recipes").click();
    await search(manager, "-tag:baking", ["Lentil soup"]);
    await manager.getByRole("button", { name: "Update", exact: true }).click();
    await expect(searchField(manager)).toHaveValue("");
    await expect(item(manager, "Recipes").locator(".count")).toHaveText("1");
    await expect(manager.locator(".saved .token.fixed")).toHaveText(["tag:recipe", "-tag:baking"]);
    await expect(manager.getByText("Edited", { exact: true })).toHaveCount(0);
    expect((await stored()).find((search) => search.name === "Recipes")?.query).toBe("tag:recipe -tag:baking");
    expect(param(manager, "q")).toBeNull();

    await extensionPage.evaluate((id) => chrome.runtime.sendMessage({ type: "bulk", ids: [id], action: { type: "addTag", tag: "recipe" } }), library.bookmarks["Kitchen remodel"]);
    await item(manager, "All").click();
    await expect(item(manager, "Soups").locator(".count")).toHaveText("1");
    await expect(item(manager, "Recipes").locator(".count")).toHaveText("1");

    const other = await context.newPage();
    await other.goto(managerUrl(extensionId));
    await search(manager, "is:unfiled", ["Loose page"]);
    await manager.getByRole("button", { name: "Save search" }).click();
    await dialog.getByLabel("Name").fill("Loose ends");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(item(other, "Loose ends")).toBeVisible();
    await expect(item(other, "Loose ends").locator(".count")).toHaveText("1");
    await other.close();

    await item(manager, "Soups").click({ button: "right" });
    await manager.getByRole("menuitem", { name: "Rename…" }).click();
    await dialog.getByLabel("Name").fill("Soup night");
    await dialog.getByRole("button", { name: "Rename" }).click();
    await expect(item(manager, "Soup night")).toBeVisible();
    await expect(manager.locator(".toast-text")).toHaveText("Renamed the saved search “Soups” to “Soup night”");

    await item(manager, "Soup night").click();
    await item(manager, "Soup night").click({ button: "right" });
    await manager.getByRole("menuitem", { name: "Delete…" }).click();
    await dialog.getByRole("button", { name: "Delete" }).click();
    await expect(item(manager, "Soup night")).toBeHidden();
    await expect(item(manager, "All")).toHaveAttribute("aria-selected", "true");
    expect(param(manager, "view")).toBeNull();
    await manager.getByRole("button", { name: "Undo" }).click();
    await expect(item(manager, "Soup night")).toBeVisible();

    await item(manager, "History").click();
    for (const text of ["Saved the search “Recipes”.", "Edited the saved search “Recipes”.", "Deleted the saved search “Soup night”."]) {
      await expect(manager.getByText(text, { exact: true }).first()).toBeVisible();
    }

    await manager.goto(managerUrl(extensionId, "?view=saved&f=0190d4a5-0000-7000-8000-000000000000"));
    await expect(manager.getByText("Saved search not found.")).toBeVisible();
    await expect(manager.getByRole("heading", { level: 2, name: "Saved search not found" })).toBeVisible();
  });

  test("bulk actions in a saved search change only what its base view lists and its query matches, as its summary counts", async ({ withStore, extensionPage, storedBookmarks }) => {
    const library = await seed(withStore);
    const send = <T>(message: unknown) => extensionPage.evaluate((message) => chrome.runtime.sendMessage(message), message) as Promise<{ ok: true; result: T }>;
    const saved = await send<{ id: string }>({ type: "saveSearch", name: "Cooking", query: "", view: { type: "collection", id: library.collections["cooking"] } });
    const ids = Object.values(library.bookmarks);
    const result = await send<{ changed: number }>({ type: "bulk", ids, action: { type: "addTag", tag: "kitchen" }, view: { type: "saved", id: saved.result.id } });
    expect(result.result.changed).toBe(2);

    const recipes = await send<{ id: string }>({ type: "saveSearch", name: "Recipes", query: "tag:recipe", view: { type: "all" } });
    const view = { type: "saved", id: recipes.result.id };
    const outside = [library.bookmarks["Kitchen remodel"], library.bookmarks["Loose page"]];
    expect((await send<{ ids: string[] }>({ type: "summary", ids: outside, view })).result.ids).toEqual([]);
    expect((await send<{ changed: number }>({ type: "bulk", ids: outside, action: { type: "archive" }, view })).result.changed).toBe(0);
    const words = await send<{ id: string }>({ type: "saveSearch", name: "Starter", query: "start", view: { type: "all" } });
    const bread = [library.bookmarks["Sourdough bread"]];
    expect((await send<{ ids: string[] }>({ type: "summary", ids: bread, view: { type: "saved", id: words.result.id } })).result.ids).toEqual([]);
    expect((await send<{ changed: number }>({ type: "bulk", ids: bread, action: { type: "archive" }, view: { type: "saved", id: words.result.id } })).result.changed).toBe(0);
    expect((await storedBookmarks()).filter((bookmark) => bookmark.archived).map((bookmark) => bookmark.title)).toEqual(["Old roadmap"]);
    const listed = [library.bookmarks["Lentil soup"], library.bookmarks["Kitchen remodel"]];
    expect((await send<{ ids: string[] }>({ type: "summary", ids: listed, view })).result.ids).toEqual([library.bookmarks["Lentil soup"]]);
    expect((await send<{ changed: number }>({ type: "bulk", ids: listed, action: { type: "archive" }, view })).result.changed).toBe(1);
    const archived = await send<{ id: string }>({ type: "saveSearch", name: "Old", query: "is:archived", view: { type: "all" } });
    expect((await send<{ changed: number }>({ type: "bulk", ids, action: { type: "unarchive" }, view: { type: "saved", id: archived.result.id } })).result.changed).toBe(2);
  });

  test("a saved search's words match whole words, so Update keeps the list it showed", async ({ openManager, withStore, extensionPage }) => {
    await seed(withStore);
    await withStore(
      async (store) => {
        await store.apply(
          ["Ryegrass notes", "Rye bread notes"].map((title, i) => ({ kind: "bookmark" as const, type: "create" as const, id: store.newId(), set: { address: `https://notes.example.net/${i}`, title } })),
          { actor: { type: "user" } },
        );
      },
      null,
    );
    const saved = await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "saveSearch", name: "Rye", query: "rye", view: { type: "all" } }));
    const manager = await openManager();
    await item(manager, "Rye").click();
    await expect.poll(() => titles(manager)).toEqual(["Rye bread notes", "Sourdough bread"]);
    await expect(item(manager, "Rye").locator(".count")).toHaveText("2");
    await search(manager, "notes", ["Rye bread notes"]);
    await manager.getByRole("button", { name: "Update", exact: true }).click();
    await expect(searchField(manager)).toHaveValue("");
    await expect.poll(() => titles(manager)).toEqual(["Rye bread notes"]);
    await expect(item(manager, "Rye").locator(".count")).toHaveText("1");
    expect(saved).toMatchObject({ ok: true });
  });

  test("a saved search whose collection is gone or whose tag no bookmark has says so, and saves again on All bookmarks", async ({ openManager, withStore, extensionPage }) => {
    const library = await seed(withStore);
    const send = (message: unknown) => extensionPage.evaluate((message) => chrome.runtime.sendMessage(message), message);
    await send({ type: "saveSearch", name: "Cooked soup", query: "soup", view: { type: "collection", id: library.collections["cooking"] } });
    await send({ type: "saveSearch", name: "Baked", query: "bread", view: { type: "tag", tag: "baking" } });
    const manager = await openManager();
    await item(manager, "Cooked soup").click();
    await expect.poll(() => titles(manager)).toEqual(["Lentil soup"]);
    const note = manager.getByText("The collection this search was saved in no longer exists.");
    await expect(note).toBeHidden();
    await send({ type: "deleteCollection", id: library.collections["cooking"] });
    await expect(note).toBeVisible();
    await expect(item(manager, "Cooked soup").locator(".count")).toHaveText("0");
    await expect.poll(() => titles(manager)).toEqual([]);
    await manager.getByRole("button", { name: "Make it search all bookmarks" }).click();
    await expect(note).toBeHidden();
    await expect.poll(() => titles(manager)).toEqual(["Lentil soup"]);
    await expect(item(manager, "Cooked soup").locator(".count")).toHaveText("1");
    const stored = await withStore(async (store) => (await store.filters()).map(({ name, view }) => ({ name, view })), null);
    expect(stored.find((search) => search.name === "Cooked soup")?.view).toEqual({ type: "all" });

    await item(manager, "Baked").click();
    await expect.poll(() => titles(manager)).toEqual(["Sourdough bread"]);
    await send({ type: "renameTag", from: "baking", to: "bakes" });
    await expect(manager.getByText("This search was saved in the tag “baking”, but no bookmarks have that tag now.")).toBeVisible();
    await expect(item(manager, "Baked").locator(".count")).toHaveText("0");
  });
});

test.describe("the summary", () => {
  test("counts the list by tag, site, and month, and a click adds the filter", async ({ openManager, withStore }) => {
    await seed(withStore);
    await withStore(
      async (store) => {
        const pages = [
          ["Port page", "https://example.com:8080/port"],
          ["Dotted docs", "https://docs.example.com./guide"],
        ];
        await store.apply(
          pages.map(([title, address]) => ({ kind: "bookmark" as const, type: "create" as const, id: store.newId(), set: { address: address as string, title: title as string } })),
          { actor: { type: "user" } },
        );
      },
      null,
    );
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(7);
    await listMenu(manager, "Summary");
    const summary = manager.getByRole("region", { name: "Summary" });
    await expect(summary.getByRole("button", { name: "recipe" })).toBeVisible();
    await expect(summary.getByRole("button", { name: "github.com" })).toBeVisible();
    await expect(summary.getByText("Saved per month")).toBeVisible();
    const site = summary.getByRole("listitem").filter({ has: manager.getByRole("button", { name: "example.com", exact: true }) });
    await expect(site.locator(".count")).toHaveText("5");
    await site.getByRole("button").click();
    await expect.poll(() => tokens(manager)).toEqual(["site:example.com"]);
    expect(param(manager, "q")).toBe("site:example.com");
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await expect(manager.getByRole("status")).toHaveText("5 of 7");
    await search(manager, "site:docs.example.com", ["Dotted docs"]);
    await search(manager, "", ["Dotted docs", "Port page", "Loose page", "Lentil soup", "Sourdough bread", "Kitchen remodel", "Project plan"]);
    await summary.getByRole("button", { name: "recipe" }).click();
    await expect.poll(() => tokens(manager)).toEqual(["tag:recipe"]);
    await expect.poll(() => titles(manager)).toEqual(["Lentil soup", "Sourdough bread"]);
    await expect(summary.getByRole("button", { name: "github.com" })).toBeHidden();
    await summary.getByRole("button", { name: "news.example.com" }).click();
    await expect.poll(() => tokens(manager)).toEqual(["tag:recipe", "site:news.example.com"]);
    expect(param(manager, "q")).toBe("tag:recipe site:news.example.com");
    await expect.poll(() => titles(manager)).toEqual(["Lentil soup"]);
  });
});

test.describe("the summary in Los Angeles", () => {
  test.use({ timezone: "America/Los_Angeles" });

  test("counts saves by local month, as on: lists them, and a month's click adds it", async ({ openManager, withStore, serviceWorker }) => {
    // 2024-12-31 23:30, 2025-01-31 23:59, and 2025-02-01 00:00 in Los Angeles, which is UTC-8 then.
    const saves: [string, number][] = [
      ["New Year's Eve", Date.UTC(2025, 0, 1, 7, 30)],
      ["End of January", Date.UTC(2025, 1, 1, 7, 59)],
      ["Start of February", Date.UTC(2025, 1, 1, 8, 0)],
    ];
    await withStore(
      async (store, saves) => {
        await store.apply(
          saves.map(([title, createdAt], i) => ({ kind: "bookmark" as const, type: "create" as const, id: store.newId(), createdAt, set: { address: `https://example.com/${i}`, title } })),
          { actor: { type: "user" } },
        );
      },
      saves,
    );
    const manager = await openManager();
    const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect([await manager.evaluate(zone), await serviceWorker.evaluate(zone)]).toEqual(["America/Los_Angeles", "America/Los_Angeles"]);
    await expect.poll(() => titles(manager)).toHaveLength(3);
    await listMenu(manager, "Summary");
    const months = manager.getByRole("region", { name: "Summary" }).locator(".months li");
    await expect(months).toHaveText([/^Dec 2024\s*1$/, /^Jan 2025\s*1$/, /^Feb 2025\s*1$/]);
    await months.nth(1).getByRole("button").click();
    await expect.poll(() => tokens(manager)).toEqual(["on:2025-01"]);
    await expect.poll(() => titles(manager)).toEqual(["End of January"]);
    await search(manager, "on:2024-12", ["New Year's Eve"]);
  });
});

test.describe("search tokens", () => {
  test("a query from the address shows its leading filters as tokens, keeps the address as it was, and lists what typing it lists", async ({ openManager, withStore, extensionId }) => {
    await seed(withStore);
    const manager = await openManager();
    await expect.poll(() => titles(manager)).toHaveLength(5);
    const queries: [query: string, shown: string[], typed: string][] = [
      ['tag:"recipe" -tag:baking soup', ['tag:"recipe"', "-tag:baking"], "soup"],
      ['in:"Work/Projects" ', ['in:"Work/Projects"'], ""],
      ["in:Home/Projects  kitch", ["in:Home/Projects"], "kitch"],
      ["collection:work\tis:archived", ["collection:work", "is:archived"], ""],
      ["tag:recipe OR tag:home", [], "tag:recipe OR tag:home"],
      ["tag:recipe (tag:baking OR rye)", ["tag:recipe"], "(tag:baking OR rye)"],
      ["foo:bar tag:recipe", [], "foo:bar tag:recipe"],
      ['tag:"say \\"hi\\"" -soup', ['tag:"say \\"hi\\""'], "-soup"],
      ["tag:recipe   ", ["tag:recipe"], ""],
      ["tag:שלום -קריאה café", ["tag:שלום"], "-קריאה café"],
      ["-is:archived tag:recipe -", ["-is:archived", "tag:recipe"], "-"],
    ];
    for (const [query, shown, typed] of queries) {
      await manager.goto(managerUrl(extensionId, `?q=${encodeURIComponent(query)}`));
      await expect.poll(() => tokens(manager), query).toEqual(shown);
      await expect(searchField(manager)).toHaveValue(typed);
      expect(param(manager, "q"), query).toBe(query);
      await expect.poll(() => manager.evaluate(() => document.querySelector(".list")?.getAttribute("aria-busy"))).toBe("false");
      const listed = await titles(manager);
      await manager.goto(managerUrl(extensionId));
      await expect.poll(() => titles(manager)).toHaveLength(5);
      await searchField(manager).fill(query);
      await expect.poll(() => titles(manager), query).toEqual(listed);
      expect(param(manager, "q"), query).toBe(query);
      await searchField(manager).blur();
      await expect.poll(() => tokens(manager), query).toEqual(shown);
      expect(param(manager, "q"), query).toBe(query);
    }
  });

  test("tokens come from a space, a paste, or a suggestion, and the keyboard moves into, edits, and removes them, with the address following", async ({ openManager, withStore }) => {
    await seed(withStore);
    const manager = await openManager();
    const field = searchField(manager);
    await expect.poll(() => titles(manager)).toHaveLength(5);
    await field.focus();

    await manager.keyboard.type("tag:recipe");
    await expect.poll(() => tokens(manager)).toEqual([]);
    await manager.keyboard.type(" -tag:baking");
    await expect.poll(() => tokens(manager)).toEqual(["tag:recipe"]);
    await expect(field).toHaveValue("-tag:baking");
    await manager.keyboard.type(" ");
    await expect.poll(() => tokens(manager)).toEqual(["tag:recipe", "-tag:baking"]);
    await expect(field).toHaveValue("");
    expect(param(manager, "q")).toBe("tag:recipe -tag:baking ");
    await expect.poll(() => titles(manager)).toEqual(["Lentil soup"]);

    await manager.keyboard.press("Backspace");
    await expect(manager.getByRole("button", { name: "Edit filter -tag:baking" })).toBeFocused();
    await manager.keyboard.press("ArrowLeft");
    await expect(manager.getByRole("button", { name: "Edit filter tag:recipe" })).toBeFocused();
    await manager.keyboard.press("ArrowRight");
    await manager.keyboard.press("Backspace");
    await expect.poll(() => tokens(manager)).toEqual(["tag:recipe"]);
    expect(param(manager, "q")).toBe("tag:recipe");
    await expect.poll(() => titles(manager)).toEqual(["Lentil soup", "Sourdough bread"]);
    await expect(manager.getByRole("button", { name: "Edit filter tag:recipe" })).toBeFocused();

    await manager.keyboard.press("Enter");
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("tag:recipe");
    await expect.poll(() => tokens(manager)).toEqual([]);
    for (let i = 0; i < "recipe".length; i++) await manager.keyboard.press("Backspace");
    await manager.keyboard.type("home ");
    await expect.poll(() => tokens(manager)).toEqual(["tag:home"]);
    expect(param(manager, "q")).toBe("tag:home ");
    await expect.poll(() => titles(manager)).toEqual(["Kitchen remodel"]);

    await clear(manager);
    await field.evaluate((element, text) => {
      const data = new DataTransfer();
      data.setData("text/plain", text);
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, "tag:recipe\n-soup");
    await expect.poll(() => tokens(manager)).toEqual(["tag:recipe"]);
    await expect(field).toHaveValue("-soup");
    expect(param(manager, "q")).toBe("tag:recipe -soup");
    await expect.poll(() => titles(manager)).toEqual(["Sourdough bread"]);

    await manager.keyboard.press("Enter");
    await manager.getByRole("button", { name: "Remove filter tag:recipe" }).click();
    await expect.poll(() => tokens(manager)).toEqual([]);
    expect(param(manager, "q")).toBe("-soup");
    await manager.goBack();
    await expect.poll(() => tokens(manager)).toEqual(["tag:recipe"]);
    await expect(field).toHaveValue("-soup");
    expect(param(manager, "q")).toBe("tag:recipe -soup");
    await manager.goForward();
    await expect.poll(() => tokens(manager)).toEqual([]);
    await expect(field).toHaveValue("-soup");

    await clear(manager);
    await field.fill("tag:recipe ");
    const cdp = await manager.context().newCDPSession(manager);
    await cdp.send("Input.imeSetComposition", { text: " に", selectionStart: 2, selectionEnd: 2 });
    await expect(field).toHaveValue("tag:recipe  に");
    await expect.poll(() => tokens(manager)).toEqual([]);
    await cdp.send("Input.insertText", { text: " 日本" });
    await expect(field).toHaveValue("tag:recipe  日本");
    expect(param(manager, "q")).toBe("tag:recipe  日本");
    await field.blur();
    await expect.poll(() => tokens(manager)).toEqual(["tag:recipe"]);
    await expect(field).toHaveValue("日本");
    expect(param(manager, "q")).toBe("tag:recipe  日本");
  });

  test("/ and Ctrl+A select the whole query, tokens included: typing replaces it, Backspace clears it, and arrows or a click end the selection", async ({ openManager, withStore, extensionId }) => {
    await seed(withStore);
    const manager = await openManager();
    const field = searchField(manager);
    const query = "tag:recipe -soup";
    const open = async () => {
      await manager.goto(managerUrl(extensionId, `?q=${encodeURIComponent(query)}`));
      await expect.poll(() => tokens(manager)).toEqual(["tag:recipe"]);
      await expect(field).toHaveValue("-soup");
      await expect.poll(() => titles(manager)).toEqual(["Sourdough bread"]);
    };
    const selected = () =>
      field.evaluate((input: HTMLInputElement) => {
        const probe = document.createElement("span");
        probe.style.color = "var(--accent-strong)";
        document.body.append(probe);
        const accent = getComputedStyle(probe).color;
        probe.remove();
        const token = document.querySelector(".token:not(.fixed)");
        const all = input.selectionStart === 0 && input.selectionEnd === input.value.length;
        return token !== null && getComputedStyle(token).backgroundColor === accent && all;
      });

    await open();
    await manager.getByRole("grid").focus();
    await manager.keyboard.press("/");
    await expect(field).toBeFocused();
    await expect.poll(selected).toBe(true);
    await manager.keyboard.type("kite");
    await expect.poll(() => tokens(manager)).toEqual([]);
    await expect(field).toHaveValue("kite");
    expect(param(manager, "q")).toBe("kite");

    await open();
    await manager.getByRole("grid").focus();
    await manager.keyboard.press("/");
    await manager.keyboard.press("Backspace");
    await expect.poll(() => tokens(manager)).toEqual([]);
    await expect(field).toHaveValue("");
    expect(param(manager, "q")).toBeNull();
    await expect.poll(() => titles(manager)).toHaveLength(5);

    await open();
    await field.click();
    await manager.keyboard.press("ControlOrMeta+a");
    await expect.poll(selected).toBe(true);
    const copied = await field.evaluate((input) => {
      const data = new DataTransfer();
      input.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
      return data.getData("text/plain");
    });
    expect(copied).toBe(query);

    await manager.keyboard.press("ArrowLeft");
    await expect.poll(selected).toBe(false);
    await expect.poll(() => tokens(manager)).toEqual(["tag:recipe"]);
    await expect(field).toHaveValue("-soup");
    expect(await field.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd])).toEqual([0, 0]);
    expect(param(manager, "q")).toBe(query);

    await manager.keyboard.press("ControlOrMeta+a");
    await expect.poll(selected).toBe(true);
    await field.click();
    await expect.poll(selected).toBe(false);
    await field.press("End");
    await manager.keyboard.type(" rye");
    await expect.poll(() => tokens(manager)).toEqual(["tag:recipe"]);
    await expect(field).toHaveValue("-soup rye");
    expect(param(manager, "q")).toBe(`${query} rye`);
  });
});
