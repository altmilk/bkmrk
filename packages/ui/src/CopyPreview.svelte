<script lang="ts" module>
  export const PREVIEW_ALL = 200;
  export const PREVIEW_FIRST = 20;
  export const PREVIEW_CHARACTERS = 50_000;
</script>

<script lang="ts">
  import { onDestroy, onMount, tick, untrack } from "svelte";
  import { repeatedClick } from "./clicks.ts";
  import type { RecipeDetails } from "./details.ts";
  import Icon from "./Icon.svelte";
  import Kbd from "./Kbd.svelte";
  import { getKeyboard } from "./keyboard.svelte.ts";
  import { CLIPBOARD_LIMIT, copiedText, countText, documentPreview, downloadedText, entryName, markdownFileName, sizeText, tickedOrder, type MarkdownEntry, type MarkdownOptions } from "./markdown.ts";
  import { buildMarkdown, DIRECT_MS, downloadMarkdown, needsText, readEntries, type MarkdownAsk } from "./markdown-copy.ts";
  import { cookFileName, recipeCooklang } from "./recipe-export.ts";
  import Segmented from "./Segmented.svelte";
  import { SETTINGS } from "./settings.ts";
  import { PROBLEM_FIRST, SearchProblem, type MarkdownSource } from "./source.ts";

  const keyboard = getKeyboard();

  interface Props {
    source: MarkdownSource;
    ask: MarkdownAsk;
    title?: string | undefined;
    options: MarkdownOptions;
    primary?: "copy" | "download";
    paths(id: string): readonly string[] | undefined;
    onoptions(options: MarkdownOptions): void;
    /** Called after a copy or a download with the toast's text, and whether it wrote the clipboard; a failure's text starts "Couldn't". */
    ondone(text: string, copied: boolean): void;
    report(error: unknown): void;
    onclose(): void;
  }

  let { source, ask, title, options: initial, primary = "copy", paths, onoptions, ondone, report, onclose }: Props = $props();

  const number = new Intl.NumberFormat();
  const bookmarks = (count: number) => `${number.format(count)} ${count === 1 ? "bookmark" : "bookmarks"}`;

  let root: HTMLElement | undefined = $state();
  let options = $state<MarkdownOptions>(untrack(() => ({ ...initial })));
  let cooklang = $state(false);
  let listed = $state.raw<string[] | undefined>(untrack(() => (Array.isArray(ask.ids) ? ask.ids : undefined)));
  let loaded = $state.raw<{ entries: MarkdownEntry[]; text: boolean } | undefined>(untrack(() => ask.read));
  let progress = $state<number>();
  let problem = $state<string>();
  let reading: { controller: AbortController; text: boolean } | undefined;

  // The document in parts, which can add up to more than one string can hold; `ends` holds each entry's end.
  let built = $state.raw<{ parts: string[]; ends: number[]; length: number; cook: boolean }>();
  let building = $state(false);
  // A Copy or Download pressed before the document is ready. It runs once ready, but only within `DIRECT_MS` of the
  // press, while the browser still lets the page write the clipboard.
  let queued = $state.raw<{ mode: "copy" | "download"; at: number }>();

  const total = $derived(listed?.length);
  const entries = $derived(loaded?.entries ?? []);
  const allPosts = $derived(entries.length > 0 && entries.every((entry) => entry.details?.type === "post"));
  const hasCounts = $derived(entries.some((entry) => entry.details?.type === "post" || entry.details?.type === "video" || entry.details?.type === "repository" || entry.details?.type === "snippet" || entry.details?.type === "question" || entry.details?.type === "discussion" || entry.details?.type === "book" || entry.details?.type === "movie" || entry.details?.type === "place" || entry.details?.type === "app"));
  const recipe = $derived(entries.length === 1 && entries[0]?.details?.type === "recipe" ? (entries[0].details as RecipeDetails) : undefined);
  const sections = $derived(!cooklang && options.layout === "sections");
  const empty = $derived(total === 0 || (loaded !== undefined && progress === undefined && entries.length === 0));
  const ready = $derived(built !== undefined && !building && progress === undefined && entries.length > 0);
  const tooLarge = $derived(ready && built !== undefined && built.length > CLIPBOARD_LIMIT);

  const scope = $derived.by(() => {
    const named = ask.scope;
    if (named.kind === "one") return entries[0] === undefined ? (title ?? "") : entryName(entries[0]);
    if (named.kind === "list") return total === undefined ? named.name : `${named.name} · ${number.format(total)}`;
    return loaded !== undefined && progress === undefined ? countText(entries) : total === undefined ? "" : bookmarks(total);
  });

  const preview = $derived.by((): { text: string; more: string | undefined } | undefined => {
    if (built === undefined) return undefined;
    const many = entries.length > PREVIEW_ALL && !built.cook;
    return documentPreview(built.parts, built.ends, built.ends.length, many ? PREVIEW_FIRST : Infinity, PREVIEW_CHARACTERS);
  });

  async function load(found: string[], text: boolean) {
    reading?.controller.abort();
    const controller = new AbortController();
    reading = { controller, text };
    progress = 0;
    problem = undefined;
    try {
      const read = await readEntries(source, found, text, paths, { signal: controller.signal, progress: (count) => (progress = count) });
      loaded = { entries: ask.shown === undefined ? read : tickedOrder(read, ask.shown), text };
    } catch (error) {
      if (controller.signal.aborted) return;
      report(error);
      problem = "Couldn't read the bookmarks.";
    } finally {
      if (reading?.controller === controller) {
        reading = undefined;
        progress = undefined;
      }
    }
  }

  $effect(() => {
    const text = !cooklang && needsText(options);
    const have = loaded;
    const found = listed;
    untrack(() => {
      if (found === undefined || found.length === 0) return;
      if (have !== undefined && (have.text || !text)) return;
      if (reading !== undefined && (reading.text || !text)) return;
      void load(found, text);
    });
  });

  $effect(() => {
    const chosen = $state.snapshot(options);
    const cook = cooklang && recipe !== undefined;
    const have = loaded;
    if (have === undefined || have.entries.length === 0) return;
    const controller = new AbortController();
    if (cook) {
      const [only] = have.entries as [MarkdownEntry];
      const text = recipeCooklang(only.details as RecipeDetails, { title: only.title, address: only.address });
      built = { parts: [text], ends: [1], length: text.length, cook: true };
      building = false;
      return;
    }
    building = true;
    buildMarkdown(have.entries, chosen, { list: ask.list, now: Date.now() }, controller.signal).then(
      ({ parts, ends }) => {
        let length = 0;
        for (const part of parts) length += part.length;
        built = { parts, ends, length, cook: false };
        building = false;
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        building = false;
        report(error);
        problem = "Couldn't build the document.";
      },
    );
    return () => controller.abort(new DOMException("The options changed", "AbortError"));
  });

  onMount(() => {
    if (listed !== undefined) return;
    let open = true;
    Promise.resolve(ask.ids).then(
      (found) => {
        if (open) listed = found;
      },
      (error: unknown) => {
        if (error instanceof SearchProblem) {
          problem = PROBLEM_FIRST;
          return;
        }
        report(error);
        problem = "Couldn't find the bookmarks.";
      },
    );
    return () => (open = false);
  });

  $effect(() => {
    const chosen = $state.snapshot(options);
    untrack(() => onoptions(chosen));
  });

  onMount(() => void tick().then(() => root?.querySelector<HTMLElement>(".seg > button[aria-pressed=true]:not(:disabled)")?.focus()));
  onDestroy(() => reading?.controller.abort());

  $effect(() => {
    const waiting = queued;
    if (waiting === undefined || !ready) return;
    untrack(() => {
      queued = undefined;
      if (performance.now() - waiting.at > DIRECT_MS) return;
      if (waiting.mode === "copy") void copy();
      else download();
    });
  });

  $effect(() => {
    const waiting = queued;
    if (waiting === undefined) return;
    const timer = setTimeout(() => {
      if (queued === waiting) queued = undefined;
    }, DIRECT_MS);
    return () => clearTimeout(timer);
  });

  function wait(mode: "copy" | "download"): boolean {
    if (ready || problem !== undefined || empty) return false;
    queued = { mode, at: performance.now() };
    return true;
  }

  async function copy() {
    if (wait("copy")) return;
    if (!ready || tooLarge || built === undefined) return;
    const { parts, length } = built;
    const copied = entries;
    // Runs in the click's or the key's handler, so the browser lets the page write the clipboard.
    try {
      await navigator.clipboard.writeText(parts.join(""));
    } catch (error) {
      report(error);
      ondone("Couldn't copy", false);
      return;
    }
    ondone(copiedText(copied, length), true);
    onclose();
  }

  function download() {
    if (wait("download")) return;
    if (!ready || built === undefined) return;
    const [only] = entries;
    const name = built.cook && only !== undefined ? cookFileName((only.details as RecipeDetails).name ?? only.title) : markdownFileName(Date.now());
    try {
      if (built.cook) downloadMarkdown(built.parts, name, "text/plain;charset=utf-8");
      else downloadMarkdown(built.parts, name);
    } catch (error) {
      report(error);
      ondone("Couldn't download", false);
      return;
    }
    ondone(downloadedText(name), false);
    onclose();
  }

  const TABBABLE = "button:not(:disabled), input:not(:disabled), [tabindex='0']";

  function onkeydown(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement;
    if (event.key === "Escape") onclose();
    else if (event.key === "Enter" && !event.shiftKey) {
      if (target instanceof HTMLButtonElement && target.closest(".seg") === null) return;
      if (event.repeat) {
        // A held Enter presses once.
      } else if (primary === "download") download();
      else void copy();
    } else if (event.key.toLowerCase() === "d" && !event.shiftKey && keyboard?.singleKeys !== false) {
      if (!event.repeat) download();
    } else if (event.key === "Tab" && !event.isTrusted) {
      const stops = [...(root?.querySelectorAll<HTMLElement>(TABBABLE) ?? [])];
      stops[(stops.indexOf(target) + 1) % stops.length]?.focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  const layouts = $derived([
    ...Object.entries(SETTINGS.markdownLayout.choices)
      .filter(([value]) => value !== "posts" || allPosts || options.layout === "posts")
      .map(([value, label]) => ({ value: value as MarkdownOptions["layout"] | "cooklang", label })),
    ...(recipe !== undefined ? [{ value: "cooklang" as const, label: "Cooklang" }] : []),
  ]);
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="copy" role="group" aria-label="Copy options" bind:this={root} {onkeydown}>
  <div class="bar">
    <Icon name="copy" size={15} />
    <strong>Markdown</strong>
    <span class="scope" dir="auto">{scope}</span>
    <button
      type="button"
      class="btn sm icon quiet close"
      aria-label="Close"
      title="Close (Esc)"
      onclick={(event) => {
        if (!repeatedClick(event)) onclose();
      }}><Icon name="x" /></button
    >
  </div>

  <div class="options">
    <div class="row">
      <span class="key" id="copy-text">Text</span>
      <Segmented label="Text" disabled={!sections} value={options.text} options={Object.entries(SETTINGS.markdownText.choices).map(([value, label]) => ({ value: value as MarkdownOptions["text"], label }))} onchange={(value) => (options.text = value)} />
    </div>
    <fieldset class="row include" disabled={!sections}>
      <legend class="key">Include</legend>
      <span class="checks">
        <label><input type="checkbox" bind:checked={options.details} />Details</label>
        <label><input type="checkbox" bind:checked={options.counts} disabled={!options.details || !hasCounts} />Counts</label>
        <label><input type="checkbox" bind:checked={options.notes} />Notes</label>
        <label><input type="checkbox" bind:checked={options.tags} />Tags</label>
        <label><input type="checkbox" bind:checked={options.collections} />Collections</label>
        <label><input type="checkbox" bind:checked={options.saved} />Saved date</label>
      </span>
    </fieldset>
    <div class="row">
      <span class="key">Layout</span>
      <Segmented
        label="Layout"
        value={cooklang ? "cooklang" : options.layout}
        options={layouts}
        onchange={(value) => {
          cooklang = value === "cooklang";
          if (value !== "cooklang") options.layout = value;
        }}
      />
    </div>
  </div>

  <!-- Text, never markup: titles, notes, and page text show exactly as the clipboard gets them. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <pre class="preview" class:stale={building} tabindex="0" aria-label="Preview">{#if preview}{preview.text}{/if}</pre>
  {#if preview?.more}<p class="more">{preview.more}</p>{/if}

  {#if problem}
    <p class="count problem" role="alert">{problem}</p>
  {:else if empty}
    <p class="count" role="status">Nothing to copy</p>
  {:else if progress !== undefined && total !== undefined}
    <p class="count" role="progressbar" aria-label="Counting" aria-valuemin={0} aria-valuemax={total} aria-valuenow={progress}>Counting…</p>
  {:else if ready && built !== undefined}
    <p class="count" role="status">{countText(entries)} · {sizeText(built.length)}</p>
  {:else if queued !== undefined}
    <p class="count" role="status">{queued.mode === "copy" ? "Copying" : "Downloading"} once counted…</p>
  {:else}
    <p class="count" role="status">Counting…</p>
  {/if}
  {#if tooLarge}
    <p class="count problem" role="alert">Too large for the clipboard. Download it instead.</p>
  {/if}

  <div class="foot">
    <span class="remembered">{cooklang ? "" : "Remembered for next time"}</span>
    <button
      type="button"
      class={primary === "download" ? "btn primary" : "btn"}
      disabled={!ready}
      aria-keyshortcuts={[primary === "download" ? "Enter" : "", keyboard?.singleKeys === false ? "" : "D"].filter(Boolean).join(" ") || undefined}
      onclick={(event) => {
        if (!repeatedClick(event)) download();
      }}
      ><Icon name="download" size={15} />Download{#if primary === "download"}<Kbd keys="↵" />{:else if keyboard?.singleKeys !== false}<Kbd keys="D" />{/if}</button
    >
    <button
      type="button"
      class={primary === "download" ? "btn" : "btn primary"}
      disabled={!ready || tooLarge}
      aria-keyshortcuts={primary === "download" ? undefined : "Enter"}
      onclick={(event) => {
        if (!repeatedClick(event)) void copy();
      }}><Icon name="copy" size={15} />Copy{#if primary === "copy"}<Kbd keys="↵" />{/if}</button
    >
  </div>
</div>

<style>
  .copy {
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    height: calc(100% + 2 * var(--s4));
    margin: calc(-1 * var(--s4));
  }

  .bar {
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--s2);
    min-height: 44px;
    padding: 0 var(--s3) 0 var(--s4);
    color: var(--muted);
    font-size: var(--fs-sm);
  }

  .bar strong {
    color: var(--text);
    font-size: var(--fs-md);
    font-weight: 650;
  }

  .scope {
    overflow: hidden;
    min-width: 0;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .close {
    margin-left: auto;
  }

  .options {
    display: flex;
    flex: none;
    flex-direction: column;
    gap: 2px;
    padding: 2px var(--s4) 0;
  }

  .row {
    display: flex;
    align-items: center;
    gap: var(--s2);
    min-height: 32px;
    margin: 0;
    padding: 0;
    border: none;
  }

  .key {
    flex: none;
    width: 64px;
    padding: 0;
    color: var(--muted);
  }

  .include {
    align-items: flex-start;
    padding-top: 6px;
  }

  /* A fieldset's legend sits in its border; floated, it lines up with the checks as a row's key does. */
  .include legend {
    float: left;
    margin-right: var(--s2);
  }

  .checks {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 16px;
  }

  .checks label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .include:disabled .checks,
  .include:disabled legend {
    opacity: 0.45;
  }

  .options :global(.seg > button) {
    height: 26px;
    padding: 0 10px;
    font-size: var(--fs-md);
  }

  .preview {
    flex: 1;
    min-height: 120px;
    margin: var(--s3) var(--s4) 0;
    padding: 11px 13px;
    overflow: auto;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--sunk);
    color: var(--text2);
    font: 400 12px/1.6 var(--mono);
    font-variant-ligatures: none;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .preview:focus-visible {
    outline: var(--focus);
    outline-offset: 1px;
  }

  .preview.stale {
    opacity: 0.6;
  }

  .more,
  .count {
    flex: none;
    margin: var(--s2) var(--s4) 0;
    color: var(--muted);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
  }

  .problem {
    color: var(--danger);
  }

  .foot {
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--s2);
    margin-top: var(--s3);
    padding: 10px var(--s4) 12px;
    border-top: 1px solid var(--line);
    color: var(--muted);
    font-size: var(--fs-sm);
  }

  .remembered {
    margin-right: auto;
  }

  @media (width < 480px) {
    .checks label {
      min-height: 24px;
    }
  }
</style>
