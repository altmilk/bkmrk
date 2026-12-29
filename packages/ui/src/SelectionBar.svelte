<script lang="ts">
  import { onDestroy, tick } from "svelte";
  import { repeatedClick } from "./clicks.ts";
  import Icon from "./Icon.svelte";
  import Kbd from "./Kbd.svelte";
  import { getKeyboard } from "./keyboard.svelte.ts";
  import Menu, { type MenuItem } from "./Menu.svelte";

  interface ListActions {
    unlisted: number;
    starred: number | undefined;
    archived: number | undefined;
    unstar: boolean;
    unarchive: boolean;
    open: "file" | "copy" | "more" | undefined;
    running: boolean;
    onshow(): void;
    onopen(): void;
    onstar(): void;
    onfile(anchor: HTMLElement, first: "tags" | "collections"): void;
    oncopymenu(anchor: HTMLElement): void;
    onarchive(): void;
    onrunrule(anchor: HTMLElement): void;
    oncopyaddresses(): void;
    onremove(anchor: HTMLElement): void;
  }

  interface RestoreActions {
    unlisted: number;
    onshow(): void;
    onrestore(): void;
    restoring: boolean;
  }

  interface Props {
    count: number;
    actions: ListActions | RestoreActions;
    onclear(): void;
    onfocuslost(): void;
  }

  let { count, actions, onclear, onfocuslost }: Props = $props();
  const list = $derived("onrestore" in actions ? undefined : actions);
  const unlisted = $derived(actions.unlisted);
  const unstar = $derived(list?.unstar ?? false);
  const unarchive = $derived(list?.unarchive ?? false);

  const keyboard = getKeyboard();
  const number = new Intl.NumberFormat();

  let root: HTMLDivElement | undefined = $state();
  let fileButton: HTMLButtonElement | undefined = $state();
  let copyButton: HTMLButtonElement | undefined = $state();
  let moreButton: HTMLButtonElement | undefined = $state();
  let moreOpen = $state(false);

  /** Ways the bar narrows before any action folds: Clear drops its Esc key, then shows only its ×, then the buttons close up. */
  const SQUEEZES = 3;
  let squeeze = $state(0);
  const FOLDS = ["open", "archive", "copy", "file", "star", "unlisted"] as const;
  type Fold = (typeof FOLDS)[number];
  let folded = $state(0);
  const isFolded = (action: Fold) => FOLDS.indexOf(action) < folded;
  const foldable = $derived(list === undefined ? 0 : FOLDS.length);

  export function file(first: "tags" | "collections" = "tags") {
    const anchor = fileButton ?? moreButton;
    if (anchor) list?.onfile(anchor, first);
  }

  function doesText(verb: string, undo: boolean, already: number | undefined, done: string): string {
    const all = `${undo ? `Un${verb.toLowerCase()}` : verb} all ${number.format(count)}`;
    return !undo && already !== undefined && already > 0 && already < count ? `${all} · ${number.format(already)} already ${done}` : all;
  }
  const starText = $derived(doesText("Star", unstar, list?.starred, "starred"));
  const archiveText = $derived(doesText("Archive", unarchive, list?.archived, "archived"));

  const moreItems = $derived.by((): MenuItem[] => {
    const anchor = moreButton;
    const shown = list;
    if (anchor === undefined || shown === undefined) return [];
    const items: MenuItem[] = [];
    if (isFolded("unlisted") && unlisted > 0) items.push({ label: `Show ${number.format(unlisted)} not shown`, icon: "search", run: shown.onshow });
    if (isFolded("open")) items.push({ label: "Open all", icon: "external-link", action: "open", run: shown.onopen });
    if (isFolded("star")) items.push({ label: unstar ? "Unstar" : "Star", icon: "star", action: "star", count: starText, run: shown.onstar });
    if (isFolded("file")) items.push({ label: "Add to…", icon: "tag", action: "tags", run: () => shown.onfile(anchor, "tags") });
    if (isFolded("copy")) items.push({ label: "Copy…", icon: "copy", run: () => shown.oncopymenu(anchor) });
    if (isFolded("archive")) items.push({ label: unarchive ? "Unarchive" : "Archive", icon: unarchive ? "archive-restore" : "archive", action: "archive", count: archiveText, run: shown.onarchive });
    return [
      ...items,
      { label: "Run rule…", icon: "zap", disabled: shown.running, separated: items.length > 0, run: () => shown.onrunrule(anchor) },
      { label: "Copy addresses", icon: "link", run: shown.oncopyaddresses },
      { label: "Remove…", icon: "trash-2", action: "remove", danger: true, separated: true, run: () => shown.onremove(anchor) },
    ];
  });

  // The newest fit; an older one still running stops, so two can't both fold.
  let fits = 0;

  async function fit() {
    if (root === undefined) return;
    const seq = ++fits;
    squeeze = 0;
    folded = 0;
    await tick();
    while (seq === fits && folded < foldable && root !== undefined && root.scrollWidth > root.clientWidth + 1) {
      if (squeeze < SQUEEZES) squeeze++;
      else folded++;
      await tick();
    }
  }

  $effect(() => {
    void [count, unlisted, unstar, unarchive, foldable];
    void fit();
  });
  $effect(() => {
    // The box the bar is placed in; its parent may have no box of its own (`display: contents`).
    const room = root?.offsetParent;
    if (!room) return;
    const observer = new ResizeObserver(() => void fit());
    observer.observe(room);
    return () => observer.disconnect();
  });

  function once(action: (event: MouseEvent) => void) {
    return (event: MouseEvent) => {
      if (!repeatedClick(event)) action(event);
    };
  }

  function onkeydown(event: KeyboardEvent) {
    if (event.target instanceof HTMLElement && event.target.closest("[role=menu]")) return;
    const buttons = [...(root?.querySelectorAll<HTMLButtonElement>("button") ?? [])].filter((button) => button.checkVisibility());
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: buttons.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    buttons[(to + buttons.length) % buttons.length]?.focus();
  }

  let focused = false;
  onDestroy(() => {
    if (!focused) return;
    queueMicrotask(() => {
      if (document.activeElement === null || document.activeElement === document.body) onfocuslost();
    });
  });
