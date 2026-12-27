<script lang="ts">
  import { ICONS, type IconName } from "./icons/icons.ts";

  interface Props {
    name: IconName;
    size?: number;
    class?: string;
  }

  let { name, size = 16, class: className = "" }: Props = $props();
</script>

<svg class="lucide {className}" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
  {#each ICONS[name] as [tag, attributes], index (index)}
    {#if tag === "path"}<path {...attributes} />{:else if tag === "circle"}<circle {...attributes} />{:else if tag === "rect"}<rect {...attributes} />{:else if tag === "line"}<line {...attributes} />{:else}<polyline {...attributes} />{/if}
  {/each}
</svg>

<style>
  .lucide {
    flex: none;
  }
</style>
