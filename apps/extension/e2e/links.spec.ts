import type { Page, Worker } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { linkHost, STORE_HOST } from "./hosts.ts";
import { seedLibrary, type WithStore } from "./library.ts";
import { linkServer, type LinkServer } from "./link-server.ts";
import { recipeCode, send } from "./rule-runs.ts";

interface ExtensionApi {
  alarms: { create(name: string, info: { when: number }): Promise<void>; get(name: string): Promise<{ periodInMinutes?: number } | undefined> };
  permissions: { contains(permissions: { origins: string[] }): Promise<boolean> };
  runtime: { connect(info: { name: string }): { onMessage: { addListener(listener: (message: unknown) => void): void }; onDisconnect: { addListener(listener: () => void): void }; postMessage(message: unknown): void } };
}

/** What the first check finds, and the status once a check on another day agrees, with redirects not followed. */
const CASES: { label: string; path: string; title: string; first: { status: string; type: string }; second: string }[] = [
  { label: "ok", path: "/page", title: "Live page", first: { status: "ok", type: "ok" }, second: "ok" },
  { label: "gone", path: "/page", title: "Not found page", first: { status: "pending", type: "gone" }, second: "broken" },
  { label: "removed", path: "/page", title: "Removed page", first: { status: "pending", type: "gone" }, second: "broken" },
  { label: "chain", path: "/old", title: "Moved page", first: { status: "redirects", type: "redirects" }, second: "redirects" },
  { label: "signin", path: "/account/settings", title: "Account page", first: { status: "redirects", type: "redirects" }, second: "redirects" },
  { label: "elsewhere", path: "/article", title: "Bought page", first: { status: "redirects", type: "redirects" }, second: "redirects" },
  { label: "loop", path: "/loop", title: "Looping page", first: { status: "redirects", type: "redirects" }, second: "redirects" },
  { label: "private", path: "/page", title: "Private redirect", first: { status: "redirects", type: "redirects" }, second: "redirects" },
  { label: "lan", path: "/page", title: "Router redirect", first: { status: "redirects", type: "redirects" }, second: "redirects" },
  { label: "refresh", path: "/page", title: "Refreshing page", first: { status: "ok", type: "ok" }, second: "ok" },
  { label: "hijack", path: "/page", title: "Hijacked page", first: { status: "redirects", type: "redirects" }, second: "redirects" },
  { label: "head", path: "/page", title: "GET only page", first: { status: "ok", type: "ok" }, second: "ok" },
  { label: "slow", path: "/page", title: "Slow page", first: { status: "ok", type: "ok" }, second: "ok" },
  { label: "big", path: "/page", title: "Big page", first: { status: "ok", type: "ok" }, second: "ok" },
  { label: "big-title", path: "/page", title: "Big title page", first: { status: "pending", type: "soft404" }, second: "broken" },
  { label: "big-header", path: "/page", title: "Big header page", first: { status: "unknown", type: "unreachable" }, second: "unknown" },
  { label: "soft", path: "/missing", title: "Soft 404 page", first: { status: "pending", type: "soft404" }, second: "broken" },
  { label: "parked", path: "/blog/post", title: "Parked page", first: { status: "pending", type: "replaced" }, second: "broken" },
  { label: "busy", path: "/page", title: "Busy page", first: { status: "unknown", type: "blocked" }, second: "unknown" },
  { label: "down", path: "/page", title: "Down page", first: { status: "unknown", type: "error" }, second: "unknown" },
  { label: "wall", path: "/page", title: "Walled page", first: { status: "unknown", type: "blocked" }, second: "unknown" },
  { label: "tls", path: "/", title: "TLS error page", first: { status: "unknown", type: "unreachable" }, second: "unknown" },
  { label: "refused", path: "/", title: "Refused page", first: { status: "unknown", type: "unreachable" }, second: "unknown" },
  { label: "barred", path: "/detail/a/b", title: "Web store page", first: { status: "unknown", type: "unreachable" }, second: "unknown" },
  { label: "slash", path: "/docs", title: "Slash page", first: { status: "ok", type: "ok" }, second: "ok" },
  { label: "www", path: "/", title: "WWW page", first: { status: "ok", type: "ok" }, second: "ok" },
];

