import type { Page } from "@playwright/test";
import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { RuleOutcome } from "../lib/protocol.ts";
import { Cdp, databaseRows, expect, expectSaved, test } from "./fixtures.ts";

const HOME = "https://github.com/lumen-labs/glowworm";
const TITLE = "GitHub - lumen-labs/glowworm: Tiny static site server with live reload · GitHub";
const README = "glowworm serves a folder of static files over HTTP and reloads every open page the moment a file in the folder changes.";
const STARS = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(12345);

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

test("a saved repository's home is a repository in the popup, the list, search, the card, the pane, the reader, Copy, a rule, and an export that imports back", async ({
  context,
  extensionPage,
  openManager,
  openPopup,
  pageServer,
  postServer,
  userDataDir,
  withStore,
}) => {
  const address = postServer.serve(HOME, "details/github-repo.html");
  const page = await context.newPage();
  await page.goto(address);
  const popup = await openPopup(page);
  await expectSaved(popup);
  await expect(popup.getByText("Repository · lumen-labs/glowworm · Go", { exact: true })).toBeVisible();
  await popup.close();

  await expect.poll(async () => (await storedDetails(extensionPage)).length).toBe(1);
  const [row] = await storedDetails(extensionPage);
  const details = row?.details;
  expect(details).toEqual({
    type: "repository",
    owner: "lumen-labs",
    name: "glowworm",
    description: "Tiny static site server with live reload",
    language: "Go",
    license: "MIT",
    topics: ["http", "static-site", "live-reload", "go"],
    stars: 12345,
    forks: 874,
    countsReadAt: expect.any(Number),
    defaultBranch: "main",
  });
  const storedText = () =>
    withStore(async (store, address) => {
      const [bookmark] = (await store.bookmarksAt(address)).filter((bookmark) => !bookmark.deleted);
      return bookmark === undefined ? undefined : store.text(bookmark.id);
    }, address);
  await expect.poll(storedText).toMatch(new RegExp(`^${README}`));
  const text = (await storedText()) ?? "";
  expect(text).not.toContain("Add a --port flag");
  expect(text).not.toContain("Releases");

  const manager = await openManager();
  const listed = manager.getByRole("row", { name: /glowworm/ });
  await expect(listed.locator(".detail")).toHaveText(`Go · ${STARS} stars`);
  await expect(listed.locator(".detail")).toHaveAttribute("title", "Repository · lumen-labs/glowworm · Go");
  const search = manager.getByRole("combobox", { name: "Search bookmarks" });
  const titles = manager.getByRole("row").locator(".title");
  for (const query of ["type:repository", "type:repo", "by:lumen-labs", "live-reload", "lumen-labs/glowworm"]) {
    await search.fill(query);
    await expect(titles, query).toHaveText([TITLE]);
  }
  await search.fill("-type:repository");
  await expect(titles).toHaveCount(0);
  await search.press("Escape");

  await listed.click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  const repository = pane.getByRole("region", { name: "Repository" });
  await expect(repository.locator(".byline")).toHaveText("lumen-labs/glowworm · Go · MIT");
  await expect(repository.locator(".description")).toHaveText("Tiny static site server with live reload");
  await expect(repository.locator(".topics")).toHaveText("http · static-site · live-reload · go");
  await expect(repository.locator(".muted")).toHaveText([/^12,345 stars · 874 forks · read \w+/, "Default branch main"]);
  await pane.getByRole("link", { name: "Read" }).click();
  await expect(manager.locator(".reader header .meta")).toHaveText(new RegExp(`^Repository · lumen-labs/glowworm · Go · ${STARS} stars · MIT · \\d+ words · 1 min read$`));
  await expect(manager.locator(".reader .text > p").first()).toHaveText(new RegExp(`^${README}`));
  await manager.goBack();

  await manager.getByRole("button", { name: "Cards" }).click();
  const card = manager.locator(".viewport.cards [role=row]").filter({ hasText: "glowworm" });
  await expect(card.locator(".brand")).toHaveText("lumen-labs/glowworm");
  await expect(card.locator(".facts")).toHaveText(`Go · ${STARS} stars · MIT`);
  await expect(card.locator(".blurb")).toHaveText("Tiny static site server with live reload");
  await expect(card.locator(".topics")).toHaveText("http · static-site · live-reload · go");
  await manager.getByRole("button", { name: "List" }).click();

  const web = await context.newPage();
  await web.goto(pageServer.url("article.html"));
  await context.grantPermissions(["clipboard-read"], { origin: new URL(web.url()).origin });
  const clipboard = async () => {
    await web.bringToFront();
    return web.evaluate(() => navigator.clipboard.readText());
  };
  await manager.bringToFront();
  await manager.getByRole("row", { name: /glowworm/ }).click();
  const copy = pane.getByRole("button", { name: "Copy", exact: true });
  await copy.click();
  await expect(manager.locator(".toast-text")).toHaveText(/^Copied “GitHub/);
  const markdown = await clipboard();
  expect(markdown).toContain("\ngithub.com\n\nlumen-labs/glowworm · Go · license MIT\n\nTiny static site server with live reload\n\nTopics: http, static-site, live-reload, go\n");
  expect(markdown).not.toContain("stars");
  await manager.bringToFront();
  await copy.click({ modifiers: ["Shift"] });
  const preview = manager.getByRole("region", { name: "Markdown" });
  await preview.getByRole("checkbox", { name: "Counts" }).check();
  await preview.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(preview).toHaveCount(0);
  expect(await clipboard()).toMatch(/\nTopics: http, static-site, live-reload, go\n\n12,345 stars · 874 forks · counted \d{4}-\d{2}-\d{2}\n/);

  const id = row?.id as string;
  const rule = `export default function (bookmark) {
    if (bookmark.type === "repository" && bookmark.details.stars > 10000 && bookmark.details.topics.includes("go")) return { addTags: [bookmark.details.language, bookmark.details.owner] };
  }`;
  const [outcome] = await send<{ results: RuleOutcome[] }>(extensionPage, { type: "ruleDryRun", source: rule, permissions: [], ids: [id] }).then(({ results }) => results);
  expect(outcome).toMatchObject({ status: "ran", result: { ok: true, changes: { addTags: ["go", "lumen-labs"] } } });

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
  expect(exported).toContain('"owner":"lumen-labs"');
  await withStore(async (store) => {
    const live = (await store.db.bookmarks.toArray()).filter((record) => !record.deleted);
    await store.apply(
      live.map((record) => ({ kind: "bookmark" as const, type: "delete" as const, id: record.id })),
      { actor: { type: "user" } },
    );
  }, null);
  const liveIds = () => withStore(async (store, address) => (await store.bookmarksAt(address)).filter((bookmark) => !bookmark.deleted).map((bookmark) => bookmark.id as string), address);
  await expect.poll(liveIds).toEqual([]);
  const chooser = manager.waitForEvent("filechooser");
  await manager.getByRole("button", { name: "Choose a file" }).click();
  await (await chooser).setFiles({ name: "bkmrk.json", mimeType: "application/json", buffer: Buffer.from(exported) });
  await manager.getByRole("button", { name: /^Import/ }).last().click();
  await expect.poll(async () => (await liveIds()).length).toBe(1);
  const [imported] = await liveIds();
  expect(imported).not.toBe(id);
  await expect.poll(async () => (await storedDetails(extensionPage)).find((stored) => stored.id === imported)?.details).toEqual(details);
});

