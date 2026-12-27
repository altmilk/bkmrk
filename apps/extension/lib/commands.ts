export interface Command {
  name: string;
  label: string;
  keys?: { default: string; mac: string };
  /** What the browser's shortcut settings call it. `_execute_action` has none: browsers show the extension's name. */
  description?: string;
}

export const OPEN_MANAGER = "open-manager";
export const SAVE_TABS = "save-tabs";

/** In the order the shortcuts dialog lists them. */
export const COMMANDS: readonly Command[] = [
  // Neither these keys nor Open bkmrk's are browser shortcuts in Chrome or Firefox.
  { name: "_execute_action", label: "Save this page", keys: { default: "Alt+Shift+K", mac: "MacCtrl+Shift+K" } },
  { name: OPEN_MANAGER, label: "Open bkmrk", keys: { default: "Alt+Shift+L", mac: "MacCtrl+Shift+L" }, description: "Open bookmarks" },
  { name: SAVE_TABS, label: "Save all tabs", description: "Save all tabs in the window" },
];

export function manifestCommands(): Record<string, { suggested_key?: { default: string; mac: string }; description?: string }> {
  return Object.fromEntries(
    COMMANDS.map(({ name, keys, description }) => [name, { ...(keys !== undefined && { suggested_key: keys }), ...(description !== undefined && { description }) }]),
  );
}
