// Writes the store images into docs/store/screenshots/. Run with
// `pnpm --filter @bkmrk/extension store:screenshots`.
import { type ChromeApi, expect, expectSaved, type Fixtures, test } from "../e2e/fixtures.ts";
import { seedLibrary } from "../e2e/library.ts";
import { bookmarks, collections, pictures } from "./store-library.ts";
import type { Page } from "@playwright/test";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";

declare const chrome: ChromeApi;

const outDir = path.resolve(import.meta.dirname, "../../../docs/store/screenshots");
const iconFile = path.resolve(import.meta.dirname, "../public/icon/128.png");
const manifestFile = path.resolve(import.meta.dirname, "../.output/chrome-mv3/manifest.json");
const SIZE = { width: 1280, height: 800 };

const SAVED_PAGE = {
  address: "https://shorelinefieldguide.com/tide-pools/",
  html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Tide pools - Shoreline Field Guide</title></head>
<body style="margin:0;background:#fff;color:#202122;font-family:Georgia,serif"><div style="height:56px;border-bottom:1px solid #c8ccd1"></div>
<main style="display:flex;gap:48px;margin:40px 96px"><article style="max-width:600px">
<h1 style="font-weight:400;font-size:40px;margin:0 0 24px;border-bottom:1px solid #a2a9b1;padding-bottom:6px">Tide pools</h1>
<p style="font-size:18px;line-height:1.6;margin:0 0 18px">A tide pool is a shallow pool of seawater that forms on a rocky shore when the tide goes out. Many pools hold water through the whole tidal cycle.</p>
<p style="font-size:18px;line-height:1.6;margin:0 0 18px">The animals and algae that live in them survive changes in temperature, salinity, and oxygen twice a day: anemones, mussels, barnacles, sea stars, and small fish.</p>
<p style="font-size:18px;line-height:1.6;margin:0 0 18px">Pools higher on the shore fill only at the top of the tide and warm in the sun, so fewer kinds of animals live there. Lower pools stay cool and hold the most life.</p>
<p style="font-size:18px;line-height:1.6;margin:0 0 18px">Visit at low tide, step only on bare rock, and put back any rock you turn over.</p>
</article><figure style="margin:8px 0 0;width:260px"><div style="height:180px;border-radius:4px;background:radial-gradient(circle at 30% 70%,#7fb7a8,#2f6f84 55%,#1d4458)"></div>
<figcaption style="font:13px sans-serif;color:#54595d;margin-top:6px">A pool at low tide</figcaption></figure></main></body></html>`,
};

async function shot(page: Page, name: string): Promise<void> {
  await expect(page.locator("body")).not.toContainText(/127\.0\.0\.1|localhost/);
  await expect(page.locator(".toast.shown")).toHaveCount(0, { timeout: 15_000 });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const finite = document.getAnimations().filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity);
    await Promise.all(finite.map((animation) => animation.finished.catch(() => undefined)));
  });
  await page.screenshot({ path: path.join(outDir, `${name}.png`) });
}

const send = (page: Page, message: unknown) =>
  page.evaluate(async (message) => {
    const reply = (await chrome.runtime.sendMessage(message)) as { ok: boolean; error?: string };
    if (!reply.ok) throw new Error(`${JSON.stringify(message)} failed: ${reply.error}`);
  }, message);

const counted = (manager: Page) => expect(manager.getByRole("treeitem", { name: "Long reads 3" })).toBeVisible();

async function dark(page: Page, name: string): Promise<void> {
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await shot(page, name);
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
}

const rest = (page: Page) => page.mouse.move(100, 660);

const IMPORT_FILE = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
<DT><H3>Garden</H3>
<DL><p>
<DT><A HREF="https://extension.umn.edu/planting-and-growing-guides/growing-tomatoes-home-garden" ADD_DATE="1756000000" TAGS="vegetables">Growing tomatoes in home gardens</A>
<DT><A HREF="https://backyardorchardguide.com/pruning-apple-trees/" ADD_DATE="1756100000" TAGS="pruning">How to prune apple trees</A>
<DT><A HREF="https://www.almanac.com/gardening/frostdates" ADD_DATE="1756200000">First and last frost dates</A>
</DL><p>
<DT><H3>Music</H3>
<DL><p>
<DT><A HREF="https://www.musictheory.net/lessons" ADD_DATE="1757000000" TAGS="theory">Music theory lessons</A>
<DT><A HREF="https://imslp.org/wiki/Goldberg_Variations,_BWV_988_(Bach,_Johann_Sebastian)" ADD_DATE="1757100000" TAGS="scores,bach">Goldberg Variations, BWV 988</A>
</DL><p>
<DT><A HREF="https://github.com/quickwit-oss/tantivy" ADD_DATE="1755000000" TAGS="search">quickwit-oss/tantivy</A>
</DL><p>
`;

const escape = (value: string) => value.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);

