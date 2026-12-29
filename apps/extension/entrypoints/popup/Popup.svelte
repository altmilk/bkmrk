<script lang="ts">
  import type { Id } from "@bkmrk/core";
  import { LEARNED_SUGGESTIONS } from "@bkmrk/core/suggest";
  import {
    aimed,
    ariaKeys,
    capText,
    COLLECTION_PROBLEMS,
    copyMarkdown,
    describe,
    detailsLine,
    Icon,
    inTextField,
    isMac,
    Kbd,
    KeyDispatcher,
    Keyboard,
    markdownOptions,
    Menu,
    MARKDOWN_DEFAULTS,
    postsCollection,
    postsOffer,
    setKeyboard,
    shortcutText,
    shortDay,
    shownDate,
    TABS_READING,
    TABS_TEXT_REFUSED,
    tabsCollection,
    tabsReadText,
    tabsSkippedText,
    tabsUnsavedText,
    treeOrder,
    undoText,
    type CollectionRow,
    type MenuItem,
    type MemberChange,
    type ToastNotice,
  } from "@bkmrk/ui";
  import { tick, type ComponentProps } from "svelte";
  import { browser, type Browser } from "wxt/browser";
  import { OPEN_MANAGER } from "../../lib/commands.ts";
  import { EditPort } from "../../lib/edits.ts";
  import { readImages } from "../../lib/image-store.ts";
  import { COLLECT_PORT, PICK_PORT, savedPostsText, type CollectState, type PickState, type SessionCommand, type SessionReply } from "../../lib/posts-protocol.ts";
  import { CHANGES_CHANNEL, type BookmarkView, type ChangeNotice, type Done, type PostSaveOptions, type PostSession, type Result, type Results } from "../../lib/protocol.ts";
  import { BackgroundError, read, request } from "../../lib/request.ts";
  import { countTabs, saveTabs } from "../../lib/save-tabs.ts";
  import { shownAddress } from "./address.ts";
  import { once } from "./clicks.ts";
  import PageCard from "./PageCard.svelte";
  import PostsPanel from "./PostsPanel.svelte";
  import RuleLines from "./RuleLines.svelte";
  import SavedView, { type RuleLine, type RulePart } from "./SavedView.svelte";
  import SessionView from "./SessionView.svelte";
  import Shell, { type Mark } from "./Shell.svelte";
  import TabsPanel from "./TabsPanel.svelte";

  type View =
    | { name: "saving" }
    | { name: "saved"; created: boolean; bookmark: BookmarkView; edits: EditPort }
    | { name: "removed"; bookmark: BookmarkView; edits: EditPort; undo?: { group: Id; redo: boolean } }
    | { name: "unsaveable" }
    | { name: "failed" };

  type Reversal = { group: Id; redo: boolean };

  type Panel =
    | { name: "posts" }
    | { name: "teach" }
    | { name: "tabs"; count: number }
    | { name: "result"; title: string; sub?: string; lines: string[]; undo?: Reversal; batch?: Id };

  type Posts = Extract<Result<{ type: "pagePosts"; tab: number; address: string }>, { status: "posts" }> & { address: string };

  /** The longest the popup holds Saving for the page's posts and the save rules, so the view opens complete. */
  const HOLD_MS = 1_500;
  const RULE_ROWS = 3;
  /** How long to wait for page text before the header says the page was saved as a link. */
  const TEXT_WAIT_MS = 4_000;

  const mac = isMac();
  const keys = new KeyDispatcher(mac, () => undefined);
  const number = new Intl.NumberFormat("en-US");

  let current = $state<View>({ name: "saving" });
  let tabId: number | undefined;
  let windowId = $state<number>();
  let pageAddress = $state("");
  let holding = $state(true);
  let saveDone = $state.raw<Done>();
  let cancelled = false;
  let title = $state("");
  let notes = $state("");
  let failedField = $state<"title" | "notes">();
  // Enter on changed text fires `change` after `keydown`; this keeps that `change` from committing a second time.
  let committedOnEnter = false;
  let fieldFocused = $state(false);
  const typedFields = new WeakSet<EventTarget>();

  let words = $state<number>();
  let excerpt = $state<string>();
  let wordsSettled = $state(false);
  let unrecognized = $state(false);
  let images = $state.raw<{ icon?: string; thumbnail?: string }>({});
  let thumbnails = $state<boolean>();
  let collections = $state.raw<CollectionRow[]>([]);
  let suggestions = $state.raw<[string, number][]>([]);
  let learned = $state.raw<string[]>([]);
  let notice = $state.raw<ToastNotice>();
  let failed = $state<string>();
  let confirmText = $state(false);
  let rules = $state.raw<RuleLine[]>([]);
  let ruleRows = $state(0);
  let ruleTags = $state.raw<ReadonlySet<string>>(new Set());
  let ruleCollections = $state.raw<ReadonlySet<string>>(new Set());
  let singleKeys = $state(false);
  const keyboard = new Keyboard();
  setKeyboard(keyboard);
  $effect(() => {
    keyboard.singleKeys = singleKeys;
  });
  let openKeys = $state<string>();

  let posts = $state.raw<Posts>();
  let postsRead = false;
  let bannerRoom = $state(false);
  let panel = $state.raw<Panel>();
  // Kept from the popup's start, since a run can end before the save's reply.
  let batchRuns = $state.raw<{ batch: Id; line: { group: string; rule: string; action: string } }[]>([]);
  const batchLines = $derived(panel?.name === "result" && panel.batch !== undefined ? batchRuns.filter((run) => run.batch === (panel as { batch: Id }).batch).map((run) => run.line) : []);
  $effect(() => {
    const channel = new BroadcastChannel(CHANGES_CHANNEL);
    channel.onmessage = ({ data: { ran, done } }: MessageEvent<ChangeNotice>) => {
      if (ran?.batch === undefined || done === undefined) return;
      batchRuns = [...batchRuns, { batch: ran.batch as Id, line: { group: done.group, rule: ran.name, action: describe(done.action) } }];
    };
    return () => channel.close();
  });
  let intoChoice = $state<"new" | "existing" | "none">("new");
  let intoName = $state("");
  let intoExisting = $state("");
  let intoTags = $state<string[]>([]);
  let keepCollecting = $state(false);
  let problem = $state("");
  let busy = $state(false);

  let session = $state.raw<PostSession & { tab: number }>();
  let sessionState = $state.raw<CollectState | PickState>();
  let sessionLine = $state<string>();
  let sessionPort: Browser.runtime.Port | undefined;
  let sessionReply: ((reply: SessionReply) => void) | undefined;

  let moreButton: HTMLButtonElement | undefined = $state();
  let menuOpen = $state(false);
  let titleInput: HTMLInputElement | undefined = $state();
  let postsPanel: PostsPanel | undefined = $state();
  let tabsPanel: TabsPanel | undefined = $state();

  // The background has already logged the failures it reports.
  function report(error: unknown) {
    if (!(error instanceof BackgroundError)) console.error(error);
  }

  function plural(count: number, one: string, many: string): string {
    return `${number.format(count)} ${count === 1 ? one : many}`;
  }

  const savedOn = $derived.by(() => {
    if (current.name !== "saved") return "";
    const date = shownDate(current.bookmark.createdAt);
    if (date === undefined) return "Already saved";
    return date.getFullYear() === new Date().getFullYear() ? `Saved ${shortDay(date)}` : `Saved ${shortDay(date)}, ${date.getFullYear()}`;
  });

  const storedLine = $derived.by(() => {
    if (current.name !== "saved") return undefined;
    if (unrecognized) return "Saved as a link. bkmrk didn't recognize this post.";
    if (current.bookmark.details !== undefined) return detailsLine(current.bookmark.details);
    if (words !== undefined && words > 0) return `${plural(words, "word", "words")} of page text`;
    return wordsSettled ? "Page saved as a link" : undefined;
  });

  const storedTitle = $derived(
    current.name === "saved" && current.bookmark.details !== undefined && !unrecognized && words !== undefined && words > 0
      ? `${storedLine} · ${plural(words, "word", "words")} of page text`
      : storedLine,
  );

  const sessionShown = $derived.by((): ComponentProps<typeof SessionView>["shown"] | undefined => {
    if (session === undefined) return undefined;
    if (sessionLine !== undefined) return { name: "ended", line: sessionLine };
    if (sessionState === undefined) return undefined;
    if ("count" in sessionState) return { name: sessionState.state === "running" ? "collecting" : sessionState.state, count: sessionState.count };
    if (sessionState.chosen === undefined) return { name: "waiting", missed: sessionState.missed === true };
    return { name: "picked", chosen: sessionState.chosen };
  });

  const sessionCount = $derived(sessionState === undefined ? 0 : "count" in sessionState ? sessionState.count : (sessionState.chosen?.posts ?? 0));

  const header = $derived.by((): { mark: Mark; title: string; sub?: string | undefined; subTitle?: string | undefined } => {
    if (panel?.name === "result") return { mark: "saved", title: panel.title, sub: panel.sub };
    if (session !== undefined) {
      const shown = sessionShown;
      if (shown === undefined) return { mark: session.kind === "collect" ? "live" : "pick", title: session.kind === "collect" ? `Collecting on ${session.host}` : `Click a post on ${session.host}` };
      switch (shown.name) {
        case "collecting":
          return { mark: "live", title: `Collecting on ${session.host} · ${number.format(shown.count)}` };
        case "paused":
          return { mark: "paused", title: `Paused on ${session.host} · ${number.format(shown.count)}` };
        case "stopped":
          return { mark: "stopped", title: `Stopped on ${session.host} · ${number.format(shown.count)}` };
        case "waiting":
          return { mark: "pick", title: `Click a post on ${session.host}` };
        case "picked":
          return { mark: "pick", title: `${number.format(shown.chosen.blocks)} like this`, sub: `on ${session.host}` };
        case "ended":
          return { mark: "stopped", title: "Stopped", sub: "Nothing was saved" };
      }
    }
    if (panel?.name === "posts" && posts !== undefined) return { mark: "posts", title: `Save ${plural(posts.count, "post", "posts")}`, sub: posts.host };
    if (panel?.name === "teach" && posts !== undefined) return { mark: "pick", title: "Pick a post", sub: posts.host };
    if (panel?.name === "tabs") return { mark: "tabs", title: `Save ${plural(panel.count, "tab", "tabs")}`, sub: `${number.format(panel.count)} open` };
    switch (current.name) {
      case "saving":
        return { mark: "saving", title: "Saving…" };
      case "saved":
        if (holding) return { mark: "saving", title: "Saving…" };
        return { mark: current.created ? "saved" : "existing", title: current.created ? "Saved" : savedOn, sub: storedLine, subTitle: storedTitle };
      case "removed":
        return { mark: "removed", title: "Removed" };
      case "unsaveable":
        return { mark: "unsaveable", title: "Only web pages can be saved" };
      case "failed":
        return { mark: "failed", title: "Couldn't save this page" };
    }
  });

  // `save` stands for Undo save.
  const footerUndo = $derived.by((): Reversal | "save" | undefined => {
    if (panel?.name === "result") return panel.undo;
    if (session !== undefined || panel !== undefined) return undefined;
    if (current.name === "saved" && !holding && current.created && saveDone !== undefined) return "save";
    if (current.name === "removed") return current.undo;
    return undefined;
  });

  /**
   * The background stores the page text after it replies to the save and announces
   * it with a change notice. Call the returned function with the new bookmark's
   * id, or `undefined` when the save created none.
   */
  function watchText(): (id: Id | undefined) => void {
    const channel = new BroadcastChannel(CHANGES_CHANNEL);
    let saved: Id | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      if (saved === undefined) return;
      const found = await readExcerpt(saved);
      if (found === undefined || found.words === 0) return;
      if (tagsFocused) void readLearned(saved);
      channel.close();
      clearTimeout(timer);
    };
    channel.onmessage = (event: MessageEvent<ChangeNotice>) => {
      if (saved !== undefined && event.data.ids.includes(saved)) void check();
    };
    return (id) => {
      if (id === undefined) {
        channel.close();
        return;
      }
      saved = id;
      // A capture that fails writes nothing, so only this wait ends it.
      timer = setTimeout(() => (wordsSettled = true), TEXT_WAIT_MS);
      void check();
    };
  }

  async function readExcerpt(id: Id): Promise<{ words: number } | undefined> {
    try {
      const found = await read({ type: "textExcerpt", id });
      if (current.name !== "saved" || current.bookmark.id !== id) return undefined;
      words = found.words;
      excerpt = found.excerpt === "" ? undefined : found.excerpt;
      return found;
    } catch (error) {
      report(error);
      return undefined;
    }
  }

  function watchRules(): (id: Id | undefined) => void {
    const channel = new BroadcastChannel(CHANGES_CHANNEL);
    let saved: Id | undefined;
    const early: ChangeNotice[] = [];
    // Runs are handled one at a time, in the order of their notices, because each compares
    // against the bookmark as the run before it left it.
    let queue = Promise.resolve();
    let pending = 0;
    let lastAfter: BookmarkView | undefined;
    const take = ({ ran: by, done }: ChangeNotice) => {
      if (by === undefined || done === undefined || saved === undefined || by.saved !== saved || current.name !== "saved") return;
      const id = saved;
      const shown = current.bookmark;
      const queued = pending > 0;
      pending += 1;
      queue = queue.then(async () => {
        try {
          await describeRun(id, queued && lastAfter !== undefined ? lastAfter : shown, by.name, done);
        } catch (error) {
          report(error);
        } finally {
          pending -= 1;
        }
      });
    };
    /** Reads the bookmark separately for the comparison, so no other read can overtake it. If that read fails, the line keeps the run's History summary. */
    const describeRun = async (id: Id, before: BookmarkView, rule: string, done: NonNullable<ChangeNotice["done"]>) => {
      const line: RuleLine = { group: done.group, rule, action: describe(done.action) };
      const seq = ++views;
      reading = true;
      let after: BookmarkView | null | undefined;
      try {
        [after] = (await read({ type: "bookmarks", ids: [id] })).bookmarks;
      } catch (error) {
        report(error);
      }
      if (seq === views) reading = false;
      if (current.name !== "saved" || current.bookmark.id !== id) return;
      if (!after) {
        rules = [...rules, line];
        if (after === null && seq === views) current = { name: "removed", bookmark: current.bookmark, edits: current.edits };
        return;
      }
      lastAfter = after;
      if (seq === views) show(after);
      const tags = after.tags.filter((tag) => !before.tags.includes(tag));
      const added = after.collections.filter((collection) => !before.collections.includes(collection));
      const untagged = before.tags.filter((tag) => !after.tags.includes(tag));
      const unfiled = before.collections.filter((collection) => !after.collections.includes(collection));
      if (added.some((collection) => !collections.some((known) => known.id === collection))) await readCollections();
      const named = (ids: string[]) => ids.flatMap((collection) => collections.find((known) => known.id === collection)?.name ?? []);
      const parts: RulePart[] = [];
      if (after.title !== before.title) parts.push({ verb: "changed the title" });
      if (after.notes !== before.notes) parts.push({ verb: "changed the note" });
      if (after.address !== before.address) parts.push({ verb: "changed the address" });
      if (after.starred !== before.starred) parts.push({ verb: after.starred ? "starred it" : "unstarred it" });
      if (after.archived !== before.archived) parts.push({ verb: after.archived ? "archived it" : "unarchived it" });
      const addedNames = [...tags, ...named(added)];
      if (addedNames.length > 0) parts.push({ verb: "added", names: addedNames.join(", ") });
      const removedNames = [...untagged, ...named(unfiled)];
      if (removedNames.length > 0) parts.push({ verb: "removed", names: removedNames.join(", ") });
      ruleTags = new Set([...ruleTags, ...tags]);
      ruleCollections = new Set([...ruleCollections, ...added]);
      if (current.name === "saved" && current.bookmark.id === id) rules = [...rules, { ...line, parts }];
    };
    channel.onmessage = (event: MessageEvent<ChangeNotice>) => {
      if (saved === undefined) early.push(event.data);
      else take(event.data);
    };
    return (id) => {
      if (id === undefined) {
        channel.close();
        return;
      }
      saved = id;
      for (const notice of early.splice(0)) take(notice);
    };
  }

  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const detailed = new Set<string>();
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const missed = new Set<string>();
  const detailsChannel = new BroadcastChannel(CHANGES_CHANNEL);
  detailsChannel.onmessage = (event: MessageEvent<ChangeNotice>) => {
    const shown = current.name === "saved" ? current.bookmark.id : undefined;
    for (const id of event.data.unrecognized ?? []) {
      if (shown === id) unrecognized = true;
      else missed.add(id);
    }
    for (const id of event.data.details ?? []) {
      if (shown === id) {
        void follow(id);
        if (tagsFocused) void readLearned(id);
      } else detailed.add(id);
    }
    if (shown !== undefined && event.data.images?.includes(shown)) void showImages(shown);
  };

  async function showImages(id: Id) {
    try {
      const found = (await readImages([id])).get(id);
      for (const address of Object.values(images)) URL.revokeObjectURL(address);
      images = {
        ...(found?.icon !== undefined && { icon: URL.createObjectURL(found.icon) }),
        ...(found?.thumbnail !== undefined && { thumbnail: URL.createObjectURL(found.thumbnail) }),
      };
    } catch (error) {
      report(error);
    }
  }

  // Each read of the bookmark and each reply to a write takes the next number; a read shows its result only when nothing took a number after it.
  let views = 0;
  let reading = false;

  async function follow(id: Id): Promise<BookmarkView | undefined> {
    const seq = ++views;
    reading = true;
    let stored: BookmarkView | null | undefined;
    try {
      [stored] = (await read({ type: "bookmarks", ids: [id] })).bookmarks;
    } catch (error) {
      if (seq === views) reading = false;
      report(error);
      return undefined;
    }
    if (seq !== views) return undefined;
    reading = false;
    if (current.name !== "saved" || current.bookmark.id !== id) return undefined;
    if (!stored) {
      current = { name: "removed", bookmark: current.bookmark, edits: current.edits };
      return undefined;
    }
    show(stored);
    return stored;
  }

  function show(stored: BookmarkView) {
    if (current.name !== "saved" || current.bookmark.id !== stored.id) return;
    const typedTitle = title !== current.bookmark.title;
    const typedNotes = notes !== current.bookmark.notes;
    if (stored.versions.title !== current.bookmark.versions.title) {
      current.edits.base(stored.id, { title: stored.versions.title });
      if (typedTitle) current.edits.draft(stored.id, { title });
      else title = stored.title;
    }
    if (stored.versions.notes !== current.bookmark.versions.notes) {
      current.edits.base(stored.id, { notes: stored.versions.notes });
      if (typedNotes) current.edits.draft(stored.id, { notes });
      else notes = stored.notes;
    }
    current = { ...current, bookmark: stored };
  }

  /**
   * Drops the reads under way, since they can hold the state before this write. A
   * dropped read can also hold a later write, whose notice came before this
   * reply, so it reads again.
   */
  function replied(id: Id) {
    ++views;
    if (reading) void follow(id);
  }

  async function undo(reversal: Reversal) {
    const { group, redo } = reversal;
    try {
      const result = await request({ type: "undo", group, redo });
      const reverted = result.status === "done" && result.group !== null;
      notice = { text: undoText(result, redo), ...(reverted && { button: { label: redo ? "Undo" : "Redo", run: () => void undo({ group, redo: !redo }) } }) };
      if (reverted) await refresh();
      return reverted;
    } catch (error) {
      report(error);
      notice = { text: redo ? "Couldn't redo." : "Couldn't undo.", failed: true };
      return false;
    }
  }

  async function refresh(removedBy?: Reversal) {
    if (current.name !== "saved" && current.name !== "removed") return;
    const { bookmark, edits } = current;
    const [stored] = (await read({ type: "bookmarks", ids: [bookmark.id] })).bookmarks;
    if (stored) {
      current = { name: "saved", created: saveDone !== undefined, bookmark: stored, edits };
      title = stored.title;
      notes = stored.notes;
      edits.base(stored.id, { title: stored.versions.title, notes: stored.versions.notes });
    } else {
      current = { name: "removed", bookmark, edits, ...(removedBy !== undefined && { undo: removedBy }) };
    }
  }

  async function footerUndoRun() {
    const target = footerUndo;
    if (target === undefined) return;
    if (target === "save") {
      if (saveDone === undefined || current.name !== "saved") return;
      const group = saveDone.group;
      // Undoing the create deletes the bookmark even if it changed since.
      try {
        const result = await request({ type: "undo", group, redo: false });
        if (result.status !== "done" || result.group === null) {
          notice = { text: undoText(result, false), failed: true };
          return;
        }
        await refresh({ group, redo: true });
      } catch (error) {
        report(error);
        notice = { text: "Couldn't undo.", failed: true };
      }
      return;
    }
    if (panel?.name === "result") {
      const reverted = await undoGroup(target);
      if (reverted && panel?.name === "result") panel = { ...panel, undo: { group: target.group, redo: !target.redo } };
      return;
    }
    try {
      const result = await request({ type: "undo", group: target.group, redo: target.redo });
      if (result.status !== "done" || result.group === null) {
        notice = { text: undoText(result, target.redo), failed: true };
        return;
      }
      await refresh();
      if (current.name === "saved") titleInput?.focus();
    } catch (error) {
      report(error);
      notice = { text: target.redo ? "Couldn't redo." : "Couldn't undo.", failed: true };
    }
  }

  async function undoGroup({ group, redo }: Reversal): Promise<boolean> {
    try {
      const result = await request({ type: "undo", group, redo });
      const reverted = result.status === "done" && result.group !== null;
      notice = { text: undoText(result, redo), ...(!reverted && { failed: true }) };
      return reverted;
    } catch (error) {
      report(error);
      notice = { text: redo ? "Couldn't redo." : "Couldn't undo.", failed: true };
      return false;
    }
  }

  async function start() {
    let tab: Browser.tabs.Tab | undefined;
    try {
      [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      tabId = tab?.id;
      windowId = tab?.windowId;
      pageAddress = tab?.url ?? "";
      if (title === "") {
        title = tab?.title ?? "";
        await reselect();
      }
      if (tab?.id !== undefined) {
        const found = await read({ type: "postSession", tab: tab.id });
        if (found.status === "running") {
          const { status, ...running } = found;
          void status;
          openSession(tab.id, running);
          return;
        }
      }
    } catch (error) {
      report(error);
    }
    await save(tab);
  }

  async function save(tab: Browser.tabs.Tab | undefined) {
    current = { name: "saving" };
    holding = true;
    postsRead = false;
    bannerRoom = false;
    const textFor = watchText();
    const rulesFor = watchRules();
    const ruleCount = readRuleCount();
    let result: Results["save"];
    try {
      result = await request({ type: "save", address: tab?.url, title: tab?.title, ...(tabId !== undefined && { tab: tabId }) });
    } catch (error) {
      textFor(undefined);
      rulesFor(undefined);
      report(error);
      current = { name: "failed" };
      holding = false;
      if (cancelled) window.close();
      return;
    }
    if (result.status === "unsaveable") {
      textFor(undefined);
      rulesFor(undefined);
      current = { name: "unsaveable" };
      holding = false;
      if (cancelled) window.close();
      return;
    }
    const { bookmark } = result;
    saveDone = result.status === "created" ? result.done : undefined;
    textFor(result.status === "created" ? bookmark.id : undefined);
    rulesFor(bookmark.id);
    // The background writes the latest draft when this port closes, however the popup closes.
    const edits = new EditPort();
    edits.base(bookmark.id, { title: bookmark.versions.title, notes: bookmark.versions.notes });
    current = { name: "saved", created: result.status === "created", bookmark, edits };
    title = bookmark.title;
    void reselect();
    notes = bookmark.notes;
    if (cancelled) {
      await cancelSave();
      return;
    }
    if (detailed.has(bookmark.id)) void follow(bookmark.id);
    if (missed.has(bookmark.id)) unrecognized = true;
    if (tagsFocused) void readLearned(bookmark.id);
    void showImages(bookmark.id);
    const excerptRead = readExcerpt(bookmark.id).then((found) => {
      if (result.status !== "created" && found !== undefined) wordsSettled = true;
    });
    // Saving holds until the view knows what to reserve room for, so nothing moves when it opens.
    const known = Promise.all([tabId === undefined ? undefined : readPosts(tabId, bookmark.address), ruleCount.then((count) => (ruleRows = result.status === "created" ? count : 0)), excerptRead]);
    await Promise.race([known, new Promise((resolve) => setTimeout(resolve, HOLD_MS))]);
    bannerRoom = tabId !== undefined && !postsRead;
    holding = false;
  }

  async function readRuleCount(): Promise<number> {
    try {
      const { rules: all } = await read({ type: "rules" });
      return Math.min(RULE_ROWS, all.filter((rule) => rule.enabled && rule.trigger.type === "save" && rule.run.paused === undefined).length);
    } catch (error) {
      report(error);
      return 0;
    }
  }

  async function cancelSave() {
    cancelled = true;
    if (current.name === "saving") return;
    if (current.name === "saved" && saveDone !== undefined) {
      try {
        await request({ type: "undo", group: saveDone.group, redo: false });
      } catch (error) {
        report(error);
        notice = { text: "Couldn't undo.", failed: true };
        return;
      }
    }
    window.close();
  }

  async function retry() {
    let tab: Browser.tabs.Tab | undefined;
    try {
      [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    } catch (error) {
      report(error);
    }
    await save(tab);
  }

  function draft(field: "title" | "notes", value: string) {
    if (field === "title") committedOnEnter = false;
    if (current.name === "saved") current.edits.draft(current.bookmark.id, { [field]: value });
  }

  function commitOnChange() {
    if (!committedOnEnter) void commit("title");
  }

  function onTitleKey(event: KeyboardEvent) {
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
    // Enter on unchanged text fires no `change`; committing here makes it retry a failed write.
    if (current.name !== "saved") return;
    committedOnEnter = true;
    void commit("title");
  }

  async function commit(field: "title" | "notes"): Promise<boolean> {
    if (current.name !== "saved") return current.name !== "saving";
    const sent = { title, notes };
    try {
      const result = await current.edits.commit();
      failedField = undefined;
      if (result.status === "removed") current = { name: "removed", bookmark: current.bookmark, edits: current.edits };
      else if (result.status === "saved") {
        if (current.bookmark.id === result.bookmark.id) current = { ...current, bookmark: result.bookmark };
        // Shows the text as stored, which can differ: NFC, whitespace collapsed, trimmed.
        if (title === sent.title) title = result.bookmark.title;
        if (notes === sent.notes) notes = result.bookmark.notes;
        replied(result.bookmark.id);
      }
      return true;
    } catch (error) {
      report(error);
      failedField = field;
      return false;
    }
  }

  async function readCollections() {
    try {
      collections = (await read({ type: "collections" })).collections;
    } catch (error) {
      report(error);
    }
  }

  let suggestionsRead = false;
  let learnedReads = 0;
  // Suggestions wake the search engine, so they are read only while the tags field has focus.
  let tagsFocused = false;

  function focusTags() {
    tagsFocused = true;
    void readSuggestions();
    if (current.name === "saved") void readLearned(current.bookmark.id);
  }

  async function readLearned(id: Id) {
    if (!LEARNED_SUGGESTIONS) return;
    const seq = ++learnedReads;
    try {
      const { tags } = await read({ type: "suggestTags", id });
      if (seq === learnedReads && current.name === "saved" && current.bookmark.id === id) learned = tags.map((found) => found.tag);
    } catch (error) {
      report(error);
    }
  }

  async function readSuggestions() {
    if (suggestionsRead) return;
    suggestionsRead = true;
    try {
      const counts = await read({ type: "counts" });
      suggestions = counts.tags.map(([tag, , total]): [string, number] => [tag, total]).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    } catch (error) {
      suggestionsRead = false;
      report(error);
    }
  }

  async function update(change: { add?: MemberChange; remove?: MemberChange; starred?: boolean; archived?: boolean; removeText?: true }): Promise<boolean> {
    if (current.name !== "saved") return false;
    const saved = current;
    failed = undefined;
    try {
      const result = await saved.edits.update(saved.bookmark.id, change as never);
      if (result.status === "saved") {
        // The port answers edits in the order sent, so each reply includes every earlier edit.
        show(result.bookmark);
        replied(result.bookmark.id);
      } else if (result.status === "removed") current = { name: "removed", bookmark: saved.bookmark, edits: saved.edits };
      return result.status === "saved";
    } catch (error) {
      report(error);
      return false;
    }
  }

  async function flag(change: { starred: boolean } | { archived: boolean }): Promise<boolean> {
    const stored = await update(change);
    if (!stored) {
      failed =
        "starred" in change ? `Couldn't ${change.starred ? "star" : "unstar"} the bookmark.` : `Couldn't ${change.archived ? "archive" : "unarchive"} the bookmark.`;
    }
    return stored;
  }

  async function createCollection(name: string): Promise<{ id: string } | { problem: string }> {
    try {
      const result = await request({ type: "createCollection", name, parent: null });
      if (result.status !== "created") return { problem: COLLECTION_PROBLEMS[result.status] };
      collections = [...collections, result.collection];
      return { id: result.collection.id };
    } catch (error) {
      report(error);
      return { problem: "Couldn't create the collection." };
    }
  }

  async function updateText() {
    if (current.name !== "saved" || tabId === undefined || busy) return;
    busy = true;
    const id = current.bookmark.id;
    try {
      const result = await request({ type: "capture", tab: tabId, id });
      unrecognized = result.unrecognized === true;
      if (result.status === "saved") {
        notice = { text: "Updated" };
        await readExcerpt(id);
        void follow(id);
      } else notice = { text: "Couldn't read this page's text.", failed: true };
    } catch (error) {
      report(error);
      notice = { text: "Couldn't read this page's text.", failed: true };
    } finally {
      busy = false;
    }
  }

  async function removeText(remove: boolean) {
    confirmText = false;
    if (!remove || current.name !== "saved") return;
    const id = current.bookmark.id;
    if (await update({ removeText: true })) await readExcerpt(id);
    else notice = { text: "Couldn't remove the text.", failed: true };
  }

  async function readThumbnails() {
    try {
      thumbnails = (await read({ type: "thumbnails" })).on;
    } catch (error) {
      report(error);
    }
  }

  /** Applies to later saves; turning it on also takes this bookmark's thumbnail, and turning it off keeps it. */
  async function setThumbnails(on: boolean) {
    thumbnails = on;
    try {
      await request({ type: "setThumbnails", on, ...(current.name === "saved" && { id: current.bookmark.id }), ...(tabId !== undefined && { tab: tabId }) });
    } catch (error) {
      report(error);
      thumbnails = !on;
      notice = { text: on ? "Couldn't turn thumbnails on." : "Couldn't turn thumbnails off.", failed: true };
    }
  }

  async function remove() {
    if (current.name !== "saved") return;
    const { bookmark, edits } = current;
    try {
      const { done } = await edits.remove(bookmark.id);
      current = { name: "removed", bookmark, edits, ...(done !== undefined && { undo: { group: done.group, redo: false } }) };
    } catch (error) {
      report(error);
      notice = { text: "Couldn't remove the bookmark.", failed: true };
    }
  }

  async function copy() {
    if (current.name !== "saved") return;
    const id = current.bookmark.id;
    try {
      let options = MARKDOWN_DEFAULTS;
      try {
        options = markdownOptions((await read({ type: "settings" })).settings);
      } catch (error) {
        report(error);
      }
      const paths = new Map(treeOrder(collections).map((entry) => [entry.collection.id, entry.path.join(" / ")]));
      const outcome = await copyMarkdown(
        { list: async () => [id], read: (ids, text) => read({ type: "pageTexts", ids: ids as Id[], text }) as never },
        { id },
        "copy",
        options,
        (each) => {
          const found = current.name === "saved" && current.bookmark.id === each ? current.bookmark.collections.flatMap((collection) => paths.get(collection) ?? []) : undefined;
          return found;
        },
        new AbortController().signal,
      );
      if (outcome === undefined) return;
      if ("ask" in outcome) notice = { text: "This is too long to copy here. Open bkmrk to copy it.", failed: true };
      else notice = { text: outcome.bar, ...(!outcome.copied && { failed: true }) };
    } catch (error) {
      report(error);
      notice = { text: "Couldn't copy the bookmark.", failed: true };
    }
  }

  function openReader() {
    if (current.name !== "saved") return;
    openPage(`/manager.html?view=read&id=${encodeURIComponent(current.bookmark.id)}`);
  }

  async function readPosts(tab: number, address: string) {
    try {
      const found = await read({ type: "pagePosts", tab, address });
      posts = found.status === "posts" && (found.count > 1 || found.repeated) ? { ...found, address } : undefined;
    } catch (error) {
      report(error);
    } finally {
      postsRead = true;
    }
  }

  function resetInto(name: string) {
    intoChoice = "new";
    intoName = name;
    intoTags = [];
    problem = "";
  }

  function openPosts() {
    if (posts === undefined) return;
    if (posts.count <= 1) {
      openTeach();
      return;
    }
    resetInto(postsCollection(posts.site, posts.host, new Date()));
    keepCollecting = false;
    panel = { name: "posts" };
    void readSuggestions();
  }

  function openTeach() {
    problem = "";
    panel = { name: "teach" };
  }

  function closePanel() {
    panel = undefined;
    problem = "";
  }

  function intoOptions(fallback: string): PostSaveOptions {
    const into: PostSaveOptions =
      intoChoice === "none" ? {} : intoChoice === "existing" && intoExisting !== "" ? { collection: intoExisting as Id } : { newCollection: intoName.trim() === "" ? fallback : intoName.trim() };
    return { ...into, ...(intoTags.length > 0 && { tags: [...intoTags] }) };
  }

  async function confirmPosts() {
    if (posts === undefined || tabId === undefined || busy) return;
    const fallback = postsCollection(posts.site, posts.host, new Date());
    if (keepCollecting) {
      await collectPosts(intoOptions(fallback));
      return;
    }
    busy = true;
    problem = "";
    try {
      const result = await request({ type: "savePosts", tab: tabId, address: posts.address, digest: posts.digest, ...intoOptions(fallback) });
      if (result.status === "changed") {
        posts = { ...posts, count: result.count, existing: result.existing, digest: result.digest };
        problem = "The page changed. Look again.";
        return;
      }
      if (result.status !== "saved") {
        problem = result.status === "missing" ? "That collection was removed." : "bkmrk found no posts to save. Has the page changed?";
        return;
      }
      posts = undefined;
      showSaved(result, undefined);
    } catch (error) {
      report(error);
      problem = "Couldn't save the posts.";
    } finally {
      busy = false;
    }
  }

  function showSaved(result: Parameters<typeof savedPostsText>[0], taught: string | undefined) {
    const done = result.status === "saved" ? result.done : undefined;
    if (result.status === "saved" && result.saved > 0) {
      panel = {
        name: "result",
        title: `Saved ${plural(result.saved, "post", "posts")}`,
        ...(result.collection !== undefined && { sub: `to ${result.collection}` }),
        lines: [...(result.existing > 0 ? [`${number.format(result.existing)} already saved.`] : []), ...(taught !== undefined ? [`bkmrk now finds posts on ${taught}.`] : [])],
        ...(done !== undefined && { undo: { group: done.group, redo: false }, batch: done.group }),
      };
    } else {
      panel = { name: "result", title: savedPostsText(result).replace(/\.$/, ""), lines: taught !== undefined ? [`bkmrk now finds posts on ${taught}.`] : [] };
    }
  }

  async function showSession(tab: number) {
    const found = await read({ type: "postSession", tab });
    if (found.status !== "running") throw new Error("the tab runs no collection");
    const { status, ...running } = found;
    void status;
    panel = undefined;
    openSession(tab, running);
  }

  function openSession(tab: number, found: PostSession) {
    session = { ...found, tab };
    intoChoice = found.options.collection !== undefined ? "existing" : found.options.newCollection !== undefined ? "new" : "none";
    intoName = found.options.newCollection ?? postsCollection(found.site, found.host, new Date());
    intoExisting = found.options.collection ?? "";
    intoTags = [...(found.options.tags ?? [])];
    problem = "";
    sessionLine = undefined;
    sessionState = undefined;
    const port = browser.tabs.connect(tab, { name: found.kind === "collect" ? COLLECT_PORT : PICK_PORT, frameId: 0 });
    sessionPort = port;
    port.onMessage.addListener((message: CollectState | PickState | SessionReply) => {
      if (message.type === "state") sessionState = message;
      else sessionReply?.(message);
    });
    port.onDisconnect.addListener(() => {
      // Reading the error marks it handled: a script that is gone is an outcome, not a failure.
      void browser.runtime.lastError;
      sessionPort = undefined;
      sessionReply?.({ type: "failed" });
      if (sessionLine !== undefined || panel?.name === "result") return;
      if (sessionState === undefined) {
        sessionLine = found.kind === "collect" ? "The page reloaded or closed, so the posts bkmrk collected are gone." : "The page reloaded or closed, so bkmrk stopped.";
        request({ type: "endPostSession", tab }).catch(report);
      } else sessionLine = "";
    });
  }

  const sessionInto = $derived.by(() => {
    if (session === undefined || intoChoice === "none") return undefined;
    if (intoChoice === "existing") return treeOrder(collections).find((entry) => entry.collection.id === intoExisting)?.path.join(" / ");
    return intoName;
  });

  function sessionSend(command: SessionCommand) {
    try {
      sessionPort?.postMessage(command);
    } catch {
      // A port the page closed reports itself through its disconnect.
    }
  }

  async function saveSession() {
    const port = sessionPort;
    const shown = sessionState;
    const running = session;
    if (port === undefined || shown === undefined || running === undefined || sessionCount === 0 || busy) return;
    busy = true;
    problem = "";
    const options = intoOptions(running.options.newCollection ?? postsCollection(running.site, running.host, new Date()));
    const reply = await new Promise<SessionReply>((resolve) => {
      sessionReply = resolve;
      const index = "chosen" in shown ? shown.chosen?.index : undefined;
      sessionSend({ type: "save", count: sessionCount, ...(index !== undefined && { index }), key: crypto.randomUUID(), options: $state.snapshot(options) });
    });
    sessionReply = undefined;
    busy = false;
    if (reply.type === "changed") problem = "The page changed. Look again.";
    else if (reply.type === "failed") problem = "Couldn't save the posts.";
    else if (reply.result.status === "missing") problem = "That collection was removed.";
    else {
      showSaved(reply.result, running.kind === "pick" ? running.host : undefined);
      session = undefined;
    }
  }

  function cancelSession() {
    sessionLine = "";
    sessionSend({ type: "cancel" });
  }

  async function collectPosts(options: PostSaveOptions) {
    if (tabId === undefined || busy) return;
    busy = true;
    try {
      const result = await request({ type: "collectPosts", tab: tabId, address: posts?.address ?? pageAddress, ...options });
      if (result.status === "none") {
        problem = "Couldn't start collecting on this page.";
        return;
      }
      await showSession(tabId);
    } catch (error) {
      report(error);
      problem = "Couldn't start collecting on this page.";
    } finally {
      busy = false;
    }
  }

  async function teachPosts() {
    if (posts === undefined || tabId === undefined || busy) return;
    busy = true;
    try {
      const result = await request({ type: "teachPosts", tab: tabId, address: posts.address, newCollection: postsCollection(posts.site, posts.host, new Date()) });
      if (result.status === "none") {
        problem = "Couldn't start on this page.";
        return;
      }
      await showSession(tabId);
    } catch (error) {
      report(error);
      problem = "Couldn't start on this page.";
    } finally {
      busy = false;
    }
  }

  let tabsTextOn = $state(false);

  async function askTabs() {
    if (windowId === undefined) return;
    try {
      const [count, { settings }] = await Promise.all([countTabs(windowId), read({ type: "settings" })]);
      tabsTextOn = settings.tabsText === "on";
      resetInto(tabsCollection(new Date()));
      intoChoice = "none";
      panel = { name: "tabs", count };
    } catch (error) {
      report(error);
      notice = { text: "Couldn't read the tabs.", failed: true };
    }
  }

  function setTabsText(on: boolean) {
    request({ type: "setSetting", key: "tabsText", value: on ? "on" : "off" }).catch(report);
  }

  /** Call it in a click or key handler, where the browser lets the page ask for access. */
  async function confirmTabs() {
    if (panel?.name !== "tabs" || windowId === undefined || busy) return;
    busy = true;
    problem = "";
    try {
      const result = await saveTabs(windowId, intoChoice === "new" ? intoName.trim() || tabsCollection(new Date()) : undefined, tabsTextOn);
      if (result.status !== "saved") {
        problem = tabsUnsavedText(result.status);
        return;
      }
      const { done } = result;
      const skipped = tabsSkippedText(result);
      const skippedLines = skipped === "" ? [] : [`${skipped}.`];
      const text = result.textRefused === true ? [TABS_TEXT_REFUSED] : result.read !== undefined ? [TABS_READING] : [];
      panel = {
        name: "result",
        title: result.saved === 0 ? "No new tabs to save" : `Saved ${plural(result.saved, "tab", "tabs")}`,
        ...(result.saved > 0 && result.collection !== undefined && { sub: `to ${result.collection}` }),
        lines: [...text, ...skippedLines],
        ...(done !== undefined && { undo: { group: done.group, redo: false }, batch: done.group }),
      };
      const shown = panel;
      result
        .read?.()
        .then((counts) => {
          if (panel === shown) panel = { ...shown, lines: [...(counts === undefined ? [] : [tabsReadText(counts)]), ...skippedLines] };
        })
        .catch((error: unknown) => {
          report(error);
          if (panel === shown) panel = { ...shown, lines: skippedLines };
        });
    } catch (error) {
      report(error);
      problem = "Couldn't save the tabs.";
    } finally {
      busy = false;
    }
  }

  function openPage(path: string) {
    // Chrome closes the popup when the new tab takes focus; Firefox leaves it open over the tab.
    void browser.tabs.create({ url: browser.runtime.getURL(path as "/manager.html") }).then(() => window.close());
  }

  function openManager() {
    openPage("/manager.html");
  }

  async function done() {
    if (current.name === "saved" && !(await commit(document.activeElement === titleInput ? "title" : "notes"))) return;
    window.close();
  }

  function primary() {
    if (session !== undefined) {
      if (sessionShown?.name === "picked" || sessionShown?.name === "paused" || sessionShown?.name === "stopped" || sessionShown?.name === "collecting") void saveSession();
      return;
    }
    if (panel?.name === "posts") void confirmPosts();
    else if (panel?.name === "tabs") void confirmTabs();
    else if (panel === undefined && current.name === "saved") void done();
  }

  function enter(): boolean {
    if (session !== undefined) {
      if (sessionShown?.name === "collecting") void saveSession();
      else return false;
      return true;
    }
    if (panel?.name === "teach") void teachPosts();
    else if (panel === undefined && current.name === "saved" && !holding && posts !== undefined) openPosts();
    else if (panel === undefined && current.name === "failed") void retry();
    else return false;
    return true;
  }

  function escape(): boolean {
    if (session !== undefined) {
      if (sessionShown?.name !== "picked" && sessionShown?.name !== "waiting") return false;
      cancelSession();
      return true;
    }
    if (panel !== undefined && panel.name !== "result") closePanel();
    else if (panel === undefined && current.name === "saving") window.close();
    else if (panel === undefined && current.name === "saved") void done();
    else return false;
    return true;
  }

  function onkeydown(event: KeyboardEvent) {
    keys.handle(event, {
      context: "popup",
      singleKeys,
      run(action) {
        switch (action) {
          case "popupClose":
            // The fields' own handlers ran first, so a tags field has already added its typed tag.
            primary();
            return true;
          case "popupRemove":
            if (current.name !== "saved" || holding || session !== undefined || panel !== undefined) return false;
            void remove();
            return true;
          case "popupEnter":
            return aimed(event.target, true) && enter();
          case "popupUndo":
            if (inTextField(event.target)) return false;
            if (footerUndo === undefined) return false;
            void footerUndoRun();
            return true;
          case "popupEscape":
            return escape();
          default:
            return false;
        }
      },
    });
  }

  async function readSettings() {
    try {
      singleKeys = (await read({ type: "settings" })).settings.singleKeys === "on";
    } catch (error) {
      report(error);
    }
  }

  async function readOpenKeys() {
    try {
      const shortcut = (await browser.commands.getAll()).find((command) => command.name === OPEN_MANAGER)?.shortcut;
      if (shortcut !== undefined && shortcut !== "") openKeys = shortcutText(shortcut, mac).replaceAll("+", mac ? "" : " ");
    } catch (error) {
      report(error);
    }
  }

  async function reselect() {
    await tick();
    if (titleInput !== undefined && document.activeElement === titleInput && !typedFields.has(titleInput)) selectAll(titleInput);
  }

  function selectAll(input: HTMLInputElement) {
    input.focus();
    input.select();
    // Selecting scrolls to the end of a long title; this shows its start.
    input.scrollLeft = 0;
  }

  const moreItems = $derived.by((): MenuItem[] => {
    const items: MenuItem[] = [];
    if (windowId !== undefined) items.push({ label: "Save all tabs", icon: "layers", run: () => void askTabs() });
    if (current.name === "saved") {
      items.push({ label: "Remove page text", icon: "file-text", disabled: words === undefined || words === 0, run: () => (confirmText = true) });
      if (thumbnails !== undefined) items.push({ label: "Save thumbnails", checked: thumbnails, checkbox: true, run: () => void setThumbnails(!thumbnails) });
      items.push({ label: "Remove", icon: "trash-2", danger: true, separated: true, action: "popupRemove", run: () => void remove() });
    }
    return items;
  });

  const focusAt = $derived.by((): string | undefined => {
    if (panel?.name === "result") return "open";
    if (session !== undefined) {
      const shown = sessionShown?.name;
      if (shown === undefined) return undefined;
      if (shown === "waiting") return "secondary";
      if (shown === "ended") return session.kind === "collect" ? "secondary" : "open";
      return "primary";
    }
    if (panel?.name === "teach") return "primary";
    if (panel !== undefined) return undefined;
    if (current.name === "removed") return current.undo === undefined ? "open" : "undo";
    if (current.name === "failed") return "primary";
    if (current.name === "unsaveable") return "open";
    return undefined;
  });

  $effect(() => {
    const target = focusAt;
    if (target !== undefined) void tick().then(() => document.querySelector<HTMLElement>(`[data-focus=${target}]`)?.focus());
  });

  $effect(() => {
    if (panel?.name === "posts") void tick().then(() => postsPanel?.focus());
    else if (panel?.name === "tabs") void tick().then(() => tabsPanel?.focus());
  });

  const followFocus = () => (fieldFocused = inTextField(document.activeElement));
  window.addEventListener("focusin", followFocus);
  window.addEventListener("focusout", () => void tick().then(followFocus));

  window.addEventListener("input", (event) => {
    if (event.target !== null) typedFields.add(event.target);
  }, { capture: true });

  void start();
  void readCollections();
  void readThumbnails();
  void readSettings();
  void readOpenKeys();
</script>

<svelte:window {onkeydown} />

{#snippet key(keys: string)}<Kbd keys={capText(keys, mac)} />{/snippet}

{#snippet openButton(primary: boolean)}
  <button type="button" class="btn" class:primary data-focus="open" onclick={once(openManager)}
    >Open bkmrk{#if openKeys !== undefined}<Kbd keys={openKeys} />{/if}</button
  >
{/snippet}

{#snippet undoButton(label: string, quiet = true)}
  <button type="button" class="btn" class:quiet data-focus="undo" aria-keyshortcuts={fieldFocused ? undefined : ariaKeys("Mod+Z", mac)} onclick={once(() => void footerUndoRun())}
    ><Icon name="undo-2" size={15} />{label}<span class="cap" class:off={fieldFocused}>{@render key("Mod+Z")}</span></button
  >
{/snippet}

{#snippet cancelButton(withKey: boolean, run: () => void)}
  <button type="button" class="btn quiet" data-focus="secondary" aria-keyshortcuts={withKey ? "Escape" : undefined} onclick={once(run)}>Cancel{#if withKey}{@render key("Escape")}{/if}</button>
{/snippet}

{#snippet more()}
  {#if session === undefined && panel === undefined && current.name === "saved" && !holding}
    <button type="button" class="btn icon quiet" bind:this={moreButton} title="More" aria-label="More" aria-haspopup="menu" aria-expanded={menuOpen} onclick={once(() => (menuOpen = !menuOpen))}
      ><Icon name="ellipsis" size={16} /></button
    >
  {/if}
{/snippet}

{#snippet banner()}
  {#if panel === undefined && session === undefined && current.name === "saved" && !holding && posts !== undefined}
    {#if posts.count > 1}
      <div class="banner">
        <Icon name="messages-square" size={15} /><span class="banner-text">{postsOffer(posts.count)}</span>
        <button type="button" class="btn sm" onclick={once(openPosts)}>Save posts</button>
      </div>
    {:else}
      <div class="banner quiet">
        <Icon name="messages-square" size={15} /><span class="banner-text">Posts on this page?</span>
        <button type="button" class="btn sm quiet" onclick={once(openTeach)}>Pick a post</button>
      </div>
    {/if}
  {:else if panel === undefined && session === undefined && current.name === "saved" && !holding && bannerRoom}
    <div class="banner room" aria-hidden="true"></div>
  {/if}
{/snippet}

{#snippet secondary()}
  {#if panel?.name === "result"}
    {#if panel.undo !== undefined}{@render undoButton(panel.undo.redo ? "Redo" : "Undo")}{/if}
  {:else if session !== undefined}
    {#if sessionShown?.name === "ended"}
      {#if session.kind === "collect"}<button type="button" class="btn" data-focus="secondary" onclick={once(() => void collectPosts(intoOptions(intoName)))}><Icon name="messages-square" size={15} />Collect again</button>{/if}
    {:else}
      {@render cancelButton(sessionShown?.name === "picked" || sessionShown?.name === "waiting", cancelSession)}
    {/if}
  {:else if panel !== undefined}
    {@render cancelButton(true, closePanel)}
  {:else if current.name === "saving" || (current.name === "saved" && holding)}
    {@render cancelButton(false, () => void cancelSave())}
  {:else if current.name === "saved"}
    {#if current.created}
      {#if saveDone !== undefined}{@render undoButton("Undo save")}{/if}
    {:else}
      <button type="button" class="btn" disabled={busy} onclick={once(() => void updateText())}><Icon name="refresh-cw" size={15} />Update from page</button>
    {/if}
  {:else if current.name === "removed"}
    {#if current.undo !== undefined}{@render undoButton("Undo", false)}{/if}
  {:else if current.name === "failed"}
    <button type="button" class="btn primary" data-focus="primary" aria-keyshortcuts="Enter" onclick={once(() => void retry())}><Icon name="refresh-cw" size={15} />Retry{@render key("Enter")}</button>
  {:else if current.name === "unsaveable"}
    {#if windowId !== undefined}<button type="button" class="btn quiet" onclick={once(() => void askTabs())}><Icon name="plus" size={15} />Save tabs</button>{/if}
  {/if}
{/snippet}

{#snippet primaryButton()}
  {#if panel?.name === "result"}
    {@render openButton(false)}
  {:else if session !== undefined}
    {#if sessionShown?.name === "collecting"}
      <button type="button" class="btn primary" data-focus="primary" aria-keyshortcuts="Enter" disabled={busy || sessionCount === 0} onclick={once(() => void saveSession())}>Stop and save{@render key("Enter")}</button>
    {:else if sessionShown?.name === "paused" || sessionShown?.name === "stopped"}
      <button type="button" class="btn primary" data-focus="primary" disabled={busy || sessionCount === 0} onclick={once(() => void saveSession())}>Save {plural(sessionCount, "post", "posts")}</button>
    {:else if sessionShown?.name === "picked"}
      <button type="button" class="btn primary" data-focus="primary" aria-keyshortcuts={ariaKeys("Mod+Enter", mac)} disabled={busy || sessionCount === 0} onclick={once(() => void saveSession())}
        >Save {plural(sessionCount, "post", "posts")}{@render key("Mod+Enter")}</button
      >
    {:else if sessionShown?.name === "ended"}
      {@render openButton(false)}
    {/if}
  {:else if panel?.name === "posts" && posts !== undefined}
    <button type="button" class="btn primary" data-focus="primary" aria-keyshortcuts={ariaKeys("Mod+Enter", mac)} disabled={busy} onclick={once(() => void confirmPosts())}
      >{keepCollecting ? "Start collecting" : `Save ${plural(posts.count, "post", "posts")}`}{@render key("Mod+Enter")}</button
    >
  {:else if panel?.name === "teach"}
    <button type="button" class="btn primary" data-focus="primary" aria-keyshortcuts="Enter" disabled={busy} onclick={once(() => void teachPosts())}>Start{@render key("Enter")}</button>
  {:else if panel?.name === "tabs"}
    <button type="button" class="btn primary" data-focus="primary" aria-keyshortcuts={ariaKeys("Mod+Enter", mac)} disabled={busy} onclick={once(() => void confirmTabs())}
      >Save {plural(panel.count, "tab", "tabs")}{@render key("Mod+Enter")}</button
    >
  {:else}
    {@render openButton(current.name === "unsaveable")}
  {/if}
{/snippet}

{#snippet titleField()}
  <input
    id="title"
    class="title-field"
    type="text"
    aria-label="Title"
    bind:this={titleInput}
    bind:value={title}
    readonly={current.name !== "saved"}
    oninput={(event) => draft("title", event.currentTarget.value)}
    onchange={commitOnChange}
    onkeydown={onTitleKey}
    use:selectAll
    aria-describedby={failedField === "title" ? "title-error" : undefined}
  />
  {#if failedField === "title"}<p id="title-error" class="failed" role="alert">Couldn't save the title.</p>{/if}
{/snippet}

<Shell mark={header.mark} title={header.title} sub={header.sub} subTitle={header.subTitle} {more} {banner} secondary={secondary} primary={primaryButton} {notice} ondismiss={() => (notice = undefined)}>
  {#if panel?.name === "result"}
    {#each panel.lines as line (line)}<p class="line">{line}</p>{/each}
    {#if batchLines.length > 0}<RuleLines lines={batchLines} onundo={(group) => void undoGroup({ group: group as Id, redo: false })} />{/if}
  {:else if session !== undefined}
    {#if sessionShown !== undefined && !(sessionShown.name === "ended" && sessionShown.line === "")}
      <SessionView
        kind={session.kind}
        host={session.host}
        shown={sessionShown}
        into={sessionInto}
        {collections}
        bind:choice={intoChoice}
        bind:name={intoName}
        bind:existingId={intoExisting}
        bind:tags={intoTags}
        {suggestions}
        onfocustags={readSuggestions}
        {busy}
        {problem}
        onwider={() => sessionSend({ type: "wider" })}
        onnarrower={() => sessionSend({ type: "narrower" })}
      />
    {/if}
  {:else if panel?.name === "posts" && posts !== undefined}
    <PostsPanel
      bind:this={postsPanel}
      count={posts.count}
      existing={posts.existing}
      {collections}
      bind:choice={intoChoice}
      bind:name={intoName}
      bind:existingId={intoExisting}
      bind:tags={intoTags}
      {suggestions}
      onfocustags={readSuggestions}
      bind:collect={keepCollecting}
      {problem}
      onteach={openTeach}
    />
  {:else if panel?.name === "teach"}
    <section class="teach-panel" aria-label="Pick a post">
      <div class="teach" aria-hidden="true">
        <span class="row"></span><span class="row picked"></span><span class="row"></span>
        <span class="pointer"><Icon name="mouse-pointer-click" size={18} /></span>
      </div>
      <p class="line">Click any post on the page, and bkmrk will find the others like it.</p>
      {#if problem}<p class="failed" role="alert">{problem}</p>{/if}
    </section>
  {:else if panel?.name === "tabs"}
    <TabsPanel bind:this={tabsPanel} count={panel.count} {collections} bind:choice={intoChoice} bind:name={intoName} bind:text={tabsTextOn} ontext={setTabsText} {problem} />
  {:else if current.name === "saving" || current.name === "saved"}
    <PageCard
      address={current.name === "saved" ? current.bookmark.address : pageAddress}
      icon={images.icon}
      thumbnail={images.thumbnail}
      excerpt={(current.name === "saved" && current.bookmark.details !== undefined && "description" in current.bookmark.details ? current.bookmark.details.description : undefined) ?? excerpt} loading={current.name === "saving" || holding} title={titleField} />
    {#if current.name === "saved" && !holding}
      <SavedView
        bookmark={current.bookmark}
        bind:notes
        notesFailed={failedField === "notes"}
        onnotesinput={(value) => draft("notes", value)}
        onnoteschange={() => void commit("notes")}
        {collections}
        {suggestions}
        {learned}
        {ruleTags}
        {ruleCollections}
        onfocustags={focusTags}
        onblurtags={() => (tagsFocused = false)}
        {update}
        {createCollection}
        {rules}
        {ruleRows}
        onundorule={(group) => void undo({ group: group as Id, redo: false })}
        oncopy={() => void copy()}
        onread={openReader}
        onstar={() => current.name === "saved" && void flag({ starred: !current.bookmark.starred })}
        onarchive={() => current.name === "saved" && void flag({ archived: !current.bookmark.archived })}
        {failed}
        posts={posts !== undefined && posts.count > 1}
        {confirmText}
        onconfirmtext={(removing) => void removeText(removing)}
      />
    {/if}
  {:else if current.name === "removed"}
    <div class="indent">
    <p class="removed-title">{current.bookmark.title || current.bookmark.address}</p>
    <p class="line">It stays in Removed until you restore it.</p>
    </div>
  {:else if current.name === "failed"}
    {@const shown = shownAddress(pageAddress)}
    {#if pageAddress !== ""}
      <p class="address indent" title={pageAddress}>
        <span class="letter" aria-hidden="true">{(shown.host[0] ?? "?").toUpperCase()}</span><span class="host">{shown.host}</span><span class="start">{shown.start}</span><span class="end">{shown.end}</span>
      </p>
    {/if}
  {/if}
</Shell>

{#if menuOpen && moreButton !== undefined}
  <Menu anchor={moreButton} label="More" items={moreItems} onclose={() => (menuOpen = false)} />
{/if}

<style>
  p {
    margin: 0;
  }

  .cap {
    display: inline-flex;
  }

  .cap.off {
    visibility: hidden;
  }

  .line {
    color: var(--text2);
  }

  .line + .line {
    margin-top: 4px;
  }

  .failed {
    margin-top: 4px;
    color: var(--danger);
    font-size: var(--fs-sm);
  }

  .banner {
    display: flex;
    flex: none;
    align-items: center;
    gap: 8px;
    box-sizing: border-box;
    height: 40px;
    margin: 0 14px 10px;
    padding: 6px 6px 6px 11px;
    border-radius: var(--r-md);
    background: var(--tint);
    color: var(--text);
  }

  .banner.quiet {
    background: var(--sunk);
    color: var(--text2);
  }

  .banner > :global(svg) {
    flex: none;
    color: var(--accent);
  }

  .banner.room {
    background: none;
  }

  .banner-text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    font-weight: 550;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .title-field {
    box-sizing: border-box;
    width: calc(100% + 8px);
    margin: 0 -4px;
    padding: 1px 4px;
    border: 1px solid transparent;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: 14px;
    font-weight: 650;
    text-overflow: ellipsis;
  }

  .title-field:hover {
    border-color: var(--line);
  }

  .title-field:focus-visible,
  .title-field:focus {
    border-color: var(--accent);
    outline: var(--focus);
    outline-offset: 0;
    text-overflow: clip;
  }

  .indent {
    padding-left: 28px;
  }

  .removed-title {
    margin-bottom: 4px;
    overflow: hidden;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .address {
    display: flex;
    align-items: center;
    min-width: 0;
    color: var(--muted);
    font-size: 12.5px;
    white-space: nowrap;
  }

  .host {
    flex: none;
    max-width: 100%;
    overflow-wrap: anywhere;
    white-space: normal;
  }

  .start {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .end {
    flex: none;
  }

  .letter {
    display: inline-grid;
    flex: none;
    place-items: center;
    width: 14px;
    height: 14px;
    margin-right: 6px;
    border-radius: var(--r-xs);
    background: var(--thumb-b);
    color: var(--text);
    font-size: 9.5px;
    font-weight: 650;
  }

  .teach {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-bottom: 12px;
    padding: 12px 46px;
    border-radius: var(--r-lg);
    background: var(--sunk);
  }

  .row {
    height: 30px;
    border: 1px solid var(--line);
    border-radius: var(--r-sm);
    background: var(--bg) linear-gradient(var(--thumb-a), var(--thumb-a)) no-repeat 34px 50% / calc(100% - 46px) 6px;
  }

  .row.picked {
    border: 2px solid var(--accent);
  }

  .pointer {
    position: absolute;
    top: 30px;
    right: 56px;
    color: var(--text);
  }

  :global(.foot .btn kbd) {
    margin-left: 4px;
  }
</style>
