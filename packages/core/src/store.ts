import type { Applied } from "./apply.ts";
import type { GroupInfo } from "./groups.ts";
import type { Id } from "./id.ts";
import type { ImportSource } from "./import-model.ts";
import type { Actor, Change, LogEntry, SyncedEntry } from "./ops.ts";
import type { Bookmark, Collection, Kind, RecordOf } from "./records.ts";
import type { DeviceId, Stamp } from "./stamp.ts";
import type { EntryOutcome } from "./undo.ts";

export interface ApplyOptions {
  actor: Actor;
  /** Defaults to a new id, making the batch its own group. */
  group?: Id;
  imported?: ImportSource;
}

export interface Stored extends Applied {
  groups: GroupInfo[];
}

/**
 * What `Store.undo` did. `done`: it undid `target`; `outcomes` has one item
 * per entry of it. `already`: the chain of undos already stands as asked.
 * `not-undoable`: an entry of `target` has no inverse. `expired` and
 * `dropped`: the log removed a group the undo needs, for its age
 * (`HISTORY_KEPT_MS`) or for the log's size (`HISTORY_KEPT_BYTES`).
 * `missing`: the log has no such group.
 */
export type Undone =
  | { status: "done"; redo: boolean; target: GroupInfo; stored: Stored; outcomes: EntryOutcome[] }
  | { status: "already" | "not-undoable" | "expired" | "dropped" | "missing" };

export interface HistoryItem {
  group: GroupInfo;
  tip: GroupInfo;
}

/** Reads records. Results include tombstones and records whose create hasn't arrived. */
export interface RecordReader {
  get<K extends Kind>(kind: K, id: Id): Promise<RecordOf<K> | undefined>;
  bookmarksAt(address: string): Promise<Bookmark[]>;
  bookmarksTagged(tag: string): Promise<Bookmark[]>;
  bookmarksIn(collection: Id): Promise<Bookmark[]>;
  collections(): Promise<Collection[]>;
}

/**
 * Persistent records and their change log. Every write goes through `apply`,
 * `applyPlanned`, or `merge`, which store the changed records and their log
 * entries together or not at all.
 */
export interface Store extends RecordReader {
  readonly device: DeviceId;
  newId(): Id;
  getMany<K extends Kind>(kind: K, ids: readonly Id[]): Promise<(RecordOf<K> | undefined)[]>;
  /** Also reads a tombstone's text; `undefined` if the bookmark doesn't exist. */
  text(id: Id): Promise<string | undefined>;
  /**
   * Bookmarks in id order after `after`, from one read transaction. Includes
   * tombstones and records whose create hasn't arrived. The text is empty when
   * a bookmark has none.
   */
  texts(options: { after?: Id | undefined; limit: number }): Promise<{ bookmark: Bookmark; text: string }[]>;
  /** Applies a batch of local changes. Rejects with `OpError` and writes nothing if any change is invalid. */
  apply(changes: readonly Change[], options: ApplyOptions): Promise<Stored>;
  /**
   * Applies the changes `plan` returns in the same read-write transaction as
   * its reads. `plan` must wait on nothing but its reader.
   */
  applyPlanned(plan: (reader: RecordReader) => Promise<readonly Change[]>, options: ApplyOptions): Promise<Stored>;
  preview(changes: readonly Change[], options: ApplyOptions): Promise<Applied>;
  merge(entries: readonly SyncedEntry[]): Promise<Stored>;
  /**
   * Undoes, or with `redo` redoes, the action of the chain of undos `group`
   * belongs to. When the chain already stands as asked, it still reverts parts
   * left in the other state, so what a group still owns can always be undone.
   */
  undo(group: Id, options: { actor: Actor; redo: boolean }): Promise<Undone>;
  /**
   * Groups whose newest entry is below `before`, newest first; with `record`,
   * only those with an entry about it. `dropped` says whose recent groups the
   * log removed to stay within `HISTORY_KEPT_BYTES`: `rule` when all were rules'.
   */
  history(options: { before?: Stamp; limit: number; record?: Id }): Promise<{ items: HistoryItem[]; more: boolean; dropped?: "rule" | "user" }>;
  groupInfo(group: Id): Promise<GroupInfo | undefined>;
  groupEntries(group: Id, options: { offset: number; limit: number }): Promise<LogEntry[]>;
  log(options?: { after?: Stamp; limit?: number }): Promise<LogEntry[]>;
  group(group: Id): Promise<LogEntry[]>;
  close(): void;
}
