<script module lang="ts">
  import { getContext, setContext } from "svelte";

  const CLOSED = Symbol("dialog closed");

  /** Calls `after` each time a dialog inside the calling component closes, once its `onclose` has run. */
  export function afterDialogsClose(after: () => void): void {
    setContext(CLOSED, after);
  }
</script>

<script lang="ts">
  import { onMount, untrack } from "svelte";

  interface Props {
    title: string;
    field?: { label: string; value: string } | undefined;
    choice?: { label: string; options: { value: string; label: string }[]; value: string } | undefined;
    check?: { label: string; checked: boolean } | undefined;
    toggle?: { label: string; note: string; checked: boolean; ontoggle?: (checked: boolean) => void } | undefined;
    message?: string | undefined;
    facts?: readonly string[] | undefined;
    code?: string | undefined;
    note?: ((text: string) => string | undefined) | undefined;
    confirm: string;
    danger?: boolean | undefined;
    /** Runs in the submit event's handler; resolves with a problem to show, or `undefined` to close. */
    onsubmit(values: { text: string; choice: string; checked: boolean; toggled: boolean }): Promise<string | undefined>;
    onclose(): void;
  }

  let { title, field, choice, check, toggle, message, facts, code, note, confirm, danger = false, onsubmit, onclose }: Props = $props();

  // Removing an open dialog from the page fires no `close` event, so its component reports the close itself.
  const closed = getContext<(() => void) | undefined>(CLOSED);

  // Escape can close the dialog while its action runs, whose end closes it too.
  let ended = false;

  function close() {
    if (ended) return;
    ended = true;
    onclose();
    closed?.();
  }

  let dialog: HTMLDialogElement | undefined = $state();
  let text = $state(untrack(() => field?.value ?? ""));
  let chosen = $state(untrack(() => choice?.value ?? ""));
  let checked = $state(untrack(() => check?.checked ?? false));
  let toggled = $state(untrack(() => toggle?.checked ?? false));
  let problem = $state<string>();
  let busy = $state(false);
  const noted = $derived(note?.(text));
  const described = $derived([problem ? "dialog-problem" : undefined, noted ? "dialog-note" : undefined].filter((id) => id !== undefined).join(" ") || undefined);

  onMount(() => {
    dialog?.showModal();
    const input = dialog?.querySelector<HTMLInputElement>("input");
    input?.select();
  });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    busy = true;
    try {
      problem = await onsubmit({ text, choice: chosen, checked, toggled });
    } finally {
      busy = false;
    }
    if (problem === undefined) close();
  }

  function onkeydown(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    // Closes here rather than through the dialog's `cancel`, so the manager doesn't also read this Escape.
    event.preventDefault();
    event.stopPropagation();
    close();
  }
</script>

<dialog bind:this={dialog} aria-labelledby="dialog-title" {onkeydown} oncancel={(event) => event.preventDefault()}>
  <form onsubmit={submit}>
    <h2 id="dialog-title">{title}</h2>
    {#if message}
      <p class="message">{message}</p>
    {/if}
    {#if facts}
      <ul class="facts">
        {#each facts as fact (fact)}<li>{fact}</li>{/each}
      </ul>
    {/if}
    {#if field}
      <label class="field-label" for="dialog-text">{field.label}</label>
      <input id="dialog-text" class="input" type="text" autocomplete="off" bind:value={text} oninput={() => (problem = undefined)} aria-invalid={problem !== undefined} aria-describedby={described} />
      {#if noted}<p id="dialog-note" class="note">{noted}</p>{/if}
    {/if}
    {#if code}
      <code class="code">{code}</code>
    {/if}
    {#if choice}
      <label class="field-label" for="dialog-choice">{choice.label}</label>
      <select id="dialog-choice" class="input" bind:value={chosen}>
        {#each choice.options as option (option.value)}
          <option value={option.value}>{option.label}</option>
        {/each}
      </select>
    {/if}
    {#if check}
      <label class="check"><input type="checkbox" bind:checked />{check.label}</label>
    {/if}
    {#if toggle}
      <label class="check"
        ><input type="checkbox" role="switch" bind:checked={toggled} aria-describedby="dialog-toggle-note" onchange={() => toggle.ontoggle?.(toggled)} />{toggle.label}</label
      >
      <p id="dialog-toggle-note" class="note toggle-note">{toggle.note}</p>
    {/if}
    {#if problem}
      <p id="dialog-problem" class="problem" role="alert">{problem}</p>
    {/if}
    <div class="buttons">
      <button class="btn" type="button" onclick={close}>Cancel</button>
      <button type="submit" class="btn" class:primary={!danger} class:danger disabled={busy}>{confirm}</button>
    </div>
  </form>
</dialog>

<style>
  dialog {
    width: min(420px, calc(100vw - 2rem));
    box-sizing: border-box;
    padding: 18px 20px 16px;
    border: 1px solid var(--line);
    border-radius: var(--r-xl);
    background: var(--raise);
    color: var(--text);
    box-shadow: var(--e3);
  }

  dialog[open] {
    animation: dialog-in var(--t-base) var(--ease);
  }

  dialog::backdrop {
    background: var(--scrim);
  }

  form {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  h2 {
    margin: 0 0 2px;
    font-size: 16px;
    font-weight: 650;
    letter-spacing: -0.01em;
    overflow-wrap: anywhere;
  }

  p {
    margin: 0;
  }

  .message {
    color: var(--text2);
    line-height: 1.5;
    overflow-wrap: anywhere;
  }

  .facts {
    display: grid;
    gap: 4px;
    margin: 4px 0 0;
    padding-left: 18px;
    color: var(--text2);
    line-height: 1.5;
  }

  .code {
    margin-top: 6px;
    padding: 6px var(--s2);
    border-radius: var(--r-sm);
    background: var(--sunk);
    color: var(--text2);
    font: var(--fs-sm) / 1.5 var(--mono);
    overflow-wrap: anywhere;
  }

  .field-label {
    margin-top: 6px;
    font-weight: 400;
  }

  .check {
    display: flex;
    align-items: center;
    gap: var(--s2);
    margin-top: 6px;
  }

  .note {
    color: var(--text2);
    font-size: var(--fs-sm);
    line-height: 1.5;
  }

  .toggle-note {
    padding-left: calc(28px + var(--s2));
  }

  .problem {
    font-size: var(--fs-sm);
    color: var(--danger);
  }

  .buttons {
    display: flex;
    justify-content: flex-end;
    gap: var(--s2);
    margin-top: 12px;
  }

  @keyframes dialog-in {
    from {
      opacity: 0;
    }
  }
</style>
