import { expect, test } from "vitest";
import { ACTIONS, BINDINGS, FOOTERS, MANAGER_GROUPS, PALETTE, PALETTE_ACTIONS, PALETTE_OMITS, capText, eventStroke, footerKeys, groupRows, isSingleKey, keyEvents, keyText, parseKeys, sameStroke, type Binding, type KeyContext, type Stroke } from "./keys.ts";

const CONTEXTS: KeyContext[] = ["list", "reader", "rules", "editor", "tags", "history", "removed", "view", "popup"];

function inContext(context: KeyContext): Binding[] {
  return BINDINGS.filter((binding) => binding.contexts.includes(context) || (context !== "popup" && binding.contexts.includes("manager")));
}

function canonical(keys: string, mac: boolean): string {
  return parseKeys(keys, mac)
    .map((stroke) => JSON.stringify(stroke))
    .join(" ");
}

test.each(CONTEXTS.flatMap((context) => [false, true].map((mac) => [context, mac] as const)))("no two actions share keys in %s (macOS: %s)", (context, mac) => {
  const seen = new Map<string, string>();
  for (const binding of inContext(context)) {
    // The focused element's keys and the page's keys can coincide only when the same element serves both.
    const key = `${binding.owner ?? "page"} ${canonical(binding.keys, mac)}`;
    const action = seen.get(key);
    expect(action === undefined || action === binding.action, `${binding.keys} is ${action} and ${binding.action}`).toBe(true);
    seen.set(key, binding.action);
  }
});

test.each(CONTEXTS)("no sequence in %s starts with a key that acts alone", (context) => {
  const page = inContext(context).filter((binding) => binding.owner === undefined);
  const firsts = page.flatMap((binding) => {
    const strokes = parseKeys(binding.keys, false);
    return strokes.length === 2 ? [strokes[0]] : [];
  });
  for (const binding of page) {
    const [only, ...rest] = parseKeys(binding.keys, false);
    if (only === undefined || rest.length > 0) continue;
    for (const first of firsts) expect(sameStroke(only, first as Stroke), `${binding.keys} also starts a sequence`).toBe(false);
  }
});

test("every action has a label, and every binding names an action with a group the dialog or the popup list shows", () => {
  for (const [action, { label, group }] of Object.entries(ACTIONS)) {
    expect(label.trim(), action).not.toBe("");
    expect([...MANAGER_GROUPS, "Popup"]).toContain(group);
  }
  for (const binding of BINDINGS) expect(Object.keys(ACTIONS)).toContain(binding.action);
});

test("the Keys sheet lists every binding of the manager and the palette every action the page runs", () => {
  const listed = MANAGER_GROUPS.flatMap((group) => groupRows(group, false));
  for (const binding of BINDINGS.filter((found) => !found.contexts.includes("popup"))) {
    const row = listed.find((found) => found.of.includes(binding.action));
    expect(row?.keys, binding.keys).toContainEqual(keyText(binding.keys, false));
  }
  for (const binding of BINDINGS.filter((found) => found.owner === undefined && !found.contexts.includes("popup") && !PALETTE_OMITS.includes(found.action))) {
    expect(PALETTE_ACTIONS, binding.action).toContain(binding.action);
  }
  for (const row of groupRows("Popup", false)) expect(PALETTE_ACTIONS).not.toContain(row.action);
  expect(new Set(PALETTE_ACTIONS).size).toBe(PALETTE_ACTIONS.length);
  for (const action of PALETTE_OMITS) expect(PALETTE_ACTIONS, action).not.toContain(action);
});

