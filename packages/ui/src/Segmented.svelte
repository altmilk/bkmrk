<script lang="ts" generics="T extends string">
  import { repeatedClick } from "./clicks.ts";
  import Icon from "./Icon.svelte";
  import type { IconName } from "./icons/icons.ts";

  interface Option {
    value: T;
    label: string;
    icon?: IconName;
    attributes?: Record<string, string | undefined>;
  }

  interface Props {
    label: string;
    options: Option[];
    value: T;
    disabled?: boolean;
    /** Runs on a press of an option; a double click's second press and a held key's repeats run nothing. */
    onchange(value: T): void;
  }

  let { label, options, value, disabled = false, onchange }: Props = $props();
</script>

<div class="seg" role="group" aria-label={label}>
  {#each options as option (option.value)}
    <button
      type="button"
      class:icon={option.icon !== undefined}
      aria-pressed={option.value === value}
      {disabled}
      aria-label={option.icon !== undefined ? option.label : undefined}
      {...option.attributes}
      onclick={(event) => {
        if (!repeatedClick(event)) onchange(option.value);
      }}
    >
      {#if option.icon}<Icon name={option.icon} size={15} />{:else}{option.label}{/if}
    </button>
  {/each}
</div>
