<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { SvelteMap, SvelteSet } from "svelte/reactivity";
  import BookmarkGrid, { type Layout, type RowVerb } from "./BookmarkGrid.svelte";
  import { dateSpans, listGroups, SPANS_END, type ListGroup } from "./dates.ts";
  import { ImageCache } from "./images.ts";
  import Button from "./Button.svelte";
  import { describe, goneText, undoText } from "./describe.ts";
  import { movedText } from "./rule-text.ts";
  import Detail from "./Detail.svelte";
  import { TYPE_ORDER, TYPES } from "./details.ts";
  import Dialog, { afterDialogsClose } from "./Dialog.svelte";
  import DrawerToggle, { setDrawer } from "./DrawerToggle.svelte";
  import FilePicker from "./FilePicker.svelte";
  import FirstRun from "./FirstRun.svelte";
  import Icon from "./Icon.svelte";
  import Frame from "./Frame.svelte";
  import KeyFooter from "./KeyFooter.svelte";
  import { Keyboard, setKeyboard } from "./keyboard.svelte.ts";
  import { ACTIONS, BINDINGS, FOOTERS, KeyDispatcher, PALETTE, PALETTE_CHANGES, SURFACE_KEYS, capText, footerKeys, keyEvents, type Binding, type Dispatch, type FooterContext, type KeyAction } from "./keys.ts";
  import Palette, { type PaletteContext, type PaletteMode } from "./Palette.svelte";
  import type { PaletteItem, PaletteSection } from "./palette-match.ts";
  import type { IconName } from "./icons/icons.ts";
  import Reader, { type ReaderFont } from "./Reader.svelte";
  import Removed from "./Removed.svelte";
  import { followLink } from "./link.ts";
  import { pausedChecks } from "./links.ts";
  import { repeatedClick } from "./clicks.ts";
  import Menu, { type MenuItem } from "./Menu.svelte";
  import { ASK_BOOKMARKS, countText, MARKDOWN_DEFAULTS, partsLength, tickedOrder, tokensText, type MarkdownList, type MarkdownOptions } from "./markdown.ts";
  import { buildMarkdown, copyMarkdown, markdownAsk, markdownOptions, markdownSettings, needsText, readEntries, type MarkdownAsk, type MarkdownMode, type MarkdownTarget } from "./markdown-copy.ts";
  import CopyPreview from "./CopyPreview.svelte";
  import BackupReminder from "./BackupReminder.svelte";
  import SearchBox from "./SearchBox.svelte";
  import SearchSummary from "./SearchSummary.svelte";
  import { bookmarksText, Selection } from "./selection.svelte.ts";
  import SelectionBar from "./SelectionBar.svelte";
  import SelectionPane from "./SelectionPane.svelte";
  import StateBlock from "./StateBlock.svelte";
  import Shortcuts from "./Shortcuts.svelte";
  import Sidebar from "./Sidebar.svelte";
  import { refuseForeignDrop } from "./drag.ts";
  import { type ApplyResult, LIST_SORTS, type BookmarkRow, type CollectionRow, type Done, type ImportStart, type LibraryCounts, type ListedView, type ListSort, type ManagerSource, type OpenPage, PROBLEM_FIRST, type RunScope, SearchProblem, type SavedSearch, type SavedSearchProblem, type SearchPage, type SettingsState, type TabsRead, type TestedRun, type UndoResult } from "./source.ts";
  import type { SuggestData } from "./suggest.ts";
  import { TABS_TEXT_LABEL, TABS_TEXT_NOTE, tabsCollection, tabsQuestion, tabsText, tabsUnsavedText } from "./tabs.ts";
  import { COLLECTION_PROBLEMS, treeOrder } from "./tree.ts";
  import Segmented from "./Segmented.svelte";
  import Toast, { toastText, type ToastNotice } from "./Toast.svelte";
  import ToolView, { type Tool } from "./ToolView.svelte";
  import { importLeftText, markImport, takeImportMark } from "./import-left.ts";
  import { Importer } from "./importer.svelte.ts";
  import type { SettingsSection } from "./settings.ts";
  import { isOldAddress, readView, sameFilter, viewSearch, type Page, type View } from "./view.ts";

  let { source }: { source: ManagerSource } = $props();

  const SEARCH_DELAY_MS = 120;
  // The list reads ids in aligned pages of PAGE; ranges and Ctrl+A read up to CHUNK, the most one search returns.
  const PAGE = 200;
  const CHUNK = 5_000;
  const BUILDING_RETRY_MS = 1_000;
  const SAVED_COUNTS_DELAY_MS = 300;
  const SITES_SUGGESTED = 20;
  const count = new Intl.NumberFormat();
  const PAGE_TITLES: Record<Page, string> = { settings: "Settings", removed: "Removed", tags: "Tags" };
  const LEAVES: ReadonlySet<KeyAction> = new Set(["goRules", "goHistory", "goSettings", "goTransfer", "search"]);
  const SORT_LABELS: Record<ListSort, string> = { best: "Best match", newest: "Newest", oldest: "Oldest", changed: "Recently changed", title: "Title A–Z", site: "Site A–Z" };

  const opened = readView(location.search);
  if (isOldAddress(location.search)) history.replaceState(history.state, "", location.pathname + viewSearch(opened));
  const importLeft = takeImportMark();
  const start = "filter" in opened ? opened : "read" in opened ? { ...opened.read.from, id: opened.read.id } : { filter: { type: "all" } as ListedView, query: "", id: undefined };
  let historyOf = $state<{ bookmark: string | undefined } | undefined>("history" in opened ? opened.history : undefined);
  let rulesOf = $state<{ rule: string | undefined } | undefined>("rules" in opened ? opened.rules : undefined);
  let page = $state<Page | undefined>("page" in opened ? opened.page : undefined);
  let settingsSection = $state<SettingsSection>(("page" in opened && opened.section) || "general");
  let removedQuery = $state("page" in opened ? (opened.query ?? "") : "");
  let removedPane: ReturnType<typeof Removed> | undefined = $state();
  let removedTicks = $state(0);
  let removedUnlisted = $state(0);
  let removedAgain = $state(false);
  let removedRestoring = $state(false);
  let readOf = $state<{ id: string } | undefined>("read" in opened ? { id: opened.read.id } : undefined);
  let readerFont = $state<ReaderFont>();
  let readName = $state<{ id: string; name: string | undefined }>();
  let ruleName = $state<string>();
  let filter = $state<ListedView>(start.filter);
  let query = $state(start.query);
  let selectedId = $state(start.id);
  // The sort chosen; `undefined` is the default, best match, which lists newest saved first without words to rank.
  let sort = $state<ListSort | undefined>(start.sort);
  const listSort = $derived<ListSort>(sort ?? "best");
  // `ids` has a slot per match, undefined until its page is read. Every page read into it comes from the index state
  // `generation` names.
  let results = $state.raw<{
    seq: number;
    filter: ListedView;
    query: string;
    sort: ListSort;
    ids: (string | undefined)[];
    matches: number;
    total: number;
    library: number;
    building: boolean;
    progress: { done: number; total: number } | undefined;
    generation: string;
    problems: string[];
    groups: ListGroup[] | undefined;
  }>();
  let searchFailed = $state(false);
  let shortcut = $state<string>();
  let toolbar = $state<"chrome" | "firefox">();
  const importer = new Importer({ transfer: { read: (file, format, signal) => source.transfer.read(file, format, signal) }, shown: () => page === "settings", announce, report: (error) => source.report(error) });
  let firstRun: FirstRun | undefined = $state();
  let shownFirst = false;
  let counts = $state.raw<LibraryCounts>();
  let collections = $state.raw<CollectionRow[]>([]);
  let collectionsLoaded = $state(false);
  let saved = $state.raw<SavedSearch[]>([]);
  let savedLoaded = $state(false);
  let savedCounts = $state.raw(new Map<string, number>());
  let savedCountsTimer: ReturnType<typeof setTimeout> | undefined;
  let savedCountReads = 0;
  let sites = $state.raw<[string, number][]>([]);
  let sitesRead = -1;
  let saveDialog = $state<{ title: string; name: string; query: string; view: Exclude<ListedView, { type: "saved" } | { type: "broken" }> }>();
  let summaryOpen = $state(false);
  let version = $state(0);
  let removedVersion = $state(0);
  let runs = $state(0);
  let sidebarOpen = $state(false);
  let footerElement: HTMLElement | undefined = $state();
  let focusTarget: Element | undefined;
  let footerPulse = $state(0);
  let dragging = $state(false);
  let notice = $state.raw<ToastNotice>();
  let shortcutsOpen = $state(false);
  let commands = $state.raw<Awaited<ReturnType<ManagerSource["commands"]>>>();
  let tabsDialog = $state.raw<{ count: number; collection: string }>();
  let tabsTextOn = $state(false);
  let openDialog = $state.raw<{ pages: OpenPage[]; total: number; unlisted: number }>();
  let markdownPrefs = $state.raw<MarkdownOptions>(MARKDOWN_DEFAULTS);
  let copyAsk = $state.raw<{
    ask: MarkdownAsk;
    target: MarkdownTarget;
    title: string | undefined;
    primary: "copy" | "download";
    shown: string;
    returnTo: Element | null;
    returnName: string | undefined;
  }>();
  let copiedNotice = $state.raw<{ notice: ToastNotice; target: MarkdownTarget; shown: string }>();
  let copyMenu = $state.raw<{ anchor: HTMLElement; focusBack: HTMLElement | undefined; target: () => MarkdownTarget | undefined; keyed: boolean; count: number | undefined }>();
  let copyFacts = $state.raw<{ count: string; tokens?: string }>();
  let moreButton: HTMLButtonElement | undefined = $state();
  let moreOpen = $state(false);
  let rowMenu = $state.raw<{ anchor: HTMLElement; label: string; items: MenuItem[] }>();
  let searchField: HTMLInputElement | undefined = $state();
  let searchBox: SearchBox | undefined = $state();
  let grid: BookmarkGrid | null = $state(null);
  let pane: HTMLElement | null = $state(null);
  let selectionBar: ReturnType<typeof SelectionBar> | undefined = $state();
  let selectionPicker = $state.raw<{ anchor: HTMLElement; first: "tags" | "collections" }>();
  let selectionPickerRect = $state.raw<DOMRect>();
  let removeAsk = $state.raw<{ closed: (() => void) | undefined }>();
  let detailPane: ReturnType<typeof Detail> | undefined = $state();
  let readerPane: ReturnType<typeof Reader> | undefined = $state();
  let list: HTMLElement | undefined = $state();
  let sidebar: HTMLElement | undefined = $state();
  let narrow = $state(false);
  let replaced = $state(false);
  let single = $state(false);
  const listHidden = $derived(replaced || (narrow && sidebarOpen));
  let sidebarToggle: HTMLButtonElement | undefined;
  let runMenu = $state.raw<{ anchor: HTMLElement; label: string; items: MenuItem[]; total: number | undefined }>();
  let sortButton: HTMLButtonElement | undefined = $state();
  let sortMenu = $state.raw<MenuItem[]>();
  let ruleRun = $state<string>();
  let ruleStays: (() => boolean) | undefined;
  let ruleTesting: (() => boolean) | undefined;
  const keyboard = new Keyboard();
  setKeyboard(keyboard);
  const dispatcher = new KeyDispatcher(keyboard.mac, (prefix) => (keyboard.pending = prefix));
  setDrawer({
    get open() {
      return sidebarOpen;
    },
    toggle(button) {
      sidebarToggle = button;
      void openSidebar();
    },
  });
  let palette = $state.raw<{ start: string | undefined; sections: PaletteSection[]; modes: Record<string, PaletteMode>; context: PaletteContext | undefined }>();
  let paletteSizing: { target: Aim; controller: AbortController } | undefined;

  const rows = new SvelteMap<string, BookmarkRow | null>();
  const historyBack = $derived(single && historyOf?.bookmark !== undefined && !!rows.get(historyOf.bookmark));
  const images = new ImageCache((ids) => source.images(ids), (error) => source.report(error));
  const paneImages = new ImageCache((ids) => source.images(ids), (error) => source.report(error));

  const LAYOUT_KEY = "bkmrk.layout";
  let layout = $state<Layout>(readLayout());

  function readLayout(): Layout {
    try {
      return localStorage.getItem(LAYOUT_KEY) === "cards" ? "cards" : "list";
    } catch {
      return "list";
    }
  }

  function chooseLayout(next: Layout) {
    layout = next;
    try {
      localStorage.setItem(LAYOUT_KEY, next);
    } catch {
      // The layout stays for this page.
    }
  }
  // Bookmarks ticked for a bulk edit, listed or not. While any are, `selectedId` is undefined.
  const picked = new SvelteSet<string>();
  // The row a Shift+click or Shift+arrow range starts from, and the rows ticked when it became the anchor, which a range keeps.
  let anchor: string | undefined;
  let base: string[] = [];
  // The newest read that asked for each id; an older read's answer for it is dropped.
  // A plain Map: the grid's effect reads it through `load` and must not rerun when it changes.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const requested = new Map<string, number>();
  let reads = 0;
  let searches = 0;
  let libraryReads = 0;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let buildingTimer: ReturnType<typeof setTimeout> | undefined;
  let shownRows = { first: 0, end: 0 };
  // A plain Set: nothing on the page shows it.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  let pagesRead = new Set<number>();
  const undoStack: string[] = [];
  const redoStack: string[] = [];
  // Groups whose last undo or redo reverted nothing; the shortcuts pass over them until the next write lands.
  // A plain Set: nothing on the page shows it.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const stuck = new Set<string>();
  // Groups whose undo or redo waits for its reply; a second press of the shortcut undoes the next group.
  // A plain Set: nothing on the page shows it.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const undoing = new Set<string>();
  let typing = false;
  let listScroll = $state.raw<{ key: string; top: number }>();
  let focusOnReply: { id: string | undefined } | undefined;

  const selected = $derived(selectedId === undefined ? undefined : rows.get(selectedId));
  const shownSort = $derived<ListSort>(listSort === "best" && query.trim() === "" ? "newest" : listSort);
  const listShown = $derived(historyOf === undefined && rulesOf === undefined && page === undefined && readOf === undefined);
  const titled = $derived(historyOf !== undefined || rulesOf !== undefined || page === "settings");
  const paletteKeys = BINDINGS.find((binding) => binding.action === "palette")?.keys;
  const commandKeys = paletteKeys === undefined ? undefined : capText(paletteKeys, keyboard.mac);
  const tool = $derived.by((): Tool | undefined => (historyOf !== undefined ? { history: historyOf } : rulesOf !== undefined ? { rules: rulesOf } : page !== undefined && page !== "removed" ? { page } : undefined));
  const plainSyntax = $derived({ ...source.syntax, keys: [], termAt: () => undefined, pieces: () => [] });

  $effect(() => {
    const shown = readOf !== undefined ? [readOf.id] : historyOf?.bookmark !== undefined ? [historyOf.bookmark] : selectedId !== undefined && picked.size === 0 && listShown ? [selectedId] : [];
    untrack(() => paneImages.want(shown, true));
  });
  // Whether the listed rows answer the view and search shown. Until they do, rows can't be picked and bulk actions do nothing.
  const current = $derived(results !== undefined && results.query === query && results.sort === listSort && sameFilter(results.filter, filter));
  const pickedIds = $derived([...picked]);

  let progressNotice: ToastNotice | undefined;
  // How many ticks the search left out when a bulk write started, by the write's group; its toast says so.
  // A plain Map: nothing on the page shows it.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const bulkUnlisted = new Map<string, number>();
  const selection = new Selection({
    source: {
      summary: (ids, view, query) => source.summary(ids, view, query),
      bulk(ids, action, view) {
        const unlisted = selection.unlisted;
        return source.bulk(ids, action, view, (done) => {
          if (unlisted > 0) bulkUnlisted.set(done.group, unlisted);
        });
      },
      report: (error) => source.report(error),
    },
    ids: () => pickedIds,
    view: () => filter,
    query: () => results?.query ?? "",
    current: () => current,
    announce,
    progress(text) {
      if (text !== undefined) {
        progressNotice = { text };
        notice = progressNotice;
        return;
      }
      if (notice === progressNotice) notice = undefined;
      progressNotice = undefined;
    },
    ondropped: dropPicked,
  });
  $effect(() => {
    void version;
    void results?.query;
    const ticking = listShown && pickedIds.length > 0;
    untrack(() => {
      if (ticking) {
        void selection.read();
      } else {
        selection.destroy();
        selection.summary = undefined;
        selection.note = "";
        selectionPicker = undefined;
      }
    });
  });

  const SUMMARY_WIDTH = "(width >= 1100px)";
  let summaryShown = $state(true);
  $effect(() => {
    const query = matchMedia(SUMMARY_WIDTH);
    const follow = () => (summaryShown = query.matches);
    follow();
    query.addEventListener("change", follow);
    return () => query.removeEventListener("change", follow);
  });
  const suggestions = $derived(
    (counts?.tags ?? []).map(([tag, , total]): [string, number] => [tag, total]).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)),
  );
  const collectionCounts = $derived(new Map(counts?.collections ?? []));
  const collectionNames = $derived(new Map(collections.map((collection) => [collection.id, collection.name])));
  const collectionPaths = $derived(new Map(treeOrder(collections).map(({ collection, path }) => [collection.id, path])));
  const missingCollection = $derived(filter.type === "collection" && collectionsLoaded && !collectionNames.has(filter.id));
  const savedShown = $derived(filter.type === "saved" ? saved.find((search) => search.id === (filter as { id: string }).id) : undefined);
  const missingSaved = $derived(filter.type === "saved" && savedLoaded && savedShown === undefined);
  // A saved search whose collection is gone, or whose tag no bookmark has, lists nothing until it is saved on All bookmarks.
  const lostBase = $derived.by(() => {
    const base = savedShown?.view;
    if (base?.type === "collection" && collectionsLoaded && !collectionNames.has(base.id)) return "The collection this search was saved in no longer exists.";
    if (base?.type === "tag" && counts !== undefined && !counts.tags.some(([tag]) => tag === base.tag)) return `This search was saved in the tag “${base.tag}”, but no bookmarks have that tag now.`;
    return undefined;
  });
  const suggestData = $derived.by((): SuggestData => {
    const entries = treeOrder(collections);
    // A plain Map: built and read within this derivation.
    // eslint-disable-next-line svelte/prefer-svelte-reactivity
    const named = new Map<string, number>();
    for (const { collection } of entries) named.set(collection.name.toLowerCase(), (named.get(collection.name.toLowerCase()) ?? 0) + 1);
    return {
      tags: suggestions,
      sites,
      collections: entries.map(({ collection, path }) => ({
        name: collection.name,
        path: source.syntax.path(path),
        shown: path.join(" / "),
        ambiguous: (named.get(collection.name.toLowerCase()) ?? 0) > 1,
      })),
    };
  });

  const filterName = $derived.by(() => {
    switch (filter.type) {
      case "all":
        return "All";
      case "unfiled":
        return "Unfiled";
      case "archived":
        return "Archive";
      case "starred":
        return "Starred";
      case "broken":
        return "Broken links";
      case "collection":
        return collectionNames.get(filter.id) ?? (missingCollection ? "Collection not found" : "");
      case "tag":
        return filter.tag;
      case "saved":
        return savedShown?.name ?? (missingSaved ? "Saved search not found" : "");
    }
  });

  const readerOrigin = $derived(query.trim() !== "" ? "Results" : filterName);

  const filterPath = $derived.by(() => {
    if (filter.type !== "collection") return "";
    const id = filter.id;
    const entry = treeOrder(collections).find((item) => item.collection.id === id);
    return entry === undefined ? "" : entry.path.slice(0, -1).join(" / ");
  });

  const status = $derived.by((): { shown: string; unit?: string } => {
    if (searchFailed) return { shown: "Couldn't search." };
    if (results === undefined) return { shown: "Loading…" };
    const { matches, total } = results;
    if (results.building) return { shown: `${count.format(results.query.trim() !== "" ? matches : total)} so far` };
    if (results.query.trim() !== "") return { shown: `${count.format(matches)} of ${count.format(total)}` };
    return { shown: count.format(total), unit: total === 1 ? " bookmark" : " bookmarks" };
  });

  const historyTitle = $derived.by(() => {
    const id = historyOf?.bookmark;
    if (id === undefined) return undefined;
    const row = rows.get(id);
    return row === undefined ? "" : row === null ? "a removed bookmark" : `“${row.title || row.address}”`;
  });

  const title = $derived.by(() => {
    if (page !== undefined) return `${PAGE_TITLES[page]} – bkmrk`;
    if (readOf !== undefined) return readName?.id === readOf.id && readName.name ? `${readName.name} – bkmrk` : "bkmrk";
    if (rulesOf !== undefined) return rulesOf.rule !== undefined && ruleName ? `${ruleName} – bkmrk` : "Rules – bkmrk";
    if (historyOf !== undefined) return historyTitle ? `History of ${historyTitle} – bkmrk` : "History – bkmrk";
    const named = selected ? selected.title || selected.address : query.trim() || (filter.type === "all" ? "" : filterName);
    return named === "" ? "bkmrk" : `${named} – bkmrk`;
  });

  $effect(() => {
    document.title = title;
  });

  async function search(text: string) {
    clearTimeout(searchTimer);
    clearTimeout(buildingTimer);
    const seq = ++searches;
    // Firefox's messaging can't clone the state proxy.
    const wanted = $state.snapshot(filter);
    const order = listSort;
    const spans = datedSort(order, text) ? dateSpans(Date.now()) : undefined;
    const counting =
      spans === undefined
        ? undefined
        : source.countSaved(text, wanted, [...spans.map((span) => span.start), SPANS_END]).catch((error: unknown) => {
            source.report(error);
            return undefined;
          });
    // Searching the shown list again reads the pages the grid shows too, so its rows stay in place.
    const offsets = [0];
    if (results !== undefined && results.query === text && results.sort === order && sameFilter(results.filter, wanted)) {
      for (let at = pageOf(shownRows.first); at < shownRows.end; at += PAGE) if (at !== 0) offsets.push(at);
    }
    try {
      let pages: SearchPage[];
      // Pages that the index changed between are read again, so the list never joins two orders.
      do pages = await Promise.all(offsets.map((offset) => source.search(text, wanted, order, offset, PAGE)));
      while (pages.some((page) => page.generation !== pages[0]?.generation));
      if (seq !== searches || text !== query || order !== listSort || !sameFilter(wanted, filter)) return;
      const head = pages[0] as SearchPage;
      const counted = await counting;
      if (seq !== searches || text !== query || order !== listSort || !sameFilter(wanted, filter)) return;
      const groups = spans === undefined || counted === undefined ? undefined : listGroups(spans, counted.counts, head.matches, order !== "oldest");
      const ids = new Array<string | undefined>(head.matches);
      pages.forEach((page, i) => fill(ids, offsets[i] as number, page.ids));
      const listFocused = list?.contains(document.activeElement) === true;
      pagesRead = new Set(offsets);
      const wasBuilding = results?.building === true;
      const first = !shownFirst;
      shownFirst = true;
      results = {
        seq,
        filter: wanted,
        query: text,
        sort: order,
        ids,
        matches: head.matches,
        total: head.total,
        library: head.library,
        building: head.building,
        progress: head.progress,
        generation: head.generation,
        problems: head.problems,
        groups,
      };
      searchFailed = false;
      const waiting = focusOnReply;
      focusOnReply = undefined;
      if (waiting !== undefined && listShown && !focusable(document.activeElement)) {
        await tick();
        focusList(waiting.id);
      }
      if (showsFirstRun && (listFocused || (first && document.activeElement === searchField && text === ""))) {
        await tick();
        firstRun?.focus();
      }
      if (head.building || wasBuilding) void readLibrary();
      if (head.building) buildingTimer = setTimeout(() => void search(query), BUILDING_RETRY_MS);
    } catch (error) {
      if (seq !== searches || text !== query || order !== listSort || !sameFilter(wanted, filter)) return;
      source.report(error);
      searchFailed = true;
    }
  }

  async function readLibrary() {
    const seq = ++libraryReads;
    try {
      const [foundCollections, foundCounts, foundSaved] = await Promise.all([source.collections(), source.counts(), source.savedSearches()]);
      if (seq !== libraryReads) return;
      collections = foundCollections;
      collectionsLoaded = true;
      counts = foundCounts;
      saved = foundSaved;
      savedLoaded = true;
      clearTimeout(savedCountsTimer);
      savedCountsTimer = setTimeout(() => void readSavedCounts(), SAVED_COUNTS_DELAY_MS);
    } catch (error) {
      if (seq === libraryReads) source.report(error);
    }
  }

  async function readSavedCounts() {
    const seq = ++savedCountReads;
    const ids = saved.map((search) => search.id);
    if (ids.length === 0) {
      savedCounts = new Map();
      return;
    }
    try {
      const found = await source.savedSearchCounts(ids);
      if (seq === savedCountReads) savedCounts = found;
    } catch (error) {
      if (seq === savedCountReads) source.report(error);
    }
  }

  async function readSites() {
    if (sitesRead === version) return;
    sitesRead = version;
    try {
      sites = (await source.aggregate("", { type: "all" }, SITES_SUGGESTED)).sites;
    } catch (error) {
      source.report(error);
    }
  }

  const pageOf = (index: number) => index - (index % PAGE);

  function datedSort(sort: ListSort, text: string): boolean {
    return sort === "newest" || sort === "oldest" || (sort === "best" && text.trim() === "");
  }

  function fill(ids: (string | undefined)[], offset: number, found: string[]) {
    found.forEach((id, i) => {
      if (offset + i < ids.length) ids[offset + i] = id;
    });
  }

  function loadRows(first: number, end: number) {
    shownRows = { first, end };
    const shown = results;
    if (shown === undefined) return;
    const known: string[] = [];
    for (let i = first; i < Math.min(end, shown.ids.length); i++) {
      const id = shown.ids[i];
      if (id === undefined) readPage(shown, pageOf(i));
      else known.push(id);
    }
    load(known);
  }

  function readPage(shown: NonNullable<typeof results>, offset: number) {
    if (pagesRead.has(offset)) return;
    pagesRead.add(offset);
    source.search(shown.query, shown.filter, shown.sort, offset, PAGE, shown.generation).then(
      (page) => {
        if (results?.seq !== shown.seq) return;
        if (page.stale) {
          void search(query);
          return;
        }
        const ids = results.ids.slice();
        fill(ids, offset, page.ids);
        results = { ...results, ids };
      },
      (error: unknown) => {
        if (results?.seq === shown.seq) pagesRead.delete(offset);
        source.report(error);
      },
    );
  }

  /** The ids of the matches from `start` up to `end`; `stale` when the index changed since `shown` was read. */
  async function idsBetween(shown: NonNullable<typeof results>, start: number, end: number): Promise<string[] | "stale"> {
    const ids = shown.ids.slice(start, end);
    for (let i = 0; i < ids.length; ) {
      if (ids[i] !== undefined) {
        i++;
        continue;
      }
      const page = await source.search(shown.query, shown.filter, shown.sort, start + i, Math.min(CHUNK, ids.length - i), shown.generation);
      if (page.stale || page.matches !== shown.matches || page.ids.length === 0) return "stale";
      fill(ids, i, page.ids);
      i += page.ids.length;
    }
    return ids as string[];
  }

  async function refetch(shown: NonNullable<typeof results>): Promise<boolean> {
    await search(query);
    return current && results !== undefined && results.seq !== shown.seq && results.query === shown.query && results.sort === shown.sort && sameFilter(results.filter, shown.filter);
  }

  function load(ids: string[], again = false) {
    const wanted = again ? ids : ids.filter((id) => !requested.has(id));
    if (wanted.length === 0) return;
    const seq = ++reads;
    for (const id of wanted) requested.set(id, seq);
    source.bookmarks(wanted).then(
      (found) => {
        wanted.forEach((id, i) => {
          if (requested.get(id) === seq) rows.set(id, found[i] ?? null);
        });
      },
      (error: unknown) => {
        for (const id of wanted) if (requested.get(id) === seq) requested.delete(id);
        source.report(error);
      },
    );
  }

  function updated(row: BookmarkRow) {
    requested.set(row.id, ++reads);
    rows.set(row.id, row);
  }

  async function setStarred(id: string, starred: boolean) {
    try {
      const result = await source.edits.update(id, { starred });
      if (result.status === "saved") updated(result.bookmark);
    } catch (error) {
      source.report(error);
      announce(starred ? "Couldn't star the bookmark." : "Couldn't unstar the bookmark.");
    }
  }

  function navigate(mode: "push" | "replace") {
    const view: View = readOf !== undefined ? { read: { id: readOf.id, from: { filter, query, sort } } } : page !== undefined ? { page, ...(page === "removed" && { query: removedQuery }), ...(page === "settings" && { section: settingsSection }) } : rulesOf !== undefined ? { rules: rulesOf } : historyOf !== undefined ? { history: historyOf } : { filter, query, sort, id: selectedId };
    const address = location.pathname + viewSearch(view);
    if (mode === "push") history.pushState(null, "", address);
    else history.replaceState(null, "", address);
  }

  function select(id: string | undefined, mode: "push" | "replace" = "push") {
    const hadPicked = picked.size > 0;
    unpick();
    anchor = id;
    if (id === selectedId && !hadPicked) return;
    selectedId = id;
    typing = false;
    navigate(mode);
  }

  function choose(id: string) {
    if (picked.size > 0) toggle(id);
    else select(id);
  }

  function unpick() {
    picked.clear();
    base = [];
  }

  function setAnchor(id: string | undefined) {
    anchor = id;
    base = [...picked];
  }

  function dropPicked(ids: string[], view: ListedView) {
    if (!sameFilter(view, filter)) return;
    const gone = new Set(ids);
    for (const id of ids) picked.delete(id);
    base = base.filter((id) => !gone.has(id));
  }

  /** Ticks `ids` in place of the listed rows ticked since the anchor was set, keeping every other tick; a range of one row with none ticked selects that row instead. */
  function pickRange(ids: string[]) {
    if (ids.length === 1 && picked.size === 0) {
      select(ids[0], "replace");
      return;
    }
    const listed = new Set(results?.ids);
    const kept = [...picked].filter((id) => !listed.has(id));
    picked.clear();
    for (const id of [...kept, ...base, ...ids]) picked.add(id);
    leaveSelection();
  }

  function leaveSelection() {
    if (selectedId === undefined) return;
    selectedId = undefined;
    typing = false;
    navigate("replace");
  }

  /** The selected row shows as ticked, so ticking another row ticks both, and unticking it closes the pane. */
  function toggle(id: string) {
    if (!current) return;
    if (picked.size > 0) {
      if (picked.has(id)) picked.delete(id);
      else picked.add(id);
    } else if (selectedId === undefined) {
      picked.add(id);
    } else if (selectedId === id) {
      leaveSelection();
    } else {
      picked.add(selectedId);
      picked.add(id);
      leaveSelection();
    }
    setAnchor(id);
  }

  function tickShown() {
    const id = selectedId;
    if (id === undefined || !current) return;
    picked.add(id);
    setAnchor(id);
    leaveSelection();
    focusList(id);
  }

  async function range(to: number) {
    if (!current || results === undefined) return;
    const target = results.ids[to];
    const fromId = anchor ?? selectedId;
    for (;;) {
      const shown = results;
      const end = target === undefined ? to : shown.ids.indexOf(target);
      if (end < 0) return;
      let from = fromId === undefined ? end : shown.ids.indexOf(fromId);
      let ids: string[] | "stale" = "stale";
      if (fromId !== undefined && from < 0) {
        const found = await source.position(shown.query, shown.filter, shown.sort, fromId);
        from = found.generation === shown.generation ? (found.position ?? -1) : -2;
      }
      if (from !== -2) ids = await idsBetween(shown, from < 0 ? end : Math.min(from, end), from < 0 ? end + 1 : Math.max(from, end) + 1);
      if (ids === "stale") {
        if (!(await refetch(shown))) return;
        continue;
      }
      if (!current || results?.seq !== shown.seq) return;
      if (from < 0) setAnchor(ids[0]);
      else anchor = fromId;
      pickRange(ids);
      return;
    }
  }

  async function selectAll() {
    for (;;) {
      if (!current || results === undefined || results.matches === 0) return;
      const shown = results;
      if (shown.matches === 1 && picked.size === 0) {
        select(shown.ids[0], "replace");
        return;
      }
      const ids = await idsBetween(shown, 0, shown.matches);
      if (ids === "stale") {
        if (!(await refetch(shown))) return;
        continue;
      }
      if (!current || results?.seq !== shown.seq) return;
      setAnchor(ids[0]);
      for (const id of ids) picked.add(id);
      leaveSelection();
      return;
    }
  }

  function clearPicked() {
    const focused = anchor;
    const cleared = [...picked];
    const view = $state.snapshot(filter);
    unpick();
    focusList(focused);
    if (cleared.length > 1) notice = { text: `Cleared ${count.format(cleared.length)} selected`, button: { label: "Select again", run: () => restorePicked(cleared, view) } };
  }

  function clearRemoved() {
    const cleared = removedPane?.clear() ?? [];
    if (cleared.length > 1)
      notice = {
        text: `Cleared ${count.format(cleared.length)} selected`,
        button: {
          label: "Select again",
          run: () => {
            notice = undefined;
            if (page !== "removed" || removedPane === undefined) notice = { text: "You selected those bookmarks in another view" };
            else removedPane.tickAgain(cleared);
          },
        },
      };
  }

  function restorePicked(ids: string[], view: ListedView) {
    notice = undefined;
    if (!listShown || !sameFilter(view, filter)) {
      notice = { text: "You selected those bookmarks in another view" };
      return;
    }
    leaveSelection();
    for (const id of ids) picked.add(id);
    setAnchor(ids.at(-1));
    focusList(anchor);
  }

  function showUnlisted() {
    typing = false;
    typed("");
    searchField?.focus();
  }

  function chooseFilter(next: ListedView, mode: "push" | "replace" = "push") {
    if (staysOnRule()) return;
    sidebarOpen = false;
    if (readOf !== undefined) void tick().then(() => focusList(undefined));
    if (historyOf !== undefined || rulesOf !== undefined || page !== undefined || readOf !== undefined) {
      historyOf = undefined;
      rulesOf = undefined;
      page = undefined;
      readOf = undefined;
      if (sameFilter(next, filter)) {
        navigate(mode);
        return;
      }
    }
    if (sameFilter(next, filter)) return;
    filter = next;
    unpick();
    typing = false;
    navigate(mode);
    void search(query);
  }

  function focusList(id: string | undefined) {
    focusOnReply = undefined;
    // The list behind the inspector is inert until the inspector closes; while the inspector stays, it takes the focus.
    if (replaced) {
      void tick().then(() => {
        if (!replaced) focusList(id);
        else if (!focusable(document.activeElement) && focusable(pane)) pane.focus();
      });
      return;
    }
    // Svelte sets `grid` to null when the grid unmounts.
    if (grid) grid.focus(id);
    else if (!current) focusOnReply = { id };
    else if (showsFirstRun) firstRun?.focus();
    else searchField?.focus();
  }

  function openHistory(bookmark: string | undefined) {
    if (staysOnRule()) return;
    sidebarOpen = false;
    if (historyOf !== undefined && historyOf.bookmark === bookmark) return;
    rulesOf = undefined;
    page = undefined;
    readOf = undefined;
    historyOf = { bookmark };
    unpick();
    typing = false;
    navigate("push");
  }

  function guardRule(check: () => boolean, testing: () => boolean): () => void {
    ruleStays = check;
    ruleTesting = testing;
    return () => {
      if (ruleStays === check) ruleStays = undefined;
      if (ruleTesting === testing) ruleTesting = undefined;
    };
  }

  function leavingDrops(): boolean {
    return (page === "settings" && importer.mark === "held") || (rulesOf?.rule !== undefined && ruleTesting?.() === true);
  }

  /** Whether the open rule editor keeps the page on it; every way out of the editor asks this first. */
  function staysOnRule(): boolean {
    return rulesOf?.rule !== undefined && ruleStays?.() === true;
  }

  function openRules(rule: string | undefined, mode: "push" | "replace" = "push") {
    if (rulesOf !== undefined && rulesOf.rule === rule) {
      sidebarOpen = false;
      return;
    }
    if (staysOnRule()) return;
    sidebarOpen = false;
    historyOf = undefined;
    page = undefined;
    readOf = undefined;
    rulesOf = { rule };
    unpick();
    typing = false;
    navigate(mode);
  }

  function openTransfer(start?: ImportStart) {
    if (start !== undefined) importer.start(start);
    openSettings("import-export");
  }

  function openPage(next: Page) {
    if (staysOnRule()) return;
    sidebarOpen = false;
    if (page === next) return;
    historyOf = undefined;
    rulesOf = undefined;
    readOf = undefined;
    page = next;
    settingsSection = "general";
    removedQuery = "";
    unpick();
    typing = false;
    navigate("push");
  }

  function leaveSettings() {
    chooseFilter(filter);
    void tick().then(() => focusList(selectedId));
  }

  function showAll() {
    if (staysOnRule()) return;
    const listed = filter.type === "all";
    query = "";
    selectedId = undefined;
    chooseFilter({ type: "all" });
    if (listed) void search(query);
  }

  async function openSettings(section: SettingsSection, focus = false) {
    if (staysOnRule()) return;
    sidebarOpen = false;
    if (page !== "settings" || settingsSection !== section) {
      historyOf = undefined;
      rulesOf = undefined;
      readOf = undefined;
      page = "settings";
      settingsSection = section;
      removedQuery = "";
      unpick();
      typing = false;
      navigate("push");
    }
    if (!focus) return;
    await tick();
    document.getElementById("settings-heading")?.focus();
  }

  function removedTyped(text: string) {
    removedQuery = text;
    navigate(typing ? "replace" : "push");
    typing = true;
  }

  function searchAllRemoved() {
    const text = removedQuery.trim();
    page = undefined;
    removedQuery = "";
    sidebarOpen = false;
    filter = { type: "all" };
    query = text;
    unpick();
    typing = false;
    navigate("push");
    void search(query);
  }

  function listKey(shown: NonNullable<typeof results>): string {
    return `${JSON.stringify(shown.filter)}\n${shown.query}\n${shown.sort}`;
  }

  function keepListScroll() {
    if (grid && results !== undefined) listScroll = { key: listKey(results), top: grid.scrollPosition() };
  }

  function openReader(id: string) {
    sidebarOpen = false;
    keepListScroll();
    readOf = { id };
    typing = false;
    navigate("push");
  }

  async function closeReader() {
    const id = readOf?.id;
    readOf = undefined;
    unpick();
    selectedId = id;
    typing = false;
    navigate("push");
    await tick();
    focusList(id);
  }

  async function backToBookmark() {
    const id = historyOf?.bookmark;
    if (id === undefined) return;
    historyOf = undefined;
    unpick();
    selectedId = id;
    typing = false;
    navigate("push");
    await tick();
    focusList(id);
  }

  function showApplied(text: string, group: string | undefined) {
    notice = { text, ...(group !== undefined && { button: offer(group, false) }) };
  }

  async function openRunMenu(anchor: HTMLElement, one?: string) {
    if (runMenu !== undefined) return;
    try {
      const run = one === undefined ? await runScope() : { scope: { view: $state.snapshot(filter), ids: [one] }, total: 1, label: "Run rule · this bookmark" };
      if (run === undefined) return;
      const { rules } = await source.rules.list();
      if (!anchor.isConnected) return;
      const open: MenuItem = { label: "Rules", icon: "sliders-horizontal", action: "goRules", separated: true, run: () => openRules(undefined) };
      runMenu = {
        anchor,
        label: run.label,
        total: run.total,
        items:
          rules.length === 0
            ? [{ label: "No rules yet", disabled: true, run: () => {} }, open]
            : [
                ...rules.map(
                  (rule): MenuItem => ({
                    label: rule.name,
                    key: rule.id,
                    icon: "zap",
                    count: rule.permissions.includes("network") ? "Network" : undefined,
                    run: () => void runRule(rule.id, rule.name, run.scope, run.total),
                  }),
                ),
                open,
              ],
      };
    } catch (error) {
      source.report(error);
      announce("Couldn't read the rules.");
    }
  }

  /**
   * `undefined` until the list answers the view and search shown. While the index builds, the list holds only some
   * matches, so without ticks `total` comes from the records for an empty search in a sidebar view, else is `undefined`.
   */
  async function runScope(): Promise<{ scope: RunScope; total: number | undefined; label: string } | undefined> {
    if (!current || results === undefined) return undefined;
    const view = $state.snapshot(results.filter);
    const scope: RunScope = picked.size > 0 ? { view, ids: [...picked], sort: results.sort } : { view, query: results.query, sort: results.sort };
    let total: number | undefined = picked.size > 0 ? picked.size : results.matches;
    if (picked.size === 0 && results.building) total = results.query.trim() === "" && view.type !== "saved" ? (await source.rules.scope(view)).ids.length : undefined;
    const label = total === undefined ? "Run rule · every match once indexing finishes" : picked.size > 0 ? `Run rule · ${count.format(total)} selected` : `Run rule · ${count.format(total)} in ${filterName}`;
    return { scope, total, label };
  }

  const OPEN_ASK = 15;

  // The search leaves out a filter with a problem and lists more than the query reads, so actions on the whole list wait for a fix; ticks and single rows still act.
  const listProblem = $derived(picked.size === 0 && current && results !== undefined && results.problems.length > 0);

  let opening = false;

  async function openAll(scope: RunScope, unlisted = 0) {
    if (opening) return;
    opening = true;
    try {
      const found = await source.open.list(scope);
      if (found.problem !== undefined) announce(PROBLEM_FIRST);
      else if (found.pages.length === 0) announce("Nothing to open.");
      else if (found.pages.length > OPEN_ASK) openDialog = { ...found, unlisted };
      else {
        await source.open.tabs(found.pages);
        if (unlisted > 0) announce(`Opened ${count.format(found.pages.length)} ${found.pages.length === 1 ? "tab" : "tabs"} · ${unlistedText(unlisted)}`);
      }
    } catch (error) {
      source.report(error);
      announce("Couldn't open the bookmarks.");
    } finally {
      opening = false;
    }
  }

  function openShown() {
    if (!current || results === undefined) return;
    const view = $state.snapshot(results.filter);
    void (picked.size > 0 ? openAll(tickedScope(view), selection.unlisted) : openAll({ view, query: results.query, sort: results.sort }));
  }

  function tickedScope(view: ListedView): RunScope {
    const shown = results;
    return shown === undefined || (shown.sort === "best" && shown.query.trim() !== "") ? { view, ids: shownOrder(pickedIds) } : { view, ids: [...pickedIds], sort: shown.sort };
  }

  async function openPages(pages: OpenPage[]) {
    if (opening) return;
    opening = true;
    try {
      await source.open.tabs(pages);
    } catch (error) {
      source.report(error);
      announce("Couldn't open the bookmarks.");
    } finally {
      opening = false;
    }
  }

  let markdownRun: AbortController | undefined;

  async function markdown(target: MarkdownTarget | undefined, mode: MarkdownMode) {
    if (target === undefined) return;
    markdownRun?.abort();
    const run = new AbortController();
    markdownRun = run;
    const from = document.activeElement;
    const shown = copyShown(target);
    try {
      const outcome = await copyMarkdown(source.markdown, target, mode, markdownPrefs, (id) => collectionPaths.get(id), run.signal);
      if (outcome === undefined || run.signal.aborted) return;
      if ("ask" in outcome) {
        if (copyShown(target) === shown) openCopy(target, outcome.ask, from, mode === "download" ? "download" : "copy", shown);
      } else if (outcome.copied) copied(outcome.bar, target, shown);
      else announce(outcome.bar);
    } catch (error) {
      if (run.signal.aborted) return;
      if (error instanceof SearchProblem) {
        announce(PROBLEM_FIRST);
        return;
      }
      source.report(error);
      announce(mode === "download" ? "Couldn't download" : "Couldn't copy");
    } finally {
      if (markdownRun === run) markdownRun = undefined;
    }
  }

  function copied(text: string, target: MarkdownTarget, shown: string) {
    notice = { text, button: { label: "Options", action: "copyMarkdownOptions", run: () => void markdown(target, "options") } };
    copiedNotice = { notice, target, shown };
  }

  function copyShown(target: MarkdownTarget | undefined): string {
    const list = target !== undefined && "scope" in target ? `${JSON.stringify(filter)} ${query} ${listSort}` : "";
    return [selectedId ?? "", readOf?.id ?? "", listShown, pickedIds.join(" "), list].join("|");
  }

  function openCopy(target: MarkdownTarget, ask: MarkdownAsk, from: Element | null, primary: "copy" | "download", shown: string) {
    copyMenu = undefined;
    const title = "id" in target ? rows.get(target.id)?.title : undefined;
    // The preview takes the inspector's place, so a button there that opened it comes back as a new one with the same name.
    const returnName = from instanceof HTMLButtonElement && pane?.contains(from) ? from.textContent.trim() : undefined;
    copyAsk = { ask, target, title, primary, shown, returnTo: from, returnName };
  }

  function closeCopy() {
    const back = copyAsk?.returnTo;
    const name = copyAsk?.returnName;
    copyAsk = undefined;
    void tick().then(() => {
      const again = name === undefined ? undefined : [...(pane?.querySelectorAll("button") ?? [])].find((button) => button.textContent.trim() === name);
      const to = back instanceof HTMLElement && back.isConnected ? back : again;
      if (to !== undefined && to.checkVisibility()) to.focus();
      else focusList(undefined);
    });
  }

  $effect(() => {
    const preview = copyShown(copyAsk?.target);
    const toast = copiedNotice === undefined ? undefined : copyShown(copiedNotice.target);
    untrack(() => {
      if (copyAsk !== undefined && copyAsk.shown !== preview) copyAsk = undefined;
      if (copiedNotice !== undefined && copiedNotice.shown !== toast) {
        if (notice === copiedNotice.notice) notice = { text: notice.text };
        copiedNotice = undefined;
      }
    });
  });

  function openCopyMenu(anchor: HTMLElement, target: () => MarkdownTarget | undefined, keyed: boolean, size: number | undefined, focusBack?: HTMLElement) {
    if (copyMenu !== undefined) return;
    copyFacts = size === undefined ? undefined : { count: `${count.format(size)} ${size === 1 ? "bookmark" : "bookmarks"}` };
    copyMenu = { anchor, focusBack, target, keyed, count: size };
    const chosen = target();
    if (chosen !== undefined) void countCopy(chosen);
  }

  let copyCount: AbortController | undefined;

  async function countCopy(target: MarkdownTarget) {
    copyCount?.abort();
    const controller = new AbortController();
    copyCount = controller;
    const facts = await copyFactsOf(target, controller.signal, (found) => {
      if (!controller.signal.aborted) copyFacts = found;
    });
    if (facts !== undefined && !controller.signal.aborted) copyFacts = facts;
  }

  async function copyFactsOf(target: MarkdownTarget, signal: AbortSignal, counted?: (facts: { count: string }) => void): Promise<{ count: string; tokens?: string } | undefined> {
    const paths = (id: string) => collectionPaths.get(id);
    try {
      const ask = markdownAsk(source.markdown, target);
      let ids: string[];
      try {
        ids = await ask.ids;
      } catch (error) {
        if (!(error instanceof SearchProblem)) throw error;
        return signal.aborted ? undefined : { count: PROBLEM_FIRST };
      }
      if (signal.aborted) return undefined;
      const listed = { count: `${count.format(ids.length)} ${ids.length === 1 ? "bookmark" : "bookmarks"}` };
      if (ids.length === 0 || ids.length > ASK_BOOKMARKS) return listed;
      counted?.(listed);
      const options = markdownPrefs;
      let entries = await readEntries(source.markdown, ids, needsText(options), paths, { signal });
      if (ask.shown !== undefined) entries = tickedOrder(entries, ask.shown);
      const { parts } = await buildMarkdown(entries, options, { list: ask.list, now: Date.now() }, signal);
      return signal.aborted ? undefined : { count: countText(entries), tokens: tokensText(partsLength(parts)) };
    } catch (error) {
      if (signal.aborted) return undefined;
      // The header stays without its count; Copy itself says what fails.
      source.report(error);
      return undefined;
    }
  }

  function closeCopyMenu() {
    copyCount?.abort();
    copyMenu = undefined;
  }

  const copyMenuLabel = $derived(["Markdown", copyFacts?.count, copyFacts?.tokens].filter((part) => part !== undefined).join(" · "));

  const copyMenuItems = $derived.by((): MenuItem[] => {
    const menu = copyMenu;
    if (menu === undefined) return [];
    const keyed = <T extends KeyAction>(action: T) => (menu.keyed ? { action } : {});
    return [
      { label: "Copy", icon: "copy", ...keyed("copyMarkdown"), run: (event) => void markdown(menu.target(), event?.shiftKey ? "options" : "copy") },
      { label: "Options…", icon: "sliders-horizontal", ...keyed("copyMarkdownOptions"), run: () => void markdown(menu.target(), "options") },
      { label: "Download", icon: "download", ...keyed("downloadMarkdown"), run: () => void markdown(menu.target(), "download") },
    ];
  });

  function rememberMarkdown(options: MarkdownOptions) {
    const [before, after] = [markdownSettings(markdownPrefs), markdownSettings(options)];
    markdownPrefs = options;
    for (const key of Object.keys(after) as (keyof typeof after)[]) {
      if (after[key] !== before[key]) source.settings.set(key, after[key] as never).catch(source.report);
    }
  }

  function markdownList(view: ListedView): MarkdownList | undefined {
    if (view.type === "collection") {
      const path = collectionPaths.get(view.id);
      return path === undefined ? undefined : { kind: "collection", path };
    }
    if (view.type === "tag") return { kind: "tag", name: view.tag };
    if (view.type !== "saved") return undefined;
    const found = saved.find((search) => search.id === view.id);
    return found === undefined ? undefined : { kind: "saved", name: found.name };
  }

  function tickedMarkdown(): MarkdownTarget | undefined {
    if (!current || results === undefined) return undefined;
    return { ticked: [...picked], view: $state.snapshot(results.filter), shown: tickedShown() };
  }

  function tickedShown(): Map<string, number> {
    return new Map((results?.ids ?? []).flatMap((id, index) => (id === undefined || !picked.has(id) ? [] : [[id, index] as const])));
  }

  function listMarkdown(): MarkdownTarget | undefined {
    if (picked.size > 0) return tickedMarkdown();
    if (!current || results === undefined) return undefined;
    const view = $state.snapshot(results.filter);
    return { scope: { view, query: results.query, sort: results.sort }, list: markdownList(view), name: filterName };
  }

  function viewMarkdown(view: ListedView): MarkdownTarget {
    const name =
      view.type === "collection" ? (collectionNames.get(view.id) ?? "") : view.type === "tag" ? view.tag : view.type === "saved" ? (saved.find((search) => search.id === view.id)?.name ?? "") : filterName;
    return { scope: { view, query: "", sort: listSort }, list: markdownList(view), name };
  }

  function openMoreMenu() {
    if (moreButton) moreOpen = true;
  }

  const moreMenu = $derived.by((): MenuItem[] | undefined => {
    const anchor = moreButton;
    if (!moreOpen || anchor === undefined) return undefined;
    const ready = current && results !== undefined;
    const listed = ready && (picked.size > 0 || (results?.matches ?? 0) > 0);
    const building = ready && results?.building === true;
    const blocked = listProblem ? { reason: PROBLEM_FIRST } : {};
    return [
      { label: "Open all", icon: "external-link", ...(picked.size > 0 && { action: "open" as const }), disabled: (!listed && !building) || listProblem, ...blocked, run: openShown },
      { label: "Copy list", icon: "copy", disabled: !listed || listProblem, ...blocked, run: () => openCopyMenu(anchor, listMarkdown, picked.size > 0, picked.size > 0 ? picked.size : results?.matches) },
      { label: "Run rule…", icon: "zap", disabled: (!listed && !building) || ruleRun !== undefined || listProblem, ...blocked, run: () => void openRunMenu(anchor) },
      ...(counts?.linkCheck === true ? [{ label: "Check links now", icon: "link" as const, disabled: !listed || linkRun !== undefined || listProblem, ...blocked, run: () => void checkLinksNow() }] : []),
      { label: "Summary", icon: "chart-no-axes-column", separated: true, disabled: !(results !== undefined && results.library > 0), run: () => (summaryOpen = !summaryOpen) },
    ];
  });

  const moreLabel = $derived.by(() => {
    if (picked.size > 0) return `${filterName} · ${count.format(picked.size)} selected`;
    const shown = results?.matches ?? 0;
    return `${filterName} · ${count.format(shown)} ${shown === 1 ? "bookmark" : "bookmarks"}`;
  });

  const CHECK_NOW_LIMIT = 500;
  let linkRun = $state.raw<{ cancel(): void }>();

  async function checkLinksNow() {
    if (linkRun !== undefined || !current || results === undefined) return;
    const shown = results;
    let ids: string[];
    if (picked.size > 0) ids = shownOrder(pickedIds).slice(0, CHECK_NOW_LIMIT);
    else {
      const read = await idsBetween(shown, 0, Math.min(shown.matches, CHECK_NOW_LIMIT));
      if (read === "stale") {
        announce("The list changed. Try again.");
        return;
      }
      ids = read;
    }
    if (ids.length === 0) return;
    const cut = (picked.size > 0 ? picked.size : shown.matches) > CHECK_NOW_LIMIT ? ` · the first ${count.format(CHECK_NOW_LIMIT)}` : "";
    let canceled = false;
    let progress = { done: 0, total: ids.length };
    const cancel = () => {
      canceled = true;
      run.cancel();
    };
    const show = () => (notice = { text: `Checking links · ${count.format(progress.done)} of ${count.format(progress.total)}${cut}`, button: { label: "Cancel", run: cancel } });
    const run = source.links.check(ids, (done, total) => {
      progress = { done, total };
      if (linkRun !== undefined) show();
    });
    linkRun = run;
    show();
    try {
      await run.done;
    } finally {
      linkRun = undefined;
    }
    notice = { text: canceled ? `Stopped after ${count.format(progress.done)} of ${count.format(progress.total)} links` : `Checked ${count.format(progress.done)} ${progress.done === 1 ? "link" : "links"}` };
  }

  function shownOrder(ids: string[]): string[] {
    const at = new Map((results?.ids ?? []).flatMap((id, index) => (id === undefined ? [] : [[id, index] as const])));
    const place = (id: string) => at.get(id) ?? Number.MAX_SAFE_INTEGER;
    return ids.toSorted((a, b) => place(a) - place(b));
  }

  function appliedText(name: string, result: { changed: number; moved: number; failed: number }): string {
    const changed = `${count.format(result.changed)} ${result.changed === 1 ? "bookmark" : "bookmarks"}`;
    const failed = result.failed === 0 ? "" : ` ${count.format(result.failed)} had ${result.failed === 1 ? "an error and wasn't" : "errors and weren't"} changed.`;
    const moved = result.moved === 0 ? "" : ` ${movedText(result.moved, "past")}.`;
    return result.changed === 0 ? `${name} changed nothing.${failed}` : `${name} changed ${changed}.${moved}${failed}`;
  }

  async function applyRule(rule: string, name: string, tested: TestedRun, job: string): Promise<ApplyResult | undefined> {
    if (ruleRun !== undefined) return undefined;
    const release = source.rules.hold(job);
    ruleRun = rule;
    try {
      const result = await source.rules.apply(rule, tested, job);
      const away = rulesOf?.rule !== rule;
      if (result.status === "applied") showApplied(appliedText(name, result), result.group);
      else if (away && result.status === "changed") announce(`${name} didn't apply: the rule or its bookmarks changed since its test. Nothing changed.`);
      else if (away && result.status === "too-large") announce(`${name} didn't apply: too many changes at once. Nothing changed.`);
      else if (away && result.status === "stopped") announce(result.reason === "canceled" ? `${name} was canceled. Nothing changed.` : `${name} stopped: ${result.message}. Nothing changed.`);
      return result;
    } catch (error) {
      source.report(error);
      if (rulesOf?.rule !== rule) announce(`Couldn't apply ${name}.`);
      return undefined;
    } finally {
      release();
      ruleRun = undefined;
    }
  }

  async function runRule(rule: string, name: string, scope: RunScope, total: number | undefined) {
    if (ruleRun !== undefined) return;
    const job = crypto.randomUUID();
    const release = source.rules.hold(job);
    ruleRun = rule;
    const counted = total === undefined ? "every match once indexing finishes" : `${count.format(total)} ${total === 1 ? "bookmark" : "bookmarks"}`;
    notice = { text: `Running ${name} on ${counted}…` };
    try {
      const result = await source.rules.run(rule, scope, job);
      if (result.status === "applied") {
        showApplied(appliedText(name, result), result.group);
      } else if (result.status === "too-large") {
        announce("Too many changes to apply at once. Nothing changed.");
      } else if (result.status === "changed") {
        announce("The rule changed while it ran. Nothing changed.");
      } else if (result.status === "problem") {
        // With no typed query and no ticks, the problem is the view's own, such as a deleted collection.
        announce("query" in scope && scope.query.trim() === "" ? `${result.problem}. Nothing changed.` : `${PROBLEM_FIRST} Nothing changed.`);
      } else {
        announce(result.reason === "canceled" ? "Canceled. Nothing changed." : `${result.message}. Nothing changed.`);
      }
    } catch (error) {
      source.report(error);
      announce("Couldn't run the rule.");
    } finally {
      release();
      ruleRun = undefined;
    }
  }

  function close() {
    const id = selectedId;
    select(undefined);
    focusList(id);
  }

  async function readerRemoved(id: string) {
    if (readOf?.id !== id) return;
    readOf = undefined;
    unpick();
    selectedId = undefined;
    typing = false;
    navigate("replace");
    await tick();
    focusList(undefined);
  }

  function removed(id: string) {
    if (id !== selectedId) return;
    const focused = document.activeElement;
    select(undefined, "replace");
    if (focused === document.body || pane?.contains(focused)) focusList(undefined);
  }

  /** Best match, and newest saved with no search typed, are the default, which the address leaves out. */
  function chooseSort(next: ListSort) {
    const value = next === "best" || (next === "newest" && query.trim() === "") ? undefined : next;
    if (value === sort) return;
    sort = value;
    navigate(typing ? "replace" : "push");
    typing = true;
    void search(query);
  }

  function offeredSorts(): readonly ListSort[] {
    return query.trim() !== "" ? LIST_SORTS : LIST_SORTS.filter((name) => name !== "best");
  }

  function openSortMenu() {
    if (sortMenu !== undefined) return;
    sortMenu = offeredSorts().map((name) => ({ label: SORT_LABELS[name], key: name, checked: name === shownSort, run: () => chooseSort(name) }));
  }

  const SORT_ACTIONS = { best: "sortBest", newest: "sortNewest", oldest: "sortOldest", changed: "sortChanged", title: "sortTitle", site: "sortSite" } as const satisfies Record<ListSort, KeyAction>;

  function sortActions(): Partial<Record<KeyAction, () => void>> {
    return Object.fromEntries(offeredSorts().flatMap((name) => (name === shownSort ? [] : [[SORT_ACTIONS[name], () => chooseSort(name)]])));
  }

  function typed(text: string) {
    if (staysOnRule()) return;
    if (historyOf !== undefined || rulesOf !== undefined || page !== undefined || readOf !== undefined) {
      historyOf = undefined;
      rulesOf = undefined;
      page = undefined;
      readOf = undefined;
      typing = false;
    }
    query = text;
    navigate(typing ? "replace" : "push");
    typing = true;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void search(text), SEARCH_DELAY_MS);
  }

  function announce(text: string) {
    notice = { text, failed: /^Couldn['’]t /.test(text) };
  }

  function offer(group: string, redo: boolean): NonNullable<ToastNotice["button"]> {
    return { label: redo ? "Redo" : "Undo", action: redo ? "redo" : "undo", run: () => void undo(group, redo) };
  }

  function showDone(done: Done) {
    const text = describe(done.action);
    const unlisted = bulkUnlisted.get(done.group);
    bulkUnlisted.delete(done.group);
    notice = { text: unlisted === undefined ? text : `${toastText(text)} · ${unlistedText(unlisted)}`, button: offer(done.group, false) };
  }

  function unlistedText(unlisted: number): string {
    return `${count.format(unlisted)} not shown`;
  }

  /**
   * Keeps the shortcuts' stacks in step with the group's state: a group that is already in the asked state moves to the
   * stack for that state, and one that reverted nothing or failed keeps its place.
   */
  async function undo(group: string, redo: boolean): Promise<UndoResult | undefined> {
    const [from, to] = redo ? [redoStack, undoStack] : [undoStack, redoStack];
    const held = from.indexOf(group) >= 0 || to.indexOf(group) >= 0;
    undoing.add(group);
    try {
      const result = await source.undo(group, redo);
      const reverted = result.status === "done" && result.group !== null;
      if (reverted || result.status === "already" || result.status === "not-undoable" || result.status === "expired" || result.status === "dropped" || result.status === "missing") {
        for (const stack of [from, to]) if (stack.includes(group)) stack.splice(stack.indexOf(group), 1);
        if ((reverted || result.status === "already") && (held || reverted)) to.push(group);
      }
      if (result.status === "done" && !reverted) stuck.add(group);
      else stuck.delete(group);
      notice = { text: undoText(result, redo), ...(reverted && { button: offer(group, !redo) }) };
      return result;
    } catch (error) {
      source.report(error);
      announce(redo ? "Couldn't redo." : "Couldn't undo.");
      return undefined;
    } finally {
      undoing.delete(group);
    }
  }

  function undoLatest(redo: boolean) {
    const stack = redo ? redoStack : undoStack;
    const group = stack.findLast((item) => !stuck.has(item) && !undoing.has(item));
    if (group === undefined) notice = { text: redo ? "Nothing to redo." : "Nothing to undo." };
    else void undo(group, redo);
  }

  function showSaved(id: string, mode: "push" | "replace") {
    if (staysOnRule()) return;
    sidebarOpen = false;
    historyOf = undefined;
    rulesOf = undefined;
    readOf = undefined;
    filter = { type: "saved", id };
    query = "";
    selectedId = undefined;
    unpick();
    typing = false;
    navigate(mode);
    void search(query);
  }

  const SAVED_PROBLEMS: Record<SavedSearchProblem, string> = {
    invalid: "Names are at most 200 characters, and searches at most 2,000.",
    taken: "Another saved search has this name.",
    missing: "That saved search no longer exists.",
  };

  function openSaveDialog() {
    const typedQuery = query.trim();
    if (savedShown !== undefined) {
      saveDialog = { title: "Save as new", name: "", query: source.syntax.join(savedShown.query, typedQuery), view: savedShown.view };
    } else if (filter.type === "broken") {
      // A saved search can't narrow Broken links, which is this device's alone; it searches All with is:broken instead.
      saveDialog = { title: "Save search", name: "", query: source.syntax.join("is:broken", typedQuery), view: { type: "all" } };
    } else if (filter.type !== "saved") {
      saveDialog = { title: "Save search", name: "", query: typedQuery, view: $state.snapshot(filter) };
    }
  }

  async function submitSave({ text }: { text: string }): Promise<string | undefined> {
    const asked = saveDialog;
    if (asked === undefined) return undefined;
    if (text.trim() === "") return "Enter a name.";
    try {
      // Firefox's messaging can't clone the state proxy.
      const view = $state.snapshot(asked.view);
      const result = await source.saveSearch(text, asked.query, view);
      if (typeof result === "string") return SAVED_PROBLEMS[result];
      saved = [...saved, { id: result.id, name: text.trim(), query: asked.query, view }];
      showSaved(result.id, "push");
      return undefined;
    } catch (error) {
      source.report(error);
      return "Couldn't save the search.";
    }
  }

  /** The search field empties only if the user didn't type on or leave it meanwhile. */
  async function updateSaved() {
    const shown = savedShown;
    if (shown === undefined) return;
    const typed = query;
    const joined = source.syntax.join(shown.query, typed.trim());
    try {
      const problem = await source.updateSearch(shown.id, { query: joined });
      if (problem !== undefined) {
        announce(SAVED_PROBLEMS[problem]);
        return;
      }
      saved = saved.map((search) => (search.id === shown.id ? { ...search, query: joined } : search));
      if (savedShown?.id !== shown.id || !listShown) return;
      if (query !== typed) {
        void search(query);
        return;
      }
      showSaved(shown.id, "replace");
      searchField?.focus();
    } catch (error) {
      source.report(error);
      announce("Couldn't update the saved search.");
    }
  }

  async function moveSavedToAll() {
    const shown = savedShown;
    if (shown === undefined) return;
    try {
      const problem = await source.updateSearch(shown.id, { view: { type: "all" } });
      if (problem !== undefined) {
        announce(SAVED_PROBLEMS[problem]);
        return;
      }
      saved = saved.map((search) => (search.id === shown.id ? { ...search, view: { type: "all" } } : search));
      void search(query);
    } catch (error) {
      source.report(error);
      announce("Couldn't update the saved search.");
    }
  }

  function flaggedFilter(text: string): boolean {
    const reported = current ? results?.problems : undefined;
    if (reported === undefined || reported.length === 0) return false;
    return source.syntax.problems(text, collections).some((problem) => reported.includes(problem));
  }

  function problemParts(problem: string): { key?: string; text: string } {
    const sentence = /[.!?]$/u.test(problem) ? problem : `${problem}.`;
    const filter = /^(-?[a-z]+:) (expects .*)$/u.exec(sentence);
    return filter === null ? { text: sentence } : { key: filter[1] as string, text: ` ${filter[2] as string} Ignored for now.` };
  }

  function addFilter(key: string, value: string) {
    typing = false;
    const term = source.syntax.term(key, value);
    typed(query.trim() === "" ? term : source.syntax.join(query, term));
    typing = false;
  }

  function activeRow(): string | undefined {
    const cell = list?.querySelector("[role=grid]")?.getAttribute("aria-activedescendant");
    return cell?.startsWith("cell-") ? cell.slice("cell-".length) : undefined;
  }

  /** The one bookmark a key acts on. While the list has focus, its active row wins over the selected one, since the focus ring marks it. */
  function keyTarget(): string | undefined {
    if (readOf !== undefined) return readOf.id;
    if (!listShown || picked.size > 0) return undefined;
    if (replaced) return selectedId;
    if (document.activeElement?.closest("[role=grid]")) return activeRow() ?? selectedId;
    return selectedId ?? activeRow();
  }

  function keyTargets(): string[] {
    if (listShown && picked.size > 0) return current ? [...picked] : [];
    const one = keyTarget();
    return one === undefined ? [] : [one];
  }

  function step(by: number) {
    if (!grid || results === undefined) return;
    const from = replaced ? selectedId : (activeRow() ?? selectedId);
    const index = from === undefined ? -1 : results.ids.indexOf(from);
    const id = results.ids[index < 0 ? 0 : Math.min(results.ids.length - 1, Math.max(0, index + by))];
    if (id === undefined) return;
    grid.focus(id);
    if (selectedId !== undefined && picked.size === 0 && id !== selectedId) select(id, "replace");
  }

  function stepView(by: number) {
    const items = [...(sidebar?.querySelectorAll<HTMLElement>("[role=treeitem]") ?? [])];
    const at = items.findIndex((item) => item.getAttribute("aria-selected") === "true");
    items[at < 0 ? 0 : at + by]?.click();
  }

  function escape(event: KeyboardEvent | undefined): boolean {
    const inSearch = event !== undefined && event.target === searchField;
    if (sidebarOpen) {
      sidebarOpen = false;
      drawerReturn = "toggle";
    } else if (copyAsk !== undefined && !inSearch) {
      closeCopy();
    } else if (readOf !== undefined && !inSearch) {
      void closeReader();
    } else if (historyBack) {
      void backToBookmark();
    } else if (page === "removed" && removedTicks > 0 && !inSearch) {
      clearRemoved();
    } else if (!listShown || inSearch) {
      return false;
    } else if (picked.size > 0) {
      clearPicked();
    } else if (selectedId !== undefined) {
      close();
    } else {
      return false;
    }
    return true;
  }

  async function archiveOne(id: string) {
    try {
      const row = rows.get(id) ?? (await source.bookmarks([id]))[0];
      if (!row) return;
      const result = await source.edits.update(id, { archived: !row.archived });
      if (result.status === "saved") updated(result.bookmark);
    } catch (error) {
      source.report(error);
      announce("Couldn't archive the bookmarks.");
    }
  }

  async function archiveKeys(ids: string[]) {
    try {
      const [id] = ids;
      if (ids.length === 1 && picked.size === 0 && id !== undefined) {
        await archiveOne(id);
        return;
      }
      const view = $state.snapshot(filter);
      const { archived, bookmarks } = await source.summary(ids, view, "");
      const unarchive = bookmarks > 0 && archived === bookmarks;
      if ((await source.bulk(ids, { type: unarchive ? "unarchive" : "archive" }, view)) === 0) announce(bookmarks === 0 ? goneText(ids.length) : unarchive ? "Already unarchived" : "Already archived");
    } catch (error) {
      source.report(error);
      announce("Couldn't archive the bookmarks.");
    }
  }

  async function starKeys(ids: string[]) {
    try {
      const [id] = ids;
      if (ids.length === 1 && picked.size === 0 && id !== undefined) {
        const row = rows.get(id) ?? (await source.bookmarks([id]))[0];
        if (row) await setStarred(id, !row.starred);
        return;
      }
      const view = $state.snapshot(filter);
      const { starred, bookmarks } = await source.summary(ids, view, "");
      const unstar = bookmarks > 0 && starred === bookmarks;
      if ((await source.bulk(ids, { type: unstar ? "unstar" : "star" }, view)) === 0) announce(bookmarks === 0 ? goneText(ids.length) : unstar ? "Already unstarred" : "Already starred");
    } catch (error) {
      source.report(error);
      announce("Couldn't star the bookmarks.");
    }
  }

  async function removeKeys(ids: string[]) {
    const focused = list?.contains(document.activeElement) === true || pane?.contains(document.activeElement) === true || document.activeElement === document.body;
    if (picked.size > 1) {
      confirmRemove(focused ? () => focusList(undefined) : undefined);
      return;
    }
    const [id] = ids;
    if (picked.size === 0 && id !== undefined) {
      await removeOne(id);
      return;
    }
    try {
      if ((await source.bulk(ids, { type: "remove" }, $state.snapshot(filter))) === 0) announce(goneText(ids.length));
      grid?.leave(ids);
      if (focused) focusList(undefined);
    } catch (error) {
      source.report(error);
      announce("Couldn't remove the bookmark.");
    }
  }

  async function removeOne(id: string) {
    const focused = list?.contains(document.activeElement) === true || pane?.contains(document.activeElement) === true || document.activeElement === document.body;
    try {
      await source.edits.remove(id);
      removed(id);
      picked.delete(id);
      grid?.leave([id]);
      if (focused) focusList(undefined);
    } catch (error) {
      source.report(error);
      announce("Couldn't remove the bookmark.");
    }
  }

  function rowVerb(id: string, verb: RowVerb, anchor: HTMLElement) {
    const row = rows.get(id);
    if (!row) return;
    switch (verb) {
      case "open":
        openAddress(id, true);
        break;
      case "star":
        void setStarred(id, !row.starred);
        break;
      case "file":
        void focusField("tags", id);
        break;
      case "copy":
        void markdown({ id }, "copy");
        break;
      case "copyOptions":
        void markdown({ id }, "options");
        break;
      case "archive":
        void archiveOne(id);
        break;
      case "more":
        openRowMenu(row, anchor);
        break;
    }
  }

  function openRowMenu(row: BookmarkRow, anchor: HTMLElement) {
    if (rowMenu !== undefined) return;
    const { id } = row;
    const keyed = <T extends KeyAction>(action: T) => (picked.size > 0 ? {} : { action });
    rowMenu = {
      anchor,
      label: row.title || row.address,
      items: [
        { label: "Read", icon: "book-open", ...keyed("read"), run: () => openReader(id) },
        { label: "Edit title", icon: "text-cursor-input", ...keyed("rename"), run: () => void focusField("rename", id) },
        { label: "Copy address", icon: "link", ...keyed("copy"), run: () => void copyKeys([id]) },
        { label: "Run rule…", icon: "zap", disabled: ruleRun !== undefined, run: () => void openRunMenu(anchor, id) },
        {
          label: "History",
          icon: "history",
          href: location.pathname + viewSearch({ history: { bookmark: id } }),
          run: (event) => (event === undefined ? openHistory(id) : followLink(event, () => openHistory(id))),
        },
        { label: "Remove", icon: "trash-2", ...keyed("remove"), danger: true, separated: true, run: () => void removeOne(id) },
      ],
    };
  }

  function confirmRemove(closed?: () => void) {
    removeAsk = { closed };
  }

  function closeRemove() {
    const closed = removeAsk?.closed;
    removeAsk = undefined;
    if (closed !== undefined) void tick().then(closed);
  }

  async function removePicked(): Promise<string | undefined> {
    if (!current) return "Wait for the list to load, then try again.";
    const ids = [...picked];
    const removed = await selection.run({ type: "remove" }, goneText(ids.length), "Couldn't remove the bookmarks.");
    if (removed) grid?.leave(ids);
    return removed ? undefined : "Couldn't remove the bookmarks.";
  }

  function starPicked() {
    const unstar = selection.allStarred;
    void selection.run({ type: unstar ? "unstar" : "star" }, unstar ? "Already unstarred" : "Already starred", unstar ? "Couldn't unstar the bookmarks." : "Couldn't star the bookmarks.");
  }

  function archivePicked() {
    const unarchive = selection.allArchived;
    void selection.run({ type: unarchive ? "unarchive" : "archive" }, unarchive ? "Already unarchived" : "Already archived", unarchive ? "Couldn't unarchive the bookmarks." : "Couldn't archive the bookmarks.");
  }

  function tagPicked(tag: string, on: boolean): Promise<boolean> {
    return on
      ? selection.run({ type: "addTag", tag }, `Already tagged ${tag}`, "Couldn't add the tag.")
      : selection.run({ type: "removeTag", tag }, `None of them have ${tag}`, "Couldn't remove the tag.");
  }

  function filePicked(id: string, on: boolean): Promise<boolean> {
    const name = collectionNames.get(id) ?? "the collection";
    return on
      ? selection.run({ type: "addToCollection", collection: id }, `Already in ${name}`, "Couldn't add to the collection.")
      : selection.run({ type: "removeFromCollection", collection: id }, `None of them are in ${name}`, "Couldn't remove from the collection.");
  }

  async function createForPicker(name: string): Promise<{ id: string } | { problem: string }> {
    try {
      const result = await source.createCollection(name, null);
      return typeof result === "string" ? { problem: COLLECTION_PROBLEMS[result] } : result;
    } catch (error) {
      source.report(error);
      return { problem: "Couldn't save the change." };
    }
  }

  function openSelectionPicker(anchor: HTMLElement, first: "tags" | "collections") {
    if (selectionPicker?.anchor === anchor) return;
    selectionPickerRect = undefined;
    selectionPicker = { anchor, first };
  }

  function openPicked() {
    if (!current) {
      announce("Wait for the list to load, then try again.");
      return;
    }
    void openAll(tickedScope($state.snapshot(filter)), selection.unlisted);
  }

  function copyPickedAddresses() {
    if (!current) {
      announce("Wait for the list to load, then try again.");
      return;
    }
    void copyKeys(shownOrder(pickedIds));
  }

  async function copyKeys(ids: string[]) {
    try {
      const known = ids.map((id) => rows.get(id));
      const found = known.every((row) => row) ? known : await source.bookmarks(ids);
      const addresses = found.flatMap((row) => (row ? [row.address] : []));
      if (addresses.length === 0) return;
      await navigator.clipboard.writeText(addresses.join("\n"));
      announce(addresses.length === 1 ? "Copied the address." : `Copied ${count.format(addresses.length)} addresses.`);
    } catch (error) {
      source.report(error);
      announce("Couldn't copy the address.");
    }
  }

  async function focusField(field: "tags" | "collections" | "notes" | "rename", bookmark?: string) {
    if (picked.size > 0 && bookmark === undefined) {
      if (field === "tags" || field === "collections") selectionBar?.file(field);
      return;
    }
    const target = bookmark ?? keyTarget();
    if (target === undefined) return;
    if (target !== selectedId || picked.size > 0) select(target);
    await focusWhenShown(() => {
      if (detailPane === undefined || detailPane.showing() !== target) return null;
      if (field === "notes") return document.getElementById("bookmark-notes");
      if (field === "rename") void detailPane.editTitle();
      else detailPane.file(field);
      return undefined;
    });
  }

  async function setSingleKeys(on: boolean) {
    keyboard.singleKeys = on;
    try {
      await source.settings.set("singleKeys", on ? "on" : "off");
    } catch (error) {
      source.report(error);
      announce("Couldn't save the setting.");
    }
  }

  async function setReaderFont(font: ReaderFont) {
    readerFont = font;
    try {
      await source.settings.set("readerFont", font);
    } catch (error) {
      source.report(error);
    }
  }

  function discardedTitle(id: string, text: string) {
    notice = { text: "Discarded the title edit", button: { label: "Restore", run: () => void restoreTitle(id, text) } };
  }

  async function restoreTitle(id: string, text: string) {
    notice = undefined;
    if (id !== selectedId || picked.size > 0) select(id);
    await focusWhenShown(() => {
      if (detailPane === undefined || detailPane.showing() !== id) return null;
      void detailPane.restoreTitle(text);
      return undefined;
    });
  }

  /** Waits up to 30 frames while `find` returns null; `undefined` means it acted itself. */
  async function focusWhenShown(find: () => HTMLElement | null | undefined) {
    for (let frame = 0; frame < 30; frame++) {
      await tick();
      const element = find();
      if (element === undefined) return;
      if (element) {
        element.focus();
        return;
      }
      await new Promise((done) => requestAnimationFrame(done));
    }
  }

  function openAddress(id: string, active: boolean) {
    const row = rows.get(id);
    if (row) source.openTab(row.address, active).catch(source.report);
  }

  /** Returns false to leave the key to the page. */
  type KeyRun = (event?: KeyboardEvent) => unknown;

  function keyActions(): Partial<Record<KeyAction, KeyRun>> {
    const target = keyTarget();
    const targets = keyTargets();
    const ticking = listShown && picked.size > 0;
    const keyed = (): MarkdownTarget | undefined => (ticking ? tickedMarkdown() : target === undefined ? undefined : { id: target });
    const chosen = (): MarkdownTarget | undefined =>
      ticking ? tickedMarkdown() : readOf !== undefined ? { id: readOf.id } : !listShown ? undefined : selectedId !== undefined ? { id: selectedId } : results !== undefined && results.matches > 0 ? listMarkdown() : undefined;
    const chosenReady = ticking ? current && results !== undefined : readOf !== undefined || (listShown && (selectedId !== undefined || (results !== undefined && results.matches > 0 && current)));
    const listing = listShown && grid !== null && results !== undefined && results.matches > 0;
    const whole = listShown && !listHidden;
    const loaded = target !== undefined && rows.get(target);
    const actions: Partial<Record<KeyAction, KeyRun>> = {
      goAll: () => chooseFilter({ type: "all" }),
      goStarred: () => chooseFilter({ type: "starred" }),
      goUnfiled: () => chooseFilter({ type: "unfiled" }),
      goArchived: () => chooseFilter({ type: "archived" }),
      goHistory: () => openHistory(undefined),
      goRules: () => openRules(undefined),
      goTransfer: () => void openSettings("import-export", true),
      goSettings: () => openPage("settings"),
      goRemoved: () => openPage("removed"),
      goCollection: () => openPalette("collection"),
      goTag: () => openPalette("tag"),
      goSaved: () => openPalette("saved"),
      ...(readOf === undefined && { previousView: () => stepView(-1), nextView: () => stepView(1) }),
      undo: () => undoLatest(false),
      redo: () => undoLatest(true),
      ...(searchField && {
        search: () => searchBox?.selectAll(),
      }),
      help: openShortcuts,
      palette: () => openPalette(undefined),
      saveTabs: () => void openTabsDialog(),
      ...((sidebarOpen || copyAsk !== undefined || readOf !== undefined || historyBack || (listShown && (picked.size > 0 || selectedId !== undefined)) || (page === "removed" && removedTicks > 0)) && { close: escape }),
      ...(page === "settings" && !sidebarOpen && { close: leaveSettings }),
      ...((readOf !== undefined || (listShown && selectedId !== undefined)) && { back: () => (readOf !== undefined ? void closeReader() : close()) }),
      ...(listing && {
        next: () => step(1),
        previous: () => step(-1),
        ...(!listHidden && { selectAll: () => void selectAll() }),
      }),
      ...(listShown && picked.size > 0 && { selectNone: clearPicked }),
      ...(page === "removed" &&
        removedPane !== undefined && {
          next: () => removedPane?.step(1),
          previous: () => removedPane?.step(-1),
          tick: () => removedPane?.tickFocused() ?? false,
          selectAll: () => removedPane?.tickAll(),
          ...(removedTicks > 0 && { selectNone: clearRemoved }),
        }),
      ...(listShown && current && (replaced ? selectedId : (activeRow() ?? selectedId)) !== undefined && { tick: () => (replaced ? tickShown() : toggle((activeRow() ?? selectedId) as string)) }),
      ...(whole && !showsFirstRun && results !== undefined && { layout: () => chooseLayout(layout === "list" ? "cards" : "list") }),
      ...(whole && current && results !== undefined && ruleRun === undefined && (picked.size > 0 || results.matches > 0 || results.building) && { runRule: () => (listProblem ? announce(PROBLEM_FIRST) : openPalette("rule")) }),
      ...(whole && current && results !== undefined && (picked.size > 0 || results.matches > 0 || results.building) && { openAll: () => (listProblem ? announce(PROBLEM_FIRST) : openShown()) }),
      ...(whole && !showsFirstRun && results !== undefined && sortActions()),
      ...(loaded && { open: () => openAddress(target as string, true), openBackground: () => openAddress(target as string, false) }),
      ...(listShown && current && picked.size > 0 && { open: openShown }),
      ...(chosenReady &&
        Object.fromEntries(
          ([["copyMarkdown", "copy"], ["copyMarkdownOptions", "options"], ["downloadMarkdown", "download"]] as const).map(([action, mode]) => [
            action,
            (event?: KeyboardEvent) => {
              const copied = event === undefined ? chosen() : keyed();
              if (copied === undefined) return false;
              if ("scope" in copied && listProblem) announce(PROBLEM_FIRST);
              else void markdown(copied, mode);
              return true;
            },
          ]),
        )),
      ...(targets.length > 0 && { copy: () => void copyKeys(targets), star: () => void starKeys(targets), archive: () => void archiveKeys(targets) }),
      ...(listShown && targets.length > 0 && { remove: () => void removeKeys(targets), tags: () => void focusField("tags"), collections: () => void focusField("collections") }),
      ...(listShown && target !== undefined && { notes: () => void focusField("notes"), rename: () => void focusField("rename"), read: () => openReader(target) }),
      ...(readOf !== undefined &&
        readerPane !== undefined && {
          tags: () => readerPane?.file("tags"),
          collections: () => readerPane?.file("collections"),
          notes: () => readerPane?.editNote(),
          nextMatch: () => readerPane?.step(1),
          previousMatch: () => readerPane?.step(-1),
          ...(readerFont !== "sans" && { readerSans: () => void setReaderFont("sans") }),
          ...(readerFont !== "serif" && { readerSerif: () => void setReaderFont("serif") }),
        }),
    };
    for (const action of Object.keys(ACTIONS) as KeyAction[]) {
      const added = keyboard.added(action);
      if (added && !(action === "close" && sidebarOpen)) actions[action] = added;
    }
    return actions;
  }

  function keyContext(): Dispatch["context"] {
    return readOf !== undefined ? "reader" : rulesOf !== undefined ? (rulesOf.rule === undefined ? "rules" : "editor") : listShown ? "list" : historyOf !== undefined ? "history" : page === "tags" ? "tags" : page === "removed" ? "removed" : "view";
  }

  function onWindowKeydown(event: KeyboardEvent) {
    dispatcher.handle(event, {
      context: keyContext(),
      singleKeys: keyboard.singleKeys,
      run: (action, event) => {
        const run = keyActions()[action];
        return run !== undefined && run(event) !== false;
      },
    });
  }

  function pressTarget(): Element | null {
    const active = document.activeElement;
    if (active !== null && footerElement?.contains(active)) return focusTarget?.isConnected ? focusTarget : null;
    return active;
  }

  function surfaceKeys(): { keys: string; label: string }[] | undefined {
    if (dragging) return [...SURFACE_KEYS.drag];
    if (palette !== undefined || document.querySelector("[role=menu]") !== null) return [...SURFACE_KEYS.menu];
    if (shortcutsOpen) return [...SURFACE_KEYS.sheet];
    if (document.querySelector("[data-surface=picker]") !== null) return [...SURFACE_KEYS.picker];
    if (document.querySelector("dialog[open][data-surface=recipes]") !== null) return [...SURFACE_KEYS.recipes];
    const dialog = document.querySelector("dialog[open]");
    if (dialog === null) return undefined;
    const submit = dialog.querySelector<HTMLButtonElement>("button[type=submit]:not(:disabled)")?.textContent?.trim();
    return submit ? [{ keys: "Enter", label: submit }, ...SURFACE_KEYS.dialog.filter((key) => key.label !== undefined)] : [...SURFACE_KEYS.sheet];
  }

  function footerContext(target: Element | null): FooterContext {
    if (copyAsk !== undefined && target?.closest(".copy") != null && pane?.contains(target)) return copyAsk.primary === "download" ? "copyDownload" : "copy";
    if (readOf !== undefined) return "reader";
    if (rulesOf !== undefined) return rulesOf.rule === undefined ? "rules" : "editor";
    if (historyOf !== undefined) return "history";
    if (page === "settings") return "settings";
    if (page === "tags") return "tags";
    if (page === "removed") return "removed";
    if (page !== undefined) return "view";
    if (target !== null && target === searchField) return "search";
    if (showsFirstRun) return "firstRun";
    if (picked.size > 0) return "selection";
    if (selectedId !== undefined) return "bookmark";
    return "list";
  }

  function removedEnter(target: Element | null): string | undefined {
    if (!(target instanceof HTMLElement) || target.getAttribute("role") !== "row" || target.closest("[role=grid][aria-label='Removed bookmarks']") === null) return undefined;
    if (removedAgain) return "Select again";
    return target.querySelector<HTMLButtonElement>("button.restore")?.disabled === false ? "Restore" : undefined;
  }

  /** Whether pressing `binding`'s keys on `target` runs its action; must agree with `onWindowKeydown` and the owners. */
  function footerWorks(binding: Binding, target: Element | null, context: Dispatch["context"], actions: Partial<Record<KeyAction, KeyRun>>): boolean {
    if (binding.owner === "grid") return dispatcher.usable(binding, target, { context, singleKeys: true }) && target?.closest("[role=grid]") != null && list?.contains(target) === true && activeRow() !== undefined;
    if (binding.owner === "search") return target !== null && target === searchField;
    if (binding.owner !== undefined) return false;
    return dispatcher.usable(binding, target, { context, singleKeys: keyboard.singleKeys }) && actions[binding.action] !== undefined;
  }

  const footer = $derived.by(() => {
    void footerPulse;
    void keyboard.changes;
    // Removed's rows say whether Enter restores them once a restore ends.
    void removedRestoring;
    void removedAgain;
    const surface = surfaceKeys();
    if (surface !== undefined) return { left: [], right: [], surface, modals: document.querySelectorAll("dialog:modal").length };
    const target = pressTarget();
    const context = keyContext();
    const actions = keyActions();
    const works = (binding: Binding) => footerWorks(binding, target, context, actions);
    if (target === searchField && document.getElementById("search-suggestions") !== null) {
      return { left: [], right: footerKeys(FOOTERS.search.right, works), surface: [...SURFACE_KEYS.suggestions], modals: 0 };
    }
    const shownContext = footerContext(target);
    const { left, right } = FOOTERS[shownContext];
    // The Copy preview's D is a single-key shortcut, which the setting turns off.
    const shown = (entry: (typeof left)[number]) => keyboard.singleKeys || !("keys" in entry) || entry.keys !== "d";
    let entries = left.filter(shown);
    if (shownContext === "bookmark" && activeRow() !== selectedId) entries = [{ action: "details", label: "Details" }, ...entries];
    if (shownContext === "firstRun" && !(target instanceof HTMLElement && target.closest(".first-run") !== null && target.matches("button.primary"))) {
      entries = entries.filter((entry) => !("keys" in entry && entry.keys === "Enter"));
    }
    if (shownContext === "removed") {
      const enter = removedEnter(target);
      entries = entries.flatMap((entry) => ("keys" in entry && entry.keys === "Enter" ? (enter === undefined ? [] : [{ ...entry, label: enter }]) : [entry]));
    }
    return { left: footerKeys(entries, works), right: footerKeys(right, works), surface: undefined, modals: 0 };
  });

  function pressKeys(keys: string) {
    const target = pressTarget();
    if (target instanceof HTMLElement) target.focus();
    else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const at = target ?? document.body;
    for (const init of keyEvents(keys, keyboard.mac)) {
      // The browser clicks nothing for a dispatched Enter, so this does.
      const event = new KeyboardEvent("keydown", init);
      if (at.dispatchEvent(event) && keys === "Enter" && at instanceof HTMLElement && at.matches("button, a[href]")) at.click();
    }
    footerPulse++;
  }

  function onFocusIn(event: FocusEvent) {
    if (event.target instanceof Element && !footerElement?.contains(event.target)) focusTarget = event.target;
    footerPulse++;
    // Focus given to the closed drawer, as the sidebar gives it back after its dialogs, goes to what shows.
    if (narrow && !sidebarOpen && event.target instanceof Node && sidebar?.contains(event.target)) void focusShown("view");
  }

  type Aim = { ticks: string[] } | { id: string };

  function aim(): Aim | undefined {
    const ids = keyTargets();
    if (listShown && picked.size > 0) return ids.length > 0 ? { ticks: ids } : undefined;
    return ids[0] === undefined ? undefined : { id: ids[0] };
  }

  function sameAim(a: Aim | undefined, b: Aim | undefined): boolean {
    if (a === undefined || b === undefined) return a === b;
    if ("id" in a) return "id" in b && a.id === b.id;
    if (!("ticks" in b) || a.ticks.length !== b.ticks.length) return false;
    const ticks = new Set(a.ticks);
    return b.ticks.every((id) => ticks.has(id));
  }

  const PALETTE_ICONS: Partial<Record<KeyAction, IconName>> = {
    open: "external-link",
    openBackground: "external-link",
    star: "star",
    tags: "tag",
    collections: "folder",
    archive: "archive",
    read: "book-open",
    notes: "pencil",
    rename: "text-cursor-input",
    copy: "link",
    runRule: "zap",
    remove: "trash-2",
    selectNone: "square-x",
    copyMarkdown: "copy",
    copyMarkdownOptions: "sliders-horizontal",
    downloadMarkdown: "download",
    selectAll: "list-checks",
    goAll: "library",
    goStarred: "star",
    goUnfiled: "inbox",
    goArchived: "archive",
    goRemoved: "trash-2",
    goCollection: "folder",
    goTag: "hash",
    goSaved: "search",
    sort: "arrow-up-down",
    help: "keyboard",
    goRules: "zap",
    goHistory: "history",
    goSettings: "settings",
    goTransfer: "file-up",
    saveTabs: "plus",
    search: "search",
    undo: "undo-2",
    redo: "redo-2",
    openAll: "external-link",
    newRule: "plus",
    testRule: "play",
  };

  function openPalette(start: string | undefined) {
    if (palette !== undefined) return;
    dispatcher.cancel();
    const actions = keyActions();
    const target = aim();
    const ticked = target !== undefined && "ticks" in target ? target.ticks.length : 0;
    const row = target !== undefined && "id" in target ? rows.get(target.id) : undefined;
    const title = row ? row.title || row.address : "This bookmark";
    const unlisted = ticked > 0 ? selection.unlisted : 0;
    const unlistedPart = unlisted > 0 ? ` · ${unlistedText(unlisted)}` : "";
    const ticksName = `${count.format(ticked)} selected${unlistedPart}`;
    const context: PaletteContext | undefined =
      target === undefined ? undefined : "id" in target ? { text: title, site: row && URL.canParse(row.address) ? new URL(row.address).hostname.replace(/^www\./u, "") : title } : { text: ticksName };

    const onTarget = (run: () => unknown) => () => {
      if (sameAim(target, aim())) void run();
      else announce(target !== undefined && "ticks" in target ? "Nothing ran. The selection changed." : "Nothing ran. The bookmark in focus changed.");
    };
    const onList = (run: () => unknown) => () => {
      if (picked.size > 0) announce("Nothing ran. The selection changed.");
      else if (listProblem) announce(PROBLEM_FIRST);
      else void run();
    };
    const keyed = (action: KeyAction) => ({ keys: keyboard.keys(action), icon: PALETTE_ICONS[action] });
    const changing = (action: KeyAction): Partial<PaletteItem> => {
      const flag = PALETTE_CHANGES[action];
      return flag === undefined ? {} : { [flag]: true };
    };
    const command = (action: KeyAction, run: () => unknown, more: Partial<PaletteItem> = {}): PaletteItem => ({ key: action, label: ACTIONS[action].label, ...keyed(action), ...changing(action), run: () => void run(), ...more });

    const leaving: Partial<PaletteItem> = leavingDrops() ? { leaves: true } : {};
    const ruleBusy = ruleRun !== undefined;
    const ruleWait = "Wait for the rule that's running to finish.";
    const ruleItems = (scope: () => Promise<{ scope: RunScope; total: number | undefined } | undefined>, guard: (run: () => unknown) => () => void) => async (): Promise<PaletteItem[]> => {
      const [run, { rules }] = await Promise.all([scope(), source.rules.list()]);
      if (run === undefined) return [];
      return rules.map((rule) => ({
        key: rule.id,
        label: rule.name,
        icon: "zap",
        danger: true,
        count: rule.permissions.includes("network") ? "Network" : undefined,
        run: guard(() => (ruleRun !== undefined ? announce(ruleWait) : void runRule(rule.id, rule.name, run.scope, run.total))),
      }));
    };
    const listing = listShown && !listHidden && current && results !== undefined && picked.size === 0 && (results.matches > 0 || results.building);
    const listScope = !results?.building ? `${count.format(results?.matches ?? 0)} in ${filterName}` : "every match once indexing finishes";
    const joinRules = (scope: string) => ({
      section: "rules",
      items: (loaded: PaletteItem[]) =>
        loaded.flatMap((item): PaletteItem[] => [
          { ...item, key: `run:${item.key}`, label: `Run “${item.label}”`, detail: scope },
          { key: `edit:${item.key}`, label: `Edit “${item.label}”`, icon: "pencil", run: () => openRules(item.key) },
        ]),
    });
    const modes: Record<string, PaletteMode> = {
      collection: {
        title: "Go to collection",
        heading: "Collections",
        joins: { section: "goto" },
        live: true,
        items: () => {
          const collectionCount = new Map(counts?.collections ?? []);
          return treeOrder(collections).map(({ collection, path }) => ({
            key: `c:${collection.id}`,
            label: collection.name,
            ...(path.length > 1 && { detail: `in ${path.slice(0, -1).join(" / ")}` }),
            icon: "folder",
            count: count.format(collectionCount.get(collection.id) ?? 0),
            run: () => chooseFilter({ type: "collection", id: collection.id }),
          }));
        },
      },
      tag: {
        title: "Go to tag",
        heading: "Tags",
        joins: { section: "goto" },
        live: true,
        items: () => (counts?.tags ?? []).map(([tag, shown]) => ({ key: `t:${tag}`, label: tag, icon: "hash", count: count.format(shown), run: () => chooseFilter({ type: "tag", tag }) })),
      },
      saved: {
        title: "Go to saved search",
        heading: "Saved searches",
        joins: { section: "goto" },
        live: true,
        items: () => saved.map((search) => ({ key: `s:${search.id}`, label: search.name, icon: "search", run: () => chooseFilter({ type: "saved", id: search.id }) })),
      },
      sort: {
        title: "Sort",
        heading: "Sort",
        items: () => offeredSorts().map((name) => ({ key: `sort:${name}`, label: SORT_LABELS[name], icon: name === shownSort ? "check" : undefined, detail: name === shownSort ? "Current" : undefined, run: () => chooseSort(name) })),
      },
    };
    if (target !== undefined && actions.copy !== undefined) {
      const one = "id" in target ? target.id : undefined;
      const scope = one === undefined ? "on the selection" : "on this bookmark";
      modes.rule = {
        title: one === undefined ? `Run rule · ${count.format(ticked)} selected` : "Run rule · this bookmark",
        heading: "Rules",
        joins: joinRules(scope),
        items: ruleItems(async () => (one === undefined ? runScope() : { scope: { view: $state.snapshot(filter), ids: [one] }, total: 1 }), onTarget),
      };
    }
    if (listing) {
      modes.listRule = {
        title: results?.building ? "Run rule · every match once indexing finishes" : `Run rule · ${listScope}`,
        heading: "Rules",
        ...(modes.rule === undefined && { joins: joinRules(`on ${listScope}`) }),
        items: ruleItems(runScope, onList),
      };
    }

    const targetItems: PaletteItem[] = [];
    const targetTyped: PaletteItem[] = [];
    if (target !== undefined) {
      const starred = ticked > 0 ? selection.allStarred : row?.starred === true;
      const archived = ticked > 0 ? selection.allArchived : row?.archived === true;
      const labels: Partial<Record<KeyAction, Partial<PaletteItem>>> = {
        open: ticked > 0 ? { label: "Open all", danger: true } : {},
        star: { label: starred ? "Unstar" : "Star" },
        archive: { label: archived ? "Unarchive" : "Archive", icon: archived ? "archive-restore" : "archive" },
        remove: { label: ticked > 1 ? `Remove ${count.format(ticked)} bookmarks…` : "Remove" },
        copy: ticked > 0 ? { label: "Copy addresses" } : {},
      };
      for (const [list, into] of [
        [PALETTE.target.shown, targetItems],
        [PALETTE.target.typed, targetTyped],
      ] as const) {
        for (const action of list) {
          if (action === "runRule") {
            if (modes.rule !== undefined) into.push({ key: action, label: "Run rule…", icon: "zap", ...(ruleBusy ? { detail: "A rule is running", run: () => announce(ruleWait) } : { mode: "rule" }) });
            continue;
          }
          if (action === "selectNone" && ticked === 0) continue;
          const run = actions[action];
          if (run !== undefined) into.push(command(action, onTarget(run), labels[action]));
        }
      }
    }
    const markdownItems: PaletteItem[] =
      target === undefined || actions.copyMarkdown === undefined
        ? []
        : PALETTE.markdown.shown.map((action) => {
            const mode = action === "copyMarkdown" ? "copy" : action === "copyMarkdownOptions" ? "options" : "download";
            return command(action, onTarget(() => markdown("id" in target ? { id: target.id } : tickedMarkdown(), mode)));
          });

    const select: PaletteItem[] = [];
    if (actions.selectAll !== undefined && listShown) select.push(command("selectAll", actions.selectAll, { label: selectAllLabel() }));
    else if (actions.selectAll !== undefined) select.push(command("selectAll", actions.selectAll));

    const goto = (list: readonly KeyAction[]) =>
      list.flatMap((action): PaletteItem[] => {
        const run = actions[action];
        if (run === undefined) return [];
        const shownCount = viewCount(action);
        const listed = { goCollection: "collection", goTag: "tag", goSaved: "saved" }[action as string];
        return [command(action, run, { ...leaving, ...(shownCount !== undefined && { count: count.format(shownCount) }), ...(action === "goArchived" && { words: "Archived" }), ...(listed !== undefined && { mode: listed, run: undefined }) })];
      });
    const types = TYPE_ORDER.map((type): PaletteItem => {
      const { many, icon } = TYPES[type];
      return { ...searchItem(`type:${type}`), key: `type:${type}`, label: `${many[0]?.toUpperCase() ?? ""}${many.slice(1)}`, icon, detail: `type:${type}`, words: `type:${type}` };
    });

    const view: PaletteItem[] = [];
    if (actions.layout !== undefined) view.push(command("layout", actions.layout, { label: layout === "list" ? "Cards" : "List", icon: layout === "list" ? "layout-grid" : "list" }));
    if (listShown && !listHidden && !showsFirstRun && results !== undefined) view.push({ key: "sort", label: "Sort…", icon: "arrow-up-down", detail: SORT_LABELS[shownSort], mode: "sort" });
    for (const action of ["readerSans", "readerSerif"] as const) if (actions[action] !== undefined) view.push(command(action, actions[action]));

    const tools = (list: readonly KeyAction[]) =>
      list.flatMap((action): PaletteItem[] => {
        const run = actions[action];
        return run === undefined ? [] : [command(action, run, LEAVES.has(action) ? leaving : {})];
      });
    const toolsTyped = tools(PALETTE.tools.typed.filter((action) => action !== "openAll"));
    if (listing) {
      const problem = listProblem ? { detail: PROBLEM_FIRST } : {};
      toolsTyped.push(
        command("openAll", onList(openShown), problem),
        { key: "copyList", label: "Copy list", icon: "copy", ...problem, run: onList(() => markdown(listMarkdown(), "copy")) },
        { key: "listRule", label: "Run rule on the list…", icon: "zap", ...(listProblem ? { ...problem, run: () => announce(PROBLEM_FIRST) } : ruleBusy ? { detail: "A rule is running", run: () => announce(ruleWait) } : { mode: "listRule" }) },
      );
    }

    const sections: PaletteSection[] = [
      ...(targetItems.length > 0 || targetTyped.length > 0
        ? [{ key: "target", heading: ticked > 0 ? ticksName : PALETTE.target.heading, label: ticked > 0 ? ticksName : `${PALETTE.target.heading}: ${title}`, shown: targetItems, typed: targetTyped }]
        : []),
      ...(markdownItems.length > 0 ? [{ key: "markdown", heading: PALETTE.markdown.heading, words: "Markdown", shown: markdownItems, typed: [] }] : []),
      { key: "select", heading: PALETTE.select.heading, shown: select, typed: [] },
      { key: "goto", heading: PALETTE.goto.heading, words: "Go to", shown: goto(PALETTE.goto.shown), typed: [...goto(PALETTE.goto.typed), ...types] },
      { key: "view", heading: PALETTE.view.heading, words: "View", shown: view, typed: [] },
      { key: "tools", heading: PALETTE.tools.heading, shown: tools(PALETTE.tools.shown), typed: toolsTyped },
      { key: "rules", heading: "Rules", words: "Rules", shown: [], typed: [] },
    ];
    palette = { start, sections, modes, context };
    if (target !== undefined && markdownItems.length > 0) void paletteSize(palette, target, "id" in target ? { id: target.id } : tickedMarkdown());
  }

  async function paletteSize(opened: typeof palette, target: Aim, copied: MarkdownTarget | undefined) {
    if (copied === undefined) return;
    const controller = new AbortController();
    paletteSizing = { target, controller };
    const facts = await copyFactsOf(copied, controller.signal);
    if (paletteSizing?.controller === controller) paletteSizing = undefined;
    if (controller.signal.aborted || palette === undefined || palette.modes !== opened?.modes || facts?.tokens === undefined) return;
    palette = { ...palette, sections: palette.sections.map((section) => (section.key === "markdown" ? { ...section, aside: facts.tokens } : section)) };
  }

  function closePalette() {
    palette = undefined;
    paletteSizing?.controller.abort();
    paletteSizing = undefined;
  }

  $effect(() => {
    void results;
    void rows.size;
    void picked.size;
    void selectedId;
    untrack(() => {
      if (paletteSizing !== undefined && !sameAim(paletteSizing.target, aim())) {
        paletteSizing.controller.abort();
        paletteSizing = undefined;
      }
    });
  });

  function viewCount(key: string): number | undefined {
    const views: Record<string, "all" | "starred" | "unfiled" | "archived" | undefined> = { goAll: "all", goStarred: "starred", goUnfiled: "unfiled", goArchived: "archived" };
    const field = views[key];
    return field === undefined ? undefined : counts?.[field];
  }

  const selectAllLabel = () => `All ${count.format(results?.matches ?? 0)} here`;

  $effect(() => {
    void counts;
    void results?.matches;
    untrack(() => {
      if (palette === undefined) return;
      const recount = (item: PaletteItem): PaletteItem => {
        if (item.key === "selectAll" && item.label !== ACTIONS.selectAll.label) return { ...item, label: selectAllLabel() };
        const shown = viewCount(item.key);
        return shown === undefined ? item : { ...item, count: count.format(shown) };
      };
      palette = { ...palette, sections: palette.sections.map((section) => ({ ...section, shown: section.shown.map(recount), typed: section.typed.map(recount) })) };
    });
  });

  function searchItem(text: string): PaletteItem {
    return {
      key: "search-for",
      label: `Search for “${text}”`,
      ...(leavingDrops() && { leaves: true }),
      run: () => {
        typing = false;
        typed(text);
        typing = false;
        searchField?.focus();
      },
    };
  }

  function openShortcuts() {
    shortcutsOpen = true;
    source.commands().then((found) => (commands = found), source.report);
  }

  async function openTabsDialog() {
    try {
      tabsDialog = { count: await source.tabs.count(), collection: tabsCollection(new Date()) };
    } catch (error) {
      source.report(error);
      announce("Couldn't read the tabs.");
    }
  }

  /** Runs in the confirmation's submit handler, where the browser lets it ask for access. */
  async function saveTabs(collection: string | undefined, text: boolean): Promise<string | undefined> {
    try {
      const result = await source.tabs.save(collection, text);
      if (typeof result === "string") return tabsUnsavedText(result);
      showApplied(tabsText(result), result.group);
      const shown = notice;
      const ended = (read: TabsRead | null) => {
        if (notice === shown || notice === undefined) notice = { ...shown, text: tabsText(result, read) };
      };
      result
        .read?.()
        .then((read) => ended(read ?? null))
        .catch((error: unknown) => {
          source.report(error);
          ended(null);
        });
      return undefined;
    } catch (error) {
      source.report(error);
      return "Couldn't save the tabs.";
    }
  }

  function onPopState() {
    const view = readView(location.search);
    if (!("rules" in view && view.rules.rule === rulesOf?.rule) && staysOnRule()) {
      navigate("push");
      return;
    }
    const fromReader = readOf !== undefined;
    typing = false;
    if (!("filter" in view) || view.id !== undefined || !sameFilter(view.filter, filter)) unpick();
    if ("read" in view) {
      if (!fromReader) keepListScroll();
      readOf = { id: view.read.id };
      historyOf = undefined;
      rulesOf = undefined;
      page = undefined;
      const { from } = view.read;
      if (from.query !== query || from.sort !== sort || !sameFilter(from.filter, filter)) {
        query = from.query;
        sort = from.sort;
        filter = from.filter;
        void search(query);
      }
      return;
    }
    readOf = undefined;
    if ("page" in view) {
      if (isOldAddress(location.search)) history.replaceState(history.state, "", location.pathname + viewSearch(view));
      page = view.page;
      settingsSection = view.section ?? "general";
      removedQuery = view.query ?? "";
      historyOf = undefined;
      rulesOf = undefined;
      return;
    }
    page = undefined;
    if ("rules" in view) {
      historyOf = undefined;
      rulesOf = view.rules;
      return;
    }
    rulesOf = undefined;
    if ("history" in view) {
      historyOf = view.history;
      return;
    }
    historyOf = undefined;
    selectedId = view.id;
    if (view.query !== query || view.sort !== sort || !sameFilter(view.filter, filter)) {
      query = view.query;
      sort = view.sort;
      filter = view.filter;
      void search(query);
    }
    if (fromReader) {
      void tick().then(() => {
        if (document.activeElement === null || document.activeElement === document.body) focusList(selectedId);
      });
    }
  }

  let drawerReturn: "toggle" | "view" = "view";
  let drawerWasOpen = false;
  $effect(() => {
    if (sidebarOpen) {
      drawerWasOpen = true;
      return;
    }
    if (!drawerWasOpen) return;
    drawerWasOpen = false;
    const back = drawerReturn;
    drawerReturn = "view";
    // The columns stop being inert once Svelte updates them.
    void tick().then(() => focusFromDrawer(back));
  });

  async function focusFromDrawer(back: "toggle" | "view") {
    const away = () => {
      const active = document.activeElement;
      return active !== null && active !== document.body && !sidebar?.contains(active);
    };
    if (away() || !narrow) return;
    await focusShown(back);
  }

  function focusable(element: Element | null | undefined): element is HTMLElement {
    return (
      element instanceof HTMLElement &&
      element !== document.body &&
      element.isConnected &&
      element.closest("[inert]") === null &&
      !(narrow && !sidebarOpen && sidebar?.contains(element)) &&
      element.checkVisibility({ visibilityProperty: true })
    );
  }

  function afterDialog(event: Event) {
    if (event.target instanceof HTMLDialogElement) focusAfterDialog();
  }

  /**
   * A closing dialog gives focus back to its opener, which can sit in the closed drawer or behind the inspector. A frame
   * later, once that has run, focus on something hidden moves to what shows.
   */
  function focusAfterDialog() {
    if (!narrow) return;
    requestAnimationFrame(() => {
      if (focusable(document.activeElement) || document.querySelector("dialog[open]") !== null) return;
      void focusShown("view");
    });
  }
  afterDialogsClose(focusAfterDialog);

  // A change of width can hide what has focus, so focus moves to what shows. A page that opens narrow counts as a change
  // from the wide layout, so the pane in the list's place takes the search field's focus.
  let widths = "false false false true";
  $effect(() => {
    const now = `${narrow} ${single} ${replaced} ${summaryShown}`;
    const changed = widths !== now;
    widths = now;
    if (!changed) return;
    void tick().then(() => {
      if (replaced && document.activeElement === document.body) {
        void focusShown("view");
        return;
      }
      if (!replaced && pane !== null && (document.activeElement === pane || (document.activeElement === document.body && focusTarget === pane))) {
        void focusShown("view");
        return;
      }
      const active = document.activeElement === document.body ? focusTarget : document.activeElement;
      if (active === undefined || active === null || focusable(active) || active.closest("dialog, [popover]")) return;
      void focusShown(sidebar?.contains(active) ? "toggle" : "view");
    });
  });

  async function focusShown(back: "toggle" | "view") {
    if (back === "toggle" && focusable(sidebarToggle)) {
      sidebarToggle.focus();
      return;
    }
    if (replaced && focusable(pane)) {
      pane.focus();
      return;
    }
    if (listShown && readOf === undefined) {
      focusList(selectedId);
      return;
    }
    // A view loaded on demand shows its heading a few frames later.
    const away = () => focusable(document.activeElement) && !sidebar?.contains(document.activeElement);
    for (let frame = 0; frame < 60; frame++) {
      if (away()) return;
      const heading = [...document.querySelectorAll<HTMLElement>("#manager .main :is(h1, h2)")].find((found) => found.closest("dialog") === null && found.checkVisibility());
      if (heading) {
        heading.tabIndex = -1;
        heading.focus();
        return;
      }
      await new Promise(requestAnimationFrame);
    }
    document.querySelector<HTMLElement>("#manager .main [aria-controls=sidebar]")?.focus();
  }

  async function openSidebar() {
    sidebarOpen = !sidebarOpen;
    if (!sidebarOpen) return;
    await tick();
    sidebar?.querySelector<HTMLElement>('[role=treeitem][tabindex="0"]')?.focus();
  }

  $effect(() => {
    if (selectedId !== undefined) load([selectedId]);
  });

  let located: string | undefined;
  $effect(() => {
    const id = selectedId;
    const shown = results;
    if (id === undefined || shown === undefined || shown.ids.includes(id)) return;
    const key = `${shown.seq}\n${id}`;
    if (located === key) return;
    located = key;
    source.position(shown.query, shown.filter, shown.sort, id).then(({ position }) => {
      // A position from another generation reads a page that answers `stale`, and the list reads its pages again.
      if (position !== undefined && results?.seq === shown.seq) readPage(shown, pageOf(position));
    }, source.report);
  });

  $effect(() => {
    if (historyOf?.bookmark !== undefined) load([historyOf.bookmark]);
  });

  $effect(() => {
    if (readOf !== undefined) load([readOf.id]);
  });

  $effect(() => {
    if (grid) listScroll = undefined;
  });

  onMount(() => {
    if (readOf === undefined && page !== "tags") searchField?.focus();
    void search(query);
    void readLibrary();
    source.shortcut().then((found) => (shortcut = found), source.report);
    source.toolbar().then((found) => (toolbar = found), source.report);
    if (source.tabs.askOnOpen) void openTabsDialog();
    if (importLeft !== undefined) announce(importLeftText(importLeft));
    const followSettings = ({ settings }: SettingsState) => {
      keyboard.singleKeys = settings.singleKeys === "on";
      readerFont = settings.readerFont;
      markdownPrefs = markdownOptions(settings);
      tabsTextOn = settings.tabsText === "on";
    };
    source.settings.read().then(followSettings, (error: unknown) => {
      source.report(error);
      readerFont ??= "sans";
    });
    const stopSettings = source.settings.subscribe((state) => {
      followSettings(state);
      // Turning paused link checks off changes what the Broken links view says.
      if (counts?.linkPaused !== undefined) void readLibrary();
    });
    const stopActions = source.actions((done) => {
      undoStack.push(done.group);
      redoStack.length = 0;
      showDone(done);
    });
    const stopNotices = source.subscribe(({ ids, done, runs: ran, removed: removals, images: pictured, links: checked }) => {
      if (ran !== undefined) {
        runs++;
        return;
      }
      if (checked !== undefined) {
        // Link checks change no records: the rows they found something new for, the lists that filter by it, and the sidebar's count.
        load(
          checked.filter((id) => requested.has(id)),
          true,
        );
        if (filter.type === "broken" || /(^|\s)-?is:(broken|moved)\b/i.test(query) || (savedShown !== undefined && /(^|\s)-?is:(broken|moved)\b/i.test(savedShown.query))) void search(query);
        void readLibrary();
        return;
      }
      if (pictured !== undefined) {
        images.refresh(pictured);
        paneImages.refresh(pictured);
        return;
      }
      // A write that moves a bookmark's address to another page deletes its images.
      images.refresh(ids);
      paneImages.refresh(ids);
      // A write can give a group back what it owned.
      stuck.clear();
      load(
        ids.filter((id) => requested.has(id)),
        true,
      );
      void search(query);
      void readLibrary();
      version++;
      if (removals) removedVersion++;
      if (done?.popup) showDone(done);
    });
    return () => {
      stopActions();
      stopNotices();
      stopSettings();
      dispatcher.cancel();
      images.destroy();
      paneImages.destroy();
    };
  });

  // Whether the list's results answer the view shown. While the index builds, its counts cover only the bookmarks indexed
  // so far, so no empty state shows.
  const viewShown = $derived(results !== undefined && sameFilter(results.filter, filter) && !results.building);
  const showsFirstRun = $derived(viewShown && results?.library === 0 && results.filter.type === "all" && results.query.trim() === "");

  const empty = $derived.by((): { text: string; offer?: { label: string; view: ListedView }; query?: string; line?: string } | undefined => {
    if (results === undefined || !viewShown || results.matches > 0 || showsFirstRun) return undefined;
    if (missingCollection) return { text: "Collection not found." };
    if (missingSaved) return { text: "Saved search not found." };
    const typed = results.query.trim();
    if (typed !== "") {
      if (results.filter.type === "all") return { text: "No matches", query: typed };
      return { text: `No matches in ${filterName}`, query: typed, offer: { label: "Search all", view: { type: "all" } } };
    }
    if (results.filter.type === "saved") return { text: "No matches", line: "Nothing matches this saved search." };
    switch (results.filter.type) {
      case "all":
        return { text: "Every bookmark is archived.", offer: { label: "Show archived", view: { type: "archived" } } };
      case "unfiled":
        return { text: "No unfiled bookmarks." };
      case "archived":
        return { text: "No archived bookmarks." };
      case "starred":
        return { text: "No starred bookmarks." };
      case "broken":
        return counts?.linkCheck === true
          ? { text: "No broken links.", line: "bkmrk only calls a link broken after checks on different days agree." }
          : { text: "No broken links.", line: counts?.linkPaused === undefined ? "Link checks are off." : pausedChecks(counts.linkPaused) };
      case "collection":
        return { text: "No bookmarks in this collection." };
      case "tag": {
        const wanted = results.filter.tag;
        const archivedOnly = counts?.tags.some(([tag, count, total]) => tag === wanted && count === 0 && total > 0);
        return { text: archivedOnly ? `Only archived bookmarks have the tag “${wanted}”.` : `No bookmarks have the tag “${wanted}”.` };
      }
    }
  });

  function emptyText(state: NonNullable<typeof empty>): string {
    if (state.query !== undefined) return `${state.text}. Nothing ${state.offer ? "here " : ""}has ${state.query}.`;
    return state.line === undefined ? state.text : `${state.text}. ${state.line}`;
  }

  let elsewhere = $state.raw<{ query: string; filter: ListedView; matches: number }>();
  $effect(() => {
    const shown = empty;
    if (shown?.offer === undefined || shown.query === undefined || results === undefined) return;
    const text = results.query;
    const view = $state.snapshot(results.filter);
    untrack(() => {
      if (elsewhere?.query === text && sameFilter(elsewhere.filter, view)) return;
      source
        .search(text, { type: "all" }, "best", 0, 1)
        .then((page) => {
          if (!page.building) elsewhere = { query: text, filter: view, matches: page.matches };
        })
        .catch((error: unknown) => source.report(error));
    });
  });
  const elsewhereCount = $derived(empty?.query !== undefined && results !== undefined && elsewhere?.query === results.query && sameFilter(elsewhere.filter, results.filter) ? elsewhere.matches : undefined);

  $effect(() => {
    if (moreButton) return;
    untrack(() => {
      moreOpen = false;
      if (copyMenu !== undefined && !copyMenu.anchor.isConnected) closeCopyMenu();
      if (runMenu !== undefined && !runMenu.anchor.isConnected) runMenu = undefined;
    });
  });

  $effect(() => {
    if (page !== "settings") untrack(() => importer.leave());
  });

  function markLeftImport(event: PageTransitionEvent) {
    if (!event.persisted) markImport(importer.mark);
  }
</script>

<svelte:window onkeydown={onWindowKeydown} onpopstate={onPopState} onpagehide={markLeftImport} onstorage={(event) => event.key === LAYOUT_KEY && (layout = readLayout())} />
<svelte:document
  onfocusin={onFocusIn}
  onfocusout={() => footerPulse++}
  onkeyup={() => footerPulse++}
  onpointerup={() => footerPulse++}
  ondragstart={() => (dragging = true)}
  ondragend={() => {
    dragging = false;
    footerPulse++;
  }}
  ondragover={refuseForeignDrop}
  ondrop={refuseForeignDrop}
  onclosecapture={afterDialog}
/>

{#snippet topBar()}
  <div class="top">
    <DrawerToggle />
    {#if page === "removed"}
      <SearchBox
        bind:this={searchBox}
        bind:input={searchField}
        value={removedQuery}
        scope="Removed"
        syntax={plainSyntax}
        data={suggestData}
        onwantsites={() => undefined}
        oninput={removedTyped}
        onenter={() => (typing = false)}
        onescape={() => removedTyped("")}
        ondown={() => removedPane?.focus()}
      />
    {:else}
      <SearchBox
        bind:this={searchBox}
        bind:input={searchField}
        value={listShown ? query : ""}
        fixed={listShown ? savedShown?.query : undefined}
        syntax={source.syntax}
        data={suggestData}
        flagged={flaggedFilter}
        onsave={listShown && filter.type !== "saved" ? openSaveDialog : undefined}
        onupdate={listShown && savedShown !== undefined ? () => void updateSaved() : undefined}
        onsavenew={listShown && savedShown !== undefined ? openSaveDialog : undefined}
        onwantsites={() => void readSites()}
        oninput={typed}
        onenter={() => {
          typing = false;
          void search(query);
        }}
        onescape={() => typed("")}
        ondown={() => grid?.focus(undefined)}
      />
    {/if}
    <Button class="commands" icon="command" keys={commandKeys} {...keyboard.hint("palette", "Commands")} onclick={() => openPalette(undefined)}>Commands</Button>
  </div>
{/snippet}

{#snippet sidebarContent()}
  <Sidebar
    view={page !== undefined ? { type: page } : rulesOf !== undefined ? { type: "rules" } : historyOf !== undefined ? { type: "history" } : filter}
    {counts}
    loaded={collectionsLoaded}
    {collections}
    {saved}
    {savedCounts}
    {source}
    onselect={(next) =>
      next.type === "history"
        ? openHistory(undefined)
        : next.type === "rules"
          ? openRules(undefined)
          : next.type === "settings" || next.type === "removed" || next.type === "tags"
            ? openPage(next.type)
            : chooseFilter(next)}
    onreplace={(next) => chooseFilter(next, "replace")}
    onopen={(view) => void openAll({ view, query: "", sort: listSort })}
    oncopylist={(view, anchor) => openCopyMenu(anchor, () => viewMarkdown(view), false, undefined)}
    onsavetabs={() => void openTabsDialog()}
    {announce}
  />
{/snippet}

{#snippet mainContent()}
  {#if !titled && readOf === undefined}{@render topBar()}{/if}
  {#if readOf !== undefined}
    {@const id = readOf.id}
    <div class="content">
      {#key id}
        <Reader
          bind:this={readerPane}
          {source}
          {id}
          bookmark={rows.get(id)}
          icon={paneImages.urls.get(id)?.icon}
          {query}
          saved={savedShown?.query}
          origin={readerOrigin}
          font={readerFont}
          onfont={(font) => void setReaderFont(font)}
          {collections}
          {collectionCounts}
          {suggestions}
          onname={(read, name) => (readName = { id: read, name })}
          onmarkdown={(mode) => void markdown({ id }, mode)}
          oncopyaddress={() => void copyKeys([id])}
          onrunrule={(anchor) => void openRunMenu(anchor, id)}
          running={ruleRun !== undefined}
          history={location.pathname + viewSearch({ history: { bookmark: id } })}
          onhistory={() => openHistory(id)}
          onupdated={updated}
          onremoved={(removedId) => void readerRemoved(removedId)}
          onremovedview={() => openPage("removed")}
          onclose={() => void closeReader()}
        />
      {/key}
    </div>
    {#if runMenu !== undefined}
      <Menu anchor={runMenu.anchor} label={runMenu.label} showLabel items={runMenu.items} onclose={() => (runMenu = undefined)} />
    {/if}
  {:else if page === "removed"}
    <Removed bind:this={removedPane} removed={source.removed} images={(ids) => source.images(ids)} query={removedQuery} version={removedVersion} onticks={(state) => {
        removedTicks = state.count;
        removedUnlisted = state.unlisted;
        removedRestoring = state.restoring;
        removedAgain = state.again;
      }}
      searchAll={{ href: location.pathname + viewSearch({ filter: { type: "all" }, query: removedQuery.trim(), sort, id: selectedId }), open: searchAllRemoved }}
      onclearsearch={() => {
        removedTyped("");
        searchField?.focus();
      }}
      report={(error) => source.report(error)} />
  {:else if tool !== undefined}
    <ToolView
      {source}
      {tool}
      historyRow={historyOf?.bookmark === undefined ? undefined : rows.get(historyOf.bookmark)}
      historyIcon={historyOf?.bookmark === undefined ? undefined : paneImages.urls.get(historyOf.bookmark)?.icon}
      {counts}
      {collections}
      {saved}
      {savedCounts}
      {version}
      {runs}
      building={results?.building === true}
      onhistory={openHistory}
      bookmarkHref={historyBack && historyOf?.bookmark !== undefined ? location.pathname + viewSearch({ filter, query, sort, id: historyOf.bookmark }) : undefined}
      onbookmark={() => void backToBookmark()}
      onrules={openRules}
      section={settingsSection}
      sectionHref={(section) => location.pathname + viewSearch({ page: "settings", section })}
      onsection={(section) => void openSettings(section)}
      all={{ href: location.pathname + viewSearch({ filter: { type: "all" }, query: "", sort, id: undefined }), open: showAll }}
      broken={{ href: location.pathname + viewSearch({ filter: { type: "broken" }, query: "", sort, id: undefined }), open: () => chooseFilter({ type: "broken" }) }}
      onkeys={openShortcuts}
      onrulename={(name) => (ruleName = name)}
      onapply={applyRule}
      running={ruleRun !== undefined}
      onguard={guardRule}
      onrun={(rule, name, scope, total) => void runRule(rule, name, scope, total)}
      onundo={undo}
      {importer}
      ontag={(tag) => chooseFilter({ type: "tag", tag })}
      taghref={(tag) => location.pathname + viewSearch({ filter: { type: "tag", tag }, query, sort, id: selectedId })}
      onopen={(view) => void openAll({ view, query: "", sort: listSort })}
      oncopylist={(view, anchor) => openCopyMenu(anchor, () => viewMarkdown(view), false, undefined)}
      {announce}
    />
  {:else}
    <div class="content">
      <BackupReminder settings={source.settings} library={results?.library} onsettings={() => void openSettings("backups", true)} onexport={() => void openSettings("import-export", true)} report={source.report} />
      <div class="view-heading" class:visually-hidden={showsFirstRun}>
        <h2>{filterName}</h2>
        <p class="status" class:failed={searchFailed} role="status">{status.shown}{#if status.unit}<span class="visually-hidden">{status.unit}</span>{/if}</p>
        {#if filterPath}<span class="path">· in {filterPath}</span>{/if}
        {#if savedShown && query.trim() !== ""}<span class="badge edited" title="You've changed this search since you saved it">Edited</span>{/if}
        <div class="actions">
          {#if summaryOpen && results !== undefined && results.library > 0}
            <button type="button" class="btn sm summary" aria-expanded="true" aria-controls="search-summary" aria-label="Close Summary" onclick={() => (summaryOpen = false)}
              ><Icon name="chart-no-axes-column" size={15} />Summary<Icon name="x" size={13} /></button
            >
          {/if}
          {#if !showsFirstRun}
            <button
              type="button"
              class="sort"
              aria-label="Sort: {SORT_LABELS[shownSort]}"
              aria-haspopup="menu"
              aria-expanded={sortMenu !== undefined}
              bind:this={sortButton}
              onclick={openSortMenu}>{SORT_LABELS[shownSort]}<Icon name="chevron-down" size={14} /></button
            >
            <Segmented
              label="Layout"
              value={layout}
              options={[
                { value: "list", label: "List", icon: "list", attributes: keyboard.hint("layout", "List") },
                { value: "cards", label: "Cards", icon: "layout-grid", attributes: keyboard.hint("layout", "Cards") },
              ]}
              onchange={chooseLayout}
            />
            <button type="button" class="more" aria-label="More" title="More" aria-haspopup="menu" aria-expanded={moreMenu !== undefined || copyMenu?.anchor === moreButton} bind:this={moreButton} onclick={openMoreMenu}
              ><Icon name="ellipsis" size={16} /></button
            >
          {/if}
        </div>
      </div>
      {#if sortMenu !== undefined && sortButton}
        <Menu anchor={sortButton} label="Sort" items={sortMenu} onclose={() => (sortMenu = undefined)} />
      {/if}
      {#if moreMenu !== undefined && moreButton}
        <Menu anchor={moreButton} label={moreLabel} showLabel items={moreMenu} onclose={() => (moreOpen = false)} />
      {/if}
      {#if runMenu !== undefined}
        <Menu anchor={runMenu.anchor} focusBack={runMenu.anchor.closest<HTMLElement>("[role=grid]") ?? undefined} label={runMenu.label} showLabel items={runMenu.items} onclose={() => (runMenu = undefined)} />
      {/if}
      {#if rowMenu !== undefined}
        <Menu anchor={rowMenu.anchor} focusBack={rowMenu.anchor.closest<HTMLElement>("[role=grid]") ?? undefined} label={rowMenu.label} items={rowMenu.items} onclose={() => (rowMenu = undefined)} />
      {/if}
      {#if lostBase !== undefined}
        <p class="lost strip">{lostBase} <button type="button" class="link" onclick={() => void moveSavedToAll()}>Make it search all bookmarks</button></p>
      {/if}
      {#if current && results !== undefined && results.problems.length > 0}
        <ul class="problems strip warn" aria-label="Problems with the search">
          {#each results.problems as problem (problem)}
            {@const parts = problemParts(problem)}
            <li><Icon name="triangle-alert" size={14} />{#if parts.key}<code>{parts.key}</code>{/if}{parts.text}</li>
          {/each}
        </ul>
      {:else if results?.building}
        {@const progress = results.progress}
        <p class="strip indexing">
          {#if progress}
            <progress class="progress" max={progress.total} value={progress.done} aria-label="Indexing"></progress>
            Indexing {count.format(progress.done)} of {count.format(progress.total)}. More results will show up as it goes.
          {:else}
            Indexing. More results will show up as it goes.
          {/if}
        </p>
      {/if}
      {#if summaryOpen && results !== undefined && results.library > 0}
        <SearchSummary {source} query={results.query} view={results.filter} seq={results.seq} onfilter={addFilter} />
      {/if}
      <div class="list" class:selecting={picked.size > 0} bind:this={list} aria-busy={!searchFailed && !current}>
        {#if showsFirstRun}
          <FirstRun
            bind:this={firstRun}
            {shortcut}
            {toolbar}
            rules={location.pathname + viewSearch({ rules: { rule: undefined } })}
            onbrowser={() => openTransfer({ browser: source.transfer.readBrowser() })}
            onfile={(file) => openTransfer({ file })}
            onrules={() => openRules(undefined)}
          />
        {:else if results !== undefined}
          <!-- An empty list keeps its grid, so the list keeps focus and its keys, such as z after removing the last row. -->
          {#if empty?.query !== undefined || empty?.line !== undefined}
            {@const offer = empty.offer}
            {@const searched = empty.query}
            {#snippet noMatch()}
              {#if searched === undefined}{empty?.line}{:else}Nothing {offer ? "here " : ""}has <strong>{searched}</strong>.{#if offer && elsewhereCount}{` ${count.format(elsewhereCount)} ${elsewhereCount === 1 ? "bookmark elsewhere does" : "bookmarks elsewhere do"}.`}{/if}{/if}
            {/snippet}
            <div class="empty-search">
              <StateBlock title={empty.text} icon="search" line={noMatch}>
                {#if offer}
                  <a class="btn primary" href={location.pathname + viewSearch({ filter: offer.view, query, sort, id: selectedId })} onclick={(event) => followLink(event, () => chooseFilter(offer.view))}>{offer.label}</a>
                {/if}
                {#if searched !== undefined}
                  <button
                    type="button"
                    class="btn"
                    onclick={(event) => {
                      if (repeatedClick(event)) return;
                      typed("");
                      searchField?.focus();
                    }}>Clear</button
                  >
                {/if}
              </StateBlock>
            </div>
          {:else if empty !== undefined}
            {@const offer = empty.offer}
            <div class="empty state-block">
              <p>
                {empty.text}
                {#if offer}
                  <a href={location.pathname + viewSearch({ filter: offer.view, query, sort, id: selectedId })} onclick={(event) => followLink(event, () => chooseFilter(offer.view))}>{offer.label}</a>
                {/if}
              </p>
            </div>
          {/if}
          <BookmarkGrid
            bind:this={grid}
            label={empty === undefined ? undefined : `Bookmarks: ${emptyText(empty)}`}
            ids={results.ids}
            {rows}
            {selectedId}
            {picked}
            groups={results.groups}
            resetKey={listKey(results)}
            scroll={listScroll?.key === listKey(results) ? listScroll.top : undefined}
            dragView={current ? filter : undefined}
            {layout}
            {images}
            load={loadRows}
            textStart={(id) => source.textExcerpt(id).then((found) => found.excerpt)}
            findings={results.filter.type === "broken"}
            onselect={choose}
            ontoggle={toggle}
            onrange={(index) => void range(index)}
            onselectall={() => void selectAll()}
            onverb={rowVerb}
            report={(error) => source.report(error)}
          />
        {/if}
      </div>
    </div>

  {/if}
{/snippet}

{#snippet selectionSummary()}
  <SelectionPane
    {selection}
    ids={pickedIds}
    shown={tickedShown()}
    source={source.markdown}
    report={source.report}
    {collections}
    paths={(id) => collectionPaths.get(id)}
    options={markdownPrefs}
    {version}
    picking={selectionPicker !== undefined && pane?.contains(selectionPicker.anchor) === true}
    onfile={openSelectionPicker}
    onremovetag={(tag) => void tagPicked(tag, false)}
    onnote={(text) => selection.run({ type: "addNote", text }, "Nothing changed", "Couldn't add the note.")}
    oncopyoptions={() => void markdown(tickedMarkdown(), "options")}
    onclear={clearPicked}
    ondiscard={(restore) => (notice = { text: "Discarded the note", button: { label: "Restore", run: restore } })}
    onleave={() => focusList(anchor)}
  />
{/snippet}

{#snippet bookmark()}
  {#if selected && selectedId !== undefined}
    {#key selectedId}
      <Detail
        bind:this={detailPane}
        bookmark={selected}
        edits={source.edits}
        textExcerpt={source.textExcerpt}
        icon={paneImages.urls.get(selectedId)?.icon}
        thumbnail={paneImages.urls.get(selectedId)?.thumbnail}
        removeThumbnail={source.removeThumbnail}
        removeDetails={source.removeDetails}
        {collections}
        {collectionCounts}
        createCollection={source.createCollection}
        {suggestions}
        suggestTags={source.suggestTags}
        report={source.report}
        history={location.pathname + viewSearch({ history: { bookmark: selectedId } })}
        onhistory={() => openHistory(selectedId)}
        read={location.pathname + viewSearch({ read: { id: selected.id, from: { filter, query, sort } } })}
        onread={() => openReader(selected.id)}
        onmarkdown={(mode) => void markdown({ id: selected.id }, mode)}
        oncopyaddress={() => void copyKeys([selected.id])}
        onrunrule={(anchor) => void openRunMenu(anchor, selected.id)}
        running={ruleRun !== undefined}
        onupdated={updated}
        onremoved={removed}
        ondiscardtitle={(text) => discardedTitle(selected.id, text)}
        onclose={close}
        linkChecks={counts?.linkCheck === true}
        checkLink={(id) => source.links.check([id], () => {})}
      />
    {/key}
  {:else if selected === null}
    <div class="missing">
      <div class="missing-bar">
        <span>Bookmark</span>
        <button type="button" class="btn sm icon quiet" aria-label="Close" {...keyboard.hint("close", "Close")} onclick={close}><Icon name="x" /></button>
      </div>
      <StateBlock title="Bookmark not found" line="It may have been removed.">
        <button type="button" class="btn" onclick={() => openPage("removed")}>Open Removed</button>
        <button type="button" class="btn" onclick={close}>Close</button>
      </StateBlock>
    </div>
  {:else}
    <div class="loading" aria-busy="true" aria-label="Loading"><span></span><span></span><span></span></div>
  {/if}
{/snippet}

{#snippet historyBookmark()}
  {@const id = historyOf?.bookmark}
  {@const row = id === undefined ? undefined : rows.get(id)}
  {#if id !== undefined && row}
    {#key id}
      <Detail
        bind:this={detailPane}
        bookmark={row}
        edits={source.edits}
        textExcerpt={source.textExcerpt}
        icon={paneImages.urls.get(id)?.icon}
        thumbnail={paneImages.urls.get(id)?.thumbnail}
        removeThumbnail={source.removeThumbnail}
        removeDetails={source.removeDetails}
        {collections}
        {collectionCounts}
        createCollection={source.createCollection}
        {suggestions}
        suggestTags={source.suggestTags}
        report={source.report}
        history={location.pathname + viewSearch({ history: { bookmark: id } })}
        onhistory={() => openHistory(id)}
        read={location.pathname + viewSearch({ read: { id, from: { filter, query, sort } } })}
        onread={() => openReader(id)}
        onmarkdown={(mode) => void markdown({ id }, mode)}
        oncopyaddress={() => void copyKeys([id])}
        onrunrule={(anchor) => void openRunMenu(anchor, id)}
        running={ruleRun !== undefined}
        onupdated={updated}
        onremoved={() => undefined}
        ondiscardtitle={(text) =>
          (notice = {
            text: "Discarded the title edit",
            button: {
              label: "Restore",
              run: () => {
                notice = undefined;
                if (detailPane?.showing() === id) void detailPane.restoreTitle(text);
              },
            },
          })}
        onclose={() => openHistory(undefined)}
      />
    {/key}
  {/if}
{/snippet}

{#snippet copyPanel()}
  {#if copyAsk !== undefined}
    {#key copyAsk}
      <CopyPreview
        source={source.markdown}
        ask={copyAsk.ask}
        title={copyAsk.title}
        options={markdownPrefs}
        paths={(id) => collectionPaths.get(id)}
        onoptions={rememberMarkdown}
        primary={copyAsk.primary}
        ondone={(text, wrote) => {
          if (wrote && copyAsk !== undefined) copied(text, copyAsk.target, copyAsk.shown);
          else announce(text);
        }}
        report={source.report}
        onclose={closeCopy}
      />
    {/key}
  {/if}
{/snippet}

{#snippet toast()}
  {@const removedBar = page === "removed" && removedTicks > 0}
  {@const barShown = (listShown && picked.size > 0) || removedBar}
  <div class="floats" class:raised={barShown}>
    {#if removedBar}
      <SelectionBar
        count={removedTicks}
        actions={{
          unlisted: removedUnlisted,
          onshow: () => {
            typing = false;
            removedTyped("");
            searchField?.focus();
          },
          onrestore: () => {
            // The restore's toast says how many of the rows it restored the search hid.
            const unlisted = removedUnlisted;
            removedPane?.restoreTicked((done) => {
              if (unlisted > 0) bulkUnlisted.set(done.group, unlisted);
            });
          },
          restoring: removedRestoring,
        }}
        onclear={clearRemoved}
        onfocuslost={() => removedPane?.focus()}
      />
    {:else if barShown}
      {@const opener = (anchor: HTMLElement | undefined) => anchor !== undefined && anchor.closest(".selection-bar") !== null}
      <SelectionBar
        bind:this={selectionBar}
        count={picked.size}
        actions={{
          unlisted: selection.unlisted,
          starred: selection.summary?.starred,
          archived: selection.summary?.archived,
          unstar: selection.allStarred,
          unarchive: selection.allArchived,
          open: opener(selectionPicker?.anchor) ? "file" : opener(copyMenu?.anchor) ? "copy" : opener(runMenu?.anchor) ? "more" : undefined,
          running: ruleRun !== undefined,
          onshow: showUnlisted,
          onopen: openPicked,
          onstar: starPicked,
          onfile: openSelectionPicker,
          oncopymenu: (anchor) => openCopyMenu(anchor, tickedMarkdown, true, picked.size),
          onarchive: archivePicked,
          onrunrule: (anchor) => void openRunMenu(anchor),
          oncopyaddresses: copyPickedAddresses,
          onremove: () => confirmRemove(),
        }}
        onclear={clearPicked}
        onfocuslost={() => focusList(undefined)}
      />
    {/if}
    <Toast
      {notice}
      ondismiss={() => (notice = undefined)}
      onfocuslost={() => focusList(undefined)}
      clear={selectionPicker !== undefined && listShown && picked.size > 0 ? selectionPickerRect : undefined}
    />
  </div>
{/snippet}

{#snippet keyFooter()}
  <KeyFooter bind:element={footerElement} left={footer.left} right={footer.right} surface={footer.surface} modals={footer.modals} pending={keyboard.pending} mac={keyboard.mac} onpress={pressKeys} />
{/snippet}

<Frame
  bind:nav={sidebar}
  bind:pane
  bind:narrow
  bind:replaced
  bind:single
  sidebar={sidebarContent}
  main={mainContent}
  inspector={copyAsk !== undefined
    ? { label: "Markdown", content: copyPanel }
    : listShown && picked.size > 0
      ? summaryShown
        ? { label: "Selection", content: selectionSummary }
        : undefined
      : listShown && selectedId !== undefined
        ? { label: "Bookmark", content: bookmark, keys: true }
        : historyOf?.bookmark !== undefined && rows.get(historyOf.bookmark)
          ? { label: "Bookmark", content: historyBookmark, beside: true }
          : undefined}
  overlay={toast}
  footer={keyFooter}
  drawer={sidebarOpen}
  onclosedrawer={() => (sidebarOpen = false)}
  full={readOf !== undefined}
/>

{#if saveDialog}
  <Dialog
    title={saveDialog.title}
    field={{ label: "Name", value: saveDialog.name }}
    code={saveDialog.query}
    confirm="Save"
    onsubmit={submitSave}
    onclose={() => {
      saveDialog = undefined;
      searchField?.focus();
    }}
  />
{/if}

{#if tabsDialog}
  <Dialog
    title="Save all tabs"
    message={tabsQuestion(tabsDialog.count)}
    check={{ label: `Into a new collection, ${tabsDialog.collection}`, checked: false }}
    toggle={{
      label: TABS_TEXT_LABEL,
      note: TABS_TEXT_NOTE,
      checked: tabsTextOn,
      ontoggle: (on) => {
        tabsTextOn = on;
        source.settings.set("tabsText", on ? "on" : "off").catch(source.report);
      },
    }}
    confirm="Save"
    onsubmit={({ checked, toggled }) => saveTabs(checked ? tabsDialog?.collection : undefined, toggled)}
    onclose={() => (tabsDialog = undefined)}
  />
{/if}

{#if openDialog}
  <Dialog
    title={`Open ${count.format(openDialog.pages.length)} tabs?`}
    message={[
      openDialog.total > openDialog.pages.length
        ? `bkmrk opens at most ${count.format(openDialog.pages.length)} tabs at once: the first ${count.format(openDialog.pages.length)} of ${count.format(openDialog.total)} bookmarks.`
        : "",
      openDialog.unlisted > 0 ? `${count.format(openDialog.unlisted)} of them ${openDialog.unlisted === 1 ? "isn't" : "aren't"} shown.` : "",
    ]
      .filter((part) => part !== "")
      .join(" ") || undefined}
    confirm="Open"
    onsubmit={async () => {
      await openPages(openDialog?.pages ?? []);
      return undefined;
    }}
    onclose={() => (openDialog = undefined)}
  />
{/if}

{#if removeAsk !== undefined}
  {@const unlisted = selection.unlisted}
  <Dialog
    title="Remove {bookmarksText(picked.size)}?"
    message={`They stay in Removed until you restore them.${unlisted > 0 ? ` ${count.format(unlisted)} of them ${unlisted === 1 ? "isn't" : "aren't"} shown.` : ""}`}
    confirm="Remove"
    danger
    onsubmit={removePicked}
    onclose={closeRemove}
  />
{/if}

{#if selectionPicker !== undefined && listShown && picked.size > 0}
  {@const tags = selection.summary?.tags ?? []}
  {@const held = selection.summary?.collections ?? []}
  {@const total = selection.summary?.bookmarks}
  {#key selectionPicker}
    <FilePicker
      anchor={selectionPicker.anchor}
      first={selectionPicker.first}
      tags={tags.filter(([, n]) => n === total).map(([tag]) => tag)}
      partialTags={tags.filter(([, n]) => n !== total).map(([tag]) => tag)}
      checked={held.filter(([, n]) => n === total).map(([id]) => id)}
      partialCollections={held.filter(([, n]) => n !== total).map(([id]) => id)}
      over={total === undefined ? undefined : { total, tags: new Map(tags), collections: new Map(held) }}
      {suggestions}
      {collections}
      {collectionCounts}
      ontag={tagPicked}
      oncollection={filePicked}
      oncreate={createForPicker}
      onclose={() => (selectionPicker = undefined)}
      onfocuslost={() => focusList(undefined)}
      onplace={(rect) => (selectionPickerRect = rect)}
    />
  {/key}
{/if}

{#if copyMenu !== undefined}
  <Menu anchor={copyMenu.anchor} focusBack={copyMenu.focusBack} label={copyMenuLabel} showLabel items={copyMenuItems} onclose={closeCopyMenu} />
{/if}

{#if shortcutsOpen}
  <Shortcuts commands={commands?.commands} mac={commands?.mac ?? keyboard.mac} singleKeys={keyboard.singleKeys} onsinglekeys={(on) => void setSingleKeys(on)} onclose={() => (shortcutsOpen = false)} />
{/if}

{#if palette}
  <Palette sections={palette.sections} modes={palette.modes} context={palette.context} start={palette.start} search={searchItem} onclose={closePalette} />
{/if}


<style>
  .top {
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--s2);
    box-sizing: border-box;
    height: var(--top-h);
    min-width: 0;
    padding: 0 var(--s4);
  }

  .status {
    flex: none;
    margin: 0;
    color: var(--muted);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .status.failed {
    color: var(--danger);
  }

  .indexing progress {
    position: static;
    flex: none;
    width: 160px;
    height: 4px;
    margin-right: var(--s3);
    overflow: hidden;
    border: none;
    border-radius: var(--r-pill);
    appearance: none;
  }

  .indexing progress::-webkit-progress-bar {
    border-radius: var(--r-pill);
    background: var(--line);
  }

  .indexing progress::-webkit-progress-value {
    background: var(--accent);
  }

  .indexing progress::-moz-progress-bar {
    background: var(--accent);
  }

  @media (forced-colors: active) {
    .indexing progress {
      border: 1px solid CanvasText;
    }

    .indexing progress::-webkit-progress-value {
      background: Highlight;
    }

    .indexing progress::-moz-progress-bar {
      background: Highlight;
    }
  }

  .top :global(.commands) {
    flex: none;
    border-color: var(--line);
    color: var(--text2);
    font-size: var(--fs-sm);
    font-weight: 400;
  }

  .content {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
    min-width: 0;
  }

  .view-heading {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 8px;
    box-sizing: border-box;
    min-height: var(--head-h);
    min-width: 0;
    padding: 4px 16px 4px 20px;
    border-bottom: 1px solid var(--line);
  }

  .view-heading.visually-hidden {
    min-height: 0;
    padding: 0;
    border: 0;
  }

  .view-heading h2 {
    flex: 0 1 auto;
    min-width: 0;
    margin: 0;
    overflow: hidden;
    font-size: var(--fs-md);
    font-weight: 650;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .view-heading .status + .path {
    margin-left: -4px;
  }

  .view-heading .path {
    min-width: 0;
    overflow: hidden;
    font-size: var(--fs-sm);
    color: var(--muted);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .view-heading .edited {
    margin-left: 2px;
    border: 1px solid var(--ctl);
    background: transparent;
  }

  .view-heading .sort,
  .view-heading .more {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 4px;
    height: var(--ctl-h-sm);
    padding: 0 7px;
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text2);
    font: inherit;
    font-size: 12.5px;
    white-space: nowrap;
    cursor: pointer;
  }

  .view-heading .more {
    justify-content: center;
    width: var(--ctl-h-sm);
    padding: 0;
  }

  .view-heading .sort :global(svg) {
    color: var(--muted);
  }

  .view-heading .sort:hover,
  .view-heading .more:hover,
  .view-heading .sort[aria-expanded="true"],
  .view-heading .more[aria-expanded="true"] {
    background: var(--hover);
    color: var(--text);
  }

  .view-heading .sort:focus-visible,
  .view-heading .more:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  .view-heading .summary {
    gap: 5px;
  }

  .list {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  }

  .list.selecting {
    --toast-room: calc(64px + 52px);
  }

  .floats {
    display: contents;
  }

  .floats.raised {
    --toast-bottom: calc(var(--s4) + 52px);
  }

  @media (width < 800px) {
    .floats.raised {
      --toast-bottom: calc(var(--s2) + 52px);
    }
  }

  /* The empty list's grid has no row to outline, so its line shows the focus. */
  .list:has(> :global(.viewport:focus-visible)) .empty,
  .list:has(> :global(.viewport:focus-visible)) .empty-search {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  .empty {
    margin: 0;
    color: var(--text2);
  }

  .empty a {
    margin-left: 0.25rem;
    color: var(--accent);
  }

  .missing {
    display: flex;
    flex-direction: column;
    min-height: 100%;
  }

  .missing > :global(.state-block) {
    margin-block: auto;
  }

  .missing-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 28px;
    color: var(--text2);
    font-size: var(--fs-sm);
  }

  .loading {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
    padding-top: var(--s8);
  }

  .loading span {
    height: 14px;
    border-radius: var(--r-sm);
    background: var(--hover);
  }

  .loading span:first-child {
    width: 70%;
    height: 22px;
  }

  .loading span:last-child {
    width: 45%;
  }

  .actions {
    display: flex;
    flex: 0 1 auto;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 4px 6px;
    min-width: 0;
    margin-left: auto;
  }

  .link {
    padding: 0.125rem 0.375rem;
    border: none;
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--accent);
    font: inherit;
    font-size: 0.8125rem;
    cursor: pointer;
  }

  .link:hover {
    background: var(--hover);
  }

  .link:focus-visible {
    outline: var(--focus);
    outline-offset: 1px;
  }

  .problems {
    flex-direction: column;
    align-items: flex-start;
    list-style: none;
  }

  .problems li {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .problems code {
    font: var(--fs-sm) / 1 var(--mono);
  }

  .empty-search {
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-height: 60%;
  }

  .empty-search strong {
    font-weight: 650;
    color: var(--text);
  }

  @media (width < 1100px) {
    .top :global(.commands) {
      gap: var(--s1);
      font-size: 0;
    }
  }

  @media (width < 480px) {
    .top :global(.commands) {
      gap: 0;
    }

    .top :global(.commands kbd) {
      display: none;
    }
  }
</style>