const FOLLOWED: { label: string; path: string; title: string; first: { status: string; type: string }; second: string }[] = [
  { label: "ok", path: "/page", title: "Live page", first: { status: "ok", type: "ok" }, second: "ok" },
  { label: "chain", path: "/old", title: "Moved page", first: { status: "ok", type: "moved" }, second: "moved" },
  { label: "signin", path: "/account/settings", title: "Account page", first: { status: "unknown", type: "signin" }, second: "unknown" },
  { label: "elsewhere", path: "/article", title: "Bought page", first: { status: "pending", type: "replaced" }, second: "broken" },
  { label: "loop", path: "/loop", title: "Looping page", first: { status: "unknown", type: "redirect" }, second: "unknown" },
  { label: "private", path: "/page", title: "Private redirect", first: { status: "unknown", type: "redirect" }, second: "unknown" },
  { label: "lan", path: "/page", title: "Router redirect", first: { status: "ok", type: "moved" }, second: "moved" },
  { label: "refresh", path: "/page", title: "Refreshing page", first: { status: "unknown", type: "redirect" }, second: "unknown" },
  { label: "hijack", path: "/page", title: "Hijacked page", first: { status: "ok", type: "moved" }, second: "moved" },
];

function caseAddress(server: LinkServer, label: string, path: string): string {
  if (label === "barred") return `https://${STORE_HOST}${path}`;
  if (label === "tls") return `https://${linkHost("tls")}:${server.port}${path}`;
  if (label === "refused") return `http://${linkHost("refused")}:${server.closedPort}${path}`;
  return server.url(label, path);
}

interface StoredRow {
  id: string;
  address: string;
  status: string;
  due: number;
  checkedAt?: number;
  outcome?: { type: string; status?: number; final?: string; why?: string; variant?: string };
}

function linkRows(withStore: WithStore): Promise<StoredRow[]> {
  return withStore(async (store) => (await store.db.links.toArray()) as unknown as StoredRow[], null);
}

/**
 * Moves every streak one day back and makes every row due, as if the last
 * checks ran yesterday. With `titled`, a broken run with no hard day also gets
 * a day eight days back, so a finding today is its third and spans a week.
 */
function dayLater(withStore: WithStore, titled = false): Promise<void> {
  return withStore(
    async (store, titled) => {
      const local = (back: number) => {
        const date = new Date(Date.now() - back * 24 * 60 * 60 * 1000);
        const pad = (value: number) => String(value).padStart(2, "0");
        return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
      };
      const day = local(1);
      await store.db.links.toCollection().modify((row) => {
        for (const streak of [row.broken, row.moved, row.dead]) {
          if (streak === undefined) continue;
          streak.days = [day];
          streak.since -= 24 * 60 * 60 * 1000;
        }
        if (row.broken?.hard?.length) row.broken.hard = [day];
        else if (titled && row.broken !== undefined) {
          row.broken.days = [local(8), day];
          row.broken.since -= 7 * 24 * 60 * 60 * 1000;
        }
        row.due = Date.now();
      });
    },
    titled,
  );
}

/** Makes the background report a connection: inside the tests' network namespace, `navigator.onLine` is false. */
function online(worker: Worker): Promise<void> {
  return worker.evaluate(() => void Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true }));
}

async function firePass(page: Page): Promise<void> {
  await page.evaluate(() => (globalThis as unknown as { chrome: ExtensionApi }).chrome.alarms.create("links", { when: Date.now() }));
  await expect
    .poll(() => page.evaluate(async () => (await (globalThis as unknown as { chrome: ExtensionApi }).chrome.alarms.get("links"))?.periodInMinutes), { timeout: 120_000 })
    .toBe(60);
}

