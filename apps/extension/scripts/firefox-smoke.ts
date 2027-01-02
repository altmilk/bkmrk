// Checks the built Firefox extension in real, headless Firefox through
// `web-ext run` and WebDriver BiDi: each `check…` function drives one feature
// end to end. Exits 1 when a check fails, the manifest grants more than
// `e2e/manifest.ts` allows, or Firefox reports an uncaught exception or
// manifest warning from the extension that `EXPECTED_CONSOLE` and
// `ALLOWED_CONSOLE` don't list. FIREFOX overrides the Firefox binary.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer as createHttpServer, type RequestListener } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { LOCAL_HOSTS, POST_HOSTS, RULE_HOST } from "../e2e/hosts.ts";
import { manifestProblems } from "../e2e/manifest.ts";
import { ICON_SIZE, THUMBNAIL_BYTES, THUMBNAIL_WIDTH } from "../lib/images.ts";

const ADDON_ID = "extension@bkmrk.app";
const PAGES = [
  { file: "popup.html", root: "#popup" },
  { file: "manager.html", root: "#manager" },
];
const TIMEOUT_MS = process.env.CI ? 600_000 : 360_000;
const SAVED_PAGE = {
  title: "A page to save",
  body: '<!doctype html><title>A page to save</title><link rel="icon" href="/icon.png"><p>Saved from Firefox, with quixotically in its text.',
  text: "Saved from Firefox, with quixotically in its text.",
};
const SAVE_WAIT_MS = process.env.CI ? 30_000 : 10_000;
const MENU_PAGE = {
  title: "A page with a link",
  body: '<!doctype html><title>A page with a link</title><p id="text">A page to save from its menu, with a <a id="link" href="/linked">linked page</a> in it.',
};
const FRAMED_PAGE = {
  title: "A framed page",
  body: '<!doctype html><title>A framed page</title><p>A page with a frame.</p><iframe id="frame" src="/frame" width="400" height="200"></iframe>',
};
const RECIPE_PAGE = {
  title: "Firefox dal",
  body: '<!doctype html><title>Firefox dal</title><script type="application/ld+json">{"@context":"https://schema.org","@type":"Recipe","name":"Firefox dal","totalTime":"PT45M","recipeIngredient":["1 cup red lentils","3 cups water"],"recipeInstructions":[{"@type":"HowToStep","text":"Simmer the lentils."}]}</script><p>A recipe saved from Firefox.',
};
const VIDEO_PAGE = {
  title: "Firefox session",
  body: '<!doctype html><title>Firefox session</title><script type="application/ld+json">{"@context":"https://schema.org","@type":"VideoObject","url":"/video","name":"Firefox session","duration":"PT3M57S","uploadDate":"2026-11-04","author":{"@type":"Person","name":"Envenom"},"description":"Recorded live in Firefox."}</script><nav><a href="/">Home</a> <a href="/more">More videos</a></nav>',
};
const REPOSITORY_FILE = path.resolve(import.meta.dirname, "../e2e/pages/details/forgejo-repo.html");
const REPOSITORY_PATH = "/ana-ferro/kiln";
const REPOSITORY_TITLE = "ana-ferro/kiln: A pottery firing log for small studios - Codeberg.org";
const SNIPPET_FILE = path.resolve(import.meta.dirname, "../e2e/pages/details/snippet-gitlab-project.html");
const SNIPPET_PATH = "/tundra-works/tools/-/snippets/4410022";
const SNIPPET_TITLE = "Build every sled deck ($4410022) · Snippets · tundra-works/tools · GitLab";
const SNIPPET_TEXT = 'build-decks.sh\n\n#!/bin/sh\n# Build every deck in the folder.\nfor deck in decks/*.md; do\n\tsled build "$deck" \\\n\t\t--theme harbor \\\n\t\t--out "dist/$(basename "$deck" .md).html"\ndone\n\ntodo.txt\n\nDecks to rebuild:\n\n- harbor-lights\n- winter-schedule';
const PAPER_FILE = path.resolve(import.meta.dirname, "../e2e/pages/details/paper-arxiv.html");
const PAPER_PATH = "/abs/4912.01234";
const PAPER_TITLE = "[4912.01234] Lantern Networks: Sparse Attention for Low-Light Video";
const PAPER_ABSTRACT =
  "Video taken in low light is noisy, and attention over every pair of frames costs time that grows with the square of the clip's length. We present Lantern Networks, which attend only between frames whose brightness histograms agree, so the cost grows as $O(n \\log n)$ in the number of frames. On three low-light benchmarks Lantern Networks match dense attention within 0.2 dB while running four times faster on clips of 512 frames. We also show that the sparse pattern transfers to infrared footage without retraining. Code and weights are available.";
const QUESTION_FILE = path.resolve(import.meta.dirname, "../e2e/pages/details/question-stackoverflow.html");
const QUESTION_PATH = "/questions/79123456/why-does-my-kettle-timer-ring-twice";
const QUESTION_TITLE = "python - Why does my kettle timer ring twice? - Stack Overflow";
const THREAD_FILE = path.resolve(import.meta.dirname, "../e2e/pages/details/discussion-lobsters-story.html");
const THREAD_PATH = "/s/k3vq9z/where_glass_floats_drift_after_storm";
const THREAD_TITLE = "Where glass floats drift after a storm | Lobsters";
const WORKS = [
  {
    address: "https://www.goodreads.com/book/show/91234567-the-salt-lantern",
    file: "book-goodreads.html",
    line: "Book · Mara Quillon",
    details: { type: "book", authors: ["Mara Quillon"], isbn: "9781555550127" },
    text: /keeps asking for more salt\./,
    query: "type:book",
    title: "The Salt Lantern (Tidewater, #1) by Mara Quillon | Goodreads",
  },
  {
    address: "https://www.themoviedb.org/tv/240117-harbor-watch/season/2/episode/5",
    file: "movie-tmdb-episode.html",
    line: "Episode · Harbor Watch · S2 E5",
    details: { type: "movie", kind: "episode", series: "Harbor Watch" },
    text: /Nell has to choose who stays behind\./,
    query: "type:tv",
    title: "Harbor Watch: S2E5 - The Long Crossing (2025) \u2014 The Movie Database (TMDB)",
  },
  {
    address: "https://nightshift.example/podcast/the-lighthouse-keepers-two-nights-on-the-last-manned-light/",
    file: "podcast-wordpress.html",
    line: "Podcast · Night Shift",
    details: { type: "podcast", kind: "episode", show: "Night Shift" },
    text: /^(?![\s\S]*We spend two nights)[\s\S]*Osric Tamm/,
    query: "type:podcast",
    title: "The Lighthouse Keepers: Two Nights on the Last Manned Light - Night Shift",
  },
  {
    address: "https://lanternmoth.bandcamp.com/album/harbor-lights",
    file: "music-bandcamp-album.html",
    line: "Album · Lantern Moth · 2025",
    details: { type: "music", kind: "album", artists: ["Lantern Moth"] },
    text: /Twelve pieces built from a winter of recordings/,
    query: "type:music",
    title: "Harbor Lights | Lantern Moth",
  },
  {
    address: "https://luma.com/k3x9q2wd",
    file: "event-luma.html",
    line: "Event · Sat, Dec 12, 2026, 8:00 PM UTC−6 · Austin",
    details: { type: "event", start: "2026-12-12T20:00-06:00", locality: "Austin", organizer: "Tide Pool Press" },
    text: /Five writers, one microphone/,
    query: "type:event",
    title: "Tide Pool Reading Series, Vol. 4 · Luma",
  },
] as const;
const REPOSITORY_README =
  "kiln\nkiln keeps a log of every firing in a small pottery studio: the kiln, the schedule, the cone, the temperature at each check, and what came out. It runs on a single computer in the studio and stores everything in one SQLite file.\nRunning it\nInstall it with pip and start the server in the folder where you want the log to live. Open the address it prints on any device in the studio to add a firing or look back at old ones.\nCharts\nEach firing shows a chart of its temperatures against the schedule, so a slow climb or a stall stands out at a glance.";
/** The X fixtures the post check serves at x.com, which preloads HSTS, so they load over https only. */
const POSTS_DIR = path.resolve(import.meta.dirname, "../e2e/pages/posts/x");
const POST_PATH = "/wren/status/1985369123189686272";
const TYPED_TITLE = "Typed in Firefox";
const OPENED_TITLE = "Typed before Open bkmrk";
const MANAGER_TITLE = "Edited in the Firefox manager";
const RULE_EDITOR_NAME = "Firefox rule";
const RULE_EDITOR_TAG = "typed-in-firefox";
const RULE_EDITOR_CODE = `export default () => ({ addTags: ["${RULE_EDITOR_TAG}"] });`;
const UNDONE_TITLE = "Edited, then undone";
const POPUP_TAG = "from firefox";
const COLLECTION = "Firefox finds";
// Background errors can arrive after the pages render.
const SETTLE_MS = 2_000;
/** The host ends a run at its CPU limit plus a 1,000 ms margin; a loaded machine gets this many times that, and a worker's start. */
const HARD_LIMIT_BOUND_MS = (200 + 1000) * 4 + 5000;

const sourceDir = path.resolve(import.meta.dirname, "../.output/firefox-mv3");
const firefox = process.env.FIREFOX ?? "/usr/bin/firefox";
const output: string[] = [];
const problems: string[] = [];

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

const IMPORT_FILE = {
  name: "smoke-bookmarks.html",
  html: `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
    <DT><H3>Smoke folder</H3>
    <DL><p>
        <DT><A HREF="https://smoke-one.example.com/" ADD_DATE="1700000000" TAGS="smoke,firefox">Smoke one</A>
        <DT><A HREF="https://smoke-two.example.com/" ADD_DATE="1700000100">Smoke two</A>
        <DD>Imported in Firefox
    </DL><p>
    <DT><A HREF="javascript:void(0)">Bookmarklet</A>
</DL><p>
`,
};
const BROWSER_BOOKMARK = { url: "https://firefox-toolbar.example.com/", title: "On the Firefox toolbar" };

function startWebExt(bidiPort: number, downloads: string): { child: ChildProcess; installed: Promise<void> } {
  const child = spawn(
    "web-ext",
    [
      "run",
      "--source-dir",
      sourceDir,
      "--firefox",
      firefox,
      "--no-reload",
      "--no-input",
      "--verbose",
      `--arg=--remote-debugging-port=${bidiPort}`,
      // Lets BiDi evaluate in the browser window, which can look up the add-on's moz-extension:// host.
      "--arg=--remote-allow-system-access",
      `--pref=network.dns.localDomains=${[RULE_HOST, `www.${RULE_HOST}`, ...LOCAL_HOSTS, ...POST_HOSTS].join(",")}`,
      // Grants optional permissions that `permissions.request` asks for during a click, as a person's yes to the prompt does; BiDi can't answer the prompt.
      "--pref=extensions.webextOptionalPermissionPrompts=false",
      "--pref=browser.download.folderList=2",
      `--pref=browser.download.dir=${downloads}`,
      "--pref=browser.download.useDownloadDir=true",
      "--pref=browser.download.always_ask_before_handling_new_types=false",
    ],
    { stdio: ["ignore", "pipe", "pipe"], detached: true, env: { ...process.env, MOZ_HEADLESS: "1" } },
  );

  const installed = new Promise<void>((resolve, reject) => {
    let buffered = "";
    const onData = (chunk: Buffer) => {
      buffered += chunk.toString("utf8");
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      for (const line of lines) {
        output.push(line.replace(/^\[[^\]]*\]\[\w+\] /, ""));
        if (line.includes("as a temporary add-on")) resolve();
      }
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.once("exit", (code) =>
      reject(new Error(`web-ext exited with code ${code} before installing the add-on:\n${output.slice(-20).join("\n")}`)),
    );
  });

  return { child, installed };
}

type Params = Record<string, unknown>;

class Bidi {
  #socket: WebSocket;
  #nextId = 1;
  #pending = new Map<number, { method: string; resolve: (value: unknown) => void; reject: (error: Error) => void }>();

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (typeof message.id === "number") {
        const pending = this.#pending.get(message.id);
        this.#pending.delete(message.id);
        if (message.type === "error") pending?.reject(new Error(`${pending.method}: ${message.error}: ${message.message}`));
        else pending?.resolve(message.result);
      }
    });
  }

  static async connect(port: number): Promise<Bidi> {
    const deadline = Date.now() + 10_000;
    for (;;) {
      try {
        const socket = new WebSocket(`ws://127.0.0.1:${port}/session`);
        await new Promise((resolve, reject) => {
          socket.addEventListener("open", resolve, { once: true });
          socket.addEventListener("error", reject, { once: true });
        });
        return new Bidi(socket);
      } catch (error) {
        if (Date.now() > deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  }

  send<T = Params>(method: string, params: Params = {}): Promise<T> {
    const id = this.#nextId++;
    this.#socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { method, resolve: resolve as (value: unknown) => void, reject });
    });
  }

  async evaluate(context: string, expression: string, awaitPromise = false): Promise<unknown> {
    const response = await this.send<{ type: string; result?: { value?: unknown }; exceptionDetails?: { text: string } }>(
      "script.evaluate",
      { expression, target: { context }, awaitPromise },
    );
    if (response.type === "exception") throw new Error(`evaluating ${expression}: ${response.exceptionDetails?.text}`);
    return response.result?.value;
  }

  close(): void {
    this.#socket.close();
  }
}

async function extensionHost(bidi: Bidi): Promise<{ window: string; host: string }> {
  const { contexts } = await bidi.send<{ contexts: { context: string }[] }>("browsingContext.getTree", {
    "moz:scope": "chrome",
  });
  const window = contexts[0]?.context;
  if (!window) throw new Error("Firefox has no browser window");
  const host = await bidi.evaluate(window, `WebExtensionPolicy.getByID(${JSON.stringify(ADDON_ID)})?.mozExtensionHostname`);
  if (typeof host !== "string") throw new Error(`${ADDON_ID} is not running`);
  return { window, host };
}

/** Stops the background. Firefox leaves it running while a listener's promise is pending, unless `disableResetIdleForTest` is set. */
async function stopBackground(bidi: Bidi, window: string): Promise<void> {
  const stopped = await bidi.evaluate(
    window,
    `(async () => {
      const { extension } = WebExtensionPolicy.getByID(${JSON.stringify(ADDON_ID)});
      const running = extension.backgroundContext;
      await extension.terminateBackground({ disableResetIdleForTest: true });
      return !running || extension.backgroundContext !== running;
    })()`,
    true,
  );
  if (stopped !== true) problems.push("Firefox didn't stop the background");
}

async function checkFirstRun(bidi: Bidi, host: string): Promise<void> {
  const url = `moz-extension://${host}/manager.html`;
  const tab = async () => (await bidi.send<{ contexts: { context: string; url: string }[] }>("browsingContext.getTree", {})).contexts.find((context) => context.url === url)?.context;
  const context = (await poll(tab, (value) => typeof value === "string")) as string | undefined;
  if (context === undefined) {
    problems.push(`the install opened no tab at ${url}`);
    return;
  }
  const screen = () =>
    bidi.evaluate(
      context,
      `JSON.stringify({ focused: document.activeElement?.textContent?.trim() ?? null, pin: [...document.querySelectorAll(".first-run .pin-steps li")].map((step) => step.textContent.trim()).join(" › ") })`,
    );
  // The first list waits for the index, and Firefox flushes its files about 100 times, one after another, as the engine makes it.
  const shown = JSON.parse(String(await pollFor(60_000, screen, (value) => JSON.parse(String(value)).pin !== ""))) as { focused: string | null; pin: string | null };
  const expected = { focused: "Import from this browser", pin: "Extensions › bkmrk › Pin to Toolbar" };
  if (JSON.stringify(shown) === JSON.stringify(expected)) console.log("the install opened the manager at the first-run screen, with focus on Import from this browser");
  else problems.push(`expected the first-run screen ${JSON.stringify(expected)}, found ${JSON.stringify(shown)}`);

  await bidi.send("browsingContext.activate", { context });
  await pointerClick(bidi, context, ".first-run button.primary");
  const transfer = () => bidi.evaluate(context, `JSON.stringify([location.search, document.querySelector("[aria-labelledby=import-heading] .card .name")?.textContent ?? null])`);
  const landed = JSON.parse(String(await poll(transfer, (value) => JSON.parse(String(value))[1] !== null))) as [string, string | null];
  if (landed[0] === "?view=settings&section=import-export" && landed[1] === "This browser's bookmarks") console.log("Import from this browser on the first-run screen opened Import and export reading this browser's bookmarks");
  else problems.push(`expected Import and export reading this browser's bookmarks, found ${JSON.stringify(landed)}`);
  await bidi.evaluate(context, `[...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Cancel")?.click()`);
  await bidi.send("browsingContext.close", { context });
}

async function checkPages(bidi: Bidi, host: string): Promise<void> {
  for (const { file, root } of PAGES) {
    const url = `moz-extension://${host}/${file}`;
    const { context } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
    await bidi.send("browsingContext.navigate", { context, url, wait: "complete" });
    if ((await bidi.evaluate(context, `document.querySelector(${JSON.stringify(root)}) !== null`)) === true) {
      console.log(`rendered ${root} at ${url}`);
    } else {
      problems.push(`${url} did not render ${root}`);
    }
  }
}

// `startPageServer` serves rules over HTTPS too, because the extension's content security policy upgrades their http
// requests. The BiDi session accepts the certificate made for the run.
const PAGE_ICON = await readFile(path.resolve(import.meta.dirname, "../public/icon/96.png"));

async function startPageServer(): Promise<{ url: string; ruleUrl: string; httpsPort: number; hits: string[]; close(): Promise<void> }> {
  const hits: string[] = [];
  const serve: RequestListener = (request, response) => {
    hits.push(request.url ?? "");
    const asked = new URL(request.url ?? "/", "http://x");
    if (asked.pathname === "/never") return;
    if (asked.pathname === "/redirect") {
      response.writeHead(Number(asked.searchParams.get("status")), { location: asked.searchParams.get("to") ?? "/", "access-control-allow-origin": "*" }).end();
      return;
    }
    if (asked.pathname === "/menu" || asked.pathname === "/framed" || asked.pathname === "/frame" || asked.pathname === "/recipe" || asked.pathname === "/video") {
      const pages: Record<string, string> = { "/menu": MENU_PAGE.body, "/framed": FRAMED_PAGE.body, "/recipe": RECIPE_PAGE.body, "/video": VIDEO_PAGE.body };
      const body = pages[asked.pathname] ?? "<!doctype html><title>A frame</title><p>Inside a frame.";
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body);
      return;
    }
    if (asked.pathname === REPOSITORY_PATH) {
      const hostname = new URL(`http://${request.headers.host ?? "127.0.0.1"}`).hostname;
      void readFile(REPOSITORY_FILE, "utf8").then((body) => response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body.replaceAll("https://codeberg.org/ana-ferro/kiln", `http://${hostname}${REPOSITORY_PATH}`)));
      return;
    }
    if (asked.pathname === SNIPPET_PATH) {
      const hostname = new URL(`http://${request.headers.host ?? "127.0.0.1"}`).hostname;
      void readFile(SNIPPET_FILE, "utf8").then((body) => response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body.replaceAll(`https://gitlab.com${SNIPPET_PATH}`, `http://${hostname}${SNIPPET_PATH}`)));
      return;
    }
    if (asked.pathname === PAPER_PATH) {
      const hostname = new URL(`http://${request.headers.host ?? "127.0.0.1"}`).hostname;
      void readFile(PAPER_FILE, "utf8").then((body) => response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body.replace(/https:\/\/arxiv\.org\/abs\/4912\.01234(?:v\d)?/g, `http://${hostname}${PAPER_PATH}`)));
      return;
    }
    if (asked.pathname === QUESTION_PATH) {
      void readFile(QUESTION_FILE).then((body) => response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body));
      return;
    }
    if (request.headers.host?.startsWith("lobste.rs:") === true && asked.pathname === THREAD_PATH) {
      void readFile(THREAD_FILE).then((body) => response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body));
      return;
    }
    const work = WORKS.find((work) => {
      const address = new URL(work.address);
      return request.headers.host?.startsWith(`${address.hostname}:`) === true && asked.pathname === address.pathname;
    });
    if (work !== undefined) {
      void readFile(path.resolve(import.meta.dirname, "../e2e/pages/details", work.file)).then((body) => response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body));
      return;
    }
    if (request.headers.host?.startsWith("murmur.example:") === true && asked.pathname === "/kept") {
      void readFile(path.join(POSTS_DIR, "../teach/kept.html")).then((body) => response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body));
      return;
    }
    if (request.headers.host?.startsWith("x.com:") === true && (asked.pathname === POST_PATH || asked.pathname === "/i/bookmarks")) {
      void readFile(path.join(POSTS_DIR, asked.pathname === POST_PATH ? "status.html" : "bookmarks.html")).then((body) =>
        response.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'self' 'unsafe-inline' data:" }).end(body),
      );
      return;
    }
    if (asked.pathname === "/link-gone") {
      response.writeHead(404, { "content-type": "text/html; charset=utf-8" }).end("<!doctype html><title>Not Found</title>");
      return;
    }
    if (asked.pathname === "/link-redirect" || asked.pathname === "/link-redirect/") {
      response.writeHead(302, { location: `https://github.com:${request.socket.localPort}/link-target` }).end();
      return;
    }
    if (asked.pathname === "/private" || asked.pathname === "/private-gone") {
      response.writeHead(asked.pathname === "/private" ? 200 : 404, { "content-type": "text/plain" }).end("private");
      return;
    }
    if (asked.pathname === "/icon.png") {
      response.writeHead(200, { "content-type": "image/png" }).end(PAGE_ICON);
      return;
    }
    // Rules fetch the page too, and the extension has no host permissions.
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "access-control-allow-origin": "*" }).end(SAVED_PAGE.body);
  };
  const names = [RULE_HOST, `www.${RULE_HOST}`, ...LOCAL_HOSTS, ...POST_HOSTS].map((name) => `DNS:${name}`).join(",");
  const dir = await mkdtemp(path.join(os.tmpdir(), "bkmrk-smoke-"));
  const key = path.join(dir, "key.pem");
  const cert = path.join(dir, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-subj", `/CN=${RULE_HOST}`, "-addext", `subjectAltName=${names},IP:127.0.0.1`], { stdio: "ignore" });
  const servers = [createHttpServer(serve), createHttpsServer({ key: await readFile(key), cert: await readFile(cert) }, serve)];
  await rm(dir, { recursive: true, force: true });
  const ports = await Promise.all(
    servers.map(
      (server) =>
        new Promise<number>((resolve, reject) =>
          server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            if (typeof address === "object" && address !== null) resolve(address.port);
            else reject(new Error("the page server has no port"));
          }),
        ),
    ),
  );
  return {
    url: `http://127.0.0.1:${ports[0]}/`,
    ruleUrl: `https://${RULE_HOST}:${ports[1]}/`,
    httpsPort: ports[1] as number,
    hits,
    close: async () => {
      for (const server of servers) server.closeAllConnections();
      await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
    },
  };
}

/**
 * Opens `url` in a new active tab and runs the toolbar action as Firefox does
 * for the `_execute_action` shortcut, which opens the popup and grants
 * activeTab. No mouse event reaches the toolbar. Resolves with the tab.
 */
async function saveThroughAction(bidi: Bidi, window: string, url: string): Promise<string> {
  const { context } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  await bidi.send("browsingContext.navigate", { context, url, wait: "complete" });
  await bidi.send("browsingContext.activate", { context });
  const selected = await bidi.evaluate(
    window,
    `(() => {
      const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      const extension = WebExtensionPolicy.getByID(${JSON.stringify(ADDON_ID)}).extension;
      ExtensionParent.apiManager.global.browserActionFor(extension).triggerAction(window);
      return window.gBrowser.selectedBrowser.currentURI.spec;
    })()`,
  );
  if (selected !== url) throw new Error(`the action ran on ${String(selected)}, not ${url}`);
  return context;
}

interface StoredBookmark {
  id: string;
  address: string;
  title: string;
  deleted: boolean;
  archived: boolean;
  starred?: boolean;
  tags: string[];
  collections: string[];
}

async function storedBookmarks(bidi: Bidi, context: string): Promise<StoredBookmark[]> {
  const json = await bidi.evaluate(
    context,
    `new Promise((resolve, reject) => {
      const request = indexedDB.open("bkmrk");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const read = request.result.transaction("bookmarks").objectStore("bookmarks").getAll();
        read.onerror = () => reject(read.error);
        read.onsuccess = () => {
          request.result.close();
          resolve(JSON.stringify(read.result));
        };
      };
    })`,
    true,
  );
  return JSON.parse(String(json)) as StoredBookmark[];
}

async function waitForBookmarks(
  bidi: Bidi,
  context: string,
  done: (rows: StoredBookmark[]) => boolean,
): Promise<{ address: string; title: string; deleted: boolean }[]> {
  const deadline = Date.now() + SAVE_WAIT_MS;
  let rows = await storedBookmarks(bidi, context);
  while (!done(rows) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    rows = await storedBookmarks(bidi, context);
  }
  return rows.map(({ address, title, deleted }) => ({ address, title, deleted }));
}

async function checkPageText(bidi: Bidi, context: string, pageUrl: string, expected: string | RegExp = SAVED_PAGE.text): Promise<void> {
  const read = () =>
    bidi.evaluate(
      context,
      `new Promise((resolve, reject) => {
        const request = indexedDB.open("bkmrk");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const tx = request.result.transaction(["bookmarks", "log"]);
          const all = tx.objectStore("bookmarks").getAll();
          all.onerror = () => reject(all.error);
          all.onsuccess = () => {
            const stamp = all.result.find((row) => row.address === ${JSON.stringify(pageUrl)})?.stamps.text;
            if (stamp === undefined) {
              request.result.close();
              return resolve(null);
            }
            const entry = tx.objectStore("log").get(stamp);
            entry.onerror = () => reject(entry.error);
            entry.onsuccess = () => {
              request.result.close();
              resolve(entry.result.op.set.text);
            };
          };
        };
      })`,
      true,
    );
  // A save stores the bookmark with empty text, and the page's text follows.
  const matches = (text: unknown) => (typeof expected === "string" ? text === expected : typeof text === "string" && expected.test(text));
  const text = await poll(read, matches);
  if (matches(text)) console.log(`stored the page text of ${pageUrl} with its bookmark`);
  else problems.push(`expected the page text ${typeof expected === "string" ? JSON.stringify(expected) : String(expected)} at ${pageUrl}, found ${JSON.stringify(text)}`);
}

async function checkImages(bidi: Bidi, context: string, pageUrl: string): Promise<void> {
  const read = async () =>
    JSON.parse(
      String(
        await bidi.evaluate(
          context,
          `new Promise((resolve, reject) => {
            const request = indexedDB.open("bkmrk");
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
              const tx = request.result.transaction(["bookmarks", "images"]);
              const all = tx.objectStore("bookmarks").getAll();
              all.onerror = () => reject(all.error);
              all.onsuccess = () => {
                const bookmark = all.result.find((row) => row.address === ${JSON.stringify(pageUrl)} && !row.deleted);
                const row = tx.objectStore("images").get(bookmark?.id ?? "");
                row.onerror = () => reject(row.error);
                row.onsuccess = async () => {
                  request.result.close();
                  const describe = async (image) => {
                    if (image === undefined) return null;
                    const bitmap = await createImageBitmap(image.blob);
                    return { type: image.blob.type, bytes: image.blob.size, width: bitmap.width, height: bitmap.height };
                  };
                  resolve(JSON.stringify({ icon: await describe(row.result?.icon), thumbnail: await describe(row.result?.thumbnail) }));
                };
              };
            };
          })`,
          true,
        ),
      ),
    ) as { icon: { type: string; bytes: number; width: number } | null; thumbnail: { type: string; bytes: number; width: number; height: number } | null };
  const found = (await poll(read, (value) => (value as Awaited<ReturnType<typeof read>>).thumbnail !== null && (value as Awaited<ReturnType<typeof read>>).icon !== null)) as Awaited<ReturnType<typeof read>>;
  const { icon, thumbnail } = found;
  if (icon?.type === "image/png" && icon.width === ICON_SIZE && thumbnail !== null && /^image\/(webp|jpeg)$/.test(thumbnail.type) && thumbnail.width === THUMBNAIL_WIDTH && thumbnail.bytes <= THUMBNAIL_BYTES)
    console.log(`stored the page's icon (${icon.bytes} bytes) and a thumbnail (${thumbnail.type}, ${thumbnail.width}x${thumbnail.height}, ${thumbnail.bytes} bytes)`);
  else problems.push(`expected a ${ICON_SIZE}-pixel PNG icon and a ${THUMBNAIL_WIDTH}-pixel thumbnail of at most ${THUMBNAIL_BYTES} bytes, found ${JSON.stringify(found)}`);
}

