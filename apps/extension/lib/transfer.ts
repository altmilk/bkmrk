import {
  preparePageText,
  exportHtml,
  exportJson,
  IMPORT_LIMITS,
  importLength,
  isLive,
  OpError,
  planPrepared,
  prepareImport,
  type Bookmark,
  type Collection,
  type Id,
  type ImportFolder,
  type ImportItem,
  type ImportReport,
  type ImportRule,
  type ImportSearch,
  type PreparedImport,
  type Rule,
  type SavedFilter,
  type Stored,
} from "@bkmrk/core";
import type { IndexedDbStore, StagedText } from "@bkmrk/storage";
import type { Browser } from "wxt/browser";
import type { Done } from "./protocol.ts";
import { EXPORT_CHUNK, isExportMessage, isImportMessage, type ExportReply, type ImportMeta, type ImportReply } from "./transfer-protocol.ts";

const ESTIMATE_SAMPLE = 100;

/** Lets the background answer other requests between parts of an import's preparation. */
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Serves one `IMPORT_PORT` port. Page text is staged in the database, so
 * `IMPORT_LIMITS` counts only what memory holds. `commit` plans again and
 * writes everything in one transaction, as one group. A disconnect drops the
 * staged text and gives up the `bookmarks` permission in case the page didn't;
 * a commit already running still finishes or fails as a whole.
 */
export function serveImport(port: Browser.runtime.Port, store: () => Promise<IndexedDbStore>, notify: (stored: Stored, detailed: Id[]) => void, releaseBookmarks: () => void): void {
  const session = crypto.randomUUID();
  let nextStaged = 0;
  let meta: ImportMeta | undefined;
  let folders: ImportFolder[] = [];
  let items: ImportItem[] = [];
  let rules: ImportRule[] = [];
  let searches: ImportSearch[] = [];
  let length = 0;
  let tooLarge = false;
  let browserImport = false;
  /** Changes with every message that adds contents, so a preparation of older contents isn't kept. */
  let version = 0;
  let prepared: { version: number; result: PreparedImport } | undefined;
  let queue = Promise.resolve();
  let open = true;
  const drop = () => {
    folders = [];
    items = [];
    rules = [];
    searches = [];
    prepared = undefined;
  };
  const dropStaged = () => {
    queue = queue.then(async () => (await store()).dropStaged(session)).catch((error: unknown) => console.error("dropping an import's staged text failed:", error));
  };
  port.onDisconnect.addListener(() => {
    open = false;
    drop();
    dropStaged();
    meta = undefined;
    if (browserImport) releaseBookmarks();
  });
  const reply = (message: ImportReply) => {
    if (open) port.postMessage(message);
  };
  const hold = <T extends ImportFolder | ImportItem | ImportRule | ImportSearch>(held: T[], added: readonly T[], limit: number) => {
    version++;
    prepared = undefined;
    if (tooLarge) return;
    for (const element of added) {
      held.push(element);
      length += importLength(element);
    }
    if (held.length > limit || length > IMPORT_LIMITS.length) {
      tooLarge = true;
      drop();
    }
  };

  const stage = async (added: readonly ImportItem[]) => {
    const rows: StagedText[] = [];
    const kept = added.map((item): ImportItem => {
      if (item.text === undefined) return item;
      const { text, ...rest } = item;
      // `true` keeps the lines of code blocks, which stored page text has.
      const prepared = preparePageText(text, true);
      if (prepared === "" || tooLarge) return rest;
      rows.push({ session, index: nextStaged, text: prepared });
      return { ...rest, staged: nextStaged++ };
    });
    if (rows.length > 0) await (await store()).db.staged.bulkPut(rows);
    hold(items, kept, IMPORT_LIMITS.items);
  };

  port.onMessage.addListener((message: unknown) => {
    if (!isImportMessage(message)) return;
    switch (message.type) {
      case "begin":
        meta = message.meta;
        browserImport ||= meta.format === "browser";
        drop();
        dropStaged();
        length = 0;
        tooLarge = false;
        version++;
        return;
      case "meta":
        meta = message.meta;
        version++;
        prepared = undefined;
        return;
      case "folders":
        hold(folders, message.folders, IMPORT_LIMITS.folders);
        return;
      case "items": {
        const { seq } = message;
        queue = queue.then(async () => {
          if (!open) return;
          try {
            await stage(message.items);
            reply({ seq, type: "held" });
          } catch (error) {
            console.error("staging an import failed:", error);
            reply({ seq, type: "failed", error: error instanceof Error ? error.message : String(error) });
          }
        });
        return;
      }
      case "rules":
        hold(rules, message.rules, IMPORT_LIMITS.rules);
        return;
      case "searches":
        hold(searches, message.searches, IMPORT_LIMITS.searches);
        return;
      case "ping":
        return;
      case "plan":
      case "commit": {
        const { seq, parent } = message;
        queue = queue.then(async () => {
          if (meta === undefined) return;
          if (tooLarge) {
            reply({ seq, type: "too-large" });
            return;
          }
          const source = meta.source;
          try {
            while (prepared?.version !== version) {
              const at = version;
              const result = await prepareImport({ ...meta, folders: [...folders], items: [...items], rules: [...rules], searches: [...searches] }, pause);
              if (at === version) prepared = { version: at, result };
            }
            const ready = prepared.result;
            const opened = await store();
            const options = { parent: parent as Id | null, newId: () => opened.newId(), now: Date.now() };
            if (message.type === "plan") {
              const { report } = await opened.read((reader) => planPrepared(reader, ready, options));
              reply({ seq, type: "planned", report });
              return;
            }
            let report: ImportReport | undefined;
            const stored = await opened.applyStaged(
              async (reader) => {
                const plan = await planPrepared(reader, ready, options);
                report = plan.report;
                return plan;
              },
              session,
              { actor: { type: "user" }, imported: source },
            );
            notify(stored, stored.detailed);
            const [group] = stored.groups;
            const done: Done | undefined = group === undefined ? undefined : { group: group.id, action: group.action };
            reply({ seq, type: "imported", report: report as ImportReport, ...(done && { done }) });
          } catch (error) {
            if (error instanceof OpError && error.code === "not-found") {
              reply({ seq, type: "missing" });
              return;
            }
            console.error(`import ${message.type} failed:`, error);
            reply({ seq, type: "failed", error: error instanceof Error ? error.message : String(error) });
          }
        });
        return;
      }
    }
  });
}

