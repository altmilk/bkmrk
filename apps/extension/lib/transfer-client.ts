import { readBrowserBookmarks, type BrowserBookmarkNode, type FileFormat, type Id, type ParsedImport } from "@bkmrk/core";
import type { Done, ImportJob, ImportOutcome, ImportPreview, ReadResult, TransferSource } from "@bkmrk/ui";
import { browser, type Browser } from "wxt/browser";
import type { ReadReply, ReadRequest } from "./import-worker.ts";
import ImportWorker from "./import-worker.ts?worker";
import { BackgroundError } from "./request.ts";
import { chunked, EXPORT_PORT, IMPORT_PORT, PING_MS, type ExportMessage, type ExportReply, type ImportMessage, type ImportReply } from "./transfer-protocol.ts";

const REVOKE_MS = 60_000;

class Disconnected extends Error {
  override name = "Disconnected";
}

class Connection<Message, Reply> {
  readonly #port: Browser.runtime.Port;
  readonly #ping: ReturnType<typeof setInterval>;
  #waiting: { resolve: (reply: Reply) => void; reject: (error: Error) => void }[] = [];
  #open = true;

  constructor(name: string) {
    this.#port = browser.runtime.connect({ name });
    this.#ping = setInterval(() => this.post({ type: "ping" } as Message), PING_MS);
    this.#port.onMessage.addListener((reply: Reply) => this.#waiting.shift()?.resolve(reply));
    this.#port.onDisconnect.addListener(() => this.#close());
  }

  get open(): boolean {
    return this.#open;
  }

