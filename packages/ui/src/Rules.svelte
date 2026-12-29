<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { repeatedClick } from "./clicks.ts";
  import Dialog from "./Dialog.svelte";
  import DrawerToggle from "./DrawerToggle.svelte";
  import Icon from "./Icon.svelte";
  import Kbd from "./Kbd.svelte";
  import { getKeyboard } from "./keyboard.svelte.ts";
  import { followLink } from "./link.ts";
  import Menu, { type MenuItem } from "./Menu.svelte";
  import RecipePicker from "./RecipePicker.svelte";
  import RuleEditor from "./RuleEditor.svelte";
  import RuleExport from "./RuleExport.svelte";
  import TitleBar from "./TitleBar.svelte";
  import type { ApplyResult, CollectionRow, DataConsent, LibraryCounts, ListedView, ManagerSource, Recipe, RuleFileContent, RuleListItem, RuleRow, RunScope, SavedSearch, SiteAccess, TestedRun } from "./source.ts";
  import { fileFacts, heldAccessDialog, lastText, runsText, shortStatus, undoableRun, viewName, weighty } from "./trigger-text.ts";
  import { viewSearch } from "./view.ts";

  interface Props {
    source: ManagerSource;
    rule: string | undefined;
    counts: LibraryCounts | undefined;
    collections: CollectionRow[];
    saved: SavedSearch[];
    savedCounts: ReadonlyMap<string, number>;
    version: number;
    onopen(rule: string | undefined, mode?: "push" | "replace"): void;
    onname(name: string | undefined): void;
    onapply(rule: string, name: string, tested: TestedRun, job: string): Promise<ApplyResult | undefined>;
    running: boolean;
    onguard(check: () => boolean, testing: () => boolean): () => void;
    onundo(group: string): void;
    onrun(rule: string, name: string, scope: RunScope, total: number | undefined): void;
    announce(text: string): void;
  }

  let { source, rule, counts, collections, saved, savedCounts, version, onopen, onname, onapply, running, onguard, onundo, onrun, announce }: Props = $props();

  const BLANK = `export default (bookmark) => {
  // Return the changes to make, such as { addTags: ["later"] }, or nothing.
};
`;
  const NAME_LENGTH = 200;
  const RUN_ASK = 15;
  const number = new Intl.NumberFormat();

  let rules = $state.raw<RuleListItem[]>();
  let complete = $state(false);
  let failed = $state(false);
  let creating = $state(false);
  let created = $state<string>();
  let added = $state<string>();
  let opened = $state.raw<RuleFileContent>();
  let exporting = $state.raw<RuleRow>();
  let returnTo: string | undefined;
  let newButton: HTMLButtonElement | undefined = $state();
  let picker: HTMLDialogElement | undefined = $state();
  let picking = $state(false);
  let access = $state<SiteAccess>();
  let consent = $state<DataConsent>();
  const siteAccess = $derived(access === undefined ? undefined : access === "rules");
  let allowing = $state<"links" | "other">();
  let more = $state.raw<{ item: RuleListItem; anchor: HTMLElement; view: ListedView; total: number | undefined; problem: string | undefined }>();
  let runAsk = $state.raw<{ item: RuleListItem; view: ListedView; total: number }>();
  let deleting = $state.raw<RuleListItem>();
  let switching = $state(false);
  let switcher = $state.raw<HTMLElement>();
  let now = $state(Date.now());
  let reads = 0;
  const keyboard = getKeyboard();

  const names = $derived({ collections, saved });
  const onCount = $derived(rules?.filter((item) => item.enabled && item.run.paused === undefined).length ?? 0);
  const openIndex = $derived(rules?.findIndex((item) => item.id === rule) ?? -1);

  $effect(() => {
    if (rule === undefined) return keyboard?.add({
        newRule: () => {
          if (!creating) picking = true;
        },
        next: () => step(1),
        previous: () => step(-1),
      });
  });

  let list: HTMLUListElement | undefined = $state();

  function step(by: number) {
    const links = [...(list?.querySelectorAll<HTMLAnchorElement>(":scope > li a.rule-link") ?? [])];
    const at = links.indexOf(document.activeElement as HTMLAnchorElement);
    const next = at < 0 ? links[0] : links[Math.min(links.length - 1, Math.max(0, at + by))];
    next?.focus();
    next?.scrollIntoView({ block: "nearest" });
  }

  async function read() {
    const seq = ++reads;
    try {
      const listed = await source.rules.list();
      if (seq !== reads) return;
      rules = listed.rules;
      complete = listed.complete;
      failed = false;
    } catch (error) {
      if (seq !== reads) return;
      source.report(error);
      failed = true;
    }
  }

  $effect(() => {
    void version;
    untrack(() => void read());
  });

  $effect(() => {
    if (rule === undefined) onname(undefined);
    else returnTo = rule;
  });

  $effect(() => {
    if (rule !== undefined || rules === undefined || returnTo === undefined) return;
    const id = returnTo;
    returnTo = undefined;
    void tick().then(() => list?.querySelector<HTMLAnchorElement>(`a.rule-link[data-rule="${CSS.escape(id)}"]`)?.focus());
  });

  $effect(() => {
    if (picking) picker?.showModal();
  });

  function readAccess() {
    if (rule === undefined) Promise.all([source.rules.siteAccess(), source.rules.consent()]).then((read) => ([access, consent] = read), source.report);
  }

  // The editor and the browser's own settings can change both.
  $effect(() => {
    if (rule === undefined) untrack(readAccess);
  });

  // The user can answer a rule's prompt after leaving its editor.
  $effect(() => {
    void version;
    untrack(() => {
      if (consent === "missing") readAccess();
    });
  });

  onMount(() => {
    const timer = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(timer);
  });

  async function closePicker() {
    // The page outside a modal dialog takes no focus until the dialog closes.
    picker?.close();
    picking = false;
    await tick();
    newButton?.focus();
  }

  function onpickerkey(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    // Closes here rather than through the dialog's `cancel`, so the manager doesn't also read this Escape.
    event.preventDefault();
    event.stopPropagation();
    void closePicker();
  }

  async function create(recipe: Recipe | undefined) {
    if (creating) return;
    creating = true;
    try {
      const id = await source.rules.create(recipe?.name ?? "Untitled rule", recipe?.code ?? BLANK, recipe?.trigger);
      picking = false;
      created = id;
      onopen(id);
    } catch (error) {
      source.report(error);
      announce("Couldn't create the rule.");
    } finally {
      creating = false;
    }
  }

  async function openFile(file: File): Promise<string | undefined> {
    try {
      const read = await source.rules.readFile(file);
      if ("problem" in read) return read.problem;
      if (picking) await closePicker();
      opened = read;
      return undefined;
    } catch (error) {
      source.report(error);
      return "Couldn't read the file.";
    }
  }

  /** Stores the rule a file holds, off and without permissions, and opens it unless the dialog closed meanwhile or the open rule keeps the page. */
  async function addFile(file: RuleFileContent): Promise<string | undefined> {
    const { name, code, trigger } = file;
    try {
      const id = await source.rules.create(name, code, trigger.type === "schedule" ? { ...trigger, view: trigger.view ?? { type: "all" } } : trigger);
      added = id;
      if (opened === file) onopen(id);
      if (rule !== id) announce(`Added “${name}” to your rules. It’s turned off`);
      return undefined;
    } catch (error) {
      source.report(error);
      return "Couldn't add the rule.";
    }
  }

  async function openExport(item: RuleListItem) {
    try {
      exporting = (await source.rules.get(item.id)) ?? undefined;
    } catch (error) {
      source.report(error);
      announce("Couldn't export the rule.");
    }
  }

  async function deleted() {
    returnTo = undefined;
    onopen(undefined, "replace");
    await tick();
    newButton?.focus();
  }

  function duplicated(id: string) {
    created = id;
    onopen(id);
  }

  /** Writes the trigger read just before, not the list's, so the switch changes nothing else. Only `resume` resumes a paused rule. */
  async function setEnabled(item: RuleListItem, enabled: boolean, resume = false) {
    switching = true;
    try {
      const found = await source.rules.get(item.id);
      if (found !== null) await source.rules.trigger(item.id, found.trigger, enabled, resume);
    } catch (error) {
      source.report(error);
      announce("Couldn't change when the rule runs.");
    } finally {
      switching = false;
      void read();
    }
  }

  function runView(item: RuleListItem): ListedView {
    return item.trigger.type === "schedule" ? item.trigger.view : { type: "all" };
  }

  async function openMore(item: RuleListItem, anchor: HTMLElement) {
    const view = runView(item);
    let total = view.type === "saved" ? savedCounts.get(view.id) : undefined;
    let problem: string | undefined;
    try {
      if (total === undefined) {
        const scope = await source.rules.scope(view);
        total = scope.ids.length;
        problem = scope.problem;
      }
    } catch (error) {
      source.report(error);
      problem = "Couldn't count the bookmarks";
    }
    more = { item, anchor, view, total, problem };
  }

  function heavy(item: RuleListItem): boolean {
    const type = item.applied?.undone ? undefined : item.applied?.action.type;
    return weighty(item.run) || type === "remove" || type === "archive";
  }

  function runNow(item: RuleListItem, view: ListedView, total: number) {
    if (total > RUN_ASK || heavy(item)) runAsk = { item, view, total };
    else onrun(item.id, item.name, { view, query: "", sort: "newest" }, total);
  }

  /** Call this in a click: the browser asks for access only then. */
  async function allowSites() {
    if (consent === "given" && (access === "links" || access === "other")) {
      allowing = access;
      return;
    }
    try {
      const read = (await source.rules.requestSiteAccess()) ? "rules" : await source.rules.siteAccess();
      consent = await source.rules.consent();
      access = read;
      if (rule === undefined && consent === "given" && (read === "links" || read === "other")) allowing = read;
    } catch (error) {
      source.report(error);
    }
  }

  async function allowHeld(): Promise<undefined> {
    try {
      access = (await source.rules.allowHeldAccess()) ? "rules" : await source.rules.siteAccess();
    } catch (error) {
      source.report(error);
    }
    return undefined;
  }

  async function duplicate(item: RuleListItem) {
    try {
      const found = await source.rules.get(item.id);
      if (found === null) return;
      duplicated(await source.rules.create(`${found.name} (copy)`.slice(0, NAME_LENGTH), found.code, found.trigger));
    } catch (error) {
      source.report(error);
      announce("Couldn't duplicate the rule.");
    }
  }

  async function remove(item: RuleListItem): Promise<string | undefined> {
    try {
      await source.rules.remove(item.id);
    } catch (error) {
      source.report(error);
      return "Couldn't delete the rule.";
    }
    void read();
    return undefined;
  }

  const moreItems = $derived.by((): MenuItem[] => {
    if (more === undefined) return [];
    const { item, view, total, problem } = more;
    const reason = problem !== undefined ? `${problem}.` : running ? "A rule is running." : undefined;
    return [
      {
        label: "Run now",
        icon: "play",
        count: total === undefined || problem !== undefined ? undefined : number.format(total),
        ...(reason !== undefined && { disabled: true, reason }),
        run: () => {
          if (total !== undefined) runNow(item, view, total);
        },
      },
      { label: "Duplicate", icon: "copy-plus", run: () => void duplicate(item) },
      { label: "Export", icon: "download", run: () => void openExport(item) },
      { label: "Delete", icon: "trash-2", danger: true, separated: true, run: () => (deleting = item) },
    ];
  });

  const address = (id: string) => location.pathname + viewSearch({ rules: { rule: id } });
