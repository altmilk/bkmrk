<script lang="ts" module></script>

<script lang="ts">
  import { onMount, tick } from "svelte";
  import { BookmarkEdit, filingFailure, verbFailure } from "./bookmark-edit.svelte.ts";
  import BookmarkPicker from "./BookmarkPicker.svelte";
  import { readerBlocks, snippetReaderBlocks } from "./reader-text.ts";
  import { repeatedClick } from "./clicks.ts";
  import { shownDate } from "./dates.ts";
  import { numberText } from "./format.ts";
  import FileChips from "./FileChips.svelte";
  import Icon from "./Icon.svelte";
  import Kbd from "./Kbd.svelte";
  import { getKeyboard } from "./keyboard.svelte.ts";
  import { followLink } from "./link.ts";
  import Menu, { type MenuItem } from "./Menu.svelte";
  import NoteField from "./NoteField.svelte";
  import ReaderHeader from "./ReaderHeader.svelte";
  import SiteIcon from "./SiteIcon.svelte";
  import type { BookmarkRow, CollectionRow, ManagerSource } from "./source.ts";
  import StateBlock from "./StateBlock.svelte";
  import VerbRow from "./VerbRow.svelte";

  export type ReaderFont = "sans" | "serif";

  interface Props {
    source: ManagerSource;
    /** The bookmark whose text shows. The parent mounts a new reader for each bookmark. */
    id: string;
    /** `null` once the bookmark is gone. */
    bookmark: BookmarkRow | null | undefined;
    icon: string | undefined;
    query: string;
    saved: string | undefined;
    origin: string;
    font: ReaderFont | undefined;
    onfont(font: ReaderFont): void;
    collections: CollectionRow[];
    collectionCounts: Map<string, number>;
    suggestions: [tag: string, count: number][];
    /** Called with the bookmark's title, or its address when it has none, once read; `undefined` when it doesn't exist. */
    onname(id: string, name: string | undefined): void;
    onmarkdown(mode: "copy" | "options"): void;
    oncopyaddress(): void;
    onrunrule(anchor: HTMLElement): void;
    running: boolean;
    history: string;
    onhistory(): void;
    onupdated(bookmark: BookmarkRow): void;
    onremoved(id: string): void;
    onremovedview(): void;
    onclose(): void;
  }

  let {
    source,
    id,
    bookmark,
    icon,
    query,
    saved,
    origin,
    font,
    onfont,
    collections,
    collectionCounts,
    suggestions,
    onname,
    onmarkdown,
    oncopyaddress,
    onrunrule,
    running,
    history,
    onhistory,
    onupdated,
    onremoved,
    onremovedview,
    onclose,
  }: Props = $props();
  const keyboard = getKeyboard();

  const savedOn = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

  const editor = new BookmarkEdit({
    bookmark: () => bookmark,
    get edits() {
      return source.edits;
    },
    createCollection: (name, parent) => source.createCollection(name, parent),
    report: (error) => source.report(error),
    suggestTags: (id) => source.suggestTags(id),
    onupdated: (row) => onupdated(row),
    onremoved: (removed) => onremoved(removed),
  });

  let page = $state.raw<{ bookmark: BookmarkRow; text: string; words: number } | null>();
  let failed = $state(false);
  let reads = 0;
  let scroller: HTMLElement | undefined = $state();
  let scrolled = false;

  const shown = $derived(bookmark ?? page?.bookmark);

  type Piece = { text: string; mark: boolean };

  const marks = $derived(source.syntax.marks(query, saved));
  const words = $derived(marks === undefined ? [] : source.syntax.words(query, saved));

  /** Marked runs are their own pieces, so every piece renders as a text node, never as markup. */
  function piecesOf(line: string): Piece[] {
    if (marks === undefined) return [{ text: line, mark: false }];
    const pieces: Piece[] = [];
    let at = 0;
    for (const [start, end] of marks(line)) {
      if (start > at) pieces.push({ text: line.slice(at, start), mark: false });
      pieces.push({ text: line.slice(start, end), mark: true });
      at = end;
    }
    if (at < line.length) pieces.push({ text: line.slice(at), mark: false });
    return pieces;
  }

  function marked(text: string) {
    return fill(piecesOf(text));
  }

  // A post whose page text is its own text shows it once, in the header. A video without page text shows its description,
  // which its page text holds when it has some.
  const paragraphs = $derived.by((): { pieces: Piece[]; code: boolean }[] => {
    if (!page) return [];
    const details = page.bookmark.details;
    const text = page.text === "" && details?.type === "video" ? (details.description ?? "") : page.text;
    if (text === "") return [];
    if (details?.type === "post" && details.text !== undefined && text.trim() === details.text.trim()) return [];
    const blocks = details?.type === "snippet" && details.files !== undefined ? snippetReaderBlocks(text, details.files) : readerBlocks(text);
    return blocks.map((block) => ({ pieces: piecesOf(block.text), code: block.code }));
  });

  const MARKED = ".head mark, .text mark";
  let matches = $state(0);

  /** A paragraph can hold thousands of marks, which building the DOM here handles much faster than a Svelte block per piece. */
  function fill(pieces: Piece[]) {
    return (paragraph: HTMLElement) => {
      paragraph.replaceChildren(
        ...pieces.map(({ text, mark }) => {
          if (!mark) return document.createTextNode(text);
          const element = document.createElement("mark");
          element.textContent = text;
          return element;
        }),
      );
    };
  }

  let current = $state(0);
  let currentMark: Element | undefined;

  function showMatch(index: number, scroll: boolean) {
    if (matches === 0 || !scroller) return;
    current = ((index % matches) + matches) % matches;
    currentMark?.classList.remove("current");
    currentMark = scroller.querySelectorAll(MARKED)[current];
    currentMark?.classList.add("current");
    if (scroll) currentMark?.scrollIntoView({ block: "center" });
  }

  export function step(by: number): boolean {
    if (matches === 0) return false;
    showMatch(current + by, true);
    return true;
  }

  $effect(() => {
    void paragraphs;
    void shownFont;
    void marks;
    void page;
    void tick().then(() => {
      matches = scroller?.querySelectorAll(MARKED).length ?? 0;
      if (matches === 0) return;
      const first = !scrolled;
      scrolled = true;
      showMatch(first ? 0 : Math.min(current, matches - 1), first);
    });
  });

  const site = $derived.by(() => {
    const address = shown?.address;
    if (address === undefined || !URL.canParse(address)) return { host: address ?? "", rest: "" };
    const url = new URL(address);
    const host = url.hostname.replace(/^www\.(?=[^.]+\.[^.])/, "");
    const rest = `${url.pathname === "/" ? "" : url.pathname}${url.search}`;
    return { host, rest };
  });

  async function load() {
    const seq = ++reads;
    try {
      const found = await source.pageText(id);
      if (seq !== reads) return;
      page = found;
      failed = false;
      onname(id, found === null ? undefined : found.bookmark.title || found.bookmark.address);
    } catch (error) {
      if (seq !== reads) return;
      failed = true;
      source.report(error);
    }
  }

  function retry() {
    failed = false;
    page = undefined;
    void load();
  }

  // Newsreader loads before Serif applies, and the paragraph at the top of the column stays there as the text reflows.
  let shownFont = $state<ReaderFont>();
  let fontTurn = 0;
  $effect(() => {
    const wanted = font;
    if (wanted === undefined || wanted === shownFont) return;
    const turn = ++fontTurn;
    void applyFont(wanted, turn);
  });

  async function applyFont(wanted: ReaderFont, turn: number) {
    if (wanted === "serif") {
      await Promise.all([document.fonts.load('400 17.5px "Newsreader"'), document.fonts.load('500 34px "Newsreader"')]).catch(source.report);
    }
    if (turn !== fontTurn) return;
    const anchor = topParagraph();
    shownFont = wanted;
    await tick();
    if (anchor && scroller) scroller.scrollTop += anchor.element.getBoundingClientRect().top - anchor.top;
  }

  function topParagraph(): { element: Element; top: number } | undefined {
    if (!scroller) return undefined;
    const edge = scroller.getBoundingClientRect().top;
    for (const element of scroller.querySelectorAll(".text > p, .text > pre, header")) {
      const box = element.getBoundingClientRect();
      if (box.bottom > edge) return { element, top: box.top };
    }
    return undefined;
  }

  onMount(() => {
    scroller?.focus({ preventScroll: true });
    void load();
    const stop = source.subscribe(({ ids }) => {
      if (ids.includes(id)) void load();
    });
    return () => {
      stop();
      reads++;
    };
  });

  export function file(first: "tags" | "collections") {
    menu = undefined;
    editor.file(first);
  }

  export function editNote() {
    document.getElementById("reader-notes")?.focus();
  }

  export function showing(): string {
    return id;
  }

  let menu = $state.raw<{ anchor: HTMLElement; label: string; items: MenuItem[] }>();

  function openMoreMenu(anchor: HTMLElement) {
    if (menu !== undefined) return;
    editor.picker = undefined;
    menu = {
      anchor,
      label: "More",
      items: [
        { label: "Copy address", icon: "link", action: "copy", run: oncopyaddress },
        { label: "Run rule…", icon: "zap", disabled: running, run: () => onrunrule(anchor) },
        { label: "History", icon: "history", href: history, run: (event) => (event === undefined ? onhistory() : followLink(event, onhistory)) },
        { label: "Remove", icon: "trash-2", danger: true, separated: true, run: () => void editor.remove() },
      ],
    };
  }

  let typefaceButton: HTMLButtonElement | undefined = $state();

  function openTypefaceMenu() {
    if (menu !== undefined || !typefaceButton) return;
    editor.picker = undefined;
    menu = {
      anchor: typefaceButton,
      label: "Typeface",
      items: [
        { label: "Sans", checked: (font ?? "sans") === "sans", run: () => onfont("sans") },
        { label: "Serif", checked: font === "serif", run: () => onfont("serif") },
      ],
    };
  }

  let tabbing = false;
  let tabbed = $state(false);

  const backKeys = $derived(keyboard?.keys("close")[0]?.join(" ").replaceAll("+", " "));
  const savedDate = $derived(shown === undefined ? undefined : shownDate(shown.createdAt));
  const ready = $derived(shownFont !== undefined);
  const hasBody = $derived(page !== undefined && page !== null && (paragraphs.length > 0 || page.bookmark.details?.type === "recipe" || page.bookmark.details?.type === "post"));