function siteAccess(page: Page): Promise<boolean> {
  return page.evaluate(() => (globalThis as unknown as { chrome: ExtensionApi }).chrome.permissions.contains({ origins: ["http://*/*", "https://*/*"] }));
}

function checkNow(page: Page, ids: string[]): Promise<{ done: number; total: number; finished?: boolean } | undefined> {
  return page.evaluate(
    (ids) =>
      new Promise((resolve) => {
        const port = (globalThis as unknown as { chrome: ExtensionApi }).chrome.runtime.connect({ name: "link-check" });
        let last: unknown;
        port.onMessage.addListener((message) => (last = message));
        port.onDisconnect.addListener(() => resolve(last as { done: number; total: number; finished?: boolean } | undefined));
        port.postMessage({ ids });
      }),
    ids,
  );
}

async function linkSettings(page: Page): Promise<void> {
  await page.goto(page.url().replace(/manager\.html.*$/, "manager.html?view=settings&section=links"));
}

const checkSwitch = (page: Page) => page.getByRole("switch", { name: "Check links" });

const REFUSED_HOP = /^service_worker: Connecting to 'http:\/\/127\.0\.0\.1:\d+\/private' violates the following Content Security Policy directive: "connect-src /;

async function followRedirects(page: Page): Promise<void> {
  await send(page, { type: "setSetting", key: "linkRedirects", value: "on" });
}

