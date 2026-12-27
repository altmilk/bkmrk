<script lang="ts" module>
  import type { PaletteItem } from "./palette-match.ts";

  export interface PaletteMode {
    title: string;
    heading: string;
    items(): PaletteItem[] | Promise<PaletteItem[]>;
    /** Whether `items` returns the list at once from reactive state, so the palette follows it. Other lists are read once. */
    live?: boolean;
    /** The section whose matches the list's items join once something is typed, and the items they join as. */
    joins?: { section: string; items?(items: PaletteItem[]): PaletteItem[] };
  }

  export interface PaletteContext {
    text: string;
    site?: string | undefined;
  }
</script>

<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { fuzzyMatch } from "./fuzzy.ts";
  import Icon from "./Icon.svelte";
  import Kbd from "./Kbd.svelte";
  import { strokeCap } from "./keys.ts";
  import { changes, LIST_ROWS, matchCommands, rankItems, type PaletteSection } from "./palette-match.ts";
  import SiteIcon from "./SiteIcon.svelte";

  interface Props {
    sections: PaletteSection[];
    modes: Record<string, PaletteMode>;
    context?: PaletteContext | undefined;
    start?: string | undefined;
    search(text: string): PaletteItem;
    onclose(): void;
  }

  let { sections, modes, context, start, search, onclose }: Props = $props();

  let dialog: HTMLDialogElement | undefined = $state();
  let input: HTMLInputElement | undefined = $state();
  let list: HTMLDivElement | undefined = $state();
  let text = $state("");
  let mode = $state<string | undefined>(untrack(() => start));
  let activeKey = $state<string>();
  let loaded = $state.raw<Record<string, PaletteItem[]>>({});
  let failed = $state(false);
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;

  const current = $derived(mode === undefined ? undefined : modes[mode]);
  const live = $derived.by(() => {
    const lists: Record<string, PaletteItem[]> = {};
    for (const [name, found] of Object.entries(modes)) {
      if (found.live !== true) continue;
      const read = found.items();
      if (!(read instanceof Promise)) lists[name] = read;
    }
    return lists;
  });
  const itemsOf = (name: string): PaletteItem[] | undefined => live[name] ?? loaded[name];
  const query = $derived(text.trim());

  const shown = $derived.by((): { groups: { key: string; heading: string; label?: string | undefined; aside?: string | undefined; items: { item: PaletteItem; score?: number }[] }[]; hidden: number; highlight: string | undefined } => {
    if (current !== undefined && mode !== undefined) {
      const all = itemsOf(mode) ?? [];
      const found = query === "" ? all.map((item) => ({ item })) : rankItems(all, query);
      return { groups: [{ key: "list", heading: current.heading, items: found.slice(0, LIST_ROWS) }], hidden: Math.max(0, found.length - LIST_ROWS), highlight: found[0]?.item.key };
    }
    if (query === "") {
      const groups = sections.filter((section) => section.shown.length > 0).map((section) => ({ ...section, items: section.shown.map((item) => ({ item })) }));
      // The first item that changes nothing, opens one tab at most, and stays in a view whose work leaving would drop.
      const first = groups.flatMap((group) => group.items).find(({ item }) => !changes(item) && item.leaves !== true);
      return { groups, hidden: 0, highlight: first?.item.key };
    }
    const joined = (key: string) =>
      Object.entries(modes).flatMap(([name, found]) => {
        if (found.joins?.section !== key) return [];
        const items = itemsOf(name) ?? [];
        return found.joins.items?.(items) ?? items;
      });
    const matched = matchCommands(
      sections.map((section) => ({ ...section, items: [...section.shown, ...section.typed, ...joined(section.key)] })),
      query,
    );
    const byKey = new Map(sections.map((section) => [section.key, section]));
    const groups = matched.groups.flatMap(({ key, items }) => {
      const section = byKey.get(key);
      return section === undefined ? [] : [{ ...section, items }];
    });
    const searchFor = search(query);
    return { groups: [...groups, { key: "search", heading: "Search", items: [{ item: searchFor }] }], hidden: matched.hidden, highlight: matched.highlight ?? (searchFor.leaves === true ? undefined : searchFor.key) };
  });

  const flat = $derived(shown.groups.flatMap((group) => group.items.map(({ item }) => item)));
  const active = $derived(flat.findIndex((item) => item.key === activeKey));

  let highlightFor = "";
  $effect(() => {
    const keys = flat.map((item) => item.key);
    const at = `${mode ?? ""}\n${query}`;
    untrack(() => {
      if (at !== highlightFor || activeKey === undefined || !keys.includes(activeKey)) {
        highlightFor = at;
        activeKey = shown.highlight;
      }
    });
  });

  async function load(name: string) {
    const found = modes[name];
    if (found === undefined || found.live === true || loaded[name] !== undefined) return;
    try {
      const read = await found.items();
      loaded = { ...loaded, [name]: read };
    } catch {
      failed = true;
    }
  }

  onMount(() => {
    dialog?.showModal();
    input?.focus();
    for (const [name, found] of Object.entries(modes)) if (found.joins !== undefined || name === mode) void load(name);
  });

  let returnTo: string | undefined;

  async function enter(name: string, from: string) {
    returnTo = from;
    mode = name;
    text = "";
    failed = false;
    await load(name);
  }

  function back() {
    mode = undefined;
    text = "";
    highlightFor = "\n";
    activeKey = returnTo !== undefined && flat.some((item) => item.key === returnTo) ? returnTo : shown.highlight;
  }

  async function finish(item?: PaletteItem) {
    if (item !== undefined) holdEnter();
    onclose();
    await tick();
    if (opener?.isConnected) opener.focus();
    item?.run?.();
  }

  /** Swallows the repeats of a held Enter after the palette runs an item, so the item runs once and the key does nothing more. */
  function holdEnter() {
    const swallow = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || !event.repeat) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const release = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== "Enter") return;
      window.removeEventListener("keydown", swallow, true);
      window.removeEventListener("keyup", release, true);
      window.removeEventListener("blur", release);
    };
    window.addEventListener("keydown", swallow, true);
    window.addEventListener("keyup", release, true);
    window.addEventListener("blur", release);
  }

  async function choose(item: PaletteItem | undefined) {
    if (item === undefined) return;
    if (item.mode !== undefined) await enter(item.mode, item.key);
    else await finish(item);
  }

  async function reveal() {
    await tick();
    list?.querySelector(`[aria-selected="true"]`)?.scrollIntoView({ block: "nearest" });
  }

  function move(by: number) {
    if (flat.length === 0) return;
    const from = active < 0 ? (by > 0 ? -1 : 0) : active;
    activeKey = flat[(from + by + flat.length) % flat.length]?.key;
    void reveal();
  }

  function onkeydown(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229) return;
    switch (event.key) {
      case "ArrowDown":
        move(1);
        break;
      case "ArrowUp":
        move(-1);
        break;
      case "Enter":
        if (!event.repeat) void choose(flat[active]);
        break;
      case "Escape":
        // Closes here rather than through the dialog's `cancel`, so the manager doesn't also read this Escape.
        event.stopPropagation();
        if (mode !== undefined) back();
        else void finish();
        break;
      case "Backspace":
        if (text !== "" || mode === undefined) return;
        back();
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  function runs(label: string): { text: string; match: boolean }[] {
    const at = query === "" ? undefined : fuzzyMatch(query, label);
    if (at === undefined) return [{ text: label, match: false }];
    const marked = new Set(at);
    const parts: { text: string; match: boolean }[] = [];
    [...label].forEach((char, index) => {
      const match = marked.has(index);
      const last = parts.at(-1);
      if (last !== undefined && last.match === match) last.text += char;
      else parts.push({ text: char, match });
    });
    return parts;
  }

  const listName = $derived(current?.title ?? "Commands");
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<dialog class="palette" bind:this={dialog} aria-label={listName} oncancel={(event) => event.preventDefault()} onclick={(event) => event.target === dialog && void finish()}>
  <div class="field">
    <Icon name="command" />
    {#if current}
      <span class="chip"><span class="chip-text">{current.title}</span></span>
    {:else if context}
      <span class="chip" title={context.text}>
        {#if context.site !== undefined}<SiteIcon src={undefined} site={context.site} />{:else}<Icon name="square-check" size={14} />{/if}
        <span class="chip-text" dir="auto">{context.text}</span>
      </span>
    {/if}
    <input
      bind:this={input}
      bind:value={text}
      type="text"
      role="combobox"
      aria-label={current?.title ?? "Command"}
      aria-expanded="true"
      aria-controls="palette-options"
      aria-autocomplete="list"
      aria-activedescendant={active >= 0 ? `palette-option-${active}` : undefined}
      placeholder={current ? "Filter" : "Type a command"}
      autocomplete="off"
      spellcheck="false"
      {onkeydown}
    />
  </div>
  {#if mode === undefined && query !== "" && shown.groups.length === 1}
    <p class="none" role="status">No commands match.</p>
  {/if}
  <div id="palette-options" class="options" role="listbox" aria-label={listName} bind:this={list}>
    {#each shown.groups as group, g (group.key)}
      {@const before = shown.groups.slice(0, g).reduce((sum, found) => sum + found.items.length, 0)}
      <div class="group" role="group" aria-label={group.label ?? group.heading}>
        <div class="heading" aria-hidden="true">
          <span>{group.heading}</span>
          {#if group.aside}<span class="aside" dir="auto">{group.aside}</span>{/if}
        </div>
        {#each group.items as { item }, i (item.key)}
          {@const index = before + i}
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_interactive_supports_focus -->
          <div
            id="palette-option-{index}"
            class="option"
            role="option"
            aria-selected={index === active}
            onpointermove={() => (activeKey = item.key)}
            onmousedown={(event) => event.preventDefault()}
            onclick={() => void choose(item)}
          >
            <!-- One line, so the option's text holds no space before its label. -->
            {#if item.icon}<Icon name={item.icon} />{/if}<span class="label" dir="auto">{#each runs(item.label) as run, r (r)}{#if run.match}<b>{run.text}</b>{:else}{run.text}{/if}{/each}</span>{#if item.detail}<span class="detail" dir="auto">{item.detail}</span>{/if}<span class="end">{#if item.count}<span class="count">{item.count}</span>{/if}{#if item.keys && item.keys.length > 0}<span class="keys">{#each item.keys[0] as stroke, s (s)}<Kbd keys={strokeCap(stroke)} />{/each}</span>{/if}</span>
          </div>
        {/each}
      </div>
    {/each}
  </div>
  {#if shown.hidden > 0}
    <p class="none">{shown.hidden.toLocaleString()} more. Type to narrow the list.</p>
  {/if}
  {#if mode !== undefined && itemsOf(mode) === undefined}
    <p class="none" role="status">{failed ? "Couldn't load the list." : "Loading…"}</p>
  {:else if mode !== undefined && flat.length === 0}
    <p class="none" role="status">{query === "" ? "None yet." : "No matches."}</p>
  {/if}
  <div class="foot" aria-hidden="true">
    <span><Kbd keys="↑ ↓" /> Move</span>
    <span><Kbd keys="↵" /> {mode === undefined ? "Run" : "Choose"}</span>
    {#if mode !== undefined}<span><Kbd keys="Backspace" /> Back</span>{/if}
    <span><Kbd keys="Esc" /> {mode === undefined ? "Close" : "Back"}</span>
  </div>
</dialog>

<style>
  .palette {
    width: min(600px, calc(100vw - 2rem));
    max-height: min(696px, calc(100vh - 6rem));
    box-sizing: border-box;
    margin: 48px auto auto;
    padding: 0;
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: var(--r-xl);
    background: var(--raise);
    color: var(--text);
    box-shadow: var(--e3);
  }

  @media (width >= 1100px) {
    .palette {
      width: min(600px, calc(100vw - var(--side-w) - 2rem));
      translate: calc(var(--side-w) / 2) 0;
    }
  }

  .palette[open] {
    display: flex;
    flex-direction: column;
  }

  .palette::backdrop {
    background: var(--scrim);
  }

  .field {
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--s2);
    padding: 0 var(--s4);
    border-bottom: 1px solid var(--line);
    color: var(--muted);
  }

  .chip {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 6px;
    max-width: 40%;
    padding: 3px 8px;
    border-radius: var(--r-sm);
    background: var(--chip);
    color: var(--chip-text);
    font-size: var(--fs-md);
    --icon-size: 14px;
  }

  .chip-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    unicode-bidi: isolate;
  }

  input {
    flex: 1;
    min-width: 0;
    height: 48px;
    box-sizing: border-box;
    padding: 0;
    border: none;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: var(--fs-lg);
  }

  input:focus,
  input:focus-visible {
    outline: none;
  }

  .field:focus-within {
    box-shadow: inset 0 -2px 0 var(--accent);
  }

  .options {
    flex: 1;
    min-height: 0;
    padding: var(--s1) var(--s1) var(--s2);
    overflow-y: auto;
  }

  .heading {
    display: flex;
    justify-content: space-between;
    gap: var(--s3);
    padding: 10px 10px 4px;
    color: var(--muted);
    font-size: var(--fs-xs);
    font-weight: 600;
  }

  .aside {
    overflow: hidden;
    font-weight: 400;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .option {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 28px;
    padding: 0 10px;
    border-radius: var(--r-md);
    color: var(--text);
    cursor: pointer;
  }

  .option > :global(.lucide) {
    color: var(--muted);
  }

  .option[aria-selected="true"] {
    background: var(--tint);
    box-shadow: inset 0 0 0 1.5px var(--accent);
  }

  .label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    unicode-bidi: isolate;
  }

  .label b {
    font-weight: 650;
  }

  .detail {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    color: var(--muted);
    text-overflow: ellipsis;
    white-space: nowrap;
    unicode-bidi: isolate;
  }

  .end {
    display: flex;
    flex: none;
    gap: var(--s2);
    align-items: center;
    margin-left: auto;
  }

  .count {
    color: var(--muted);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
  }

  .keys {
    display: flex;
    gap: 3px;
    align-items: center;
  }

  .none {
    margin: var(--s2) 10px;
    color: var(--muted);
  }

  .foot {
    display: flex;
    flex: none;
    gap: var(--s4);
    align-items: center;
    padding: 6px var(--s4);
    border-top: 1px solid var(--line);
    background: var(--side);
    color: var(--muted);
    font-size: var(--fs-sm);
  }

  .foot span {
    display: inline-flex;
    gap: 6px;
    align-items: center;
  }

  @media (forced-colors: active) {
    .option[aria-selected="true"] {
      outline: 2px solid Highlight;
      outline-offset: -2px;
    }
  }
</style>
