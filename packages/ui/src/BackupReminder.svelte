<script lang="ts">
  import { onMount } from "svelte";
  import Icon from "./Icon.svelte";
  import type { SettingsSource, SettingsState } from "./source.ts";

  interface Props {
    settings: SettingsSource;
    library: number | undefined;
    onsettings(): void;
    onexport(): void;
    report(error: unknown): void;
  }

  let { settings, library, onsettings, onexport, report }: Props = $props();

  const LIBRARY = 50;
  const HOLD_MS = 30 * 24 * 60 * 60 * 1000;

  let info = $state.raw<SettingsState>();

  const shown = $derived.by(() => {
    if (info === undefined || library === undefined || library <= LIBRARY || info.settings.backup !== "off") return false;
    const now = Date.now();
    return (info.saved === undefined || now - info.saved > HOLD_MS) && (info.dismissed === undefined || now - info.dismissed > HOLD_MS);
  });

  const failing = $derived(info !== undefined && info.settings.backup !== "off" && info.backup.failure !== undefined);

  onMount(() => {
    settings.read().then((read) => (info = read), report);
    return settings.subscribe((next) => (info = next));
  });

  async function dismiss() {
    try {
      info = await settings.dismissReminder();
    } catch (error) {
      report(error);
    }
  }
</script>

{#if failing}
  <div class="strip" role="note">
    <p>The last backup failed.</p>
    <button type="button" class="btn sm quiet" onclick={onsettings}>See why</button>
  </div>
{:else if shown && info}
  <div class="strip" role="note">
    <p>{info.saved === undefined ? "No backup yet." : "No backup in 30 days."} Your library lives only in this browser.</p>
    <button type="button" class="btn sm quiet" onclick={onsettings}>Turn on backups</button>
    <button type="button" class="btn sm quiet" onclick={onexport}>Export now</button>
    <button type="button" class="btn sm quiet icon" aria-label="Dismiss" title="Dismiss" onclick={() => void dismiss()}><Icon name="x" size={15} /></button>
  </div>
{/if}

<style>
  .strip {
    background: var(--side);
  }

  p {
    flex: 1 1 20rem;
    margin: 0;
  }
</style>
