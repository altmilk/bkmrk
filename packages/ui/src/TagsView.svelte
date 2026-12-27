<script lang="ts">
  import { onMount, tick } from "svelte";
  import Dialog from "./Dialog.svelte";
  import Icon from "./Icon.svelte";
  import { getKeyboard } from "./keyboard.svelte.ts";
  import { followLink } from "./link.ts";
  import Menu, { type MenuItem } from "./Menu.svelte";
  import type { LibraryCounts, ListedView, ManagerSource } from "./source.ts";
  import { removeTagDialog, renameTagDialog, tagMenuItems, type TagDialog } from "./tag-actions.ts";

  interface Props {
    source: ManagerSource;
    counts: LibraryCounts | undefined;
    ontag(tag: string): void;
    taghref(tag: string): string;
    onopen(view: ListedView): void;
    oncopylist(view: ListedView, anchor: HTMLElement): void;
    announce(text: string): void;
  }

  let { source, counts, ontag, taghref, onopen, oncopylist, announce }: Props = $props();

  type Sort = "used" | "name";
  const SORT_LABELS: Record<Sort, string> = { used: "Most used", name: "A–Z" };
  const number = new Intl.NumberFormat();
  const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

  let sort = $state<Sort>("used");
  let typed = $state("");
  let active = $state<string>();
  let sortMenu = $state<MenuItem[]>();
  let menu = $state<{ anchor: HTMLElement; tag: string; items: MenuItem[] }>();
  let dialog = $state<TagDialog & { returnTo: string | undefined }>();
  let awaited = $state<string>();
  let field: HTMLInputElement | undefined = $state();
  let sortButton: HTMLButtonElement | undefined = $state();
  let grid: HTMLElement | undefined = $state();

  const tags = $derived((counts?.tags ?? []).map(([tag, count, total]) => ({ tag, count, archived: total - count })));
  const shown = $derived.by(() => {
    const wanted = typed.trim().toLowerCase();
    const found = wanted === "" ? [...tags] : tags.filter((item) => item.tag.includes(wanted));
    return sort === "name" ? found.sort((a, b) => collator.compare(a.tag, b.tag)) : found.sort((a, b) => b.count - a.count || b.archived - a.archived || collator.compare(a.tag, b.tag));
  });
  const stop = $derived(shown.some((item) => item.tag === active) ? active : shown[0]?.tag);

  const keyboard = getKeyboard();
  onMount(() => {
    field?.focus();
    return keyboard?.add({ next: () => step(1), previous: () => step(-1) });
  });

  function link(tag: string): HTMLAnchorElement | null {
    return grid?.querySelector<HTMLAnchorElement>(`a[data-tag="${CSS.escape(tag)}"]`) ?? null;
  }

  async function focusTag(tag: string | undefined) {
    if (tag === undefined) return;
    active = tag;
    await tick();
    link(tag)?.focus();
  }

  function step(by: number) {
    const at = shown.findIndex((item) => item.tag === active && document.activeElement === link(item.tag));
    const next = at < 0 ? shown[0] : shown[Math.min(shown.length - 1, Math.max(0, at + by))];
    void focusTag(next?.tag);
  }

  function onkeydown(event: KeyboardEvent, tag: string) {
    const at = shown.findIndex((item) => item.tag === tag);
    switch (event.key) {
      case "ArrowDown":
      case "ArrowRight":
        void focusTag(shown[at + 1]?.tag);
        break;
      case "ArrowUp":
      case "ArrowLeft":
        if (at === 0) field?.focus();
        else void focusTag(shown[at - 1]?.tag);
        break;
      case "Home":
        void focusTag(shown[0]?.tag);
        break;
      case "End":
        void focusTag(shown.at(-1)?.tag);
        break;
      case "F2":
        rename(tag);
        break;
      case "Delete":
      case "Backspace":
        if (!event.repeat) remove(tag);
        break;
      case "ContextMenu":
        openMenu(tag, event.currentTarget as HTMLElement);
        break;
      case "F10":
        if (!event.shiftKey) return;
        openMenu(tag, event.currentTarget as HTMLElement);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  function openMenu(tag: string, anchor: HTMLElement) {
    const item = tags.find((found) => found.tag === tag);
    active = tag;
    const at = link(tag) ?? anchor;
    menu = {
      anchor: at,
      tag,
      items: tagMenuItems(tag, item?.count ? number.format(item.count) : undefined, { onopen, oncopylist: (view) => oncopylist(view, at), rename: () => rename(tag), remove: () => remove(tag) }),
    };
  }

  function rename(tag: string) {
    dialog = {
      ...renameTagDialog(tag, source, announce, (to) => {
        if (dialog) dialog.returnTo = to;
      }),
      returnTo: tag,
    };
  }

  function remove(tag: string) {
    const item = tags.find((found) => found.tag === tag);
    const at = shown.findIndex((found) => found.tag === tag);
    dialog = {
      ...removeTagDialog(tag, (item?.count ?? 0) + (item?.archived ?? 0), source, announce, () => {
        if (dialog) dialog.returnTo = (shown[at + 1] ?? shown[at - 1])?.tag;
      }),
      returnTo: tag,
    };
  }

  async function closeDialog() {
    const returnTo = dialog?.returnTo;
    dialog = undefined;
    await tick();
    if (returnTo !== undefined && link(returnTo) !== null) return void focusTag(returnTo);
    field?.focus();
    awaited = returnTo;
  }

  // The renamed tag shows only once the change notice brings its counts; focus follows it unless the user moved it.
  $effect(() => {
    const tag = awaited;
    if (tag === undefined || !shown.some((item) => item.tag === tag)) return;
    awaited = undefined;
    if (document.activeElement === field || document.activeElement === document.body) void focusTag(tag);
  });
</script>

<div class="tags-view">
  <div class="heading">
    <h2>Tags</h2>
    {#if counts !== undefined}<p class="count">{number.format(tags.length)}</p>{/if}
    <button
      type="button"
      class="sort"
      aria-label="Sort: {SORT_LABELS[sort]}"
      aria-haspopup="menu"
      aria-expanded={sortMenu !== undefined}
      bind:this={sortButton}
      onclick={() => {
        sortMenu ??= (["used", "name"] as const).map((name) => ({ label: SORT_LABELS[name], key: name, checked: name === sort, run: () => (sort = name) }));
      }}>{SORT_LABELS[sort]}<Icon name="chevron-down" size={14} /></button
    >
  </div>
  {#if sortMenu !== undefined && sortButton}
    <Menu anchor={sortButton} label="Sort" items={sortMenu} onclose={() => (sortMenu = undefined)} />
  {/if}
  <div class="body">
    <div class="filter">
      <Icon name="search" size={14} />
      <input
        class="input"
        type="search"
        placeholder="Filter tags"
        aria-label="Filter tags"
        autocomplete="off"
        spellcheck="false"
        bind:this={field}
        bind:value={typed}
        onkeydown={(event) => {
          if (event.key === "ArrowDown" && shown.length > 0) {
            event.preventDefault();
            void focusTag(shown[0]?.tag);
          } else if (event.key === "Enter" && shown.length === 1) {
            event.preventDefault();
            ontag((shown[0] as (typeof shown)[number]).tag);
          }
        }}
      />
    </div>
    {#if counts === undefined}
      <p class="none">Loading…</p>
    {:else if tags.length === 0}
      <p class="none">No tags yet</p>
    {:else if shown.length === 0}
      <p class="none">No tags have “{typed.trim()}”</p>
    {:else}
      <ul class="grid" aria-label="Tags" bind:this={grid}>
        {#each shown as item (item.tag)}
          <li class:context={menu?.tag === item.tag}>
            <a
              class="tag"
              href={taghref(item.tag)}
              data-tag={item.tag}
              tabindex={item.tag === stop ? 0 : -1}
              aria-haspopup="menu"
              aria-keyshortcuts="F2 Delete Shift+F10"
              onfocus={() => (active = item.tag)}
              onkeydown={(event) => onkeydown(event, item.tag)}
              onclick={(event) => followLink(event, () => ontag(item.tag))}
              oncontextmenu={(event) => {
                event.preventDefault();
                openMenu(item.tag, event.currentTarget);
              }}
            >
              <Icon name="hash" size={14} class="glyph" />
              <span class="name">{item.tag}</span>
              <span class="tally" title={item.archived > 0 ? `${number.format(item.archived)} archived` : undefined}
                >{number.format(item.count)}{#if item.count === 0 && item.archived > 0}<span class="archived">{` · ${number.format(item.archived)} archived`}</span>{/if}</span
              >
            </a>
            <!-- Mouse only: Shift+F10 and the context menu key open the menu from the keyboard. -->
            <button
              type="button"
              class="more"
              tabindex="-1"
              aria-hidden="true"
              onclick={(event) => {
                event.stopPropagation();
                openMenu(item.tag, event.currentTarget);
              }}><Icon name="ellipsis" size={15} /></button
            >
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</div>

{#if menu}
  <Menu anchor={menu.anchor} label="{menu.tag} actions" items={menu.items} onclose={() => (menu = undefined)} />
{/if}

{#if dialog}
  <Dialog title={dialog.title} field={dialog.field} message={dialog.message} confirm={dialog.confirm} danger={dialog.danger} onsubmit={dialog.submit} onclose={() => void closeDialog()} />
{/if}

<style>
  .tags-view {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
    min-width: 0;
  }

  .heading {
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--s2);
    box-sizing: border-box;
    min-height: var(--head-h);
    padding: 0 var(--s4) 0 var(--s5);
    border-bottom: 1px solid var(--line);
  }

  h2 {
    margin: 0;
    font-size: var(--fs-lg);
    font-weight: 650;
  }

  .count {
    margin: 0;
    color: var(--muted);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
  }

  .sort {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    margin-left: auto;
    padding: 4px 6px;
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text2);
    font: inherit;
    font-size: var(--fs-md);
    cursor: pointer;
  }

  .sort:hover,
  .sort[aria-expanded="true"] {
    background: var(--hover);
  }

  .sort:focus-visible,
  .tag:focus-visible {
    outline: var(--focus);
    outline-offset: -2px;
  }

  .body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: var(--s3) var(--s5) var(--toast-room);
  }

  .filter {
    position: relative;
    display: flex;
    align-items: center;
    width: min(300px, 100%);
    margin-bottom: var(--s3);
    color: var(--muted);
  }

  .filter :global(svg) {
    position: absolute;
    left: 9px;
    pointer-events: none;
  }

  .filter .input {
    width: 100%;
    padding-left: 28px;
  }

  .none {
    margin: var(--s4) 0;
    color: var(--text2);
  }

  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(15rem, 100%), 1fr));
    gap: 0 var(--s6);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    position: relative;
    display: flex;
    align-items: center;
    min-width: 0;
    border-radius: var(--r-sm);
  }

  li:hover,
  li.context {
    background: var(--hover);
  }

  .tag {
    display: flex;
    flex: 1;
    align-items: center;
    gap: var(--s2);
    min-width: 0;
    height: 30px;
    padding: 0 var(--s2);
    border-radius: var(--r-sm);
    color: var(--text);
    font-size: var(--fs-md);
    text-decoration: none;
  }

  .tag :global(.glyph) {
    color: var(--muted);
  }

  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tally {
    flex: none;
    color: var(--muted);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
  }

  .more {
    position: absolute;
    right: 34px;
    display: none;
    place-items: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: none;
    border-radius: var(--r-xs);
    background: var(--hover);
    color: var(--muted);
    cursor: pointer;
  }

  li:hover .more {
    display: grid;
  }

  .more:hover {
    color: var(--text);
  }

  @media (forced-colors: active) {
    li.context {
      outline: 1px solid CanvasText;
    }
  }
</style>
