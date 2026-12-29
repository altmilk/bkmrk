<script lang="ts">
  import { tick } from "svelte";
  import { repeatedClick } from "./clicks.ts";
  import { shownDate } from "./dates.ts";
  import { BookmarkEdit, filingFailure, verbFailure } from "./bookmark-edit.svelte.ts";
  import BookmarkPicker from "./BookmarkPicker.svelte";
  import Dialog from "./Dialog.svelte";
  import FileChips from "./FileChips.svelte";
  import Icon from "./Icon.svelte";
  import Kbd from "./Kbd.svelte";
  import { getKeyboard } from "./keyboard.svelte.ts";
  import { followLink } from "./link.ts";
  import { addressChange, archivedCopy, linkFinding, linkMarked, withFragment } from "./links.ts";
  import { snippetReaderBlocks } from "./reader-text.ts";
  import Menu, { type MenuItem } from "./Menu.svelte";
  import NoteField from "./NoteField.svelte";
  import SiteIcon from "./SiteIcon.svelte";
  import type { AddressProblem, BookmarkRow, CollectionProblem, CollectionRow, Edits } from "./source.ts";
  import TypedDetails from "./TypedDetails.svelte";
  import VerbRow from "./VerbRow.svelte";

  interface Props {
    /** The bookmark as stored. The parent mounts a new pane for each bookmark. */
    bookmark: BookmarkRow;
    edits: Edits;
    textExcerpt(id: string): Promise<{ words: number; excerpt: string }>;
    icon: string | undefined;
    thumbnail: string | undefined;
    removeThumbnail(id: string): Promise<void>;
    removeDetails(id: string): Promise<void>;
    collections: CollectionRow[];
    collectionCounts: Map<string, number>;
    createCollection(name: string, parent: string | null): Promise<{ id: string } | CollectionProblem>;
    suggestions: [tag: string, count: number][];
    suggestTags(id: string): Promise<string[]>;
    report(error: unknown): void;
    history: string;
    onhistory(): void;
    read: string;
    onread(): void;
    onmarkdown(mode: "copy" | "options"): void;
    oncopyaddress(): void;
    onrunrule(anchor: HTMLElement): void;
    running: boolean;
    onupdated(bookmark: BookmarkRow): void;
    onremoved(id: string): void;
    /** Called with the typing Escape dropped from the title, which `restoreTitle` puts back. */
    ondiscardtitle(text: string): void;
    onclose(): void;
    linkChecks?: boolean;
    checkLink?: ((id: string) => { done: Promise<void>; cancel(): void }) | undefined;
  }

  let {
    bookmark,
    edits,
    textExcerpt,
    icon,
    thumbnail,
    removeThumbnail,
    removeDetails,
    collections,
    collectionCounts,
    createCollection,
    suggestions,
    suggestTags,
    report,
    history,
    onhistory,
    read,
    onread,
    onmarkdown,
    oncopyaddress,
    onrunrule,
    running,
    onupdated,
    onremoved,
    ondiscardtitle,
    onclose,
    linkChecks = false,
    checkLink,
  }: Props = $props();

  const keyboard = getKeyboard();

  const editor = new BookmarkEdit({
    bookmark: () => bookmark,
    get edits() {
      return edits;
    },
    createCollection: (name, parent) => createCollection(name, parent),
    report: (error) => report(error),
    suggestTags: (id) => suggestTags(id),
    onupdated: (row) => onupdated(row),
    onremoved: (id) => onremoved(id),
  });
  const values = editor.values;

  const savedOn = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  const saved = $derived(shownDate(bookmark.createdAt));
  const wordCount = new Intl.NumberFormat();
  const PROBLEMS: Record<AddressProblem, string> = {
    invalid: "Enter an http or https address.",
    taken: "Another bookmark has this address.",
  };

  const describedRemove = `remove-note-${Math.random().toString(36).slice(2)}`;
  let text = $state<{ words: number; excerpt: string }>();
  const words = $derived(text?.words);
  let textReads = 0;

  $effect(() => {
    const { id } = bookmark;
    const seq = ++textReads;
    textExcerpt(id).then((found) => {
      if (seq === textReads) text = found;
    }, report);
  });

  function once(action: (event: MouseEvent) => void) {
    return (event: MouseEvent) => {
      if (!repeatedClick(event)) action(event);
    };
  }

  let root: HTMLDivElement | undefined = $state();
  let titleField: HTMLTextAreaElement | undefined = $state();
  // A post shows its author and text in place of a title, so its title shows only while it is edited or a write of it failed.
  const post = $derived(bookmark.details?.type === "post");
  let editingTitle = $state(false);
  const titleShown = $derived(!post || editingTitle || editor.unwritten.title);

  $effect(() => {
    void values.title;
    void titleShown;
    if (!titleField) return;
    titleField.style.height = "auto";
    titleField.style.height = `${titleField.scrollHeight + titleField.offsetHeight - titleField.clientHeight}px`;
  });

  export async function editTitle() {
    editingTitle = true;
    await tick();
    titleField?.focus();
    titleField?.select();
  }

  export async function restoreTitle(typed: string) {
    editingTitle = true;
    values.title = typed;
    editor.draft("title", typed);
    await tick();
    titleField?.focus();
    titleField?.setSelectionRange(typed.length, typed.length);
  }

  export function showing(): string {
    return bookmark.id;
  }

  export function file(first: "tags" | "collections") {
    menu = undefined;
    editor.file(first);
  }

  function ontitlekeydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      void editor.commit();
    } else if (event.key === "Escape") {
      // Marked as handled, so the manager's Escape leaves the pane open.
      event.preventDefault();
      const typed = editor.dropTitle();
      if (typed !== undefined) ondiscardtitle(typed);
      root?.focus();
    }
  }

  function onTitleBlur() {
    editingTitle = false;
  }

  let addressDialog = $state(false);

  /** What a move to `typed` drops; as the store decides, a change of only the query or the fragment drops nothing. */
  function addressNote(typed: string): string | undefined {
    const parsed = URL.canParse(typed.trim()) ? new URL(typed.trim()) : undefined;
    const now = URL.canParse(bookmark.address) ? new URL(bookmark.address) : undefined;
    if (parsed === undefined || now === undefined || !["http:", "https:"].includes(parsed.protocol)) return undefined;
    if (parsed.protocol === now.protocol && parsed.host === now.host && parsed.pathname === now.pathname) return undefined;
    return "This is a different page, so bkmrk will remove the icon, thumbnail, and details. Undo won't bring them back. The page text from the old page stays.";
  }

  async function saveAddress({ text: typed }: { text: string }): Promise<string | undefined> {
    const stored = editor.saved("address");
    if (typed === stored) return undefined;
    values.address = typed;
    editor.draft("address", typed);
    const problem = await editor.commit();
    if (problem === undefined && !editor.unwritten.address) return undefined;
    const failedWrite = editor.unwritten.address;
    // The background holds no address it refused, so the next commit of another field doesn't send it again.
    values.address = editor.saved("address");
    editor.draft("address", editor.saved("address"));
    if (failedWrite) return "Couldn't save the address.";
    return problem === undefined ? undefined : PROBLEMS[problem];
  }

  type Content = "text" | "thumbnail" | "details";
  const QUESTIONS: Record<Content, string> = { text: "Remove saved text?", thumbnail: "Remove thumbnail?", details: "Remove details?" };
  const NAMES: Record<Content, string> = { text: "Remove saved text", thumbnail: "Remove thumbnail", details: "Remove details" };

  let confirming = $state<Content>();

  function quietRemove(kind: Content): HTMLElement | null | undefined {
    return root?.querySelector<HTMLElement>(`[data-remove="${kind}"]`);
  }

  async function ask(kind: Content) {
    confirming = kind;
    await tick();
    root?.querySelector<HTMLElement>(".confirm .cancel")?.focus();
  }

  async function cancel(kind: Content) {
    confirming = undefined;
    await tick();
    quietRemove(kind)?.focus();
  }

  function onconfirmkeydown(event: KeyboardEvent, kind: Content) {
    if (event.key !== "Escape" || event.isComposing) return;
    event.preventDefault();
    void cancel(kind);
  }

  async function confirm(kind: Content, removal: () => Promise<boolean>) {
    const removed = await removal();
    confirming = undefined;
    await tick();
    if (removed) (kind === "details" ? root : pageText)?.focus();
    else quietRemove(kind)?.focus();
  }

  async function removeText(): Promise<boolean> {
    if (await editor.update({ removeText: true })) {
      editor.failed = undefined;
      return true;
    }
    editor.failed = "text";
    return false;
  }

  async function dropThumbnail(): Promise<boolean> {
    try {
      await removeThumbnail(bookmark.id);
      editor.failed = undefined;
      return true;
    } catch (error) {
      report(error);
      editor.failed = "thumbnail";
      return false;
    }
  }

  async function dropDetails(): Promise<boolean> {
    try {
      await removeDetails(bookmark.id);
      editor.failed = undefined;
      return true;
    } catch (error) {
      report(error);
      editor.failed = "details";
      return false;
    }
  }

  const REMOVALS: Record<Content, () => Promise<boolean>> = { text: removeText, thumbnail: dropThumbnail, details: dropDetails };

  let pageText: HTMLElement | undefined = $state();
  let excerptElement: HTMLElement | undefined = $state();
  let overflows = $state(false);
  const paragraphs = $derived.by((): { text: string; code: boolean }[] => {
    const excerpt = text?.excerpt ?? "";
    const details = bookmark.details;
    if (details?.type === "snippet" && details.files !== undefined) return snippetReaderBlocks(excerpt, details.files);
    return excerpt
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => ({ text: line, code: false }));
  });
  const readable = $derived(words !== undefined && (words > 0 || post));
  const readKeys = $derived(keyboard?.keys("read")[0]?.join(" ").replaceAll("+", " "));

  $effect(() => {
    void paragraphs;
    void thumbnail;
    if (excerptElement) overflows = excerptElement.scrollHeight > excerptElement.clientHeight + 1;
  });

  let moreButton: HTMLElement | undefined;
  let menu = $state.raw<{ anchor: HTMLElement; items: MenuItem[] }>();

  function openMoreMenu(anchor: HTMLElement) {
    if (menu !== undefined) return;
    editor.picker = undefined;
    moreButton = anchor;
    menu = {
      anchor,
      items: [
        { label: "Read", icon: "book-open", action: "read", href: read, disabled: !readable, run: (event) => (event === undefined ? onread() : followLink(event, onread)) },
        { label: "Edit title", icon: "text-cursor-input", action: "rename", run: () => void editTitle() },
        { label: "Edit address…", icon: "pencil", run: () => (addressDialog = true) },
        { label: "Copy address", icon: "link", action: "copy", run: oncopyaddress },
        { label: "Run rule…", icon: "zap", disabled: running, run: () => onrunrule(anchor) },
        { label: "History", icon: "history", href: history, run: (event) => (event === undefined ? onhistory() : followLink(event, onhistory)) },
        { label: "Remove", icon: "trash-2", action: "remove", danger: true, separated: true, run: () => void editor.remove() },
      ],
    };
  }

  const shownAddress = $derived.by(() => {
    const bare = bookmark.address.replace(/^https?:\/\/(www\.)?/u, "");
    const tail = bare.length > 40 ? bare.slice(-16) : "";
    return { head: tail === "" ? bare : bare.slice(0, -16), tail };
  });
  const site = $derived(URL.canParse(bookmark.address) ? new URL(bookmark.address).hostname.replace(/^www\./u, "") : bookmark.address);

  const link = $derived(bookmark.link);
  const linkShown = $derived(linkChecks || linkMarked(link));
  const checkedOn = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
  let checking = $state.raw<{ cancel(): void }>();
  let moving = $state(false);

  $effect(() => () => checking?.cancel());

  function checkNow() {
    if (checking !== undefined || checkLink === undefined) return;
    const started = checkLink(bookmark.id);
    checking = started;
    void started.done.finally(() => {
      if (checking === started) checking = undefined;
    });
  }

  const newAddress = $derived(link?.status === "moved" ? link.finalAddress : link?.status === "ok" && link.variant !== undefined ? withFragment(bookmark.address, link.variant) : undefined);

  const moveMessage = $derived.by(() => {
    if (newAddress === undefined) return "";
    const dropped = addressNote(newAddress);
    const kept = link?.status === "moved" ? " bkmrk only keeps the site and path from the redirect." : "";
    return `${addressChange(bookmark.address, newAddress)}${kept} ${dropped ?? "The icon, thumbnail, and details stay."} Undo puts the old address back.`;
  });
