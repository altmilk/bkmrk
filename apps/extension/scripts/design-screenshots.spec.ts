// Writes light and dark screenshots of the built Chrome extension into
// `SHOTS_DIR` or `apps/extension/test-results/design/`, and checks every
// screen against axe's WCAG 2.1 A and AA rules. Run with
// `pnpm --filter @bkmrk/extension design:screenshots`.
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { type ChromeApi, expect, expectSaved, holdWrites, releaseWrites, test } from "../e2e/fixtures.ts";
import { seedLibrary, type SeedBookmark } from "../e2e/library.ts";
import { bookmarks, collections, OPEN, pictures, rule, searches } from "./design-library.ts";

declare const chrome: ChromeApi;

const outDir = process.env.SHOTS_DIR ?? path.resolve(import.meta.dirname, "../test-results/design");
const SIZE = { width: 1280, height: 800 };

const SAVED_PAGE = {
  address: "https://en.wikipedia.org/wiki/Tide_pool",
  html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Tide pool - Wikipedia</title></head><body><main><article>
<h1>Tide pool</h1>
<p>A tide pool is a shallow pool of seawater that forms on a rocky shore when the tide goes out. Many pools hold water through the whole tidal cycle.</p>
<p>The animals and algae that live in them survive changes in temperature, salinity, and oxygen twice a day: anemones, mussels, barnacles, sea stars, and small fish.</p>
<p>Visit at low tide, step only on bare rock, and put back any rock you turn over.</p>
</article></main></body></html>`,
};

const send = <T>(page: Page, message: unknown) =>
  page.evaluate(async (message) => {
    const reply = (await chrome.runtime.sendMessage(message)) as { ok: boolean; result?: unknown; error?: string };
    if (!reply.ok) throw new Error(`${JSON.stringify(message)} failed: ${reply.error}`);
    return reply.result;
  }, message) as Promise<T>;

const violations: string[] = [];

async function shoot(page: Page, name: string, options: { fullPage?: boolean; element?: string } = {}): Promise<void> {
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const finite = document.getAnimations().filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity);
      await Promise.all(finite.map((animation) => animation.finished.catch(() => undefined)));
    });
    const file = path.join(outDir, `${name}-${theme}.png`);
    if (options.element === undefined) await page.screenshot({ path: file, fullPage: options.fullPage ?? false });
    else await page.locator(options.element).screenshot({ path: file });
    // Legacy mode runs axe inside the page; the default opens a tab, which closes the popup.
    const results = await new AxeBuilder({ page }).setLegacyMode().withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    for (const violation of results.violations) {
      violations.push(`${name} ${theme}: ${violation.id} (${violation.help}) at ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`);
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
}

/**
 * Shoots `page` at `width` pixels, and records as violations sideways
 * scrolling and, below 480 pixels, targets under 24 pixels a side. A
 * checkbox's label counts as its target, and links inside a sentence are
 * exempt, as in WCAG 2.5.8.
 */
async function shootAt(page: Page, width: number, name: string): Promise<void> {
  await page.setViewportSize({ width, height: 800 });
  await shoot(page, name);
  const problems = await page.evaluate((small) => {
    const found: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > root.clientWidth) found.push(`the page scrolls sideways by ${root.scrollWidth - root.clientWidth}px`);
    if (!small) return found;
    const controls = document.querySelectorAll<HTMLElement>(
      "a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab], [role=switch], [role=checkbox], [role=treeitem], [role=menuitem], [role=option], [role=row]",
    );
    for (const control of controls) {
      if (control.closest("[inert], .visually-hidden, [aria-hidden=true]") !== null) continue;
      if (!control.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const target = control.closest("label") ?? control;
      const rect = target.getBoundingClientRect();
      if (rect.width === 0 || rect.bottom <= 0 || rect.top >= innerHeight || rect.right <= 0 || rect.left >= innerWidth) continue;
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (hit === null || !(target.contains(hit) || hit.contains(target))) continue;
      const sentence = control.matches("a, .link") && control.parentElement?.matches("p, li") === true && (control.parentElement.textContent ?? "").trim() !== (control.textContent ?? "").trim();
      if (sentence) continue;
      if (rect.width < 24 || rect.height < 24) {
        const name = control.getAttribute("aria-label") ?? control.textContent?.trim().slice(0, 40) ?? "";
        found.push(`${control.tagName.toLowerCase()}${control.className ? `.${String(control.className).trim().split(/\s+/).join(".")}` : ""} “${name}” is ${Math.round(rect.width)}x${Math.round(rect.height)}`);
      }
    }
    return found;
  }, width < 480);
  for (const problem of problems) violations.push(`${name}: ${problem}`);
}

async function settled(manager: Page): Promise<void> {
  await expect(manager.locator(".strip.indexing")).toHaveCount(0, { timeout: 60_000 });
  await expect(manager.locator("#manager p.status")).not.toHaveText(/so far/);
  // Below 800 pixels an open bookmark hides the list, so rows count without being visible.
  await expect(manager.getByRole("row", { includeHidden: true }).first()).toBeAttached();
  await expect(manager.getByRole("treeitem", { name: /^Long reads, unread \d+$/, includeHidden: true })).toHaveCount(1);
}

/**
 * Holds the search index build before its next chunk read, with a write
 * transaction on `logState`, a store the build reads and the list doesn't.
 * Each `stepBuild` lets exactly one waiting read through.
 */
function holdBuild(page: Page): Promise<void> {
  return page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("bkmrk");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          // A transaction stays open while it has a request in flight.
          const hold = (started: () => void) => {
            const state = { holding: true };
            const store = db.transaction(["logState"], "readwrite").objectStore("logState");
            const spin = () => {
              if (state.holding) store.count().onsuccess = spin;
            };
            store.count().onsuccess = () => {
              started();
              spin();
            };
            return state;
          };
          let held = hold(resolve);
          Object.assign(window, {
            buildHold: {
              // The next hold is queued before this one ends, so it starts right after the read that was waiting, and before the build asks for the next.
              step: () =>
                new Promise<void>((started) => {
                  const previous = held;
                  held = hold(started);
                  previous.holding = false;
                }),
              release: () => {
                held.holding = false;
                db.close();
              },
            },
          });
        };
      }),
  );
}

function stepBuild(page: Page): Promise<void> {
  return page.evaluate(() => (window as unknown as { buildHold: { step(): Promise<void> } }).buildHold.step());
}

function releaseBuild(page: Page): Promise<void> {
  return page.evaluate(() => (window as unknown as { buildHold: { release(): void } }).buildHold.release());
}

test("design screenshots", async ({ extensionId, openManager, serviceWorker, withStore, extensionPage }) => {
  const managerUrl = `chrome-extension://${extensionId}/manager.html`;
  await mkdir(outDir, { recursive: true });

  const library = await seedLibrary(withStore, { collections, bookmarks });
  for (const search of searches) await send(extensionPage, { type: "saveSearch", ...search, view: { type: "all" } });
  await send(extensionPage, { type: "ruleCreate", name: rule.name, code: rule.code, permissions: [] });
  const open = library.bookmarks[OPEN];
  await withStore(async (store, { id, address }) => {
    const canvas = new OffscreenCanvas(480, 300);
    const context = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
    context.fillStyle = "#f4f1ec";
    context.fillRect(0, 0, 480, 300);
    context.fillStyle = "#9c3b36";
    context.fillRect(0, 0, 480, 34);
    context.fillStyle = "#c9c4bc";
    for (const [y, width] of [[70, 300], [100, 400], [124, 380], [148, 410], [172, 260], [206, 390], [230, 350]] as const) context.fillRect(28, y, width, 10);
    const blob = await canvas.convertToBlob({ type: "image/webp", quality: 0.8 });
    if (!(await store.writeImages(id as never, address, { thumbnail: { blob, width: 480, height: 300, capturedAt: Date.now() } })).thumbnail) throw new Error("the thumbnail wasn't written");
  }, { id: open, address: bookmarks[OPEN]?.address ?? "" });
  await withStore(
    async (store, items, { encodeThumbnail, PAGE_IMAGE_SOURCE }) => {
      for (const [i, item] of items.entries()) {
        const canvas = new OffscreenCanvas(item.width, item.height);
        const context = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
        const { width, height } = item;
        const hue = (i * 47 + 20) % 360;
        const short = Math.min(width, height);
        if (item.scene === "plate") {
          context.fillStyle = `hsl(${hue} 28% 38%)`;
          context.fillRect(0, 0, width, height);
          context.fillStyle = "#efe9df";
          context.beginPath();
          context.arc(width / 2, height / 2, short * 0.36, 0, Math.PI * 2);
          context.fill();
          context.fillStyle = `hsl(${(hue + 20) % 360} 60% 45%)`;
          context.beginPath();
          context.arc(width / 2, height / 2, short * 0.26, 0, Math.PI * 2);
          context.fill();
          context.fillStyle = "#4f7a3a";
          for (let leaf = 0; leaf < 9; leaf++) context.fillRect(width / 2 + Math.cos(leaf) * short * 0.15, height / 2 + Math.sin(leaf * 2) * short * 0.12, short * 0.03, short * 0.03);
        } else if (item.scene === "object") {
          context.fillStyle = "#f3f4f2";
          context.fillRect(0, 0, width, height);
          context.save();
          context.translate(width / 2, height / 2);
          context.rotate(-0.35);
          context.fillStyle = "#c9ced3";
          context.fillRect(-width * 0.38, -height * 0.05, width * 0.5, height * 0.1);
          context.fillStyle = "#1f2a2e";
          context.fillRect(width * 0.12, -height * 0.045, width * 0.28, height * 0.09);
          context.restore();
        } else if (item.scene === "banner") {
          const gradient = context.createLinearGradient(0, 0, width, height);
          gradient.addColorStop(0, `hsl(${hue} 45% 22%)`);
          gradient.addColorStop(1, `hsl(${(hue + 60) % 360} 50% 40%)`);
          context.fillStyle = gradient;
          context.fillRect(0, 0, width, height);
          context.fillStyle = "rgb(255 255 255 / 0.9)";
          context.fillRect(width * 0.08, height * 0.32, width * 0.5, height * 0.1);
          context.fillRect(width * 0.08, height * 0.48, width * 0.36, height * 0.1);
          context.fillStyle = "rgb(255 255 255 / 0.5)";
          context.fillRect(width * 0.08, height * 0.68, width * 0.24, height * 0.05);
        } else if (item.scene === "page") {
          context.fillStyle = "#ffffff";
          context.fillRect(0, 0, width, height);
          context.fillStyle = `hsl(${hue} 40% 30%)`;
          context.fillRect(0, 0, width, height * 0.1);
          context.fillStyle = "#1d232b";
          context.fillRect(width * 0.06, height * 0.17, width * 0.5, height * 0.05);
          context.fillStyle = "#c4c9cf";
          for (let line = 0; line < 9; line++) context.fillRect(width * 0.06, height * (0.3 + line * 0.065), width * (0.55 + ((line * 37) % 30) / 100), height * 0.025);
        } else {
          const sky = context.createLinearGradient(0, 0, 0, height);
          sky.addColorStop(0, "#5b8fc7");
          sky.addColorStop(1, "#d8e6f2");
          context.fillStyle = sky;
          context.fillRect(0, 0, width, height);
          context.fillStyle = "#6d6a62";
          context.beginPath();
          context.moveTo(0, height * 0.75);
          context.lineTo(width * 0.55, height * 0.28);
          context.lineTo(width, height * 0.7);
          context.lineTo(width, height);
          context.lineTo(0, height);
          context.fill();
          context.fillStyle = "#2f4a2c";
          context.fillRect(0, height * 0.82, width, height * 0.18);
        }
        const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
        const thumbnail = await encodeThumbnail(bytes, PAGE_IMAGE_SOURCE);
        if (thumbnail === undefined) throw new Error(`the picture of ${item.address} didn't encode`);
        const [bookmark] = (await store.db.bookmarks.where("address").equals(item.address).toArray()).filter((record) => !record.deleted);
        if (bookmark === undefined) throw new Error(`no bookmark at ${item.address}`);
        if (!(await store.writeImages(bookmark.id, item.address, { thumbnail: { ...thumbnail, capturedAt: Date.now() } })).thumbnail) throw new Error(`the picture of ${item.address} wasn't written`);
      }
    },
    pictures,
  );

  const manager = await openManager();
  await manager.setViewportSize(SIZE);

  await manager.goto(`${managerUrl}?id=${open}`);
  await settled(manager);
  await expect(manager.getByRole("region", { name: "Bookmark" }).getByRole("textbox", { name: "Title" })).toHaveValue("The case for slow software");
  await manager.getByRole("grid").focus();
  await expect(manager.locator(".key-footer")).toContainText("Archive");
  await shoot(manager, "1-manager");

  const pane = manager.getByRole("region", { name: "Bookmark" });
  const openBookmark = async (address: string) => {
    const index = bookmarks.findIndex((bookmark) => bookmark.address === address);
    await manager.goto(`${managerUrl}?id=${library.bookmarks[index]}`);
    await settled(manager);
    await expect(pane.getByRole("textbox", { name: "Note" })).toBeVisible();
  };
  await openBookmark("https://cooking.example/recipes/weeknight-red-lentil-dal");
  await expect(pane.getByRole("region", { name: "Recipe" })).toBeVisible();
  await manager.getByRole("grid").focus();
  await shoot(manager, "14-detail-recipe");

  await openBookmark("https://www.youtube.com/watch?v=shaping-a-boule");
  await expect(pane.getByRole("region", { name: "Video" })).toBeVisible();
  await manager.getByRole("grid").focus();
  await shoot(manager, "14b-detail-video");

  await openBookmark("https://github.com/fernpath/trellis");
  await expect(pane.getByRole("region", { name: "Repository" })).toBeVisible();
  await manager.getByRole("grid").focus();
  await shoot(manager, "14c-detail-repository");

  await openBookmark("https://gist.github.com/fernpath/7c1e9a4b2d6f80e3a5b9");
  await expect(pane.getByRole("region", { name: "Snippet" }).getByRole("list", { name: "3 files" })).toBeVisible();
  await manager.getByRole("grid").focus();
  await shoot(manager, "14y-detail-snippet");

  await openBookmark("https://www.nature.com/articles/s41586-026-09876-5");
  const paperAuthors = pane.getByRole("region", { name: "Paper" }).locator(".authors");
  await expect(paperAuthors).toHaveText(/^Ana Ferro, Dmitri Mensah, Maren Adeyemi, Yusuf Okafor, Ines Aalto, Tomasz Halloran, and 34 more$/);
  await manager.getByRole("grid").focus();
  await shoot(manager, "14d-detail-paper");
  await paperAuthors.getByRole("button", { name: "and 34 more" }).click();
  await expect(paperAuthors).toHaveText(/^Ana Ferro, Dmitri Mensah, .+, Zuzana Arakawa$/);
  await shoot(manager, "14e-detail-paper-authors");

  await openBookmark("https://stackoverflow.com/questions/79123456/why-does-my-kettle-timer-ring-twice");
  const asked = pane.getByRole("region", { name: "Question" });
  await expect(asked.locator("h3")).toHaveText(["Question", "Accepted answer"]);
  await expect(asked.getByRole("group", { name: "Question text" })).toBeVisible();
  const code = asked.locator("pre.code").last();
  expect(await code.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await pane.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await manager.getByRole("grid").focus();
  await shoot(manager, "14f-detail-question");

  await openBookmark("https://forum.example/t/sorting-out-nine-thousand-bookmarks/4821");
  const thread = pane.getByRole("region", { name: "Discussion" });
  await expect(thread).toContainText("412 comments · 688 points");
  await expect(thread.getByRole("button", { name: "Show all" })).toBeVisible();
  expect(await pane.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await manager.getByRole("grid").focus();
  await shoot(manager, "14g-detail-discussion");
  await thread.getByRole("button", { name: "Show all" }).click();
  await expect(thread.locator("pre.code")).toBeVisible();
  await shoot(manager, "14h-detail-discussion-open");
  await openBookmark("https://lobste.rs/s/k3x9qa/plain_text_notes_twenty_years_on");
  await expect(pane.getByRole("region", { name: "Discussion" })).toContainText("Links to fieldnotes.example");
  await manager.getByRole("grid").focus();
  await shoot(manager, "14i-detail-discussion-link");

  const paneFits = () => pane.evaluate((element) => element.scrollWidth <= element.clientWidth);
  await openBookmark("https://www.goodreads.com/book/show/91234567-the-salt-lantern");
  await expect(pane.getByRole("region", { name: "Book" })).toContainText("412 pages · ISBN 9781555550127");
  expect(await paneFits()).toBe(true);
  await manager.getByRole("grid").focus();
  await shoot(manager, "14j-detail-book");
  await openBookmark("https://letterboxd.com/film/tidewater-lights/");
  const movie = pane.getByRole("region", { name: "Movie or TV" });
  await expect(movie.getByRole("button", { name: "and 14 more" })).toBeVisible();
  expect(await paneFits()).toBe(true);
  await manager.getByRole("grid").focus();
  await shoot(manager, "14k-detail-movie");
  await movie.getByRole("button", { name: "and 14 more" }).click();
  await expect(movie.locator(".authors")).toContainText("Oswin Larkspur");
  await shoot(manager, "14l-detail-movie-open");
  await openBookmark("https://www.themoviedb.org/tv/240117-harbor-watch/season/2/episode/5");
  await expect(movie.locator(".byline").first()).toHaveText("Harbor Watch · S2 E5");
  await manager.getByRole("grid").focus();
  await shoot(manager, "14m-detail-episode");
  await openBookmark("https://nightshift.example/podcast/the-lighthouse-keepers/");
  await expect(pane.getByRole("region", { name: "Podcast" }).locator(".byline").first()).toHaveText("Stories From the Night Shift Collective · E42");
  expect(await paneFits()).toBe(true);
  await manager.getByRole("grid").focus();
  await shoot(manager, "14n-detail-podcast");
  await openBookmark("https://lanternmoth.bandcamp.com/album/harbor-lights");
  const album = pane.getByRole("region", { name: "Music" });
  await expect(album.locator(".tracks li")).toHaveCount(6);
  await manager.getByRole("grid").focus();
  await shoot(manager, "14o-detail-album");
  await album.getByRole("button", { name: "Show all 12" }).click();
  await expect(album.locator(".tracks li")).toHaveCount(12);
  await shoot(manager, "14p-detail-album-open");

  await openBookmark("https://luma.com/k3x9q2wd");
  const event = pane.getByRole("region", { name: "Event" });
  await expect(event.locator(".byline strong")).toHaveText("Sat, Dec 12, 2026, 8:00 PM – 11:00 PM UTC−6");
  expect(await paneFits()).toBe(true);
  await manager.getByRole("grid").focus();
  await shoot(manager, "14q-detail-event");
  await openBookmark("https://www.eventbrite.com/e/harbor-arts-winter-showcase-tickets-1987654321098");
  await expect(event.locator(".status")).toHaveText("Cancelled");
  await expect(event.getByRole("button", { name: "and 3 more" })).toBeVisible();
  expect(await paneFits()).toBe(true);
  await manager.getByRole("grid").focus();
  await shoot(manager, "14r-detail-event-cancelled");
  await event.getByRole("button", { name: "and 3 more" }).click();
  await expect(event.locator(".authors")).toContainText("Driftwood Radio");
  await shoot(manager, "14s-detail-event-cancelled-open");
  await openBookmark("https://tidepantry.example/");
  const place = pane.getByRole("region", { name: "Place" });
  await expect(place.locator("table.hours tr")).toHaveCount(4);
  expect(await paneFits()).toBe(true);
  await manager.getByRole("grid").focus();
  await shoot(manager, "14t-detail-place");
  await openBookmark("https://store.steampowered.com/app/2412345/Gull_Choir/");
  await expect(pane.getByRole("region", { name: "App or game" }).locator(".kind")).toHaveText("Game");
  expect(await paneFits()).toBe(true);
  await manager.getByRole("grid").focus();
  await shoot(manager, "14u-detail-game");
  await openBookmark("https://jobs.ashbyhq.com/lanternlabs/7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d");
  const job = pane.getByRole("region", { name: "Job" });
  await expect(job.locator(".byline")).toHaveText("Lantern Labs");
  expect(await paneFits()).toBe(true);
  await manager.getByRole("grid").focus();
  await shoot(manager, "14v-detail-job");
  await openBookmark("https://jobs.lever.co/gullsystems/5f0c2a1e-1b2c-4d3e-8f90-1234567890ab");
  await expect(job.locator(".status")).toHaveText("Closed");
  await expect(job.getByRole("button", { name: "and 2 more" })).toBeVisible();
  expect(await paneFits()).toBe(true);
  await manager.getByRole("grid").focus();
  await shoot(manager, "14w-detail-job-closed");
  await job.getByRole("button", { name: "and 2 more" }).click();
  await expect(job.locator(".authors")).toContainText("Amsterdam, Netherlands");
  await shoot(manager, "14x-detail-job-closed-open");

  await manager.goto(`${managerUrl}?q=${encodeURIComponent("type:video OR type:repository OR type:recipe OR type:article OR type:product")}&sort=newest`);
  await settled(manager);
  await expect(manager.getByRole("row", { name: /Shaping a boule/ }).locator(".detail")).toHaveText("Hearth & Crumb · 12:34");
  await expect(manager.getByRole("row", { name: /fernpath\/trellis/ }).locator(".detail")).toHaveText("Rust · 8.4K stars");
  await shoot(manager, "3b-list-types");
  await manager.goto(`${managerUrl}?q=${encodeURIComponent("type:snippet OR type:repository OR type:paper")}&sort=newest`);
  await settled(manager);
  await expect(manager.getByRole("row", { name: /Debounce a file watcher/ }).locator(".detail")).toHaveText("3 files · python");
  await shoot(manager, "3h-list-snippet");
  await manager.goto(`${managerUrl}?q=${encodeURIComponent("type:paper OR type:repository OR type:video")}&sort=newest`);
  await settled(manager);
  await expect(manager.getByRole("row", { name: /Lantern Networks/ }).locator(".detail")).toHaveText("Ferro et al. · 2026");
  await expect(manager.getByRole("row", { name: /shared circadian clock/ }).locator(".detail")).toHaveText("Ferro et al. · 2026");
  await shoot(manager, "3c-list-papers");
  await manager.goto(`${managerUrl}?q=${encodeURIComponent("type:question OR type:paper")}&sort=newest`);
  await settled(manager);
  const answered = manager.getByRole("row", { name: /kettle timer/ }).locator(".detail");
  await expect(answered).toHaveText("12 answers · accepted");
  await expect(answered.locator(".accepted svg")).toHaveCount(1);
  expect(await answered.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(manager.getByRole("row", { name: /boil faster/ }).locator(".detail")).toHaveText("No answers");
  await shoot(manager, "3d-list-questions");
  await manager.goto(`${managerUrl}?q=${encodeURIComponent("type:discussion OR type:question OR type:post")}&sort=newest`);
  await settled(manager);
  await expect(manager.getByRole("row", { name: /nine thousand bookmarks/ }).locator(".detail")).toHaveText("412 comments");
  await expect(manager.getByRole("row", { name: /twenty years on/ }).locator(".detail")).toHaveText("1 comment");
  await shoot(manager, "3e-list-discussions");
  await manager.goto(`${managerUrl}?q=${encodeURIComponent("type:book OR type:movie OR type:podcast OR type:music")}&sort=newest`);
  await settled(manager);
  for (const [title, fact] of [
    [/Salt Lantern/, "Mara Quillon"],
    [/Tidewater Lights/, "2024 · 1h 58m"],
    [/S2E5/, "S2 E5"],
    [/Lighthouse Keepers/, "Stories From the Night Shift Collective"],
    [/Harbor Lights/, "Lantern Moth"],
  ] as const) {
    const detail = manager.getByRole("row", { name: title }).locator(".detail");
    await expect(detail).toHaveText(fact);
    if (fact.includes(" · ")) expect(await detail.evaluate((element) => element.scrollWidth <= element.clientWidth), `${String(title)} fits its row`).toBe(true);
    else expect(await detail.evaluate((element) => getComputedStyle(element).textOverflow)).toBe("ellipsis");
  }
  await shoot(manager, "3f-list-media");
  await manager.goto(`${managerUrl}?q=${encodeURIComponent("type:event OR type:place OR type:app OR type:job")}&sort=newest`);
  await settled(manager);
  for (const [title, fact] of [
    [/Tide Pool Reading Series/, /^Dec 12( · Austin|, 2026)$/],
    [/Harbor Arts Winter Showcase/, /^Cancelled · Dec 19(, 2026)?$/],
    [/Tide Pantry/, /^Restaurant · Austin$/],
    [/Gull Choir on Steam/, /^Windows · \$4\.99$/],
    [/Platform Engineer/, /^Lantern Labs$/],
    [/Support Engineer/, /^Closed$/],
  ] as const) {
    const detail = manager.getByRole("row", { name: title }).locator(".detail");
    await expect(detail).toHaveText(fact);
    expect(await detail.evaluate((element) => element.scrollWidth <= element.clientWidth), `${String(title)} fits its row`).toBe(true);
  }
  await shoot(manager, "3g-list-places");

  await openBookmark("https://kitchenwares.example/knives/fibrox-pro-8-inch-chefs-knife");
  await pane.getByRole("button", { name: "More" }).click();
  await manager.keyboard.press("ArrowDown");
  await expect(manager.getByRole("menuitem", { name: /^Edit title/ })).toBeFocused();
  await shoot(manager, "15-detail-product");
  await manager.keyboard.press("Escape");

  await openBookmark("https://x.com/maraokafor/status/1862001");
  await expect(pane.getByRole("region", { name: "Post" })).toBeVisible();
  await manager.getByRole("grid").focus();
  await shoot(manager, "16-detail-post");

  await openBookmark("https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API");
  await expect(pane.getByText(/^Page text · \d+ words$/)).toBeVisible();
  await pane.getByRole("button", { name: "Remove saved text" }).click();
  await expect(pane.getByRole("group", { name: "Remove saved text?" })).toBeVisible();
  await shoot(manager, "18-detail-remove-text");
  await manager.keyboard.press("Escape");

  await openBookmark("https://web.dev/articles/rendering-performance");
  await pane.getByRole("button", { name: "Add to", exact: true }).click();
  await manager.getByRole("combobox", { name: "Tag or collection" }).fill("per");
  await expect(manager.getByRole("option", { name: /perf/ })).toHaveAttribute("aria-selected", "true");
  await shoot(manager, "19-file-picker");
  await manager.keyboard.press("Escape");

  await openBookmark(bookmarks[OPEN]?.address ?? "");
  await pane.getByRole("button", { name: "More" }).click();
  await manager.getByRole("menuitem", { name: "Edit address…" }).click();
  const addressDialog = manager.getByRole("dialog", { name: "Edit address" });
  await addressDialog.getByLabel("Address").fill(`${bookmarks[OPEN]?.address ?? ""}-2`);
  await expect(addressDialog.getByText(/^This is a different page, so bkmrk will remove the icon, thumbnail, and details/)).toBeVisible();
  await shoot(manager, "address-dialog");
  await manager.getByRole("dialog", { name: "Edit address" }).getByRole("button", { name: "Cancel" }).click();

  await manager.goto(`${managerUrl}?view=removed`);
  await expect(manager.getByRole("heading", { name: "Nothing removed" })).toBeVisible();
  await shoot(manager, "35-removed-empty");

  const gone = library.bookmarks.at(-1) as string;
  await withStore((store, id) => store.apply([{ kind: "bookmark", type: "delete", id: id as never }], { actor: { type: "user" } }), gone);
  await manager.goto(`${managerUrl}?id=${gone}`);
  await settled(manager);
  await expect(pane.getByRole("heading", { name: "Bookmark not found" })).toBeVisible();
  await manager.getByRole("grid").focus();
  await shoot(manager, "28h-not-found");

  const cardsShown = async () => {
    await expect(manager.locator(".viewport.cards [role=row]:not(.pending)").first()).toBeVisible();
    await expect(manager.locator(".viewport.cards [role=row].pending")).toHaveCount(0);
    await manager.evaluate(async () => {
      await Promise.all([...document.querySelectorAll<HTMLImageElement>(".viewport img")].map((image) => image.decode().catch(() => undefined)));
    });
  };
  await manager.goto(`${managerUrl}?q=${encodeURIComponent("type:post OR type:recipe OR type:product")}&sort=newest`);
  await settled(manager);
  await manager.getByRole("button", { name: "Cards" }).click();
  await cardsShown();
  const searchField = manager.getByRole("combobox", { name: "Search bookmarks" });
  await searchField.focus();
  await searchField.press("ArrowDown");
  await expect(manager.getByRole("grid")).toBeFocused();
  const activeTitle = () => manager.getByRole("grid").evaluate((grid) => document.getElementById(grid.getAttribute("aria-activedescendant") ?? "")?.querySelector(".title")?.textContent);
  await manager.keyboard.press("ArrowRight");
  await expect.poll(activeTitle).toBe("Weeknight red lentil dal");
  await manager.mouse.move(0, 799);
  await shoot(manager, "2-cards");
  const cardTitled = (title: string) => manager.getByRole("row").filter({ has: manager.locator(".title", { hasText: title }) });
  await cardTitled("Fibrox Pro 8-inch chef").hover();
  await cardTitled("Fibrox Pro 8-inch chef").getByRole("checkbox").click();
  await expect(manager.getByRole("toolbar", { name: "Selection" })).toBeVisible();
  await cardsShown();
  await cardTitled("Weeknight red lentil dal").locator(".foot").hover({ position: { x: 4, y: 4 } });
  await shoot(manager, "2-cards-ticked");
  await manager.keyboard.press("Escape");
  await expect(manager.getByRole("toolbar", { name: "Selection" })).toHaveCount(0);

  await manager.goto(`${managerUrl}?sort=newest`);
  await settled(manager);
  for (const [width, name] of [
    [1280, "cards-all"],
    [800, "cards-n800"],
    [600, "cards-n600"],
    [390, "cards-n390"],
  ] as const) {
    await manager.setViewportSize({ width, height: 800 });
    await cardsShown();
    if (width === 1280) await shoot(manager, name);
    else await shootAt(manager, width, name);
  }
  await manager.setViewportSize(SIZE);
  await manager.goto(`${managerUrl}?q=${encodeURIComponent("type:video OR type:recipe OR type:article")}&sort=newest`);
  await settled(manager);
  await cardsShown();
  await expect(manager.locator(".viewport.cards [role=row]").filter({ hasText: "Shaping a boule" }).locator(".blurb")).toBeVisible();
  await shoot(manager, "2b-cards-video");
  await manager.goto(`${managerUrl}?q=${encodeURIComponent("type:repository OR type:video OR type:recipe")}&sort=newest`);
  await settled(manager);
  await cardsShown();
  await expect(manager.locator(".viewport.cards [role=row]").filter({ hasText: "fernpath/trellis" }).locator(".topics")).toBeVisible();
  await shoot(manager, "2c-cards-repository");
  await manager.goto(`${managerUrl}?q=${encodeURIComponent("type:snippet OR type:repository OR type:video")}&sort=newest`);
  await settled(manager);
  await cardsShown();
  await expect(manager.locator(".viewport.cards [role=row]").filter({ hasText: "Debounce a file watcher" }).locator("pre.code-lines")).toContainText("class Debounce:");
  await shoot(manager, "2i-cards-snippet");
  await manager.goto(`${managerUrl}?q=${encodeURIComponent("type:paper OR type:repository")}&sort=newest`);
  await settled(manager);
  await cardsShown();
  await expect(manager.locator(".viewport.cards [role=row]").filter({ hasText: "shared circadian clock" }).locator(".facts")).toHaveText("Ana Ferro, Dmitri Mensah, Maren Adeyemi, and 37 more");
  await shoot(manager, "2d-cards-paper");
  await manager.goto(`${managerUrl}?q=${encodeURIComponent("type:question OR type:paper")}&sort=newest`);
  await settled(manager);
  await cardsShown();
  const questionCard = manager.locator(".viewport.cards [role=row]").filter({ hasText: "kettle timer" });
  await expect(questionCard.locator(".answer-label")).toHaveText("Accepted answer");
  expect(await questionCard.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await shoot(manager, "2e-cards-question");
  await manager.goto(`${managerUrl}?q=${encodeURIComponent("type:discussion OR type:question")}&sort=newest`);
  await settled(manager);
  await cardsShown();
  const threadCard = manager.locator(".viewport.cards [role=row]").filter({ hasText: "nine thousand bookmarks" });
  await expect(threadCard).toContainText("412 comments");
  expect(await threadCard.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await shoot(manager, "2f-cards-discussion");
  await manager.goto(`${managerUrl}?q=${encodeURIComponent("type:book OR type:movie OR type:podcast OR type:music")}&sort=newest`);
  await settled(manager);
  await cardsShown();
  const workCards = manager.locator(".viewport.cards [role=row]");
  await expect(workCards).toHaveCount(5);
  await expect(workCards.filter({ hasText: "Harbor Lights" }).locator(".lines li")).toHaveText(["Low Tide Static", "Gull Choir", "Bellbuoy", "9 more"]);
  for (const card of await workCards.all()) {
    expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await card.locator(".venue").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  }
  await shoot(manager, "2g-cards-media");
  await manager.goto(`${managerUrl}?q=${encodeURIComponent("type:event OR type:place OR type:app OR type:job")}&sort=newest`);
  await settled(manager);
  await cardsShown();
  const placeCards = manager.locator(".viewport.cards [role=row]");
  await expect(placeCards).toHaveCount(6);
  await expect(placeCards.filter({ hasText: "Harbor Arts" }).locator(".status")).toHaveText("Cancelled");
  await expect(placeCards.filter({ hasText: "Support Engineer" }).locator(".status")).toHaveText("Closed");
  for (const card of await placeCards.all()) expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await shoot(manager, "2h-cards-places");
  await manager.getByRole("button", { name: "List" }).click();

  const readerOf = (address: string) => library.bookmarks[bookmarks.findIndex((bookmark) => bookmark.address === address)] as string;
  const typeface = manager.getByRole("button", { name: "Typeface" });
  const chooseTypeface = async (name: "Sans" | "Serif") => {
    await typeface.click();
    await manager.getByRole("menu", { name: "Typeface" }).getByRole("menuitemradio", { name }).click();
    await expect(manager.locator(".reader")).toHaveClass(name === "Serif" ? /\bserif\b/ : /^(?!.*\bserif\b)/);
  };
  const readers = [
    { name: "10-reader-article", id: open, from: "" },
    { name: "11-reader-recipe", id: readerOf("https://cooking.example/recipes/weeknight-red-lentil-dal"), from: "" },
    { name: "11b-reader-video", id: readerOf("https://www.youtube.com/watch?v=shaping-a-boule"), from: "" },
    { name: "12-reader-post", id: readerOf("https://x.com/maraokafor/status/1862001"), from: `&c=${library.collections["Posts"]}` },
    { name: "13-reader-highlight", id: readerOf("https://sqlite.org/wal.html"), from: "&q=rollback" },
    { name: "11c-reader-snippet", id: readerOf("https://gist.github.com/fernpath/7c1e9a4b2d6f80e3a5b9"), from: "" },
    { name: "11d-reader-docs-code", id: readerOf("https://docs.example/kettle/start"), from: "" },
    { name: "11e-reader-quote", id: readerOf("https://essays.example/the-harbor-wall"), from: "" },
  ];
  const read = async (id: string | undefined, from: string) => {
    await manager.goto(`${managerUrl}?view=read&id=${id}${from}`);
    await expect(manager.locator(".reader div.body")).toBeVisible();
    await expect(manager.locator(".reader .bar .verbs")).toBeVisible();
    await manager.evaluate(() => document.fonts.ready);
  };
  for (const { name, id, from } of readers) {
    await read(id, from);
    await shoot(manager, name);
  }
  await read(open, "");
  await chooseTypeface("Serif");
  await typeface.click();
  await expect(manager.getByRole("menu", { name: "Typeface" }).getByRole("menuitemradio", { name: "Serif" })).toBeFocused();
  await shoot(manager, "10b-reader-serif");
  await manager.keyboard.press("Escape");
  for (const { name, id, from } of readers.slice(1)) {
    await read(id, from);
    await shoot(manager, `${name}-serif`);
  }
  for (const [width, name] of [
    [800, "76d-n800-reader"],
    [600, "77d-n600-reader"],
    [390, "78d-n390-reader"],
  ] as const) {
    await manager.setViewportSize({ width, height: 800 });
    await read(open, "");
    await chooseTypeface("Sans");
    await manager.locator(".reader .scroll").focus();
    await shootAt(manager, width, name);
    await chooseTypeface("Serif");
    await manager.locator(".reader .scroll").focus();
    await shoot(manager, `${name}-serif`);
  }
  await chooseTypeface("Sans");
  await manager.setViewportSize(SIZE);

  await manager.goto(`${managerUrl}?c=${library.collections["Research"]}`);
  await settled(manager);
  await manager.getByRole("button", { name: "New collection" }).click();
  const create = manager.getByRole("dialog", { name: "New collection" });
  await create.getByLabel("Name").fill("Compilers");
  await shoot(manager, "27c-new-collection");
  await create.getByRole("button", { name: "Cancel" }).click();
  await manager.getByRole("treeitem", { name: /^Research/ }).click({ button: "right" });
  await expect(manager.getByRole("menu", { name: "Research" })).toBeVisible();
  await shoot(manager, "27a-sidebar-menu");
  await manager.getByRole("menuitem", { name: "Delete…" }).click();
  await expect(manager.getByRole("dialog", { name: "Delete Research?" })).toBeVisible();
  await shoot(manager, "27d-delete-collection");
  await manager.getByRole("dialog", { name: "Delete Research?" }).getByRole("button", { name: "Cancel" }).click();

  await manager.getByRole("button", { name: "Save tabs" }).click();
  const saveTabs = manager.getByRole("dialog", { name: "Save all tabs" });
  await saveTabs.getByRole("switch", { name: "With page text" }).check();
  await shoot(manager, "27e-save-tabs");
  await saveTabs.getByRole("button", { name: "Cancel" }).click();

  await manager.locator(".view-heading").getByRole("button", { name: "More" }).click();
  await expect(manager.getByRole("menu", { name: /^Research · \d+ bookmarks$/ })).toBeVisible();
  await shoot(manager, "29a-list-more-menu");
  await manager.getByRole("menuitem", { name: "Summary" }).click();
  await expect(manager.getByRole("region", { name: "Summary" }).getByRole("button").first()).toBeVisible();
  await manager.locator(".view-heading").getByRole("button", { name: "Close Summary" }).focus();
  await shoot(manager, "29b-summary");
  await manager.locator(".view-heading").getByRole("button", { name: "Close Summary" }).click();
  await expect(manager.getByRole("region", { name: "Summary" })).toHaveCount(0);

  const field = manager.getByRole("combobox", { name: "Search bookmarks" });
  await manager.goto(managerUrl);
  await settled(manager);
  await field.focus();
  await manager.keyboard.press("Control+Space");
  await expect(manager.getByRole("listbox", { name: "Filter keys" })).toBeVisible();
  await shoot(manager, "20-search-keys");
  await manager.keyboard.press("Escape");
  await field.pressSequentially("tag:ba");
  await expect(manager.getByRole("listbox", { name: "Suggestions" }).getByRole("option", { name: /^tag:baking/ })).toBeVisible();
  await shoot(manager, "21-search-tag-values");

  await manager.goto(managerUrl);
  await settled(manager);
  await field.pressSequentially("tag:recipe lentil");
  await expect(manager.getByRole("button", { name: "Edit filter tag:recipe" })).toBeVisible();
  await expect(manager.locator("#manager p.status")).toHaveText(/^1 of \d+$/);
  await manager.getByRole("grid").focus();
  await shoot(manager, "22-search-results");
  await manager.getByRole("button", { name: "Save search", exact: true }).click();
  const saveDialog = manager.getByRole("dialog", { name: "Save search" });
  await saveDialog.getByLabel("Name").fill("Weeknight lentils");
  await shoot(manager, "23-save-search-dialog");
  await saveDialog.getByRole("button", { name: "Cancel" }).click();

  await manager.goto(managerUrl);
  await settled(manager);
  await manager.getByRole("treeitem", { name: /^Long reads, unread/ }).click();
  await field.pressSequentially("site:theatlantic.com ");
  await expect(manager.locator(".view-heading .badge", { hasText: "Edited" })).toBeVisible();
  await expect(manager.getByRole("row")).toHaveCount(1);
  await manager.getByRole("button", { name: "Update", exact: true }).focus();
  await shoot(manager, "24-saved-search-edited");

  await manager.goto(`${managerUrl}?c=${library.collections["Posts"]}&q=lentil`);
  await expect(manager.locator(".empty-search h2")).toHaveText("No matches in Posts");
  await expect(manager.locator(".empty-search p")).toHaveText(/^Nothing here has lentil\. \d+ bookmarks? elsewhere do(es)?\.$/);
  await manager.locator(".empty-search").getByRole("link", { name: "Search all" }).focus();
  await shoot(manager, "25-search-none");

  await manager.goto(`${managerUrl}?q=${encodeURIComponent("before:2026-13-40 sqlite")}`);
  await expect(manager.getByRole("list", { name: "Problems with the search" })).toBeVisible();
  await expect(manager.getByRole("row").first()).toBeVisible();
  await field.focus();
  await manager.keyboard.press("End");
  await shoot(manager, "26-search-problem");

  await manager.goto(`${managerUrl}?view=tags`);
  const tagLink = manager.getByRole("list", { name: "Tags" }).getByRole("link", { name: /^recipe / });
  await tagLink.focus();
  await manager.keyboard.press("Shift+F10");
  await manager.keyboard.press("End");
  await manager.keyboard.press("ArrowUp");
  await expect(manager.getByRole("menuitem", { name: "Rename…" })).toBeFocused();
  await shoot(manager, "27b-tags-view");
  await manager.keyboard.press("Escape");

  for (const [width, list, opened] of [
    [800, "76a-n800-list", "76b-n800-bookmark-open"],
    [600, "77a-n600-list", "77b-n600-bookmark-open"],
    [390, "78a-n390-list", "78b-n390-bookmark-open"],
  ] as const) {
    await manager.setViewportSize({ width, height: 800 });
    await manager.goto(`${managerUrl}?sort=newest&id=${open}`);
    await settled(manager);
    if (width === 800) await manager.getByRole("grid").focus();
    else await expect(pane).toBeFocused();
    await expect(pane.getByRole("textbox", { name: "Title" })).toHaveValue("The case for slow software");
    await shootAt(manager, width, opened);
    await manager.keyboard.press("Escape");
    await expect(pane).toHaveCount(0);
    await expect(manager.getByRole("grid")).toBeFocused();
    await shootAt(manager, width, list);
  }
  await manager.setViewportSize(SIZE);
  // The pointer on a toast holds it while the screens are written.
  const held = async (text: string | RegExp) => {
    await expect(manager.locator(".toast-text")).toHaveText(text);
    await manager.locator(".toast-text").hover();
  };
  const archive = async (title: string) => {
    await manager.getByRole("row").filter({ hasText: title }).click();
    await manager.keyboard.press("Escape");
    await expect(manager.getByRole("region", { name: "Bookmark" })).toHaveCount(0);
    await manager.keyboard.press("e");
  };
  await manager.goto(`${managerUrl}?sort=newest`);
  await settled(manager);
  await archive("Write-Ahead Logging");
  await held("Archived “Write-Ahead Logging”");
  await shoot(manager, "28f-toast-archive");
  await archive("Rosemary focaccia");
  await held("Archived “Rosemary focaccia”");
  await shoot(manager, "32-undo-toast");
  await manager.keyboard.press("ControlOrMeta+z");
  await held("Undid: Archived “Rosemary focaccia”");
  await shoot(manager, "33-redo-toast");


  await manager.goto(`${managerUrl}?sort=newest`);
  await settled(manager);
  await manager.getByRole("row").filter({ hasText: "IndexedDB API" }).hover();
  await manager.mouse.down();
  const over = await manager.getByRole("treeitem", { name: /^Reading list/ }).boundingBox();
  if (over === null) throw new Error("Reading list isn't shown");
  await manager.mouse.move(over.x + 40, over.y + over.height / 2, { steps: 8 });
  await expect(manager.locator("#sidebar .drop-target")).toHaveText(/Reading list/);
  await shoot(manager, "27e-drag-to-collection");
  await manager.keyboard.press("Escape");
  await manager.mouse.up();

  await manager.setViewportSize({ width: 800, height: 800 });
  await manager.goto(managerUrl);
  await manager.getByRole("button", { name: "Library" }).click();
  await settled(manager);
  for (const [width, name] of [
    [800, "76h-n800-drawer-open"],
    [600, "n600-drawer-open"],
    [390, "n390-drawer-open"],
  ] as const) {
    await shootAt(manager, width, name);
  }
  await manager.keyboard.press("Escape");
  await manager.setViewportSize(SIZE);

  const tickPosts = async () => {
    await manager.goto(`${managerUrl}?c=${library.collections["Posts"]}&sort=newest`);
    await settled(manager);
    await manager.getByRole("row").first().click();
    await manager.keyboard.press("ControlOrMeta+a");
    for (const title of ["Charge more", "Ship the smallest thing"]) await manager.getByRole("row").filter({ hasText: title }).click();
    await expect(bar.locator(".count")).toHaveText("12 selected");
  };
  const bar = manager.getByRole("toolbar", { name: "Selection" });
  const selection = manager.getByRole("region", { name: "Selection" });
  await tickPosts();
  await expect(selection.getByRole("heading", { level: 2 })).toHaveText("12 posts");
  await expect(selection.locator(".document")).toContainText("## ");
  await bar.getByRole("button", { name: "Copy", exact: true }).click();
  const copyMenu = manager.getByRole("menu", { name: /^Markdown/ });
  await expect(copyMenu.locator(".label")).toHaveText(/^Markdown · 12 posts · about [\d,]+ tokens$/);
  await shoot(manager, "3-select");
  await manager.keyboard.press("Escape");

  for (const [name, permissions] of [
    ["Tag by site", []],
    ["File recipes under Cooking", []],
    ["Reading time", []],
    ["Archive unread after 90 days", []],
    ["Dead links", ["network"]],
    ["Flag likely duplicates", []],
  ] as const) {
    await send(extensionPage, { type: "ruleCreate", name, code: "export default () => {};", permissions });
  }
  await bar.getByRole("button", { name: "More" }).click();
  await manager.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: "Run rule…" }).click();
  const runMenu = manager.getByRole("menu", { name: "Run rule · 12 selected" });
  await expect(runMenu.getByRole("menuitem")).toHaveCount(8);
  await manager.mouse.move(640, 70);
  await manager.keyboard.press("Home");
  while (!(await runMenu.getByRole("menuitem", { name: rule.name }).evaluate((item) => item === document.activeElement))) await manager.keyboard.press("ArrowDown");
  await shoot(manager, "48-run-rule-menu");
  await manager.keyboard.press("Escape");

  await bar.getByRole("button", { name: "Add to" }).click();
  await expect(manager.getByRole("option", { name: /^perf \d/ })).toHaveAttribute("aria-checked", "mixed");
  await shoot(manager, "selection-file-picker");
  await manager.keyboard.press("Escape");

  await bar.getByRole("button", { name: "More" }).click();
  await manager.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: "Remove…" }).click();
  await expect(manager.getByRole("dialog", { name: "Remove 12 bookmarks?" })).toBeVisible();
  await shoot(manager, "selection-remove");
  await manager.keyboard.press("Escape");

  for (const [width, name] of [
    [800, "76c-n800-selection"],
    [600, "77c-n600-selection"],
    [390, "78c-n390-selection"],
  ] as const) {
    await manager.setViewportSize({ width, height: 800 });
    await expect(selection).toHaveCount(0);
    await manager.getByRole("grid").focus();
    await shootAt(manager, width, name);
  }
  await manager.setViewportSize(SIZE);
  await tickPosts();
  await bar.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(copyMenu.locator(".label")).toHaveText(/^Markdown · 12 posts · about [\d,]+ tokens$/);
  await copyMenu.getByRole("menuitem", { name: "Options…" }).click();
  const preview = manager.getByRole("region", { name: "Markdown" });
  await preview.getByRole("button", { name: "Full" }).click();
  for (const [name, on] of [["Details", true], ["Counts", false], ["Notes", true], ["Tags", false], ["Collections", false], ["Saved date", true]] as const) await preview.getByRole("checkbox", { name }).setChecked(on);
  await expect(preview.getByRole("status")).toHaveText(/^\d+ posts · [\d,]+ characters · about [\d,]+ tokens$/);
  await preview.getByRole("checkbox", { name: "Saved date" }).focus();
  await manager.keyboard.press("Tab");
  await expect(preview.getByRole("button", { name: "Sections" })).toBeFocused();
  await shoot(manager, "3b-copy-preview");
  for (const width of [600, 390]) await shootAt(manager, width, `n${width}-copy-preview`);
  await manager.setViewportSize(SIZE);
  await preview.getByRole("button", { name: "Copy", exact: true }).click();
  await held(/^Copied \d+ posts · about [\d,]+ tokens$/);
  await shoot(manager, "28g-toast-copy");

  await manager.bringToFront();
  const titled = (start: string) => library.bookmarks[bookmarks.findIndex((bookmark) => bookmark.title?.startsWith(start))] as string;
  await withStore((store, id) => store.apply([{ kind: "bookmark", type: "update", id: id as never, set: { archived: false } }], { actor: { type: "user" } }), titled("Write-Ahead Logging"));
  await manager.goto(`${managerUrl}?view=history`);
  const history = manager.getByRole("list", { name: "Changes, newest first" });
  await expect(history.locator(".summary").filter({ hasText: "Undid: Archived “Rosemary focaccia”" })).toBeVisible();
  await history.getByRole("button", { name: "Undo: Archived “Write-Ahead Logging”." }).click();
  await expect(history.locator(".stuck")).toHaveText("Nothing undone; it was changed since.");
  await history.getByRole("button", { name: /^Saved \d+ bookmarks/ }).click();
  await expect(history.getByRole("list", { name: "What changed" }).getByRole("listitem").first()).toBeVisible();
  await manager.locator(".title-bar h2").click();
  await manager.keyboard.press("j");
  await expect(history.getByRole("button", { expanded: false }).first()).toBeFocused();
  await history.locator(".stuck").scrollIntoViewIfNeeded();
  await shoot(manager, "30-history");

  await manager.goto(`${managerUrl}?view=history&id=${open}`);
  await expect(manager.locator(".title-bar .token")).toHaveText("The case for slow software");
  await expect(manager.getByRole("region", { name: "Bookmark" }).getByLabel("Title")).toHaveValue("The case for slow software");
  await manager.locator(".title-bar h2").click();
  await manager.keyboard.press("j");
  await manager.keyboard.press("Enter");
  await expect(history.getByRole("list", { name: "What changed" })).toBeVisible();
  await shoot(manager, "31-history-bookmark");

  const removeAll = (ids: string[]) =>
    withStore(async (store, ids) => {
      for (const id of ids) await store.apply([{ kind: "bookmark", type: "delete", id: id as never }], { actor: { type: "user" } });
    }, ids);
  await removeAll([titled("Ask HN: How do you organize")]);
  await withStore(
    async (_store, dayMs, bundle) => {
      const later = await bundle.openStore("bkmrk", { now: () => Date.now() + 31 * dayMs });
      try {
        await later.expireText();
      } finally {
        later.close();
      }
    },
    24 * 60 * 60 * 1000,
  );
  await removeAll([titled("Shaping a boule"), titled("Rendering performance"), titled("Half Dome permits"), titled("CSS grid layout")]);
  await seedLibrary(withStore, { bookmarks: [{ address: "https://web.dev/articles/rendering-performance", title: "Rendering performance" }] });
  await manager.goto(`${managerUrl}?view=removed`);
  const removedGrid = manager.getByRole("grid", { name: "Removed bookmarks" });
  await expect(removedGrid.getByText("Saved again at this address")).toBeVisible();
  await expect(removedGrid.getByText("Text erased").first()).toBeVisible();
  for (const start of ["Half Dome permits", "CSS grid layout", "Shaping a boule"]) await removedGrid.getByRole("checkbox", { name: new RegExp(`^Select ${start}`) }).check();
  await expect(manager.getByRole("toolbar", { name: "Selection" })).toContainText("3 selected");
  await shoot(manager, "34-removed");

  await seedLibrary(withStore, { bookmarks: Array.from({ length: 20_000 }, (_, i) => ({ address: `https://archive.example/item/${i}`, title: `Archived item ${i}`, age: 400 + i / 100 })) });
  await serviceWorker.evaluate(() => chrome.offscreen.closeDocument());
  await extensionPage.evaluate(async () => void (await (await navigator.storage.getDirectory()).getDirectoryHandle("search")).getFileHandle("damaged", { create: true }));
  await holdBuild(extensionPage);
  await manager.bringToFront();
  await manager.goto(`${managerUrl}?q=transactions`);
  // Steps until the build's first commit makes the library's own bookmarks searchable. A step lets at most one read
  // through, so the build can't finish here; the limit only ends a build that never commits.
  for (let step = 0; (await send<{ documents: number }>(extensionPage, { type: "searchStats" })).documents === 0; step++) {
    expect(step, "steps before the build's first commit").toBeLessThan(1_000);
    await stepBuild(extensionPage);
  }
  await expect(manager.getByRole("row").first()).toBeVisible();
  await manager.getByRole("button", { name: "Dismiss" }).click();
  await expect(manager.locator(".strip.indexing progress")).toBeVisible();
  await expect(manager.locator("#manager p.status")).toHaveText(/so far$/);
  await manager.mouse.move(700, 600);
  await field.focus();
  await manager.keyboard.press("ArrowDown");
  await expect(manager.getByRole("grid")).toBeFocused();
  await shoot(manager, "28e-indexing");
  await releaseBuild(extensionPage);

  expect(violations).toEqual([]);
});

