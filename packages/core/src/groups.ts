import { entryBytes } from "./apply.ts";
import type { Id } from "./id.ts";
import type { ImportSource } from "./import-model.ts";
import type { Actor, LogEntry } from "./ops.ts";
import { compareParts, partKey, writtenParts } from "./parts.ts";
import type { AnyRecord, Kind } from "./records.ts";
import { compareStamps, type Stamp } from "./stamp.ts";

/**
 * What one group did, derived from its log entries. `count` is the number of
 * records it changed, except for `import`, where it counts the bookmarks the
 * import created or changed. `title` names the one bookmark a single-bookmark
 * action changed. For a save that also created the collection it filed the
 * bookmarks in, `collection` names it and `count` counts the bookmarks.
 */
export type GroupAction =
  | { type: "save"; count: number; title?: string; collection?: string }
  | { type: "edit" | "captureText" | "removeText" | "archive" | "unarchive" | "star" | "unstar" | "remove" | "restore"; count: number; title?: string }
  | { type: "tag" | "untag"; count: number; tag: string; title?: string }
  | { type: "renameTag"; count: number; from: string; to: string }
  | { type: "file" | "unfile"; count: number; collection: string; title?: string }
  | { type: "createCollection" | "deleteCollection" | "restoreCollection"; count: number; name: string }
  | { type: "renameCollection"; count: number; from: string | null; to: string }
  | { type: "moveCollection"; count: number; name: string; parent: string | null }
  | { type: "createRule" | "editRule" | "deleteRule" | "restoreRule"; count: number; name: string }
  | { type: "import"; count: number; source: ImportSource }
  | { type: "createFilter" | "editFilter" | "deleteFilter" | "restoreFilter"; count: number; name: string }
  | { type: "renameFilter"; count: number; from: string | null; to: string }
  | { type: "change"; count: number; kind: Kind | null; title?: string };

/**
 * One group of the log as the history lists it. `undoes` is the group its
 * entries claim to undo. When `linkHolds` confirms that, `root` is the group at
 * the start of the chain of undos and `depth` its distance from there, so an
 * odd depth undid the root's action and an even one above zero redid it.
 * Otherwise the group is its own root at depth 0. `action` describes `root`'s
 * entries. `bytes` is the sum of `entryBytes` over the group's entries.
 */
export interface GroupInfo {
  id: Id;
  first: Stamp;
  last: Stamp;
  entries: number;
  actor: Actor;
  undoes: Id | null;
  root: Id;
  depth: number;
  undoable: boolean;
  action: GroupAction;
  bytes: number;
}

export type NameLookup = (kind: Kind, id: Id) => Promise<AnyRecord | undefined>;

const MAX_SIGNATURES = 3;

interface Signature {
  key: string;
  kind: Kind;
}

export class GroupFold {
  readonly id: Id;
  #first: Stamp | undefined;
  #last: Stamp | undefined;
  #entries = 0;
  #bytes = 0;
  #actor: Actor | undefined;
  #undoes: Id | null = null;
  #claimedAt: Stamp | undefined;
  #restoring: LogEntry[] = [];
  #undoable = true;
  #signatures = new Map<string, Signature>();
  #overflow = false;
  #records = new Set<string>();
  #record: { kind: Kind; id: Id } | undefined;
  #kinds = new Set<Kind>();
  #deletedCollection: Id | undefined;
  #renamedFrom: string | null = null;
  #named: string | undefined;
  #imported: ImportSource | undefined;
  #bookmarks = new Set<Id>();

  constructor(id: Id) {
    this.id = id;
  }

  get undoes(): Id | null {
    return this.#undoes;
  }