function mockPage(address: string, title: string, text: string): string {
  const host = new URL(address).hostname.replace(/^www\./, "");
  const hue = [...host].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 360, 7);
  const video = host === "slowreels.tv" || host === "youtube.com";
  const nav = [70, 90, 64, 80].map((width) => `<div style="height:16px;width:${width}px;border-radius:8px;background:#d5d8dc"></div>`).join("");
  const lines = [92, 86, 95, 70, 88, 60].map((width) => `<div style="height:18px;width:${width}%;margin:0 0 18px;border-radius:8px;background:#e3e5e8"></div>`).join("");
  const body = video
    ? `<div style="height:260px;margin:0 36px;border-radius:12px;background:hsl(${hue} 25% 18%);display:grid;place-items:center"><div style="width:0;height:0;border-left:68px solid #fff;border-top:40px solid transparent;border-bottom:40px solid transparent"></div></div>`
    : text === ""
      ? `<div style="margin:0 36px">${lines}</div>`
      : `<p style="margin:0 36px;font-size:24px;line-height:1.5;color:#555">${escape(text.slice(0, 300))}</p>`;
  return (
    `<div style="width:960px;height:600px;overflow:hidden;background:#fff;font-family:system-ui,sans-serif">` +
    `<div style="height:120px;display:flex;align-items:center;gap:28px;padding:0 36px;border-bottom:1px solid #e6e8eb">${nav}</div>` +
    `<div style="height:72px;background:hsl(${hue} 55% 42%);color:#fff;font:600 30px system-ui;display:flex;align-items:center;padding:0 36px">${escape(host)}</div>` +
    `<h1 style="margin:26px 36px 22px;font-size:40px;line-height:1.2;color:#1b1e23;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escape(title)}</h1>${body}</div>`
  );
}

function picture(scene: "plate" | "object", seed: number): string {
  const hue = [28, 8, 42, 18][seed % 4] as number;
  if (scene === "plate") {
    return (
      `<div style="width:960px;height:600px;background:radial-gradient(circle at 30% 20%, #8a6748, #4a3424 70%);position:relative;overflow:hidden">` +
      `<div style="position:absolute;left:250px;top:70px;width:460px;height:460px;border-radius:50%;background:radial-gradient(circle at 40% 35%, #fbf8f2, #ddd6ca 70%);box-shadow:0 30px 60px rgb(0 0 0 / 0.45)"></div>` +
      `<div style="position:absolute;left:330px;top:150px;width:300px;height:300px;border-radius:50%;background:radial-gradient(circle at 45% 40%, hsl(${hue} 75% 58%), hsl(${hue} 70% 38%) 75%)"></div>` +
      [0, 1, 2, 3, 4, 5, 6]
        .map((leaf) => `<div style="position:absolute;left:${430 + Math.round(Math.cos(leaf * 0.9) * 90)}px;top:${270 + Math.round(Math.sin(leaf * 1.7) * 80)}px;width:26px;height:14px;border-radius:50%;background:#3f7a35;transform:rotate(${leaf * 40}deg)"></div>`)
        .join("") +
      `<div style="position:absolute;left:760px;top:80px;width:40px;height:440px;border-radius:20px;background:linear-gradient(90deg,#c9ccd0,#f4f5f6,#b5b9be)"></div></div>`
    );
  }
  return (
    `<div style="width:960px;height:600px;background:linear-gradient(#f6f4f0,#e9e5de);position:relative;overflow:hidden">` +
    `<div style="position:absolute;left:220px;top:270px;width:420px;height:56px;border-radius:28px;background:linear-gradient(#8a5a33,#5e3a1f);transform:rotate(-14deg);box-shadow:0 20px 30px rgb(0 0 0 / 0.25)"></div>` +
    `<div style="position:absolute;left:600px;top:196px;width:150px;height:90px;border-radius:0 60px 60px 0;background:linear-gradient(#f1f3f5,#aeb4ba);transform:rotate(-14deg);box-shadow:0 14px 24px rgb(0 0 0 / 0.2)"></div></div>`
  );
}

