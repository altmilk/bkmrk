<script lang="ts">
  import { onMount } from "svelte";
  import { fileSize, recentText } from "./format.ts";
  import Icon from "./Icon.svelte";
  import { LICENSE } from "./sites.ts";
  import type { SettingsSource, SettingsState } from "./source.ts";

  interface Props {
    settings: SettingsSource;
    info: SettingsState;
    report(error: unknown): void;
  }

  let { settings, info, report }: Props = $props();

  let storage = $state<number>();

  onMount(() => {
    settings.about.storage().then((bytes) => (storage = bytes), report);
  });
</script>

<dl>
  <div><dt>Version</dt><dd>{settings.about.version}</dd></div>
  {#if storage !== undefined}
    <div><dt>Storage</dt><dd>{fileSize(storage)} on this device</dd></div>
  {/if}
  <div><dt>History</dt><dd>Keeps {settings.about.historyDays} days</dd></div>
  {#if info.saved !== undefined}
    <div><dt>Last backup</dt><dd>{recentText(info.saved)}</dd></div>
  {/if}
  {#if LICENSE !== undefined}
    <div><dt>License</dt><dd>{LICENSE}</dd></div>
  {/if}
  <div>
    <dt>Help</dt>
    <dd class="links">
      <a href={settings.about.docs} target="_blank" rel="noreferrer">Documentation</a>
      {#if settings.about.source !== undefined}
        <a href={settings.about.source} target="_blank" rel="noreferrer">Source code</a>
      {/if}
      <a href={settings.about.licenses} target="_blank">Open source licenses</a>
    </dd>
  </div>
</dl>
<p class="fact"><Icon name="lock" size={16} />Everything stays on this device.</p>

<style>
  dl {
    display: grid;
    grid-template-columns: 150px minmax(0, 1fr);
    margin: var(--s1) 0 0;
    font-size: var(--fs-lg);
  }

  dl div {
    display: contents;
  }

  dt,
  dd {
    padding: 10px 0;
    border-bottom: 1px solid var(--line);
  }

  dt {
    color: var(--text2);
  }

  dd {
    margin: 0;
    color: var(--text);
  }

  .links {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s1) var(--s3);
  }

  a {
    border-radius: var(--r-xs);
    color: var(--accent);
    font-weight: 500;
    text-underline-offset: 2px;
  }

  a:focus-visible {
    outline: var(--focus);
    outline-offset: 1px;
  }

  @media (width < 480px) {
    .links a {
      display: inline-flex;
      align-items: center;
      min-height: 24px;
    }
  }
</style>
