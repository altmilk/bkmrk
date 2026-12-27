import type { Id } from "./id.ts";
import type { ImportSource } from "./import-model.ts";
import type { Kind, MemberPatch, RequiredOnCreate, Values } from "./records.ts";
import type { Stamp } from "./stamp.ts";

export type Actor = { type: "user" } | { type: "rule"; rule: Id };

export type Change<K extends Kind = Kind> = K extends Kind
  ?
      | {
          kind: K;
          type: "create";
          id: Id;
          /** Defaults to the device's wall clock (`ApplyContext.now`). */
          createdAt?: number;
          set: Partial<Values<K>> & Pick<Values<K>, RequiredOnCreate<K> & keyof Values<K>>;
          add?: MemberPatch<K>;
        }
      | {
          kind: K;
          type: "update";
          id: Id;
          set?: Partial<Values<K>>;
          add?: MemberPatch<K>;
          remove?: MemberPatch<K>;
        }
      | { kind: K; type: "delete" | "restore"; id: Id }
  : never;

export type Op<K extends Kind = Kind> = K extends Kind
  ?
      | { kind: K; type: "create"; id: Id; createdAt: number; set: Values<K>; add: MemberPatch<K> }
      | { kind: K; type: "update"; id: Id; set: Partial<Values<K>>; add: MemberPatch<K>; remove: MemberPatch<K> }
      | { kind: K; type: "delete" | "restore"; id: Id }
  : never;

export const LOG_FORMAT = 1;

/**
 * The stamp of one part of a record: a field, a set member, or the `deleted`
 * flag. `element` is `null` except for a set member. A `null` stamp means no
 * change wrote the part.
 */
export type PartStamp = [field: string, element: string | null, stamp: Stamp | null];

export interface SyncedEntry {
  v: typeof LOG_FORMAT;
  /** Unique across devices; orders the log. */
  stamp: Stamp;
  /** Shared by every entry of one user action or one rule run. */
  group: Id;
  actor: Actor;
  op: Op;
  /** Set on every entry of an undo: the group it undid. An undo of an undo is a redo. */
  undoes?: Id;
  /**
   * Set on an undo entry: for each part it writes, the older stamp whose value it
   * writes back. Sorted by field, then element, `null` elements first. `planUndo`
   * follows these links.
   */
  restores?: PartStamp[];
  imported?: ImportSource;
  /**
   * Set on an entry whose page text is erased: its op sets the text to the empty
   * string. Text is erased once a newer entry sets the bookmark's page text, or
   * once the bookmark has stayed deleted for `TEXT_KEPT_MS`. An erased entry
   * stays erased.
   */
  erased?: true;
}

/**
 * A log entry as one device stores it. `prior` holds the values and stamps the
 * entry replaced, except page text, and is `null` for creates and for entries
 * merged from other devices. Erasing page text rewrites an entry in place. The
 * entry that set a bookmark's current page text is the only copy of that text.
 */
export interface LogEntry extends SyncedEntry {
  prior: { set: Record<string, unknown>; stamps: PartStamp[] } | null;
}
