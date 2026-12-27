<script lang="ts">
  import { onMount } from "svelte";
  import Icon from "./Icon.svelte";
  import { groupRows, MANAGER_GROUPS, strokeCap, type KeyGroup } from "./keys.ts";

  interface Props {
    commands: { label: string; shortcut: string | undefined }[] | undefined;
    mac: boolean;
    singleKeys: boolean;
    onsinglekeys(on: boolean): void;
    onclose(): void;
  }

  let { commands, mac, singleKeys, onsinglekeys, onclose }: Props = $props();

  let dialog: HTMLDialogElement | undefined = $state();

  const lines = (group: KeyGroup) => groupRows(group, mac, singleKeys).map((row) => ({ ...row, keys: row.keys.map((strokes, k) => ({ strokes, or: k > 0 && row.of[k - 1] === row.of[k] })) }));
  const groups = $derived([...MANAGER_GROUPS.map((group) => ({ group: group as string, lines: lines(group) })), { group: "Popup", lines: lines("Popup") }].filter(({ lines }) => lines.length > 0));

  /** A browser shortcut's keys, as key caps show them: `Alt Shift K`, or on macOS the symbols the browser reports. */
  const caps = (shortcut: string) => (mac ? shortcut : shortcut.replaceAll("+", " "));

  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;

  onMount(() => {
    dialog?.showModal();
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  });

  function onkeydown(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    // Closes here rather than through the dialog's `cancel`, so the manager doesn't also read this Escape.
    event.preventDefault();
    event.stopPropagation();
    onclose();
  }
</script>

{#snippet keyLine(label: string, keys: { strokes: string[]; or: boolean }[])}
  <div class="line">
    <dt>{label}</dt>
    <dd>
      {#each keys as { strokes, or }, k (k)}{#if or}<span class="or">or</span>{/if}{#each strokes as stroke, s (s)}{#if s > 0}<span class="or">then</span>{/if}<kbd>{strokeCap(stroke)}</kbd>{/each}{/each}
    </dd>
  </div>
{/snippet}

<dialog bind:this={dialog} class="keys-sheet" aria-labelledby="keys-title" {onkeydown} oncancel={(event) => event.preventDefault()}>
  <header>
    <h2 id="keys-title">Keys</h2>
    <button type="button" class="btn icon quiet" aria-label="Close" onclick={onclose}><Icon name="x" /></button>
  </header>
  <!-- Focusable, so the keyboard scrolls it. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="groups" tabindex="0">
    {#each groups as { group, lines } (group)}
      {#if group === "Popup"}
        <section aria-labelledby="keys-browser">
          <h3 id="keys-browser">Browser</h3>
          {#if commands === undefined}
            <p class="note">Loading…</p>
          {:else}
            <dl aria-labelledby="keys-browser">
              {#each commands as command (command.label)}
                <div class="line">
                  <dt>{command.label}</dt>
                  <dd>{#if command.shortcut}<kbd>{caps(command.shortcut)}</kbd>{:else}<span class="note">Not set</span>{/if}</dd>
                </div>
              {/each}
            </dl>
          {/if}
        </section>
      {/if}
      {@const id = `keys-${group.toLowerCase().replaceAll(" ", "-")}`}
      <section aria-labelledby={id}>
        <h3 {id}>{group}</h3>
        <dl aria-labelledby={id}>
          {#each lines as line (line.label)}{@render keyLine(line.label, line.keys)}{/each}
        </dl>
      </section>
    {/each}
  </div>
  <footer>
    <label class="switch">
      <input type="checkbox" role="switch" checked={singleKeys} onchange={(event) => onsinglekeys(event.currentTarget.checked)} />
      <span>Single-key shortcuts</span>
    </label>
    <p class="note">Browser keys are set in the browser's extension shortcuts.</p>
  </footer>
</dialog>

<style>
  .keys-sheet {
    width: min(980px, calc(100vw - 2rem));
    max-height: calc(100vh - 80px);
    box-sizing: border-box;
    margin: 40px auto auto;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: var(--r-xl);
    background: var(--raise);
    color: var(--text);
    box-shadow: var(--e3);
  }

  @media (width >= 1100px) {
    .keys-sheet {
      width: min(980px, calc(100vw - var(--side-w) - 2rem));
      translate: calc(var(--side-w) / 2) 0;
    }
  }

  .keys-sheet[open] {
    display: flex;
    flex-direction: column;
  }

  .keys-sheet::backdrop {
    background: var(--scrim);
  }

  header,
  footer {
    display: flex;
    flex: none;
    align-items: center;
    justify-content: space-between;
    gap: var(--s4);
    padding: var(--s3) var(--s5);
  }

  header {
    border-bottom: 1px solid var(--line);
  }

  footer {
    flex-wrap: wrap;
    border-top: 1px solid var(--line);
  }

  h2 {
    margin: 0;
    font-size: var(--fs-xl);
    font-weight: 650;
  }

  h3 {
    margin: 0 0 var(--s1);
    color: var(--muted);
    font-size: var(--fs-sm);
    font-weight: 600;
  }

  .groups {
    min-height: 0;
    padding: var(--s4) var(--s5);
    overflow-y: auto;
    columns: 4 200px;
    column-gap: var(--s8);
  }

  .groups:focus-visible {
    outline: var(--focus);
    outline-offset: -2px;
  }

  section {
    margin-bottom: var(--s4);
    break-inside: avoid;
  }

  dl {
    margin: 0;
  }

  .line {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s3);
    min-height: 25px;
  }

  dt,
  dd {
    margin: 0;
  }

  dd {
    display: flex;
    flex: none;
    flex-wrap: wrap;
    gap: 4px;
    align-items: center;
    justify-content: flex-end;
    max-width: 60%;
  }

  .or,
  .note {
    color: var(--muted);
    font-size: var(--fs-sm);
  }

  .note {
    margin: 0;
  }

  .switch {
    display: inline-flex;
    gap: var(--s2);
    align-items: center;
    cursor: pointer;
  }
</style>
