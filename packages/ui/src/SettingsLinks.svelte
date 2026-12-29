<script lang="ts">
  import { onMount } from "svelte";
  import { repeatedClick } from "./clicks.ts";
  import { recentText } from "./format.ts";
  import Icon from "./Icon.svelte";
  import { followLink } from "./link.ts";
  import { pausedChecks, type LinkSummary } from "./links.ts";
  import { SETTINGS, type SettingKey, type Settings } from "./settings.ts";
  import type { LinkSource, Notice, SettingsState } from "./source.ts";

  interface Props {
    info: SettingsState;
    links: LinkSource;
    refused: SettingKey | undefined;
    unsaved: SettingKey | undefined;
    drawn: number;
    /** Call it during the click or key that chose the value. */
    choose<K extends SettingKey>(key: K, value: Settings[K]): Promise<void>;
    broken: { href: string; open(): void };
    subscribe(listener: (notice: Notice) => void): () => void;
    report(error: unknown): void;
  }

  let { info, links, refused, unsaved, drawn, choose, broken, subscribe, report }: Props = $props();

  const on = $derived(info.settings.linkCheck === "on");
  const follow = $derived(info.settings.linkRedirects === "on");
  let summary = $state.raw<LinkSummary>();
  let queued = $state(false);
  let now = $state(Date.now());

  async function load() {
    try {
      summary = await links.summary();
      now = Date.now();
    } catch (error) {
      report(error);
    }
  }

  onMount(() => {
    void load();
    let waiting: ReturnType<typeof setTimeout> | undefined;
    // Link checks post a notice per batch; reading the summary once a second at most keeps a pass from flooding the background.
    const stop = subscribe((notice) => {
      if (notice.links === undefined || waiting !== undefined) return;
      waiting = setTimeout(() => {
        waiting = undefined;
        void load();
      }, 1000);
    });
    const clock = setInterval(() => void load(), 60_000);
    return () => {
      stop();
      clearTimeout(waiting);
      clearInterval(clock);
    };
  });

  $effect(() => {
    void info.settings.linkCheck;
    void load();
  });

  async function checkAll() {
    try {
      summary = await links.checkAll();
      queued = true;
    } catch (error) {
      report(error);
    }
  }

  function untilText(time: number): string {
    const minutes = Math.round((time - now) / 60_000);
    if (minutes < 1) return "soon";
    if (minutes < 60) return `in ${minutes} min`;
    return `in ${Math.round(minutes / 60)} h`;
  }

  const consent = $derived(summary?.consent ?? "given");

  const statusText = $derived.by(() => {
    if (summary === undefined) return "Loading…";
    const parts = [`Checked ${summary.checked.toLocaleString()} of ${summary.total.toLocaleString()}`, `${summary.broken.toLocaleString()} broken`];
    if (summary.running) parts.push("checking now");
    else if (summary.next !== undefined) parts.push(`next check ${untilText(summary.next)}`);
    if (summary.aside?.why === "offline") parts.push("last check didn't count: you seemed to be offline");
    return parts.join(" · ");
  });

  const slowText = $derived.by(() => {
    const slow = summary?.slow;
    if (slow === undefined || slow.length === 0) return undefined;
    const [first] = slow;
    if (slow.length === 1 && first !== undefined) return `${first.site} has ${first.bookmarks.toLocaleString()} bookmarks, so bkmrk checks each of them about every ${first.days} days.`;
    const names = slow.slice(0, 3).map((each) => each.site);
    const more = slow.length > 3 ? ` and ${slow.length - 3} more` : "";
    return `${names.join(", ")}${more} have too many bookmarks to check in 30 days, so it can take up to ${Math.max(...slow.map((each) => each.days))} days before bkmrk checks one again.`;
  });

  const asideText = $derived.by(() => {
    const aside = summary?.aside;
    if (aside === undefined || aside.why === "offline") return undefined;
    const results = aside.count === 1 ? "1 result" : `${aside.count.toLocaleString()} results`;
    return aside.why === "alike"
      ? `${results} didn't count, because several sites sent the same page or started redirecting at once. A Wi-Fi sign-in page or a network filter can cause that. bkmrk will check again tomorrow.`
      : `${results} didn't count, because no other site responded either and you may have been offline. bkmrk will check again tomorrow.`;
  });
</script>

