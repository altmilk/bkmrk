import type { IndexedDbStore } from "@bkmrk/storage";
import { OPEN_MANAGER_ON_INSTALL } from "../lib/install.ts";
import { LINK_HOSTS, LOCAL_HOSTS, POST_HOSTS, RULE_HOST, STORE_HOST } from "./hosts.ts";
import type * as StoreBundle from "./store-bundle.ts";
import { type Browser, type BrowserContext, type Locator, type Page, type Worker, test as base, chromium, expect } from "@playwright/test";
import { access, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { rolldown } from "rolldown";

export const STORE_BUILD = path.resolve(import.meta.dirname, "../.output/chrome-mv3");
const pagesDir = path.resolve(import.meta.dirname, "pages");

export interface PageServer {
  /** The http:// address of a file in e2e/pages. The server never ends the response for a file under `stall/`, so the page never finishes loading. */
  url(file: string): string;
  /** Counts requests for `file`, a path and query. Every test of a worker shares the server, so count a query no other test loads. */
  requests(file: string): number;
}

export interface PostServer {
  /** The https:// address, on one of `POST_HOSTS`, at which the server answers `address`'s path and query with `file` from e2e/pages. */
  serve(address: string, file: string): string;
}

export interface StoredBookmark {
  id: string;
  address: string;
  title: string;
  createdAt: number;
  deleted: boolean;
  notes: string;
  tags: string[];
  collections: string[];
  archived: boolean;
  starred?: boolean;
}

export interface Fixtures {
  timezone: string | undefined;
  userDataDir: string;
  /** Starts the browser on an empty profile, where the install opens the manager, in place of a copy of `profileTemplate`. */
  freshProfile: boolean;
  /** Grants the optional `bookmarks` permission in the profile, since headless Chromium can't answer the browser's prompt. */
  bookmarksGranted: boolean;
  /**
   * Grants the optional host permissions (`SITE_ACCESS`) in the profile. `rule` is
   * the code of a network rule the profile holds before the browser starts with
   * the grant, so the background counts the grant as the rule editor's. With
   * `links`, the `linkCheck` setting holds the grant.
   */
  siteAccess: false | { rule?: string; links?: true };
  /**
   * Grants the optional `tabs` permission in the profile. What holds the grant:
   * with `held`, a waiting tab save, which with `siteAccess` and no `rule` holds
   * `SITE_ACCESS` as well; with `mark`, the `savedMark` setting; with `unheld`,
   * nothing, so the background gives it up when it starts.
   */
  tabsGranted: false | "held" | "unheld" | "mark";
  /**
   * Grants the optional `downloads` permission in the profile and uses Chrome's
   * own downloads handling in place of Playwright's, so files land in
   * `downloadDir` by their names. With `true`, a recorded grant (`meta` row
   * `downloadsGrant`) holds it while backups are off; with `unheld`, nothing does,
   * so the background gives it up when it starts.
   */
  downloadsGranted: boolean | "unheld";
  downloadDir: string;
  context: BrowserContext;
  serviceWorker: Worker;
  extensionId: string;
  /**
   * Collects errors from the extension's pages and service workers. After each
   * test, every error must match a pattern passed to `expectError`, and each
   * pattern must match the number of errors it declared.
   */
  errors: undefined;
  extensionErrors: ExtensionErrors;
  expectedErrors: { pattern: RegExp; count: number | readonly [number, number] }[];
  /**
   * Declares `count` errors (default 1) the test causes on purpose, or `[min, max]`
   * of them for a report that can arrive after its page closes.
   */
  expectError(pattern: RegExp, count?: number | readonly [number, number]): void;
  countErrors(pattern: RegExp): Promise<number>;
  /**
   * Opens the toolbar popup for `page`'s tab and returns it once loaded. The
   * DevTools command `Extensions.triggerAction` runs the toolbar action as a click
   * does, activeTab included. The returned page belongs to a separate Playwright
   * connection over the DevTools port.
   */
  openPopup(page: Page): Promise<Page>;
  /**
   * Runs the toolbar action for `page`'s tab, which must be in front. Unlike
   * `openPopup` it works while the page's main thread is busy: Playwright's
   * `bringToFront` and a new DevTools connection both wait for that thread.
   */
  runAction(page: Page): Promise<void>;
  openManager(): Promise<Page>;
  /**
   * A tab with the extension's origin, IndexedDB, and `chrome` API that runs no
   * script of its own, so it sends no requests that could race a test's. It opens
   * before the test body, since opening a tab closes an open popup. The database
   * exists by then.
   */
  extensionPage: Page;
  storedBookmarks(): Promise<StoredBookmark[]>;
  storedLog(): Promise<unknown[]>;
  stopServiceWorker(): Promise<void>;
  /**
   * Opens the extension's database in `extensionPage` and calls `body` with the
   * store, `arg`, and the exports of `e2e/store-bundle.ts`. `body` runs in the
   * page: it can use only its arguments, and `arg` and the result must survive
   * JSON.
   */
  withStore<A, R>(body: (store: IndexedDbStore, arg: A, bundle: typeof StoreBundle) => Promise<R>, arg: A): Promise<R>;
}

export interface ChromeApi {
  runtime: {
    getManifest(): Record<string, unknown>;
    sendMessage(message: unknown): Promise<unknown>;
    onMessage: { addListener(listener: (message: unknown) => void): void };
    onConnect: { addListener(listener: (port: { name: string; onMessage: { addListener(listener: (message: unknown) => void): void } }) => void): void };
    onInstalled: { dispatch(details: { reason: string; previousVersion?: string }): void };
    onStartup: { dispatch(): void };
    connect(info: { name: string }): {
      postMessage(message: unknown): void;
      onMessage: { addListener(listener: (message: unknown) => void): void };
      onDisconnect: { addListener(listener: () => void): void };
      disconnect(): void;
    };
  };
  commands: { getAll(): Promise<{ name?: string; shortcut?: string }[]> };
  offscreen: { closeDocument(): Promise<void> };
}

declare const chrome: ChromeApi;

interface WorkerFixtures {
  extensionDir: string;
  pageServer: PageServer;
  postServer: PostServer;
  /**
   * A profile in which the extension was installed once. Chrome reports `install`
   * at every start for an extension loaded from the command line, so without the
   * `installOpened` row here every test would start with a manager tab open.
   */
  profileTemplate: string;
}

type ExtensionErrors = Awaited<ReturnType<typeof watchExtensionTargets>>;

type CdpParams = Record<string, unknown>;
type CdpEvent = (method: string, params: CdpParams, sessionId: string | undefined) => void;

export { LINK_HOSTS, LOCAL_HOSTS, RULE_HOST } from "./hosts.ts";

export class Cdp {
  #socket: WebSocket;
  #nextId = 1;
  #pending = new Map<number, { resolve: (result: CdpParams) => void; reject: (error: Error) => void }>();
  #listeners: CdpEvent[] = [];
  #closed = false;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (typeof message.id === "number") {
        const pending = this.#pending.get(message.id);
        this.#pending.delete(message.id);
        if (message.error) pending?.reject(new Error(message.error.message));
        else pending?.resolve(message.result);
      } else {
        for (const listener of this.#listeners) listener(message.method, message.params, message.sessionId);
      }
    });
    // A test's end closes the connection while targets that attached as it
    // ended still wait for replies, which no one reads.
    socket.addEventListener("close", () => {
      if (!this.#closed) for (const pending of this.#pending.values()) pending.reject(new Error("CDP connection closed"));
      this.#pending.clear();
    });
  }

  static async connect(userDataDir: string): Promise<Cdp> {
    const [port, endpoint] = (await readFile(path.join(userDataDir, "DevToolsActivePort"), "utf8")).split("\n");
    const socket = new WebSocket(`ws://127.0.0.1:${port}${endpoint}`);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    return new Cdp(socket);
  }

  send(method: string, params: CdpParams = {}, sessionId?: string): Promise<CdpParams> {
    // A closed socket drops what it is sent, and its close event has passed, so nothing would answer.
    if (this.#socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error("CDP connection closed"));
    const id = this.#nextId++;
    this.#socket.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }));
    return new Promise((resolve, reject) => this.#pending.set(id, { resolve, reject }));
  }

  on(listener: CdpEvent): void {
    this.#listeners.push(listener);
  }

  close(): void {
    this.#closed = true;
    this.#socket.close();
  }
}

interface ExceptionDetails {
  exceptionId: number;
  text: string;
  url: string;
  exception?: { description?: string };
}

// `watchExtensionTargets` collects errors through a second CDP client, since
// Playwright drops service-worker exceptions and doesn't see action popups.
// Chrome reports errors thrown by extension event listeners to the Log domain,
// not to Runtime. Runtime.enable and Log.enable replay what a target reported
// before the client attached. A page whose renderer crashed stays attached and
// never answers, so the watcher reports the crash and stops asking it.
const ATTACHED_TYPES = new Set(["page", "background_page", "iframe"]);

const ANSWER_MS = 10_000;

async function watchExtensionTargets(userDataDir: string, origin: string) {
  const cdp = await Cdp.connect(userDataDir);
  const sessions = new Map<string, { type: string; targetId: string; enabled: Promise<unknown>; attached: boolean; gone: boolean }>();
  // A page attaches at about:blank and gets its address when its first navigation commits.
  const addresses = new Map<string, string>();
  const attaching = new Set<string>();
  const exceptions = new Map<string, string>();
  const logged: string[] = [];
  const crashes = new Map<string, string>();

  cdp.on((method, params, sessionId) => {
    const session = sessionId === undefined ? undefined : sessions.get(sessionId);
    if (method === "Target.targetCrashed") {
      crashes.set(params.targetId as string, `${params.status as string}, code ${params.errorCode as number}`);
    } else if (method === "Inspector.targetCrashed") {
      if (session !== undefined) session.gone = true;
    } else if (method === "Target.targetCreated" || method === "Target.targetInfoChanged") {
      // Browser-level auto-attach skips action popups, which start as type
      // "other" without an address and turn into pages, and skips offscreen
      // documents and the frames they embed, so those attach here.
      const target = params.targetInfo as { targetId: string; type: string; url: string };
      addresses.set(target.targetId, target.url);
      if (ATTACHED_TYPES.has(target.type) && !attaching.has(target.targetId)) {
        attaching.add(target.targetId);
        void cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: true }).catch(() => {});
      }
    } else if (method === "Target.attachedToTarget") {
      const target = params.targetInfo as { targetId: string; type: string; url: string };
      addresses.set(target.targetId, target.url);
      attaching.add(target.targetId);
      const id = params.sessionId as string;
      const enabled = Promise.all([cdp.send("Runtime.enable", {}, id), cdp.send("Log.enable", {}, id)]);
      // A target that attaches as the browser closes never answers; `collect` waits on the rest.
      enabled.catch(() => {});
      sessions.set(id, { type: target.type, targetId: target.targetId, enabled, attached: true, gone: false });
    } else if (method === "Target.detachedFromTarget") {
      const detached = sessions.get(params.sessionId as string);
      if (detached !== undefined) detached.attached = false;
    } else if (session === undefined || !addresses.get(session.targetId)?.startsWith(origin)) {
      return;
    } else if (method === "Runtime.exceptionThrown") {
      const details = params.exceptionDetails as ExceptionDetails;
      const description = details.exception?.description ?? "";
      exceptions.set(`${sessionId}:${details.exceptionId}`, `${session.type}: ${details.text} ${description} (${details.url})`);
    } else if (method === "Runtime.consoleAPICalled") {
      if (params.type !== "error") return;
      const args = (params.args as { value?: unknown; description?: string }[]).map((arg) => arg.description ?? String(arg.value));
      logged.push(`${session.type} console: ${args.join(" ")}`);
    } else if (method === "Log.entryAdded") {
      const entry = params.entry as { level: string; text: string };
      if (entry.level === "error") logged.push(`${session.type}: ${entry.text}`);
    } else if (method === "Runtime.exceptionRevoked") {
      exceptions.delete(`${sessionId}:${params.exceptionId as number}`);
    }
  });

  await cdp.send("Target.setDiscoverTargets", { discover: true });
  await cdp.send("Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
    filter: [{ type: "service_worker", exclude: false }, { exclude: true }],
  });

  return {
    workersAttached: () =>
      [...sessions.values()].filter((session) => session.type === "service_worker" && session.attached && addresses.get(session.targetId)?.startsWith(origin)).length,
    async collect(): Promise<string[]> {
      const silent = new Set<string>();
      // A round trip on each session delivers the events queued ahead of it.
      await Promise.all(
        [...sessions]
          .filter(([, { attached, gone, targetId }]) => attached && !gone && !crashes.has(targetId))
          .map(([id, session]) => {
            const answered = session.enabled.then(() => cdp.send("Runtime.evaluate", { expression: "0" }, id)).then(
              () => true,
              () => true,
            );
            let timer: ReturnType<typeof setTimeout> | undefined;
            const late = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), ANSWER_MS)));
            return Promise.race([answered, late]).then((inTime) => {
              clearTimeout(timer);
              if (!inTime && !session.gone && !crashes.has(session.targetId)) silent.add(`${session.type} at ${addresses.get(session.targetId)}`);
            });
          }),
      );
      if (silent.size > 0) throw new Error(`the error watcher got no answer in ${ANSWER_MS / 1000} s from: ${[...silent].join(", ")}`);
      const crashed = [...sessions.values()]
        .filter(({ targetId }) => crashes.has(targetId) && addresses.get(targetId)?.startsWith(origin))
        .map(({ type, targetId }) => `${type} crashed (${crashes.get(targetId)}): ${addresses.get(targetId)}`);
      return [...exceptions.values(), ...logged, ...crashed];
    },
    close: () => cdp.close(),
  };
}

