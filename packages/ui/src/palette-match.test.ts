import { expect, test } from "vitest";
import { ACTIONS, PALETTE, PALETTE_CHANGES, type KeyAction, type PaletteGroup } from "./keys.ts";
import { changes, GROUP_ROWS, LIST_ROWS, matchCommands, rankItems, type MatchSection, type PaletteItem } from "./palette-match.ts";

function command(action: KeyAction, more: Partial<PaletteItem> = {}): PaletteItem {
  const flag = PALETTE_CHANGES[action];
  return { key: action, label: ACTIONS[action].label, ...(flag !== undefined && { [flag]: true }), ...more };
}

const group = (name: PaletteGroup, overrides: Partial<Record<KeyAction, Partial<PaletteItem>>> = {}, skip: KeyAction[] = []) =>
  [...PALETTE[name].shown, ...PALETTE[name].typed].filter((action) => !skip.includes(action)).map((action) => command(action, overrides[action]));

function sections(target: "one" | "ticks" | "none"): MatchSection[] {
  const rules = ["Reading time", "Tag by site"].flatMap((name): PaletteItem[] => [
    { key: `run:${name}`, label: `Run “${name}”`, danger: true },
    { key: `edit:${name}`, label: `Edit “${name}”` },
  ]);
  const goto: PaletteItem[] = [
    ...group("goto", { goCollection: { mode: "collection" }, goTag: { mode: "tag" }, goSaved: { mode: "saved" }, goArchived: { words: "Archived" } }),
    ...["recipe", "product", "article", "post", "video", "repository", "paper", "question", "discussion", "book", "movie", "podcast", "music"].map((type) => ({ key: `type:${type}`, label: ({ repository: "Repositories", movie: "Movies and shows", music: "Albums and tracks" } as Record<string, string>)[type] ?? `${type[0]?.toUpperCase()}${type.slice(1)}s`, words: `type:${type}` })),
    ...["Reading", "Work", "Recipes to try"].map((name) => ({ key: `c:${name}`, label: name })),
    ...["news", "dev", "to-read", "ai"].map((tag) => ({ key: `t:${tag}`, label: tag })),
    { key: "s:weekly", label: "Weekly reads" },
  ];
  const ticks = target === "ticks";
  const tools = [
    ...group("tools", {}, ["openAll"]),
    ...(ticks ? [] : [command("openAll"), { key: "copyList", label: "Copy list" }, { key: "listRule", label: "Run rule on the list…", mode: "listRule" }]),
  ];
  return [
    ...(target === "none"
      ? []
      : [
          {
            key: "target",
            heading: ticks ? "3 selected" : PALETTE.target.heading,
            items: group(
              "target",
              ticks ? { open: { label: "Open all", danger: true }, remove: { label: "Remove 3 bookmarks…" }, copy: { label: "Copy addresses" }, runRule: { mode: "rule" } } : { runRule: { mode: "rule" } },
              ticks ? [] : ["selectNone"],
            ),
          },
          { key: "markdown", heading: "Markdown", words: "Markdown", items: group("markdown") },
        ]),
    { key: "select", heading: "Select", items: group("select", { selectAll: { label: "All 12 here" } }) },
    { key: "goto", heading: "Go to", words: "Go to", items: goto },
    { key: "view", heading: "View", words: "View", items: group("view", { layout: { label: "Cards" }, sort: { mode: "sort" } }) },
    { key: "tools", heading: "Tools", items: tools },
    { key: "rules", heading: "Rules", words: "Rules", items: rules },
  ];
}

const letters = [..."abcdefghijklmnopqrstuvwxyz"];

test("no one- or two-letter query highlights a command that changes bookmarks", () => {
  const queries = [...letters, ...letters.flatMap((a) => letters.map((b) => a + b)), "un", "rm", "re", "op", "cl", "st"];
  for (const target of ["one", "ticks", "none"] as const) {
    const all = sections(target);
    const items = new Map(all.flatMap((section) => section.items.map((item) => [item.key, item])));
    for (const query of queries) {
      const { highlight } = matchCommands(all, query);
      const item = highlight === undefined ? undefined : items.get(highlight);
      expect(item !== undefined && changes(item), `${target} "${query}" highlights ${item?.label}`).toBe(false);
    }
  }
});

test("a command that changes bookmarks takes the highlight only once the typed text names it", () => {
  const one = sections("one");
  for (const [query, key] of [
    ["und", "undo"],
    ["undo", "undo"],
    ["redo", "redo"],
    ["star", "star"],
    ["remove", "remove"],
  ] as const)
    expect(matchCommands(one, query).highlight, query).toBe(key);
  for (const query of ["u", "un", "r", "re", "s", "a", "mo", "rm"]) expect(matchCommands(one, query).highlight, query).not.toMatch(/^(undo|redo|star|archive|remove)$/u);
  expect(matchCommands([{ key: "tools", heading: "Tools", items: [command("undo"), command("redo")] }], "u").highlight).toBeUndefined();
  expect(matchCommands(sections("ticks"), "cl").highlight).not.toBe("selectNone");
  expect(matchCommands(sections("ticks"), "clear").highlight).toBe("selectNone");
  expect(matchCommands(sections("ticks"), "remove").highlight).toBe("remove");
  expect(matchCommands(sections("one"), "remove").highlight).toBe("remove");
});

