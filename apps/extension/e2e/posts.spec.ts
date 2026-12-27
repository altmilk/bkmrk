// Saving posts from real sites' hosts: the post server answers at x.com and
// the other `POST_HOSTS`, which the browser resolves to 127.0.0.1, with the
// fixtures in e2e/pages/posts/.
import type { BrowserContext, CDPSession, Page, Worker } from "@playwright/test";
import { databaseRows, expect, holdWrites, releaseWrites, test } from "./fixtures.ts";
import { seedLibrary } from "./library.ts";

const T0 = 1_762_183_860_000;
const snowflake = (ms: number) => String(BigInt(ms - 1_288_834_974_657) << 22n);

interface DomNode {
  nodeId: number;
  nodeName: string;
  nodeValue: string;
  attributes?: string[];
  children?: DomNode[];
  shadowRoots?: DomNode[];
  shadowRootType?: string;
}

/** Reads the status line through DevTools, which sees into its closed shadow root as no page script can. */
async function pageBar(cdp: CDPSession): Promise<{ line: string; buttons: number } | undefined> {
  const { root } = (await cdp.send("DOM.getDocument", { depth: -1, pierce: true })) as { root: DomNode };
  let found: { line: string; buttons: number } | undefined;
  let buttons = 0;
  const text = (node: DomNode): string => (node.nodeName === "#text" ? node.nodeValue : (node.children ?? []).map(text).join(""));
  const visit = (node: DomNode, shadowed: boolean) => {
    if (shadowed) {
      const classes = node.attributes?.[node.attributes.indexOf("class") + 1];
      if (node.nodeName === "DIV" && node.attributes?.includes("class") === true && classes === "bar") found = { line: text(node), buttons: 0 };
      if (node.nodeName === "BUTTON") buttons++;
    }
    for (const child of node.shadowRoots ?? []) visit(child, true);
    for (const child of node.children ?? []) visit(child, shadowed);
  };
  visit(root, false);
  return found === undefined ? undefined : { ...found, buttons };
}

/**
 * Checks through DevTools that the status line has a closed shadow root, no
 * event listeners in the page's world or the extension's isolated world, no
 * focusable node, and no hold on the pointer. The isolated world's `window`
 * must have the `listening` listeners, which shows the check sees that world.
 */