let storeScript: Promise<string> | undefined;

function bundleStore(): Promise<string> {
  storeScript ??= (async () => {
    const build = await rolldown({ input: path.resolve(import.meta.dirname, "store-bundle.ts"), platform: "browser", logLevel: "warn" });
    const { output } = await build.generate({ format: "iife", name: "bkmrkStore" });
    await build.close();
    return output[0].code;
  })();
  return storeScript;
}

export function storeOn(page: Page): Fixtures["withStore"] {
  return async (body, arg) => {
    const script = await bundleStore();
    // The page's content security policy forbids eval, so the bundle and the body arrive as the evaluated script.
    return page.evaluate(`(async () => {
      ${script}
      const store = await bkmrkStore.openStore("bkmrk");
      try {
        return await (${body.toString()})(store, ${JSON.stringify(arg)}, bkmrkStore);
      } finally {
        store.close();
      }
    })()`);
  };
}

function readTable(page: Page, table: string): Promise<unknown[]> {
  return page.evaluate(
    (table) =>
      new Promise<unknown[]>((resolve, reject) => {
        const request = indexedDB.open("bkmrk");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const read = db.transaction(table).objectStore(table).getAll();
          read.onerror = () => reject(read.error);
          read.onsuccess = () => {
            db.close();
            resolve(read.result);
          };
        };
      }),
    table,
  );
}

