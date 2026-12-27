<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLButtonAttributes } from "svelte/elements";
  import Icon from "./Icon.svelte";
  import Kbd from "./Kbd.svelte";
  import type { IconName } from "./icons/icons.ts";

  interface Props extends HTMLButtonAttributes {
    variant?: "default" | "primary" | "quiet" | "danger";
    size?: "md" | "sm";
    icon?: IconName | undefined;
    label?: string | undefined;
    keys?: string | undefined;
    children?: Snippet;
    element?: HTMLButtonElement | undefined;
  }

  let { variant = "default", size = "md", icon, label, keys, children, element = $bindable(), class: className = "", type = "button", ...rest }: Props = $props();
</script>

<button
  bind:this={element}
  {type}
  class="btn {className}"
  class:sm={size === "sm"}
  class:primary={variant === "primary"}
  class:quiet={variant === "quiet"}
  class:danger={variant === "danger"}
  class:icon={children === undefined && label !== undefined}
  aria-label={children === undefined ? label : undefined}
  {...rest}
>
  {#if icon}<Icon name={icon} size={size === "sm" ? 15 : 16} />{/if}
  {@render children?.()}
  {#if keys}<Kbd {keys} />{/if}
</button>