</script>

<div class="reader" class:serif={shownFont === "serif"}>
  <div class="bar">
    <button
      type="button"
      class="back"
      {...keyboard?.hint("close", `Back to ${origin}`)}
      onclick={(event) => {
        if (!repeatedClick(event)) onclose();
      }}><Icon name="arrow-left" size={15} /><span class="visually-hidden">Back to</span> {origin}{#if backKeys !== undefined}<Kbd keys={backKeys} />{/if}</button
    >
    {#if shown}
      <span class="where">
        <SiteIcon src={icon} site={site.host} />
        <a href={shown.address} target="_blank" rel="noreferrer" title={shown.address} dir="ltr"><span class="host">{site.host}</span><span class="rest">{site.rest}</span></a>
      </span>
    {/if}
    <span class="spacer"></span>
    {#if hasBody && words.length > 0}
      <div class="find" role="group" aria-label="Find">
        <Icon name="search" size={13} />
        <span class="word" dir="auto">{words.join(" ")}</span>
        <span class="count" role="status">{matches === 0 ? "No matches" : `${numberText(current + 1)} of ${numberText(matches)}`}</span>
        <button type="button" class="arrow" aria-label="Previous match" {...keyboard?.hint("previousMatch", "Previous match")} disabled={matches === 0} onclick={() => step(-1)}><Icon name="chevron-up" size={14} /></button>
        <button type="button" class="arrow" aria-label="Next match" {...keyboard?.hint("nextMatch", "Next match")} disabled={matches === 0} onclick={() => step(1)}><Icon name="chevron-down" size={14} /></button>
      </div>
    {/if}
    <button
      type="button"
      class="btn icon aa"
      aria-label="Typeface"
      title="Typeface"
      aria-haspopup="menu"
      aria-expanded={menu?.anchor === typefaceButton && menu !== undefined}
      bind:this={typefaceButton}
      onclick={(event) => {
        if (!repeatedClick(event)) openTypefaceMenu();
      }}>Aa</button
    >
    {#if bookmark}
      <VerbRow {bookmark} {editor} {onmarkdown} onmore={openMoreMenu} moreOpen={menu !== undefined && menu.label === "More"} narrow="window" />
    {/if}
  </div>
  {#if bookmark && verbFailure(editor.failed, bookmark) !== undefined}
    <p class="error bar-error" role="alert">{verbFailure(editor.failed, bookmark)}</p>
  {/if}
  <!-- Focusable, so the keyboard scrolls the text. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="scroll" class:tabbed role="region" aria-label="Saved text" tabindex="0" data-keys="reader" bind:this={scroller} onfocus={() => (tabbed = tabbing)} onblur={() => (tabbed = false)}>
    {#if failed}
      <StateBlock title="Couldn't read the text" icon="triangle-alert">
        <button type="button" class="btn" onclick={retry}>Retry</button>
      </StateBlock>
    {:else if page === null || bookmark === null}
      <StateBlock title="Bookmark not found" line="It may have been removed.">
        <button type="button" class="btn" onclick={onremovedview}>Open Removed</button>
      </StateBlock>
    {:else if page === undefined || !ready}
      <p class="loading" role="status">Loading…</p>
    {:else if shown}
      <div class="body" class:empty={!hasBody}>
        <div class="head">
          <ReaderHeader bookmark={shown} words={page.words} {marked} />
        </div>
        {#if bookmark}
          <aside class="margin" aria-label="Bookmark">
            <div class="part note">
              <NoteField {editor} id="reader-notes" variant="margin" onleave={() => scroller?.focus({ preventScroll: true })} />
            </div>
            <div class="part">
              <h2 class="section-label">Tags</h2>
              <FileChips {bookmark} {editor} {collections} section="tags" />
            </div>
            <div class="part">
              <h2 class="section-label">Collections</h2>
              <FileChips {bookmark} {editor} {collections} section="collections" />
            </div>
            {#if filingFailure(editor.failed) !== undefined}<p class="error" role="alert">{filingFailure(editor.failed)}</p>{/if}
            <div class="part saved">
              <h2 class="section-label">Saved</h2>
              {#if savedDate}<p><time datetime={savedDate.toISOString()}>{savedOn.format(savedDate)}</time> · on this device</p>{/if}
            </div>
          </aside>
        {/if}
        <div class="text">
          {#if hasBody}
            {#if paragraphs.length > 0 && (shown.details?.type === "recipe" || shown.details?.type === "post")}<h2 class="section-label source">Page text</h2>{/if}
            {#each paragraphs as paragraph, i (i)}
              {#if paragraph.code}
                <pre class="code" dir="ltr" {@attach fill(paragraph.pieces)}></pre>
              {:else}
                <p dir="auto" {@attach fill(paragraph.pieces)}></p>
              {/if}
            {/each}
          {:else}
            <StateBlock title="No saved text" line="This bookmark has no saved text.">
              <a class="btn" href={shown.address} target="_blank" rel="noreferrer">Open the page</a>
            </StateBlock>
          {/if}
        </div>
      </div>
    {/if}
  </div>
</div>

<svelte:window
  onkeydowncapture={(event) => (tabbing = event.key === "Tab")}
  onpointerdowncapture={() => (tabbing = false)}
/>

{#if menu !== undefined}
  <Menu anchor={menu.anchor} label={menu.label} showLabel={menu.label === "Typeface"} items={menu.items} onclose={() => (menu = undefined)} />
{/if}
{#if bookmark}
  <BookmarkPicker {bookmark} {editor} {collections} {collectionCounts} {suggestions} fallback={() => scroller} />
{/if}

<style>
  .reader {
    --read: var(--font);
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  }

  .reader.serif {
    --read: var(--serif);
    --fs-read: 17.5px;
    --lh-read: 1.6;
  }

  .bar {
    display: flex;
    flex: none;
    align-items: center;
    gap: 10px;
    height: var(--top-h);
    padding: 0 16px;
    border-bottom: 1px solid var(--line);
  }

  .back {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 6px;
    height: var(--ctl-h);
    padding: 0 8px 0 4px;
    border: 1px solid transparent;
    border-radius: 7px;
    background: none;
    color: var(--text2);
    font: 500 var(--fs-md) / 1 var(--font);
    cursor: pointer;
  }

  .back:hover {
    background: var(--hover);
    color: var(--text);
  }

  .back:focus-visible,
  .where a:focus-visible,
  .arrow:focus-visible {
    outline: var(--focus);
    outline-offset: 1px;
  }

  .where {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    color: var(--muted);
    font-size: var(--fs-sm);
  }

  .where a {
    min-width: 0;
    overflow: hidden;
    color: var(--text2);
    text-decoration: none;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .where a:hover {
    text-decoration: underline;
  }

  .spacer {
    flex: 1;
  }

  .find {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 8px;
    height: var(--ctl-h);
    padding: 0 4px 0 9px;
    border: 1px solid var(--ctl);
    border-radius: 7px;
    color: var(--text2);
    font-size: var(--fs-sm);
  }

  .find .word {
    max-width: 12rem;
    overflow: hidden;
    color: var(--text);
    font-family: var(--mono);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .find .count {
    color: var(--muted);
    white-space: nowrap;
  }

  .arrow {
    display: inline-grid;
    place-items: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: none;
    border-radius: var(--r-xs);
    background: none;
    color: var(--text2);
    cursor: pointer;
  }

  .arrow:hover:not(:disabled) {
    background: var(--hover);
    color: var(--text);
  }

  .arrow:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .btn.aa {
    flex: none;
    padding: 0 8px;
    font-weight: 600;
    letter-spacing: -0.01em;
  }

  .error {
    margin: 0;
    color: var(--danger);
    font-size: var(--fs-sm);
  }

  .bar-error {
    padding: 6px 16px;
    border-bottom: 1px solid var(--line);
  }

  .scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 40px 0 var(--toast-room);
    scroll-padding-bottom: var(--toast-room);
  }

  .scroll:focus {
    outline: none;
  }

  /* The text takes the keyboard when the reader opens, without a ring; Tab to it shows one inside the window's edge. */
  .scroll.tabbed:focus {
    outline: var(--focus);
    outline-offset: -3px;
  }

  .loading {
    margin: 0;
    color: var(--muted);
    text-align: center;
  }

  .body {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 560px) 232px minmax(0, 1fr);
    grid-template-rows: auto 1fr;
    grid-template-areas:
      ". head margin ."
      ". text margin .";
    column-gap: 56px;
    padding: 0 16px;
  }

  .head {
    grid-area: head;
    min-width: 0;
  }

  .text {
    grid-area: text;
    min-width: 0;
    font: 400 var(--fs-read) / var(--lh-read) var(--read);
    color: var(--text);
    overflow-wrap: anywhere;
  }

  .text p {
    margin: 0 0 1em;
    white-space: pre-wrap;
  }

  .text pre.code {
    margin: 0 0 1em;
    padding: var(--s2) var(--s3);
    border-radius: var(--r-sm);
    background: var(--sunk);
    font: 400 var(--fs-lg) / 1.55 var(--mono);
    white-space: pre-wrap;
    tab-size: 4;
    overflow-wrap: anywhere;
  }

  .text .source {
    margin: 0 0 10px;
  }

  /* `fill` creates the marks, so they carry no scoping class. */
  .body :global(mark) {
    padding: 0 1px;
    border-radius: 2px;
    background: color-mix(in srgb, var(--star) 32%, transparent);
    color: inherit;
  }

  .body :global(mark.current) {
    background: color-mix(in srgb, var(--star) 60%, transparent);
    outline: 2px solid var(--star);
    outline-offset: 0;
  }

  .margin {
    grid-area: margin;
    align-self: start;
    position: sticky;
    top: 8px;
    display: flex;
    flex-direction: column;
    gap: 20px;
    min-width: 0;
    padding-top: 8px;
    font-family: var(--font);
    font-size: var(--fs-md);
  }

  .part {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .part p {
    margin: 0;
  }

  .saved p {
    color: var(--muted);
  }

  .saved time {
    color: var(--text2);
  }

  @media (width < 1100px) {
    .body {
      grid-template-columns: minmax(0, 520px) 188px;
      justify-content: center;
      column-gap: 40px;
      grid-template-areas:
        "head margin"
        "text margin";
      padding: 0 28px;
    }

    .scroll {
      padding-top: 32px;
    }

    .where .rest {
      display: none;
    }
  }

  @media (width < 800px) {
    .body {
      grid-template-columns: minmax(0, 560px);
      grid-template-areas:
        "head"
        "margin"
        "text";
      padding: 0 20px;
    }

    .scroll {
      padding-top: 24px;
    }

    .margin {
      position: static;
      flex-flow: row wrap;
      gap: 10px 5px;
      margin: -10px 0 22px;
      padding: 12px 0;
      border-top: 1px solid var(--line);
      border-bottom: 1px solid var(--line);
    }

    .margin .note {
      flex: 1 1 100%;
    }

    .margin .section-label,
    .margin .saved {
      display: none;
    }

    .margin :global(.note .section-label) {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  }

  @media (width < 480px) {
    .bar {
      gap: 6px;
      padding: 0 10px;
    }

    .body {
      padding: 0 16px;
    }

    .scroll {
      padding-top: 20px;
    }

    .where,
    .back :global(kbd) {
      display: none;
    }
  }

  @media (forced-colors: active) {
    .body :global(mark) {
      forced-color-adjust: none;
      background: Mark;
      color: MarkText;
    }

    .body :global(mark.current) {
      outline-color: Highlight;
    }
  }
</style>
