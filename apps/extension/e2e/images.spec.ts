import type { BrowserContext, Locator, Page, Worker } from "@playwright/test";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { deflateSync } from "node:zlib";
import { databaseRows, expect, fileTicks, SAVED_BEFORE, selectedCount, test, textSaved } from "./fixtures.ts";
import { RULE_HOST } from "./hosts.ts";
import { seedLibrary } from "./library.ts";

interface ExtensionApi {
  contextMenus: { onClicked: { dispatch(info: Record<string, unknown>, tab: unknown): void } };
  tabs: { get(id: number): Promise<unknown>; query(info: object): Promise<{ id: number; url?: string }[]> };
  runtime: { sendMessage(message: unknown): Promise<{ ok: boolean; result: unknown }> };
  offscreen: { closeDocument(): Promise<void> };
}

declare const chrome: ExtensionApi;

const ICON_SIZE = 64;
const ICON_BYTES = 16 * 1024;
const THUMBNAIL_WIDTH = 480;
const THUMBNAIL_HEIGHT = 300;
const THUMBNAIL_BYTES = 64 * 1024;

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Buffer): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = (CRC_TABLE[(c ^ byte) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function png(width: number, height: number, options: { pixel?: (x: number, y: number) => [number, number, number, number]; bits?: 1; marker?: string } = {}): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = options.bits ?? 8;
  header[9] = options.bits === 1 ? 0 : 6;
  const stride = options.bits === 1 ? Math.ceil(width / 8) + 1 : width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  if (options.bits !== 1) {
    const pixel = options.pixel ?? (() => [0, 0, 0, 255]);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw.set(pixel(x, y), y * stride + 1 + x * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    ...(options.marker === undefined ? [] : [chunk("tEXt", Buffer.from(`Comment\0${options.marker}`, "latin1"))]),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const MARKER = "bkmrk-original-icon-bytes";

const ICON = png(128, 128, { pixel: (x, y) => [x * 2, y * 2, 160, 255], marker: MARKER });
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="red"/></svg>');

function page(title: string, head: string, body = ""): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}<style>body{margin:0;background:#2b59c3;color:#fff;font:48px system-ui}main{padding:40px}</style></head><body><main><h1>${title}</h1><p>The ${title.toLowerCase()} page reads as a page of text about quokkas and their islands, long enough for a reader to keep.</p>${body}</main></body></html>`;
}

interface Logged {
  host: string;
  path: string;
  headers: IncomingHttpHeaders;
}

async function imageServer() {
  const requests: Logged[] = [];
  const files = new Map<string, { type: string; body: Buffer | string; cors?: boolean }>();
  const stalled = new Set<string>();
  const redirects = new Map<string, string>();
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    requests.push({ host: req.headers.host ?? "", path: url.pathname, headers: req.headers });
    const target = redirects.get(url.pathname);
    if (target !== undefined) {
      res.writeHead(302, { location: target, "cache-control": "no-store", "access-control-allow-origin": "*" }).end();
      return;
    }
    if (stalled.has(url.pathname)) {
      res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" }).write(ICON.subarray(0, 20));
      return;
    }
    const file = files.get(url.pathname);
    if (file === undefined) {
      res.writeHead(404, { "cache-control": "no-store" }).end();
      return;
    }
    const cookie = file.type.startsWith("text/html") && { "set-cookie": "session=secret; Path=/" };
    res.writeHead(200, { "content-type": file.type, "cache-control": "no-store", ...(file.cors === true && { "access-control-allow-origin": "*" }), ...cookie });
    res.end(file.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    requests,
    page: (name: string, head: string, { host = "127.0.0.1", body = "" }: { host?: string; body?: string } = {}) => {
      files.set(`/${name}.html`, { type: "text/html; charset=utf-8", body: page(name, head, body) });
      return `http://${host}:${port}/${name}.html`;
    },
    redirect: (path: string, target: string) => redirects.set(path, target),
    file: (path: string, type: string, body: Buffer | string, cors?: boolean) => files.set(path, { type, body, ...(cors !== undefined && { cors }) }),
    stall: (path: string) => stalled.add(path),
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

interface StoredImageInfo {
  type: string;
  bytes: number;
  width: number;
  height: number;
  decoded: [number, number];
  text: string;
}

function storedImages(page: Page, address: string): Promise<{ icon?: StoredImageInfo; thumbnail?: StoredImageInfo } | undefined> {
  return page.evaluate(async (address) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("bkmrk");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const read = <T,>(store: string, run: (table: IDBObjectStore) => IDBRequest) =>
      new Promise<T>((resolve, reject) => {
        const request = run(db.transaction(store).objectStore(store));
        request.onsuccess = () => resolve(request.result as T);
        request.onerror = () => reject(request.error);
      });
    const bookmarks = await read<{ id: string; deleted: boolean }[]>("bookmarks", (table) => table.index("address").getAll(address));
    const live = bookmarks.find((bookmark) => !bookmark.deleted) ?? bookmarks[0];
    const row = live === undefined ? undefined : await read<Record<string, { blob: Blob; width: number; height: number }> | undefined>("images", (table) => table.get(live.id));
    db.close();
    if (row === undefined) return undefined;
    const describe = async ({ blob, width, height }: { blob: Blob; width: number; height: number }) => {
      const bitmap = await createImageBitmap(blob);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      return { type: blob.type, bytes: blob.size, width, height, decoded: [bitmap.width, bitmap.height] as [number, number], text: String.fromCharCode(...bytes) };
    };
    return { ...(row["icon"] && { icon: await describe(row["icon"]) }), ...(row["thumbnail"] && { thumbnail: await describe(row["thumbnail"]) }) };
  }, address);
}

async function saveThroughPopup(context: BrowserContext, openPopup: (page: Page) => Promise<Page>, extensionPage: Page, address: string): Promise<Page> {
  const tab = await context.newPage();
  await tab.goto(address);
  const popup = await openPopup(tab);
  await expect(popup.getByRole("status")).toHaveText("Saved");
  await expect(textSaved(popup)).toBeVisible();
  await expect.poll(async () => (await storedImages(extensionPage, address))?.thumbnail !== undefined, { message: `wait for the thumbnail of ${address}`, timeout: 15_000 }).toBe(true);
  return popup;
}

async function thumbnailSwitch(popup: Page): Promise<Locator> {
  const more = popup.getByRole("button", { name: "More" });
  if ((await more.getAttribute("aria-expanded")) !== "true") await more.click();
  return popup.getByRole("menuitemcheckbox", { name: "Save thumbnails" });
}

function row(manager: Page, title: string): Locator {
  return manager.getByRole("row").filter({ has: manager.locator(".title", { hasText: new RegExp(`^${title}$`) }) });
}

async function showsBlob(image: Locator): Promise<boolean> {
  return image.evaluate((element) => element instanceof HTMLImageElement && element.src.startsWith("blob:") && element.complete && element.naturalWidth > 0);
}

/**
 * Requests that didn't come from a page's own context. A page or its isolated
 * world names the page or its origin as the referrer; the background would name
 * the extension or nothing.
 */
function foreignRequests(requests: Logged[], pages: string[]): Logged[] {
  const origins = new Set(pages.map((address) => new URL(address).origin));
  const fromPage = (referer: string | undefined) => referer !== undefined && (pages.includes(referer) || origins.has(referer.replace(/\/$/, "")));
  return requests.filter(({ headers }) => headers["sec-fetch-mode"] !== "navigate" && (!fromPage(headers.referer) || (headers.origin !== undefined && !origins.has(headers.origin))));
}

test.describe("icons and thumbnails", () => {
  test("a toolbar save stores an icon and a thumbnail it encoded itself, within the caps; the list and the cards show them, and only the page's own context requests the icon", async ({
    context,
    extensionPage,
    openManager,
    openPopup,
  }) => {
    const server = await imageServer();
    try {
      server.file("/icon.png", "image/png", ICON);
      const address = server.page("Quokkas", '<link rel="icon" href="/icon.png">');
      await saveThroughPopup(context, openPopup, extensionPage, address);
      const stored = await storedImages(extensionPage, address);
      expect(stored?.icon).toMatchObject({ type: "image/png", width: ICON_SIZE, height: ICON_SIZE, decoded: [ICON_SIZE, ICON_SIZE] });
      expect(stored?.icon?.bytes).toBeLessThanOrEqual(ICON_BYTES);
      expect(stored?.icon?.text).not.toContain(MARKER);
      expect(stored?.thumbnail).toMatchObject({ type: "image/webp", width: THUMBNAIL_WIDTH, height: THUMBNAIL_HEIGHT, decoded: [THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT] });
      expect(stored?.thumbnail?.bytes).toBeLessThanOrEqual(THUMBNAIL_BYTES);

      const icons = server.requests.filter((request) => request.path === "/icon.png");
      expect(icons.length).toBeGreaterThanOrEqual(1);
      expect(foreignRequests(server.requests, [address])).toEqual([]);

      const manager = await openManager();
      const saved = row(manager, "Quokkas");
      await expect.poll(() => showsBlob(saved.locator("img.icon"))).toBe(true);
      await expect(saved.locator(".thumb")).toHaveCount(0);
      await manager.getByRole("button", { name: "Cards" }).click();
      await expect(manager.getByRole("button", { name: "Cards" })).toHaveAttribute("aria-pressed", "true");
      await expect.poll(() => showsBlob(saved.locator(".thumb img"))).toBe(true);
      await expect.poll(() => showsBlob(saved.locator("img.icon"))).toBe(true);
      await expect(saved.locator(".site")).toHaveText(new URL(address).host);
    } finally {
      await server.close();
    }
  });

  test("an icon the page can't share, an SVG icon, a huge icon, a broken icon, and no icon leave a letter, and the save, its text, and its thumbnail are unaffected", async ({
    context,
    extensionPage,
    openManager,
    openPopup,
  }) => {
    const server = await imageServer();
    try {
      const other = `http://app.test:${server.port}`;
      server.file("/plain.png", "image/png", ICON);
      server.file("/shared.png", "image/png", ICON, true);
      server.file("/icon.svg", "image/svg+xml", SVG);
      server.file("/huge.png", "image/png", png(8000, 8000, { bits: 1 }));
      server.file("/broken.png", "image/png", Buffer.from("these bytes are no image at all, whatever the type says"));
      const pages = {
        Crossed: `<link rel="icon" href="${other}/plain.png">`,
        Shared: `<link rel="icon" href="${other}/shared.png">`,
        Vector: '<link rel="icon" type="image/svg+xml" href="/icon.svg"><link rel="alternate icon" href="/icon.svg?again">',
        Huge: '<link rel="icon" href="/huge.png">',
        Broken: '<link rel="icon" href="/broken.png">',
        Bare: "",
      };
      const addresses: string[] = [];
      for (const [title, head] of Object.entries(pages)) {
        const address = server.page(title, head);
        addresses.push(address);
        await saveThroughPopup(context, openPopup, extensionPage, address);
        const stored = await storedImages(extensionPage, address);
        if (title === "Shared") expect(stored?.icon, title).toMatchObject({ type: "image/png", width: ICON_SIZE });
        else expect(stored?.icon, title).toBeUndefined();
        expect(stored?.thumbnail?.width, title).toBe(THUMBNAIL_WIDTH);
      }
      expect(foreignRequests(server.requests, addresses)).toEqual([]);
      // The reader never asks for an SVG icon; the browser itself may, for the tab.
      expect(server.requests.filter((request) => request.path === "/icon.svg" && request.headers["sec-fetch-mode"] === "cors")).toEqual([]);

      const manager = await openManager();
      for (const title of ["Crossed", "Vector", "Huge", "Broken", "Bare"]) {
        await expect(row(manager, title).locator(".letter"), title).toHaveAttribute("data-letter", "1");
        await expect(row(manager, title).locator("img.icon"), title).toHaveCount(0);
      }
      await expect.poll(() => showsBlob(row(manager, "Shared").locator("img.icon"))).toBe(true);
    } finally {
      await server.close();
    }
  });

  test("a link saved from the menu and a page saved without its tab show placeholders, and Update from page in the popup fills them in", async ({
    context,
    extensionPage,
    openManager,
    openPopup,
    serviceWorker,
  }) => {
    const server = await imageServer();
    try {
      server.file("/icon.png", "image/png", ICON);
      const target = server.page("Linked", '<link rel="icon" href="/icon.png">');
      const from = server.page("Linking", `<a href="${target}">Linked</a>`);
      const tab = await context.newPage();
      await tab.goto(from);
      await tab.bringToFront();
      await clickMenu(serviceWorker, { menuItemId: "save-link", linkUrl: target, pageUrl: from }, await tabOf(tab, serviceWorker));
      const manager = await openManager();
      await expect(manager.getByRole("row")).toHaveCount(1);
      const card = manager.getByRole("row").first();
      await expect(card.locator(".letter")).toHaveAttribute("data-letter", "1");
      await manager.getByRole("button", { name: "Cards" }).click();
      await expect(card.locator(".foot .letter")).toHaveAttribute("data-letter", "1");
      await expect(card.locator(".thumb")).toHaveCount(0);
      expect(await storedImages(extensionPage, target)).toBeUndefined();

      const page = await context.newPage();
      await page.goto(target);
      const popup = await openPopup(page);
      await expect(popup.getByRole("status")).toHaveText(SAVED_BEFORE);
      await popup.getByRole("button", { name: "Update from page" }).click();
      await expect(popup.getByText("Updated")).toBeVisible();
      await expect.poll(() => storedImages(extensionPage, target)).toMatchObject({ icon: { width: ICON_SIZE }, thumbnail: { width: THUMBNAIL_WIDTH } });
      await expect.poll(() => showsBlob(card.locator(".thumb img"))).toBe(true);
      await expect.poll(() => showsBlob(card.locator("img.icon"))).toBe(true);
    } finally {
      await server.close();
    }
  });

  test("Update from page reports the text without waiting on a stalled icon, and a failure to encode images leaves the text's outcome and the Save thumbnails switch as they are", async ({
    context,
    expectError,
    extensionPage,
    openPopup,
    serviceWorker,
  }) => {
    const server = await imageServer();
    try {
      server.stall("/stall.png");
      const address = server.page("Stalled", '<link rel="icon" href="/stall.png">');
      const tab = await context.newPage();
      await tab.goto(address);
      const saved = await openPopup(tab);
      await expect(textSaved(saved)).toBeVisible();
      await saved.close();
      const popup = await openPopup(tab);
      await expect(popup.getByRole("status")).toHaveText(SAVED_BEFORE);
      await popup.getByRole("button", { name: "Update from page" }).click();
      await expect(popup.getByText("Updated")).toBeVisible({ timeout: 3_000 });

      // Every image the background encodes fails from here, as a canvas or quota error would. The save, Update from page, and
      // turning the switch on each log it, and so may the stalled page's update if its screenshot comes late.
      expectError(/reading the page's images failed/, [3, 4]);
      await serviceWorker.evaluate(() => {
        OffscreenCanvas.prototype.convertToBlob = () => Promise.reject(new Error("the canvas failed"));
      });
      server.file("/icon.png", "image/png", ICON);
      const broken = server.page("Broken", '<link rel="icon" href="/icon.png">');
      const other = await context.newPage();
      await other.goto(broken);
      const first = await openPopup(other);
      await expect(textSaved(first)).toBeVisible();
      await first.close();
      const next = await openPopup(other);
      await next.getByRole("button", { name: "Update from page" }).click();
      await expect(next.getByText("Updated")).toBeVisible();
      await (await thumbnailSwitch(next)).click();
      await expect(await thumbnailSwitch(next)).toHaveAttribute("aria-checked", "false");
      await (await thumbnailSwitch(next)).click();
      await expect.poll(() => extensionPage.evaluate(async () => ((await chrome.runtime.sendMessage({ type: "thumbnails" })).result as { on: boolean }).on)).toBe(true);
      await next.waitForTimeout(1_000);
      await expect(await thumbnailSwitch(next)).toHaveAttribute("aria-checked", "true");
      expect(await storedImages(extensionPage, broken)).toBeUndefined();
    } finally {
      await server.close();
    }
  });

  test("the page's own icon is fetched with its cookies, and an apple-touch-icon and an og:image without them", async ({ context, extensionPage, openPopup, serviceWorker }) => {
    const server = await imageServer();
    try {
      server.file("/icon.png", "image/png", ICON);
      server.file("/preview.png", "image/png", png(960, 600, { pixel: () => [200, 80, 40, 255] }));
      const address = server.page("Credentialed", '<link rel="apple-touch-icon" href="/touch.png"><link rel="icon" href="/icon.png"><meta property="og:image" content="/preview.png">');
      // Without a capture of the tab, the reader reads the page's og:image.
      await serviceWorker.evaluate(() => {
        (chrome.tabs as unknown as { captureVisibleTab: () => Promise<string> }).captureVisibleTab = () => Promise.reject(new Error("no capture"));
      });
      await saveThroughPopup(context, openPopup, extensionPage, address);
      expect(await storedImages(extensionPage, address)).toMatchObject({ icon: { width: ICON_SIZE }, thumbnail: { width: THUMBNAIL_WIDTH } });
      const fetched = (path: string) => server.requests.filter((request) => request.path === path && request.headers["sec-fetch-mode"] === "cors").map((request) => request.headers.cookie);
      expect(fetched("/touch.png")).toEqual([undefined]);
      expect(fetched("/icon.png")).toEqual(["session=secret"]);
      expect(fetched("/preview.png")).toEqual([undefined]);
    } finally {
      await server.close();
    }
  });

  test("a page on a public address loads no icon or og:image from a local address, directly or by a redirect, and loads its own", async ({ context, extensionPage, openPopup, serviceWorker }) => {
    const server = await imageServer();
    try {
      const local = `http://app.test:${server.port}`;
      const loopback = `http://127.0.0.1:${server.port}`;
      server.file("/shared.png", "image/png", ICON, true);
      server.file("/preview.png", "image/png", png(960, 600, { pixel: () => [200, 80, 40, 255] }), true);
      server.redirect("/moved.png", `${loopback}/shared.png?moved`);
      server.file("/own.png", "image/png", ICON);
      await serviceWorker.evaluate(() => {
        (chrome.tabs as unknown as { captureVisibleTab: () => Promise<string> }).captureVisibleTab = () => Promise.reject(new Error("no capture"));
      });
      // Touch icons, which the browser doesn't load itself, so every request for them is the reader's.
      const refused = server.page(
        "Public",
        `<link rel="apple-touch-icon" sizes="64x64" href="${local}/shared.png"><link rel="apple-touch-icon" sizes="48x48" href="${loopback}/shared.png"><link rel="apple-touch-icon" sizes="32x32" href="/moved.png"><meta property="og:image" content="${loopback}/preview.png">`,
        { host: RULE_HOST },
      );
      const tab = await context.newPage();
      await tab.goto(refused);
      const popup = await openPopup(tab);
      await expect(textSaved(popup)).toBeVisible();
      // The redirect's request is the reader's last; the time after it lets a request for the target arrive.
      await expect.poll(() => server.requests.some((request) => request.path === "/moved.png")).toBe(true);
      await tab.waitForTimeout(1_000);
      expect(await storedImages(extensionPage, refused)).toBeUndefined();
      expect(server.requests.filter((request) => request.path === "/shared.png" || request.path === "/preview.png")).toEqual([]);

      const own = server.page("Own", '<link rel="icon" href="/own.png">', { host: RULE_HOST });
      const next = await context.newPage();
      await next.goto(own);
      await expect(textSaved(await openPopup(next))).toBeVisible();
      await expect.poll(async () => (await storedImages(extensionPage, own))?.icon?.width).toBe(ICON_SIZE);
    } finally {
      await server.close();
    }
  });

  test("a screenshot taken while another tab was activated or the tab navigated is discarded", async ({ context, extensionPage, openPopup, serviceWorker }) => {
    const server = await imageServer();
    try {
      const elsewhere = await context.newPage();
      await elsewhere.goto(server.page("Elsewhere", ""));
      const other = await tabOf(elsewhere, serviceWorker);
      for (const [title, move] of [
        ["Switched", "activate"],
        ["Reloaded", "reload"],
      ] as const) {
        const address = server.page(title, "");
        const tab = await context.newPage();
        await tab.goto(address);
        const saved = await tabOf(tab, serviceWorker);
        await serviceWorker.evaluate(
          ({ move, saved, other }) => {
            const tabs = chrome.tabs as unknown as {
              update(id: number, change: object): Promise<unknown>;
              reload(id: number): Promise<void>;
              get(id: number): Promise<{ status?: string }>;
              captureVisibleTab(window: number, options: object): Promise<string>;
            };
            const capture = tabs.captureVisibleTab.bind(tabs);
            const scope = globalThis as unknown as { release?: () => void };
            tabs.captureVisibleTab = async (window, options) => {
              // Switching tabs closes the popup, so the capture waits until the test has seen it.
              await new Promise<void>((resolve) => (scope.release = resolve));
              if (move === "activate") {
                await tabs.update(other, { active: true });
                await tabs.update(saved, { active: true });
              } else {
                await tabs.reload(saved);
                while ((await tabs.get(saved)).status !== "complete") await new Promise((resolve) => setTimeout(resolve, 50));
              }
              tabs.captureVisibleTab = capture;
              return capture(window, options);
            };
          },
          { move, saved, other },
        );
        const popup = await openPopup(tab);
        await expect(textSaved(popup)).toBeVisible();
        await expect.poll(() => serviceWorker.evaluate(() => typeof (globalThis as unknown as { release?: () => void }).release), title).toBe("function");
        await serviceWorker.evaluate(() => (globalThis as unknown as { release: () => void }).release());
        await expect.poll(() => serviceWorker.evaluate(() => (chrome.tabs as unknown as { captureVisibleTab: { name: string } }).captureVisibleTab.name), title).toMatch(/^bound /);
        await tab.waitForTimeout(1_000);
        expect((await storedImages(extensionPage, address))?.thumbnail !== undefined, title).toBe(false);
        await serviceWorker.evaluate(() => delete (globalThis as unknown as { release?: () => void }).release);
      }
    } finally {
      await server.close();
    }
  });

  test("a page with a password field or a focused field with text gets no thumbnail, at a save and at Update from page, and keeps its icon", async ({ context, extensionPage, openPopup }) => {
    const server = await imageServer();
    try {
      server.file("/icon.png", "image/png", ICON);
      server.file("/preview.png", "image/png", png(960, 600, { pixel: () => [200, 80, 40, 255] }));
      const head = '<link rel="icon" href="/icon.png"><meta property="og:image" content="/preview.png">';
      const pages = {
        Hidden: '<form style="display:none"><input type="password" name="password"></form>',
        Typed: '<input id="field" type="email">',
        Written: '<textarea id="field"></textarea>',
        Edited: '<div id="field" contenteditable="true"></div>',
        Shadowed: '<div><template shadowrootmode="open"><input type="password"></template></div>',
        Framed: '<iframe srcdoc="<input type=password>"></iframe>',
        FramedText: '<iframe srcdoc="<input type=email>"></iframe>',
        Blank: '<input id="field" type="search">',
      };
      for (const [title, body] of Object.entries(pages)) {
        const address = server.page(title, head, { body });
        const tab = await context.newPage();
        await tab.goto(address);
        if (title === "Blank") await tab.locator("#field").focus();
        else if (title === "FramedText") await tab.frameLocator("iframe").locator("input").fill("someone@example.com");
        else if (body.includes('id="field"')) await tab.locator("#field").fill("someone@example.com");
        const popup = await openPopup(tab);
        await expect(textSaved(popup)).toBeVisible();
        await expect.poll(async () => (await storedImages(extensionPage, address))?.icon?.width, title).toBe(ICON_SIZE);
        if (title === "Blank") {
          await expect.poll(async () => (await storedImages(extensionPage, address))?.thumbnail?.width, title).toBe(THUMBNAIL_WIDTH);
          continue;
        }
        expect((await storedImages(extensionPage, address))?.thumbnail !== undefined, title).toBe(false);
        if (title !== "Hidden") continue;
        await popup.close();
        const again = await openPopup(tab);
        await again.getByRole("button", { name: "Update from page" }).click();
        await expect(again.getByText("Updated")).toBeVisible();
        await tab.waitForTimeout(1_000);
        expect((await storedImages(extensionPage, address))?.thumbnail !== undefined, title).toBe(false);
      }
    } finally {
      await server.close();
    }
  });

  test.describe("with tab access", () => {
    test.use({ tabsGranted: "held" });

    test("tabs saved with Save all tabs show placeholders", async ({ context, extensionPage, openManager }) => {
      const server = await imageServer();
      try {
        server.file("/icon.png", "image/png", ICON);
        const address = server.page("Tabbed", '<link rel="icon" href="/icon.png">');
        await (await context.newPage()).goto(address);
        const manager = await openManager();
        await manager.getByRole("button", { name: "Save tabs" }).click();
        await manager.getByRole("dialog", { name: "Save all tabs" }).getByRole("button", { name: "Save" }).click();
        await expect(row(manager, "Tabbed")).toHaveCount(1);
        await expect(row(manager, "Tabbed").locator(".letter")).toHaveAttribute("data-letter", "1");
        expect(await storedImages(extensionPage, address)).toBeUndefined();
      } finally {
        await server.close();
      }
    });
  });

  test("a removed bookmark keeps its images for a restore, and 30 days after the removal they leave the database", async ({
    context,
    extensionPage,
    openManager,
    openPopup,
    serviceWorker,
  }) => {
    const server = await imageServer();
    try {
      server.file("/icon.png", "image/png", ICON);
      const address = server.page("Removed", '<link rel="icon" href="/icon.png">');
      await saveThroughPopup(context, openPopup, extensionPage, address);
      const manager = await openManager();
      const pane = manager.getByRole("region", { name: "Bookmark" });
      const bar = manager.getByRole("group", { name: "Last change" });
      const remove = async () => {
        await row(manager, "Removed").click();
        await pane.getByRole("button", { name: "More", exact: true }).click();
        await pane.getByRole("menuitem", { name: "Remove" }).click();
        await expect(manager.getByRole("row")).toHaveCount(0);
      };
      await remove();
      await bar.getByRole("button", { name: "Undo" }).click();
      await expect.poll(() => showsBlob(row(manager, "Removed").locator("img.icon"))).toBe(true);
      expect(await storedImages(extensionPage, address)).toMatchObject({ icon: { width: ICON_SIZE }, thumbnail: { width: THUMBNAIL_WIDTH } });

      await remove();
      expect(await storedImages(extensionPage, address)).toMatchObject({ icon: { width: ICON_SIZE } });
      await serviceWorker.evaluate((days) => {
        const now = Date.now;
        Date.now = () => now() + days * 86_400_000;
      }, 31);
      // A write lets the background erase what bookmarks removed 30 days ago kept.
      await saveThroughPopup(context, openPopup, extensionPage, server.page("Later", ""));
      await expect.poll(() => storedImages(extensionPage, address)).toBeUndefined();
    } finally {
      await server.close();
    }
  });

  test("no image enters the log, the history, an undo, an export, or the search index's files", async ({ context, extensionId, extensionPage, openPopup, serviceWorker }) => {
    const server = await imageServer();
    try {
      server.file("/icon.png", "image/png", ICON);
      const address = server.page("Kept", '<link rel="icon" href="/icon.png">');
      await saveThroughPopup(context, openPopup, extensionPage, address);
      await expect.poll(async () => ((await databaseRows(extensionPage))["groups"] as unknown[]).length).toBe(2);
      const stored = await storedImages(extensionPage, address);
      const iconText = stored?.icon?.text ?? "";
      const thumbnailText = stored?.thumbnail?.text ?? "";

      const rows = await databaseRows(extensionPage);
      expect(Object.keys(rows)).toContain("images");
      const { images, ...others } = rows;
      expect(images).toHaveLength(1);
      const records = JSON.stringify(others);
      for (const word of ["icon", "thumbnail", "image/", "webp", "blob"]) expect(records.toLowerCase()).not.toContain(word);
      const groups = rows["groups"] as { action: { type: string } }[];
      expect(groups.map((group) => group.action.type).sort()).toEqual(["captureText", "save"]);

      const history = () => extensionPage.evaluate(async () => ((await chrome.runtime.sendMessage({ type: "history", limit: 10 })).result as { groups: { id: string; action: { type: string }; offer: string | null }[] }).groups);
      const save = (await history()).find((group) => group.action.type === "save");
      await extensionPage.evaluate((group) => chrome.runtime.sendMessage({ type: "undo", group, redo: false }), save?.id as string);
      const undone = await databaseRows(extensionPage);
      expect((undone["bookmarks"] as { deleted: boolean }[]).map((bookmark) => bookmark.deleted)).toEqual([true]);
      expect(JSON.stringify({ ...undone, images: [] }).toLowerCase()).not.toMatch(/icon|thumbnail|webp/);
      expect(await storedImages(extensionPage, address)).toMatchObject({ icon: { width: ICON_SIZE } });
      await extensionPage.evaluate(async () => {
        const groups = (await chrome.runtime.sendMessage({ type: "history", limit: 10 })).result as { groups: { id: string; offer: string | null }[] };
        const undone = groups.groups.find((group) => group.offer === "redo");
        if (undone === undefined) throw new Error("no group to redo");
        await chrome.runtime.sendMessage({ type: "undo", group: undone.id, redo: true });
      });

      const manager = await context.newPage();
      await manager.goto(`chrome-extension://${extensionId}/manager.html?view=history`);
      const list = manager.locator(".content > .history");
      await expect(list).toContainText("Saved");
      expect((await list.textContent())?.toLowerCase()).not.toMatch(/icon|thumbnail|image/);

      for (const format of ["json", "html"] as const) {
        const text = await extensionPage.evaluate(
          (format) =>
            new Promise<string>((resolve, reject) => {
              const port = (chrome.runtime as unknown as { connect(info: { name: string }): { postMessage(message: unknown): void; onMessage: { addListener(listener: (reply: { type: string; data?: string; done?: boolean; error?: string }) => void): void } } }).connect({ name: "export" });
              let text = "";
              port.onMessage.addListener((reply) => {
                if (reply.type === "failed") reject(new Error(reply.error));
                if (reply.type !== "chunk") return;
                text += reply.data;
                if (reply.done === true) resolve(text);
                else port.postMessage({ type: "next" });
              });
              port.postMessage({ type: "start", format, text: true });
              port.postMessage({ type: "next" });
            }),
          format,
        );
        expect(text, format).toContain(address);
        expect(text.toLowerCase(), format).not.toMatch(/icon|thumbnail|data:image|webp/);
      }

      const found = await extensionPage.evaluate(async () => ((await chrome.runtime.sendMessage({ type: "search", query: "quokkas", limit: 10 })).result as { ids: string[] }).ids);
      expect(found).toHaveLength(1);
      await serviceWorker.evaluate(() => chrome.offscreen.closeDocument().catch(() => {}));
      const readIndex = () =>
        extensionPage.evaluate(async () => {
          const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle("search");
          const texts: string[] = [];
          try {
            for await (const handle of (directory as unknown as { values(): AsyncIterable<FileSystemFileHandle> }).values()) {
              const bytes = new Uint8Array(await (await handle.getFile()).arrayBuffer());
              let text = "";
              for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
              texts.push(text);
            }
          } catch {
            // The worker still holds the files.
            return undefined;
          }
          return texts;
        });
      let texts: string[] | undefined;
      await expect.poll(async () => (texts = await readIndex()) !== undefined, { timeout: 15_000 }).toBe(true);
      texts ??= [];
      expect(texts.length).toBeGreaterThan(0);
      const pieces = [iconText.slice(40, 80), thumbnailText.slice(200, 240), thumbnailText.slice(-80, -40)];
      for (const piece of pieces) expect(piece).toHaveLength(40);
      for (const text of texts) for (const piece of pieces) expect(text.includes(piece)).toBe(false);
    } finally {
      await server.close();
    }
  });

  test("the popup's Save thumbnails switch keeps this page's thumbnail, keeps later saves without one, and takes one again when turned back on", async ({
    context,
    extensionPage,
    openPopup,
  }) => {
    const server = await imageServer();
    try {
      server.file("/icon.png", "image/png", ICON);
      const first = server.page("First", '<link rel="icon" href="/icon.png">');
      const popup = await saveThroughPopup(context, openPopup, extensionPage, first);
      await expect(await thumbnailSwitch(popup)).toHaveAttribute("aria-checked", "true");
      await (await thumbnailSwitch(popup)).click();
      await expect.poll(() => extensionPage.evaluate(async () => ((await chrome.runtime.sendMessage({ type: "thumbnails" })).result as { on: boolean }).on)).toBe(false);
      await expect.poll(async () => (await storedImages(extensionPage, first))?.thumbnail?.width).toBe(THUMBNAIL_WIDTH);
      expect((await storedImages(extensionPage, first))?.icon?.width).toBe(ICON_SIZE);

      const second = server.page("Second", '<link rel="icon" href="/icon.png">');
      const tab = await context.newPage();
      await tab.goto(second);
      const next = await openPopup(tab);
      await expect(textSaved(next)).toBeVisible();
      await expect(await thumbnailSwitch(next)).toHaveAttribute("aria-checked", "false");
      await expect.poll(async () => (await storedImages(extensionPage, second))?.icon?.width).toBe(ICON_SIZE);
      expect((await storedImages(extensionPage, second))?.thumbnail).toBeUndefined();

      await (await thumbnailSwitch(next)).click();
      await expect.poll(async () => (await storedImages(extensionPage, second))?.thumbnail?.width).toBe(THUMBNAIL_WIDTH);
    } finally {
      await server.close();
    }
  });

  test("the detail pane shows the thumbnail, and Remove thumbnail deletes it and keeps the icon and the text", async ({ context, extensionPage, openManager, openPopup }) => {
    const server = await imageServer();
    try {
      server.file("/icon.png", "image/png", ICON);
      const address = server.page("Detailed", '<link rel="icon" href="/icon.png">');
      await saveThroughPopup(context, openPopup, extensionPage, address);
      const manager = await openManager();
      await row(manager, "Detailed").click();
      const pane = manager.getByRole("region", { name: "Bookmark" });
      await expect.poll(() => showsBlob(pane.getByRole("img", { name: "Thumbnail" }))).toBe(true);
      await pane.getByRole("button", { name: "Remove thumbnail" }).click();
      await pane.getByRole("group", { name: "Remove thumbnail?" }).getByRole("button", { name: "Remove" }).click();
      await expect(pane.getByRole("img", { name: "Thumbnail" })).toHaveCount(0);
      await expect(pane.getByRole("button", { name: "Remove thumbnail" })).toHaveCount(0);
      await expect(pane.getByRole("button", { name: "Remove saved text" })).toBeVisible();
      expect(await storedImages(extensionPage, address)).toEqual({ icon: expect.objectContaining({ width: ICON_SIZE }) });
    } finally {
      await server.close();
    }
  });

  test("an address edited in the detail pane to another page drops the old page's icon and thumbnail", async ({ context, extensionPage, openManager, openPopup }) => {
    const server = await imageServer();
    try {
      server.file("/icon.png", "image/png", ICON);
      const address = server.page("Readdressed", '<link rel="icon" href="/icon.png">');
      await saveThroughPopup(context, openPopup, extensionPage, address);
      const manager = await openManager();
      const saved = row(manager, "Readdressed");
      await saved.click();
      const pane = manager.getByRole("region", { name: "Bookmark" });
      await expect.poll(() => showsBlob(pane.getByRole("img", { name: "Thumbnail" }))).toBe(true);
      await expect.poll(() => showsBlob(saved.locator("img.icon"))).toBe(true);
      await pane.getByRole("button", { name: "More", exact: true }).click();
      await manager.getByRole("menuitem", { name: "Edit address…" }).click();
      const field = manager.getByRole("dialog", { name: "Edit address" }).getByLabel("Address");
      await field.fill("https://moved.example.org/readdressed");
      await expect(field).toHaveAccessibleDescription("This is a different page, so bkmrk will remove the icon, thumbnail, and details. Undo won't bring them back. The page text from the old page stays.");
      await field.press("Enter");
      await expect(pane.getByRole("img", { name: "Thumbnail" })).toHaveCount(0);
      await expect(saved.locator("img.icon")).toHaveCount(0);
      await expect(saved.locator(".letter")).toHaveAttribute("data-letter", "M");
      expect(await storedImages(extensionPage, "https://moved.example.org/readdressed")).toBeUndefined();
    } finally {
      await server.close();
    }
  });
});

test.describe("cards", () => {
  test("a hovered list row keeps its date beside its verbs, and a hovered card shows its verbs in place of its site and date", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { bookmarks: [{ address: "https://dates.example.com/1", title: "Dated", age: 2 }] });
    const manager = await openManager();
    const row = manager.getByRole("row").filter({ hasText: "Dated" });
    await row.locator(".title").hover();
    await expect(row.locator(".verbs")).toBeVisible();
    await expect(row.locator(".date")).toBeVisible();
    await expect(row.locator(".site")).toBeVisible();
    await row.locator(".date").click();
    await manager.getByRole("button", { name: "Cards" }).click();
    const card = manager.locator(".viewport.cards [role=row]").filter({ hasText: "Dated" });
    await card.locator(".title").hover();
    await expect(card.locator(".verbs")).toBeVisible();
    await expect(card.locator(".foot .date")).toBeHidden();
    await expect(card.locator(".foot .site")).toBeHidden();
  });

  test("a card's tick area is at least 24 pixels square and covers none of its text or controls and no other card; a click on a title's first letters opens the card, and a tap on the box ticks it", async ({ openManager, withStore }) => {
    const seeded = await seedLibrary(withStore, {
      bookmarks: Array.from({ length: 8 }, (_, i) => ({ address: `https://words.example.com/${i}`, title: `Words that start at the corner ${i}`, age: i + 1 })),
    });
    const manager = await openManager();
    await manager.setViewportSize({ width: 1280, height: 900 });
    await manager.getByRole("button", { name: "Cards" }).click();
    await expect(manager.locator(".viewport.cards [role=row]:not(.pending)")).toHaveCount(8);

    const overlaps = await manager.locator(".viewport.cards").evaluate((grid) => {
      const meet = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      const rows = [...grid.querySelectorAll<HTMLElement>("[role=row]")];
      return rows.flatMap((row) => {
        const pick = (row.querySelector(".pick") as HTMLElement).getBoundingClientRect();
        const found: string[] = [];
        if (pick.width < 24 || pick.height < 24) found.push(`${pick.width}x${pick.height}`);
        for (const element of row.querySelectorAll<HTMLElement>(":scope .main *, :scope .foot *, :scope button, :scope a")) {
          const box = element.getBoundingClientRect();
          if (box.width > 0 && meet(pick, box)) found.push(element.className);
        }
        for (const other of rows) if (other !== row && meet(pick, (other.querySelector(".cell") as HTMLElement).getBoundingClientRect())) found.push(`card ${other.dataset["index"]}`);
        return found.length === 0 ? [] : [`${row.dataset["index"]}: ${found.join(", ")}`];
      });
    });
    expect(overlaps).toEqual([]);

    const card = (i: number) => manager.locator(`[role=row][data-id="${seeded.bookmarks[i]}"]`);
    const title = await card(5).locator(".title").boundingBox();
    if (title === null) throw new Error("the title isn't shown");
    await manager.mouse.click(title.x + 3, title.y + title.height / 2);
    await expect(manager).toHaveURL(new RegExp(`[?&]id=${seeded.bookmarks[5]}`));
    await expect(selectedCount(manager)).toHaveCount(0);

    await manager.mouse.move(0, 0);
    await expect(card(6).getByRole("checkbox")).toBeVisible();
    const cdp = await manager.context().newCDPSession(manager);
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    const box = await card(6).getByRole("checkbox").boundingBox();
    if (box === null) throw new Error("the box isn't shown");
    const point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(card(6).getByRole("checkbox")).toBeChecked();
    await expect(card(5).getByRole("checkbox")).toBeChecked();
    await expect(selectedCount(manager)).toHaveText("2 selected");
  });

  async function state(manager: Page): Promise<{ active: string | undefined; ticked: string[] }> {
    return manager.getByRole("row").evaluateAll((rows) => {
      const ordered = rows.sort((a, b) => Number(a.getAttribute("aria-rowindex")) - Number(b.getAttribute("aria-rowindex")));
      const title = (row: Element) => row.querySelector(".title")?.textContent ?? "";
      return {
        active: ordered.filter((row) => row.classList.contains("active")).map(title)[0],
        ticked: ordered.filter((row) => row.querySelector<HTMLInputElement>("input[type=checkbox]")?.checked).map(title),
      };
    });
  }

  test("arrow keys move in two dimensions, ranges, ticks, and bulk actions work as in the list, and the layout stays per device and out of the address", async ({
    extensionId,
    openManager,
    storedBookmarks,
    withStore,
  }) => {
    const names = Array.from({ length: 9 }, (_, i) => `Card ${i + 1}`);
    await seedLibrary(withStore, { bookmarks: names.map((title, i) => ({ address: `https://cards.example.com/${i + 1}`, title, age: names.length - i })) });
    const manager = await openManager();
    await manager.setViewportSize({ width: 1280, height: 900 });
    await expect(manager.getByRole("row")).toHaveCount(9);
    await manager.getByRole("button", { name: "Cards" }).click();
    const order = [...names].reverse();
    const perLine = () => manager.getByRole("row").evaluateAll((rows) => rows.filter((row) => Math.round(row.getBoundingClientRect().top) === Math.round(rows[0]?.getBoundingClientRect().top ?? 0)).length);
    let columns = await perLine();
    expect(columns).toBeGreaterThan(1);
    expect(columns).toBeLessThan(9);

    const grid = manager.getByRole("grid");
    await grid.focus();
    await manager.keyboard.press("Home");
    await expect.poll(async () => (await state(manager)).active).toBe(order[0]);
    await manager.keyboard.press("ArrowDown");
    await expect.poll(async () => (await state(manager)).active).toBe(order[columns]);
    await manager.keyboard.press("ArrowRight");
    await expect.poll(async () => (await state(manager)).active).toBe(order[columns + 1]);
    await manager.keyboard.press("ArrowUp");
    await expect.poll(async () => (await state(manager)).active).toBe(order[1]);
    await manager.keyboard.press("ArrowLeft");
    await expect.poll(async () => (await state(manager)).active).toBe(order[0]);
    await manager.keyboard.press("ArrowLeft");
    await expect.poll(async () => (await state(manager)).active).toBe(order[0]);
    await manager.keyboard.press("End");
    await expect.poll(async () => (await state(manager)).active).toBe(order[8]);
    await manager.keyboard.press("ArrowDown");
    await expect.poll(async () => (await state(manager)).active).toBe(order[8]);

    // A key in the same task as a change of the grid's width, before the browser reports the new width, moves by the columns that fit now.
    await manager.keyboard.press("Home");
    await expect.poll(async () => (await state(manager)).active).toBe(order[0]);
    await grid.evaluate((element) => {
      element.style.width = `${element.clientWidth / 2}px`;
      element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    await expect.poll(perLine).toBeLessThan(columns);
    expect((await state(manager)).active).toBe(order[await perLine()]);
    await grid.evaluate((element) => (element.style.width = ""));
    await expect.poll(perLine).toBe(columns);

    await manager.keyboard.press("Home");
    await manager.keyboard.press("Enter");
    await expect(manager.getByRole("region", { name: "Bookmark" }).getByLabel("Title")).toHaveValue(order[0] as string);
    await expect(manager).toHaveURL(/manager\.html\?id=/);
    await row(manager, order[0] as string).click();
    columns = await perLine();
    await manager.keyboard.press("Shift+ArrowDown");
    const selection = manager.getByRole("region", { name: "Selection" });
    await expect(selectedCount(manager)).toHaveText(`${columns + 1} selected`);
    expect((await state(manager)).ticked).toEqual(order.slice(0, columns + 1));
    await manager.keyboard.press("Escape");
    await expect(selection).toHaveCount(0);

    const card = (title: string) => manager.getByRole("row").filter({ has: manager.locator(".title", { hasText: new RegExp(`^${title}$`) }) });
    // Closing the pane widens the grid, and the cards take the new number of columns at the browser's next rendering step; a click at a position waits until the card stops moving.
    await card(order[2] as string).click({ position: { x: 6, y: 6 } });
    await card(order[4] as string).click({ modifiers: ["ControlOrMeta"] });
    const bottom = await card(order[5] as string).locator(".cell").boundingBox();
    await card(order[5] as string).locator(".cell").click({ position: { x: (bottom?.width ?? 0) / 2, y: (bottom?.height ?? 0) - 3 } });
    await expect(selectedCount(manager)).toHaveText("3 selected");
    await fileTicks(manager, "carded");
    await manager.keyboard.press("Escape");
    await expect.poll(async () => (await storedBookmarks()).filter((bookmark) => bookmark.tags.includes("carded")).map((bookmark) => bookmark.title).sort()).toEqual([order[2], order[4], order[5]].sort());
    await grid.focus();
    await manager.keyboard.press("ControlOrMeta+a");
    await expect(selectedCount(manager)).toHaveText("9 selected");
    await manager.keyboard.press("Escape");

    expect(new URL(manager.url()).search).not.toContain("cards");
    const again = await openManager();
    await expect(again.locator(".viewport.cards")).toHaveCount(1);
    await expect(again.getByRole("button", { name: "Cards" })).toHaveAttribute("aria-pressed", "true");
    await again.getByRole("button", { name: "List" }).click();
    await expect(manager.locator(".viewport.cards")).toHaveCount(0);
    await expect(manager.getByRole("button", { name: "List" })).toHaveAttribute("aria-pressed", "true");
    await again.goto(`chrome-extension://${extensionId}/manager.html`);
    await expect(again.getByRole("row")).toHaveCount(9);
    await expect(again.locator(".viewport.cards")).toHaveCount(0);
  });

  test("the selected bookmark stays in view when the layout switches and when a resize changes the number of columns", async ({ extensionId, openManager, withStore }) => {
    const count = 400;
    const seeded = await seedLibrary(withStore, { bookmarks: Array.from({ length: count }, (_, i) => ({ address: `https://many.example.com/${i}`, title: `Many ${i}`, age: count - i })) });
    const manager = await openManager();
    await manager.setViewportSize({ width: 1280, height: 900 });
    const target = seeded.bookmarks[5] as string;
    await manager.goto(`chrome-extension://${extensionId}/manager.html?id=${target}`);
    const inView = () =>
      manager.evaluate((id) => {
        const viewport = document.querySelector(".viewport") as HTMLElement;
        const selected = document.querySelector(`[role=row][data-id="${id}"]`);
        if (selected === null) return false;
        const outer = viewport.getBoundingClientRect();
        const box = selected.getBoundingClientRect();
        return box.top >= outer.top - 1 && box.bottom <= outer.bottom + 1;
      }, target);
    const columns = () => manager.getByRole("row").evaluateAll((rows) => new Set(rows.map((row) => Math.round(row.getBoundingClientRect().left))).size);
    await expect.poll(inView).toBe(true);
    for (const layout of ["Cards", "List", "Cards"]) {
      await manager.getByRole("button", { name: layout }).click();
      await expect(manager.getByRole("button", { name: layout })).toHaveAttribute("aria-pressed", "true");
      await expect.poll(inView, layout).toBe(true);
    }
    const wide = await columns();
    await manager.setViewportSize({ width: 1100, height: 900 });
    await expect.poll(columns).toBeLessThan(wide);
    await expect.poll(inView, "after the resize").toBe(true);
  });

  test("loads images only for the cards shown and revokes the object addresses of those scrolled away", async ({ expectError, openManager, withStore }) => {
    const count = 200;
    await seedLibrary(withStore, { bookmarks: Array.from({ length: count }, (_, i) => ({ address: `https://many.example.com/${i}`, title: `Many ${i}`, age: count - i })) });
    await withStore(async (store) => {
      const bookmarks = (await store.db.bookmarks.toArray()).filter((bookmark) => !bookmark.deleted);
      const draw = async (width: number, height: number, hue: number, type: string) => {
        const canvas = new OffscreenCanvas(width, height);
        const context = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
        context.fillStyle = `hsl(${hue} 70% 50%)`;
        context.fillRect(0, 0, width, height);
        return { blob: await canvas.convertToBlob({ type }), width, height, capturedAt: Date.now() };
      };
      const rows = [];
      for (const [i, bookmark] of bookmarks.entries()) rows.push({ id: bookmark.id, icon: await draw(64, 64, i % 360, "image/png"), thumbnail: await draw(480, 300, (i * 7) % 360, "image/webp") });
      await store.db.images.bulkPut(rows);
    }, undefined);
    const manager = await openManager();
    await manager.setViewportSize({ width: 1280, height: 900 });
    await manager.getByRole("button", { name: "Cards" }).click();
    const grid = manager.getByRole("grid");
    const shown = () => manager.locator(".thumb img").evaluateAll((images) => images.map((image) => (image as HTMLImageElement).src));
    // The rendered cards reach the grid's top and bottom edges, and each shows its thumbnail. An edge may fall in the 14
    // pixels above the first line or a 12-pixel gap between lines.
    const settled = () =>
      grid.evaluate((element) => {
        const { top, bottom } = element.getBoundingClientRect();
        const end = top + element.clientTop + element.scrollHeight - element.scrollTop - parseFloat(getComputedStyle(element).paddingBottom);
        const rows = [...element.querySelectorAll("[role=row]")].map((row) => ({ box: row.getBoundingClientRect(), thumbnail: row.querySelector(".thumb img") !== null }));
        const covers = (edge: number) => rows.some(({ box }) => box.top <= edge + 14 && box.bottom >= edge - 14);
        return covers(top + 1) && covers(Math.min(bottom, end) - 1) && rows.every((row) => row.thumbnail);
      });
    await expect.poll(settled).toBe(true);
    const rendered = await manager.getByRole("row").count();
    expect(rendered).toBeLessThan(80);

    const seen = new Set<string>();
    for (let step = 0; step < 12; step++) {
      for (const url of await shown()) seen.add(url);
      await grid.evaluate((element, step) => (element.scrollTop = ((step + 1) * (element.scrollHeight - element.clientHeight)) / 12), step);
      await expect.poll(settled).toBe(true);
    }
    for (const url of await shown()) seen.add(url);
    expect(seen.size).toBeGreaterThan(rendered * 2);
    // A revoked object address no longer loads, and the page logs each such load; the live ones are the ones the rendered cards show.
    expectError(/Failed to load resource: net::ERR_FILE_NOT_FOUND/, [1, 10_000]);
    const live = await manager.evaluate(async (urls) => {
      const loads = await Promise.all(urls.map((url) => fetch(url).then(() => true, () => false)));
      return urls.filter((_, i) => loads[i]);
    }, [...seen]);
    const current = new Set(await shown());
    expect(live.filter((url) => !current.has(url))).toEqual([]);
    expect(await manager.locator("img.icon").count()).toBeLessThanOrEqual(rendered);
  });
});

async function tabOf(page: Page, worker: Worker): Promise<number> {
  await page.bringToFront();
  const [tab] = await worker.evaluate(() => chrome.tabs.query({ active: true, lastFocusedWindow: true }));
  if (tab === undefined) throw new Error("no tab is active");
  return tab.id;
}

async function clickMenu(worker: Worker, info: Record<string, unknown>, tab: number): Promise<void> {
  await worker.evaluate(async ({ info, tab }) => chrome.contextMenus.onClicked.dispatch({ editable: false, frameId: 0, ...info }, await chrome.tabs.get(tab)), { info, tab });
}
