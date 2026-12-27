import type { Page } from "@playwright/test";
import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { RuleOutcome } from "../lib/protocol.ts";
import { Cdp, databaseRows, expect, expectSaved, test } from "./fixtures.ts";

const LOBSTERS = "https://lobste.rs/s/k3vq9z/where_glass_floats_drift_after_storm";
const LOBSTERS_TITLE = "Where glass floats drift after a storm | Lobsters";
const TABLE = "https://oldshop.example/viewtopic.php?t=4410";
const TABLE_TITLE = "Sharpening a card scraper - Hand Tools - Old Shop Forum";
const LOBSTERS_ASK = "https://lobste.rs/s/p8wd2m/what_are_you_building_this_weekend";
const LOBSTERS_ASK_TITLE = "What are you building this weekend? | Lobsters";
const FLARUM = "https://community.example/d/7124-glue-up-order-for-a-frame-and-panel-door";

interface DetailsRow {
  id: string;
  details: Record<string, unknown>;
}

async function storedDetails(extensionPage: Page): Promise<DetailsRow[]> {
  return ((await databaseRows(extensionPage))["details"] ?? []) as DetailsRow[];
}

async function send<T>(page: Page, message: unknown): Promise<T> {
  const reply = (await page.evaluate((message) => chrome.runtime.sendMessage(message), message)) as { ok: boolean; result?: T; error?: string };
  if (!reply.ok) throw new Error(`${(message as { type: string }).type} failed: ${reply.error}`);
  return reply.result as T;
}

declare const chrome: { runtime: { sendMessage(message: unknown): Promise<unknown> } };

