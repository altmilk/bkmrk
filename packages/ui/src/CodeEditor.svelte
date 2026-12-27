<script lang="ts">
  import { onMount, untrack } from "svelte";
  import type { CodeEditor, Marked } from "./code-editor.ts";

  interface Props {
    text: string;
    label: string;
    describedBy: string;
    marked: Marked | undefined;
    onchange(text: string): void;
    onblur(): void;
    onreference(): void;
  }

  let { text, label, describedBy, marked, onchange, onblur, onreference }: Props = $props();

  let host: HTMLDivElement | undefined = $state();
  let editor = $state.raw<CodeEditor>();
  let failed = $state(false);

  onMount(() => {
    let destroyed = false;
    import("./code-editor.ts").then(
      ({ createCodeEditor }) => {
        if (destroyed || host === undefined) return;
        editor = untrack(() => createCodeEditor(host as HTMLDivElement, { text, label, describedBy, onchange, onblur, onreference }));
      },
      () => (failed = true),
    );
    return () => {
      destroyed = true;
      editor?.destroy();
    };
  });

  $effect(() => {
    const wanted = text;
    if (editor !== undefined && untrack(() => editor?.text()) !== wanted) editor.setText(wanted);
  });

  $effect(() => {
    editor?.mark(marked);
  });
</script>

<div class="code" bind:this={host} aria-busy={editor === undefined}>
  {#if failed}
    <p class="note">Couldn't load the editor.</p>
  {/if}
</div>

<style>
  .code {
    box-sizing: border-box;
    height: 100%;
    min-height: 0;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    overflow: hidden;
    background: var(--sunk);
  }

  .code:focus-within {
    border-color: var(--accent);
    outline: var(--focus);
    outline-offset: -1px;
  }

  .note {
    margin: 0;
    padding: 1rem;
    color: var(--danger);
  }
</style>