async function barHoldsNothing(cdp: CDPSession, page: Page, extensionId: string, listening: string[]): Promise<void> {
  // Enabling the runtime reports every context the page has, the isolated worlds included.
  const contexts: { id: number; origin: string; auxData?: { type?: string; isDefault?: boolean } }[] = [];
  const created = (event: { context: (typeof contexts)[number] }) => contexts.push(event.context);
  cdp.on("Runtime.executionContextCreated", created);
  await cdp.send("Runtime.enable");
  cdp.off("Runtime.executionContextCreated", created);
  const isolated = contexts.filter((context) => context.auxData?.type === "isolated" && context.origin === `chrome-extension://${extensionId}`);
  expect(isolated.length).toBeGreaterThan(0);
  const worlds = [...contexts.filter((context) => context.auxData?.isDefault === true), ...isolated];
  const listenersOf = async (objectId: string) =>
    ((await cdp.send("DOMDebugger.getEventListeners", { objectId, depth: 0 })) as { listeners: { type: string }[] }).listeners.map((listener) => listener.type);
  const seen = new Set<string>();
  for (const world of isolated) {
    const { result } = (await cdp.send("Runtime.evaluate", { expression: "window", contextId: world.id })) as { result: { objectId: string } };
    for (const type of await listenersOf(result.objectId)) seen.add(type);
  }
  expect([...seen]).toEqual(expect.arrayContaining(listening));
  const { root } = (await cdp.send("DOM.getDocument", { depth: -1, pierce: true })) as { root: DomNode };
  const html = (root.children ?? []).find((node) => node.nodeName === "HTML");
  const hosts = (html?.children ?? []).filter((node) => (node.shadowRoots ?? []).length > 0);
  expect(hosts.map((host) => (host.shadowRoots ?? []).map((shadow) => shadow.shadowRootType))).toEqual([["closed"]]);
  const host = hosts[0] as DomNode;
  const nodes: DomNode[] = [host, ...(host.shadowRoots ?? [])];
  const walk = (node: DomNode) => {
    for (const child of node.children ?? []) {
      if (child.nodeName === "#text") continue;
      nodes.push(child);
      walk(child);
    }
  };
  for (const shadow of host.shadowRoots ?? []) walk(shadow);
  expect(nodes.length).toBeGreaterThan(5);
  let bar: DomNode | undefined;
  for (const node of nodes) {
    const found: string[] = [];
    let resolved = 0;
    for (const world of worlds) {
      let objectId: string;
      try {
        ({
          object: { objectId },
        } = (await cdp.send("DOM.resolveNode", { nodeId: node.nodeId, executionContextId: world.id })) as { object: { objectId: string } });
      } catch {
        // A context of another frame can't hold the node.
        continue;
      }
      resolved++;
      found.push(...(await listenersOf(objectId)).map((type) => `${node.nodeName} ${type}`));
    }
    expect(resolved).toBeGreaterThanOrEqual(2);
    expect(found).toEqual([]);
    const { object } = (await cdp.send("DOM.resolveNode", { nodeId: node.nodeId })) as { object: { objectId: string } };
    const { result } = (await cdp.send("Runtime.callFunctionOn", {
      objectId: object.objectId,
      functionDeclaration: "function () { return this.tabIndex ?? -1; }",
      returnByValue: true,
    })) as { result: { value: number } };
    expect(result.value).toBeLessThan(0);
    if (node.attributes?.[node.attributes.indexOf("class") + 1] === "bar") bar = node;
  }
  const { model } = (await cdp.send("DOM.getBoxModel", { nodeId: (bar as DomNode).nodeId })) as { model: { border: number[]; height: number } };
  expect(model.height).toBe(40);
  const [x1, y1, , , x3, y3] = model.border as [number, number, number, number, number, number];
  const found = await page.evaluate(
    ({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      const host = [...document.documentElement.children].find((child) => child.localName === "div");
      return { found: element !== null, host: element === host };
    },
    { x: (x1 + x3) / 2, y: (y1 + y3) / 2 },
  );
  expect(found).toEqual({ found: true, host: false });
}

async function addPosts(page: Page, from: number, count: number): Promise<void> {
  await page.evaluate(
    ({ from, count }) => {
      const cell = document.querySelector('[data-testid="cellInnerDiv"]') as Element;
      for (let i = from; i < from + count; i++) {
        const copy = cell.cloneNode(true) as Element;
        for (const link of copy.querySelectorAll('a[href*="/status/"]')) link.setAttribute("href", `/user0/status/${10n ** 17n + BigInt(i)}`);
        cell.parentElement?.append(copy);
      }
    },
    { from, count },
  );
}

interface ExtensionApi {
  action: { getBadgeText(details: { tabId: number }): Promise<string> };
  tabs: { query(info: Record<string, unknown>): Promise<{ id: number }[]> };
}

async function runningWorker(context: BrowserContext): Promise<Worker> {
  return context.serviceWorkers().at(-1) ?? (await context.waitForEvent("serviceworker"));
}

async function badgeOf(context: BrowserContext, page: Page): Promise<string> {
  await page.bringToFront();
  const worker = await runningWorker(context);
  return worker.evaluate(async () => {
    const chrome = (globalThis as unknown as { chrome: ExtensionApi }).chrome;
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return tab === undefined ? "no tab" : chrome.action.getBadgeText({ tabId: tab.id });
  });
}

async function startCollecting(page: Page, openPopup: (page: Page) => Promise<Page>, into?: string): Promise<Page> {
  const popup = await openPopup(page);
  await popup.getByRole("button", { name: "Save posts", exact: true }).click();
  const ask = popup.getByRole("region", { name: "Save posts" });
  if (into === undefined) await ask.getByRole("radio", { name: "None" }).check();
  else {
    await ask.getByRole("radio", { name: "Existing" }).check();
    await ask.getByRole("combobox", { name: "Existing collection" }).selectOption({ label: into });
  }
  await ask.getByRole("switch", { name: "Keep collecting as I scroll" }).check();
  await popup.getByRole("button", { name: "Start collecting" }).click();
  await expect(popup.getByRole("region", { name: "Collecting posts" })).toBeVisible();
  return popup;
}

function header(popup: Page) {
  return popup.getByRole("status");
}

test("a post's page saves with the post's details, and a status page whose post bkmrk can't find says so", async ({ context, openPopup, postServer, extensionPage }) => {
  const address = postServer.serve(`https://x.com/wren/status/${snowflake(T0)}`, "posts/x/status.html");
  const page = await context.newPage();
  await page.goto(address);
  const popup = await openPopup(page);
  await expect(popup.getByRole("status")).toHaveText("Saved");
  await expect(popup.getByText("Post · @wren", { exact: true })).toBeVisible();
  const rows = (await databaseRows(extensionPage))["details"] as { details: Record<string, unknown> }[];
  expect(rows.map((row) => row.details)).toEqual([expect.objectContaining({ type: "post", site: "x", author: { handle: "wren", name: "wren" }, permalink: address, replyTo: { handle: "ola" } })]);
  await expect(popup.getByText(/^\d+ posts on this page$/)).toBeVisible();
  await expect(popup.getByRole("button", { name: "Save posts", exact: true })).toBeVisible();
  await popup.close();

  const missing = await context.newPage();
  await missing.goto(postServer.serve("https://x.com/wren/status/12345678901234", "posts/x/status.html"));
  const second = await openPopup(missing);
  await expect(second.getByRole("status")).toHaveText("Saved");
  await expect(second.getByText("Saved as a link. bkmrk didn't recognize this post.")).toBeVisible();
});

test("Save N posts saves a page's posts in one group into a new collection, counts the saved ones, and undoes as one", async ({
  context,
  openManager,
  openPopup,
  postServer,
  storedBookmarks,
  withStore,
  extensionPage,
}) => {
  const address = postServer.serve("https://x.com/i/bookmarks", "posts/x/bookmarks.html");
  const origin = new URL(address).origin;
  await seedLibrary(withStore, { bookmarks: [{ address: `${origin}/user0/status/${snowflake(T0)}`, title: "Saved before" }] });
  const page = await context.newPage();
  await page.goto(address);
  const popup = await openPopup(page);
  await expect(popup.getByRole("status")).toHaveText("Saved");
  await expect(popup.getByText("12 posts on this page", { exact: true })).toBeVisible();
  await popup.getByRole("button", { name: "Save posts", exact: true }).click();
  const ask = popup.getByRole("region", { name: "Save posts" });
  await expect(header(popup)).toHaveText("Save 12 posts");
  await expect(ask.getByText("12 posts on this page · 1 already saved")).toBeVisible();
  await expect(ask.getByRole("radio", { name: "New" })).toBeChecked();
  const collection = await ask.getByRole("textbox", { name: "New collection's name" }).inputValue();
  expect(collection).toMatch(/^X · [A-Z][a-z]{2} \d{1,2}$/);
  await expect(ask.getByRole("combobox", { name: "Tags" })).toBeFocused();
  await ask.getByRole("combobox", { name: "Tags" }).fill("thread");
  await ask.getByRole("combobox", { name: "Tags" }).press("Enter");
  const groups = ((await databaseRows(extensionPage))["groups"] ?? []).length;
  await popup.getByRole("button", { name: "Save 12 posts" }).click();
  await expect(header(popup)).toHaveText("Saved 11 posts");
  await expect(popup.getByText(`to ${collection}`, { exact: true })).toBeVisible();
  await expect(popup.getByText("1 already saved.", { exact: true })).toBeVisible();

  const saved = (await storedBookmarks()).filter((row) => row.address.includes("/status/") && !row.deleted && row.title !== "Saved before");
  expect(saved).toHaveLength(11);
  expect(saved.every((row) => row.tags.join() === "thread" && row.collections.length === 1)).toBe(true);
  expect(saved.map((row) => row.title)).toContain("@user1: Bookmarked post 1 second line");
  const rows = await databaseRows(extensionPage);
  expect((rows["groups"] ?? []).length).toBe(groups + 1);
  expect((rows["details"] ?? []).filter((row) => (row as { details: { type: string } }).details.type === "post")).toHaveLength(11);

  await popup.getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await storedBookmarks()).filter((row) => row.address.includes("/status/") && !row.deleted).map((row) => row.title)).toEqual(["Saved before"]);
  await expect(popup.getByRole("button", { name: "Redo" })).toBeVisible();
  await popup.close();

  const again = await openPopup(page);
  await again.getByRole("button", { name: "Save posts", exact: true }).click();
  await again.getByRole("button", { name: "Save 12 posts" }).click();
  await expect(header(again)).toHaveText("Saved 11 posts");
  const manager = await openManager();
  await manager.getByRole("row", { name: /@user7: Bookmarked post 7/ }).click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  await expect(pane.getByText("Text cut off on the page")).toBeVisible();
  await manager.getByRole("row", { name: /@user1: Bookmarked post 1/ }).click();
  await expect(pane.getByText("@user1", { exact: true })).toBeVisible();
  await expect(pane.getByText("Text cut off on the page")).toHaveCount(0);
  await manager.close();
});