async function checkCards(bidi: Bidi, context: string): Promise<void> {
  const choose = (label: string) =>
    bidi.evaluate(context, `[...document.querySelectorAll("[role=group][aria-label=Layout] button")].find((button) => button.getAttribute("aria-label") === ${JSON.stringify(label)})?.click()`);
  await choose("Cards");
  const shows = (selector: string) => `[...document.querySelectorAll(${JSON.stringify(selector)})].some((image) => image.src.startsWith("blob:") && image.complete && image.naturalWidth > 0)`;
  const shown = await poll(() => bidi.evaluate(context, `document.querySelector(".viewport.cards") !== null && ${shows("[role=row] .thumb img")} && ${shows("[role=row] img.icon")}`));
  if (shown === true) console.log("the manager's cards show the thumbnail and the icon");
  else problems.push("the manager's cards didn't show the saved bookmark's thumbnail and icon");
  await choose("List");
}

async function checkTabAccess(bidi: Bidi, context: string, pageUrl: string): Promise<void> {
  const other = `${pageUrl}not-saved`;
  const { context: tab } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab", background: true });
  await bidi.send("browsingContext.navigate", { context: tab, url: other, wait: "complete" });
  const json = await bidi.evaluate(
    context,
    `(async () => {
      const reached = [];
      // Firefox lets an add-on run scripts in its own pages and warns about it.
      for (const tab of await browser.tabs.query({})) {
        if (tab.url?.startsWith(browser.runtime.getURL(""))) continue;
        try {
          const [injection] = await browser.scripting.executeScript({ target: { tabId: tab.id }, func: () => location.href });
          reached.push(injection.result);
        } catch {}
      }
      return JSON.stringify({ reached: reached.filter((address) => /^https?:/.test(address)), origins: (await browser.permissions.getAll()).origins });
    })()`,
    true,
  );
  const found = JSON.parse(String(json)) as { reached: string[]; origins: string[] };
  const expected = { reached: [pageUrl], origins: [] };
  if (JSON.stringify(found) === JSON.stringify(expected)) console.log("ran a script only in the saved tab and holds no host permissions");
  else problems.push(`expected ${JSON.stringify(expected)}, found ${JSON.stringify(found)}`);
  await bidi.send("browsingContext.close", { context: tab });
}

async function checkManifest(bidi: Bidi, context: string): Promise<void> {
  const json = await bidi.evaluate(context, "JSON.stringify(browser.runtime.getManifest())");
  const found = manifestProblems(JSON.parse(String(json)) as Record<string, unknown>, "firefox");
  if (found.length === 0) console.log("the manifest grants only what e2e/manifest.ts allows");
  problems.push(...found);
}

/**
 * Saves the page at `pageUrl` and leaves the popup open. Returns the context of
 * a manager tab once its first search is answered: the background creates the
 * database on its first request, and a read that opens it earlier would create
 * it without object stores.
 */
async function checkSave(bidi: Bidi, window: string, host: string, pageUrl: string): Promise<string> {
  const { context } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  await bidi.send("browsingContext.navigate", { context, url: `moz-extension://${host}/manager.html`, wait: "complete" });
  const status = await poll(
    () => bidi.evaluate(context, `document.querySelector("[role=status]")?.textContent`),
    (value) => value === "0 bookmarks",
  );
  if (status !== "0 bookmarks") throw new Error(`expected the empty manager to show "0 bookmarks", found ${JSON.stringify(status)}`);
  await saveThroughAction(bidi, window, pageUrl);
  const found = await waitForBookmarks(bidi, context, (rows) => rows.length > 0);
  const expected = { address: pageUrl, title: SAVED_PAGE.title, deleted: false };
  if (JSON.stringify(found) === JSON.stringify([expected])) console.log(`saved ${pageUrl} through the toolbar action`);
  else problems.push(`expected the bookmark ${JSON.stringify(expected)}, found ${JSON.stringify(found)}`);
  return context;
}

/**
 * Closes the popup with an uncommitted title after the background stops: the
 * popup reconnects and resends the draft, and the background writes it when
 * the popup's port disconnects. WebDriver BiDi doesn't list action popups, so
 * the manager tab reaches the popup through `extension.getViews`.
 */