/**
 * Serves one `EXPORT_PORT` port. The page sends `saved` once it has saved the
 * file; `exported` is called only if that was a whole JSON export with page
 * text.
 */
export function serveExport(port: Browser.runtime.Port, store: () => Promise<IndexedDbStore>, exported: () => void = () => {}): void {
  let chunks: AsyncIterator<string> | undefined;
  let ahead: IteratorResult<string> | undefined;
  let full = false;
  let json = false;
  let queue = Promise.resolve();
  let open = true;
  port.onDisconnect.addListener(() => {
    open = false;
    void chunks?.return?.();
    chunks = undefined;
  });
  const reply = (message: ExportReply) => {
    if (open) port.postMessage(message);
  };

  port.onMessage.addListener((message: unknown) => {
    if (!isExportMessage(message) || message.type === "ping") return;
    queue = queue.then(async () => {
      try {
        const opened = await store();
        switch (message.type) {
          case "estimate":
            reply({ type: "estimate", ...(await estimate(opened)) });
            return;
          case "start": {
            json = message.format === "json" && message.text;
            full = false;
            chunks = sized(message.format === "html" ? exportHtml(await snapshot(opened)) : (await jsonExport(opened, { now: Date.now(), text: message.text })).chunks, EXPORT_CHUNK);
            ahead = undefined;
            return;
          }
          case "next": {
            if (chunks === undefined) throw new Error("the export hasn't started");
            const next = ahead ?? (await chunks.next());
            ahead = next.done === true ? undefined : await chunks.next();
            const done = next.done === true || ahead?.done === true;
            reply({ type: "chunk", data: next.done === true ? "" : next.value, done });
            if (done) {
              chunks = undefined;
              ahead = undefined;
              full = json;
            }
            return;
          }
          case "saved":
            if (full) exported();
            full = false;
            reply({ type: "saved" });
            return;
        }
      } catch (error) {
        console.error(`export ${message.type} failed:`, error);
        reply({ type: "failed", error: error instanceof Error ? error.message : String(error) });
      }
    });
  });
}

