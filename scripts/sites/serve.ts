// Serves a built site on 127.0.0.1 as Cloudflare does: `/a/` and `/a`
// answer with `a/index.html` or `a.html`, and a missing file with the site's `404.html`.
//
//   node scripts/sites/serve.ts <dir> [port]
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".xml": "application/xml",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".pf_meta": "application/octet-stream",
  ".pf_index": "application/octet-stream",
  ".pf_fragment": "application/octet-stream",
  ".pagefind": "application/octet-stream",
};

async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

export async function resolveFile(root: string, pathname: string): Promise<string | undefined> {
  const relative = path.normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, "");
  const file = path.join(root, relative);
  if (file !== root && !file.startsWith(root + path.sep)) return undefined;
  for (const candidate of [file, path.join(file, "index.html"), `${file.replace(/[/\\]$/, "")}.html`]) if (await isFile(candidate)) return candidate;
  return undefined;
}

export interface Served {
  origin: string;
  close(): Promise<void>;
}

export async function serve(dir: string, port = 0): Promise<Served> {
  const root = path.resolve(dir);
  const server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://localhost");
    const file = await resolveFile(root, pathname);
    if (file === undefined) {
      const notFound = path.join(root, "404.html");
      response.writeHead(404, { "content-type": TYPES[".html"] as string });
      response.end((await isFile(notFound)) ? await readFile(notFound) : "Not found");
      return;
    }
    response.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
    response.end(await readFile(file));
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const { port: bound } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${bound}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

if (import.meta.main) {
  const [dir, port] = process.argv.slice(2);
  if (dir === undefined) throw new Error("usage: node scripts/sites/serve.ts <dir> [port]");
  const served = await serve(dir, port === undefined ? 0 : Number(port));
  console.log(`${dir} at ${served.origin}`);
}