<div class="row">
  <div class="text">
    <span class="label" id="setting-linkCheck">{SETTINGS.linkCheck.label}</span>
    <p class="hint" id="setting-linkCheck-note">bkmrk visits your bookmarked pages about once a month and marks the ones that are gone. The visits come from this browser, and sites can see them.</p>
  </div>
  <div class="control">
    {#key drawn}
      <input
        type="checkbox"
        role="switch"
        checked={on}
        aria-labelledby="setting-linkCheck"
        aria-describedby="setting-linkCheck-note"
        onclick={(event) => repeatedClick(event) && event.preventDefault()}
        onchange={(event) => void choose("linkCheck", event.currentTarget.checked ? "on" : "off")}
      />
    {/key}
  </div>
</div>
{#if consent === "unavailable" && (on || refused === "linkCheck")}
  <p class="problem" role="status">{pausedChecks(consent)}</p>
{:else if refused === "linkCheck" || (on && consent === "missing")}
  <div class="refused" role="status">
    <p class="problem">{#if consent === "given"}Needs access to all sites.{:else if on}{pausedChecks("missing")}{:else}Needs access to all sites and your consent to send bookmarks' addresses to their sites.{/if}</p>
    <button type="button" class="btn sm" onclick={(event) => !repeatedClick(event) && void choose("linkCheck", "on")}>Allow</button>
  </div>
{:else if unsaved === "linkCheck"}
  <p class="problem" role="status">Couldn't save the setting.</p>
{/if}

{#if on}
  <div class="row">
    <div class="text">
      <span class="label" id="setting-linkRedirects">{SETTINGS.linkRedirects.label}</span>
      <p class="hint" id="setting-linkRedirects-note">Finds pages that moved or now just open a home page. The risk is that a site you bookmarked could make bkmrk send a request to a device on your network.</p>
    </div>
    <div class="control">
      {#key drawn}
        <input
          type="checkbox"
          role="switch"
          checked={follow}
          aria-labelledby="setting-linkRedirects"
          aria-describedby="setting-linkRedirects-note"
          onclick={(event) => repeatedClick(event) && event.preventDefault()}
          onchange={(event) => void choose("linkRedirects", event.currentTarget.checked ? "on" : "off")}
        />
      {/key}
    </div>
  </div>
  {#if unsaved === "linkRedirects"}
    <p class="problem" role="status">Couldn't save the setting.</p>
  {/if}
  <div class="row">
    <div class="text">
      <span class="label">Status</span>
      <p class="value" role="status">{statusText}</p>
      {#if summary !== undefined && summary.last === undefined}
        <p class="hint">The first results take a few days. bkmrk only calls a link broken after checks on different days agree.</p>
      {:else if summary?.last !== undefined}
        <p class="hint">Last check {recentText(summary.last)}.</p>
      {/if}
      {#if asideText !== undefined}
        <p class="hint">{asideText}</p>
      {/if}
      {#if slowText !== undefined}
        <p class="hint">{slowText}</p>
      {/if}
    </div>
    <div class="control">
      <button type="button" class="btn" disabled={queued || consent !== "given"} onclick={(event) => !repeatedClick(event) && void checkAll()}>
        <Icon name="refresh-cw" size={16} />
        Check all now
      </button>
    </div>
  </div>
  {#if queued}
    <p class="hint" role="status">bkmrk will check every link, a few each minute.</p>
  {/if}
{/if}

{#if summary !== undefined && summary.broken > 0}
  <div class="row">
    <div class="text">
      <span class="label">Broken links</span>
      <p class="hint">{summary.broken === 1 ? "1 bookmark" : `${summary.broken.toLocaleString()} bookmarks`} with links that no longer work.</p>
    </div>
    <div class="control">
      <a class="btn" href={broken.href} onclick={(event) => followLink(event, broken.open)}>Show<Icon name="arrow-right" size={16} /></a>
    </div>
  </div>
{/if}

{#if on && follow}
  <p class="fact">
    <Icon name="globe" size={16} />Each check visits the bookmark's address and anywhere it redirects, without cookies. bkmrk may also visit one or two bookmarks that worked before, to see whether the site is down or your connection is. Nothing else about your bookmarks leaves this device.
  </p>
{:else}
  <p class="fact">
    <Icon name="globe" size={16} />Each check visits only the bookmark's own address, without cookies. If that redirects, bkmrk tries up to four versions of it (https, www, a slash at the end). It may also visit one or two bookmarks that worked before, to see whether the site is down or your connection is. Nothing else about your bookmarks leaves this device.
  </p>
{/if}
{#if on && summary !== undefined && summary.redirects > 0}
  <p class="fact">
    <Icon name="info" size={16} />{summary.redirects === 1 ? "1 link redirects" : `${summary.redirects.toLocaleString()} links redirect`} to another address. bkmrk doesn't follow redirects, so it can't tell whether {summary.redirects === 1 ? "that page" : "those pages"} still {summary.redirects === 1 ? "exists" : "exist"}.
  </p>
{/if}
{#if on && summary !== undefined && summary.unknown > 0}
  <p class="fact">
    <Icon name="info" size={16} />{summary.unknown === 1 ? "1 link" : `${summary.unknown.toLocaleString()} links`} couldn't be checked. The site asked for sign-in, blocked the check, had a server error, or didn't respond. bkmrk will try again later. One failed check never marks a link as broken.
  </p>
{:else}
  <p class="fact"><Icon name="info" size={16} />If a page asks for sign-in, blocks the check, or doesn't respond, bkmrk tries again later. One failed check never marks a link as broken.</p>
{/if}

<style>
  .value {
    color: var(--muted);
    font-size: var(--fs-sm);
  }

  .refused {
    display: flex;
    align-items: center;
    gap: var(--s3);
  }

  .refused .problem {
    margin: 0;
  }

  a.btn {
    text-decoration: none;
  }
</style>
