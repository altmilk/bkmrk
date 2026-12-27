<script lang="ts">
  import { repeatedClick } from "./clicks.ts";
  import Kbd from "./Kbd.svelte";
  import { capText, type FooterKey } from "./keys.ts";

  interface Props {
    left: FooterKey[];
    right: FooterKey[];
    surface: { keys: string; label: string }[] | undefined;
    modals: number;
    pending: string | undefined;
    mac: boolean;
    onpress(keys: string): void;
    element?: HTMLElement | undefined;
  }

  let { left, right, surface, modals, pending, mac, onpress, element = $bindable() }: Props = $props();

  function press({ keys, repeats }: FooterKey, event: MouseEvent) {
    if (repeatedClick(event) && !repeats) return;
    onpress(keys);
  }

  function raise(strip: HTMLElement) {
    strip.showPopover();
  }
</script>

{#snippet pair(found: FooterKey)}
  <!-- The pointer leaves focus where it is, so the press goes where the key would. -->
  <button type="button" class="pair" tabindex="-1" onmousedown={(event) => event.preventDefault()} onclick={(event) => press(found, event)}>
    <Kbd keys={capText(found.keys, mac)} />{found.label}
  </button>
{/snippet}

{#snippet surfaceKeys(pairs: { keys: string; label: string }[])}
  <div class="left" aria-hidden="true">
    {#each pairs as { keys, label } (keys)}
      <span class="pair"><Kbd keys={capText(keys, mac)} />{label}</span>
    {/each}
  </div>
{/snippet}

<!-- Each pair repeats a key that a control names in `aria-keyshortcuts`, so the pairs stay out of the accessibility tree and the tab order. -->
<div class="key-footer" bind:this={element}>
  {#if surface}
    {#if modals === 0}{@render surfaceKeys(surface)}{/if}
  {:else}
    <div class="left" aria-hidden="true">
      {#each left as found (found.keys)}{@render pair(found)}{/each}
    </div>
  {/if}
  <!-- The live region stays in the page while empty, so its text is announced when it appears. -->
  <p class="pending" class:shown={pending !== undefined} aria-live="polite">
    {#if pending !== undefined}<kbd>{pending}</kbd> then…{/if}
  </p>
  {#if !surface || (modals === 0 && right.length > 0)}
    <div class="right" aria-hidden="true">
      {#each right as found (found.keys)}{@render pair(found)}{/each}
    </div>
  {/if}
</div>

<!-- A modal dialog's scrim covers the footer, so the keys show in a strip that enters the top layer after the dialog. -->
{#if surface && modals > 0}
  {#key modals}
    <div class="key-footer raised" popover="manual" use:raise>{@render surfaceKeys(surface)}</div>
  {/key}
{/if}

<style>
  .key-footer {
    display: flex;
    align-items: center;
    gap: 2px;
    box-sizing: border-box;
    height: var(--foot-h);
    padding: 0 10px;
    overflow: hidden;
    border-top: 1px solid var(--line);
    background: var(--side);
    color: var(--text2);
    font-size: 11.5px;
    white-space: nowrap;
  }

  .left,
  .right {
    display: flex;
    gap: 2px;
    min-width: 0;
  }

  .right {
    flex: none;
  }

  .pair {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 5px;
    height: 22px;
    padding: 0 6px;
    border: none;
    border-radius: 5px;
    background: transparent;
    color: inherit;
    font: inherit;
  }

  button.pair {
    cursor: pointer;
  }

  button.pair:hover {
    background: var(--hover);
    color: var(--text);
  }

  .pair :global(kbd) {
    border-color: var(--ctl);
    border-bottom-width: 1px;
    padding: 2px 4px;
    color: var(--text2);
  }

  .pending {
    display: flex;
    flex: none;
    align-items: center;
    gap: 5px;
    margin: 0 0 0 auto;
    padding: 0 6px;
    color: var(--text);
  }

  .pending.shown {
    height: 22px;
    border-radius: 5px;
    background: var(--tint);
  }

  .pending :global(kbd) {
    border-color: var(--ctl);
    border-bottom-width: 1px;
    color: var(--text2);
  }

  @media (width < 1100px) {
    .left > :nth-child(n + 7),
    .right > :not(:last-child) {
      display: none;
    }
  }

  @media (width < 800px) {
    .left > :nth-child(n + 4) {
      display: none;
    }
  }

  .raised {
    position: fixed;
    inset: auto 0 0 var(--side-w);
    width: auto;
    margin: 0;
    border: 0;
    border-top: 1px solid var(--line);
  }

  @media (width < 1100px) {
    .raised {
      left: 0;
    }
  }

  @media (width < 480px) {
    .key-footer {
      height: 0;
      padding: 0;
      border: none;
      overflow: visible;
    }

    .left,
    .right,
    .raised {
      display: none;
    }

    .pending.shown {
      position: fixed;
      right: var(--s4);
      bottom: var(--s4);
      z-index: 30;
      height: auto;
      padding: 6px 10px;
      border: 1px solid var(--line);
      border-radius: var(--r-lg);
      background: var(--raise);
      box-shadow: var(--e2);
    }
  }

  @media (forced-colors: active) {
    .pending.shown {
      outline: 1px solid CanvasText;
    }
  }
</style>