</script>

<div
  class="selection-bar"
  role="toolbar"
  aria-label="Selection"
  tabindex="-1"
  class:no-esc={squeeze >= 1}
  class:x-clear={squeeze >= 2}
  class:tight={squeeze >= 3}
  bind:this={root}
  {onkeydown}
  onfocusin={() => (focused = true)}
  onfocusout={(event) => (focused = root?.contains(event.relatedTarget as Node | null) === true)}
>
  <span class="count" aria-live="polite" aria-atomic="true"
    >{number.format(count)} selected{#if unlisted > 0}<span class="visually-hidden">, {number.format(unlisted)} not shown</span>{/if}</span
  >
  {#if list === undefined}
    {#if "onrestore" in actions}
      {#if unlisted > 0}
        <button type="button" class="unlisted" title="Clear the search" onclick={actions.onshow}>{number.format(unlisted)} not shown</button>
      {/if}
      <button type="button" class="btn sm quiet" disabled={actions.restoring} onclick={once(actions.onrestore)}><Icon name="undo-2" size={15} /><span class="label">Restore</span></button>
    {/if}
  {:else}
    {#if unlisted > 0 && !isFolded("unlisted")}
      <button type="button" class="unlisted" title="Clear the search" onclick={list.onshow}>{number.format(unlisted)} not shown</button>
    {/if}
    {#if !isFolded("open")}
      <button type="button" class="btn sm quiet" aria-label="Open all" {...keyboard?.hint("open", "Open all")} onclick={once(list.onopen)}><Icon name="external-link" size={15} /><span class="label">Open all</span></button>
    {/if}
    {#if !isFolded("star")}
      <button type="button" class="btn sm quiet" aria-label={unstar ? "Unstar" : "Star"} {...keyboard?.hint("star", starText)} title={keyboard?.hint("star", starText).title ?? starText} onclick={once(list.onstar)}
        ><Icon name="star" size={15} /><span class="label">{unstar ? "Unstar" : "Star"}</span></button
      >
    {/if}
    {#if !isFolded("file")}
      <button type="button" class="btn sm quiet" aria-label="Add to" aria-haspopup="dialog" aria-expanded={list.open === "file"} bind:this={fileButton} {...keyboard?.hint("tags", "Add to")} onclick={once(() => file())}
        ><Icon name="tag" size={15} /><span class="label">Add to</span></button
      >
    {/if}
    {#if !isFolded("copy")}
      <button
        type="button"
        class="btn sm quiet copy"
        aria-label="Copy"
        aria-haspopup="menu"
        aria-expanded={list.open === "copy"}
        bind:this={copyButton}
        onclick={once(() => {
          if (copyButton) list.oncopymenu(copyButton);
        })}><Icon name="copy" size={15} />Copy</button
      >
    {/if}
    {#if !isFolded("archive")}
      <button
        type="button"
        class="btn sm quiet"
        aria-label={unarchive ? "Unarchive" : "Archive"}
        {...keyboard?.hint("archive", archiveText)}
        title={keyboard?.hint("archive", archiveText).title ?? archiveText}
        onclick={once(list.onarchive)}><Icon name={unarchive ? "archive-restore" : "archive"} size={15} /><span class="label">{unarchive ? "Unarchive" : "Archive"}</span></button
      >
    {/if}
    <button
      type="button"
      class="btn sm icon quiet"
      aria-label="More"
      title="More"
      aria-haspopup="menu"
      aria-expanded={moreOpen || list.open === "more" || (list.open === "file" && isFolded("file")) || (list.open === "copy" && isFolded("copy"))}
      bind:this={moreButton}
      onclick={once(() => (moreOpen = true))}><Icon name="ellipsis" /></button
    >
  {/if}
  <span class="divider" aria-hidden="true"></span>
  <button type="button" class="btn sm quiet clear" {...keyboard?.hint("close", "Clear")} onclick={once(onclear)}
    ><Icon name="x" size={15} /><span class="label">Clear</span><span class="esc"><Kbd keys="Esc" /></span></button
  >
</div>
{#if moreOpen && moreButton}
  <Menu anchor={moreButton} label="More" items={moreItems} onclose={() => (moreOpen = false)} />
{/if}

<style>
  .selection-bar {
    position: absolute;
    bottom: var(--s4);
    left: 50%;
    z-index: 11;
    display: flex;
    align-items: center;
    gap: 2px;
    box-sizing: border-box;
    width: max-content;
    max-width: calc(100% - 2rem);
    height: 44px;
    padding: 0 6px 0 14px;
    border: 1px solid var(--line);
    border-radius: var(--r-xl);
    background: var(--raise);
    color: var(--text);
    box-shadow: var(--e2);
    transform: translateX(-50%);
    animation: bar-in var(--t-slow) var(--ease);
  }

  .count {
    flex: none;
    margin-right: var(--s2);
    font-weight: 650;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .unlisted {
    flex: none;
    margin-right: var(--s2);
    padding: 0;
    border: none;
    background: none;
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-sm);
    text-decoration: underline;
    white-space: nowrap;
    cursor: pointer;
  }

  .unlisted:focus-visible {
    outline: var(--focus);
    outline-offset: 1px;
  }

  .btn {
    flex: none;
    gap: 6px;
  }

  .divider {
    flex: none;
    width: 1px;
    height: 20px;
    margin: 0 6px;
    background: var(--line);
  }

  .esc {
    display: inline-flex;
    margin-left: 4px;
  }

  .clear :global(svg) {
    display: none;
  }

  .no-esc .esc {
    display: none;
  }

  .x-clear .clear .label {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .x-clear .clear :global(svg) {
    display: block;
  }

  .tight {
    gap: 0;
  }

  .tight .btn {
    gap: 4px;
    padding-inline: 6px;
  }

  .tight .divider {
    margin: 0 3px;
  }

  @media (width < 800px) {
    .selection-bar {
      left: var(--s2);
      right: var(--s2);
      bottom: var(--s2);
      width: auto;
      max-width: none;
      transform: none;
      animation-name: bar-docked-in;
    }

    .count {
      margin-right: auto;
    }

    .clear .label {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }

    .esc {
      display: none;
    }

    .clear :global(svg) {
      display: block;
    }
  }

  @media (width < 480px) {
    .label {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }

    .selection-bar {
      gap: 0;
      padding: 0 2px 0 12px;
    }

    .count {
      margin-right: auto;
      padding-right: var(--s1);
    }

    .btn {
      padding-inline: 7px;
    }

    .divider {
      display: none;
    }
  }

  @keyframes bar-in {
    from {
      opacity: 0;
      transform: translate(-50%, 8px);
    }
  }

  @keyframes bar-docked-in {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }

  @media (forced-colors: active) {
    .selection-bar {
      border-color: CanvasText;
    }
  }
</style>