</script>

{#snippet confirmRow(kind: Content)}
  <div class="confirm" role="group" aria-labelledby="confirm-{kind}-question">
    <span class="question"><span id="confirm-{kind}-question">{QUESTIONS[kind]}</span> <span class="undone">Can't be undone.</span></span>
    <button type="button" class="btn sm cancel" onclick={once(() => void cancel(kind))} onkeydown={(event) => onconfirmkeydown(event, kind)}>Cancel</button>
    <button type="button" class="btn sm danger" aria-describedby={describedRemove} onclick={once(() => void confirm(kind, REMOVALS[kind]))} onkeydown={(event) => onconfirmkeydown(event, kind)}>Remove</button>
  </div>
{/snippet}

{#snippet quietRemoveButton(kind: Content)}
  <button type="button" class="btn sm quiet" data-remove={kind} aria-label={NAMES[kind]} title="{NAMES[kind]}. Can't be undone." aria-describedby={describedRemove} onclick={once(() => void ask(kind))}>Remove</button>
{/snippet}

{#snippet removeDetailsAction()}
  {@render quietRemoveButton("details")}
{/snippet}

<div class="detail" tabindex="-1" bind:this={root}>
  <span id={describedRemove} class="visually-hidden">Can't be undone.</span>
  <div class="bar">
    <button type="button" class="btn sm icon quiet back" aria-label="Back" {...keyboard?.hint("close", "Back")} onclick={once(onclose)}>
      <Icon name="arrow-left" />
    </button>
    <SiteIcon src={icon} {site} />
    <span class="address" title={bookmark.address} dir="ltr"><span class="head">{shownAddress.head}</span>{#if shownAddress.tail !== ""}<span class="tail">{shownAddress.tail}</span>{/if}</span>
    <button type="button" class="btn sm icon quiet close" aria-label="Close" {...keyboard?.hint("close", "Close")} onclick={once(onclose)}>
      <Icon name="x" />
    </button>
  </div>

  {#if titleShown}
    <textarea
      id="bookmark-title"
      class="title"
      rows="1"
      autocomplete="off"
      aria-label="Title"
      placeholder="Untitled"
      bind:value={values.title}
      bind:this={titleField}
      oninput={(event) => editor.draft("title", event.currentTarget.value)}
      onchange={() => editor.commit()}
      onkeydown={ontitlekeydown}
      onfocus={() => (editingTitle = true)}
      onblur={onTitleBlur}
      aria-describedby={editor.unwritten.title ? "bookmark-title-error" : undefined}
    ></textarea>
    {#if editor.unwritten.title}
      <p id="bookmark-title-error" class="error" role="alert">Couldn't save the title.</p>
    {/if}
  {/if}

  <VerbRow {bookmark} {editor} {onmarkdown} onmore={openMoreMenu} moreOpen={menu !== undefined} narrow="container" />
  {#if verbFailure(editor.failed, bookmark) !== undefined}
    <p class="error" role="alert">{verbFailure(editor.failed, bookmark)}</p>
  {/if}

  {#if bookmark.details !== undefined}
    <div class="block">
      {#if confirming === "details"}{@render confirmRow("details")}{/if}
      <TypedDetails details={bookmark.details} {words} actions={confirming === "details" ? undefined : removeDetailsAction} />
      {#if editor.failed === "details"}<p class="error" role="alert">Couldn't remove the details.</p>{/if}
    </div>
  {/if}

  <dl class="properties">
    <div class="property">
      <dt>Tags</dt>
      <dd><FileChips {bookmark} {editor} {collections} section="tags" /></dd>
    </div>
    <div class="property">
      <dt>Collections</dt>
      <dd><FileChips {bookmark} {editor} {collections} section="collections" /></dd>
    </div>
    <div class="property">
      <dt>Saved</dt>
      <dd>
        {#if saved}<time datetime={saved.toISOString()}>{savedOn.format(saved)}</time>{/if}
        {#if bookmark.archived}<span class="badge">Archived</span>{/if}
      </dd>
    </div>
    {#if linkShown}
      <div class="property link-line">
        <dt>Link</dt>
        <dd>
          <span class="finding" class:broken={link?.status === "broken"}>{link === undefined ? "Not checked yet" : linkFinding(link)}</span>
          {#if link?.checkedAt !== undefined && link.status !== "pending"}<span class="checked">· checked {checkedOn.format(link.checkedAt)}</span>{/if}
          <span class="link-actions">
            {#if linkChecks && checkLink !== undefined}
              <button type="button" class="btn sm quiet" disabled={checking !== undefined} onclick={once(checkNow)}>{checking === undefined ? "Check now" : "Checking…"}</button>
            {/if}
            {#if newAddress !== undefined}
              <button type="button" class="btn sm" onclick={once(() => (moving = true))}>Update address</button>
            {/if}
            {#if link?.status === "redirects"}
              <a class="btn sm quiet" href={bookmark.address} target="_blank" rel="noreferrer">Open<Icon name="external-link" size={14} /></a>
            {/if}
            {#if linkMarked(link)}
              <a class="btn sm quiet" href={archivedCopy(bookmark.address)} target="_blank" rel="noreferrer">Open archived copy<Icon name="external-link" size={14} /></a>
            {/if}
            {#if link?.status === "broken"}
              {#if !bookmark.archived}<button type="button" class="btn sm quiet" onclick={once(() => void editor.toggleArchived())}>Archive</button>{/if}
              <button type="button" class="btn sm quiet" onclick={once(() => void editor.remove())}>Remove</button>
            {/if}
          </span>
          {#if link?.status === "broken" && words !== undefined && words > 0}
            <p class="kept">The page is gone. bkmrk kept its text. <a href={read} onclick={(event) => (repeatedClick(event) ? event.preventDefault() : followLink(event, onread))}>Read</a></p>
          {/if}
        </dd>
      </div>
    {/if}
  </dl>
  {#if filingFailure(editor.failed) !== undefined}
    <p class="error" role="alert">{filingFailure(editor.failed)}</p>
  {/if}

  <section class="note">
    <NoteField {editor} id="bookmark-notes" variant="pane" onleave={() => root?.focus()} />
  </section>

  <section class="page-text" aria-label="Page text" tabindex="-1" bind:this={pageText}>
    {#if confirming === "text" || confirming === "thumbnail"}
      {@render confirmRow(confirming)}
    {:else}
      <div class="text-head">
        <h3 class="section-label">Page text{#if words !== undefined && words > 0}<span class="count">{` · ${wordCount.format(words)} ${words === 1 ? "word" : "words"}`}</span>{/if}</h3>
        <span class="text-actions">
          {#if words !== undefined && words > 0}{@render quietRemoveButton("text")}{/if}
          {#if readable}
            <a class="btn sm read" href={read} {...keyboard?.hint("read", "Read")} onclick={(event) => (repeatedClick(event) ? event.preventDefault() : followLink(event, onread))}
              ><Icon name="book-open" size={15} />Read{#if readKeys !== undefined}<Kbd keys={readKeys} />{/if}</a
            >
          {/if}
        </span>
      </div>
    {/if}
    {#if editor.failed === "text"}<p class="error" role="alert">Couldn't remove the text.</p>{/if}
    {#if editor.failed === "thumbnail"}<p class="error" role="alert">Couldn't remove the thumbnail.</p>{/if}
    <div class="excerpt" class:overflows bind:this={excerptElement}>
      {#if thumbnail !== undefined}
        <figure class="thumbnail">
          <img src={thumbnail} alt="Thumbnail" />
          {#if confirming !== "thumbnail"}
            <button type="button" class="thumbnail-remove" data-remove="thumbnail" aria-label={NAMES.thumbnail} title="{NAMES.thumbnail}. Can't be undone." aria-describedby={describedRemove} onclick={once(() => void ask("thumbnail"))}
              ><Icon name="x" size={14} /></button
            >
          {/if}
        </figure>
      {/if}
      {#if !post}
        {#each paragraphs as paragraph, i (i)}{#if paragraph.code}<pre class="code" dir="ltr">{paragraph.text}</pre>{:else}<p dir="auto">{paragraph.text}</p>{/if}{/each}
        {#if words === 0}<p class="none">No page text saved</p>{/if}
      {/if}
    </div>
  </section>
</div>

{#if menu !== undefined}
  <Menu anchor={menu.anchor} label="More" items={menu.items} onclose={() => (menu = undefined)} />
{/if}
<BookmarkPicker {bookmark} {editor} {collections} {collectionCounts} {suggestions} fallback={() => root} />
{#if moving && newAddress !== undefined}
  {@const target = newAddress}
  <Dialog
    title="Update address"
    message={moveMessage}
    confirm="Update"
    onsubmit={() => saveAddress({ text: target })}
    onclose={() => (moving = false)}
  />
{/if}
{#if addressDialog}
  <Dialog
    title="Edit address"
    field={{ label: "Address", value: bookmark.address }}
    note={addressNote}
    confirm="Save"
    onsubmit={saveAddress}
    onclose={() => {
      addressDialog = false;
      void tick().then(() => moreButton?.focus());
    }}
  />
{/if}

<style>
  .detail {
    display: flex;
    flex-direction: column;
    gap: var(--s4);
    min-width: 0;
  }

  .detail:focus {
    outline: none;
  }

  .bar {
    position: sticky;
    top: calc(-1 * var(--s4));
    z-index: 2;
    display: flex;
    align-items: center;
    gap: var(--s2);
    min-height: 44px;
    margin: calc(-1 * var(--s4)) calc(-1 * var(--s4)) calc(-1 * var(--s2));
    padding: 0 var(--s3) 0 var(--s4);
    background: var(--bg);
  }

  .back {
    display: none;
    margin-left: calc(-1 * var(--s1));
  }

  @media (width < 800px) {
    .back {
      display: inline-flex;
    }

    .close {
      display: none;
    }
  }

  .address {
    display: flex;
    flex: 1;
    min-width: 0;
    color: var(--text2);
    font-size: var(--fs-sm);
    white-space: nowrap;
  }

  .address .head {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .address .tail {
    flex: none;
  }

  p {
    margin: 0;
  }

  textarea {
    box-sizing: border-box;
    width: 100%;
    min-width: 0;
    margin: 0;
    border: 1px solid transparent;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text);
    font: inherit;
    resize: none;
    overflow: hidden;
    overflow-wrap: anywhere;
  }

  textarea:hover {
    background: var(--hover);
  }

  textarea:focus {
    border-color: var(--accent);
    outline: var(--focus);
    outline-offset: 1px;
    background: var(--bg);
  }

  textarea::placeholder {
    color: var(--muted);
  }

  .title {
    margin: -3px -6px -6px;
    width: calc(100% + 12px);
    padding: 2px 5px;
    font-size: var(--fs-xl);
    font-weight: 650;
    letter-spacing: -0.01em;
    line-height: 1.3;
  }

  .error {
    color: var(--danger);
    font-size: var(--fs-sm);
  }

  .block {
    display: flex;
    flex-direction: column;
    gap: var(--s2);
    padding-top: var(--s4);
    border-top: 1px solid var(--line);
  }

  .properties {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 0;
    padding-top: var(--s4);
    border-top: 1px solid var(--line);
  }

  .property {
    display: grid;
    grid-template-columns: 104px minmax(0, 1fr);
    align-items: start;
  }

  dt {
    padding-top: 3px;
    color: var(--text2);
  }

  dd {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    min-width: 0;
    min-height: 24px;
    margin: 0;
  }

  dd time {
    color: var(--text);
  }

  .link-line .finding {
    color: var(--text);
  }

  .link-line .finding.broken {
    color: var(--danger);
  }

  .link-line .checked {
    color: var(--muted);
    font-size: var(--fs-sm);
  }

  .link-actions {
    display: flex;
    flex-basis: 100%;
    flex-wrap: wrap;
    gap: var(--s1);
  }

  .link-actions:empty {
    display: none;
  }

  .link-actions a.btn {
    text-decoration: none;
  }

  .kept {
    flex-basis: 100%;
    margin: 0;
    color: var(--text2);
    font-size: var(--fs-sm);
  }

  .note {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding-top: var(--s4);
    border-top: 1px solid var(--line);
  }

  .page-text {
    display: flex;
    flex-direction: column;
    gap: var(--s2);
    padding-top: var(--s4);
    border-top: 1px solid var(--line);
  }

  .page-text:focus {
    outline: none;
  }

  .text-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s2);
    min-height: var(--ctl-h-sm);
  }

  h3 .count {
    font-weight: 400;
    letter-spacing: 0;
  }

  .text-actions {
    display: flex;
    align-items: center;
    gap: var(--s1);
  }

  .read {
    gap: 6px;
  }

  .confirm {
    display: flex;
    align-items: center;
    gap: var(--s2);
    min-height: var(--ctl-h-sm);
    padding: 6px 6px 6px 12px;
    border: 1px solid var(--accent);
    border-radius: var(--r-md);
    outline: var(--focus);
    outline-offset: 1px;
  }

  .question {
    flex: 1 1 auto;
    min-width: 0;
    font-size: var(--fs-sm);
    font-weight: 600;
  }

  .question .undone {
    color: var(--text2);
    font-weight: 400;
  }

  .question > span {
    white-space: nowrap;
  }

  .confirm .btn {
    flex: none;
  }

  .excerpt {
    display: flow-root;
    max-height: 22rem;
    overflow: hidden;
    font-size: var(--fs-md);
    line-height: 1.6;
    overflow-wrap: anywhere;
  }

  .excerpt.overflows {
    mask-image: linear-gradient(to bottom, #000 calc(100% - 4rem), transparent);
  }

  .excerpt p + p,
  .excerpt pre + p,
  .excerpt p + pre {
    margin-top: 0.75em;
  }

  .excerpt pre.code {
    margin: 0.5em 0 0;
    padding: var(--s2) var(--s3);
    border-radius: var(--r-sm);
    background: var(--sunk);
    font: 400 var(--fs-sm) / 1.55 var(--mono);
    white-space: pre-wrap;
    tab-size: 4;
    overflow-wrap: anywhere;
  }

  .none {
    color: var(--muted);
    font-size: var(--fs-sm);
  }

  .thumbnail {
    position: relative;
    float: right;
    width: 120px;
    margin: 4px 0 8px 16px;
  }

  .thumbnail img {
    display: block;
    width: 100%;
    aspect-ratio: 16 / 10;
    object-fit: cover;
    object-position: top;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
  }

  .thumbnail-remove {
    position: absolute;
    top: 4px;
    right: 4px;
    display: inline-grid;
    place-items: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: var(--r-pill);
    background: var(--raise);
    color: var(--text2);
    cursor: pointer;
  }

  .thumbnail-remove:hover {
    color: var(--text);
  }

  @media (hover: hover) {
    .thumbnail-remove {
      opacity: 0;
    }

    .thumbnail:hover .thumbnail-remove,
    .thumbnail-remove:focus-visible {
      opacity: 1;
    }
  }

  .thumbnail-remove:focus-visible {
    outline: var(--focus);
    outline-offset: 1px;
  }

  @media (forced-colors: active) {
    textarea:focus,
    .confirm {
      outline: 2px solid Highlight;
    }

  }
</style>
