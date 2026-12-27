import { normalizeAddress } from "./address.ts";
import { OpError } from "./errors.ts";
import { isId, type Id } from "./id.ts";
import type { Stamp } from "./stamp.ts";
import type { LibraryView, ListedView } from "./views.ts";

export type Kind = "bookmark" | "collection" | "rule" | "filter";

export const KINDS: readonly Kind[] = ["bookmark", "collection", "rule", "filter"];

export interface BookmarkValues {
  address: string;
  title: string;
  notes: string;
  /** The record doesn't hold the page's text: the log entry named by its `stamps.text` does (see `pageText`). */
  text: string;
  archived: boolean;
  /** A record stored without the field reads as `false`: read it with `isStarred`. */
  starred: boolean;
}

export interface BookmarkMembers {
  tags: string;
  collections: Id;
}

export interface CollectionValues {
  name: string;
  /** `null` for a top-level collection. See `collectionParents` for parents that form a cycle. */
  parent: Id | null;
}

export type CollectionMembers = Record<never, never>;

/** When a rule runs on its own. Every rule can also run on demand; `manual` means only on demand. */
export type Trigger = { type: "save" } | { type: "schedule"; everyMinutes: number; view: ListedView } | { type: "manual" };

export type RulePermission = "network";

export const RULE_PERMISSIONS: readonly RulePermission[] = ["network"];

export interface RuleValues {
  name: string;
  code: string;
  trigger: Trigger;
  enabled: boolean;
}

export interface RuleMembers {
  permissions: RulePermission;
}

export interface FilterValues {
  name: string;
  query: string;
  view: LibraryView;
}

interface Shapes {
  bookmark: { values: BookmarkValues; members: BookmarkMembers; required: "address"; inLog: "text" };
  collection: { values: CollectionValues; members: CollectionMembers; required: "name"; inLog: never };
  rule: { values: RuleValues; members: RuleMembers; required: "name"; inLog: never };
  filter: { values: FilterValues; members: Record<never, never>; required: "name"; inLog: never };
}

/** Fields a change replaces as a whole. */
export type Values<K extends Kind> = Shapes[K]["values"];

/** Set fields, mapped to their element type. Each element carries its own stamp. */
export type Members<K extends Kind> = Shapes[K]["members"];

export type RequiredOnCreate<K extends Kind> = Shapes[K]["required"];

/** Fields whose value stays in the log entry that set it; the record holds only their stamp. */
export type InLog<K extends Kind> = Shapes[K]["inLog"];

export type MemberLists<K extends Kind> = { [S in keyof Members<K>]: Members<K>[S][] };

export type MemberPatch<K extends Kind> = { [S in keyof Members<K>]?: Members<K>[S][] };

export type StampedField<K extends Kind> = keyof Values<K> | "createdAt" | "deleted";

export type MemberStamp = [element: string, stamp: Stamp];

/**
 * A stored record. A field without a stamp in `stamps` holds its default.
 * `memberStamps` holds, per set field, every element ever added or removed, with
 * the stamp of its latest add or remove, sorted by element. A deleted record
 * stays as a tombstone with its values. A record whose create hasn't arrived yet
 * from another device has no `createdAt` stamp; `isLive` treats it as absent.
 */
export type RecordOf<K extends Kind> = {
  id: Id;
  /** Milliseconds since the Unix epoch; for bookmarks, when the bookmark was saved. */
  createdAt: number;
  deleted: boolean;
  changed: Stamp;
  stamps: { [F in StampedField<K>]?: Stamp };
  memberStamps: { [S in keyof Members<K>]: MemberStamp[] };
} & Omit<Values<K>, InLog<K>> &
  MemberLists<K> &
  ([InLog<K>] extends [never]
    ? unknown
    : {
        /**
         * The greatest stamp of an entry that set a field kept in the log.
         * Those fields are erased in every log entry stamped before it
         * (`SyncedEntry.erased`).
         */
        erasedBefore?: Stamp;
        /**
         * On a deleted record, the stamp of the delete that stands, until
         * `expireText` erases the record's fields kept in the log; a restore
         * clears it. Absent on live records.
         */
        deletedWithText?: Stamp;
        /** On a deleted record, the stamp of its delete, for the index of removed bookmarks. */
        removed?: Stamp;
      });

export type Bookmark = RecordOf<"bookmark">;
export type Collection = RecordOf<"collection">;
export type Rule = RecordOf<"rule">;
export type SavedFilter = RecordOf<"filter">;

export type AnyRecord = { [K in Kind]: RecordOf<K> }[Kind];

export function isCreated(record: AnyRecord): boolean {
  return record.stamps.createdAt !== undefined;
}

export function isLive(record: AnyRecord | undefined): boolean {
  return record !== undefined && isCreated(record) && !record.deleted;
}

export function isStarred(bookmark: Pick<Bookmark, "starred">): boolean {
  return bookmark.starred === true;
}