async function seedThumbnails(stage: Page, withStore: Fixtures["withStore"]): Promise<void> {
  await stage.setViewportSize({ width: 960, height: 600 });
  const shots: { address: string; png: string }[] = [];
  for (const bookmark of bookmarks) {
    if (bookmark.archived === true || bookmark.details?.type === "post") continue;
    const own = pictures.findIndex((item) => item.address === bookmark.address);
    const page = own < 0 ? mockPage(bookmark.address, bookmark.title, bookmark.text ?? "") : picture(pictures[own]?.scene ?? "plate", own);
    await stage.setContent(`<!doctype html><html><body style="margin:0">${page}</body></html>`);
    shots.push({ address: bookmark.address, png: (await stage.screenshot()).toString("base64") });
  }
  await withStore(
    async (store, shots, { encodeThumbnail, PAGE_IMAGE_SOURCE }) => {
      const live = (await store.db.bookmarks.toArray()).filter((bookmark) => !bookmark.deleted);
      for (const { address, png } of shots) {
        const bookmark = live.find((candidate) => candidate.address === address);
        if (bookmark === undefined) throw new Error(`no bookmark at ${address}`);
        const thumbnail = await encodeThumbnail(Uint8Array.from(atob(png), (char) => char.charCodeAt(0)), PAGE_IMAGE_SOURCE);
        if (thumbnail === undefined) throw new Error(`the picture of ${address} didn't encode`);
        if (!(await store.writeImages(bookmark.id, address, { thumbnail: { ...thumbnail, capturedAt: Date.now() } })).thumbnail) throw new Error(`the picture of ${address} wasn't written`);
      }
    },
    shots,
  );
}

async function settled(manager: Page): Promise<void> {
  await expect(manager.locator(".strip.indexing")).toHaveCount(0, { timeout: 60_000 });
  await expect(manager.locator("#manager p.status")).not.toHaveText(/so far/);
  await expect(manager.getByRole("row").first()).toBeVisible();
  await counted(manager);
}

