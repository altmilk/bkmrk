<script lang="ts" module>
  import type { ListedView, ProposedChanges, RuleError, RuleLogLine, RuleOutcome, RuleStop, SuggestNote } from "./source.ts";

  export interface TestItem {
    id: string;
    changes?: ProposedChanges;
    skipped?: NonNullable<Extract<RuleOutcome, { status: "ran" }>["skipped"]>;
    moves?: { from: string; to: string };
    error?: RuleError;
    logs: RuleLogLine[];
  }

  export interface TestRun {
    source: string;
    scope: string;
    view: ListedView;
    ranWith: string[];
    digests: string[];
    ids: string[] | undefined;
    token: string | undefined;
    writes: number;
    refused: boolean;
    done: number;
    state: "running" | "done" | "stopped" | "failed";
    stop?: RuleStop;
    changed: TestItem[];
    errors: TestItem[];
    logs: { id: string; level: RuleLogLine["level"]; text: string }[];
    unchanged: number;
    skipped: number;
    /** Changes, not skipped, that move an address to another host name. */
    moved: number;
    applied: boolean;
    suggestNote?: SuggestNote;
    /** In milliseconds; `took` is `undefined` until the test ends. */
    started: number;
    took: number | undefined;
  }
</script>

<script lang="ts">
  import { SvelteMap } from "svelte/reactivity";
  import { handleText } from "./details.ts";
  import { siteOf } from "./format.ts";
  import Icon from "./Icon.svelte";
  import type { IconName } from "./icons/icons.ts";
  import { cleanText } from "./markdown.ts";
  import { changeChips, errorMessage, errorPlace, errorText, movedText, moveText, skipText } from "./rule-text.ts";
  import type { BookmarkRow, ManagerSource } from "./source.ts";
  import { suggestNoteText } from "./trigger-text.ts";

  interface Props {
    source: ManagerSource;
    run: TestRun;
    stale: string | undefined;
    applying: boolean;
    applied: string | undefined;
    oncancel(): void;
  }

  let { source, run, stale, applying, applied, oncancel }: Props = $props();
  const uid = $props.id();

  const PAGE = 100;
  const number = new Intl.NumberFormat();
  const counted = (count: number, one: string, many: string) => `${number.format(count)} ${count === 1 ? one : many}`;

  type Tab = "changes" | "errors" | "log";
  const TABS: { tab: Tab; label: string }[] = [
    { tab: "changes", label: "Changes" },
    { tab: "errors", label: "Errors" },
    { tab: "log", label: "Log" },
  ];
  let chosen = $state<Tab>();
  let shown = $state(PAGE);
  const rows = new SvelteMap<string, BookmarkRow | null>();
  // A plain Set: the effect that reads rows must not rerun when it changes.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const requested = new Set<string>();

  const wouldChange = $derived(run.changed.length - run.skipped);
  const sameError = $derived.by(() => {
    const [first] = run.errors;
    if (first?.error === undefined || run.errors.length !== run.done || run.done < 2) return undefined;
    return run.errors.every((item) => item.error?.kind === first.error?.kind && item.error?.message === first.error?.message) ? first.error : undefined;
  });
  const tab = $derived<Tab>(chosen ?? (run.changed.length === 0 && run.errors.length > 0 ? "errors" : "changes"));
  const counts = $derived<Record<Tab, number>>({ changes: run.changed.length, errors: run.errors.length, log: run.logs.length });

  const logRows = $derived.by(() => {
    const grouped: { id: string; lines: { level: RuleLogLine["level"]; text: string }[] }[] = [];
    for (const line of run.logs) {
      const last = grouped.at(-1);
      if (last?.id === line.id) last.lines.push(line);
      else grouped.push({ id: line.id, lines: [line] });
    }
    return grouped;
  });
  const items = $derived(tab === "changes" ? run.changed : tab === "errors" ? run.errors : []);
  const total = $derived(tab === "log" ? logRows.length : items.length);

  const ended = $derived.by(() => {
    if (run.state === "failed") return "Couldn't test the rule";
    if (run.state !== "stopped" || run.stop === undefined) return undefined;
    const of = run.ids === undefined ? "" : ` after ${number.format(run.done)} of ${counted(run.ids.length, "bookmark", "bookmarks")}`;
    return run.stop.reason === "canceled" ? `Canceled${of}` : run.stop.message;
  });

  const headline = $derived.by(() => {
    if (run.state === "running") return run.ids === undefined ? "Testing…" : `Testing… ${number.format(run.done)} of ${number.format(run.ids.length)}`;
    if (applying) return "Applying…";
    if (stale !== undefined) return stale;
    if (ended !== undefined) return ended;
    const errors = run.errors.length === 0 ? "" : `, ${counted(run.errors.length, "error", "errors")}`;
    return wouldChange === 0 ? `Nothing would change${errors}` : `${number.format(wouldChange)} would change${errors}`;
  });

  const icon = $derived<IconName>(run.state === "running" || applying ? "loader-circle" : stale !== undefined ? "circle-dashed" : run.errors.length > 0 || run.state !== "done" ? "circle-alert" : "circle-check");

  const facts = $derived.by(() => {
    if (run.state === "failed" || run.stop?.reason === "scope") return undefined;
    const checked = run.ids !== undefined && run.done < run.ids.length ? `${number.format(run.done)} of ${number.format(run.ids.length)} checked` : `${number.format(run.done)} checked`;
    const parts = [checked, `${number.format(run.unchanged)} unchanged`];
    if (stale !== undefined || ended !== undefined) parts.unshift(`${number.format(wouldChange)} would change`);
    if (run.skipped > 0) parts.push(`${number.format(run.skipped)} skipped`);
    if (run.took !== undefined) parts.push(run.took < 1000 ? `${Math.round(run.took)} ms` : `${number.format(Math.round(run.took / 1000))} s`);
    if (run.suggestNote !== undefined) parts.push(suggestNoteText(run.suggestNote, source.rules.reference.suggestRunLimit));
    return parts.join(" · ");
  });

  $effect(() => {
    const ids = (tab === "log" ? logRows.slice(0, shown) : items.slice(0, shown)).map((item) => item.id).filter((id) => !requested.has(id));
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) return;
    for (const id of wanted) requested.add(id);
    source.bookmarks(wanted).then(
      (found) => wanted.forEach((id, i) => rows.set(id, found[i] ?? null)),
      (error: unknown) => {
        for (const id of wanted) requested.delete(id);
        source.report(error);
      },
    );
  });

  let tablist: HTMLDivElement | undefined = $state();

  function choose(next: Tab) {
    chosen = next;
    shown = PAGE;
  }

  function ontabkey(event: KeyboardEvent) {
    const at = TABS.findIndex((entry) => entry.tab === tab);
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = TABS[(at + step + TABS.length) % TABS.length] as (typeof TABS)[number];
    choose(next.tab);
    tablist?.querySelector<HTMLButtonElement>(`[data-tab=${next.tab}]`)?.focus();
  }

  function name(id: string): string {
    const row = rows.get(id);
    if (row === undefined) return "…";
    if (row === null) return "A removed bookmark";
    return cleanText(row.title || row.address);
  }

  function where(id: string): string | undefined {
    const row = rows.get(id);
    if (row == null) return undefined;
    const details = row.details;
    if (details?.type === "post") return handleText(details.site, details.author.handle);
    return siteOf(row.address);
  }
