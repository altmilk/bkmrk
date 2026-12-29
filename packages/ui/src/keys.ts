/**
 * The manager's and the popup's keys: every action, and one table of bindings
 * that the dispatcher, the Keyboard shortcuts dialog, the palette, the hints,
 * and bkmrk.dev's Keyboard shortcuts page read.
 *
 * Keys match on `KeyboardEvent.key`, so `?` is whatever key types `?`. A letter
 * of a non-Latin script matches by its key's place on a US keyboard
 * (`KeyboardEvent.code`). Shift and Option or AltGr, which layouts need for some
 * symbols, don't count for a symbol; a letter with Shift acts as the letter
 * unless that has its own binding.
 */

export type KeyGroup = "Move" | "Select" | "Bookmark" | "Markdown" | "Go to" | "Search" | "View" | "Undo" | "Rules" | "Popup";

export const MANAGER_GROUPS: readonly KeyGroup[] = ["Move", "Select", "Bookmark", "Markdown", "Go to", "Search", "View", "Undo", "Rules"];

/** `view` is a view of the manager without a context of its own, such as Settings; `manager` is any view of it. */
export type KeyContext = "list" | "reader" | "rules" | "editor" | "tags" | "history" | "removed" | "view" | "manager" | "popup";

/**
 * `label` is the action's name in the command palette, and `sheet` its line in
 * the Keys sheet when that differs. Actions with the same `sheet` share a line.
 */
export const ACTIONS = {
  next: { label: "Next bookmark", sheet: "Next, previous", group: "Move" },
  previous: { label: "Previous bookmark", sheet: "Next, previous", group: "Move" },
  move: { label: "Move through the list", sheet: "Up, down", group: "Move" },
  edges: { label: "First or last bookmark", sheet: "First, last", group: "Move" },
  page: { label: "Page up or down", sheet: "Page", group: "Move" },
  nextMatch: { label: "Next match", sheet: "Next, previous match", group: "Move" },
  previousMatch: { label: "Previous match", sheet: "Next, previous match", group: "Move" },
  details: { label: "Details", group: "Move" },
  back: { label: "Back to the list", group: "Move" },
  previousView: { label: "Previous sidebar entry", sheet: "Sidebar entry", group: "Move" },
  nextView: { label: "Next sidebar entry", sheet: "Sidebar entry", group: "Move" },
  close: { label: "Close or clear", group: "Move" },
  tick: { label: "Select", group: "Select" },
  range: { label: "Range", group: "Select" },
  selectAll: { label: "All here", group: "Select" },
  selectNone: { label: "Clear selection", sheet: "None", group: "Select" },
  open: { label: "Open", group: "Bookmark" },
  openBackground: { label: "Open in background", group: "Bookmark" },
  star: { label: "Star", group: "Bookmark" },
  tags: { label: "Tags…", sheet: "Tags", group: "Bookmark" },
  collections: { label: "Collections…", sheet: "Collections", group: "Bookmark" },
  archive: { label: "Archive", group: "Bookmark" },
  read: { label: "Read", group: "Bookmark" },
  notes: { label: "Note", group: "Bookmark" },
  rename: { label: "Edit title", group: "Bookmark" },
  copy: { label: "Copy address", group: "Bookmark" },
  remove: { label: "Remove", group: "Bookmark" },
  restore: { label: "Restore", sheet: "Restore in Removed", group: "Bookmark" },
  copyMarkdown: { label: "Copy", group: "Markdown" },
  copyMarkdownOptions: { label: "Options…", sheet: "Options", group: "Markdown" },
  downloadMarkdown: { label: "Download", group: "Markdown" },
  goAll: { label: "All", group: "Go to" },
  goStarred: { label: "Starred", group: "Go to" },
  goUnfiled: { label: "Unfiled", group: "Go to" },
  goArchived: { label: "Archive", group: "Go to" },
  goRemoved: { label: "Removed", group: "Go to" },
  goCollection: { label: "Collection…", group: "Go to" },
  goTag: { label: "Tag…", group: "Go to" },
  goSaved: { label: "Saved search…", group: "Go to" },
  goRules: { label: "Rules", group: "Go to" },
  goHistory: { label: "History", group: "Go to" },
  goSettings: { label: "Settings", group: "Go to" },
  goTransfer: { label: "Import and export", group: "Go to" },
  renameEntry: { label: "Rename sidebar entry", group: "Go to" },
  deleteEntry: { label: "Delete sidebar entry", group: "Go to" },
  search: { label: "Search", group: "Search" },
  suggest: { label: "Suggestions", group: "Search" },
  palette: { label: "Commands", group: "Search" },
  help: { label: "Keys", group: "Search" },
  paletteBack: { label: "Back to the commands", group: "Search" },
  layout: { label: "List or cards", group: "View" },
  sort: { label: "Sort…", group: "View" },
  sortBest: { label: "Best match", group: "View" },
  sortNewest: { label: "Newest", group: "View" },
  sortOldest: { label: "Oldest", group: "View" },
  sortChanged: { label: "Recently changed", group: "View" },
  sortTitle: { label: "Title A–Z", group: "View" },
  sortSite: { label: "Site A–Z", group: "View" },
  readerSans: { label: "Reader typeface: Sans", group: "View" },
  readerSerif: { label: "Reader typeface: Serif", group: "View" },
  openAll: { label: "Open all in the list", group: "Bookmark" },
  runRule: { label: "Run rule…", group: "Rules" },
  undo: { label: "Undo", group: "Undo" },
  redo: { label: "Redo", group: "Undo" },
  newRule: { label: "New rule", sheet: "New", group: "Rules" },
  testRule: { label: "Test", group: "Rules" },
  saveRule: { label: "Save", group: "Rules" },
  renameRule: { label: "Rename", group: "Rules" },
  leaveEditor: { label: "Back to Rules", group: "Rules" },
  saveTabs: { label: "Save tabs", group: "Bookmark" },
  popupClose: { label: "Save and close", group: "Popup" },
  popupRemove: { label: "Remove", group: "Popup" },
  popupEnter: { label: "Run the action marked ↵", group: "Popup" },
  popupUndo: { label: "Undo the save", group: "Popup" },
  popupEscape: { label: "Close", group: "Popup" },
} as const satisfies Record<string, { label: string; group: KeyGroup; sheet?: string }>;