test("the Keys sheet's lines merge actions that share one, and read keys of one action as alternatives", () => {
  const line = (group: Parameters<typeof groupRows>[0], label: string, singleKeys = true) => groupRows(group, false, singleKeys).find((row) => row.label === label);
  expect(line("Move", "Next, previous")).toMatchObject({ keys: [["J"], ["K"]], of: ["next", "previous"] });
  expect(line("Bookmark", "Remove")).toMatchObject({ keys: [["#"], ["Delete"], ["Backspace"]], of: ["remove", "remove", "remove"] });
  expect(line("Select", "None")).toMatchObject({ keys: [["*", "N"]] });
  expect(line("Search", "Suggestions")).toMatchObject({ keys: [["Ctrl+Space"], ["Alt+↓"]] });
  expect(line("Bookmark", "Restore in Removed")?.keys).toEqual([["Enter"]]);
  expect(line("Search", "Back to the commands")?.keys).toEqual([["Backspace"]]);
  expect(line("Rules", "Back to Rules")?.keys).toEqual([["Esc"]]);
  for (const context of ["tags", "rules", "history", "removed"] as const) expect(BINDINGS.some((binding) => binding.action === "next" && binding.contexts.includes(context)), context).toBe(true);
  for (const action of ["tags", "collections", "notes"] as const) expect(BINDINGS.find((binding) => binding.action === action)?.contexts).toContain("reader");
  expect(line("Bookmark", "Edit title", false)).toMatchObject({ keys: [["F2"]] });
  expect(line("Bookmark", "Star", false)).toBeUndefined();
  expect(line("Bookmark", "Remove", false)).toBeUndefined();
  expect(line("Undo", "Undo", false)).toMatchObject({ keys: [["Ctrl+Z"]] });
  expect(groupRows("Go to", false, false).map((row) => row.label)).toEqual(["Rename sidebar entry", "Delete sidebar entry"]);
  expect(groupRows("Move", true, true).find((row) => row.label === "Up, down")?.keys[0]).toEqual(["↑"]);
});

test("the palette's groups name actions of the table, in the order the spec gives", () => {
  expect(Object.values(PALETTE).map((group) => group.heading)).toEqual(["This bookmark", "Markdown", "Select", "Go to", "View", "Tools"]);
  expect(PALETTE.target.shown.slice(0, 2)).toEqual(["open", "star"]);
  expect(PALETTE.markdown.shown.map((action) => ACTIONS[action].label)).toEqual(["Copy", "Options…", "Download"]);
  for (const action of PALETTE_ACTIONS) expect(ACTIONS[action].group, action).not.toBe("Popup");
});

test("single-key shortcuts are the keys without Ctrl or Cmd that type a character, and Delete and Backspace", () => {
  const single = BINDINGS.filter(isSingleKey).map((binding) => binding.keys);
  expect(single).toEqual(expect.arrayContaining(["j", "g a", "#", "?", "/", "Delete", "Backspace", "Shift+O", "z", "[", "* a"]));
  expect(single).not.toEqual(expect.arrayContaining(["Escape"]));
  expect(single.some((keys) => keys.startsWith("Mod+") || keys === "F2" || keys.startsWith("Arrow"))).toBe(false);
});

test("s stars from the list and the reader, g s goes to Starred, and Open all and Sort… are palette commands without keys", () => {
  const star = BINDINGS.filter((binding) => binding.action === "star");
  expect(star.map(({ keys, contexts }) => ({ keys, contexts }))).toEqual([{ keys: "s", contexts: ["list", "reader"] }]);
  expect(star.every(isSingleKey)).toBe(true);
  expect(BINDINGS.filter((binding) => binding.keys === "g s").map((binding) => binding.action)).toEqual(["goStarred"]);
  for (const action of ["openAll", "sort", "sortBest", "sortNewest", "sortOldest", "sortChanged", "sortTitle", "sortSite"] as const) {
    expect(BINDINGS.some((binding) => binding.action === action), action).toBe(false);
  }
  expect(PALETTE_ACTIONS).toEqual(expect.arrayContaining(["openAll", "sort"]));
  expect(PALETTE_ACTIONS).not.toContain("sortNewest");
  expect(groupRows("Bookmark", false).find((row) => row.action === "star")?.keys).toEqual([["S"]]);
});

