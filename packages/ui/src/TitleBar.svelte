<script lang="ts">
  import type { Snippet } from "svelte";
  import DrawerToggle from "./DrawerToggle.svelte";

  interface Props {
    title: string;
    before?: Snippet;
    after?: Snippet;
    side?: Snippet;
  }

  let { title, before, after, side }: Props = $props();
</script>

<div class="title-bar">
  <DrawerToggle />
  {@render before?.()}
  <h2>{title}</h2>
  {@render after?.()}
  {#if side}<div class="side">{@render side()}</div>{/if}
</div>

<style>
  .title-bar {
    display: flex;
    flex: none;
    align-items: center;
    gap: 10px;
    box-sizing: border-box;
    height: var(--top-h);
    min-width: 0;
    padding: 0 var(--s4) 0 20px;
    border-bottom: 1px solid var(--line);
  }

  h2 {
    flex: none;
    margin: 0;
    font-size: 18px;
    font-weight: 650;
    letter-spacing: -0.01em;
  }

  .side {
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--s3);
    margin-left: auto;
    color: var(--muted);
    font-size: var(--fs-sm);
  }
</style>
