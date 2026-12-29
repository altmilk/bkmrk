<script lang="ts">
  import { flushSync, onDestroy, untrack } from "svelte";
  import type { Attachment } from "svelte/attachments";
  import type { SvelteMap, SvelteSet } from "svelte/reactivity";
  import { repeatedClick } from "./clicks.ts";
  import { rowDate, rowDateTitle, type ListGroup } from "./dates.ts";
  import BookmarkCard from "./BookmarkCard.svelte";
  import { answersText, clockText, detailsFact, detailsLine, typeLabel } from "./details.ts";
  import { dragImage, startDrag } from "./drag.ts";
  import Icon from "./Icon.svelte";
  import type { ImageCache } from "./images.ts";
  import { getKeyboard } from "./keyboard.svelte.ts";
  import { linkFinding, linkIcon, linkLabel, linkMarked } from "./links.ts";
  import SiteIcon from "./SiteIcon.svelte";
  import { siteOf } from "./format.ts";
  import type { BookmarkRow, ListedView } from "./source.ts";

  export type Layout = "list" | "cards";

  export type RowVerb = "open" | "star" | "file" | "copy" | "copyOptions" | "archive" | "more";

  interface Props {
    label?: string | undefined;
    /** The list's ids, one slot per row; a slot is undefined until `load` reads it. */
    ids: (string | undefined)[];
    /** The rows read so far; `null` for a bookmark that doesn't exist or is deleted. */
    rows: SvelteMap<string, BookmarkRow | null>;
    selectedId: string | undefined;
    picked: SvelteSet<string>;
    groups?: ListGroup[] | undefined;
    /** A change of `resetKey` scrolls back to the top; other changes to `ids` keep the top row in place. */
    resetKey: string;
    layout: Layout;
    images: ImageCache;
    scroll?: number | undefined;
    dragView: ListedView | undefined;
    load(first: number, end: number): void;
    onselect(id: string): void;
    ontoggle(id: string): void;
    onrange(index: number): void;
    onselectall(): void;
    /** `anchor` is the button pressed, or the row when no button shows; a menu opens beside it. */
    onverb(id: string, verb: RowVerb, anchor: HTMLElement): void;
    report?: ((error: unknown) => void) | undefined;
    textStart?: ((id: string) => Promise<string>) | undefined;
    findings?: boolean;
  }

  let { label, ids, rows, selectedId, picked, groups, resetKey, scroll, dragView, layout, images, load, onselect, ontoggle, onrange, onselectall, onverb, report, textStart, findings = false }: Props = $props();

  const keyboard = getKeyboard();
  const isSelected = (id: string) => (picked.size > 0 ? picked.has(id) : id === selectedId);
  const selecting = $derived(picked.size > 0 || (layout === "cards" && selectedId !== undefined));
  const ticking = $derived(picked.size > 0);
  const NO_GROUPS: ListGroup[] = [];
  const shownGroups = $derived(layout === "list" ? (groups ?? NO_GROUPS) : NO_GROUPS);

  const ROW_TAGS = 3;
  const SHORT_HOST = 12;

  const CARD_GAP = 12;
  const CARDS_TOP = 14;
  const CARDS_LEFT = 20;
  const CARDS_RIGHT = 16;
  const CARDS_BOTTOM = 12;
  const ACTING_KEYS = new Set(["Enter", "Delete", "Backspace", "F2"]);

  let viewport: HTMLDivElement | undefined = $state();
  let probe: HTMLDivElement | undefined = $state();
  let cardProbe: HTMLDivElement | undefined = $state();
  // In pixels, as laid out, for the scrolling math; they follow the root font size.
  let rowHeight = $state(0);
  let groupHeight = $state(0);
  let cardLineHeight = $state(0);
  let cardMin = $state(0);
  const lineHeight = $derived(layout === "cards" ? cardLineHeight : rowHeight);
  let scrollTop = $state(0);
  let height = $state(0);
  let width = $state(0);
  let activeId = $state<string>();
  let activePending = $state<number>();

  function measure() {
    if (probe === undefined || cardProbe === undefined) return;
    rowHeight = probe.getBoundingClientRect().height;
    groupHeight = parseFloat(getComputedStyle(probe).paddingTop);
    const card = cardProbe.getBoundingClientRect();
    cardLineHeight = card.height;
    cardMin = card.width;
  }

  function groupsThrough(list: ListGroup[], index: number): number {
    let low = 0;
    let high = list.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((list[middle] as ListGroup).first <= index) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  function topOf(index: number, list: ListGroup[] = shownGroups, lines: CardLines | undefined = cardLines): number {
    if (lines !== undefined) return lines.tops[Math.floor(index / lines.columns)] ?? 0;
    return index * lineHeight + groupsThrough(list, index) * groupHeight;
  }

  function heightOf(index: number, lines: CardLines | undefined = cardLines): number {
    if (lines === undefined) return lineHeight;
    const line = Math.floor(index / lines.columns);
    return (lines.tops[line + 1] ?? 0) - (lines.tops[line] ?? 0) - CARD_GAP;
  }

  function groupTop(at: number, list: ListGroup[] = shownGroups): number {
    return (list[at] as ListGroup).first * lineHeight + at * groupHeight;
  }

  function indexAt(y: number, list: ListGroup[] = shownGroups, lines: CardLines | undefined = cardLines): number {
    if (lineHeight === 0) return 0;
    if (lines !== undefined) return lineAt(lines, y) * lines.columns;
    let low = 0;
    let high = list.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (groupTop(middle, list) <= y) low = middle + 1;
      else high = middle;
    }
    if (low === 0) return Math.max(0, Math.floor(y / lineHeight));
    const group = list[low - 1] as ListGroup;
    const below = Math.max(0, y - groupTop(low - 1, list) - groupHeight);
    return Math.min(group.first + Math.floor(below / lineHeight), group.first + group.count - 1);
  }

  // `bind:clientWidth` and `bind:clientHeight` report a new size only at the browser's next rendering step, so a key
  // that arrives sooner, as after a pane opens or closes, reads the grid's size as laid out now.
  function settle() {
    if (viewport !== undefined) {
      width = viewport.clientWidth;
      height = viewport.clientHeight;
    }
    measure();
  }

  $effect(() => {
    if (probe === undefined || cardProbe === undefined) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(probe);
    observer.observe(cardProbe);
    return () => observer.disconnect();
  });

  // Runs before the effect that shows the selected row, which then scrolls only when the row is out of view.
  const opening = untrack(() => scroll);
  $effect(() => {
    if (viewport === undefined || opening === undefined) return;
    viewport.scrollTop = opening;
    untrack(() => (scrollTop = viewport?.scrollTop ?? 0));
  });

  const columns = $derived(layout === "cards" && cardMin > 0 ? Math.max(1, Math.floor((width - CARDS_LEFT - CARDS_RIGHT + CARD_GAP) / (cardMin + CARD_GAP))) : 1);
  const lines = $derived(Math.ceil(ids.length / columns));
  const cardWidth = $derived(Math.max(0, (width - CARDS_LEFT - CARDS_RIGHT - (columns - 1) * CARD_GAP) / columns));

  // Each line of cards is as tall as its tallest card. A card not laid out yet takes the mean of the heights read so
  // far, or `--line-height` before any.

  /** Where lines of cards sit: `tops[line]` is the top of a line and `tops[lines]` the end of the last line's gap. */
  interface CardLines {
    columns: number;
    tops: Float64Array;
  }

  // Not reactive: the lines read `heightsRead`, bumped once after a batch of heights, not once per card.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const cardHeights = new Map<string, number>();
  let heightTotal = 0;
  let heightsRead = $state(0);

  function setCardHeight(id: string, height: number): boolean {
    const before = cardHeights.get(id);
    if (before === height) return false;
    heightTotal += height - (before ?? 0);
    cardHeights.set(id, height);
    return true;
  }

  const cardLines: CardLines | undefined = $derived.by(() => {
    if (layout !== "cards") return undefined;
    void heightsRead;
    const count = Math.ceil(ids.length / columns);
    const tops = new Float64Array(count + 1);
    const estimate = cardHeights.size > 0 ? Math.ceil(heightTotal / cardHeights.size) : lineHeight;
    let y = CARDS_TOP;
    for (let line = 0; line < count; line++) {
      tops[line] = y;
      let tallest = 0;
      const last = Math.min(ids.length, (line + 1) * columns);
      for (let i = line * columns; i < last; i++) {
        const id = ids[i];
        tallest = Math.max(tallest, (id === undefined ? undefined : cardHeights.get(id)) ?? estimate);
      }
      y += tallest + CARD_GAP;
    }
    tops[count] = y;
    return { columns, tops };
  });

  function lineAt(lines: CardLines, y: number): number {
    let low = 0;
    let high = Math.max(0, lines.tops.length - 2);
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((lines.tops[middle] as number) <= y) low = middle;
      else high = middle - 1;
    }
    return low;
  }

  function naturalHeight(content: HTMLElement): number {
    const cell = content.parentElement as HTMLElement;
    const style = getComputedStyle(cell);
    let height = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
    for (const child of cell.children) {
      const childStyle = getComputedStyle(child);
      if (child.classList.contains("fill") || childStyle.position === "absolute" || childStyle.display === "none") continue;
      height += child.getBoundingClientRect().height + parseFloat(childStyle.marginTop) + parseFloat(childStyle.marginBottom);
    }
    return Math.ceil(height);
  }

  // A scroll correction can bring new cards into view, whose heights correct the scroll again. That normally settles
  // once every card in view has a height; after this many frames in a row with a correction, the grid stops correcting
  // until a frame passes without one, and reports it once.
  const CORRECTION_FRAMES = 120;
  let correctionFrames = 0;
  let correctedThisFrame = false;
  let frameWatch = 0;
  let correctionsStopped = false;
  let correctionsReported = false;
  // Where the last correction left the scroll, which tells a correction's scroll event from any other scroll.
  let correctedTop: number | undefined;

  function resetCorrections() {
    correctionFrames = 0;
    correctionsStopped = false;
  }

  function countCorrection() {
    correctedTop = viewport?.scrollTop;
    if (!correctedThisFrame) {
      correctedThisFrame = true;
      correctionFrames++;
    }
    if (frameWatch === 0) watchFrames();
    if (correctionFrames < CORRECTION_FRAMES || correctionsStopped) return;
    correctionsStopped = true;
    if (correctionsReported) return;
    correctionsReported = true;
    report?.(new Error(`The cards' scroll position was corrected in ${correctionFrames} frames in a row without settling.`));
  }

  function watchFrames() {
    frameWatch = requestAnimationFrame(() => {
      frameWatch = 0;
      if (!correctedThisFrame) return resetCorrections();
      correctedThisFrame = false;
      watchFrames();
    });
  }
  onDestroy(() => cancelAnimationFrame(frameWatch));

  $effect(() => {
    void width;
    untrack(resetCorrections);
  });

  function scrolled() {
    if (viewport === undefined) return;
    if (viewport.scrollTop !== correctedTop) resetCorrections();
    correctedTop = undefined;
    scrollTop = viewport.scrollTop;
  }

  // Keeps what the reader looks at in place as card heights change. The lines' new tops are applied to the page before
  // the scroll moves, so a scroll past the old end of the cards isn't cut short.
  const cardObserver = new ResizeObserver((entries) => {
    const before = cardLines;
    if (before === undefined || viewport === undefined) return;
    const anchor = anchorOf(before);
    let changed = false;
    for (const entry of entries) {
      const content = entry.target as HTMLElement;
      const id = content.isConnected ? content.closest<HTMLElement>("[data-id]")?.dataset["id"] : undefined;
      if (id !== undefined && setCardHeight(id, naturalHeight(content))) changed = true;
    }
    if (!changed) return;
    heightsRead++;
    flushSync();
    const after = cardLines;
    if (after === undefined || anchor === undefined || correctionsStopped) return;
    const top = viewport.scrollTop;
    viewport.scrollTop = (after.tops[anchor.line] ?? 0) + anchor.offset;
    scrollTop = viewport.scrollTop;
    if (anchor.cursor !== undefined) reveal(anchor.cursor);
    if (viewport.scrollTop !== top) countCorrection();
  });
  onDestroy(() => cardObserver.disconnect());

  const measureCard: Attachment<HTMLElement> = (content) => {
    cardObserver.observe(content);
    return () => cardObserver.unobserve(content);
  };

  function cursorIndex(): number {
    if (activeIndex >= 0) return activeIndex;
    return selectedId === undefined ? -1 : ids.indexOf(selectedId);
  }

  function anchorOf(lines: CardLines): { line: number; offset: number; cursor?: number } | undefined {
    if (viewport === undefined) return undefined;
    const top = viewport.scrollTop;
    const shown = viewport.clientHeight - parseFloat(getComputedStyle(viewport).paddingBottom);
    const cursor = cursorIndex();
    if (cursor >= 0) {
      const line = Math.floor(cursor / lines.columns);
      const at = lines.tops[line] ?? 0;
      if (at >= top && at < top + shown) return { line, offset: top - at, cursor };
    }
    if (top <= 0) return undefined;
    let line = lineAt(lines, top);
    if ((lines.tops[line] ?? 0) < top && line + 1 < lines.tops.length - 1) line++;
    return { line, offset: top - (lines.tops[line] ?? 0) };
  }
  const overscan = $derived(layout === "cards" ? 2 : 8);
  const first = $derived(lineHeight === 0 ? 0 : Math.max(0, indexAt(scrollTop) - overscan * columns));
  const end = $derived(lineHeight === 0 ? 0 : Math.min(ids.length, indexAt(scrollTop + height) + (overscan + 1) * columns));
  const renderedGroups = $derived(shownGroups.flatMap((group, at) => (group.first >= first && group.first < end ? [{ ...group, at }] : [])));
  const headed = $derived(new Map(shownGroups.map((group, at) => [group.first, at])));
  const activeIndex = $derived(activeId === undefined ? (activePending ?? -1) : ids.indexOf(activeId));
  // The active row stays rendered while scrolled out of view, so aria-activedescendant names an element.
  const rendered = $derived.by(() => {
    const indexes: number[] = [];
    for (let i = first; i < end; i++) indexes.push(i);
    if (activeIndex >= 0 && (activeIndex < first || activeIndex >= end)) indexes.push(activeIndex);
    return indexes;
  });

  $effect(() => {
    void ids;
    load(first, end);
  });

  // Runs before the rows render, so a switch to cards drops the list's images, read without thumbnails, before any card
  // takes its height from them.
  $effect.pre(() => {
    const shown = rendered.flatMap((index) => ids[index] ?? []);
    const cards = layout === "cards";
    untrack(() => images.want(shown, cards));
  });
  onDestroy(() => images.want([], false));

  let laidOut = untrack(() => ({ layout, columns }));
  $effect(() => {
    const next = { layout, columns };
    if (next.layout === laidOut.layout && next.columns === laidOut.columns) return;
    laidOut = next;
    untrack(() => {
      if (lineHeight === 0) return;
      const index = cursorIndex();
      if (index >= 0) reveal(index);
    });
  });

  $effect(() => {
    if (activePending === undefined) return;
    const id = ids[activePending];
    if (id === undefined) return;
    activeId = id;
    activePending = undefined;
  });

  // The last list of this `resetKey` that held the active row. The highlight moves on from the row's place in it, so the
  // order replies arrive in doesn't change where it lands.
  let heldIn: { key: string; ids: (string | undefined)[] } | undefined;
  $effect.pre(() => {
    if (activeId !== undefined && activeIndex >= 0) heldIn = { key: resetKey, ids };
  });

  function successor(gone: ReadonlySet<string> = new Set()): string | undefined {
    if (activeId === undefined) return undefined;
    const around = activeIndex >= 0 ? ids : heldIn?.key === resetKey ? heldIn.ids : undefined;
    const at = around === undefined ? -1 : around.indexOf(activeId);
    if (around === undefined || at < 0) return undefined;
    const listed = new Set(ids);
    const kept = (id: string | undefined): id is string => id !== undefined && listed.has(id) && !gone.has(id);
    return around.slice(at + 1).find(kept) ?? around.slice(0, at).findLast(kept);
  }

  // While the pane shows a row that left the list, the highlight stays on it, so keys act on the pane's bookmark.
  $effect(() => {
    if (activeId === undefined || activeIndex >= 0 || activeId === selectedId) return;
    untrack(() => {
      const next = successor();
      if (next === undefined) return;
      activeId = next;
      if (document.activeElement === viewport) reveal(ids.indexOf(next));
    });
  });

  let shown = untrack(() => ({ key: resetKey, ids, groups: shownGroups, layout }));
  let scrollTo: number | undefined;
  let revealed: string | undefined;

  $effect.pre(() => {
    const next = { key: resetKey, ids, groups: shownGroups, layout };
    untrack(() => {
      const before = shown;
      shown = next;
      if (viewport === undefined || before.layout !== next.layout || (before.ids === next.ids && before.groups === next.groups)) return;
      if (before.key !== next.key) {
        scrollTo = 0;
        revealed = undefined;
        return;
      }
      const top = viewport.scrollTop;
      const at = indexAt(top, before.groups, laidLines);
      const anchor = before.ids[at];
      const moved = anchor === undefined ? -1 : next.ids.indexOf(anchor);
      if (top > 0 && moved >= 0) scrollTo = Math.max(0, topOf(moved, next.groups) + (top - topOf(at, before.groups, laidLines)));
    });
  });

  // The lines of cards as last laid out, which the effect above reads before the lines follow a new list. Effects run
  // in the order they are declared, so this one runs after it.
  let laidLines: CardLines | undefined;
  $effect.pre(() => {
    laidLines = cardLines;
  });

  $effect(() => {
    void ids;
    void shownGroups;
    untrack(() => {
      if (viewport === undefined || scrollTo === undefined) return;
      viewport.scrollTop = scrollTo;
      scrollTop = viewport.scrollTop;
      scrollTo = undefined;
    });
  });

  function reveal(index: number) {
    if (viewport === undefined) return;
    const margin = layout === "cards" ? CARD_GAP : 0;
    const top = topOf(index) - (headed.has(index) ? groupHeight : 0) - margin;
    const shown = viewport.clientHeight - parseFloat(getComputedStyle(viewport).paddingBottom);
    const bottom = topOf(index) + heightOf(index) + margin;
    if (top < viewport.scrollTop) viewport.scrollTop = top;
    else if (bottom > viewport.scrollTop + shown) viewport.scrollTop = Math.min(top, bottom - shown);
  }

  $effect(() => {
    const id = selectedId;
    const index = id === undefined ? -1 : ids.indexOf(id);
    untrack(() => {
      if (index < 0 || id === revealed) return;
      revealed = id;
      reveal(index);
    });
  });
  $effect(() => {
    if (selectedId === undefined) revealed = undefined;
  });

  function activate(index: number) {
    activeId = ids[index];
    activePending = activeId === undefined ? index : undefined;
    reveal(index);
  }

  export function leave(gone: string[]) {
    if (activeId === undefined || !gone.includes(activeId)) return;
    const next = successor(new Set(gone));
    if (next !== undefined) activate(ids.indexOf(next));
  }

  export function scrollPosition(): number {
    return viewport?.scrollTop ?? 0;
  }

  export function focus(id: string | undefined) {
    const index = id === undefined ? -1 : ids.indexOf(id);
    if (index >= 0) activate(index);
    viewport?.focus();
  }

  function moreAnchor(id: string): HTMLElement | undefined {
    const row = viewport?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`) ?? undefined;
    const more = row?.querySelector<HTMLElement>(".verbs .more");
    return more !== null && more !== undefined && more.checkVisibility({ visibilityProperty: true }) ? more : row;
  }

  function onkeydown(event: KeyboardEvent) {
    if (ids.length === 0 || event.altKey) return;
    if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey && !event.ctrlKey && !event.metaKey)) {
      const anchor = activeId === undefined || activeIndex < 0 ? undefined : moreAnchor(activeId);
      if (activeId === undefined || anchor === undefined) return;
      event.preventDefault();
      onverb(activeId, "more", anchor);
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      if (event.key !== "a" && event.key !== "A") return;
      event.preventDefault();
      onselectall();
      return;
    }
    settle();
    // A key that can act on the cursor's bookmark brings it into view first, so it never acts on a bookmark out of sight.
    if (activeIndex >= 0 && (event.key.length === 1 || ACTING_KEYS.has(event.key))) reveal(activeIndex);
    const lastIndex = ids.length - 1;
    const pageTo = (direction: 1 | -1): number => {
      const lines = cardLines;
      if (lines === undefined) return activeIndex + direction * Math.max(1, Math.floor(height / lineHeight) - 1);
      const from = Math.max(0, activeIndex);
      const line = Math.floor(from / lines.columns);
      const shown = (viewport?.clientHeight ?? height) - (viewport === undefined ? 0 : parseFloat(getComputedStyle(viewport).paddingBottom));
      const reached = lineAt(lines, (lines.tops[line] ?? 0) + direction * shown);
      const target = direction > 0 ? Math.max(line + 1, reached) : Math.max(0, Math.min(line - 1, reached));
      return target * lines.columns + (from % lines.columns);
    };
    const moveTo = (index: number) => {
      activate(index);
      if (event.shiftKey) onrange(index);
    };
    switch (event.key) {
      case "ArrowDown": {
        const below = activeIndex + columns;
        const lastLine = Math.floor(activeIndex / columns) >= Math.floor(lastIndex / columns);
        moveTo(activeIndex < 0 ? 0 : below <= lastIndex ? below : lastLine ? activeIndex : lastIndex);
        break;
      }
      case "ArrowUp":
        moveTo(Math.max(0, activeIndex - columns));
        break;
      case "ArrowRight":
        if (layout !== "cards") return;
        moveTo(Math.min(lastIndex, activeIndex + 1));
        break;
      case "ArrowLeft":
        if (layout !== "cards") return;
        moveTo(Math.max(0, activeIndex - 1));
        break;
      case "PageDown":
        moveTo(Math.min(lastIndex, pageTo(1)));
        break;
      case "PageUp":
        moveTo(Math.max(0, pageTo(-1)));
        break;
      case "Home":
        moveTo(0);
        break;
      case "End":
        moveTo(lastIndex);
        break;
      case "Enter":
        if (activeId !== undefined && activeIndex >= 0 && !event.repeat) onselect(activeId);
        break;
      case " ":
        if (activeId !== undefined && activeIndex >= 0 && !event.repeat) ontoggle(activeId);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  function onfocus() {
    if (activeIndex >= 0 || ids.length === 0) return;
    settle();
    const selectedIndex = selectedId === undefined ? -1 : ids.indexOf(selectedId);
    const next = successor();
    const top = indexAt(scrollTop);
    const firstShown = topOf(top) < scrollTop ? top + columns : top;
    activate(selectedIndex >= 0 ? selectedIndex : next !== undefined ? ids.indexOf(next) : Math.min(ids.length - 1, firstShown));
  }

  // A plain click never follows the title link. A middle click fires `auxclick`, not `click`, so it still opens the page.
  function onclick(event: MouseEvent) {
    const target = event.target as Element;
    const row = target.closest<HTMLElement>("[data-id]");
    if (row === null || event.altKey) return;
    if (target.closest(".pick, .verbs") !== null) return;
    const toggle = event.ctrlKey || event.metaKey;
    if (toggle && !event.shiftKey && target.closest("a") !== null) return;
    event.preventDefault();
    const id = row.dataset["id"] as string;
    activeId = id;
    activePending = undefined;
    viewport?.focus({ preventScroll: true });
    if (event.shiftKey) onrange(Number(row.dataset["index"]));
    else if (toggle) ontoggle(id);
    else onselect(id);
  }

  let firstClick: { id: string | undefined; time: number } | undefined;

  // The later clicks of a double click act on a row only when the first click landed on it, outside its checkbox, star,
  // and verbs. Otherwise a double click on a menu item that closes would also act on the row under it. Listening on the
  // window in the capture phase sees each click before any handler.
  function screenClick(event: MouseEvent) {
    const target = event.target as Element;
    const inGrid = viewport?.contains(target) === true;
    const id = inGrid && target.closest(".pick, .star, .verbs") === null ? target.closest<HTMLElement>("[data-id]")?.dataset["id"] : undefined;
    if (!repeatedClick(event)) {
      firstClick = { id, time: event.timeStamp };
      return;
    }
    if (!inGrid || (id !== undefined && firstClick?.id === id)) return;
    event.preventDefault();
    event.stopPropagation();
  }

  $effect(() => {
    window.addEventListener("click", screenClick, true);
    return () => window.removeEventListener("click", screenClick, true);
  });

  function ondblclick(event: MouseEvent) {
    const target = event.target as Element;
    const id = target.closest<HTMLElement>("[data-id]")?.dataset["id"];
    const started = firstClick;
    firstClick = undefined;
    if (id === undefined || started?.id !== id || event.timeStamp - started.time > 1_000) return;
    if (picked.size > 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (target.closest(".pick, .verbs") !== null) return;
    onverb(id, "open", target as HTMLElement);
  }

  function onmousedown(event: MouseEvent) {
    if ((event.target as Element).closest(".pick, .star, .verbs") !== null) event.preventDefault();
  }

  function verb(event: MouseEvent, id: string, name: RowVerb) {
    if (repeatedClick(event)) return;
    activeId = id;
    activePending = undefined;
    viewport?.focus({ preventScroll: true });
    onverb(id, name === "copy" && event.shiftKey ? "copyOptions" : name, event.currentTarget as HTMLElement);
  }

  function verbHint(action: Parameters<NonNullable<typeof keyboard>["hint"]>[0], label: string): { title: string; "aria-keyshortcuts"?: string } {
    const hint = ticking ? undefined : keyboard?.hint(action, label);
    return { ...hint, title: hint?.title ?? label };
  }

  const fileHint = $derived.by(() => {
    const tags = ticking ? undefined : keyboard?.hint("tags", "Tags").title;
    const collections = ticking ? undefined : keyboard?.hint("collections", "collections").title;
    return tags !== undefined && collections !== undefined ? `${tags} and ${collections}` : "Tags and collections";
  });

  const DRAG_LABEL_LENGTH = 60;
  const number = new Intl.NumberFormat();

  // The dragged row becomes active, which keeps it rendered while the list scrolls, so its `dragend` reaches the page.
  function ondragstart(event: DragEvent) {
    const id = (event.target as Element).closest<HTMLElement>("[data-id]")?.dataset["id"];
    const row = id === undefined ? undefined : rows.get(id);
    if (id === undefined || !row || dragView === undefined) {
      event.preventDefault();
      return;
    }
    const dragged = picked.has(id) ? [...picked] : [id];
    activeId = id;
    activePending = undefined;
    startDrag(event, { kind: "bookmarks", ids: dragged, view: $state.snapshot(dragView) }, "copyMove");
    if (dragged.length === 1) {
      event.dataTransfer?.setData("text/uri-list", row.address);
      event.dataTransfer?.setData("text/plain", row.address);
      const title = [...(row.title || row.address)];
      dragImage(event, title.length > DRAG_LABEL_LENGTH ? `${title.slice(0, DRAG_LABEL_LENGTH - 1).join("")}…` : title.join(""), "Drop on a collection or tag to add it. It stays where it is.");
    } else {
      dragImage(event, `${number.format(dragged.length)} bookmarks`, "Drop on a collection or tag to add them. They stay where they are.");
    }
  }

  function onchecked(id: string) {
    activeId = id;
    activePending = undefined;
    viewport?.focus({ preventScroll: true });
    ontoggle(id);
  }
</script>

<div
  class="viewport"
  class:selecting
  class:ticking
  class:cards={layout === "cards"}
  role="grid"
  aria-label={label ?? "Bookmarks"}
  aria-multiselectable="true"
  aria-rowcount={ids.length}
  aria-activedescendant={activeIndex >= 0 && activeId !== undefined ? `cell-${activeId}` : undefined}
  tabindex="0"
  bind:this={viewport}
  bind:clientHeight={height}
  bind:clientWidth={width}
  onscroll={scrolled}
  {onkeydown}
  {onfocus}
  {onclick}
  {ondblclick}
  {onmousedown}
  {ondragstart}
>
  <div class="probe" aria-hidden="true" bind:this={probe}></div>
  <div class="probe card-probe" aria-hidden="true" bind:this={cardProbe}></div>
  <div class="rows" role="rowgroup" style:height={cardLines === undefined ? `calc(${lines} * var(--line-height) + ${shownGroups.length} * var(--group-height))` : `${(cardLines.tops[cardLines.tops.length - 1] ?? 0) - CARD_GAP + CARDS_BOTTOM}px`}>
    <!-- Date headers show the group for sighted users; each group's first row names its header in its description. -->
    {#each renderedGroups as group (group.first)}
      <div class="group" id="group-{group.first}" aria-hidden="true" style:transform="translateY({groupTop(group.at)}px)">{group.label}</div>
    {/each}
    {#each rendered as index (ids[index] ?? index)}
      {@const id = ids[index]}
      {@const row = id === undefined ? undefined : rows.get(id)}
      {@const selected = id !== undefined && isSelected(id)}
      {@const urls = id === undefined ? undefined : images.urls.get(id)}
      {@const host = row ? siteOf(row.address) : ""}
      <div
        class="row"
        class:active={id === activeId}
        class:selected
        class:open={id !== undefined && !ticking && id === selectedId}
        class:ticked={id !== undefined && picked.has(id)}
        class:pending={layout === "cards" && (!row || urls === undefined)}
        role="row"
        aria-rowindex={index + 1}
        aria-selected={selected}
        data-id={id}
        data-index={index}
        draggable={row ? "true" : undefined}
        style:width={cardLines === undefined ? undefined : `${cardWidth}px`}
        style:height={cardLines === undefined ? undefined : `${heightOf(index, cardLines)}px`}
        style:transform={cardLines === undefined ? `translateY(${topOf(index)}px)` : `translate(${CARDS_LEFT + (index % columns) * (cardWidth + CARD_GAP)}px, ${topOf(index, shownGroups, cardLines)}px)`}
      >
        <div class="cell" role="gridcell" id={id === undefined ? undefined : `cell-${id}`} aria-describedby={headed.has(index) ? `group-${index}` : undefined}>
          {#if id !== undefined}
            <label class="pick">
              <input class="check" type="checkbox" tabindex="-1" checked={selected} aria-label="Select" onchange={() => onchecked(id)} />
            </label>
          {/if}
          {#if layout === "cards"}
            <!-- A card shows once its images are read, so a picture never arrives after the card has taken its height. -->
            {#if row && urls !== undefined}
              <BookmarkCard {row} site={host} {urls} measure={measureCard} {verbs} {textStart} />
            {/if}
          {:else if row}
            {@const fact = row.details === undefined ? undefined : (detailsFact(row.details) ?? typeLabel(row.details.type))}
            <SiteIcon src={urls?.icon} site={host} />
            <a class="title" href={row.address} tabindex="-1" draggable="false" dir="auto">{row.title || row.address}</a>
            {#if row.starred}<span class="starred" title="Starred"><Icon name="star" size={13} /><span class="visually-hidden">Starred</span></span>{/if}
            {#if linkMarked(row.link)}{@const linkText = linkLabel(row.link)}<span class="link-mark" class:moved={row.link.status === "moved"} title={linkText}><Icon name={linkIcon(row.link)} size={13} /><span class="visually-hidden">{linkText}</span></span>{/if}
            {@const dot = host.length > SHORT_HOST ? host.indexOf(".") : -1}
            <span class="site"><span class="site-lead">{dot > 0 ? host.slice(0, dot) : host}</span>{#if dot > 0}<span class="site-rest">{host.slice(dot)}</span>{/if}</span>
            <span class="spacer"></span>
            {#if findings && row.link !== undefined}
              {@const found = linkFinding(row.link)}<span class="detail finding" title={found}>{found}</span>
            {:else if row.details?.type === "video" && row.details.channel !== undefined && row.details.duration !== undefined}
              <span class="detail split" title={detailsLine(row.details)} dir="auto"><span class="cut">{row.details.channel}</span><span>&nbsp;· {clockText(row.details.duration)}</span></span>
            {:else if row.details?.type === "question" && row.details.answers !== undefined}
              <span class="detail" title={detailsLine(row.details)} dir="auto"
                >{answersText(row.details.answers)}{#if row.details.answer?.accepted === true}<span class="accepted"><Icon name="check" size={13} /> <span class="visually-hidden">· accepted</span></span>{/if}</span
              >
            {:else if fact !== undefined && row.details !== undefined}<span class="detail" title={detailsLine(row.details)} dir="auto">{fact}</span>{/if}
            <span class="slot">
              <span class="tags">
                {#each row.tags.slice(0, ROW_TAGS) as tag (tag)}<span class="chip tag">{tag}</span>{/each}
                {#if row.tags.length > ROW_TAGS}<span class="chip more-tags" title={row.tags.slice(ROW_TAGS).join(", ")}>+{row.tags.length - ROW_TAGS}</span>{/if}
              </span>
              {@render verbs(row)}
            </span>
            <span class="date" title={rowDateTitle(row.createdAt)}>{rowDate(row.createdAt)}</span>
          {/if}
        </div>
      </div>
    {/each}
  </div>
</div>

{#snippet verbs(row: BookmarkRow)}
  <span class="verbs">
    <button type="button" class="verb" tabindex="-1" aria-label="Open" {...verbHint("open", "Open the page")} onclick={(event) => verb(event, row.id, "open")}><Icon name="external-link" size={15} /></button>
    <button
      type="button"
      class="verb star"
      class:on={row.starred}
      tabindex="-1"
      aria-label="Star"
      aria-pressed={row.starred}
      {...verbHint("star", row.starred ? "Unstar" : "Star")}
      onclick={(event) => verb(event, row.id, "star")}><Icon name="star" size={15} /></button
    >
    <button type="button" class="verb" tabindex="-1" aria-label="Add to" title={fileHint} onclick={(event) => verb(event, row.id, "file")}><Icon name="tag" size={15} /></button>
    <button type="button" class="verb" tabindex="-1" aria-label="Copy" {...verbHint("copyMarkdown", "Copy")} onclick={(event) => verb(event, row.id, "copy")}><Icon name="copy" size={15} /></button>
    <button
      type="button"
      class="verb"
      tabindex="-1"
      aria-label={row.archived ? "Unarchive" : "Archive"}
      {...verbHint("archive", row.archived ? "Unarchive" : "Archive")}
      onclick={(event) => verb(event, row.id, "archive")}><Icon name={row.archived ? "archive-restore" : "archive"} size={15} /></button
    >
    <button type="button" class="verb more" tabindex="-1" aria-label="More" aria-haspopup="menu" title="More" onclick={(event) => verb(event, row.id, "more")}><Icon name="ellipsis" size={15} /></button>
  </span>
{/snippet}

<style>
  /* Rows and headers are 36 and 28 pixels at the root's 14-pixel size and grow with it. */
  .viewport {
    --line-height: calc(36rem / 14);
    --group-height: 2rem;
    position: relative;
    flex: 1;
    min-height: 0;
    padding-bottom: var(--toast-room);
    overflow-y: auto;
    outline: none;
    container: list / inline-size;
  }

  .probe {
    position: absolute;
    box-sizing: border-box;
    width: 0;
    height: var(--line-height);
    padding-top: var(--group-height);
    visibility: hidden;
  }

  .card-probe {
    width: calc(248rem / 14);
    height: 16rem;
    padding-top: 0;
  }

  .rows {
    position: relative;
  }

  .group {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    display: flex;
    align-items: flex-end;
    box-sizing: border-box;
    height: var(--group-height);
    padding: 0 20px 5px;
    overflow: hidden;
    color: var(--muted);
    font-size: var(--fs-xs);
    font-weight: 600;
    letter-spacing: 0.02em;
    line-height: 1.3;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .row {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: var(--line-height);
    box-sizing: border-box;
    border-bottom: 1px solid var(--line);
    cursor: default;
  }

  :where(.viewport:not(.cards)) .row:where(:hover),
  :where(.viewport:not(.cards):focus) .row:where(.active) {
    background: var(--hover);
  }

  .viewport:not(.cards) .row.ticked {
    background: var(--sel);
  }

  .viewport:not(.cards) .row.open {
    background: var(--tint);
  }

  .viewport:not(.cards) .row.open::before {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: 3px;
    background: var(--accent);
  }

  .viewport:focus-visible .row.active {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  .cell {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 100%;
    min-width: 0;
  }

  .viewport:not(.cards) .cell {
    position: relative;
    box-sizing: border-box;
    padding: 0 16px 0 20px;
  }

  /* The click area ends before the title, so a click or a tap on the title opens the bookmark. */
  .viewport:not(.cards) .pick {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    display: flex;
    align-items: center;
    width: calc(20px + 1rem + 8px);
    padding-left: calc(20px + 0.5rem - 8px);
    box-sizing: border-box;
  }

  .check {
    flex: none;
    margin: 0;
    /* Transparent, not hidden, so it stays clickable and in the accessibility tree. */
    opacity: 0;
  }

  .viewport:not(.cards) .check {
    width: 16px;
    height: 16px;
    accent-color: var(--accent-strong);
  }

  .viewport.ticking .check,
  .row:hover .check,
  .viewport.cards.selecting .check {
    opacity: 1;
  }

  .viewport:not(.cards).ticking .row :global(.icon),
  .viewport:not(.cards) .row:hover :global(.icon) {
    visibility: hidden;
  }

  .title {
    overflow: hidden;
    color: inherit;
    text-decoration: none;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .title:hover {
    text-decoration: underline;
  }

  .viewport:not(.cards) .title {
    flex: 0 1 auto;
    min-width: 3rem;
    font-weight: 500;
  }

  .starred {
    display: grid;
    flex: none;
    color: var(--star);
  }

  .starred :global(svg) {
    fill: currentColor;
  }

  .link-mark {
    display: grid;
    flex: none;
    color: var(--danger);
  }

  .link-mark.moved {
    color: var(--text2);
  }

  /* The site's shrink factor dwarfs the title's, so the title shortens only once the site is at its minimum: its first
     label and room for an ellipsis. */
  .viewport:not(.cards) .site {
    display: grid;
    flex: 0 1000000 auto;
    grid-auto-columns: auto minmax(1em, auto);
    grid-auto-flow: column;
    color: var(--muted);
    font-size: var(--fs-sm);
    white-space: nowrap;
  }

  .site-rest {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .spacer {
    flex: 1 1 0;
    min-width: 4px;
  }

  .detail {
    flex: none;
    min-width: 0;
    max-width: 8rem;
    overflow: hidden;
    color: var(--text2);
    font-size: var(--fs-sm);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .detail.finding {
    max-width: 18rem;
  }

  .detail .accepted {
    margin-left: var(--s1);
    color: var(--add-text);
    vertical-align: -2px;
  }

  .detail.split {
    display: inline-flex;
  }

  .split .cut {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .slot {
    display: grid;
    flex: none;
    justify-items: end;
    align-items: center;
  }

  .slot > * {
    grid-area: 1 / 1;
  }

  .viewport:not(.cards) .tags {
    display: flex;
    justify-content: flex-end;
    gap: 4px;
    width: max-content;
    min-width: 100%;
    max-width: min(15rem, 30cqi);
    overflow: hidden;
  }

  /* A block, not the shared chip's flex box, so a long tag ends in an ellipsis. */
  .chip {
    display: block;
    flex: 0 1 auto;
    box-sizing: border-box;
    min-width: 2.5rem;
    height: 20px;
    padding: 0 7px;
    overflow: hidden;
    border-radius: 10px;
    background: var(--chip);
    color: var(--chip-text);
    font-size: 11.5px;
    line-height: 20px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .chip.more-tags {
    flex: none;
    min-width: 0;
  }

  .verbs {
    display: flex;
    gap: 1px;
    visibility: hidden;
  }

  .verb {
    display: grid;
    flex: none;
    place-items: center;
    width: var(--ctl-h-sm);
    height: var(--ctl-h-sm);
    padding: 0;
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text2);
    cursor: pointer;
    transition: background var(--t-fast) var(--ease);
  }

  .verb:hover {
    background: color-mix(in srgb, var(--text) 8%, transparent);
    color: var(--text);
  }

  .verb.star.on {
    color: var(--star);
  }

  .verb.star.on :global(svg) {
    fill: currentColor;
  }

  .viewport:focus:not(.ticking) .row.active .verbs,
  .row.open .verbs,
  .row:focus-within .verbs {
    visibility: visible;
  }

  .viewport:focus:not(.ticking) .row.active .tags,
  .row.open .tags,
  .row:focus-within .tags {
    visibility: hidden;
  }

  .viewport.cards:focus:not(.ticking) .row.active :global(.foot :is(.where, .date)),
  .viewport.cards .row.open :global(.foot :is(.where, .date)),
  .viewport.cards .row:focus-within :global(.foot :is(.where, .date)) {
    visibility: hidden;
  }

  @media (hover: hover) {
    .row:hover .verbs {
      visibility: visible;
    }

    .row:hover .tags,
    .viewport.cards .row:hover :global(.foot :is(.where, .date)) {
      visibility: hidden;
    }
  }

  .date {
    flex: none;
    min-width: 44px;
    color: var(--muted);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
    text-align: right;
    white-space: nowrap;
  }

  .row.open .chip,
  .row.ticked .chip {
    background: color-mix(in srgb, var(--chip) 55%, var(--bg));
  }

  @container list (max-width: 559px) {
    .tags {
      display: none !important;
    }
  }

  @container list (width < 480px) {
    .viewport:not(.cards) .site,
    .detail,
    .slot {
      display: none;
    }
  }

  @media (800px <= width < 1100px) {
    :global(#manager.with-pane) .viewport:not(.cards) .site,
    :global(#manager.with-pane) .viewport:not(.cards) .slot {
      display: none;
    }

    :global(#manager.with-pane) .viewport:not(.cards) .detail {
      display: block;
    }
  }

  @media (width < 800px) {
    .viewport:not(.cards) .slot {
      display: none;
    }
  }

  @media (forced-colors: active) {
    .viewport:not(.cards) .row.open::before {
      background: Highlight;
    }

    .viewport:not(.cards) .row.open,
    .viewport:not(.cards) .row.ticked {
      outline: 1px solid Highlight;
      outline-offset: -1px;
    }

    .group {
      color: GrayText;
    }
  }

  .cards .row {
    border-bottom: none;
  }

  .cards .cell {
    position: relative;
    flex-direction: column;
    align-items: stretch;
    gap: 0;
    box-sizing: border-box;
    padding: 12px 13px 7px;
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
    background: var(--bg);
    transition: box-shadow var(--t-fast) var(--ease);
  }

  .cards .row.pending .cell {
    visibility: hidden;
  }

  .cards .row:hover .cell {
    box-shadow: var(--e1);
  }

  .cards .row.selected .cell {
    background: var(--sel);
  }

  .viewport.cards:focus-visible .row.active {
    outline: none;
  }

  .viewport.cards:focus-visible .row.active .cell {
    border-color: var(--accent);
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  .cards .verbs {
    position: absolute;
    top: 6px;
    left: -5px;
  }

  /* Half of the 24 pixel click area lies in the card's padding and half in the gap, so it covers no text or control of
     either card. */
  .cards .pick {
    position: absolute;
    z-index: 1;
    top: -13px;
    left: -13px;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
  }

  .cards .check {
    width: 16px;
    height: 16px;
    border-radius: 0.1875rem;
    box-shadow: 0 0 0 3px var(--bg);
  }

  .cards .row.selected .check {
    box-shadow: 0 0 0 3px var(--sel);
  }

  @media (forced-colors: active) {
    .cards .row.selected .cell {
      outline: 2px solid Highlight;
      outline-offset: -2px;
    }
  }

  @media (width < 480px) {
    .title {
      margin-block: -3px;
      padding-block: 3px;
    }
  }
</style>