function bookmarkFile(entries: { address: string; title: string; tags?: string[]; folder?: string[]; age?: number }[]): string {
  interface Folder {
    folders: Map<string, Folder>;
    links: string[];
  }
  const root: Folder = { folders: new Map(), links: [] };
  const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
  for (const entry of entries) {
    let folder = root;
    for (const name of entry.folder ?? []) {
      let next = folder.folders.get(name);
      if (next === undefined) folder.folders.set(name, (next = { folders: new Map(), links: [] }));
      folder = next;
    }
    const added = Math.round((Date.now() - (entry.age ?? 0) * 24 * 60 * 60 * 1000) / 1000);
    folder.links.push(`<DT><A HREF="${escape(entry.address)}" ADD_DATE="${added}"${entry.tags?.length ? ` TAGS="${escape(entry.tags.join(","))}"` : ""}>${escape(entry.title)}</A>`);
  }
  const write = (folder: Folder): string => [...[...folder.folders].map(([name, inner]) => `<DT><H3>${escape(name)}</H3>\n<DL><p>\n${write(inner)}</DL><p>`), ...folder.links].join("\n") + "\n";
  return `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n${write(root)}</DL><p>\n`;
}

test("palette and keys screenshots", async ({ openManager, withStore, extensionPage }) => {
  await mkdir(outDir, { recursive: true });
  const before = violations.length;
  await seedLibrary(withStore, { collections, bookmarks });
  for (const search of searches) await send(extensionPage, { type: "saveSearch", ...search, view: { type: "all" } });
  await send(extensionPage, { type: "ruleCreate", name: rule.name, code: rule.code, permissions: [] });
  const manager = await openManager();
  await manager.setViewportSize(SIZE);
  await settled(manager);
  const grid = manager.getByRole("grid", { name: "Bookmarks" });
  const active = () => grid.evaluate((element) => document.getElementById(element.getAttribute("aria-activedescendant") ?? "")?.querySelector(".title")?.textContent ?? "");
  const palette = manager.locator("dialog.palette");
  const field = palette.locator("input[role=combobox]");

  await manager.getByRole("combobox", { name: "Search bookmarks" }).press("ArrowDown");
  await expect(grid).toBeFocused();
  for (let i = 0; i < 20 && (await active()) !== "The case for slow software"; i++) await manager.keyboard.press("j");
  expect(await active()).toBe("The case for slow software");
  await manager.mouse.move(700, 790);
  await manager.keyboard.press("ControlOrMeta+k");
  await expect(palette.getByRole("group").first()).toHaveAccessibleName("This bookmark: The case for slow software");
  await expect(palette.locator(".heading .aside")).toHaveText(/^about [\d,]+ tokens$/);
  await shoot(manager, "44-palette-bookmark");
  await field.fill("arch");
  await expect(palette.locator("[role=option]").last()).toHaveText(/^Search for “arch”/);
  await shoot(manager, "44b-palette-query");
  await manager.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);

  await manager.keyboard.press("g");
  await manager.keyboard.press("c");
  await expect(manager.getByRole("dialog", { name: "Go to collection" }).getByRole("option").first()).toBeVisible();
  await shoot(manager, "44c-palette-collection");
  await manager.keyboard.press("Escape");
  await manager.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);

  await manager.keyboard.press("Home");
  for (let i = 0; i < 5; i++) {
    await manager.keyboard.press("x");
    await manager.keyboard.press("j");
  }
  await manager.keyboard.press("ControlOrMeta+k");
  await expect(palette.getByRole("group").first()).toHaveAccessibleName("5 selected");
  await expect(palette.locator(".heading .aside")).toHaveText(/^about [\d,]+ tokens$/);
  await shoot(manager, "44d-palette-selection");
  await manager.keyboard.press("Escape");
  await manager.keyboard.press("Escape");

  await manager.keyboard.press("ControlOrMeta+k");
  await field.fill("xyzzy");
  await expect(palette.getByRole("status")).toHaveText("No commands match.");
  await shoot(manager, "44e-palette-none");
  await manager.keyboard.press("Escape");

  await grid.focus();
  await manager.keyboard.press("?");
  await expect(manager.getByRole("dialog", { name: "Keys" })).toBeVisible();
  await shoot(manager, "45-keys");
  await manager.keyboard.press("Escape");
  expect(violations.slice(before), "axe violations").toEqual([]);
});