async function checkTypedTitle(bidi: Bidi, window: string, manager: string, pageUrl: string): Promise<void> {
  // The popup's title field takes typing once the save's reply arrives, which can be after the bookmark is in IndexedDB; until then it is read-only.
  const typed = await poll(() =>
    bidi.evaluate(
      manager,
      `(() => {
        const popup = browser.extension.getViews({ type: "popup" })[0];
        const input = popup?.document.querySelector("#title");
        if (!input || input.readOnly) return false;
        input.value = ${JSON.stringify(TYPED_TITLE)};
        input.dispatchEvent(new popup.Event("input", { bubbles: true }));
        return true;
      })()`,
    ),
  );
  if (typed !== true) {
    problems.push("the popup isn't open with a title field");
    return;
  }
  await settle(bidi, manager);
  const extension = `WebExtensionPolicy.getByID(${JSON.stringify(ADDON_ID)}).extension`;
  await stopBackground(bidi, window);
  const deadline = Date.now() + SAVE_WAIT_MS;
  while ((await bidi.evaluate(window, `${extension}.backgroundState`)) !== "running" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await bidi.evaluate(window, `document.getElementById("customizationui-widget-panel").hidePopup()`);
  const found = await waitForBookmarks(bidi, manager, (rows) => rows[0]?.title === TYPED_TITLE);
  const expected = { address: pageUrl, title: TYPED_TITLE, deleted: false };
  if (JSON.stringify(found) === JSON.stringify([expected])) console.log("wrote the title typed in the popup after the background stopped");
  else problems.push(`expected the bookmark ${JSON.stringify(expected)}, found ${JSON.stringify(found)}`);
}

/** Clicks Open bkmrk without moving focus, so the title field fires no `change` and the background writes the title only when the popup's port disconnects. */
async function checkOpenBookmarks(bidi: Bidi, window: string, host: string, manager: string, pageUrl: string): Promise<void> {
  const managerUrl = `moz-extension://${host}/manager.html`;
  const tabs = async () =>
    JSON.parse(
      String(
        await bidi.evaluate(
          window,
          `JSON.stringify({
            selected: gBrowser.selectedBrowser.currentURI.spec,
            managers: gBrowser.browsers.filter((browser) => browser.currentURI.spec === ${JSON.stringify(managerUrl)}).length,
          })`,
        ),
      ),
    ) as { selected: string; managers: number };
  await saveThroughAction(bidi, window, pageUrl);
  const before = (await tabs()).managers;
  const clicked = await poll(() =>
    bidi.evaluate(
      manager,
      `(() => {
        const popup = browser.extension.getViews({ type: "popup" })[0];
        const input = popup?.document.querySelector("#title");
        const button = [...(popup?.document.querySelectorAll("button") ?? [])].find((candidate) => candidate.textContent.startsWith("Open bkmrk"));
        if (!input || input.readOnly || !button) return false;
        input.value = ${JSON.stringify(OPENED_TITLE)};
        input.dispatchEvent(new popup.Event("input", { bubbles: true }));
        button.click();
        return true;
      })()`,
    ),
  );
  if (clicked !== true) {
    problems.push("the reopened popup has no title field and Open bkmrk button");
    return;
  }
  const state = async () => ({ ...(await tabs()), popups: await bidi.evaluate(manager, `browser.extension.getViews({ type: "popup" }).length`) });
  const opened = (value: unknown) => {
    const { selected, managers, popups } = value as Awaited<ReturnType<typeof state>>;
    return selected === managerUrl && managers === before + 1 && popups === 0;
  };
  const last = await poll(state, opened);
  if (opened(last)) console.log("Open bkmrk selected a new manager tab and closed the popup");
  else problems.push(`expected a new selected tab at ${managerUrl} and no popup, found ${JSON.stringify(last)}`);
  const found = await waitForBookmarks(bidi, manager, (rows) => rows[0]?.title === OPENED_TITLE);
  const expected = { address: pageUrl, title: OPENED_TITLE, deleted: false };
  if (JSON.stringify(found) === JSON.stringify([expected])) console.log("wrote the title typed in the popup before Open bkmrk");
  else problems.push(`expected the bookmark ${JSON.stringify(expected)}, found ${JSON.stringify(found)}`);
}

async function checkManager(bidi: Bidi, host: string, reader: string, pageUrl: string): Promise<string> {
  const { context } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  await bidi.send("browsingContext.navigate", { context, url: `moz-extension://${host}/manager.html`, wait: "complete" });
  const view = async () =>
    JSON.parse(
      String(
        await bidi.evaluate(
          context,
          `JSON.stringify({
            titles: [...document.querySelectorAll("[role=row] .title")].map((title) => title.textContent),
            status: document.querySelector("[role=status]")?.textContent,
            empty: document.querySelector(".empty, .empty-search p")?.textContent?.trim(),
            search: location.search,
          })`,
        ),
      ),
    ) as { titles: string[]; status: string; empty: string | undefined; search: string };
  const expectView = async (what: string, expected: Partial<Awaited<ReturnType<typeof view>>>) => {
    const matches = (value: unknown) => Object.entries(expected).every(([key, want]) => JSON.stringify((value as Record<string, unknown>)[key]) === JSON.stringify(want));
    const last = await poll(view, matches);
    if (matches(last)) console.log(`the manager ${what}`);
    else problems.push(`expected the manager to show ${JSON.stringify(expected)} after it ${what}, found ${JSON.stringify(last)}`);
  };
  const search = (text: string) =>
    bidi.evaluate(
      context,
      `(() => {
        const field = document.querySelector("input[type=search]");
        field.value = ${JSON.stringify(text)};
        field.dispatchEvent(new Event("input", { bubbles: true }));
      })()`,
    );

  await expectView("lists the saved bookmark", { titles: [OPENED_TITLE], status: "1 bookmark" });
  await search("before open");
  await expectView("finds it by a search", { titles: [OPENED_TITLE], status: "1 of 1", search: "?q=before+open" });
  await search("quixotically");
  await expectView("finds it by a word of its page text", { titles: [OPENED_TITLE], status: "1 of 1", search: "?q=quixotically" });
  await checkReader(bidi, context);
  await search("nothing matches");
  await expectView("finds nothing for a search without matches", { status: "0 of 1", empty: "Nothing has nothing matches." });
  await search("");
  await expectView("lists every bookmark again", { titles: [OPENED_TITLE], status: "1 bookmark" });
  const edited = await poll(() =>
    bidi.evaluate(
      context,
      `(() => {
        const row = document.querySelector("[role=row]");
        row?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        const input = document.querySelector("#bookmark-title");
        if (!input) return false;
        input.value = ${JSON.stringify(MANAGER_TITLE)};
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        return true;
      })()`,
    ),
  );
  if (edited !== true) {
    problems.push("the manager didn't show the bookmark's title field after a click on its row");
    return context;
  }
  const found = await waitForBookmarks(bidi, reader, (rows) => rows[0]?.title === MANAGER_TITLE);
  const expected = { address: pageUrl, title: MANAGER_TITLE, deleted: false };
  if (JSON.stringify(found) === JSON.stringify([expected])) console.log("wrote the title edited in the manager");
  else problems.push(`expected the bookmark ${JSON.stringify(expected)}, found ${JSON.stringify(found)}`);
  await expectView("shows the edited title in its row", { titles: [MANAGER_TITLE] });
  return context;
}

async function checkReader(bidi: Bidi, context: string): Promise<void> {
  const opened = await poll(() =>
    bidi.evaluate(
      context,
      `(() => {
        document.querySelector("[role=row]")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        const read = document.querySelector('section.pane[aria-label="Bookmark"] .page-text a.read') ?? undefined;
        read?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
        return read !== undefined;
      })()`,
    ),
  );
  // Firefox's `Selection.toString` gives the empty string for what find selected in the reader; its range holds the word.
  const shown = await poll(
    async () =>
      JSON.parse(
        String(
          await bidi.evaluate(
            context,
            `JSON.stringify({
              search: location.search,
              text: [...document.querySelectorAll(".reader .text > p")].map((paragraph) => paragraph.textContent).join("\\n"),
              marks: [...document.querySelectorAll(".reader .text mark")].map((mark) => mark.textContent),
              found: window.find("quixotically") && getSelection().rangeCount === 1 && getSelection().getRangeAt(0).toString() === "quixotically" && document.querySelector(".reader .text")?.contains(getSelection().anchorNode) === true,
            })`,
          ),
        ),
      ) as { search: string; text: string; marks: string[]; found: boolean },
    (value) => (value as { text: string }).text !== "",
  );
  const expected = { text: SAVED_PAGE.text, marks: ["quixotically"], found: true };
  const reading = shown as { search: string; text: string; marks: string[]; found: boolean };
  if (opened === true && /^\?view=read&id=[^&]+&q=quixotically$/.test(reading.search) && JSON.stringify({ text: reading.text, marks: reading.marks, found: reading.found }) === JSON.stringify(expected)) {
    console.log("the manager's reader shows the page text, marks the searched word, and Firefox's find selects it");
  } else {
    problems.push(`expected the reader to show ${JSON.stringify(expected)} at ?view=read&id=…&q=quixotically, found ${JSON.stringify({ opened, ...reading })}`);
  }
  await bidi.evaluate(context, "history.back()");
  const closed = await poll(() =>
    bidi.evaluate(
      context,
      `(() => {
        const close = document.querySelector('.pane button[aria-label="Close"]');
        close?.click();
        return close !== null && location.search === "?q=quixotically";
      })()`,
    ),
  );
  if (closed !== true) problems.push(`expected Back from the reader to show the list with the bookmark's pane, found ${JSON.stringify(closed)}`);
}

async function checkTagsAndCollection(bidi: Bidi, window: string, manager: string, reader: string, pageUrl: string): Promise<void> {
  const created = JSON.parse(
    String(
      await bidi.evaluate(
        manager,
        `browser.runtime.sendMessage({ type: "createCollection", name: ${JSON.stringify(COLLECTION)}, parent: null }).then(JSON.stringify)`,
        true,
      ),
    ),
  ) as { ok?: boolean; result?: { status: string; collection?: { id: string } } } | undefined;
  const collection = created?.result?.collection?.id;
  if (collection === undefined) {
    problems.push(`expected the background to create a collection, found ${JSON.stringify(created)}`);
    return;
  }
  await saveThroughAction(bidi, window, pageUrl);
  const tagged = await poll(() =>
    bidi.evaluate(
      manager,
      `(() => {
        const popup = browser.extension.getViews({ type: "popup" })[0];
        const input = popup?.document.querySelector("#tags");
        const add = popup?.document.querySelector('[aria-label="Add to a collection"]');
        if (!input || !add) return false;
        input.focus();
        input.value = ${JSON.stringify(POPUP_TAG)};
        input.dispatchEvent(new popup.Event("input", { bubbles: true }));
        input.dispatchEvent(new popup.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        add.click();
        return true;
      })()`,
    ),
  );
  const filed =
    tagged === true &&
    (await poll(() =>
      bidi.evaluate(
        manager,
        `(() => {
          const popup = browser.extension.getViews({ type: "popup" })[0];
          const option = [...(popup?.document.querySelectorAll("[role=option]") ?? [])].find((candidate) => candidate.querySelector(".name")?.textContent === ${JSON.stringify(COLLECTION)});
          if (!option) return false;
          option.click();
          return true;
        })()`,
      ),
    ));
  if (filed !== true) {
    problems.push("the popup has no tags field and collection picker");
    return;
  }
  const deadline = Date.now() + SAVE_WAIT_MS;
  let stored = (await storedBookmarks(bidi, reader))[0];
  while (!(stored?.tags.includes(POPUP_TAG) && stored.collections.includes(collection)) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    stored = (await storedBookmarks(bidi, reader))[0];
  }
  if (stored?.tags.includes(POPUP_TAG) && stored.collections.includes(collection)) console.log("wrote the tag and collection set in the popup");
  else problems.push(`expected the bookmark to have the tag ${POPUP_TAG} and collection ${collection}, found ${JSON.stringify(stored)}`);
  await bidi.evaluate(window, `document.getElementById("customizationui-widget-panel").hidePopup()`);

  const shown = async () =>
    JSON.parse(
      String(
        await bidi.evaluate(
          manager,
          `JSON.stringify({
            rowTags: [...document.querySelectorAll("[role=row] .tag")].map((tag) => tag.textContent),
            sidebarTags: [...document.querySelectorAll("[role=tree][aria-label=Tags] .label")].map((label) => label.textContent),
            titles: [...document.querySelectorAll("[role=row] .title")].map((title) => title.textContent),
            empty: document.querySelector(".empty, .empty-search p")?.textContent?.trim(),
            search: location.search,
          })`,
        ),
      ),
    ) as { rowTags: string[]; sidebarTags: string[]; titles: string[]; empty: string | undefined; search: string };
  const showsTag = (value: unknown) => {
    const { rowTags, sidebarTags } = value as Awaited<ReturnType<typeof shown>>;
    return JSON.stringify(rowTags) === JSON.stringify([POPUP_TAG]) && JSON.stringify(sidebarTags) === JSON.stringify([POPUP_TAG, "All tags"]);
  };
  const last = await poll(shown, showsTag);
  if (showsTag(last)) console.log("the manager shows the tag added in the popup in the row and the sidebar");
  else problems.push(`expected the manager to show the tag ${POPUP_TAG}, found ${JSON.stringify(last)}`);

  const choose = (label: string) =>
    bidi.evaluate(
      manager,
      `[...document.querySelectorAll("[role=treeitem]")].find((item) => item.querySelector(".label")?.textContent === ${JSON.stringify(label)})?.click()`,
    );
  await choose("Unfiled");
  const unfiled = (value: unknown) => {
    const { empty, search } = value as Awaited<ReturnType<typeof shown>>;
    return empty === "No unfiled bookmarks." && search.startsWith("?view=unfiled");
  };
  const none = await poll(shown, unfiled);
  if (unfiled(none)) console.log("the manager lists no unfiled bookmarks");
  else problems.push(`expected the manager's Unfiled view to be empty, found ${JSON.stringify(none)}`);
  await choose(COLLECTION);
  const filtered = (value: unknown) => {
    const { titles, search } = value as Awaited<ReturnType<typeof shown>>;
    return JSON.stringify(titles) === JSON.stringify([MANAGER_TITLE]) && search.startsWith(`?c=${collection}&`);
  };
  const view = await poll(shown, filtered);
  if (filtered(view)) console.log("the manager lists the bookmark under the collection chosen in its sidebar");
  else problems.push(`expected the manager to list ${MANAGER_TITLE} at ?c=${collection}, found ${JSON.stringify(view)}`);
}

async function checkUndo(bidi: Bidi, manager: string, reader: string): Promise<void> {
  const edited = await poll(() =>
    bidi.evaluate(
      manager,
      `(() => {
        const input = document.querySelector("#bookmark-title");
        if (!input) return false;
        input.value = ${JSON.stringify(UNDONE_TITLE)};
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        return true;
      })()`,
    ),
  );
  if (edited !== true) {
    problems.push("the manager didn't show the selected bookmark's title field");
    return;
  }
  const bar = () => bidi.evaluate(manager, `document.querySelector(".toast .toast-text")?.textContent ?? ""`);
  const offered = await poll(bar, (text) => text === `Edited “${UNDONE_TITLE}”`);
  if (offered !== `Edited “${UNDONE_TITLE}”`) {
    problems.push(`expected the bar to name the edit, found ${JSON.stringify(offered)}`);
    return;
  }
  await bidi.evaluate(manager, `[...document.querySelectorAll(".toast button")].find((button) => button.textContent.trim().startsWith("Undo"))?.click()`);
  const found = await waitForBookmarks(bidi, reader, (rows) => rows[0]?.title === MANAGER_TITLE);
  if (found[0]?.title === MANAGER_TITLE) console.log("the bar's Undo wrote the title from before the edit");
  else problems.push(`expected Undo to bring back the title ${MANAGER_TITLE}, found ${JSON.stringify(found)}`);
  const undone = await poll(bar, (text) => text === `Undid: Edited “${UNDONE_TITLE}”`);
  if (undone !== `Undid: Edited “${UNDONE_TITLE}”`) problems.push(`expected the bar to name the undo, found ${JSON.stringify(undone)}`);

  await bidi.evaluate(manager, `[...document.querySelectorAll("[role=treeitem]")].find((item) => item.querySelector(".label")?.textContent === "History")?.click()`);
  const history = async () =>
    JSON.parse(
      String(
        await bidi.evaluate(manager, `JSON.stringify({ summaries: [...document.querySelectorAll(".groups .summary")].slice(0, 2).map((summary) => summary.textContent), search: location.search })`),
      ),
    ) as { summaries: string[]; search: string };
  const expected = { summaries: [`Undid: Edited “${UNDONE_TITLE}”.`, `Edited “${UNDONE_TITLE}”.`], search: "?view=history" };
  const listed = (value: unknown) => JSON.stringify(value) === JSON.stringify(expected);
  const last = await poll(history, listed);
  if (listed(last)) console.log("the History view lists the undo above the edit");
  else problems.push(`expected the History view to show ${JSON.stringify(expected)}, found ${JSON.stringify(last)}`);
}

async function checkFilters(bidi: Bidi, manager: string, pageUrl: string): Promise<void> {
  const shown = async () =>
    JSON.parse(
      String(
        await bidi.evaluate(
          manager,
          `JSON.stringify({
            titles: [...document.querySelectorAll("[role=row] .title")].map((title) => title.textContent),
            empty: document.querySelector(".empty, .empty-search p")?.textContent?.trim(),
            saved: [...document.querySelectorAll("[role=tree][aria-label='Saved searches'] [role=treeitem]")].map((item) => [item.querySelector(".label")?.textContent, item.querySelector(".count")?.textContent]),
            selected: document.querySelector("[role=treeitem][aria-selected=true] .label")?.textContent,
            search: location.search,
          })`,
        ),
      ),
    ) as { titles: string[]; empty: string | undefined; saved: [string, string][]; selected: string | undefined; search: string };
  const expectShown = async (what: string, expected: Partial<Awaited<ReturnType<typeof shown>>>) => {
    const matches = (value: unknown) => Object.entries(expected).every(([key, want]) => JSON.stringify((value as Record<string, unknown>)[key]) === JSON.stringify(want));
    const last = await poll(shown, matches);
    if (matches(last)) console.log(`the manager ${what}`);
    else problems.push(`expected the manager to show ${JSON.stringify(expected)} after it ${what}, found ${JSON.stringify(last)}`);
  };
  const choose = (label: string) =>
    bidi.evaluate(manager, `[...document.querySelectorAll("[role=treeitem]")].find((item) => item.querySelector(".label")?.textContent === ${JSON.stringify(label)})?.click()`);
  const search = (text: string) =>
    bidi.evaluate(
      manager,
      `(() => {
        const field = document.querySelector("input[type=search]");
        field.value = ${JSON.stringify(text)};
        field.dispatchEvent(new Event("input", { bubbles: true }));
      })()`,
    );
  const tagged = `tag:"${POPUP_TAG}"`;
  const site = `site:${new URL(pageUrl).hostname}`;
  await choose("All");
  await search(tagged);
  await expectShown("finds the bookmark by a tag: filter", { titles: [MANAGER_TITLE] });
  const address = String(await bidi.evaluate(manager, "location.search"));
  if (new URLSearchParams(address).get("q") === tagged) console.log("the manager puts the filter in the page's address as typed");
  else problems.push(`expected the address to hold q=${tagged}, found ${address}`);
  await search(`-${tagged}`);
  await expectShown("lists nothing for a negated tag: filter", { titles: [], empty: `Nothing has -${tagged}.` });
  await search(`${site} ${tagged}`);
  await expectShown("finds the bookmark by site: and tag: filters", { titles: [MANAGER_TITLE] });

  const saved = await poll(
    () =>
      bidi.evaluate(
        manager,
        `(() => {
          const dialog = document.querySelector("dialog[open]");
          if (!dialog) {
            [...document.querySelectorAll("button")].find((button) => button.textContent === "Save search")?.click();
            return false;
          }
          const input = dialog.querySelector("input");
          input.value = "Firefox filter";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          dialog.querySelector("button[type=submit]").click();
          return true;
        })()`,
      ),
    (value) => value === true,
  );
  if (saved !== true) {
    problems.push("the manager didn't open the Save search dialog");
    return;
  }
  await expectShown("lists the saved search in the sidebar with its count and shows it", { saved: [["Firefox filter", "1"]], selected: "Firefox filter", titles: [MANAGER_TITLE] });
  await choose("All");
  await expectShown("leaves the saved search", { selected: "All" });
  await choose("Firefox filter");
  const last = (await poll(shown, (value) => (value as Awaited<ReturnType<typeof shown>>).search.startsWith("?view=saved&f="))) as Awaited<ReturnType<typeof shown>>;
  if (last.search.startsWith("?view=saved&f=") && JSON.stringify(last.titles) === JSON.stringify([MANAGER_TITLE])) console.log("the manager lists the bookmark in the saved search chosen in its sidebar");
  else problems.push(`expected the saved search to list ${MANAGER_TITLE} at ?view=saved&f=…, found ${JSON.stringify(last)}`);
}

async function checkStar(bidi: Bidi, manager: string, reader: string): Promise<void> {
  const shown = async () =>
    JSON.parse(
      String(
        await bidi.evaluate(
          manager,
          `JSON.stringify({
            titles: [...document.querySelectorAll("[role=row] .title")].map((title) => title.textContent),
            count: [...document.querySelectorAll("[role=treeitem]")].find((item) => item.querySelector(".label")?.textContent === "Starred")?.querySelector(".count")?.textContent ?? "",
            counted: (([...document.querySelectorAll("[role=treeitem]")].find((item) => item.querySelector(".label")?.textContent === "All")?.querySelector(".count")?.textContent ?? "") !== ""),
            search: location.search,
          })`,
        ),
      ),
    ) as { titles: string[]; count: string; counted: boolean; search: string };
  const expectShown = async (what: string, expected: Partial<Awaited<ReturnType<typeof shown>>>) => {
    const matches = (value: unknown) => Object.entries(expected).every(([key, want]) => JSON.stringify((value as Record<string, unknown>)[key]) === JSON.stringify(want));
    const last = await poll(shown, matches);
    if (matches(last)) console.log(`the manager ${what}`);
    else problems.push(`expected the manager to show ${JSON.stringify(expected)} after it ${what}, found ${JSON.stringify(last)}`);
  };
  const choose = (label: string) =>
    bidi.evaluate(manager, `[...document.querySelectorAll("[role=treeitem]")].find((item) => item.querySelector(".label")?.textContent === ${JSON.stringify(label)})?.click()`);
  const search = (text: string) =>
    bidi.evaluate(
      manager,
      `(() => {
        const field = document.querySelector("input[type=search]");
        field.value = ${JSON.stringify(text)};
        field.dispatchEvent(new Event("input", { bubbles: true }));
      })()`,
    );
  const starred = async (want: boolean) => {
    const deadline = Date.now() + SAVE_WAIT_MS;
    let row = (await storedBookmarks(bidi, reader)).find((bookmark) => bookmark.title === MANAGER_TITLE);
    while (row?.starred !== want && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      row = (await storedBookmarks(bidi, reader)).find((bookmark) => bookmark.title === MANAGER_TITLE);
    }
    return row?.starred === want;
  };
  const tagged = `tag:"${POPUP_TAG}"`;
  await choose("All");
  await search(tagged);
  await expectShown("lists the bookmark to star", { titles: [MANAGER_TITLE], counted: true, count: "" });
  await bidi.evaluate(
    manager,
    `[...document.querySelectorAll("[role=row]")].find((row) => row.querySelector(".title")?.textContent === ${JSON.stringify(MANAGER_TITLE)})?.querySelector("button.star")?.click()`,
  );
  if (await starred(true)) console.log("the row's star writes the bookmark starred to IndexedDB");
  else problems.push("expected the row's star to write the bookmark starred to IndexedDB");
  await search("");
  await expectShown("counts the starred bookmark in the sidebar", { count: "1" });
  await choose("Starred");
  await expectShown("lists the starred bookmark in the Starred view", { titles: [MANAGER_TITLE], search: "?view=starred" });
  await choose("All");
  await search(`is:starred ${tagged}`);
  await expectShown("finds the bookmark with is:starred", { titles: [MANAGER_TITLE] });
  await search(`-is:starred ${tagged}`);
  await expectShown("leaves the bookmark out with -is:starred", { titles: [] });
  await search(tagged);
  await expectShown("lists the bookmark to unstar", { titles: [MANAGER_TITLE] });
  await bidi.evaluate(
    manager,
    `[...document.querySelectorAll("[role=row]")].find((row) => row.querySelector(".title")?.textContent === ${JSON.stringify(MANAGER_TITLE)})?.click()`,
  );
  await poll(() => bidi.evaluate(manager, `document.querySelector("section.pane[aria-label=Bookmark]") !== null`));
  await bidi.evaluate(manager, `(() => { const grid = document.querySelector("[role=grid]"); grid.focus(); grid.dispatchEvent(new KeyboardEvent("keydown", { key: "s", code: "KeyS", bubbles: true })); })()`);
  if (await starred(false)) console.log("s with the list focused unstars the selected bookmark in IndexedDB");
  else problems.push("expected s with the list focused to unstar the selected bookmark in IndexedDB");
  await search("");
}

/** Drives the `bk` keyword through `ExtensionSearchHandler`, which Firefox's address bar calls. */
async function checkOmnibox(bidi: Bidi, window: string, reader: string, host: string): Promise<void> {
  const address = (await storedBookmarks(bidi, reader)).find((bookmark) => bookmark.title === MANAGER_TITLE)?.address ?? "";
  const handler = `ChromeUtils.importESModule("resource://gre/modules/ExtensionSearchHandler.sys.mjs").ExtensionSearchHandler`;
  const type = async (text: string) =>
    JSON.parse(
      String(
        await bidi.evaluate(
          window,
          `new Promise((resolve) => {
            ${handler}.handleSearch({ keyword: "bk", text: ${JSON.stringify(`bk ${text}`)} }, (suggestions) => resolve(JSON.stringify(suggestions)));
            setTimeout(() => resolve("null"), ${SAVE_WAIT_MS});
          })`,
          true,
        ),
      ),
    ) as { content: string; description: string }[] | null;
  const enter = (text: string) => bidi.evaluate(window, `${handler}.handleInputEntered("bk", ${JSON.stringify(`bk ${text}`)}, "tab")`);
  const opened = async (url: string) => {
    const deadline = Date.now() + SAVE_WAIT_MS;
    for (;;) {
      const { contexts } = await bidi.send<{ contexts: { context: string; url: string }[] }>("browsingContext.getTree", {});
      const found = contexts.find((context) => context.url === url)?.context;
      if (found !== undefined || Date.now() > deadline) return found;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  };
  const site = new URL(address).hostname;
  const suggested = await type(`tag:"${POPUP_TAG}" edited firef`);
  if (JSON.stringify(suggested) === JSON.stringify([{ content: address, description: `${MANAGER_TITLE} – ${site}` }])) console.log("bk suggests the bookmark with its title and site in plain text");
  else problems.push(`expected bk to suggest ${address} as "${MANAGER_TITLE} – ${site}", found ${JSON.stringify(suggested)}`);
  const description = await bidi.evaluate(window, `${handler}.getDescription("bk")`);
  if (description === "Search bookmarks") console.log("bk's default suggestion offers a search");
  else problems.push(`expected bk's default suggestion to read "Search bookmarks", found ${JSON.stringify(description)}`);
  await type(address);
  await enter(address);
  const page = await opened(address);
  if (page !== undefined) console.log("Enter on bk's suggestion opens the bookmark in a new tab");
  else problems.push(`expected Enter on bk's suggestion to open ${address}`);
  await type("edited firefox");
  await enter("edited firefox");
  const search = await opened(`moz-extension://${host}/manager.html?q=edited+firefox`);
  if (search !== undefined) console.log("Enter on text after bk opens the manager's search");
  else problems.push("expected Enter on text after bk to open the manager at ?q=edited+firefox");
  for (const context of [page, search]) if (context !== undefined) await bidi.send("browsingContext.close", { context });
}

async function checkRuleEditor(bidi: Bidi, manager: string, reader: string): Promise<void> {
  const click = (selector: string, text: string) =>
    bidi.evaluate(manager, `(() => { const target = [...document.querySelectorAll(${JSON.stringify(selector)})].find((element) => element.textContent?.trim().startsWith(${JSON.stringify(text)})); target?.click(); return target !== undefined; })()`);
  const keys = (values: string[]) =>
    bidi.send("input.performActions", {
      context: manager,
      actions: [{ type: "key", id: "keyboard", actions: values.flatMap((value) => [{ type: "keyDown", value }, { type: "keyUp", value }]) }],
    });
  const chord = (modifier: string, key: string) =>
    bidi.send("input.performActions", {
      context: manager,
      actions: [{ type: "key", id: "keyboard", actions: [{ type: "keyDown", value: modifier }, { type: "keyDown", value: key }, { type: "keyUp", value: key }, { type: "keyUp", value: modifier }] }],
    });
  const tagged = async () => (await storedBookmarks(bidi, reader)).filter((row) => !row.deleted).map((row) => row.tags.includes(RULE_EDITOR_TAG));

  await bidi.send("browsingContext.activate", { context: manager });
  await click("[role=treeitem]", "Rules");
  if ((await poll(() => bidi.evaluate(manager, `(() => { const button = [...document.querySelectorAll("button")].find((element) => /^New\\s*N?$/.test(element.textContent?.trim() ?? "")); button?.click(); return button !== undefined; })()`))) !== true || (await poll(() => click("dialog button", "Blank rule"))) !== true) {
    problems.push("the Rules view didn't show New and its Blank rule");
    return;
  }
  const named = await poll(() =>
    bidi.evaluate(
      manager,
      `(() => {
        const input = document.querySelector("input[aria-label='Rule name']");
        if (!input || input.disabled || !location.search.includes("rule=")) return false;
        input.value = ${JSON.stringify(RULE_EDITOR_NAME)};
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        return true;
      })()`,
    ),
  );
  if (named !== true) {
    problems.push("New didn't open a rule with a name field");
    return;
  }
  if ((await poll(() => bidi.evaluate(manager, `(() => { const editor = document.querySelector(".cm-content"); editor?.focus(); return document.activeElement === editor; })()`))) !== true) {
    problems.push("the rule's code editor didn't take focus");
    return;
  }
  await chord("\uE009", "a");
  await keys([...RULE_EDITOR_CODE]);
  const typed = await poll(
    () => bidi.evaluate(manager, `document.querySelector(".cm-content")?.innerText ?? ""`),
    (text) => text === RULE_EDITOR_CODE,
  );
  if (typed !== RULE_EDITOR_CODE) {
    problems.push(`expected the code editor to hold the typed rule, found ${JSON.stringify(typed)}`);
    return;
  }
  await click("button", "Test");
  const summary = () => bidi.evaluate(manager, `(() => { const results = document.querySelector("[aria-label='Test results']"); return results === null ? "" : [results.querySelector(".headline strong"), results.querySelector(".facts")].map((element) => element?.textContent?.trim() ?? "").join(" · "); })()`);
  const tested = await poll(summary, (text) => /^\d+ would change · \d+ checked · 0 unchanged · /.test(String(text)));
  if (!/^\d+ would change/.test(String(tested))) {
    problems.push(`expected the test to propose changes, found ${JSON.stringify(tested)}`);
    return;
  }
  console.log(`the rule editor tested a typed rule: ${tested}`);
  if ((await tagged()).some(Boolean)) problems.push("the rule editor's test wrote a tag");
  const count = Number.parseInt(String(tested), 10);
  const label = await poll(() => bidi.evaluate(manager, `JSON.stringify([...document.querySelectorAll("button")].filter((button) => /^Apply to \\d+$/.test(button.textContent?.trim() ?? "")).map((button) => [button.textContent?.trim(), button.title])[0] ?? null)`), (value) => value !== "null");
  // The editor keeps focus through a scripted click, so its code is still a draft that Apply saves first.
  if (label !== JSON.stringify([`Apply to ${count}`, "Saves the rule, then applies it"]) || (await click("button", `Apply to ${count}`)) !== true) {
    problems.push(`expected the test to offer Apply to ${count}, saving the rule first, found ${label}`);
    return;
  }
  const bar = () => bidi.evaluate(manager, `document.querySelector(".toast .toast-text")?.textContent ?? ""`);
  const expected = `${RULE_EDITOR_NAME} changed ${count} ${count === 1 ? "bookmark" : "bookmarks"}`;
  const said = await poll(bar, (text) => text === expected);
  if (said !== expected) problems.push(`expected the bar to say ${JSON.stringify(expected)}, found ${JSON.stringify(said)}`);
  const applied = await poll(tagged, (rows) => Array.isArray(rows) && rows.length > 0 && rows.every(Boolean));
  if (Array.isArray(applied) && applied.length > 0 && applied.every(Boolean)) console.log("the rule editor applied the rule to every bookmark");
  else problems.push(`expected every bookmark to have the tag ${RULE_EDITOR_TAG} after Apply, found ${JSON.stringify(applied)}`);
  const savedCode = await bidi.evaluate(
    reader,
    `new Promise((resolve, reject) => {
      const request = indexedDB.open("bkmrk");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const read = request.result.transaction("rules").objectStore("rules").getAll();
        read.onsuccess = () => {
          request.result.close();
          resolve(read.result.find((rule) => rule.name === ${JSON.stringify(RULE_EDITOR_NAME)})?.code ?? null);
        };
      };
    })`,
    true,
  );
  if (savedCode === RULE_EDITOR_CODE) console.log("Apply stored the typed code");
  else problems.push(`expected Apply to store the typed code, found ${JSON.stringify(savedCode)}`);
  await click(".toast button", "Undo");
  const undone = await poll(tagged, (rows) => Array.isArray(rows) && !rows.some(Boolean));
  if (Array.isArray(undone) && !undone.some(Boolean)) console.log("the bar's Undo reverted the rule's apply");
  else problems.push(`expected Undo to take the tag ${RULE_EDITOR_TAG} off, found ${JSON.stringify(undone)}`);
}

async function checkRecipe(bidi: Bidi, window: string, manager: string, reader: string): Promise<void> {
  const click = (selector: string, text: string) =>
    bidi.evaluate(manager, `(() => { const target = [...document.querySelectorAll(${JSON.stringify(selector)})].find((element) => element.textContent?.trim().startsWith(${JSON.stringify(text)})); target?.click(); return target !== undefined; })()`);
  await bidi.send("browsingContext.activate", { context: manager });
  if ((await click(".crumb a", "Rules")) !== true || (await poll(() => bidi.evaluate(manager, `(() => { const button = [...document.querySelectorAll("button")].find((element) => /^New\\s*N?$/.test(element.textContent?.trim() ?? "")); button?.click(); return button !== undefined; })()`))) !== true || (await poll(() => click("dialog button", "Reading time"))) !== true) {
    problems.push("New didn't offer the Reading time recipe");
    return;
  }
  const opened = await poll(
    () => bidi.evaluate(manager, `(() => { const input = document.querySelector("input[aria-label='Rule name']"); return input && !input.disabled && location.search.includes("rule=") ? input.value : ""; })()`),
    (value) => value === "Reading time",
  );
  if (opened !== "Reading time") {
    problems.push(`expected the recipe to open as a rule named Reading time, found ${JSON.stringify(opened)}`);
    return;
  }
  const stored = await bidi.evaluate(
    reader,
    `new Promise((resolve, reject) => {
      const request = indexedDB.open("bkmrk");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const read = request.result.transaction("rules").objectStore("rules").getAll();
        read.onsuccess = () => {
          request.result.close();
          const rule = read.result.find((rule) => rule.name === "Reading time");
          resolve(rule && JSON.stringify({ trigger: rule.trigger, enabled: rule.enabled, permissions: rule.permissions, words: rule.code.includes("WORDS_PER_MINUTE") }));
        };
      };
    })`,
    true,
  );
  const expected = JSON.stringify({ trigger: { type: "save" }, enabled: false, permissions: [], words: true });
  if (stored === expected) console.log("New stored the Reading time recipe as a rule, off, on save");
  else problems.push(`expected the recipe's rule to be stored as ${expected}, found ${JSON.stringify(stored)}`);
  await click("button", "Test");
  const tested = await poll(
    () => bidi.evaluate(manager, `document.querySelector("[aria-label='Test results'] .headline strong")?.textContent?.trim() ?? ""`),
    (text) => /^[1-9]\d* would change$/.test(String(text)),
  );
  if (/^[1-9]\d* would change/.test(String(tested))) console.log(`the Reading time recipe tested: ${tested}`);
  else problems.push(`expected the Reading time recipe's test to tag the saved page, found ${JSON.stringify(tested)}`);

  // Enter from the keyboard is a user gesture, which the clipboard requires.
  await click(".rule button[aria-label=More]", "");
  const focused = await poll(() => bidi.evaluate(manager, `(() => { const item = [...document.querySelectorAll("[role=menu] [role=menuitem]")].find((element) => element.textContent?.trim() === "Write with AI"); item?.focus(); return item !== undefined && document.activeElement === item; })()`));
  if (focused !== true) {
    problems.push("the rule editor's More menu didn't show Write with AI");
    return;
  }
  await bidi.send("input.performActions", { context: manager, actions: [{ type: "key", id: "keyboard", actions: [{ type: "keyDown", value: "\uE007" }, { type: "keyUp", value: "\uE007" }] }] });
  const line = await poll(() => bidi.evaluate(manager, `[...document.querySelectorAll("[role=status]")].map((element) => element.textContent ?? "").find((text) => text.trim().startsWith("Prompt copied.")) ?? ""`), Boolean);
  const copied = String(await bidi.evaluate(window, "navigator.clipboard.readText()", true));
  if (line !== "" && copied.includes("## Rule API, version") && copied.includes('title: "<string>"') && ![SAVED_PAGE.title, SAVED_PAGE.text, TYPED_TITLE, MANAGER_TITLE].some((content) => copied.includes(content))) {
    console.log("Write with AI copied the rule API and bookmark shapes without bookmark content");
  } else {
    problems.push(`expected Write with AI to say Prompt copied and copy the prompt, found ${JSON.stringify(line)} and ${JSON.stringify(copied.slice(0, 200))}`);
  }
}

/** Storage that isn't persistent has a size limit, and Firefox may delete it when it runs low. */
async function checkLastingStorage(bidi: Bidi, manager: string): Promise<void> {
  const lasting = await poll(() => bidi.evaluate(manager, `navigator.storage.persisted()`, true));
  if (lasting === true) console.log("Firefox keeps the library's storage");
  else problems.push("expected Firefox to hold the library's storage as persistent");
}

async function checkRuleFile(bidi: Bidi, manager: string, reader: string, downloads: string): Promise<void> {
  const click = (selector: string, text: string) =>
    bidi.evaluate(manager, `(() => { const target = [...document.querySelectorAll(${JSON.stringify(selector)})].find((element) => element.textContent?.trim().startsWith(${JSON.stringify(text)})); target?.click(); return target !== undefined; })()`);
  await bidi.send("browsingContext.activate", { context: manager });
  await click(".rule button[aria-label=More]", "");
  if ((await poll(() => click("[role=menu] [role=menuitem]", "Export"))) !== true || (await poll(() => click("dialog button", "Download"))) !== true) {
    problems.push("the rule editor didn't offer Export and its Download");
    return;
  }
  const name = "Reading time.bkmrk-rule.json";
  const file = path.join(downloads, name);
  const text = String(await poll(() => readFile(file, "utf8").catch(() => ""), Boolean));
  if (!text.includes('"format": "bkmrk-rule"') || !text.includes("WORDS_PER_MINUTE")) {
    problems.push(`expected the exported rule in ${name}, found ${JSON.stringify(text.slice(0, 200))}`);
    return;
  }
  const edited = path.join(downloads, "..", name);
  await writeFile(edited, JSON.stringify({ ...(JSON.parse(text) as object), name: "From a file", permissions: ["network"] }));
  await click(".crumb a", "Rules");
  await poll(() => bidi.evaluate(manager, `(() => { const button = [...document.querySelectorAll("button")].find((element) => /^New\\s*N?$/.test(element.textContent?.trim() ?? "")); button?.click(); return button !== undefined; })()`));
  await poll(() => bidi.evaluate(manager, `document.querySelector("dialog input[type=file]") !== null`));
  const input = await bidi.send<{ result: { sharedId: string } }>("script.evaluate", { expression: `document.querySelector("dialog input[type=file]")`, target: { context: manager }, awaitPromise: false, resultOwnership: "root" });
  await bidi.send("input.setFiles", { context: manager, element: { sharedId: input.result.sharedId }, files: [edited] });
  if ((await poll(() => click("dialog button", "Add rule"))) !== true) {
    problems.push("the rule file didn't open the dialog that adds it");
    return;
  }
  const focused = await poll(() => bidi.evaluate(manager, `document.querySelector("input[aria-label='Rule name']")?.value === "From a file" && document.activeElement?.textContent?.trim().startsWith("Test")`));
  const stored = await bidi.evaluate(
    reader,
    `new Promise((resolve, reject) => {
      const request = indexedDB.open("bkmrk");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const read = request.result.transaction("rules").objectStore("rules").getAll();
        read.onsuccess = () => {
          request.result.close();
          const [recipe, added] = ["Reading time", "From a file"].map((name) => read.result.find((rule) => rule.name === name));
          resolve(JSON.stringify(added && { trigger: added.trigger, enabled: added.enabled, permissions: added.permissions, same: added.code === recipe?.code }));
        };
      };
    })`,
    true,
  );
  const expected = JSON.stringify({ trigger: { type: "save" }, enabled: false, permissions: [], same: true });
  if (focused === true && stored === expected) console.log("a rule exported to a file and came back from it, off and without network access, with focus on Test");
  else problems.push(`expected the rule file to store ${expected} with focus on Test, found ${JSON.stringify(stored)} and focus ${JSON.stringify(focused)}`);
}

async function checkRules(bidi: Bidi, window: string, host: string, reader: string, page: { url: string; ruleUrl: string; httpsPort: number; hits: string[] }): Promise<void> {
  const send = async (message: unknown) => {
    const json = await bidi.evaluate(reader, `browser.runtime.sendMessage(${JSON.stringify(message)}).then((reply) => JSON.stringify(reply))`, true);
    const reply = JSON.parse(String(json)) as { ok: boolean; result?: unknown; error?: string };
    if (!reply.ok) throw new Error(`${(message as { type: string }).type} failed: ${reply.error}`);
    return reply.result as Record<string, unknown>;
  };
  const table = async (name: string) =>
    JSON.parse(
      String(
        await bidi.evaluate(
          reader,
          `new Promise((resolve, reject) => {
            const request = indexedDB.open("bkmrk");
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
              const read = request.result.transaction(${JSON.stringify(name)}).objectStore(${JSON.stringify(name)}).getAll();
              read.onerror = () => reject(read.error);
              read.onsuccess = () => {
                request.result.close();
                resolve(JSON.stringify(read.result));
              };
            };
          })`,
          true,
        ),
      ),
    ) as Record<string, unknown>[];
  const check = (what: string, actual: unknown, expected: unknown) => {
    if (JSON.stringify(actual) === JSON.stringify(expected)) console.log(what);
    else problems.push(`expected ${what}: ${JSON.stringify(expected)}, found ${JSON.stringify(actual)}`);
  };
  const outcome = (result: Record<string, unknown>) => {
    const [first] = result.results as { status: string; result?: { ok: boolean; changes?: unknown; error?: { kind: string } } }[];
    return first?.result?.ok ? { changes: first.result.changes } : { error: first?.result?.error?.kind ?? first?.status };
  };

  const [bookmark] = await table("bookmarks");
  const id = bookmark?.id as string;
  const rule = 'export default (b) => b.hostname === "127.0.0.1" ? { addTags: ["local"], collection: "Local" } : undefined';
  const logBefore = (await table("log")).length;
  check("a dry run proposes the rule's changes", outcome(await send({ type: "ruleDryRun", source: rule, permissions: [], ids: [id] })), {
    changes: { addTags: ["local"], addCollections: [["Local"]] },
  });
  check("a dry run writes nothing", (await table("log")).length, logBefore);

  const { id: ruleId } = await send({ type: "ruleCreate", name: "Local", code: rule, permissions: [] });
  const applied = await send({ type: "ruleApply", rule: ruleId, ids: [id], tested: await testedNow(send, ruleId) });
  const written = (await table("log")).slice(logBefore + 1);
  check(
    "applying the rule writes its changes as the rule in one group",
    written.map((entry) => [entry.actor, entry.group === applied.group]),
    [
      [{ type: "rule", rule: ruleId }, true],
      [{ type: "rule", rule: ruleId }, true],
    ],
  );
  const local = (await table("collections")).find((collection) => collection.name === "Local");
  const stored = (await table("bookmarks")).find((row) => row.id === id);
  check("the rule tagged and filed the bookmark", [stored?.tags, stored?.collections], [[...(bookmark?.tags as string[]), "local"].sort(), [...(bookmark?.collections as string[]), local?.id]]);
  const [newest] = (await send({ type: "history", limit: 1 })).groups as { id: string; who: unknown }[];
  check("the history names the rule as the apply's actor", [newest?.id, newest?.who], [applied.group, { type: "rule", name: "Local" }]);
  check("undoing the apply reverts both of its changes", (await send({ type: "undo", group: applied.group, redo: false })).undone, 2);
  const undone = (await table("bookmarks")).find((row) => row.id === id);
  check("the undo restores the bookmark's tags and collections", [undone?.tags, undone?.collections], [bookmark?.tags, bookmark?.collections]);
  check("the undo deletes the collection the rule created", (await table("collections")).find((collection) => collection.id === local?.id)?.deleted, true);

  const fetcher = `export default async () => { const response = await fetch(${JSON.stringify(page.ruleUrl)}); return { title: response.status + " " + (await response.text()).length }; }`;
  check("a rule with the network permission fetches the page", outcome(await send({ type: "ruleDryRun", source: fetcher, permissions: ["network"], ids: [id] })), {
    changes: { title: `200 ${SAVED_PAGE.body.length}` },
  });
  check("a rule without it has no fetch", outcome(await send({ type: "ruleDryRun", source: fetcher, permissions: [], ids: [id] })), { error: "permission" });
  const hitsBefore = page.hits.length;
  const localFetch = `export default async () => { await fetch(${JSON.stringify(page.url)}); }`;
  check("a rule can't fetch 127.0.0.1", outcome(await send({ type: "ruleDryRun", source: localFetch, permissions: ["network"], ids: [id] })), { error: "permission" });
  check("the refused request doesn't reach the server", page.hits.length, hitsBefore);

  check("a looping rule stops at its CPU limit", outcome(await send({ type: "ruleDryRun", source: "export default () => { for (;;) {} }", permissions: [], ids: [id] })), {
    error: "timeout",
  });
  check("the next rule runs after the looping one", outcome(await send({ type: "ruleDryRun", source: rule, permissions: [], ids: [id] })), {
    changes: { addTags: ["local"], addCollections: [["Local"]] },
  });

  // QuickJS's interrupt handler doesn't run inside this built-in, so only terminating the worker ends the run.
  const stuck = "export default () => { Array.prototype.includes.call({ length: 2 ** 53 - 1 }, 1); }";
  const timed = JSON.parse(
    String(
      await bidi.evaluate(
        reader,
        `(async () => {
          const started = performance.now();
          let done = false;
          let slowest = 0;
          let reads = 0;
          const run = browser.runtime.sendMessage(${JSON.stringify({ type: "ruleDryRun", source: stuck, permissions: [], ids: [id] })}).finally(() => (done = true));
          while (!done) {
            const asked = performance.now();
            const read = await browser.runtime.sendMessage(${JSON.stringify({ type: "bookmarks", ids: [id] })});
            if (read?.result?.bookmarks?.length !== 1) throw new Error("bookmarks failed: " + JSON.stringify(read));
            reads++;
            slowest = Math.max(slowest, performance.now() - asked);
          }
          return JSON.stringify({ reply: await run, elapsed: performance.now() - started, slowest, reads });
        })()`,
        true,
      ),
    ),
  ) as { reply: { ok: boolean; result: Record<string, unknown> }; elapsed: number; slowest: number; reads: number };
  check("a rule stuck in a native built-in ends as a timeout", outcome(timed.reply.result), { error: "timeout" });
  check(`the stuck rule ends within ${HARD_LIMIT_BOUND_MS} ms`, timed.elapsed < HARD_LIMIT_BOUND_MS, true);
  check("the background answers bookmarks requests within 1,000 ms while the stuck rule runs", timed.reads > 0 && timed.slowest < 1000, true);
  check("the next rule runs after the stuck one", outcome(await send({ type: "ruleDryRun", source: rule, permissions: [], ids: [id] })), {
    changes: { addTags: ["local"], addCollections: [["Local"]] },
  });

  const realm = `export default () => ({ title: [${["fetch", "XMLHttpRequest", "WebSocket", "indexedDB", "caches", "browser", "chrome", "navigator", "location", "importScripts", "postMessage"].map((name) => `typeof ${name}`).join(", ")}].join(" ") })`;
  check("a rule's realm has no network, storage, or extension globals", outcome(await send({ type: "ruleDryRun", source: realm, permissions: [], ids: [id] })), {
    changes: { title: Array(11).fill("undefined").join(" ") },
  });
  check("rules run in a frame of the background with an opaque origin", await ruleFrames(bidi, window), [{ page: `moz-extension://${host}/rule-frame.html`, opaque: true }]);
  const framePage = await readFile(path.join(sourceDir, "rule-frame.html"), "utf8");
  check("the frame's page has a policy without network access", /<meta http-equiv="Content-Security-Policy" content="default-src 'none';[^"]*connect-src 'none';[^"]*worker-src blob:;/.test(framePage), true);

  await checkFrameLoads(bidi, window, host, reader, page, id, send, check, outcome);

  const hitsBeforeLocal = page.hits.length;
  for (const name of [...LOCAL_HOSTS, "localhost.localdomain."]) {
    const address = `https://${name}:${page.httpsPort}/`;
    check(`a rule can't fetch ${address}`, outcome(await send({ type: "ruleDryRun", source: `export default async () => { await fetch(${JSON.stringify(address)}); }`, permissions: ["network"], ids: [id] })), { error: "permission" });
  }
  check("the refused requests to local names don't reach the server", page.hits.slice(hitsBeforeLocal), []);

  const hop = (status: number, to: string) => `${page.ruleUrl}redirect?status=${status}&to=${encodeURIComponent(to)}`;
  const secret = `https://localhost.localdomain:${page.httpsPort}/secret`;
  const hitsBeforeRedirects = page.hits.length;
  for (const address of [...[301, 302, 303, 307, 308].map((status) => hop(status, secret)), hop(302, hop(307, `https://127.0.0.1:${page.httpsPort}/secret`)), hop(301, `${page.ruleUrl}public`)]) {
    const caught = `export default async () => { try { const response = await fetch(${JSON.stringify(address)}); return { title: "fetched " + response.status }; } catch (error) { return { title: error.message }; } }`;
    check(`a rule's request to ${address} fails at the redirect`, outcome(await send({ type: "ruleDryRun", source: caught, permissions: ["network"], ids: [id] })), {
      changes: { title: "the server answered with a redirect, and rules don't follow redirects" },
    });
  }
  check("no redirect is followed", page.hits.slice(hitsBeforeRedirects).filter((hit) => !hit.startsWith("/redirect")), []);

  const waiting = `export default async () => { fetch(${JSON.stringify(`${page.ruleUrl}never`)}); await fetch(${JSON.stringify(page.ruleUrl)}); [].includes.call({ length: 2 ** 53 - 1 }, 1); }`;
  const waitStarted = performance.now();
  check("a rule that spins while one of its requests is outstanding ends as a timeout", outcome(await send({ type: "ruleDryRun", source: waiting, permissions: ["network"], ids: [id] })), { error: "timeout" });
  check(`the spinning rule ends within ${HARD_LIMIT_BOUND_MS} ms`, performance.now() - waitStarted < HARD_LIMIT_BOUND_MS, true);

  await checkStops(bidi, host, reader, send, table, check);
}

const EXPECTED_CONSOLE = [/^error: Content-Security-Policy: .*\(frame-src\) at https:\/\/[^/]+\/frame-probe /];

/**
 * Console messages the smoke check may cause: Firefox warns when the background stops with a transaction open. IndexedDB
 * aborts that transaction whole, and the next background does the work again.
 */
const ALLOWED_CONSOLE = [/^warning: An IndexedDB transaction that was not yet complete has been aborted due to page navigation\. \(moz-extension:\/\/[^/]+\/background\.js:\d+\)$/];

async function ruleFrames(bidi: Bidi, window: string): Promise<{ page: string; opaque: boolean }[]> {
  return JSON.parse(
    String(
      await bidi.evaluate(
        window,
        `JSON.stringify((WebExtensionPolicy.getByID(${JSON.stringify(ADDON_ID)}).extension.backgroundContext?.xulBrowser?.browsingContext?.children ?? []).map((frame) => ({
          page: frame.currentWindowGlobal?.documentURI?.spec,
          opaque: frame.currentWindowGlobal?.documentPrincipal?.isNullPrincipal,
        })))`,
      ),
    ),
  ) as { page: string; opaque: boolean }[];
}

/**
 * Points the background's rule frame at another site, which `frame-src 'self'`
 * blocks, then loads its page again while a rule runs, which makes the
 * background drop the frame and fail the run; the next run starts a new frame.
 */
async function checkFrameLoads(
  bidi: Bidi,
  window: string,
  host: string,
  reader: string,
  page: { ruleUrl: string; hits: string[] },
  id: string,
  send: (message: unknown) => Promise<Record<string, unknown>>,
  check: (what: string, actual: unknown, expected: unknown) => void,
  outcome: (result: Record<string, unknown>) => unknown,
): Promise<void> {
  const framePage = `moz-extension://${host}/rule-frame.html`;
  const working = 'export default () => ({ title: "ran" })';
  const setFrame = (src: string) =>
    bidi.evaluate(
      reader,
      `browser.runtime.getBackgroundPage().then((background) => {
        const frames = [...background.document.querySelectorAll("iframe")];
        if (frames.length !== 1) throw new Error("expected one rule frame, found " + frames.length);
        frames[0].src = ${JSON.stringify(src)};
        return true;
      })`,
      true,
    );

  const probe = `${page.ruleUrl}frame-probe`;
  await setFrame(probe);
  await new Promise((resolve) => setTimeout(resolve, 2000));
  check("the background's policy keeps its rule frame from loading another site", page.hits.filter((hit) => hit.startsWith("/frame-probe")), []);
  check("a rule runs after its frame was pointed at another site", outcome(await send({ type: "ruleDryRun", source: working, permissions: [], ids: [id] })), { changes: { title: "ran" } });
  check("one rule frame shows the rule page", await ruleFrames(bidi, window), [{ page: framePage, opaque: true }]);

  const waiting = `export default async () => { await fetch(${JSON.stringify(`${page.ruleUrl}never`)}); }`;
  const started = performance.now();
  const reloaded = JSON.parse(
    String(
      await bidi.evaluate(
        reader,
        `(async () => {
          const run = browser.runtime.sendMessage(${JSON.stringify({ type: "ruleDryRun", source: waiting, permissions: ["network"], ids: [id] })});
          await new Promise((resolve) => setTimeout(resolve, 1000));
          const background = await browser.runtime.getBackgroundPage();
          const [frame] = background.document.querySelectorAll("iframe");
          frame.src = ${JSON.stringify(`${framePage}?again`)};
          return JSON.stringify(await run);
        })()`,
        true,
      ),
    ),
  ) as { ok: boolean; error?: string };
  check("a run whose frame loads a second time fails", reloaded, { ok: false, error: "the rule sandbox's page loaded again" });
  check("the run fails well before its wall limit", performance.now() - started < 10_000, true);
  check("the background drops the frame that loaded again", await ruleFrames(bidi, window), []);
  check("the next run starts a new frame", outcome(await send({ type: "ruleDryRun", source: working, permissions: [], ids: [id] })), { changes: { title: "ran" } });
  check("the new frame shows the rule page", await ruleFrames(bidi, window), [{ page: framePage, opaque: true }]);
}

const SITE_ACCESS = { origins: ["http://*/*", "https://*/*"] };

async function checkTriggers(bidi: Bidi, window: string, host: string, reader: string, manager: string, page: { url: string; ruleUrl: string }): Promise<void> {
  const run = async (expression: string) => JSON.parse(String(await bidi.evaluate(reader, `(async () => JSON.stringify(await (${expression})))()`, true))) as unknown;
  const send = async (message: unknown) => {
    const reply = (await run(`browser.runtime.sendMessage(${JSON.stringify(message)})`)) as { ok: boolean; result?: unknown; error?: string };
    if (!reply.ok) throw new Error(`${(message as { type: string }).type} failed: ${reply.error}`);
    return reply.result as Record<string, unknown>;
  };
  const ruleEdit = (edit: Record<string, unknown>) =>
    run(`new Promise((resolve) => {
      const port = browser.runtime.connect({ name: "rule-edit" });
      port.onMessage.addListener((reply) => { port.disconnect(); resolve(reply); });
      port.postMessage(${JSON.stringify({ ...edit, seq: 1 })});
    })`) as Promise<{ ok: boolean; result?: { status: string } }>;
  const meta = (key: string) =>
    run(`new Promise((resolve, reject) => {
      const request = indexedDB.open("bkmrk");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const read = request.result.transaction("meta").objectStore("meta").get(${JSON.stringify(key)});
        read.onsuccess = () => { request.result.close(); resolve(read.result?.value ?? null); };
      };
    })`);
  const record = (rule: string) => meta(`ruleRun:${rule}`) as Promise<{ due?: number; last?: { outcome: string } } | null>;
  const check = (what: string, actual: unknown, expected: unknown) => {
    if (JSON.stringify(actual) === JSON.stringify(expected)) console.log(what);
    else problems.push(`expected ${what}: ${JSON.stringify(expected)}, found ${JSON.stringify(actual)}`);
  };
  const alarm = async () => ((await run(`browser.alarms.get("rules").then((alarm) => alarm ?? null)`)) as { scheduledTime: number } | null)?.scheduledTime;

  const code = `export default (b) => ({ addTags: [b.text.includes("quixotically") ? "triggered-with-text" : "triggered-without-text", ...(b.text.includes("zephyrword") ? ["updated-from-page"] : [])] })`;
  const { id: saveRule } = (await send({ type: "ruleCreate", name: "Saved in Firefox", code, permissions: [] })) as { id: string };
  check("a save trigger is written", (await ruleEdit({ type: "trigger", id: saveRule, trigger: { type: "save" }, enabled: true })).result?.status, "saved");
  const triggered = `${page.url}triggered`;
  const triggeredTab = await saveThroughAction(bidi, window, triggered);
  const tagged = await poll(async () => (await storedBookmarks(bidi, reader)).find((row) => row.address === triggered)?.tags, (tags) => Array.isArray(tags) && tags.length > 0);
  check("the save rule tagged the saved page after reading its text", tagged, ["triggered-with-text"]);
  const ranLine = "Saved in Firefox added triggered-with-text";
  const line = await poll(
    () => run(`browser.extension.getViews({ type: "popup" })[0]?.document.querySelector('[aria-label="Rules that ran"] .rule-text')?.textContent ?? null`),
    (text) => text === ranLine,
  );
  check("the popup names the save rule's run and the tag it added", line, ranLine);
  await bidi.evaluate(triggeredTab, `document.querySelector("p").append(" zephyrword")`);
  const bookmark = (await storedBookmarks(bidi, reader)).find((row) => row.address === triggered)?.id;
  const [tab] = (await run(`browser.tabs.query({ active: true, lastFocusedWindow: true }).then((tabs) => tabs.map((tab) => tab.id))`)) as number[];
  check("Update from page stores the page's new text", (await send({ type: "capture", tab, id: bookmark })).status, "saved");
  const updated = await poll(async () => (await storedBookmarks(bidi, reader)).find((row) => row.address === triggered)?.tags, (tags) => Array.isArray(tags) && tags.length > 1);
  check("the save rule ran again on the page's new text after Update from page", updated, ["triggered-with-text", "updated-from-page"]);
  await ruleEdit({ type: "trigger", id: saveRule, trigger: { type: "save" }, enabled: false });

  const { id: scheduled } = (await send({ type: "ruleCreate", name: "Scheduled in Firefox", code: `export default () => ({ addTags: ["scheduled"] })`, permissions: [] })) as { id: string };
  await ruleEdit({ type: "trigger", id: scheduled, trigger: { type: "schedule", everyMinutes: 60, view: { type: "tag", tag: "triggered-with-text" } }, enabled: true });
  const due = (await poll(async () => (await record(scheduled))?.due ?? null, (value) => typeof value === "number")) as number | null;
  check("the schedule's alarm is set for its first run", (await poll(alarm, (time) => time === due)) === due && due !== null, true);
  /** Makes a scheduled rule due and fires the alarm. */
  const fire = async (rule: string) => {
    await run(`new Promise((resolve, reject) => {
      const request = indexedDB.open("bkmrk");
      request.onsuccess = () => {
        const store = request.result.transaction("meta", "readwrite").objectStore("meta");
        const key = ${JSON.stringify(`ruleRun:${rule}`)};
        store.get(key).onsuccess = (event) => {
          const row = event.target.result;
          row.value.due = Date.now() - 1000;
          store.put(row).onsuccess = () => { request.result.close(); resolve(true); };
        };
      };
      request.onerror = () => reject(request.error);
    })`);
    await run(`browser.alarms.create("rules", { when: Date.now() }).then(() => true)`);
  };
  await fire(scheduled);
  const scheduledTags = await poll(async () => (await storedBookmarks(bidi, reader)).find((row) => row.address === triggered)?.tags, (tags) => Array.isArray(tags) && tags.includes("scheduled"));
  check("the scheduled rule ran when the alarm fired", scheduledTags, ["scheduled", "triggered-with-text", "updated-from-page"]);
  const after = await poll(() => record(scheduled), (value) => (value as { due?: number } | null)?.due !== undefined && (value as { due: number }).due > Date.now());
  check("the scheduled run is recorded and the next one set", (after as { last?: { outcome: string } } | null)?.last?.outcome, "applied");
  await ruleEdit({ type: "trigger", id: scheduled, trigger: { type: "schedule", everyMinutes: 60, view: { type: "tag", tag: "triggered-with-text" } }, enabled: false });
  for (let i = 0; i < 100; i++) await send({ type: "save", address: `https://example.org/${i}`, title: `${i}` });
  // The run takes 120 ms for each of about 300 bookmarks. Firefox stops a background that is idle for 30 seconds. Nothing but the run uses the extension's APIs while it runs: `record` reads the database.
  const { id: long } = (await send({ type: "ruleCreate", name: "Long in Firefox", code: `export default () => { const end = Date.now() + 120; while (Date.now() < end) {} }`, permissions: [] })) as { id: string };
  await ruleEdit({ type: "trigger", id: long, trigger: { type: "schedule", everyMinutes: 60, view: { type: "all" } }, enabled: true });
  const longDue = await poll(async () => (await record(long))?.due ?? null, (value) => typeof value === "number");
  await poll(alarm, (time) => time === longDue);
  const fired = performance.now();
  await fire(long);
  const longRun = (await pollFor(120_000, () => record(long), (value) => (value as { last?: unknown } | null)?.last !== undefined)) as { last?: { outcome: string } } | null;
  check("a scheduled run longer than Firefox's idle limit finishes", [performance.now() - fired > 32_000, longRun?.last?.outcome], [true, "applied"]);
  await ruleEdit({ type: "trigger", id: long, trigger: { type: "schedule", everyMinutes: 60, view: { type: "all" } }, enabled: false });
  check("turning the last scheduled rule off clears the alarm", await poll(async () => (await alarm()) ?? null, (time) => time === null), null);

  const statusRule = `export default async () => {
    const tags = [];
    for (const path of ["private", "private-gone"]) {
      try { tags.push(path + "-" + (await fetch(${JSON.stringify(page.ruleUrl)} + path)).status); } catch { tags.push(path + "-error"); }
    }
    return { addTags: tags };
  }`;
  const { id: network } = (await send({ type: "ruleCreate", name: "Status in Firefox", code: statusRule, permissions: ["network"] })) as { id: string };
  const target = (await storedBookmarks(bidi, reader)).find((row) => row.address === triggered)?.id;
  const statuses = async () => {
    const result = await send({ type: "ruleDryRun", rule: network, source: statusRule, ids: [target] });
    return (result.results as { result?: { changes?: { addTags?: string[] } } }[])[0]?.result?.changes?.addTags;
  };
  check("the extension holds no access to all sites", await run(`browser.permissions.contains(${JSON.stringify(SITE_ACCESS)})`), false);
  check("without access to all sites, a site that doesn't share its responses gives the rule an error", await statuses(), ["private-error", "private-gone-error"]);

  await bidi.send("browsingContext.navigate", { context: manager, url: `moz-extension://${host}/manager.html?view=rules&rule=${network}`, wait: "complete" });
  await bidi.send("browsingContext.activate", { context: manager });
  const button = (await poll(
    () =>
      bidi.evaluate(
        manager,
        `(() => { const button = [...document.querySelectorAll("button")].find((element) => element.textContent?.trim() === "Allow access to all sites"); if (!button) return null; const rect = button.getBoundingClientRect(); return JSON.stringify({ x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) }); })()`,
      ),
    (value) => typeof value === "string",
  )) as string | null;
  if (button === null) {
    problems.push("the rule editor didn't offer Allow access to all sites");
    return;
  }
  const { x, y } = JSON.parse(button) as { x: number; y: number };
  await bidi.send("input.performActions", {
    context: manager,
    actions: [{ type: "pointer", id: "mouse", actions: [{ type: "pointerMove", x, y }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }] }],
  });
  check("a click on Allow access to all sites grants it", await poll(() => run(`browser.permissions.contains(${JSON.stringify(SITE_ACCESS)})`)), true);
  check("the background records the grant as the rule editor's", await poll(async () => ((await meta("siteGrant")) as { rules?: boolean } | null)?.rules), true);
  check("with access to all sites, the rule reads the statuses", await statuses(), ["private-200", "private-gone-404"]);
  check("network access is turned off", (await ruleEdit({ type: "network", id: network, granted: false })).result?.status, "saved");
  check("turning off the last network rule gives up access to all sites", await poll(() => run(`browser.permissions.contains(${JSON.stringify(SITE_ACCESS)})`), (value) => value === false), false);

  const staleGrant = () =>
    run(`new Promise((resolve, reject) => {
      const request = indexedDB.open("bkmrk");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const write = request.result.transaction("meta", "readwrite").objectStore("meta").put({ key: "siteGrant", value: { rules: true, at: Date.now() } });
        write.onsuccess = () => { request.result.close(); resolve(true); };
      };
    })`);
  const grantSites = () =>
    bidi.evaluate(
      window,
      `(async () => {
        const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
        await ExtensionPermissions.add(${JSON.stringify(ADDON_ID)}, ${JSON.stringify({ permissions: [], origins: SITE_ACCESS.origins })}, WebExtensionPolicy.getByID(${JSON.stringify(ADDON_ID)}).extension);
        return true;
      })()`,
      true,
    );
  // Reads the access before the row, so a row read as no rule editor's grant while the access is held was written for the grant, not after giving it up.
  const grantState = async () => ({ held: await run(`browser.permissions.contains(${JSON.stringify(SITE_ACCESS)})`), rules: ((await meta("siteGrant")) as { rules?: boolean } | null)?.rules });
  const notRules = (value: unknown) => (value as { rules?: boolean }).rules === false;
  await staleGrant();
  await grantSites();
  check("a grant of access to all sites the rule editor didn't ask for replaces a stale rule editor's grant", await poll(grantState, notRules), { held: true, rules: false });
  check("the add-on gives up a grant of access to all sites nothing holds", await pollFor(10_000 + SAVE_WAIT_MS, () => run(`browser.permissions.contains(${JSON.stringify(SITE_ACCESS)})`), (value) => value === false), false);

  await staleGrant();
  await send({ type: "siteAccess" });
  await grantSites();
  check("a grant while the rule editor asks, without the rule editor's answer, isn't the rule editor's", await poll(grantState, notRules), { held: true, rules: false });
  check("the rule editor's refusal leaves no rule editor's grant", ((await send({ type: "siteAccess", granted: false })) as { held?: boolean }).held, false);
  check("the add-on gives up the grant the rule editor's prompt didn't give", await poll(() => run(`browser.permissions.contains(${JSON.stringify(SITE_ACCESS)})`), (value) => value === false), false);
}

const LINK_DATA = ["bookmarksInfo", "browsingActivity"];
const RULE_DATA = ["bookmarksInfo", "browsingActivity", "personalCommunications", "websiteContent"];

/** Gives or takes back optional permissions as about:addons' switches do, through Firefox's own permission store. */
async function changePermissions(bidi: Bidi, window: string, change: "add" | "remove", granted: { origins?: string[]; data_collection?: string[] }): Promise<void> {
  await bidi.evaluate(
    window,
    `(async () => {
      const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
      await ExtensionPermissions.${change}(${JSON.stringify(ADDON_ID)}, ${JSON.stringify({ permissions: [], origins: [], data_collection: [], ...granted })}, WebExtensionPolicy.getByID(${JSON.stringify(ADDON_ID)}).extension);
    })()`,
    true,
  );
}

/**
 * Drives Firefox's own permission prompt, and proves with requests to the page
 * server that a rule and Check links send nothing without the user's consent:
 * before it, after a refusal, after the user takes it back, when the feature
 * was on before bkmrk could ask, and in a Firefox that can't ask. Leaves no
 * consent and no access to all sites.
 */
async function checkDataConsent(bidi: Bidi, window: string, host: string, reader: string, page: { ruleUrl: string; httpsPort: number; hits: string[] }): Promise<void> {
  const run = async (expression: string) => JSON.parse(String(await bidi.evaluate(reader, `(async () => JSON.stringify((await (${expression})) ?? null))()`, true))) as unknown;
  const send = async (message: unknown) => ((await run(`browser.runtime.sendMessage(${JSON.stringify(message)})`)) as { result: Record<string, unknown> }).result;
  const check = (what: string, actual: unknown, expected: unknown) => {
    if (JSON.stringify(actual) === JSON.stringify(expected)) console.log(what);
    else problems.push(`expected ${what}: ${JSON.stringify(expected)}, found ${JSON.stringify(actual)}`);
  };
  const eventually = async (what: string, read: () => Promise<unknown>, expected: unknown) => check(what, await poll(read, (value) => JSON.stringify(value) === JSON.stringify(expected)), expected);
  const pref = (name: string, value: boolean) => bidi.evaluate(window, `Services.prefs.setBoolPref(${JSON.stringify(name)}, ${value})`);
  const held = () => run(`browser.permissions.getAll().then(({ origins, data_collection }) => ({ sites: origins.length > 0, data: data_collection?.sort() }))`);
  const setting = async () => ((await send({ type: "settings" }))["settings"] as { linkCheck: string }).linkCheck;
  const stop = () => stopBackground(bidi, window);
  const revoke = () => changePermissions(bidi, window, "remove", { ...SITE_ACCESS, data_collection: RULE_DATA });

  const PANEL = `document.getElementById("addon-webext-permissions-notification")`;
  const prompt = async () => {
    const shown = await poll(async () => (await bidi.evaluate(window, `(${PANEL}?.getClientRects().length ?? 0) > 0`)) === true);
    if (shown !== true) return undefined;
    // Firefox ignores the buttons for the first half second.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const text = String(await bidi.evaluate(window, `${PANEL}.textContent.replace(/\\s+/g, " ")`));
    return { sites: text.includes("Access your data for all websites"), data: /wants to collect: ([a-z, ]+)/.exec(text)?.[1]?.trim() ?? null };
  };
  const answer = async (allow: boolean) => {
    await bidi.evaluate(window, `${PANEL}.querySelector(".popup-notification-${allow ? "primary" : "secondary"}-button").click()`);
    await poll(async () => (await bidi.evaluate(window, `(${PANEL}?.getClientRects().length ?? 0) > 0`)) === false);
  };
  const PAUSED = "Link checks are paused. They send your bookmarks' addresses to their sites, so Firefox needs your consent first.";
  const LINK_WORDS = "bookmarks, browsing activity";
  const RULE_WORDS = "bookmarks, browsing activity, personal communications, website content";

  const { context } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  const open = async (query: string) => {
    await bidi.send("browsingContext.navigate", { context, url: `moz-extension://${host}/manager.html?${query}`, wait: "complete" });
    await bidi.send("browsingContext.activate", { context });
  };
  const shows = (text: string) => async () => (await bidi.evaluate(context, `document.body.innerText.includes(${JSON.stringify(text)})`)) === true;
  /** Marks the button with this text so a real pointer can click it, which gives the page the user gesture the request needs. */
  const press = async (name: string, among = "button") => {
    const found = await poll(async () =>
      (await bidi.evaluate(
        context,
        `(() => {
          document.querySelector("[data-smoke]")?.removeAttribute("data-smoke");
          const button = [...document.querySelectorAll(${JSON.stringify(among)})].find((element) => element.textContent.trim().replace(/\\s+/g, " ").startsWith(${JSON.stringify(name)}) && !element.disabled);
          button?.setAttribute("data-smoke", "");
          return button !== undefined;
        })()`,
      )) === true);
    if (found !== true) throw new Error(`the page shows no ${name} among ${among}`);
    await pointerClick(bidi, context, "[data-smoke]");
  };

  await revoke();
  // For a minute after the Check links switch asks for the access, no grant counts as the rule editor's. A new background forgets that it asked.
  await stop();
  await pref("extensions.webextOptionalPermissionPrompts", true);
  const saved = (await send({ type: "save", address: `${page.ruleUrl}consent-link`, title: "Consent" }))["bookmark"] as { id: string };
  const working = (await send({ type: "save", address: `https://x.com:${page.httpsPort}/consent-other`, title: "Other" }))["bookmark"] as { id: string };
  const code = `export default async (bookmark) => { await fetch(${JSON.stringify(`${page.ruleUrl}consent-rule?title=`)} + bookmark.title); }`;
  const { id: rule } = (await send({ type: "ruleCreate", name: "Sender", code, permissions: [] })) as { id: string };
  const permissions = async (id = rule) => ((await send({ type: "rule", id }))["rule"] as { permissions: string[] }).permissions;
  const removeRule = (id: string) =>
    run(`new Promise((resolve) => {
      const port = browser.runtime.connect({ name: "rule-edit" });
      port.onMessage.addListener(() => { port.disconnect(); resolve(true); });
      port.postMessage(${JSON.stringify({ type: "remove", seq: 1, id })});
    })`);
  const sent = (path: string) => page.hits.filter((hit) => hit.startsWith(path)).length;
  /** Runs the rule and resolves with its answer and how many requests reached the server. */
  const runRule = async () => {
    const before = sent("/consent-rule");
    const result = await send({ type: "ruleRun", rule, ids: [saved.id], view: { type: "all" }, job: crypto.randomUUID() });
    return { status: result["status"], reason: result["reason"], requests: sent("/consent-rule") - before };
  };
  const RAN = { status: "applied", reason: undefined, requests: 1 };
  const REFUSED = { status: "stopped", reason: "consent", requests: 0 };
  const checkLinks = async () => {
    const before = sent("/consent-link") + sent("/consent-other");
    await run(`new Promise((resolve) => {
      const port = browser.runtime.connect({ name: "link-check" });
      port.onMessage.addListener((message) => { if (message.finished) { port.disconnect(); resolve(true); } });
      port.onDisconnect.addListener(() => resolve(true));
      port.postMessage({ ids: ${JSON.stringify([saved.id, working.id])} });
    })`);
    return sent("/consent-link") + sent("/consent-other") - before > 0;
  };

  // A rule's network access.
  const chooseNetwork = async () => {
    await press("Network");
    await press("On", "[role^=menuitem]");
  };
  await open(`view=rules&rule=${rule}`);
  await chooseNetwork();
  check("turning a rule's Network on asks for access to all sites and four types of data in one prompt", await prompt(), { sites: true, data: RULE_WORDS });
  await answer(false);
  await eventually("a refusal says why Network stays off", shows("Couldn't turn Network on. Firefox needs your consent before a rule can send data"), true);
  check("a refusal leaves Network off and grants nothing", [await permissions(), await held()], [[], { sites: false, data: [] }]);
  await chooseNetwork();
  await prompt();
  await answer(true);
  await eventually("allowing the prompt turns Network on", () => permissions(), ["network"]);
  await eventually("allowing the prompt grants the access and the consent", held, { sites: true, data: RULE_DATA });
  check("with consent, the rule's request reaches the server", await runRule(), RAN);

  await changePermissions(bidi, window, "remove", { data_collection: ["websiteContent"] });
  check("without one of the four types, the rule sends nothing", await runRule(), REFUSED);
  await changePermissions(bidi, window, "remove", { data_collection: RULE_DATA });
  check("after the consent is taken back, the rule sends nothing", await runRule(), REFUSED);
  await stop();
  check("nor after the background starts again", await runRule(), REFUSED);
  check("taking the consent back changes neither the rule nor the access", [await permissions(), await held()], [["network"], { sites: true, data: [] }]);
  await open("view=rules");
  await eventually("the rules list says the rule needs consent", shows("eeds your consent to send data"), true);
  await open(`view=rules&rule=${rule}`);
  await eventually("the editor says what to do", shows("This rule can send data from your bookmarks, so it won't run until you consent in Firefox."), true);
  await press("Allow");
  check("with the access held, Allow asks for the data alone", await prompt(), { sites: false, data: RULE_WORDS });
  await answer(false);
  check("a refusal there keeps the access and the rule", [await permissions(), await held()], [["network"], { sites: true, data: [] }]);
  check("and the rule sends nothing", await runRule(), REFUSED);

  // Another rule opened while the prompt waits.
  const create = async (name: string) => ((await send({ type: "ruleCreate", name, code, permissions: [] })) as { id: string }).id;
  const [asked, other] = [await create("Asked"), await create("Other")];
  await open(`view=rules&rule=${asked}`);
  await chooseNetwork();
  await prompt();
  await bidi.evaluate(context, `document.querySelector(${JSON.stringify(`a.rule-link[href$="${other}"]`)}).click()`);
  await eventually("another rule opens while the prompt waits", async () => bidi.evaluate(context, `location.search.includes(${JSON.stringify(other)})`), true);
  await answer(true);
  await eventually("allowing the prompt then turns on Network for the rule that asked", () => permissions(asked), ["network"]);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  check("and not for the one that is open", await permissions(other), []);
  await removeRule(asked);
  await removeRule(other);
  await changePermissions(bidi, window, "remove", { data_collection: RULE_DATA });

  // Check links, while the rule holds the access.
  const box = "[role=switch][aria-labelledby=setting-linkCheck]";
  const openLinks = async () => {
    await open("view=settings&section=links");
    await poll(() => bidi.evaluate(context, `document.querySelector(${JSON.stringify(box)}) !== null`));
  };
  await openLinks();
  await pointerClick(bidi, context, box);
  check("with the access held by a rule, Check links asks for its two types of data alone", await prompt(), { sites: false, data: LINK_WORDS });
  await answer(false);
  await eventually("a refusal says what Check links needs", shows("Needs access to all sites and your consent to send bookmarks' addresses to their sites."), true);
  check("a refusal leaves Check links off, and the rule's access as it was", [await setting(), await permissions(), await held()], ["off", ["network"], { sites: true, data: [] }]);
  check("with Check links refused, no address is sent", await checkLinks(), false);
  await press("Allow");
  await prompt();
  await answer(true);
  await eventually("allowing the prompt turns Check links on", setting, "on");
  check("Check links has its two types and no more", await held(), { sites: true, data: LINK_DATA });
  check("with consent, a check reaches the bookmarked site", await checkLinks(), true);
  check("Check links' consent isn't enough for the rule", await runRule(), REFUSED);
  await changePermissions(bidi, window, "remove", { data_collection: ["browsingActivity"] });
  await eventually("taking the consent back turns Check links off", setting, "off");
  check("and no address is sent", await checkLinks(), false);

  // Check links on with the access and no consent, as after an update from a version that didn't ask.
  await revoke();
  await changePermissions(bidi, window, "add", SITE_ACCESS);
  /** Also drops what earlier checks found, so the Broken links view is empty. */
  const storeOn = () => run(`new Promise((resolve, reject) => {
    const request = indexedDB.open("bkmrk");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const written = request.result.transaction(["meta", "links"], "readwrite");
      written.oncomplete = () => { request.result.close(); resolve(true); };
      written.objectStore("links").clear();
      const store = written.objectStore("meta");
      store.get("settings").onsuccess = ({ target }) => store.put({ key: "settings", value: { ...target.result.value, linkCheck: "on" } });
    };
  })`);
  await storeOn();
  await stop();
  check("Check links that was on before bkmrk could ask sends nothing", [await setting(), await checkLinks()], ["on", false]);
  check("nor does a rule that was", await runRule(), REFUSED);
  check("and no checks are scheduled", await run(`browser.alarms.get("links")`), null);
  await openLinks();
  await eventually("Settings says Check links is paused", shows(PAUSED), true);
  await open("view=broken");
  await eventually("and so does the Broken links view", shows(PAUSED), true);
  await openLinks();
  await press("Allow");
  check("Allow asks for the data", await prompt(), { sites: false, data: LINK_WORDS });
  await answer(false);
  await eventually("a refusal turns paused checks off", setting, "off");
  await eventually("and says what Check links needs", shows("Needs access to all sites and your consent to send bookmarks' addresses to their sites."), true);
  await eventually("and gives up the access, which only the checks held", async () => ((await held()) as { sites: boolean }).sites, false);
  await changePermissions(bidi, window, "add", { data_collection: RULE_DATA });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  check("consent for a rule then starts no checks", [await setting(), await run(`browser.alarms.get("links")`), await checkLinks()], ["off", null, false]);
  await changePermissions(bidi, window, "remove", { data_collection: RULE_DATA });
  await storeOn();
  await stop();
  await openLinks();
  await press("Allow");
  await prompt();
  await answer(true);
  await eventually("allowing paused checks schedules them", async () => (await run(`browser.alarms.get("links")`)) !== null, true);
  check("and a check reaches the bookmarked site", await checkLinks(), true);

  // A rule, while Check links holds the access and its own consent.
  const asksToUseAccess = shows("Let rules read responses from all sites?");
  await open(`view=rules&rule=${rule}`);
  await press("Allow");
  check("with Check links' consent held, a rule asks for the two types it lacks", await prompt(), { sites: false, data: "personal communications, website content" });
  await answer(false);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  check("a refusal doesn't go on to offer rules the access, and leaves Check links as it was", [await asksToUseAccess(), await setting(), await held()], [false, "on", { sites: true, data: LINK_DATA }]);
  await press("Allow");
  await prompt();
  await answer(true);
  await eventually("with the consent, bkmrk asks whether rules may use the access", asksToUseAccess, true);
  check("and the rule runs", await runRule(), RAN);

  // A Firefox without the built-in consent.
  await pref("extensions.dataCollectionPermissions.enabled", false);
  check("a Firefox that can't ask for consent has no `data_collection`", await run(`browser.permissions.getAll().then((all) => "data_collection" in all)`), false);
  check("there, neither a rule nor Check links sends anything", [await runRule(), await checkLinks()], [REFUSED, false]);
  await openLinks();
  await eventually("and Settings says why", shows("this version of Firefox can't ask for your consent"), true);
  await bidi.evaluate(window, `Services.prefs.clearUserPref("extensions.dataCollectionPermissions.enabled")`);
  check("with the consent back, the rule runs", await runRule(), RAN);

  await send({ type: "setSetting", key: "linkCheck", value: "off" });
  await removeRule(rule);
  await send({ type: "bulk", ids: [saved.id, working.id], action: { type: "remove" }, view: { type: "all" } });
  const sites = async () => ((await held()) as { sites: boolean }).sites;
  await eventually("bkmrk gives up the access once nothing needs it", sites, false);

  await pref("extensions.dataCollectionPermissions.enabled", false);
  await openLinks();
  await pointerClick(bidi, context, box);
  check("a Firefox that can't ask for consent asks for the access alone", await prompt(), { sites: true, data: null });
  await answer(true);
  await eventually("Check links stays off there, and says why", shows("this version of Firefox can't ask for your consent"), true);
  check("with nothing sent", [await setting(), await checkLinks()], ["off", false]);
  check("and bkmrk gives the access up", await pollFor(10_000 + SAVE_WAIT_MS, sites, (value) => value === false), false);
  await bidi.evaluate(window, `Services.prefs.clearUserPref("extensions.dataCollectionPermissions.enabled")`);
  await revoke();
  await pref("extensions.webextOptionalPermissionPrompts", false);
  await bidi.send("browsingContext.close", { context });
  await bidi.send("browsingContext.activate", { context: reader });
}

async function chooseFromMenu(bidi: Bidi, window: string, context: string, selector: string, label: string): Promise<boolean> {
  const box = JSON.parse(String(await bidi.evaluate(context, `JSON.stringify(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect())`))) as { x: number; y: number; width: number; height: number };
  const x = Math.round(box.x + Math.min(box.width / 2, 20));
  const y = Math.round(box.y + box.height / 2);
  await bidi.send("input.performActions", {
    context,
    actions: [
      {
        type: "pointer",
        id: "mouse",
        actions: [
          { type: "pointerMove", x, y },
          { type: "pointerDown", button: 2 },
          { type: "pointerUp", button: 2 },
        ],
      },
    ],
  });
  const menu = `document.getElementById("contentAreaContextMenu")`;
  if ((await poll(() => bidi.evaluate(window, `${menu}.state === "open"`))) !== true) return false;
  return (
    (await bidi.evaluate(
      window,
      `(() => {
        const item = [...${menu}.querySelectorAll("menuitem")].find((element) => element.label === ${JSON.stringify(label)} && !element.hidden);
        if (item === undefined) { ${menu}.hidePopup(); return false; }
        ${menu}.activateItem(item);
        return true;
      })()`,
    )) === true
  );
}

async function checkMenus(bidi: Bidi, window: string, reader: string, pageUrl: string): Promise<void> {
  const run = async (expression: string) => JSON.parse(String(await bidi.evaluate(reader, `(async () => JSON.stringify(await (${expression})))()`, true))) as unknown;
  const exists = await run(`Promise.all(["save-link", "save-page"].map((id) => browser.contextMenus.update(id, {}).then(() => true, () => false)))`);
  if (JSON.stringify(exists) !== "[true,true]") problems.push(`expected both menu items, found ${JSON.stringify(exists)}`);
  await stopBackground(bidi, window);

  const { context } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  await bidi.send("browsingContext.navigate", { context, url: `${pageUrl}menu`, wait: "complete" });
  await bidi.send("browsingContext.activate", { context });
  const tab = (await run(`browser.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab.id)`)) as number;
  const badge = () => run(`browser.action.getBadgeText({ tabId: ${tab} })`);
  const saved = async (address: string) => {
    const rows = await waitForBookmarks(bidi, reader, (found) => found.some((row) => row.address === address));
    return rows.find((row) => row.address === address);
  };
  const words = (address: string) =>
    run(`(async () => {
      const { result } = await browser.runtime.sendMessage({ type: "search", query: "", limit: 5000 });
      const { result: { bookmarks } } = await browser.runtime.sendMessage({ type: "bookmarks", ids: result.ids });
      const found = bookmarks.find((bookmark) => bookmark?.address === ${JSON.stringify(address)});
      return found === undefined ? -1 : (await browser.runtime.sendMessage({ type: "textWords", id: found.id })).result.words;
    })()`);

  const link = `${pageUrl}linked`;
  if (!(await chooseFromMenu(bidi, window, context, "#link", "Save link to bkmrk"))) problems.push("the link's context menu has no Save link to bkmrk");
  const linked = await saved(link);
  if (linked?.title === "linked page" && !linked.deleted) console.log("saved a link from the context menu after the background stopped, with its text as its title");
  else problems.push(`expected the link saved with the title "linked page", found ${JSON.stringify(linked)}`);
  if ((await words(link)) !== 0) problems.push("the link's bookmark has page text");
  if ((await poll(badge, (text) => text === "✓")) !== "✓") problems.push("the toolbar button shows no saved badge after Save link");

  const menuPage = `${pageUrl}menu`;
  if (!(await chooseFromMenu(bidi, window, context, "#text", "Save page to bkmrk"))) problems.push("the page's context menu has no Save page to bkmrk");
  const page = await saved(menuPage);
  if (page?.title !== MENU_PAGE.title) problems.push(`expected the page saved with its title, found ${JSON.stringify(page)}`);
  const text = await poll(() => words(menuPage), (count) => typeof count === "number" && count > 0);
  if (typeof text === "number" && text > 0) console.log("saved a page from the context menu with its text");
  else problems.push(`expected the page saved from its menu to have page text, found ${JSON.stringify(text)} words`);
  await bidi.send("browsingContext.close", { context });
}

async function checkDetails(bidi: Bidi, window: string, host: string, reader: string, pageUrl: string, httpsPort: number): Promise<void> {
  // The action toggles the popup, so one left open by an earlier check closes first.
  await bidi.evaluate(window, `document.getElementById("customizationui-widget-panel")?.hidePopup()`);
  const tab = await saveThroughAction(bidi, window, `${pageUrl}recipe`);
  const line = await poll(
    () => bidi.evaluate(reader, `browser.extension.getViews({ type: "popup" })[0]?.document.querySelector("header .sub")?.textContent ?? null`),
    (value) => value === "Recipe · 45 min",
  );
  if (line === "Recipe · 45 min") console.log("the popup shows the saved recipe's details");
  else problems.push(`expected the popup to show "Recipe · 45 min", found ${JSON.stringify(line)}`);
  await bidi.evaluate(window, `document.getElementById("customizationui-widget-panel").hidePopup()`);
  const storedDetails = () =>
    bidi.evaluate(
      reader,
      `new Promise((resolve, reject) => {
        const request = indexedDB.open("bkmrk");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const read = request.result.transaction("details").objectStore("details").getAll();
          read.onerror = () => reject(read.error);
          read.onsuccess = () => {
            request.result.close();
            resolve(JSON.stringify(read.result.map((row) => row.details)));
          };
        };
      })`,
      true,
    );
  const stored = await storedDetails();
  const expected = { type: "recipe", name: "Firefox dal", total: { minutes: 45 }, ingredients: ["1 cup red lentils", "3 cups water"], steps: ["Simmer the lentils."] };
  if (stored === JSON.stringify([expected])) console.log("stored the recipe's details");
  else problems.push(`expected the details ${JSON.stringify([expected])}, found ${String(stored)}`);

  const { context } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  await bidi.send("browsingContext.navigate", { context, url: `moz-extension://${host}/manager.html?q=type%3Arecipe`, wait: "complete" });
  const titles = await poll(
    () => bidi.evaluate(context, `JSON.stringify([...document.querySelectorAll("[role=row] .title")].map((title) => title.textContent))`),
    (value) => value === JSON.stringify([RECIPE_PAGE.title]),
  );
  if (titles === JSON.stringify([RECIPE_PAGE.title])) console.log("the manager finds the recipe with type:recipe");
  else problems.push(`expected type:recipe to list only ${RECIPE_PAGE.title}, found ${String(titles)}`);
  const shown = await poll(
    () =>
      bidi.evaluate(
        context,
        `(() => {
          const section = document.querySelector('section.pane[aria-label="Bookmark"] section[aria-label="Recipe"]');
          if (!section) {
            document.querySelector("[role=row]")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            return null;
          }
          return JSON.stringify([...section.querySelectorAll("li")].map((item) => item.textContent));
        })()`,
      ),
    (value) => value === JSON.stringify([...expected.ingredients, ...expected.steps]),
  );
  if (shown === JSON.stringify([...expected.ingredients, ...expected.steps])) console.log("the detail pane lists the recipe's ingredients and steps");
  else problems.push(`expected the detail pane to list the recipe's ingredients and steps, found ${String(shown)}`);
  for (const opened of [context, tab]) await bidi.send("browsingContext.close", { context: opened });

  const videoTab = await saveThroughAction(bidi, window, `${pageUrl}video`);
  const videoLine = await poll(
    () => bidi.evaluate(reader, `browser.extension.getViews({ type: "popup" })[0]?.document.querySelector("header .sub")?.textContent ?? null`),
    (value) => value === "Video · Envenom · 3:57",
  );
  if (videoLine === "Video · Envenom · 3:57") console.log("the popup shows the saved video's details");
  else problems.push(`expected the popup to show "Video · Envenom · 3:57", found ${JSON.stringify(videoLine)}`);
  await bidi.evaluate(window, `document.getElementById("customizationui-widget-panel").hidePopup()`);
  const video = { type: "video", channel: "Envenom", duration: 237, published: Date.UTC(2026, 10, 4), description: "Recorded live in Firefox." };
  const videos = await poll(
    async () => JSON.stringify((JSON.parse(String(await storedDetails())) as { type: string }[]).filter((details) => details.type === "video")),
    (value) => value === JSON.stringify([video]),
  );
  if (videos === JSON.stringify([video])) console.log("stored the video's details");
  else problems.push(`expected the video's details ${JSON.stringify([video])}, found ${String(videos)}`);
  await checkPageText(bidi, reader, `${pageUrl}video`, video.description);
  const { context: videoManager } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  await bidi.send("browsingContext.navigate", { context: videoManager, url: `moz-extension://${host}/manager.html?q=type%3Avideo`, wait: "complete" });
  const videoTitles = await poll(
    () => bidi.evaluate(videoManager, `JSON.stringify([...document.querySelectorAll("[role=row] .title")].map((title) => title.textContent))`),
    (value) => value === JSON.stringify([VIDEO_PAGE.title]),
  );
  if (videoTitles === JSON.stringify([VIDEO_PAGE.title])) console.log("the manager finds the video with type:video");
  else problems.push(`expected type:video to list only ${VIDEO_PAGE.title}, found ${String(videoTitles)}`);
  const byline = await poll(
    () =>
      bidi.evaluate(
        videoManager,
        `(() => {
          const section = document.querySelector('section.pane[aria-label="Bookmark"] section[aria-label="Video"]');
          if (!section) {
            document.querySelector("[role=row]")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            return null;
          }
          return section.querySelector(".byline")?.textContent ?? null;
        })()`,
      ),
    (value) => typeof value === "string" && value.startsWith("Envenom · 3:57 · "),
  );
  if (typeof byline === "string" && byline.startsWith("Envenom · 3:57 · ")) console.log("the detail pane shows the video's byline");
  else problems.push(`expected the detail pane to show the video's channel and length, found ${String(byline)}`);
  for (const opened of [videoManager, videoTab]) await bidi.send("browsingContext.close", { context: opened });

  const repositoryUrl = `${pageUrl}${REPOSITORY_PATH.slice(1)}`;
  const repositoryTab = await saveThroughAction(bidi, window, repositoryUrl);
  const repositoryLine = await poll(
    () => bidi.evaluate(reader, `browser.extension.getViews({ type: "popup" })[0]?.document.querySelector("header .sub")?.textContent ?? null`),
    (value) => value === "Repository · ana-ferro/kiln · Python",
  );
  if (repositoryLine === "Repository · ana-ferro/kiln · Python") console.log("the popup shows the saved repository's details");
  else problems.push(`expected the popup to show "Repository · ana-ferro/kiln · Python", found ${JSON.stringify(repositoryLine)}`);
  await bidi.evaluate(window, `document.getElementById("customizationui-widget-panel").hidePopup()`);
  const repository = { type: "repository", owner: "ana-ferro", name: "kiln", description: "A pottery firing log for small studios", language: "Python", topics: ["pottery", "kiln", "self-hosted"], stars: 1342, forks: 57 };
  const repositories = await poll(
    async () => JSON.stringify((JSON.parse(String(await storedDetails())) as { type: string; countsReadAt?: unknown }[]).filter((details) => details.type === "repository").map(({ countsReadAt, ...rest }) => (typeof countsReadAt === "number" ? rest : { ...rest, countsReadAt }))),
    (value) => value === JSON.stringify([repository]),
  );
  if (repositories === JSON.stringify([repository])) console.log("stored the repository's details");
  else problems.push(`expected the repository's details ${JSON.stringify([repository])} with a read time, found ${String(repositories)}`);
  await checkPageText(bidi, reader, repositoryUrl, REPOSITORY_README);
  const { context: repositoryManager } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  await bidi.send("browsingContext.navigate", { context: repositoryManager, url: `moz-extension://${host}/manager.html?q=type%3Arepository`, wait: "complete" });
  const repositoryTitles = await poll(
    () => bidi.evaluate(repositoryManager, `JSON.stringify([...document.querySelectorAll("[role=row] .title")].map((title) => title.textContent))`),
    (value) => value === JSON.stringify([REPOSITORY_TITLE]),
  );
  if (repositoryTitles === JSON.stringify([REPOSITORY_TITLE])) console.log("the manager finds the repository with type:repository");
  else problems.push(`expected type:repository to list only ${REPOSITORY_TITLE}, found ${String(repositoryTitles)}`);
  const repositoryByline = await poll(
    () =>
      bidi.evaluate(
        repositoryManager,
        `(() => {
          const section = document.querySelector('section.pane[aria-label="Bookmark"] section[aria-label="Repository"]');
          if (!section) {
            document.querySelector("[role=row]")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            return null;
          }
          return section.querySelector(".byline")?.textContent ?? null;
        })()`,
      ),
    (value) => value === "ana-ferro/kiln · Python",
  );
  if (repositoryByline === "ana-ferro/kiln · Python") console.log("the detail pane shows the repository's name and language");
  else problems.push(`expected the detail pane to show "ana-ferro/kiln · Python", found ${String(repositoryByline)}`);
  for (const opened of [repositoryManager, repositoryTab]) await bidi.send("browsingContext.close", { context: opened });

  const snippetUrl = `${pageUrl}${SNIPPET_PATH.slice(1)}`;
  const snippetTab = await saveThroughAction(bidi, window, snippetUrl);
  const snippetLine = await poll(
    () => bidi.evaluate(reader, `browser.extension.getViews({ type: "popup" })[0]?.document.querySelector("header .sub")?.textContent ?? null`),
    (value) => value === "Snippet · 2 files · shell",
  );
  if (snippetLine === "Snippet · 2 files · shell") console.log("the popup shows the saved snippet's details");
  else problems.push(`expected the popup to show "Snippet · 2 files · shell", found ${JSON.stringify(snippetLine)}`);
  await bidi.evaluate(window, `document.getElementById("customizationui-widget-panel").hidePopup()`);
  const snippet = { type: "snippet", owner: "Tundra Works", files: [{ name: "build-decks.sh", language: "shell", lines: 7, bytes: 161, textLines: 7 }, { name: "todo.txt", lines: 4, bytes: 53, textLines: 4 }], visibility: "public", created: 1791444600000, updated: 1791547200000 };
  const snippets = await poll(
    async () => JSON.stringify((JSON.parse(String(await storedDetails())) as { type: string }[]).filter((details) => details.type === "snippet")),
    (value) => value === JSON.stringify([snippet]),
  );
  if (snippets === JSON.stringify([snippet])) console.log("stored the snippet's details");
  else problems.push(`expected the snippet's details ${JSON.stringify([snippet])}, found ${String(snippets)}`);
  await checkPageText(bidi, reader, snippetUrl, SNIPPET_TEXT);
  const { context: snippetManager } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  await bidi.send("browsingContext.navigate", { context: snippetManager, url: `moz-extension://${host}/manager.html?q=type%3Agist`, wait: "complete" });
  const snippetTitles = await poll(
    () => bidi.evaluate(snippetManager, `JSON.stringify([...document.querySelectorAll("[role=row] .title")].map((title) => title.textContent))`),
    (value) => value === JSON.stringify([SNIPPET_TITLE]),
  );
  if (snippetTitles === JSON.stringify([SNIPPET_TITLE])) console.log("the manager finds the snippet with type:gist");
  else problems.push(`expected type:gist to list only ${SNIPPET_TITLE}, found ${String(snippetTitles)}`);
  for (const opened of [snippetManager, snippetTab]) await bidi.send("browsingContext.close", { context: opened });

  const paperUrl = `${pageUrl}${PAPER_PATH.slice(1)}`;
  const paperTab = await saveThroughAction(bidi, window, paperUrl);
  const paperLine = await poll(
    () => bidi.evaluate(reader, `browser.extension.getViews({ type: "popup" })[0]?.document.querySelector("header .sub")?.textContent ?? null`),
    (value) => value === "Paper · Ferro et al. · 2026",
  );
  if (paperLine === "Paper · Ferro et al. · 2026") console.log("the popup shows the saved paper's details");
  else problems.push(`expected the popup to show "Paper · Ferro et al. · 2026", found ${JSON.stringify(paperLine)}`);
  await bidi.evaluate(window, `document.getElementById("customizationui-widget-panel").hidePopup()`);
  const paper = { type: "paper", title: "Lantern Networks: Sparse Attention for Low-Light Video", authors: ["Ferro, Ana", "Okafor, Dmitri", "Lindqvist, Maren", "Haddad, Yusuf"], venue: "arXiv", date: "2026-12-03", abstract: PAPER_ABSTRACT, arxiv: "4912.01234" };
  const papers = await poll(
    async () => JSON.stringify((JSON.parse(String(await storedDetails())) as { type: string }[]).filter((details) => details.type === "paper")),
    (value) => value === JSON.stringify([paper]),
  );
  if (papers === JSON.stringify([paper])) console.log("stored the paper's details");
  else problems.push(`expected the paper's details ${JSON.stringify([paper])}, found ${String(papers)}`);
  await checkPageText(bidi, reader, paperUrl, PAPER_ABSTRACT);
  const { context: paperManager } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  await bidi.send("browsingContext.navigate", { context: paperManager, url: `moz-extension://${host}/manager.html?q=type%3Apaper`, wait: "complete" });
  const paperTitles = await poll(
    () => bidi.evaluate(paperManager, `JSON.stringify([...document.querySelectorAll("[role=row] .title")].map((title) => title.textContent))`),
    (value) => value === JSON.stringify([PAPER_TITLE]),
  );
  if (paperTitles === JSON.stringify([PAPER_TITLE])) console.log("the manager finds the paper with type:paper");
  else problems.push(`expected type:paper to list only ${PAPER_TITLE}, found ${String(paperTitles)}`);
  const authors = "Ana Ferro, Dmitri Okafor, Maren Lindqvist, Yusuf Haddad";
  const paperAuthors = await poll(
    () =>
      bidi.evaluate(
        paperManager,
        `(() => {
          const section = document.querySelector('section.pane[aria-label="Bookmark"] section[aria-label="Paper"]');
          if (!section) {
            document.querySelector("[role=row]")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            return null;
          }
          return section.querySelector(".authors")?.textContent ?? null;
        })()`,
      ),
    (value) => value === authors,
  );
  if (paperAuthors === authors) console.log("the detail pane shows the paper's authors");
  else problems.push(`expected the detail pane to show "${authors}", found ${String(paperAuthors)}`);
  for (const opened of [paperManager, paperTab]) await bidi.send("browsingContext.close", { context: opened });

  const questionUrl = `${pageUrl}${QUESTION_PATH.slice(1)}`;
  const questionTab = await saveThroughAction(bidi, window, questionUrl);
  const questionLine = await poll(
    () => bidi.evaluate(reader, `browser.extension.getViews({ type: "popup" })[0]?.document.querySelector("header .sub")?.textContent ?? null`),
    (value) => value === "Question · 3 answers · accepted",
  );
  if (questionLine === "Question · 3 answers · accepted") console.log("the popup shows the saved question's details");
  else problems.push(`expected the popup to show "Question · 3 answers · accepted", found ${JSON.stringify(questionLine)}`);
  await bidi.evaluate(window, `document.getElementById("customizationui-widget-panel").hidePopup()`);
  const question = JSON.stringify([{ author: "Wren Holloway", answers: 3, score: 57, answer: { author: "Ivo Marsh", score: 88, accepted: true } }]);
  const questions = await poll(
    async () =>
      JSON.stringify(
        (JSON.parse(String(await storedDetails())) as { type: string; author?: string; answers?: number; score?: number; answer?: { author?: string; score?: number; accepted?: boolean } }[])
          .filter((details) => details.type === "question")
          .map(({ author, answers, score, answer }) => ({ author, answers, score, answer: { author: answer?.author, score: answer?.score, accepted: answer?.accepted } })),
      ),
    (value) => value === question,
  );
  if (questions === question) console.log("stored the question's details");
  else problems.push(`expected the question's details ${question}, found ${String(questions)}`);
  await checkPageText(bidi, reader, questionUrl, /def start_timer\(minutes\):\n {4}def ring\(\):/);
  const { context: questionManager } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  await bidi.send("browsingContext.navigate", { context: questionManager, url: `moz-extension://${host}/manager.html?q=type%3Aqa`, wait: "complete" });
  const questionTitles = await poll(
    () => bidi.evaluate(questionManager, `JSON.stringify([...document.querySelectorAll("[role=row] .title")].map((title) => title.textContent))`),
    (value) => value === JSON.stringify([QUESTION_TITLE]),
  );
  if (questionTitles === JSON.stringify([QUESTION_TITLE])) console.log("the manager finds the question with type:qa");
  else problems.push(`expected type:qa to list only ${QUESTION_TITLE}, found ${String(questionTitles)}`);
  const answerHeading = await poll(
    () =>
      bidi.evaluate(
        questionManager,
        `(() => {
          const section = document.querySelector('section.pane[aria-label="Bookmark"] section[aria-label="Question"]');
          if (!section) {
            document.querySelector("[role=row]")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            return null;
          }
          return [...section.querySelectorAll("h3")].map((heading) => heading.textContent).find((text) => text !== "Question") ?? null;
        })()`,
      ),
    (value) => value === "Accepted answer",
  );
  if (answerHeading === "Accepted answer") console.log("the detail pane names the question's accepted answer");
  else problems.push(`expected the detail pane to show "Accepted answer", found ${String(answerHeading)}`);
  for (const opened of [questionManager, questionTab]) await bidi.send("browsingContext.close", { context: opened });

  const threadUrl = `https://lobste.rs:${httpsPort}${THREAD_PATH}`;
  const threadTab = await saveThroughAction(bidi, window, threadUrl);
  const threadLine = await poll(
    () => bidi.evaluate(reader, `browser.extension.getViews({ type: "popup" })[0]?.document.querySelector("header .sub")?.textContent ?? null`),
    (value) => value === "Discussion · 2 comments",
  );
  if (threadLine === "Discussion · 2 comments") console.log("the popup shows the saved thread's details");
  else problems.push(`expected the popup to show "Discussion · 2 comments", found ${JSON.stringify(threadLine)}`);
  await bidi.evaluate(window, `document.getElementById("customizationui-widget-panel").hidePopup()`);
  const thread = JSON.stringify([{ author: "saltmarsh", comments: 2, score: 31, linkHost: "drift.example" }]);
  const threads = await poll(
    async () =>
      JSON.stringify(
        (JSON.parse(String(await storedDetails())) as { type: string; author?: string; comments?: number; score?: number; linkHost?: string }[])
          .filter((details) => details.type === "discussion")
          .map(({ author, comments, score, linkHost }) => ({ author, comments, score, linkHost })),
      ),
    (value) => value === thread,
  );
  if (threads === thread) console.log("stored the thread's details");
  else problems.push(`expected the thread's details ${thread}, found ${String(threads)}`);
  await checkPageText(bidi, reader, threadUrl, /\nWhere glass floats drift after a storm\nhttps:\/\/drift\.example\/notes\/kelpline-charts\n[^]*The survey team dropped numbered bottles off a ferry\./);
  const { context: threadManager } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  await bidi.send("browsingContext.navigate", { context: threadManager, url: `moz-extension://${host}/manager.html?q=type%3Athread`, wait: "complete" });
  const threadTitles = await poll(
    () => bidi.evaluate(threadManager, `JSON.stringify([...document.querySelectorAll("[role=row] .title")].map((title) => title.textContent))`),
    (value) => value === JSON.stringify([THREAD_TITLE]),
  );
  if (threadTitles === JSON.stringify([THREAD_TITLE])) console.log("the manager finds the thread with type:thread");
  else problems.push(`expected type:thread to list only ${THREAD_TITLE}, found ${String(threadTitles)}`);
  const linked = await poll(
    () =>
      bidi.evaluate(
        threadManager,
        `(() => {
          const section = document.querySelector('section.pane[aria-label="Bookmark"] section[aria-label="Discussion"]');
          if (!section) {
            document.querySelector("[role=row]")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            return null;
          }
          return [...section.querySelectorAll("p")].map((line) => line.textContent).find((text) => text.startsWith("Links to")) ?? null;
        })()`,
      ),
    (value) => value === "Links to drift.example",
  );
  if (linked === "Links to drift.example") console.log("the detail pane names the thread's linked host");
  else problems.push(`expected the detail pane to show "Links to drift.example", found ${String(linked)}`);
  for (const opened of [threadManager, threadTab]) await bidi.send("browsingContext.close", { context: opened });
}

async function checkWorks(bidi: Bidi, window: string, host: string, reader: string, httpsPort: number): Promise<void> {
  await bidi.evaluate(window, `document.getElementById("customizationui-widget-panel")?.hidePopup()`);
  const opened: string[] = [];
  for (const work of WORKS) {
    const address = new URL(work.address);
    address.port = String(httpsPort);
    opened.push(await saveThroughAction(bidi, window, address.href));
    const line = await poll(
      () => bidi.evaluate(reader, `browser.extension.getViews({ type: "popup" })[0]?.document.querySelector("header .sub")?.textContent ?? null`),
      (value) => value === work.line,
    );
    if (line === work.line) console.log(`the popup shows "${work.line}"`);
    else problems.push(`expected the popup to show "${work.line}", found ${JSON.stringify(line)}`);
    await bidi.evaluate(window, `document.getElementById("customizationui-widget-panel").hidePopup()`);
    const expected = JSON.stringify(work.details);
    const found = await poll(
      () =>
        bidi.evaluate(
          reader,
          `new Promise((resolve, reject) => {
            const request = indexedDB.open("bkmrk");
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
              const read = request.result.transaction("details").objectStore("details").getAll();
              read.onerror = () => reject(read.error);
              read.onsuccess = () => {
                request.result.close();
                const keys = ${JSON.stringify(Object.keys(work.details))};
                const row = read.result.find((row) => row.details.type === ${JSON.stringify(work.details.type)});
                resolve(row === undefined ? null : JSON.stringify(Object.fromEntries(keys.map((key) => [key, row.details[key]]))));
              };
            };
          })`,
          true,
        ),
      (value) => value === expected,
    );
    if (found === expected) console.log(`stored the ${work.details.type}'s details`);
    else problems.push(`expected the details ${expected}, found ${String(found)}`);
    await checkPageText(bidi, reader, address.href, work.text);
  }
  const { context: manager } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  for (const work of WORKS) {
    await bidi.send("browsingContext.navigate", { context: manager, url: `moz-extension://${host}/manager.html?q=${encodeURIComponent(work.query)}`, wait: "complete" });
    const titles = await poll(
      () => bidi.evaluate(manager, `JSON.stringify([...document.querySelectorAll("[role=row] .title")].map((title) => title.textContent))`),
      (value) => value === JSON.stringify([work.title]),
    );
    if (titles === JSON.stringify([work.title])) console.log(`the manager finds the ${work.details.type} with ${work.query}`);
    else problems.push(`expected ${work.query} to list only ${work.title}, found ${String(titles)}`);
  }
  for (const context of [manager, ...opened]) await bidi.send("browsingContext.close", { context });
}

async function checkPosts(bidi: Bidi, window: string, reader: string, httpsPort: number): Promise<void> {
  const popup = (script: string) => bidi.evaluate(reader, `(() => { const document = browser.extension.getViews({ type: "popup" })[0]?.document; return document ? ${script} : null; })()`);
  await bidi.evaluate(window, `document.getElementById("customizationui-widget-panel")?.hidePopup()`);
  const tabs = [await saveThroughAction(bidi, window, `https://x.com:${httpsPort}${POST_PATH}`)];
  const line = await poll(() => popup(`document.querySelector("header .sub")?.textContent ?? null`), (value) => value === "Post · @wren");
  if (line === "Post · @wren") console.log("the popup shows the saved post's author");
  else problems.push(`expected the popup to show "Post · @wren", found ${JSON.stringify(line)}`);
  await bidi.evaluate(window, `document.getElementById("customizationui-widget-panel").hidePopup()`);

  tabs.push(await saveThroughAction(bidi, window, `https://x.com:${httpsPort}/i/bookmarks`));
  const button = (label: string) => `[...document.querySelectorAll("button")].find((button) => button.textContent.trim() === ${JSON.stringify(label)})`;
  const primary = `document.querySelector("footer .btn.primary")`;
  const header = `[document.querySelector("header [role=status]")?.textContent ?? "", document.querySelector("header .sub")?.textContent ?? ""].join(" ")`;
  const offered = await poll(() => popup(`(() => { const button = ${button("Save posts")}; button?.click(); return button !== undefined; })()`), (value) => value === true);
  const saved =
    offered === true &&
    (await poll(() => popup(`(() => { const button = ${primary}; if (!button?.textContent.startsWith("Save 12 posts")) return false; button.click(); return true; })()`), (value) => value === true));
  const bar = saved === true ? await poll(() => popup(`(${header}).startsWith("Saved 12 posts") ? ${header} : null`), Boolean) : null;
  if (typeof bar === "string" && /^Saved 12 posts to X · \w{3} \d{1,2}$/.test(bar.trim())) console.log(`the popup saved the page's posts: ${bar.trim()}`);
  else problems.push(`expected the popup to offer and save the bookmarks page's 12 posts, found ${JSON.stringify(bar)}`);
  const posts = await bidi.evaluate(
    reader,
    `new Promise((resolve, reject) => {
      const request = indexedDB.open("bkmrk");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const read = request.result.transaction("details").objectStore("details").getAll();
        read.onerror = () => reject(read.error);
        read.onsuccess = () => {
          request.result.close();
          resolve(read.result.filter((row) => row.details.type === "post").length);
        };
      };
    })`,
    true,
  );
  if (posts === 13) console.log("stored the saved posts' details");
  else problems.push(`expected 13 posts in the details table, found ${JSON.stringify(posts)}`);
  await bidi.evaluate(window, `document.getElementById("customizationui-widget-panel")?.hidePopup()`);

  const kept = `https://murmur.example:${httpsPort}/kept`;
  const teaching = await saveThroughAction(bidi, window, kept);
  tabs.push(teaching);
  const asked = await poll(() => popup(`(() => { const button = ${button("Pick a post")}; button?.click(); return button !== undefined; })()`), (value) => value === true);
  const started =
    asked === true && (await poll(() => popup(`(() => { const button = ${primary}; if (!button?.textContent.startsWith("Start")) return false; button.click(); return true; })()`), (value) => value === true));
  const waiting = started === true ? await poll(() => popup(`(${header}).trim()`), (value) => value === "Click a post on murmur.example") : null;
  if (waiting === "Click a post on murmur.example") console.log("the popup shows the pick it started");
  else problems.push(`expected the popup to show the pick it started, found ${JSON.stringify(waiting)}`);
  await bidi.evaluate(window, `document.getElementById("customizationui-widget-panel")?.hidePopup()`);
  const prompt = await poll(async () => JSON.stringify((await pageBar(bidi, teaching)) ?? null), (value) => value === JSON.stringify({ line: "bkmrk · click a post · Esc to cancel", buttons: 0 }));
  if (prompt === JSON.stringify({ line: "bkmrk · click a post · Esc to cancel", buttons: 0 })) console.log("the picker shows a status line without buttons on the page");
  else problems.push(`expected the picker's status line on the page, found ${prompt}`);
  await pointerClick(bidi, teaching, 'a[href="/u/cleo/m/7300134"]');
  const chosen = await poll(async () => (await pageBar(bidi, teaching))?.line ?? null, (value) => value === "bkmrk · 8 selected · click the toolbar button to save");
  const stayed = await bidi.evaluate(teaching, "location.href");
  if (chosen === "bkmrk · 8 selected · click the toolbar button to save" && stayed === kept) console.log("a click on a post's link chooses the 8 posts built like it and opens nothing");
  else problems.push(`expected the click to choose 8 posts and stay at ${kept}, found ${JSON.stringify([chosen, stayed])}`);
  await runAction(bidi, window);
  const shown = await poll(() => popup(`(${header}).trim()`), (value) => value === "8 like this on murmur.example");
  if (shown === "8 like this on murmur.example") console.log("the popup shows the pick's 8 posts");
  else problems.push(`expected the popup to show the pick's 8 posts, found ${JSON.stringify(shown)}`);
  await poll(() => popup(`(() => { const button = ${primary}; if (!button?.textContent.startsWith("Save 8 posts")) return false; button.click(); return true; })()`), (value) => value === true);
  const result = await poll(() => popup(`(${header}).trim()`), (value) => typeof value === "string" && value.startsWith("Saved 8 posts"));
  const gone = await poll(async () => (await pageBar(bidi, teaching)) === undefined, Boolean);
  if (typeof result === "string" && /^Saved 8 posts to murmur\.example · \w{3} \d{1,2}$/.test(result) && gone === true) console.log(`the popup saved the picked posts: ${result}`);
  else problems.push(`expected the popup to say it saved 8 posts and the page's line to go, found ${JSON.stringify([result, gone])}`);
  await bidi.evaluate(window, `document.getElementById("customizationui-widget-panel")?.hidePopup()`);
  const taught = await bidi.evaluate(
    reader,
    `new Promise((resolve, reject) => {
      const request = indexedDB.open("bkmrk");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const transaction = request.result.transaction(["details", "patterns"]);
        const details = transaction.objectStore("details").getAll();
        const hosts = transaction.objectStore("patterns").getAllKeys();
        transaction.onerror = () => reject(transaction.error);
        transaction.oncomplete = () => {
          request.result.close();
          resolve(JSON.stringify([details.result.filter((row) => row.details.type === "post").length, hosts.result]));
        };
      };
    })`,
    true,
  );
  if (taught === JSON.stringify([21, ["murmur.example"]])) console.log("stored the picked posts' details and the pattern for murmur.example");
  else problems.push(`expected 21 posts in the details table and a pattern for murmur.example, found ${String(taught)}`);
  for (const tab of tabs) await bidi.send("browsingContext.close", { context: tab });
}

async function checkPostMarkdown(bidi: Bidi, window: string, host: string): Promise<void> {
  const { context } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  await bidi.send("browsingContext.navigate", { context, url: `moz-extension://${host}/manager.html?q=user2`, wait: "complete" });
  await bidi.send("browsingContext.activate", { context });
  const selector = 'section.pane[aria-label="Bookmark"] button[aria-haspopup="menu"][aria-label="More"]';
  const copy = 'section.pane[aria-label="Bookmark"] .verbs button[aria-keyshortcuts="C"]';
  const shown = await poll(
    () =>
      bidi.evaluate(
        context,
        `(() => {
          if (document.querySelector(${JSON.stringify(selector)}) === null) {
            document.querySelector("[role=row]")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            return false;
          }
          return true;
        })()`,
      ),
    (value) => value === true,
  );
  if (shown !== true) {
    problems.push("the manager shows no detail pane for the saved post of @user2");
    await bidi.send("browsingContext.close", { context });
    return;
  }
  // A pointer click is a user gesture, which the clipboard requires.
  await pointerClick(bidi, context, copy);
  const bar = String(await poll(() => bidi.evaluate(context, `document.querySelector(".toast .toast-text")?.textContent ?? ""`), (text) => String(text).startsWith("Copied “")));
  const markdown = String(await bidi.evaluate(window, "navigator.clipboard.readText()", true));
  const parts = ["**User 2** (`@user2`) · ", "\n\n```text\nBookmarked post 2\nsecond line\n```\n\n> Quoting **NASA** (`@nasa`)\n>\n> ```text\n> Look up tonight\n> ```\n"];
  if (/^Copied “.+” · about [\d,]+ tokens?$/.test(bar) && parts.every((part) => markdown.includes(part))) console.log("Copy copied the saved post's author, text, and quoted post as Markdown");
  else problems.push(`expected Copy to copy the post of @user2 with its text and quoted post, found ${JSON.stringify(bar)} and ${JSON.stringify(markdown.slice(0, 400))}`);
  await bidi.send("browsingContext.close", { context });
}

interface SerializedNode {
  type: string;
  sharedId?: string;
  value?: { localName?: string; nodeValue?: string; attributes?: Record<string, string>; children?: SerializedNode[]; shadowRoot?: SerializedNode | null };
}

/** The status line in tab `context` and its button count, read through BiDi's serialization of closed shadow roots, which no page script can reach. */
async function pageBar(bidi: Bidi, context: string): Promise<{ line: string; buttons: number } | undefined> {
  const response = await bidi.send<{ type: string; result?: SerializedNode }>("script.evaluate", {
    expression: `[...document.documentElement.children].find((child) => child.localName === "div") ?? null`,
    target: { context },
    awaitPromise: false,
    serializationOptions: { maxDomDepth: 8, includeShadowTree: "all" },
  });
  const text = (node: SerializedNode): string => (node.type === "node" && node.value?.nodeValue !== undefined ? node.value.nodeValue : (node.value?.children ?? []).map(text).join(""));
  let line: string | undefined;
  let buttons = 0;
  const visit = (node: SerializedNode) => {
    const value = node.value;
    if (value?.localName === "div" && value.attributes?.["class"] === "bar") line = text(node);
    if (value?.localName === "button") buttons++;
    if (value?.shadowRoot) visit(value.shadowRoot);
    for (const child of value?.children ?? []) visit(child);
  };
  if (response.result !== undefined) visit(response.result);
  return line === undefined ? undefined : { line, buttons };
}

async function runAction(bidi: Bidi, window: string): Promise<void> {
  await bidi.evaluate(
    window,
    `(() => {
      const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      ExtensionParent.apiManager.global.browserActionFor(WebExtensionPolicy.getByID(${JSON.stringify(ADDON_ID)}).extension).triggerAction(window);
    })()`,
  );
}

async function pointerClick(bidi: Bidi, context: string, selector: string): Promise<void> {
  // A pointer action reaches only what its scrolling container shows, so the element scrolls to the middle first.
  const box = JSON.parse(
    String(await bidi.evaluate(context, `(() => { const element = document.querySelector(${JSON.stringify(selector)}); element.scrollIntoView({ block: "center" }); return JSON.stringify(element.getBoundingClientRect()); })()`)),
  ) as { x: number; y: number; width: number; height: number };
  await bidi.send("input.performActions", {
    context,
    actions: [
      {
        type: "pointer",
        id: "mouse",
        actions: [
          { type: "pointerMove", x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) },
          { type: "pointerDown", button: 0 },
          { type: "pointerUp", button: 0 },
        ],
      },
    ],
  });
}

async function checkSaveTabs(bidi: Bidi, manager: string, reader: string, pageUrl: string): Promise<void> {
  const address = `${pageUrl}from-a-tab`;
  const run = async (expression: string) => JSON.parse(String(await bidi.evaluate(reader, `(async () => JSON.stringify(await (${expression})))()`, true))) as { ok: boolean; result?: { id?: string; status?: string }; error?: string };
  const created = await run(
    `browser.runtime.sendMessage(${JSON.stringify({ type: "ruleCreate", name: "Tabs in Firefox", code: `export default (b) => ({ addTags: [b.text.includes("quixotically") ? "tab-with-text" : "tab-without-text"] })`, permissions: [] })})`,
  );
  const rule = created.result?.id;
  const trigger = (enabled: boolean) =>
    run(`new Promise((resolve) => {
      const port = browser.runtime.connect({ name: "rule-edit" });
      port.onMessage.addListener((reply) => { port.disconnect(); resolve(reply); });
      port.postMessage(${JSON.stringify({ type: "trigger", id: rule, trigger: { type: "save" }, enabled, seq: 1 })});
    })`);
  if ((await trigger(true)).result?.status !== "saved") problems.push("the save rule for Save all tabs wasn't turned on");
  const { context } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab", background: true, referenceContext: manager });
  await bidi.send("browsingContext.navigate", { context, url: address, wait: "complete" });
  await bidi.send("browsingContext.activate", { context: manager });
  await bidi.evaluate(manager, `[...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Save tabs")?.click()`);
  if ((await poll(() => bidi.evaluate(manager, `document.querySelector("dialog[open] .primary") !== null`))) !== true) {
    problems.push("Save all tabs shows no confirmation");
    return;
  }
  await pointerClick(bidi, manager, `dialog[open] [role="switch"]`);
  if ((await poll(() => bidi.evaluate(manager, `document.querySelector('dialog[open] [role="switch"]')?.checked === true`))) !== true) problems.push("Save all tabs' With page text didn't turn on");
  await pointerClick(bidi, manager, "dialog[open] .primary");
  const bar = await poll(
    () => bidi.evaluate(manager, `document.querySelector(".toast .toast-text")?.textContent ?? ""`),
    (text) => typeof text === "string" && /(Text from|No page text|^No new|^Couldn|^bkmrk)/.test(text),
  );
  const rows = await waitForBookmarks(bidi, reader, (found) => found.some((row) => row.address === address));
  const bookmark = rows.find((row) => row.address === address && !row.deleted);
  if (typeof bar === "string" && /^Saved .*Text from 1 tab$/.test(bar) && bookmark !== undefined) console.log(`Save all tabs saved the new tab with its page text: ${bar}`);
  else problems.push(`Save all tabs didn't save ${address} with its text; the bar says ${JSON.stringify(bar)}`);
  const read = async () =>
    JSON.parse(
      String(
        await bidi.evaluate(
          reader,
          `new Promise((resolve, reject) => {
            const request = indexedDB.open("bkmrk");
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
              const tx = request.result.transaction(["bookmarks", "log", "images"]);
              const all = tx.objectStore("bookmarks").getAll();
              all.onerror = () => reject(all.error);
              all.onsuccess = () => {
                const bookmark = all.result.find((row) => row.address === ${JSON.stringify(address)} && !row.deleted);
                const image = tx.objectStore("images").get(bookmark?.id ?? "");
                image.onerror = () => reject(image.error);
                image.onsuccess = () => {
                  const icon = image.result?.icon !== undefined;
                  if (bookmark?.stamps.text === undefined) {
                    request.result.close();
                    return resolve(JSON.stringify({ text: null, icon }));
                  }
                  const entry = tx.objectStore("log").get(bookmark.stamps.text);
                  entry.onerror = () => reject(entry.error);
                  entry.onsuccess = () => {
                    request.result.close();
                    resolve(JSON.stringify({ text: entry.result.op.set.text, icon }));
                  };
                };
              };
            };
          })`,
          true,
        ),
      ),
    ) as { text: string | null; icon: boolean };
  const stored = (await poll(read, (value) => (value as Awaited<ReturnType<typeof read>>).text === SAVED_PAGE.text && (value as Awaited<ReturnType<typeof read>>).icon)) as Awaited<ReturnType<typeof read>>;
  if (stored.text === SAVED_PAGE.text && stored.icon) console.log("the tab's bookmark has the page's text and icon");
  else problems.push(`expected the tab's bookmark to have the page's text and icon, found ${JSON.stringify(stored)}`);
  const tags = await poll(async () => (await storedBookmarks(bidi, reader)).find((row) => row.address === address && !row.deleted)?.tags, (value) => Array.isArray(value) && value.length > 0);
  if (JSON.stringify(tags) === JSON.stringify(["tab-with-text"])) console.log("a save rule tagged the tab's bookmark from its page text after the read");
  else problems.push(`expected a save rule to tag the tab's bookmark "tab-with-text", found ${JSON.stringify(tags)}`);
  await trigger(false);
  const held = await poll(() => bidi.evaluate(reader, `browser.permissions.contains({ permissions: ["tabs"] })`, true), (value) => value === false);
  if (held === false) console.log("the add-on gave up the tabs permission after the save");
  else problems.push("the add-on keeps the tabs permission after Save all tabs");
  const sites = await poll(() => bidi.evaluate(reader, `browser.permissions.contains(${JSON.stringify(SITE_ACCESS)})`, true), (value) => value === false);
  if (sites === false) console.log("the add-on gave up access to all sites after the save read its tab");
  else problems.push("the add-on keeps access to all sites after Save all tabs with page text");
  await bidi.send("browsingContext.close", { context });
}

async function checkFrameMenu(bidi: Bidi, window: string, reader: string, pageUrl: string): Promise<void> {
  const { context } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  const framed = `${pageUrl}framed`;
  await bidi.send("browsingContext.navigate", { context, url: framed, wait: "complete" });
  await bidi.send("browsingContext.activate", { context });
  if (!(await chooseFromMenu(bidi, window, context, "#frame", "Save page to bkmrk"))) problems.push("a frame's context menu has no Save page to bkmrk");
  const rows = await waitForBookmarks(bidi, reader, (found) => found.some((row) => row.address === framed));
  const page = rows.find((row) => row.address === framed);
  if (page?.title === FRAMED_PAGE.title && !rows.some((row) => row.address === `${pageUrl}frame`)) console.log("saved the tab's page from the context menu of a frame in it");
  else problems.push(`expected the framed page saved from its frame's menu, found ${JSON.stringify(page)}`);
  await bidi.send("browsingContext.close", { context });
}

/**
 * Grants the tabs permission as Firefox does after its prompt
 * (`ExtensionPermissions.add`, which fires `permissions.onAdded`): a newer save
 * replaces a waiting one, and a save waiting when the event page stops runs
 * when the grant starts it again.
 */
async function checkTabGrants(bidi: Bidi, window: string, reader: string, pageUrl: string): Promise<void> {
  const run = async (expression: string) => JSON.parse(String(await bidi.evaluate(reader, `(async () => JSON.stringify(await (${expression})))()`, true))) as unknown;
  const grant = () =>
    bidi.evaluate(
      window,
      `(async () => {
        const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
        await ExtensionPermissions.add(${JSON.stringify(ADDON_ID)}, { permissions: ["tabs"], origins: [] }, WebExtensionPolicy.getByID(${JSON.stringify(ADDON_ID)}).extension);
        return true;
      })()`,
      true,
    );
  const held = () => run(`browser.permissions.contains({ permissions: ["tabs"] })`);
  const released = async (after: string) => {
    if ((await poll(held, (value) => value === false)) === false) console.log(`the add-on gave up the tabs permission after ${after}`);
    else problems.push(`the add-on keeps the tabs permission after ${after}`);
  };
  const collections = async () => ((await run(`browser.runtime.sendMessage({ type: "collections" }).then(({ result }) => result.collections.map((collection) => collection.name))`)) as string[]) ?? [];
  const windowId = (await run(`browser.tabs.getCurrent().then((tab) => tab.windowId)`)) as number;
  const openTab = async (path: string) => {
    const { context } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab", background: true, referenceContext: reader });
    await bidi.send("browsingContext.navigate", { context, url: `${pageUrl}${path}`, wait: "complete" });
    return context;
  };
  const waiting = (job: string) =>
    poll(
      () =>
        run(`new Promise((resolve, reject) => {
          const open = indexedDB.open("bkmrk");
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const read = open.result.transaction("meta").objectStore("meta").get("tabSave");
            read.onsuccess = () => { open.result.close(); resolve(read.result?.value?.job === ${JSON.stringify(job)} && read.result.value.state === "waiting"); };
          };
        })`),
      (value) => value === true,
    );

  const first = await openTab("replaced-tab");
  await run(`(globalThis.alpha = browser.runtime.sendMessage({ type: "saveTabs", window: ${windowId}, job: "alpha", collection: "Alpha" }), true)`);
  await waiting("alpha");
  await run(`(globalThis.beta = browser.runtime.sendMessage({ type: "saveTabs", window: ${windowId}, job: "beta", collection: "Beta" }), true)`);
  const alpha = await run(`globalThis.alpha`);
  await waiting("beta");
  await grant();
  const beta = await run(`globalThis.beta`);
  const names = await collections();
  if (JSON.stringify(alpha) === JSON.stringify({ ok: true, result: { status: "replaced" } }) && (beta as { result?: { status?: string } }).result?.status === "saved" && names.includes("Beta") && !names.includes("Alpha")) {
    console.log("one grant ran only the newer of two waiting tab saves");
  } else problems.push(`expected only the newer tab save to run on the grant; the older replied ${JSON.stringify(alpha)}, the newer ${JSON.stringify(beta)}, collections ${JSON.stringify(names)}`);
  await released("the newer save");
  await bidi.send("browsingContext.close", { context: first });

  const second = await openTab("stopped-tab");
  await bidi.send("browsingContext.activate", { context: second });
  await run(`(globalThis.gamma = browser.runtime.sendMessage({ type: "saveTabs", window: ${windowId}, job: "gamma", collection: "Gamma" }).catch(() => "lost"), true)`);
  await waiting("gamma");
  await stopBackground(bidi, window);
  await grant();
  const saved = await poll(async () => (await collections()).includes("Gamma"));
  if (saved === true) console.log("a tab save waiting when the event page stopped ran on the grant");
  else problems.push("the tab save waiting when the event page stopped didn't run on the grant");
  const tab = (await run(`browser.tabs.query({ active: true, windowId: ${windowId} }).then(([tab]) => tab.id)`)) as number;
  if ((await poll(() => run(`browser.action.getBadgeText({ tabId: ${tab} })`), (text) => text === "✓")) !== "✓") problems.push("the toolbar button shows no saved badge after a tab save no page waited for");
  await released("the save after the stop");
  await bidi.send("browsingContext.close", { context: second });
  await bidi.send("browsingContext.activate", { context: reader });
}

async function testedNow(send: (message: unknown) => Promise<Record<string, unknown>>, rule: unknown): Promise<{ digest: string; token: string }> {
  const { rule: stored } = (await send({ type: "rule", id: rule })) as { rule: { digest: string } | null };
  const { token } = (await send({ type: "ruleScope", view: { type: "all" } })) as { token: string };
  return { digest: stored?.digest ?? "", token };
}

const slowRule = (ms: number) => `export default () => { const end = Date.now() + ${ms}; while (Date.now() < end) {} return { addTags: ["slow"] }; }`;

async function checkStops(
  bidi: Bidi,
  host: string,
  reader: string,
  send: (message: unknown) => Promise<Record<string, unknown>>,
  table: (name: string) => Promise<Record<string, unknown>[]>,
  check: (what: string, actual: unknown, expected: unknown) => void,
): Promise<void> {
  for (let i = 0; i < 200; i++) await send({ type: "save", address: `https://example.com/${i}`, title: `${i}` });
  const ids = (await table("bookmarks")).filter((row) => String(row.address).startsWith("https://example.com/")).map((row) => row.id as string);
  check("saved 200 bookmarks to run rules on", ids.length, 200);
  const { id: slow } = await send({ type: "ruleCreate", name: "Slow", code: slowRule(100), permissions: [] });
  const jobs = async () => (await send({ type: "ruleJobs" })).jobs;
  const start = (context: string, name: string, message: unknown) =>
    bidi.evaluate(context, `void ((globalThis.replies ??= {})[${JSON.stringify(name)}] = browser.runtime.sendMessage(${JSON.stringify(message)}))`);
  const replyOf = async (name: string) => JSON.parse(String(await bidi.evaluate(reader, `globalThis.replies[${JSON.stringify(name)}].then((reply) => JSON.stringify(reply))`, true))) as { ok: boolean; result?: Record<string, unknown> };
  const logBefore = (await table("log")).length;

  await start(reader, "apply", { type: "ruleApply", rule: slow, ids, job: "slow-apply", tested: await testedNow(send, slow) });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const canceled = performance.now();
  check("ruleCancel cancels a running apply", await send({ type: "ruleCancel", job: "slow-apply" }), { canceled: true });
  check("the canceled apply stops", (await replyOf("apply")).result, { status: "stopped", reason: "canceled", message: "The run was canceled" });
  check("the canceled apply stops within 2,000 ms", performance.now() - canceled < 2000, true);

  const { context: holder } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  await bidi.send("browsingContext.navigate", { context: holder, url: `moz-extension://${host}/manager.html`, wait: "complete" });
  await bidi.evaluate(holder, `void (globalThis.held = browser.runtime.connect({ name: "rule-job" })).postMessage({ job: "held-apply" })`);
  await start(reader, "held", { type: "ruleApply", rule: slow, ids, job: "held-apply", tested: await testedNow(send, slow) });
  check("the held apply runs", await poll(jobs, (value) => JSON.stringify(value) === '["held-apply"]'), ["held-apply"]);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await settle(bidi, holder);
  const closed = performance.now();
  await bidi.send("browsingContext.close", { context: holder });
  check("closing the tab that holds an apply's job cancels the apply", await poll(jobs, (value) => JSON.stringify(value) === "[]"), []);
  check("the held apply stops within 2,000 ms", performance.now() - closed < 2000, true);
  check("the held apply's reply says it was canceled", (await replyOf("held")).result, { status: "stopped", reason: "canceled", message: "The run was canceled" });
  check("the canceled applies write nothing", (await table("log")).length, logBefore);

  const inc53 = await readFile(path.resolve(import.meta.dirname, "../../../packages/rules/hostile/inc53.js"), "utf8");
  const hangStarted = performance.now();
  const dry = await send({ type: "ruleDryRun", source: inc53, permissions: [], ids });
  check("a rule that hangs on every bookmark stops after three timeouts in a row", [dry.stopped, (dry.results as unknown[]).length, dry.next], [
    { reason: "timeouts", message: "The rule timed out on 3 bookmarks in a row, so bkmrk stopped it" },
    3,
    3,
  ]);
  const { id: hang } = await send({ type: "ruleCreate", name: "Hang", code: inc53, permissions: [] });
  const hung = await send({ type: "ruleApply", rule: hang, ids, tested: await testedNow(send, hang) });
  check("its apply stops after three timeouts in a row", hung.status === "stopped" && hung.reason, "timeouts");
  check(`both stop within ${2 * 3 * HARD_LIMIT_BOUND_MS} ms`, performance.now() - hangStarted < 2 * 3 * HARD_LIMIT_BOUND_MS, true);
  check("the stopped apply writes nothing beyond its rule", (await table("log")).length, logBefore + 1);

  await start(reader, "long", { type: "ruleApply", rule: slow, ids, job: "long-apply", tested: await testedNow(send, slow) });
  await poll(jobs, (value) => JSON.stringify(value) === '["long-apply"]');
  await new Promise((resolve) => setTimeout(resolve, 1000));
  let slowest = 0;
  for (let i = 0; i < 3; i++) {
    const started = performance.now();
    const short = await send({ type: "ruleDryRun", source: "export default () => ({ addTags: ['quick'] })", permissions: [], ids: ids.slice(i, i + 1) });
    slowest = Math.max(slowest, performance.now() - started);
    check("a one-bookmark dry run runs while a long apply runs", (short.results as { result: { ok: boolean } }[])[0]?.result.ok, true);
  }
  check("each finishes within 2,000 ms", slowest < 2000, true);
  check("the long apply still runs", await jobs(), ["long-apply"]);
  await send({ type: "ruleCancel", job: "long-apply" });
  check("then stops when canceled", (await replyOf("long")).result?.status, "stopped");
}

async function checkTransfer(bidi: Bidi, window: string, host: string, reader: string, downloads: string): Promise<void> {
  const { context } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  await bidi.send("browsingContext.navigate", { context, url: `moz-extension://${host}/manager.html?view=settings&section=import-export`, wait: "complete" });
  const text = (selector: string) => bidi.evaluate(context, `document.querySelector(${JSON.stringify(selector)})?.textContent?.replace(/\\s+/g, " ").trim() ?? ""`);
  const click = (label: string) =>
    bidi.evaluate(context, `(() => { const button = [...document.querySelectorAll("button")].find((element) => element.textContent?.trim() === ${JSON.stringify(label)}); button?.click(); return button !== undefined; })()`);
  const importStatus = () => text("[aria-labelledby=import-heading] [role=status]:not(.done), [aria-labelledby=import-heading] .done .headline");
  const preview = () =>
    bidi.evaluate(
      context,
      `[[...document.querySelectorAll("[aria-label='What the import does'] > div")].map((row) => row.querySelector("dt").textContent.trim() + ": " + row.querySelector("dd").textContent.replace(/\\s+/g, " ").trim()).join("; "), ...[...document.querySelectorAll("[aria-labelledby=import-heading] .notes p")].map((line) => line.textContent.replace(/\\s+/g, " ").trim())].join(" | ")`,
    );
  const bar = () => text(".toast .toast-text");

  if ((await poll(() => bidi.evaluate(context, `document.querySelector("input[type=file]") !== null`))) !== true) {
    problems.push("Import and export has no file input");
    return;
  }
  const file = path.join(downloads, "..", IMPORT_FILE.name);
  await writeFile(file, IMPORT_FILE.html);
  const input = await bidi.send<{ result: { sharedId: string } }>("script.evaluate", { expression: `document.querySelector("input[type=file]")`, target: { context }, awaitPromise: false, resultOwnership: "root" });
  await bidi.send("input.setFiles", { context, element: { sharedId: input.result.sharedId }, files: [file] });
  const counts = await poll(preview, (value) => String(value).startsWith("New"));
  const expectedCounts = "New: 2; Updated with tags, collections, or a star: 0; Already saved: 0; Skipped, not web pages: 1 | Creates 1 collection and 2 tags. Bookmarks you already have keep their titles and notes.";
  if (counts === expectedCounts) console.log("the import preview counts the chosen file");
  else problems.push(`expected the import preview ${JSON.stringify(expectedCounts)}, found ${JSON.stringify(counts)}`);
  await click("Import 2 bookmarks");
  const done = await poll(importStatus, (value) => value === "Imported 2 new bookmarks");
  if (done !== "Imported 2 new bookmarks") problems.push(`expected the import to finish, found ${JSON.stringify(done)}`);
  const said = await poll(bar, (value) => value === "Imported 2 bookmarks from a bookmark file");
  if (said !== "Imported 2 bookmarks from a bookmark file") problems.push(`expected the bar to name the import, found ${JSON.stringify(said)}`);
  const imported = (await storedBookmarks(bidi, reader)).filter((row) => row.address.startsWith("https://smoke-"));
  const shape = imported.map(({ address, title, tags, collections, deleted }) => ({ address, title, tags, collections: collections.length, deleted })).sort((a, b) => (a.address < b.address ? -1 : 1));
  const expectedShape = [
    { address: "https://smoke-one.example.com/", title: "Smoke one", tags: ["firefox", "smoke"], collections: 1, deleted: false },
    { address: "https://smoke-two.example.com/", title: "Smoke two", tags: [], collections: 1, deleted: false },
  ];
  if (JSON.stringify(shape) === JSON.stringify(expectedShape)) console.log("imported the chosen bookmark file into IndexedDB");
  else problems.push(`expected the imported bookmarks ${JSON.stringify(expectedShape)}, found ${JSON.stringify(shape)}`);
  const send = async (message: unknown) => JSON.parse(String(await bidi.evaluate(context, `browser.runtime.sendMessage(${JSON.stringify(message)}).then((reply) => JSON.stringify(reply.result))`, true))) as Record<string, unknown>;
  const smokeOne = imported.find((row) => row.address === "https://smoke-one.example.com/")?.id;
  const live = (await storedBookmarks(bidi, reader)).filter((row) => !row.deleted && !row.archived).length;
  const searched = await send({ type: "search", query: "smoke one" });
  const counted = await send({ type: "counts" });
  const folder = (counted["collections"] as [string, number][] | undefined)?.find(([id]) => id === imported[0]?.collections[0])?.[1];
  const indexed = { found: (searched["ids"] as string[] | undefined)?.includes(smokeOne ?? ""), all: counted["all"], folder };
  if (JSON.stringify(indexed) === JSON.stringify({ found: true, all: live, folder: 2 })) console.log("the search engine finds an imported bookmark and counts the import and its folder");
  else problems.push(`expected the engine to find and count the imported bookmarks, found ${JSON.stringify(indexed)} with ${live} live bookmarks`);

  await click("JSON");
  const exported = await poll(() => text("[aria-labelledby=export-heading] [role=status]"), (value) => String(value).startsWith("Saved "));
  const name = /^Saved (bkmrk-\d{4}-\d{2}-\d{2}\.json) /.exec(String(exported))?.[1];
  if (name === undefined) {
    problems.push(`expected the export to finish, found ${JSON.stringify(exported)}`);
  } else {
    const saved = await poll(async () => downloaded(downloads, name));
    const json = saved === true ? (JSON.parse(await readFile(path.join(downloads, name), "utf8")) as { format: string; version: number; bookmarks: { address: string }[]; searches?: { name: string }[] }) : undefined;
    if (json?.format === "bkmrk" && json.bookmarks.some((bookmark) => bookmark.address === "https://smoke-one.example.com/")) console.log(`downloaded the JSON export as ${name}`);
    else problems.push(`expected a JSON export holding the imported bookmarks in ${downloads}, found ${JSON.stringify(await readdir(downloads))}`);
    if (json?.version === 2 && json.searches?.some((search) => search.name === "Firefox filter") === true) console.log("the JSON export is version 2 and holds the saved search");
    else if (json !== undefined) problems.push(`expected a version 2 JSON export holding the saved search Firefox filter, found version ${json.version} with ${JSON.stringify(json.searches)}`);
  }

  await bidi.evaluate(
    window,
    `PlacesUtils.bookmarks.insert({ parentGuid: PlacesUtils.bookmarks.toolbarGuid, url: ${JSON.stringify(BROWSER_BOOKMARK.url)}, title: ${JSON.stringify(BROWSER_BOOKMARK.title)} }).then(() => true)`,
    true,
  );
  await bidi.send("browsingContext.activate", { context });
  await click("Import another");
  const box = JSON.parse(
    String(
      await poll(
        () => bidi.evaluate(context, `JSON.stringify([...document.querySelectorAll("button")].find((element) => element.textContent?.trim() === "Import from this browser")?.getBoundingClientRect() ?? null)`),
        (value) => value !== "null",
      ),
    ),
  ) as { x: number; y: number; width: number; height: number } | null;
  if (box === null) {
    problems.push("Import and export has no Import from this browser button after Import another");
    return;
  }
  await bidi.send("input.performActions", {
    context,
    actions: [
      {
        type: "pointer",
        id: "mouse",
        actions: [
          { type: "pointerMove", x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) },
          { type: "pointerDown", button: 0 },
          { type: "pointerUp", button: 0 },
        ],
      },
    ],
  });
  const browserCounts = await poll(preview, (value) => String(value).startsWith("New"));
  if (!String(browserCounts).startsWith("New")) {
    problems.push(`expected a preview of the browser's bookmarks, found ${JSON.stringify(await importStatus())} ${JSON.stringify(await text("[role=alert]"))}`);
    return;
  }
  const label = String(await bidi.evaluate(context, `[...document.querySelectorAll("button")].map((button) => button.textContent?.trim()).find((value) => /^Import \\d+ bookmarks?$/.test(value ?? "")) ?? ""`));
  await click(label);
  await poll(importStatus, (value) => String(value).startsWith("Imported"));
  const found = (await storedBookmarks(bidi, reader)).find((row) => row.address === BROWSER_BOOKMARK.url && !row.deleted);
  if (found?.title === BROWSER_BOOKMARK.title && found.collections.length === 0) console.log("imported a bookmark from Firefox's toolbar at the top level");
  else problems.push(`expected ${BROWSER_BOOKMARK.url} imported from the browser, found ${JSON.stringify(found)}`);
  const kept = await bidi.evaluate(context, `browser.permissions.contains({ permissions: ["bookmarks"] })`, true);
  if (kept === false) console.log("removed the bookmarks permission after reading the browser's bookmarks");
  else problems.push(`expected the extension to give up the bookmarks permission, found ${JSON.stringify(kept)}`);
}

