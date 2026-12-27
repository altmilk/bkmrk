<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import { SvelteMap } from "svelte/reactivity";
  import { repeatedClick } from "./clicks.ts";
  import { historyDays } from "./dates.ts";
  import { describe, undoText } from "./describe.ts";
  import { siteOf } from "./format.ts";
  import Icon from "./Icon.svelte";
  import type { IconName } from "./icons/icons.ts";
  import { ImageCache } from "./images.ts";
  import { getKeyboard } from "./keyboard.svelte.ts";
  import SiteIcon from "./SiteIcon.svelte";
  import type { HistoryChange, HistoryGroup, HistoryValue, ManagerSource, UndoResult } from "./source.ts";
  import StateBlock from "./StateBlock.svelte";

  interface Props {
    source: ManagerSource;
    bookmark: string | undefined;
    version: number;
    onundo(group: string, redo: boolean): Promise<UndoResult | undefined>;
  }

  let { source, bookmark, version, onundo }: Props = $props();

  const PAGE = 50;
  const CHANGES_FIRST = 50;
  const CHANGES_MORE = 500;
  const CHANGES_PAGE = 200;
  const number = new Intl.NumberFormat();
  const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  const dayClock = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const yearClock = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const full = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

  let groups = $state.raw<HistoryGroup[]>([]);
  let more = $state(false);
  let kept = $state.raw<{ days: number; dropped?: "rule" | "user" }>();
  let loaded = $state(false);
  let failed = $state(false);
  let working = $state<string>();
  let now = $state(Date.now());
  let list: HTMLOListElement | undefined = $state();
  const expanded = new SvelteMap<string, { changes: HistoryChange[]; total: number; reading?: true } | "loading" | "failed">();
  // Why each group's last undo or redo reverted nothing. Any write can change that, so a write clears it.
  const stuck = new SvelteMap<string, string>();
  let reads = 0;
  const icons = new ImageCache(
    (ids) => source.images(ids),
    (error) => source.report(error),
  );
  onDestroy(() => icons.destroy());

  $effect(() => {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a set local to one run of the effect
    const ids = new Set<string>();
    for (const open of expanded.values()) if (typeof open === "object") for (const change of open.changes) if (change.kind === "bookmark") ids.add(change.id);
    icons.want([...ids], false);
  });

  async function refresh(wanted: string | undefined, limit: number) {
    const seq = ++reads;
    try {
      const page = await source.history({ limit, ...(wanted !== undefined && { bookmark: wanted }) });
      if (seq !== reads) return;
      now = Date.now();
      groups = page.groups;
      more = page.more;
      kept = page.kept;
      loaded = true;
      failed = false;
    } catch (error) {
      if (seq !== reads) return;
      source.report(error);
      failed = true;
    }
  }

  async function older() {
    const last = groups.at(-1);
    if (last === undefined) return;
    const seq = ++reads;
    try {
      const page = await source.history({ before: last.last, limit: PAGE, ...(bookmark !== undefined && { bookmark }) });
      if (seq !== reads) return;
      groups = [...groups, ...page.groups];
      more = page.more;
      kept = page.kept;
    } catch (error) {
      if (seq === reads) source.report(error);
    }
  }

  let shownFor: string | undefined | null = null;

  $effect(() => {
    void version;
    const wanted = bookmark;
    untrack(() => {
      stuck.clear();
      if (wanted !== shownFor) {
        shownFor = wanted;
        expanded.clear();
        groups = [];
        loaded = false;
      }
      void refresh(wanted, Math.max(PAGE, groups.length));
    });
  });

  async function readChanges(group: HistoryGroup, more = false) {
    const current = expanded.get(group.id);
    const shown = typeof current === "object" ? current.changes : [];
    if (typeof current !== "object") expanded.set(group.id, "loading");
    else if (current.reading) return;
    else expanded.set(group.id, { ...current, reading: true });
    try {
      const added: HistoryChange[] = [];
      const wanted = more ? CHANGES_MORE : CHANGES_FIRST;
      let total: number;
      do {
        const page = await source.historyChanges(group.id, shown.length + added.length, Math.min(CHANGES_PAGE, wanted - added.length));
        if (!expanded.has(group.id)) return;
        added.push(...page.changes);
        total = page.total;
        if (page.changes.length === 0) break;
      } while (added.length < wanted && shown.length + added.length < total);
      expanded.set(group.id, { changes: shown.concat(added), total });
    } catch (error) {
      source.report(error);
      if (expanded.has(group.id)) expanded.set(group.id, "failed");
    }
  }

  function toggle(group: HistoryGroup) {
    if (expanded.has(group.id)) expanded.delete(group.id);
    else void readChanges(group);
  }

  // The group whose Undo or Redo had focus when it ran. The button can go or turn disabled with the outcome, which would
  // drop focus to the page.
  let keep: string | undefined;

  $effect(() => {
    void groups;
    void working;
    void stuck.size;
    untrack(holdFocus);
  });

  function holdFocus() {
    if (keep === undefined || list === undefined) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const item = [...list.querySelectorAll<HTMLElement>(":scope > li")].find((element) => element.dataset.group === keep);
    if (item === undefined) return;
    (item.querySelector<HTMLElement>(".act button:not(:disabled)") ?? item.querySelector<HTMLElement>(".expand"))?.focus();
  }

  function release(event: Event) {
    if (keep === undefined) return;
    if (event.type === "focusin" && (event.target as Element).closest<HTMLElement>("li.group")?.dataset.group === keep) return;
    keep = undefined;
  }

  async function run(group: HistoryGroup, redo: boolean, button: HTMLElement) {
    if (working !== undefined) return;
    if (document.activeElement === button) keep = group.id;
    working = group.id;
    try {
      const result = await onundo(group.id, redo);
      if ((result?.status === "done" && result.group === null) || result?.status === "expired" || result?.status === "dropped") stuck.set(group.id, undoText(result, redo));
    } finally {
      working = undefined;
      holdFocus();
    }
  }

  function who(group: HistoryGroup): string {
    return group.who.type === "user" ? "You" : group.who.name;
  }

  function expanders(): HTMLElement[] {
    return list === undefined ? [] : [...list.querySelectorAll<HTMLElement>(":scope > li > .row > .expand")];
  }

  function onkeydown(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    if (!target.classList.contains("expand")) return;
    const buttons = expanders();
    const index = buttons.indexOf(target);
    const next = { ArrowDown: buttons[index + 1], ArrowUp: buttons[index - 1], Home: buttons[0], End: buttons.at(-1) }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    next.focus();
  }

  function step(by: number) {
    const buttons = expanders();
    const at = buttons.indexOf(document.activeElement as HTMLElement);
    const next = at < 0 ? buttons[0] : buttons[Math.min(buttons.length - 1, Math.max(0, at + by))];
    next?.focus();
    next?.scrollIntoView({ block: "nearest" });
  }

  const keyboard = getKeyboard();
  $effect(() => keyboard?.add({ next: () => step(1), previous: () => step(-1) }));

  const dayOf = $derived(historyDays(now));

  function whenText(time: number, recent: boolean): string {
    if (recent) return clock.format(time);
    return new Date(time).getFullYear() === new Date(now).getFullYear() ? dayClock.format(time) : yearClock.format(time);
  }

  const FIELDS: Record<string, string> = { title: "Title", address: "Address", notes: "Notes", name: "Name", code: "Code", enabled: "Enabled", trigger: "Trigger" };

  function value(field: string, shown: HistoryValue | undefined): string {
    if (shown === null || shown === undefined) return field === "parent" ? "the top level" : "nothing";
    if (typeof shown === "boolean") return shown ? "on" : "off";
    return shown === "" ? "nothing" : `“${shown}”`;
  }

  const TEXT = { saved: "Page text saved", removed: "Page text removed", erased: "Page text saved, since erased" } as const;

  const tagList = (tags: string[]) => tags.map((tag) => `“${tag}”`).join(", ");

  const DROPPED = { rule: "Older rule runs were dropped to save space.", user: "Older changes were dropped to save space." } as const;

  const KIND_ICONS: Record<Exclude<HistoryChange["kind"], "bookmark">, IconName> = { collection: "folder", rule: "zap", filter: "search" };

  function parts(change: HistoryChange): string[] {
    const { kind, type } = change;
    if (type === "create") return [kind === "bookmark" ? "Saved" : "Created"];
    if (type === "delete") return [kind === "bookmark" ? "Removed" : "Deleted"];
    if (type === "restore") return ["Restored"];
    const phrases: string[] = [];
    for (const { field, from, to, text } of change.fields) {
      if (field === "text") phrases.push(TEXT[text ?? "saved"]);
      else if (field === "archived") phrases.push(to === true ? "Archived" : "Unarchived");
      else if (field === "starred") phrases.push(to === true ? "Starred" : "Unstarred");
      else if (field === "parent") phrases.push(from === undefined ? `Moved to ${value(field, to)}` : `Moved from ${value(field, from)} to ${value(field, to)}`);
      else {
        const label = FIELDS[field] ?? field;
        phrases.push(from === undefined ? `${label} set to ${value(field, to)}` : `${label}: ${value(field, from)} → ${value(field, to)}`);
      }
    }
    for (const { field, values } of change.added) phrases.push(field === "tags" ? `Tagged ${tagList(values)}` : `Added to ${values.join(", ")}`);
    for (const { field, values } of change.removed) phrases.push(field === "tags" ? `Untagged ${tagList(values)}` : `Removed from ${values.join(", ")}`);
    return phrases;
  }

  const complete = $derived(bookmark !== undefined && loaded && !more && ["save", "import"].includes(groups.at(-1)?.action.type ?? ""));