test("first-run screenshots", async ({ openManager }) => {
  await mkdir(outDir, { recursive: true });
  const before = violations.length;
  const manager = await openManager();
  await manager.setViewportSize(SIZE);
  await expect(manager.getByRole("button", { name: "Import from this browser" })).toBeFocused();
  await expect(manager.getByRole("complementary", { name: "Keep bkmrk in the toolbar" })).toBeVisible();
  await manager.mouse.move(700, 790);
  await shoot(manager, "74-first-run-pin-hint");
  await manager.getByRole("button", { name: "Dismiss" }).click();
  await manager.getByRole("button", { name: "Import from this browser" }).focus();
  await shoot(manager, "6-empty");
  for (const [width, name] of [
    [800, "76g-n800-first-run"],
    [600, "77g-n600-first-run"],
    [390, "78g-n390-first-run"],
  ] as const) {
    await shootAt(manager, width, name);
  }
  expect(violations.slice(before), "axe violations").toEqual([]);
});

function libraryFile(): string {
  const parents = new Map(collections.map((collection) => [collection.name, collection.parent]));
  const path = (name: string): string[] => {
    const parent = parents.get(name);
    return parent === undefined ? [name] : [...path(parent), name];
  };
  return bookmarkFile(bookmarks.map((bookmark: SeedBookmark) => ({ address: bookmark.address, title: bookmark.title, tags: bookmark.tags ?? [], folder: bookmark.collections?.[0] === undefined ? [] : path(bookmark.collections[0]), age: bookmark.age ?? 0 })));
}

