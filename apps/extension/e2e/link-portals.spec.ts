import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Page, Worker } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { linkHost } from "./hosts.ts";
import { seedLibrary, type WithStore } from "./library.ts";
import { send } from "./rule-runs.ts";

// Link checks against a hostile redirect, captive portals, and a network that
// redirects every site: none may make findings en masse, and with redirects not
// followed none may reach the device a redirect names.

type Mode = "lan" | "portal-redirect" | "portal-page" | "hijack" | "ok";

const MODES: Mode[] = ["lan", "portal-redirect", "portal-page", "hijack"];

const SITES = ["portal-a", "portal-b", "portal-c", "portal-d"];

/** Answers every site as `mode` says. `www.example.org` stands for a device on the local network that a public name reaches. */
async function portalServer() {
  const seen: { host: string; path: string }[] = [];
  let port = 0;
  let mode: Mode = "lan";
  const server = createServer((req, res) => {
    const host = (req.headers.host ?? "").replace(/:\d+$/, "");
    const path = req.url ?? "/";
    seen.push({ host, path });
    req.socket.on("error", () => {});
    res.on("error", () => {});
    const answer = (status: number, headers: Record<string, string>, body = "") => {
      res.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
      res.end(req.method === "HEAD" ? undefined : body);
    };
    if (host === "www.example.org") return answer(200, {}, "<!doctype html><title>Hotel Wi-Fi: sign in</title>");
    switch (mode) {
      case "lan":
        return answer(302, { location: `http://www.example.org:${port}/cgi-bin/apply.cgi?action=reboot` });
      case "portal-redirect":
        return answer(302, { location: `http://www.example.org:${port}/` });
      case "portal-page":
        return answer(200, {}, "<!doctype html><title>Hotel Wi-Fi: sign in</title>");
      case "hijack":
        return answer(302, { location: `http://www.example.org:${port}/search?q=${encodeURIComponent(host + path)}&sid=SECRET123` });
      case "ok":
        return answer(200, {}, `<!doctype html><title>${host}${path}</title>`);
    }
  });
  server.on("clientError", (_error, socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  return {
    port,
    seen,
    deviceHits: () => seen.filter((request) => request.host === "www.example.org").length,
    setMode(next: Mode) {
      mode = next;
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function online(worker: Worker): Promise<void> {
  return worker.evaluate(() => void Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true }));
}

function checkNow(page: Page, ids: string[]): Promise<unknown> {
  return page.evaluate(
    (ids) =>
      new Promise((resolve) => {
        const port = (globalThis as unknown as { chrome: { runtime: { connect(info: { name: string }): { onMessage: { addListener(listener: (message: unknown) => void): void }; onDisconnect: { addListener(listener: () => void): void }; postMessage(message: unknown): void } } } }).chrome.runtime.connect({ name: "link-check" });
        let last: unknown;
        port.onMessage.addListener((message) => (last = message));
        port.onDisconnect.addListener(() => resolve(last));
        port.postMessage({ ids });
      }),
    ids,
  );
}

/** Moves every streak one day back and makes every row due, as if the last checks ran yesterday. */
function dayLater(withStore: WithStore): Promise<void> {
  return withStore(async (store) => {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const pad = (value: number) => String(value).padStart(2, "0");
    const day = `${yesterday.getFullYear()}-${pad(yesterday.getMonth() + 1)}-${pad(yesterday.getDate())}`;
    await store.db.links.toCollection().modify((row) => {
      for (const streak of [row.broken, row.moved, row.dead]) {
        if (streak === undefined) continue;
        streak.days = [day];
        if (streak.hard?.length) streak.hard = [day];
        streak.since -= 24 * 60 * 60 * 1000;
      }
      row.due = Date.now();
    });
  }, null);
}

/** A bookmark that a run set aside before its first check has no row, which reads as unchecked. */
function rows(withStore: WithStore, ids: string[]): Promise<{ status: string; outcome?: { type: string } | undefined }[]> {
  return withStore(async (store, list) => (await store.db.links.bulkGet(list as never)).map((row) => (row === undefined ? { status: "unchecked" } : { status: row.status, outcome: row.outcome })), ids);
}

for (const follow of [false, true]) {
  test.describe(`with redirects ${follow ? "followed" : "not followed"}`, () => {
    test.use({ siteAccess: { links: true } });

    test(`a captive portal, a network that redirects every site, and a redirect to a device on the network make no findings${follow ? "" : ", and no request reaches the device"}`, async ({ serviceWorker, withStore, extensionPage }) => {
      test.setTimeout(300_000);
      const server = await portalServer();
      try {
        if (follow) await send(extensionPage, { type: "setSetting", key: "linkRedirects", value: "on" });
        const sets = {} as Record<Mode, string[]>;
        for (const mode of MODES) {
          const bookmarks = SITES.map((label, i) => ({ address: `http://${linkHost(label)}:${server.port}/${mode}/article-${i}`, title: `${mode} ${label}`, age: 60 }));
          sets[mode] = (await seedLibrary(withStore, { bookmarks: mode === "lan" ? bookmarks.slice(0, 1) : bookmarks })).bookmarks as string[];
        }
        await online(serviceWorker);
        for (const day of [1, 2]) {
          for (const mode of MODES) {
            server.setMode(mode);
            const before = server.deviceHits();
            await checkNow(extensionPage, sets[mode]);
            const found = await rows(withStore, sets[mode]);
            const statuses = found.map((row) => row.status);
            expect(statuses.filter((status) => status === "broken" || status === "moved" || status === "pending"), `day ${day}, ${mode}: ${JSON.stringify(found)}`).toEqual([]);
            expect(found.map((row) => row.outcome?.type).filter((type) => type === "soft404" || type === "replaced" || type === "gone" || type === "moved"), `day ${day}, ${mode}`).toEqual([]);
            expect(JSON.stringify(found)).not.toContain("SECRET123");
            if (!follow) {
              expect(server.deviceHits(), `day ${day}, ${mode}`).toBe(before);
              expect(statuses, `day ${day}, ${mode}`).toEqual(found.map(() => (mode === "portal-page" ? "unchecked" : "redirects")));
            } else if (mode === "lan") expect(server.deviceHits(), `day ${day}`).toBeGreaterThan(before);
            else expect(statuses, `day ${day}, ${mode}`).toEqual(found.map(() => "unchecked"));
          }
          await dayLater(withStore);
        }
        if (!follow) expect(server.deviceHits()).toBe(0);
      } finally {
        await server.close();
      }
    });

    if (!follow)
      test("sites found ok that all start redirecting through a portal are set aside, and links the portal made redirect read ok again the day after it goes", async ({ serviceWorker, withStore, extensionPage }) => {
        test.setTimeout(180_000);
        const server = await portalServer();
        try {
          const seed = async (name: string) =>
            (await seedLibrary(withStore, { bookmarks: SITES.map((label, i) => ({ address: `http://${linkHost(label)}:${server.port}/${name}/article-${i}`, title: `${name} ${label}`, age: 60 })) })).bookmarks as string[];
          const known = await seed("known");
          const unknown = await seed("unknown");
          await online(serviceWorker);
          server.setMode("ok");
          await checkNow(extensionPage, known);
          expect((await rows(withStore, known)).map((row) => row.status)).toEqual(known.map(() => "ok"));

          server.setMode("portal-redirect");
          await checkNow(extensionPage, known);
          expect((await rows(withStore, known)).map((row) => row.status)).toEqual(known.map(() => "ok"));
          await checkNow(extensionPage, unknown);
          expect((await rows(withStore, unknown)).map((row) => row.status)).toEqual(unknown.map(() => "redirects"));
          const waits = await withStore(async (store, ids) => (await store.db.links.bulkGet(ids as never)).map((row) => (row === undefined || row.checkedAt === undefined ? -1 : row.due - row.checkedAt)), unknown);
          for (const wait of waits) {
            expect(wait).toBeGreaterThan(0.8 * 24 * 60 * 60 * 1000);
            expect(wait).toBeLessThanOrEqual(1.1 * 24 * 60 * 60 * 1000);
          }

          server.setMode("ok");
          await dayLater(withStore);
          await checkNow(extensionPage, [...known, ...unknown]);
          expect((await rows(withStore, [...known, ...unknown])).map((row) => row.status)).toEqual([...known, ...unknown].map(() => "ok"));
          expect(server.deviceHits()).toBe(0);
        } finally {
          await server.close();
        }
      });
  });
}

const TARGETS: Record<string, (port: number) => string> = {
  "portal-a": (port) => `http://2130706433:${port}/private-decimal`,
  "portal-b": (port) => `http://0x7f.1:${port}/private-hex`,
  "portal-c": (port) => `http://127.1:${port}/private-short`,
  "portal-d": (port) => `http://localhost:${port}/private-localhost`,
  ok: (port) => `http://intranet:${port}/private-intranet`,
  gone: (port) => `http://nas.home.arpa:${port}/private-arpa`,
  removed: (port) => `http://jenkins.svc:${port}/private-svc`,
  chain: (port) => `http://[::ffff:127.0.0.1]:${port}/private-mapped`,
  signin: (port) => `http://localhost6.localdomain6:${port}/private-l6`,
};

for (const follow of [false, true]) {
  test.describe(`numeric and local redirect targets, with redirects ${follow ? "followed" : "not followed"}`, () => {
    test.use({ siteAccess: { links: true } });

    test("never get a request", async ({ serviceWorker, withStore, extensionPage, expectError }) => {
      test.setTimeout(200_000);
      // The browser logs each hop the extension's policy refuses while redirects are followed.
      if (follow) expectError(/Content Security Policy|violates/, [1, 40]);
      const seen: string[] = [];
      let port = 0;
      const server = createServer((req, res) => {
        const host = (req.headers.host ?? "").replace(/:\d+$/, "");
        seen.push(`${req.method} ${host}${req.url}`);
        req.socket.on("error", () => {});
        const target = TARGETS[host.replace(/^www\./, "").replace(/-links\.net$/, "")];
        if (target !== undefined && !(req.url ?? "").startsWith("/private")) {
          res.writeHead(302, { location: target(port) });
          return res.end();
        }
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<title>private</title>");
      });
      server.on("clientError", (_error, socket) => socket.destroy());
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      port = (server.address() as AddressInfo).port;
      try {
        if (follow) await send(extensionPage, { type: "setSetting", key: "linkRedirects", value: "on" });
        const labels = Object.keys(TARGETS);
        const ids = (await seedLibrary(withStore, { bookmarks: labels.map((label) => ({ address: `http://${linkHost(label)}:${port}/start`, title: label, age: 60 })) })).bookmarks as string[];
        await online(serviceWorker);
        await checkNow(extensionPage, ids);
        expect(seen.filter((request) => request.includes("/private"))).toEqual([]);
        const found = await rows(withStore, ids);
        expect(found.map((row) => row.outcome?.type)).toEqual(labels.map(() => (follow ? "redirect" : "redirects")));
      } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    });
  });
}