test("c copies Markdown, Shift C opens its options, d downloads it, and a copies the address, as data keys of the list and the reader", () => {
  const keyed = (action: string) => BINDINGS.filter((binding) => binding.action === action).map(({ keys, contexts, owner, inFields }) => ({ keys, contexts, owner, inFields }));
  const data = (keys: string) => [{ keys, contexts: ["list", "reader"], owner: undefined, inFields: undefined }];
  expect(keyed("copyMarkdown")).toEqual(data("c"));
  expect(keyed("copyMarkdownOptions")).toEqual(data("Shift+C"));
  expect(keyed("downloadMarkdown")).toEqual(data("d"));
  expect(keyed("copy")).toEqual(data("a"));
  for (const keys of ["c", "Shift+C", "d", "a"]) expect(isSingleKey(BINDINGS.find((binding) => binding.keys === keys) as Binding), keys).toBe(true);
  // a is also the second key of g a and * a, which a press of a alone never reaches, and Mod A selects all.
  expect(BINDINGS.filter((binding) => /(^|[ +])a$/i.test(binding.keys)).map((binding) => `${binding.keys} ${binding.action}`)).toEqual(["g a goAll", "Mod+A selectAll", "* a selectAll", "a copy"]);
  expect(BINDINGS.filter((binding) => /(^| )(Shift\+)?d$/i.test(binding.keys)).map((binding) => binding.keys)).toEqual(["d"]);
  expect(groupRows("Markdown", false).map((row) => `${row.keys.map((keys) => keys.join(" ")).join(", ")} ${row.label}`)).toEqual(["C Copy", "Shift+C Options", "D Download"]);
  expect(groupRows("Bookmark", false).find((row) => row.action === "copy")).toMatchObject({ label: "Copy address", keys: [["A"]] });
  expect([ACTIONS.copyMarkdown.label, ACTIONS.copyMarkdownOptions.label, ACTIONS.downloadMarkdown.label]).toEqual(["Copy", "Options…", "Download"]);
});

test("keys read as each platform writes them", () => {
  expect(keyText("Mod+Shift+Z", false)).toEqual(["Ctrl+Shift+Z"]);
  expect(keyText("Mod+Shift+Z", true)).toEqual(["⇧⌘Z"]);
  expect(keyText("Mod+K", true)).toEqual(["⌘K"]);
  expect(keyText("g a", false)).toEqual(["G", "A"]);
  expect(keyText("Shift+O", false)).toEqual(["Shift+O"]);
  expect(keyText("Backspace", true)).toEqual(["⌫"]);
  expect(keyText("Ctrl+Space", true)).toEqual(["⌃Space"]);
});

function typed(key: string, code: string, altGraph = false): KeyboardEvent {
  return { key, code, ctrlKey: altGraph, metaKey: false, shiftKey: false, altKey: altGraph, getModifierState: (modifier: string) => modifier === "AltGraph" && altGraph } as unknown as KeyboardEvent;
}

test.each([
  ["BÉPO ê", typed("ê", "KeyZ"), "ê"],
  ["BÉPO à", typed("à", "KeyX"), "à"],
  ["BÉPO è", typed("è", "KeyT"), "è"],
  ["Turkish-F ğ", typed("ğ", "KeyE"), "ğ"],
  ["Turkish-F ö", typed("ö", "KeyX"), "ö"],
  ["Turkish-F ü", typed("ü", "KeyG"), "ü"],
  ["Lithuanian ū", typed("ū", "KeyX"), "ū"],
  ["Polish AltGr+Z ż", typed("ż", "KeyZ", true), "ż"],
  ["Polish AltGr+E ę", typed("ę", "KeyE", true), "ę"],
  ["Russian я", typed("я", "KeyZ"), "z"],
  ["Russian у", typed("у", "KeyE"), "e"],
  ["Greek ζ", typed("ζ", "KeyZ"), "z"],
  ["Greek ε", typed("ε", "KeyE"), "e"],
  ["AZERTY a", typed("a", "KeyQ"), "a"],
  ["AZERTY z", typed("z", "KeyW"), "z"],
  ["QWERTZ z", typed("z", "KeyY"), "z"],
  ["Dvorak e", typed("e", "KeyD"), "e"],
  ["Dvorak j", typed("j", "KeyC"), "j"],
  ["AltGr on a Cyrillic key", typed("ѕ", "KeyZ", true), "ѕ"],
])("%s matches its own key, or a US key for a non-Latin letter", (_, event, key) => {
  expect(eventStroke(event)).toMatchObject({ key, ctrl: false, alt: false });
});

