<script lang="ts">
  import Icon from "./Icon.svelte";
  import { typedTag } from "./tree.ts";

  interface Props {
    id: string;
    tags: string[];
    suggestions: [tag: string, count: number][];
    onadd(tag: string): Promise<boolean>;
    onremove(tag: string): Promise<boolean>;
    label?: string;
    marked?: ReadonlySet<string>;
    onfocus?: (() => void) | undefined;
    onblur?: (() => void) | undefined;
    stacked?: boolean;
    describedby?: string | undefined;
  }

  let { id, tags, suggestions, onadd, onremove, label = "Tags", marked, onfocus, onblur, describedby, stacked = false }: Props = $props();

  const MAX_SUGGESTIONS = 5;
  const MAX_LENGTH = 100;

  let text = $state("");
  let focused = $state(false);
  let dismissed = $state(false);
  let highlighted = $state(-1);
  let adding = $state<string[]>([]);
  let removing = $state<string[]>([]);
  let failed = $state(false);
  let announcement = $state("");
  let input: HTMLInputElement | undefined = $state();

  const shown = $derived([...new Set([...tags.filter((tag) => !removing.includes(tag)), ...adding])].sort());
  const counts = $derived(new Map(suggestions));
  const typed = $derived(typedTag(text));

  type Option = { tag: string; count: number | undefined; fresh: boolean };

  const options = $derived.by((): Option[] => {
    if (typed === "") return [];
    const free = suggestions.filter(([tag]) => !shown.includes(tag));
    const starts = free.filter(([tag]) => tag.startsWith(typed));
    const contains = free.filter(([tag]) => !tag.startsWith(typed) && tag.includes(typed));
    const known = [...starts, ...contains].slice(0, MAX_SUGGESTIONS).map(([tag, count]) => ({ tag, count, fresh: false }));
    const fresh = !counts.has(typed) && !shown.includes(typed) && typed.length <= MAX_LENGTH ? [{ tag: typed, count: undefined, fresh: true }] : [];
    return [...known, ...fresh];
  });

  const open = $derived(focused && !dismissed && options.length > 0);

  $effect(() => {
    void options;
    highlighted = -1;
  });

  async function add(raw: string) {
    const tag = typedTag(raw);
    if (tag === "") return;
    if (tag.length > MAX_LENGTH) {
      failed = true;
      return;
    }
    if (shown.includes(tag)) return;
    adding = [...adding, tag];
    const stored = await onadd(tag);
    adding = adding.filter((pending) => pending !== tag);
    failed = !stored;
    if (stored) announcement = `Added ${tag}.`;
  }

  async function remove(tag: string) {
    removing = [...removing, tag];
    const stored = await onremove(tag);
    removing = removing.filter((pending) => pending !== tag);
    failed = !stored;
    if (stored) announcement = `Removed ${tag}.`;
  }

  function oninput() {
    dismissed = false;
    if (!text.includes(",")) return;
    const parts = text.split(",");
    text = parts.pop() ?? "";
    for (const part of parts) void add(part);
  }

  function onkeydown(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229) return;
    switch (event.key) {
      case "Enter": {
        if (event.ctrlKey || event.metaKey) {
          if (event.repeat) return;
          void add(text);
          text = "";
          return;
        }
        event.preventDefault();
        if (event.repeat) return;
        const picked = open && highlighted >= 0 ? options[highlighted]?.tag : undefined;
        void add(picked ?? text);
        text = "";
        break;
      }
      case "ArrowDown":
        if (!open) return;
        event.preventDefault();
        highlighted = Math.min(options.length - 1, highlighted + 1);
        break;
      case "ArrowUp":
        if (!open) return;
        event.preventDefault();
        highlighted = Math.max(-1, highlighted - 1);
        break;
      case "Escape":
        if (open) {
          event.preventDefault();
          highlighted = -1;
          dismissed = true;
        } else if (text !== "") {
          event.preventDefault();
          text = "";
        }
        break;
      case "Backspace": {
        const last = shown.at(-1);
        if (text === "" && last !== undefined) {
          event.preventDefault();
          if (!event.repeat) void remove(last);
        }
        break;
      }
    }
  }

  function pick(tag: string) {
    void add(tag);
    text = "";
    input?.focus();
  }

  export function focus() {
    input?.focus();
  }
</script>

