<script lang="ts" module>
  import type { Page } from "./view.ts";

  export type Tool = { history: { bookmark: string | undefined } } | { rules: { rule: string | undefined } } | { page: Exclude<Page, "removed"> };
</script>

<script lang="ts">
  import { siteOf } from "./format.ts";
  import History from "./History.svelte";
  import Icon from "./Icon.svelte";
  import type { Importer } from "./importer.svelte.ts";
  import { followLink } from "./link.ts";
  import Settings from "./Settings.svelte";
  import SiteIcon from "./SiteIcon.svelte";
  import type { SettingsSection } from "./settings.ts";
  import type { ApplyResult, BookmarkRow, CollectionRow, LibraryCounts, ListedView, ManagerSource, RunScope, SavedSearch, TestedRun, UndoResult } from "./source.ts";
  import TagsView from "./TagsView.svelte";
  import TitleBar from "./TitleBar.svelte";
  import { viewSearch } from "./view.ts";

  interface Props {
    source: ManagerSource;
    tool: Tool;
    /** The bookmark the history shows the changes of: `undefined` until it is read, `null` once removed. */
    historyRow: BookmarkRow | null | undefined;
    historyIcon: string | undefined;
    counts: LibraryCounts | undefined;
    collections: CollectionRow[];
    saved: SavedSearch[];
    savedCounts: Map<string, number>;
    version: number;
    runs: number;
    building: boolean;
    onhistory(bookmark: string | undefined): void;
    bookmarkHref?: string | undefined;
    onbookmark?(): void;
    onrules(rule: string | undefined, mode?: "push" | "replace"): void;
    section: SettingsSection;
    sectionHref(section: SettingsSection): string;
    onsection(section: SettingsSection): void;
    all: { href: string; open(): void };
    broken: { href: string; open(): void };
    onkeys(): void;
    onrulename(name: string | undefined): void;
    onapply(rule: string, name: string, tested: TestedRun, job: string): Promise<ApplyResult | undefined>;
    running: boolean;
    onguard(check: () => boolean, testing: () => boolean): () => void;
    onrun(rule: string, name: string, scope: RunScope, total: number | undefined): void;
    onundo(group: string, redo: boolean): Promise<UndoResult | undefined>;
    importer: Importer;
    ontag(tag: string): void;
    taghref(tag: string): string;
    onopen(view: ListedView): void;
    oncopylist(view: ListedView, anchor: HTMLElement): void;
    announce(text: string): void;
  }

  let { source, tool, historyRow, historyIcon, counts, collections, saved, savedCounts, version, runs, building, onhistory, bookmarkHref, onbookmark, onrules, section, sectionHref, onsection, all, broken, onkeys, onrulename, onapply, running, onguard, onrun, onundo, importer, ontag, taghref, onopen, oncopylist, announce }: Props = $props();

  const number = new Intl.NumberFormat();
</script>

<div class="content">
  {#if "page" in tool && tool.page === "settings"}
    <Settings
      settings={source.settings}
      transfer={source.transfer}
      links={source.links}
      subscribe={(listener) => source.subscribe(listener)}
      {broken}
      {section}
      href={sectionHref}
      {onsection}
      {collections}
      {counts}
      {building}
      {importer}
      onundo={(group) => onundo(group, false)}
      {all}
      {onkeys}
      report={source.report}
    />
  {:else if "page" in tool}
    <TagsView {source} {counts} {ontag} {taghref} {onopen} {oncopylist} {announce} />
  {:else if "rules" in tool}
    {#await import("./Rules.svelte")}
      <TitleBar title="Rules" />
      <p class="empty state-block">Loading…</p>
    {:then { default: Rules }}
      <Rules
        {source}
        rule={tool.rules.rule}
        {counts}
        {collections}
        {saved}
        {savedCounts}
        version={version + runs}
        onopen={onrules}
        onname={onrulename}
        {onapply}
        {running}
        {onguard}
        {onrun}
        onundo={(group: string) => void onundo(group, false)}
        {announce}
      />
    {:catch}
      <TitleBar title="Rules" />
      <p class="empty state-block">Couldn't load the rules.</p>
    {/await}
  {:else}
    {@const bookmark = tool.history.bookmark}
    {@const all = location.pathname + viewSearch({ history: { bookmark: undefined } })}
    <TitleBar title="History">
      {#snippet before()}
        {#if bookmarkHref !== undefined}
          <a class="btn sm icon quiet back" href={bookmarkHref} aria-label="Back" title="Back" onclick={(event) => followLink(event, () => onbookmark?.())}><Icon name="arrow-left" /></a>
        {/if}
      {/snippet}
      {#snippet after()}
        {#if bookmark !== undefined && historyRow !== undefined}
          {@const name = historyRow === null ? "a removed bookmark" : historyRow.title || historyRow.address}
          <span class="of">of</span>
          <span class="token">
            {#if historyRow !== null}<SiteIcon src={historyIcon} site={siteOf(historyRow.address)} />{/if}
            <span class="name" title={name}>{name}</span>
            <a class="clear" href={all} aria-label="Show every change" title="Show every change" onclick={(event) => followLink(event, () => onhistory(undefined))}><Icon name="x" size={13} /></a>
          </span>
        {/if}
      {/snippet}
      {#snippet side()}
        {#if bookmark !== undefined}
          <a class="all" href={all} onclick={(event) => followLink(event, () => onhistory(undefined))}>All changes</a>
        {:else}
          Keeps {number.format(source.settings.about.historyDays)} days
        {/if}
      {/snippet}
    </TitleBar>
    <div class="history">
      <History {source} {bookmark} {version} {onundo} />
    </div>
  {/if}
</div>

<style>
  .content {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
    min-width: 0;
  }

  .empty {
    margin: 0;
    color: var(--text2);
  }

  .of {
    flex: none;
    color: var(--muted);
    font-size: 18px;
  }

  .token {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    box-sizing: border-box;
    height: 26px;
    min-width: 0;
    max-width: 420px;
    padding: 0 2px 0 8px;
    border-radius: var(--r-sm);
    background: var(--chip);
    color: var(--chip-text);
    font-weight: 500;
  }

  .token .name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .clear {
    display: grid;
    flex: none;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: var(--r-xs);
    color: var(--muted);
  }

  .clear:hover {
    background: var(--hover);
    color: var(--text);
  }

  .clear:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  @media (forced-colors: active) {
    .token {
      border: 1px solid CanvasText;
    }
  }

  .all {
    color: var(--accent);
    font-size: var(--fs-md);
  }

  .history {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
    overflow-y: auto;
    padding-bottom: var(--toast-room);
    scroll-padding-bottom: var(--toast-room);
  }
</style>