test("every pair of the key footer names an action, the first key of a sequence of the table, or a key its view handles", () => {
  for (const { left, right } of Object.values(FOOTERS)) {
    for (const entry of [...left, ...right]) {
      if ("keys" in entry) expect(parseKeys(entry.keys, false), entry.keys).toHaveLength(1);
      else if ("action" in entry) expect(ACTIONS[entry.action], entry.action).toBeDefined();
      else expect(BINDINGS.some((binding) => binding.keys.startsWith(`${entry.sequence} `)), entry.sequence).toBe(true);
    }
  }
});

test("the key footer shows each pair with the first binding of its action that works, and none when none does", () => {
  const keys = (entries: Parameters<typeof footerKeys>[0], works: (binding: Binding) => boolean) => footerKeys(entries, works).map(({ keys, label }) => `${capText(keys, false)} ${label}`);
  expect(keys(FOOTERS.list.left, () => true)).toEqual(["J Next", "K Previous", "↵ Details", "X Select", "/ Search", "G Go to"]);
  expect(keys(FOOTERS.list.right, () => true)).toEqual(["Ctrl Z Undo", "? Keys"]);
  expect(keys(FOOTERS.tags.left, () => true)).toEqual(["J Next", "K Previous", "↵ Open", "F2 Rename"]);
  const named = (binding: Binding) => !isSingleKey(binding);
  expect(keys(FOOTERS.list.left, named)).toEqual(["↵ Details", "Space Select"]);
  expect(keys(FOOTERS.list.right, named)).toEqual(["Ctrl Z Undo"]);
  expect(keys(FOOTERS.bookmark.left, named)).toEqual(["Space Select", "Ctrl K All"]);
  expect(keys(FOOTERS.selection.left, () => true).slice(0, 3)).toEqual(["C Copy", "Shift C Options", "D Download"]);
  expect(keys(FOOTERS.copy.left, () => true)).toEqual(["↵ Copy", "D Download", "Tab Next option", "Esc Close"]);
  expect(keys(FOOTERS.copyDownload.left, () => true)).toEqual(["↵ Download", "Tab Next option", "Esc Close"]);
  expect(keys([{ action: "openAll", label: "Open all" }], () => true)).toEqual([]);
});

test("key caps read as the footer and menus show them, and a press sends the events the keys type", () => {
  expect(capText("Mod+Shift+Z", false)).toBe("Ctrl Shift Z");
  expect(capText("Mod+K", true)).toBe("⌘K");
  expect(capText("Enter", false)).toBe("↵");
  expect(capText("Enter", true)).toBe("↵");
  expect(capText("g a", false)).toBe("G A");
  expect(capText("ArrowUp ArrowDown", false)).toBe("↑ ↓");
  expect(keyEvents("Shift+C", false)).toEqual([{ key: "C", code: "KeyC", ctrlKey: false, metaKey: false, shiftKey: true, altKey: false, bubbles: true, cancelable: true }]);
  expect(keyEvents("Mod+K", true)[0]).toMatchObject({ key: "k", metaKey: true, ctrlKey: false });
  expect(keyEvents("Space", false)[0]).toMatchObject({ key: " ", code: "" });
  expect(keyEvents("g a", false).map((init) => init.key)).toEqual(["g", "a"]);
});