test("settings screenshots", async ({ extensionId, openManager, withStore, extensionPage }) => {
  const managerUrl = `chrome-extension://${extensionId}/manager.html`;
  await mkdir(outDir, { recursive: true });
  const before = violations.length;
  const choose = async (page: Page, button: string, name: string, content: string) => {
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: button }).click();
    await (await chooser).setFiles({ name, mimeType: "text/html", buffer: Buffer.from(content) });
  };

  const manager = await openManager();
  await manager.setViewportSize(SIZE);
  await choose(manager, "Choose a file instead", "bookmarks.html", libraryFile());
  await expect(manager).toHaveURL(/\?view=settings&section=import-export$/);
  await manager.getByRole("button", { name: /^Import \d+ bookmarks$/ }).click();
  await expect(manager.getByText(/^Imported \d+ new bookmarks$/)).toBeVisible();
  await manager.getByRole("link", { name: "Show in All" }).click();
  await expect(manager.getByRole("row").first()).toBeVisible();
  await expect(manager.locator(".toast-text")).toHaveText(/^Imported \d+ bookmarks/);
  await manager.mouse.move(700, 790);
  await shoot(manager, "75-first-run-after-import");
  for (const search of searches) {
    await manager.evaluate(async (message) => {
      const reply = (await chrome.runtime.sendMessage(message)) as { ok: boolean; error?: string };
      if (!reply.ok) throw new Error(reply.error);
    }, { type: "saveSearch", ...search, view: { type: "all" } });
  }

  await manager.goto(`${managerUrl}?view=settings`);
  await expect(manager.getByRole("heading", { name: "General", level: 3 })).toBeVisible();
  await shoot(manager, "36-settings-general");
  for (const [width, name] of [
    [800, "76e-n800-settings"],
    [600, "77e-n600-settings"],
    [390, "78e-n390-settings"],
  ] as const) {
    await shootAt(manager, width, name);
  }
  await manager.getByRole("link", { name: "About" }).click();
  await expect(manager.getByRole("heading", { name: "About", level: 3 })).toBeVisible();
  await shootAt(manager, 390, "n390-settings-about");
  await manager.setViewportSize(SIZE);

  const morning = new Date();
  morning.setHours(9, 2, 0, 0);
  const last = { time: morning.getTime(), file: `bkmrk-backup-${morning.toISOString().slice(0, 10)}.json`, bytes: 48_200_000 };
  const storeRows = (rows: Record<string, unknown>) =>
    withStore(async (store, rows) => {
      for (const [key, value] of Object.entries(rows)) await store.db.meta.put({ key, value });
    }, rows);
  await storeRows({ settings: { backup: "daily" }, backup: { last, stamp: "0" } });
  await manager.goto(`${managerUrl}?view=settings&section=backups`);
  await expect(manager.getByText(last.file)).toBeVisible();
  await manager.getByText("Details", { exact: true }).click();
  await expect(manager.getByText("Come back turned off, without network access.")).toBeVisible();
  await shoot(manager, "37-settings-backups");
  await storeRows({ backup: { last, stamp: "0", failure: { time: last.time, reason: "download", detail: "FILE_NO_SPACE" } } });
  await manager.reload();
  await expect(manager.getByRole("region", { name: "Backups" }).getByRole("status")).toHaveText(/^Failed today, .+\. The disk is full\. bkmrk will try again within the hour\.$/);
  await manager.getByText("Details", { exact: true }).click();
  await shoot(manager, "37b-settings-backups-failed");

  await manager.goto(`${managerUrl}?view=settings&section=import-export`);
  await expect(manager.getByText("Drop a file here")).toBeVisible();
  await shoot(manager, "38-settings-import-export");
  const fresh = [
    { address: "https://garden.example/tomatoes", title: "Growing tomatoes in home gardens", tags: ["vegetables"], folder: ["Garden"] },
    { address: "https://garden.example/apple-trees", title: "How to prune apple trees", tags: ["pruning"], folder: ["Garden"] },
    { address: "https://music.example/theory", title: "Music theory lessons", tags: ["theory"], folder: ["Music"] },
    ...Array.from({ length: 209 }, (_, i) => ({ address: `https://notes.example/${i}`, title: `Field note ${i + 1}`, tags: [`topic-${i % 20}`], folder: [`Notes ${(i % 12) + 1}`] })),
  ];
  const merged = bookmarks.slice(0, 18).map((bookmark) => ({ address: bookmark.address, title: bookmark.title, tags: [...(bookmark.tags ?? []), "imported"] }));
  const kept = bookmarks.slice(18, 27).map((bookmark) => ({ address: bookmark.address, title: bookmark.title, tags: bookmark.tags ?? [] }));
  const skipped = [
    { address: "javascript:void(0)", title: "Bookmarklet" },
    { address: "place:sort=8", title: "Most visited" },
  ];
  const file = bookmarkFile([...fresh.slice(0, 3), merged[0] as (typeof merged)[number], ...fresh.slice(3), ...merged.slice(1), ...kept, ...skipped]);
  await choose(manager, "Choose a file", "bookmarks_11_29_26.html", file);
  await expect(manager.locator("dl.counts")).toBeVisible({ timeout: 30_000 });
  await shoot(manager, "39-settings-import-preview");
  await holdWrites(extensionPage, ["bookmarks", "log"]);
  await manager.getByRole("button", { name: /^Import \d+ bookmarks$/ }).click();
  await expect(manager.getByText("Saving…")).toBeVisible();
  await shoot(manager, "40-settings-importing");
  await releaseWrites(extensionPage);
  await expect(manager.getByText(/^Imported \d+ new bookmarks$/)).toBeVisible();
  await manager.mouse.move(700, 790);
  await expect(manager.locator(".toast-text")).toHaveText("", { timeout: 20_000 });
  await shoot(manager, "41-settings-imported");

  await withStore(async (store, taught) => {
    for (const [host, days] of taught) await store.db.patterns.put({ host, taught: Date.now() - days * 24 * 60 * 60 * 1000, pattern: { post: [], link: [] } as never });
  }, [["murmur.example", 8], ["oldforum.example", 20], ["photos.example", 58]] as [string, number][]);
  await manager.goto(`${managerUrl}?view=settings&section=taught-sites`);
  await expect(manager.getByText("photos.example")).toBeVisible();
  await shoot(manager, "42-settings-taught");
  for (const host of ["murmur.example", "oldforum.example", "photos.example"]) await manager.getByRole("button", { name: `Remove ${host}` }).click();
  await expect(manager.getByText(/^None yet\./)).toBeVisible();
  await shoot(manager, "42b-settings-taught-empty");

  await manager.goto(`${managerUrl}?view=settings&section=about`);
  await expect(manager.getByText(/ on this device$/)).toBeVisible();
  await shoot(manager, "43-settings-about");

  expect(violations.slice(before)).toEqual([]);
});

