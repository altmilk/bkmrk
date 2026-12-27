<script lang="ts" module>
  import type { KeyAction } from "./keys.ts";

  /** Each new object replaces the toast shown and shows for the full time. */
  export interface ToastNotice {
    text: string;
    /** Marks a failure: the toast stays until dismissed or replaced. */
    failed?: boolean;
    button?: { label: string; run(): void; action?: KeyAction };
  }

  export const SHOWN_MS = 10_000;

  export function toastText(text: string): string {
    return text.endsWith(".") && !text.endsWith("..") ? text.slice(0, -1) : text;
  }
</script>

<script lang="ts">
  import { tick, untrack } from "svelte";
  import { repeatedClick } from "./clicks.ts";
  import Icon from "./Icon.svelte";
  import Kbd from "./Kbd.svelte";
  import { getKeyboard } from "./keyboard.svelte.ts";

  const keyboard = getKeyboard();

  interface Props {
    notice: ToastNotice | undefined;
    ondismiss(): void;
    floating?: boolean;
    /** Takes focus when a button that held it leaves and the element focused before the toast is gone. */
    onfocuslost?: () => void;
    /** A place in the viewport, such as an open picker's, that the floating toast rises above when it would cover it. */
    clear?: DOMRect | undefined;
  }

  let { notice, ondismiss, floating = true, onfocuslost, clear }: Props = $props();

  const text = $derived(notice === undefined ? "" : toastText(notice.text));
  const prefix = $derived(/^(Undid|Redid): /.exec(text)?.[1]);

  let root: HTMLDivElement | undefined = $state();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pointer = false;
  // Whether focus is in the toast, set by focus events and kept when the focused button leaves the page,
  // which fires no `focusout` in Firefox.
  let focused = false;
  let returnTo: HTMLElement | undefined;

  // Where the toast moves to clear `clear`. It keeps its place while the pointer or focus is on it, so a click that closes
  // the picker still lands on the button.
  let lift = $state<{ bottom?: number; left?: number }>();
  const held = () => pointer || root?.contains(document.activeElement) === true;
  $effect(() => {
    const avoid = clear;
    const shown = notice !== undefined;
    if (avoid === undefined || !shown || !floating) {
      if (!shown || !untrack(held)) lift = undefined;
      return;
    }
    lift = undefined;
    void tick().then(() => {
      const room = root?.offsetParent?.getBoundingClientRect();
      const box = root?.getBoundingClientRect();
      if (clear !== avoid || room === undefined || box === undefined) return;
      if (!(box.left < avoid.right && box.right > avoid.left && box.top < avoid.bottom && box.bottom > avoid.top)) return;
      const gap = 8;
      if (avoid.top - gap - box.height >= room.top + gap) lift = { bottom: room.bottom - avoid.top + gap };
      else if (room.right - avoid.right - 2 * gap >= box.width) lift = { left: avoid.right + gap + box.width / 2 - room.left };
      else if (avoid.left - room.left - 2 * gap >= box.width) lift = { left: avoid.left - gap - box.width / 2 - room.left };
      else lift = { bottom: Math.max(gap, room.bottom - avoid.bottom - gap - box.height) };
    });
  });

  function start() {
    clearTimeout(timer);
    if (clear === undefined && !held()) lift = undefined;
    if (notice !== undefined && !held() && notice.failed !== true) timer = setTimeout(ondismiss, SHOWN_MS);
  }

  function focusin(event: FocusEvent) {
    const from = event.relatedTarget;
    if (!focused && from instanceof HTMLElement && root?.contains(from) !== true) returnTo = from;
    focused = true;
    clearTimeout(timer);
  }

  function focusout(event: FocusEvent) {
    const button = event.target as Node;
    if (root?.contains(event.relatedTarget as Node | null) === true) return;
    // A button that leaves the page keeps `focused`, so the next effect returns focus.
    queueMicrotask(() => {
      if (button.isConnected) {
        focused = false;
        returnTo = undefined;
      }
      start();
    });
  }

  $effect(() => {
    void notice;
    if (focused && root?.contains(document.activeElement) !== true) {
      focused = false;
      const target = returnTo;
      returnTo = undefined;
      if (target?.isConnected === true) target.focus();
      else onfocuslost?.();
    }
    start();
    return () => clearTimeout(timer);
  });

  const keys = $derived.by(() => {
    const action = notice?.button?.action;
    const first = action === undefined ? undefined : keyboard?.keys(action)[0];
    return first?.join(" ").replaceAll("+", " ");
  });
