<script lang="ts">
  import { onMount, tick } from "svelte";
  import Icon from "./Icon.svelte";
  import type { Importer } from "./importer.svelte.ts";
  import type { IconName } from "./icons/icons.ts";
  import { followLink } from "./link.ts";
  import SettingsAbout from "./SettingsAbout.svelte";
  import SettingsBackups from "./SettingsBackups.svelte";
  import SettingsGeneral from "./SettingsGeneral.svelte";
  import SettingsLinks from "./SettingsLinks.svelte";
  import SettingsTaught from "./SettingsTaught.svelte";
  import { SETTINGS_SECTIONS, type SettingKey, type Settings, type SettingsSection } from "./settings.ts";
  import type { CollectionRow, LibraryCounts, LinkSource, Notice, SettingsSource, SettingsState, TransferSource, UndoResult } from "./source.ts";
  import TitleBar from "./TitleBar.svelte";

  interface Props {
    settings: SettingsSource;
    transfer: TransferSource;
    links: LinkSource;
    subscribe(listener: (notice: Notice) => void): () => void;
    broken: { href: string; open(): void };
    section: SettingsSection;
    href(section: SettingsSection): string;
    onsection(section: SettingsSection): void;
    collections: CollectionRow[];
    counts: LibraryCounts | undefined;
    /** Whether the search index is being built, so `counts` can leave out bookmarks that exist. */
    building: boolean;
    importer: Importer;
    onundo(group: string): Promise<UndoResult | undefined>;
    all: { href: string; open(): void };
    onkeys(): void;
    report(error: unknown): void;
  }

  let { settings, transfer, links, subscribe, broken, section, href, onsection, collections, counts, building, importer, onundo, all, onkeys, report }: Props = $props();

  const ICONS: Record<SettingsSection, IconName> = {
    general: "sliders-horizontal",
    backups: "hard-drive-download",
    links: "link",
    "import-export": "arrow-left-right",
    "taught-sites": "mouse-pointer-click",
    about: "info",
  };
  const SECTIONS = Object.keys(SETTINGS_SECTIONS) as SettingsSection[];
  const TABBABLE = "a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), summary, [tabindex='0']";

  let info = $state.raw<SettingsState>();
  let failed = $state(false);
  let refused = $state<SettingKey>();
  let unsaved = $state<SettingKey>();
  // Draws the switches again after a refusal, which leaves the browser's checked state on the refused choice.
  let drawn = $state(0);
  let root: HTMLElement | undefined = $state();
  let body: HTMLElement | undefined = $state();
  let heading: HTMLElement | undefined = $state();
  let tabs: HTMLElement | undefined = $state();
  let cut = $state({ start: false, end: false });

  function measureCut() {
    if (tabs === undefined) return;
    const across = tabs.scrollWidth > tabs.clientWidth + 1;
    const next = { start: across && tabs.scrollLeft > 1, end: across && tabs.scrollLeft + tabs.clientWidth < tabs.scrollWidth - 1 };
    if (next.start !== cut.start || next.end !== cut.end) cut = next;
  }

  $effect(() => {
    if (tabs === undefined) return;
    const observer = new ResizeObserver(measureCut);
    observer.observe(tabs);
    return () => observer.disconnect();
  });

  $effect(() => {
    void section;
    tabs?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });

  // Import and export stays mounted once shown, so its export's state lasts while another section shows.
  let transferShown = $state(false);

  $effect(() => {
    if (section === "import-export") transferShown = true;
  });

  $effect(() => {
    void section;
    body?.scrollTo({ top: 0 });
  });

  onMount(() => {
    settings.read().then(
      (read) => (info = read),
      (error: unknown) => {
        failed = true;
        report(error);
      },
    );
    return settings.subscribe((next) => (info = next));
  });

  /** Call this from the click or key that chose the value: browsers ask for a permission only during a user's action. */
  async function choose<K extends SettingKey>(key: K, value: Settings[K]) {
    refused = undefined;
    unsaved = undefined;
    try {
      const next = await settings.set(key, value);
      if (next === undefined) {
        refused = key;
        drawn++;
      } else info = next;
    } catch (error) {
      unsaved = key;
      drawn++;
      report(error);
    }
  }

  /** Like `choose`, call this during a user's action: it can ask for a permission. */
  async function backUpNow() {
    refused = undefined;
    unsaved = undefined;
    try {
      const next = await settings.backupNow();
      if (next === undefined) refused = "backup";
      else info = next;
    } catch (error) {
      unsaved = "backup";
      report(error);
    }
  }

  async function jump(next: SettingsSection) {
    onsection(next);
    await tick();
    heading?.focus();
  }

  function listKeys(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const links = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLAnchorElement>("a")];
    const at = links.indexOf(event.target as HTMLAnchorElement);
    if (at < 0) return;
    const across = getComputedStyle(event.currentTarget as HTMLElement).flexDirection === "row";
    const step = event.key === "ArrowDown" || (across && event.key === "ArrowRight") ? 1 : event.key === "ArrowUp" || (across && event.key === "ArrowLeft") ? -1 : 0;
    const to = event.key === "Home" ? 0 : event.key === "End" ? links.length - 1 : step === 0 ? undefined : (at + step + links.length) % links.length;
    if (to === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    links[to]?.focus();
  }

  /** The key footer sends a Tab the browser doesn't act on, so this moves focus. */
  function footerTab(event: KeyboardEvent) {
    if (event.key !== "Tab" || event.isTrusted || event.defaultPrevented || root === undefined) return;
    const stops = [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter((stop) => stop.getClientRects().length > 0 && stop.closest("[hidden], [inert]") === null);
    if (stops.length === 0) return;
    const at = stops.indexOf(event.target as HTMLElement);
    event.preventDefault();
    (stops[(at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length] ?? stops[0])?.focus();
  }
</script>

<svelte:window onkeydown={footerTab} />

<TitleBar title="Settings" />
<div class="settings" bind:this={root}>
  <nav aria-label="Settings sections" class:cut-start={cut.start} class:cut-end={cut.end} bind:this={tabs} onscroll={measureCut}>
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <ul onkeydown={listKeys}>
      {#each SECTIONS as name (name)}
        <li>
          <a href={href(name)} aria-current={name === section ? "page" : undefined} onclick={(event) => followLink(event, () => onsection(name))}>
            <Icon name={ICONS[name]} size={16} />
            {SETTINGS_SECTIONS[name]}
          </a>
        </li>
      {/each}
    </ul>
  </nav>
  <div class="body" bind:this={body}>
    <section class="column" aria-labelledby="settings-heading">
      <h3 id="settings-heading" tabindex="-1" bind:this={heading}>{SETTINGS_SECTIONS[section]}</h3>
      {#if section !== "import-export" && section !== "taught-sites"}
        {#if failed}
          <p class="problem">Couldn't read the settings.</p>
        {:else if info === undefined}
          <p class="hint" role="status">Loading…</p>
        {:else if section === "general"}
          <SettingsGeneral {info} {refused} {unsaved} {drawn} {choose} {onkeys} />
        {:else if section === "backups"}
          <SettingsBackups {info} {refused} {unsaved} {choose} {backUpNow} restore={{ href: href("import-export"), open: () => void jump("import-export") }} />
        {:else if section === "links"}
          <SettingsLinks {info} {links} {refused} {unsaved} {drawn} {choose} {broken} {subscribe} {report} />
        {:else if section === "about"}
          <SettingsAbout {settings} {info} {report} />
        {/if}
      {:else if section === "taught-sites"}
        <SettingsTaught patterns={settings.patterns} {report} />
      {/if}
      {#if transferShown}
        <div hidden={section !== "import-export"}>
          {#await import("./Transfer.svelte")}
            <p class="hint" role="status">Loading…</p>
          {:then { default: Transfer }}
            <Transfer {transfer} {importer} {collections} {counts} {building} {report} {onundo} {all} />
          {:catch}
            <p class="problem">Couldn't load import and export.</p>
          {/await}
        </div>
      {/if}
    </section>
  </div>
</div>

<style>
  .settings {
    display: flex;
    flex: 1;
    min-height: 0;
  }

  nav {
    flex: none;
    box-sizing: border-box;
    width: 196px;
    padding: var(--s3) var(--s2);
    border-right: 1px solid var(--line);
    overflow-y: auto;
  }

  ul {
    display: flex;
    flex-direction: column;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  nav a {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 31px;
    padding: 0 var(--s2);
    border-radius: var(--r-sm);
    color: var(--text2);
    font-size: var(--fs-lg);
    text-decoration: none;
    white-space: nowrap;
  }

  nav a :global(svg) {
    flex: none;
    color: var(--muted);
  }

  nav a:hover {
    background: var(--hover);
    color: var(--text);
  }

  nav a[aria-current="page"] {
    background: var(--tint);
    color: var(--text);
    font-weight: 600;
  }

  nav a[aria-current="page"] :global(svg) {
    color: var(--accent);
  }

  nav a:focus-visible {
    outline: var(--focus);
    outline-offset: -2px;
  }

  .body {
    flex: 1;
    min-width: 0;
    overflow-y: auto;
    padding: 0 var(--s8) var(--toast-room);
    scroll-padding-bottom: var(--toast-room);
  }

  .column {
    max-width: 640px;
  }

  h3 {
    margin: 0;
    padding: 22px 0 var(--s2);
    font-size: 17px;
    font-weight: 650;
    letter-spacing: -0.01em;
  }

  h3:focus-visible {
    outline: var(--focus);
    outline-offset: 2px;
  }

  h3:focus:not(:focus-visible) {
    outline: none;
  }

  .column :global(.row) {
    display: flex;
    align-items: center;
    gap: var(--s3) var(--s4);
    min-height: 56px;
    padding: var(--s2) 0;
    border-bottom: 1px solid var(--line);
    box-sizing: border-box;
  }

  .column :global(.row > .text) {
    flex: 1;
    min-width: 0;
  }

  .column :global(.row .label) {
    display: block;
    color: var(--text);
    font-size: var(--fs-lg);
    font-weight: 550;
  }

  .column :global(.row .hint),
  .column :global(.row .value) {
    margin: 2px 0 0;
  }

  .column :global(.row > .control) {
    display: flex;
    flex: none;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: var(--s2) var(--s3);
  }

  .column :global(.fact) {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 0;
    padding: var(--s3) 0;
    border-bottom: 1px solid var(--line);
    color: var(--text2);
    font-size: var(--fs-md);
  }

  .column :global(.fact:last-child) {
    border-bottom: none;
  }

  .column :global(.fact > svg) {
    flex: none;
    color: var(--muted);
  }

  .column :global(.sub) {
    margin: var(--s4) 0 var(--s2);
    color: var(--text2);
    font-size: var(--fs-sm);
    font-weight: 600;
  }

  .column :global(.hint) {
    margin: var(--s2) 0 0;
    color: var(--muted);
    font-size: var(--fs-sm);
  }

  .column :global(.problem) {
    margin: var(--s2) 0 0;
    color: var(--danger);
    font-size: var(--fs-md);
  }

  .column :global(.link) {
    padding: 0;
    border: none;
    border-radius: var(--r-xs);
    background: none;
    color: var(--accent);
    font: inherit;
    font-size: var(--fs-lg);
    font-weight: 500;
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }

  .column :global(.link:focus-visible) {
    outline: var(--focus);
    outline-offset: 1px;
  }

  @media (width < 1100px) {
    nav {
      width: 172px;
    }

    nav a :global(svg) {
      display: none;
    }

    .body {
      padding: 0 var(--s4) var(--toast-room) var(--s6);
    }
  }

  @media (width < 800px) {
    .settings {
      flex-direction: column;
    }

    nav {
      width: auto;
      padding: var(--s2) var(--s3);
      border-right: none;
      border-bottom: 1px solid var(--line);
      overflow-x: auto;
      overflow-y: visible;
      scrollbar-width: none;
      --fade-start: 0px;
      --fade-end: 0px;
      mask-image: linear-gradient(to right, transparent, #000 var(--fade-start), #000 calc(100% - var(--fade-end)), transparent);
    }

    nav.cut-start {
      --fade-start: 32px;
    }

    nav.cut-end {
      --fade-end: 32px;
    }

    ul {
      flex-direction: row;
      gap: var(--s1);
    }

    .body {
      padding: 0 var(--s4) var(--toast-room);
    }
  }

  @media (width < 480px) {
    .column :global(.row:has(> .control .seg)) {
      flex-direction: column;
      align-items: flex-start;
      gap: var(--s2);
    }

    .column :global(.row:has(> .control .seg) > .text) {
      flex: none;
      width: 100%;
    }
  }
</style>
