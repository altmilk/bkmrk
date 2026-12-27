// Checks the Firefox debug build: starts a collector, saves a local page
// through the toolbar action in headless Firefox, and exits 1 unless the
// collector receives it. The build posts only to its own collector's origin,
// so build it first with
// `node debug/build.ts --browser firefox --collector http://<host>:<port>/`.
//
//   node debug/firefox-check.ts [--host <address>] [--port <port>]
//
// FIREFOX overrides the Firefox binary. Not part of `pnpm check`.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { startCollector } from "../../../scripts/debug/collector.ts";

const ADDON_ID = "extension-debug@bkmrk.app";
const sourceDir = path.resolve(import.meta.dirname, "../.output/firefox-mv3-debug");
const page = await readFile(path.resolve(import.meta.dirname, "../e2e/pages/article.html"));
const firefox = process.env.FIREFOX ?? "/usr/bin/firefox";
const { values } = parseArgs({ options: { host: { type: "string", default: "127.0.0.1" }, port: { type: "string", default: "4830" } } });

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

class Bidi {
  #socket: WebSocket;
  #next = 1;
  #pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as { id?: number; type?: string; error?: string; message?: string; result?: unknown };
      if (typeof message.id !== "number") return;
      const pending = this.#pending.get(message.id);
      this.#pending.delete(message.id);
      if (message.type === "error") pending?.reject(new Error(`${message.error}: ${message.message}`));
      else pending?.resolve(message.result);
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

  send<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.#next++;
    this.#socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.#pending.set(id, { resolve: resolve as (value: unknown) => void, reject }));
  }

  async evaluate(context: string, expression: string): Promise<unknown> {
    const response = await this.send<{ type: string; result?: { value?: unknown }; exceptionDetails?: { text: string } }>("script.evaluate", { expression, target: { context }, awaitPromise: true });
    if (response.type === "exception") throw new Error(`evaluating ${expression}: ${response.exceptionDetails?.text}`);
    return response.result?.value;
  }

  close(): void {
    this.#socket.close();
  }
}

function startWebExt(bidiPort: number): { child: ChildProcess; installed: Promise<void> } {
  const child = spawn(
    "web-ext",
    ["run", "--source-dir", sourceDir, "--firefox", firefox, "--no-reload", "--no-input", "--verbose", `--arg=--remote-debugging-port=${bidiPort}`, "--arg=--remote-allow-system-access"],
    { stdio: ["ignore", "pipe", "pipe"], detached: true, env: { ...process.env, MOZ_HEADLESS: "1" } },
  );
  const installed = new Promise<void>((resolve, reject) => {
    const lines: string[] = [];
    const onData = (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split("\n")) {
        lines.push(line);
        if (line.includes("as a temporary add-on")) resolve();
      }
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.once("exit", (code) => reject(new Error(`web-ext exited with code ${code}:\n${lines.slice(-20).join("\n")}`)));
  });
  return { child, installed };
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
    child.kill("SIGINT");
  });
}

const dir = await mkdtemp(path.join(os.tmpdir(), "bkmrk-firefox-captures-"));
const collector = await startCollector({ dir, host: values.host, port: Number(values.port), log: (line) => console.log(`collector: ${line}`) });
const pages = createServer((_request, response) => response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page));
await new Promise<void>((resolve) => pages.listen(0, "127.0.0.1", resolve));
const pageUrl = `http://127.0.0.1:${(pages.address() as AddressInfo).port}/article.html`;
const bidiPort = await freePort();
const { child, installed } = startWebExt(bidiPort);
let failed = true;
try {
  await installed;
  const bidi = await Bidi.connect(bidiPort);
  await bidi.send("session.new", { capabilities: {} });
  const { contexts } = await bidi.send<{ contexts: { context: string }[] }>("browsingContext.getTree", { "moz:scope": "chrome" });
  const window = contexts[0]?.context as string;
  const host = await bidi.evaluate(window, `WebExtensionPolicy.getByID(${JSON.stringify(ADDON_ID)})?.mozExtensionHostname`);
  if (typeof host !== "string") throw new Error(`${ADDON_ID} isn't running`);
  const manager = (await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" })).context;
  await bidi.send("browsingContext.navigate", { context: manager, url: `moz-extension://${host}/manager.html`, wait: "complete" });
  const kv = (body: string) => `new Promise((resolve, reject) => { const open = indexedDB.open("bkmrk-debug-capture", 1); open.onupgradeneeded = () => open.result.createObjectStore("values"); open.onerror = () => reject(open.error); open.onsuccess = () => { const db = open.result; ${body} }; })`;
  await bidi.evaluate(manager, kv(`const request = db.transaction("values", "readwrite").objectStore("values").put(${JSON.stringify(collector.url)}, "collector"); request.onsuccess = () => resolve(true); request.onerror = () => reject(request.error);`));
  const tab = (await bidi.send<{ context: string }>("browsingContext.create", { type: "tab" })).context;
  await bidi.send("browsingContext.navigate", { context: tab, url: pageUrl, wait: "complete" });
  await bidi.send("browsingContext.activate", { context: tab });
  await bidi.evaluate(
    window,
    `(() => {
      const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      ExtensionParent.apiManager.global.browserActionFor(WebExtensionPolicy.getByID(${JSON.stringify(ADDON_ID)}).extension).triggerAction(window);
    })()`,
  );
  const readStatus = () => bidi.evaluate(manager, kv(`const request = db.transaction("values").objectStore("values").get("status"); request.onsuccess = () => resolve(JSON.stringify(request.result ?? null)); request.onerror = () => reject(request.error);`));
  interface Status {
    state: string;
    message: string;
  }
  let status: Status | null = null;
  for (const end = Date.now() + 60_000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 500))) {
    const read = JSON.parse(String(await readStatus())) as Status | null;
    status = read;
    if (read !== null && read.state !== "capturing") break;
  }
  console.log(`collector address: ${collector.url}`);
  console.log(`status: ${JSON.stringify(status)}`);
  const folders = (await readdir(dir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  if (folders.length === 1) {
    const capture = JSON.parse(await readFile(path.join(dir, folders[0] as string, "capture.json"), "utf8")) as { address: string; browser: { name: string; version: string }; stored: { textLength: number } };
    const html = await readFile(path.join(dir, folders[0] as string, "page.html"), "utf8");
    console.log(`received ${capture.address} from ${capture.browser.name} ${capture.browser.version}: ${html.length} characters of HTML, ${capture.stored.textLength} characters of stored text`);
    failed = capture.address !== pageUrl || !html.includes("</html>") || capture.browser.name !== "Firefox";
  } else console.log(`the collector received ${folders.length} captures`);
  bidi.close();
} finally {
  await stop(child);
  await collector.close();
  pages.closeAllConnections();
  pages.close();
  await rm(dir, { recursive: true, force: true });
}
console.log(failed ? "Firefox debug capture check failed" : "Firefox debug capture check passed");
process.exit(failed ? 1 : 0);
