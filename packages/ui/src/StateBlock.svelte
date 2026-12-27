<script lang="ts">
  import type { Snippet } from "svelte";
  import Icon from "./Icon.svelte";
  import type { IconName } from "./icons/icons.ts";

  interface Props {
    title: string;
    line?: string | Snippet | undefined;
    icon?: IconName | undefined;
    children?: Snippet;
  }

  let { title, line, icon, children }: Props = $props();
</script>

<div class="state-block">
  {#if icon}<span class="state-icon"><Icon name={icon} size={18} /></span>{/if}
  <h2>{title}</h2>
  {#if typeof line === "string"}<p>{line}</p>{:else if line}<p>{@render line()}</p>{/if}
  {#if children}<div class="actions">{@render children()}</div>{/if}
</div>

<style>
  .state-icon {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    margin-bottom: var(--s2);
    border-radius: var(--r-pill);
    background: var(--sunk);
    color: var(--text2);
  }
</style>
