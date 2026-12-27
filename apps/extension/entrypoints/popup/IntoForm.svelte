<script lang="ts">
  import { Icon, TagsEditor, treeOrder, type CollectionRow } from "@bkmrk/ui";

  export type Into = { choice: "new"; name: string } | { choice: "existing"; id: string } | { choice: "none" };

  interface Props {
    id: string;
    collections: CollectionRow[];
    choice: "new" | "existing" | "none";
    name: string;
    existing: string;
    offerExisting?: boolean;
    tags?: string[] | undefined;
    suggestions?: [string, number][];
    onfocustags?: () => void;
  }

  let { id, collections, choice = $bindable(), name = $bindable(), existing = $bindable(), offerExisting = true, tags = $bindable(), suggestions = [], onfocustags }: Props = $props();

  const entries = $derived(treeOrder(collections));
  let tagsEditor: TagsEditor | undefined = $state();

  $effect(() => {
    if (!entries.some((entry) => entry.collection.id === existing)) existing = entries[0]?.collection.id ?? "";
  });

  export function focus() {
    if (tags !== undefined) tagsEditor?.focus();
    else document.getElementById(`${id}-${choice}`)?.focus();
  }
</script>

<fieldset class="into">
  <legend class="field-label">Collection</legend>
  <div class="opt">
    <input type="radio" id="{id}-new" name="{id}-into" value="new" bind:group={choice} />
    <label for="{id}-new">New</label>
    <input class="name" type="text" aria-label="New collection's name" bind:value={name} onfocus={() => (choice = "new")} maxlength="200" />
  </div>
  {#if offerExisting && entries.length > 0}
    <div class="opt">
      <input type="radio" id="{id}-existing" name="{id}-into" value="existing" bind:group={choice} />
      <label for="{id}-existing">Existing</label>
      <span class="select">
        <Icon name="folder" size={14} />
        <select aria-label="Existing collection" bind:value={existing} onfocus={() => (choice = "existing")}>
          {#each entries as entry (entry.collection.id)}
            <option value={entry.collection.id}>{entry.path.join(" / ")}</option>
          {/each}
        </select>
        <Icon name="chevron-down" size={14} />
      </span>
    </div>
  {/if}
  <div class="opt">
    <input type="radio" id="{id}-none" name="{id}-into" value="none" bind:group={choice} />
    <label for="{id}-none">None</label>
  </div>
</fieldset>
{#if tags !== undefined}
  <div class="tags">
    <TagsEditor
      stacked
      bind:this={tagsEditor}
      id="{id}-tags"
      {tags}
      {suggestions}
      onfocus={onfocustags}
      onadd={async (tag) => {
        if (tags !== undefined && !tags.includes(tag)) tags = [...tags, tag];
        return true;
      }}
      onremove={async (tag) => {
        if (tags !== undefined) tags = tags.filter((each) => each !== tag);
        return true;
      }}
    />
  </div>
{/if}

<style>
  .into {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    margin: 0;
    padding: 0;
    border: none;
  }

  legend {
    margin-bottom: 4px;
    padding: 0;
  }

  .opt {
    display: flex;
    align-items: center;
    gap: 9px;
    min-height: 30px;
  }

  .opt input[type="radio"] {
    flex: none;
    width: 16px;
    height: 16px;
    margin: 0;
    accent-color: var(--accent-strong);
  }

  .opt label {
    flex: none;
    min-width: 3.25rem;
  }

  .name {
    flex: 1;
    min-width: 0;
    box-sizing: border-box;
    height: 26px;
    padding: 0 8px;
    border: 1px solid var(--ctl);
    border-radius: 7px;
    background: var(--bg);
    color: var(--text);
    font: inherit;
    font-size: 12.5px;
  }

  .name:focus-visible,
  select:focus-visible {
    border-color: var(--accent);
    outline: var(--focus);
    outline-offset: 1px;
  }

  .select {
    position: relative;
    display: inline-flex;
    align-items: center;
    min-width: 0;
    max-width: 100%;
    color: var(--text2);
  }

  .select > :global(svg:first-child) {
    position: absolute;
    left: 8px;
    pointer-events: none;
  }

  .select > :global(svg:last-child) {
    position: absolute;
    right: 7px;
    pointer-events: none;
  }

  select {
    min-width: 0;
    max-width: 230px;
    height: 26px;
    padding: 0 26px 0 28px;
    border: 1px solid var(--ctl);
    border-radius: 7px;
    background: var(--bg);
    color: var(--text2);
    font: inherit;
    font-size: 12.5px;
    appearance: none;
    text-overflow: ellipsis;
  }

  .tags {
    margin-top: 6px;
  }
</style>
