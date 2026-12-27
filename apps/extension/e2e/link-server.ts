import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { linkHost } from "./hosts.ts";

// A server for link checks that answers each of `LINK_HOSTS` as one kind of
// site, and counts what reaches it.

export interface SeenRequest {
  host: string;
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
}

export interface BigBody {
  queued: number;
  closed: boolean;
}

export interface LinkServer {
  port: number;
  closedPort: number;
  url(label: string, path?: string): string;
  seen: SeenRequest[];
  privateHits(): number;
  /** The requests that reached `home-router.net`, the device a public name leads to. */
  routerHits(): number;
  big: Record<"big" | "big-title", BigBody>;
  close(): Promise<void>;
}

const BIG_BYTES = 100 * 1024 * 1024;

/** The bytes a check reads of a body (`PREFIX_BYTES`). */
const PREFIX = 32 * 1024;

const html = (title: string, body = "") => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;

/**
 * Each host's first label names its kind of answer (`LINK_LABELS`). The same
 * name with `www.` answers the same, except for `www`, whose bare name
 * redirects to its `www.` name.
 */
export async function linkServer(): Promise<LinkServer> {
  const seen: SeenRequest[] = [];
  const big: Record<"big" | "big-title", BigBody> = { big: { queued: 0, closed: false }, "big-title": { queued: 0, closed: false } };
  let port = 0;
  const url = (label: string, path = "/") => `http://${linkHost(label)}:${port}${path}`;
  const server = createServer((req, res) => {
    const host = (req.headers.host ?? "").replace(/:\d+$/, "");
    const path = req.url ?? "/";
    seen.push({ host, method: req.method ?? "", path, headers: req.headers });
    // A check that cancels its body or fails on purpose resets the connection.
    req.socket.on("error", () => {});
    res.on("error", () => {});
    const www = host.startsWith("www.");
    const bare = www ? host.slice(4) : host;
    const label = bare.endsWith("-links.net") ? bare.slice(0, -"-links.net".length) : host;
    const send = (status: number, headers: Record<string, string> = {}, body = "") => {
      res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...headers });
      res.end(req.method === "HEAD" ? undefined : body);
    };
    const endless = (body: BigBody, start: string) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      if (req.method === "HEAD") return res.end();
      const chunk = Buffer.alloc(16 * 1024, "a");
      let queued = 0;
      const timer = setInterval(() => {
        if (res.destroyed || queued >= BIG_BYTES) {
          clearInterval(timer);
          if (!res.destroyed) res.end();
          return;
        }
        queued += chunk.length;
        body.queued = Math.max(body.queued, queued);
        res.write(chunk);
      }, 10);
      res.on("close", () => {
        body.closed = true;
        clearInterval(timer);
      });
      res.write(start);
    };
    if (host === "home-router.net") return send(200, {}, html("Router"));
    if (path.startsWith("/private")) return send(200, {}, html("Private"));
    switch (label) {
      case "ok":
        return send(200, { "set-cookie": "visited=1; Path=/" }, html("A page"));
      case "gone":
        return send(404, {}, html("Not Found"));
      case "removed":
        return send(410, {}, html("Gone"));
      case "chain":
        if (path === "/old") return send(301, { location: "/older" });
        if (path === "/older") return send(301, { location: "/new" });
        if (path === "/new") return send(200, {}, html("The new place"));
        return send(404, {}, html("No such page"));
      case "signin":
        if (path.startsWith("/login")) return send(200, {}, html("Sign in"));
        return send(302, { location: `/login?next=${encodeURIComponent(path)}` });
      case "elsewhere":
        return send(301, { location: `http://www.example.org:${port}/` });
      case "www.example.org":
        return send(200, {}, html("Example"));
      case "loop":
        return send(302, { location: path });
      case "private":
        return send(302, { location: `http://127.0.0.1:${port}/private` });
      case "lan":
        return send(302, { location: `http://home-router.net:${port}/admin?action=reboot` });
      case "refresh":
        return send(200, {}, `<!doctype html><html><head><meta http-equiv="refresh" content="0; url=http://nas.lan:${port}/private"><title>Moving</title></head></html>`);
      case "hijack":
        return send(302, { location: `http://www.example.org:${port}/search?q=${encodeURIComponent(host + path)}&sid=SECRET123` });
      case "head":
        if (req.method === "HEAD") return send(405);
        return send(200, {}, html("Answers GET only"));
      case "slow":
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        if (req.method === "HEAD") return res.end();
        return res.write("<!doctype html><title>Slow page</title>");
      case "big": {
        // A not-found title just past what a check reads: a check that read more would call the page gone.
        const start = "<!doctype html><!--";
        return endless(big.big, `${start}${"a".repeat(PREFIX - start.length)}--><title>Page not found</title>`);
      }
      case "big-title": {
        // The home page works, so a not-found page elsewhere on the site counts.
        if (path === "/") return send(200, {}, html("Big title home"));
        // A not-found title that ends just inside what a check reads.
        const title = "<title>Page not found</title>";
        const start = "<!doctype html><!--";
        return endless(big["big-title"], `${start}${"a".repeat(PREFIX - start.length - "-->".length - title.length - 16)}-->${title}`);
      }
      case "big-header":
        return send(200, { "x-filler": "a".repeat(10 * 1024 * 1024) }, html("Big header"));
      case "soft":
        return send(200, {}, html(path === "/" ? "Soft home" : "Page not found | Soft"));
      case "parked":
        return send(200, {}, html("parked-links.net is for sale"));
      case "busy":
        return send(429, {}, html("Too Many Requests"));
      case "down":
        return send(503, {}, html("Service Unavailable"));
      case "wall":
        return send(403, { "cf-mitigated": "challenge" }, html("Just a moment..."));
      case "slash":
        if (path === "/docs") return send(301, { location: "/docs/" });
        if (path === "/docs/") return send(200, {}, html("Docs"));
        return send(404, {}, html("No such page"));
      case "www":
        if (!www) return send(301, { location: `http://www.${host}:${port}${path}` });
        return send(200, {}, html("The www site"));
      default:
        return send(404);
    }
  });
  server.on("clientError", (_error, socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  const spare = createServer();
  await new Promise<void>((resolve) => spare.listen(0, "127.0.0.1", resolve));
  const closedPort = (spare.address() as AddressInfo).port;
  await new Promise((resolve) => spare.close(resolve));
  return {
    port,
    closedPort,
    url,
    seen,
    privateHits: () => seen.filter((request) => request.path.startsWith("/private")).length,
    routerHits: () => seen.filter((request) => request.host === "home-router.net").length,
    big,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
