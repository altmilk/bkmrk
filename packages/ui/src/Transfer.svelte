<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { repeatedClick } from "./clicks.ts";
  import Icon from "./Icon.svelte";
  import type { Importer } from "./importer.svelte.ts";
  import Kbd from "./Kbd.svelte";
  import { getKeyboard } from "./keyboard.svelte.ts";
  import { followLink } from "./link.ts";
  import type { CollectionRow, ImportFormat, ImportJob, ImportReport, ImportSkip, LibraryCounts, TransferSource, UndoResult } from "./source.ts";
  import { treeOrder } from "./tree.ts";

  interface Props {
    transfer: TransferSource;
    importer: Importer;
    collections: CollectionRow[];
    counts: LibraryCounts | undefined;
    building: boolean;
    report(error: unknown): void;
    onundo(group: string): Promise<UndoResult | undefined>;
    all: { href: string; open(): void };
  }

  let { transfer, importer, collections, counts, building, report, onundo, all }: Props = $props();

  const keyboard = getKeyboard();
  const number = new Intl.NumberFormat();

  const FORMATS: { value: ImportFormat; label: string }[] = [
    { value: "html", label: "Bookmark file (HTML)" },
    { value: "bkmrk-json", label: "bkmrk export (JSON)" },
    { value: "raindrop-csv", label: "Raindrop (CSV)" },
    { value: "pinboard-json", label: "Pinboard (JSON)" },
    { value: "pocket-csv", label: "Pocket (CSV)" },
    { value: "pocket-html", label: "Pocket (HTML)" },
  ];

  const SKIPS: Record<ImportSkip, [one: string, many: string]> = {
    "not-web": ["not a web address", "not web addresses"],
    invalid: ["not an address", "not addresses"],
    unreadable: ["unreadable", "unreadable"],
  };

  const stage = $derived(importer.stage);
  let dragging = $state(false);
  let fileInput: HTMLInputElement | undefined = $state();
  let chooseButton: HTMLButtonElement | undefined = $state();
  let estimate = $state.raw<{ bookmarks: number; textBytes: number }>();
  let withText = $state(false);
  let exporting = $state.raw<{ format: "json" | "html"; bytes: number }>();
  let exported = $state<string>();
  let undoing = $state(false);

  const entries = $derived(treeOrder(collections));
  const planned = $derived(stage.type === "preview" ? stage.report : undefined);
  const writes = $derived(planned !== undefined && planned.add + planned.merge + planned.details + planned.collections + planned.rules + planned.searches > 0);
  const undoKeys = $derived(keyboard?.keys("undo")[0]?.join(" ").replaceAll("+", " "));
  const library = $derived(counts !== undefined && !building ? counts.all + counts.archived : estimate?.bookmarks);

  $effect(() => {
    if (stage.type === "done") untrack(() => transfer.estimate().then((found) => (estimate = found), report));
  });

  function counted(count: number, one: string, many: string): string {
    return `${number.format(count)} ${count === 1 ? one : many}`;
  }

  function listed(parts: string[]): string {
    if (parts.length <= 2) return parts.join(" and ");
    return `${parts.slice(0, -1).join(", ")}, and ${parts.at(-1)}`;
  }

  function described(report: ImportReport): string {
    const bookmarks = report.add + report.merge + report.details;
    if (bookmarks > 0) return counted(bookmarks, "bookmark", "bookmarks");
    return listed([
      ...(report.searches > 0 ? [counted(report.searches, "saved search", "saved searches")] : []),
      ...(report.rules > 0 ? [counted(report.rules, "rule", "rules")] : []),
      ...(report.collections > 0 ? [counted(report.collections, "collection", "collections")] : []),
    ]);
  }

  function created(report: ImportReport): string[] {
    return [
      ...(report.collections > 0 ? [counted(report.collections, "collection", "collections")] : []),
      ...(report.tags > 0 ? [counted(report.tags, "tag", "tags")] : []),
      ...(report.searches > 0 ? [counted(report.searches, "saved search", "saved searches")] : []),
      ...(report.rules > 0 ? [counted(report.rules, "rule", "rules")] : []),
    ];
  }

  function size(bytes: number): string {
    if (bytes < 1000) return `${number.format(bytes)} bytes`;
    if (bytes < 1_000_000) return `${number.format(Math.round(bytes / 1000))} KB`;
    return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(bytes / 1_000_000)} MB`;
  }

  function readBrowser(event: MouseEvent) {
    if (repeatedClick(event) || importer.writing) return;
    // The browser asks for its permission only during the click, so this runs before any await.
    importer.readBrowser(transfer.readBrowser());
  }

  function run(event: MouseEvent) {
    if (!repeatedClick(event)) void importer.run();
  }

  function cancel(event: MouseEvent) {
    if (!repeatedClick(event)) importer.cancel();
  }

  function chooseFile(event: MouseEvent) {
    if (!repeatedClick(event)) fileInput?.click();
  }

  function chosen(event: Event & { currentTarget: HTMLInputElement }) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (file !== undefined) void importer.read(file);
  }

  function dropped(event: DragEvent) {
    event.preventDefault();
    dragging = false;
    const file = event.dataTransfer?.files[0];
    if (file !== undefined) void importer.read(file);
  }

  function changeFormat(format: string) {
    const file = stage.type === "preview" || stage.type === "error" ? stage.file : undefined;
    if (file !== undefined) void importer.read(file, format as ImportFormat);
  }

  function changeParent(value: string) {
    importer.parent = value;
    void importer.preview();
  }

  async function undo(event: MouseEvent, group: string) {
    if (repeatedClick(event) || undoing) return;
    undoing = true;
    try {
      const result = await onundo(group);
      if (result?.status === "done" && result.group !== null) await another();
    } finally {
      undoing = false;
    }
  }

  async function another(event?: MouseEvent) {
    if (event !== undefined && repeatedClick(event)) return;
    const focused = document.activeElement;
    importer.reset();
    await tick();
    if (focused === null || focused === document.body || !focused.isConnected) chooseButton?.focus();
  }

  async function exportFile(event: MouseEvent, format: "json" | "html") {
    if (repeatedClick(event) || exporting !== undefined) return;
    exported = undefined;
    exporting = { format, bytes: 0 };
    try {
      // With no page text saved, a JSON export holds everything whether or not it asks for text.
      const result = await transfer.export(format, format === "json" && (withText || estimate?.textBytes === 0), (bytes) => {
        if (exporting !== undefined) exporting = { format, bytes };
      });
      exported = `Saved ${result.name} (${size(result.bytes)}).`;
    } catch (error) {
      report(error);
      exported = "Couldn't export.";
    } finally {
      exporting = undefined;
    }
  }

  onMount(() => {
    transfer.estimate().then((found) => (estimate = found), report);
  });

  const current = $derived(stage.type === "preview" || stage.type === "error" ? (stage.type === "preview" ? stage.job.format : stage.format) : undefined);
</script>

{#snippet fields(disabled: boolean, job: ImportJob, file: File | undefined)}
  {#if file && job.format !== "browser"}
    <label class="pick">
      <span>Format</span>
      <select value={job.format} {disabled} onchange={(event) => changeFormat(event.currentTarget.value)}>
        {#each FORMATS as format (format.value)}
          <option value={format.value}>{format.label}</option>
        {/each}
      </select>
    </label>
  {/if}
  <label class="pick">
    <span>Into</span>
    <select value={importer.parent} {disabled} onchange={(event) => changeParent(event.currentTarget.value)}>
      <option value="">Top level</option>
      {#each entries as entry (entry.collection.id)}
        <option value={entry.collection.id}>{"  ".repeat(entry.depth)}{entry.collection.name}</option>
      {/each}
    </select>
  </label>
{/snippet}

<section aria-labelledby="import-heading">
  <h4 id="import-heading" class="sub">Import</h4>

  {#if stage.type === "idle" || stage.type === "done" || stage.type === "error"}
    {#if stage.type === "done"}
      {@const done = stage.report}
      {@const bookmarks = done.add + done.merge + done.details}
      <div class="card">
        <div class="done" role="status">
          <span class="mark"><Icon name="check" size={16} /></span>
          <div>
            <p class="headline">Imported {bookmarks > 0 ? counted(done.add, "new bookmark", "new bookmarks") : described(done)}</p>
            <p class="line">
              {[
                ...(done.merge > 0 ? [`${counted(done.merge, "bookmark you already had", "bookmarks you already had")} got tags, collections, or a star.`] : []),
                ...(done.details > 0 ? [`${counted(done.details, "bookmark you already had", "bookmarks you already had")} got page details.`] : []),
                ...(bookmarks > 0 && created(done).length > 0 ? [`Created ${listed(created(done))}.`] : []),
              ].join(" ")}
            </p>
          </div>
        </div>
        <div class="foot">
          <span class="from">From {stage.name}</span>
          <div class="buttons">
            {#if stage.group !== undefined}
              {@const group = stage.group}
              <button type="button" class="btn" disabled={undoing} aria-keyshortcuts={keyboard?.hint("undo", "Undo")["aria-keyshortcuts"]} onclick={(event) => void undo(event, group)}>
                <Icon name="undo-2" size={16} />Undo{#if undoKeys}<Kbd keys={undoKeys} />{/if}
              </button>
            {/if}
            <button type="button" class="btn" onclick={(event) => void another(event)}>Import another</button>
            <a class="btn primary" href={all.href} onclick={(event) => followLink(event, all.open)}>Show in All</a>
          </div>
        </div>
      </div>
    {:else}
      <div
        class="drop"
        class:dragging
        role="group"
        aria-label="Bookmark file"
        ondragover={(event) => {
          event.preventDefault();
          dragging = true;
        }}
        ondragleave={() => (dragging = false)}
        ondrop={dropped}
      >
        <Icon name="file-up" size={22} />
        <p class="drop-title">Drop a file here</p>
        <div class="buttons">
          <button type="button" class="btn primary" onclick={readBrowser}><Icon name="download" size={16} />Import from this browser</button>
          <button type="button" class="btn" bind:this={chooseButton} onclick={chooseFile}>Choose a file</button>
        </div>
        <input class="visually-hidden" type="file" tabindex="-1" aria-hidden="true" accept=".html,.htm,.json,.csv,text/html,application/json,text/csv" bind:this={fileInput} onchange={chosen} />
        <p class="hint">Browser bookmark files, Raindrop, Pinboard, Pocket, and bkmrk exports.</p>
      </div>
      {#if stage.type === "idle" && stage.note}
        <p class="message" role="status">{stage.note}</p>
      {:else if stage.type === "error"}
        <div class="problem" role="alert">
          <p><strong>{stage.name}</strong>: {stage.message}</p>
        </div>
        {#if stage.file}
          <label class="pick standalone">
            <span>Format</span>
            <select value={current ?? ""} onchange={(event) => changeFormat(event.currentTarget.value)}>
              {#if current === undefined}<option value="" disabled>Choose a format</option>{/if}
              {#each FORMATS as format (format.value)}
                <option value={format.value}>{format.label}</option>
              {/each}
            </select>
          </label>
        {/if}
      {/if}
    {/if}
  {:else if stage.type === "reading"}
    <div class="card">
      <div class="head"><Icon name="file-text" size={16} /><strong class="name">{stage.name}</strong></div>
      <div class="body">
        <p class="message" role="status">{stage.line}</p>
      </div>
      <div class="foot">
        <span></span>
        <div class="buttons"><button class="btn" type="button" onclick={cancel}>Cancel</button></div>
      </div>
    </div>
  {:else}
    <div class="card preview" aria-busy={stage.type === "preview" && stage.report === undefined && !stage.missing}>
      <div class="head">
        <Icon name="file-text" size={16} />
        <strong class="name">{stage.name}</strong>
        {@render fields(stage.type === "importing", stage.job, stage.file)}
      </div>
      {#if stage.type === "preview"}
        {#if stage.missing}
          <div class="body"><p class="problem" role="alert">That collection no longer exists. Choose another.</p></div>
        {:else if stage.report === undefined}
          <div class="body"><p class="message" role="status">Checking against your library…</p></div>
        {:else}
          {@const plan = stage.report}
          {@const skipped = plan.skipped.reduce((sum, [, count]) => sum + count, 0)}
          {@const notWeb = plan.skipped.every(([reason]) => reason === "not-web")}
          {@const more = plan.add + plan.merge - plan.sample.length}
          <dl class="counts" aria-label="What the import does">
            <div><dt>New</dt><dd>{number.format(plan.add)}</dd></div>
            <div><dt>Updated with tags, collections, or a star</dt><dd>{number.format(plan.merge)}</dd></div>
            <div><dt>Already saved</dt><dd>{number.format(plan.unchanged)}</dd></div>
            <div><dt>{notWeb ? "Skipped, not web pages" : "Skipped"}</dt><dd>{number.format(skipped)}</dd></div>
          </dl>
          <div class="notes">
            <p class="note"><Icon name="plus" size={14} />{created(plan).length > 0 ? `Creates ${listed(created(plan))}. ` : ""}Bookmarks you already have keep their titles and notes.</p>
            {#if skipped > 0 && !notWeb}<p class="note">Skipped: {plan.skipped.map(([reason, count]) => `${number.format(count)} ${SKIPS[reason][count === 1 ? 0 : 1]}`).join(", ")}.</p>{/if}
            {#if plan.details > 0}<p class="note">{counted(plan.details, "bookmark you already have gets", "bookmarks you already have get")} only page details.</p>{/if}
            {#if plan.duplicates > 0}<p class="note">{counted(plan.duplicates, "duplicate", "duplicates")} in the file will be merged.</p>{/if}
            {#if plan.undated > 0}<p class="note">{counted(plan.undated, "bookmark has", "bookmarks have")} no saved date, so {plan.undated === 1 ? "it gets" : "they get"} today's.</p>{/if}
            {#if plan.rules > 0}<p class="note">Imported rules start turned off, without network access. They won't run on their own until you turn them on.</p>{/if}
            {#if plan.rescoped > 0}<p class="note">{counted(plan.rescoped, "rule or saved search uses", "rules or saved searches use")} a collection or saved search that isn't in the file. {plan.rescoped === 1 ? "It" : "They"} will use All bookmarks instead.</p>{/if}
            {#if plan.rescheduled > 0}<p class="note">{counted(plan.rescheduled, "rule runs", "rules run")} on a schedule bkmrk doesn't have. {plan.rescheduled === 1 ? "It" : "They"} will run on the next longer one, or weekly.</p>{/if}
            {#if plan.flattened > 0}<p class="note">{counted(plan.flattened, "folder is", "folders are")} nested too deep and will be merged into the one above.</p>{/if}
            {#if plan.droppedTags > 0}<p class="note">{counted(plan.droppedTags, "tag", "tags")} can't be saved and will be skipped.</p>{/if}
          </div>
          {#if plan.sample.length > 0}
            <table class="sample">
              <caption class="visually-hidden">First bookmarks of the import</caption>
              <thead><tr><th scope="col">Title</th><th scope="col">Tags</th><th scope="col">Collections</th><th scope="col"><span class="visually-hidden">Status</span></th></tr></thead>
              <tbody>
                {#each plan.sample as item (item.address)}
                  <tr>
                    <td><span class="title" title={item.address}>{item.title || item.address}</span></td>
                    <td>{item.tags.join(", ")}</td>
                    <td>{item.collections.map((path) => path.join(" / ")).join(", ")}</td>
                    <td class="status-cell"><span class="badge" class:add={item.status === "add"}>{item.status === "add" ? "New" : "Update"}</span></td>
                  </tr>
                {/each}
                {#if more > 0}
                  <tr class="more"><td colspan="4">{number.format(more)} more</td></tr>
                {/if}
              </tbody>
            </table>
          {/if}
        {/if}
        <div class="foot">
          <span class="hint">Nothing changes until you import.</span>
          <div class="buttons">
            <button class="btn" type="button" onclick={cancel}>Cancel</button>
            <button type="button" class="btn primary" disabled={!writes} onclick={run}>
              {planned === undefined ? "Import" : writes ? `Import ${described(planned)}` : "Nothing to import"}
            </button>
          </div>
        </div>
      {:else}
        {@const share = stage.writing || stage.total === 0 ? undefined : stage.sent / stage.total}
        <div class="body progress-body">
          <div class="progress-line">
            <span class="label">Importing</span>
            <span class="count" role="status">{stage.writing ? "Saving…" : `${number.format(stage.sent)} of ${number.format(stage.total)}`}</span>
          </div>
          <progress max={share === undefined ? undefined : stage.total} value={share === undefined ? undefined : stage.sent} aria-label="Import progress"></progress>
        </div>
        <div class="foot">
          <span class="hint">You can keep using bkmrk.</span>
          {#if !stage.writing}
            <div class="buttons"><button class="btn" type="button" onclick={cancel}>Cancel</button></div>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
</section>

<section aria-labelledby="export-heading">
  <h4 id="export-heading" class="sub">Export</h4>
  <div class="row">
    <div class="text">
      <span class="label">Everything</span>
      <p class="hint">{library === undefined ? "Bookmarks" : counted(library, "bookmark", "bookmarks")}, collections, saved searches, and rules.</p>
    </div>
    <div class="control">
      <button type="button" class="btn" disabled={exporting !== undefined} onclick={(event) => void exportFile(event, "json")}><Icon name="download" size={16} />JSON</button>
      <button type="button" class="btn" disabled={exporting !== undefined} onclick={(event) => void exportFile(event, "html")}><Icon name="download" size={16} />HTML</button>
    </div>
  </div>
  <div class="row">
    <div class="text">
      <label class="label" for="export-text">Page text in JSON</label>
      <p class="hint" id="export-text-size">{estimate === undefined ? "" : estimate.textBytes === 0 ? "None saved." : `About ${size(estimate.textBytes)}.`}</p>
    </div>
    <div class="control">
      <input id="export-text" type="checkbox" role="switch" bind:checked={withText} aria-describedby="export-text-size" disabled={estimate !== undefined && estimate.textBytes === 0} />
    </div>
  </div>
  <p class="fact"><Icon name="info" size={16} />Use JSON to import everything back into bkmrk. Other browsers can import HTML, but it doesn't include page text, details, saved searches, or rules.</p>
  {#if exporting}
    <p class="message" role="status">Exporting… {size(exporting.bytes)}</p>
  {:else if exported}
    <p class="message" role="status">{exported}</p>
  {/if}
</section>

<style>
  .card {
    margin-top: var(--s1);
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
    background: var(--raise);
    overflow: hidden;
  }

  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s2) 10px;
    padding: var(--s3) var(--s4);
    border-bottom: 1px solid var(--line);
  }

  .head > :global(svg) {
    flex: none;
    color: var(--text2);
  }

  .name {
    min-width: 0;
    margin-right: var(--s2);
    font-size: var(--fs-lg);
    overflow-wrap: anywhere;
  }

  .pick {
    display: inline-flex;
    position: relative;
    align-items: center;
    gap: 6px;
    height: var(--ctl-h-sm);
    padding: 0 var(--s2);
    border: 1px solid var(--ctl);
    border-radius: var(--r-sm);
    background: var(--raise);
    font-size: var(--fs-md);
  }

  .pick:focus-within {
    outline: var(--focus);
    outline-offset: 1px;
  }

  .pick span {
    color: var(--muted);
  }

  .pick select {
    field-sizing: content;
    max-width: 16rem;
    padding: 0 18px 0 0;
    border: none;
    background: transparent var(--mark-chevron) right center / 12px no-repeat;
    color: var(--text);
    font: inherit;
    font-weight: 600;
    appearance: none;
    cursor: pointer;
  }

  .pick select:focus {
    outline: none;
  }

  .pick:has(select:disabled) {
    opacity: 0.6;
  }

  .standalone {
    margin-top: var(--s2);
  }

  .body {
    padding: var(--s3) var(--s4);
  }

  .body .message,
  .body .problem {
    margin: 0;
  }

  .counts {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    margin: 0;
    border-bottom: 1px solid var(--line);
  }

  .counts div {
    display: flex;
    flex-direction: column-reverse;
    justify-content: flex-end;
    gap: 2px;
    padding: var(--s3) var(--s4);
    border-left: 1px solid var(--line);
  }

  .counts div:first-child {
    border-left: none;
  }

  .counts dt {
    color: var(--text2);
    font-size: var(--fs-md);
  }

  .counts dd {
    margin: 0;
    font-size: var(--fs-xl);
    font-weight: 650;
    font-variant-numeric: tabular-nums;
  }

  .notes {
    padding: var(--s2) var(--s4);
    border-bottom: 1px solid var(--line);
  }

  .note {
    margin: 2px 0;
    color: var(--text2);
    font-size: var(--fs-md);
  }

  .note :global(svg) {
    margin-right: 6px;
    vertical-align: -2px;
  }

  .sample {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--fs-md);
    table-layout: fixed;
  }

  .sample th {
    padding: 6px var(--s2) 6px 0;
    border-bottom: 1px solid var(--line);
    color: var(--text2);
    font-size: var(--fs-sm);
    font-weight: 600;
    text-align: left;
  }

  .sample th:first-child,
  .sample td:first-child {
    width: 47%;
    padding-left: var(--s4);
  }

  .sample th:last-child {
    width: 5rem;
  }

  .sample td {
    padding: 7px var(--s2) 7px 0;
    border-bottom: 1px solid var(--line);
    color: var(--text2);
    vertical-align: top;
    overflow-wrap: anywhere;
  }

  .sample td:first-child {
    color: var(--text);
  }

  .title {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .badge {
    background: var(--chip);
    color: var(--chip-text);
  }

  .badge.add {
    background: var(--add-bg);
    color: var(--add-text);
  }

  .more td {
    color: var(--muted);
  }

  .foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--s2) var(--s3);
    padding: var(--s3) var(--s4);
  }

  .foot .hint,
  .from {
    margin: 0;
    color: var(--text2);
    font-size: var(--fs-md);
  }

  .buttons {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s2);
  }

  a.btn {
    text-decoration: none;
  }

  .progress-line {
    display: flex;
    justify-content: space-between;
    gap: var(--s3);
    font-size: var(--fs-lg);
  }

  .progress-line .label {
    font-weight: 600;
  }

  .progress-line .count {
    color: var(--text2);
    font-variant-numeric: tabular-nums;
  }

  progress {
    display: block;
    width: 100%;
    height: 6px;
    margin-top: var(--s2);
    border: none;
    border-radius: var(--r-pill);
    background: var(--line);
    overflow: hidden;
    appearance: none;
  }

  progress::-webkit-progress-bar {
    background: var(--line);
  }

  progress::-webkit-progress-value {
    border-radius: var(--r-pill);
    background: var(--accent);
  }

  progress::-moz-progress-bar {
    border-radius: var(--r-pill);
    background: var(--accent);
  }

  progress:indeterminate {
    background: linear-gradient(90deg, var(--line) 0%, var(--accent) 40%, var(--accent) 60%, var(--line) 100%) 0 0 / 300% 100% var(--line);
    animation: writing 1.4s linear infinite;
  }

  progress:indeterminate::-webkit-progress-bar {
    background: transparent;
  }

  progress:indeterminate::-moz-progress-bar {
    background: transparent;
  }

  @keyframes writing {
    from {
      background-position: 100% 0;
    }

    to {
      background-position: 0 0;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    progress:indeterminate {
      background: var(--accent);
      animation: none;
    }
  }

  .done {
    display: flex;
    align-items: flex-start;
    gap: var(--s3);
    padding: var(--s4);
    border-bottom: 1px solid var(--line);
  }

  .mark {
    display: inline-grid;
    flex: none;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: var(--add-bg);
    color: var(--add-text);
  }

  .headline {
    margin: 0;
    font-size: 15px;
    font-weight: 650;
  }

  .line {
    margin: 2px 0 0;
    color: var(--text2);
    font-size: var(--fs-md);
  }

  .drop {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--s2);
    margin-top: var(--s1);
    padding: var(--s6) var(--s4);
    border: 1.5px dashed var(--ctl);
    border-radius: var(--r-lg);
    background: var(--sunk);
    text-align: center;
  }

  .drop > :global(svg) {
    color: var(--text2);
  }

  .drop.dragging {
    border-color: var(--accent);
    background: var(--tint);
  }

  .drop-title {
    margin: 0;
    font-size: 15px;
    font-weight: 650;
  }

  .drop .hint {
    margin: var(--s1) 0 0;
  }

  .message {
    margin: var(--s3) 0 0;
    font-size: var(--fs-md);
  }

  .problem p {
    margin: 0;
  }

  .row label.label {
    cursor: pointer;
  }

  @media (width < 800px) {
    .counts {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    .counts div:nth-child(3) {
      border-left: none;
    }

    .counts div:nth-child(n + 3) {
      border-top: 1px solid var(--line);
    }
  }
</style>
