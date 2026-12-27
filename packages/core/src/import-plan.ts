import { normalizeAddress } from "./address.ts";
import { MAX_AHEAD_MS } from "./apply.ts";
import { savedBookmark } from "./bookmarks.ts";
import { collectionParents, MAX_COLLECTION_DEPTH } from "./collections.ts";
import { prepareDetails, type BookmarkDetails } from "./details.ts";
import { OpError } from "./errors.ts";
import type { Id } from "./id.ts";
import { TOP_LEVEL, type ImportFolder, type ImportRule, type ImportScope, type ImportSearch, type ImportTrigger, type ImportView, type ParsedImport } from "./import-model.ts";
import type { Change } from "./ops.ts";
import { foldName } from "./organize.ts";
import { preparePageText, wellFormed } from "./page-text.ts";
import { isLive, isStarred, normalizeField, normalizeName, normalizeTag, offeredInterval, SPECS, type Bookmark, type Collection, type Rule, type SavedFilter, type Trigger } from "./records.ts";
import type { LibraryView, ListedView } from "./views.ts";

/** Results may include tombstones. */
export interface ImportReader {
  collections(): Promise<Collection[]>;
  bookmarksAtAny(addresses: readonly string[]): Promise<Bookmark[]>;
  tagInUse(tag: string): Promise<boolean>;
  rules(): Promise<Rule[]>;
  filters(): Promise<SavedFilter[]>;
  detailed(ids: readonly Id[]): Promise<Set<Id>>;
}

export interface ImportOptions {
  parent: Id | null;
  newId(): Id;
  /** The save time, in milliseconds since the Unix epoch, of bookmarks the file gives none. */
  now: number;
}

export type ImportSkip = "not-web" | "invalid" | "unreadable";

/** `collections` holds each collection as a path from the top. */
export interface ImportSample {
  address: string;
  title: string;
  tags: string[];
  collections: string[][];
  status: "add" | "merge";
}

/**
 * What an import does.
 * - `add`, `collections`, `tags`, `rules`, `searches`: what it creates.
 * - `merge`: bookmarks the library has that gain tags, collections, or a star.
 * - `details`: bookmarks the library has that gain only the file's details.
 * - `duplicates`: entries that merge into an earlier one with their address.
 * - `rescoped`: rules and saved searches whose view named a collection or
 *   saved search the file doesn't hold, and which use All bookmarks instead.
 * - `rescheduled`: rules whose interval isn't one of `SCHEDULE_MINUTES`.
 * - `flattened`: folders nested too deeply, merged into an ancestor.
 * - `undated`: new bookmarks that take the import's time.
 * - `droppedTags`: tags that can't be stored.
 * - `sample`: the first few bookmarks it adds or merges.
 */
export interface ImportReport {
  add: number;
  merge: number;
  details: number;
  unchanged: number;
  duplicates: number;
  skipped: [reason: ImportSkip, count: number][];
  collections: number;
  tags: number;
  rules: number;
  searches: number;
  rescoped: number;
  rescheduled: number;
  flattened: number;
  undated: number;
  droppedTags: number;
  sample: ImportSample[];
}

export interface ImportPlan {
  changes: Change[];
  report: ImportReport;
  /** The `staged` key of each new bookmark whose page text is staged; its create sets no text. */
  staged: Map<Id, number>;
  details: Map<Id, BookmarkDetails>;
}

const SAMPLE_SIZE = 5;
const UNTITLED_FOLDER = "Untitled folder";
const MAX_NAME = 200;

const PREPARE_SLICE = 2000;

/** A bookmark of a prepared import: the first entry of the file with its address, with the tags and folders of the rest. */
export interface PreparedEntry {
  address: string;
  title: string;
  notes: string;
  tags: Set<string>;
  folders: Set<number>;
  savedAt: number | undefined;
  archived: boolean;
  starred: boolean;
  text: string | undefined;
  staged: number | undefined;
  details: BookmarkDetails | undefined;
}