const DROP_COLLECTION = "Firefox drop";

/**
 * Sorts the list, then drags a row over a collection. Firefox's remote agent
 * ends a drag without a `drop` event, so the check stops at the collection
 * showing as the drop target.
 */
async function checkSortAndDrag(bidi: Bidi, host: string, reader: string): Promise<void> {
  const created = JSON.parse(
    String(await bidi.evaluate(reader, `browser.runtime.sendMessage({ type: "createCollection", name: ${JSON.stringify(DROP_COLLECTION)}, parent: null }).then((reply) => JSON.stringify(reply.result))`, true)),
  ) as { collection?: { id: string } };
  const id = created.collection?.id;
  if (id === undefined) {
    problems.push(`expected to create the collection ${DROP_COLLECTION}, found ${JSON.stringify(created)}`);
    return;
  }
  const { context } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  await bidi.send("browsingContext.navigate", { context, url: `moz-extension://${host}/manager.html?q=smoke`, wait: "complete" });
  const titles = async () => String(await bidi.evaluate(context, `[...document.querySelectorAll("[role=row]")].sort((a, b) => a.getAttribute("aria-rowindex") - b.getAttribute("aria-rowindex")).map((row) => row.querySelector(".title")?.textContent).join(", ")`));
  const best = await poll(titles, (value) => value === "Smoke one, Smoke two");
  if (best !== "Smoke one, Smoke two") problems.push(`expected the search to list Smoke one, then Smoke two, found ${JSON.stringify(best)}`);
  await pointerClick(bidi, context, 'button[aria-label^="Sort:"]');
  const marked = await poll(() => bidi.evaluate(context, `(() => { const item = [...document.querySelectorAll("[role=menuitemradio]")].find((element) => element.textContent?.trim() === "Newest"); if (item) item.dataset.smoke = "sort-newest"; return item !== undefined; })()`));
  if (marked !== true) {
    const state = await bidi.evaluate(
      context,
      `(() => { const button = document.querySelector('button[aria-label^="Sort:"]'); const box = button.getBoundingClientRect(); const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2); return JSON.stringify({ expanded: button.getAttribute("aria-expanded"), items: [...document.querySelectorAll("[role^=menuitem]")].map((item) => item.textContent?.trim()), hit: hit?.outerHTML.slice(0, 200) }); })()`,
    );
    problems.push(`expected the sort menu to offer Newest, found ${String(state)}`);
    return;
  }
  await pointerClick(bidi, context, "[data-smoke=sort-newest]");
  const sorted = await poll(titles, (value) => value === "Smoke two, Smoke one");
  const address = await bidi.evaluate(context, "location.search");
  if (sorted === "Smoke two, Smoke one" && address === "?q=smoke&sort=newest") console.log("the sort menu lists the search newest saved first and puts the sort in the address");
  else problems.push(`expected Newest to list Smoke two, then Smoke one, at ?q=smoke&sort=newest, found ${JSON.stringify(sorted)} at ${JSON.stringify(address)}`);

  const centerOf = async (selector: string) => {
    const box = JSON.parse(String(await bidi.evaluate(context, `JSON.stringify(document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect() ?? null)`))) as { x: number; y: number; width: number; height: number } | null;
    return box === null ? undefined : { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
  };
  await poll(async () => (await centerOf(`#sidebar [data-key="c:${id}"]`)) !== undefined);
  const from = await centerOf("[role=row][aria-rowindex='1']");
  const to = await centerOf(`#sidebar [data-key="c:${id}"]`);
  if (from === undefined || to === undefined) {
    problems.push(`expected the row and the collection ${DROP_COLLECTION} to show for the drag`);
    return;
  }
  await bidi.send("input.performActions", {
    context,
    actions: [
      {
        type: "pointer",
        id: "mouse",
        actions: [
          { type: "pointerMove", ...from },
          { type: "pointerDown", button: 0 },
          { type: "pointerMove", x: from.x + 10, y: from.y + 5, duration: 100 },
          { type: "pointerMove", ...to, duration: 300 },
          { type: "pointerMove", x: to.x + 2, y: to.y, duration: 100 },
        ],
      },
    ],
  });
  const target = await poll(() => bidi.evaluate(context, `document.querySelector("#sidebar .drop-target")?.dataset.key ?? ""`), (value) => value === `c:${id}`);
  if (target === `c:${id}`) console.log("a drag of a row shows the collection it is over as the drop target");
  else problems.push(`expected ${DROP_COLLECTION} to show as the drop target, found ${JSON.stringify(target)}`);
  await bidi.send("input.performActions", { context, actions: [{ type: "pointer", id: "mouse", actions: [{ type: "pointerUp", button: 0 }] }] });
  await bidi.send("input.releaseActions", { context });
  await bidi.send("browsingContext.close", { context });
}

async function checkKeys(bidi: Bidi, window: string, host: string, reader: string): Promise<void> {
  const { context } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  await bidi.send("browsingContext.navigate", { context, url: `moz-extension://${host}/manager.html`, wait: "complete" });
  await bidi.send("browsingContext.activate", { context });
  const press = (...values: string[]) =>
    bidi.send("input.performActions", {
      context,
      actions: [{ type: "key", id: "keyboard", actions: values.flatMap((value) => [{ type: "keyDown", value }, { type: "keyUp", value }]) }],
    });
  const chord = (key: string) =>
    bidi.send("input.performActions", {
      context,
      actions: [{ type: "key", id: "keyboard", actions: [{ type: "keyDown", value: "\uE009" }, { type: "keyDown", value: key }, { type: "keyUp", value: key }, { type: "keyUp", value: "\uE009" }] }],
    });
  const highlighted = () => bidi.evaluate(context, `document.querySelector("[role=grid]")?.getAttribute("aria-activedescendant") ?? ""`);
  const listed = await poll(() => bidi.evaluate(context, `document.querySelectorAll("[role=row]").length >= 3 && (document.querySelector("[role=grid]")?.focus(), document.activeElement?.getAttribute("role") === "grid")`));
  if (listed !== true) {
    problems.push("the manager didn't list three bookmarks with the list focused");
    return;
  }
  await press("j");
  const first = String(await poll(highlighted, (value) => value !== ""));
  await press("j");
  const second = String(await poll(highlighted, (value) => value !== first));
  await press("k");
  const back = String(await poll(highlighted, (value) => value === first));
  if (first !== "" && second !== first && back === first) console.log("j and k moved the list's highlight");
  else problems.push(`expected j, j, k to move the highlight down and back, found ${JSON.stringify([first, second, back])}`);

  const id = first.replace(/^cell-/, "");
  const archived = async () => (await storedBookmarks(bidi, reader)).find((row) => row.id === id)?.archived;
  await press("e");
  const on = await poll(archived, (value) => value === true);
  await chord("z");
  const off = await poll(archived, (value) => value === false);
  // The highlight moves to the row that followed the archived bookmark and stays there once the undo lists the bookmark
  // again above it, so `k` moves it back; C acts on the highlighted row.
  const moved = String(await poll(highlighted, (value) => value === second));
  const relisted = await poll(() => bidi.evaluate(context, `document.getElementById(${JSON.stringify(first)}) !== null`), (value) => value === true);
  if (moved === second && relisted === true) await press("k");
  const restored = String(await poll(highlighted, (value) => value === first));
  if (on === true && off === false && restored === first) console.log("e archived the highlighted bookmark and Ctrl+Z brought it back above the highlight, which k moved back to it");
  else problems.push(`expected e to archive ${id} and Ctrl+Z to undo it and highlight it again, found ${JSON.stringify([on, off, restored])}`);

  const address = (await storedBookmarks(bidi, reader)).find((row) => row.id === id)?.address;
  await press("c");
  const bar = String(await poll(() => bidi.evaluate(context, `document.querySelector(".toast .toast-text")?.textContent ?? ""`), (text) => String(text).startsWith("Copied “")));
  const markdown = String(await bidi.evaluate(window, "navigator.clipboard.readText()", true));
  const tokens = Number(/· about ([\d,]+) tokens?$/.exec(bar)?.[1]?.replace(/,/g, ""));
  if (markdown.startsWith("# 1 bookmark from bkmrk · ") && /\n## \S/.test(markdown) && address !== undefined && markdown.includes(`\n<${address}>\n`) && Math.ceil(markdown.length / 4) === tokens) {
    console.log(`C copied the highlighted bookmark as Markdown: ${bar}`);
  } else {
    problems.push(`expected C to copy ${address} as Markdown, found ${JSON.stringify(bar)} and ${JSON.stringify(markdown.slice(0, 200))}`);
  }

  await chord("k");
  const opened = await poll(() => bidi.evaluate(context, `document.activeElement?.closest("dialog.palette") !== null && document.activeElement?.getAttribute("role") === "combobox"`));
  await press(..."archive");
  const highlightedCommand = await poll(
    () =>
      bidi.evaluate(
        context,
        `(() => { const option = document.querySelector(".palette [role=option][aria-selected=true]"); return JSON.stringify([option?.closest("[role=group]")?.getAttribute("aria-label"), option?.querySelector(".label")?.textContent, option?.querySelector(".detail")?.textContent]); })()`,
      ),
    (value) => value === JSON.stringify(["Go to", "Archive", "Go to"]),
  );
  await press("\uE007");
  const view = await poll(
    () => bidi.evaluate(context, `location.search`),
    (value) => value === "?view=archived",
  );
  if (opened === true && highlightedCommand === JSON.stringify(["Go to", "Archive", "Go to"]) && view === "?view=archived") console.log("Ctrl+K opened the command palette, where typing archive highlighted and ran Go to's Archive");
  else problems.push(`expected Ctrl+K to open the palette and run Go to's Archive, found ${JSON.stringify([opened, highlightedCommand, view])}`);
}

const BIG_BACKUP = { count: 600, name: "big-library.json" };

function bigLibrary(): string {
  const words = "abcdefghi ".repeat(9_000).trim();
  const bookmarks = Array.from({ length: BIG_BACKUP.count }, (_, i) => ({
    address: `https://big-${i}.example.com/`,
    title: `Big ${i}`,
    notes: "",
    tags: [],
    collections: [],
    archived: false,
    savedAt: "2026-11-27T12:00:00.000Z",
    changedAt: "2026-11-27T12:00:00.000Z",
    text: words,
  }));
  return JSON.stringify({ format: "bkmrk", version: 2, exportedAt: "2026-11-27T12:00:00.000Z", pageText: true, collections: [], bookmarks, searches: [], rules: [] });
}

/** While Firefox downloads a file, an empty one holds its name and its data goes to a `.part` file. */
function downloaded(folder: string, name: string): boolean {
  const size = statSync(path.join(folder, name), { throwIfNoEntry: false })?.size ?? 0;
  return size > 0 && !name.endsWith(".part") && !existsSync(path.join(folder, `${name}.part`));
}

async function pollFor(ms: number, read: () => Promise<unknown>, done: (value: unknown) => boolean): Promise<unknown> {
  const deadline = Date.now() + ms;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    value = await read();
  }
  return value;
}

