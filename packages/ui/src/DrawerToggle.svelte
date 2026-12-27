<script lang="ts" module>
  import { getContext, setContext } from "svelte";

  const KEY = Symbol("drawer");

  export interface Drawer {
    readonly open: boolean;
    toggle(button: HTMLButtonElement): void;
  }

  export function setDrawer(drawer: Drawer): void {
    setContext(KEY, drawer);
  }
</script>

<script lang="ts">
  import Icon from "./Icon.svelte";

  const drawer = getContext<Drawer | undefined>(KEY);
  let button: HTMLButtonElement | undefined = $state();
</script>

{#if drawer}
  <button
    type="button"
    class="btn quiet icon toggle"
    aria-label="Library"
    aria-expanded={drawer.open}
    aria-controls="sidebar"
    bind:this={button}
    onclick={() => button && drawer.toggle(button)}><Icon name="panel-left" /></button
  >
{/if}

<style>
  .toggle {
    display: none;
    border-color: var(--line);
  }

  @media (width < 1100px) {
    .toggle {
      display: inline-flex;
    }
  }
</style>
