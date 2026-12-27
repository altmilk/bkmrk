import type { Page } from "@playwright/test";
import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { RuleOutcome } from "../lib/protocol.ts";
import { Cdp, databaseRows, expect, expectSaved, test } from "./fixtures.ts";
import { seedLibrary } from "./library.ts";

const ARXIV = "https://arxiv.org/abs/4912.01234v2";
const ARXIV_TITLE = "[4912.01234] Lantern Networks: Sparse Attention for Low-Light Video";
const ABSTRACT =
  "Video taken in low light is noisy, and attention over every pair of frames costs time that grows with the square of the clip's length. We present Lantern Networks, which attend only between frames whose brightness histograms agree, so the cost grows as $O(n \\log n)$ in the number of frames. On three low-light benchmarks Lantern Networks match dense attention within 0.2 dB while running four times faster on clips of 512 frames. We also show that the sparse pattern transfers to infrared footage without retraining. Code and weights are available.";
const PLOS = "https://journals.plos.org/plosbiology/article?id=10.5555/journal.pbio.9990117";
const PLOS_TITLE = "Lantern Fish Rise by the Moon, Not the Clock | PLOS Biology";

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

test("a saved paper is a paper in the popup, the list, search, the card, the pane, the reader, Copy, a rule, and an export that imports back", async ({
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

  const address = postServer.serve(ARXIV, "details/paper-arxiv.html");
  const page = await context.newPage();
  await page.goto(address);
  const popup = await openPopup(page);
  await expectSaved(popup);
  await expect(popup.getByText("Paper · Ferro et al. · 2026", { exact: true })).toBeVisible();
  await popup.close();

  await expect.poll(async () => (await storedDetails(extensionPage)).length).toBe(1);
  const [row] = await storedDetails(extensionPage);
  const details = row?.details;
  expect(details).toEqual({
    type: "paper",
    title: "Lantern Networks: Sparse Attention for Low-Light Video",
    authors: ["Ferro, Ana", "Okafor, Dmitri", "Lindqvist, Maren", "Haddad, Yusuf"],
    venue: "arXiv",
    date: "2026-12-03",
    abstract: ABSTRACT,
    arxiv: "4912.01234",
  });
  await expect.poll(() => storedText(address)).toBe(ABSTRACT);

  const plosAddress = postServer.serve(PLOS, "details/paper-plos.html");
  const plos = await context.newPage();
  await plos.goto(plosAddress);
  const plosPopup = await openPopup(plos);
  await expectSaved(plosPopup);
  await expect(plosPopup.getByText("Paper · Moreau and Mensah · 2026", { exact: true })).toBeVisible();
  await plosPopup.close();
  await expect.poll(async () => (await storedText(plosAddress)) ?? "").toContain("Each sample came from a fixed station sampled at dusk");
  expect(((await storedText(plosAddress)) ?? "").length).toBeGreaterThan(3 * ABSTRACT.length);

  const manager = await openManager();
  const listed = manager.getByRole("row", { name: /Lantern Networks/ });
  await expect(listed.locator(".detail")).toHaveText("Ferro et al. · 2026");
  await expect(listed.locator(".detail")).toHaveAttribute("title", "Paper · Ferro et al. · 2026");
  await expect(manager.getByRole("row", { name: /Lantern Fish Rise/ }).locator(".detail")).toHaveText("Moreau and Mensah · 2026");
  const search = manager.getByRole("combobox", { name: "Search bookmarks" });
  const titles = manager.getByRole("row").locator(".title");
  for (const query of ["type:paper", "type:Paper"]) {
    await search.fill(query);
    await expect(titles, query).toHaveText([PLOS_TITLE, ARXIV_TITLE]);
  }
  for (const [query, title] of [
    ['by:"Ana Ferro"', ARXIV_TITLE],
    ['by:"ferro, ana"', ARXIV_TITLE],
    ['by:"Kofi Mensah"', PLOS_TITLE],
    ["type:paper sparse attention", ARXIV_TITLE],
    ["10.5555/journal.pbio.9990117", PLOS_TITLE],
    ["https://doi.org/10.5555/journal.pbio.9990117", PLOS_TITLE],
    ["arXiv:4912.01234", ARXIV_TITLE],
    ["4912.01234v2", ARXIV_TITLE],
  ] as const) {
    await search.fill(query);
    await expect(titles, query).toHaveText([title]);
  }
  for (const query of ["by:ferro", "-type:paper"]) {
    await search.fill(query);
    await expect(titles, query).toHaveCount(0);
  }
  await search.press("Escape");

  await listed.click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const paper = pane.getByRole("region", { name: "Paper" });
  await expect(paper.locator(".authors")).toHaveText("Ana Ferro, Dmitri Okafor, Maren Lindqvist, Yusuf Haddad");
  await expect(paper.locator(".venue")).toHaveText("arXiv · Dec 3, 2026");
  await expect(paper.locator(".ids")).toHaveText("arXiv 4912.01234");
  await pane.getByRole("link", { name: "Read" }).click();
  await expect(manager.locator(".reader header .meta")).toHaveText(/^Paper · Ana Ferro, Dmitri Okafor, Maren Lindqvist, Yusuf Haddad · arXiv · Dec 3, 2026 · arXiv 4912\.01234 · \d+ words · 1 min read$/);
  await expect(manager.locator(".reader .text > p").first()).toHaveText(/^Video taken in low light is noisy/);
  await manager.goBack();

  await manager.getByRole("button", { name: "Cards" }).click();
  const card = manager.locator(".viewport.cards [role=row]").filter({ hasText: "Lantern Networks" });
  await expect(card.locator(".facts")).toHaveText("Ana Ferro, Dmitri Okafor, Maren Lindqvist, and 1 more");
  await expect(card.locator(".venue")).toHaveText("arXiv · 2026");
  await expect(card.locator(".blurb")).toHaveText(ABSTRACT);
  await manager.getByRole("button", { name: "List" }).click();

  const web = await context.newPage();
  await web.goto(pageServer.url("article.html"));
  await context.grantPermissions(["clipboard-read"], { origin: new URL(web.url()).origin });
  const clipboard = async () => {
    await web.bringToFront();
    return web.evaluate(() => navigator.clipboard.readText());
  };
  await manager.bringToFront();
  await manager.getByRole("row", { name: /Lantern Networks/ }).click();
  const copy = pane.getByRole("button", { name: "Copy", exact: true });
  await copy.click();
  await expect(manager.locator(".toast-text")).toHaveText(/^Copied “\[4912\.01234\] Lantern Networks/);
  const markdown = await clipboard();
  expect(markdown).toContain("\narxiv.org\n\nBy Ana Ferro, Dmitri Okafor, Maren Lindqvist, Yusuf Haddad\n\narXiv · published 2026-12-03\n\narXiv `4912.01234`\n\n```text\nVideo taken in low light is noisy,");
  await manager.bringToFront();
  await copy.click({ modifiers: ["Shift"] });
  const preview = manager.getByRole("region", { name: "Markdown" });
  await preview.getByRole("checkbox", { name: "Details" }).uncheck();
  await preview.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(preview).toHaveCount(0);
  const plain = await clipboard();
  expect(plain).not.toContain("By Ana Ferro");
  expect(plain).not.toContain("arXiv `4912.01234`");

  const id = row?.id as string;
  const rule = `export default function (bookmark) {
    if (bookmark.type === "paper" && bookmark.details.venue === "arXiv" && bookmark.details.date.startsWith("2026")) return { addTags: ["preprint", bookmark.details.arxiv] };
  }`;
  const [outcome] = await send<{ results: RuleOutcome[] }>(extensionPage, { type: "ruleDryRun", source: rule, permissions: [], ids: [id] }).then(({ results }) => results);
  expect(outcome).toMatchObject({ status: "ran", result: { ok: true, changes: { addTags: ["4912.01234", "preprint"] } } });

  await manager.bringToFront();
  await manager.getByRole("treeitem", { name: "Settings" }).click();
  await manager.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Import and export" }).click();
  // Once a popup's connection has taken over the browser's downloads, Playwright gets none and Chrome writes them to the
  // home's Downloads folder. This sets the folder through a connection that stays open until the file is written.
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
        const [file] = await readdir(folder);
        exported = file === undefined ? "" : await readFile(path.join(folder, file), "utf8");
        return exported.trimEnd().endsWith("}");
      })
      .toBe(true);
  } finally {
    cdp.close();
  }
  expect(exported).toContain('"arxiv":"4912.01234"');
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
  await expect.poll(liveCount).toBe(2);
  await expect
    .poll(async () =>
      (await storedDetails(extensionPage))
        .filter((stored) => !before.some((earlier) => earlier.id === stored.id))
        .map((stored) => stored.details)
        .sort((a, b) => String(a["title"]).localeCompare(String(b["title"]))),
    )
    .toEqual(before.map((stored) => stored.details).sort((a, b) => String(a["title"]).localeCompare(String(b["title"]))));
});

