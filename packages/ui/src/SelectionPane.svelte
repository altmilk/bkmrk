<script lang="ts">
  import { untrack } from "svelte";
  import { repeatedClick } from "./clicks.ts";
  import Icon from "./Icon.svelte";
  import Kbd from "./Kbd.svelte";
  import { getKeyboard } from "./keyboard.svelte.ts";
  import { PREVIEW_CHARACTERS } from "./CopyPreview.svelte";
  import { documentPreview, MarkdownBuilder, tickedOrder, type MarkdownEntry, type MarkdownOptions } from "./markdown.ts";
  import { needsText, readEntries } from "./markdown-copy.ts";
  import type { Selection } from "./selection.svelte.ts";
  import { dayRangeText, selectionFacts, selectionHeading, starredText } from "./selection-facts.ts";
  import type { CollectionRow, MarkdownSource } from "./source.ts";
  import { treeOrder } from "./tree.ts";

  interface Props {
    selection: Selection;
    ids: string[];
    shown: ReadonlyMap<string, number>;
    source: MarkdownSource;
    report(error: unknown): void;
    collections: CollectionRow[];
    paths(id: string): readonly string[] | undefined;
    options: MarkdownOptions;
    version: number;
    picking: boolean;
    onfile(anchor: HTMLElement, first: "tags" | "collections"): void;
    onremovetag(tag: string): void;
    onnote(text: string): Promise<boolean>;
    oncopyoptions(): void;
    onclear(): void;
    /** Called when Escape drops typing from the note field; `restore` puts it back. */
    ondiscard(restore: () => void): void;
    onleave(): void;
  }

  let { selection, ids, shown, source, report, collections, paths, options, version, picking, onfile, onremovetag, onnote, oncopyoptions, onclear, ondiscard, onleave }: Props = $props();

  const keyboard = getKeyboard();
  const FACTS_LIMIT = 1000;
  const PREVIEW_ENTRIES = 3;
  const READ_DELAY_MS = 150;
  const number = new Intl.NumberFormat();

  const summary = $derived(selection.summary);
  const total = $derived(selection.total);
  const entries = $derived(treeOrder(collections));
  const tagRows = $derived(summary?.tags ?? []);
  const collectionRows = $derived(
    (summary?.collections ?? []).flatMap(([id, count]) => {
      const entry = entries.find((candidate) => candidate.collection.id === id);
      return entry === undefined ? [] : [{ entry, count }];
    }),
  );

  let read = $state.raw<{ heading: string; facts: string | undefined; saved: string | undefined; preview: { text: string; more: string | undefined } }>();
  let reading: AbortController | undefined;

  async function readFacts(wanted: string[], signal: AbortSignal) {
    const ordered = wanted.toSorted((a, b) => (shown.get(a) ?? Infinity) - (shown.get(b) ?? Infinity));
    const all = ordered.length <= FACTS_LIMIT;
    const found = tickedOrder(await readEntries(source, all ? ordered : ordered.slice(0, PREVIEW_ENTRIES), false, paths, { signal }), shown);
    const first = found.slice(0, PREVIEW_ENTRIES);
    const previewed = needsText(options) ? await readEntries(source, first.map((entry) => entry.id), true, paths, { signal }) : first;
    signal.throwIfAborted();
    const now = Date.now();
    const builder = new MarkdownBuilder(wanted.length, options, { now });
    for (const entry of previewed as MarkdownEntry[]) builder.add(entry);
    const document = documentPreview(builder.finish(), builder.ends, wanted.length, PREVIEW_ENTRIES, PREVIEW_CHARACTERS);
    read = {
      heading: all ? selectionHeading(found, wanted.length) : `${number.format(wanted.length)} bookmarks`,
      facts: all ? selectionFacts(found, now) || undefined : undefined,
      saved: all ? dayRangeText(found.map((entry) => entry.createdAt), now, true) : undefined,
      preview: document,
    };
  }

  $effect(() => {
    void version;
    void options;
    const wanted = [...ids];
    untrack(() => {
      reading?.abort();
      const controller = new AbortController();
      reading = controller;
      const timer = setTimeout(() => {
        readFacts(wanted, controller.signal).catch((error: unknown) => {
          if (!controller.signal.aborted) report(error);
        });
      }, READ_DELAY_MS);
      controller.signal.addEventListener("abort", () => clearTimeout(timer));
    });
    return () => reading?.abort();
  });

  let noteField: HTMLTextAreaElement | undefined = $state();
  let saving = $state(false);
  let noteFailed = $state(false);

  /** The field empties once the note is stored, unless its text changed meanwhile. */
  async function addNote() {
    if (saving || selection.note.trim() === "") return;
    saving = true;
    try {
      const typed = selection.note;
      const stored = await onnote(typed);
      noteFailed = !stored;
      if (stored && selection.note === typed) selection.note = "";
    } finally {
      saving = false;
    }
  }

  function onnotekeydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void addNote();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      const typed = selection.note;
      if (typed.trim() === "") {
        selection.note = "";
        onleave();
        return;
      }
      selection.note = "";
      ondiscard(() => {
        selection.note = typed;
        noteField?.focus();
      });
    }
  }

  $effect(() => {
    void selection.note;
    if (!noteField) return;
    noteField.style.height = "auto";
    noteField.style.height = `${noteField.scrollHeight}px`;
  });

  function once(action: (event: MouseEvent) => void) {
    return (event: MouseEvent) => {
      if (!repeatedClick(event)) action(event);
    };
  }

  const optionsKeys = $derived(keyboard?.keys("copyMarkdownOptions")[0]?.join(" ").replaceAll("+", " "));