/**
 * Re-cuts `chunks` into strings of at most `max` code units, never between the
 * halves of a surrogate pair, which a message would carry as two U+FFFD. `max`
 * is at least 2.
 */
export async function* sized(chunks: AsyncIterable<string> | Iterable<string>, max: number): AsyncGenerator<string> {
  let parts: string[] = [];
  let length = 0;
  let sent = false;
  for await (const whole of chunks) {
    let chunk = whole;
    while (length + chunk.length >= max) {
      let cut = max - length;
      const last = chunk.charCodeAt(cut - 1);
      if (last >= 0xd800 && last < 0xdc00) cut--;
      parts.push(chunk.slice(0, cut));
      chunk = chunk.slice(cut);
      yield parts.join("");
      sent = true;
      parts = [];
      length = 0;
    }
    if (chunk.length > 0) {
      parts.push(chunk);
      length += chunk.length;
    }
  }
  if (length > 0 || !sent) yield parts.join("");
}

interface Snapshot {
  bookmarks: Bookmark[];
  collections: Collection[];
  rules: Rule[];
  filters: SavedFilter[];
  stamp: string | undefined;
}

async function snapshot(store: IndexedDbStore): Promise<Snapshot> {
  const db = store.db;
  return db.transaction("r", [db.bookmarks, db.collections, db.rules, db.filters, db.patterns, db.log], async () => ({
    bookmarks: await db.bookmarks.toArray(),
    collections: await db.collections.toArray(),
    rules: await db.rules.toArray(),
    filters: await db.filters.toArray(),
    patterns: await db.patterns.toArray(),
    stamp: (await db.log.reverse().limit(1).primaryKeys())[0],
  }));
}

/** The records come from one transaction; page text and details are read per batch. `stamp` is the newest log entry the export reflects. */
export async function jsonExport(store: IndexedDbStore, options: { now: number; text: boolean }): Promise<{ chunks: AsyncGenerator<string>; stamp: string | undefined }> {
  const library = await snapshot(store);
  const texts = async (bookmarks: readonly Bookmark[]) => {
    const read = new Map((await store.textsOf(bookmarks.map((bookmark) => bookmark.id))).map(({ bookmark, text }) => [bookmark.id, text]));
    return bookmarks.map((bookmark) => read.get(bookmark.id) ?? "");
  };
  const details = async (bookmarks: readonly Bookmark[]) => (await store.details(bookmarks.map((bookmark) => bookmark.id))).map((row) => row?.details);
  return { chunks: exportJson(library, { now: options.now, details, ...(options.text && { texts }) }), stamp: library.stamp };
}

async function estimate(store: IndexedDbStore): Promise<{ bookmarks: number; textBytes: number }> {
  const live = (await store.db.bookmarks.toArray()).filter(isLive);
  const withText = live.filter((bookmark) => bookmark.stamps.text !== undefined);
  if (withText.length === 0) return { bookmarks: live.length, textBytes: 0 };
  const step = withText.length / Math.min(ESTIMATE_SAMPLE, withText.length);
  const sample: Id[] = [];
  for (let i = 0; i < withText.length && sample.length < ESTIMATE_SAMPLE; i += step) sample.push((withText[Math.floor(i)] as Bookmark).id);
  const encoder = new TextEncoder();
  const texts = await store.textsOf(sample);
  const total = texts.reduce((sum, { text }) => sum + encoder.encode(text).length, 0);
  return { bookmarks: live.length, textBytes: Math.round((total / sample.length) * withText.length) };
}