export function withInitialValues<K extends Kind>(kind: K, record: RecordOf<K>): RecordOf<K> {
  const values = SPECS[kind].values as Record<string, FieldSpec<unknown>>;
  const missing = Object.entries(values).filter(([field, spec]) => spec.inLog !== true && !Object.hasOwn(record, field));
  if (missing.length === 0) return record;
  const filled: Record<string, unknown> = { ...record };
  for (const [field, spec] of missing) filled[field] = typeof spec.initial === "object" && spec.initial !== null ? JSON.parse(JSON.stringify(spec.initial)) : spec.initial;
  return filled as RecordOf<K>;
}

/**
 * Validates one value. `check` holds the rules every device enforces on every
 * value, local or merged, so it must give the same answer in every engine.
 * `canonical` rewrites local input into its stored form before `check` runs. It
 * can depend on the engine (URL parsing, Unicode tables), so merged values and
 * the values an undo restores never go through it.
 */
interface ValueSpec<T> {
  check(value: unknown, field: string): T;
  canonical?(value: unknown, field: string): unknown;
}

interface FieldSpec<T> extends ValueSpec<T> {
  initial: T;
  inLog?: true;
}

export interface KindSpec<K extends Kind> {
  values: { [F in keyof Values<K>]-?: FieldSpec<Values<K>[F]> };
  members: { [S in keyof Members<K>]-?: ValueSpec<Members<K>[S]> };
  required: RequiredOnCreate<K>;
}

export function normalizeValue<T>(spec: ValueSpec<T>, value: unknown, field: string): T {
  return spec.check(spec.canonical === undefined ? value : spec.canonical(value, field), field);
}

const invalid = (field: string, why: string) => new OpError("invalid", `${field} ${why}`);

function rawString(value: unknown, field: string): string {
  if (typeof value !== "string") throw invalid(field, "must be a string");
  if (hasLoneSurrogate(value)) throw invalid(field, "must not contain an unpaired surrogate");
  return value;
}

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    if (unit < 0xd800 || unit > 0xdfff) continue;
    const next = value.charCodeAt(i + 1);
    if (unit > 0xdbff || !(next >= 0xdc00 && next <= 0xdfff)) return true;
    i++;
  }
  return false;
}

function singleLine(value: unknown, field: string): string {
  return rawString(value, field).normalize("NFC").replace(/\s+/gu, " ").trim();
}

function boundedString(value: unknown, field: string, max: number): string {
  const result = rawString(value, field);
  if (result === "") throw invalid(field, "must not be empty");
  if (result.length > max) throw invalid(field, `must be at most ${max} characters`);
  return result;
}

const name: ValueSpec<string> = {
  canonical: singleLine,
  check: (value, field) => boundedString(value, field, 200),
};

const tag: ValueSpec<string> = {
  // Lowercasing can leave a letter and its mark apart (J with a caron), so the result is composed again.
  canonical: (value, field) => singleLine(value, field).toLowerCase().normalize("NFC"),
  check(value, field) {
    const result = boundedString(value, field, 100);
    if (/\p{Cc}/u.test(result)) throw invalid(field, "must not contain control characters");
    return result;
  },
};

const address: ValueSpec<string> = {
  canonical(value, field) {
    const result = normalizeAddress(rawString(value, field));
    if (result === undefined) throw invalid(field, "must be an http or https address");
    return result;
  },
  check(value, field) {
    const result = rawString(value, field);
    if (!/^https?:\/\/./.test(result)) throw invalid(field, "must be an http or https address");
    return result;
  },
};

const text: ValueSpec<string> = { check: rawString };

const boolean: ValueSpec<boolean> = {
  check(value, field) {
    if (typeof value !== "boolean") throw invalid(field, "must be true or false");
    return value;
  },
};

const id: ValueSpec<Id> = {
  check(value, field) {
    if (!isId(value)) throw invalid(field, "must be an id");
    return value;
  },
};

/**
 * Puts a tag from local input into its stored form and checks it. Tags merged
 * from other devices keep the form they were sent in, and tags compare as exact
 * strings, so a merged `Mixed` and a local `mixed` are two tags.
 */
export function normalizeTag(value: unknown, field = "tag"): string {
  return normalizeValue(tag, value, field);
}

export function normalizeField<K extends Kind, F extends keyof Values<K> & string>(kind: K, field: F, value: unknown, label: string = field): Values<K>[F] {
  return normalizeValue(SPECS[kind].values[field] as ValueSpec<Values<K>[F]>, value, label);
}

export function normalizeName(value: unknown, field = "name"): string {
  return normalizeValue(name, value, field);
}

const MAX_SCHEDULE_MINUTES = 366 * 24 * 60;

export const SCHEDULE_MINUTES: readonly number[] = [60, 6 * 60, 24 * 60, 7 * 24 * 60];

/** No schedule runs more often than this, whatever interval a merged record holds. */
export const MIN_SCHEDULE_MINUTES = SCHEDULE_MINUTES[0] as number;