export function databaseRows(page: Page): Promise<Record<string, unknown[]>> {
  return page.evaluate(
    () =>
      new Promise<Record<string, unknown[]>>((resolve, reject) => {
        const request = indexedDB.open("bkmrk");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const names = [...db.objectStoreNames];
          const transaction = db.transaction(names);
          const rows: Record<string, unknown[]> = {};
          for (const name of names) {
            const read = transaction.objectStore(name).getAll();
            read.onsuccess = () => {
              rows[name] = read.result;
            };
          }
          transaction.onerror = () => reject(transaction.error);
          transaction.oncomplete = () => {
            db.close();
            resolve(rows);
          };
        };
      }),
  );
}

/**
 * Holds a read-write transaction on `stores` open until `releaseWrites`.
 * Resolves once the transaction has started, so every later read and write of
 * those stores waits behind it.
 */
export function holdWrites(page: Page, stores: string[] = ["bookmarks"]): Promise<void> {
  return page.evaluate(
    (stores) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("bkmrk");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const store = db.transaction(stores, "readwrite").objectStore(stores[0] as string);
          const state = { holding: true };
          Object.assign(window, { writesHeld: state });
          // A transaction stays open while it has a request in flight.
          const spin = () => {
            if (state.holding) store.count().onsuccess = spin;
            else db.close();
          };
          store.count().onsuccess = () => {
            resolve();
            spin();
          };
        };
      }),
    stores,
  );
}

