<script lang="ts" module>
  export interface RulePart {
    verb: string;
    names?: string;
  }

  export interface RuleLine {
    group: string;
    rule: string;
    /** Empty until the bookmark is read again; the line shows `action` until then. */
    parts?: RulePart[];
    action: string;
  }
</script>

<script lang="ts">
  import { Icon, Kbd, TagsEditor, type CollectionRow } from "@bkmrk/ui";
  import type { BookmarkView } from "../../lib/protocol.ts";
  import CollectionsField from "./CollectionsField.svelte";
  import { once } from "./clicks.ts";

  interface Props {
    bookmark: BookmarkView;
    notes: string;
    notesFailed: boolean;
    onnotesinput(value: string): void;
    onnoteschange(): void;
    collections: CollectionRow[];
    suggestions: [string, number][];
    learned: string[];
    ruleTags: ReadonlySet<string>;
    ruleCollections: ReadonlySet<string>;
    onfocustags(): void;
    onblurtags(): void;
    update(change: { add?: { tags?: string[]; collections?: string[] }; remove?: { tags?: string[]; collections?: string[] }; starred?: boolean; archived?: boolean }): Promise<boolean>;
    createCollection(name: string): Promise<{ id: string } | { problem: string }>;
    rules: RuleLine[];
    ruleRows: number;
    onundorule(group: string): void;
    onstar(): void;
    onarchive(): void;
    oncopy(): void;
    onread(): void;
    failed: string | undefined;
    posts: boolean;
    confirmText: boolean;
    onconfirmtext(remove: boolean): void;
  }

  let {
    bookmark,
    notes = $bindable(),
    notesFailed,
    onnotesinput,
    onnoteschange,
    collections,
    suggestions,
    learned,
    ruleTags,
    ruleCollections,
    onfocustags,
    onblurtags,
    update,
    createCollection,
    rules,
    ruleRows,
    onundorule,
    onstar,
    onarchive,
    oncopy,
    onread,
    failed,
    posts,
    confirmText,
    onconfirmtext,
  }: Props = $props();

  function joiner(index: number, count: number): string {
    if (index === 0) return " ";
    if (index === count - 1) return count > 2 ? ", and " : " and ";
    return ", ";
  }

  /** In pixels; must match the height of `.rules li`. */
  const RULE_ROW = 28;

  let pickerOpen = $state(false);
  let suggesting = $state(false);
  let notesOpen = $state(false);

  const SUGGESTED = 3;
  const fresh = $derived(learned.filter((tag) => !bookmark.tags.includes(tag)));
  const suggested = $derived((fresh.length > 0 ? fresh : suggestions.map(([tag]) => tag).filter((tag) => !bookmark.tags.includes(tag))).slice(0, SUGGESTED));
</script>

<div class="verbs" role="toolbar" aria-label="Actions">
  <button type="button" class="btn star" class:on={bookmark.starred} aria-pressed={bookmark.starred} title="Star (S)" onclick={once(onstar)}>
    <Icon name="star" size={14} />{bookmark.starred ? "Starred" : "Star"}
  </button>
  <button type="button" class="btn" title="Copy as Markdown" onclick={once(oncopy)}><Icon name="copy" size={14} />Copy</button>
  <button type="button" class="btn" onclick={once(onarchive)}>
    <Icon name={bookmark.archived ? "archive-restore" : "archive"} size={14} />{bookmark.archived ? "Unarchive" : "Archive"}
  </button>
  <button type="button" class="btn" title="Read the saved text" onclick={once(onread)}><Icon name="book-open" size={14} />Read</button>