async function checkSavedMark(bidi: Bidi, host: string, reader: string, pageUrl: string): Promise<void> {
  const run = async (expression: string) => JSON.parse(String(await bidi.evaluate(reader, `(async () => JSON.stringify(await (${expression})))()`, true))) as unknown;
  const held = () => run(`browser.permissions.contains({ permissions: ["tabs"] })`);
  const { context: settings } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  await bidi.send("browsingContext.navigate", { context: settings, url: `moz-extension://${host}/manager.html?view=settings`, wait: "complete" });
  await bidi.send("browsingContext.activate", { context: settings });
  const box = "[role=switch][aria-labelledby=setting-savedMark]";
  if ((await poll(() => bidi.evaluate(settings, `document.querySelector(${JSON.stringify(box)}) !== null`))) !== true) {
    problems.push("Settings shows no saved mark switch");
    return;
  }
  await pointerClick(bidi, settings, box);
  if ((await poll(() => bidi.evaluate(settings, `document.querySelector(${JSON.stringify(box)}).checked`))) !== true) problems.push("the saved mark switch stays off after a click");
  // The background gives up a grant nothing holds 10 seconds after it (`UNHELD_GRANT_MS`).
  await new Promise((resolve) => setTimeout(resolve, 12_000));
  if ((await held()) === true) console.log("turning the saved mark on kept the tabs permission past the unheld grant's 10 seconds");
  else problems.push("the add-on gave up the tabs permission while the saved mark is on");

  const address = `${pageUrl}menu`;
  const { context: page } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  await bidi.send("browsingContext.navigate", { context: page, url: address, wait: "complete" });
  await bidi.send("browsingContext.activate", { context: page });
  const tab = (await run(`browser.tabs.query({}).then((tabs) => tabs.find((tab) => tab.url === ${JSON.stringify(address)})?.id)`)) as number;
  const mark = () => run(`Promise.all([browser.action.getBadgeText({ tabId: ${tab} }), browser.action.getTitle({ tabId: ${tab} })]).then((parts) => parts.join(" "))`);
  const shown = await poll(mark, (value) => value === "✓ Saved in bkmrk");
  if (shown === "✓ Saved in bkmrk") console.log("the toolbar button marks the active tab at a saved page");
  else problems.push(`expected the saved mark on the tab at ${address}, found ${JSON.stringify(shown)}`);

  await bidi.send("browsingContext.activate", { context: settings });
  await pointerClick(bidi, settings, box);
  await poll(() => run(`browser.runtime.sendMessage({ type: "settings" }).then(({ result }) => result.settings.savedMark)`), (value) => value === "off");
  // A second click within the remote agent's double-click time (640 ms) would count as a double click, whose second click the switch ignores.
  await new Promise((resolve) => setTimeout(resolve, 700));
  await pointerClick(bidi, settings, box);
  const again = await poll(() => run(`browser.runtime.sendMessage({ type: "settings" }).then(({ result }) => result.settings.savedMark)`), (value) => value === "on");
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  if (again === "on" && (await held()) === true && (await run(`browser.runtime.sendMessage({ type: "settings" }).then(({ result }) => result.settings.savedMark)`)) === "on") console.log("turning the saved mark off and on at once left it on with the tabs permission");
  else problems.push(`expected the saved mark on with the tabs permission after turning it off and on at once, found ${JSON.stringify({ setting: again, held: await held() })}`);

  await pointerClick(bidi, settings, box);
  const released = await poll(held, (value) => value === false);
  const cleared = await poll(mark, (value) => value === " bkmrk");
  if (released === false && cleared === " bkmrk") console.log("turning the saved mark off took the mark away and gave up the tabs permission");
  else problems.push(`expected the mark gone and the tabs permission given up after turning it off, found ${JSON.stringify({ cleared, held: released })}`);
  await bidi.send("browsingContext.close", { context: page });
  await bidi.send("browsingContext.close", { context: settings });
  await bidi.send("browsingContext.activate", { context: reader });
}