const DAY = 24 * 60 * 60 * 1000;
const LINK_LIBRARY: (SeedBookmark & { link?: Record<string, unknown> })[] = [
  { address: "https://blog.example.org/2019/static-sites", title: "Why we moved to a static site generator", tags: ["web"], age: 900, text: "We moved the blog to a static site generator last spring. Builds take seconds, and the pages load fast on every connection." },
  { address: "https://docs.example.com/v2/guide/install", title: "Installation guide (v2)", tags: ["docs"], age: 700 },
  { address: "https://shop.example.net/products/espresso-grinder", title: "Burr espresso grinder", tags: ["coffee"], age: 500 },
  { address: "https://recipes.example.org/sourdough-starter", title: "Feeding a sourdough starter", tags: ["baking"], age: 420 },
  { address: "https://news.example.com/2021/08/city-council-budget", title: "City council passes the 2022 budget", age: 380 },
  { address: "https://wiki.example.org/team/onboarding", title: "Team onboarding checklist", tags: ["work"], age: 300 },
  { address: "https://example.org/talks/local-first", title: "Local-first software, a talk", tags: ["web"], age: 200 },
  { address: "https://photos.example.net/albums/yosemite-2023", title: "Yosemite, May 2023", age: 160 },
  { address: "https://garden.example.com/tomatoes", title: "Growing tomatoes in containers", tags: ["garden"], age: 90 },
];

function linkRows(ids: string[], now: number): Record<string, unknown>[] {
  const day = (time: number) => new Date(time).toLocaleDateString("sv");
  const broken = (index: number, last: Record<string, unknown>, since: number) => ({
    id: ids[index],
    address: LINK_LIBRARY[index]?.address,
    status: "broken",
    due: now + 30 * DAY,
    checkedAt: now - 2 * 60 * 60 * 1000,
    outcome: last,
    // A title finding confirms on its third day, a week after its first.
    broken: { days: [day(since), ...(last.type === "replaced" && last.why === "parked" ? [day(since + 7 * DAY)] : []), day(now - DAY)], since, last },
  });
  return [
    broken(0, { type: "gone", status: 404 }, now - 12 * DAY),
    broken(2, { type: "replaced", why: "home", final: "https://shop.example.net/" }, now - 5 * DAY),
    broken(4, { type: "replaced", why: "parked" }, now - 40 * DAY),
    {
      id: ids[1],
      address: LINK_LIBRARY[1]?.address,
      status: "moved",
      due: now + 30 * DAY,
      checkedAt: now - 3 * 60 * 60 * 1000,
      okAt: now - 3 * 60 * 60 * 1000,
      outcome: { type: "moved", final: "https://docs.example.com/v3/getting-started/installation" },
      moved: { days: [day(now - 2 * DAY), day(now)], since: now - 2 * DAY, last: { type: "moved", final: "https://docs.example.com/v3/getting-started/installation" } },
    },
    { id: ids[5], address: LINK_LIBRARY[5]?.address, status: "unknown", due: now + DAY, checkedAt: now - 5 * 60 * 60 * 1000, outcome: { type: "signin", final: "https://wiki.example.org/login?next=%2Fteam%2Fonboarding" }, tries: 1 },
    {
      id: ids[7],
      address: LINK_LIBRARY[7]?.address,
      status: "pending",
      due: now + 22 * 60 * 60 * 1000,
      checkedAt: now - 60 * 60 * 1000,
      outcome: { type: "gone", status: 410 },
      broken: { days: [day(now)], since: now - 60 * 60 * 1000, last: { type: "gone", status: 410 } },
    },
    ...[3, 6, 8].map((index) => ({ id: ids[index], address: LINK_LIBRARY[index]?.address, status: "ok", due: now + 25 * DAY, checkedAt: now - 4 * DAY, okAt: now - 4 * DAY, outcome: { type: "ok" } })),
  ];
}

