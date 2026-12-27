/**
 * Writes a shortcut from `commands.getAll()` as the platform names its keys.
 * Firefox reports shortcuts in manifest form, where on macOS `MacCtrl` is the
 * Control key and `Ctrl` the Command key. Chrome reports them ready to show,
 * with symbols on macOS (`⌃⇧K`), so a shortcut without `+` passes through.
 */
export function shortcutText(shortcut: string, mac: boolean): string {
  if (!mac || !shortcut.includes("+")) return shortcut;
  const names: Record<string, string> = { MacCtrl: "Control", Ctrl: "Command", Alt: "Option", Command: "Command" };
  return shortcut
    .split("+")
    .map((key) => names[key] ?? key)
    .join("+");
}