</script>

<svelte:document onvisibilitychange={() => document.visibilityState === "visible" && readAccess()} />

{#snippet newButtonSnippet()}
  <button type="button" class="btn sm" bind:this={newButton} disabled={creating} {...keyboard?.hint("newRule", "New rule")} onclick={() => (picking = true)}><Icon name="plus" size={15} />New{#if rule === undefined && keyboard?.singleKeys}<Kbd keys="N" />{/if}</button>
{/snippet}

{#snippet onSwitch(item: RuleListItem)}
  <input
    type="checkbox"
    role="switch"
    aria-label={item.name}
    checked={item.enabled}
    disabled={switching}
    onclick={(event) => {
      if (repeatedClick(event)) event.preventDefault();
    }}
    onchange={(event) => void setEnabled(item, event.currentTarget.checked)}
  />
{/snippet}

{#if rule !== undefined}
  <div class="workspace">
    <aside class="column" aria-label="Rules">
      <div class="column-head">
        <DrawerToggle />
        <h2>Rules</h2>
        {@render newButtonSnippet()}
      </div>
      {#if rules !== undefined}
        <ul class="column-list">
          {#each rules as item (item.id)}
            <li class:open={item.id === rule}>
              <a class="rule-link" href={address(item.id)} aria-current={item.id === rule ? "page" : undefined} onclick={(event) => followLink(event, () => onopen(item.id))}>
                <span class="name">{item.name}</span>
                <span class="line">{shortStatus(item, now)}</span>
              </a>
              {@render onSwitch(item)}
            </li>
          {/each}
        </ul>
      {/if}
    </aside>
    <div class="pane">
      <nav class="crumb" aria-label="Rule">
        <DrawerToggle />
        <Icon name="zap" size={14} />
        <a href={location.pathname + viewSearch({ rules: { rule: undefined } })} onclick={(event) => followLink(event, () => onopen(undefined))}>Rules</a>
        <Icon name="chevron-right" size={14} />
        {#if rules !== undefined && openIndex >= 0}
          <button type="button" class="btn sm quiet" aria-haspopup="menu" aria-expanded={switcher !== undefined} onclick={(event) => (switcher = switcher === undefined ? event.currentTarget : undefined)}>
            {number.format(openIndex + 1)} of {number.format(rules.length)}
          </button>
        {/if}
      </nav>
      {#key rule}
        <RuleEditor
          {source}
          id={rule}
          {counts}
          {collections}
          {saved}
          {savedCounts}
          {version}
          focus={created === rule ? "name" : added === rule ? "test" : undefined}
          {running}
          onclose={() => onopen(undefined)}
          {onguard}
          ondeleted={deleted}
          onduplicated={duplicated}
          {onname}
          {onapply}
          {onundo}
          {announce}
        />
      {/key}
    </div>
  </div>
{:else}
  <TitleBar title="Rules">
    {#snippet side()}
      {#if rules !== undefined && rules.length > 0}<span class="counts">{number.format(rules.length)} {rules.length === 1 ? "rule" : "rules"} · {number.format(onCount)} on</span>{/if}
      {@render newButtonSnippet()}
    {/snippet}
  </TitleBar>
  <div class="rules">
    {#if failed && rules === undefined}
      <p class="note">Couldn't load the rules.</p>
    {:else if rules === undefined}
      <p class="note">Loading…</p>
    {:else if rules.length === 0}
      <div class="empty">
        <h3>No rules yet</h3>
        <p class="lead">Rules are small scripts that tag and organize your bookmarks. They can run when you save, on a schedule, or when you run them yourself.</p>
        <RecipePicker recipes={source.rules.recipes} disabled={creating} onpick={(recipe) => void create(recipe)} onfile={openFile} />
      </div>
    {:else}
      <div class="row heads" aria-hidden="true">
        <span>On</span><span>Rule</span><span>Runs</span><span>Last run</span>
      </div>
      <ul aria-label="Rules" bind:this={list}>
        {#each rules as item (item.id)}
          {@const group = item.run.paused === undefined ? undoableRun(item.run) : undefined}
          {@const last = lastText(item, now, siteAccess, complete, source.rules.reference.suggestRunLimit, consent)}
          <li class="row">
            {@render onSwitch(item)}
            <span class="rule-name">
              <a class="rule-link" data-rule={item.id} href={address(item.id)} onclick={(event) => followLink(event, () => onopen(item.id))}>{item.name}</a>
              {#if item.permissions.includes("network")}<span class="badge"><Icon name="globe" size={12} />Network</span>{/if}
            </span>
            <span class="runs">{runsText(item.trigger, names)}</span>
            <span class="last" class:warn={last.warn}>{#if item.run.paused !== undefined}<Icon name="circle-pause" size={14} />{/if}{last.text}</span>
            <span class="action">
              {#if item.run.paused !== undefined}
                <button
                  type="button"
                  class="btn sm"
                  disabled={switching}
                  onclick={(event) => {
                    if (!repeatedClick(event)) void setEnabled(item, true, true);
                  }}><Icon name="play" size={14} />Resume</button
                >
              {:else if item.permissions.includes("network") && (consent === "missing" || (consent === "given" && siteAccess === false))}
                <button
                  type="button"
                  class="btn sm"
                  title={consent === "missing" ? "Firefox needs your consent before rules can send data" : "Allow access to all sites"}
                  onclick={(event) => {
                    if (!repeatedClick(event)) void allowSites();
                  }}>Allow</button
                >
              {:else if group !== undefined}
                <button
                  type="button"
                  class="btn sm quiet"
                  onclick={(event) => {
                    if (!repeatedClick(event)) onundo(group);
                  }}><Icon name="undo-2" size={14} />Undo</button
                >
              {/if}
            </span>
            <button
              type="button"
              class="btn sm quiet icon"
              aria-label={`More for ${item.name}`}
              title="More"
              aria-haspopup="menu"
              aria-expanded={more?.item.id === item.id}
              onclick={(event) => {
                if (repeatedClick(event)) return;
                if (more?.item.id === item.id) more = undefined;
                else void openMore(item, event.currentTarget);
              }}><Icon name="ellipsis" size={16} /></button
            >
          </li>
        {/each}
      </ul>
      <p class="foot">New rules start turned off. You can undo a run in History.</p>
    {/if}
  </div>
{/if}

{#if more !== undefined}
  <Menu anchor={more.anchor} label={`${more.item.name} · runs now on ${viewName(more.view, names)}`} showLabel items={moreItems} onclose={() => (more = undefined)} />
{/if}

{#if switcher !== undefined && rules !== undefined}
  <Menu
    anchor={switcher}
    label="Rules"
    items={rules.map((item) => ({ label: item.name, key: item.id, checked: item.id === rule, run: () => onopen(item.id) }))}
    onclose={() => (switcher = undefined)}
  />
{/if}

{#if runAsk !== undefined}
  {@const ask = runAsk}
  <Dialog
    title={`Run “${ask.item.name}” on ${number.format(ask.total)} ${ask.total === 1 ? "bookmark" : "bookmarks"}?`}
    message={`${heavy(ask.item) ? "Its last run removed or archived bookmarks. " : ""}It runs on ${viewName(ask.view, names)} now. You can undo the whole run.`}
    confirm="Run now"
    danger={heavy(ask.item)}
    onsubmit={async () => {
      onrun(ask.item.id, ask.item.name, { view: ask.view, query: "", sort: "newest" }, ask.total);
      return undefined;
    }}
    onclose={() => (runAsk = undefined)}
  />
{/if}

{#if allowing !== undefined}
  <Dialog {...heldAccessDialog(allowing)} onsubmit={allowHeld} onclose={() => (allowing = undefined)} />
{/if}

{#if deleting !== undefined}
  {@const item = deleting}
  <Dialog title={`Delete “${item.name}”?`} message="Changes it already made will stay, and so will its runs in History." confirm="Delete" danger onsubmit={() => remove(item)} onclose={() => (deleting = undefined)} />
{/if}

{#if exporting !== undefined}
  <RuleExport {source} rule={exporting} {names} {announce} onclose={() => (exporting = undefined)} />
{/if}

{#if opened !== undefined}
  {@const file = opened}
  <Dialog title={`Add “${file.name}”?`} message={file.description === "" ? undefined : `The file says: “${file.description}”`} facts={fileFacts(file)} confirm="Add rule" onsubmit={() => addFile(file)} onclose={() => (opened = undefined)} />
{/if}

{#if picking}
  <dialog class="picker" bind:this={picker} aria-labelledby="new-rule-title" data-surface="recipes" onkeydown={onpickerkey} oncancel={(event) => event.preventDefault()}>
    <div class="picker-heading">
      <h2 id="new-rule-title">New rule</h2>
      <button class="btn sm quiet icon" type="button" aria-label="Cancel" title="Cancel" onclick={() => void closePicker()}><Icon name="x" size={16} /></button>
    </div>
    <RecipePicker recipes={source.rules.recipes} disabled={creating} onpick={(recipe) => void create(recipe)} onfile={openFile} />
  </dialog>
{/if}

<style>
  a:focus-visible {
    outline: var(--focus);
    outline-offset: 1px;
  }

  .counts {
    font-variant-numeric: tabular-nums;
  }

  .rules {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding-bottom: var(--toast-room);
    scroll-padding-bottom: var(--toast-room);
  }

  .note {
    margin: 0;
    padding: 2rem 20px;
    color: var(--muted);
  }

  .empty {
    max-width: 960px;
    padding: 32px;
  }

  .empty h3 {
    margin: 0 0 6px;
    font-size: var(--fs-2xl);
    font-weight: 650;
    letter-spacing: -0.01em;
  }

  .lead {
    margin: 0 0 18px;
    color: var(--text2);
    font-size: var(--fs-lg);
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .row {
    display: grid;
    grid-template-columns: 50px minmax(10rem, 1.6fr) minmax(6rem, 1fr) minmax(8rem, 1.6fr) 6.5rem 28px;
    align-items: center;
    gap: 0 var(--s3);
    min-height: 47px;
    padding: 0 var(--s4) 0 20px;
    border-bottom: 1px solid var(--line);
  }

  .heads {
    min-height: 30px;
    color: var(--text2);
    font-size: var(--fs-xs);
    font-weight: 600;
  }

  .heads span:last-child {
    grid-column: 4 / -1;
  }

  li.row:hover {
    background: var(--hover);
  }

  li.row:focus-within {
    background: var(--hover);
  }

  .rule-name {
    display: flex;
    align-items: center;
    gap: var(--s2);
    min-width: 0;
  }

  .rule-name a {
    min-width: 0;
    overflow: hidden;
    color: var(--text);
    font-weight: 600;
    text-decoration: none;
    text-overflow: ellipsis;
    white-space: nowrap;
    border-radius: var(--r-xs);
  }

  .rule-name a:hover {
    text-decoration: underline;
  }

  .badge {
    gap: 4px;
  }

  .runs,
  .last {
    min-width: 0;
    color: var(--text2);
    overflow-wrap: anywhere;
  }

  .last {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .last :global(svg) {
    flex: none;
  }

  .last.warn {
    color: var(--warn);
  }

  .action {
    display: flex;
    justify-content: flex-end;
  }

  .foot {
    margin: 0;
    padding: 18px 20px;
    color: var(--text2);
    font-size: var(--fs-md);
  }

  .workspace {
    display: grid;
    grid-template-columns: 212px minmax(0, 1fr);
    flex: 1;
    min-height: 0;
  }

  .column {
    display: flex;
    flex-direction: column;
    min-height: 0;
    border-right: 1px solid var(--line);
  }

  .column-head {
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--s2);
    height: var(--top-h);
    padding: 0 var(--s4);
  }

  .column-head h2 {
    flex: 1;
    margin: 0;
    font-size: var(--fs-lg);
    font-weight: 650;
  }

  .column-list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 0 var(--s2) var(--s4);
  }

  .column-list li {
    display: flex;
    align-items: flex-start;
    gap: var(--s2);
    padding: 7px 8px;
    border-radius: var(--r-sm);
  }

  .column-list li:hover {
    background: var(--hover);
  }

  .column-list li.open {
    background: var(--tint);
  }

  .column-list input {
    margin-top: 2px;
  }

  .column-list a {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
    color: inherit;
    text-decoration: none;
    border-radius: var(--r-xs);
  }

  .column-list .name {
    overflow: hidden;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .column-list .line {
    overflow: hidden;
    color: var(--muted);
    font-size: var(--fs-sm);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .column-list li.open .line {
    color: var(--text2);
  }

  .pane {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }

  .crumb {
    display: none;
    flex: none;
    align-items: center;
    gap: 6px;
    padding: 10px 20px 0;
    color: var(--muted);
    font-size: var(--fs-md);
  }

  .crumb a {
    color: var(--text2);
    text-decoration: none;
  }

  .crumb a:hover {
    text-decoration: underline;
  }

  @media (width < 480px) {
    .crumb a {
      display: inline-flex;
      align-items: center;
      min-height: 24px;
    }
  }

  .picker {
    width: min(880px, calc(100vw - 2rem));
    max-height: calc(100vh - 4rem);
    box-sizing: border-box;
    padding: 18px 20px 20px;
    border: 1px solid var(--line);
    border-radius: var(--r-xl);
    background: var(--raise);
    color: var(--text);
    box-shadow: var(--e3);
  }

  .picker::backdrop {
    background: var(--scrim);
  }

  .picker-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 14px;
  }

  .picker h2 {
    margin: 0;
    font-size: 17px;
    font-weight: 650;
  }

  @media (width < 1100px) {
    .workspace {
      grid-template-columns: minmax(0, 1fr);
    }

    .column {
      display: none;
    }

    .crumb {
      display: flex;
    }
  }

  @media (width < 800px) {
    .row {
      grid-template-columns: 40px minmax(0, 1fr) auto 28px;
      padding: 8px var(--s3);
    }

    .heads {
      display: none;
    }

    .runs,
    .last {
      grid-column: 2 / 3;
      font-size: var(--fs-sm);
    }
  }
</style>