export interface PreparedImport {
  entries: PreparedEntry[];
  /** Each folder comes after the folder it is in. */
  folders: ImportFolder[];
  rules: ImportRule[];
  /** `undefined` stands for a saved search whose values can't be stored, so the rules' indexes still hold. */
  searches: (ImportSearch | undefined)[];
  flattened: number;
  skipped: [reason: ImportSkip, count: number][];
  duplicates: number;
  droppedTags: number;
}

/**
 * Does the work of planning an import that doesn't read the library, so a
 * caller can do it outside a transaction and plan the result more than once.
 * Awaits `pause` between slices, so other work can run.
 */
export async function prepareImport(parsed: ParsedImport, pause?: () => Promise<void>): Promise<PreparedImport> {
  const skipped = new Map<ImportSkip, number>();
  const skip = (reason: ImportSkip, count = 1) => skipped.set(reason, (skipped.get(reason) ?? 0) + count);
  if (parsed.unreadable > 0) skip("unreadable", parsed.unreadable);
  let droppedTags = 0;
  let duplicates = 0;

  const folders = parsed.folders.map((folder, index): ImportFolder => ({
    name: folderName(folder.name),
    parent: Number.isSafeInteger(folder.parent) && folder.parent >= 0 && folder.parent < index ? folder.parent : TOP_LEVEL,
  }));
  const folderIndex = (index: number) => (Number.isSafeInteger(index) && index >= 0 && index < folders.length ? index : TOP_LEVEL);

  const entries = new Map<string, PreparedEntry>();
  for (const [i, item] of parsed.items.entries()) {
    if (pause !== undefined && i > 0 && i % PREPARE_SLICE === 0) await pause();
    const address = normalizeAddress(wellFormed(item.address));
    if (address === undefined) {
      skip(/^[a-z][a-z0-9+.-]*:/i.test(item.address.trim()) && !/^https?:/i.test(item.address.trim()) ? "not-web" : "invalid");
      continue;
    }
    const tags = new Set<string>();
    for (const tag of item.tags) {
      try {
        tags.add(normalizeTag(wellFormed(tag)));
      } catch {
        droppedTags++;
      }
    }
    const known = entries.get(address);
    if (known !== undefined) {
      duplicates++;
      for (const tag of tags) known.tags.add(tag);
      for (const index of item.folders) known.folders.add(folderIndex(index));
      if (item.starred === true) known.starred = true;
      continue;
    }
    entries.set(address, {
      address,
      title: wellFormed(item.title),
      notes: wellFormed(item.notes),
      tags,
      folders: new Set(item.folders.map(folderIndex)),
      savedAt: item.savedAt,
      archived: item.archived,
      starred: item.starred === true,
      // Page text keeps its code blocks' lines as stored, which an import keeps.
      text: item.text === undefined ? undefined : preparePageText(item.text, true),
      staged: item.staged,
      details: item.details === undefined ? undefined : prepareDetails(item.details, address),
    });
  }
  const searchIndex = (index: number) => (Number.isSafeInteger(index) && index >= 0 && index < parsed.searches.length ? index : -1);
  const view = (scope: ImportScope): ImportScope => {
    if (scope.type === "collection") return { type: "collection", folder: folderIndex(scope.folder) };
    if (scope.type === "saved") return { type: "saved", search: searchIndex(scope.search) };
    return normalizeField("filter", "view", scope) as ImportView;
  };
  const searches = parsed.searches.map((search): ImportSearch | undefined => {
    try {
      const read = view(search.view);
      if (read.type === "saved") throw new OpError("invalid", "a saved search's view can't be a saved search");
      return { name: search.name, query: normalizeField("filter", "query", wellFormed(search.query)), view: read };
    } catch (error) {
      if (!(error instanceof OpError)) throw error;
      skip("unreadable");
      return undefined;
    }
  });
  const rules = parsed.rules.flatMap((rule): ImportRule[] => {
    try {
      if (rule.trigger.type !== "schedule") return [{ ...rule, trigger: normalizeField("rule", "trigger", rule.trigger) as ImportTrigger }];
      // Accepts any interval a merge does; `planPrepared` maps it to an offered one.
      const { everyMinutes } = SPECS.rule.values.trigger.check({ type: "schedule", everyMinutes: rule.trigger.everyMinutes, view: { type: "all" } }, "trigger") as { everyMinutes: number };
      return [{ ...rule, trigger: { type: "schedule", everyMinutes, view: view(rule.trigger.view) } }];
    } catch (error) {
      if (!(error instanceof OpError)) throw error;
      skip("unreadable");
      return [];
    }
  });
  const order: ImportSkip[] = ["not-web", "invalid", "unreadable"];
  return {
    entries: [...entries.values()],
    folders,
    rules,
    searches,
    flattened: parsed.flattened,
    skipped: order.flatMap((reason): [ImportSkip, number][] => (skipped.has(reason) ? [[reason, skipped.get(reason) as number]] : [])),
    duplicates,
    droppedTags,
  };
}