</script>

<div class="summary" aria-busy={summary === undefined}>
  <div class="bar">
    <Icon name="square-check" size={15} />
    <span class="bar-title">Selection</span>
    <button type="button" class="btn sm icon quiet" aria-label="Clear" {...keyboard?.hint("close", "Clear")} onclick={once(onclear)}><Icon name="x" /></button>
  </div>

  <div class="head">
    <h2>{read?.heading ?? `${number.format(total)} ${total === 1 ? "bookmark" : "bookmarks"}`}</h2>
    {#if read?.facts}<p class="facts">{read.facts}</p>{/if}
  </div>

  <dl class="properties">
    <div class="property">
      <dt>Tags</dt>
      <dd>
        <ul class="chips" aria-label="Tags">
          {#each tagRows as [tag, count] (tag)}
            <li class="chip lg">
              <button type="button" class="chip-open" title="{count === total ? 'All' : `${number.format(count)} of ${number.format(total)}`} have {tag}" onclick={once((event) => onfile(event.currentTarget as HTMLElement, "tags"))}
                ><span class="name">{tag}</span> <span class="count">{number.format(count)}</span></button
              >
              <button type="button" class="chip-remove" aria-label="Remove {tag}" title="Remove {tag} from all that have it" onclick={once(() => onremovetag(tag))}><Icon name="x" size={12} /></button>
            </li>
          {/each}
        </ul>
        <button type="button" class="add" aria-label="Add a tag" title="Add a tag to all" aria-expanded={picking} onclick={once((event) => onfile(event.currentTarget as HTMLElement, "tags"))}>
          <Icon name="plus" size={14} />
        </button>
      </dd>
    </div>
    <div class="property">
      <dt>Collections</dt>
      <dd>
        <ul class="chips" aria-label="Collections">
          {#each collectionRows as { entry, count } (entry.collection.id)}
            <li>
              <button type="button" class="chip lg chip-open" title={entry.path.join(" / ")} onclick={once((event) => onfile(event.currentTarget as HTMLElement, "collections"))}>
                <Icon name="folder" size={13} /><span class="name">{entry.collection.name}</span>
                <span class="count">{count === total ? "all" : number.format(count)}</span>
              </button>
            </li>
          {/each}
        </ul>
        <button type="button" class="add" aria-label="Add to a collection" title="Add all to a collection" onclick={once((event) => onfile(event.currentTarget as HTMLElement, "collections"))}>
          <Icon name="plus" size={14} />
        </button>
      </dd>
    </div>
    <div class="property">
      <dt>Starred</dt>
      <dd>{summary === undefined ? "" : starredText(summary.starred, summary.bookmarks)}</dd>
    </div>
    {#if read?.saved}
      <div class="property">
        <dt>Saved</dt>
        <dd>{read.saved}</dd>
      </div>
    {/if}
  </dl>

  <section class="note">
    <label class="section-label" for="selection-note">Note</label>
    <textarea
      id="selection-note"
      class="input"
      rows="1"
      autocomplete="off"
      placeholder="Add a note to all {number.format(total)}"
      bind:value={selection.note}
      bind:this={noteField}
      onkeydown={onnotekeydown}
      aria-describedby="selection-note-rule"
    ></textarea>
    <p class="rule" id="selection-note-rule">
      This goes after any note already there.{#if selection.note.trim() !== ""}<span class="enter"><Kbd keys="↵" /> Add</span>{/if}
    </p>
    {#if noteFailed}<p class="error" role="alert">Couldn't add the note.</p>{/if}
  </section>

  <section class="preview" aria-label="Copy preview">
    <div class="preview-head">
      <h3 class="section-label">Copy puts this on the clipboard</h3>
      <button type="button" class="btn sm" {...keyboard?.hint("copyMarkdownOptions", "Options")} onclick={once(oncopyoptions)}
        ><Icon name="sliders-horizontal" size={15} />Options{#if optionsKeys}<Kbd keys={optionsKeys} />{/if}</button
      >
    </div>
    <pre class="document">{read?.preview.text ?? ""}</pre>
    {#if read?.preview.more}<p class="more">{read.preview.more}</p>{/if}
  </section>

  {#if selection.indexing}
    <p class="working">Indexing…</p>
  {/if}
</div>

<style>
  .summary {
    display: flex;
    flex-direction: column;
    gap: var(--s4);
    min-width: 0;
  }

  .bar {
    position: sticky;
    top: calc(-1 * var(--s4));
    z-index: 2;
    display: flex;
    align-items: center;
    gap: var(--s2);
    min-height: 44px;
    margin: calc(-1 * var(--s4)) calc(-1 * var(--s4)) calc(-1 * var(--s2));
    padding: 0 var(--s3) 0 var(--s4);
    background: var(--bg);
    color: var(--text2);
  }

  .bar-title {
    flex: 1;
    font-size: var(--fs-md);
  }

  .head {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  h2 {
    margin: 0;
    font-size: var(--fs-xl);
    font-weight: 650;
    font-variant-numeric: tabular-nums;
  }

  .facts {
    margin: 0;
    color: var(--text2);
    font-size: var(--fs-md);
  }

  .properties {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 0;
    padding-top: var(--s4);
    border-top: 1px solid var(--line);
  }

  .property {
    display: grid;
    grid-template-columns: 104px minmax(0, 1fr);
    align-items: start;
  }

  dt {
    padding-top: 3px;
    color: var(--text2);
  }

  dd {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    min-width: 0;
    min-height: 24px;
    margin: 0;
    font-variant-numeric: tabular-nums;
  }

  .chips {
    display: contents;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .chips li {
    display: inline-flex;
    min-width: 0;
    max-width: 100%;
  }

  .chip-open {
    display: inline-flex;
    gap: 5px;
    align-items: center;
    min-width: 0;
    overflow: hidden;
    padding: 0;
    border: none;
    background: none;
    color: inherit;
    font: inherit;
    text-overflow: ellipsis;
    cursor: pointer;
  }

  .chip-open .name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .chip-open .count {
    color: var(--muted);
  }

  button.chip {
    padding: 0 9px;
    background: var(--chip);
    color: var(--chip-text);
  }

  .chip-open:focus-visible,
  .add:focus-visible {
    outline: var(--focus);
    outline-offset: 1px;
  }

  .chip:hover {
    background: color-mix(in srgb, var(--chip) 80%, var(--text) 8%);
  }

  .chip .chip-remove {
    width: 0;
    margin-right: -4px;
    overflow: hidden;
  }

  .chip:hover .chip-remove,
  .chip:focus-within .chip-remove {
    width: 16px;
  }

  .add {
    display: inline-grid;
    place-items: center;
    width: 24px;
    height: 24px;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: var(--r-pill);
    background: var(--bg);
    color: var(--text2);
    cursor: pointer;
  }

  .add:hover {
    background: var(--hover);
    color: var(--text);
  }

  .note,
  .preview {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding-top: var(--s4);
    border-top: 1px solid var(--line);
  }

  textarea {
    box-sizing: border-box;
    width: 100%;
    min-height: var(--ctl-h);
    max-height: 12rem;
    resize: none;
    line-height: 1.5;
  }

  .rule {
    display: flex;
    gap: var(--s3);
    align-items: center;
    margin: 0;
    color: var(--muted);
    font-size: var(--fs-sm);
  }

  .enter {
    display: inline-flex;
    gap: 4px;
    align-items: center;
    margin-left: auto;
  }

  .error {
    margin: 0;
    color: var(--danger);
    font-size: var(--fs-sm);
  }

  .more {
    margin: 0;
    color: var(--muted);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
  }

  .preview-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s2);
  }

  .preview-head h3 {
    margin: 0;
  }

  .preview-head .btn {
    gap: 6px;
  }

  .document {
    max-height: 22rem;
    margin: 0;
    padding: var(--s3) var(--s4);
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--sunk);
    color: var(--text);
    font: 12px/1.55 var(--mono);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    mask-image: linear-gradient(to bottom, #000 80%, transparent);
  }

  .working {
    margin: 0;
    color: var(--muted);
  }
</style>