test("a saved thread is a discussion in the popup, the list, search, the card, the pane, the reader, Copy, a rule, and an export that imports back", async ({
  context,
  extensionPage,
  openManager,
  openPopup,
  pageServer,
  postServer,
  userDataDir,
  withStore,
}) => {
  const storedText = (address: string) =>
    withStore(async (store, address) => {
      const [bookmark] = (await store.bookmarksAt(address)).filter((bookmark) => !bookmark.deleted);
      return bookmark === undefined ? undefined : store.text(bookmark.id);
    }, address);

  const address = postServer.serve(LOBSTERS, "details/discussion-lobsters-story.html");
  const page = await context.newPage();
  await page.goto(address);
  const popup = await openPopup(page);
  await expectSaved(popup);
  await expect(popup.getByText("Discussion · 2 comments", { exact: true })).toBeVisible();
  await popup.close();

  await expect.poll(async () => (await storedDetails(extensionPage)).length).toBe(1);
  const [row] = await storedDetails(extensionPage);
  const { countsReadAt, ...details } = row?.details ?? {};
  expect(typeof countsReadAt).toBe("number");
  expect(details).toEqual({ type: "discussion", author: "saltmarsh", published: Date.UTC(2026, 11, 1, 14, 22, 8), tags: ["science", "history"], comments: 2, score: 31, linkHost: "drift.example" });
  await expect.poll(async () => (await storedText(address)) ?? "").toContain("The survey team dropped numbered bottles off a ferry.");
  expect((await storedText(address)) ?? "").toContain("\nWhere glass floats drift after a storm\nhttps://drift.example/notes/kelpline-charts\n");

  const tableAddress = postServer.serve(TABLE, "details/discussion-table.html");
  const table = await context.newPage();
  await table.goto(tableAddress);
  const tablePopup = await openPopup(table);
  await expectSaved(tablePopup);
  await expect(tablePopup.getByText("Discussion · 2 comments", { exact: true })).toBeVisible();
  await tablePopup.close();
  await expect.poll(async () => (await storedText(tableAddress)) ?? "").toContain("\nfile flat\n  hone on 1000\n    roll burr at 5 degrees\n");
  const tableText = (await storedText(tableAddress)) ?? "";
  expect(tableText).toContain("A drop of oil on the burnisher helps too.");
  expect(tableText.split("\n").filter((line) => line.startsWith(" "))).toEqual(["  hone on 1000", "    roll burr at 5 degrees"]);
  expect(tableText).not.toContain("\u00A0");

  const lobsters = await context.newPage();
  await lobsters.goto(postServer.serve(LOBSTERS_ASK, "details/discussion-lobsters-ask.html"));
  const lobstersPopup = await openPopup(lobsters);
  await expectSaved(lobstersPopup);
  await expect(lobstersPopup.getByText("Discussion · 43 comments", { exact: true })).toBeVisible();
  await lobstersPopup.close();
  await expect.poll(async () => (await storedDetails(extensionPage)).length).toBe(3);

  const manager = await openManager();
  const listed = manager.getByRole("row", { name: /glass floats drift/ });
  await expect(listed.locator(".detail")).toHaveText("2 comments");
  await expect(listed.locator(".detail")).toHaveAttribute("title", "Discussion · 2 comments");
  expect(await listed.locator(".detail").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const search = manager.getByRole("combobox", { name: "Search bookmarks" });
  const titles = manager.getByRole("row").locator(".title");
  for (const query of ["type:discussion", "type:thread", "type:Discussion"]) {
    await search.fill(query);
    await expect(titles, query).toHaveText([LOBSTERS_ASK_TITLE, TABLE_TITLE, LOBSTERS_TITLE]);
  }
  for (const [query, title] of [
    ["by:saltmarsh", LOBSTERS_TITLE],
    ["by:burrmaker", TABLE_TITLE],
    ["type:thread drift.example", LOBSTERS_TITLE],
    ["kelpline", LOBSTERS_TITLE],
    ["type:discussion programming", LOBSTERS_ASK_TITLE],
  ] as const) {
    await search.fill(query);
    await expect(titles, query).toHaveText([title]);
  }
  for (const query of ["by:brackwater", "-type:discussion"]) {
    await search.fill(query);
    await expect(titles, query).toHaveCount(0);
  }
  await search.press("Escape");

  await listed.click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const thread = pane.getByRole("region", { name: "Discussion" });
  await expect(thread.locator(".byline")).toHaveText("Posted by saltmarsh · Dec 1, 2026");
  await expect(thread.getByText("Links to drift.example", { exact: true })).toBeVisible();
  await expect(thread.getByText(/^2 comments · 31 points · read /)).toBeVisible();
  await expect(thread.locator(".topics")).toHaveText("science · history");
  await expect(thread.locator("h3")).toHaveCount(0);
  await pane.getByRole("link", { name: "Read" }).click();
  await expect(manager.locator(".reader header .meta")).toHaveText(/^Discussion · Posted by saltmarsh · Dec 1, 2026 · 2 comments · 31 points · \d+ words · \d+ min read$/);
  await manager.goBack();

  await manager.getByRole("row", { name: /building this weekend/ }).click();
  await expect(thread.locator(".byline")).toHaveText("Posted by fernvale · Nov 30, 2026");
  await expect(thread.locator(".topics")).toHaveText("ask · programming");
  await expect(thread.locator("h3")).toHaveText(["Opening post"]);
  const opening = thread.getByRole("group", { name: "Opening post text" });
  await expect(opening).toContainText("Tell us what you are building this weekend");
  await expect(opening).not.toContainText("Doing nothing at all counts too.");
  const showAll = thread.getByRole("button", { name: "Show all" });
  await showAll.focus();
  await manager.keyboard.press("Enter");
  await expect(opening).toContainText("Doing nothing at all counts too.");
  await expect(opening.locator("pre.code")).toHaveText('for line in open("bench.log"):\n    day, task = line.split("  ", 1)');
  await expect(opening).toBeFocused();
  await expect(showAll).toHaveCount(0);

  await manager.getByRole("button", { name: "Cards" }).click();
  const card = manager.locator(".viewport.cards [role=row]").filter({ hasText: "glass floats drift" });
  await expect(card.locator(".facts")).toHaveText("2 comments · 31 points");
  await expect(card.locator(".venue")).toHaveText("drift.example");
  const tableCard = manager.locator(".viewport.cards [role=row]").filter({ hasText: "card scraper" });
  await expect(tableCard.locator(".facts")).toHaveText("2 comments");
  await expect(tableCard.locator(".blurb")).toHaveText(/^I file the edge flat/);
  await manager.getByRole("button", { name: "List" }).click();

  const web = await context.newPage();
  await web.goto(pageServer.url("article.html"));
  await context.grantPermissions(["clipboard-read"], { origin: new URL(web.url()).origin });
  const clipboard = async () => {
    await web.bringToFront();
    return web.evaluate(() => navigator.clipboard.readText());
  };
  await manager.bringToFront();
  await manager.getByRole("row", { name: /card scraper/ }).click();
  const copy = pane.getByRole("button", { name: "Copy", exact: true });
  await copy.click();
  await expect(manager.locator(".toast-text")).toHaveText(/^Copied “Sharpening a card scraper/);
  const markdown = await clipboard();
  expect(markdown).toContain("\noldshop.example\n\nBy burrmaker · posted 2026-11-29\n\nForum: Hand Tools\n\nI file the edge flat, then roll a burr. My notes:\n\n");
  expect(markdown).toContain("```text\nfile flat\n  hone on 1000\n    roll burr at 5 degrees\n```");
  expect(markdown).not.toMatch(/\d+ comments/);
  expect(markdown.slice(markdown.indexOf("Page text:"))).toContain("A drop of oil on the burnisher helps too.");
  await manager.bringToFront();
  await copy.click({ modifiers: ["Shift"] });
  const preview = manager.getByRole("region", { name: "Markdown" });
  await preview.getByRole("checkbox", { name: "Counts" }).check();
  await preview.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(preview).toHaveCount(0);
  expect(await clipboard()).toMatch(/\n\n2 comments · counted \d{4}-\d{2}-\d{2}\n\n/);
  await manager.bringToFront();
  await manager.getByRole("row", { name: /glass floats drift/ }).click();
  await copy.click();
  await expect(manager.locator(".toast-text").last()).toHaveText(/^Copied “Where glass floats drift/);
  const story = await clipboard();
  expect(story).toContain("\n\nBy saltmarsh · posted 2026-12-01\n\nTags: science, history\n\nLinks to drift.example");
  expect(story.slice(0, story.indexOf("Page text:"))).not.toContain("kelpline");
  expect(story.slice(story.indexOf("Page text:"))).toContain("https://drift.example/notes/kelpline-charts");

  await manager.bringToFront();
  await manager.getByRole("row", { name: /card scraper/ }).click();
  await copy.click({ modifiers: ["Shift"] });
  await preview.getByRole("checkbox", { name: "Details" }).uncheck();
  await preview.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(preview).toHaveCount(0);
  const plain = await clipboard();
  expect(plain).not.toContain("By burrmaker · posted");
  expect(plain).toContain("A drop of oil on the burnisher helps too.");

  const id = row?.id as string;
  const rule = `export default function (bookmark) {
    if (bookmark.type === "discussion" && bookmark.details.comments >= 2) return { addTags: ["busy", bookmark.details.linkHost, bookmark.details.author] };
  }`;
  const [outcome] = await send<{ results: RuleOutcome[] }>(extensionPage, { type: "ruleDryRun", source: rule, permissions: [], ids: [id] }).then(({ results }) => results);
  expect(outcome).toMatchObject({ status: "ran", result: { ok: true, changes: { addTags: ["busy", "drift.example", "saltmarsh"] } } });

  await manager.bringToFront();
  await manager.getByRole("treeitem", { name: "Settings" }).click();
  await manager.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Import and export" }).click();
  // Once a popup's connection has taken the browser's downloads, Playwright gets none, so the export goes to the test's own folder, set through a connection that stays open until the file is written.
  const folder = test.info().outputPath("downloads");
  await mkdir(folder, { recursive: true });
  const cdp = await Cdp.connect(userDataDir);
  let exported = "";
  try {
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: folder, eventsEnabled: true });
    await manager.getByRole("button", { name: "JSON", exact: true }).click();
    await expect(manager.getByRole("status").filter({ hasText: /^Saved bkmrk-/ })).toBeVisible();
    await expect
      .poll(async () => {
        const file = (await readdir(folder)).find((name) => !name.endsWith(".crdownload"));
        exported = file === undefined ? "" : await readFile(path.join(folder, file), "utf8");
        return exported.trimEnd().endsWith("}");
      })
      .toBe(true);
  } finally {
    cdp.close();
  }
  expect(exported).toContain('"linkHost":"drift.example"');
  const before = await storedDetails(extensionPage);
  await withStore(async (store) => {
    const live = (await store.db.bookmarks.toArray()).filter((record) => !record.deleted);
    await store.apply(
      live.map((record) => ({ kind: "bookmark" as const, type: "delete" as const, id: record.id })),
      { actor: { type: "user" } },
    );
  }, null);
  const liveCount = () => withStore(async (store) => (await store.db.bookmarks.toArray()).filter((record) => !record.deleted).length, null);
  await expect.poll(liveCount).toBe(0);
  const chooser = manager.waitForEvent("filechooser");
  await manager.getByRole("button", { name: "Choose a file" }).click();
  await (await chooser).setFiles({ name: "bkmrk.json", mimeType: "application/json", buffer: Buffer.from(exported) });
  await manager.getByRole("button", { name: /^Import/ }).last().click();
  await expect.poll(liveCount).toBe(3);
  const byAuthor = (a: Record<string, unknown>, b: Record<string, unknown>) => String(a["author"]).localeCompare(String(b["author"]));
  await expect
    .poll(async () =>
      (await storedDetails(extensionPage))
        .filter((stored) => !before.some((earlier) => earlier.id === stored.id))
        .map((stored) => stored.details)
        .sort(byAuthor),
    )
    .toEqual(before.map((stored) => stored.details).sort(byAuthor));
});