async function checkLinkHealth(bidi: Bidi, host: string, reader: string, page: { ruleUrl: string; hits: string[] }): Promise<void> {
  const run = async (expression: string) => JSON.parse(String(await bidi.evaluate(reader, `(async () => JSON.stringify(await (${expression})))()`, true))) as unknown;
  const held = () => run(`browser.permissions.contains(${JSON.stringify(SITE_ACCESS)})`);
  const address = `${page.ruleUrl}link-gone`;
  const redirecting = `${page.ruleUrl}link-redirect`;
  const save = async (where: string, title: string) => {
    const saved = (await run(`browser.runtime.sendMessage({ type: "save", address: ${JSON.stringify(where)}, title: ${JSON.stringify(title)} })`)) as { result?: { bookmark?: { id?: string } } };
    const saveId = saved.result?.bookmark?.id;
    if (saveId === undefined) problems.push(`saving ${where} gave ${JSON.stringify(saved)}`);
    return saveId;
  };
  const id = await save(address, "Gone page");
  // A working page on another site: a finding counts only when an unrelated site answered in the same check.
  const okId = await save(`https://x.com:${new URL(page.ruleUrl).port}/link-ok`, "Working page");
  const redirectId = await save(redirecting, "Redirecting page");
  const barred = "https://addons.mozilla.org/en-US/firefox/";
  const barredId = await save(barred, "Add-ons page");
  if (id === undefined || okId === undefined || redirectId === undefined || barredId === undefined) return;
  const { context: settings } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  await bidi.send("browsingContext.navigate", { context: settings, url: `moz-extension://${host}/manager.html?view=settings&section=links`, wait: "complete" });
  await bidi.send("browsingContext.activate", { context: settings });
  const box = "[role=switch][aria-labelledby=setting-linkCheck]";
  if ((await poll(() => bidi.evaluate(settings, `document.querySelector(${JSON.stringify(box)}) !== null`))) !== true) {
    problems.push("Settings' Link health shows no Check links switch");
    return;
  }
  await pointerClick(bidi, settings, box);
  const on = await poll(() => run(`browser.runtime.sendMessage({ type: "settings" }).then(({ result }) => result.settings.linkCheck)`), (value) => value === "on");
  if (on === "on" && (await held()) === true) console.log("turning Check links on got access to all sites");
  else problems.push(`expected Check links on with access to all sites, found ${JSON.stringify({ setting: on, held: await held() })}`);

  const checkNow = (ids: string[]) =>
    run(`new Promise((resolve) => {
      const port = browser.runtime.connect({ name: "link-check" });
      let last;
      port.onMessage.addListener((message) => { last = message; if (message.finished) { port.disconnect(); resolve(last); } });
      port.onDisconnect.addListener(() => resolve(last));
      port.postMessage({ ids: ${JSON.stringify(ids)} });
    })`);
  const row = (rowId = id) =>
    run(`new Promise((resolve, reject) => {
      const open = indexedDB.open("bkmrk");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const read = open.result.transaction("links").objectStore("links").get(${JSON.stringify(rowId)});
        read.onsuccess = () => { open.result.close(); resolve(read.result ?? null); };
      };
    })`) as Promise<{ status: string; outcome?: { type: string; status?: number; barred?: true } } | null>;
  const before = page.hits.filter((hit) => hit === "/link-gone").length;
  const targetBefore = page.hits.filter((hit) => hit === "/link-target").length;
  await checkNow([id, okId, redirectId, barredId]);
  const first = await row();
  const redirected = await row(redirectId);
  const kept = await row(barredId);
  if (kept?.status === "unknown" && kept.outcome?.type === "unreachable" && kept.outcome.barred === true) console.log(`Check now found that Firefox keeps bkmrk from ${barred}`);
  else problems.push(`expected ${barred} unknown and barred, found ${JSON.stringify(kept)}`);
  const targetHits = page.hits.filter((hit) => hit === "/link-target").length - targetBefore;
  if (redirected?.status === "redirects" && redirected.outcome?.type === "redirects" && targetHits === 0) console.log(`Check now found ${redirecting} redirecting without following the redirect`);
  else problems.push(`expected ${redirecting} to read as redirects with no request to its target, found ${JSON.stringify({ row: redirected, targetHits })}`);
  await run(`new Promise((resolve, reject) => {
    const open = indexedDB.open("bkmrk");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const store = open.result.transaction("links", "readwrite").objectStore("links");
      const read = store.get(${JSON.stringify(id)});
      read.onsuccess = () => {
        const row = read.result;
        const day = new Date(Date.now() - 86400000);
        const moved = day.getFullYear() + "-" + String(day.getMonth() + 1).padStart(2, "0") + "-" + String(day.getDate()).padStart(2, "0");
        if (row?.broken) row.broken.days = [moved];
        if (row?.broken?.hard?.length) row.broken.hard = [moved];
        store.put(row).onsuccess = () => { open.result.close(); resolve(true); };
      };
    };
  })`);
  await checkNow([id, okId]);
  const second = await row();
  const requests = page.hits.filter((hit) => hit === "/link-gone").length - before;
  if (first?.status === "pending" && first.outcome?.type === "gone" && first.outcome.status === 404 && second?.status === "broken" && requests >= 2) console.log(`Check now found ${address} gone on one day and broken on the next, in ${requests} requests`);
  else problems.push(`expected ${address} pending, then broken, found ${JSON.stringify({ first, second, requests })}`);

  await new Promise((resolve) => setTimeout(resolve, 700));
  await pointerClick(bidi, settings, box);
  const off = await poll(() => run(`browser.runtime.sendMessage({ type: "settings" }).then(({ result }) => result.settings.linkCheck)`), (value) => value === "off");
  const released = await poll(held, (value) => value === false);
  if (off === "off" && released === false) console.log("turning Check links off gave up access to all sites");
  else problems.push(`expected Check links off without access to all sites, found ${JSON.stringify({ setting: off, held: released })}`);
  await bidi.send("browsingContext.close", { context: settings });
  await bidi.send("browsingContext.activate", { context: reader });
}