function enterKey(popup: Page, init: { isComposing?: boolean; repeat?: boolean }): Promise<void> {
  return popup.evaluate((init) => {
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true, ...init }));
  }, init);
}

test("Enter opens Save posts only with no field focused, and never in the title on open, in the note, while an input method composes, or held", async ({
  context,
  openPopup,
  postServer,
  storedBookmarks,
}) => {
  const page = await context.newPage();
  await page.goto(postServer.serve("https://x.com/i/bookmarks?enter", "posts/x/bookmarks.html"));
  const popup = await openPopup(page);
  await expect(popup.getByRole("button", { name: "Save posts", exact: true })).toBeVisible();
  const panel = popup.getByRole("region", { name: "Save posts" });
  const title = popup.getByLabel("Title");
  await expect(title).toBeFocused();
  await popup.keyboard.press("Enter");
  await expect(title).toBeFocused();
  const note = popup.getByLabel("Note");
  await note.click();
  await popup.keyboard.type("one");
  await popup.keyboard.press("Enter");
  await popup.keyboard.type("two");
  await expect(note).toHaveValue("one\ntwo");
  await expect(panel).toHaveCount(0);
  await popup.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await enterKey(popup, { isComposing: true });
  await enterKey(popup, { repeat: true });
  await popup.waitForTimeout(300);
  await expect(panel).toHaveCount(0);
  await popup.keyboard.press("Enter");
  await expect(panel).toBeVisible();
  expect((await storedBookmarks()).filter((row) => row.address.includes("/status/"))).toEqual([]);
  await panel.getByRole("combobox", { name: "Tags" }).fill("thread");
  await popup.keyboard.press("Enter");
  await expect(panel.getByText("thread", { exact: true })).toBeVisible();
  expect((await storedBookmarks()).filter((row) => row.address.includes("/status/"))).toEqual([]);
  await popup.keyboard.press("ControlOrMeta+Enter");
  await expect(header(popup)).toHaveText("Saved 12 posts");
  expect((await storedBookmarks()).filter((row) => row.address.includes("/status/") && !row.deleted)).toHaveLength(12);
});

