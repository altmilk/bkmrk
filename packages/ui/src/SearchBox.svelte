<script lang="ts">
  import { tick, untrack } from "svelte";
  import { repeatedClick } from "./clicks.ts";
  import Icon from "./Icon.svelte";
  import Kbd from "./Kbd.svelte";
  import { getKeyboard } from "./keyboard.svelte.ts";
  import { BINDINGS, capText, isMac } from "./keys.ts";
  import type { QuerySyntax } from "./source.ts";
  import { keysAt, suggest, type SuggestData, type Suggestion } from "./suggest.ts";
  import { joinText, removeToken, segment, tokenEnd, type Segments } from "./tokens.ts";

  interface Props {
    value: string;
    fixed?: string | undefined;
    /** The view a search is confined to, shown as a fixed `in:` token that isn't part of the query. */
    scope?: string | undefined;
    syntax: QuerySyntax;
    data: SuggestData;
    flagged?: (text: string) => boolean;
    /** Called when the list wants sites to suggest; the parent answers through `data.sites`. */
    onwantsites(): void;
    oninput(text: string): void;
    /** Enter with no suggestion highlighted. */
    onenter(): void;
    /** Escape with the list closed. */
    onescape(): void;
    /** Down arrow with the list closed. */
    ondown(): void;
    onsave?: (() => void) | undefined;
    onupdate?: (() => void) | undefined;
    onsavenew?: (() => void) | undefined;
    input?: HTMLInputElement | undefined;
  }

  let { value, fixed, scope, syntax, data, flagged = () => false, onwantsites, oninput, onenter, onescape, ondown, onsave, onupdate, onsavenew, input = $bindable() }: Props = $props();
  const keyboard = getKeyboard();
  const keysKeys = $derived(BINDINGS.filter((binding) => binding.action === "suggest").map((binding) => capText(binding.keys, keyboard?.mac ?? isMac())));

  /*
   * The field shows `text` as tokens up to `end` (`tokens.ts`) followed by the input, which holds the rest exactly as
   * typed. The field never reorders or rewrites the query.
   */
  let text = $state(untrack(() => value));
  let end = $state(untrack(() => tokenEnd(value, syntax.pieces(value))));
  const segments: Segments = $derived(segment(text, syntax.pieces(text), end));
  const shown = $derived(text.slice(segments.rest));
  const fixedSegments = $derived(fixed === undefined ? undefined : segment(fixed, syntax.pieces(fixed), tokenEnd(fixed, syntax.pieces(fixed))));

  let items = $state.raw<Suggestion[]>([]);
  let open = $state(false);
  let dismissed = false;
  let highlighted = $state(-1);
  let keysAsked = false;
  let focused = $state(false);
  let composing = $state(false);
  // Counts the list's changes, so a click applies only the option its press started on in the same list.
  let listVersion = 0;
  let pressed: { index: number; version: number } | undefined;
  let tokenButtons: HTMLButtonElement[] = $state([]);
  let whole = $state(false);

  $effect(() => {
    const next = value;
    untrack(() => {
      if (next === text) return;
      text = next;
      end = tokenEnd(next, syntax.pieces(next));
      whole = false;
      close();
    });
  });

  /**
   * Reads the input's text into the query. `split` turns the filters before the caret that whitespace ends into tokens;
   * otherwise the tokens stay, unless the new text joins one to its neighbor with `OR`.
   */
  function read(split: boolean) {
    if (input === undefined) return;
    const typed = input.value;
    const replaced = whole;
    if (replaced) {
      whole = false;
      end = 0;
    }
    const full = joinText(replaced ? "" : text.slice(0, segments.rest), typed);
    const caret = full.length - typed.length + (input.selectionStart ?? typed.length);
    const pieces = syntax.pieces(full);
    const next = composing ? Math.min(end, tokenEnd(full, pieces, 0, end)) : tokenEnd(full, pieces, split ? caret : 0, end);
    const rest = segment(full, pieces, next).rest;
    text = full;
    end = next;
    if (!composing && input.value !== full.slice(rest)) {
      input.value = full.slice(rest);
      const at = Math.max(0, caret - rest);
      input.setSelectionRange(at, at);
    }
    oninput(full);
  }

  function settle() {
    if (composing) return;
    end = tokenEnd(text, syntax.pieces(text));
  }

  function refresh() {
    if (input === undefined) return;
    dismissed = false;
    const cursor = input.selectionStart ?? input.value.length;
    const at = syntax.termAt(input.value, cursor);
    if (at?.node.type === "term" && at.node.key === "site" && data.sites.length === 0) onwantsites();
    items = suggest(input.value, cursor, syntax, data, keysAsked);
    listVersion++;
    open = items.length > 0;
    if (!open) keysAsked = false;
    highlighted = -1;
  }

  // Sites arrive after the list first asks for them, so a `site:` filter at the caret reads its suggestions again, unless the list was closed since.
  $effect(() => {
    void data.sites;
    untrack(() => {
      if (input === undefined || document.activeElement !== input || dismissed) return;
      const at = syntax.termAt(input.value, input.selectionStart ?? input.value.length);
      if (!open && !(at?.node.type === "term" && at.node.key === "site")) return;
      items = suggest(input.value, input.selectionStart ?? input.value.length, syntax, data, keysAsked);
      listVersion++;
      open = items.length > 0;
      if (highlighted >= items.length) highlighted = -1;
    });
  });

  function close() {
    dismissed = true;
    open = false;
    keysAsked = false;
    highlighted = -1;
  }

  async function applySuggestion(item: Suggestion) {
    if (input === undefined) return;
    const typed = input.value.slice(0, item.start) + item.text + input.value.slice(item.end);
    const cursor = item.start + item.text.length;
    input.value = typed;
    input.setSelectionRange(cursor, cursor);
    read(true);
    await tick();
    keysAsked = false;
    if (item.key) refresh();
    else close();
  }

  export function selectAll() {
    if (input === undefined) return;
    input.focus();
    input.select();
    whole = segments.tokens.length > 0;
  }

  function collapse(at: "start" | "end") {
    whole = false;
    if (input === undefined) return;
    const caret = at === "start" ? 0 : input.value.length;
    input.setSelectionRange(caret, caret);
  }

  function clearAll() {
    if (input === undefined) return;
    input.value = "";
    read(false);
    close();
  }

  // Keys that leave the whole query selected: modifiers, an input method's keys, and text, which replaces it.
  const KEEPS_WHOLE = new Set(["Shift", "Control", "Alt", "AltGraph", "Meta", "CapsLock", "Process", "Dead", "Unidentified"]);
  const COLLAPSES: Record<string, "start" | "end"> = { ArrowLeft: "start", ArrowUp: "start", Home: "start", ArrowRight: "end", ArrowDown: "end", End: "end" };

  function wholeKey(event: KeyboardEvent): boolean {
    const mod = event.ctrlKey || event.metaKey;
    if (event.key === "Backspace" || event.key === "Delete") {
      event.preventDefault();
      clearAll();
      return true;
    }
    const at = COLLAPSES[event.key];
    if (at !== undefined) {
      collapse(at);
      if (open && (event.key === "ArrowUp" || event.key === "ArrowDown")) return false;
      event.preventDefault();
      return true;
    }
    const typing = event.key.length === 1 && !mod;
    const clipboard = mod && !event.altKey && ["c", "x", "v"].includes(event.key.toLowerCase());
    if (!KEEPS_WHOLE.has(event.key) && !typing && !clipboard) collapse("end");
    return false;
  }

  function showKeys() {
    if (input === undefined) return;
    input.focus();
    collapse("end");
    keysAsked = true;
    dismissed = false;
    items = keysAt(input.value, input.value.length, syntax);
    listVersion++;
    open = true;
    highlighted = -1;
  }

  function onkeydown(event: KeyboardEvent) {
    if (event.isComposing || input === undefined) return;
    // Ctrl+Space, which macOS and many input methods take for themselves, and Alt+Down, which they leave alone.
    const plain = !event.metaKey && !event.shiftKey;
    if ((event.key === " " && event.ctrlKey && !event.altKey && plain) || (event.key === "ArrowDown" && event.altKey && !event.ctrlKey && plain)) {
      event.preventDefault();
      if (whole) collapse("end");
      keysAsked = true;
      refresh();
      return;
    }
    if (event.key.toLowerCase() === "a" && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      selectAll();
      return;
    }
    if (whole && wholeKey(event)) return;
    const atStart = input.selectionStart === 0 && input.selectionEnd === 0;
    if ((event.key === "Backspace" || event.key === "ArrowLeft") && atStart && !event.shiftKey && segments.tokens.length > 0) {
      event.preventDefault();
      close();
      focusToken(segments.tokens.length - 1);
      return;
    }
    if (open) {
      switch (event.key) {
        case "ArrowDown":
          highlighted = highlighted + 1 >= items.length ? 0 : highlighted + 1;
          event.preventDefault();
          return;
        case "ArrowUp":
          highlighted = highlighted <= 0 ? items.length - 1 : highlighted - 1;
          event.preventDefault();
          return;
        case "Enter": {
          const item = items[highlighted];
          event.preventDefault();
          if (item !== undefined) {
            void applySuggestion(item);
            return;
          }
          close();
          onenter();
          return;
        }
        case "Escape":
          event.preventDefault();
          close();
          return;
        case "Tab":
        case "ArrowLeft":
        case "ArrowRight":
        case "Home":
        case "End":
          close();
          return;
      }
      return;
    }
    if (event.key === "Enter") onenter();
    else if (event.key === "Escape" && text !== "") {
      // Clears the search as typing does, whether or not the browser clears search fields on Escape.
      event.preventDefault();
      onescape();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      ondown();
    }
  }

  /** While the whole query is selected, the input's own copy would hold only the text after the tokens. */
  function oncopy(event: ClipboardEvent) {
    if (!whole || event.clipboardData === null) return;
    event.preventDefault();
    event.clipboardData.setData("text/plain", text);
  }

  function oncut(event: ClipboardEvent) {
    if (!whole || event.clipboardData === null) return;
    oncopy(event);
    clearAll();
  }

  function onpaste(event: ClipboardEvent) {
    const pasted = event.clipboardData?.getData("text/plain");
    if (input === undefined || pasted === undefined || !/[\r\n]/u.test(pasted)) return;
    event.preventDefault();
    input.setRangeText(pasted.replace(/\r\n|\r|\n/gu, " "), input.selectionStart ?? 0, input.selectionEnd ?? 0, "end");
    read(true);
  }

  function focusToken(index: number) {
    tokenButtons[index]?.focus();
  }

  async function focusInput(at: "start" | "end") {
    await tick();
    if (input === undefined) return;
    input.focus();
    const caret = at === "start" ? 0 : input.value.length;
    input.setSelectionRange(caret, caret);
  }

  async function editToken(index: number) {
    const token = segments.tokens[index];
    if (token === undefined || input === undefined) return;
    // Focus moves first, so the token leaving with focus on it doesn't read as the field losing focus.
    input.focus();
    end = segments.tokens[index - 1]?.end ?? 0;
    await tick();
    const caret = token.end - token.start;
    input.setSelectionRange(caret, caret);
  }

  async function dropToken(index: number) {
    const { tokens } = segments;
    input?.focus();
    const next = removeToken(text, segments, index);
    const last = index === tokens.length - 1;
    const kept = last ? tokens[index - 1] : tokens.at(-1);
    const keep = kept === undefined ? 0 : kept.end - (last ? 0 : text.length - next.length);
    text = next;
    end = tokenEnd(next, syntax.pieces(next), 0, keep);
    oninput(next);
    await tick();
    if (index < segments.tokens.length) focusToken(index);
    else if (index > 0 && shown === "") focusToken(index - 1);
    else void focusInput("start");
  }

  function onTokenKeydown(event: KeyboardEvent, index: number) {
    const count = segments.tokens.length;
    switch (event.key) {
      case "ArrowLeft":
        if (index > 0) focusToken(index - 1);
        break;
      case "ArrowRight":
        if (index + 1 < count) focusToken(index + 1);
        else void focusInput("start");
        break;
      case "Home":
        focusToken(0);
        break;
      case "End":
        void focusInput("end");
        break;
      case "Backspace":
      case "Delete":
        void dropToken(index);
        break;
      case "Enter":
      case "F2":
        void editToken(index);
        break;
      case "Escape":
        void focusInput("end");
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  function onfocusout(event: FocusEvent) {
    const box = event.currentTarget as HTMLElement;
    if (box.contains(event.relatedTarget as Node | null)) return;
    focused = false;
    whole = false;
    close();
    settle();
  }

  /** Shows the first step at which no part is cut; each part lists the steps it shows at in `data-fits`. */
  function fitPlaceholder(placeholder: HTMLElement) {
    const parts = [...placeholder.querySelectorAll<HTMLElement>("[data-fits]")].map((part) => ({ part, steps: (part.dataset.fits ?? "").split(" ").map(Number) }));
    const steps = Math.max(...parts.flatMap(({ steps }) => steps));
    const fit = () => {
      for (let step = 0; step <= steps; step++) {
        for (const { part, steps } of parts) part.hidden = !steps.includes(step);
        if (placeholder.scrollWidth <= placeholder.clientWidth) break;
      }
    };
    const observer = new ResizeObserver(fit);
    observer.observe(placeholder);
    void document.fonts.ready.then(fit);
    return () => observer.disconnect();
  }
</script>

<div class="box">
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div
    class="field"
    class:focused
    class:whole
    onfocusin={() => (focused = true)}
    {onfocusout}
    onpointerdown={() => (whole = false)}
    onclick={(event) => {
      if (event.target === event.currentTarget) void focusInput("end");
    }}
  >
    <Icon name="search" size={15} />
    <div class="query">
      {#if scope !== undefined}
        <span class="token fixed scope" title="Searches only {scope}"><span class="key">in:</span>&nbsp;{scope}</span>
      {/if}
      {#if fixed !== undefined && fixedSegments !== undefined}
        <span class="saved" title="The saved search">
          {#each fixedSegments.tokens as token (token.start)}
            <span class="token fixed"><span class="key">{token.key}</span>{token.value}</span>
          {/each}
          {#if fixed.slice(fixedSegments.rest) !== ""}<span class="fixed-text">{fixed.slice(fixedSegments.rest)}</span>{/if}
        </span>
      {/if}
      {#each segments.tokens as token, i (token.start)}
        <span class="token" class:warn={flagged(token.text)}>
          <button type="button" class="token-text" tabindex="-1" aria-label="Edit filter {token.text}" bind:this={tokenButtons[i]} onkeydown={(event) => onTokenKeydown(event, i)} onclick={() => void editToken(i)}
            ><span class="key">{token.key}</span>{token.value}</button
          ><button
            type="button"
            class="token-remove"
            tabindex="-1"
            aria-label="Remove filter {token.text}"
            onclick={(event) => {
              if (!repeatedClick(event)) void dropToken(i);
            }}><Icon name="x" size={12} /></button
          >
        </span>
      {/each}
      <span class="entry">
        <input
          class="search"
          type="search"
          aria-label={scope === undefined ? "Search bookmarks" : `Search ${scope.toLowerCase()} bookmarks`}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={open ? "search-suggestions" : undefined}
          aria-activedescendant={open && highlighted >= 0 ? `suggestion-${highlighted}` : undefined}
          autocomplete="off"
          spellcheck="false"
          bind:this={input}
          value={shown}
          oninput={(event) => {
            const typed = event as unknown as InputEvent;
            const split = !typed.isComposing && ((typed.inputType === "insertText" && typed.data === " ") || typed.inputType === "insertFromPaste" || typed.inputType === "insertFromDrop");
            read(split);
            refresh();
          }}
          oncompositionstart={() => (composing = true)}
          oncompositionend={() => {
            composing = false;
            read(false);
          }}
          {onkeydown}
          {onpaste}
          {oncopy}
          {oncut}
        />
        {#if text === "" && fixed === undefined && scope === undefined && !composing && !focused}
          <span class="placeholder" aria-hidden="true" {@attach fitPlaceholder}
            ><span data-fits="0 1 2 3">Search titles, notes, and page text</span><span data-fits="4" hidden>Search</span><span class="hint" data-fits="0"
              >tag:&nbsp; in:&nbsp; is:starred</span
            ><span class="hint" data-fits="1" hidden>tag:&nbsp; in:</span><span class="hint" data-fits="2" hidden>tag:</span></span
          >
        {/if}
      </span>
    </div>
    {#if text.trim() !== "" && fixed !== undefined && onupdate !== undefined}
      <button
        type="button"
        class="btn sm action"
        onclick={(event) => {
          if (!repeatedClick(event)) onupdate();
        }}>Update</button
      >
      {#if onsavenew !== undefined}
        <button
          type="button"
          class="btn sm quiet action"
          onclick={(event) => {
            if (!repeatedClick(event)) onsavenew();
          }}>Save as new</button
        >
      {/if}
    {:else if text.trim() !== "" && fixed === undefined && onsave !== undefined}
      <button
        type="button"
        class="btn sm quiet action"
        onclick={(event) => {
          if (!repeatedClick(event)) onsave();
        }}>Save search</button
      >
    {/if}
    {#if scope === undefined}
    <button
      type="button"
      class="keys-button"
      aria-label="Filter keys"
      title="Filter keys ({keysKeys.join(' or ')})"
      aria-keyshortcuts={keyboard?.hint("suggest")["aria-keyshortcuts"]}
      aria-expanded={open && items.some((item) => item.meaning !== undefined)}
      aria-controls={open ? "search-suggestions" : undefined}
      onpointerdown={(event) => event.preventDefault()}
      onclick={(event) => {
        if (!repeatedClick(event)) showKeys();
      }}><Icon name="chevron-down" size={15} /></button
    >
    {/if}
    {#if text === "" && fixed === undefined && !focused}<Kbd keys="/" />{/if}
  </div>
  {#if open}
    {@const keyRows = items.some((item) => item.meaning !== undefined)}
    <div class="suggestions" class:keys={keyRows}>
      <ul id="search-suggestions" role="listbox" aria-label={keyRows ? "Filter keys" : "Suggestions"}>
        {#each items as item, i (item.label + i)}
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <li
            id="suggestion-{i}"
            role="option"
            class:highlighted={i === highlighted}
            aria-selected={i === highlighted}
            onpointerdown={(event) => {
              event.preventDefault();
              pressed = { index: i, version: listVersion };
            }}
            onclick={(event) => {
              // Only a press that started on this option in this list applies it, so a click aimed at what the list now covers never does.
              const started = pressed;
              pressed = undefined;
              if (repeatedClick(event) || started?.index !== i || started.version !== listVersion) return;
              void applySuggestion(item);
            }}
          >
            {#if item.meaning !== undefined}
              <span class="key-name">{item.label}</span>
              <span class="meaning">{item.meaning}</span>
              {#if item.detail}<span class="example">{item.detail}</span>{/if}
            {:else}
              <span class="label"><span class="prefix">{item.prefix}</span>{item.label}</span>
              {#if item.detail}<span class="count">{item.detail}</span>{/if}
            {/if}
          </li>
        {/each}
      </ul>
      {#if keyRows}
        <div class="operators">
          <p>Plain words search titles, notes, and page text.</p>
          <p>
            <span><code>-tag:done</code> leaves out</span>
            <span><code>a OR b</code> either</span>
            <span><code>"two words"</code> a phrase</span>
            <span><code>(a OR b) c</code> groups</span>
            <span class="keys">{#each keysKeys as keys, i (keys)}{#if i > 0}<span>or</span>{/if}<Kbd {keys} />{/each}</span>
          </p>
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .box {
    position: relative;
    display: flex;
    flex: 1;
    min-width: 0;
    container-type: inline-size;
  }

  .field {
    display: flex;
    flex: 1;
    align-items: center;
    gap: var(--s2);
    min-width: 0;
    min-height: 34px;
    box-sizing: border-box;
    padding: 2px 6px 2px 10px;
    border: 1px solid var(--ctl);
    border-radius: var(--r-md);
    background: var(--raise);
    color: var(--muted);
    cursor: text;
  }

  .field.focused {
    border-color: var(--accent);
    outline: var(--focus);
    outline-offset: 1px;
  }

  .field > :global(svg) {
    flex: none;
  }

  .query {
    display: flex;
    flex: 1;
    flex-wrap: nowrap;
    align-items: center;
    gap: var(--s1);
    min-width: 0;
    overflow: hidden;
  }

  .saved {
    display: contents;
  }

  .token {
    display: inline-flex;
    flex: none;
    align-items: center;
    box-sizing: border-box;
    max-width: 16rem;
    height: 22px;
    border: 1px solid transparent;
    border-radius: var(--r-xs);
    background: var(--chip);
    color: var(--text);
    font: 600 var(--fs-sm) / 1 var(--mono);
    white-space: nowrap;
  }

  .token.fixed {
    padding: 0 6px;
    background: var(--sunk);
    border-color: var(--line);
  }

  .token.warn {
    border-color: var(--warn);
    background: color-mix(in srgb, var(--warn) 10%, var(--bg));
    color: var(--warn);
  }

  .key {
    margin-right: 0.35em;
    color: var(--muted);
    font-weight: 400;
  }

  .token.warn .key {
    color: inherit;
  }

  .fixed-text {
    flex: none;
    color: var(--text2);
    font: var(--fs-md) / 1 var(--mono);
    white-space: pre;
  }

  .token-text {
    min-width: 0;
    overflow: hidden;
    padding: 0 2px 0 6px;
    border: none;
    background: transparent;
    color: inherit;
    font: inherit;
    text-overflow: ellipsis;
    cursor: pointer;
  }

  .token-remove {
    display: inline-grid;
    flex: none;
    place-items: center;
    width: 18px;
    height: 18px;
    margin-right: 1px;
    padding: 0;
    border: none;
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }

  .token.warn .token-remove {
    color: inherit;
  }

  .field.whole .token:not(.fixed) {
    border-color: var(--accent-strong);
    background: var(--accent-strong);
    color: var(--on-accent);
  }

  .field.whole .token:not(.fixed) .key,
  .field.whole .token-remove {
    color: inherit;
  }

  .field.whole .search::selection {
    background: var(--accent-strong);
    color: var(--on-accent);
  }

  .token-remove:hover {
    background: color-mix(in srgb, var(--text) 12%, transparent);
    color: var(--text);
  }

  .token-text:focus-visible,
  .token-remove:focus-visible,
  .action:focus-visible {
    outline: var(--focus);
    outline-offset: 1px;
    border-radius: var(--r-xs);
  }

  .entry {
    position: relative;
    display: flex;
    flex: 1;
    min-width: 6rem;
  }

  .search {
    flex: 1;
    min-width: 0;
    padding: 4px 0;
    border: none;
    outline: none;
    background: transparent;
    color: var(--text);
    font: var(--fs-md) / 1.4 var(--mono);
  }

  .search::-webkit-search-cancel-button {
    display: none;
  }

  .placeholder {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    gap: var(--s3);
    overflow: hidden;
    color: var(--muted);
    font-size: var(--fs-md);
    white-space: nowrap;
    pointer-events: none;
  }

  .hint {
    font-family: var(--mono);
    font-size: var(--fs-sm);
  }

  .placeholder > [hidden] {
    display: none;
  }

  .action {
    flex: none;
  }

  .field :global(kbd) {
    flex: none;
  }

  .suggestions {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    z-index: 20;
    box-sizing: border-box;
    width: min(20rem, 100%);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--raise);
    box-shadow: var(--e2);
  }

  .suggestions.keys {
    width: min(37rem, 100%);
  }

  ul {
    margin: 0;
    padding: var(--s1);
    list-style: none;
  }

  li {
    display: flex;
    align-items: center;
    gap: var(--s3);
    min-height: 28px;
    padding: 0 var(--s2);
    border: 1px solid transparent;
    border-radius: var(--r-sm);
    color: var(--text);
    font-size: var(--fs-md);
    cursor: default;
  }

  li:hover {
    background: var(--hover);
  }

  li.highlighted {
    border-color: var(--accent);
    background: var(--tint);
  }

  .key-name {
    flex: none;
    width: 5.5rem;
    font: 600 var(--fs-sm) / 1 var(--mono);
  }

  .meaning {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    color: var(--text2);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .example {
    flex: none;
    color: var(--muted);
    font: var(--fs-sm) / 1 var(--mono);
  }

  .label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    font: 600 var(--fs-sm) / 1.4 var(--mono);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .prefix {
    color: var(--muted);
    font-weight: 400;
  }

  .count {
    flex: none;
    color: var(--muted);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
  }

  .operators {
    padding: 6px var(--s3);
    border-top: 1px solid var(--line);
    color: var(--muted);
    font-size: var(--fs-sm);
  }

  .operators p {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s1) var(--s3);
    margin: 0;
  }

  .operators p + p {
    margin-top: var(--s1);
  }

  .operators code {
    color: var(--text2);
    font: var(--fs-sm) / 1 var(--mono);
  }

  .operators .keys {
    display: flex;
    align-items: center;
    gap: var(--s1);
    margin-left: auto;
  }

  .keys-button {
    display: inline-grid;
    flex: none;
    place-items: center;
    width: 24px;
    height: 24px;
    padding: 0;
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }

  .keys-button:hover,
  .keys-button[aria-expanded="true"] {
    background: var(--hover);
    color: var(--text);
  }

  .keys-button:focus-visible {
    outline: var(--focus);
    outline-offset: 1px;
  }

  @media (forced-colors: active) {
    .field.focused,
    li.highlighted {
      outline: 2px solid Highlight;
    }

    .token {
      border-color: CanvasText;
    }

    .token.warn {
      border-style: dashed;
      border-width: 2px;
    }

    .field.whole .token:not(.fixed),
    .field.whole .search::selection {
      border-color: Highlight;
      background: Highlight;
      color: HighlightText;
    }
  }
</style>