<div class="tags-editor" class:stacked>
  <label class="field-label" for={id}>{label}</label>
  <div class="anchor">
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="field" class:focused onclick={(event) => event.target === event.currentTarget && input?.focus()}>
      {#if shown.length > 0}
        <ul class="chips">
          {#each shown as tag (tag)}
            <li class="chip lg" title={marked?.has(tag) ? `A rule added ${tag}` : undefined}>
              {#if marked?.has(tag)}<Icon name="zap" size={12} />{/if}
              <span class="name">{tag}</span>
              <button
                type="button"
                class="chip-remove"
                aria-label="Remove {tag}"
                onclick={() => {
                  void remove(tag);
                  input?.focus();
                }}
                onkeydown={(event) => {
                  if (event.key !== "Delete" && event.key !== "Backspace") return;
                  event.preventDefault();
                  if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
                  void remove(tag);
                  input?.focus();
                }}><Icon name="x" size={12} /></button
              >
            </li>
          {/each}
        </ul>
      {/if}
      <input
        {id}
        bind:this={input}
        bind:value={text}
        type="text"
        role="combobox"
        autocomplete="off"
        spellcheck="false"
        placeholder={shown.length === 0 ? "Add a tag" : ""}
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls="{id}-suggestions"
        aria-activedescendant={open && highlighted >= 0 ? `${id}-suggestion-${highlighted}` : undefined}
        aria-describedby={[failed ? `${id}-error` : undefined, describedby].filter(Boolean).join(" ") || undefined}
        {oninput}
        {onkeydown}
        onfocus={() => {
          focused = true;
          onfocus?.();
        }}
        onblur={() => {
          focused = false;
          onblur?.();
        }}
      />
    </div>
    <ul class="suggestions" id="{id}-suggestions" role="listbox" aria-label="Tags to add" hidden={!open}>
      {#each open ? options : [] as option, i (option.tag)}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <li
          id="{id}-suggestion-{i}"
          role="option"
          aria-selected={i === highlighted}
          class:highlighted={i === highlighted}
          class:fresh={option.fresh}
          onmousedown={(event) => event.preventDefault()}
          onclick={() => pick(option.tag)}
        >
          {#if option.fresh}
            <Icon name="plus" size={15} /><span class="tag">New tag “{option.tag}”</span>
          {:else}
            <Icon name="hash" size={15} /><span class="tag">{option.tag}</span><span class="count">{option.count}</span>
          {/if}
        </li>
      {/each}
    </ul>
    {#if failed}
      <p id="{id}-error" class="error" role="alert">Couldn't save the tags.</p>
    {/if}
  </div>
  <p class="visually-hidden" aria-live="polite">{announcement}</p>
</div>

<style>
  .tags-editor {
    display: grid;
    grid-template-columns: var(--label-w, 84px) minmax(0, 1fr);
    align-items: start;
  }

  .tags-editor.stacked {
    grid-template-columns: minmax(0, 1fr);
    gap: 5px;
  }

  .stacked label {
    padding-top: 0;
  }

  label {
    padding-top: 6px;
    color: var(--muted);
  }

  .field {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    max-height: 62px;
    overflow-y: auto;
    min-height: var(--ctl-h);
    box-sizing: border-box;
    padding: 2px 5px;
    border: 1px solid var(--ctl);
    border-radius: 7px;
    background: var(--bg);
    cursor: text;
  }

  .field.focused {
    border-color: var(--accent);
    outline: var(--focus);
    outline-offset: 1px;
  }

  .chips {
    display: contents;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .chip {
    min-width: 0;
    max-width: 100%;
  }

  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  input {
    flex: 1;
    min-width: 3rem;
    height: 24px;
    padding: 0 2px;
    border: none;
    outline: none;
    background: transparent;
    color: inherit;
    font: inherit;
  }

  input::placeholder {
    color: var(--muted);
  }

  .anchor {
    position: relative;
    min-width: 0;
  }

  /* Over the content below, so the layout doesn't shift when the list hides as the field loses focus. */
  .suggestions {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    right: 0;
    z-index: 5;
    box-shadow: var(--e2);
    margin: 0;
    padding: 5px;
    list-style: none;
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
    background: var(--raise);
    color: var(--text);
  }

  .suggestions[hidden] {
    display: none;
  }

  .suggestions li {
    display: flex;
    align-items: center;
    gap: var(--s2);
    min-height: 30px;
    padding: 0 9px;
    border-radius: var(--r-sm);
    color: var(--text2);
    cursor: default;
  }

  .suggestions li.fresh {
    margin-top: 4px;
    border-top: 1px solid var(--line);
  }

  .suggestions li:hover {
    background: var(--hover);
  }

  .suggestions li.highlighted {
    background: var(--tint);
    outline: var(--focus);
    outline-offset: -2px;
  }

  .tag {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    color: var(--text);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .count {
    flex: none;
    color: var(--muted);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
  }

  p {
    margin: 0;
  }

  .error {
    margin-top: 2px;
    font-size: var(--fs-sm);
    color: var(--danger);
  }

  @media (forced-colors: active) {
    .suggestions li.highlighted {
      outline: 2px solid Highlight;
    }
  }
</style>