export function offeredInterval(minutes: number): number {
  return SCHEDULE_MINUTES.find((offered) => offered >= minutes) ?? (SCHEDULE_MINUTES.at(-1) as number);
}

const libraryView: ValueSpec<LibraryView> = {
  canonical(value, field) {
    if (typeof value !== "object" || value === null || (value as { type?: unknown }).type !== "tag") return value;
    return { type: "tag", tag: tag.canonical?.((value as { tag?: unknown }).tag, `${field}.tag`) };
  },
  check(value, field) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid(field, "must be an object");
    const { type, id: collection, tag: name } = value as { type?: unknown; id?: unknown; tag?: unknown };
    const keys = Object.keys(value);
    switch (type) {
      case "all":
      case "unfiled":
      case "archived":
      case "starred":
        if (keys.length !== 1) throw invalid(field, `of type ${type} takes no other fields`);
        return { type };
      case "collection":
        if (keys.length !== 2) throw invalid(field, "of type collection takes only id");
        return { type, id: id.check(collection, `${field}.id`) };
      case "tag":
        if (keys.length !== 2) throw invalid(field, "of type tag takes only tag");
        return { type, tag: tag.check(name, `${field}.tag`) };
      default:
        throw invalid(`${field}.type`, "must be all, unfiled, archived, starred, collection, or tag");
    }
  },
};

function listedView(value: unknown, field: string): ListedView {
  if (typeof value === "object" && value !== null && (value as { type?: unknown }).type === "saved") {
    if (Object.keys(value).length !== 2) throw invalid(field, "of type saved takes only id");
    return { type: "saved", id: id.check((value as { id?: unknown }).id, `${field}.id`) };
  }
  return libraryView.check(value, field);
}

/** Takes any interval up to `MAX_SCHEDULE_MINUTES`, since a merge can bring one; `applyChanges` holds local input to `SCHEDULE_MINUTES`. */
const trigger: ValueSpec<Trigger> = {
  check(value, field) {
    if (typeof value !== "object" || value === null) throw invalid(field, "must be an object");
    const { type, everyMinutes, view } = value as { type?: unknown; everyMinutes?: unknown; view?: unknown };
    const keys = Object.keys(value);
    if (type === "save" || type === "manual") {
      if (keys.length !== 1) throw invalid(field, `of type ${type} takes no other fields`);
      return { type };
    }
    if (type === "schedule") {
      if (keys.length !== 3 || !keys.includes("everyMinutes") || !keys.includes("view")) throw invalid(field, "of type schedule takes only everyMinutes and view");
      if (!Number.isSafeInteger(everyMinutes) || (everyMinutes as number) < 1 || (everyMinutes as number) > MAX_SCHEDULE_MINUTES) {
        throw invalid(`${field}.everyMinutes`, `must be a whole number from 1 to ${MAX_SCHEDULE_MINUTES}`);
      }
      return { type, everyMinutes: everyMinutes as number, view: listedView(view, `${field}.view`) };
    }
    throw invalid(`${field}.type`, "must be save, schedule, or manual");
  },
};

export const MAX_QUERY_LENGTH = 2_000;

const queryText: ValueSpec<string> = {
  canonical: singleLine,
  check(value, field) {
    const result = rawString(value, field);
    if (result.length > MAX_QUERY_LENGTH) throw invalid(field, `must be at most ${MAX_QUERY_LENGTH} characters`);
    if (/\p{Cc}/u.test(result)) throw invalid(field, "must not contain control characters");
    return result;
  },
};

const permission: ValueSpec<RulePermission> = {
  check(value, field) {
    if (!RULE_PERMISSIONS.includes(value as RulePermission)) {
      throw invalid(field, `must be one of: ${RULE_PERMISSIONS.join(", ")}`);
    }
    return value as RulePermission;
  },
};

export const SPECS: { [K in Kind]: KindSpec<K> } = {
  bookmark: {
    values: {
      address: { initial: "", ...address },
      title: { initial: "", canonical: singleLine, check: rawString },
      notes: { initial: "", ...text },
      text: { initial: "", inLog: true, ...text },
      archived: { initial: false, ...boolean },
      starred: { initial: false, ...boolean },
    },
    members: { tags: tag, collections: id },
    required: "address",
  },
  collection: {
    values: {
      name: { initial: "", ...name },
      parent: { initial: null, check: (value, field) => (value === null ? null : id.check(value, field)) },
    },
    members: {},
    required: "name",
  },
  rule: {
    values: {
      name: { initial: "", ...name },
      code: { initial: "", ...text },
      trigger: { initial: { type: "manual" }, ...trigger },
      enabled: { initial: false, ...boolean },
    },
    members: { permissions: permission },
    required: "name",
  },
  filter: {
    values: {
      name: { initial: "", ...name },
      query: { initial: "", ...queryText },
      view: { initial: { type: "all" }, ...libraryView },
    },
    members: {},
    required: "name",
  },
};
