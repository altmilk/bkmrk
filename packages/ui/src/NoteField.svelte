<script lang="ts">
  import type { BookmarkEdit } from "./bookmark-edit.svelte.ts";
  import Kbd from "./Kbd.svelte";
  import { getKeyboard } from "./keyboard.svelte.ts";

  interface Props {
    editor: BookmarkEdit;
    id: string;
    variant: "pane" | "margin";
    onleave(): void;
  }

  let { editor, id, variant, onleave }: Props = $props();
  const keyboard = getKeyboard();
  const noteKeys = $derived(keyboard?.keys("notes")[0]?.join(" ").replaceAll("+", " "));

  let field: HTMLTextAreaElement | undefined = $state();

  $effect(() => {
    void editor.values.notes;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight + field.offsetHeight - field.clientHeight}px`;
  });

  function onkeydown(event: KeyboardEvent) {
    if (event.isComposing || event.key !== "Escape") return;
    // Marked as handled, so the manager's Escape leaves the view open.
    event.preventDefault();
    onleave();
  }
</script>

<label class="section-label" for={id}>Note</label>
<div class="field {variant}">
  <textarea
    {id}
    class="notes"
    rows="1"
    autocomplete="off"
    placeholder="Add a note"
    bind:value={editor.values.notes}
    bind:this={field}
    oninput={(event) => editor.draft("notes", event.currentTarget.value)}
    onchange={() => editor.commit()}
    {onkeydown}
    aria-describedby={editor.unwritten.notes ? `${id}-error` : undefined}
  ></textarea>
  {#if variant === "margin"}
    <span class="hint" aria-hidden="true">Add a note{#if noteKeys !== undefined}<Kbd keys={noteKeys} />{/if}</span>
  {/if}
</div>
{#if editor.unwritten.notes}
  <p id="{id}-error" class="error" role="alert">Couldn't save the note.</p>
{/if}

<style>
  .field {
    position: relative;
    display: grid;
  }

  textarea {
    box-sizing: border-box;
    width: 100%;
    min-width: 0;
    margin: 0;
    border: 1px solid transparent;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text);
    font: inherit;
    resize: none;
    overflow: hidden;
    overflow-wrap: anywhere;
  }

  textarea:hover {
    background: var(--hover);
  }

  textarea:focus {
    border-color: var(--accent);
    outline: var(--focus);
    outline-offset: 1px;
    background: var(--bg);
  }

  textarea::placeholder {
    color: var(--muted);
  }

  .pane .notes {
    margin: 0 -6px;
    width: calc(100% + 12px);
    padding: 3px 5px;
    line-height: 1.5;
  }

  .margin .notes {
    padding: 2px 5px 2px 12px;
    border-left: 2px solid var(--accent);
    border-radius: 0 var(--r-sm) var(--r-sm) 0;
    font-size: 13.5px;
    line-height: 1.55;
  }

  .margin .notes:placeholder-shown {
    padding-left: 0;
    border-left-color: transparent;
  }

  .margin .notes:placeholder-shown:not(:focus)::placeholder {
    color: transparent;
  }

  .hint {
    display: none;
    position: absolute;
    top: 0;
    left: 0;
    align-items: center;
    gap: 6px;
    min-height: 100%;
    color: var(--muted);
    font-size: var(--fs-md);
    pointer-events: none;
  }

  .margin:has(.notes:placeholder-shown:not(:focus)) .hint {
    display: inline-flex;
  }

  .error {
    margin: 0;
    color: var(--danger);
    font-size: var(--fs-sm);
  }

  @media (forced-colors: active) {
    textarea:focus {
      outline: 2px solid Highlight;
    }

    .margin .notes {
      border-left-color: CanvasText;
    }
  }
</style>
