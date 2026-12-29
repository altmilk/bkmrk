import { MAX_COLLECTION_DEPTH } from "./collections.ts";
import type { BookmarkDetails } from "./details.ts";
import type { RulePermission, Trigger } from "./records.ts";

export type FileFormat = "html" | "pocket-html" | "raindrop-csv" | "pocket-csv" | "pinboard-json" | "bkmrk-json";

export const FILE_FORMATS: readonly FileFormat[] = ["html", "pocket-html", "raindrop-csv", "pocket-csv", "pinboard-json", "bkmrk-json"];

export type ImportFormat = FileFormat | "browser";

export type ImportSource = "file" | "browser" | "raindrop" | "pinboard" | "pocket" | "bkmrk";

export const IMPORT_SOURCES: readonly ImportSource[] = ["file", "browser", "raindrop", "pinboard", "pocket", "bkmrk"];

export const TOP_LEVEL = -1;

export interface ImportFolder {
  name: string;
  parent: number;
}

/**
 * `folders` holds indexes into `ParsedImport.folders`, or `TOP_LEVEL`. The save
 * time is in milliseconds since the Unix epoch, or `undefined` when the file
 * gives none that reads. `staged` is the key under which the caller keeps the
 * page text outside the item.
 */
export interface ImportItem {
  address: string;
  title: string;
  notes: string;
  tags: string[];
  folders: number[];
  savedAt: number | undefined;
  archived: boolean;
  starred?: boolean;
  text?: string;
  staged?: number;
  details?: BookmarkDetails;
}

/** A sidebar view, with a collection named by its folder's index in `ParsedImport.folders`, or by `TOP_LEVEL` when the file doesn't hold it. */
export type ImportView = { type: "all" | "unfiled" | "archived" | "starred" } | { type: "tag"; tag: string } | { type: "collection"; folder: number };

/** What a scheduled rule runs on. `search` is an index into `ParsedImport.searches`, or -1 when the file doesn't hold the saved search. */
export type ImportScope = ImportView | { type: "saved"; search: number };

export type ImportTrigger = Exclude<Trigger, { type: "schedule" }> | { type: "schedule"; everyMinutes: number; view: ImportScope };

export interface ImportRule {
  name: string;
  code: string;
  trigger: ImportTrigger;
  enabled: boolean;
  permissions: RulePermission[];
}

export interface ImportSearch {
  name: string;
  query: string;
  view: ImportView;
}

/**
 * What a parser read from a file. `folders` lists each folder after the one it
 * is in, down to `MAX_COLLECTION_DEPTH`; `flattened` counts the deeper ones,
 * which merge into their ancestor at that depth. `unreadable` counts entries
 * that couldn't be read as bookmarks, rules, or saved searches.
 */
export interface ParsedImport {
  format: ImportFormat;
  source: ImportSource;
  items: ImportItem[];
  folders: ImportFolder[];
  flattened: number;
  rules: ImportRule[];
  searches: ImportSearch[];
  unreadable: number;
}

export class ImportError extends Error {
  override name = "ImportError";
}

/** `bytes` is the file's size. `length` limits are in UTF-16 code units, as `importLength` counts them. */
export const IMPORT_LIMITS = {
  items: 250_000,
  folders: 250_000,
  rules: 10_000,
  searches: 10_000,
  bytes: 256 * 1024 * 1024,
  length: 256 * 1024 * 1024,
  itemLength: 8 * 1024 * 1024,
} as const;

const grouped = (count: number) => String(count).replace(/\B(?=(\d{3})+$)/g, ",");

export function tooMany(what: "items" | "folders" | "rules" | "searches"): ImportError {
  const noun = what === "items" ? "bookmarks" : what === "searches" ? "saved searches" : what;
  return new ImportError(`The file has more than ${grouped(IMPORT_LIMITS[what])} ${noun}, the most bkmrk can import at once.`);
}

export function tooLarge(what: "file" | "content"): ImportError {
  return new ImportError(what === "file" ? `The file is larger than ${IMPORT_LIMITS.bytes / 1024 / 1024} MB, the most bkmrk can import at once.` : "The file has more than bkmrk can import at once.");
}

export function itemTooLarge(): ImportError {
  return new ImportError(`A bookmark in the file is larger than ${IMPORT_LIMITS.itemLength / 1024 / 1024} MB, the most bkmrk can import for one.`);
}

export function importLength(value: ImportItem | ImportFolder | ImportRule | ImportSearch): number {
  if ("address" in value) {
    let length = value.address.length + value.title.length + value.notes.length + (value.text?.length ?? 0) + value.folders.length + (value.details === undefined ? 0 : JSON.stringify(value.details).length);
    for (const tag of value.tags) length += tag.length;
    return length;
  }
  if ("code" in value) return value.name.length + value.code.length;
  if ("query" in value) return value.name.length + value.query.length;
  return value.name.length;
}

export class FolderList {
  readonly folders: ImportFolder[] = [];
  flattened = 0;
  readonly #targets: number[] = [];
  readonly #depths: number[] = [];
  readonly #named = new Map<string, number>();

  add(name: string, parent: number): number {
    if (this.#targets.length === IMPORT_LIMITS.folders) throw tooMany("folders");
    const depth = parent === TOP_LEVEL ? 0 : (this.#depths[parent] as number);
    const node = this.#targets.length;
    if (depth >= MAX_COLLECTION_DEPTH) {
      this.flattened++;
      this.#targets.push(this.index(parent));
      this.#depths.push(depth);
    } else {
      this.folders.push({ name, parent: this.index(parent) });
      this.#targets.push(this.folders.length - 1);
      this.#depths.push(depth + 1);
    }
    return node;
  }

  child(name: string, parent: number): number {
    const key = `${parent}/${name}`;
    const known = this.#named.get(key);
    if (known !== undefined) return known;
    const node = this.add(name, parent);
    this.#named.set(key, node);
    return node;
  }

  index(node: number): number {
    return node === TOP_LEVEL ? TOP_LEVEL : (this.#targets[node] as number);
  }
}