export type KeyAction = keyof typeof ACTIONS;

export type KeyOwner = "grid" | "search" | "sidebar" | "palette" | "editor";

export interface Binding {
  action: KeyAction;
  /**
   * `Mod` is Ctrl, or Cmd on macOS; `Ctrl` is Ctrl everywhere; other names are
   * `KeyboardEvent.key` values, with `Space` for " ". A space separates the two
   * strokes of a sequence.
   */
  keys: string;
  contexts: readonly KeyContext[];
  /** Set for a key the element with focus handles; the page's dispatcher skips it. */
  owner?: KeyOwner;
  inFields?: boolean;
}

const LIST = ["list"] as const;
const ROWS = ["list", "tags", "rules", "history", "removed"] as const;
const TICKS = ["list", "removed"] as const;
const LIST_READER = ["list", "reader"] as const;
const READER = ["reader"] as const;
const MANAGER = ["manager"] as const;

export const BINDINGS: readonly Binding[] = [
  { action: "next", keys: "j", contexts: ROWS },
  { action: "previous", keys: "k", contexts: ROWS },
  { action: "move", keys: "ArrowUp", contexts: LIST, owner: "grid" },
  { action: "move", keys: "ArrowDown", contexts: LIST, owner: "grid" },
  { action: "move", keys: "ArrowLeft", contexts: LIST, owner: "grid" },
  { action: "move", keys: "ArrowRight", contexts: LIST, owner: "grid" },
  { action: "edges", keys: "Home", contexts: LIST, owner: "grid" },
  { action: "edges", keys: "End", contexts: LIST, owner: "grid" },
  { action: "page", keys: "PageUp", contexts: LIST, owner: "grid" },
  { action: "page", keys: "PageDown", contexts: LIST, owner: "grid" },
  { action: "nextMatch", keys: "j", contexts: READER },
  { action: "previousMatch", keys: "k", contexts: READER },
  { action: "goAll", keys: "g a", contexts: MANAGER },
  { action: "goStarred", keys: "g s", contexts: MANAGER },
  { action: "goUnfiled", keys: "g u", contexts: MANAGER },
  { action: "goArchived", keys: "g e", contexts: MANAGER },
  { action: "goCollection", keys: "g c", contexts: MANAGER },
  { action: "goTag", keys: "g t", contexts: MANAGER },
  { action: "goRules", keys: "g r", contexts: MANAGER },
  { action: "goHistory", keys: "g h", contexts: MANAGER },
  { action: "goSettings", keys: "g ,", contexts: MANAGER },
  { action: "details", keys: "Enter", contexts: LIST, owner: "grid" },
  { action: "back", keys: "u", contexts: LIST_READER },
  { action: "previousView", keys: "[", contexts: MANAGER },
  { action: "nextView", keys: "]", contexts: MANAGER },
  { action: "tick", keys: "x", contexts: TICKS },
  { action: "tick", keys: "Space", contexts: LIST, owner: "grid" },
  { action: "range", keys: "Shift+ArrowUp", contexts: LIST, owner: "grid" },
  { action: "range", keys: "Shift+ArrowDown", contexts: LIST, owner: "grid" },
  { action: "selectAll", keys: "Mod+A", contexts: TICKS },
  { action: "selectAll", keys: "* a", contexts: TICKS },
  { action: "selectNone", keys: "* n", contexts: TICKS },
  { action: "open", keys: "o", contexts: LIST_READER },
  { action: "openBackground", keys: "Shift+O", contexts: LIST_READER },
  { action: "star", keys: "s", contexts: LIST_READER },
  { action: "tags", keys: "t", contexts: LIST_READER },
  { action: "collections", keys: "l", contexts: LIST_READER },
  { action: "archive", keys: "e", contexts: LIST_READER },
  { action: "read", keys: "r", contexts: LIST },
  { action: "notes", keys: "n", contexts: LIST_READER },
  { action: "rename", keys: "F2", contexts: LIST },
  { action: "copy", keys: "a", contexts: LIST_READER },
  { action: "remove", keys: "#", contexts: LIST },
  { action: "remove", keys: "Delete", contexts: LIST },
  { action: "remove", keys: "Backspace", contexts: LIST },
  { action: "restore", keys: "Enter", contexts: ["removed"], owner: "grid" },
  { action: "copyMarkdown", keys: "c", contexts: LIST_READER },
  { action: "copyMarkdownOptions", keys: "Shift+C", contexts: LIST_READER },
  { action: "downloadMarkdown", keys: "d", contexts: LIST_READER },
  { action: "layout", keys: "v", contexts: LIST },
  { action: "renameEntry", keys: "F2", contexts: MANAGER, owner: "sidebar" },
  { action: "deleteEntry", keys: "Delete", contexts: MANAGER, owner: "sidebar" },
  { action: "deleteEntry", keys: "Backspace", contexts: MANAGER, owner: "sidebar" },
  { action: "undo", keys: "Mod+Z", contexts: MANAGER },
  { action: "undo", keys: "z", contexts: MANAGER },
  { action: "redo", keys: "Mod+Shift+Z", contexts: MANAGER },
  { action: "newRule", keys: "n", contexts: ["rules"] },
  { action: "testRule", keys: "Mod+Enter", contexts: ["editor"], inFields: true },
  { action: "saveRule", keys: "Mod+S", contexts: ["editor"], inFields: true },
  { action: "renameRule", keys: "F2", contexts: ["editor"] },
  { action: "leaveEditor", keys: "Escape", contexts: ["editor"], owner: "editor" },
  { action: "search", keys: "/", contexts: MANAGER },
  { action: "suggest", keys: "Ctrl+Space", contexts: MANAGER, owner: "search" },
  // Alt+Down for input methods and macOS, which take Ctrl+Space to switch input sources; Down alone moves into the list.
  { action: "suggest", keys: "Alt+ArrowDown", contexts: MANAGER, owner: "search" },
  { action: "palette", keys: "Mod+K", contexts: MANAGER, inFields: true },
  { action: "help", keys: "?", contexts: MANAGER },
  { action: "paletteBack", keys: "Backspace", contexts: MANAGER, owner: "palette", inFields: true },
  { action: "close", keys: "Escape", contexts: MANAGER, inFields: true },
  { action: "popupClose", keys: "Mod+Enter", contexts: ["popup"], inFields: true },
  { action: "popupRemove", keys: "Delete", contexts: ["popup"] },
  { action: "popupEnter", keys: "Enter", contexts: ["popup"] },
  { action: "popupUndo", keys: "Mod+Z", contexts: ["popup"], inFields: true },
  { action: "popupEscape", keys: "Escape", contexts: ["popup"], inFields: true },
];