test("a Forgejo repository's page text is its README, a repository's other pages and a profile save without a repository's details, and an issue saves as a discussion", async ({ context, extensionPage, openPopup, postServer, withStore }) => {
  const storedText = (address: string) =>
    withStore(async (store, address) => {
      const [bookmark] = (await store.bookmarksAt(address)).filter((bookmark) => !bookmark.deleted);
      return bookmark === undefined ? undefined : store.text(bookmark.id);
    }, address);
  const save = async (address: string, file: string) => {
    const page = await context.newPage();
    await page.goto(postServer.serve(address, file));
    const popup = await openPopup(page);
    await expectSaved(popup);
    return { page, popup };
  };
  const kiln = await save("https://codeberg.org/ana-ferro/kiln", "details/forgejo-repo.html");
  await expect(kiln.popup.getByText("Repository · ana-ferro/kiln · Python", { exact: true })).toBeVisible();
  await kiln.popup.close();
  await expect
    .poll(() => storedText(kiln.page.url()))
    .toBe(
      "kiln\nkiln keeps a log of every firing in a small pottery studio: the kiln, the schedule, the cone, the temperature at each check, and what came out. It runs on a single computer in the studio and stores everything in one SQLite file.\nRunning it\nInstall it with pip and start the server in the folder where you want the log to live. Open the address it prints on any device in the studio to add a firing or look back at old ones.\nCharts\nEach firing shows a chart of its temperatures against the schedule, so a slow climb or a stall stands out at a glance.",
    );

  // Opening a tab closes an open popup, so each popup is checked before the next save.
  for (const [address, file] of [
    ["https://github.com/lumen-labs/glowworm/issues/12", "details/github-issue.html"],
    ["https://github.com/lumen-labs", "details/github-profile.html"],
  ] as const) {
    const { page, popup } = await save(address, file);
    await expect.poll(async () => (await storedText(page.url())) ?? "").not.toBe("");
    await expect(popup.getByText(/^Repository/)).toHaveCount(0);
    await popup.close();
  }
  const rows = (await databaseRows(extensionPage))["details"] as { details: { type: string } }[];
  expect(rows.map(({ details }) => details.type).sort()).toEqual(["discussion", "repository"]);
});

