<script lang="ts">
  import { TABS_TEXT_LABEL, TABS_TEXT_NOTE, type CollectionRow } from "@bkmrk/ui";
  import IntoForm from "./IntoForm.svelte";

  interface Props {
    count: number;
    collections: CollectionRow[];
    choice: "new" | "existing" | "none";
    name: string;
    text: boolean;
    ontext: (on: boolean) => void;
    problem: string;
  }

  let { count, collections, choice = $bindable(), name = $bindable(), text = $bindable(), ontext, problem }: Props = $props();

  let form: IntoForm | undefined = $state();
  let existing = $state("");
  const number = new Intl.NumberFormat("en-US");

  export function focus() {
    form?.focus();
  }
</script>

<section class="tabs" aria-label="Save all tabs">
  <p class="found">{count === 1 ? "The tab in this window" : `The ${number.format(count)} tabs in this window`} <span class="muted">· skips any you already saved</span></p>
  <IntoForm bind:this={form} id="tabs" {collections} bind:choice bind:name bind:existing offerExisting={false} />
  <div class="text">
    <label class="switch"><input type="checkbox" role="switch" bind:checked={text} aria-describedby="tabs-text-note" onchange={() => ontext(text)} />{TABS_TEXT_LABEL}</label>
    <p id="tabs-text-note" class="note">{TABS_TEXT_NOTE}</p>
  </div>
  {#if problem}<p class="failed" role="alert">{problem}</p>{/if}
</section>

<style>
  .tabs {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  p {
    margin: 0;
  }

  .found {
    padding: 9px 11px;
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
    color: var(--text);
    font-size: 12.5px;
  }

  .muted {
    color: var(--muted);
  }

  .text {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .switch {
    display: flex;
    align-items: center;
    gap: 9px;
    min-height: 30px;
    cursor: pointer;
  }

  .note {
    padding-left: calc(28px + 9px);
    color: var(--muted);
    font-size: 12px;
  }

  .failed {
    color: var(--danger);
    font-size: var(--fs-sm);
  }
</style>
