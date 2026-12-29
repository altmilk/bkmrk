<script lang="ts">
  import { onDestroy, tick, untrack } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { repeatedClick } from "./clicks.ts";
  import { rowDate, rowDateTitle } from "./dates.ts";
  import { siteOf } from "./format.ts";
  import Icon from "./Icon.svelte";
  import { ImageCache } from "./images.ts";
  import { followLink } from "./link.ts";
  import SiteIcon from "./SiteIcon.svelte";
  import type { BookmarkImages, Done, RemovedRow, RemovedSource } from "./source.ts";
  import StateBlock from "./StateBlock.svelte";

  interface Props {
    removed: RemovedSource;
    images(ids: string[]): Promise<Map<string, BookmarkImages>>;
    query: string;
    version: number;
    onticks(state: { count: number; unlisted: number; restoring: boolean; again: boolean }): void;
    searchAll: { href: string; open(): void };
    onclearsearch(): void;
    report(error: unknown): void;
  }

  let { removed, images, query, version, onticks, searchAll, onclearsearch, report }: Props = $props();

  const PAGE = 100;
  const SEARCH_DELAY_MS = 150;
  const SAVED_AGAIN = "Saved again at this address";
  const number = new Intl.NumberFormat();

  let items = $state.raw<RemovedRow[]>([]);
  let next = $state<string>();
  let total = $state<number>();
  let loaded = $state(false);
  let failed = $state(false);
  let loading = $state(false);
  let shownQuery = $state("");
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let reads = 0;
  const ticked = new SvelteSet<string>();
  // The rows a restore left removed because a live bookmark has the address, until the list reads them again.
  const refused = new SvelteSet<string>();
  let restoring = $state(false);
  // The rows the last clear unticked; Enter on a row ticks them again until focus moves or the ticks change.
  let lastCleared = $state.raw<readonly string[]>();
  let active = $state<string>();
  let grid: HTMLDivElement | undefined = $state();
  const icons = new ImageCache((ids) => images(ids), (error) => report(error));
  onDestroy(() => icons.destroy());

  $effect(() => {
    icons.want(
      items.map((item) => item.id),
      false,
    );
  });

  const unlisted = $derived.by(() => {
    if (ticked.size === 0) return 0;
    const shown = new Set(items.map((item) => item.id));
    let hidden = 0;
    for (const id of ticked) if (!shown.has(id)) hidden++;
    return hidden;
  });

  $effect(() => onticks({ count: ticked.size, unlisted, restoring, again: lastCleared !== undefined }));

  const savedAgain = (item: RemovedRow) => item.savedAgain === true || refused.has(item.id);

  async function read(atLeast: number, wanted: string) {
    const seq = ++reads;
    loading = true;
    try {
      const found: RemovedRow[] = [];
      let before: string | undefined;
      let count = 0;
      do {
        const page = await removed.list({ limit: PAGE, ...(before !== undefined && { before }), ...(wanted !== "" && { query: wanted }) });
        if (seq !== reads) return;
        found.push(...page.items);
        before = page.next;
        count = page.total;
      } while (before !== undefined && found.length < atLeast);
      items = found;
      next = before;
      total = count;
      shownQuery = wanted;
      const shown = new Set(found.map((item) => item.id));
      // A read of every removed bookmark drops the ticks of rows restored since; a search keeps the ticks it hides.
      if (wanted === "" && before === undefined) for (const id of ticked) if (!shown.has(id)) ticked.delete(id);
      refused.clear();
      if (active !== undefined && !shown.has(active)) active = undefined;
      loaded = true;
      failed = false;
    } catch (error) {
      if (seq !== reads) return;
      failed = true;
      report(error);
    } finally {
      if (seq === reads) loading = false;
    }
  }

  async function more() {
    if (next === undefined) return;
    const seq = ++reads;
    loading = true;
    try {
      const page = await removed.list({ limit: PAGE, before: next, ...(shownQuery !== "" && { query: shownQuery }) });
      if (seq !== reads) return;
      items = [...items, ...page.items];
      next = page.next;
      total = page.total;
    } catch (error) {
      if (seq === reads) report(error);
    } finally {
      if (seq === reads) loading = false;
    }
  }

  $effect(() => {
    void version;
    untrack(() => void read(Math.max(items.length, PAGE), query.trim()));
  });

  let searched = untrack(() => query.trim());
  $effect(() => {
    const wanted = query.trim();
    untrack(() => {
      if (wanted === searched) return;
      searched = wanted;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => void read(PAGE, wanted), SEARCH_DELAY_MS);
    });
  });

  onDestroy(() => clearTimeout(searchTimer));

  async function restore(ids: string[], ondone?: (done: Done) => void) {
    if (restoring || ids.length === 0) return;
    restoring = true;
    lastCleared = undefined;
    try {
      const result = await removed.restore(ids, ondone);
      for (const id of result.taken) refused.add(id);
      for (const id of ids) if (!result.taken.includes(id)) ticked.delete(id);
    } catch (error) {
      report(error);
    } finally {
      restoring = false;
    }
  }

  export function restoreTicked(ondone?: (done: Done) => void) {
    void restore([...ticked], ondone);
  }

  export function clear(): string[] {
    const cleared = [...ticked];
    ticked.clear();
    lastCleared = cleared.length > 0 ? cleared : undefined;
    return cleared;
  }

  export function tickAgain(ids: readonly string[]) {
    lastCleared = undefined;
    for (const id of ids) ticked.add(id);
  }

  export function tickAll() {
    lastCleared = undefined;
    for (const item of items) ticked.add(item.id);
  }

  export function tickFocused(): boolean {
    const id = focusedRow();
    if (id === undefined) return false;
    toggle(id);
    return true;
  }

  export function step(by: number) {
    lastCleared = undefined;
    const at = items.findIndex((item) => item.id === focusedRow());
    const target = at < 0 ? items[0] : items[Math.min(items.length - 1, Math.max(0, at + by))];
    void focusRow(target?.id);
  }

  export function focus() {
    void focusRow(items.some((item) => item.id === active) ? active : items[0]?.id);
  }

  function focusedRow(): string | undefined {
    const row = document.activeElement?.closest<HTMLElement>("[role=row][data-id]");
    return row !== null && row !== undefined && grid?.contains(row) ? row.dataset["id"] : undefined;
  }

  async function focusRow(id: string | undefined) {
    if (id === undefined) return;
    active = id;
    await tick();
    const row = grid?.querySelector<HTMLElement>(`[role=row][data-id="${CSS.escape(id)}"]`);
    row?.focus();
    row?.scrollIntoView({ block: "nearest" });
  }

  function toggle(id: string) {
    lastCleared = undefined;
    if (ticked.has(id)) ticked.delete(id);
    else ticked.add(id);
  }

  function onrowkeydown(event: KeyboardEvent, item: RemovedRow, index: number) {
    if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey) return;
    const to = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: items.length - 1 }[event.key];
    if (to !== undefined && !event.shiftKey) {
      event.preventDefault();
      lastCleared = undefined;
      void focusRow(items[Math.min(items.length - 1, Math.max(0, to))]?.id);
    } else if (event.key === " " && !event.shiftKey) {
      event.preventDefault();
      toggle(item.id);
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (event.repeat) return;
      if (lastCleared !== undefined) tickAgain(lastCleared);
      else if (!savedAgain(item)) void restore([item.id]);
    }
  }

  function textState(item: RemovedRow): string {
    if (item.textUntil !== undefined) return `Text until ${rowDate(item.textUntil)}`;
    return item.text === "erased" ? "Text erased" : item.text === "none" ? "No text" : "";
  }

  const heading = $derived.by(() => {
    if (total === undefined) return "";
    if (shownQuery === "") return number.format(total);
    return `${number.format(items.length)}${next === undefined ? "" : "+"} of ${number.format(total)}`;
  });