  post(message: Message): void {
    if (this.#open) this.#port.postMessage(message);
  }

  ask(message: Message): Promise<Reply> {
    if (!this.#open) return Promise.reject(new Disconnected());
    return new Promise((resolve, reject) => {
      this.#waiting.push({ resolve, reject });
      this.#port.postMessage(message);
    });
  }

  disconnect(): void {
    if (!this.#open) return;
    this.#port.disconnect();
    this.#close();
  }

  #close(): void {
    this.#open = false;
    clearInterval(this.#ping);
    for (const waiting of this.#waiting.splice(0)) waiting.reject(new Disconnected());
  }
}

/** Lets the page paint between messages, so progress shows while a large import goes out. */
const yieldToPage = () => new Promise((resolve) => setTimeout(resolve, 0));

class Unreadable extends Error {
  constructor(readonly reply: Extract<ReadReply, { type: "error" }>) {
    super(reply.message);
  }
}

class Canceled extends Error {
  override name = "Canceled";
}

interface PartReader {
  next(): Promise<ReadReply>;
  close(): void;
}

function fileParts(file: File, format: FileFormat | undefined): PartReader {
  const worker = new ImportWorker();
  let waiting: { resolve: (reply: ReadReply) => void; reject: (error: Error) => void } | undefined;
  let started = false;
  worker.onmessage = (event: MessageEvent<ReadReply>) => {
    const pending = waiting;
    waiting = undefined;
    pending?.resolve(event.data);
  };
  worker.onerror = (event) => {
    const pending = waiting;
    waiting = undefined;
    pending?.reject(new Error(event.message));
  };
  return {
    next() {
      return new Promise((resolve, reject) => {
        waiting = { resolve, reject };
        worker.postMessage((started ? { type: "next" } : { type: "read", file, ...(format && { format }) }) satisfies ReadRequest);
        started = true;
      });
    },
    close() {
      worker.terminate();
      waiting?.reject(new Canceled());
      waiting = undefined;
    },
  };
}

function parsedParts(parsed: ParsedImport): PartReader {
  const { items, folders, rules, searches, ...meta } = parsed;
  const replies: ReadReply[] = [
    { type: "meta", meta },
    ...[...chunked(folders)].map((part): ReadReply => ({ type: "folders", folders: part })),
    ...[...chunked(items)].map((part): ReadReply => ({ type: "items", items: part })),
    ...[...chunked(rules)].map((part): ReadReply => ({ type: "rules", rules: part })),
    ...[...chunked(searches)].map((part): ReadReply => ({ type: "searches", searches: part })),
    { type: "done", meta },
  ];
  let next = 0;
  return { next: async () => replies[next++] as ReadReply, close() {} };
}

/**
 * Stages an import on an `IMPORT_PORT` port. Each `items` part waits for the
 * background's `held`, so neither side holds more than one part's page text.
 * When the browser closes the port before the commit (Chrome stops an idle
 * service worker), the next request stages it again from the start. A port that
 * closes during the commit leaves the outcome unknown.
 */
class Import implements ImportJob {
  format: ImportJob["format"] = "html";
  source: ImportJob["source"] = "file";
  #parts: (() => PartReader) | undefined;
  #connection: Connection<ImportMessage, ImportReply> | undefined;
  #reading: PartReader | undefined;
  #seq = 0;
  #total = 0;

  constructor(
    parts: () => PartReader,
    readonly done: (done: Done) => void,
  ) {
    this.#parts = parts;
  }

  async stage(progress?: (sent: number, total: number) => void): Promise<Connection<ImportMessage, ImportReply>> {
    if (this.#connection?.open === true) return this.#connection;
    const open = this.#parts;
    if (open === undefined) throw new Error("the import is closed");
    const connection = new Connection<ImportMessage, ImportReply>(IMPORT_PORT);
    this.#connection = connection;
    const reader = open();
    this.#reading = reader;
    let sent = 0;
    try {
      for (;;) {
        const part = await reader.next();
        switch (part.type) {
          case "error":
            throw new Unreadable(part);
          case "meta":
            this.format = part.meta.format;
            this.source = part.meta.source;
            connection.post({ type: "begin", meta: part.meta });
            break;
          case "folders":
            connection.post(part);
            break;
          case "rules":
            connection.post(part);
            break;
          case "searches":
            connection.post(part);
            break;
          case "items": {
            const reply = await connection.ask({ type: "items", seq: ++this.#seq, items: part.items });
            if (reply.type === "failed") throw new BackgroundError(reply.error);
            sent += part.items.length;
            if (progress !== undefined) {
              progress(sent, Math.max(sent, this.#total));
              await yieldToPage();
            }
            break;
          }
          case "done":
            this.source = part.meta.source;
            connection.post({ type: "meta", meta: part.meta });
            this.#total = sent;
            return connection;
        }
      }
    } catch (error) {
      connection.disconnect();
      throw error;
    } finally {
      reader.close();
      if (this.#reading === reader) this.#reading = undefined;
    }
  }

  async #ask(type: "plan" | "commit", parent: string | null, progress?: (sent: number, total: number) => void): Promise<ImportReply> {
    const connection = await this.stage(progress);
    const seq = ++this.#seq;
    const reply = await connection.ask({ type, seq, parent: parent as Id | null });
    if (reply.type === "failed") throw new BackgroundError(reply.error);
    return reply;
  }

  async preview(parent: string | null): Promise<ImportPreview> {
    let reply: ImportReply;
    try {
      reply = await this.#ask("plan", parent);
    } catch (error) {
      if (!(error instanceof Disconnected)) throw error;
      reply = await this.#ask("plan", parent);
    }
    if (reply.type === "missing" || reply.type === "too-large") return { status: reply.type };
    if (reply.type !== "planned") throw new Error(`unexpected reply ${reply.type}`);
    return { status: "planned", report: reply.report };
  }

  async run(parent: string | null, progress: (sent: number, total: number, writing: boolean) => void): Promise<ImportOutcome> {
    let reply: ImportReply;
    try {
      // Stages again if the port closed while the preview showed.
      const connection = await this.stage((sent, total) => progress(sent, total, false));
      progress(this.#total, this.#total, true);
      const seq = ++this.#seq;
      reply = await connection.ask({ type: "commit", seq, parent: parent as Id | null });
    } catch (error) {
      if (error instanceof Disconnected) return { status: "interrupted" };
      throw error;
    }
    if (reply.type === "failed") throw new BackgroundError(reply.error);
    if (reply.type === "missing" || reply.type === "too-large") return { status: reply.type };
    if (reply.type !== "imported") throw new Error(`unexpected reply ${reply.type}`);
    this.close();
    if (reply.done !== undefined) this.done(reply.done);
    return { status: "imported", report: reply.report, ...(reply.done && { group: reply.done.group }) };
  }

  close(): void {
    this.#parts = undefined;
    this.#reading?.close();
    this.#connection?.disconnect();
    this.#connection = undefined;
  }
}

async function staged(job: Import, signal: AbortSignal | undefined): Promise<ReadResult> {
  const aborted = () => signal?.aborted === true;
  if (aborted()) return { status: "canceled" };
  const abort = () => job.close();
  signal?.addEventListener("abort", abort);
  try {
    try {
      await job.stage();
    } catch (error) {
      if (!(error instanceof Disconnected)) throw error;
      await job.stage();
    }
    return { status: "read", job };
  } catch (error) {
    job.close();
    if (aborted()) return { status: "canceled" };
    if (error instanceof Unreadable) {
      if (error.reply.problem === "failed") throw new Error(error.reply.message, { cause: error });
      return { status: "error", message: error.reply.message };
    }
    throw error;
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}

/** `bkmrk-2026-11-27.json`, by the local date. */
function exportName(format: "json" | "html", now: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `bkmrk-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.${format}`;
}

/** Uses a link, which needs no `downloads` permission. */
function download(blob: Blob, name: string): void {
  const address = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = address;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(address), REVOKE_MS);
}

export function transferSource(done: (done: Done) => void): TransferSource {
  return {
    read(file, format, signal): Promise<ReadResult> {
      return staged(new Import(() => fileParts(file, format), done), signal);
    },

    readBrowser() {
      // `permissions.request` must run in the click's own task, before any await.
      const granted = browser.permissions.request({ permissions: ["bookmarks"] });
      return (async () => {
        let allowed: boolean;
        try {
          allowed = await granted;
        } catch {
          return { status: "error", message: "This browser doesn't let extensions read its bookmarks." } as const;
        }
        if (!allowed) return { status: "denied" } as const;
        let parsed: ParsedImport;
        try {
          parsed = readBrowserBookmarks((await browser.bookmarks.getTree()) as BrowserBookmarkNode[]);
        } finally {
          await browser.permissions.remove({ permissions: ["bookmarks"] });
        }
        const result = await staged(new Import(() => parsedParts(parsed), done), undefined);
        if (result.status === "canceled") throw new Error("the read of the browser's bookmarks was canceled");
        return result;
      })();
    },

    async estimate() {
      const connection = new Connection<ExportMessage, ExportReply>(EXPORT_PORT);
      try {
        const reply = await connection.ask({ type: "estimate" });
        if (reply.type === "failed") throw new BackgroundError(reply.error);
        if (reply.type !== "estimate") throw new Error(`unexpected reply ${reply.type}`);
        return { bookmarks: reply.bookmarks, textBytes: reply.textBytes };
      } finally {
        connection.disconnect();
      }
    },

    async export(format, text, progress) {
      const connection = new Connection<ExportMessage, ExportReply>(EXPORT_PORT);
      const parts: Blob[] = [];
      let bytes = 0;
      try {
        connection.post({ type: "start", format, text });
        for (;;) {
          const reply = await connection.ask({ type: "next" });
          if (reply.type === "failed") throw new BackgroundError(reply.error);
          if (reply.type !== "chunk") throw new Error(`unexpected reply ${reply.type}`);
          const part = new Blob([reply.data]);
          parts.push(part);
          bytes += part.size;
          progress(bytes);
          if (reply.done) break;
        }
      } catch (error) {
        connection.disconnect();
        if (error instanceof Disconnected) throw new Error("The extension stopped during the export.", { cause: error });
        throw error;
      }
      const name = exportName(format, new Date());
      try {
        download(new Blob(parts, { type: format === "json" ? "application/json" : "text/html" }), name);
        // Tells the backup reminder. A background that stopped meanwhile loses the record, not the file.
        await connection.ask({ type: "saved" }).catch((error: unknown) => {
          if (!(error instanceof Disconnected)) throw error;
        });
      } finally {
        connection.disconnect();
      }
      return { name, bytes };
    },
  };
}