  add(entry: LogEntry): void {
    if (this.#first === undefined || compareStamps(entry.stamp, this.#first) < 0) {
      this.#first = entry.stamp;
      this.#actor = entry.actor;
    }
    if (this.#last === undefined || compareStamps(entry.stamp, this.#last) > 0) this.#last = entry.stamp;
    this.#entries++;
    this.#bytes += entryBytes(entry);
    if (entry.undoes !== undefined && (this.#claimedAt === undefined || compareStamps(entry.stamp, this.#claimedAt) < 0)) {
      this.#undoes = entry.undoes;
      this.#claimedAt = entry.stamp;
    }
    if (entry.restores !== undefined) this.#restoring.push(entry);
    if (entry.op.type === "update" && entry.prior === null) this.#undoable = false;
    const { kind, id } = entry.op;
    this.#imported ??= entry.imported;
    if (kind === "bookmark") this.#bookmarks.add(id);
    this.#record ??= { kind, id };
    this.#records.add(`${kind}:${id}`);
    this.#kinds.add(kind);
    const key = signature(entry);
    if (key === "deleteCollection") this.#deletedCollection = id;
    const set = "set" in entry.op ? (entry.op.set as { name?: unknown }) : {};
    if (typeof set.name === "string") this.#named ??= set.name;
    if ((key === "renameCollection" || key === "renameFilter") && entry.prior !== null) {
      const from = entry.prior.set.name;
      if (typeof from === "string") this.#renamedFrom = from;
    }
    if (!this.#signatures.has(key)) {
      if (this.#signatures.size === MAX_SIGNATURES) this.#overflow = true;
      else this.#signatures.set(key, { key, kind });
    }
  }

  /** `target` is the group this one names in `undoes`, when the log holds it; a linked undo takes its root and action from it. */
  async finish(lookup: NameLookup, target?: { info: GroupInfo; entries: readonly LogEntry[] }): Promise<GroupInfo> {
    if (this.#first === undefined || this.#last === undefined || this.#actor === undefined) throw new Error(`group ${this.id} has no entries`);
    const base = { id: this.id, first: this.#first, last: this.#last, entries: this.#entries, actor: this.#actor, undoes: this.#undoes, undoable: this.#undoable, bytes: this.#bytes };
    const claim = this.#undoes;
    if (claim !== null && target !== undefined && target.info.id === claim) {
      const restoring = this.#restoring.filter((entry) => entry.undoes === claim);
      if (linkHolds(this.#first, restoring, target.entries)) return { ...base, root: target.info.root, depth: target.info.depth + 1, action: target.info.action };
    }
    return { ...base, root: this.id, depth: 0, action: await this.#action(lookup) };
  }

  async #action(lookup: NameLookup): Promise<GroupAction> {
    const count = this.#records.size;
    const name = async (kind: Kind, id: Id): Promise<string> => {
      const record = await lookup(kind, id);
      if (record === undefined) return "";
      if ("title" in record) return record.title || record.address;
      return record.name;
    };
    if (this.#imported !== undefined) return { type: "import", count: this.#bookmarks.size, source: this.#imported };
    const title = async (): Promise<{ title?: string }> => (count === 1 && this.#record !== undefined ? { title: await name(this.#record.kind, this.#record.id) } : {});
    if (this.#deletedCollection !== undefined) return { type: "deleteCollection", count, name: await name("collection", this.#deletedCollection) };
    const signatures = [...this.#signatures.values()];
    const kind = this.#kinds.size === 1 ? ([...this.#kinds][0] as Kind) : null;
    const change = async (): Promise<GroupAction> => ({ type: "change", count, kind, ...(kind === "bookmark" ? await title() : {}) });
    if (this.#overflow) return change();

    if (signatures.length === 2) {
      // A rename to a tag that normalizes like the old one takes it off and puts the new one on in two entries.
      const untag = signatures.find((item) => item.key.startsWith("untag:"));
      const tag = signatures.find((item) => item.key.startsWith("tag:"));
      if (untag !== undefined && tag !== undefined) return { type: "renameTag", count, from: untag.key.slice(6), to: tag.key.slice(4) };
      const keys = new Set(signatures.map((item) => item.key));
      const bookmarks = [...this.#records].filter((record) => record.startsWith("bookmark:")).length;
      if (keys.has("save") && keys.has("createCollection") && count - bookmarks === 1 && this.#named !== undefined) return { type: "save", count: bookmarks, collection: this.#named };
      return change();
    }
    const only = signatures[0];
    if (only === undefined || signatures.length > 1) return change();
    const [type, ...rest] = only.key.split(":");
    const argument = rest.join(":");
    switch (type) {
      case "save":
      case "edit":
      case "captureText":
      case "removeText":
      case "archive":
      case "unarchive":
      case "star":
      case "unstar":
      case "remove":
      case "restore":
        return { type, count, ...(await title()) };
      case "tag":
      case "untag":
        return { type, count, tag: argument, ...(await title()) };
      case "retag": {
        const [from, to] = JSON.parse(argument) as [string, string];
        return { type: "renameTag", count, from, to };
      }
      case "file":
      case "unfile":
        return { type, count, collection: await name("collection", argument as Id), ...(await title()) };
      case "createCollection":
        return { type, count, name: this.#named ?? "" };
      case "restoreCollection":
        return { type, count, name: this.#record === undefined ? "" : await name("collection", this.#record.id) };
      case "renameCollection":
        if (count !== 1 || this.#named === undefined) return change();
        return { type, count, from: this.#renamedFrom, to: this.#named };
      case "moveCollection": {
        if (count !== 1 || this.#record === undefined) return change();
        return { type, count, name: await name("collection", this.#record.id), parent: argument === "" ? null : await name("collection", argument as Id) };
      }
      case "createRule":
      case "editRule":
      case "deleteRule":
      case "restoreRule":
        if (count !== 1 || this.#record === undefined) return change();
        return { type, count, name: await name("rule", this.#record.id) };
      case "createFilter":
        if (count !== 1) return change();
        return { type, count, name: this.#named ?? "" };
      case "editFilter":
      case "deleteFilter":
      case "restoreFilter":
        if (count !== 1 || this.#record === undefined) return change();
        return { type, count, name: await name("filter", this.#record.id) };
      case "renameFilter":
        if (count !== 1 || this.#named === undefined) return change();
        return { type, count, from: this.#renamedFrom, to: this.#named };
      default:
        return change();
    }
  }
}

/**
 * Whether a group whose oldest entry has stamp `first` undoes the group with
 * entries `target`, judged only from log entries, so every device that holds
 * them agrees. At least one of `restoring` (the group's entries that name
 * `target` in `undoes` and carry `restores`) must write only parts `target`
 * wrote, and restore for each a stamp older than `target`'s oldest entry on that
 * part, or `null`. Other entries, such as the moves that delete a collection
 * whose creation the group undoes, don't decide the link.
 */
export function linkHolds(first: Stamp, restoring: readonly LogEntry[], target: readonly LogEntry[]): boolean {
  if (target.length === 0 || target.some((entry) => compareStamps(entry.stamp, first) >= 0)) return false;
  const touched = new Map<string, Stamp>();
  for (const entry of target) {
    for (const [field, element] of writtenParts(entry.op)) {
      const key = partKey(entry.op.kind, entry.op.id, field, element);
      const earliest = touched.get(key);
      if (earliest === undefined || compareStamps(entry.stamp, earliest) < 0) touched.set(key, entry.stamp);
    }
  }
  return restoring.some((entry) => {
    if (entry.op.type === "create") return false;
    const parts = writtenParts(entry.op);
    const restores = entry.restores ?? [];
    return (
      parts.length === restores.length &&
      parts.every((part, i) => {
        const item = restores[i];
        if (item === undefined || compareParts(part, item) !== 0) return false;
        const earliest = touched.get(partKey(entry.op.kind, entry.op.id, part[0], part[1]));
        return earliest !== undefined && (item[2] === null || compareStamps(item[2], earliest) < 0);
      })
    );
  });
}

export function groupInfo(id: Id, entries: readonly LogEntry[], lookup: NameLookup, target?: { info: GroupInfo; entries: readonly LogEntry[] }): Promise<GroupInfo> {
  const fold = new GroupFold(id);
  for (const entry of entries) fold.add(entry);
  return fold.finish(lookup, target);
}

function signature(entry: LogEntry): string {
  const op = entry.op as { kind: Kind; type: string; set?: Record<string, unknown>; add?: Record<string, string[]>; remove?: Record<string, string[]> };
  const set = Object.keys(op.set ?? {});
  const members = (patch: Record<string, string[]> | undefined) => Object.entries(patch ?? {}).filter(([, elements]) => elements.length > 0);
  const added = members(op.add);
  const removed = members(op.remove);
  if (op.kind === "bookmark") {
    switch (op.type) {
      case "create":
        return "save";
      case "delete":
        return "remove";
      case "restore":
        return "restore";
    }
    const one = (patch: [string, string[]][], field: string) => (patch.length === 1 && patch[0]?.[0] === field && patch[0][1].length === 1 ? patch[0][1][0] : undefined);
    if (set.length === 0) {
      const addedTag = one(added, "tags");
      const removedTag = one(removed, "tags");
      if (addedTag !== undefined && removedTag !== undefined) return `retag:${JSON.stringify([removedTag, addedTag])}`;
      if (removed.length === 0 && addedTag !== undefined) return `tag:${addedTag}`;
      if (added.length === 0 && removedTag !== undefined) return `untag:${removedTag}`;
      const addedTo = one(added, "collections");
      if (removed.length === 0 && addedTo !== undefined) return `file:${addedTo}`;
      const removedFrom = one(removed, "collections");
      if (added.length === 0 && removedFrom !== undefined) return `unfile:${removedFrom}`;
    } else if (added.length === 0 && removed.length === 0) {
      if (set.length === 1 && set[0] === "archived") return op.set?.archived === true ? "archive" : "unarchive";
      if (set.length === 1 && set[0] === "starred") return op.set?.starred === true ? "star" : "unstar";
      // An erased entry captured text it no longer holds.
      if (set.length === 1 && set[0] === "text") return entry.erased === true || op.set?.text !== "" ? "captureText" : "removeText";
      if (set.every((field) => field === "title" || field === "address" || field === "notes" || field === "text")) return "edit";
    }
    return "change";
  }
  if (op.kind === "collection") {
    switch (op.type) {
      case "create":
        return "createCollection";
      case "delete":
        return "deleteCollection";
      case "restore":
        return "restoreCollection";
    }
    if (set.includes("parent")) return `moveCollection:${(op.set?.parent as string | null) ?? ""}`;
    if (set.length === 1 && set[0] === "name") return "renameCollection";
  }
  if (op.kind === "rule") {
    switch (op.type) {
      case "create":
        return "createRule";
      case "delete":
        return "deleteRule";
      case "restore":
        return "restoreRule";
      case "update":
        return "editRule";
    }
  }
  if (op.kind === "filter") {
    switch (op.type) {
      case "create":
        return "createFilter";
      case "delete":
        return "deleteFilter";
      case "restore":
        return "restoreFilter";
    }
    return set.length === 1 && set[0] === "name" ? "renameFilter" : "editFilter";
  }
  return `change:${op.kind}`;
}