test("a repository's home offers no teaching of posts, and a GitHub page whose body still shows another repository saves no details", async ({ context, extensionPage, openPopup, postServer, withStore }) => {
  const bookmarkAt = (address: string) =>
    withStore(async (store, address) => (await store.bookmarksAt(address)).find((bookmark) => !bookmark.deleted)?.id, address);
  for (const [address, file, line] of [
    ["https://codeberg.org/ana-ferro/kiln", "details/forgejo-repo.html", "Repository · ana-ferro/kiln · Python"],
    ["https://gitlab.com/tundra-works/tools/sled", "details/gitlab-project.html", "Repository · tundra-works/tools/sled · Rust"],
  ] as const) {
    const page = await context.newPage();
    await page.goto(postServer.serve(address, file));
    const popup = await openPopup(page);
    await expectSaved(popup);
    await expect(popup.getByText(line, { exact: true })).toBeVisible();
    await expect(popup.getByText("Posts on this page?")).toHaveCount(0);
    await popup.close();
  }

  const stale = await context.newPage();
  await stale.goto(postServer.serve("https://github.com/lumen-labs/firefly", "details/github-repo.html"));
  const stalePopup = await openPopup(stale);
  await expectSaved(stalePopup);
  await expect(stalePopup.getByText(/^Repository/)).toHaveCount(0);
  await expect(stalePopup.getByText("Posts on this page?")).toBeVisible();
  await stalePopup.close();
  const staleId = await bookmarkAt(stale.url());
  expect(staleId).toBeDefined();

  const home = await context.newPage();
  await home.goto(postServer.serve(HOME, "details/github-repo.html"));
  const popup = await openPopup(home);
  await expectSaved(popup);
  await expect(popup.getByText("Repository · lumen-labs/glowworm · Go", { exact: true })).toBeVisible();
  await expect(popup.getByText("Posts on this page?")).toHaveCount(0);
  await popup.close();
  const homeId = await bookmarkAt(home.url());
  await expect.poll(async () => (await storedDetails(extensionPage)).map((row) => row.id).sort()).toEqual(expect.arrayContaining([homeId]));
  const rows = await storedDetails(extensionPage);
  expect(rows.map((row) => row.details["name"]).sort()).toEqual(["glowworm", "kiln", "sled"]);
  expect(rows.find((row) => row.id === staleId)).toBeUndefined();
});