test("Hacker News items stay posts, front pages, a listing, a later page, and a stale single-page app store no discussion, and a forum's data does", async ({ context, extensionPage, openPopup, postServer, withStore }) => {
  const storedText = (address: string) =>
    withStore(async (store, address) => {
      const [bookmark] = (await store.bookmarksAt(address)).filter((bookmark) => !bookmark.deleted);
      return bookmark === undefined ? undefined : store.text(bookmark.id);
    }, address);

  for (const [address, file] of [
    ["https://news.ycombinator.com/item?id=50682659", "posts/hackernews/item-story.html"],
    ["https://news.ycombinator.com/item?id=50683778", "posts/hackernews/item-comment.html"],
  ] as const) {
    const item = await context.newPage();
    await item.goto(postServer.serve(address, file));
    const itemPopup = await openPopup(item);
    await expectSaved(itemPopup);
    await expect(itemPopup.getByText(/^Post · /), address).toBeVisible();
    await expect(itemPopup.getByText(/^Discussion/), address).toHaveCount(0);
    if (file.endsWith("item-story.html")) await expect(itemPopup.getByRole("button", { name: "Save posts", exact: true })).toBeVisible();
    await itemPopup.close();
  }
  await expect.poll(async () => (await storedDetails(extensionPage)).map((row) => row.details["type"])).toEqual(["post", "post"]);
  const story = (await storedDetails(extensionPage)).find((row) => String(row.details["permalink"]).endsWith("50682659"));
  expect(String(story?.details["text"])).toMatch(/\nhttps?:\/\//);

  // Opening a tab closes an open popup, so each popup is checked before the next save.
  for (const [address, file, shows] of [
    ["https://lobste.rs/", "details/discussion-lobsters-front.html", "lighthouse lens"],
    ["https://forum.example/c/tools/7", "details/discussion-discourse-listing.html", "card scraper"],
    [`${FLARUM}?page=2`, "details/discussion-flarum.html", "space balls"],
    ["https://community.example/d/7150-drawbore-pins-steel-or-oak", "details/discussion-flarum-moved.html", "split not sawn"],
  ] as const) {
    const page = await context.newPage();
    await page.goto(postServer.serve(address, file));
    const popup = await openPopup(page);
    await expectSaved(popup);
    await expect.poll(async () => ((await storedText(page.url())) ?? "").toLowerCase(), address).toContain(shows);
    await expect(popup.getByText(/^Discussion/), address).toHaveCount(0);
    await popup.close();
  }
  expect((await storedDetails(extensionPage)).filter((row) => row.details["type"] === "discussion")).toHaveLength(0);

  const flarum = await context.newPage();
  await flarum.goto(postServer.serve(FLARUM, "details/discussion-flarum.html"));
  const flarumPopup = await openPopup(flarum);
  await expectSaved(flarumPopup);
  await expect(flarumPopup.getByText("Discussion · 2 comments", { exact: true })).toBeVisible();
  await flarumPopup.close();
  await expect.poll(async () => (await storedDetails(extensionPage)).filter((row) => row.details["type"] === "discussion").map((row) => row.details["author"])).toEqual(["hidejoint"]);
});