export function releaseWrites(page: Page): Promise<void> {
  return page.evaluate(() => {
    (window as unknown as { writesHeld: { holding: boolean } }).writesHeld.holding = false;
  });
}

async function storeTabSave(context: BrowserContext, extensionId: string, text: boolean): Promise<void> {
  await storeMeta(context, extensionId, "tabSave", { job: "fixture", replaced: [], state: "waiting", deadline: Date.now() + 3_600_000, options: { window: -1, popup: false, ...(text && { text }) } });
}

async function storeDownloadsGrant(context: BrowserContext, extensionId: string): Promise<void> {
  await storeMeta(context, extensionId, "downloadsGrant", { deadline: Date.now() + 3_600_000 });
}

async function storeMeta(context: BrowserContext, extensionId: string, key: string, value: unknown): Promise<void> {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/icon/16.png`);
  // A request makes the background open the database first.
  await page.evaluate(() => chrome.runtime.sendMessage({ type: "collections" }));
  await page.evaluate(
    (row) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("bkmrk");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const transaction = open.result.transaction("meta", "readwrite");
          transaction.objectStore("meta").put(row);
          transaction.oncomplete = () => {
            open.result.close();
            resolve();
          };
          transaction.onerror = () => reject(transaction.error);
        };
      }),
    { key, value },
  );
  await page.close();
}

async function storeNetworkRule(context: BrowserContext, extensionId: string, code: string): Promise<void> {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/icon/16.png`);
  await page.evaluate(async (code) => {
    const created = (await chrome.runtime.sendMessage({ type: "ruleCreate", name: "Network rule", code, permissions: ["network"] })) as { ok: boolean; error?: string };
    if (!created.ok) throw new Error(`ruleCreate failed: ${created.error}`);
  }, code);
  await page.close();
}

