import type { BookmarkDetails, Id } from "@bkmrk/core";
import type { BrowserContext, Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { databaseRows, expect, expectSaved, holdWrites, listMenu, releaseWrites, SAVED_BEFORE, test } from "./fixtures.ts";
import { DETAILS_BUDGET_MS } from "../lib/page-details.ts";
import { seedLibrary, type WithStore } from "./library.ts";

interface ExtensionApi {
  contextMenus: { onClicked: { dispatch(info: Record<string, unknown>, tab: unknown): void } };
  tabs: { get(id: number): Promise<unknown>; query(info: object): Promise<{ id: number }[]> };
}

interface DetailsRow {
  id: string;
  details: Record<string, unknown>;
}

async function storedDetails(extensionPage: Page): Promise<DetailsRow[]> {
  return ((await databaseRows(extensionPage))["details"] ?? []) as DetailsRow[];
}

async function save(context: BrowserContext, openPopup: (page: Page) => Promise<Page>, address: string): Promise<{ page: Page; popup: Page }> {
  const page = await context.newPage();
  await page.goto(address);
  const popup = await openPopup(page);
  await expectSaved(popup);
  return { page, popup };
}

function searchField(manager: Page) {
  return manager.getByRole("combobox", { name: "Search bookmarks" });
}

function titles(manager: Page) {
  return manager.getByRole("row").locator(".title");
}

async function clipboard(web: Page): Promise<string> {
  await web.bringToFront();
  return web.evaluate(() => navigator.clipboard.readText());
}

async function search(manager: Page, query: string, expected: string[]): Promise<void> {
  await searchField(manager).fill(query);
  await expect(titles(manager)).toHaveText(expected);
}

test("a saved recipe shows its details in the popup, the list, the detail pane, and the reader", async ({
  context,
  extensionPage,
  openManager,
  openPopup,
  pageServer,
}) => {
  // The page server counts requests across the worker's tests, so each test asks with its own query.
  const address = pageServer.url("details/recipe-jsonld.html?shown");
  const { popup } = await save(context, openPopup, address);
  await expect(popup.getByText("Recipe · 45 min", { exact: true })).toBeVisible();
  expect(pageServer.requests("details/recipe-jsonld.html?shown")).toBe(1);
  const [row] = await storedDetails(extensionPage);
  expect(row?.details).toMatchObject({ type: "recipe", name: "Weeknight Dal", yield: "4 servings", total: { minutes: 45 }, authors: ["Priya Rao"] });
  await popup.close();

  const manager = await openManager();
  const listed = manager.getByRole("row", { name: /Weeknight Dal/ });
  await expect(listed.locator(".detail")).toHaveText("45 min");
  await expect(listed.locator(".detail")).toHaveAttribute("title", "Recipe · 45 min");
  await listed.click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const recipe = pane.getByRole("region", { name: "Recipe" });
  await expect(recipe.getByText("Prep 10 min · Cook 35 min · Total 45 min", { exact: true })).toBeVisible();
  await expect(recipe.locator("strong", { hasText: "Total 45 min" })).toBeVisible();
  await expect(recipe.getByText("Serves 4 · ★ 4.8 of 5 · 212 ratings", { exact: true })).toBeVisible();
  await expect(recipe.locator("ul li")).toHaveText(["1 cup red lentils", "3 cups water", "½ tsp turmeric", "2 cloves garlic, sliced", "1 tbsp ghee", "salt to taste"]);
  await expect(recipe.locator("ol li")).toHaveText([
    "Rinse the lentils until the water runs clear.",
    "Simmer the lentils with the water and turmeric for 25 minutes.",
    "Fry the garlic in the ghee and pour it over the dal.",
  ]);

  await pane.getByRole("link", { name: "Read" }).click();
  const reader = manager.locator(".reader header.recipe");
  await expect(reader.getByRole("heading", { name: "Weeknight Dal", level: 1 })).toBeVisible();
  await expect(reader.locator(".meta")).toHaveText("Recipe · 4.8 of 5 · 212 ratings");
  await expect(reader.locator(".facts dt")).toHaveText(["Prep", "Cook", "Total", "Serves"]);
  await expect(reader.locator(".facts dd")).toHaveText(["10 min", "35 min", "45 min", "4"]);
  await expect(reader.getByRole("heading", { level: 2 })).toHaveText(["Ingredients", "Steps"]);
  await expect(reader.locator("ul li")).toHaveCount(6);
  await expect(reader.locator("ol li")).toHaveCount(3);
  await expect(reader.getByRole("button", { name: "Export recipe" })).toHaveCount(0);
  expect(await reader.evaluate((section) => Boolean(section.compareDocumentPosition(section.ownerDocument.querySelector(".reader .text > p") as Node) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  expect(pageServer.requests("details/recipe-jsonld.html?shown")).toBe(1);
});

test("an article and a product show their facts in the popup, the list, and the reader", async ({ context, openManager, openPopup, pageServer }) => {
  const article = await save(context, openPopup, pageServer.url("details/article-jsonld.html"));
  await expect(article.popup.getByText("Article · Jane Doe", { exact: true })).toBeVisible();
  await article.popup.close();
  const product = await save(context, openPopup, pageServer.url("details/product-jsonld.html"));
  await expect(product.popup.getByText("Product · $49.99", { exact: true })).toBeVisible();
  await product.popup.close();

  const manager = await openManager();
  await expect(manager.getByRole("row", { name: /Acme Kettle/ }).locator(".detail")).toHaveText("$49.99");
  await expect(manager.getByRole("row", { name: /Acme Kettle/ }).locator(".detail")).toHaveAttribute("title", "Product · $49.99");
  await manager.getByRole("row", { name: /City Votes/ }).click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const details = pane.getByRole("region", { name: "Article" });
  await expect(details.getByText(/^Jane Doe, Omar Haddad · The Daily Example · Nov 2, \d{4} · \d+ min read$/)).toBeVisible();
  await expect(pane.getByRole("region", { name: "Page text" }).getByRole("heading", { name: /^Page text · \d+ words?$/ })).toBeVisible();
  await expect(details.getByText("The council approved the plan 7 to 2 after a six-hour meeting.")).toHaveCount(0);
  await pane.getByRole("link", { name: "Read" }).click();
  await expect(manager.locator(".reader header .meta")).toHaveText(/^Jane Doe, Omar Haddad · Nov 2, \d{4} · \d+ words? · \d+ min read$/);
  await expect(manager.locator(".reader header .meta b")).toHaveText("Jane Doe, Omar Haddad");
});

test("Update from page reads a new price and keeps the one before, and Remove details removes the details", async ({ context, extensionPage, openManager, openPopup, pageServer }) => {
  const { page, popup } = await save(context, openPopup, pageServer.url("details/product-jsonld.html"));
  await expect(popup.getByText("Product · $49.99", { exact: true })).toBeVisible();
  await popup.close();
  await page.evaluate(() => {
    const script = document.querySelector('script[type="application/ld+json"]') as HTMLScriptElement;
    script.textContent = script.text.replace('"price": 49.99', '"price": 39.99');
  });
  const again = await openPopup(page);
  await expect(again.getByRole("status")).toHaveText(SAVED_BEFORE);
  await again.getByRole("button", { name: "Update from page" }).click();
  await expect(again.getByText("Updated", { exact: true })).toBeVisible();
  await expect(again.getByText("Product · $39.99", { exact: true })).toBeVisible();
  await again.close();
  const [row] = await storedDetails(extensionPage);
  expect(row?.details).toMatchObject({ price: { text: "39.99", amount: 39.99 }, previousPrice: { text: "49.99", amount: 49.99, currency: "USD" } });

  const manager = await openManager();
  const listed = manager.getByRole("row", { name: /Acme Kettle/ });
  await expect(listed.locator(".detail")).toHaveText("$39.99");
  await expect(listed.locator(".detail")).toHaveAttribute("title", "Product · $39.99");
  await listed.click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const product = pane.getByRole("region", { name: "Product" });
  await expect(product.locator(".price")).toHaveText("$39.99");
  await expect(product.getByText("In stock", { exact: true })).toBeVisible();
  await expect(product.getByText("Acme", { exact: true })).toBeVisible();
  await expect(product.getByText("4.6 of 5 · 1,289 ratings")).toBeVisible();
  await expect(product.getByText(/^Price read \w{3} \d{1,2}, was \$49\.99 on \w{3} \d{1,2}$/)).toBeVisible();

  await pane.getByRole("button", { name: "Remove details" }).click();
  await pane.getByRole("group", { name: "Remove details?" }).getByRole("button", { name: "Remove" }).click();
  await expect(product).toHaveCount(0);
  await expect(pane.getByRole("button", { name: "Remove details" })).toHaveCount(0);
  await expect(listed.locator(".detail")).toHaveCount(0);
  expect(await storedDetails(extensionPage)).toEqual([]);
  await search(manager, "type:product", []);
});

test("a page whose JSON-LD offer references itself 60 times saves with its text, details, and thumbnail, and holds its thread no longer than one with 6", async ({ context, extensionPage, openPopup, pageServer }) => {
  const longestGap = async (refs: number) => {
    const { page, popup } = await save(context, openPopup, pageServer.url(`details/hostile-fan.html?refs=${refs}`));
    await expect(popup.getByText("Product · $12.00", { exact: true })).toBeVisible();
    return await page.evaluate(() => (window as unknown as { longestGap: number }).longestGap);
  };
  // Six references cost a read that follows every one little; sixty cost it N^4 steps.
  const few = await longestGap(6);
  const many = await longestGap(60);
  const rows = await storedDetails(extensionPage);
  expect(rows).toHaveLength(2);
  for (const row of rows) expect(row.details).toMatchObject({ type: "product", name: "Fan Lamp", price: { text: "12.00", amount: 12 } });
  await expect.poll(async () => ((await databaseRows(extensionPage))["images"] ?? []).filter((image) => (image as { thumbnail?: unknown }).thumbnail !== undefined).length, { timeout: 15_000 }).toBe(2);
  // The small page's reads set the longest task allowed, since that depends on the machine. The details read has its own budget.
  expect(many).toBeLessThan(4 * Math.max(few, DETAILS_BUDGET_MS));
});

test("a news page with a product snippet saves as an article, and a category page of products and a page of two recipes save no details", async ({ context, extensionPage, openPopup, pageServer }) => {
  const news = await save(context, openPopup, pageServer.url("details/type-news-product.html"));
  await expect(news.popup.getByText("Article · Rita Reporter", { exact: true })).toBeVisible();
  await news.popup.close();
  for (const file of ["type-category", "type-category-microdata", "type-two-recipes"]) await (await save(context, openPopup, pageServer.url(`details/${file}.html`))).popup.close();
  await expect.poll(async () => ((await databaseRows(extensionPage))["bookmarks"] ?? []).length).toBe(4);
  expect((await storedDetails(extensionPage)).map((row) => row.details["type"])).toEqual(["article"]);
});

test("Save link stores no details, and Update from page on the link's page reads them", async ({ context, extensionPage, openPopup, pageServer, serviceWorker }) => {
  const from = await context.newPage();
  await from.goto(pageServer.url("article.html"));
  const link = pageServer.url("details/recipe-jsonld.html?link");
  await from.bringToFront();
  await serviceWorker.evaluate(
    async ({ link, pageUrl }) => {
      const chrome = (globalThis as unknown as { chrome: ExtensionApi }).chrome;
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (tab === undefined) throw new Error("no tab is active");
      chrome.contextMenus.onClicked.dispatch({ editable: false, frameId: 0, menuItemId: "save-link", linkUrl: link, pageUrl }, await chrome.tabs.get(tab.id));
    },
    { link, pageUrl: from.url() },
  );
  await expect.poll(async () => ((await databaseRows(extensionPage))["bookmarks"] ?? []).length).toBe(1);
  expect(await storedDetails(extensionPage)).toEqual([]);
  expect(pageServer.requests("details/recipe-jsonld.html?link")).toBe(0);

  const page = await context.newPage();
  await page.goto(link);
  const popup = await openPopup(page);
  await expect(popup.getByRole("status")).toHaveText(SAVED_BEFORE);
  await expect(popup.getByText("Recipe ·")).toHaveCount(0);
  await popup.getByRole("button", { name: "Update from page" }).click();
  await expect(popup.getByText("Recipe · 45 min", { exact: true })).toBeVisible();
  expect((await storedDetails(extensionPage)).map((row) => row.details["name"])).toEqual(["Weeknight Dal"]);
});

test("searches find bookmarks by type, price, rating, and the words of ingredients, authors, and brands; Summary and the palette go to each type", async ({
  context,
  openManager,
  openPopup,
  pageServer,
}) => {
  for (const file of ["recipe-jsonld", "product-jsonld", "product-aggregate", "article-jsonld"]) await (await save(context, openPopup, pageServer.url(`details/${file}.html`))).popup.close();
  const manager = await openManager();
  await expect(titles(manager)).toHaveCount(4);
  await search(manager, "type:recipe", ["Weeknight Dal"]);
  await search(manager, "type:product", ["Linen Shirt", "Acme Kettle"]);
  await search(manager, "-type:product", ["City Votes on Bike Lanes", "Weeknight Dal"]);
  await search(manager, "has:details", ["City Votes on Bike Lanes", "Linen Shirt", "Acme Kettle", "Weeknight Dal"]);
  await search(manager, "price:<45", ["Linen Shirt"]);
  await search(manager, "price:>=45", ["Acme Kettle"]);
  await search(manager, "rating:>=4.7", ["Weeknight Dal"]);
  await search(manager, "turmeric", ["Weeknight Dal"]);
  await search(manager, "ghee", ["Weeknight Dal"]);
  await search(manager, "haddad", ["City Votes on Bike Lanes"]);
  await search(manager, "fieldhouse", ["Linen Shirt"]);

  await search(manager, "", ["City Votes on Bike Lanes", "Linen Shirt", "Acme Kettle", "Weeknight Dal"]);
  await listMenu(manager, "Summary");
  const summary = manager.getByRole("region", { name: "Summary" });
  const products = summary.getByRole("listitem").filter({ has: manager.getByRole("button", { name: "Product", exact: true }) });
  await expect(products.locator(".count")).toHaveText("2");
  await products.getByRole("button").click();
  await expect(manager.getByRole("button", { name: "Edit filter type:product" })).toBeVisible();
  await expect(searchField(manager)).toHaveValue("");
  await expect(titles(manager)).toHaveText(["Linen Shirt", "Acme Kettle"]);

  await searchField(manager).press("Escape");
  await manager.getByRole("row").first().click();
  await manager.keyboard.press("ControlOrMeta+k");
  const palette = manager.getByRole("dialog", { name: "Commands" });
  await palette.getByRole("combobox", { name: "Command" }).fill("go to recipes");
  await expect(palette.getByRole("option").first()).toHaveText(/^Recipes\s*type:recipe$/);
  await manager.keyboard.press("Enter");
  await expect(manager.getByRole("button", { name: "Edit filter type:recipe" })).toBeVisible();
  await expect(searchField(manager)).toHaveValue("");
  await expect(titles(manager)).toHaveText(["Weeknight Dal"]);
  await manager.keyboard.press("ControlOrMeta+k");
  await palette.getByRole("combobox", { name: "Command" }).fill("go to articles");
  await manager.keyboard.press("Enter");
  await expect(manager.getByRole("button", { name: "Edit filter type:article" })).toBeVisible();
  await expect(searchField(manager)).toHaveValue("");
  await expect(titles(manager)).toHaveText(["City Votes on Bike Lanes"]);

  await manager.getByRole("button", { name: "Cards" }).click();
  await searchField(manager).press("Escape");
  await expect(manager.getByRole("row", { name: /Linen Shirt/ }).locator(".price")).toHaveText("£39.00–£59.00");
});

test("kind: lists every type of a kind, and -kind: leaves them all out", async ({ openManager, withStore }) => {
  const bookmark = (title: string, age: number, details?: BookmarkDetails) => ({ address: `https://example.com/${title.toLowerCase()}`, title, age, ...(details !== undefined && { details }) });
  await seedLibrary(withStore, {
    bookmarks: [
      bookmark("Article", 1, { type: "article", headline: "Article", authors: ["Ana Ferro"] }),
      bookmark("Paper", 2, { type: "paper", title: "Paper", authors: ["Ana Ferro"], doi: "10.5555/kite" }),
      bookmark("Recipe", 3, { type: "recipe", name: "Recipe", ingredients: ["salt"] }),
      bookmark("Video", 4, { type: "video", channel: "Kites" }),
      bookmark("Movie", 5, { type: "movie", kind: "movie", directors: ["Ana Ferro"] }),
      bookmark("Podcast", 6, { type: "podcast", kind: "episode", show: "Kites" }),
      bookmark("Plain", 7),
    ],
  });
  const manager = await openManager();
  await expect(titles(manager)).toHaveCount(7);
  await search(manager, "type:article", ["Article"]);
  await search(manager, "kind:article", ["Article", "Paper"]);
  await search(manager, "-kind:media", ["Article", "Paper", "Recipe", "Plain"]);
  await search(manager, "kind:article OR kind:video", ["Article", "Paper", "Video", "Movie"]);
});

test("a hostile page's details show as text within the caps, and addresses in them get no request", async ({ context, openManager, openPopup, pageServer }) => {
  for (const file of ["hostile-markup", "hostile-ingredients", "product-addresses"]) await (await save(context, openPopup, pageServer.url(`details/${file}.html`))).popup.close();
  const manager = await openManager();
  manager.on("dialog", (dialog) => {
    throw new Error(`a dialog opened: ${dialog.message()}`);
  });
  const pane = manager.getByRole("region", { name: "Bookmark" });

  await manager.getByRole("row", { name: /Script Text/ }).click();
  const article = pane.getByRole("region", { name: "Article" });
  await pane.getByRole("button", { name: "Remove saved text" }).click();
  await pane.getByRole("group", { name: "Remove saved text?" }).getByRole("button", { name: "Remove" }).click();
  await expect(article.locator(".description")).toHaveText("<b>bold</b> and a link");
  await expect(article.locator("b, a, img, script")).toHaveCount(0);
  await expect(article.getByText("Real Name")).toBeVisible();
  await expect(article).not.toContainText("javascript:");

  await manager.getByRole("row", { name: /Ten Thousand Ingredients/ }).click();
  const recipe = pane.getByRole("region", { name: "Recipe" });
  await expect(recipe.locator("ul li")).toHaveCount(6);
  await expect(recipe.locator("ol li")).toHaveCount(3);
  await recipe.getByRole("button", { name: "Show all 100" }).first().click();
  await expect(recipe.locator("ul li")).toHaveCount(100);
  await expect(recipe.locator("ul li").first()).toHaveText("1 g ingredient number 1");
  await recipe.getByRole("button", { name: "Show all 100" }).click();
  await expect(recipe.locator("ol li")).toHaveCount(100);

  await manager.getByRole("row", { name: /Trail Lantern/ }).click();
  await expect(pane.getByRole("region", { name: "Product" }).locator(".price")).toHaveText("$24.00");
  for (const path of ["og-url", "id", "url", "image.png", "image-object.png", "content.png", "logo.png", "same-as", "brand-logo.png", "brand", "offer", "seller", "availability", "reviewer", "reviewer.png"]) {
    expect(pageServer.requests(`details/beacon/${path}`), path).toBe(0);
  }
});

test("cards show a post's text, a recipe's lines, a product's price, and an article's byline as text, clamped inside the card, and a hostile title turns nothing around", async ({ openManager, withStore }) => {
  const markup = '<img src="x" onerror="document.title = \'hit\'"><script>document.title = "hit"</script>';
  const priceMarkup = "<img src=x onerror=document.title=1>";
  const long = "W".repeat(3000);
  const address = "https://x.com/hostile/status/1";
  await seedLibrary(withStore, {
    bookmarks: [
      { address, title: "Post", age: 1, details: { type: "post", site: "x", author: { name: `${markup} ${long}`, handle: "hostile" }, text: `${markup}\n${long}\n${"line\n".repeat(40)}`, published: Date.now(), permalink: address } },
      { address: "https://cooking.example/hostile", title: `Recipe ${markup}`, age: 2, details: { type: "recipe", name: "Recipe", total: { text: markup }, yield: long, ingredients: [markup, long, "salt", "pepper"] } },
      { address: "https://shop.example/hostile", title: `Product ${long}`, age: 3, details: { type: "product", name: "Product", brand: markup, price: { text: priceMarkup, amount: 1 } } },
      { address: "https://news.example/hostile", title: "Article", age: 4, details: { type: "article", headline: "Article", authors: [`${markup}${long}`], wordCount: 500 } },
      { address: "https://pages.example/hostile", title: `\u202Eevil title ${long}`, age: 5 },
    ],
  });
  const manager = await openManager();
  manager.on("dialog", (dialog) => {
    throw new Error(`a dialog opened: ${dialog.message()}`);
  });
  await manager.getByRole("button", { name: "Cards" }).click();
  const cards = manager.locator(".viewport.cards [role=row]");
  await expect(cards).toHaveCount(5);
  await expect(manager.locator(".viewport.cards [role=row].pending")).toHaveCount(0);
  await expect(cards.filter({ hasText: "@hostile" }).locator(".words")).toContainText(markup);
  await expect(cards.filter({ hasText: "cooking.example" }).locator(".lines li").first()).toHaveText(markup);
  await expect(cards.filter({ hasText: "cooking.example" }).locator(".more-lines")).toHaveText("1 more");
  await expect(cards.filter({ hasText: "shop.example" }).locator(".price")).toHaveText(priceMarkup);
  await expect(cards.filter({ hasText: "news.example" }).locator(".facts")).toContainText(markup);
  await expect(manager.locator(".viewport.cards script, .viewport.cards img:not(.icon):not(.thumb img)")).toHaveCount(0);
  expect(await manager.title()).not.toBe("hit");
  const escapes = await cards.evaluateAll((rows) =>
    rows.flatMap((row) => {
      const box = (row.querySelector(".cell") as HTMLElement).getBoundingClientRect();
      return [...row.querySelectorAll(":scope .main *, :scope .foot *")].flatMap((element) => {
        const inner = element.getBoundingClientRect();
        const outside = inner.width > 0 && (inner.left < box.left - 0.5 || inner.right > box.right + 0.5 || inner.top < box.top - 0.5 || inner.bottom > box.bottom + 0.5);
        return outside ? [`${row.textContent?.slice(0, 30)}: ${element.className}`] : [];
      });
    }),
  );
  expect(escapes).toEqual([]);
  const page = cards.filter({ hasText: "pages.example" });
  const site = await page.locator(".foot .site").boundingBox();
  const date = await page.locator(".foot .date").boundingBox();
  expect((date?.x ?? 0) > (site?.x ?? 0)).toBe(true);
});

test("a card strikes through an earlier price only when it was higher, and leaves the stock to the pane", async ({ openManager, withStore }) => {
  const earlier = Date.now() - 20 * 86_400_000;
  await seedLibrary(withStore, {
    bookmarks: [
      { address: "https://shop.example/cheaper", title: "Cheaper now", age: 1, details: { type: "product", name: "Cheaper now", price: { text: "$40.00", amount: 40 }, currency: "USD", availability: "in-stock", previousPrice: { text: "$50.00", amount: 50, currency: "USD", readAt: earlier } } },
      { address: "https://shop.example/dearer", title: "Dearer now", age: 2, details: { type: "product", name: "Dearer now", price: { text: "$60.00", amount: 60 }, currency: "USD", availability: "in-stock", previousPrice: { text: "$50.00", amount: 50, currency: "USD", readAt: earlier } } },
    ],
  });
  const manager = await openManager();
  await manager.getByRole("button", { name: "Cards" }).click();
  const card = (host: string) => manager.locator(".viewport.cards [role=row]").filter({ hasText: host });
  await expect(card("Cheaper now").locator(".price")).toHaveText("$40.00");
  await expect(card("Cheaper now").locator("s.was")).toHaveText("was $50.00");
  await expect(card("Dearer now").locator(".price")).toHaveText("$60.00");
  await expect(card("Dearer now").locator("s.was")).toHaveCount(0);
  await expect(card("Dearer now")).not.toContainText("$50.00");
  await expect(manager.locator(".viewport.cards")).not.toContainText("In stock");
});

// A popup opened through `openPopup` takes the browser's downloads to its own connection, so this test stores the details itself.
test("Copy writes a recipe's ingredients and steps, and its preview offers one recipe as Cooklang, which Download saves as a .cook file", async ({ context, openManager, pageServer, withStore }) => {
  const address = "https://example.com/dal";
  const { bookmarks } = await seedLibrary(withStore, {
    bookmarks: [
      { address, title: "Dal | Example Kitchen", text: "Dal is lentils.", age: 0 },
      { address: "https://example.com/plain", title: "Plain page", age: 1 },
    ],
  });
  const details: BookmarkDetails = {
    type: "recipe",
    name: "Weeknight Dal",
    authors: ["Priya Rao"],
    yield: "4 servings",
    total: { minutes: 45 },
    ingredients: ["1 cup red lentils", "3 cups water", "salt to taste"],
    steps: ["Rinse the lentils.", "Simmer @ 25 minutes -- stir."],
  };
  await withStore(async (store, [id, address, details]) => void (await store.writeDetails(id as Id, address, details as BookmarkDetails, Date.now())), [bookmarks[0] as string, address, details] as const);
  const web = await context.newPage();
  await web.goto(pageServer.url("article.html"));
  await context.grantPermissions(["clipboard-read"], { origin: new URL(web.url()).origin });

  const manager = await openManager();
  await manager.getByRole("row", { name: /Dal/ }).click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  await expect(pane.getByRole("region", { name: "Recipe" }).getByRole("button")).not.toHaveText(/Export/);
  const copy = pane.getByRole("button", { name: "Copy", exact: true });
  await copy.click();
  await expect(manager.locator(".toast-text")).toHaveText(/^Copied “Dal \| Example Kitchen” · about \d+ tokens$/);
  const markdown = await clipboard(web);
  expect(markdown).toContain("## Dal \\| Example Kitchen\n\n<https://example.com/dal>\n\nexample.com\n\nBy Priya Rao\n\nYield: 4 servings · Total: 45 min\n");
  expect(markdown).toContain("### Ingredients\n\n- 1 cup red lentils\n- 3 cups water\n- salt to taste\n");
  expect(markdown).toContain("### Steps\n\n1. Rinse the lentils.\n2. Simmer \\@ 25 minutes -- stir.\n");

  await manager.bringToFront();
  await copy.click({ modifiers: ["Shift"] });
  const preview = manager.getByRole("region", { name: "Markdown" });
  const layout = preview.getByRole("group", { name: "Layout" });
  await expect(layout.getByRole("button")).toHaveText(["Sections", "Links", "Cooklang"]);
  await layout.getByRole("button", { name: "Cooklang" }).click();
  await expect(preview.getByRole("group", { name: "Text" }).getByRole("button", { name: "Full" })).toBeDisabled();
  await expect(preview.getByRole("checkbox", { name: "Notes" })).toBeDisabled();
  await expect(preview.getByText("Remembered for next time")).toHaveCount(0);
  const shown = (await preview.locator("pre").textContent()) ?? "";
  expect(shown).toContain('---\ntitle: "Weeknight Dal"\n');
  await preview.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(preview).toHaveCount(0);
  const cooklang = await clipboard(web);
  expect(cooklang).toBe(shown);
  expect(cooklang).toContain('---\ntitle: "Weeknight Dal"\n');
  expect(cooklang).toContain("-- 1 cup red lentils\n@red lentils{1%cup}\n");
  expect(cooklang).toContain("-- salt to taste\n@salt{}(to taste)\n");
  expect(cooklang).toContain("-- Simmer @ 25 minutes -- stir.\nSimmer ＠ 25 minutes -‐ stir.\n");

  await manager.bringToFront();
  await copy.click({ modifiers: ["Shift"] });
  await expect(layout.getByRole("button", { name: "Sections" })).toHaveAttribute("aria-pressed", "true");
  await layout.getByRole("button", { name: "Cooklang" }).click();
  const download = manager.waitForEvent("download");
  await preview.getByRole("button", { name: "Download" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("Weeknight Dal.cook");
  expect(await file.failure()).toBeNull();
  expect(await readFile(await file.path(), "utf8")).toBe(cooklang);
  await expect(manager.locator(".toast-text")).toHaveText("Downloaded Weeknight Dal.cook");

  await manager.getByRole("row", { name: /Plain page/ }).click();
  await pane.getByRole("button", { name: "Copy", exact: true }).click({ modifiers: ["Shift"] });
  await expect(layout.getByRole("button")).toHaveText(["Sections", "Links"]);
  await manager.keyboard.press("Escape");
  await manager.getByRole("grid").focus();
  await manager.keyboard.press("ControlOrMeta+a");
  await manager.keyboard.press("Shift+C");
  await expect(preview.locator(".scope")).toHaveText("2 bookmarks");
  await expect(layout.getByRole("button")).toHaveText(["Sections", "Links"]);
});

const SOUP = "https://example.com/soup";
const SOUP_DETAILS: BookmarkDetails = { type: "recipe", name: "Lentil soup", ingredients: ["1 cup red lentils", "4 cups water"], steps: ["Simmer the lentils."] };

async function seedSavedContent(withStore: WithStore): Promise<string[]> {
  const { bookmarks } = await seedLibrary(withStore, {
    bookmarks: [
      { address: SOUP, title: "Lentil soup", text: "Lentils cook fast and need no soaking.", age: 1 },
      { address: "https://example.com/plain", title: "Plain page", age: 2 },
    ],
  });
  await withStore(
    async (store, [id, address, details]) => {
      await store.writeDetails(id as Id, address, details as BookmarkDetails, Date.now());
      const canvas = new OffscreenCanvas(480, 300);
      const context = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
      context.fillStyle = "#c08040";
      context.fillRect(0, 0, 480, 300);
      await store.writeImages(id as Id, address, { thumbnail: { blob: await canvas.convertToBlob({ type: "image/png" }), width: 480, height: 300, capturedAt: Date.now() } });
    },
    [bookmarks[0] as string, SOUP, SOUP_DETAILS] as const,
  );
  return bookmarks;
}

test("each Remove of saved content asks first: Cancel and Escape keep it, another Remove or bookmark drops the question, and Remove removes it", async ({ openManager, withStore }) => {
  await seedSavedContent(withStore);
  const manager = await openManager();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  await manager.getByRole("row", { name: /Lentil soup/ }).click();
  await expect(pane.getByRole("heading", { name: "Page text · 7 words" })).toBeVisible();
  await expect(pane.getByRole("img", { name: "Thumbnail" })).toBeVisible();

  const quiet = pane.getByRole("button", { name: "Remove saved text" });
  await expect(quiet).toHaveAccessibleDescription("Can't be undone.");
  await quiet.click();
  const question = pane.getByRole("group", { name: "Remove saved text?" });
  await expect(question).toHaveText(/^Remove saved text\? Can't be undone\.\s*Cancel\s*Remove$/);
  await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
  await expect(question.getByRole("button", { name: "Remove" })).toHaveAccessibleDescription("Can't be undone.");
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(question).toHaveCount(0);
  await expect(quiet).toBeFocused();

  await quiet.click();
  await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
  await manager.keyboard.press("Escape");
  await expect(question).toHaveCount(0);
  await expect(quiet).toBeFocused();
  await expect(pane).toBeVisible();
  await expect(pane.getByRole("heading", { name: "Page text · 7 words" })).toBeVisible();

  await quiet.click();
  await pane.getByRole("button", { name: "Remove thumbnail" }).click();
  await expect(question).toHaveCount(0);
  await expect(pane.getByRole("group", { name: "Remove thumbnail?" })).toBeVisible();
  await manager.getByRole("row", { name: /Plain page/ }).click();
  await expect(pane.getByRole("group", { name: /^Remove [\w ]+\?$/ })).toHaveCount(0);
  await manager.getByRole("row", { name: /Lentil soup/ }).click();
  await expect(pane.getByRole("button", { name: "Remove thumbnail" })).toBeVisible();
  await expect(pane.getByRole("group", { name: /^Remove [\w ]+\?$/ })).toHaveCount(0);

  await pane.getByRole("button", { name: "Remove thumbnail" }).click();
  await pane.getByRole("group", { name: "Remove thumbnail?" }).getByRole("button", { name: "Remove" }).click();
  await expect(pane.getByRole("img", { name: "Thumbnail" })).toHaveCount(0);
  await pane.getByRole("button", { name: "Remove details" }).click();
  await pane.getByRole("group", { name: "Remove details?" }).getByRole("button", { name: "Remove" }).click();
  await expect(pane.getByRole("region", { name: "Recipe" })).toHaveCount(0);
  await quiet.click();
  await pane.getByRole("group", { name: "Remove saved text?" }).getByRole("button", { name: "Remove" }).click();
  await expect(pane.getByRole("heading", { name: "Page text", exact: true })).toBeVisible();
  await expect(pane.getByText("No page text saved")).toBeVisible();
  await expect(pane.getByRole("button", { name: /^Remove (saved text|thumbnail|details)$/ })).toHaveCount(0);
  await expect.poll(async () => ((await databaseRows(manager))["images"] ?? []).filter((row) => (row as { thumbnail?: unknown }).thumbnail !== undefined)).toHaveLength(0);
});

test("the saved content's Remove buttons stay in place while the word count arrives late", async ({ extensionPage, openManager, withStore }) => {
  await seedSavedContent(withStore);
  const manager = await openManager();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  await expect(manager.getByRole("row", { name: /Lentil soup/ })).toBeVisible();
  await holdWrites(extensionPage, ["log"]);
  await manager.getByRole("row", { name: /Lentil soup/ }).click();
  const removes = [pane.getByRole("button", { name: "Remove details" }), pane.getByRole("button", { name: "Remove thumbnail" })];
  for (const remove of removes) await expect(remove).toBeVisible();
  await expect(pane.getByRole("img", { name: "Thumbnail" })).toBeVisible();
  await expect(pane.getByRole("region", { name: "Page text" }).getByRole("heading")).toHaveText("Page text");
  const before = await Promise.all(removes.map((remove) => remove.boundingBox()));
  await releaseWrites(extensionPage);
  await expect(pane.getByRole("heading", { name: "Page text · 7 words" })).toBeVisible();
  expect(await Promise.all(removes.map((remove) => remove.boundingBox()))).toEqual(before);
});