</script>

<div
  bind:this={root}
  class="toast"
  class:floating
  class:shown={notice !== undefined}
  class:failed={notice?.failed}
  style:bottom={lift?.bottom === undefined ? undefined : `${lift.bottom}px`}
  style:left={lift?.left === undefined ? undefined : `${lift.left}px`}
  role="group"
  aria-label="Last change"
  onpointerenter={() => {
    pointer = true;
    clearTimeout(timer);
  }}
  onpointerleave={() => {
    pointer = false;
    start();
  }}
  onfocusin={focusin}
  onfocusout={focusout}
>
  {#if notice !== undefined}
    <span class="mark"><Icon name={notice.failed ? "triangle-alert" : "check"} /></span>
  {/if}
  <p class="toast-text" aria-live="polite" title={floating && notice !== undefined ? text : undefined}>{#if prefix}<span class="prefix">{prefix}:</span>{` ${text.slice(prefix.length + 2)}`}{:else}{text}{/if}</p>
  {#if notice?.button}
    {@const { label, run, action } = notice.button}
    <!-- A double click's second press lands on the button that replaced this one, such as Redo after Undo, so it does nothing. -->
    <button
      type="button"
      class="action"
      aria-keyshortcuts={action === undefined ? undefined : keyboard?.hint(action, label)["aria-keyshortcuts"]}
      onclick={(event) => {
        if (!repeatedClick(event)) run();
      }}
    >
      {label}
      {#if keys}<Kbd {keys} />{/if}
    </button>
  {/if}
  {#if notice?.failed}
    <button type="button" class="dismiss" aria-label="Dismiss" onclick={ondismiss}><Icon name="x" size={15} /></button>
  {/if}
</div>

<style>
  .toast {
    display: flex;
    align-items: center;
    gap: 10px;
    box-sizing: border-box;
    max-width: 100%;
    min-height: 40px;
    padding: 4px 8px 4px 14px;
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
    background: var(--raise);
    color: var(--text);
    box-shadow: var(--e2);
  }

  .toast.shown {
    animation: toast-in var(--t-base) var(--ease);
  }

  .floating {
    position: absolute;
    bottom: var(--toast-bottom, var(--s4));
    left: 50%;
    z-index: 12;
    height: 40px;
    width: max-content;
    max-width: min(40rem, calc(100% - 2rem));
    transform: translateX(-50%);
  }

  /* The live region must exist before its text arrives, so the toast hides by collapsing, not by leaving the page. */
  .toast:not(.shown) {
    position: fixed;
    width: 1px;
    min-height: 0;
    height: 1px;
    padding: 0;
    border: none;
    overflow: hidden;
    clip-path: inset(50%);
    box-shadow: none;
  }

  .mark {
    display: grid;
    flex: none;
    color: var(--accent);
  }

  .failed .mark {
    color: var(--danger);
  }

  .toast-text {
    flex: 1;
    min-width: 0;
    margin: 0;
    padding: 2px 0;
    overflow-wrap: anywhere;
  }

  .prefix {
    color: var(--muted);
  }

  .floating .toast-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  button {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 6px;
    box-sizing: border-box;
    height: 28px;
    padding: 0 6px;
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--accent);
    font: inherit;
    font-weight: 550;
    cursor: pointer;
  }

  .dismiss {
    width: 28px;
    justify-content: center;
    padding: 0;
    color: var(--text2);
  }

  button:hover {
    background: var(--hover);
  }

  button:focus-visible {
    outline: var(--focus);
    outline-offset: 1px;
  }

  @keyframes toast-in {
    from {
      opacity: 0;
    }
  }
</style>
