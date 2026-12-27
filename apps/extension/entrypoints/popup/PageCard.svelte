<script lang="ts">
  import { siteLetter } from "@bkmrk/ui";
  import type { Snippet } from "svelte";
  import { shownAddress } from "./address.ts";

  interface Props {
    address: string;
    icon?: string | undefined;
    thumbnail?: string | undefined;
    excerpt?: string | undefined;
    loading?: boolean;
    title: Snippet;
  }

  let { address, icon, thumbnail, excerpt, loading = false, title }: Props = $props();

  const shown = $derived(shownAddress(address));
  const site = $derived(shown.host === "" ? shown.start + shown.end : shown.host);
</script>

<!-- The thumbnail and the excerpt keep their room before they arrive, so nothing below them moves. -->
<div class="card">
  <div class="thumb" class:empty={thumbnail === undefined} aria-hidden="true">
    {#if thumbnail !== undefined}
      <img src={thumbnail} alt="" draggable="false" />
    {:else}
      <span class="tb"></span><span class="tl"></span><span class="tp"></span><span class="tp"></span><span class="tp short"></span>
    {/if}
  </div>
  <div class="text">
    <p class="site" title={address}>
      {#if icon !== undefined}<img class="icon" src={icon} alt="" draggable="false" />{:else}<span class="icon letter" aria-hidden="true">{siteLetter(site)}</span>{/if}
      <span class="host">{site}</span><span class="visually-hidden">{shown.host === "" ? "" : shown.start + shown.end}</span>
    </p>
    {@render title()}
    {#if loading}
      <span class="lines" aria-hidden="true"><span class="skeleton"></span><span class="skeleton"></span></span>
    {:else}
      <p class="excerpt">{excerpt ?? ""}</p>
    {/if}
  </div>
</div>

<style>
  .card {
    display: flex;
    gap: 12px;
    padding: 11px;
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
  }

  .thumb {
    display: flex;
    flex: none;
    flex-direction: column;
    box-sizing: border-box;
    width: 84px;
    height: 64px;
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: var(--r-sm);
    background: var(--bg);
  }

  .thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: top;
  }

  .tb {
    flex: none;
    height: 9px;
    background: var(--thumb-b);
  }

  .tl,
  .tp {
    flex: none;
    margin: 5px 9px 0;
    border-radius: 2px;
    background: var(--thumb-a);
  }

  .tl {
    width: 62%;
    height: 6px;
    background: var(--thumb-b);
  }

  .tp {
    height: 3px;
  }

  .tp.short {
    width: 50%;
  }

  .text {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
  }

  p {
    margin: 0;
  }

  .site {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 3px;
    color: var(--muted);
    font-size: 12px;
  }

  .host {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .icon {
    flex: none;
    width: 14px;
    height: 14px;
    border-radius: var(--r-xs);
    object-fit: contain;
  }

  .letter {
    display: inline-grid;
    place-items: center;
    background: var(--thumb-b);
    color: var(--text);
    font-size: 9.5px;
    font-weight: 650;
    line-height: 1;
  }

  .excerpt {
    display: -webkit-box;
    min-height: calc(2 * 12px * 1.4);
    margin-top: 3px;
    overflow: hidden;
    color: var(--text2);
    font-size: 12px;
    line-height: 1.4;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
  }

  .lines {
    display: block;
    min-height: calc(2 * 12px * 1.4);
    margin-top: 3px;
  }

  .skeleton {
    display: block;
    height: 7px;
    margin-top: 5px;
    border-radius: 4px;
    background: var(--thumb-a);
  }

  .skeleton + .skeleton {
    width: 70%;
    margin-top: 6px;
  }
</style>