const ON_BOOKMARKS = new Set<KeyAction>(["open", "openBackground", "read", "copy", "copyMarkdown", "copyMarkdownOptions", "downloadMarkdown", "star", "archive", "remove", "tick", "tags", "collections", "notes", "rename", "undo", "popupRemove"]);

const CONTROLS =
  "a[href], button, input, select, textarea, summary, [contenteditable], [role=button], [role=checkbox], [role=link], [role=menuitem], [role=option], [role=radio], [role=switch], [role=tab], [role=treeitem]";

/**
 * Whether focus is on bookmarks a key may change: the list, or outside a
 * control in an element marked `data-keys`; in the popup, anything but a
 * control. The page with nothing focused doesn't count, so a word typed into
 * nowhere does nothing.
 */
export function aimed(target: EventTarget | null, popup: boolean): boolean {
  if (!(target instanceof Element)) return popup;
  if (target.closest("[role=grid]") !== null) return true;
  if (target.closest(CONTROLS) !== null) return false;
  return popup || target.closest("[data-keys]") !== null;
}

const REPEATING = new Set<KeyAction>(["next", "previous", "nextMatch", "previousMatch", "previousView", "nextView"]);

export const SEQUENCE_MS = 1_000;

export interface Stroke {
  key: string;
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
  alt: boolean;
}