test("a posts banner that comes after the view opens takes room kept for it, so no control moves", async ({ context, extensionPage, openPopup, postServer }) => {
  const page = await context.newPage();
  await page.goto(postServer.serve("https://x.com/i/bookmarks?late", "posts/x/bookmarks.html"));
  await holdWrites(extensionPage, ["patterns"]);
  const popup = await openPopup(page);
  await expect(popup.getByRole("status")).toHaveText("Saved");
  const banner = popup.getByRole("button", { name: "Save posts", exact: true });
  await expect(banner).toHaveCount(0);
  const controls = [popup.getByLabel("Title"), popup.getByRole("button", { name: "Star" }), popup.getByRole("combobox", { name: "Tags" }), popup.getByRole("button", { name: "Undo save" }), popup.getByRole("button", { name: "Open bkmrk" })];
  const boxes = () => Promise.all(controls.map((control) => control.boundingBox()));
  const before = await boxes();
  expect(before.every((box) => box !== null)).toBe(true);
  await releaseWrites(extensionPage);
  await expect(banner).toBeVisible();
  expect(await boxes()).toEqual(before);
});

test("Save N posts refuses when the page changed after the popup counted its posts, and asks again with the new count", async ({ context, openPopup, postServer, storedBookmarks }) => {
  const address = postServer.serve("https://x.com/i/bookmarks?changed", "posts/x/bookmarks.html");
  const page = await context.newPage();
  await page.goto(address);
  const popup = await openPopup(page);
  await popup.getByRole("button", { name: "Save posts", exact: true }).click();
  const ask = popup.getByRole("region", { name: "Save posts" });
  await expect(ask.getByText("12 posts on this page", { exact: true })).toBeVisible();
  await ask.getByRole("radio", { name: "None" }).check();
  await page.evaluate(() => {
    for (const link of document.querySelectorAll('a[href*="/status/"]')) link.setAttribute("href", (link.getAttribute("href") ?? "").replace(/status\/(\d+)/, (_, id: string) => `status/${BigInt(id) + 7n}`));
  });
  await addPosts(page, 0, 20);
  await popup.getByRole("button", { name: "Save 12 posts" }).click();
  await expect(ask.getByText("The page changed. Look again.")).toBeVisible();
  await expect(ask.getByText("32 posts on this page", { exact: true })).toBeVisible();
  expect((await storedBookmarks()).filter((row) => row.address.includes("/status/"))).toEqual([]);
  await popup.getByRole("button", { name: "Save 32 posts" }).click();
  await expect(header(popup)).toHaveText("Saved 32 posts");
  expect((await storedBookmarks()).filter((row) => row.address.includes("/status/") && !row.deleted)).toHaveLength(32);
});

