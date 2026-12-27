<script lang="ts">
  import { postsOffer, type CollectionRow } from "@bkmrk/ui";
  import IntoForm from "./IntoForm.svelte";
  import { once } from "./clicks.ts";

  interface Props {
    count: number;
    existing: number;
    collections: CollectionRow[];
    choice: "new" | "existing" | "none";
    name: string;
    existingId: string;
    tags: string[];
    suggestions: [string, number][];
    onfocustags(): void;
    /** Whether the primary action collects as the page scrolls instead of saving the posts shown. */
    collect: boolean;
    problem: string;
    onteach(): void;
  }

  let { count, existing, collections, choice = $bindable(), name = $bindable(), existingId = $bindable(), tags = $bindable(), suggestions, onfocustags, collect = $bindable(), problem, onteach }: Props = $props();

  let form: IntoForm | undefined = $state();
  const number = new Intl.NumberFormat("en-US");

  export function focus() {
    form?.focus();
  }
</script>

<section class="posts" aria-label="Save posts">
<p class="found">
  {postsOffer(count)}{#if existing > 0}<span class="muted">{` · ${number.format(existing)} already saved`}</span>{/if}
</p>
<div class="form">
  <IntoForm bind:this={form} id="posts" {collections} bind:choice bind:name bind:existing={existingId} bind:tags {suggestions} {onfocustags} />
</div>
<label class="switch-row"><input type="checkbox" role="switch" bind:checked={collect} />Keep collecting as I scroll</label>
<button type="button" class="link" onclick={once(onteach)}>Not these? Show bkmrk a post</button>
{#if problem}<p class="failed" role="alert">{problem}</p>{/if}
</section>

<style>
  .posts {
    display: flex;
    flex-direction: column;
  }

  p {
    margin: 0;
  }

  .found {
    padding: 9px 11px;
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
    color: var(--text2);
    font-size: 12.5px;
  }

  .muted {
    color: var(--muted);
  }

  .form {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 12px;
  }

  .switch-row {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 12px;
    color: var(--text);
  }

  .link {
    align-self: flex-start;
    margin-top: 10px;
    padding: 2px 0;
    border: none;
    background: none;
    color: var(--accent);
    font: inherit;
    font-size: 12.5px;
    cursor: pointer;
  }

  .link:hover {
    text-decoration: underline;
  }

  .link:focus-visible {
    border-radius: 3px;
    outline: var(--focus);
    outline-offset: 2px;
  }

  .failed {
    margin-top: 8px;
    color: var(--danger);
    font-size: var(--fs-sm);
  }
</style>
