<script lang="ts">
  import { TYPES } from "./details.ts";
  import Icon from "./Icon.svelte";
  import type { ListedView, ManagerSource, SearchSummary } from "./source.ts";

  interface Props {
    source: ManagerSource;
    query: string;
    view: ListedView;
    seq: number;
    onfilter(key: string, value: string): void;
  }

  let { source, query, view, seq, onfilter }: Props = $props();

  const SHOWN = 8;
  const MONTHS = 12;
  const DELAY_MS = 150;
  const number = new Intl.NumberFormat();
  const monthName = new Intl.DateTimeFormat(undefined, { month: "short", year: "numeric", timeZone: "UTC" });
  const monthOnly = new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" });

  let summary = $state.raw<SearchSummary>();
  let failed = $state(false);
  let reads = 0;

  $effect(() => {
    void seq;
    const wanted = { query, view: $state.snapshot(view) };
    const read = ++reads;
    const timer = setTimeout(() => {
      source.aggregate(wanted.query, wanted.view, SHOWN).then(
        (found) => {
          if (read !== reads) return;
          summary = found;
          failed = false;
        },
        (error: unknown) => {
          if (read !== reads) return;
          source.report(error);
          failed = true;
        },
      );
    }, DELAY_MS);
    return () => clearTimeout(timer);
  });

  const months = $derived((summary?.months ?? []).slice(-MONTHS));
  const most = $derived(Math.max(1, ...months.map(([, count]) => count)));

  function monthLabel(month: string): string {
    const [year, index] = month.split("-").map(Number);
    const start = Date.UTC(year ?? 1970, (index ?? 1) - 1, 1);
    return (year === new Date().getFullYear() ? monthOnly : monthName).format(start);
  }
</script>

<section id="search-summary" class="summary" aria-label="Summary">
  {#if failed}
    <p class="note">Couldn't summarize the list.</p>
  {:else if summary === undefined}
    <p class="note">Loading…</p>
  {:else if summary.matches === 0}
    <p class="note">Nothing to summarize.</p>
  {:else}
    <div class="column">
      <h3>Top tags</h3>
      {#if summary.tags.length === 0}
        <p class="note">No tags</p>
      {:else}
        <ul>
          {#each summary.tags as [tag, tagCount] (tag)}
            <li>
              <button type="button" title="Add tag:{tag} to the search" onclick={() => onfilter("tag", tag)}><Icon name="hash" size={13} />{tag}</button>
              <span class="count">{number.format(tagCount)}</span>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
    <div class="column">
      <h3>Top sites</h3>
      <ul>
        {#each summary.sites as [site, siteCount] (site)}
          <li>
            <button type="button" title="Add site:{site} to the search" onclick={() => onfilter("site", site)}>{site}</button>
            <span class="count">{number.format(siteCount)}</span>
          </li>
        {/each}
      </ul>
    </div>
    {#if summary.kinds.length > 0}
      <div class="column">
        <h3>Types</h3>
        <ul>
          {#each summary.kinds as [kind, kindCount] (kind)}
            <li>
              <button type="button" title="Add type:{kind} to the search" onclick={() => onfilter("type", kind)}><Icon name={TYPES[kind].icon} size={13} />{TYPES[kind].label}</button>
              <span class="count">{number.format(kindCount)}</span>
            </li>
          {/each}
        </ul>
      </div>
    {/if}
    <div class="column">
      <h3>Saved per month</h3>
      <ul class="months">
        {#each months as [month, monthCount] (month)}
          <li>
            <button type="button" class="month" title="Add on:{month} to the search" onclick={() => onfilter("on", month)}>{monthLabel(month)}</button>
            <span class="track"><span class="bar" style:width="{(monthCount / most) * 100}%"></span></span>
            <span class="count">{number.format(monthCount)}</span>
          </li>
        {/each}
      </ul>
    </div>
  {/if}
</section>

<style>
  .summary {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
    gap: 8px 24px;
    max-height: 40vh;
    overflow-y: auto;
    padding: 12px 16px 14px 20px;
    border-bottom: 1px solid var(--line);
    background: var(--sunk);
    font-size: var(--fs-sm);
  }

  h3 {
    margin: 0 0 6px;
    font-size: var(--fs-xs);
    font-weight: 600;
    color: var(--text2);
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    height: 24px;
  }

  li button {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    height: 24px;
    margin-left: -6px;
    padding: 0 6px;
    border: none;
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--text);
    font: inherit;
    text-align: left;
    white-space: nowrap;
    cursor: pointer;
  }

  li button :global(svg) {
    flex: none;
    color: var(--muted);
  }

  li button:hover {
    background: var(--hover);
  }

  li button:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }

  .count {
    margin-left: auto;
    flex: none;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }

  .months li {
    gap: 8px;
  }

  li button.month {
    flex: none;
    width: 4.5rem;
  }

  .track {
    flex: 1;
    min-width: 0;
    height: 6px;
    border-radius: 3px;
    background: var(--line);
  }

  .bar {
    display: block;
    height: 100%;
    border-radius: 3px;
    background: var(--accent);
  }

  .note {
    margin: 0;
    color: var(--muted);
  }

  @media (forced-colors: active) {
    .bar {
      background: CanvasText;
    }
  }
</style>
