<script lang="ts">
  import type { BookmarkEdit } from "./bookmark-edit.svelte.ts";
  import { repeatedClick } from "./clicks.ts";
  import Icon from "./Icon.svelte";
  import type { BookmarkRow, CollectionRow } from "./source.ts";
  import { treeOrder } from "./tree.ts";

  interface Props {
    bookmark: BookmarkRow;
    editor: BookmarkEdit;
    collections: CollectionRow[];
    section: "tags" | "collections";
  }

  let { bookmark, editor, collections, section }: Props = $props();

  const tagsShown = $derived([...bookmark.tags].filter((tag) => !editor.removingTags.includes(tag)).sort());
  const collectionsShown = $derived.by(() => {
    const held = new Set(bookmark.collections);
    return treeOrder(collections).filter((entry) => held.has(entry.collection.id));
  });

  function once(action: (event: MouseEvent) => void) {
    return (event: MouseEvent) => {
      if (!repeatedClick(event)) action(event);
    };
  }

  const open = (first: "tags" | "collections") => once((event) => editor.openPicker(event.currentTarget as HTMLElement, first));
</script>

<div class="chips-row" data-section={section}>
  {#if section === "tags"}
    <ul class="chips" aria-label="Tags">
      {#each tagsShown as tag (tag)}
        <li class="chip lg">
          <button type="button" class="chip-open" onclick={open("tags")} onkeydown={(event) => editor.chipKey(event, tag)}>{tag}</button>
          <button type="button" class="chip-remove" aria-label="Remove {tag}" onclick={once(() => void editor.removeTag(tag))} onkeydown={(event) => editor.chipKey(event, tag)}><Icon name="x" size={12} /></button>
        </li>
      {/each}
    </ul>
    <button type="button" class="add" aria-label="Add a tag" title="Add a tag" bind:this={editor.addTagButton} aria-expanded={editor.picker !== undefined && editor.picker.anchor === editor.addTagButton} onclick={open("tags")}>
      <Icon name="plus" size={14} />
    </button>
  {:else}
    <ul class="chips" aria-label="Collections">
      {#each collectionsShown as entry (entry.collection.id)}
        <li>
          <button type="button" class="chip lg chip-open" title={entry.path.join(" / ")} onclick={open("collections")}>
            <Icon name="folder" size={13} /><span class="name">{entry.collection.name}</span>
          </button>
        </li>
      {/each}
    </ul>
    <button type="button" class="add" aria-label="Add to a collection" title="Add to a collection" bind:this={editor.addCollectionButton} onclick={open("collections")}>
      <Icon name="plus" size={14} />
    </button>
  {/if}
</div>

<style>
  .chips-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    min-width: 0;
    min-height: 24px;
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
    white-space: nowrap;
  }

  button.chip {
    padding: 0 9px;
    gap: 5px;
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

  @media (width < 480px) {
    .chip > .chip-open {
      margin-block: -6px;
      padding-block: 6px;
    }
  }
</style>