test("Keep collecting as I scroll shows only a count in the page, which can't read the collection or drive anything, and saves from the popup the count it showed", async ({
  context,
  openPopup,
  extensionId,
  postServer,
  storedBookmarks,
  stopServiceWorker,
  withStore,
}) => {
  await seedLibrary(withStore, { collections: [{ name: "Divorce lawyers" }], bookmarks: [] });
  const address = postServer.serve("https://x.com/i/bookmarks?collect", "posts/x/bookmarks.html");
  const page = await context.newPage();
  await page.goto(address);
  // Chrome can request the site's icon before or after the listener starts.
  const icon = new URL("/favicon.ico", address).href;
  const cdp = await context.newCDPSession(page);
  const requests: string[] = [];
  cdp.on("Network.requestWillBeSent", (event: { request: { url: string } }) => void (event.request.url !== icon && requests.push(event.request.url)));
  await cdp.send("Network.enable");
  const fonts = await page.evaluate(() => document.fonts.size);
  const popup = await startCollecting(page, openPopup, "Divorce lawyers");
  await expect(header(popup)).toHaveText("Collecting on x.com · 12");
  await popup.close();

  await expect.poll(async () => await pageBar(cdp)).toEqual({ line: "bkmrk · collecting posts · 12", buttons: 0 });
  await barHoldsNothing(cdp, page, extensionId, ["keydown", "pagehide"]);
  expect(requests.filter((url) => !url.startsWith("data:"))).toEqual([]);
  expect(await page.evaluate(() => document.fonts.size)).toBe(fonts);
  await page.evaluate(async () => void (await fetch(location.href)));
  await expect.poll(() => requests).toEqual([address]);
  await expect.poll(() => badgeOf(context, page)).toBe("12");
  // The closed root keeps the page's scripts from the line's nodes (not from its words, which `window.find` finds), and the host takes no pointer.
  expect(
    await page.evaluate(() => [...document.documentElement.children].filter((child) => child.localName === "div").map((child) => [child.shadowRoot, getComputedStyle(child).pointerEvents])),
  ).toEqual([[null, "none"]]);

  await addPosts(page, 0, 30);
  await expect.poll(async () => (await pageBar(cdp))?.line).toBe("bkmrk · collecting posts · 42");
  await stopServiceWorker();
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await page.waitForTimeout(300);
  expect((await pageBar(cdp))?.line).toBe("bkmrk · collecting posts · 42");

  const second = await openPopup(page);
  const region = second.getByRole("region", { name: "Collecting posts" });
  await expect(header(second)).toHaveText("Collecting on x.com · 42");
  await expect(region.getByText("42 posts so far · Scroll the page for more.")).toBeVisible();
  await expect(region.getByTitle("Divorce lawyers", { exact: true })).toBeVisible();
  await addPosts(page, 30, 5);
  await expect(header(second)).toHaveText("Collecting on x.com · 47");
  await second.getByRole("button", { name: "Stop and save" }).click();
  await expect(header(second)).toHaveText("Saved 47 posts");
  await expect(second.getByText("to Divorce lawyers", { exact: true })).toBeVisible();
  await expect.poll(async () => await pageBar(cdp)).toBeUndefined();
  const saved = (await storedBookmarks()).filter((row) => row.address.includes("/status/") && !row.deleted);
  expect(saved).toHaveLength(47);
  for (const text of ["Divorce lawyers", "Saved 47"]) expect(await page.evaluate((text) => (window as unknown as { find(text: string): boolean }).find(text), text)).toBe(false);

  await second.getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await storedBookmarks()).filter((row) => row.address.includes("/status/") && !row.deleted)).toHaveLength(0);
  await expect.poll(() => badgeOf(context, page)).toBe("✓");
  await expect.poll(() => badgeOf(context, page), { timeout: 8_000 }).toBe("");
});

test("collecting pauses while the page shows another address and goes on when it is back; Cancel in the popup drops the posts; a reload drops them and the popup says so", async ({
  context,
  openPopup,
  postServer,
  storedBookmarks,
}) => {
  const address = postServer.serve("https://x.com/i/bookmarks?ends", "posts/x/bookmarks.html");
  const page = await context.newPage();
  await page.goto(address);
  (await startCollecting(page, openPopup)).close();
  const cdp = await context.newCDPSession(page);
  await expect.poll(async () => (await pageBar(cdp))?.line).toBe("bkmrk · collecting posts · 12");

  await page.evaluate(() => history.pushState(null, "", "/home"));
  await expect.poll(async () => (await pageBar(cdp))?.line).toBe("bkmrk · paused · 12");
  await addPosts(page, 0, 5);
  await page.waitForTimeout(300);
  expect((await pageBar(cdp))?.line).toBe("bkmrk · paused · 12");
  const paused = await openPopup(page);
  await expect(header(paused)).toHaveText("Paused on x.com · 12");
  await expect(paused.getByText("Go back to that tab to keep collecting.")).toBeVisible();
  await expect(paused.getByRole("button", { name: "Save 12 posts" })).toBeEnabled();
  await paused.close();
  await page.evaluate(() => history.back());
  await expect.poll(async () => (await pageBar(cdp))?.line).toBe("bkmrk · collecting posts · 17");

  const canceling = await openPopup(page);
  await canceling.getByRole("button", { name: "Cancel" }).click();
  await expect(header(canceling)).toHaveText("Stopped");
  await expect(canceling.getByText("Nothing was saved", { exact: true })).toBeVisible();
  await expect.poll(async () => await pageBar(cdp)).toBeUndefined();
  await expect.poll(() => badgeOf(context, page)).toBe("");
  await canceling.close();

  (await startCollecting(page, openPopup)).close();
  await expect.poll(async () => (await pageBar(cdp))?.line).toBe("bkmrk · collecting posts · 17");
  await page.reload();
  await expect.poll(() => badgeOf(context, page)).toBe("17");
  const dropped = await openPopup(page);
  await expect(dropped.getByText("bkmrk dropped the posts it collected: the page reloaded or closed.")).toBeVisible();
  await expect.poll(() => badgeOf(context, page)).toBe("");
  await dropped.close();
  const next = await openPopup(page);
  await expect(next.getByText("12 posts on this page", { exact: true })).toBeVisible();
  expect((await storedBookmarks()).filter((row) => row.address.includes("/status/"))).toEqual([]);
});