/**
 * Plans an import into the library that `reader` reads.
 *
 * - Entries with one address merge into the first, which keeps its own title,
 *   notes, saved time, archived flag, and page text.
 * - A bookmark the library already has only gains: tags, collections, a star,
 *   and details when it has none.
 * - Folder names match live collections ignoring case, so the import never makes
 *   a sibling whose name differs only in case.
 * - A rule is created turned off and without permissions, so nothing runs until
 *   the user turns it on.
 *
 * Changes come in the order they must apply: collections, parents first, then
 * bookmarks, saved searches, and rules. Throws `OpError` `not-found` when
 * `options.parent` isn't a live collection.
 */
export async function planImport(reader: ImportReader, parsed: ParsedImport, options: ImportOptions): Promise<ImportPlan> {
  return planPrepared(reader, await prepareImport(parsed), options);
}

export async function planPrepared(reader: ImportReader, prepared: PreparedImport, options: ImportOptions): Promise<ImportPlan> {
  const collections = await reader.collections();
  const parents = collectionParents(collections);
  if (options.parent !== null && !parents.has(options.parent)) throw new OpError("not-found", "the collection to import into doesn't exist");

  const tree = new CollectionTree(collections, parents, options.newId);
  const collectionChanges: Change[] = [];
  const resolved: (Id | null)[] = [];
  const depths: number[] = [];
  const top = tree.depth(options.parent);
  let flattened = prepared.flattened;
  for (const folder of prepared.folders) {
    const parent = folder.parent === TOP_LEVEL ? options.parent : (resolved[folder.parent] as Id | null);
    const depth = folder.parent === TOP_LEVEL ? top : (depths[folder.parent] as number);
    if (depth >= MAX_COLLECTION_DEPTH) {
      flattened++;
      resolved.push(parent);
      depths.push(depth);
      continue;
    }
    resolved.push(tree.resolve(parent, folder.name, collectionChanges));
    depths.push(depth + 1);
  }

  const existing = new Map<string, Bookmark>();
  const found = await reader.bookmarksAtAny(prepared.entries.map((entry) => entry.address));
  const byAddress = new Map<string, Bookmark[]>();
  for (const bookmark of found) {
    const list = byAddress.get(bookmark.address);
    if (list === undefined) byAddress.set(bookmark.address, [bookmark]);
    else list.push(bookmark);
  }
  for (const [address, list] of byAddress) {
    const saved = savedBookmark(list);
    if (saved !== undefined) existing.set(address, saved);
  }

  const bookmarkChanges: Change[] = [];
  const staged = new Map<Id, number>();
  const details = new Map<Id, BookmarkDetails>();
  const sample: ImportSample[] = [];
  const usedTags = new Set<string>();
  let add = 0;
  let merge = 0;
  let detailed = 0;
  let unchanged = 0;
  const merging = prepared.entries.flatMap((entry) => {
    const saved = entry.details === undefined ? undefined : existing.get(entry.address);
    return saved === undefined ? [] : [saved.id];
  });
  const hasDetails = merging.length === 0 ? new Set<Id>() : await reader.detailed(merging);
  let undated = 0;
  const latest = options.now + MAX_AHEAD_MS;

  for (const entry of prepared.entries) {
    const targets = new Set<Id>();
    if (entry.folders.size === 0 && options.parent !== null) targets.add(options.parent);
    for (const index of entry.folders) {
      const id = index === TOP_LEVEL ? options.parent : resolved[index];
      if (id !== null && id !== undefined) targets.add(id);
    }
    const ids = [...targets];
    const saved = existing.get(entry.address);
    let tags = [...entry.tags];
    let added = ids;
    if (saved !== undefined) {
      tags = tags.filter((tag) => !saved.tags.includes(tag));
      added = ids.filter((id) => !saved.collections.includes(id));
      const star = entry.starred && !isStarred(saved);
      if (entry.details !== undefined && !hasDetails.has(saved.id)) details.set(saved.id, entry.details);
      if (tags.length === 0 && added.length === 0 && !star) {
        if (details.has(saved.id)) detailed++;
        else unchanged++;
        continue;
      }
      bookmarkChanges.push({
        kind: "bookmark",
        type: "update",
        id: saved.id,
        ...(star && { set: { starred: true } }),
        add: { ...(tags.length > 0 && { tags }), ...(added.length > 0 && { collections: added }) },
      });
      merge++;
    } else {
      const dated = entry.savedAt !== undefined && entry.savedAt <= latest;
      if (!dated) undated++;
      const id = options.newId();
      if (entry.staged !== undefined) staged.set(id, entry.staged);
      if (entry.details !== undefined) details.set(id, entry.details);
      bookmarkChanges.push({
        kind: "bookmark",
        type: "create",
        id,
        createdAt: dated ? (entry.savedAt as number) : options.now,
        set: { address: entry.address, title: entry.title, notes: entry.notes, archived: entry.archived, starred: entry.starred, ...(entry.text !== undefined && entry.text !== "" && { text: entry.text }) },
        add: { tags, collections: ids },
      });
      add++;
    }
    for (const tag of tags) usedTags.add(tag);
    if (sample.length < SAMPLE_SIZE) {
      sample.push({
        address: entry.address,
        title: saved?.title ?? entry.title,
        tags,
        collections: added.map((id) => tree.path(id)),
        status: saved === undefined ? "add" : "merge",
      });
    }
  }

  let newTags = 0;
  for (const tag of usedTags) if (!(await reader.tagInUse(tag))) newTags++;

  let rescoped = 0;
  let rescheduled = 0;
  const resolveView = (view: ImportView): LibraryView => {
    if (view.type !== "collection") return view;
    const id = view.folder === TOP_LEVEL ? undefined : resolved[view.folder];
    if (id !== null && id !== undefined) return { type: "collection", id };
    rescoped++;
    return { type: "all" };
  };

  const searchChanges: Change[] = [];
  const searchIds: (Id | undefined)[] = [];
  if (prepared.searches.length > 0) {
    const named = new Map<string, Id>();
    for (const filter of [...(await reader.filters())].sort((a, b) => (a.id < b.id ? -1 : 1))) {
      if (isLive(filter) && !named.has(foldName(filter.name))) named.set(foldName(filter.name), filter.id);
    }
    for (const search of prepared.searches) {
      if (search === undefined) {
        searchIds.push(undefined);
        continue;
      }
      let name: string;
      try {
        name = normalizeName(wellFormed(search.name));
      } catch {
        name = "Imported search";
      }
      const held = named.get(foldName(name));
      if (held !== undefined) {
        searchIds.push(held);
        continue;
      }
      const id = options.newId();
      named.set(foldName(name), id);
      searchIds.push(id);
      searchChanges.push({ kind: "filter", type: "create", id, set: { name, query: search.query, view: resolveView(search.view) } });
    }
  }
  const resolveScope = (scope: ImportScope): ListedView => {
    if (scope.type !== "saved") return resolveView(scope);
    const id = scope.search < 0 ? undefined : searchIds[scope.search];
    if (id !== undefined) return { type: "saved", id };
    rescoped++;
    return { type: "all" };
  };

  const ruleChanges: Change[] = [];
  if (prepared.rules.length > 0) {
    const held = new Set((await reader.rules()).filter(isLive).map((rule) => JSON.stringify([rule.name, rule.code])));
    for (const rule of prepared.rules) {
      let name: string;
      try {
        name = normalizeName(wellFormed(rule.name));
      } catch {
        name = "Imported rule";
      }
      const key = JSON.stringify([name, rule.code]);
      if (held.has(key)) continue;
      held.add(key);
      let trigger: Trigger;
      if (rule.trigger.type === "schedule") {
        const everyMinutes = offeredInterval(rule.trigger.everyMinutes);
        if (everyMinutes !== rule.trigger.everyMinutes) rescheduled++;
        trigger = { type: "schedule", everyMinutes, view: resolveScope(rule.trigger.view) };
      } else {
        trigger = rule.trigger;
      }
      ruleChanges.push({ kind: "rule", type: "create", id: options.newId(), set: { name, code: wellFormed(rule.code), trigger, enabled: false } });
    }
  }

  return {
    changes: [...collectionChanges, ...bookmarkChanges, ...searchChanges, ...ruleChanges],
    staged,
    details,
    report: {
      add,
      merge,
      details: detailed,
      unchanged,
      duplicates: prepared.duplicates,
      skipped: prepared.skipped,
      collections: collectionChanges.length,
      tags: newTags,
      rules: ruleChanges.length,
      searches: searchChanges.length,
      rescoped,
      rescheduled,
      flattened,
      undated,
      droppedTags: prepared.droppedTags,
      sample,
    },
  };
}

