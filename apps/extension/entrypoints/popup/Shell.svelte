<script lang="ts" module>
  export type Mark = "saving" | "saved" | "existing" | "removed" | "unsaveable" | "failed" | "posts" | "live" | "paused" | "stopped" | "pick" | "tabs";
</script>

<script lang="ts">
  import { Icon, Toast, type ToastNotice } from "@bkmrk/ui";
  import type { Snippet } from "svelte";

  interface Props {
    mark: Mark;
    title: string;
    sub?: string | undefined;
    subTitle?: string | undefined;
    more?: Snippet;
    banner?: Snippet;
    children?: Snippet;
    secondary?: Snippet;
    primary?: Snippet;
    notice: ToastNotice | undefined;
    ondismiss(): void;
  }

  let { mark, title, sub, subTitle, more, banner, children, secondary, primary, notice, ondismiss }: Props = $props();

  let frame: HTMLDivElement | undefined = $state();
  // The browser sizes the popup's window to whole pixels, so a fractional height would make it scroll.
  let height = $state<number>();

  $effect(() => {
    if (frame === undefined) return;
    const measured = frame;
    const observer = new ResizeObserver(() => (height = Math.ceil(measured.getBoundingClientRect().height)));
    observer.observe(measured);
    return () => observer.disconnect();
  });
</script>

<main id="popup" style:height={height === undefined ? undefined : `${height}px`}>
  <div class="frame" bind:this={frame}>
  <header class="head">
    <span class="mark {mark}" aria-hidden="true">
      {#if mark === "saving"}
        <span class="spin"><Icon name="loader-circle" size={18} /></span>
      {:else if mark === "saved"}
        <span class="ok"><Icon name="check" size={13} /></span>
      {:else if mark === "existing"}
        <Icon name="bookmark-check" size={18} />
      {:else if mark === "removed"}
        <Icon name="trash-2" size={18} />
      {:else if mark === "unsaveable"}
        <Icon name="ban" size={18} />
      {:else if mark === "failed"}
        <Icon name="triangle-alert" size={18} />
      {:else if mark === "posts"}
        <Icon name="messages-square" size={18} />
      {:else if mark === "live" || mark === "paused"}
        <span class="dot"></span>
      {:else if mark === "stopped"}
        <Icon name="circle-slash" size={18} />
      {:else if mark === "pick"}
        <Icon name="mouse-pointer-click" size={18} />
      {:else}
        <Icon name="layers" size={18} />
      {/if}
    </span>
    <h1 class="title"><span role="status">{title}</span></h1>
    <p class="sub" title={subTitle ?? sub} aria-live="polite">{sub ?? ""}</p>
    {#if more}<span class="more">{@render more()}</span>{/if}
  </header>
  {#if banner}{@render banner()}{/if}
  {#if children}
    <div class="body">{@render children()}</div>
  {/if}
  {#if secondary || primary}
    <footer class="foot">
      {#if secondary}{@render secondary()}{/if}
      <span class="space"></span>
      {#if primary}{@render primary()}{/if}
    </footer>
  {/if}
  </div>
  <Toast {notice} {ondismiss} />
</main>

<style>
  main :global(kbd) {
    font-family: var(--font);
  }

  main {
    position: relative;
    box-sizing: border-box;
    width: 366px;
    max-height: 600px;
    --toast-bottom: 60px;
  }

  main :global(.toast.floating) {
    position: fixed;
  }

  .frame {
    display: flex;
    flex-direction: column;
  }

  .head {
    position: sticky;
    top: 0;
    z-index: 2;
    display: flex;
    flex: none;
    align-items: center;
    gap: 8px;
    min-width: 0;
    padding: 12px 14px 10px;
    background: var(--bg);
  }

  .mark {
    display: grid;
    flex: none;
    place-items: center;
    width: 20px;
    height: 20px;
    color: var(--text2);
  }

  .mark.failed {
    color: var(--danger);
  }

  .mark.pick,
  .mark.existing,
  .mark.posts,
  .mark.tabs,
  .mark.saving {
    color: var(--accent);
  }

  .ok {
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: var(--accent-strong);
    color: var(--on-accent);
  }

  .ok :global(svg) {
    stroke-width: 3;
  }

  .spin {
    display: grid;
    animation: spin 0.9s linear infinite;
  }

  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--accent);
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--accent) 28%, transparent);
  }

  .live .dot {
    animation: pulse 1.6s ease-in-out infinite;
  }

  .paused .dot {
    background: var(--muted);
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--muted) 28%, transparent);
  }

  .title {
    flex: none;
    max-width: 70%;
    margin: 0;
    overflow: hidden;
    font-size: var(--fs-lg);
    font-weight: 650;
    line-height: 1.4;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .sub {
    flex: 1;
    min-width: 0;
    margin: 0;
    overflow: hidden;
    color: var(--muted);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .more {
    flex: none;
    margin: -4px -6px -4px 0;
  }

  .body {
    display: flex;
    flex-direction: column;
    min-height: 0;
    padding: 0 14px 12px;
  }

  .body:empty {
    display: none;
  }

  .foot {
    position: sticky;
    bottom: 0;
    z-index: 2;
    display: flex;
    flex: none;
    align-items: center;
    gap: 8px;
    padding: 10px 14px 12px;
    border-top: 1px solid var(--line);
    background: var(--bg);
  }

  .space {
    flex: 1;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  @keyframes pulse {
    50% {
      opacity: 0.35;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .spin,
    .live .dot {
      animation: none;
    }
  }
</style>
