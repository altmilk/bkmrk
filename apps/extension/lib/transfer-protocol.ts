import { FILE_FORMATS, IMPORT_SOURCES, importLength, type Id, type ImportFolder, type ImportItem, type ImportReport, type ImportRule, type ImportSearch, type ParsedImport } from "@bkmrk/core";
import type { Done } from "./protocol.ts";

/**
 * A page imports over this port: `begin`, then `folders`, `items`, `rules`, and
 * `searches` messages (`chunked`), `meta` when the counts in `begin` changed,
 * then `plan` and `commit`. Send the next `items` only after `held`, so the
 * background holds one message's page text at most. Nothing is written before
 * `commit`, which writes everything in one transaction; closing the port
 * before it drops what was sent. `ping` keeps the background running.
 */
export const IMPORT_PORT = "import";

export const IMPORT_CHUNK = 1000;

/** About the most UTF-16 code units (`importLength`) one message carries; a larger element goes alone. */
export const IMPORT_CHUNK_LENGTH = 4 * 1024 * 1024;

/** How often a page waiting on a reply pings the background to keep it running. */
export const PING_MS = 5000;

export type ImportMeta = Omit<ParsedImport, "items" | "folders" | "rules" | "searches">;

export type ImportMessage =
  | { type: "begin"; meta: ImportMeta }
  | { type: "folders"; folders: ImportFolder[] }
  | { type: "meta"; meta: ImportMeta }
  | { type: "items"; seq: number; items: ImportItem[] }
  | { type: "rules"; rules: ImportRule[] }
  | { type: "searches"; searches: ImportSearch[] }
  | { type: "plan" | "commit"; seq: number; parent: Id | null }
  | { type: "ping" };

/**
 * `held`: the background holds the `items` message. `planned`: what a commit
 * would do. `imported`: `done` is absent when nothing changed. `missing`: the
 * collection to import into doesn't exist. `too-large`: the port held more than
 * `IMPORT_LIMITS` allows, so the background dropped it all.
 */
export type ImportReply = { seq: number } & (
  | { type: "held" }
  | { type: "planned"; report: ImportReport }
  | { type: "imported"; report: ImportReport; done?: Done }
  | { type: "missing" }
  | { type: "too-large" }
  | { type: "failed"; error: string }
);

export function* chunked<T extends ImportFolder | ImportItem | ImportRule | ImportSearch>(list: readonly T[]): Generator<T[]> {
  let chunk: T[] = [];
  let length = 0;
  for (const element of list) {
    const size = importLength(element);
    if (chunk.length > 0 && (chunk.length === IMPORT_CHUNK || length + size > IMPORT_CHUNK_LENGTH)) {
      yield chunk;
      chunk = [];
      length = 0;
    }
    chunk.push(element);
    length += size;
  }
  if (chunk.length > 0) yield chunk;
}

/**
 * A page exports over this port: `estimate` or `start`, then `next` until a
 * chunk says `done`. The records are read in one transaction at `start`, but
 * page text is read as the export goes.
 */
export const EXPORT_PORT = "export";

/** In UTF-16 code units. */
export const EXPORT_CHUNK = 1 << 20;

export type ExportMessage = { type: "estimate" } | { type: "start"; format: "json" | "html"; text: boolean } | { type: "next" } | { type: "saved" } | { type: "ping" };

export type ExportReply =
  | { type: "estimate"; bookmarks: number; textBytes: number }
  | { type: "chunk"; data: string; done: boolean }
  | { type: "saved" }
  | { type: "failed"; error: string };

const isString = (value: unknown): value is string => typeof value === "string";
const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every(isString);
const isIndex = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= -1;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

function isItem(value: unknown): value is ImportItem {
  if (!isObject(value)) return false;
  const { address, title, notes, tags, folders, savedAt, archived, starred, text, staged, details } = value;
  return (
    isString(address) &&
    isString(title) &&
    isString(notes) &&
    isStrings(tags) &&
    Array.isArray(folders) &&
    folders.every(isIndex) &&
    (savedAt === undefined || (typeof savedAt === "number" && Number.isFinite(savedAt))) &&
    typeof archived === "boolean" &&
    (starred === undefined || typeof starred === "boolean") &&
    (text === undefined || isString(text)) &&
    staged === undefined &&
    (details === undefined || isObject(details))
  );
}

const VIEW_TYPES = ["all", "unfiled", "archived", "starred", "tag", "collection", "saved"];

function isView(value: unknown, saved: boolean): boolean {
  if (!isObject(value) || !VIEW_TYPES.includes(value.type as string) || (!saved && value.type === "saved")) return false;
  if (value.type === "tag") return isString(value.tag);
  if (value.type === "collection") return isIndex(value.folder);
  if (value.type === "saved") return isIndex(value.search);
  return true;
}

function isRule(value: unknown): value is ImportRule {
  if (!isObject(value)) return false;
  const { name, code, trigger, enabled, permissions } = value;
  const triggered = isObject(trigger) && (trigger.type !== "schedule" || (typeof trigger.everyMinutes === "number" && isView(trigger.view, true)));
  return isString(name) && isString(code) && triggered && typeof enabled === "boolean" && isStrings(permissions);
}

function isSearch(value: unknown): value is ImportSearch {
  return isObject(value) && isString(value.name) && isString(value.query) && isView(value.view, false);
}

function isFolder(value: unknown): value is ImportFolder {
  return isObject(value) && isString(value.name) && isIndex(value.parent);
}

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

function isMeta(value: unknown): value is ImportMeta {
  if (!isObject(value)) return false;
  const { format, source, flattened, unreadable } = value;
  return (format === "browser" || FILE_FORMATS.includes(format as never)) && IMPORT_SOURCES.includes(source as never) && isCount(flattened) && isCount(unreadable);
}

const isChunk = (value: unknown, element: (value: unknown) => boolean): boolean => Array.isArray(value) && value.length <= IMPORT_CHUNK && value.every(element);

export function isImportMessage(message: unknown): message is ImportMessage {
  if (!isObject(message)) return false;
  switch (message.type) {
    case "begin":
    case "meta":
      return isMeta(message.meta);
    case "folders":
      return isChunk(message.folders, isFolder);
    case "items":
      return Number.isSafeInteger(message.seq) && isChunk(message.items, isItem);
    case "rules":
      return isChunk(message.rules, isRule);
    case "searches":
      return isChunk(message.searches, isSearch);
    case "plan":
    case "commit":
      return Number.isSafeInteger(message.seq) && (message.parent === null || isString(message.parent));
    case "ping":
      return true;
    default:
      return false;
  }
}

export function isExportMessage(message: unknown): message is ExportMessage {
  if (!isObject(message)) return false;
  switch (message.type) {
    case "estimate":
    case "next":
    case "saved":
    case "ping":
      return true;
    case "start":
      return (message.format === "json" || message.format === "html") && typeof message.text === "boolean";
    default:
      return false;
  }
}