test.describe("link checks", () => {
  test.use({ siteAccess: { links: true } });

  test("check every kind of answer through the one request function without following a redirect, confirm findings on another day, and show them", async ({ context, openManager, serviceWorker, withStore, extensionPage }) => {
    test.setTimeout(300_000);
    const server = await linkServer();
    try {
      const addresses = CASES.map((each) => caseAddress(server, each.label, each.path));
      const ids = (await seedLibrary(withStore, { bookmarks: CASES.map((each, i) => ({ address: addresses[i] as string, title: each.title, age: 60, ...(each.label === "gone" && { text: "The words this page held before it went." }) })) })).bookmarks;
      await context.addCookies([{ name: "session", value: "secret", domain: linkHost("ok"), path: "/" }]);
      await online(serviceWorker);

      const manager = await openManager();
      await linkSettings(manager);
      await expect(checkSwitch(manager)).toBeChecked();
      await expect(manager.getByRole("switch", { name: "Follow redirects" })).not.toBeChecked();
      await expect(manager.getByText("The first results take a few days. bkmrk only calls a link broken after checks on different days agree.")).toBeVisible();
      await manager.getByRole("button", { name: "Check all now" }).click();
      await expect(manager.getByText("bkmrk will check every link, a few each minute.")).toBeVisible();
      const status = manager.locator(".value[role=status]");
      await expect(status).toHaveText(new RegExp(`^Checked ${CASES.length} of ${CASES.length} · 0 broken`), { timeout: 120_000 });

      const first = new Map((await linkRows(withStore)).map((row) => [row.id, row]));
      expect(CASES.map((each, i) => ({ label: each.label, status: first.get(ids[i] as string)?.status, type: first.get(ids[i] as string)?.outcome?.type }))).toEqual(
        CASES.map((each) => ({ label: each.label, status: each.first.status, type: each.first.type })),
      );
      const outcome = (label: string) => first.get(ids[CASES.findIndex((each) => each.label === label)] as string)?.outcome;
      expect(outcome("gone")).toEqual({ type: "gone", status: 404 });
      expect(outcome("removed")).toEqual({ type: "gone", status: 410 });
      expect(outcome("chain")).toEqual({ type: "redirects" });
      expect(outcome("parked")).toEqual({ type: "replaced", why: "parked" });
      expect(outcome("busy")).toEqual({ type: "blocked", status: 429 });
      expect(outcome("down")).toEqual({ type: "error", status: 503 });
      expect(outcome("wall")).toEqual({ type: "blocked", status: 403 });
      expect(outcome("barred")).toEqual({ type: "unreachable", barred: true });
      expect(outcome("slash")).toEqual({ type: "ok", variant: server.url("slash", "/docs/") });
      expect(outcome("www")).toEqual({ type: "ok", variant: `http://www.${linkHost("www")}:${server.port}/` });
      await expect(manager.getByText("7 links redirect to another address. bkmrk doesn't follow redirects, so it can't tell whether those pages still exist.")).toBeVisible();

      expect(server.privateHits()).toBe(0);
      expect(server.routerHits()).toBe(0);
      expect(server.seen.filter((request) => request.host === "www.example.org")).toEqual([]);
      expect(server.seen.filter((request) => request.path.startsWith("/login") || request.path === "/older" || request.path === "/new")).toEqual([]);
      expect(server.seen.length).toBeGreaterThan(0);
      for (const request of server.seen) {
        expect(request.headers.cookie, `${request.method} ${request.host}${request.path}`).toBeUndefined();
        expect(request.headers.referer).toBeUndefined();
        expect(request.headers["user-agent"]).toMatch(/Chrome\//);
        expect(request.headers.accept).toBe("text/html,application/xhtml+xml,*/*;q=0.8");
      }
      const methods = (label: string) => server.seen.filter((request) => request.host === linkHost(label)).map((request) => `${request.method}${request.headers.range === undefined ? "" : ` ${request.headers.range}`} ${request.path}`);
      expect(methods("ok")).toEqual(["HEAD /page", "GET bytes=0-32767 /page"]);
      expect(methods("head")).toEqual(["HEAD /page", "GET bytes=0-32767 /page"]);
      // Only the address and its variants; the https ones fail against this http server.
      expect(server.seen.filter((request) => request.host.endsWith(linkHost("chain"))).map((request) => `${request.method} ${request.host}${request.path}`)).toEqual([
        `HEAD ${linkHost("chain")}/old`,
        `GET www.${linkHost("chain")}/old`,
        `GET ${linkHost("chain")}/old/`,
      ]);
      for (const body of Object.values(server.big)) {
        expect(body.closed).toBe(true);
        expect(body.queued, JSON.stringify(server.big)).toBeLessThan(16 * 1024 * 1024);
      }

      // A not-found status is confirmed on its second day; a title finding needs a third, a week after the first.
      await dayLater(withStore, true);
      await firePass(extensionPage);
      const second = new Map((await linkRows(withStore)).map((row) => [row.id, row]));
      expect(CASES.map((each, i) => ({ label: each.label, status: second.get(ids[i] as string)?.status }))).toEqual(CASES.map((each) => ({ label: each.label, status: each.second })));
      expect(server.privateHits()).toBe(0);
      expect(server.routerHits()).toBe(0);

      await manager.goto(manager.url().replace(/manager\.html.*$/, "manager.html"));
      const broken = manager.getByRole("treeitem").filter({ has: manager.locator(".label", { hasText: /^Broken links$/ }) });
      await expect(broken).toContainText("5");
      await broken.click();
      await expect(manager).toHaveURL(/\?view=broken$/);
      await expect(manager.getByRole("heading", { name: "Broken links", level: 2 })).toBeVisible();
      const rows = manager.getByRole("row");
      await expect(rows).toHaveCount(5);
      const row = (title: string) => rows.filter({ has: manager.locator(".title", { hasText: new RegExp(`^${title}$`) }) });
      await expect(row("Not found page").locator(".finding")).toHaveText(/^Gone since /);
      await expect(row("Not found page").locator(".link-mark")).toHaveAttribute("title", /^Broken link: Gone since /);
      await expect(row("Big title page").locator(".finding")).toHaveText(/^Shows a “not found” page since /);
      await expect(row("Soft 404 page").locator(".finding")).toHaveText(/^Shows a “not found” page since /);
      await expect(row("Parked page").locator(".finding")).toHaveText(/^Domain parked or for sale since /);

      await manager.goto(manager.url().replace(/manager\.html.*$/, `manager.html?q=${encodeURIComponent("is:broken")}`));
      await expect(rows).toHaveCount(5);
      await manager.goto(manager.url().replace(/manager\.html.*$/, `manager.html?q=${encodeURIComponent("is:moved")}`));
      await expect(manager.getByText("No matches", { exact: true })).toBeVisible();
    } finally {
      await server.close();
    }
  });

  test("with Follow redirects on, checks follow redirects: moves and redirects elsewhere confirm, a redirect target keeps only its origin and path, and a public name that leads to a device on this network gets the request", async ({
    openManager,
    serviceWorker,
    withStore,
    extensionPage,
    expectError,
  }) => {
    test.setTimeout(300_000);
    const server = await linkServer();
    try {
      await followRedirects(extensionPage);
      const ids = (await seedLibrary(withStore, { bookmarks: FOLLOWED.map((each) => ({ address: server.url(each.label, each.path), title: each.title, age: 60 })) })).bookmarks as string[];
      await online(serviceWorker);
      expectError(REFUSED_HOP, 2);
      expect(await checkNow(extensionPage, ids)).toMatchObject({ done: FOLLOWED.length, finished: true });
      const first = new Map((await linkRows(withStore)).map((row) => [row.id, row]));
      expect(FOLLOWED.map((each, i) => ({ label: each.label, status: first.get(ids[i] as string)?.status, type: first.get(ids[i] as string)?.outcome?.type }))).toEqual(
        FOLLOWED.map((each) => ({ label: each.label, status: each.first.status, type: each.first.type })),
      );
      const outcome = (label: string) => first.get(ids[FOLLOWED.findIndex((each) => each.label === label)] as string)?.outcome;
      expect(outcome("chain")).toEqual({ type: "moved", final: server.url("chain", "/new") });
      expect(outcome("signin")).toEqual({ type: "signin", final: server.url("signin", "/login") });
      expect(outcome("elsewhere")).toEqual({ type: "replaced", why: "site", final: `http://www.example.org:${server.port}/` });
      expect(outcome("hijack")).toEqual({ type: "moved", final: `http://www.example.org:${server.port}/search` });
      expect(outcome("lan")).toEqual({ type: "moved", final: `http://home-router.net:${server.port}/admin` });
      expect(JSON.stringify([...first.values()])).not.toContain("SECRET123");
      expect(JSON.stringify([...first.values()])).not.toContain("reboot");
      // The extension's policy refuses the hops to a numeric address and the meta refresh to a local name; the public name that leads here gets the request.
      expect(server.privateHits()).toBe(0);
      expect(server.routerHits()).toBeGreaterThan(0);

      await dayLater(withStore);
      expect(await checkNow(extensionPage, ids)).toMatchObject({ done: FOLLOWED.length, finished: true });
      const second = new Map((await linkRows(withStore)).map((row) => [row.id, row]));
      expect(FOLLOWED.map((each, i) => ({ label: each.label, status: second.get(ids[i] as string)?.status }))).toEqual(FOLLOWED.map((each) => ({ label: each.label, status: each.second })));

      const manager = await openManager();
      const rows = manager.getByRole("row");
      const row = (title: string) => rows.filter({ has: manager.locator(".title", { hasText: new RegExp(`^${title}$`) }) });
      await manager.goto(manager.url().replace(/manager\.html.*$/, "manager.html?view=broken"));
      await expect(row("Bought page").locator(".finding")).toHaveText(`Now redirects to example.org:${server.port}`);
      await manager.goto(manager.url().replace(/manager\.html.*$/, `manager.html?q=${encodeURIComponent("is:moved")}`));
      await expect(rows).toHaveCount(3);
      await expect(row("Moved page").locator(".link-mark")).toHaveAttribute("title", `Moved to ${linkHost("chain")}:${server.port}/new`);
    } finally {
      await server.close();
    }
  });

  test("the pane's Link line checks now, updates a moved address with History and Undo when redirects are followed, offers the archived copy, and the list's Check links now reports its progress", async ({
    openManager,
    serviceWorker,
    withStore,
    extensionPage,
  }) => {
    test.setTimeout(120_000);
    const server = await linkServer();
    try {
      await followRedirects(extensionPage);
      const moved = server.url("chain", "/old");
      const [gone, chain, signin, live] = (
        await seedLibrary(withStore, {
          bookmarks: [
            { address: server.url("gone", "/page"), title: "Not found page", age: 60, text: "The words this page held before it went." },
            { address: moved, title: "Moved page", age: 60 },
            { address: server.url("signin", "/account/settings"), title: "Account page", age: 60 },
            { address: server.url("ok", "/page"), title: "Live page", age: 60 },
          ],
        })
      ).bookmarks as [string, string, string, string];
      await online(serviceWorker);
      // The second check also checks the live page again, as the unrelated answer its finding needs.
      expect(await checkNow(extensionPage, [gone, chain, signin, live])).toEqual({ done: 4, total: 4, finished: true });
      await dayLater(withStore);

      const manager = await openManager();
      const pane = manager.locator(".detail");
      const rows = manager.getByRole("row");
      const row = (title: string) => rows.filter({ has: manager.locator(".title", { hasText: new RegExp(`^${title}$`) }) });
      await row("Not found page").click();
      const line = pane.locator(".link-line");
      await expect(line.locator(".finding")).toHaveText(/^Not found on .* · bkmrk will check again on another day$/);
      await line.getByRole("button", { name: "Check now" }).click();
      // The check of the live page that stands in for an unrelated answer adds its own paced requests.
      await expect(line.locator(".finding")).toHaveText(/^Gone since /, { timeout: 30_000 });
      await expect(line.getByRole("button", { name: "Check now" })).toBeEnabled();
      await expect(line.getByRole("link", { name: "Open archived copy" })).toHaveAttribute("href", `https://web.archive.org/web/${server.url("gone", "/page")}`);
      await expect(line.getByRole("button", { name: "Archive" })).toBeVisible();
      await expect(line.getByRole("button", { name: "Remove" })).toBeVisible();
      await expect(line.locator(".kept")).toHaveText("The page is gone. bkmrk kept its text. Read");

      await row("Account page").click();
      await expect(line.locator(".finding")).toHaveText("Needs sign-in");

      await row("Moved page").click();
      await line.getByRole("button", { name: "Check now" }).click();
      await expect(line.locator(".finding")).toHaveText(`Moved to ${linkHost("chain")}:${server.port}/new`, { timeout: 30_000 });
      await line.getByRole("button", { name: "Update address" }).click();
      const dialog = manager.getByRole("dialog", { name: "Update address" });
      await expect(dialog).toContainText(`${server.url("chain", "/old")} → ${server.url("chain", "/new")}. bkmrk only keeps the site and path from the redirect.`);
      await expect(dialog).toContainText("Undo puts the old address back.");
      const history = () => send<{ groups: { offer: string | null }[] }>(extensionPage, { type: "history", limit: 10 }).then(({ groups }) => groups);
      const before = (await history()).length;
      await dialog.getByRole("button", { name: "Update" }).click();
      const address = () => withStore(async (store, id) => (await store.get("bookmark", id as never))?.address, chain);
      await expect.poll(address).toBe(server.url("chain", "/new"));
      await expect.poll(async () => (await history()).length).toBe(before + 1);
      expect((await history())[0]?.offer).toBe("undo");
      await expect(line.locator(".finding")).toHaveText("Not checked yet");
      await manager.getByRole("group", { name: "Last change" }).getByRole("button", { name: "Undo" }).click();
      await expect.poll(address).toBe(moved);

      await manager.getByRole("button", { name: "More" }).first().click();
      await manager.getByRole("menuitem", { name: "Check links now" }).click();
      const toast = manager.getByRole("group", { name: "Last change" });
      await expect(toast.locator(".toast-text")).toHaveText(/^Checking links · [0-4] of 4$/);
      await expect(toast.getByRole("button", { name: "Cancel" })).toBeVisible();
      await expect(toast.locator(".toast-text")).toHaveText("Checked 4 links", { timeout: 60_000 });
    } finally {
      await server.close();
    }
  });

  test("by default the pane says an address redirects and opens it in a tab, and offers Update address only to a variant of the address that answers", async ({ openManager, serviceWorker, withStore, extensionPage }) => {
    test.setTimeout(120_000);
    const server = await linkServer();
    try {
      const ids = (
        await seedLibrary(withStore, {
          bookmarks: [
            { address: server.url("elsewhere", "/article"), title: "Bought page", age: 60 },
            { address: server.url("slash", "/docs"), title: "Slash page", age: 60 },
          ],
        })
      ).bookmarks as [string, string];
      await online(serviceWorker);
      expect(await checkNow(extensionPage, ids)).toMatchObject({ done: 2, finished: true });

      const manager = await openManager();
      const pane = manager.locator(".detail");
      const rows = manager.getByRole("row");
      const row = (title: string) => rows.filter({ has: manager.locator(".title", { hasText: new RegExp(`^${title}$`) }) });
      const line = pane.locator(".link-line");
      await row("Bought page").click();
      await expect(line.locator(".finding")).toHaveText("Redirects to another address. bkmrk doesn't follow redirects.");
      await expect(line.getByRole("link", { name: "Open" })).toHaveAttribute("href", server.url("elsewhere", "/article"));
      await expect(line.getByRole("button", { name: "Update address" })).toHaveCount(0);

      await row("Slash page").click();
      await expect(line.locator(".finding")).toHaveText(`Works at ${linkHost("slash")}:${server.port}/docs`);
      await line.getByRole("button", { name: "Update address" }).click();
      const dialog = manager.getByRole("dialog", { name: "Update address" });
      await expect(dialog).toContainText(`${server.url("slash", "/docs")} → ${server.url("slash", "/docs/")}.`);
      await dialog.getByRole("button", { name: "Update" }).click();
      await expect.poll(() => withStore(async (store, id) => (await store.get("bookmark", id as never))?.address, ids[1])).toBe(server.url("slash", "/docs/"));
      expect(server.seen.filter((request) => request.host === "www.example.org")).toEqual([]);
    } finally {
      await server.close();
    }
  });

  test("rules read what the checks found as bookmark.link, and Flag dead links tags from it without a request", async ({ withStore, extensionPage, serviceWorker }) => {
    const server = await linkServer();
    try {
      const [gone, live, fresh] = (
        await seedLibrary(withStore, {
          bookmarks: [
            { address: server.url("gone", "/page"), title: "Not found page", age: 60 },
            { address: server.url("ok", "/page"), title: "Live page", age: 60, tags: ["dead-link"] },
            { address: server.url("ok", "/fresh"), title: "Fresh page" },
          ],
        })
      ).bookmarks as [string, string, string];
      await online(serviceWorker);
      expect(await checkNow(extensionPage, [gone, live])).toMatchObject({ done: 2, finished: true });
      await dayLater(withStore);
      expect(await checkNow(extensionPage, [gone])).toMatchObject({ done: 1, finished: true });
      const before = server.seen.length;

      const viewRule = "export default (bookmark) => ({ addTags: [`link-${bookmark.link === null ? 'none' : bookmark.link.status}`] })";
      const viewed = await send<{ results: { status: string; result: { ok: boolean; changes?: { addTags?: string[] } } }[] }>(extensionPage, { type: "ruleDryRun", source: viewRule, permissions: [], ids: [gone, live, fresh] });
      expect(viewed.results.map((outcome) => outcome.result.changes?.addTags)).toEqual([["link-broken"], ["link-ok"], ["link-none"]]);

      const flagged = await send<{ results: { status: string; result: { ok: boolean; changes?: { addTags?: string[]; removeTags?: string[] } } }[] }>(extensionPage, {
        type: "ruleDryRun",
        source: recipeCode("dead-links"),
        permissions: [],
        ids: [gone, live],
      });
      expect(flagged.results.map((outcome) => outcome.result.changes ?? null)).toEqual([{ addTags: ["dead-link"] }, { removeTags: ["dead-link"] }]);
      expect(server.seen.length).toBe(before);
    } finally {
      await server.close();
    }
  });
});

const NETWORK_RULE = "export default async (bookmark) => { await fetch(bookmark.address); }";

for (const holder of [
  { name: "nothing else", options: { siteAccess: { links: true as const } }, kept: false },
  // Link checks held the access when the background first found it, so it isn't the rule editor's grant, and the network rule doesn't keep it.
  { name: "a network rule", options: { siteAccess: { links: true as const, rule: NETWORK_RULE } }, kept: false },
  { name: "a waiting tab save with page text", options: { siteAccess: { links: true as const }, tabsGranted: "held" as const }, kept: true },
]) {
  test.describe(`turning link checks off with ${holder.name} holding site access`, () => {
    test.use(holder.options);

    test(`stops every check and ${holder.kept ? "keeps" : "gives up"} the access`, async ({ openManager, serviceWorker, withStore, extensionPage, stopServiceWorker }) => {
      test.setTimeout(120_000);
      const server = await linkServer();
      try {
        const [id] = (await seedLibrary(withStore, { bookmarks: [{ address: server.url("ok", "/page"), title: "Live page", age: 60 }] })).bookmarks as [string];
        await stopServiceWorker();
        await send(extensionPage, { type: "collections" });
        expect(await siteAccess(extensionPage)).toBe(true);
        expect(await checkNow(extensionPage, [id])).toMatchObject({ done: 1, finished: true });
        void serviceWorker;

        const manager = await openManager();
        await linkSettings(manager);
        await checkSwitch(manager).uncheck();
        await expect(checkSwitch(manager)).not.toBeChecked();
        await expect(manager.getByRole("button", { name: "Check all now" })).toHaveCount(0);
        if (holder.kept) {
          // A release would have run with the setting's write; one more start of the background doesn't give it up either.
          await stopServiceWorker();
          await send(extensionPage, { type: "collections" });
          await expect.poll(() => siteAccess(extensionPage)).toBe(true);
        } else await expect.poll(() => siteAccess(extensionPage)).toBe(false);

        const before = server.seen.length;
        await extensionPage.evaluate(() => (globalThis as unknown as { chrome: ExtensionApi }).chrome.alarms.create("links", { when: Date.now() }));
        await expect.poll(() => extensionPage.evaluate(async () => (await (globalThis as unknown as { chrome: ExtensionApi }).chrome.alarms.get("links")) === undefined)).toBe(true);
        expect(await checkNow(extensionPage, [id])).toMatchObject({ done: 0, total: 0, finished: true });
        expect(server.seen.length).toBe(before);

        if (!holder.kept) {
          // A scripted click after the last real click's activation runs out (5 s) carries no user gesture, so Chrome refuses the request, as a No to its prompt would.
          await manager.waitForTimeout(5_500);
          const cdp = await manager.context().newCDPSession(manager);
          await cdp.send("Runtime.evaluate", { expression: `document.querySelector('[role="switch"][aria-labelledby="setting-linkCheck"]').click()`, userGesture: false });
          await cdp.detach();
          const refusal = manager.getByRole("region", { name: "Link health" }).getByRole("status").filter({ hasText: "Needs access to all sites." });
          await expect(refusal.getByRole("button", { name: "Allow" })).toBeVisible();
          await expect(checkSwitch(manager)).not.toBeChecked();
          expect(await send<{ settings: { linkCheck: string } }>(extensionPage, { type: "settings" })).toMatchObject({ settings: { linkCheck: "off" } });
        }
      } finally {
        await server.close();
      }
    });
  });
}