</script>

<div class="removed">
  <div class="view-heading">
    <h2>Removed</h2>
    <p class="status" role="status">{heading}</p>
    <span class="sort">Removed, newest</span>
  </div>
  {#if failed}
    <StateBlock title="Couldn't read the removed bookmarks" />
  {:else if loaded && items.length === 0 && shownQuery === ""}
    <StateBlock icon="trash-2" title="Nothing removed" line="Bookmarks you remove show up here. You can restore them with their title, notes, and tags." />
  {:else}
    {#if loaded}
      <p class="info"><Icon name="info" size={13} />bkmrk keeps the title, address, notes, and tags. It erases the page text, details, icon, and thumbnail after 30 days.</p>
    {/if}
    <div class="scroll">
      {#if loaded && items.length === 0}
        <div class="none">
          <p>Nothing removed matches “{shownQuery}”.</p>
          <div class="none-actions">
            <a class="btn sm" href={searchAll.href} onclick={(event) => followLink(event, searchAll.open)}>Search all</a>
            <button
              type="button"
              class="btn sm"
              onclick={(event) => {
                if (!repeatedClick(event)) onclearsearch();
              }}>Clear</button
            >
          </div>
        </div>
      {:else}
        <!-- svelte-ignore a11y_interactive_supports_focus -->
        <div class="grid" role="grid" aria-label="Removed bookmarks" aria-multiselectable="true" aria-busy={loading} bind:this={grid} onpointerdown={() => (lastCleared = undefined)}>
          {#each items as item, index (item.id)}
            {@const again = savedAgain(item)}
            {@const site = siteOf(item.address)}
            {@const name = item.title || item.address}
            <div
              class="row"
              class:ticked={ticked.has(item.id)}
              role="row"
              data-id={item.id}
              aria-selected={ticked.has(item.id)}
              tabindex={item.id === (active ?? items[0]?.id) ? 0 : -1}
              onfocus={() => (active = item.id)}
              onkeydown={(event) => onrowkeydown(event, item, index)}
            >
              <span class="cell check-cell" role="gridcell">
                <input
                  type="checkbox"
                  class="check"
                  tabindex="-1"
                  aria-label={`Select ${name}`}
                  checked={ticked.has(item.id)}
                  onclick={(event) => {
                    if (repeatedClick(event)) event.preventDefault();
                  }}
                  onchange={(event) => {
                    lastCleared = undefined;
                    if (event.currentTarget.checked) ticked.add(item.id);
                    else ticked.delete(item.id);
                  }}
                />
              </span>
              <span class="cell name" role="gridcell">
                <SiteIcon src={icons.urls.get(item.id)?.icon} {site} />
                <span class="title" title={name}>{name}</span>
                <span class="site">{site}</span>
              </span>
              <span class="cell state" role="gridcell" class:warn={again}>
                {#if again}<Icon name="triangle-alert" size={13} />{SAVED_AGAIN}{:else}{textState(item)}{/if}
              </span>
              <span class="cell date" role="gridcell"><time datetime={new Date(item.removedAt).toISOString()} title={`Removed ${rowDateTitle(item.removedAt)}`}>{rowDate(item.removedAt)}</time></span>
              <span class="cell act" role="gridcell">
                <button
                  type="button"
                  class="btn sm restore"
                  tabindex="-1"
                  aria-label={`Restore ${name}`}
                  title={again ? SAVED_AGAIN : undefined}
                  disabled={restoring || again}
                  onclick={(event) => {
                    if (!repeatedClick(event)) void restore([item.id]);
                  }}><Icon name="undo-2" size={13} />Restore</button
                >
              </span>
            </div>
          {/each}
        </div>
        {#if next !== undefined}
          <div class="more"><button class="btn sm" type="button" disabled={loading} onclick={() => void more()}>Show more</button></div>
        {/if}
      {/if}
    </div>
  {/if}
</div>

<style>
  .removed {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  }

  .removed > :global(.state-block) {
    flex: 1;
    padding-bottom: var(--s8);
  }

  .view-heading {
    display: flex;
    flex: none;
    align-items: center;
    gap: 4px 8px;
    box-sizing: border-box;
    min-height: var(--head-h);
    padding: 4px 24px 4px 20px;
    border-bottom: 1px solid var(--line);
  }

  h2 {
    margin: 0;
    font-size: var(--fs-md);
    font-weight: 650;
  }

  .status {
    margin: 0;
    color: var(--muted);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
  }

  .sort {
    margin-left: auto;
    color: var(--text2);
    font-size: var(--fs-sm);
  }

  .info {
    display: flex;
    flex: none;
    align-items: center;
    gap: 8px;
    box-sizing: border-box;
    min-height: 34px;
    margin: 0;
    padding: 4px 20px;
    border-bottom: 1px solid var(--line);
    color: var(--text2);
    font-size: var(--fs-sm);
  }

  .info :global(svg) {
    flex: none;
    color: var(--muted);
  }

  .scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    container-type: inline-size;
    padding-bottom: var(--toast-room);
    scroll-padding-bottom: var(--toast-room);
  }

  .none {
    padding: 2rem 20px;
    color: var(--text2);
  }

  .none p {
    margin: 0 0 12px;
  }

  .none-actions {
    display: flex;
    gap: 8px;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 10px;
    box-sizing: border-box;
    height: var(--row-h);
    padding: 0 16px 0 20px;
    border-bottom: 1px solid var(--line);
    outline: none;
  }

  .row:hover {
    background: var(--hover);
  }

  .row.ticked {
    background: var(--sel);
  }

  .row:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
    border-radius: var(--r-sm);
  }

  .cell {
    display: flex;
    flex: none;
    align-items: center;
    min-width: 0;
  }

  .check {
    width: 16px;
    height: 16px;
    margin: 0;
    accent-color: var(--accent-strong);
  }

  .name {
    flex: 1 1 auto;
    gap: 10px;
  }

  .title {
    flex: 0 1 auto;
    min-width: 3rem;
    overflow: hidden;
    font-weight: 500;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .site {
    flex: 0 2 auto;
    min-width: 0;
    overflow: hidden;
    color: var(--muted);
    font-size: var(--fs-sm);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .state {
    justify-content: flex-end;
    gap: 6px;
    color: var(--muted);
    font-size: var(--fs-sm);
    white-space: nowrap;
  }

  .state.warn {
    color: var(--warn);
  }

  .date {
    justify-content: flex-end;
    width: 56px;
    color: var(--muted);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .restore:not(:hover, :focus-visible) {
    border-color: transparent;
    background: transparent;
    box-shadow: none;
  }

  .row:hover .restore:not(:disabled),
  .row.ticked .restore:not(:disabled),
  .row:focus-visible .restore:not(:disabled) {
    border-color: var(--ctl);
    background: var(--raise);
  }

  .more {
    padding: 12px 20px;
  }

  @container (max-width: 560px) {
    .state:not(.warn) {
      display: none;
    }
  }

  @container (max-width: 420px) {
    .site,
    .date {
      display: none;
    }
  }

  @media (forced-colors: active) {
    .row.ticked {
      outline: 1px solid Highlight;
      outline-offset: -1px;
    }

    .row:focus-visible {
      outline-color: Highlight;
    }
  }
</style>