test("a listing, a stale single-page app, and a blog post with citation tags save no paper", async ({ context, extensionPage, openPopup, postServer, withStore }) => {
  const storedText = (address: string) =>
    withStore(async (store, address) => {
      const [bookmark] = (await store.bookmarksAt(address)).filter((bookmark) => !bookmark.deleted);
      return bookmark === undefined ? undefined : store.text(bookmark.id);
    }, address);
  // Opening a tab closes an open popup, so each popup is checked before the next save.
  for (const [address, file] of [
    ["https://arxiv.org/list/cs.CV/recent", "details/paper-arxiv-list.html"],
    ["https://journal.example/articles/jx-2026-0200", "details/paper-spa.html"],
  ] as const) {
    const page = await context.newPage();
    await page.goto(postServer.serve(address, file));
    const popup = await openPopup(page);
    await expectSaved(popup);
    await expect.poll(async () => (await storedText(page.url())) ?? "").not.toBe("");
    await expect(popup.getByText(/^Paper/)).toHaveCount(0);
    await popup.close();
  }
  expect(await storedText(postServer.serve("https://journal.example/articles/jx-2026-0200", "details/paper-spa.html"))).toContain("Squid in warm water sleep two hours less");

  const blog = await context.newPage();
  await blog.goto(postServer.serve("https://journal.example/notes/lantern-fish", "details/paper-blog.html"));
  const popup = await openPopup(blog);
  await expectSaved(popup);
  await expect(popup.getByText(/^Article/)).toBeVisible();
  await popup.close();
  await expect.poll(async () => (await storedDetails(extensionPage)).map((row) => row.details["type"])).toEqual(["article"]);
});