test("a command that changes bookmarks ranks below every command that doesn't until the typed text names it, then below an equal match", () => {
  const items: PaletteItem[] = ["Remove", "Read", "Rename", "Run rule…", "Restore"].map((label) => ({ key: label, label, danger: label === "Remove" || label === "Run rule…" }));
  const labels = (query: string, from = items) => rankItems(from, query).map(({ item }) => item.label);
  expect(labels("re")).toEqual(["Read", "Rename", "Restore", "Remove", "Run rule…"]);
  expect(labels("r").slice(-2)).toEqual(["Remove", "Run rule…"]);
  expect(labels("remove")).toEqual(["Remove"]);
  expect(labels("run")[0]).toBe("Run rule…");
  const open: PaletteItem[] = [
    { key: "all", label: "Open all", danger: true },
    { key: "open", label: "Open" },
  ];
  expect(labels("op", open)).toEqual(["Open", "Open all"]);
  expect(labels("open", open)).toEqual(["Open", "Open all"]);
  expect(labels("open al", open)).toEqual(["Open all"]);
});

test("word starts and runs rank first, and equal matches keep their order", () => {
  const items: PaletteItem[] = ["Remove", "Go to Removed", "Previous sidebar entry", "Read the page's text"].map((label) => ({ key: label, label }));
  const labels = (query: string, from = items) => rankItems(from, query).map(({ item }) => item.label);
  expect(labels("rem")).toEqual(["Remove", "Go to Removed"]);
  expect(labels("re")).toEqual(["Remove", "Read the page's text", "Go to Removed", "Previous sidebar entry"]);
  expect(labels("gtt", [{ key: "a", label: "Edit tags" }, { key: "b", label: "Go to tag…" }])).toEqual(["Go to tag…"]);
});

test("“archive” goes to the Archive view, and the two rows named Archive say which is which", () => {
  const { groups, highlight } = matchCommands(sections("one"), "archive");
  expect(highlight).toBe("goArchived");
  const rows = groups.flatMap(({ items }) => items.map(({ item }) => item)).filter((item) => item.label === "Archive");
  expect(rows.map((item) => [item.key, item.detail])).toEqual([
    ["archive", "This bookmark"],
    ["goArchived", "Go to"],
  ]);
  expect(matchCommands(sections("one"), "arc").highlight).toBe("goArchived");
  expect(matchCommands(sections("one"), "archived").highlight).toBe("goArchived");
  expect(matchCommands(sections("one"), "go to archive").highlight).toBe("goArchived");
});

function gotoLabels(names: string[], query: string): string[] {
  const items = [...group("goto"), ...names.map((name) => ({ key: `t:${name}`, label: name }))];
  return matchCommands([{ key: "goto", heading: "Go to", words: "Go to", items }], query).groups.flatMap(({ items: found }) => found.map(({ item }) => item.label));
}

test("an exact label leads its group, and the group's words don't outrank the label", () => {
  expect(gotoLabels(["agile", "agents", "aging", "ag", "agenda", "agriculture", "algorithms", "angular", "tag"], "tag")[0]).toBe("tag");
  expect(gotoLabels(["agile", "agents", "aging", "ag", "agenda", "agriculture", "algorithms", "angular", "tag"], "tag").slice(0, 2)).toEqual(["tag", "Tag…"]);
  expect(gotoLabels(["tools", "tutorials", "to", "toread", "today", "tokyo", "torrent", "tor", "todo"], "todo")[0]).toBe("todo");
  expect(gotoLabels(["js", "ai", "ml", "ux", "db", "os", "ci", "ui", "go"], "go")[0]).toBe("go");
  expect(gotoLabels(["nerds", "new-sites", "network-security", "newsletters", "news"], "news")[0]).toBe("news");
  expect(gotoLabels([], "go to star")[0]).toBe("Starred");
});

test("a match runs across the group's words and the label or the hidden words, not all three", () => {
  for (const target of ["one", "ticks", "none"] as const) {
    const { groups, highlight } = matchCommands(sections(target), "sort");
    expect(groups.flatMap(({ items }) => items.map(({ item }) => item.label))).toEqual([ACTIONS.sort.label]);
    expect(highlight).toBe("sort");
  }
  const goto = sections("none").find(({ key }) => key === "goto") as MatchSection;
  expect(rankItems(goto.items, "go to repositories", goto.words)[0]?.item.label).toBe("Repositories");
  expect(rankItems(goto.items, "go to type:repository", goto.words)[0]?.item.label).toBe("Repositories");
  expect(rankItems(goto.items, "go to type:paper", goto.words)[0]?.item.label).toBe("Papers");
  expect(rankItems(goto.items, "go to questions", goto.words)[0]?.item.label).toBe("Questions");
  expect(rankItems(goto.items, "go to discussions", goto.words)[0]?.item.label).toBe("Discussions");
  expect(rankItems(goto.items, "go to type:discussion", goto.words)[0]?.item.label).toBe("Discussions");
  expect(rankItems(goto.items, "go to books", goto.words)[0]?.item.label).toBe("Books");
  expect(rankItems(goto.items, "type:music", goto.words)[0]?.item.label).toBe("Albums and tracks");
});

test("exact matches are never cut by a group's cap, up to the list's", () => {
  const near = Array.from({ length: 20 }, (_, n) => `news-${String.fromCharCode(97 + n)}`);
  expect(gotoLabels([...near, "news"], "news")).toEqual(["news", ...near.slice(0, GROUP_ROWS)]);

  const notes = Array.from({ length: 60 }, (_, n): PaletteItem => ({ key: `c:${n}`, label: "Notes", detail: `in Area ${n}` }));
  const { groups, hidden } = matchCommands([{ key: "goto", heading: "Go to", words: "Go to", items: [...notes, { key: "c:x", label: "Notebooks" }] }], "notes");
  expect(groups[0]?.items.filter(({ exact }) => exact)).toHaveLength(LIST_ROWS);
  expect(groups[0]?.items.at(-1)?.item.label).toBe("Notebooks");
  expect(hidden).toBe(60 - LIST_ROWS);
  expect(groups[0]?.items[1]?.item.detail).toBe("in Area 1");
});