async function checkSafety(bidi: Bidi, window: string, host: string, reader: string, downloads: string): Promise<void> {
  const { context } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  await bidi.send("browsingContext.navigate", { context, url: `moz-extension://${host}/manager.html?view=settings`, wait: "complete" });
  await bidi.send("browsingContext.activate", { context });
  const text = (selector: string) => bidi.evaluate(context, `document.querySelector(${JSON.stringify(selector)})?.textContent?.replace(/\\s+/g, " ").trim() ?? ""`);
  const backupInfo = () => text("section[aria-labelledby=settings-heading] .value[role=status]");
  // Moves through the manager's sidebar and Settings' sections, so no navigation drops a request a page has outstanding.
  const open = (label: string) =>
    bidi.evaluate(context, `[...document.querySelectorAll("[role=treeitem]")].find((item) => item.textContent?.trim() === ${JSON.stringify(label)})?.click()`);
  const openSection = (label: string) =>
    poll(() => bidi.evaluate(context, `(() => { const link = [...document.querySelectorAll("nav[aria-label='Settings sections'] a")].find((item) => item.textContent?.trim() === ${JSON.stringify(label)}); link?.click(); return link !== undefined; })()`), (value) => value === true);
  const markButton = (label: string, mark: string) =>
    poll(
      () => bidi.evaluate(context, `(() => { const button = [...document.querySelectorAll("section[aria-labelledby=settings-heading] button")].find((item) => item.textContent?.trim() === ${JSON.stringify(label)}); if (button) button.dataset.smoke = ${JSON.stringify(mark)}; return button !== undefined; })()`),
      (value) => value === true,
    );
  const folder = path.join(downloads, "bkmrk");
  const files = async () => (await readdir(folder).catch(() => [])).sort();
  const written = (value: unknown) => (value as string[]).length === 1 && downloaded(folder, (value as string[])[0] as string);

  const sectionNames = "General, Backups, Link health, Import and export, Post sites, About";
  const sections = await poll(() => bidi.evaluate(context, `[...document.querySelectorAll("nav[aria-label='Settings sections'] a")].map((link) => link.textContent.trim()).join(", ")`), (value) => value === sectionNames);
  if (sections === sectionNames) console.log(`Settings lists the sections ${sectionNames}`);
  else problems.push(`expected Settings' sections ${sectionNames}, found ${JSON.stringify(sections)}`);

  await openSection("Backups");
  await markButton("Daily", "backup-daily");
  await pointerClick(bidi, context, "[data-smoke=backup-daily]");
  const first = await pollFor(30_000, files, written);
  const name = (first as string[])[0];
  const expected = `bkmrk-backup-${new Date().toISOString().slice(0, 10)}.json`;
  if (name === undefined || (first as string[]).length !== 1) {
    problems.push(`expected one backup in ${folder}, found ${JSON.stringify(first)}; Settings says ${JSON.stringify(await backupInfo())}`);
    return;
  }
  // The backup names the local day; the run's zone may put it a day off UTC.
  if (!/^bkmrk-backup-\d{4}-\d{2}-\d{2}\.json$/.test(name)) problems.push(`expected a backup named like ${expected}, found ${name}`);
  const small = JSON.parse(await readFile(path.join(folder, name), "utf8")) as { format: string; pageText: boolean };
  const granted = await bidi.evaluate(context, `browser.permissions.contains({ permissions: ["downloads"] })`, true);
  if (small.format === "bkmrk" && small.pageText && granted === true) console.log(`turning backups on wrote ${name} with page text and kept the downloads permission`);
  else problems.push(`expected a bkmrk backup with page text and the downloads permission held, found ${JSON.stringify({ format: small.format, pageText: small.pageText, granted })}`);

  await openSection("Import and export");
  if ((await poll(() => bidi.evaluate(context, `document.querySelector("input[type=file]") !== null`))) !== true) {
    problems.push("Import and export has no file input");
    return;
  }
  const big = path.join(downloads, "..", BIG_BACKUP.name);
  await writeFile(big, bigLibrary());
  const input = await bidi.send<{ result: { sharedId: string } }>("script.evaluate", { expression: `document.querySelector("input[type=file]")`, target: { context }, awaitPromise: false, resultOwnership: "root" });
  await bidi.send("input.setFiles", { context, element: { sharedId: input.result.sharedId }, files: [big] });
  const label = `Import ${BIG_BACKUP.count} bookmarks`;
  const ready = await pollFor(60_000, () => bidi.evaluate(context, `[...document.querySelectorAll("button")].some((button) => button.textContent?.trim() === ${JSON.stringify(label)})`), (value) => value === true);
  if (ready !== true) {
    problems.push(`expected the big library's import preview, found ${JSON.stringify(await text("[aria-labelledby=import-heading]"))}`);
    return;
  }
  await bidi.evaluate(context, `[...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === ${JSON.stringify(label)}).click()`);
  const imported = await pollFor(120_000, () => text("[aria-labelledby=import-heading] .done .headline"), (value) => String(value).startsWith("Imported"));
  if (!String(imported).startsWith("Imported")) {
    problems.push(`expected the big library to import, found ${JSON.stringify(imported)}`);
    return;
  }

  await openSection("Backups");
  await markButton("Back up now", "backup-now");
  const started = Date.now();
  await pointerClick(bidi, context, "[data-smoke=backup-now]");
  const said = await pollFor(120_000, backupInfo, (value) => /^Today, .+ · .+ · [\d.]+ MB$/.test(String(value)));
  const took = Date.now() - started;
  const after = (await pollFor(10_000, files, (value) => written(value) && (value as string[])[0] !== name)) as string[];
  const second = after.length === 1 && after[0] !== name ? (after[0] as string) : undefined;
  const size = second === undefined ? 0 : (await stat(path.join(folder, second))).size;
  if (second !== undefined && /^Today, .+ · .+ · [\d.]+ MB$/.test(String(said)) && String(said).includes(second) && size > 50_000_000) {
    console.log(`Back up now wrote ${second} with ${size} bytes in ${took} ms and removed ${name}; Settings says ${JSON.stringify(said)}`);
  } else {
    problems.push(`expected Back up now to write one file of more than 50 MB in place of ${name}, found files ${JSON.stringify(after)} of ${size} bytes, and ${JSON.stringify(said)}`);
    return;
  }
  const parsed = JSON.parse(await readFile(path.join(folder, second), "utf8")) as { bookmarks: { text?: string }[] };
  const withText = parsed.bookmarks.filter((bookmark) => (bookmark.text?.length ?? 0) > 80_000).length;
  if (withText === BIG_BACKUP.count) console.log(`the backup holds the page text of all ${BIG_BACKUP.count} big bookmarks`);
  else problems.push(`expected the backup to hold the page text of ${BIG_BACKUP.count} bookmarks, found ${withText}`);
  await rm(big, { force: true });

  const send = async (message: unknown) => JSON.parse(String(await bidi.evaluate(context, `browser.runtime.sendMessage(${JSON.stringify(message)}).then((reply) => JSON.stringify(reply))`, true))) as { ok: boolean; result?: Record<string, unknown> };
  const target = (await storedBookmarks(bidi, reader)).find((row) => row.address === "https://big-0.example.com/");
  if (target === undefined) {
    problems.push("expected the imported bookmark https://big-0.example.com/");
    return;
  }
  const removed = await send({ type: "bulk", ids: [target.id], action: { type: "remove" } });
  if (!removed.ok) problems.push(`expected the bulk remove to work, found ${JSON.stringify(removed)}`);
  await bidi.evaluate(
    context,
    `new Promise((resolve, reject) => {
      const request = indexedDB.open("bkmrk");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const store = db.transaction(["bookmarks"], "readwrite").objectStore("bookmarks");
        const state = { holding: true };
        window.smokeHold = state;
        // A transaction stays open while it has a request in flight.
        const spin = () => {
          if (state.holding) store.count().onsuccess = spin;
          else db.close();
        };
        store.count().onsuccess = () => {
          resolve(true);
          spin();
        };
      };
    })`,
    true,
  );
  await open("Removed");
  const restore = `document.querySelector("[role=grid][aria-label='Removed bookmarks'] button[aria-label='Restore Big 0']")`;
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  const early = await bidi.evaluate(context, `${restore} !== null`);
  await stopBackground(bidi, window);
  await bidi.evaluate(context, "window.smokeHold.holding = false");
  const listed = await poll(() => bidi.evaluate(context, `${restore} !== null`));
  if (early === false && listed === true) console.log("the Removed view's read, held when the background stopped, went again and listed Big 0");
  else {
    problems.push(`expected the Removed view to list Big 0 only after the background stopped, found it listed before the stop: ${String(early)}, after: ${String(listed)}; ${JSON.stringify(await text("main"))}`);
    return;
  }
  await bidi.evaluate(context, `${restore}.click()`);
  const back = await waitForBookmarks(bidi, reader, (rows) => rows.some((item) => item.id === target.id && !item.deleted));
  if (back.some((item) => item.address === target.address && !item.deleted)) console.log("the Removed view restored a removed bookmark");
  else problems.push("expected the Removed view to restore Big 0");
}