async function command(extensionPage: Page, page: Page, name: string, command: Record<string, unknown>): Promise<unknown> {
  await page.bringToFront();
  return extensionPage.evaluate(
    async ({ name, command }) => {
      const chrome = (globalThis as unknown as { chrome: ExtensionApi & { tabs: { connect(tab: number, info: Record<string, unknown>): ChromePort } } }).chrome;
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      return new Promise((resolve) => {
        const port = chrome.tabs.connect(tab?.id ?? -1, { name, frameId: 0 });
        port.onMessage.addListener((message: { type: string }) => {
          if (message.type !== "state") resolve(message);
        });
        port.postMessage(command);
      });
    },
    { name, command },
  );
}

interface ChromePort {
  postMessage(message: unknown): void;
  onMessage: { addListener(listener: (message: { type: string }) => void): void };
}

test("Save saves the first posts the collector read, as many as the popup counted, and refuses a count the collector doesn't hold; the picker's Save refuses a choice it doesn't show", async ({
  context,
  openPopup,
  postServer,
  storedBookmarks,
  extensionPage,
}) => {
  const address = postServer.serve("https://x.com/i/bookmarks?counted", "posts/x/bookmarks.html");
  const page = await context.newPage();
  await page.goto(address);
  (await startCollecting(page, openPopup)).close();
  const cdp = await context.newCDPSession(page);
  await expect.poll(async () => (await pageBar(cdp))?.line).toBe("bkmrk · collecting posts · 12");
  await addPosts(page, 0, 30);
  await expect.poll(async () => (await pageBar(cdp))?.line).toBe("bkmrk · collecting posts · 42");
  expect(await command(extensionPage, page, "bkmrk-collect", { type: "save", count: 43, key: "counted-1", options: {} })).toEqual({ type: "changed" });
  expect((await storedBookmarks()).filter((row) => row.address.includes("/status/"))).toEqual([]);
  // A popup that showed 12 saves the 12 the page showed first, not the 30 it added since.
  expect(await command(extensionPage, page, "bkmrk-collect", { type: "save", count: 12, key: "counted-2", options: {} })).toMatchObject({ type: "saved", result: { status: "saved", saved: 12 } });
  const saved = (await storedBookmarks()).filter((row) => row.address.includes("/status/") && !row.deleted);
  expect(saved).toHaveLength(12);
  expect(saved.filter((row) => /\/status\/10{15}\d\d$/.test(row.address))).toEqual([]);

  const taught = await context.newPage();
  await taught.goto(postServer.serve("https://murmur.example/kept?counted", "posts/teach/kept.html"));
  const popup = await openPopup(taught);
  await popup.getByRole("button", { name: "Show bkmrk a post" }).click();
  await popup.getByRole("button", { name: "Pick a post" }).click();
  await expect(header(popup)).toHaveText("Click a post on murmur.example");
  await expect(popup.getByText("Then open bkmrk again.")).toBeVisible();
  await popup.close();
  const picked = await context.newCDPSession(taught);
  await expect.poll(async () => (await pageBar(picked))?.line).toBe("bkmrk · click a post · Esc to cancel");
  await taught.getByRole("link", { name: "Open" }).first().click();
  await expect.poll(async () => (await pageBar(picked))?.line).toBe("bkmrk · 8 selected · click the toolbar button to save");
  for (const [count, index] of [
    [8, 1],
    [7, 0],
  ])
    expect(await command(extensionPage, taught, "bkmrk-pick", { type: "save", count, index, key: `picked-${count}`, options: {} })).toEqual({ type: "changed" });
  expect((await storedBookmarks()).filter((row) => row.address.includes("/m/"))).toEqual([]);
});

