import { collectionParents } from "./collections.ts";
import type { Id } from "./id.ts";
import { FolderList, IMPORT_LIMITS, ImportError, itemTooLarge, TOP_LEVEL, tooMany, type ImportFolder, type ImportItem, type ImportRule, type ImportScope, type ImportSearch, type ImportTrigger, type ImportView, type ParsedImport } from "./import-model.ts";
import { prepareDetails, type BookmarkDetails } from "./details.ts";
import { checkJsonShape, readTime } from "./import-values.ts";
import { isLive, isStarred, normalizeField, RULE_PERMISSIONS, SPECS, type Bookmark, type Collection, type Rule, type RulePermission, type SavedFilter } from "./records.ts";
import type { PatternRow } from "./patterns.ts";
import { stampTime } from "./stamp.ts";

export const EXPORT_FORMAT = "bkmrk";

/**
 * The `version` of the export format this code writes. It reads every
 * version up to it: version 1 has no `searches`, and a scheduled rule's
 * trigger there names no view.
 */
export const EXPORT_VERSION = 2;

export interface ExportLibrary {
  bookmarks: readonly Bookmark[];
  collections: readonly Collection[];
  rules: readonly Rule[];
  filters: readonly SavedFilter[];
  patterns?: readonly PatternRow[];
}

export const EXPORT_BATCH = 500;

export interface JsonExportOptions {
  /** Milliseconds since the Unix epoch. */
  now: number;
  texts?: (bookmarks: readonly Bookmark[]) => Promise<readonly string[]>;
  details?: (bookmarks: readonly Bookmark[]) => Promise<readonly (BookmarkDetails | undefined)[]>;
}

/**
 * Writes the library as a bkmrk export in chunks of JSON text that join into
 * one document:
 *
 * ```json
 * { "format": "bkmrk", "version": 2, "exportedAt": "…", "pageText": false,
 *   "collections": [{ "id": "…", "name": "…", "parent": null }],
 *   "bookmarks": [{ "address": "…", "title": "…", "notes": "…", "tags": [], "collections": ["…"],
 *                   "archived": false, "starred": false, "savedAt": "…", "changedAt": "…", "text": "…",
 *                   "details": { "type": "recipe", "ingredients": ["…"] } }],
 *   "searches": [{ "id": "…", "name": "…", "query": "tag:news", "view": { "type": "collection", "id": "…" } }],
 *   "rules": [{ "name": "…", "code": "…", "trigger": { "type": "schedule", "everyMinutes": 60, "view": { "type": "saved", "id": "…" } },
 *               "enabled": true, "permissions": ["network"] }],
 *   "patterns": [{ "host": "x.com", "pattern": { "path": [{ "tag": "article" }] }, "taught": 1795924132380 }] }
 * ```
 *
 * Collections come parents first. Times are ISO 8601, except in `details` and
 * `patterns`, which hold milliseconds since the Unix epoch. Imports don't read
 * `patterns`.
 */
export async function* exportJson(library: ExportLibrary, options: JsonExportOptions): AsyncGenerator<string> {
  const parents = collectionParents(library.collections);
  const live = new Set(parents.keys());
  const collections = treeOrder(library.collections, parents).map((collection) => ({ id: collection.id, name: collection.name, parent: parents.get(collection.id) ?? null }));
  const head = { format: EXPORT_FORMAT, version: EXPORT_VERSION, exportedAt: new Date(options.now).toISOString(), pageText: options.texts !== undefined };
  yield `${JSON.stringify(head).slice(0, -1)},\n"collections": [${collections.map((item) => `\n${JSON.stringify(item)}`).join(",")}\n],\n"bookmarks": [`;

  const bookmarks = library.bookmarks.filter(isLive);
  for (let i = 0; i < bookmarks.length; i += EXPORT_BATCH) {
    const batch = bookmarks.slice(i, i + EXPORT_BATCH);
    const texts = options.texts === undefined ? undefined : await options.texts(batch);
    const details = options.details === undefined ? undefined : await options.details(batch);
    const lines = batch.map((bookmark, j) => {
      const text = texts?.[j];
      const typed = details?.[j];
      return JSON.stringify({
        address: bookmark.address,
        title: bookmark.title,
        notes: bookmark.notes,
        tags: bookmark.tags,
        collections: bookmark.collections.filter((id) => live.has(id)),
        archived: bookmark.archived,
        starred: isStarred(bookmark),
        savedAt: new Date(bookmark.createdAt).toISOString(),
        changedAt: new Date(stampTime(bookmark.changed)).toISOString(),
        ...(text !== undefined && text !== "" && { text }),
        ...(typed !== undefined && { details: typed }),
      });
    });
    yield `${i === 0 ? "" : ","}\n${lines.join(",\n")}`;
  }

  const searches = library.filters.filter(isLive).map((filter) => ({ id: filter.id, name: filter.name, query: filter.query, view: filter.view }));
  const rules = library.rules.filter(isLive).map((rule) => ({ name: rule.name, code: rule.code, trigger: rule.trigger, enabled: rule.enabled, permissions: rule.permissions }));
  const list = (items: readonly unknown[]) => items.map((item) => `\n${JSON.stringify(item)}`).join(",");
  const patterns = (library.patterns ?? []).map(({ host, pattern, taught }) => ({ host, pattern, taught }));
  yield `\n],\n"searches": [${list(searches)}\n],\n"rules": [${list(rules)}\n],\n"patterns": [${list(patterns)}\n]\n}\n`;
}