async function checkWasmFile(): Promise<void> {
  const assets = path.join(sourceDir, "assets");
  const files = await readdir(assets);
  const wasm = files.filter((file) => file.endsWith(".wasm"));
  for (const module of ["emscripten-module-", "bkmrk_search_bg-"]) {
    if (wasm.filter((file) => file.startsWith(module)).length !== 1) problems.push(`expected one ${module}*.wasm file in ${assets}, found ${JSON.stringify(wasm)}`);
  }
  if (wasm.length !== 2) problems.push(`expected two WebAssembly files in ${assets}, found ${JSON.stringify(wasm)}`);
  for (const file of (await readdir(sourceDir, { recursive: true })).filter((file) => file.endsWith(".js"))) {
    if ((await readFile(path.join(sourceDir, file), "utf8")).includes("data:application/wasm")) problems.push(`${file} inlines WebAssembly`);
  }
  if (problems.length === 0) console.log(`ships QuickJS's and the search engine's WebAssembly as ${wasm.join(" and ")}`);
}

/**
 * Waits until the manager tab's reads have their replies, so stopping the
 * background or closing the tab meets no read in flight. The `counts` request
 * is answered only once the engine has started.
 */
async function settle(bidi: Bidi, manager: string): Promise<void> {
  await poll(() => bidi.evaluate(manager, `document.querySelector(".list")?.getAttribute("aria-busy") !== "true"`));
  await bidi.evaluate(manager, `browser.runtime.sendMessage({ type: "counts" }).then(() => true)`, true);
  await new Promise((resolve) => setTimeout(resolve, 500));
}

async function checkSearchAfterStop(bidi: Bidi, window: string, manager: string): Promise<void> {
  const send = async (message: unknown) => {
    const json = await bidi.evaluate(manager, `browser.runtime.sendMessage(${JSON.stringify(message)}).then((reply) => JSON.stringify(reply))`, true);
    return JSON.parse(String(json)) as { ok: boolean; result?: Record<string, unknown>; error?: string };
  };
  await settle(bidi, manager);
  await stopBackground(bidi, window);
  const started = performance.now();
  const found = await send({ type: "search", query: "quixotically" });
  const ms = performance.now() - started;
  const counts = await send({ type: "counts" });
  const stats = await send({ type: "searchStats" });
  const shown = { matches: found.result?.["matches"], all: counts.result?.["all"], loaded: stats.result?.["loaded"] };
  if (JSON.stringify(shown) === JSON.stringify({ matches: 1, all: 1, loaded: "opened" })) console.log(`a search after the background stopped found the page's text in ${Math.round(ms)} ms, from the index's files`);
  else problems.push(`after the background stopped, the search, counts, and engine were ${JSON.stringify(shown)}: ${JSON.stringify([found, counts, stats])}`);
  const [id] = (found.result?.["ids"] as string[] | undefined) ?? [];
  const suggested = await send({ type: "suggestTags", id });
  if (suggested.ok && JSON.stringify(suggested.result) === JSON.stringify({ tags: [] })) console.log("the engine answered a tag suggestion request with none for a library of one");
  else problems.push(`a tag suggestion request answered ${JSON.stringify(suggested)}`);
}

/**
 * Holds a transaction so that a manager's first list and a write sent as a
 * message wait longer than Firefox's idle limit of 30 seconds: the same
 * background answers both, and the browser stops it once it is idle.
 */
async function checkSlowAnswer(bidi: Bidi, window: string, host: string, holder: string): Promise<void> {
  const same = `(() => WebExtensionPolicy.getByID(${JSON.stringify(ADDON_ID)}).extension.backgroundContext === globalThis.bkmrkBackground)()`;
  const run = async (expression: string) => JSON.parse(String(await bidi.evaluate(holder, `(async () => JSON.stringify((await (${expression})) ?? null))()`, true))) as unknown;
  await run(`new Promise((resolve, reject) => {
    const request = indexedDB.open("bkmrk");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const store = request.result.transaction(["changes", "log"], "readwrite").objectStore("changes");
      globalThis.holding = true;
      const spin = () => { if (globalThis.holding) store.count().onsuccess = spin; else request.result.close(); };
      store.count().onsuccess = () => { resolve(true); spin(); };
    };
  })`);
  const { context } = await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" });
  await bidi.send("browsingContext.navigate", { context, url: `moz-extension://${host}/manager.html`, wait: "complete" });
  const status = () => bidi.evaluate(context, `document.querySelector("#manager .status")?.textContent ?? ""`);
  await poll(status, (value) => value === "Loading…");
  await run(`(globalThis.slowWrite = browser.runtime.sendMessage({ type: "createCollection", name: "Slow answer", parent: null }).catch(String), true)`);
  await bidi.evaluate(window, `(globalThis.bkmrkBackground = WebExtensionPolicy.getByID(${JSON.stringify(ADDON_ID)}).extension.backgroundContext, true)`);
  await new Promise((resolve) => setTimeout(resolve, 35_000));
  const kept = await bidi.evaluate(window, same);
  const waiting = await status();
  await run(`(globalThis.holding = false)`);
  const listed = await poll(status, (value) => /^\d+ bookmark/.test(String(value)));
  const written = (await run("globalThis.slowWrite")) as { result?: { status?: string; collection?: { id: string } } } | string;
  await bidi.send("browsingContext.close", { context });
  const shown = { kept, waiting, listed: /^\d+ bookmark/.test(String(listed)), written: typeof written === "string" ? written : written.result?.status };
  if (JSON.stringify(shown) === JSON.stringify({ kept: true, waiting: "Loading…", listed: true, written: "created" })) console.log("a list and a write that took longer than Firefox's idle limit were answered by the same background");
  else problems.push(`expected a list and a write held past Firefox's idle limit to be answered by the same background, found ${JSON.stringify(shown)}`);
  // An open manager starts the background again as soon as it stops, so this looks for a new one.
  const stopped = await pollFor(60_000, () => bidi.evaluate(window, same), (value) => value === false);
  await bidi.evaluate(window, "delete globalThis.bkmrkBackground");
  if (stopped === false) console.log("the browser stopped the background once it had answered");
  else problems.push("the background still ran 60 s after its last answer");
  const id = typeof written === "string" ? undefined : written.result?.collection?.id;
  if (id !== undefined) await run(`browser.runtime.sendMessage({ type: "deleteCollection", id: ${JSON.stringify(id)} })`);
}

async function poll(read: () => Promise<unknown>, done: (value: unknown) => boolean = (value) => value === true): Promise<unknown> {
  const deadline = Date.now() + SAVE_WAIT_MS;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    value = await read();
  }
  return value;
}

/**
 * Reads Firefox's console service for the extension's uncaught exceptions and
 * manifest warnings, because WebDriver BiDi doesn't report log entries from
 * moz-extension:// pages. `console.error()` calls there don't reach the service.
 */
async function consoleProblems(bidi: Bidi, window: string, host: string): Promise<string[]> {
  const json = await bidi.evaluate(
    window,
    `(() => {
      const host = ${JSON.stringify(host)};
      const addonId = ${JSON.stringify(ADDON_ID)};
      const found = [];
      for (const message of Services.console.getMessageArray() ?? []) {
        if (message instanceof Ci.nsIScriptError) {
          if (!String(message.sourceName).includes(host)) continue;
          const level = message.flags & Ci.nsIScriptError.warningFlag ? "warning" : "error";
          found.push(level + ": " + message.errorMessage + " (" + message.sourceName + ":" + message.lineNumber + ")");
        } else if (message.message.includes(addonId) && /\\b(WARN|ERROR)\\b/.test(message.message)) {
          found.push(message.message);
        }
      }
      return JSON.stringify(found);
    })()`,
  );
  return JSON.parse(String(json)) as string[];
}

function stop(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.pid === undefined) return resolve();
    const pid = child.pid;
    const force = setTimeout(() => {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // The process group already exited.
      }
    }, 10_000);
    child.once("exit", () => {
      clearTimeout(force);
      resolve();
    });
    // web-ext closes Firefox and removes its temporary profile on SIGINT.
    child.kill("SIGINT");
  });
}

function report(): never {
  for (const problem of problems) console.error(problem);
  console.log(problems.length === 0 ? "Firefox smoke check passed" : `Firefox smoke check failed: ${problems.length} problems`);
  process.exit(problems.length === 0 ? 0 : 1);
}

const bidiPort = await freePort();
const scratch = await mkdtemp(path.join(os.tmpdir(), "bkmrk-smoke-transfer-"));
const downloads = path.join(scratch, "downloads");
await mkdir(downloads);
const { child, installed } = startWebExt(bidiPort, downloads);
const timeout = setTimeout(() => {
  problems.push(`timed out after ${TIMEOUT_MS} ms`);
  void stop(child).then(() => report());
}, TIMEOUT_MS);

try {
  await checkWasmFile();
  await installed;
  console.log(`installed ${ADDON_ID} in ${firefox}`);
  const bidi = await Bidi.connect(bidiPort);
  await bidi.send("session.new", { capabilities: { alwaysMatch: { acceptInsecureCerts: true } } });
  const { window, host } = await extensionHost(bidi);
  await checkFirstRun(bidi, host);
  await checkPages(bidi, host);
  const page = await startPageServer();
  try {
    const manager = await checkSave(bidi, window, host, page.url);
    await checkManifest(bidi, manager);
    await checkPageText(bidi, manager, page.url);
    await checkImages(bidi, manager, page.url);
    await checkLastingStorage(bidi, manager);
    await checkTabAccess(bidi, manager, page.url);
    await checkTypedTitle(bidi, window, manager, page.url);
    await checkOpenBookmarks(bidi, window, host, manager, page.url);
    const opened = await checkManager(bidi, host, manager, page.url);
    await checkCards(bidi, opened);
    await checkSearchAfterStop(bidi, window, manager);
    await checkSlowAnswer(bidi, window, host, manager);
    await checkTagsAndCollection(bidi, window, opened, manager, page.url);
    await checkUndo(bidi, opened, manager);
    await checkFilters(bidi, opened, page.url);
    await checkStar(bidi, opened, manager);
    await checkOmnibox(bidi, window, manager, host);
    await checkRuleEditor(bidi, opened, manager);
    await checkRecipe(bidi, window, opened, manager);
    await checkRuleFile(bidi, opened, manager, downloads);
    // These run rules with network access; `checkDataConsent` covers the consent they need.
    await changePermissions(bidi, window, "add", { data_collection: RULE_DATA });
    await checkRules(bidi, window, host, manager, page);
    await checkTriggers(bidi, window, host, manager, opened, page);
    await changePermissions(bidi, window, "remove", { data_collection: RULE_DATA });
    await checkTransfer(bidi, window, host, manager, downloads);
    await checkSortAndDrag(bidi, host, manager);
    await checkKeys(bidi, window, host, manager);
    await checkDetails(bidi, window, host, manager, page.url, page.httpsPort);
    await checkWorks(bidi, window, host, manager, page.httpsPort);
    await checkPosts(bidi, window, manager, page.httpsPort);
    await checkPostMarkdown(bidi, window, host);
    await checkMenus(bidi, window, manager, page.url);
    await checkFrameMenu(bidi, window, manager, page.url);
    await checkSaveTabs(bidi, opened, manager, page.url);
    await checkTabGrants(bidi, window, manager, page.url);
    await checkSavedMark(bidi, host, manager, page.url);
    // The browser grants whatever a page asks for here, so a data type would show if a tab save, an import, a backup, or the saved mark asked.
    const asked = await bidi.evaluate(manager, `browser.permissions.getAll().then((all) => all.data_collection.join())`, true);
    if (asked === "") console.log("saving all tabs, importing, and marking saved pages asked for no consent to send data");
    else problems.push(`expected no consent to send data before Check links turned on, found ${JSON.stringify(asked)}`);
    await checkLinkHealth(bidi, host, manager, page);
    await checkDataConsent(bidi, window, host, manager, page);
    await checkSafety(bidi, window, host, manager, downloads);
  } finally {
    await page.close();
  }
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  const logged = await consoleProblems(bidi, window, host);
  for (const expected of EXPECTED_CONSOLE) if (!logged.some((line) => expected.test(line))) problems.push(`expected a console message matching ${expected}`);
  problems.push(...logged.filter((line) => ![...EXPECTED_CONSOLE, ...ALLOWED_CONSOLE].some((expected) => expected.test(line))));
  bidi.close();
} catch (error) {
  problems.push(error instanceof Error ? error.message : String(error));
}
clearTimeout(timeout);
await stop(child);
await rm(scratch, { recursive: true, force: true });
report();
