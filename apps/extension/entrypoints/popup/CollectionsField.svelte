<script lang="ts">
  import { Icon, Kbd, treeOrder, type CollectionRow } from "@bkmrk/ui";
  import { tick, untrack } from "svelte";
  import { once } from "./clicks.ts";

  interface Props {
    collections: CollectionRow[];
    checked: string[];
    open: boolean;
    ontoggle(id: string, on: boolean): Promise<boolean>;
    oncreate(name: string): Promise<{ id: string } | { problem: string }>;
    marked?: ReadonlySet<string>;
  }

  let { collections, checked, open = $bindable(), ontoggle, oncreate, marked }: Props = $props();

  const ROWS = 6;

  type Option = { kind: "collection"; id: string; name: string; path: string[]; depth: number } | { kind: "new"; name: string };

  let text = $state("");
  let field: HTMLInputElement | undefined = $state();
  let addButton: HTMLButtonElement | undefined = $state();
  let box: HTMLDivElement | undefined = $state();
  let active = $state(0);
  let first = $state(0);
  let problem = $state<string>();
  let announcement = $state("");
  let pending = $state<Record<string, boolean>>({});

  const entries = $derived(treeOrder(collections));
  const query = $derived(text.normalize("NFC").replace(/\s+/gu, " ").trim());
  const options = $derived.by((): Option[] => {
    const wanted = query.toLocaleLowerCase();
    const shown = wanted === "" ? entries : entries.filter((entry) => entry.collection.name.toLocaleLowerCase().includes(wanted));
    const listed: Option[] = shown.map((entry) => ({ kind: "collection", id: entry.collection.id, name: entry.collection.name, path: entry.path, depth: wanted === "" ? entry.depth : 0 }));
    const taken = collections.some((collection) => collection.parent === null && collection.name.toLocaleLowerCase() === wanted);
    return query !== "" && !taken ? [...listed, { kind: "new", name: query }] : listed;
  });
  const visible = $derived(options.slice(first, first + ROWS));
  const more = $derived(Math.max(0, options.length - ROWS));
  const isOn = (id: string) => pending[id] ?? checked.includes(id);
  const chips = $derived(entries.filter((entry) => checked.includes(entry.collection.id)));

  $effect(() => {
    void query;
    untrack(() => {
      active = 0;
      first = 0;
    });
  });

  function show(index: number) {
    active = Math.max(0, Math.min(options.length - 1, index));
    if (active < first) first = active;
    else if (active >= first + ROWS) first = active - ROWS + 1;
  }

  async function openPicker() {
    open = true;
    problem = undefined;
    text = "";
    await tick();
    field?.focus();
  }

  function close(refocus: boolean) {
    if (!open) return;
    open = false;
    if (refocus) void tick().then(() => addButton?.focus());
  }

  async function toggle(id: string, name: string, on: boolean) {
    pending = { ...pending, [id]: on };
    const stored = await ontoggle(id, on);
    pending = Object.fromEntries(Object.entries(pending).filter(([key]) => key !== id));
    problem = stored ? undefined : "Couldn't save the collections.";
    if (stored) announcement = `${on ? "Added to" : "Removed from"} ${name}`;
  }

  let creating = false;

  async function create(name: string) {
    if (creating) return;
    creating = true;
    try {
      const result = await oncreate(name);
      if ("problem" in result) {
        problem = result.problem;
        return;
      }
      text = "";
      await toggle(result.id, name, true);
    } finally {
      creating = false;
    }
  }

  function choose(option: Option | undefined) {
    if (option === undefined) return;
    if (option.kind === "new") void create(option.name);
    else void toggle(option.id, option.name, !isOn(option.id));
  }

  function onkeydown(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229) return;
    switch (event.key) {
      case "ArrowDown":
        show(active + 1);
        break;
      case "ArrowUp":
        show(active - 1);
        break;
      case "Enter":
        // The popup handles Ctrl or Cmd+Enter itself.
        if (event.ctrlKey || event.metaKey) return;
        if (!event.repeat) choose(options[active]);
        break;
      case "Escape":
        // The popup's own Escape would close it; here it closes only the picker.
        event.stopPropagation();
        close(true);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  function onwheel(event: WheelEvent) {
    if (options.length <= ROWS) return;
    event.preventDefault();
    first = Math.max(0, Math.min(options.length - ROWS, first + Math.sign(event.deltaY)));
    if (active < first) active = first;
    else if (active >= first + ROWS) active = first + ROWS - 1;
  }

  const optionId = (index: number) => `collections-option-${index}`;
</script>

<div class="row">
  <span class="label" id="collections-label">Collections</span>
  {#if open}
    <div
      class="picker"
      bind:this={box}
      onfocusout={(event) => {
        if (!(event.relatedTarget instanceof Node) || !box?.contains(event.relatedTarget)) close(false);
      }}
    >
      <div class="search">
        <Icon name="search" size={14} />
        <input
          bind:this={field}
          bind:value={text}
          type="text"
          role="combobox"
          aria-label="Collections"
          placeholder="Filter, or name a new one"
          autocomplete="off"
          spellcheck="false"
          aria-expanded="true"
          aria-controls="collections-options"
          aria-activedescendant={options.length > 0 ? optionId(active) : undefined}
          aria-describedby={problem !== undefined ? "collections-problem" : undefined}
          {onkeydown}
        />
      </div>
      <div class="options" id="collections-options" role="listbox" aria-label="Collections to choose" {onwheel}>
        {#each visible as option, offset (option.kind === "new" ? "new" : option.id)}
          {@const index = first + offset}
          <!-- The field keeps focus; its arrow keys move through the options, and Enter toggles one. -->
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <div
            id={optionId(index)}
            class="option"
            class:active={index === active}
            role="option"
            aria-selected={index === active}
            aria-checked={option.kind === "collection" ? isOn(option.id) : undefined}
            title={option.kind === "collection" ? option.path.join(" / ") : undefined}
            style:padding-left={option.kind === "collection" ? `${8 + Math.min(option.depth, 4) * 18}px` : undefined}
            tabindex="-1"
            onmousedown={(event) => event.preventDefault()}
            onclick={once(() => {
              active = index;
              choose(option);
            })}
          >
            {#if option.kind === "collection"}
              <span class="box" class:on={isOn(option.id)} aria-hidden="true">{#if isOn(option.id)}<Icon name="check" size={12} />{/if}</span>
              <Icon name="folder" size={15} />
              <span class="name" dir="auto">{option.name}</span>
              {#if index === active}<span class="enter"><Kbd keys="↵" /></span>{/if}
            {:else}
              <Icon name="folder-plus" size={15} />
              <span class="name">New collection “<span dir="auto">{option.name}</span>”</span>
            {/if}
          </div>
        {:else}
          <p class="none">No collections yet. Type a name.</p>
        {/each}
      </div>
      {#if problem !== undefined}<p id="collections-problem" class="problem" role="alert">{problem}</p>{/if}
      <p class="foot" aria-hidden="true">
        {#if more > 0}<span>{more.toLocaleString("en-US")} more ·</span>{/if}
        <span><Kbd keys="↑ ↓" /> choose ·</span>
        <span><Kbd keys="Esc" /> close</span>
      </p>
      <p class="visually-hidden" aria-live="polite">{announcement}</p>
    </div>
  {:else}
    <div class="value" role="group" aria-labelledby="collections-label">
      {#each chips as entry (entry.collection.id)}
        <span class="chip lg" title={marked?.has(entry.collection.id) ? `A rule added ${entry.path.join(" / ")}` : entry.path.join(" / ")}>
          <Icon name={marked?.has(entry.collection.id) ? "zap" : "folder"} size={12} />
          <span class="chip-name" dir="auto">{entry.collection.name}</span>
          <button
            type="button"
            class="chip-remove"
            aria-label="Remove from {entry.collection.name}"
            onclick={once(() => {
              void toggle(entry.collection.id, entry.collection.name, false);
              addButton?.focus();
            })}><Icon name="x" size={12} /></button
          >
        </span>
      {/each}
      <button type="button" class="add" bind:this={addButton} aria-label="Add to a collection" title="Add to a collection" onclick={once(() => void openPicker())}><Icon name="plus" size={14} /></button>
      {#if problem !== undefined}<p class="problem" role="alert">{problem}</p>{/if}
    </div>
  {/if}
</div>

<style>
  .row {
    display: grid;
    grid-template-columns: var(--label-w, 84px) minmax(0, 1fr);
    align-items: start;
  }

  .label {
    padding-top: 4px;
    color: var(--muted);
  }

  .value {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    max-height: 56px;
    min-height: 28px;
    overflow-y: auto;
    padding: 2px;
    margin: -2px;
  }

  .chip-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .add {
    display: inline-grid;
    flex: none;
    place-items: center;
    width: 30px;
    height: 24px;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: var(--r-pill);
    background: transparent;
    color: var(--text2);
    cursor: pointer;
  }

  .add:hover {
    background: var(--hover);
  }

  .add:focus-visible {
    outline: var(--focus);
    outline-offset: 1px;
  }

  .picker {
    min-width: 0;
    padding: 4px;
    border: 1px solid var(--ctl);
    border-radius: var(--r-md);
    background: var(--bg);
  }

  .search {
    display: flex;
    align-items: center;
    gap: 7px;
    height: 28px;
    margin-bottom: 3px;
    padding: 0 7px;
    border: 1px solid var(--accent);
    border-radius: 5px;
    color: var(--muted);
  }

  .search:focus-within {
    outline: var(--focus);
    outline-offset: 0;
  }

  input {
    flex: 1;
    min-width: 0;
    height: 100%;
    padding: 0;
    border: none;
    outline: none;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: 12.5px;
  }

  input::placeholder {
    color: var(--muted);
  }

  .options {
    display: flex;
    flex-direction: column;
  }

  .option {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 28px;
    padding: 0 7px;
    border-radius: var(--r-sm);
    color: var(--text2);
    cursor: default;
  }

  .option:hover {
    background: var(--hover);
  }

  .option.active {
    background: var(--tint);
  }

  .box {
    display: inline-grid;
    flex: none;
    place-items: center;
    box-sizing: border-box;
    width: 15px;
    height: 15px;
    border: 1.5px solid var(--ctl);
    border-radius: 4px;
    background: var(--bg);
  }

  .box.on {
    border-color: var(--accent-strong);
    background: var(--accent-strong);
    color: var(--on-accent);
  }

  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    color: var(--text);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .enter {
    flex: none;
  }

  p {
    margin: 0;
  }

  .none {
    padding: 6px 7px;
    color: var(--muted);
  }

  .problem {
    flex-basis: 100%;
    padding: 2px 7px;
    color: var(--danger);
    font-size: var(--fs-sm);
  }

  .foot {
    display: flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    margin-top: 3px;
    padding: 0 7px;
    border-top: 1px solid var(--line);
    color: var(--muted);
    font-size: 11.5px;
  }

  .foot span {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  @media (forced-colors: active) {
    .option.active {
      outline: 2px solid Highlight;
      outline-offset: -2px;
    }

    .box.on {
      background: Highlight;
      color: HighlightText;
    }
  }
</style>
