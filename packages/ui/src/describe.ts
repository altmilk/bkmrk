import type { GroupAction, HistoryGroup, ImportSource, SkipReason, UndoResult } from "./source.ts";

const number = new Intl.NumberFormat();
const TITLE_LENGTH = 60;

function counted(count: number, one: string, many: string): string {
  return `${number.format(count)} ${count === 1 ? one : many}`;
}

export function quoted(title: string): string {
  const chars = [...title];
  return `“${chars.length > TITLE_LENGTH ? `${chars.slice(0, TITLE_LENGTH - 1).join("")}…` : title}”`;
}

const SOURCES: Record<ImportSource, string> = {
  file: "a bookmark file",
  browser: "the browser",
  raindrop: "Raindrop",
  pinboard: "Pinboard",
  pocket: "Pocket",
  bkmrk: "a bkmrk export",
};

const KINDS = { bookmark: ["bookmark", "bookmarks"], collection: ["collection", "collections"], rule: ["rule", "rules"], filter: ["saved search", "saved searches"] } as const;

export function describe(action: GroupAction): string {
  const bookmarks = action.count === 1 && "title" in action && action.title ? quoted(action.title) : counted(action.count, "bookmark", "bookmarks");
  switch (action.type) {
    case "save":
      return action.collection === undefined ? `Saved ${bookmarks}.` : `Saved ${bookmarks} to ${action.collection}.`;
    case "edit":
      return `Edited ${bookmarks}.`;
    case "captureText":
      return `Saved the page text of ${bookmarks}.`;
    case "removeText":
      return `Removed the page text of ${bookmarks}.`;
    case "archive":
      return `Archived ${bookmarks}.`;
    case "unarchive":
      return `Unarchived ${bookmarks}.`;
    case "star":
      return `Starred ${bookmarks}.`;
    case "unstar":
      return `Unstarred ${bookmarks}.`;
    case "remove":
      return `Removed ${bookmarks}.`;
    case "restore":
      return `Restored ${bookmarks}.`;
    case "tag":
      return `Added “${action.tag}” to ${bookmarks}.`;
    case "untag":
      return `Removed “${action.tag}” from ${bookmarks}.`;
    case "renameTag":
      return `Renamed “${action.from}” to “${action.to}” on ${bookmarks}.`;
    case "file":
      return `Added ${bookmarks} to ${action.collection || "a deleted collection"}.`;
    case "unfile":
      return `Removed ${bookmarks} from ${action.collection || "a deleted collection"}.`;
    case "createCollection":
      return action.count === 1 ? `Created ${action.name}.` : `Created ${counted(action.count, "collection", "collections")}.`;
    case "deleteCollection":
      return `Deleted ${action.name}.`;
    case "restoreCollection":
      return `Restored ${action.name}.`;
    case "renameCollection":
      return action.from === null ? `Renamed a collection to ${action.to}.` : `Renamed ${action.from} to ${action.to}.`;
    case "moveCollection":
      return `Moved ${action.name} to ${action.parent ?? "the top level"}.`;
    case "createRule":
      return `Created the rule ${quoted(action.name)}.`;
    case "editRule":
      return `Edited the rule ${quoted(action.name)}.`;
    case "deleteRule":
      return `Deleted the rule ${quoted(action.name)}.`;
    case "restoreRule":
      return `Restored the rule ${quoted(action.name)}.`;
    case "import":
      return `Imported ${counted(action.count, "bookmark", "bookmarks")} from ${SOURCES[action.source]}.`;
    case "createFilter":
      return `Saved the search ${quoted(action.name)}.`;
    case "editFilter":
      return `Edited the saved search ${quoted(action.name)}.`;
    case "deleteFilter":
      return `Deleted the saved search ${quoted(action.name)}.`;
    case "restoreFilter":
      return `Restored the saved search ${quoted(action.name)}.`;
    case "renameFilter":
      return action.from === null ? `Renamed a saved search to ${quoted(action.to)}.` : `Renamed the saved search ${quoted(action.from)} to ${quoted(action.to)}.`;
    case "change": {
      if (action.kind === "bookmark" && action.count === 1 && action.title) return `Changed ${quoted(action.title)}.`;
      const [one, many] = action.kind === null ? ["record", "records"] : KINDS[action.kind];
      return `Changed ${counted(action.count, one, many)}.`;
    }
  }
}

export function describeGroup(group: Pick<HistoryGroup, "action" | "depth">): string {
  const text = describe(group.action);
  if (group.depth === 0) return text;
  return `${group.depth % 2 === 1 ? "Undid" : "Redid"}: ${text}`;
}

const SKIPPED: Partial<Record<SkipReason, [one: string, many: string]>> = {
  changed: ["was changed since", "were changed since"],
  removed: ["was removed since", "were removed since"],
};

export function goneText(count: number): string {
  return `${count === 1 ? "That bookmark is" : "Those bookmarks are"} no longer in this list. Nothing changed.`;
}

export function undoText(result: UndoResult, redo: boolean): string {
  switch (result.status) {
    case "already":
      return redo ? "Already redone." : "Already undone.";
    case "not-undoable":
      return "Changes from another device can't be undone.";
    case "expired":
      return redo ? "That change is too old to redo." : "That change is too old to undo.";
    case "dropped":
      return "That change was dropped to save space.";
    case "missing":
      return redo ? "Nothing to redo." : "Nothing to undo.";
    case "done":
      break;
  }
  const { changes, undone, skipped } = result;
  if (undone === changes) return `${redo ? "Redid" : "Undid"}: ${describe(result.action)}`;
  const left = changes - undone;
  const [first] = skipped;
  const only = first !== undefined && skipped.length === 1 ? first[0] : undefined;
  const done = undone === 0 ? `Nothing ${redo ? "redone" : "undone"}` : `${redo ? "Redid" : "Undid"} ${number.format(undone)} of ${counted(changes, "change", "changes")}`;
  if (only === "text") return `${done}; undo doesn't restore page text.`;
  const phrases = only === undefined ? undefined : SKIPPED[only];
  const why = phrases === undefined ? `couldn't be ${redo ? "redone" : "undone"}` : phrases[left === 1 ? 0 : 1];
  if (undone === 0) return `${done}; ${left === 1 ? "it" : `all ${number.format(left)}`} ${why}.`;
  return `${done}; ${number.format(left)} ${why}.`;
}
