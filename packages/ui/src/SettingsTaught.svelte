<script lang="ts">
  import { onMount } from "svelte";
  import { repeatedClick } from "./clicks.ts";
  import { dayText } from "./format.ts";
  import Icon from "./Icon.svelte";
  import SiteIcon from "./SiteIcon.svelte";
  import type { SettingsSource } from "./source.ts";

  interface Props {
    patterns: SettingsSource["patterns"];
    report(error: unknown): void;
  }

  let { patterns, report }: Props = $props();

  let taught = $state.raw<{ host: string; taught: number }[]>();
  let failed = $state<"read" | "remove">();
  let removing = $state.raw(new Set<string>());

  onMount(() => {
    patterns.list().then(
      (list) => (taught = list),
      (error: unknown) => {
        failed = "read";
        report(error);
      },
    );
  });

  async function forget(host: string) {
    failed = undefined;
    removing = new Set([...removing, host]);
    try {
      await patterns.remove(host);
      taught = await patterns.list();
    } catch (error) {
      failed = "remove";
      report(error);
    } finally {
      removing = new Set([...removing].filter((found) => found !== host));
    }
  }
</script>

<p class="intro">Sites where you picked a post. bkmrk finds the posts there on its own now.</p>
{#if failed === "read"}
  <p class="problem">Couldn't load your post sites.</p>
{:else if taught === undefined}
  <p class="hint" role="status">Loading…</p>
{:else if taught.length === 0}
  <p class="empty">None yet. If bkmrk misses the posts on a site, choose Pick a post in the popup.</p>
{:else}
  <ul>
    {#each taught as site (site.host)}
      <li class="row">
        <div class="text">
          <SiteIcon src={undefined} site={site.host} />
          <span class="host">{site.host}</span>
          <span class="when">Added {dayText(site.taught)}</span>
        </div>
        <div class="control">
          <button type="button" class="btn sm" aria-label={`Remove ${site.host}`} disabled={removing.has(site.host)} onclick={(event) => !repeatedClick(event) && void forget(site.host)}>Remove</button>
        </div>
      </li>
    {/each}
  </ul>
  {#if failed === "remove"}<p class="problem" role="status">Couldn't remove the site.</p>{/if}
  <p class="fact"><Icon name="info" size={16} />If you remove a site, the posts you saved from it stay.</p>
{/if}

<style>
  .intro {
    margin: 0 0 var(--s2);
    color: var(--text2);
    font-size: var(--fs-md);
  }

  .empty {
    margin: var(--s3) 0 0;
    color: var(--text2);
    font-size: var(--fs-md);
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li.row {
    min-height: 44px;
  }

  li .text {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }

  .host {
    overflow: hidden;
    font-size: var(--fs-lg);
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .when {
    flex: none;
    color: var(--muted);
    font-size: var(--fs-md);
  }
</style>
