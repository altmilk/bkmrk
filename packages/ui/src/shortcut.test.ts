import { expect, test } from "vitest";
import { shortcutText } from "./shortcut.ts";

test("Firefox's macOS shortcuts name the Control, Command, and Option keys", () => {
  expect(shortcutText("MacCtrl+Shift+K", true)).toBe("Control+Shift+K");
  expect(shortcutText("Ctrl+Alt+K", true)).toBe("Command+Option+K");
});

test("other platforms and Chrome's macOS symbols pass through", () => {
  expect(shortcutText("Alt+Shift+K", false)).toBe("Alt+Shift+K");
  expect(shortcutText("⌃⇧K", true)).toBe("⌃⇧K");
});