test("Show bkmrk a post learns a site's posts from the post the user clicks, decides in the popup, finds them on the next visit, and Settings removes what it learned", async ({
  context,
  openPopup,
  openManager,
  extensionId,
  postServer,
  storedBookmarks,
  extensionPage,
}) => {
  const address = postServer.serve("https://murmur.example/kept", "posts/teach/kept.html");
  const page = await context.newPage();
  await page.goto(address);
  const popup = await openPopup(page);
  await expect(popup.getByRole("status")).toHaveText("Saved");
  await expect(popup.getByRole("button", { name: "Save posts", exact: true })).toHaveCount(0);
  await expect(popup.getByText("Posts on this page?")).toBeVisible();
  await popup.getByRole("button", { name: "Show bkmrk a post" }).click();
  const ask = popup.getByRole("region", { name: "Show bkmrk a post" });
  await expect(header(popup)).toHaveText("Show bkmrk a post");
  await expect(ask.getByText("Click one post. bkmrk saves every post built like it.")).toBeVisible();
  await expect(ask.getByRole("combobox", { name: "Tags" })).toHaveCount(0);
  const cdp = await context.newCDPSession(page);
  const requests: { url: string; type: string | undefined }[] = [];
  cdp.on("Network.requestWillBeSent", (event: { request: { url: string }; type?: string }) => requests.push({ url: event.request.url, type: event.type }));
  await cdp.send("Network.enable");
  const fonts = await page.evaluate(() => document.fonts.size);
  await popup.getByRole("button", { name: "Pick a post" }).click();
  await expect(header(popup)).toHaveText("Click a post on murmur.example");
  await popup.close();

  const line = async () => (await pageBar(cdp))?.line;
  await expect.poll(async () => await pageBar(cdp)).toEqual({ line: "bkmrk · click a post · Esc to cancel", buttons: 0 });
  await barHoldsNothing(cdp, page, extensionId, ["pointermove", "click", "keydown", "pointerdown", "scroll", "pagehide"]);
  await expect.poll(() => badgeOf(context, page)).toBe("…");
  expect(await page.evaluate(() => [...document.documentElement.children].filter((child) => child.localName === "div").map((child) => child.shadowRoot))).toEqual([null]);
  await page.evaluate(() => document.querySelectorAll("p")[2]?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
  await page.waitForTimeout(300);
  expect(await line()).toBe("bkmrk · click a post · Esc to cancel");

  const clicks = await page.evaluate(() => {
    let seen = 0;
    document.addEventListener("click", () => seen++);
    (window as unknown as { seenClicks: () => number }).seenClicks = () => seen;
    return seen;
  });
  await page.getByRole("link", { name: "Open" }).nth(2).click();
  await expect.poll(line).toBe("bkmrk · 8 selected · click the toolbar button to save");
  expect(page.url()).toBe(address);
  // The save's icon reads, which fetch from the page, may still run, so requests of other types are allowed.
  expect(requests.filter(({ url, type }) => url.startsWith("chrome-extension:") || ["Font", "Stylesheet", "Image"].includes(type ?? ""))).toEqual([]);
  expect(await page.evaluate(() => document.fonts.size)).toBe(fonts);
  await page.evaluate(async () => void (await fetch(location.href)));
  await expect.poll(() => requests.map(({ url }) => url)).toContain(address);
  expect(await page.evaluate(() => (window as unknown as { seenClicks: () => number }).seenClicks())).toBe(clicks);

  const second = await openPopup(page);
  const region = second.getByRole("region", { name: "Show bkmrk a post" });
  await expect(header(second)).toHaveText("8 like this");
  await expect(second.getByText("on murmur.example", { exact: true })).toBeVisible();
  await expect(region.getByText("8 outlined on the page")).toBeVisible();
  const collection = await region.getByRole("textbox", { name: "New collection's name" }).inputValue();
  expect(collection).toMatch(/^murmur\.example · [A-Z][a-z]{2} \d{1,2}$/);
  await region.getByRole("combobox", { name: "Tags" }).fill("kept");
  await region.getByRole("combobox", { name: "Tags" }).press("Enter");
  await region.getByRole("button", { name: "Narrower" }).click();
  await expect(header(second)).toHaveText("16 like this");
  await expect(region.getByText("bkmrk can't read a post from them; try Wider.")).toBeVisible();
  await expect(second.getByRole("button", { name: "Save 0 posts" })).toBeDisabled();
  await expect.poll(line).toBe("bkmrk · 0 selected · click the toolbar button to try Wider");
  await region.getByRole("button", { name: "Wider" }).click();
  await expect(header(second)).toHaveText("8 like this");
  await second.getByRole("button", { name: "Save 8 posts" }).click();
  await expect(header(second)).toHaveText("Saved 8 posts");
  await expect(second.getByText(`to ${collection}`, { exact: true })).toBeVisible();
  await expect(second.getByText("bkmrk now finds posts on murmur.example.")).toBeVisible();
  await expect.poll(async () => await pageBar(cdp)).toBeUndefined();
  const saved = (await storedBookmarks()).filter((row) => row.address.includes("/m/") && !row.deleted);
  expect(saved.map((row) => row.title).sort()).toContain("@alice: Rebuilt the garden shed with the doors from the old barn. Two weekends, one splinter.");
  expect(saved).toHaveLength(8);
  const made = ((await databaseRows(extensionPage))["collections"] ?? []) as { id: string; name: string }[];
  const into = made.find((row) => row.name === collection)?.id;
  expect(into).toBeDefined();
  expect(saved.every((row) => row.tags.join() === "kept" && row.collections.join() === into)).toBe(true);
  await second.close();

  await page.close();
  const again = await context.newPage();
  await again.goto(address);
  const third = await openPopup(again);
  await expect(third.getByText("8 posts on this page", { exact: true })).toBeVisible();
  await third.close();
  const single = await context.newPage();
  await single.goto(postServer.serve("https://murmur.example/u/ivy/m/7300300", "posts/teach/post.html"));
  const named = await openPopup(single);
  await expect(named.getByText("Post · @ivy")).toBeVisible();
  await named.close();
  await single.close();

  const manager = await openManager();
  await manager.goto(`chrome-extension://${extensionId}/manager.html?view=settings&section=taught-sites`);
  const taught = manager.getByRole("region", { name: "Taught sites" });
  await expect(taught.getByText("murmur.example", { exact: true })).toBeVisible();
  await taught.getByRole("button", { name: "Remove murmur.example" }).click();
  await expect(taught.getByText("None yet.")).toBeVisible();

  await again.close();
  const fourth = await context.newPage();
  await fourth.goto(address);
  const after = await openPopup(fourth);
  await expect(after.getByRole("button", { name: "Show bkmrk a post" })).toBeVisible();
  await expect(after.getByRole("button", { name: "Save posts", exact: true })).toHaveCount(0);
});

test("the picker covers frames, and ends on Escape and when the page changes address, without saving", async ({ context, openPopup, postServer, storedBookmarks }) => {
  const address = postServer.serve("https://murmur.example/kept?ends", "posts/teach/kept.html");
  const start = async () => {
    const page = await context.newPage();
    await page.goto(address);
    const popup = await openPopup(page);
    await popup.getByRole("button", { name: "Show bkmrk a post" }).click();
    await popup.getByRole("button", { name: "Pick a post" }).click();
    await expect(header(popup)).toHaveText("Click a post on murmur.example");
    await popup.close();
    const cdp = await context.newCDPSession(page);
    await expect.poll(async () => (await pageBar(cdp))?.line).toBe("bkmrk · click a post · Esc to cancel");
    return { page, cdp };
  };

  const framed = await start();
  await framed.page.evaluate(() => {
    const frame = document.createElement("iframe");
    frame.srcdoc = '<a href="https://murmur.example/elsewhere" style="display:block;height:150px">Inside a frame</a>';
    frame.style.cssText = "position:fixed;top:0;left:0;width:300px;height:150px;border:0";
    document.body.append(frame);
  });
  await framed.page.waitForTimeout(300);
  await framed.page.mouse.move(400, 400);
  await framed.page.mouse.move(100, 60);
  await expect.poll(async () => (await pageBar(framed.cdp))?.line).toBe("bkmrk · posts inside frames can't be picked");
  await framed.page.mouse.click(100, 60);
  await framed.page.waitForTimeout(300);
  expect(await framed.page.evaluate(() => (document.querySelector("iframe") as HTMLIFrameElement).contentDocument?.URL)).toBe("about:srcdoc");
  await framed.page.mouse.move(400, 400);
  await expect.poll(async () => (await pageBar(framed.cdp))?.line).toBe("bkmrk · click a post · Esc to cancel");
  await framed.page.close();

  const escaped = await start();
  await escaped.page.getByRole("link", { name: "Open" }).first().click();
  await expect.poll(async () => (await pageBar(escaped.cdp))?.line).toBe("bkmrk · 8 selected · click the toolbar button to save");
  await escaped.page.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await escaped.page.waitForTimeout(300);
  expect((await pageBar(escaped.cdp))?.line).toBe("bkmrk · 8 selected · click the toolbar button to save");
  await escaped.page.keyboard.press("Escape");
  await expect.poll(async () => await pageBar(escaped.cdp)).toBeUndefined();
  await expect.poll(() => badgeOf(context, escaped.page)).toBe("");
  await escaped.page.close();

  const moved = await start();
  await moved.page.getByRole("link", { name: "Open" }).first().click();
  await expect.poll(async () => (await pageBar(moved.cdp))?.line).toBe("bkmrk · 8 selected · click the toolbar button to save");
  const popup = await openPopup(moved.page);
  await expect(header(popup)).toHaveText("8 like this");
  await moved.page.evaluate(() => history.pushState(null, "", "/explore"));
  await expect.poll(async () => await pageBar(moved.cdp)).toBeUndefined();
  await expect(header(popup)).toHaveText("Stopped");
  await expect(popup.getByText("Nothing was saved", { exact: true })).toBeVisible();
  expect((await storedBookmarks()).filter((row) => row.address.includes("/m/"))).toEqual([]);
});