</script>

<section class="results" class:stale={stale !== undefined} aria-label="Test results" aria-busy={run.state === "running"}>
  <div class="head">
    <div class="headline" role="status">
      <span class="mark" class:bad={icon === "circle-alert"}><Icon name={icon} size={16} /></span>
      <strong>{headline}</strong>
      {#if run.state === "running" || applying}
        <button class="btn sm" type="button" onclick={oncancel}>Cancel</button>
      {/if}
    </div>
    {#if run.state === "running"}
      <progress max={run.ids?.length ?? 1} value={run.ids === undefined ? undefined : run.done} aria-label="Test progress"></progress>
    {:else if facts !== undefined}
      <p class="facts">{facts}</p>
    {/if}
    {#if sameError !== undefined}
      <p class="same">The rule failed on every bookmark. <code>{cleanText(errorText(sameError))}</code></p>
    {/if}
    {#if run.moved > 0}
      <p class="moved">{movedText(run.moved, "present")}.</p>
    {/if}
    {#if applied}
      <p class="applied" role="status">{applied}</p>
    {/if}
  </div>

  {#if run.state !== "running" || run.done > 0}
    <div class="tabs" role="tablist" aria-label="Show" bind:this={tablist}>
      {#each TABS as entry (entry.tab)}
        <button
          type="button"
          role="tab"
          data-tab={entry.tab}
          id={`${uid}-${entry.tab}`}
          aria-selected={tab === entry.tab}
          aria-controls={`${uid}-panel`}
          tabindex={tab === entry.tab ? 0 : -1}
          class:bad={entry.tab === "errors" && counts.errors > 0}
          onclick={() => choose(entry.tab)}
          onkeydown={ontabkey}>{entry.label} <span class="count" class:zero={counts[entry.tab] === 0}>{number.format(counts[entry.tab])}</span></button
        >
      {/each}
    </div>
    <div class="panel" role="tabpanel" tabindex="0" id={`${uid}-panel`} aria-labelledby={`${uid}-${tab}`}>
      {#if total === 0}
        <p class="foot">{tab === "changes" ? "No changes." : tab === "errors" ? "No errors." : "Nothing logged."}</p>
      {:else if tab === "log"}
        <ol class="items" aria-label="Log">
          {#each logRows.slice(0, shown) as group, i (i)}
            <li>
              <span class="name" dir="auto">{name(group.id)}</span>
              {#if where(group.id)}<span class="where" dir="auto">{where(group.id)}</span>{/if}
              {#each group.lines as line, j (j)}<code class={`line level-${line.level}`} dir="auto">{cleanText(line.text)}</code>{/each}
            </li>
          {/each}
        </ol>
      {:else}
        <ul class="items" aria-label={tab === "changes" ? "Changes" : "Errors"}>
          {#each items.slice(0, shown) as entry (entry.id)}
            {@const row = rows.get(entry.id)}
            <li class:skip={entry.skipped !== undefined}>
              <span class="name" dir="auto">{name(entry.id)}</span>
              {#if entry.error}
                <span class="where" dir="auto">{[where(entry.id), errorPlace(entry.error)].filter((part) => part !== undefined).join(" · ")}</span>
                <code class="line level-error" dir="auto">{cleanText(errorMessage(entry.error))}</code>
              {:else if entry.changes}
                {@const chips = changeChips(entry.changes, row)}
                {#if where(entry.id)}<span class="where" dir="auto">{where(entry.id)}</span>{/if}
                <div class="chips">
                  {#each chips.adds as label, i (i)}<span class="chip add" dir="auto"><Icon name="plus" size={12} /><span class="visually-hidden">Add&#32;</span>{cleanText(label)}</span>{/each}
                  {#each chips.removes as label, i (i)}<span class="chip removes" dir="auto"><span class="visually-hidden">Take away&#32;</span><s>{cleanText(label)}</s></span>{/each}
                  {#each chips.phrases as phrase, i (i)}<span class="phrase" dir="auto">{cleanText(phrase)}</span>{/each}
                  {#if chips.already.length > 0}<span class="note" dir="auto">already tagged {cleanText(chips.already.join(", "))}</span>{/if}
                </div>
                {#if entry.moves}<p class="moves" dir="auto">{moveText(entry.moves)}</p>{/if}
                {#if entry.skipped}<p class="skipped">{skipText(entry.skipped, entry.changes)}</p>{/if}
              {/if}
              {#each entry.logs as line, i (i)}<code class={`line logged level-${line.level}`} dir="auto">{cleanText(line.text)}</code>{/each}
            </li>
          {/each}
        </ul>
      {/if}
      {#if total > shown}
        <button type="button" class="btn sm more" onclick={() => (shown += PAGE)}>Show {number.format(Math.min(PAGE, total - shown))} more</button>
      {/if}
      {#if total > 0 && tab === "log"}
        <p class="foot">console.log lines, one bookmark each. Showing {number.format(Math.min(shown, total))} of {number.format(total)}.</p>
      {:else if run.state !== "running"}
        <p class="foot">
          {#if tab === "changes" && run.unchanged > 0}{`${number.format(run.unchanged)} unchanged · `}{/if}Nothing is written until you apply.{#if run.errors.length > 0}
            Apply skips bookmarks with errors.{/if}
        </p>
      {/if}
    </div>
  {/if}
</section>

<style>
  .results {
    display: flex;
    flex-direction: column;
    min-height: 0;
  }

  .head {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 14px var(--s4) 12px;
  }

  .headline {
    display: flex;
    align-items: center;
    gap: var(--s2);
    min-height: 26px;
  }

  .headline strong {
    flex: 1;
    min-width: 0;
    font-weight: 650;
    font-variant-numeric: tabular-nums;
  }

  .mark {
    display: inline-flex;
    flex: none;
    color: var(--accent);
  }

  .mark.bad {
    color: var(--danger);
  }

  .stale .headline strong,
  .stale .mark {
    color: var(--muted);
  }

  .stale .tabs,
  .stale .panel {
    opacity: 0.6;
  }

  progress {
    width: 100%;
    height: 4px;
    accent-color: var(--accent-strong);
  }

  .facts,
  .same,
  .moved,
  .applied {
    margin: 0;
    padding-left: 24px;
    font-size: var(--fs-sm);
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
  }

  .same,
  .applied {
    color: var(--text);
  }

  .moved {
    color: var(--warn);
    font-weight: 600;
  }

  .tabs {
    display: flex;
    flex: none;
    gap: var(--s1);
    padding: 0 var(--s2);
    border-bottom: 1px solid var(--line);
  }

  .tabs button {
    display: inline-flex;
    gap: 6px;
    padding: 8px 10px 9px;
    border: none;
    border-bottom: 2px solid transparent;
    background: transparent;
    color: var(--text2);
    font: inherit;
    font-size: var(--fs-md);
    cursor: pointer;
  }

  .tabs button[aria-selected="true"] {
    color: var(--text);
    border-bottom-color: var(--accent);
    font-weight: 600;
  }

  .tabs button:focus-visible {
    outline: var(--focus);
    outline-offset: -2px;
  }

  .count {
    color: var(--text2);
    font-weight: 400;
    font-variant-numeric: tabular-nums;
  }

  .count.zero {
    color: var(--muted);
  }

  .tabs .bad .count {
    color: var(--danger);
    font-weight: 600;
  }

  .panel {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
  }

  .panel:focus-visible {
    outline: var(--focus);
    outline-offset: -2px;
  }

  ul,
  ol {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .items > li {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 11px var(--s4);
    border-bottom: 1px solid var(--line);
  }

  .name {
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  .where {
    color: var(--muted);
    font-size: var(--fs-sm);
    overflow-wrap: anywhere;
  }

  .chips {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px 6px;
    margin-top: 4px;
  }

  .chips .chip {
    height: 22px;
    font-size: var(--fs-sm);
    white-space: normal;
  }

  .removes {
    color: var(--muted);
  }

  .phrase {
    font-size: var(--fs-sm);
    overflow-wrap: anywhere;
  }

  .note {
    color: var(--muted);
    font-size: var(--fs-sm);
  }

  .skip .chips {
    opacity: 0.6;
    text-decoration: line-through;
  }

  .moves,
  .skipped {
    margin: 0;
    font-size: var(--fs-sm);
    overflow-wrap: anywhere;
  }

  .moves {
    color: var(--warn);
    font-weight: 600;
  }

  code.line {
    display: block;
    margin-top: 2px;
    color: var(--text2);
    font-family: var(--mono);
    font-variant-ligatures: none;
    font-size: var(--fs-sm);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    unicode-bidi: isolate;
  }

  code.logged {
    color: var(--muted);
  }

  .level-warn {
    color: var(--warn) !important;
  }

  .level-error {
    color: var(--danger) !important;
  }

  .same code {
    font-family: var(--mono);
    font-variant-ligatures: none;
    color: var(--danger);
  }

  .more {
    margin: 10px var(--s4) 0;
  }

  .foot {
    margin: 0;
    padding: 12px var(--s4);
    color: var(--muted);
    font-size: var(--fs-sm);
  }
</style>
