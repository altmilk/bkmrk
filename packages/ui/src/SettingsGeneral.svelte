<script lang="ts">
  import { repeatedClick } from "./clicks.ts";
  import Segmented from "./Segmented.svelte";
  import { SETTINGS, type SettingKey, type Settings, type SettingSpec } from "./settings.ts";
  import type { SettingsState } from "./source.ts";

  interface Props {
    info: SettingsState;
    refused: SettingKey | undefined;
    unsaved: SettingKey | undefined;
    drawn: number;
    /** Call it during the click or key that chose the value. */
    choose<K extends SettingKey>(key: K, value: Settings[K]): Promise<void>;
    onkeys(): void;
  }

  let { info, refused, unsaved, drawn, choose, onkeys }: Props = $props();

  const ROWS = (Object.entries(SETTINGS) as [SettingKey, SettingSpec][]).filter(([, spec]) => spec.section === "general");
  const isSwitch = (spec: SettingSpec) => Object.keys(spec.choices).length === 2 && "on" in spec.choices && "off" in spec.choices;
</script>

{#each ROWS as [key, spec] (key)}
  {@const current = info.settings[key]}
  <div class="row">
    <div class="text">
      <span class="label" id={`setting-${key}`}>{spec.label}</span>
      {#if spec.note}<p class="hint" id={`setting-${key}-note`}>{spec.note}</p>{/if}
    </div>
    <div class="control">
      {#if key === "singleKeys"}
        <button type="button" class="link" onclick={(event) => !repeatedClick(event) && onkeys()}>See keys</button>
      {/if}
      {#if isSwitch(spec)}
        {#key drawn}
          <input
            type="checkbox"
            role="switch"
            checked={current === "on"}
            aria-labelledby={`setting-${key}`}
            aria-describedby={spec.note ? `setting-${key}-note` : undefined}
            onclick={(event) => repeatedClick(event) && event.preventDefault()}
            onchange={(event) => void choose(key, (event.currentTarget.checked ? "on" : "off") as never)}
          />
        {/key}
      {:else}
        <Segmented label={spec.label} value={current} options={Object.entries(spec.choices).map(([value, label]) => ({ value, label }))} onchange={(value) => value !== current && void choose(key, value as never)} />
      {/if}
    </div>
  </div>
  {#if refused === key && key === "savedMark"}
    <div class="refused" role="status">
      <p class="problem">Needs permission to read tabs.</p>
      <button type="button" class="btn sm" onclick={(event) => !repeatedClick(event) && void choose("savedMark", "on")}>Allow</button>
    </div>
  {:else if unsaved === key}
    <p class="problem" role="status">Couldn't save the setting.</p>
  {/if}
{/each}

<style>
  .refused {
    display: flex;
    align-items: center;
    gap: var(--s3);
    padding: var(--s2) 0;
    border-bottom: 1px solid var(--line);
  }

  .refused .problem {
    flex: 1;
    margin: 0;
  }
</style>