const NAMED_KEYS = new Set(["Escape", "Enter", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", "F2"]);
const MODIFIERS = new Set(["Shift", "Control", "Meta", "Alt", "AltGraph", "CapsLock", "Fn", "OS", "Hyper", "Super"]);

const letter = (key: string) => /^[a-z]$/.test(key);
/** A character other than a letter, such as `#` or `[`, which layouts reach with Shift, Option, or AltGr. */
const symbol = (key: string) => [...key].length === 1 && !letter(key) && key !== "Space";

export function parseStroke(text: string, mac: boolean): Stroke {
  const parts = text.split("+");
  const key = parts.pop() as string;
  const mods = new Set(parts);
  return {
    key: key.length === 1 ? key.toLowerCase() : key,
    ctrl: mods.has("Ctrl") || (mods.has("Mod") && !mac),
    meta: mods.has("Mod") && mac,
    shift: mods.has("Shift"),
    alt: mods.has("Alt"),
  };
}

export function parseKeys(keys: string, mac: boolean): Stroke[] {
  return keys.split(" ").map((stroke) => parseStroke(stroke, mac));
}

export function eventStroke(event: KeyboardEvent): Stroke | undefined {
  if (MODIFIERS.has(event.key) || event.key === "Dead" || event.key === "Unidentified" || event.key === "Process") return undefined;
  // AltGr reports Ctrl and Alt on Windows; it types a character, so it counts as neither.
  const altGraph = event.getModifierState?.("AltGraph") === true;
  let key = event.key === " " ? "Space" : event.key;
  if ([...key].length === 1) {
    key = key.toLowerCase();
    // A layout that types another script there, such as Cyrillic or Greek, matches by the letter's key. A Latin letter
    // such as `à` or `ğ` is a key of its own, as is any letter AltGr types.
    const code = /^Key([A-Z])$/.exec(event.code);
    if (code && !altGraph && /\p{L}/u.test(key) && !/\p{Script=Latin}/u.test(key)) key = (code[1] as string).toLowerCase();
  }
  return { key, ctrl: event.ctrlKey && !altGraph, meta: event.metaKey, shift: event.shiftKey, alt: event.altKey && !altGraph };
}

export function sameStroke(typed: Stroke, wanted: Stroke): boolean {
  if (typed.key !== wanted.key || typed.ctrl !== wanted.ctrl || typed.meta !== wanted.meta) return false;
  return symbol(wanted.key) || (typed.alt === wanted.alt && typed.shift === wanted.shift);
}

/** Whether the Single-key shortcuts setting turns a binding off: a key without Ctrl or Cmd that types a character, or Delete or Backspace. */
export function isSingleKey(binding: Binding): boolean {
  if (binding.owner !== undefined) return false;
  const [first] = parseKeys(binding.keys, false);
  return first !== undefined && !first.ctrl && !first.meta && !NAMED_KEYS.has(first.key);
}

const TEXT_INPUTS = new Set(["text", "search", "url", "tel", "email", "password", "number", "date", "datetime-local", "month", "time", "week"]);

export function inTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLInputElement && TEXT_INPUTS.has(target.type);
}

function covered(): boolean {
  return document.querySelector("dialog[open], [role=menu]") !== null;
}

/** An exact match comes first, so Shift and a letter act as the letter only when they have no binding of their own. */
function find(usable: readonly { binding: Binding; strokes: Stroke[] }[], typed: Stroke[]): Binding | undefined {
  const matches = (strokes: Stroke[], keys: Stroke[]) => strokes.length === keys.length && keys.every((stroke, i) => sameStroke(stroke, strokes[i] as Stroke));
  const exact = usable.find(({ strokes }) => matches(strokes, typed));
  if (exact !== undefined) return exact.binding;
  const unshifted = typed.map((stroke) => (letter(stroke.key) ? { ...stroke, shift: false } : stroke));
  return usable.find(({ strokes }) => matches(strokes, unshifted))?.binding;
}

export interface Dispatch {
  context: Exclude<KeyContext, "manager">;
  /** Runs an action; returns false when it can't run now, so the key does what it would without the binding. */
  run(action: KeyAction, event: KeyboardEvent): boolean;
  singleKeys: boolean;
}

/**
 * Matches key presses against `BINDINGS` and runs the action. `onpending` gets
 * the text of a sequence's first key while it waits for the second, and
 * `undefined` once the wait ends. Escape cancels a waiting sequence; any other
 * key cancels it and then acts as it would alone.
 */
export class KeyDispatcher {
  readonly #mac: boolean;
  readonly #onpending: (prefix: string | undefined) => void;
  readonly #bindings: { binding: Binding; strokes: Stroke[] }[];
  #pending: { stroke: Stroke; timer: ReturnType<typeof setTimeout> } | undefined;

  constructor(mac: boolean, onpending: (prefix: string | undefined) => void, bindings: readonly Binding[] = BINDINGS) {
    this.#mac = mac;
    this.#onpending = onpending;
    this.#bindings = bindings.filter((binding) => binding.owner === undefined).map((binding) => ({ binding, strokes: parseKeys(binding.keys, mac) }));
  }

  cancel(): void {
    if (this.#pending === undefined) return;
    clearTimeout(this.#pending.timer);
    this.#pending = undefined;
    this.#onpending(undefined);
  }

  handle(event: KeyboardEvent, dispatch: Dispatch): boolean {
    if (event.isComposing || event.keyCode === 229) return false;
    const stroke = eventStroke(event);
    if (stroke === undefined) return false;
    const pending = this.#pending;
    if (event.repeat && pending !== undefined) {
      event.preventDefault();
      return true;
    }
    this.cancel();
    if (event.defaultPrevented) return false;
    const usable = this.#bindings.filter(({ binding }) => this.#usable(binding, event, dispatch));
    if (pending !== undefined) {
      if (stroke.key === "Escape") {
        event.preventDefault();
        return true;
      }
      const second = find(usable, [pending.stroke, stroke]);
      if (second !== undefined) {
        if (dispatch.run(second.action, event)) event.preventDefault();
        return true;
      }
    }
    const firsts = usable.filter(({ strokes }) => strokes.length === 2).map(({ binding, strokes }) => ({ binding, strokes: strokes.slice(0, 1) }));
    if (find(firsts, [stroke]) !== undefined) {
      event.preventDefault();
      if (event.repeat) return true;
      this.#pending = { stroke, timer: setTimeout(() => this.cancel(), SEQUENCE_MS) };
      this.#onpending(keyText(stroke.key, this.#mac)[0] as string);
      return true;
    }
    const single = find(usable, [stroke]);
    if (single === undefined) return false;
    if (event.repeat && !REPEATING.has(single.action)) {
      event.preventDefault();
      return true;
    }
    if (!dispatch.run(single.action, event)) return false;
    event.preventDefault();
    return true;
  }

  #usable(binding: Binding, event: KeyboardEvent, dispatch: Dispatch): boolean {
    return this.usable(binding, event.target, dispatch);
  }

  /** Whether a press of `binding`'s keys with focus on `target` reaches its action. The focused element checks a binding with an `owner`. */
  usable(binding: Binding, target: EventTarget | null, dispatch: Pick<Dispatch, "context" | "singleKeys">): boolean {
    if (!binding.contexts.includes(dispatch.context) && !(binding.contexts.includes("manager") && dispatch.context !== "popup")) return false;
    if (!dispatch.singleKeys && isSingleKey(binding)) return false;
    if (!binding.inFields && inTextField(target)) return false;
    const [first] = parseKeys(binding.keys, this.#mac);
    if (ON_BOOKMARKS.has(binding.action) && first !== undefined && !first.ctrl && !first.meta && !aimed(target, dispatch.context === "popup")) return false;
    return !covered();
  }
}

const MAC_MODIFIERS: [keyof Stroke, string][] = [
  ["ctrl", "⌃"],
  ["alt", "⌥"],
  ["shift", "⇧"],
  ["meta", "⌘"],
];
const PC_MODIFIERS: [keyof Stroke, string][] = [
  ["ctrl", "Ctrl+"],
  ["alt", "Alt+"],
  ["shift", "Shift+"],
];

const KEY_NAMES: Record<string, string> = {
  Escape: "Esc",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  PageUp: "Page Up",
  PageDown: "Page Down",
};
const MAC_KEY_NAMES: Record<string, string> = { ...KEY_NAMES, Backspace: "⌫", Delete: "⌦", Enter: "Return" };

/** One string per stroke: `["⌘K"]`, `["Ctrl+Shift+Z"]`, `["G", "A"]`. */
export function keyText(keys: string, mac: boolean): string[] {
  return parseKeys(keys, mac).map((stroke) => {
    const names = mac ? MAC_KEY_NAMES : KEY_NAMES;
    const key = names[stroke.key] ?? (stroke.key.length === 1 ? stroke.key.toUpperCase() : stroke.key);
    const mods = (mac ? MAC_MODIFIERS : PC_MODIFIERS).filter(([flag]) => stroke[flag]).map(([, text]) => text);
    return `${mods.join("")}${key}`;
  });
}

export function ariaKeys(keys: string, mac: boolean): string | undefined {
  const strokes = parseKeys(keys, mac);
  if (strokes.length !== 1) return undefined;
  const stroke = strokes[0] as Stroke;
  const key = stroke.key === "Space" ? "Space" : stroke.key.length === 1 ? stroke.key.toUpperCase() : stroke.key;
  return [stroke.ctrl && "Control", stroke.alt && "Alt", stroke.shift && "Shift", stroke.meta && "Meta", key].filter(Boolean).join("+");
}

export interface KeyRow {
  action: KeyAction;
  label: string;
  keys: string[][];
  /** The action of each of `keys`: keys of one action are alternatives, and keys of two actions, such as J and K, a pair. */
  of: KeyAction[];
  single: boolean;
}

export function groupRows(group: KeyGroup, mac: boolean, singleKeys = true): KeyRow[] {
  const rows: KeyRow[] = [];
  for (const binding of BINDINGS) {
    const action: { label: string; sheet?: string; group: KeyGroup } = ACTIONS[binding.action];
    if (action.group !== group || (!singleKeys && isSingleKey(binding))) continue;
    const label = action.sheet ?? action.label;
    let row = rows.find((found) => found.label === label);
    if (row === undefined) {
      row = { action: binding.action, label, keys: [], of: [], single: true };
      rows.push(row);
    }
    row.keys.push(keyText(binding.keys, mac));
    row.of.push(binding.action);
    row.single &&= isSingleKey(binding);
  }
  return rows;
}

export function bindingsOf(action: KeyAction, singleKeys: boolean): Binding[] {
  return BINDINGS.filter((binding) => binding.action === action && (singleKeys || !isSingleKey(binding)));
}

export function keyHint(action: KeyAction, label: string, mac: boolean, singleKeys: boolean): { title?: string; "aria-keyshortcuts"?: string } {
  const bindings = bindingsOf(action, singleKeys);
  if (bindings.length === 0) return {};
  const shown = bindings.map((binding) => keyText(binding.keys, mac).join(" then ")).join(" or ");
  const aria = bindings.flatMap((binding) => ariaKeys(binding.keys, mac) ?? []).join(" ");
  return { title: `${label} (${shown})`, ...(aria !== "" && { "aria-keyshortcuts": aria }) };
}

/** The strokes of `keys` as a key cap shows them: `Ctrl K`, `Shift C`, `G`, `↵`. */
export function capText(keys: string, mac: boolean): string {
  return keyText(keys, mac)
    .map(strokeCap)
    .join(" ");
}

export function strokeCap(stroke: string): string {
  return stroke.replaceAll(/\+(?=.)/g, " ").replace(/(Enter|Return)$/, "↵");
}

export function keyEvents(keys: string, mac: boolean): KeyboardEventInit[] {
  return parseKeys(keys, mac).map((stroke) => {
    const named = stroke.key === "Space" ? " " : stroke.key;
    return {
      key: letter(named) && stroke.shift ? named.toUpperCase() : named,
      code: letter(named) ? `Key${named.toUpperCase()}` : "",
      ctrlKey: stroke.ctrl,
      metaKey: stroke.meta,
      shiftKey: stroke.shift,
      altKey: stroke.alt,
      bubbles: true,
      cancelable: true,
    };
  });
}

export type FooterEntry = { action: KeyAction; label: string } | { sequence: string; label: string } | { keys: string; label: string };

export type FooterContext = "list" | "bookmark" | "selection" | "search" | "copy" | "copyDownload" | "reader" | "history" | "rules" | "editor" | "settings" | "tags" | "removed" | "view" | "firstRun";

const UNDO_AND_KEYS: readonly FooterEntry[] = [
  { action: "undo", label: "Undo" },
  { action: "help", label: "Keys" },
];

export const FOOTERS: Record<FooterContext, { left: readonly FooterEntry[]; right: readonly FooterEntry[] }> = {
  list: {
    left: [
      { action: "next", label: "Next" },
      { action: "previous", label: "Previous" },
      { action: "details", label: "Details" },
      { action: "tick", label: "Select" },
      { action: "search", label: "Search" },
      { sequence: "g", label: "Go to" },
    ],
    right: UNDO_AND_KEYS,
  },
  bookmark: {
    left: [
      { action: "open", label: "Open" },
      { action: "star", label: "Star" },
      { action: "tags", label: "Tag" },
      { action: "collections", label: "Collection" },
      { action: "copyMarkdown", label: "Copy" },
      { action: "archive", label: "Archive" },
      { action: "read", label: "Read" },
      { action: "notes", label: "Note" },
      { action: "tick", label: "Select" },
      { action: "palette", label: "All" },
    ],
    right: UNDO_AND_KEYS,
  },
  selection: {
    left: [
      { action: "copyMarkdown", label: "Copy" },
      { action: "copyMarkdownOptions", label: "Options" },
      { action: "downloadMarkdown", label: "Download" },
      { action: "tags", label: "Tag" },
      { action: "collections", label: "Collection" },
      { action: "star", label: "Star" },
      { action: "archive", label: "Archive" },
      { action: "remove", label: "Remove" },
      { action: "close", label: "Clear" },
    ],
    right: UNDO_AND_KEYS,
  },
  search: {
    left: [
      { action: "suggest", label: "Suggestions" },
      { action: "palette", label: "Commands" },
    ],
    right: UNDO_AND_KEYS,
  },
  copy: {
    left: [
      { keys: "Enter", label: "Copy" },
      { keys: "d", label: "Download" },
      { keys: "Tab", label: "Next option" },
      { keys: "Escape", label: "Close" },
    ],
    right: UNDO_AND_KEYS,
  },
  copyDownload: {
    left: [
      { keys: "Enter", label: "Download" },
      { keys: "Tab", label: "Next option" },
      { keys: "Escape", label: "Close" },
    ],
    right: UNDO_AND_KEYS,
  },
  reader: {
    left: [
      { action: "open", label: "Open" },
      { action: "star", label: "Star" },
      { action: "tags", label: "Tag" },
      { action: "collections", label: "Collection" },
      { action: "copyMarkdown", label: "Copy" },
      { action: "archive", label: "Archive" },
      { action: "notes", label: "Note" },
      { action: "close", label: "Back" },
    ],
    right: UNDO_AND_KEYS,
  },
  history: {
    left: [
      { action: "next", label: "Next" },
      { action: "previous", label: "Previous" },
      { keys: "Enter", label: "Expand" },
      { action: "undo", label: "Undo latest" },
      { action: "redo", label: "Redo" },
      { action: "close", label: "Back" },
    ],
    right: [{ action: "help", label: "Keys" }],
  },
  rules: {
    left: [
      { action: "next", label: "Next" },
      { action: "previous", label: "Previous" },
      { keys: "Enter", label: "Edit" },
      { action: "newRule", label: "New" },
      { action: "close", label: "Back" },
    ],
    right: UNDO_AND_KEYS,
  },
  editor: {
    left: [
      { action: "testRule", label: "Test" },
      { action: "saveRule", label: "Save" },
      { action: "close", label: "Rules" },
    ],
    right: UNDO_AND_KEYS,
  },
  settings: {
    left: [
      { keys: "Tab", label: "Next" },
      { action: "close", label: "Back" },
    ],
    right: [{ action: "help", label: "Keys" }],
  },
  tags: {
    left: [
      { action: "next", label: "Next" },
      { action: "previous", label: "Previous" },
      { keys: "Enter", label: "Open" },
      { keys: "F2", label: "Rename" },
    ],
    right: [{ action: "help", label: "Keys" }],
  },
  removed: {
    left: [
      { action: "next", label: "Next" },
      { action: "previous", label: "Previous" },
      { action: "tick", label: "Select" },
      { action: "selectAll", label: "All" },
      { keys: "Enter", label: "Restore" },
      { action: "close", label: "Clear" },
    ],
    right: UNDO_AND_KEYS,
  },
  view: { left: [{ action: "close", label: "Back" }], right: UNDO_AND_KEYS },
  firstRun: {
    left: [
      { keys: "Enter", label: "Import" },
      { action: "goRules", label: "Rules" },
    ],
    right: [{ action: "help", label: "Keys" }],
  },
};

export interface FooterKey {
  label: string;
  keys: string;
  repeats: boolean;
}

export function footerKeys(entries: readonly FooterEntry[], works: (binding: Binding) => boolean): FooterKey[] {
  return entries.flatMap((entry): FooterKey[] => {
    if ("keys" in entry) return [{ label: entry.label, keys: entry.keys, repeats: false }];
    if ("action" in entry) {
      const binding = BINDINGS.find((found) => found.action === entry.action && works(found));
      return binding === undefined ? [] : [{ label: entry.label, keys: binding.keys, repeats: REPEATING.has(entry.action) }];
    }
    const starts = BINDINGS.some((found) => found.keys.split(" ").length === 2 && found.keys.startsWith(`${entry.sequence} `) && works(found));
    return starts ? [{ label: entry.label, keys: entry.sequence, repeats: false }] : [];
  });
}

/**
 * The keys the footer shows while a dialog, a menu, or a drag covers the page,
 * whose own elements take them. `undefined` stands for a dialog's action, which
 * the dialog names.
 */
export const SURFACE_KEYS = {
  dialog: [
    { keys: "Enter", label: undefined },
    { keys: "Escape", label: "Cancel" },
  ],
  menu: [
    { keys: "ArrowUp ArrowDown", label: "Move" },
    { keys: "Enter", label: "Run" },
    { keys: "Escape", label: "Close" },
  ],
  sheet: [{ keys: "Escape", label: "Close" }],
  recipes: [
    { keys: "ArrowLeft ArrowRight ArrowUp ArrowDown", label: "Move" },
    { keys: "Enter", label: "Start" },
    { keys: "Escape", label: "Cancel" },
  ],
  drag: [{ keys: "Escape", label: "Cancel" }],
  picker: [
    { keys: "Enter", label: "Toggle" },
    { keys: "ArrowUp ArrowDown", label: "Move" },
    { keys: "Escape", label: "Done" },
  ],
  suggestions: [
    { keys: "ArrowUp ArrowDown", label: "Move" },
    { keys: "Enter", label: "Add" },
    { keys: "Escape", label: "Close" },
  ],
} as const satisfies Record<string, readonly { keys: string; label: string | undefined }[]>;

export type Surface = keyof typeof SURFACE_KEYS;

export function isMac(): boolean {
  return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

export type PaletteGroup = "target" | "markdown" | "select" | "goto" | "view" | "tools";

export const PALETTE: Readonly<Record<PaletteGroup, { heading: string; shown: readonly KeyAction[]; typed: readonly KeyAction[] }>> = {
  target: {
    heading: "This bookmark",
    shown: ["open", "star", "tags", "collections", "archive", "read", "notes", "runRule", "remove", "selectNone"],
    typed: ["openBackground", "rename", "copy"],
  },
  markdown: { heading: "Markdown", shown: ["copyMarkdown", "copyMarkdownOptions", "downloadMarkdown"], typed: [] },
  select: { heading: "Select", shown: ["selectAll"], typed: [] },
  goto: { heading: "Go to", shown: ["goAll", "goCollection", "goTag", "goSaved"], typed: ["goStarred", "goUnfiled", "goArchived", "goRemoved"] },
  view: { heading: "View", shown: ["layout", "sort", "readerSans", "readerSerif"], typed: [] },
  tools: {
    heading: "Tools",
    shown: ["help", "goRules", "goHistory", "goSettings", "saveTabs"],
    typed: ["goTransfer", "search", "undo", "redo", "openAll", "newRule", "testRule", "saveRule", "renameRule"],
  },
};

export const PALETTE_ACTIONS: readonly KeyAction[] = Object.values(PALETTE).flatMap(({ shown, typed }) => [...shown, ...typed]);

export const PALETTE_OMITS: readonly KeyAction[] = ["next", "previous", "nextMatch", "previousMatch", "previousView", "nextView", "back", "close", "tick", "palette"];

/**
 * Commands that change bookmarks (`writes`), or that remove them, open many
 * tabs, or run a rule (`danger`). They are never the first highlight unless the
 * typed text names them (`namesLabel`).
 */
export const PALETTE_CHANGES: Readonly<Partial<Record<KeyAction, "writes" | "danger">>> = {
  star: "writes",
  archive: "writes",
  selectNone: "writes",
  undo: "writes",
  redo: "writes",
  remove: "danger",
  openAll: "danger",
};