</div>
{#if failed}<p class="failed" role="alert">{failed}</p>{/if}
{#if confirmText}
  <div class="confirm" role="group" aria-label="Remove page text">
    <span>Remove saved text? Can't be undone.</span>
    <button type="button" class="btn sm" onclick={once(() => onconfirmtext(false))}>Cancel</button>
    <button type="button" class="btn sm danger" onclick={once(() => onconfirmtext(true))}>Remove</button>
  </div>
{/if}

<div class="props">
  <TagsEditor
    id="tags"
    tags={bookmark.tags}
    {suggestions}
    marked={ruleTags}
    onfocus={() => {
      suggesting = true;
      onfocustags();
    }}
    onblur={onblurtags}
    onadd={(tag) => update({ add: { tags: [tag] } })}
    onremove={(tag) => update({ remove: { tags: [tag] } })}
  />
  <!-- Takes its row from the tags field's first focus, so arriving suggestions move nothing. -->
  <div class="suggested" hidden={pickerOpen || !suggesting}>
    {#if suggested.length > 0}
      <span class="muted">Suggested</span>
      {#each suggested as tag (tag)}
        <button type="button" class="chip lg ghost" aria-label="Add {tag}" onclick={once(() => void update({ add: { tags: [tag] } }))}><Icon name="plus" size={12} />{tag}</button>
      {/each}
    {/if}
  </div>
  <CollectionsField {collections} checked={bookmark.collections} marked={ruleCollections} bind:open={pickerOpen} ontoggle={(id, on) => update(on ? { add: { collections: [id] } } : { remove: { collections: [id] } })} oncreate={createCollection} />
  {#if !pickerOpen}
    <div class="note">
      <label for="notes">Note</label>
      <textarea
        id="notes"
        class:open={notesOpen}
        rows={notesOpen ? 4 : 2}
        placeholder="Add a note"
        bind:value={notes}
        oninput={(event) => onnotesinput(event.currentTarget.value)}
        onchange={onnoteschange}
        onfocus={() => (notesOpen = true)}
        onblur={() => (notesOpen = false)}
        aria-describedby={notesFailed ? "notes-error" : undefined}
      ></textarea>
      {#if notesFailed}<p id="notes-error" class="failed" role="alert">Couldn't save the note.</p>{/if}
    </div>
  {/if}
</div>

{#if !pickerOpen}
  {#if rules.length > 0 || ruleRows > 0}
    <ul class="rules" aria-label="Rules that ran" style:min-height="{ruleRows * RULE_ROW}px">
      {#each rules as line (line.group)}
        <li>
          <Icon name="zap" size={13} />
          <span class="rule-text"
            >{#if line.parts !== undefined && line.parts.length > 0}{line.rule}{#each line.parts as part, index (part.verb)}{joiner(index, line.parts.length)}{#if part.names !== undefined}{part.verb} <b>{part.names}</b>{:else}{part.verb}{/if}{/each}{:else}{line.rule}: {line.action}{/if}</span
          >
          <button type="button" class="btn sm quiet" onclick={once(() => onundorule(line.group))}>Undo</button>
        </li>
      {/each}
    </ul>
  {/if}
  <p class="hints" aria-hidden="true">
    {#if posts}<span><Kbd keys="↵" /> save posts</span>{/if}
    <span><Kbd keys="Tab" /> next field</span>
    {#if !posts}<span><Kbd keys="↵" /> add tag</span>{/if}
    <span><Kbd keys="Esc" /> done</span>
  </p>
{/if}

<style>
  .verbs {
    display: flex;
    gap: 5px;
    margin: 11px 0 8px;
  }

  .verbs .btn {
    min-height: 28px;
    padding: 0 8px;
    gap: 5px;
  }

  .star.on :global(svg) {
    fill: var(--star);
    stroke: var(--star);
  }

  p {
    margin: 0;
  }

  .failed {
    color: var(--danger);
    font-size: var(--fs-sm);
  }

  .confirm {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 6px;
    color: var(--text2);
    font-size: var(--fs-sm);
  }

  .confirm span {
    flex: 1;
  }

  .props {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px 0 6px;
    border-top: 1px solid var(--line);
  }

  .suggested {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
    height: 30px;
    margin: -2px 0 -3px 84px;
    padding: 3px 0;
    box-sizing: border-box;
    overflow: hidden;
    font-size: 12px;
  }

  .suggested[hidden] {
    display: none;
  }

  .suggested .chip {
    cursor: pointer;
    font: inherit;
    font-size: 12.5px;
  }

  .suggested .chip:hover {
    background: var(--hover);
  }

  .suggested .chip:focus-visible {
    outline: var(--focus);
    outline-offset: 1px;
  }

  .muted {
    flex: none;
    color: var(--muted);
  }

  .note {
    display: grid;
    grid-template-columns: 84px minmax(0, 1fr);
    align-items: start;
  }

  .note label {
    padding-top: 6px;
    color: var(--muted);
  }

  .note .failed {
    grid-column: 2;
  }

  textarea {
    box-sizing: border-box;
    padding: 6px 9px;
    border: 1px solid var(--ctl);
    border-radius: 7px;
    background: var(--bg);
    color: var(--text);
    font: inherit;
    line-height: 1.45;
    resize: none;
    overflow: hidden;
  }

  textarea.open {
    overflow: auto;
  }

  textarea::placeholder {
    color: var(--muted);
  }

  textarea:focus-visible {
    border-color: var(--accent);
    outline: var(--focus);
    outline-offset: 1px;
  }

  .rules {
    display: flex;
    flex-direction: column;
    max-height: calc(3 * 28px);
    overflow-y: auto;
    margin: 0;
    padding: 2px 0;
    border-top: 1px solid var(--line);
    list-style: none;
    color: var(--text2);
    font-size: 12px;
  }

  .rules li {
    display: flex;
    flex: none;
    align-items: center;
    gap: 7px;
    height: 28px;
  }

  .rules li > :global(svg) {
    color: var(--accent);
  }

  .rule-text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .rule-text b {
    color: var(--text);
    font-weight: 550;
  }

  .rules .btn {
    min-height: 24px;
  }

  .hints {
    display: flex;
    align-items: center;
    gap: 12px;
    padding-top: 6px;
    color: var(--muted);
    font-size: 11.5px;
  }

  .hints span {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
</style>
