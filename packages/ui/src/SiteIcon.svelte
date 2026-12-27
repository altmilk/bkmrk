<script lang="ts">
  import { siteLetter, siteTone } from "./images.ts";

  interface Props {
    /** An object URL; without one, a letter tile shows. */
    src: string | undefined;
    site: string;
  }

  let { src, site }: Props = $props();
</script>

{#if src !== undefined}
  <img class="icon" {src} alt="" draggable="false" />
{:else}
  <!-- The letter is generated content, so it stays out of the row's text. -->
  <span class="icon letter" style:background={siteTone(site)} data-letter={siteLetter(site)} aria-hidden="true"></span>
{/if}

<style>
  .icon {
    flex: none;
    width: var(--icon-size, 1rem);
    height: var(--icon-size, 1rem);
    border-radius: var(--r-xs);
    object-fit: contain;
  }

  .letter {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--bg);
    font-size: calc(var(--icon-size, 1rem) * 0.68);
    font-weight: 600;
    line-height: 1;
  }

  .letter::before {
    content: attr(data-letter);
  }
</style>