export function treeOrder(collections: readonly Collection[], parents: ReadonlyMap<Id, Id | null>): Collection[] {
  const children = new Map<Id | null, Collection[]>();
  for (const collection of [...collections].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (!parents.has(collection.id)) continue;
    const parent = parents.get(collection.id) ?? null;
    const list = children.get(parent) ?? [];
    list.push(collection);
    children.set(parent, list);
  }
  const ordered: Collection[] = [];
  const pending = [...(children.get(null) ?? [])].reverse();
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    ordered.push(next);
    const inside = children.get(next.id) ?? [];
    for (let i = inside.length - 1; i >= 0; i--) pending.push(inside[i] as Collection);
  }
  return ordered;
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === "string" ? value : "");

/**
 * Reads a bkmrk export of any version up to `EXPORT_VERSION`. A collection
 * whose parent the file doesn't list, or that is in a cycle, goes to the top
 * level. A version 1 schedule names no view and runs on All bookmarks. Entries
 * that aren't valid count as unreadable. Throws `ImportError` for a document
 * that isn't an export this code reads.
 */
export function readBkmrkJson(source: string): ParsedImport {
  let document: unknown;
  const json = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  checkJsonShape(json);
  try {
    document = JSON.parse(json);
  } catch {
    throw new ImportError("The file isn't valid JSON.");
  }
  if (!isObject(document)) throw new ImportError("The file isn't a bkmrk export.");
  checkHead(document);

  const listed = Array.isArray(document.collections) ? document.collections.filter(isObject) : [];
  const nodes = collectionNodes(listed);
  const counts = { unreadable: 0 };
  const items: ImportItem[] = [];
  for (const bookmark of Array.isArray(document.bookmarks) ? document.bookmarks : []) {
    const item = readBookmark(bookmark, nodes);
    if (item === undefined) {
      counts.unreadable++;
      continue;
    }
    if (items.length === IMPORT_LIMITS.items) throw tooMany("items");
    items.push(item);
  }
  const { searches, rules } = readSearchesAndRules(Array.isArray(document.searches) ? document.searches : [], Array.isArray(document.rules) ? document.rules : [], nodes, counts);
  return { format: "bkmrk-json", source: "bkmrk", items, folders: nodes.list.folders, flattened: nodes.list.flattened, rules, searches, unreadable: counts.unreadable };
}

export type BkmrkJsonPart = { type: "folders"; folders: ImportFolder[] } | { type: "item"; item: ImportItem } | { type: "searches"; searches: ImportSearch[] } | { type: "rules"; rules: ImportRule[] };

/** Thrown when an export's bookmarks come before its collections, which only `readBkmrkJson` reads. */
export class OutOfOrder extends ImportError {
  constructor() {
    super("The file's bookmarks come before its collections.");
  }
}

interface ScannedValue {
  pieces: string[];
  length: number;
  kind: "string" | "nested" | "scalar";
  depth: number;
  inString: boolean;
  escape: boolean;
}

const LISTS = new Set(["collections", "bookmarks", "searches", "rules"]);

const isSpace = (code: number) => code === 0x20 || code === 0x0a || code === 0x0d || code === 0x09;

/**
 * Reads a bkmrk export as `readBkmrkJson` does, but from text that arrives in
 * pieces (`push`, then `end`), so memory doesn't grow with the bookmarks. The
 * file must hold its collections before its bookmarks, as `exportJson` writes
 * them; otherwise it throws `OutOfOrder` before it returns any bookmark.
 * `counts` is complete once `end` returns.
 */