function folderName(name: string): string {
  const fixed = wellFormed(name);
  try {
    return normalizeName(fixed);
  } catch {
    const single = fixed.normalize("NFC").replace(/\s+/gu, " ").trim();
    if (single === "") return UNTITLED_FOLDER;
    const cut = single.slice(0, MAX_NAME);
    return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
  }
}

class CollectionTree {
  readonly #children = new Map<string, Map<string, { id: Id; name: string }[]>>();
  readonly #parent = new Map<Id, Id | null>();
  readonly #names = new Map<Id, string>();
  readonly #newId: () => Id;

  constructor(collections: readonly Collection[], parents: ReadonlyMap<Id, Id | null>, newId: () => Id) {
    this.#newId = newId;
    for (const collection of [...collections].sort((a, b) => (a.id < b.id ? -1 : 1))) {
      if (parents.has(collection.id)) this.#add(parents.get(collection.id) ?? null, collection.id, collection.name);
    }
  }

  resolve(parent: Id | null, name: string, changes: Change[]): Id {
    const named = this.#children.get(parent ?? "")?.get(foldName(name));
    const found = named?.find((child) => child.name === name) ?? named?.[0];
    if (found !== undefined) return found.id;
    const id = this.#newId();
    changes.push({ kind: "collection", type: "create", id, set: { name, parent } });
    this.#add(parent, id, name);
    return id;
  }

  depth(id: Id | null): number {
    let depth = 0;
    const seen = new Set<Id>();
    for (let at: Id | null | undefined = id; at !== null && at !== undefined && !seen.has(at); at = this.#parent.get(at)) {
      seen.add(at);
      depth++;
    }
    return depth;
  }

  path(id: Id): string[] {
    const names: string[] = [];
    const seen = new Set<Id>();
    for (let at: Id | null | undefined = id; at !== null && at !== undefined && !seen.has(at); at = this.#parent.get(at)) {
      seen.add(at);
      names.push(this.#names.get(at) ?? "");
    }
    return names.reverse();
  }

  #add(parent: Id | null, id: Id, name: string): void {
    const key = parent ?? "";
    const byName = this.#children.get(key) ?? new Map<string, { id: Id; name: string }[]>();
    const folded = foldName(name);
    const list = byName.get(folded) ?? [];
    list.push({ id, name });
    byName.set(folded, list);
    this.#children.set(key, byName);
    this.#parent.set(id, parent);
    this.#names.set(id, name);
  }
}