test.describe("link health", () => {
  test.use({ siteAccess: { links: true } });

  test("link health screenshots", async ({ extensionId, openManager, withStore }) => {
    const managerUrl = `chrome-extension://${extensionId}/manager.html`;
    await mkdir(outDir, { recursive: true });
    const before = violations.length;
    const now = Date.now();
    const ids = (await seedLibrary(withStore, { bookmarks: LINK_LIBRARY })).bookmarks;
    await withStore(async (store, { rows, now }) => {
      await store.db.links.bulkPut(rows as never);
      await store.db.meta.put({ key: "linkPasses", value: { day: new Date(now).toLocaleDateString("sv"), checked: 9, last: now - 2 * 60 * 60 * 1000 } });
    }, { rows: linkRows(ids, now), now });
    const manager = await openManager();
    await manager.setViewportSize(SIZE);

    await manager.goto(`${managerUrl}?view=settings&section=links`);
    await expect(manager.getByRole("heading", { name: "Link health", level: 3 })).toBeVisible();
    await expect(manager.locator(".value[role=status]")).toHaveText(/^Checked 9 of 9 · 3 broken · next check in (\d+ min|1 h)$/);
    await expect(manager.getByRole("treeitem", { name: /^Broken links 3$/ })).toBeVisible();
    await shoot(manager, "79-links-settings-on");
    await shootAt(manager, 390, "79b-n390-links-settings-on");
    await manager.setViewportSize(SIZE);

    await manager.goto(managerUrl);
    const row = (title: string) => manager.getByRole("row").filter({ has: manager.locator(".title", { hasText: title }) });
    await expect(row(LINK_LIBRARY[0]?.title ?? "").locator(".link-mark")).toBeVisible();
    await manager.mouse.move(700, 790);
    await shoot(manager, "80-links-row-markers");
    await row(LINK_LIBRARY[0]?.title ?? "").locator(".title").click();
    await expect(manager.locator(".link-line .kept")).toBeVisible();
    await shoot(manager, "81-links-pane-gone");
    await row(LINK_LIBRARY[1]?.title ?? "").locator(".title").click();
    await expect(manager.locator(".link-line").getByRole("button", { name: "Update address" })).toBeVisible();
    await shoot(manager, "81b-links-pane-moved");
    await manager.locator(".link-line").getByRole("button", { name: "Update address" }).click();
    await expect(manager.getByRole("dialog", { name: "Update address" })).toBeVisible();
    await shoot(manager, "81c-links-update-address");
    await manager.keyboard.press("Escape");
    await row(LINK_LIBRARY[5]?.title ?? "").locator(".title").click();
    await expect(manager.locator(".link-line .finding")).toHaveText("Needs sign-in");
    await shoot(manager, "81d-links-pane-signin");
    for (const [index, name] of [
      [0, "81e-n390-links-pane-gone"],
      [1, "81f-n390-links-pane-moved"],
      [5, "81g-n390-links-pane-signin"],
    ] as const) {
      await manager.setViewportSize(SIZE);
      await row(LINK_LIBRARY[index]?.title ?? "").locator(".title").click();
      await expect(manager.getByRole("textbox", { name: "Title" })).toHaveValue(LINK_LIBRARY[index]?.title ?? "");
      await shootAt(manager, 390, name);
    }
    await manager.setViewportSize(SIZE);

    await manager.goto(`${managerUrl}?view=broken`);
    await expect(manager.getByRole("row")).toHaveCount(3);
    await manager.mouse.move(700, 790);
    await shoot(manager, "82-links-broken");
    await shootAt(manager, 390, "82b-n390-links-broken");
    await manager.setViewportSize(SIZE);

    await manager.goto(`${managerUrl}?view=settings&section=links`);
    await manager.getByRole("switch", { name: "Check links" }).uncheck();
    await expect(manager.getByRole("button", { name: "Check all now" })).toHaveCount(0);
    await manager.mouse.move(700, 790);
    await shoot(manager, "79c-links-settings-off");

    expect(violations.slice(before), "axe violations").toEqual([]);
  });
});

const POPUP_LIBRARY: { collections: { name: string }[]; bookmarks: SeedBookmark[] } = {
  collections: [{ name: "Cooking" }, { name: "Reading list" }, { name: "Research" }, { name: "Posts" }, { name: "Travel" }, { name: "Garden" }, { name: "Work" }, { name: "Kids" }],
  bookmarks: [
    { address: "https://example.com/soup", title: "Ten-minute miso soup", tags: ["weeknight", "dinner"], collections: ["Cooking"] },
    { address: "https://example.com/tacos", title: "Sheet-pan tacos", tags: ["weeknight", "dinner"], collections: ["Cooking"] },
    { address: "https://example.com/rice", title: "Fried rice, three ways", tags: ["weeknight", "dinner"] },
    { address: "https://example.com/stew", title: "Bean stew", tags: ["weeknight"] },
    { address: "https://example.com/kelp", title: "Kelp forests", tags: ["biology", "ocean"], collections: ["Reading list"] },
    { address: "https://example.com/crabs", title: "How hermit crabs trade shells", tags: ["biology"], collections: ["Reading list"] },
    { address: "https://example.com/trail", title: "Coastal trail guide", tags: ["hiking"], collections: ["Travel"] },
  ],
};

const VIDEO_PAGE = {
  address: "https://video.example/watch/shaping-a-boule",
  html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shaping a boule: three techniques compared</title>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"VideoObject","@id":"https://video.example/watch/shaping-a-boule","name":"Shaping a boule: three techniques compared","duration":"PT12M34S","uploadDate":"2026-11-08","author":{"@type":"Person","name":"Hearth & Crumb"},"description":"Three ways to shape a boule, side by side."}</script>
</head><body><nav><a href="/">Home</a> <a href="/channel">Hearth &amp; Crumb</a></nav><div class="player"></div><h1>Shaping a boule: three techniques compared</h1></body></html>`,
};

const RECIPE_PAGE = {
  address: "https://cooking.example/weeknight-red-lentil-dal",
  html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Weeknight red lentil dal</title>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Recipe","name":"Weeknight red lentil dal","description":"Red lentils simmered with coconut milk, ginger, and garam masala. Ready in under an hour.","totalTime":"PT45M","recipeIngredient":["1 cup red lentils","1 can coconut milk","1 tbsp grated ginger","2 tsp garam masala"],"recipeInstructions":[{"@type":"HowToStep","text":"Rinse the lentils."},{"@type":"HowToStep","text":"Simmer everything for 30 minutes."}]}</script>
</head><body><main><article><h1>Weeknight red lentil dal</h1><p>Red lentils simmered with coconut milk, ginger, and garam masala. Ready in under an hour, and better the next day.</p><p>Rinse the lentils, then simmer everything for 30 minutes.</p></article></main></body></html>`,
};

function ruleEdit(page: Page, edit: Record<string, unknown>): Promise<unknown> {
  return page.evaluate(
    (edit) =>
      new Promise<unknown>((resolve) => {
        const port = chrome.runtime.connect({ name: "rule-edit" });
        port.onMessage.addListener((reply: unknown) => {
          port.disconnect();
          resolve(reply);
        });
        port.postMessage({ ...edit, seq: 1 });
      }),
    edit,
  );
}

/** The most a headless Chrome popup grows; a real one grows to 600 pixels. */
const HEADLESS_POPUP_HEIGHT = 500;

async function fits(popup: Page, state: string): Promise<void> {
  const measure = () =>
    popup.evaluate(() => {
      const main = document.querySelector("#popup") as HTMLElement;
      const root = document.documentElement;
      const box = main.getBoundingClientRect();
      return { width: box.width, height: box.height, main: [main.scrollHeight, main.clientHeight], document: [root.scrollHeight, root.clientHeight] };
    });
  await expect.poll(async () => {
    const { height, main, document } = await measure();
    return main[0] === main[1] && (height > HEADLESS_POPUP_HEIGHT || document[0] === document[1]);
  }, { message: `the window fits the popup in ${state}` }).toBe(true);
  const sizes = await measure();
  expect(sizes.width, `the popup's width in ${state}`).toBe(366);
  expect(sizes.height, `the popup's height in ${state}`).toBeLessThanOrEqual(600);
  expect(sizes.main[0], `the popup's content in ${state}`).toBe(sizes.main[1]);
  expect(sizes.document[0], `the document's height in ${state}`).toBeLessThanOrEqual(Math.max(Math.ceil(sizes.height), sizes.document[1] as number));
}

