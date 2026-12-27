<script lang="ts" module>
  import type { IconName } from "./icons/icons.ts";
  import type { KeyAction } from "./keys.ts";

  export interface MenuItem {
    label: string;
    key?: string;
    action?: KeyAction;
    /** Makes the item a radio item; the checked one takes focus when the menu opens. */
    checked?: boolean;
    /** Makes a `checked` item a checkbox, which turns on and off alone, in place of a radio item. */
    checkbox?: boolean;
    count?: string | undefined;
    separated?: boolean;
    danger?: boolean;
    disabled?: boolean;
    reason?: string;
    icon?: IconName;
    href?: string;
    run(event?: MouseEvent): void;
  }
</script>

<script lang="ts">
  import { onMount, tick } from "svelte";
  import { repeatedClick } from "./clicks.ts";
  import Icon from "./Icon.svelte";
  import Kbd from "./Kbd.svelte";
  import { getKeyboard } from "./keyboard.svelte.ts";

  const keyboard = getKeyboard();

  interface Props {
    /** The element the menu opens beside; it gets focus back when the menu closes with Escape or Tab, while it is in the document. */
    anchor: HTMLElement;
    focusBack?: HTMLElement | undefined;
    label: string;
    showLabel?: boolean;
    alignStart?: boolean;
    items: MenuItem[];
    onclose(): void;
  }

  let { anchor, focusBack, label, showLabel = false, alignStart = false, items, onclose }: Props = $props();
  const uid = $props.id();

  let menu: HTMLUListElement | undefined = $state();
  const marks = $derived(items.some((item) => item.checked !== undefined || item.icon !== undefined));
  let top = $state(0);
  let left = $state(0);

  onMount(() => {
    const rect = anchor.getBoundingClientRect();
    const width = menu?.offsetWidth ?? 0;
    const height = menu?.offsetHeight ?? 0;
    const below = rect.bottom + 2;
    const above = rect.top - height - 2;
    top = below + height > window.innerHeight - 4 && above >= 4 ? above : Math.min(below, window.innerHeight - height - 4);
    left = Math.max(4, Math.min(alignStart ? rect.left : rect.right - width, window.innerWidth - width - 4));
    const all = entries();
    (all.find((entry) => entry.getAttribute("role") === "menuitemradio" && entry.getAttribute("aria-checked") === "true") ?? all[0])?.focus();
  });

  const reasonId = (item: MenuItem) => `${uid}-${items.indexOf(item)}-reason`;

  function entries(): HTMLElement[] {
    return [...(menu?.querySelectorAll<HTMLElement>("[role=menuitem], [role=menuitemradio], [role=menuitemcheckbox]") ?? [])];
  }

  function close(refocus: boolean) {
    // Props are gone once `onclose` unmounts the menu.
    const target = focusBack ?? anchor;
    onclose();
    if (refocus && target.isConnected) target.focus();
  }

  function onkeydown(event: KeyboardEvent) {
    const all = entries();
    const index = all.indexOf(document.activeElement as HTMLElement);
    switch (event.key) {
      case "ArrowDown":
        all[(index + 1) % all.length]?.focus();
        break;
      case "ArrowUp":
        all[(index - 1 + all.length) % all.length]?.focus();
        break;
      case "Home":
        all[0]?.focus();
        break;
      case "End":
        all.at(-1)?.focus();
        break;
      case "Escape":
        close(true);
        break;
      case "Tab":
        close(true);
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  const opened = performance.now();
  const DOUBLE_CLICK_MS = 500;

  function onpointerdown(event: PointerEvent) {
    if (menu?.contains(event.target as Node)) return;
    if (!anchor.contains(event.target as Node)) {
      close(false);
      return;
    }
    // A double click's second press on the button leaves the menu open.
    if (event.timeStamp - opened < DOUBLE_CLICK_MS) return;
    swallowClick(anchor);
    close(true);
  }

  /** Stops the next click if it lands in `element`. The next press anywhere drops the watch, so a press that ends in no click leaves later clicks alone. */
  function swallowClick(element: HTMLElement) {
    const onclick = (event: MouseEvent) => {
      stop();
      if (!element.contains(event.target as Node)) return;
      event.stopImmediatePropagation();
      event.preventDefault();
    };
    const stop = () => {
      window.removeEventListener("click", onclick, true);
      window.removeEventListener("pointerdown", stop, true);
    };
    window.addEventListener("click", onclick, true);
    // The press that sets the watch has passed the window's capture phase, so only a later press drops it.
    window.addEventListener("pointerdown", stop, true);
  }

  function run(item: MenuItem, event: MouseEvent) {
    if (item.href !== undefined && (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)) {
      // The browser opens a modified click on a link itself, after this handler; the menu closes once it has.
      setTimeout(() => close(true));
      return;
    }
    // A double click's second press lands where the first press's item was, so it runs nothing.
    if (item.disabled || repeatedClick(event)) return;
    const target = focusBack ?? anchor;
    onclose();
    item.run(event);
    void tick().then(() => {
      if ((document.activeElement === null || document.activeElement === document.body) && target.isConnected) target.focus();
    });
  }
</script>

{#snippet content(item: MenuItem, keys: string[][])}
  {#if item.checked !== undefined}
    <span class="mark">{#if item.checked}<Icon name="check" size={15} />{/if}</span>
  {:else if item.icon !== undefined}
    <span class="mark"><Icon name={item.icon} size={15} /></span>
  {:else if marks}
    <span class="mark"></span>
  {/if}
  <span class="text">{item.label}</span>
  {#if item.count !== undefined}<span class="count">{item.count}</span>{/if}
  {#if keys[0] !== undefined}<span class="keys"><Kbd keys={keys[0].join(" ").replaceAll("+", " ")} /></span>{/if}
  {#if item.reason !== undefined}<span class="reason" class:marked={marks} id={reasonId(item)} aria-hidden="true">{item.reason}</span>{/if}
{/snippet}

<svelte:window
  onpointerdown={onpointerdown}
  onmousedown={(event) => {
    // Focus stays in the menu through a double click's second press on its button.
    if (anchor.contains(event.target as Node)) event.preventDefault();
  }}
  onblur={() => close(false)}
/>

<ul class="menu" role="menu" aria-label={label} bind:this={menu} style:top="{top}px" style:left="{left}px" {onkeydown}>
  {#if showLabel}
    {@const cut = label.indexOf(" · ")}
    <li class="label" aria-hidden="true">{#if cut > 0}<strong>{label.slice(0, cut)}</strong>{label.slice(cut)}{:else}{label}{/if}</li>
  {/if}
  {#each items as item (item.key ?? item.label)}
    {@const keys = item.action === undefined ? [] : (keyboard?.keys(item.action) ?? [])}
    {#if item.separated}<li class="separator" role="separator"></li>{/if}
    {@const shortcuts = item.action === undefined ? undefined : keyboard?.hint(item.action)["aria-keyshortcuts"]}
    <li role="none">
      {#if item.href === undefined}
        <button
          type="button"
          class="item"
          role={item.checked === undefined ? "menuitem" : item.checkbox ? "menuitemcheckbox" : "menuitemradio"}
          aria-checked={item.checked}
          class:danger={item.danger}
          aria-disabled={item.disabled || undefined}
          aria-describedby={item.reason === undefined ? undefined : reasonId(item)}
          tabindex="-1"
          aria-keyshortcuts={shortcuts}
          onclick={(event) => run(item, event)}
        >
          {@render content(item, keys)}
        </button>
      {:else}
        <a
          class="item"
          role="menuitem"
          href={item.href}
          class:danger={item.danger}
          tabindex="-1"
          aria-keyshortcuts={shortcuts}
          onclick={(event) => run(item, event)}
          onauxclick={(event) => event.button === 1 && run(item, event)}
        >
          {@render content(item, keys)}
        </a>
      {/if}
    </li>
  {/each}
</ul>

<style>
  .menu {
    position: fixed;
    z-index: 20;
    box-sizing: border-box;
    min-width: 220px;
    max-width: calc(100vw - 8px);
    max-height: calc(100vh - 8px);
    overflow-y: auto;
    margin: 0;
    padding: 5px;
    list-style: none;
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
    background: var(--raise);
    color: var(--text);
    box-shadow: var(--e2);
    animation: menu-in var(--t-base) var(--ease);
  }

  .label {
    margin: 0 -5px 5px;
    padding: 6px 14px 7px;
    border-bottom: 1px solid var(--line);
    color: var(--muted);
    font-size: var(--fs-sm);
  }

  .label strong {
    color: var(--text);
    font-weight: 600;
  }

  .item {
    box-sizing: border-box;
    display: flex;
    gap: 9px;
    align-items: center;
    width: 100%;
    min-height: 30px;
    padding: 0 9px;
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    text-decoration: none;
    white-space: nowrap;
    cursor: pointer;
  }

  .mark {
    display: grid;
    flex: none;
    width: 15px;
    color: var(--text2);
  }

  .text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .keys {
    display: flex;
    flex: none;
    gap: 4px;
    margin-left: var(--s4);
  }

  .count {
    flex: none;
    margin-left: var(--s4);
    color: var(--muted);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
  }

  .separator {
    height: 1px;
    margin: 5px -5px;
    background: var(--line);
  }

  .item[aria-disabled="true"] {
    cursor: default;
  }

  .item[aria-disabled="true"] > :not(.reason) {
    opacity: 0.45;
  }

  .item:has(.reason) {
    flex-wrap: wrap;
    row-gap: 0;
    padding-bottom: 5px;
  }

  .reason {
    flex-basis: 100%;
    color: var(--muted);
    font-size: var(--fs-sm);
    white-space: normal;
  }

  .reason.marked {
    padding-left: 24px;
  }

  .danger,
  .danger .mark {
    color: var(--danger);
  }

  .item:hover {
    background: var(--hover);
  }

  .item:focus {
    background: var(--tint);
    outline: none;
  }

  .item:focus-visible {
    outline: var(--focus);
    outline-offset: -2px;
  }

  @keyframes menu-in {
    from {
      opacity: 0;
    }
  }
</style>