export async function waitForPage(context: BrowserContext, url: string): Promise<Page> {
  let found: Page | undefined;
  await expect.poll(() => (found = context.pages().find((page) => page.url() === url)) !== undefined, { message: `wait for a tab at ${url}`, timeout: 30_000 }).toBe(true);
  return found as Page;
}

/**
 * Launches Chromium with the built extension on `userDataDir`. Its home is a
 * folder in the profile, so a download that falls back to the home's Downloads
 * folder, as one after a second DevTools connection does, never reaches the real
 * one.
 */
export async function launchExtension(userDataDir: string, timezone?: string, extensionDir = STORE_BUILD): Promise<BrowserContext> {
  const portFile = path.join(userDataDir, "DevToolsActivePort");
  // A port file left by an earlier launch would name a closed port until this launch writes its own.
  await rm(portFile, { force: true });
  const home = path.join(userDataDir, "home");
  await mkdir(home, { recursive: true });
  // The "chromium" channel runs new headless mode, which loads extensions.
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium",
    ...(timezone !== undefined && { timezoneId: timezone }),
    // The real cache folder keeps fontconfig's cache; the empty config folder holds no `user-dirs.dirs` that names another downloads folder.
    env: { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), XDG_CACHE_HOME: process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache") },
    // The post server's certificate is made for the run; x.com and other post hosts preload HSTS, so they load over https only.
    ignoreHTTPSErrors: true,
    args: [
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`,
      // Opens the browser-level endpoint that watchExtensionTargets and openPopup use.
      "--remote-debugging-port=0",
      // Allows Extensions.triggerAction on Playwright's --remote-debugging-pipe connection.
      "--enable-unsafe-extension-debugging",
      // Rules may not fetch 127.0.0.1, so the tests' servers for rule requests answer at this name, and at the local names rules may not fetch.
      `--host-resolver-rules=${[RULE_HOST, ...LOCAL_HOSTS, ...POST_HOSTS, ...LINK_HOSTS, STORE_HOST].map((name) => `MAP ${name} 127.0.0.1`).join(", ")}`,
    ],
  });
  await expect.poll(() => access(portFile).then(() => true, () => false), { message: `wait for ${portFile}`, timeout: 30_000 }).toBe(true);
  return context;
}

async function makeTemplate(extensionDir: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bkmrk-e2e-template-"));
  const context = await launchExtension(dir, undefined, extensionDir);
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const id = new URL(worker.url()).host;
  if (OPEN_MANAGER_ON_INSTALL) {
    const manager = await waitForPage(context, `chrome-extension://${id}/manager.html`);
    await expect(manager.locator("#manager .status")).toHaveText("0 bookmarks", { timeout: 30_000 });
    await manager.close();
  }
  await worker.evaluate(() => chrome.offscreen.closeDocument().catch(() => {}));
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/icon/16.png`);
  // The closed document's worker releases the index's files shortly after.
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const root = await navigator.storage.getDirectory();
          try {
            await root.removeEntry("search", { recursive: true });
            return true;
          } catch (error) {
            return error instanceof DOMException && error.name === "NotFoundError";
          }
        }),
      { message: "remove the search index's files", timeout: 30_000 },
    )
    .toBe(true);
  await context.close();
  return dir;
}

export const test = base.extend<Fixtures, WorkerFixtures>({
  extensionDir: [STORE_BUILD, { option: true, scope: "worker" }],

  profileTemplate: [
    async ({ extensionDir }, use) => {
      const dir = await makeTemplate(extensionDir);
      await use(dir);
      await rm(dir, { recursive: true, force: true });
    },
    { scope: "worker", timeout: 120_000 },
  ],

  freshProfile: [false, { option: true }],

  withStore: async ({ extensionPage }, use) => {
    await use(storeOn(extensionPage));
  },

  pageServer: [
    // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring form.
    async ({}, use) => {
      const requests = new Map<string, number>();
      const server = createServer(async (req, res) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        const key = url.pathname.slice(1) + url.search;
        requests.set(key, (requests.get(key) ?? 0) + 1);
        const pathname = url.pathname;
        const stall = pathname.startsWith("/stall/");
        const file = path.join(pagesDir, path.normalize(stall ? pathname.slice("/stall".length) : pathname));
        if (!file.startsWith(pagesDir + path.sep)) {
          res.writeHead(403).end();
          return;
        }
        let body: Buffer;
        try {
          body = await readFile(file);
        } catch {
          // Every request reaches the server, so `requests` counts each load.
          res.writeHead(404, { "cache-control": "no-store" }).end();
          return;
        }
        res.writeHead(200, { "content-type": file.endsWith(".pdf") ? "application/pdf" : "text/html; charset=utf-8", "cache-control": "no-store" });
        if (stall) res.write(body);
        else res.end(body);
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address() as AddressInfo;
      await use({ url: (file) => `http://127.0.0.1:${port}/${file}`, requests: (file) => requests.get(file) ?? 0 });
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
    { scope: "worker" },
  ],

  postServer: [
    // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring form.
    async ({}, use) => {
      const routes = new Map<string, string>();
      const dir = await mkdtemp(path.join(os.tmpdir(), "bkmrk-e2e-posts-"));
      const key = path.join(dir, "key.pem");
      const cert = path.join(dir, "cert.pem");
      const names = POST_HOSTS.map((name) => `DNS:${name}`).join(",");
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-subj", "/CN=bkmrk e2e", "-addext", `subjectAltName=${names}`], { stdio: "ignore" });
      const server = createHttpsServer({ key: await readFile(key), cert: await readFile(cert) }, async (req, res) => {
        const host = (req.headers.host ?? "").replace(/:\d+$/, "");
        const url = new URL(req.url ?? "/", "https://localhost");
        const file = routes.get(`${host}${url.pathname}${url.search}`);
        if (file === undefined) {
          res.writeHead(404, { "cache-control": "no-store" }).end();
          return;
        }
        // The fixtures keep the sites' own script and image addresses; the policy keeps the page from loading anything from another server.
        res
          .writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'self' 'unsafe-inline' data:" })
          .end(await readFile(path.join(pagesDir, file)));
      });
      await rm(dir, { recursive: true, force: true });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address() as AddressInfo;
      await use({
        serve(address, file) {
          const url = new URL(address);
          if (!POST_HOSTS.includes(url.hostname)) throw new Error(`${url.hostname} isn't one of POST_HOSTS`);
          routes.set(`${url.hostname}${url.pathname}${url.search}`, file);
          url.protocol = "https:";
          url.port = String(port);
          return url.href;
        },
      });
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
    { scope: "worker" },
  ],

  // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring form.
  userDataDir: async ({}, use) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "bkmrk-e2e-"));
    await use(dir);
    await rm(dir, { recursive: true, force: true });
  },

  timezone: [undefined, { option: true }],

  bookmarksGranted: [false, { option: true }],

  siteAccess: [false, { option: true }],

  tabsGranted: [false, { option: true }],

  downloadsGranted: [false, { option: true }],

  downloadDir: async ({ userDataDir }, use) => {
    await use(path.join(userDataDir, "Downloads"));
  },

  context: async ({ userDataDir, freshProfile, profileTemplate, extensionDir, timezone, bookmarksGranted, siteAccess, tabsGranted, downloadsGranted, downloadDir }, use) => {
    if (!freshProfile) await cp(profileTemplate, userDataDir, { recursive: true });
    const launch = () => launchExtension(userDataDir, timezone, extensionDir);
    let context = await launch();
    if (bookmarksGranted || siteAccess !== false || tabsGranted !== false || downloadsGranted) {
      const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
      const id = new URL(worker.url()).host;
      if (siteAccess !== false && siteAccess.rule !== undefined) await storeNetworkRule(context, id, siteAccess.rule);
      if (tabsGranted === "held") await storeTabSave(context, id, siteAccess !== false && siteAccess.rule === undefined);
      const stored = { ...(tabsGranted === "mark" && { savedMark: "on" }), ...(siteAccess !== false && siteAccess.links === true && { linkCheck: "on" }) };
      if (Object.keys(stored).length > 0) await storeMeta(context, id, "settings", stored);
      if (downloadsGranted === true) await storeDownloadsGrant(context, id);
      await context.close();
      // Chrome keeps an extension's granted permissions in the profile's preferences and reads them at launch.
      const file = path.join(userDataDir, "Default", "Preferences");
      const preferences = JSON.parse(await readFile(file, "utf8")) as { extensions: { settings: Record<string, Record<string, { api?: string[]; explicit_host?: string[] }>> }; download?: Record<string, unknown> };
      const settings = preferences.extensions.settings[id];
      if (settings === undefined) throw new Error(`the profile's preferences hold no settings for ${id}`);
      for (const key of ["active_permissions", "granted_permissions"]) {
        const permissions = (settings[key] ??= {});
        const api = [...(bookmarksGranted ? ["bookmarks"] : []), ...(tabsGranted !== false ? ["tabs"] : []), ...(downloadsGranted ? ["downloads"] : [])];
        if (api.length > 0) permissions.api = [...new Set([...(permissions.api ?? []), ...api])];
        if (siteAccess !== false) permissions.explicit_host = [...new Set([...(permissions.explicit_host ?? []), "http://*/*", "https://*/*"])];
      }
      if (downloadsGranted) {
        await mkdir(downloadDir, { recursive: true });
        preferences.download = { ...preferences.download, default_directory: downloadDir, prompt_for_download: false, directory_upgrade: true };
      }
      await writeFile(file, JSON.stringify(preferences));
      context = await launch();
      if (downloadsGranted) {
        // Playwright names every download by a random id in a folder of its own; Chrome's own handling reads the preferences above.
        const cdp = await Cdp.connect(userDataDir);
        try {
          await cdp.send("Browser.setDownloadBehavior", { behavior: "default" });
        } finally {
          cdp.close();
        }
      }
    }
    await use(context);
    await context.close();
  },

  // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring form.
  expectedErrors: async ({}, use) => {
    await use([]);
  },

  expectError: async ({ expectedErrors }, use) => {
    await use((pattern, count = 1) => {
      expectedErrors.push({ pattern, count });
    });
  },

  extensionErrors: async ({ userDataDir, serviceWorker, extensionId }, use) => {
    const targets = await watchExtensionTargets(userDataDir, `chrome-extension://${extensionId}/`);
    await expect.poll(targets.workersAttached, { message: `attach to ${serviceWorker.url()}` }).toBeGreaterThan(0);
    await use(targets);
    targets.close();
  },

  countErrors: async ({ extensionErrors }, use) => {
    await use(async (pattern) => (await extensionErrors.collect()).filter((error) => pattern.test(error)).length);
  },

  errors: [
    async ({ extensionErrors, expectedErrors }, use) => {
      await use(undefined);
      const errors = await extensionErrors.collect();
      const unexpected = errors.filter((error) => !expectedErrors.some(({ pattern }) => pattern.test(error)));
      const miscounted = expectedErrors
        .map(({ pattern, count }) => ({ pattern: String(pattern), expected: count, found: errors.filter((error) => pattern.test(error)).length }))
        .filter(({ expected, found }) => (typeof expected === "number" ? expected !== found : found < expected[0] || found > expected[1]));
      expect({ unexpected, miscounted }).toEqual({ unexpected: [], miscounted: [] });
    },
    { auto: true },
  ],

  serviceWorker: async ({ context }, use) => {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    await use(worker);
  },

  extensionId: async ({ serviceWorker }, use) => {
    await use(new URL(serviceWorker.url()).host);
  },

  runAction: async ({ context, extensionId }, use) => {
    const cdp = await context.browser()?.newBrowserCDPSession();
    if (cdp === undefined) throw new Error("the persistent context has no browser to open a CDP session on");
    const popupUrl = `chrome-extension://${extensionId}/popup.html`;
    const targets = async (type: string) =>
      ((await cdp.send("Target.getTargets", { filter: [{ type }] })) as { targetInfos: { targetId: string; url: string }[] }).targetInfos;
    await use(async (page) => {
      const tabs = (await targets("tab")).filter((target) => target.url === page.url());
      const [tab] = tabs;
      if (tab === undefined || tabs.length > 1) throw new Error(`expected one tab at ${page.url()}, found ${tabs.length}`);
      await cdp.send("Extensions.triggerAction", { id: extensionId, targetId: tab.targetId });
      await expect.poll(async () => (await targets("page")).some((target) => target.url === popupUrl), { message: `open ${popupUrl}` }).toBe(true);
    });
    await cdp.detach();
  },

  openPopup: async ({ runAction, userDataDir, extensionId }, use) => {
    const [port] = (await readFile(path.join(userDataDir, "DevToolsActivePort"), "utf8")).split("\n");
    const popupUrl = `chrome-extension://${extensionId}/popup.html`;
    const connections: Browser[] = [];
    await use(async (page) => {
      await page.bringToFront();
      await runAction(page);
      // Playwright's own connection doesn't report action popups as pages, and
      // a connection made earlier doesn't pick up a popup opened later.
      const connection = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      connections.push(connection);
      const popup = connection.contexts().flatMap((shared) => shared.pages()).find((candidate) => candidate.url() === popupUrl);
      if (popup === undefined) throw new Error(`the DevTools connection doesn't show ${popupUrl}`);
      await popup.waitForLoadState();
      return popup;
    });
    for (const connection of connections) await connection.close();
  },

  openManager: async ({ context, extensionId }, use) => {
    await use(async () => {
      const page = await context.newPage();
      await page.goto(`chrome-extension://${extensionId}/manager.html`);
      return page;
    });
  },

  extensionPage: async ({ context, extensionId }, use) => {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/icon/16.png`);
    expect(await page.evaluate(() => chrome.runtime.sendMessage({ type: "bookmarks", ids: [] }))).toEqual({ ok: true, result: { bookmarks: [] } });
    await use(page);
  },

  storedBookmarks: async ({ extensionPage }, use) => {
    await use(async () => (await readTable(extensionPage, "bookmarks")) as StoredBookmark[]);
  },

  storedLog: async ({ extensionPage }, use) => {
    await use(() => readTable(extensionPage, "log"));
  },

  stopServiceWorker: async ({ extensionPage, extensionId }, use) => {
    await use(async () => {
      const cdp = await extensionPage.context().newCDPSession(extensionPage);
      const background = `chrome-extension://${extensionId}/background.js`;
      const stopped = new Promise<void>((resolve) => {
        cdp.on("ServiceWorker.workerVersionUpdated", ({ versions }) => {
          if (versions.some((version) => version.scriptURL === background && version.runningStatus === "stopped")) resolve();
        });
      });
      await cdp.send("ServiceWorker.enable");
      await cdp.send("ServiceWorker.stopAllWorkers");
      await stopped;
      await cdp.detach();
    });
  },
});