export class BkmrkJsonReader {
  #state: "start" | "key" | "colon" | "value" | "after" | "element" | "afterElement" | "done" = "start";
  #first = true;
  #key = "";
  #head: Json = {};
  #value: ScannedValue | undefined;
  #collections: Json[] = [];
  #nodes: Nodes | undefined;
  #searches: unknown[] = [];
  #rules: unknown[] = [];
  #items = 0;
  #unreadable = 0;
  #out: BkmrkJsonPart[] = [];

  get counts(): { flattened: number; unreadable: number } {
    return { flattened: this.#nodes?.list.flattened ?? 0, unreadable: this.#unreadable };
  }

  push(text: string): BkmrkJsonPart[] {
    let i = this.#first && text.charCodeAt(0) === 0xfeff ? 1 : 0;
    if (text.length > 0) this.#first = false;
    while (i < text.length) {
      if (this.#value !== undefined) {
        i = this.#scan(text, i);
        continue;
      }
      const code = text.charCodeAt(i);
      if (isSpace(code)) {
        i++;
        continue;
      }
      const char = text[i] as string;
      switch (this.#state) {
        case "start":
          if (char !== "{") throw new ImportError("The file isn't a bkmrk export.");
          this.#state = "key";
          i++;
          break;
        case "key":
          if (char === "}") {
            this.#state = "done";
            i++;
          } else if (char === '"') this.#begin("string");
          else throw invalid();
          break;
        case "colon":
          if (char !== ":") throw invalid();
          this.#state = "value";
          i++;
          break;
        case "value":
          if (char === "[" && LISTS.has(this.#key)) {
            this.#open();
            this.#state = "element";
            i++;
          } else this.#begin(char === '"' ? "string" : char === "{" || char === "[" ? "nested" : "scalar");
          break;
        case "after":
          if (char === ",") this.#state = "key";
          else if (char === "}") this.#state = "done";
          else throw invalid();
          i++;
          break;
        case "element":
          if (char === "]") {
            this.#close();
            this.#state = "after";
            i++;
          } else this.#begin(char === '"' ? "string" : char === "{" || char === "[" ? "nested" : "scalar");
          break;
        case "afterElement":
          if (char === ",") this.#state = "element";
          else if (char === "]") {
            this.#close();
            this.#state = "after";
          } else throw invalid();
          i++;
          break;
        case "done":
          throw invalid();
      }
    }
    return this.#out.splice(0);
  }

  end(): BkmrkJsonPart[] {
    if (this.#value?.kind === "scalar") this.#finish();
    if (this.#state !== "done") throw invalid();
    checkHead(this.#head);
    if (this.#nodes === undefined) this.#emitFolders();
    const counts = { unreadable: this.#unreadable };
    const { searches, rules } = readSearchesAndRules(this.#searches, this.#rules, this.#nodes as Nodes, counts);
    this.#unreadable = counts.unreadable;
    this.#searches = [];
    this.#rules = [];
    if (searches.length > 0) this.#out.push({ type: "searches", searches });
    if (rules.length > 0) this.#out.push({ type: "rules", rules });
    return this.#out.splice(0);
  }

  #begin(kind: "string" | "nested" | "scalar"): void {
    this.#value = { pieces: [], length: 0, kind, depth: 0, inString: false, escape: false };
  }

  #scan(text: string, start: number): number {
    const value = this.#value as ScannedValue;
    let i = start;
    let ended = false;
    if (value.kind === "scalar") {
      while (i < text.length) {
        const code = text.charCodeAt(i);
        if (code === 0x2c || code === 0x5d || code === 0x7d || isSpace(code)) {
          ended = true;
          break;
        }
        i++;
      }
    } else {
      for (; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (value.escape) value.escape = false;
        else if (value.inString) {
          if (code === 0x5c) value.escape = true;
          else if (code === 0x22) {
            value.inString = false;
            if (value.kind === "string") {
              i++;
              ended = true;
              break;
            }
          }
        } else if (code === 0x22) value.inString = true;
        else if (value.kind === "nested") {
          if (code === 0x7b || code === 0x5b) value.depth++;
          else if (code === 0x7d || code === 0x5d) {
            if (--value.depth === 0) {
              i++;
              ended = true;
              break;
            }
          }
        }
      }
    }
    value.pieces.push(start === 0 && i === text.length ? text : text.slice(start, i));
    value.length += i - start;
    if (value.length > IMPORT_LIMITS.itemLength) throw itemTooLarge();
    if (ended) this.#finish();
    return i;
  }

  #finish(): void {
    const value = this.#value as ScannedValue;
    this.#value = undefined;
    const source = value.pieces.length === 1 ? (value.pieces[0] as string) : value.pieces.join("");
    let parsed: unknown;
    try {
      parsed = JSON.parse(source);
    } catch {
      throw invalid();
    }
    switch (this.#state) {
      case "key":
        this.#key = parsed as string;
        this.#state = "colon";
        return;
      case "value":
        this.#head[this.#key] = parsed;
        if (this.#key === "format" || this.#key === "version") checkHead({ format: EXPORT_FORMAT, version: EXPORT_VERSION, ...this.#head });
        this.#state = "after";
        return;
      case "element":
        this.#element(parsed);
        this.#state = "afterElement";
        return;
      default:
        throw invalid();
    }
  }

  #open(): void {
    if (this.#key === "bookmarks" && this.#nodes === undefined) {
      if (this.#collections.length > 0 || !("collections" in this.#head)) throw new OutOfOrder();
      this.#emitFolders();
    }
    if (this.#key === "collections" && this.#nodes !== undefined) throw new OutOfOrder();
  }

  #close(): void {
    if (this.#key === "collections") this.#emitFolders();
  }

  #emitFolders(): void {
    this.#nodes = collectionNodes(this.#collections);
    this.#collections = [];
    this.#out.push({ type: "folders", folders: this.#nodes.list.folders });
  }

  #element(value: unknown): void {
    switch (this.#key) {
      case "collections":
        if (!isObject(value)) return;
        if (this.#collections.length === IMPORT_LIMITS.folders) throw tooMany("folders");
        this.#collections.push(value);
        return;
      case "bookmarks": {
        const item = readBookmark(value, this.#nodes as Nodes);
        if (item === undefined) {
          this.#unreadable++;
          return;
        }
        if (this.#items === IMPORT_LIMITS.items) throw tooMany("items");
        this.#items++;
        this.#out.push({ type: "item", item });
        return;
      }
      case "searches":
        if (this.#searches.length === 2 * IMPORT_LIMITS.searches) throw tooMany("searches");
        this.#searches.push(value);
        return;
      case "rules":
        if (this.#rules.length === 2 * IMPORT_LIMITS.rules) throw tooMany("rules");
        this.#rules.push(value);
        return;
    }
  }
}

const invalid = () => new ImportError("The file isn't valid JSON.");

function checkHead(head: Json): void {
  if (head.format !== EXPORT_FORMAT) throw new ImportError("The file isn't a bkmrk export.");
  if (typeof head.version !== "number" || head.version > EXPORT_VERSION) throw new ImportError("The file comes from a newer version of bkmrk.");
}

type Nodes = ReturnType<typeof collectionNodes>;

function readBookmark(bookmark: unknown, nodes: Nodes): ImportItem | undefined {
  if (!isObject(bookmark) || typeof bookmark.address !== "string") return undefined;
  const details = prepareDetails(bookmark.details, bookmark.address);
  const collections = Array.isArray(bookmark.collections) ? bookmark.collections.flatMap((id) => (typeof id === "string" && nodes.byId.has(id) ? [nodes.list.index(nodes.byId.get(id) as number)] : [])) : [];
  return {
    address: bookmark.address.trim(),
    title: text(bookmark.title),
    notes: text(bookmark.notes),
    tags: Array.isArray(bookmark.tags) ? bookmark.tags.filter((tag): tag is string => typeof tag === "string") : [],
    folders: collections,
    savedAt: readTime(typeof bookmark.savedAt === "string" || typeof bookmark.savedAt === "number" ? bookmark.savedAt : undefined),
    archived: bookmark.archived === true,
    starred: bookmark.starred === true,
    ...(typeof bookmark.text === "string" && { text: bookmark.text }),
    ...(details !== undefined && { details }),
  };
}

function readSearchesAndRules(listedSearches: readonly unknown[], listedRules: readonly unknown[], nodes: Nodes, counts: { unreadable: number }): { searches: ImportSearch[]; rules: ImportRule[] } {
  const views: ViewReaders = {
    collection: (id) => ({ type: "collection", folder: typeof id === "string" && nodes.byId.has(id) ? nodes.list.index(nodes.byId.get(id) as number) : TOP_LEVEL }),
    search: (id) => ({ type: "saved", search: typeof id === "string" ? (searchIndex.get(id) ?? -1) : -1 }),
  };

  const searches: ImportSearch[] = [];
  const searchIndex = new Map<string, number>();
  for (const search of listedSearches) {
    if (!isObject(search) || typeof search.name !== "string") {
      counts.unreadable++;
      continue;
    }
    if (searches.length === IMPORT_LIMITS.searches) throw tooMany("searches");
    let read: ImportSearch;
    try {
      read = { name: search.name, query: normalizeField("filter", "query", search.query ?? ""), view: readView(search.view, views) };
    } catch {
      counts.unreadable++;
      continue;
    }
    if (typeof search.id === "string" && !searchIndex.has(search.id)) searchIndex.set(search.id, searches.length);
    searches.push(read);
  }

  const rules: ImportRule[] = [];
  for (const rule of listedRules) {
    if (!isObject(rule) || typeof rule.name !== "string" || typeof rule.code !== "string") {
      counts.unreadable++;
      continue;
    }
    if (rules.length === IMPORT_LIMITS.rules) throw tooMany("rules");
    let trigger: ImportTrigger;
    try {
      trigger = readTrigger(rule.trigger ?? { type: "manual" }, views);
    } catch {
      counts.unreadable++;
      continue;
    }
    const permissions = Array.isArray(rule.permissions) ? rule.permissions.filter((item): item is RulePermission => RULE_PERMISSIONS.includes(item as RulePermission)) : [];
    rules.push({ name: rule.name, code: rule.code, trigger, enabled: rule.enabled === true, permissions });
  }
  return { searches, rules };
}

interface ViewReaders {
  collection(id: unknown): Extract<ImportView, { type: "collection" }>;
  search(id: unknown): Extract<ImportScope, { type: "saved" }>;
}

function readView(value: unknown, views: ViewReaders): ImportView {
  if (isObject(value) && value.type === "collection") return views.collection(value.id);
  return normalizeField("filter", "view", value) as ImportView;
}

function readTrigger(value: unknown, views: ViewReaders): ImportTrigger {
  if (!isObject(value) || value.type !== "schedule") return normalizeField("rule", "trigger", value) as ImportTrigger;
  const { view, ...rest } = value;
  // Accepts any interval a merge does; the import plan maps it to an offered one.
  const checked = SPECS.rule.values.trigger.check({ ...rest, view: { type: "all" } }, "trigger") as Extract<ImportTrigger, { type: "schedule" }>;
  if (view === undefined) return checked;
  if (isObject(view) && view.type === "saved") return { ...checked, view: views.search(view.id) };
  return { ...checked, view: readView(view, views) };
}

/**
 * Reads an export's collections into folders, parents first. The first entry
 * with an id counts, and an entry whose parent is missing, or whose chain of
 * parents reaches a cycle, is at the top level.
 */
function collectionNodes(listed: readonly Json[]): { list: FolderList; byId: Map<string, number> } {
  const parentOf = new Map<string, string | null>();
  const nameOf = new Map<string, string>();
  for (const collection of listed) {
    if (typeof collection.id !== "string" || nameOf.has(collection.id)) continue;
    nameOf.set(collection.id, text(collection.name));
    parentOf.set(collection.id, typeof collection.parent === "string" ? collection.parent : null);
  }
  const looped = new Set<string>();
  const finished = new Set<string>();
  for (const start of nameOf.keys()) {
    const path: string[] = [];
    const onPath = new Set<string>();
    let at: string | null | undefined = start;
    while (at !== null && at !== undefined && nameOf.has(at) && !finished.has(at) && !onPath.has(at)) {
      path.push(at);
      onPath.add(at);
      at = parentOf.get(at);
    }
    const loops = (at !== null && at !== undefined && onPath.has(at)) || (at !== null && at !== undefined && looped.has(at));
    for (const id of path) {
      finished.add(id);
      if (loops) looped.add(id);
    }
  }
  const children = new Map<string | null, string[]>();
  for (const id of nameOf.keys()) {
    const parent = parentOf.get(id) ?? null;
    const shown = looped.has(id) || parent === null || !nameOf.has(parent) ? null : parent;
    const list = children.get(shown) ?? [];
    list.push(id);
    children.set(shown, list);
  }
  const list = new FolderList();
  const byId = new Map<string, number>();
  const queue = (children.get(null) ?? []).map((id) => ({ id, parent: TOP_LEVEL }));
  for (let i = 0; i < queue.length; i++) {
    const { id, parent } = queue[i] as { id: string; parent: number };
    const node = list.add(nameOf.get(id) as string, parent);
    byId.set(id, node);
    for (const child of children.get(id) ?? []) queue.push({ id: child, parent: node });
  }
  return { list, byId };
}