test("popup screenshots", async ({ context, openPopup, postServer, withStore, extensionPage, expectError }) => {
  await mkdir(outDir, { recursive: true });
  const before = violations.length;
  await seedLibrary(withStore, POPUP_LIBRARY);
  const ruleOf = async (name: string, code: string) => {
    const { id } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name, code, permissions: [] });
    await ruleEdit(extensionPage, { type: "trigger", id, trigger: { type: "save" }, enabled: true });
  };
  await ruleOf("Tag by site", `export default (bookmark) => {\n  if (bookmark.hostname.endsWith("wikipedia.org")) return { addTags: ["wikipedia"] };\n};\n`);
  await ruleOf("File recipes under Cooking", `export default (bookmark) => {\n  if (bookmark.type === "recipe") return { addTags: ["recipe"], collection: "Cooking" };\n};\n`);
  await context.route(SAVED_PAGE.address, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: SAVED_PAGE.html }));
  await context.route("https://cooking.example/**", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: RECIPE_PAGE.html }));
  const shot = async (popup: Page, name: string) => {
    await fits(popup, name);
    // Headless Chrome's window is shorter than a tall popup, so its header and footer would stick over the content; a real window shows the whole popup.
    await popup.addStyleTag({ content: "#popup .head, #popup .foot { position: static; }" });
    await shoot(popup, name, { element: "#popup" });
  };

  const tab = await context.newPage();
  await tab.goto(SAVED_PAGE.address);
  await holdWrites(extensionPage);
  const saving = await openPopup(tab);
  await expect(saving.getByRole("status")).toHaveText("Saving…");
  await shot(saving, "50-popup-saving");
  await releaseWrites(extensionPage);

  await expectSaved(saving);
  await expect(saving.getByText(/^Tag by site added/)).toBeVisible();
  const tags = saving.getByRole("combobox", { name: "Tags" });
  await tags.fill("ocean");
  await tags.press("Enter");
  await expect(saving.getByRole("button", { name: "Remove ocean" })).toBeVisible();
  await saving.getByRole("button", { name: "Add to a collection" }).click();
  await saving.getByRole("option", { name: /Reading list/ }).click();
  await saving.keyboard.press("Escape");
  await tags.focus();
  await shot(saving, "4-popup");
  await saving.close();

  const recipe = await context.newPage();
  await recipe.goto(RECIPE_PAGE.address);
  const saved = await openPopup(recipe);
  await expect(saved.getByText(/^Recipe/)).toBeVisible();
  await expect(saved.getByText(/^File recipes under Cooking added/)).toBeVisible();
  await saved.getByRole("combobox", { name: "Tags" }).focus();
  await shot(saved, "51-popup-saved-recipe");
  await saved.getByRole("combobox", { name: "Tags" }).fill("w");
  await expect(saved.getByRole("listbox", { name: "Tags to add" })).toBeVisible();
  await shot(saved, "52-popup-tag-suggestions");
  await saved.getByRole("combobox", { name: "Tags" }).fill("");
  await saved.getByRole("button", { name: "Add to a collection" }).click();
  await expect(saved.getByRole("listbox", { name: "Collections to choose" })).toBeVisible();
  await shot(saved, "53-popup-collection-picker");
  await saved.keyboard.press("Escape");

  await saved.getByRole("button", { name: "More" }).click();
  await saved.getByRole("menuitem", { name: "Save all tabs" }).click();
  await expect(saved.getByRole("status")).toHaveText(/^Save \d+ tabs$/);
  await shot(saved, "67-popup-save-tabs");
  await saved.getByRole("switch", { name: "With page text" }).check();
  await shot(saved, "67b-popup-save-tabs-text");
  await saved.close();

  await context.route(VIDEO_PAGE.address, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: VIDEO_PAGE.html }));
  const watch = await context.newPage();
  await watch.goto(VIDEO_PAGE.address);
  const savedVideo = await openPopup(watch);
  await expect(savedVideo.getByText("Video · Hearth & Crumb · 12:34", { exact: true })).toBeVisible();
  await savedVideo.getByRole("combobox", { name: "Tags" }).focus();
  await shot(savedVideo, "51b-popup-saved-video");
  await savedVideo.close();
  await watch.close();

  const home = await context.newPage();
  await home.goto(postServer.serve("https://github.com/lumen-labs/glowworm", "details/github-repo.html"));
  const savedRepository = await openPopup(home);
  await expect(savedRepository.getByText("Repository · lumen-labs/glowworm · Go", { exact: true })).toBeVisible();
  await savedRepository.getByRole("combobox", { name: "Tags" }).focus();
  await shot(savedRepository, "51c-popup-saved-repository");
  await savedRepository.close();
  await home.close();

  const gist = await context.newPage();
  await gist.goto(postServer.serve("https://gist.github.com/ana-ferro/3f9c2a7e1b4d5c6a8e0f", "details/snippet-gist.html"));
  const savedSnippet = await openPopup(gist);
  await expect(savedSnippet.getByText("Snippet · tide_table.py", { exact: true })).toBeVisible();
  await savedSnippet.getByRole("combobox", { name: "Tags" }).focus();
  await shot(savedSnippet, "51o-popup-saved-snippet");
  await savedSnippet.close();
  await gist.close();

  const abstractPage = await context.newPage();
  await abstractPage.goto(postServer.serve("https://arxiv.org/abs/4912.01234", "details/paper-arxiv.html"));
  const savedPaper = await openPopup(abstractPage);
  await expect(savedPaper.getByText("Paper · Ferro et al. · 2026", { exact: true })).toBeVisible();
  await savedPaper.getByRole("combobox", { name: "Tags" }).focus();
  await shot(savedPaper, "51d-popup-saved-paper");
  await savedPaper.close();
  await abstractPage.close();

  const questionPage = await context.newPage();
  await questionPage.goto(postServer.serve("https://stackoverflow.com/questions/79123456/why-does-my-kettle-timer-ring-twice", "details/question-stackoverflow.html"));
  const savedQuestion = await openPopup(questionPage);
  await expect(savedQuestion.getByText("Question · 3 answers · accepted", { exact: true })).toBeVisible();
  await savedQuestion.getByRole("combobox", { name: "Tags" }).focus();
  await shot(savedQuestion, "51e-popup-saved-question");
  await savedQuestion.close();
  await questionPage.close();

  const threadPage = await context.newPage();
  await threadPage.goto(postServer.serve("https://oldshop.example/viewtopic.php?t=4410", "details/discussion-table.html"));
  const savedThread = await openPopup(threadPage);
  await expect(savedThread.getByText("Discussion · 2 comments", { exact: true })).toBeVisible();
  await savedThread.getByRole("combobox", { name: "Tags" }).focus();
  await shot(savedThread, "51f-popup-saved-discussion");
  await savedThread.close();
  await threadPage.close();

  for (const [address, file, line, name] of [
    ["https://www.goodreads.com/book/show/91234567-the-salt-lantern", "details/book-goodreads.html", "Book · Mara Quillon", "51g-popup-saved-book"],
    ["https://letterboxd.com/film/tidewater-lights/", "details/movie-letterboxd.html", "Movie · 2024 · 1 hr 58 min", "51h-popup-saved-movie"],
    ["https://nightshift.example/podcast/the-lighthouse-keepers-two-nights-on-the-last-manned-light/", "details/podcast-wordpress.html", "Podcast · Night Shift", "51i-popup-saved-podcast"],
    ["https://lanternmoth.bandcamp.com/album/harbor-lights", "details/music-bandcamp-album.html", "Album · Lantern Moth · 2025", "51j-popup-saved-album"],
    ["https://luma.com/k3x9q2wd", "details/event-luma.html", "Event · Sat, Dec 12, 2026, 8:00 PM UTC−6 · Austin", "51k-popup-saved-event"],
    ["https://tidepantry.example/", "details/place-restaurant.html", "Restaurant · Austin, TX", "51l-popup-saved-place"],
    ["https://apps.microsoft.com/detail/9nlant3rn0tw?hl=en-US&gl=US", "details/app-msstore.html", "App · Lantern Labs · Windows 10 · Free", "51m-popup-saved-app"],
    ["https://jobs.ashbyhq.com/lanternlabs/7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d", "details/job-ashby.html", "Job · Lantern Labs · Remote or Austin, Texas", "51n-popup-saved-job"],
  ] as const) {
    const workPage = await context.newPage();
    await workPage.goto(postServer.serve(address, file));
    const saved = await openPopup(workPage);
    await expect(saved.getByText(line, { exact: true })).toBeVisible();
    await saved.getByRole("combobox", { name: "Tags" }).focus();
    await shot(saved, name);
    await saved.close();
    await workPage.close();
  }

  const again = await openPopup(tab);
  await expect(again.getByRole("status")).toHaveText(/^Saved [A-Z][a-z]{2} \d{1,2}$/);
  await expect(again.getByText(/words of page text$/)).toBeVisible();
  await shot(again, "54-popup-already-saved");
  await again.getByRole("button", { name: "More" }).click();
  await again.getByRole("menuitem", { name: "Remove", exact: true }).click();
  await expect(again.getByRole("status")).toHaveText("Removed");
  await shot(again, "55-popup-removed");
  await again.getByRole("button", { name: /^Undo/ }).click();
  await expect(again.getByRole("status")).toHaveText(/^Saved /);
  await again.close();

  const data = await context.newPage();
  await data.goto("data:text/html,<title>Data page</title>");
  const unsaveable = await openPopup(data);
  await expect(unsaveable.getByRole("status")).toHaveText("Only web pages can be saved");
  await shot(unsaveable, "56-popup-not-a-web-page");
  await unsaveable.close();

  expectError(/save failed: ClockError: the clock has no stamps left/);
  const LAST_STAMP = "ffffffffffff-ffff-ffffffffffffffff";
  const editLog = (edit: "put" | "delete") =>
    extensionPage.evaluate(
      ([edit, stamp]) =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open("bkmrk");
          request.onsuccess = () => {
            const tx = request.result.transaction("log", "readwrite");
            if (edit === "put") tx.objectStore("log").put({ stamp });
            else tx.objectStore("log").delete(stamp);
            tx.oncomplete = () => {
              request.result.close();
              resolve();
            };
            tx.onerror = () => reject(tx.error);
          };
        }),
      [edit, LAST_STAMP] as const,
    );
  await editLog("put");
  const failing = await context.newPage();
  await failing.goto("https://cooking.example/recipes/2026/11/weeknight-red-lentil-dal-with-coconut-milk-ginger-and-garam-masala?servings=4&units=metric");
  const failed = await openPopup(failing);
  await expect(failed.getByRole("status")).toHaveText("Couldn't save this page");
  await shot(failed, "57-popup-could-not-save");
  await failed.close();
  await editLog("delete");

  const timeline = await context.newPage();
  await timeline.goto(postServer.serve("https://x.com/i/bookmarks", "posts/x/bookmarks.html"));
  const posts = await openPopup(timeline);
  await expect(posts.getByText(/^\d+ posts on this page$/)).toBeVisible();
  await shot(posts, "58-popup-posts-banner");
  await posts.getByRole("button", { name: "Save posts" }).click();
  const postTags = posts.getByRole("combobox", { name: "Tags" });
  await postTags.fill("dev");
  await postTags.press("Enter");
  await posts.getByRole("switch", { name: "Keep collecting as I scroll" }).check();
  await postTags.focus();
  await shot(posts, "59-popup-save-posts");
  await posts.getByRole("button", { name: "Start collecting" }).click();
  await expect(posts.getByRole("status")).toHaveText(/^Collecting on x\.com · \d+$/);
  await shot(posts, "60-popup-collecting");
  await posts.getByRole("button", { name: "Cancel" }).click();
  await expect(posts.getByRole("status")).toHaveText("Stopped");
  await shot(posts, "61-popup-stopped-nothing-saved");
  await posts.close();

  const site = await context.newPage();
  const kept = postServer.serve("https://murmur.example/kept", "posts/teach/kept.html");
  await site.goto(kept);
  const unknown = await openPopup(site);
  await expect(unknown.getByText("Posts on this page?")).toBeVisible();
  await shot(unknown, "62-popup-unknown-site");
  await unknown.getByRole("button", { name: "Pick a post" }).click();
  await expect(unknown.getByRole("status")).toHaveText("Pick a post");
  await shot(unknown, "63-popup-teach");
  await unknown.getByRole("button", { name: "Start" }).click();
  await expect(unknown.getByRole("status")).toHaveText("Click a post on murmur.example");
  await shot(unknown, "64-popup-teach-waiting");
  await unknown.close();
  await site.getByRole("link", { name: "Open" }).nth(2).click();
  const picked = await openPopup(site);
  await expect(picked.getByRole("status")).toHaveText("8 like this");
  await shot(picked, "65-popup-teach-picked");
  await picked.getByRole("button", { name: "Save 8 posts" }).click();
  await expect(picked.getByRole("status")).toHaveText("Saved 8 posts");
  await shot(picked, "66-popup-teach-saved");
  await picked.close();

  expect(violations.slice(before)).toEqual([]);
});

const SUGGEST_LIBRARY: SeedBookmark[] = [
  ...["Overnight sourdough boule", "Rye levain loaf", "Focaccia at high hydration", "Feeding a starter", "Scoring a crust", "Shaping a batard"].map(
    (title, i): SeedBookmark => ({ address: `https://bread-${i}.example/`, title, text: "sourdough starter levain crumb proofing flour hydration banneton dough crust", tags: i % 2 === 0 ? ["baking", "weekend"] : ["baking"], age: 5 + i }),
  ),
  ...["Two weeks in Portugal", "Packing light", "Night trains of Europe", "Layovers worth leaving the airport for"].map(
    (title, i): SeedBookmark => ({ address: `https://trips-${i}.example/`, title, text: "itinerary flights hostel backpacking passport layover luggage visa", tags: ["travel"], age: 20 + i }),
  ),
  { address: "https://kitchen.example/country-loaf", title: "Country loaf, start to finish", text: "sourdough levain proofing crumb banneton crust flour", age: 1 },
];

const LOAF_PAGE = {
  address: "https://loaves.example/weekend-country-loaf",
  html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Weekend country loaf</title></head><body><article><h1>Weekend country loaf</h1><p>Feed the sourdough starter the night before, then mix the levain with flour and water at high hydration.</p><p>Fold the dough every half hour, let the proofing run overnight in a banneton, and score the crust before baking.</p></article></body></html>`,
};

const CHESS_PAGE = {
  address: "https://openings.example/queens-gambit",
  html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>The Queen's Gambit, declined</title></head><body><article><h1>The Queen's Gambit, declined</h1><p>Black answers the gambit pawn with a solid center and develops the knights before the bishops.</p></article></body></html>`,
};

test("suggested tags screenshots", async ({ context, openPopup, openManager, withStore }) => {
  await mkdir(outDir, { recursive: true });
  const before = violations.length;
  const { bookmarks: seeded } = await seedLibrary(withStore, { bookmarks: SUGGEST_LIBRARY });
  for (const page of [LOAF_PAGE, CHESS_PAGE]) await context.route(page.address, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: page.html }));
  const shot = async (popup: Page, name: string) => {
    await fits(popup, name);
    await popup.addStyleTag({ content: "#popup .head, #popup .foot { position: static; }" });
    await shoot(popup, name, { element: "#popup" });
  };

  const loaf = await context.newPage();
  await loaf.goto(LOAF_PAGE.address);
  const learned = await openPopup(loaf);
  await expectSaved(learned);
  await learned.getByRole("combobox", { name: "Tags" }).focus();
  await expect(learned.getByRole("button", { name: "Add baking" })).toBeVisible();
  await shot(learned, "67-popup-suggested-learned");
  await learned.close();

  const chess = await context.newPage();
  await chess.goto(CHESS_PAGE.address);
  const none = await openPopup(chess);
  await expectSaved(none);
  await none.getByRole("combobox", { name: "Tags" }).focus();
  await expect(none.locator(".suggested").getByRole("button")).toHaveText(["baking", "travel", "weekend"]);
  await shot(none, "68-popup-suggested-most-used");
  await none.close();

  const manager = await openManager();
  await manager.setViewportSize(SIZE);
  await manager.goto(`${manager.url().split("?")[0]}?id=${seeded[SUGGEST_LIBRARY.length - 1]}`);
  await expect(manager.locator(".strip.indexing")).toHaveCount(0, { timeout: 60_000 });
  await expect(manager.getByRole("row", { name: /Country loaf, start to finish/, includeHidden: true })).toBeAttached();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  await expect(pane.getByRole("textbox", { name: "Title" })).toHaveValue("Country loaf, start to finish");
  await pane.getByRole("button", { name: "Add to", exact: true }).click();
  await expect(manager.getByRole("listbox", { name: "Tags and collections" }).getByRole("group", { name: "Suggested" }).getByRole("option").first()).toHaveText(/baking/);
  await shoot(manager, "69-file-picker-suggested");

  expect(violations.slice(before)).toEqual([]);
});

test.describe("popup tabs screenshots", () => {
  test.use({ tabsGranted: "held" });

  test("popup tabs screenshots", async ({ context, openPopup, extensionPage }) => {
    await mkdir(outDir, { recursive: true });
    const before = violations.length;
    for (const [name, code] of [
      ["Tag by site", `export default (bookmark) => {\n  if (bookmark.hostname.endsWith("wikipedia.org")) return { addTags: ["wikipedia"] };\n};\n`],
      ["Inbox", `export default () => ({ addTags: ["inbox"] });\n`],
    ]) {
      const { id } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name, code, permissions: [] });
      await ruleEdit(extensionPage, { type: "trigger", id, trigger: { type: "save" }, enabled: true });
    }
    await context.route("https://en.wikipedia.org/**", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: SAVED_PAGE.html }));
    await context.route("https://cooking.example/**", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: RECIPE_PAGE.html }));
    const recipe = await context.newPage();
    await recipe.goto(RECIPE_PAGE.address);
    for (const article of ["Tide_pool", "Kelp_forest", "Intertidal_zone"]) await (await context.newPage()).goto(`https://en.wikipedia.org/wiki/${article}`);

    const popup = await openPopup(recipe);
    await expectSaved(popup);
    await popup.getByRole("button", { name: "More" }).click();
    await popup.getByRole("menuitem", { name: "Save all tabs" }).click();
    await popup.getByRole("button", { name: /^Save \d+ tabs/ }).click();
    await expect(popup.getByRole("status")).toHaveText("Saved 3 tabs");
    await expect(popup.getByRole("list", { name: "Rules that ran" }).getByRole("listitem")).toHaveCount(2);
    await fits(popup, "67c-popup-saved-tabs-rules");
    await popup.addStyleTag({ content: "#popup .head, #popup .foot { position: static; }" });
    await shoot(popup, "67c-popup-saved-tabs-rules", { element: "#popup" });

    expect(violations.slice(before)).toEqual([]);
  });
});