export function listMore(manager: Page): Locator {
  return manager.locator(".view-heading").getByRole("button", { name: "More" });
}

/**
 * Clicks twice, `gap` milliseconds apart, as a person's double click does.
 * Playwright's own `dblclick` sends both clicks at once, before the page acts on
 * the first.
 */
export async function doubleClick(page: Page, target: Locator | { x: number; y: number }, gap = 200): Promise<void> {
  let point = target;
  if (!("x" in point)) {
    const box = await point.boundingBox();
    if (box === null) throw new Error("the target isn't shown");
    point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }
  await page.mouse.move(point.x, point.y);
  await page.mouse.down({ clickCount: 1 });
  await page.mouse.up({ clickCount: 1 });
  await page.waitForTimeout(gap);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
}

export async function listMenu(manager: Page, item: string): Promise<void> {
  await listMore(manager).click();
  await manager.getByRole("menu", { name: / · / }).getByRole("menuitem", { name: item, exact: true }).click();
}

export function selectionBar(manager: Page): Locator {
  return manager.getByRole("toolbar", { name: "Selection" });
}

export function selectedCount(manager: Page): Locator {
  return selectionBar(manager).locator(".count");
}

export async function selectionMenu(manager: Page, item: string): Promise<void> {
  await selectionBar(manager).getByRole("button", { name: "More" }).click();
  await manager.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: item, exact: true }).click();
}

export async function fileTicks(manager: Page, text: string): Promise<Locator> {
  const picker = manager.getByRole("combobox", { name: "Tag or collection" });
  if (!(await picker.isVisible())) await selectionBar(manager).getByRole("button", { name: "Add to" }).click();
  await picker.fill(text);
  await picker.press("Enter");
  return picker;
}

/**
 * Waits for "Saved" and then for the page text's word count. The background
 * stores the text in a write of its own after the save, so a test that counts
 * writes or makes them fail waits for both.
 */
export async function expectSaved(popup: Page): Promise<void> {
  await expect(popup.getByRole("status")).toHaveText("Saved");
  await expect(textSaved(popup)).toBeVisible();
}

export const SAVED_BEFORE = /^Saved [A-Z][a-z]{2} \d{1,2}(, \d{4})?$/;

export function textSaved(popup: Page): Locator {
  return popup.getByTitle(/(^| · )[\d,]+ words? of page text$/);
}

export { expect };
