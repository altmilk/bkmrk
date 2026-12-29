import {
  BkmrkJsonReader,
  detectFormat,
  IMPORT_LIMITS,
  ImportError,
  importLength,
  itemTooLarge,
  OutOfOrder,
  parseImport,
  tooLarge,
  type BkmrkJsonPart,
  type FileFormat,
  type ImportFolder,
  type ImportItem,
  type ImportRule,
  type ImportSearch,
} from "@bkmrk/core";
import { chunked, IMPORT_CHUNK, IMPORT_CHUNK_LENGTH, type ImportMeta } from "./transfer-protocol.ts";

/** The manager posts `read` once, then `next` after it has handled each reply but the last. */
export type ReadRequest = { type: "read"; file: File; format?: FileFormat } | { type: "next" };

/**
 * One reply per `read` or `next`: `meta`, then the parts, then `done`; or one
 * `error`. `unknown`: no importer reads the file's content. `invalid`: the
 * file is malformed or over `IMPORT_LIMITS`. `failed`: reading failed
 * unexpectedly.
 */
export type ReadReply =
  | { type: "meta"; meta: ImportMeta }
  | { type: "folders"; folders: ImportFolder[] }
  | { type: "items"; items: ImportItem[] }
  | { type: "rules"; rules: ImportRule[] }
  | { type: "searches"; searches: ImportSearch[] }
  | { type: "done"; meta: ImportMeta }
  | { type: "error"; problem: "unknown" | "invalid" | "failed"; message: string };

interface WorkerScope {
  postMessage(message: ReadReply): void;
  addEventListener(type: "message", listener: (event: MessageEvent<ReadRequest>) => void): void;
}

const HEAD_BYTES = 16 * 1024;

async function encodingOf(file: File): Promise<string> {
  const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  return head[0] === 0xff && head[1] === 0xfe ? "utf-16le" : head[0] === 0xfe && head[1] === 0xff ? "utf-16be" : "utf-8";
}

class Held {
  #length = 0;

  add(value: ImportItem | ImportFolder | ImportRule | ImportSearch): void {
    if ("address" in value) {
      const length = importLength(value);
      if (length > IMPORT_LIMITS.itemLength) throw itemTooLarge();
      this.#length += length - (value.text?.length ?? 0);
    } else this.#length += importLength(value);
    if (this.#length > IMPORT_LIMITS.length) throw tooLarge("content");
  }
}

async function* whole(file: File, encoding: string, format: FileFormat): AsyncGenerator<ReadReply> {
  if (file.size > IMPORT_LIMITS.bytes) throw tooLarge("file");
  const { items, folders, rules, searches, ...meta } = parseImport(new TextDecoder(encoding).decode(await file.arrayBuffer()), format);
  const held = new Held();
  for (const element of [...items, ...folders, ...rules, ...searches]) held.add(element);
  for (const part of chunked(folders)) yield { type: "folders", folders: part };
  for (const part of chunked(items)) yield { type: "items", items: part };
  for (const part of chunked(rules)) yield { type: "rules", rules: part };
  for (const part of chunked(searches)) yield { type: "searches", searches: part };
  yield { type: "done", meta };
}

async function* streamed(file: File, encoding: string): AsyncGenerator<ReadReply> {
  const reader = new BkmrkJsonReader();
  const held = new Held();
  let items: ImportItem[] = [];
  let length = 0;
  const parts = function* (read: BkmrkJsonPart[]): Generator<ReadReply> {
    for (const part of read) {
      if (part.type !== "item") {
        for (const element of part.type === "folders" ? part.folders : part.type === "rules" ? part.rules : part.searches) held.add(element);
        if (part.type === "folders") for (const chunk of chunked(part.folders)) yield { type: "folders", folders: chunk };
        else if (part.type === "rules") for (const chunk of chunked(part.rules)) yield { type: "rules", rules: chunk };
        else for (const chunk of chunked(part.searches)) yield { type: "searches", searches: chunk };
        continue;
      }
      held.add(part.item);
      const size = importLength(part.item);
      if (items.length > 0 && (items.length === IMPORT_CHUNK || length + size > IMPORT_CHUNK_LENGTH)) {
        yield { type: "items", items };
        items = [];
        length = 0;
      }
      items.push(part.item);
      length += size;
    }
  };
  const text = file.stream().pipeThrough(new TextDecoderStream(encoding)).getReader();
  for (;;) {
    const { done, value } = await text.read();
    if (done) break;
    yield* parts(reader.push(value));
  }
  const rest = reader.end();
  // The rules and saved searches come after every bookmark.
  if (items.length > 0) yield { type: "items", items };
  items = [];
  yield* parts(rest);
  yield { type: "done", meta: { format: "bkmrk-json", source: "bkmrk", ...reader.counts } };
}

async function* read(file: File, format: FileFormat | undefined): AsyncGenerator<ReadReply> {
  const encoding = await encodingOf(file);
  const head = new TextDecoder(encoding).decode(await file.slice(0, HEAD_BYTES).arrayBuffer(), { stream: true });
  const chosen = format ?? detectFormat(head, file.name);
  if (chosen === undefined) {
    if (/^\uFEFF?\s*\{\s*"format"\s*:\s*"bkmrk-rule"/.test(head)) {
      yield { type: "error", problem: "invalid", message: "This file is a single rule. Add it in Rules: choose New, then Open a rule file." };
      return;
    }
    yield { type: "error", problem: "unknown", message: "bkmrk doesn't recognize this file. If you know its format, choose it below." };
    return;
  }
  yield { type: "meta", meta: { format: chosen, source: chosen === "bkmrk-json" ? "bkmrk" : "file", flattened: 0, unreadable: 0 } };
  if (chosen !== "bkmrk-json") {
    yield* whole(file, encoding, chosen);
    return;
  }
  try {
    yield* streamed(file, encoding);
  } catch (error) {
    // `BkmrkJsonReader` throws `OutOfOrder` before it returns any bookmark, so none is returned twice.
    if (!(error instanceof OutOfOrder)) throw error;
    if (file.size > IMPORT_LIMITS.bytes) throw new ImportError(`${error.message} bkmrk can only read files like this up to ${IMPORT_LIMITS.bytes / 1024 / 1024} MB.`);
    yield* whole(file, encoding, chosen);
  }
}

const scope = globalThis as unknown as WorkerScope;
let parts: AsyncGenerator<ReadReply> | undefined;

async function post(): Promise<void> {
  if (parts === undefined) return;
  try {
    const next = await parts.next();
    if (next.done === true) return;
    scope.postMessage(next.value);
  } catch (error) {
    parts = undefined;
    if (error instanceof ImportError) scope.postMessage({ type: "error", problem: "invalid", message: error.message });
    else scope.postMessage({ type: "error", problem: "failed", message: error instanceof Error ? error.message : String(error) });
  }
}

// One part per request, so the page holds one part at a time.
scope.addEventListener("message", (event) => {
  const request = event.data;
  if (request.type === "read") parts = read(request.file, request.format);
  void post();
});