test("the pane shows a paper's first six authors and the rest behind a button that keeps focus in the list", async ({ openManager, withStore }) => {
  const given = ["Ana", "Dmitri", "Maren", "Yusuf", "Ines", "Kofi", "Sigrid", "Tomas", "Leila", "Noor"];
  const authors = Array.from({ length: 40 }, (_, i) => `Family${i}, ${given[i % given.length] as string}`);
  await seedLibrary(withStore, {
    bookmarks: [{ address: "https://journal.example/articles/many", title: "Forty Authors on Lantern Fish", details: { type: "paper", title: "Forty Authors on Lantern Fish", authors, authorCount: 44, venue: "Journal of Night Fish" } }],
  });
  const manager = await openManager();
  await manager.getByRole("row", { name: /Forty Authors/ }).click();
  const paper = manager.getByRole("region", { name: "Bookmark" }).getByRole("region", { name: "Paper" });
  const line = paper.locator(".authors");
  await expect(line).toHaveText("Ana Family0, Dmitri Family1, Maren Family2, Yusuf Family3, Ines Family4, Kofi Family5, and 38 more");
  const more = line.getByRole("button", { name: "and 38 more" });
  await more.focus();
  await manager.keyboard.press("Enter");
  await expect(more).toHaveCount(0);
  await expect(line).toHaveText(/^Ana Family0, Dmitri Family1, .+, Noor Family39, and 4 more$/);
  await expect(line).toBeFocused();
});
