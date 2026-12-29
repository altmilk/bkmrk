<script lang="ts">
  import Icon from "./Icon.svelte";
  import type { IconName } from "./icons/icons.ts";
  import type { Recipe } from "./source.ts";
  import { intervalLabel, viewName } from "./trigger-text.ts";

  interface Props {
    recipes: readonly Recipe[];
    disabled: boolean;
    /** `undefined` for a blank rule. */
    onpick(recipe: Recipe | undefined): void;
    /** Resolves with why the file can't be added, or `undefined`. */
    onfile(file: File): Promise<string | undefined>;
  }

  let { recipes, disabled, onpick, onfile }: Props = $props();

  const ICONS: Record<string, IconName> = {
    "tag-by-site": "globe",
    "tag-by-keyword": "search",
    "file-into-collection": "folder-input",
    "file-by-type": "layers",
    "strip-tracking": "link",
    "flag-duplicates": "copy",
    "dead-links": "circle-slash",
    "archive-unread": "archive",
    "reading-time": "history",
    "github-repos": "hash",
    resurface: "sparkles",
  };

  let list: HTMLUListElement | undefined = $state();
  let fileInput: HTMLInputElement | undefined = $state();
  let problem = $state<string>();

  async function chosen() {
    const file = fileInput?.files?.[0];
    if (fileInput === undefined || file === undefined) return;
    problem = undefined;
    // Choosing the same file again is a change only from an empty input.
    fileInput.value = "";
    problem = await onfile(file);
  }

  function when(recipe: Recipe): string {
    const { trigger } = recipe;
    const runs = trigger.type === "manual" ? "On demand" : trigger.type === "save" ? "On save" : `${intervalLabel(trigger.everyMinutes)} · ${viewName(trigger.view, { collections: [], saved: [] })}`;
    return recipe.permissions.includes("network") ? `${runs} · Needs network` : runs;
  }

  function onkeydown(event: KeyboardEvent) {
    const cards = [...(list?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const at = cards.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0 || event.altKey || event.ctrlKey || event.metaKey) return;
    const columns = list === undefined ? 1 : Math.max(1, getComputedStyle(list).gridTemplateColumns.split(" ").length);
    const moves: Record<string, number> = { ArrowRight: at + 1, ArrowLeft: at - 1, ArrowDown: at + columns, ArrowUp: at - columns, Home: 0, End: cards.length - 1 };
    const next = moves[event.key];
    if (next === undefined) return;
    event.preventDefault();
    cards[Math.max(0, Math.min(cards.length - 1, next))]?.focus();
  }
</script>

{#snippet card(icon: IconName, name: string, description: string, runs: string | undefined, recipe: Recipe | undefined)}
  <li>
    <button type="button" {disabled} onclick={() => onpick(recipe)}>
      <span class="name"><Icon name={icon} size={15} />{name}</span>
      <span class="description">{description}</span>
      {#if runs !== undefined}<span class="when">{runs}</span>{/if}
    </button>
  </li>
{/snippet}

<div class="start">
  <p class="hint">Pick a recipe to get your own copy. It starts turned off, so you can test it first.</p>
  <button type="button" class="btn sm" {disabled} onclick={() => fileInput?.click()}><Icon name="file-up" size={14} />Open a rule file</button>
  <input class="visually-hidden" type="file" tabindex="-1" aria-hidden="true" accept=".json,application/json" bind:this={fileInput} onchange={() => void chosen()} />
</div>
{#if problem !== undefined}<p class="problem" role="alert"><Icon name="circle-alert" size={14} />{problem}</p>{/if}

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<ul class="recipes" aria-label="Start from" bind:this={list} {onkeydown}>
  {@render card("file-text", "Blank rule", "An empty rule to write yourself.", undefined, undefined)}
  {#each recipes as recipe (recipe.id)}
    {@render card(ICONS[recipe.id] ?? "zap", recipe.name, recipe.description, when(recipe), recipe)}
  {/each}
</ul>

<style>
  .recipes {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
    gap: 10px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: flex;
  }

  li button {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 3px;
    min-height: 84px;
    padding: 11px 13px;
    font: inherit;
    font-size: var(--fs-md);
    color: inherit;
    text-align: left;
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
    background: var(--bg);
    cursor: pointer;
  }

  li button:hover:not(:disabled) {
    border-color: var(--ctl);
    background: var(--hover);
  }

  li button:disabled {
    cursor: default;
    opacity: 0.45;
  }

  li button:focus-visible {
    outline: var(--focus);
    outline-offset: 1px;
  }

  .name {
    display: flex;
    align-items: center;
    gap: 7px;
    color: var(--text);
    font-weight: 600;
  }

  .name :global(svg) {
    flex: none;
    color: var(--accent);
  }

  .description {
    color: var(--text2);
  }

  .when {
    margin-top: auto;
    padding-top: 6px;
    color: var(--muted);
    font-size: var(--fs-sm);
  }

  .start {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 14px;
    margin-bottom: 14px;
  }

  .problem {
    display: flex;
    align-items: center;
    gap: 7px;
    margin: 0 0 14px;
    color: var(--danger);
    font-size: var(--fs-sm);
  }

  .hint {
    margin: 0;
    color: var(--muted);
    font-size: var(--fs-sm);
  }
</style>
