<script lang="ts">
  import { repeatedClick } from "./clicks.ts";
  import { fileSize, recentText } from "./format.ts";
  import Icon from "./Icon.svelte";
  import { followLink } from "./link.ts";
  import Segmented from "./Segmented.svelte";
  import { BACKUPS_KEPT, SETTINGS, type SettingKey, type Settings } from "./settings.ts";
  import type { SettingsState } from "./source.ts";

  interface Props {
    info: SettingsState;
    /** The setting whose permission the browser refused; `backup` for Back up now too. */
    refused: SettingKey | undefined;
    unsaved: SettingKey | undefined;
    /** Call it during the click or key that chose the value. */
    choose<K extends SettingKey>(key: K, value: Settings[K]): Promise<void>;
    backUpNow(): Promise<void>;
    restore: { href: string; open(): void };
  }

  let { info, refused, unsaved, choose, backUpNow, restore }: Props = $props();

  const INTERRUPTED: Record<string, string> = {
    FILE_NO_SPACE: "The disk is full.",
    FILE_ACCESS_DENIED: "The browser can't write to the downloads folder.",
    FILE_TOO_LARGE: "The file is too large for the downloads folder's disk.",
    FILE_NAME_TOO_LONG: "The file's path is too long for the downloads folder.",
    FILE_FAILED: "The browser couldn't write the file.",
    USER_CANCELED: "The download was canceled.",
  };

  const backup = $derived(info.backup);
  const choice = $derived(info.settings.backup);
  const on = $derived(choice !== "off");

  const failureText = $derived.by(() => {
    const failure = backup.failure;
    if (failure === undefined) return undefined;
    switch (failure.reason) {
      case "permission":
        return "bkmrk no longer has permission to save files.";
      case "download":
        return INTERRUPTED[failure.detail ?? ""] ?? `The browser stopped the download (${failure.detail ?? "no reason given"}).`;
      case "unverified":
        return `The saved file didn't match the backup (${failure.detail ?? "no reason given"}), so bkmrk removed it.`;
      case "failed":
        return `The backup couldn't be written (${failure.detail ?? "no reason given"}).`;
    }
  });

  const inSentence = (time: number) => recentText(time).replace(/^(Today|Yesterday),/, (day) => day.toLowerCase());
</script>

<div class="row">
  <div class="text">
    <span class="label">{SETTINGS.backup.label}</span>
    <p class="hint" id="backup-note">
      {choice === "off" ? "Your browser will ask to let bkmrk save files." : `One file a ${choice === "weekly" ? "week" : "day"} in Downloads/bkmrk. bkmrk keeps the newest ${BACKUPS_KEPT}.`}
    </p>
  </div>
  <div class="control">
    <Segmented
      label={SETTINGS.backup.label}
      value={choice}
      options={Object.entries(SETTINGS.backup.choices).map(([value, label]) => ({ value: value as Settings["backup"], label, attributes: { "aria-describedby": "backup-note" } }))}
      onchange={(value) => value !== choice && void choose("backup", value)}
    />
  </div>
</div>
{#if refused === "backup"}
  <p class="problem" role="status">Backups need permission to save files.</p>
{:else if unsaved === "backup"}
  <p class="problem" role="status">Couldn't save the setting.</p>
{/if}

{#if on}
  <div class="row">
    <div class="text">
      <span class="label">Last backup</span>
      <p class="value" class:failed={!backup.running && backup.failure !== undefined} role="status">
        {#if backup.running}
          Backing up…
        {:else if backup.failure !== undefined && failureText !== undefined}
          <Icon name="triangle-alert" size={14} />{`Failed ${inSentence(backup.failure.time)}. ${failureText}${backup.failure.reason === "permission" ? "" : " bkmrk will try again within the hour."}`}
        {:else if backup.last !== undefined}
          {recentText(backup.last.time)} · <span class="file">{backup.last.file}</span> · {fileSize(backup.last.bytes)}
        {:else}
          No backup yet.
        {/if}
      </p>
    </div>
    <div class="control">
      <button type="button" class="btn" disabled={backup.running} onclick={(event) => !repeatedClick(event) && void backUpNow()}>
        <Icon name="refresh-cw" size={16} />
        {backup.failure?.reason === "permission" ? "Allow saving files" : "Back up now"}
      </button>
    </div>
  </div>
{/if}

<p class="fact"><Icon name="lock-open" size={16} />Backup files aren't encrypted, so anyone who can open them can read them. They stay on this device if you remove bkmrk.</p>

<div class="row">
  <div class="text">
    <span class="label">Restore</span>
    <p class="hint">Import a backup file.</p>
  </div>
  <div class="control">
    <a class="btn" href={restore.href} onclick={(event) => followLink(event, restore.open)}>Import and export<Icon name="arrow-right" size={16} /></a>
  </div>
</div>

<details>
  <summary><Icon name="chevron-down" size={16} />Details</summary>
  <dl>
    <div><dt>Includes</dt><dd>Your bookmarks with their page text, collections, tags, notes, and stars, and whether they're archived. Also your saved searches and rules.</dd></div>
    <div><dt>Doesn't include</dt><dd>History, removed bookmarks, settings, thumbnails, and icons.</dd></div>
    <div><dt>Rules</dt><dd>Come back turned off, without network access.</dd></div>
  </dl>
</details>

<style>
  .value {
    color: var(--muted);
    font-size: var(--fs-sm);
  }

  .value.failed {
    color: var(--danger);
  }

  .value :global(svg) {
    margin-right: 6px;
    vertical-align: -2px;
  }

  .file {
    overflow-wrap: anywhere;
  }

  a.btn {
    text-decoration: none;
  }

  details {
    padding: var(--s3) 0;
    border-bottom: 1px solid var(--line);
  }

  summary {
    display: inline-flex;
    align-items: center;
    gap: var(--s2);
    border-radius: var(--r-xs);
    font-size: var(--fs-lg);
    font-weight: 550;
    list-style: none;
    cursor: pointer;
  }

  summary::-webkit-details-marker {
    display: none;
  }

  summary :global(svg) {
    color: var(--muted);
    transform: rotate(-90deg);
    transition: transform var(--t-fast) var(--ease);
  }

  details[open] summary :global(svg) {
    transform: none;
  }

  summary:focus-visible {
    outline: var(--focus);
    outline-offset: 2px;
  }

  dl {
    display: grid;
    grid-template-columns: 104px minmax(0, 1fr);
    gap: 6px var(--s3);
    margin: var(--s3) 0 0 22px;
    font-size: var(--fs-md);
  }

  dl div {
    display: contents;
  }

  dt {
    color: var(--muted);
  }

  dd {
    margin: 0;
    color: var(--text2);
  }
</style>