</script>

<svelte:document onfocusin={release} onpointerdown={release} />

{#if failed && !loaded}
  <StateBlock title="Couldn't load the history">
    <button type="button" class="btn" onclick={() => void refresh(bookmark, PAGE)}>Retry</button>
  </StateBlock>
{:else if !loaded}
  <p class="note">Loading…</p>
{:else if groups.length === 0}
  <StateBlock icon="history" title={bookmark === undefined ? "No changes yet" : "No changes to this bookmark"} />
{:else}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <ol class="groups" aria-label="Changes, newest first" bind:this={list} {onkeydown}>
    {#each groups as group, index (group.id)}
      {@const open = expanded.get(group.id)}
      {@const day = dayOf(group.time)}
      {@const undone = group.undone && group.depth === 0}
      {@const prefix = group.depth === 0 ? undefined : group.depth % 2 === 1 ? "Undid" : "Redid"}
      <li class="group" class:undone data-group={group.id}>
        {#if index === 0 || dayOf(groups[index - 1]?.time ?? 0).label !== day.label}
          <h3 class="day">{day.label}</h3>
        {/if}
        <div class="row">
          <button type="button" class="expand" aria-expanded={open !== undefined} aria-controls={`changes-${group.id}`} onclick={() => toggle(group)}>
            <span class="chev"><Icon name={open === undefined ? "chevron-right" : "chevron-down"} size={14} /></span>
            <span class="text">
              <span class="summary">{#if prefix}<span class="prefix">{prefix}:</span>{/if}{(prefix === undefined ? "" : " ") + describe(group.action)}</span>
              <span class="meta"
                ><time datetime={new Date(group.time).toISOString()} title={full.format(group.time)}>{whenText(group.time, day.recent)}</time> · <span class="who"
                  ><Icon name={group.who.type === "user" ? "user" : "zap"} size={12} />{who(group)}</span
                > · {number.format(group.changes)} {group.changes === 1 ? "change" : "changes"}</span
              >
            </span>
          </button>
          {#if undone || group.offer !== null}
            <span class="act">
              {#if undone}<span class="badge">Undone</span>{/if}
              {#if group.offer !== null}
                {@const redo = group.offer === "redo"}
                <button
                  type="button"
                  class="btn sm"
                  aria-disabled={working === group.id || undefined}
                  disabled={stuck.has(group.id)}
                  title={stuck.get(group.id)}
                  aria-label={`${redo ? "Redo" : "Undo"}: ${prefix === undefined ? "" : `${prefix}: `}${describe(group.action)}`}
                  onclick={(event) => {
                    // A double click's second press would undo or redo a second time.
                    if (!repeatedClick(event)) void run(group, redo, event.currentTarget);
                  }}><Icon name={redo ? "redo-2" : "undo-2"} size={13} />{redo ? "Redo" : "Undo"}</button
                >
              {/if}
            </span>
          {/if}
        </div>
        {#if stuck.has(group.id)}
          <p class="stuck"><Icon name="triangle-alert" size={13} />{stuck.get(group.id)}</p>
        {/if}
        {#if open !== undefined}
          <div class="changes" id={`changes-${group.id}`}>
            {#if open === "loading"}
              <p class="note">Loading…</p>
            {:else if open === "failed"}
              <p class="note">Couldn't load the changes.</p>
            {:else}
              <ul aria-label="What changed">
                {#each open.changes as change, i (i)}
                  <li>
                    {#if change.id !== bookmark || open.total > 1}
                      {#if change.kind === "bookmark"}
                        <SiteIcon src={icons.urls.get(change.id)?.icon} site={siteOf(change.address ?? "")} />
                      {:else}
                        <span class="kind"><Icon name={KIND_ICONS[change.kind]} size={14} /></span>
                      {/if}
                      <span class="name">{change.name || "Untitled"}</span>
                    {/if}
                    <span class="what">{parts(change).join("; ")}</span>
                  </li>
                {/each}
              </ul>
              {#if open.changes.length < open.total}
                {@const rest = open.total - open.changes.length}
                <button type="button" class="btn sm more" disabled={open.reading} onclick={() => void readChanges(group, true)}
                  >{rest > CHANGES_MORE ? `Show ${number.format(CHANGES_MORE)} more of ${number.format(open.total)}` : `Show all ${number.format(open.total)}`}</button
                >
              {/if}
            {/if}
          </div>
        {/if}
      </li>
    {/each}
  </ol>
  {#if more}
    <div class="foot"><button type="button" class="btn sm" onclick={older}>Show older</button></div>
  {:else if complete}
    <p class="foot">That is everything since it was saved.</p>
  {/if}
{/if}
{#if loaded && !more && kept?.dropped !== undefined}
  <p class="foot kept">{DROPPED[kept.dropped]}</p>
{/if}

<style>
  .note {
    margin: 0;
    padding: 2rem 20px;
    color: var(--muted);
  }

  .changes .note {
    padding: 2px 0;
  }

  ol,
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .group {
    border-bottom: 1px solid var(--line);
  }

  .day {
    display: flex;
    align-items: flex-end;
    box-sizing: border-box;
    height: 28px;
    margin: 0;
    padding: 0 20px 5px;
    border-bottom: 1px solid var(--line);
    color: var(--muted);
    font-size: var(--fs-xs);
    font-weight: 600;
    letter-spacing: 0.02em;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 16px 0 0;
  }

  .expand {
    display: flex;
    flex: 1;
    align-items: flex-start;
    gap: 8px;
    min-width: 0;
    padding: 9px 8px 9px 14px;
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: start;
    cursor: pointer;
  }

  .row:hover {
    background: var(--hover);
  }

  .expand:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  .chev {
    display: grid;
    flex: none;
    place-items: center;
    width: 20px;
    height: 20px;
    color: var(--muted);
  }

  .text {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }

  .summary {
    font-weight: 500;
    overflow-wrap: anywhere;
  }

  .prefix {
    color: var(--muted);
    font-weight: 400;
  }

  .undone .summary {
    color: var(--muted);
    text-decoration: line-through;
    text-decoration-color: var(--ctl);
  }

  .meta {
    color: var(--muted);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
    word-spacing: 2px;
  }

  .who {
    color: var(--text2);
    word-spacing: normal;
  }

  .who :global(svg) {
    margin-right: 4px;
    vertical-align: -2px;
  }

  .act {
    display: flex;
    flex: none;
    align-items: center;
    gap: 8px;
  }

  .stuck {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: -6px 0 0;
    padding: 0 16px 9px 42px;
    color: var(--warn);
    font-size: var(--fs-sm);
  }

  .changes {
    padding: 6px 16px 8px 42px;
    border-top: 1px solid var(--line);
    background: var(--side);
  }

  .changes li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    column-gap: 8px;
    min-height: 28px;
    min-width: 0;
  }

  .kind {
    display: grid;
    place-items: center;
    color: var(--muted);
  }

  .changes .name {
    font-weight: 500;
    overflow-wrap: anywhere;
  }

  .changes .what {
    color: var(--text2);
    overflow-wrap: anywhere;
  }

  .changes .more {
    margin-top: 4px;
  }

  .foot {
    display: flex;
    align-items: center;
    box-sizing: border-box;
    min-height: 44px;
    margin: 0;
    padding: 0 16px 0 42px;
    color: var(--muted);
    font-size: var(--fs-sm);
  }

  @media (forced-colors: active) {
    .expand:focus-visible {
      outline-color: Highlight;
    }
  }
</style>
