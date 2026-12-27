<script lang="ts">
  import { tick } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import Button from "./Button.svelte";
  import Dialog from "./Dialog.svelte";
  import Icon from "./Icon.svelte";
  import type { IconName } from "./icons/icons.ts";
  import { goneText } from "./describe.ts";
  import { draggedBy, startDrag, type Dragged } from "./drag.ts";
  import type { KeyAction } from "./keys.ts";
  import Menu, { type MenuItem } from "./Menu.svelte";
  import { removeTagDialog, renameTagDialog, tagMenuItems } from "./tag-actions.ts";
  import type { BulkAction, CollectionProblem, CollectionRow, LibraryCounts, ListedView, ManagerSource, SavedSearch, SavedSearchProblem } from "./source.ts";
  import { treeOrder, within } from "./tree.ts";
  import { sameFilter } from "./view.ts";

  type Choice = ListedView | { type: "history" } | { type: "rules" } | { type: "settings" } | { type: "removed" } | { type: "tags" };

  interface Props {
    view: Choice;
    counts: LibraryCounts | undefined;
    /** Until this is true, the empty lists don't mean an empty library. */
    loaded: boolean;
    collections: CollectionRow[];
    saved: SavedSearch[];
    savedCounts: Map<string, number>;
    source: ManagerSource;
    onselect(view: Choice): void;
    /** Replaces the view in place, after the collection, tag, or saved search it names is deleted or renamed. */
    onreplace(view: ListedView): void;
    onopen(view: ListedView): void;
    oncopylist(view: ListedView, anchor: HTMLElement): void;
    /** Shows a message for a change that changed nothing; the manager names the changes that did. */
    announce(text: string): void;
    onsavetabs(): void;
  }

  let { view, counts, loaded, collections, saved, savedCounts, source, onselect, onreplace, onopen, oncopylist, announce, onsavetabs }: Props = $props();

  type Tree = "views" | "saved" | "collections" | "tags" | "tools";

  interface Item {
    key: string;
    tree: Tree;
    view: Choice;
    label: string;
    icon: IconName | undefined;
    count: number | undefined;
    level: number;
    parent: string | undefined;
    expanded: boolean | undefined;
  }

  const TAGS_SHOWN = 3;
  const COLLAPSED_KEY = "bkmrk.collapsed";
  const TREES: Tree[] = ["views", "saved", "collections", "tags", "tools"];
  const number = new Intl.NumberFormat();
  const list = new Intl.ListFormat(undefined, { type: "conjunction" });

  const collapsed = new SvelteSet<string>(readCollapsed());
  let focusedKey = $state<string>();
  let menu = $state<{ anchor: HTMLElement; key: string; label: string; items: MenuItem[] }>();
  let dialog = $state<{
    title: string;
    field?: { label: string; value: string };
    choice?: { label: string; options: { value: string; label: string }[]; value: string };
    message?: string;
    confirm: string;
    danger?: boolean;
    submit(values: { text: string; choice: string }): Promise<string | undefined>;
    returnTo: string | undefined;
  }>();
  let root: HTMLElement | undefined = $state();

  function readCollapsed(): string[] {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]");
      return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
    } catch {
      return [];
    }
  }

  function saveCollapsed() {
    try {
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]));
    } catch {
      // The tree opens expanded next time.
    }
  }

  const collectionCounts = $derived(new Map(counts?.collections ?? []));
  const entries = $derived(treeOrder(collections));
  const names = $derived(new Map(collections.map((collection) => [collection.id, collection.name])));

  const flat = (key: string, tree: Tree, choice: Choice, label: string, icon: IconName | undefined, count?: number): Item => ({ key, tree, view: choice, label, icon, count, level: 1, parent: undefined, expanded: undefined });

  const viewItems = $derived<Item[]>([
    flat("all", "views", { type: "all" }, "All", "library", counts?.all),
    flat("starred", "views", { type: "starred" }, "Starred", "star", counts?.starred),
    flat("unfiled", "views", { type: "unfiled" }, "Unfiled", "inbox", counts?.unfiled),
    flat("archived", "views", { type: "archived" }, "Archive", "archive", counts?.archived),
    ...(counts?.linkCheck === true || (counts?.broken ?? 0) > 0 || view.type === "broken" ? [flat("broken", "views", { type: "broken" }, "Broken links", "unlink", counts?.broken)] : []),
    flat("removed", "views", { type: "removed" }, "Removed", "trash-2"),
  ]);

  const toolItems: Item[] = [
    flat("rules", "tools", { type: "rules" }, "Rules", "zap"),
    flat("history", "tools", { type: "history" }, "History", "history"),
    flat("settings", "tools", { type: "settings" }, "Settings", "settings"),
  ];

  const savedItems = $derived<Item[]>(saved.map((search) => flat(`s:${search.id}`, "saved", { type: "saved", id: search.id }, search.name, "search", savedCounts.get(search.id))));

  const collectionItems = $derived.by(() => {
    const items: Item[] = [];
    let hiddenBelow = Infinity;
    for (const entry of entries) {
      if (entry.depth > hiddenBelow) continue;
      hiddenBelow = Infinity;
      const { id, name, parent } = entry.collection;
      const isCollapsed = collapsed.has(id);
      if (entry.parent && isCollapsed) hiddenBelow = entry.depth;
      items.push({
        key: `c:${id}`,
        tree: "collections",
        view: { type: "collection", id },
        label: name,
        icon: entry.parent && !isCollapsed ? "folder-open" : "folder",
        count: collectionCounts.get(id),
        level: entry.depth + 1,
        parent: parent === null ? undefined : `c:${parent}`,
        expanded: entry.parent ? !isCollapsed : undefined,
      });
    }
    return items;
  });

  // The Archived view lists the tags of archived bookmarks; every other view, those of the rest.
  const usedTags = $derived.by(() => {
    const archived = view.type === "archived";
    const tags = (counts?.tags ?? []).map(([tag, count, total]): [string, number] => [tag, archived ? total - count : count]).filter(([, count]) => count > 0);
    return archived ? tags.sort((a, b) => b[1] - a[1]) : tags;
  });
  const tagItems = $derived.by(() => {
    const items: Item[] = usedTags.slice(0, TAGS_SHOWN).map(([tag, count]) => flat(`t:${tag}`, "tags", { type: "tag", tag }, tag, "hash", count));
    if (view.type === "tag" && !items.some((item) => item.view.type === "tag" && item.view.tag === view.tag)) {
      const listed = counts?.tags.find(([tag]) => tag === view.tag);
      if (listed) items.push(flat(`t:${view.tag}`, "tags", view, view.tag, "hash", listed[1]));
    }
    if (counts !== undefined && counts.tags.length > 0) items.push(flat("tags", "tags", { type: "tags" }, "All tags", undefined));
    return items;
  });

  const trees = $derived<Record<Tree, Item[]>>({ views: viewItems, saved: savedItems, collections: collectionItems, tags: tagItems, tools: toolItems });

  function selectedIn(tree: Tree): string | undefined {
    return trees[tree].find((item) => sameFilter(item.view, view))?.key;
  }

  function tabStop(tree: Tree): string | undefined {
    const items = trees[tree];
    if (focusedKey !== undefined && items.some((item) => item.key === focusedKey)) return focusedKey;
    return selectedIn(tree) ?? items[0]?.key;
  }

  function element(key: string): HTMLElement | null {
    return root?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`) ?? null;
  }

  async function focusItem(key: string | undefined) {
    if (key === undefined) return;
    focusedKey = key;
    await tick();
    element(key)?.focus();
  }

  function toggle(item: Item) {
    const id = item.key.slice(2);
    if (collapsed.has(id)) collapsed.delete(id);
    else collapsed.add(id);
    saveCollapsed();
  }

  function onkeydown(event: KeyboardEvent, tree: Tree) {
    const items = trees[tree];
    const index = items.findIndex((item) => item.key === focusedKey);
    const item = items[index];
    if (item === undefined) return;
    const nextTree = (step: number) => {
      for (let t = TREES.indexOf(tree) + step; t >= 0 && t < TREES.length; t += step) {
        const other = trees[TREES[t] as Tree];
        if (other.length > 0) return step > 0 ? other[0] : other.at(-1);
      }
      return undefined;
    };
    switch (event.key) {
      case "ArrowDown":
        void focusItem((items[index + 1] ?? nextTree(1))?.key);
        break;
      case "ArrowUp":
        void focusItem((items[index - 1] ?? nextTree(-1))?.key);
        break;
      case "ArrowRight":
        if (item.expanded === false) toggle(item);
        else if (item.expanded === true) void focusItem(items[index + 1]?.key);
        break;
      case "ArrowLeft":
        if (item.expanded === true) toggle(item);
        else void focusItem(item.parent);
        break;
      case "Home":
        void focusItem(items[0]?.key);
        break;
      case "End":
        void focusItem(items.at(-1)?.key);
        break;
      case "Enter":
      case " ":
        choose(item);
        break;
      case "ContextMenu":
        openMenu(item, event.currentTarget as HTMLElement);
        break;
      case "F10":
        if (!event.shiftKey) return;
        openMenu(item, event.currentTarget as HTMLElement);
        break;
      case "F2":
        if (!runEntry(item, "renameEntry")) return;
        break;
      case "Delete":
      case "Backspace":
        // Backspace is the Mac's delete key.
        if (!event.repeat) runEntry(item, "deleteEntry");
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  function choose(item: Item) {
    focusedKey = item.key;
    if (!sameFilter(item.view, view)) onselect(item.view);
  }

  function runEntry(item: Item, action: KeyAction): boolean {
    // `openMenu` builds the entries; the menu closes in the same update, so it never shows.
    openMenu(item, element(item.key) as HTMLElement);
    const entry = menu?.items.find((found) => found.action === action);
    menu = undefined;
    entry?.run();
    return entry !== undefined;
  }

  function hasMenu(item: Item): boolean {
    return item.tree === "saved" || item.tree === "collections" || item.view.type === "tag";
  }

  const openCount = (item: Item) => (item.count ? number.format(item.count) : undefined);

  function openMenu(item: Item, anchor: HTMLElement) {
    if (!hasMenu(item)) return;
    focusedKey = item.key;
    const itemElement = element(item.key) ?? anchor;
    if (item.view.type === "saved") {
      const id = item.view.id;
      const query = saved.find((search) => search.id === id)?.query ?? "";
      // The search leaves out a filter with a problem and lists more than the saved query reads.
      const blocked = source.syntax.problems(query, collections).length > 0 ? { disabled: true, reason: "Fix the saved search's problem first." } : {};
      menu = {
        anchor: itemElement,
        key: item.key,
        label: `${item.label} actions`,
        items: [
          { label: "Open all", icon: "external-link", count: openCount(item), ...blocked, run: () => onopen({ type: "saved", id }) },
          { label: "Copy list", icon: "copy", ...blocked, run: () => oncopylist({ type: "saved", id }, itemElement) },
          { label: "Rename…", icon: "pencil", action: "renameEntry", run: () => renameSaved(id) },
          { label: "Delete…", icon: "trash-2", danger: true, action: "deleteEntry", run: () => deleteSaved(id) },
        ],
      };
    } else if (item.view.type === "collection") {
      const id = item.view.id;
      menu = {
        anchor: itemElement,
        key: item.key,
        label: `${item.label} actions`,
        items: [
          { label: "Open all", icon: "external-link", count: openCount(item), run: () => onopen({ type: "collection", id }) },
          { label: "Copy list", icon: "copy", run: () => oncopylist({ type: "collection", id }, itemElement) },
          { label: "New collection inside…", icon: "folder-plus", separated: true, run: () => createCollection(id) },
          { label: "Rename…", icon: "pencil", action: "renameEntry", run: () => renameCollection(id) },
          { label: "Move to…", icon: "folder-input", run: () => moveCollection(id) },
          { label: "Delete…", icon: "trash-2", danger: true, separated: true, action: "deleteEntry", run: () => deleteCollection(id) },
        ],
      };
    } else if (item.view.type === "tag") {
      const tag = item.view.tag;
      menu = {
        anchor: itemElement,
        key: item.key,
        label: `${tag} actions`,
        items: tagMenuItems(tag, openCount(item), { onopen, oncopylist: (view) => oncopylist(view, itemElement), rename: () => renameTag(tag), remove: () => removeTag(tag) }),
      };
    }
  }

  function placeOptions(exclude: Set<string>): { value: string; label: string }[] {
    return [
      { value: "", label: "Top level" },
      ...entries.filter((entry) => !exclude.has(entry.collection.id)).map((entry) => ({ value: entry.collection.id, label: `${"\u00a0\u00a0\u00a0".repeat(entry.depth)}${entry.collection.name}` })),
    ];
  }

  const PROBLEMS: Record<CollectionProblem, string> = {
    invalid: "Names are at most 200 characters.",
    taken: "Another collection there has this name.",
    missing: "That collection no longer exists.",
    cycle: "A collection can't go inside itself.",
    "too-deep": "Collections nest at most 32 deep.",
  };

  async function attempt<T>(write: () => Promise<T>): Promise<T | { failed: true }> {
    try {
      return await write();
    } catch (error) {
      source.report(error);
      return { failed: true };
    }
  }

  const failedText = "Couldn't save the change.";
  const failed = (value: unknown): value is { failed: true } => typeof value === "object" && value !== null && "failed" in value;

  function createCollection(parent: string | null) {
    dialog = {
      title: "New collection",
      field: { label: "Name", value: "" },
      choice: { label: "Inside", options: placeOptions(new Set()), value: parent ?? "" },
      confirm: "Create",
      returnTo: parent === null ? undefined : `c:${parent}`,
      async submit({ text, choice }) {
        if (text.trim() === "") return "Enter a name.";
        const result = await attempt(() => source.createCollection(text, choice || null));
        if (failed(result)) return failedText;
        if (typeof result === "string") return PROBLEMS[result];
        if (choice) collapsed.delete(choice);
        if (dialog) dialog.returnTo = `c:${result.id}`;
        return undefined;
      },
    };
  }

  function renameCollection(id: string) {
    dialog = {
      title: "Rename collection",
      field: { label: "Name", value: names.get(id) ?? "" },
      confirm: "Rename",
      returnTo: `c:${id}`,
      async submit({ text }) {
        if (text.trim() === "") return "Enter a name.";
        const result = await attempt(() => source.renameCollection(id, text));
        if (failed(result)) return failedText;
        if (result !== undefined) return PROBLEMS[result];
        return undefined;
      },
    };
  }

  function moveCollection(id: string) {
    const current = collections.find((collection) => collection.id === id);
    dialog = {
      title: `Move ${names.get(id) ?? "collection"}`,
      choice: { label: "Move to", options: placeOptions(within(collections, id)), value: current?.parent ?? "" },
      confirm: "Move",
      returnTo: `c:${id}`,
      async submit({ choice }) {
        const result = await attempt(() => source.moveCollection(id, choice || null));
        if (failed(result)) return failedText;
        if (result !== undefined) return PROBLEMS[result];
        if (choice) collapsed.delete(choice);
        return undefined;
      },
    };
  }

  function deleteMessage(id: string, name: string, parent: string | null): string {
    const there = new Set(collections.filter((collection) => collection.parent === parent && collection.id !== id).map((collection) => collection.name.toLowerCase()));
    const clashing = collections.filter((collection) => collection.parent === id && there.has(collection.name.toLowerCase())).map((collection) => collection.name);
    const moves = "Its bookmarks stay. Collections inside it move up one level.";
    if (clashing.length === 0) return moves;
    const where = parent === null ? "The top level" : (names.get(parent) ?? "The collection above");
    const one = clashing.length === 1;
    return `${moves} ${where} already has ${one ? "a collection" : "collections"} named ${list.format(clashing)}, so ${one ? "the one moving up gets" : "the ones moving up get"} “(${name})” added to ${one ? "its name" : "their names"}.`;
  }

  function deleteCollection(id: string) {
    const name = names.get(id) ?? "collection";
    const parent = collections.find((collection) => collection.id === id)?.parent ?? null;
    dialog = {
      title: `Delete ${name}?`,
      message: deleteMessage(id, name, parent),
      confirm: "Delete",
      danger: true,
      returnTo: parent === null ? "all" : `c:${parent}`,
      async submit() {
        const result = await attempt(() => source.deleteCollection(id));
        if (failed(result)) return failedText;
        if (result === "missing") return PROBLEMS.missing;
        if (view.type === "collection" && view.id === id) onreplace(parent === null ? { type: "all" } : { type: "collection", id: parent });
        return undefined;
      },
    };
  }

  function renameTag(tag: string) {
    dialog = {
      ...renameTagDialog(tag, source, announce, (to) => {
        if (dialog) dialog.returnTo = `t:${to}`;
        if (view.type === "tag" && view.tag === tag) onreplace({ type: "tag", tag: to });
      }),
      returnTo: `t:${tag}`,
    };
  }

  function removeTag(tag: string) {
    const total = counts?.tags.find(([name]) => name === tag)?.[2] ?? 0;
    dialog = {
      ...removeTagDialog(tag, total, source, announce, () => {
        if (view.type === "tag" && view.tag === tag) onreplace({ type: "all" });
      }),
      returnTo: "all",
    };
  }

  const SAVED_PROBLEMS: Record<SavedSearchProblem, string> = {
    invalid: "Names are at most 200 characters.",
    taken: "Another saved search has this name.",
    missing: "That saved search no longer exists.",
  };

  function renameSaved(id: string) {
    dialog = {
      title: "Rename saved search",
      field: { label: "Name", value: saved.find((search) => search.id === id)?.name ?? "" },
      confirm: "Rename",
      returnTo: `s:${id}`,
      async submit({ text }) {
        if (text.trim() === "") return "Enter a name.";
        const result = await attempt(() => source.updateSearch(id, { name: text }));
        if (failed(result)) return failedText;
        if (result !== undefined) return SAVED_PROBLEMS[result];
        return undefined;
      },
    };
  }

  function deleteSaved(id: string) {
    const search = saved.find((item) => item.id === id);
    dialog = {
      title: `Delete ${search?.name ?? "saved search"}?`,
      message: "Its bookmarks stay.",
      confirm: "Delete",
      danger: true,
      returnTo: "all",
      async submit() {
        const result = await attempt(() => source.deleteSearch(id));
        if (failed(result)) return failedText;
        if (result === "missing") return SAVED_PROBLEMS.missing;
        if (view.type === "saved" && view.id === id) onreplace({ type: "all" });
        return undefined;
      },
    };
  }

  type Drop = { kind: "bulk"; ids: string[]; action: BulkAction; view: ListedView; unchanged: string; failure: string } | { kind: "move"; id: string; parent: string | null };

  let dropKey = $state<string>();

  const listsArchived = (from: ListedView) => (from.type === "saved" ? saved.find((search) => search.id === from.id)?.view.type : from.type) === "archived";

  function dropFor(dragged: Dragged, key: string): Drop | undefined {
    if (dragged.kind === "collection") {
      const { id } = dragged;
      const parent = collections.find((collection) => collection.id === id)?.parent;
      if (parent === undefined) return undefined;
      if (key === "collections") return parent === null ? undefined : { kind: "move", id, parent: null };
      if (!key.startsWith("c:")) return undefined;
      const target = key.slice(2);
      return target === parent || within(collections, id).has(target) ? undefined : { kind: "move", id, parent: target };
    }
    const { ids, view: from } = dragged;
    const bulk = (action: BulkAction, unchanged: string, failure: string): Drop => ({ kind: "bulk", ids, action, view: from, unchanged, failure });
    if (key.startsWith("c:")) {
      const collection = key.slice(2);
      if (from.type === "collection" && from.id === collection) return undefined;
      const name = names.get(collection) ?? "the collection";
      return bulk({ type: "addToCollection", collection }, `Already in ${name}.`, "Couldn't add to the collection.");
    }
    if (key.startsWith("t:")) {
      const tag = key.slice(2);
      if (from.type === "tag" && from.tag === tag) return undefined;
      return bulk({ type: "addTag", tag }, `Already tagged ${tag}.`, "Couldn't add the tag.");
    }
    if (key === "starred") return from.type === "starred" ? undefined : bulk({ type: "star" }, "Already starred.", "Couldn't star the bookmarks.");
    if (key === "archived") return listsArchived(from) ? undefined : bulk({ type: "archive" }, "Already archived.", "Couldn't archive the bookmarks.");
    if (key === "all") return listsArchived(from) ? bulk({ type: "unarchive" }, "Already unarchived.", "Couldn't unarchive the bookmarks.") : undefined;
    return undefined;
  }

  function dropAt(event: DragEvent): { key: string; drop: Drop } | undefined {
    const dragged = draggedBy(event);
    const at = (event.target as Element).closest<HTMLElement>("[data-key], [data-drop]");
    const key = at?.dataset["key"] ?? at?.dataset["drop"];
    const drop = dragged === undefined || key === undefined ? undefined : dropFor(dragged, key);
    return drop === undefined || key === undefined ? undefined : { key, drop };
  }

  function ondragover(event: DragEvent) {
    const target = dropAt(event);
    dropKey = target?.key;
    if (target === undefined || event.dataTransfer === null) return;
    event.preventDefault();
    const { drop } = target;
    event.dataTransfer.dropEffect = drop.kind === "move" || drop.action.type === "archive" || drop.action.type === "unarchive" ? "move" : "copy";
  }

  function ondragleave(event: DragEvent) {
    if (!(event.relatedTarget instanceof Node && root?.contains(event.relatedTarget))) dropKey = undefined;
  }

  async function ondrop(event: DragEvent) {
    const target = dropAt(event);
    dropKey = undefined;
    if (target === undefined) return;
    event.preventDefault();
    const { drop } = target;
    if (drop.kind === "move") {
      const result = await attempt(() => source.moveCollection(drop.id, drop.parent));
      if (failed(result)) announce("Couldn't move the collection.");
      else if (result !== undefined) announce(PROBLEMS[result]);
      else if (drop.parent !== null) collapsed.delete(drop.parent);
      return;
    }
    const changed = await attempt(() => source.bulk(drop.ids, drop.action, drop.view));
    if (failed(changed)) announce(drop.failure);
    else if (changed === 0) {
      // Nothing changed: the bookmarks are as the drop asks, or none of them is in the list any longer.
      const summary = await attempt(() => source.summary(drop.ids, drop.view, ""));
      announce(!failed(summary) && summary.bookmarks === 0 ? goneText(drop.ids.length) : drop.unchanged);
    }
  }

  /**
   * An item a closed dialog created or renamed, which appears once the change notice refreshes the lists. It then takes
   * focus, unless focus left `holder`.
   */
  let awaited = $state<{ key: string; holder: HTMLElement | null }>();

  $effect(() => {
    const key = awaited?.key;
    if (key === undefined || !TREES.some((tree) => trees[tree].some((item) => item.key === key))) return;
    const holder = awaited?.holder;
    awaited = undefined;
    if (document.activeElement === holder || document.activeElement === document.body) void focusItem(key);
  });

  async function closeDialog() {
    const returnTo = dialog?.returnTo;
    dialog = undefined;
    awaited = undefined;
    if (returnTo !== undefined && element(returnTo) !== null) return void focusItem(returnTo);
    const holder = selectedIn("views") ?? "all";
    await focusItem(holder);
    if (returnTo !== undefined) awaited = { key: returnTo, holder: element(holder) };
  }
</script>

{#snippet tree(name: Tree, label: string)}
  {@const items = trees[name]}
  {@const stop = tabStop(name)}
  <ul class="tree" role="tree" aria-label={label} onkeydown={(event) => onkeydown(event, name)}>
    {#each items as item, i (item.key)}
      {@const selected = sameFilter(item.view, view)}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <li
        role="treeitem"
        class="item"
        class:link={item.icon === undefined}
        class:selected
        class:context={menu?.key === item.key}
        class:drop-target={dropKey === item.key}
        aria-level={item.level}
        aria-setsize={name === "collections" ? undefined : items.length}
        aria-posinset={name === "collections" ? undefined : i + 1}
        aria-expanded={item.expanded}
        aria-selected={selected}
        aria-haspopup={hasMenu(item) ? "menu" : undefined}
        data-key={item.key}
        tabindex={item.key === stop ? 0 : -1}
        draggable={item.view.type === "collection" ? "true" : undefined}
        ondragstart={(event) => {
          if (item.view.type === "collection") startDrag(event, { kind: "collection", id: item.view.id }, "move");
        }}
        style:--level={item.level - 1}
        onfocus={() => (focusedKey = item.key)}
        onclick={() => choose(item)}
        oncontextmenu={(event) => {
          if (!hasMenu(item)) return;
          event.preventDefault();
          openMenu(item, event.currentTarget);
        }}
      >
        {#if item.expanded !== undefined}
          <!-- Mouse only: Left and Right expand and collapse from the keyboard. -->
          <span
            class="twisty"
            aria-hidden="true"
            onclick={(event) => {
              event.stopPropagation();
              toggle(item);
            }}><Icon name={item.expanded ? "chevron-down" : "chevron-right"} size={12} /></span
          >
        {/if}
        {#if item.icon}<Icon name={item.icon} size={15} class="glyph" />{/if}
        <span class="label">{item.label}</span>
        {#if hasMenu(item)}
          <!-- Mouse only: Shift+F10 and the context menu key open the menu from the keyboard. -->
          <button
            type="button"
            class="more"
            tabindex="-1"
            aria-hidden="true"
            onclick={(event) => {
              event.stopPropagation();
              openMenu(item, event.currentTarget);
            }}><Icon name="ellipsis" size={15} /></button
          >
        {/if}
        {#if item.count || (item.tree === "saved" && item.count === 0)}
          <span class="count">{number.format(item.count)}</span>
        {/if}
      </li>
    {/each}
  </ul>
{/snippet}

<svelte:document ondragend={() => (dropKey = undefined)} />

<!-- Drops are a pointer shortcut: the selection bar and Move to… do the same from the keyboard. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="sidebar" bind:this={root} ondragenter={ondragover} {ondragover} {ondragleave} ondrop={(event) => void ondrop(event)}>
  <div class="brand">
    <span class="mark" aria-hidden="true"><Icon name="bookmark" size={12} /></span>
    <h1>bkmrk</h1>
    <Button size="sm" icon="plus" class="save" onclick={onsavetabs}>Save tabs</Button>
  </div>

  <div class="groups">
    <h2 class="section">Library</h2>
    {@render tree("views", "Library")}

    <h2 class="section">Saved searches</h2>
    {#if savedItems.length > 0}
      {@render tree("saved", "Saved searches")}
    {:else if loaded}
      <p class="none">None yet</p>
    {/if}

    <div class="section" class:drop-target={dropKey === "collections"} data-drop="collections">
      <h2 id="collections-heading">Collections</h2>
      <button type="button" class="add" aria-label="New collection" title="New collection" onclick={() => createCollection(view.type === "collection" ? view.id : null)}
        ><Icon name="plus" size={14} /></button
      >
    </div>
    {#if collectionItems.length > 0}
      {@render tree("collections", "Collections")}
    {:else if loaded}
      <p class="none">None yet</p>
    {/if}

    <h2 class="section">Tags</h2>
    {#if tagItems.length > 0}
      {@render tree("tags", "Tags")}
    {:else if loaded && counts !== undefined}
      <p class="none">None yet</p>
    {/if}
  </div>

  <div class="foot">
    {@render tree("tools", "Tools")}
  </div>
</div>

{#if menu}
  <Menu anchor={menu.anchor} label={menu.label} items={menu.items} onclose={() => (menu = undefined)} />
{/if}

{#if dialog}
  <Dialog
    title={dialog.title}
    field={dialog.field}
    choice={dialog.choice}
    message={dialog.message}
    confirm={dialog.confirm}
    danger={dialog.danger}
    onsubmit={dialog.submit}
    onclose={closeDialog}
  />
{/if}

<style>
  .sidebar {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  }

  .brand {
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--s2);
    box-sizing: border-box;
    height: var(--top-h);
    padding: 0 var(--s4);
  }

  .mark {
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    border-radius: 5px;
    background: var(--accent-strong);
    color: var(--on-accent);
  }

  .mark :global(svg) {
    stroke-width: 2.5;
  }

  h1 {
    margin: 0;
    font-size: var(--fs-lg);
    font-weight: 650;
    letter-spacing: -0.01em;
  }

  .brand :global(.save) {
    margin-left: auto;
  }

  .groups {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 0 var(--s2) var(--s2);
  }

  .foot {
    flex: none;
    padding: 6px var(--s2) var(--s2);
    border-top: 1px solid var(--line);
  }

  .tree {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .item {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--s2);
    min-width: 0;
    height: 27px;
    box-sizing: border-box;
    padding: 0 var(--s2) 0 calc(var(--s2) + var(--level) * 22px);
    border-radius: var(--r-sm);
    color: var(--text2);
    cursor: default;
    outline: none;
  }

  .item :global(.glyph) {
    color: var(--muted);
  }

  .item:hover,
  .item.context {
    background: var(--hover);
  }

  .item.selected {
    background: var(--tint);
    color: var(--text);
    font-weight: 550;
  }

  .item.selected :global(.glyph) {
    color: var(--accent);
  }

  .item.drop-target,
  .section.drop-target {
    outline: 2px dashed var(--accent);
    outline-offset: -2px;
  }

  .item:focus-visible {
    outline: var(--focus);
    outline-offset: -2px;
  }

  .twisty {
    position: absolute;
    top: 0;
    bottom: 0;
    left: calc(var(--level) * 22px - 4px);
    display: grid;
    place-items: center;
    width: 12px;
    color: var(--muted);
    cursor: pointer;
  }

  .label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .count {
    flex: none;
    font-size: var(--fs-sm);
    font-weight: 400;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }

  .more {
    display: none;
    flex: none;
    place-items: center;
    width: 20px;
    height: 20px;
    margin-right: -4px;
    padding: 0;
    border: none;
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--text2);
    cursor: pointer;
  }

  .item:hover .more,
  .item:focus-visible .more,
  .item.context .more {
    display: grid;
  }

  .more:hover {
    background: var(--chip);
    color: var(--text);
  }

  .section {
    display: flex;
    align-items: center;
    margin: 10px var(--s2) 3px;
    font-size: var(--fs-xs);
    font-weight: 600;
    line-height: 1.4;
    letter-spacing: 0.02em;
    color: var(--muted);
  }

  .section:first-child {
    margin-top: 2px;
  }

  .section h2 {
    margin: 0;
    font: inherit;
  }

  .add {
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    margin: -2px -4px -2px auto;
    padding: 0;
    border: none;
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }

  .add:hover {
    background: var(--hover);
    color: var(--text);
  }

  .item.link {
    height: 22px;
    color: var(--muted);
    font-size: var(--fs-sm);
  }

  .item.link:hover .label {
    color: var(--text);
    text-decoration: underline;
  }

  .add:focus-visible {
    outline: var(--focus);
    outline-offset: 1px;
  }

  .none {
    margin: 0;
    padding: 4px var(--s2);
    font-size: var(--fs-sm);
    color: var(--muted);
  }

  @media (forced-colors: active) {
    .item.selected {
      outline: 1px solid Highlight;
      outline-offset: -1px;
    }

    .item.selected :global(.glyph) {
      color: Highlight;
    }
  }

  @media (width < 480px) {
    .add {
      width: 24px;
      height: 24px;
      margin: -4px -6px -4px auto;
    }
  }
</style>