async function loaded(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const image of document.querySelectorAll("img")) image.loading = "eager";
  });
  await expect.poll(() => page.locator("img").evaluateAll((images) => images.every((image) => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
}

const at = (address: string) => {
  const index = bookmarks.findIndex((bookmark) => bookmark.address === address);
  if (index < 0) throw new Error(`store-library.ts has no bookmark at ${address}`);
  return index;
};

test("store screenshots", async ({ context, extensionId, openManager, openPopup, withStore, extensionPage }) => {
  const managerUrl = `chrome-extension://${extensionId}/manager.html`;
  await mkdir(outDir, { recursive: true });

  const manager = await openManager();
  await manager.setViewportSize(SIZE);
  await expect(manager.getByRole("button", { name: "Import from this browser" })).toBeVisible();
  await rest(manager);
  await shot(manager, "first-run");

  const library = await seedLibrary(withStore, { collections, bookmarks });
  await send(extensionPage, { type: "saveSearch", name: "Long reads", query: "tag:longread", view: { type: "all" } });
  await send(extensionPage, { type: "saveSearch", name: "Weeknight dinners", query: "tag:recipe tag:weeknight", view: { type: "all" } });
  const stage = await context.newPage();
  await seedThumbnails(stage, withStore);
  const search = manager.getByRole("combobox", { name: "Search bookmarks" });

  await manager.goto(`${managerUrl}?id=${library.bookmarks[at("https://weeknightpot.com/red-lentil-dal/")]}`);
  await settled(manager);
  const pane = manager.getByRole("region", { name: "Bookmark" });
  await expect(pane).toContainText("Ingredients");
  await manager.getByRole("grid").focus();
  await rest(manager);
  await loaded(manager);
  await shot(manager, "list");
  await dark(manager, "list-dark");

  await manager.goto(managerUrl);
  await settled(manager);
  await manager.getByRole("button", { name: "Cards" }).click();
  await search.blur();
  await rest(manager);
  await loaded(manager);
  await shot(manager, "cards");
  await dark(manager, "cards-dark");
  await manager.getByRole("button", { name: "List" }).click();

  await manager.getByRole("grid").focus();
  const dal = manager.getByRole("row", { name: /Weeknight red lentil dal/ });
  while (!(await dal.evaluate((row) => row.matches(".active")))) await manager.keyboard.press("j");
  await manager.keyboard.press("Control+k");
  await expect(manager.getByRole("combobox", { name: "Command" })).toBeFocused();
  await expect(manager.getByRole("dialog", { name: "Commands" })).toContainText("Weeknight red lentil dal");
  await expect(manager.getByRole("listbox", { name: "Commands" }).getByRole("option").first()).toBeVisible();
  await shot(manager, "palette");
  await manager.keyboard.press("Escape");

  await manager.goto(`${managerUrl}?q=undo`);
  await settled(manager);
  await manager.getByRole("row", { name: /The case for slow software/ }).click();
  await pane.getByRole("link", { name: /^Read/ }).click();
  const reader = manager.getByRole("region", { name: "Saved text" });
  await expect(reader.locator("mark").first()).toBeVisible();
  await reader.evaluate((element) => element.scrollTo(0, 0));
  await expect(reader.getByRole("heading", { level: 1 })).toBeInViewport();
  await rest(manager);
  await loaded(manager);
  await shot(manager, "reader");

  await manager.goto(managerUrl);
  await settled(manager);
  for (const handle of ["maraokafor", "junedraws", "teolindqvist"]) await manager.getByRole("row", { name: new RegExp(`@${handle}`) }).getByRole("checkbox").check();
  const bar = manager.getByRole("toolbar", { name: "Selection" });
  await expect(bar).toContainText("3 selected");
  await bar.getByRole("button", { name: "Copy" }).click();
  await manager.getByRole("menuitem", { name: "Options…" }).click();
  const options = manager.getByRole("group", { name: "Copy options" });
  await options.getByRole("button", { name: "One line each" }).click();
  await expect(options.getByRole("status")).toHaveText(/^3 posts · /);
  await search.blur();
  await rest(manager);
  await shot(manager, "copy");
  await manager.keyboard.press("Escape");

  await manager.goto(`${managerUrl}?view=rules`);
  await manager.getByRole("button", { name: /^New( N)?$/ }).first().click();
  const picker = manager.getByRole("dialog", { name: "New rule" });
  await expect(picker).toBeVisible();
  await picker.getByRole("button", { name: /^Tag by site/ }).click();
  await manager.getByRole("button", { name: "Test", exact: true }).click();
  const results = manager.getByRole("region", { name: "Test results" });
  await expect(results.getByRole("status").first().locator("strong")).toHaveText(/^\d+ would change$/);
  await counted(manager);
  await rest(manager);
  await shot(manager, "rule-test");
  await dark(manager, "rule-test-dark");

  await manager.getByRole("button", { name: /^Apply to \d+$/ }).click();
  await expect(manager.getByRole("group", { name: "Last change" })).toContainText(/Tag by site changed \d+ bookmarks/);

  await manager.goto(`${managerUrl}?view=history`);
  const history = manager.getByRole("list", { name: "Changes, newest first" });
  await expect(history.getByRole("listitem").first()).toContainText("Tag by site");
  await history.getByRole("button", { name: /^Changed \d+ bookmarks/ }).first().click();
  await expect(history.getByRole("list", { name: "What changed" }).getByRole("listitem").first()).toBeVisible();
  await counted(manager);
  await rest(manager);
  await shot(manager, "history");

  await manager.goto(`${managerUrl}?view=settings&section=import-export`);
  const chooser = manager.waitForEvent("filechooser");
  await manager.getByRole("button", { name: "Choose a file" }).click();
  await (await chooser).setFiles({ name: "bookmarks.html", mimeType: "text/html", buffer: Buffer.from(IMPORT_FILE) });
  await expect(manager.getByRole("button", { name: /^Import \d+ bookmarks$/ })).toBeVisible();
  await counted(manager);
  await rest(manager);
  await shot(manager, "import-export");

  await context.route(SAVED_PAGE.address, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: SAVED_PAGE.html }));
  const tab = await context.newPage();
  await tab.goto(SAVED_PAGE.address);
  const popup = await openPopup(tab);
  await expectSaved(popup);
  const tags = popup.getByRole("combobox", { name: "Tags" });
  for (const tag of ["ocean", "field-trip"]) {
    await tags.fill(tag);
    await tags.press("Enter");
  }
  await expect(popup.getByRole("button", { name: "Remove field-trip" })).toBeVisible();
  await popup.getByRole("button", { name: "Add to a collection" }).click();
  await popup.getByRole("option").filter({ has: popup.locator(".name").getByText("Travel", { exact: true }) }).click();
  await popup.getByRole("combobox", { name: "Collections" }).press("Escape");
  await expect(popup.getByRole("group", { name: "Collections" }).locator(".chip-name")).toHaveText(["Travel"]);
  await popup.locator("body").click({ position: { x: 2, y: 2 } });
  await popup.evaluate(() => document.fonts.ready);
  // The popup's own element, at its width: headless Chromium can draw the popup's window wider.
  const popupImage = await popup.locator("#popup").screenshot();
  await stage.setViewportSize(SIZE);
  await stage.setContent(
    SAVED_PAGE.html.replace(
      "</body>",
      `<img alt="" style="position:absolute;top:8px;right:24px;box-shadow:0 12px 40px rgb(0 0 0 / 0.25);border-radius:8px" src="data:image/png;base64,${popupImage.toString("base64")}"></body>`,
    ),
  );
  await shot(stage, "popup");

  const manifest = JSON.parse(await readFile(manifestFile, "utf8")) as { name: string; description: string };
  const icon = (await readFile(iconFile)).toString("base64");
  await stage.setViewportSize({ width: 440, height: 280 });
  await stage.setContent(
    `<!doctype html><html><body style="margin:0;width:440px;height:280px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;background:#f4f5f7;font-family:system-ui,sans-serif;color:#1b1e23;text-align:center">` +
      `<img alt="" width="96" height="96" src="data:image/png;base64,${icon}">` +
      `<div style="font-size:40px;font-weight:700;letter-spacing:-0.5px"></div><div style="font-size:16px;color:#4a515c;max-width:360px"></div></body></html>`,
  );
  await stage.locator("div").nth(0).evaluate((element, text) => (element.textContent = text), manifest.name);
  await stage.locator("div").nth(1).evaluate((element, text) => (element.textContent = text), manifest.description);
  await shot(stage, "promo-small");
});
