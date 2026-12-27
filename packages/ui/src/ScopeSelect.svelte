<script lang="ts" module>
  import type { IconName } from "./icons/icons.ts";

  export interface ScopeOption {
    value: string;
    label: string;
    icon?: IconName;
    count?: string;
    group?: "Collections" | "Tags" | "Saved searches";
  }
</script>

<script lang="ts">
  import Icon from "./Icon.svelte";
  import Menu, { type MenuItem } from "./Menu.svelte";

  interface Props {
    name: string;
    options: readonly ScopeOption[];
    value: string;
    header: string;
    disabled?: boolean;
    warning?: string | undefined;
    plain?: boolean;
    /** Called during the click that chose the value. */
    onchange(value: string, event: MouseEvent | undefined): void;
  }

  let { name, options, value, header, disabled = false, warning, plain = false, onchange }: Props = $props();
  const uid = $props.id();

  let button: HTMLButtonElement | undefined = $state();
  let open = $state(false);

  const chosen = $derived(options.find((option) => option.value === value));

  const items = $derived(
    options.map(
      (option, i): MenuItem => ({
        label: option.label,
        key: option.value,
        checked: option.value === value,
        ...(option.icon !== undefined && { icon: option.icon }),
        ...(option.count !== undefined && { count: option.count }),
        separated: i > 0 && option.group !== undefined && option.group !== options[i - 1]?.group,
        run: (event) => {
          if (option.value !== value) onchange(option.value, event);
        },
      }),
    ),
  );
</script>

<button
  type="button"
  class="pill"
  bind:this={button}
  {disabled}
  aria-haspopup="menu"
  aria-expanded={open}
  aria-describedby={warning === undefined ? undefined : `${uid}-warning`}
  onclick={() => (open = !open)}
>
  <span class="name">{name}</span>
  {#if chosen?.icon && !plain}<Icon name={chosen.icon} size={14} />{/if}
  <span class="value">{chosen?.label ?? ""}</span>
  {#if chosen?.count !== undefined}<span class="count">{chosen.count}</span>{/if}
  {#if warning !== undefined}<span class="warning"><Icon name="triangle-alert" size={14} /><span class="visually-hidden" id={`${uid}-warning`}>{warning}</span></span>{/if}
  <Icon name="chevron-down" size={14} />
</button>

{#if open && button}
  <Menu anchor={button} label={header} showLabel={header !== name} alignStart {items} onclose={() => (open = false)} />
{/if}

<style>
  .pill {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 6px;
    box-sizing: border-box;
    max-width: 100%;
    height: var(--ctl-h);
    padding: 0 10px;
    border: 1px solid var(--ctl);
    border-radius: var(--r-md);
    background: var(--bg);
    color: var(--text2);
    font: inherit;
    font-size: var(--fs-md);
    cursor: pointer;
  }

  .pill:hover:not(:disabled) {
    background: var(--hover);
  }

  .pill:focus-visible {
    outline: var(--focus);
    outline-offset: 1px;
  }

  .pill:disabled {
    cursor: default;
    opacity: 0.45;
  }

  .name {
    color: var(--muted);
  }

  .value {
    min-width: 0;
    overflow: hidden;
    color: var(--text);
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .count {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }

  .warning {
    display: inline-flex;
    color: var(--warn);
  }
</style>
