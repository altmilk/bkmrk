<script lang="ts">
  import type { BookmarkEdit } from "./bookmark-edit.svelte.ts";
  import FilePicker from "./FilePicker.svelte";
  import type { BookmarkRow, CollectionRow } from "./source.ts";

  interface Props {
    bookmark: BookmarkRow;
    editor: BookmarkEdit;
    collections: CollectionRow[];
    collectionCounts: Map<string, number>;
    suggestions: [tag: string, count: number][];
    /** Takes focus when the picker closes and neither its opener nor the section's add button is on the page. */
    fallback: () => HTMLElement | undefined;
  }

  let { bookmark, editor, collections, collectionCounts, suggestions, fallback }: Props = $props();
</script>

{#if editor.picker !== undefined}
  {#key editor.picker}
    <FilePicker
      anchor={editor.picker.anchor}
      focusBack={editor.picker.focusBack}
      first={editor.picker.first}
      tags={bookmark.tags}
      checked={bookmark.collections}
      {suggestions}
      suggested={editor.suggested}
      {collections}
      {collectionCounts}
      ontag={editor.setTag}
      oncollection={editor.setCollection}
      oncreate={editor.createCollection}
      onclose={() => (editor.picker = undefined)}
      onfocuslost={() => (editor.pickerFallback() ?? fallback())?.focus()}
    />
  {/key}
{/if}
