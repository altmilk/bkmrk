// The debug capture collector: an HTTP server that takes the debug build's
// capture documents and writes each to a folder of its own.
import { createHash } from "node:crypto";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { accepted, hostOf, isCapture, keyFields, type Capture } from "./fields.ts";

export const BODY_LIMIT = 16 * 1024 * 1024;

const INDEX_HEADER = "received\tfolder\thost\taddress\ttype\ttext_length\tarticle\taccepted\n";

const EXTENSION_ORIGIN = /^(?:chrome-extension|moz-extension):\/\/[a-z0-9-]+$/i;

export interface CollectorOptions {
  dir: string;
  host: string;
  port: number;
  log?: (line: string) => void;
}

export interface Collector {
  url: string;
  close(): Promise<void>;
}

function cors(origin: string | undefined): Record<string, string> {
  if (origin !== undefined && !EXTENSION_ORIGIN.test(origin)) return {};
  return {
    ...(origin !== undefined && { "access-control-allow-origin": origin }),
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    // Chrome asks a server on a private address whether a page may reach it.
    "access-control-allow-private-network": "true",
    "access-control-max-age": "600",
    vary: "Origin",
  };
}

function answer(response: ServerResponse, status: number, headers: Record<string, string>, body?: unknown): void {
  if (body === undefined) response.writeHead(status, headers).end();
  else response.writeHead(status, { ...headers, "content-type": "application/json" }).end(JSON.stringify(body));
}

/** The request's body, or `undefined` once it passes `BODY_LIMIT`. */
function readBody(request: IncomingMessage): Promise<Buffer | undefined> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let length = 0;
    request.on("data", (chunk: Buffer) => {
      length += chunk.length;
      if (length > BODY_LIMIT) {
        resolve(undefined);
        request.removeAllListeners("data");
        request.resume();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

const stamp = (date: Date) => date.toISOString().replace(/[-:]/g, "");

export function summaryText(capture: Capture): string {
  const { present, missing } = keyFields(capture);
  const number = (value: number) => value.toLocaleString("en-US");
  const width = Math.max(0, ...capture.trace.map((line) => line.reader.length));
  return [
    `address   ${capture.address}`,
    `title     ${capture.title}`,
    `captured  ${capture.capturedAt}, ${capture.browser.name} ${capture.browser.version}, commit ${capture.build.commit}`,
    `trigger   ${capture.trigger} (${capture.outcome})`,
    `type      ${capture.stored.detailsType ?? "none"} stored, ${capture.read.detailsType ?? "none"} read`,
    `fields    ${present.length > 0 ? `present: ${present.join(", ")}` : "present: none"}${missing.length > 0 ? `; missing: ${missing.join(", ")}` : ""}`,
    `text      ${number(capture.stored.textLength)} characters stored, article ${capture.read.article ? "found" : "not found"}`,
    `posts     ${number(capture.read.posts)}${capture.read.repeated ? ", blocks repeat" : ""}, banner ${capture.read.banner}`,
    `html      ${number(capture.html.bytes)} bytes${capture.html.truncated ? " (cut at the limit)" : ""}, ${capture.html.shadowRoots} open shadow roots`,
    `settled   ${capture.stored.settled} after ${number(capture.stored.waitedMs)} ms`,
    "trace",
    ...capture.trace.map((line) => `  ${line.verdict.padEnd(8)}  ${line.reader.padEnd(width)}  ${line.reason}`),
    "",
  ].join("\n");
}

async function store(dir: string, capture: Capture, body: Buffer, received: Date): Promise<string> {
  const host = hostOf(capture.address).replace(/[^a-z0-9.-]/gi, "_").slice(0, 100) || "page";
  const hash = createHash("sha256").update(body).digest("hex").slice(0, 8);
  const folder = `${stamp(received)}-${host}-${hash}`;
  const target = path.join(dir, folder);
  await mkdir(target, { recursive: true });
  const { content, ...html } = capture.html;
  await writeFile(path.join(target, "page.html"), content ?? "");
  await writeFile(path.join(target, "capture.json"), `${JSON.stringify({ ...capture, html: { ...html, file: "page.html" } }, null, 2)}\n`);
  await writeFile(path.join(target, "summary.txt"), summaryText(capture));
  const index = path.join(dir, "index.tsv");
  const row = [received.toISOString(), folder, hostOf(capture.address), capture.address, capture.stored.detailsType ?? "", String(capture.stored.textLength), capture.read.article ? "yes" : "no", accepted(capture).join(",")];
  await appendFile(index, INDEX_HEADER, { flag: "wx" }).catch((error: unknown) => {
    if ((error as { code?: unknown }).code !== "EEXIST") throw error;
  });
  await appendFile(index, `${row.map((cell) => cell.replace(/[\t\n\r]/g, " ")).join("\t")}\n`);
  return folder;
}

export async function startCollector({ dir, host, port, log = (line) => console.log(line) }: CollectorOptions): Promise<Collector> {
  await mkdir(dir, { recursive: true });
  const server = createServer(async (request, response) => {
    const origin = request.headers.origin;
    const headers = cors(origin);
    // A web page's request carries its own origin; only the extension's pages and tools without an origin may send.
    if (origin !== undefined && headers["access-control-allow-origin"] === undefined) return answer(response, 403, {}, { error: "origin not allowed" });
    const pathname = new URL(request.url ?? "/", "http://collector").pathname;
    if (pathname !== "/capture") return answer(response, 404, headers, { error: "not found" });
    if (request.method === "OPTIONS") return answer(response, 204, headers);
    if (request.method !== "POST") return answer(response, 405, { ...headers, allow: "POST, OPTIONS" }, { error: "method not allowed" });
    if (!/^application\/json\b/i.test(request.headers["content-type"] ?? "")) return answer(response, 415, headers, { error: "send application/json" });
    if (Number(request.headers["content-length"] ?? 0) > BODY_LIMIT) {
      answer(response, 413, { ...headers, connection: "close" }, { error: `over ${BODY_LIMIT} bytes` });
      request.destroy();
      return;
    }
    try {
      const body = await readBody(request);
      if (body === undefined) return answer(response, 413, { ...headers, connection: "close" }, { error: `over ${BODY_LIMIT} bytes` });
      let capture: unknown;
      try {
        capture = JSON.parse(body.toString("utf8"));
      } catch {
        return answer(response, 400, headers, { error: "not JSON" });
      }
      if (!isCapture(capture)) return answer(response, 400, headers, { error: "not a bkmrk debug capture" });
      const received = new Date();
      const folder = await store(dir, capture, body, received);
      log(`${received.toISOString()} ${folder}: ${capture.stored.detailsType ?? "no type"}, ${capture.stored.textLength} characters of text, article ${capture.read.article ? "found" : "not found"}, ${capture.address}`);
      answer(response, 201, headers, { folder });
    } catch (error) {
      answer(response, 500, headers, { error: error instanceof Error ? error.message : String(error) });
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  const address = server.address() as AddressInfo;
  const shown = address.family === "IPv6" ? `[${address.address}]` : address.address;
  return {
    url: `http://${shown}:${address.port}/capture`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
