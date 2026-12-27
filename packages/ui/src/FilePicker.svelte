<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { repeatedClick } from "./clicks.ts";
  import Icon from "./Icon.svelte";
  import Kbd from "./Kbd.svelte";
  import type { CollectionRow } from "./source.ts";
  import { treeOrder, typedTag, type TreeEntry } from "./tree.ts";

  interface Props {
    anchor: HTMLElement;
    /** The element that gets focus back when the picker closes with Escape or Tab; the anchor when absent. */
    focusBack?: HTMLElement | undefined;
    first: "tags" | "collections";
    /** The bookmark's tags as stored; for a selection, the tags every selected bookmark has. */
    tags: string[];
    /** The ids of the collections that hold the bookmark, as stored; for a selection, those that hold every selected bookmark. */
    checked: string[];
    partialTags?: string[];
    partialCollections?: string[];
    over?: { total: number; tags: ReadonlyMap<string, number>; collections: ReadonlyMap<string, number> } | undefined;
    suggestions: [tag: string, count: number][];
    suggested?: string[];
    collections: CollectionRow[];
    collectionCounts: Map<string, number>;
    ontag(tag: string, on: boolean): Promise<boolean>;
    oncollection(id: string, on: boolean): Promise<boolean>;
    oncreate(name: string): Promise<{ id: string } | { problem: string }>;
    onclose(): void;
    onfocuslost?: () => void;
    onplace?: (rect: DOMRect) => void;
  }

  let { anchor, focusBack, first, tags, checked, partialTags = [], partialCollections = [], over, suggestions, suggested = [], collections, collectionCounts, ontag, oncollection, oncreate, onclose, onfocuslost, onplace }: Props = $props();

  const MORE_TAGS = 6;
  const SUGGESTED_TAGS = 3;
  const MATCHED_TAGS = 8;
  /** The longest tag the background stores. */
  const MAX_TAG_LENGTH = 100;

  type Option =
    | { kind: "tag"; tag: string; count: number | undefined }
    | { kind: "collection"; entry: TreeEntry; count: number | undefined }
    | { kind: "new-tag"; tag: string }
    | { kind: "new-collection"; name: string };

  let text = $state("");
  let root: HTMLDivElement | undefined = $state();
  let field: HTMLInputElement | undefined = $state();
  let top = $state(0);
  let left = $state(0);
  let listHeight = $state<number>();
  let problem = $state<string>();
  let announcement = $state("");
  let pendingTags = $state<Record<string, boolean>>({});
  let pendingCollections = $state<Record<string, boolean>>({});
  let listedTags = $state(untrack(() => [...new Set([...tags, ...partialTags])].sort()));

  const tagCounts = $derived(new Map(suggestions));
  const entries = $derived(treeOrder(collections));
  const scope = $derived(text.startsWith("#") ? "tags" : text.startsWith("/") ? "collections" : "both");
  const query = $derived((scope === "both" ? text : text.slice(1)).normalize("NFC").replace(/\s+/gu, " ").trim());
  const typed = $derived(typedTag(query));

  type BoxState = "on" | "off" | "mixed";
  const boxState = (pending: boolean | undefined, on: boolean, mixed: boolean): BoxState => (pending !== undefined ? (pending ? "on" : "off") : on ? "on" : mixed ? "mixed" : "off");
  const tagState = (tag: string) => boxState(pendingTags[tag], tags.includes(tag), partialTags.includes(tag));
  const collectionState = (id: string) => boxState(pendingCollections[id], checked.includes(id), partialCollections.includes(id));

  const number = new Intl.NumberFormat();
  function overText(state: BoxState, have: number | undefined): string | undefined {
    if (over === undefined) return undefined;
    const all = number.format(over.total);
    if (state === "on") return `Remove from all ${all}`;
    if (state === "mixed" && have !== undefined) return `Add to all ${all} · ${number.format(have)} ${have === 1 ? "has" : "have"} it`;
    return `Add to all ${all}`;
  }

  const suggestedOptions = $derived.by((): Option[] => {
    if (scope === "collections" || typed !== "") return [];
    return suggested
      .filter((tag) => !listedTags.includes(tag) && !tags.includes(tag))
      .slice(0, SUGGESTED_TAGS)
      .map((tag) => ({ kind: "tag" as const, tag, count: tagCounts.get(tag) }));
  });

  const tagOptions = $derived.by((): Option[] => {
    if (scope === "collections") return [];
    if (typed === "") {
      const offered = new Set(suggestedOptions.map((option) => (option.kind === "tag" ? option.tag : "")));
      const others = suggestions.filter(([tag]) => !listedTags.includes(tag) && !offered.has(tag)).slice(0, MORE_TAGS);
      return [...listedTags.map((tag) => ({ kind: "tag" as const, tag, count: tagCounts.get(tag) })), ...others.map(([tag, count]) => ({ kind: "tag" as const, tag, count }))];
    }
    const known = [...new Set([...listedTags, ...suggestions.map(([tag]) => tag)])];
    const starts = known.filter((tag) => tag.startsWith(typed));
    const contains = known.filter((tag) => !tag.startsWith(typed) && tag.includes(typed));
    return [...starts, ...contains].slice(0, MATCHED_TAGS).map((tag) => ({ kind: "tag" as const, tag, count: tagCounts.get(tag) }));
  });

  const collectionOptions = $derived.by((): Option[] => {
    if (scope === "tags") return [];
    const wanted = query.toLocaleLowerCase();
    const shown = wanted === "" ? entries : entries.filter((entry) => entry.collection.name.toLocaleLowerCase().includes(wanted));
    return shown.map((entry) => ({ kind: "collection" as const, entry, count: collectionCounts.get(entry.collection.id) }));
  });

  const newOptions = $derived.by((): Option[] => {
    if (query === "") return [];
    const options: Option[] = [];
    const knownTag = listedTags.includes(typed) || tagCounts.has(typed);
    if (scope !== "collections" && typed !== "" && !knownTag) options.push({ kind: "new-tag", tag: typed });
    const folded = query.toLocaleLowerCase();
    if (scope !== "tags" && !collections.some((collection) => collection.parent === null && collection.name.toLocaleLowerCase() === folded)) options.push({ kind: "new-collection", name: query });
    return options;
  });

  interface Section {
    id: string;
    label: string;
    options: Option[];
  }

  const listed = $derived.by((): Section[] => {
    const suggestedSection = { id: "suggested", label: "Suggested", options: suggestedOptions };
    const tagSection = { id: "tags", label: "Tags", options: tagOptions };
    const collectionSection = { id: "collections", label: "Collections", options: collectionOptions };
    const ordered = first === "tags" ? [suggestedSection, tagSection, collectionSection] : [collectionSection, suggestedSection, tagSection];
    return [...ordered, { id: "new", label: "New", options: newOptions }].filter((section) => section.options.length > 0);
  });

  // The rows as they stood at the first toggle. They stay in place until the text changes, so no row moves under the
  // pointer or the highlight.
  let held = $state.raw<{ text: string; sections: Section[] }>();

  const sections = $derived.by((): Section[] => {
    if (held === undefined || held.text !== text) return listed;
    return held.sections.map((section) => ({
      ...section,
      options: section.options.map((option): Option => {
        if (option.kind === "tag") return { ...option, count: tagCounts.get(option.tag) };
        if (option.kind !== "collection") return option;
        const entry = entries.find((candidate) => candidate.collection.id === option.entry.collection.id) ?? option.entry;
        return { ...option, entry, count: collectionCounts.get(entry.collection.id) };
      }),
    }));
  });

  const options = $derived(sections.flatMap((section) => section.options));
  const optionId = (index: number) => `file-picker-option-${index}`;
  const optionKey = (option: Option) => (option.kind === "tag" || option.kind === "new-tag" ? `${option.kind}:${option.tag}` : option.kind === "collection" ? option.entry.collection.id : `new-collection:${option.name}`);

  let activeKey = $state<string>();
  const active = $derived(activeKey === undefined ? -1 : options.findIndex((option) => optionKey(option) === activeKey));

  $effect(() => {
    void text;
    untrack(() => {
      if (query === "") activeKey = undefined;
      else if (active < 0) activeKey = options[0] === undefined ? undefined : optionKey(options[0]);
    });
  });

  function highlight(index: number) {
    const option = options[index];
    activeKey = option === undefined ? undefined : optionKey(option);
  }

  $effect(() => {
    if (active < 0) return;
    document.getElementById(optionId(active))?.scrollIntoView({ block: "nearest" });
  });

  function place() {
    if (!root) return;
    const rect = anchor.getBoundingClientRect();
    const width = root.offsetWidth;
    left = Math.max(4, Math.min(rect.left, window.innerWidth - width - 16));
    top = rect.bottom + 4;
    const chrome = root.offsetHeight - (root.querySelector<HTMLElement>(".options")?.offsetHeight ?? 0);
    const below = window.innerHeight - top - 8 - chrome;
    const above = rect.top - 12 - chrome;
    const placed = () => {
      if (root) onplace?.(root.getBoundingClientRect());
    };
    if (below < 160 && above > below) {
      listHeight = Math.min(360, above);
      void tick()
        .then(() => {
          if (root) top = rect.top - 4 - root.offsetHeight;
          return tick();
        })
        .then(placed);
    } else {
      listHeight = Math.min(360, below);
      void tick().then(placed);
    }
  }

  onMount(() => {
    place();
    field?.focus();
    document.addEventListener("scroll", place, true);
    return () => document.removeEventListener("scroll", place, true);
  });

  let closed = false;

  function close(refocus: boolean) {
    // Refocusing the anchor moves focus out of the picker, which would close it again.
    if (closed) return;
    closed = true;
    const target = focusBack ?? anchor;
    onclose();
    if (!refocus) return;
    if (target.isConnected) target.focus();
    else onfocuslost?.();
  }

  const newest: Record<string, number> = {};
  let writes = 0;

  async function setTag(tag: string, on: boolean) {
    if (tag.length > MAX_TAG_LENGTH) {
      problem = "Tags are at most 100 characters.";
      return;
    }
    const seq = ++writes;
    newest[`t:${tag}`] = seq;
    if (!listedTags.includes(tag)) listedTags = [...listedTags, tag];
    pendingTags = { ...pendingTags, [tag]: on };
    const stored = await ontag(tag, on);
    if (newest[`t:${tag}`] !== seq) return;
    pendingTags = Object.fromEntries(Object.entries(pendingTags).filter(([key]) => key !== tag));
    problem = stored ? undefined : "Couldn't save the tags.";
    if (stored) announcement = `${on ? "Added" : "Removed"} ${tag}`;
  }

  async function setCollection(entry: TreeEntry, on: boolean) {
    const { id, name } = entry.collection;
    const seq = ++writes;
    newest[`c:${id}`] = seq;
    pendingCollections = { ...pendingCollections, [id]: on };
    const stored = await oncollection(id, on);
    if (newest[`c:${id}`] !== seq) return;
    pendingCollections = Object.fromEntries(Object.entries(pendingCollections).filter(([key]) => key !== id));
    problem = stored ? undefined : "Couldn't save the collections.";
    if (stored) announcement = `${on ? "Added to" : "Removed from"} ${name}`;
  }

  let creating = false;

  async function create(name: string) {
    if (creating) return;
    creating = true;
    const typed = text;
    try {
      const result = await oncreate(name);
      if ("problem" in result) {
        problem = result.problem;
        return;
      }
      if (text === typed) text = "";
      const stored = await oncollection(result.id, true);
      problem = stored ? undefined : "Couldn't save the collections.";
      if (stored) announcement = `Added to ${name}`;
    } finally {
      creating = false;
    }
  }

  function choose(option: Option) {
    if (held?.text !== text) held = { text, sections: listed };
    switch (option.kind) {
      case "tag":
        void setTag(option.tag, tagState(option.tag) !== "on");
        break;
      case "collection":
        void setCollection(option.entry, collectionState(option.entry.collection.id) !== "on");
        break;
      case "new-tag":
        text = "";
        void setTag(option.tag, true);
        break;
      case "new-collection":
        void create(option.name);
        break;
    }
  }

  function onkeydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    switch (event.key) {
      case "ArrowDown":
        highlight(Math.min(options.length - 1, active + 1));
        break;
      case "ArrowUp":
        highlight(Math.max(0, active - 1));
        break;
      case "Enter": {
        const option = options[active];
        if (option !== undefined && !event.repeat) choose(option);
        break;
      }
      case "Escape":
        // Handled here, so the manager's Escape leaves the pane open.
        event.stopPropagation();
        close(true);
        break;
      case "Tab":
        close(true);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  function onpointerdown(event: PointerEvent) {
    if (!root?.contains(event.target as Node) && !anchor.contains(event.target as Node)) close(false);
  }

  function onclick(event: MouseEvent, index: number) {
    if (repeatedClick(event)) return;
    highlight(index);
    const option = options[index];
    if (option !== undefined) choose(option);
  }

  function marked(name: string): [string, string, string] {
    const wanted = query.toLocaleLowerCase();
    const at = wanted === "" ? -1 : name.toLocaleLowerCase().indexOf(wanted);
    return at < 0 ? [name, "", ""] : [name.slice(0, at), name.slice(at, at + wanted.length), name.slice(at + wanted.length)];
  }
</script>

<svelte:window {onpointerdown} onresize={place} onblur={() => close(false)} />

<div
  class="file-picker"
  data-surface="picker"
  bind:this={root}
  style:top="{top}px"
  style:left="{left}px"
  onfocusout={(event) => {
    if (event.relatedTarget instanceof Node && !root?.contains(event.relatedTarget)) close(false);
  }}
>
  <div class="search">
    <Icon name="search" size={15} />
    <input
      bind:this={field}
      bind:value={text}
      type="text"
      role="combobox"
      aria-label="Tag or collection"
      placeholder="Tag or collection"
      autocomplete="off"
      spellcheck="false"
      aria-expanded={options.length > 0}
      aria-controls={options.length > 0 ? "file-picker-options" : undefined}
      aria-autocomplete="list"
      aria-activedescendant={active >= 0 ? optionId(active) : undefined}
      aria-describedby={problem !== undefined ? "file-picker-problem" : undefined}
      {onkeydown}
    />
  </div>
  {#if options.length > 0}
    <div class="options" id="file-picker-options" role="listbox" aria-label="Tags and collections" style:max-height={listHeight === undefined ? undefined : `${listHeight}px`}>
      {#each sections as section (section.id)}
        {@const start = options.indexOf(section.options[0] as Option)}
        <div class="section" role="group" aria-labelledby="file-picker-{section.id}">
          <div class="section-label" id="file-picker-{section.id}">{section.label}</div>
          {#each section.options as option, offset (optionKey(option))}
            {@const index = start + offset}
            {@const state = option.kind === "tag" ? tagState(option.tag) : option.kind === "collection" ? collectionState(option.entry.collection.id) : undefined}
            {@const [before, match, after] = marked(option.kind === "tag" ? option.tag : option.kind === "collection" ? option.entry.collection.name : "")}
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <div
              id={optionId(index)}
              class="option"
              class:active={index === active}
              role="option"
              aria-selected={index === active}
              aria-checked={state === undefined ? undefined : state === "mixed" ? "mixed" : state === "on"}
              title={state === undefined ? undefined : overText(state, option.kind === "tag" ? over?.tags.get(option.tag) : option.kind === "collection" ? over?.collections.get(option.entry.collection.id) : undefined)}
              tabindex="-1"
              onmousedown={(event) => event.preventDefault()}
              onclick={(event) => onclick(event, index)}
            >
              {#if option.kind === "tag" || option.kind === "collection"}
                <span class="box" class:on={state !== "off"} aria-hidden="true">{#if state === "on"}<Icon name="check" size={12} />{:else if state === "mixed"}<Icon name="minus" size={12} />{/if}</span>
                <Icon name={option.kind === "tag" ? "hash" : "folder"} size={15} />
                <span class="name" dir="auto"
                  >{#if option.kind === "collection" && option.entry.path.length > 1}<span class="path">{`${option.entry.path.slice(0, -1).join(" / ")} / `}</span>{/if}{before}<strong>{match}</strong>{after}</span
                >
                {#if option.count !== undefined}<span class="count">{option.count}</span>{/if}
              {:else}
                <Icon name={option.kind === "new-tag" ? "plus" : "folder-plus"} size={15} />
                <span class="name">{option.kind === "new-tag" ? "Tag" : "Collection"} <strong dir="auto">{option.kind === "new-tag" ? option.tag : option.name}</strong></span>
                {#if option.kind === "new-collection" && option.name.includes("/")}<span class="count">one name, at the top level</span>{/if}
              {/if}
            </div>
          {/each}
        </div>
      {/each}
    </div>
  {:else}
    <p class="none">{query === "" ? "No tags or collections yet. Type a name." : "No matches"}</p>
  {/if}
  {#if problem !== undefined}<p id="file-picker-problem" class="problem" role="alert">{problem}</p>{/if}
  <p class="keys" aria-hidden="true"><span><Kbd keys="↵" /> toggle</span><span><Kbd keys="↑" /> <Kbd keys="↓" /> move</span><span><Kbd keys="Esc" /> done</span></p>
  <p class="visually-hidden" aria-live="polite">{announcement}</p>
</div>

<style>
  .file-picker {
    position: fixed;
    z-index: 20;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    width: min(300px, calc(100vw - 8px));
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
    background: var(--raise);
    color: var(--text);
    box-shadow: var(--e2);
    animation: picker-in var(--t-fast) var(--ease);
  }

  .search {
    display: flex;
    align-items: center;
    gap: var(--s2);
    padding: 0 var(--s3);
    border-bottom: 1px solid var(--line);
    color: var(--muted);
  }

  input {
    flex: 1;
    min-width: 0;
    height: 36px;
    padding: 0;
    border: none;
    outline: none;
    background: transparent;
    color: var(--text);
    font: inherit;
  }

  input::placeholder {
    color: var(--muted);
  }

  .file-picker:focus-within {
    outline: var(--focus);
    outline-offset: 1px;
  }

  .options {
    max-height: 360px;
    overflow-y: auto;
    padding: 5px;
  }

  .section + .section {
    margin-top: 4px;
  }

  .section-label {
    padding: 4px 8px 2px;
  }

  .option {
    display: flex;
    align-items: center;
    gap: var(--s2);
    min-height: 30px;
    padding: 0 8px;
    border-radius: var(--r-sm);
    color: var(--text2);
    cursor: default;
  }

  .option:hover {
    background: var(--hover);
  }

  .option.active {
    background: var(--tint);
    outline: var(--focus);
    outline-offset: -2px;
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

  .name strong {
    font-weight: 650;
  }

  .path {
    color: var(--muted);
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

  .none {
    padding: 6px 8px;
    color: var(--muted);
  }

  .problem {
    padding: 0 var(--s3) var(--s2);
    color: var(--danger);
    font-size: var(--fs-sm);
  }

  .keys {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    padding: 6px var(--s3);
    border-top: 1px solid var(--line);
    color: var(--muted);
    gap: 12px;
    font-size: var(--fs-xs);
  }

  .keys span {
    display: inline-flex;
    align-items: center;
    gap: 3px;
  }

  @media (forced-colors: active) {
    .option.active {
      outline: 2px solid Highlight;
    }

    .box.on {
      background: Highlight;
      color: HighlightText;
    }
  }

  @keyframes picker-in {
    from {
      opacity: 0;
    }
  }
</style>