const STAND_IN_PAGE = `
:root { color-scheme: light dark; --bg: #f2f1ee; --card: #fff; --line: #dedcd6; --text: #1c1b19; --muted: #6b6862; }
@media (prefers-color-scheme: dark) { :root { --bg: #141417; --card: #1f1f24; --line: #34343b; --text: #ececef; --muted: #9a9aa3; } }
html { background: var(--bg); color: var(--text); font: 15px/1.5 system-ui, sans-serif; }
body { margin: 0; }
nav { display: flex; gap: 24px; padding: 14px 28px; border-bottom: 1px solid var(--line); background: var(--card); }
nav a { color: var(--muted); text-decoration: none; }
nav a:first-child { color: #6d4fd8; font-weight: 700; }
main { width: 600px; margin: 20px auto; }
h1 { font-size: 18px; margin: 0 0 12px; }
.k7Qx { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; margin-bottom: 12px; }
.k7Qx p { margin: 6px 0; }
.z1 { color: var(--text); font-weight: 700; text-decoration: none; }
.z2, .k7Qx-f a { color: var(--muted); }
.k7Qx-f button { font: inherit; color: var(--muted); background: none; border: 0; }
`;

/** Axe can't see into the status line's closed shadow root; `lib/page-bar.browser.test.ts` checks its contrast. */
async function shootPage(page: Page, name: string): Promise<void> {
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({ path: path.join(outDir, `${name}-${theme}.png`) });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

test("in-page screenshots", async ({ context, openPopup, postServer }) => {
  await mkdir(outDir, { recursive: true });
  const address = postServer.serve("https://murmur.example/kept", "posts/teach/kept.html");
  const page = await context.newPage();
  await page.setViewportSize(SIZE);
  await page.goto(address);
  await page.addStyleTag({ content: STAND_IN_PAGE });

  const teach = await openPopup(page);
  await teach.getByRole("button", { name: "Pick a post" }).click();
  await teach.getByRole("button", { name: "Start" }).click();
  await expect(teach.getByRole("status")).toHaveText("Click a post on murmur.example");
  await teach.close();
  const post = page.locator(".k7Qx").nth(1);
  await post.locator("p").hover();
  await page.waitForTimeout(200);
  await shootPage(page, "71-inpage-pick-a-post");
  await post.getByRole("link", { name: "Open" }).click();
  const picked = await openPopup(page);
  await expect(picked.getByRole("status")).toHaveText("8 like this");
  await picked.close();
  await page.mouse.move(1200, 400);
  await shootPage(page, "72-inpage-picked");

  const save = await openPopup(page);
  await save.getByRole("button", { name: "Save 8 posts" }).click();
  await expect(save.getByRole("status")).toHaveText("Saved 8 posts");
  await save.close();
  await page.reload();
  await page.addStyleTag({ content: STAND_IN_PAGE });
  const collect = await openPopup(page);
  await collect.getByRole("button", { name: "Save posts", exact: true }).click();
  await collect.getByRole("region", { name: "Save posts" }).getByRole("radio", { name: "None" }).check();
  await collect.getByRole("switch", { name: "Keep collecting as I scroll" }).check();
  await collect.getByRole("button", { name: "Start collecting" }).click();
  await expect(collect.getByRole("status")).toHaveText(/^Collecting on murmur\.example · 8$/);
  await collect.close();
  await shootPage(page, "70-inpage-collecting");
});

interface SeedRun {
  last?: { time: number; trigger: "save" | "schedule"; outcome: "applied" | "failed"; group?: string; action?: unknown; changed: number; failed: number; message?: string };
  failures?: string[];
  paused?: string;
}

const HOUR = 60 * 60_000;

const RULES: { name: string; code: string; trigger: unknown; enabled: boolean; network?: boolean; run?: SeedRun }[] = [
  {
    name: "Tag by site",
    code: `// The tag for each site. A site covers its subdomains too.
const SITES = {
  "github.com": "code",
  "news.ycombinator.com": "news",
  "youtube.com": "video",
};

export default (bookmark) => {
  const host = bookmark.hostname;
  const tags = Object.keys(SITES)
    .filter((site) => host === site || host.endsWith("." + site))
    .map((site) => SITES[site]);
  if (tags.length > 0) return { addTags: tags };
};
`,
    trigger: { type: "save" },
    enabled: true,
    run: { last: { time: Date.now() - 2 * HOUR, trigger: "save", outcome: "applied", group: "seeded-group-1", action: { type: "tag", count: 1, tag: "code" }, changed: 1, failed: 0 } },
  },
  {
    name: "File recipes under Cooking",
    code: `export default (bookmark) => {\n  if (bookmark.type === "recipe") return { addCollections: [["Cooking"]] };\n};\n`,
    trigger: { type: "save" },
    enabled: true,
    run: { last: { time: Date.now() - 26 * HOUR, trigger: "save", outcome: "applied", group: "seeded-group-2", action: { type: "file", count: 3, collection: "Cooking" }, changed: 3, failed: 0 } },
  },
  { name: rule.name, code: rule.code, trigger: { type: "save" }, enabled: false },
  {
    name: "Reading time",
    code: `export default (bookmark) => {\n  const words = bookmark.text.split(/\\s+/).length;\n  return { addTags: [words > 4000 ? "long-read" : "5-min"] };\n};\n`,
    trigger: { type: "save" },
    enabled: true,
    run: { last: { time: Date.now() - 3 * HOUR, trigger: "save", outcome: "failed", changed: 0, failed: 1, message: "timeout" }, failures: ["timeout", "timeout", "timeout"], paused: "timed out 3 times" },
  },
  { name: "Archive unread after 90 days", code: `export default (bookmark) => {\n  if (Date.now() - bookmark.savedAt > 90 * 86400000 && !bookmark.tags.includes("read")) return { archived: true };\n};\n`, trigger: { type: "schedule", everyMinutes: 7 * 24 * 60, view: { type: "all" } }, enabled: false },
  {
    name: "Dead links",
    code: `// Tag pages whose server says they are gone.
export default async function rule(bookmark) {
  const reply = await fetch(bookmark.address, { method: "HEAD" });
  if (reply.status === 404 || reply.status === 410) {
    return { addTags: ["dead-link"] };
  }
  return { removeTags: ["dead-link"] };
}
`,
    trigger: { type: "schedule", everyMinutes: 7 * 24 * 60, view: { type: "all" } },
    enabled: false,
    network: true,
  },
  { name: "Flag likely duplicates", code: `export default (bookmark) => {\n  if (/[?&]utm_/.test(bookmark.address)) return { addTags: ["duplicate?"] };\n};\n`, trigger: { type: "manual" }, enabled: true },
];

const FAILING = `// Tag posts that talk about latency, and file them.
export default (bookmark) => {
  if (bookmark.type !== "post") return;
  const text = (bookmark.title + " " + bookmark.details.quoted.text).toLowerCase();
  if (!/\\b(latency|input lag|scan rate|p9[59])\\b/.test(text)) return;
  return { addTags: ["perf"], addCollections: [["Work", "Performance"]] };
};
`;

const LOGGING = `// Tag posts that talk about latency, and file them.
export default (bookmark) => {
  const text = (bookmark.title + " " + bookmark.text).toLowerCase();
  const found = text.match(/latency|input lag|scan rate|p9[59]/g);
  if (!found) return;
  console.log("matched", found.join(", "));
  return { addTags: ["perf"], addCollections: [["Work", "Performance"]] };
};
`;

test("rule screenshots", async ({ extensionId, openManager, withStore, extensionPage }) => {
  const managerUrl = `chrome-extension://${extensionId}/manager.html`;
  await mkdir(outDir, { recursive: true });
  const before = violations.length;
  await seedLibrary(withStore, { collections, bookmarks });
  for (const search of searches) await send(extensionPage, { type: "saveSearch", ...search, view: { type: "all" } });
  const manager = await openManager();
  await manager.setViewportSize(SIZE);

  await manager.goto(`${managerUrl}?view=rules`);
  await expect(manager.getByRole("heading", { name: "No rules yet" })).toBeVisible();
  const sidebarCounted = () => expect(manager.getByRole("treeitem", { name: /^Long reads, unread \d+$/ })).toBeVisible({ timeout: 60_000 });
  await sidebarCounted();
  await manager.getByRole("button", { name: /^Tag by site/ }).focus();
  await shoot(manager, "46b-rules-empty");

  const ids = new Map<string, string>();
  for (const seed of RULES) {
    const { id } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name: seed.name, code: seed.code, permissions: seed.network ? ["network"] : [] });
    ids.set(seed.name, id);
    await ruleEdit(extensionPage, { type: "trigger", id, trigger: seed.trigger, enabled: seed.enabled });
  }
  await withStore(async (store, runs) => {
    for (const run of runs) await store.db.meta.put({ key: `ruleRun:${run.rule}`, value: run });
  }, RULES.filter((seed) => seed.run !== undefined).map((seed) => ({ rule: ids.get(seed.name), failures: [], ...seed.run })));

  await manager.goto(`${managerUrl}?view=rules`);
  await expect(manager.getByRole("link", { name: "Dead links" })).toBeVisible();
  await expect(manager.getByText(/^Paused after 3 failures/)).toBeVisible();
  await sidebarCounted();
  await shoot(manager, "46-rules");

  await manager.getByRole("button", { name: /^New( N)?$/ }).click();
  const picker = manager.getByRole("dialog", { name: "New rule" });
  await picker.getByRole("button", { name: /^Blank rule/ }).focus();
  await manager.keyboard.press("ArrowRight");
  await expect(picker.getByRole("button", { name: /^Tag by site/ })).toBeFocused();
  await shoot(manager, "46c-rule-new");
  await manager.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);

  await manager.goto(`${managerUrl}?view=rules&rule=${ids.get(rule.name)}`);
  const code = manager.locator(".cm-content");
  await expect(code).toContainText("Tag posts that talk about latency");
  await sidebarCounted();
  await manager.getByRole("button", { name: /^On / }).click();
  await manager.getByRole("menu", { name: /^On · / }).getByRole("menuitemradio", { name: /^Posts \d/ }).click();
  await expect(manager.getByRole("button", { name: /^On Posts/ })).toBeVisible();
  await manager.getByRole("button", { name: "More", exact: true }).click();
  await expect(manager.getByRole("menu", { name: "More" })).toBeVisible();
  await shoot(manager, "47-rule-before-test");
  await manager.keyboard.press("Escape");

  await manager.getByRole("switch", { name: "On", exact: true }).check();
  const results = manager.getByRole("region", { name: "Test results" });
  await manager.getByRole("button", { name: "Test", exact: true }).click();
  await expect(results.getByRole("status").first()).toHaveText(/would change/);
  await shoot(manager, "5-rule");
  for (const [width, name] of [
    [800, "76f-n800-rule-editor"],
    [600, "77f-n600-rule-editor"],
    [390, "78f-n390-rule-editor"],
  ] as const) {
    await shootAt(manager, width, name);
  }
  await manager.setViewportSize(SIZE);

  await manager.getByRole("button", { name: "More", exact: true }).click();
  await manager.getByRole("menuitem", { name: "Write with AI" }).click();
  await expect(manager.getByText("Prompt copied.")).toBeVisible();
  await shoot(manager, "47f-rule-ai-note");
  await manager.getByRole("button", { name: "Close the note" }).click();
  await manager.getByRole("button", { name: "More", exact: true }).click();
  await manager.getByRole("menuitem", { name: "Delete" }).click();
  const dialog = manager.getByRole("dialog", { name: `Delete “${rule.name}”?` });
  await expect(dialog).toBeVisible();
  await shoot(manager, "47g-rule-delete");
  await dialog.getByRole("button", { name: "Cancel" }).click();

  const typeCode = async (text: string) => {
    await code.click();
    await manager.keyboard.press("ControlOrMeta+a");
    await manager.keyboard.insertText(text);
    await expect(code).toContainText(text.split("\n")[3] as string);
  };
  await typeCode(FAILING);
  await manager.keyboard.press("ControlOrMeta+Enter");
  await expect(results.getByRole("status").first()).toHaveText(/\d errors?/);
  await results.getByRole("tab", { name: /^Errors/ }).click();
  await manager.mouse.move(0, 0);
  await expect(manager.locator(".toast.shown")).toHaveCount(0, { timeout: 20_000 });
  await shoot(manager, "47b-rule-errors");

  await typeCode(LOGGING);
  await manager.keyboard.press("ControlOrMeta+Enter");
  await expect(results.getByRole("status").first()).toHaveText(/would change/);
  await manager.keyboard.press("ControlOrMeta+s");
  await expect(manager.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await manager.mouse.move(0, 0);
  await expect(manager.locator(".toast.shown")).toHaveCount(0, { timeout: 20_000 });
  await results.getByRole("tab", { name: /^Log/ }).click();
  await manager.getByRole("button", { name: /^Runs / }).click();
  await expect(manager.getByRole("menu", { name: "Runs" })).toBeVisible();
  await shoot(manager, "47c-rule-log");
  await manager.keyboard.press("Escape");

  await manager.goto(`${managerUrl}?view=rules&rule=${ids.get("Dead links")}`);
  await expect(code).toContainText("Tag pages whose server says they are gone.");
  await manager.getByRole("switch", { name: "On", exact: true }).check();
  await expect(manager.getByText("Without access to all sites, requests to some sites will fail.")).toBeVisible();
  await sidebarCounted();
  await manager.mouse.move(0, 0);
  await expect(manager.locator(".toast.shown")).toHaveCount(0, { timeout: 20_000 });
  await shoot(manager, "47d-rule-schedule-network");

  await manager.goto(`${managerUrl}?view=rules&rule=${ids.get("Tag by site")}`);
  await expect(code).toContainText("The tag for each site");
  await manager.getByRole("button", { name: "More", exact: true }).click();
  await manager.getByRole("menuitem", { name: "Rule API" }).click();
  await expect(manager.getByRole("heading", { name: /^Rule API/ })).toBeVisible();
  await sidebarCounted();
  await shoot(manager, "47e-rule-reference");

  expect(violations.slice(before), "axe violations").toEqual([]);
});
