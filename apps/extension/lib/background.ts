import {
  bulkChanges,
  checkPatternRow,
  collectionNameTaken,
  compileQuery,
  collectionParents,
  countWords,
  detailsSubstance,
  deleteCollectionChanges,
  hostPostSite,
  isId,
  isLive,
  isStarred,
  LEARNED_SUGGESTIONS,
  linkView,
  LOCAL_CALENDAR,
  normalizeAddress,
  normalizeName,
  normalizeTag,
  OpError,
  parseQuery,
  prepareDetails,
  preparePageText,
  queryHas,
  removeTagChanges,
  renameTagChanges,
  savedBookmark,
  savedMonths,
  savedSearchNameTaken,
  searchPlan,
  stampTime,
  truncatePageText,
  HISTORY_KEPT_MS,
  type Actor,
  type AnyRecord,
  type Bookmark,
  type BookmarkDetails,
  type Change,
  type Collection,
  type Filter,
  type GroupInfo,
  type Id,
  type Kind,
  type LibraryView,
  type LinkRow,
  type ListedView,
  type ListSort,
  type LogEntry,
  type PostPattern,
  type RecordReader,
  type RulePermission,
  type SavedFilter,
  type SearchPlan,
  type SkipReason,
  type Stamp,
  type Store,
  type Stored,
  type SuggestedTag,
} from "@bkmrk/core";
import { unreachableAddress } from "@bkmrk/rules";
import type { EngineReply, EngineRequest } from "@bkmrk/search-engine";
import type { IndexedDbStore, StoredImage, StoreReader } from "@bkmrk/storage";
import type { Browser } from "wxt/browser";
import { countSaved, preparePosts, savedBefore, savePosts, type PreparedPost } from "./post-saves.ts";
import type { PostSessions } from "./post-sessions.ts";
import type {
  AddressProblem,
  BookmarkView,
  ChangeNotice,
  CollectionProblem,
  CollectionView,
  Done,
  Edit,
  EditField,
  EditFields,
  EditReply,
  EditResults,
  EditVersions,
  HistoryChange,
  HistoryGroup,
  HistoryValue,
  PageCapture,
  PageDetailsCapture,
  PagePostsCapture,
  PostSaveOptions,
  PostSession,
  PostsSaved,
  Request,
  Result,
  RuleEditReply,
  RuleEditResults,
  RuleField,
  RuleFields,
  RuleStop,
  RuleVersions,
  SavedSearchProblem,
  SavedSearchView,
} from "./protocol.ts";
import { CHANGES_CHANNEL, EXCERPT_LENGTH, isEdit, isRuleEdit, OPEN_LIMIT, PAGE_TEXTS_LENGTH, SEARCH_PAGE, withoutFields } from "./protocol.ts";
import { OMNIBOX_SUGGESTIONS, type OmniboxPage } from "./omnibox.ts";
import { LISTED_ICONS, type CapturePart, type ImageRequest, type ImageSource, type PageOffer } from "./capture-reader.ts";
import { decodePageImages, encodeThumbnail, fromBase64, isPageImages, SCREEN_SOURCE, type Encoded } from "./images.ts";
import { compileRule, fieldVersion, listedAmong, listedTest, listRules, readRule, removeRule, ruleSamples, scopeIds, writeNetwork, writeRuleDraft, writeTrigger, type ListedCheck } from "./rule-records.ts";
import { RULE_REMOVED, type RuleJobs } from "./rule-jobs.ts";
import type { RuleRunner } from "./rule-runner.ts";
import type { SearchEngine } from "./search.ts";
import { applyRule, createRule, dryRun, runRule, suggestUpTo, type SuggestTags } from "./rules.ts";
import { listTabs, type TabRead, type TabSaveNote, type TabSaveOptions, type TabSaves, type TabsRead, type TabsSaved } from "./tabs.ts";
import type { Backups } from "./backup.ts";
import { dataConsent } from "./data-consent.ts";
import { LINK_DATA } from "./data-types.ts";
import { linksOn, type LinkChecks } from "./links.ts";
import { removedPage, restoreRemoved } from "./removed.ts";
import { pruneHistory } from "./rule-runs.ts";
import type { Triggers } from "./triggers.ts";

const USER: Actor = { type: "user" };

async function viewOf(store: IndexedDbStore, bookmark: Bookmark): Promise<BookmarkView> {
  const [row] = await store.details([bookmark.id]);
  return view(bookmark, row?.details);
}

function view(bookmark: Bookmark, details?: BookmarkDetails, row?: LinkRow): BookmarkView {
  const link = linkView(row, bookmark.address);
  return {
    id: bookmark.id,
    address: bookmark.address,
    title: bookmark.title,
    notes: bookmark.notes,
    tags: [...bookmark.tags],
    collections: [...bookmark.collections],
    archived: bookmark.archived,
    starred: isStarred(bookmark),
    createdAt: bookmark.createdAt,
    ...(details !== undefined && { details }),
    ...(link !== undefined && { link }),
    versions: { title: fieldVersion(bookmark, "title"), address: fieldVersion(bookmark, "address"), notes: fieldVersion(bookmark, "notes") },
  };
}

export interface Services {
  store(): Promise<IndexedDbStore>;
  /**
   * Calls the capture script's reader in a tab's top frame. A `text` call
   * injects the script, so it comes first. Resolves with `null`, without
   * reading the document, when the document's address doesn't normalize to
   * `address`. `pattern` is the one the user taught for the page's host.
   * Rejects when the browser doesn't let it run there.
   */
  inject(tab: number, address: string, part: CapturePart, pattern?: PostPattern): Promise<unknown>;
  /** Starts `entrypoints/post-collector.ts` in a tab's top frame; resolves with whether it runs. Rejects when the browser doesn't let it run there. */
  collect(tab: number, address: string, options: PostSaveOptions, pattern?: PostPattern): Promise<unknown>;
  /** Starts `entrypoints/post-picker.ts` in a tab's top frame; resolves with whether it runs. Rejects when the browser doesn't let it run there. */
  teach(tab: number, address: string, options: PostSaveOptions): Promise<unknown>;
  /** Calls the image script's reader in a tab's top frame. A `list` request injects the script, so it comes first. Rejects when the browser doesn't let it run there. */
  injectImages(tab: number, request: ImageRequest): Promise<unknown>;
  /** Rejects for a tab that is gone. */
  tab(tab: number): Promise<TabState>;
  /** A JPEG `data:` address of what the window's active tab shows; rejects without access to that tab. */
  screenshot(window: number): Promise<string>;
  /** `moved` reports whether any tab was activated or tab `tab` navigated since the call. */
  watchTab(tab: number): { moved(): boolean; stop(): void };
  engine: SearchEngine;
  rules: RuleRunner;
  jobs: RuleJobs;
  triggers: Triggers;
  tabs: TabSaves;
  backups: Backups;
  links: LinkChecks;
  sessions: PostSessions;
  wrote(): void;
  rulesWritten(): void;
}

/** One engine request per bookmark, so a search waits for one bookmark's suggestions at most and a canceled run stops between them. */
export function engineSuggest(engine: SearchEngine): SuggestTags {
  return async (ids, signal) => {
    const suggested = new Map<Id, readonly SuggestedTag[]>();
    if (!LEARNED_SUGGESTIONS) return { suggested, building: false };
    for (const id of new Set(ids)) {
      signal.throwIfAborted();
      const reply = await engine.request({ type: "suggestTags", ids: [id] });
      if (reply.building) return { suggested: new Map(), building: true };
      for (const [found, tags] of reply.suggestions) suggested.set(found, tags);
    }
    return { suggested, building: false };
  };
}

export interface TabState {
  url?: string | undefined;
  favIconUrl?: string | undefined;
  active: boolean;
  windowId: number;
  /** `unloaded` for a tab the browser hasn't loaded, as after a session restore. */
  status?: string | undefined;
  discarded?: boolean | undefined;
}

export interface Origin {
  popup: boolean;
}

const MAX_PAGE = 200;

export async function handle(services: Services, message: Request, origin: Origin = { popup: false }): Promise<Result> {
  const notify = notifier(services, origin);
  switch (message.type) {
    case "save": {
      const { result, since } = await save(services, message, notify);
      if (result.status === "created" && since !== undefined) {
        const { id } = result.bookmark;
        const captured =
          message.tab === undefined
            ? Promise.resolve()
            : capture(services, message.tab, id, origin).catch((error: unknown) => console.error("capture failed:", error));
        // Save rules run after the reply, once the page's text is stored or its capture gave up.
        services.triggers.saved(id, since, captured).catch((error: unknown) => console.error("running save rules failed:", error));
        if (message.tab !== undefined) readImages(services, message.tab, id);
      }
      return result;
    }
    case "saveTabs":
      return services.tabs.request(message.job, {
        window: message.window,
        ...(message.collection !== undefined && { collection: message.collection }),
        ...(message.text === true && { text: true }),
        popup: origin.popup,
      });
    case "saveTabsRefused":
      await services.tabs.refuse(message.job);
      return {};
    case "tabsRead":
      return services.tabs.read(message.job);
    case "siteAccess":
      // Before any await, so the background is already asking when the page requests the grant.
      if (message.asker === "links") {
        services.tabs.linksAsking();
        return { held: false };
      }
      if (message.granted === undefined) {
        services.tabs.asking();
        return { held: false };
      }
      return { held: await services.tabs.answered(message.granted, message.confirmed === true) };
    case "pagePosts":
      return pagePosts(services, message.tab, message.address);
    case "savePosts": {
      const read = await tabPosts(services, message.tab, message.address);
      if (read === undefined || read.posts.length === 0) return { status: "none" };
      const digest = await postsDigest(read.posts);
      if (digest !== message.digest) return { status: "changed", count: read.posts.length, existing: await countSaved(await services.store(), read.posts), digest };
      return writePosts(services, read.posts, saveOptions(message), origin);
    }
    case "collectPosts":
      return collectPosts(services, message.tab, message.address, saveOptions(message));
    case "teachPosts":
      return teachPosts(services, message.tab, message.address, saveOptions(message));
    case "postSession": {
      const session = await services.sessions.get(message.tab);
      return session === undefined ? { status: "none" } : { status: "running", ...session };
    }
    case "endPostSession":
      await services.sessions.end(message.tab);
      return {};
    case "patterns":
      return { patterns: (await (await services.store()).patterns()).map(({ host, taught }) => ({ host, taught })).sort((a, b) => a.host.localeCompare(b.host)) };
    case "removePattern":
      return { removed: await (await services.store()).removePattern(message.host) };
    case "capture": {
      readImages(services, message.tab, message.id);
      const { result, fresh, since } = await capturePage(services, message.tab, message.id, origin);
      if (fresh && since !== undefined) services.triggers.updated(message.id, since).catch((error: unknown) => console.error("running save rules failed:", error));
      return result;
    }
    case "removeDetails": {
      const removed = await (await services.store()).removeDetails(message.id);
      if (removed) announceDetails([message.id]);
      return { removed };
    }
    case "removeThumbnail": {
      const removed = await (await services.store()).removeThumbnail(message.id);
      if (removed) announceImages([message.id]);
      return { removed };
    }
    case "thumbnails":
      return { on: await (await services.store()).thumbnails() };
    case "setThumbnails": {
      const store = await services.store();
      await store.setThumbnails(message.on);
      const { id, tab } = message;
      if (message.on && id !== undefined && tab !== undefined) readImages(services, tab, id);
      return {};
    }
    case "textWords": {
      const text = await (await services.store()).text(message.id);
      return { words: countWords(text ?? "") };
    }
    case "textExcerpt": {
      const text = (await (await services.store()).text(message.id)) ?? "";
      return { words: countWords(text), excerpt: text.length <= EXCERPT_LENGTH ? text : truncatePageText(text, Infinity, EXCERPT_LENGTH) };
    }
    case "suggestTags": {
      if (!isId(message.id) || !LEARNED_SUGGESTIONS) return { tags: [] };
      const { suggestions } = await services.engine.request({ type: "suggestTags", ids: [message.id] });
      return { tags: suggestions[0]?.[1] ?? [] };
    }
    case "pageText": {
      const [found] = await (await services.store()).textsOf([message.id]);
      if (found === undefined || !isLive(found.bookmark)) return { bookmark: null, text: "", words: 0 };
      return { bookmark: view(found.bookmark, found.details), text: found.text, words: countWords(found.text) };
    }
    case "search":
      return search(services, message);
    case "searchPosition": {
      // An address can name a bookmark with a malformed id, which no search lists.
      if (!isId(message.id)) return { position: null, building: false, generation: "" };
      const { query, prefix, filter } = await requestPlan(services, message);
      return services.engine.request({ type: "position", query, prefix, filter, ...(message.sort !== undefined && { sort: message.sort }), id: message.id });
    }
    case "aggregate": {
      const { tags, sites, kinds, collections } = message;
      const { query, prefix, filter } = await requestPlan(services, message);
      const months = message.months === true && message.saved === undefined ? savedMonths(LOCAL_CALENDAR, Date.now()) : undefined;
      const { months: counted, ...reply } = await services.engine.request({
        type: "aggregate",
        query,
        prefix,
        filter,
        ...(tags !== undefined && { tags }),
        ...(sites !== undefined && { sites }),
        ...(kinds !== undefined && { kinds }),
        ...(collections !== undefined && { collections }),
        ...(months !== undefined && { months: months.starts }),
        ...(message.saved !== undefined && { months: message.saved }),
      });
      if (message.saved !== undefined) return { ...reply, saved: counted ?? [] };
      if (months === undefined || counted === undefined) return reply;
      const labels = new Map(months.starts.map((start, i) => [start, months.labels[i] as string]));
      return { ...reply, months: counted.map(([start, count]): [string, number] => [labels.get(start) as string, count]) };
    }
    case "bookmarks": {
      const store = await services.store();
      const [found, details, links] = await Promise.all([store.getMany("bookmark", message.ids), store.details(message.ids), store.linkRows(message.ids)]);
      return { bookmarks: found.map((bookmark, i) => (bookmark !== undefined && isLive(bookmark) ? view(bookmark, details[i]?.details, links[i]) : null)) };
    }
    case "collections":
      return { collections: collectionViews(await (await services.store()).collections()) };
    case "counts": {
      const store = await services.store();
      const [counts, broken, on, consent] = await Promise.all([services.engine.request({ type: "counts" }), brokenCount(store), linksOn(store), dataConsent(LINK_DATA)]);
      return { ...counts, broken, linkCheck: on && consent === "given", ...(on && consent !== "given" && { linkPaused: consent }) };
    }
    case "ruleAccess":
      return { access: await services.tabs.ruleAccess() };
    case "linkSummary":
      return linkSummary(services);
    case "checkAllLinks":
      await services.links.queueAll();
      return linkSummary(services);
    case "summary": {
      if (message.view === undefined && message.query === undefined) return services.engine.request({ type: "summary", ids: message.ids });
      const listed = message.view === undefined ? undefined : await requestPlan(services, { query: "", view: message.view });
      const searched = message.query === undefined ? undefined : await requestPlan(services, { query: message.query, ...(message.view !== undefined && { view: message.view }) });
      return services.engine.request({
        type: "summary",
        ids: message.ids,
        ...(listed !== undefined && { filter: listed.filter }),
        ...(searched !== undefined && { query: searched.query, prefix: searched.prefix, queryFilter: searched.filter }),
      });
    }
    case "bulk":
      return bulk(services, message, notify);
    case "savedSearches": {
      const searches = (await (await services.store()).filters()).filter(isLive).map(searchView);
      return { searches: searches.sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1)) };
    }
    case "savedSearchCounts":
      return savedSearchCounts(services, message.ids as Id[]);
    case "saveSearch":
    case "updateSearch":
      return writeSearch(await services.store(), message, notify);
    case "deleteSearch": {
      const store = await services.store();
      const record = await store.get("filter", message.id as Id);
      if (record === undefined || !isLive(record)) return { status: "missing" };
      const stored = await store.apply([{ kind: "filter", type: "delete", id: record.id }], { actor: USER });
      notify(stored);
      return { status: "deleted", done: doneOf(stored).done as Done };
    }
    case "createCollection":
    case "renameCollection":
    case "moveCollection":
      return writeCollection(await services.store(), message, notify);
    case "deleteCollection":
      return deleteCollection(await services.store(), message.id, notify);
    case "renameTag":
      return renameTag(await services.store(), message.from, message.to, notify);
    case "removeTag": {
      const stored = await (await services.store()).applyPlanned(async (reader) => removeTagChanges(await reader.bookmarksTagged(message.tag), message.tag), {
        actor: USER,
      });
      notify(stored);
      return { changed: changedBookmarks(stored), ...doneOf(stored) };
    }
    case "undo":
      return undo(await services.store(), message, notify);
    case "history":
      return history(await services.store(), message);
    case "historyChanges":
      return historyChanges(await services.store(), message);
    case "searchStats":
      return services.engine.stats();
    case "searchHolds":
      return services.engine.request({ type: "inDictionary", term: message.term });
    case "ruleDryRun": {
      const store = await services.store();
      let permissions = message.permissions;
      if (message.rule !== undefined) {
        const rule = await store.get("rule", message.rule);
        if (rule === undefined || !isLive(rule)) return { results: [], claimed: message.claimed ?? [], logsTruncated: false, stopped: RULE_REMOVED, permissions: [], digest: "" };
        permissions = [...rule.permissions] as RulePermission[];
      }
      const job = services.jobs.start(message.job, message.rule === undefined ? undefined : { rule: message.rule, permissions: permissions ?? [] });
      try {
        if (message.rule !== undefined) services.jobs.check(job, await store.get("rule", message.rule));
        return await dryRun(store, services.rules, message, permissions ?? [], { signal: job.signal, ...suggestUpTo(engineSuggest(services.engine), message.total ?? message.ids.length) });
      } finally {
        services.jobs.end(message.job, job);
      }
    }
    case "ruleApply": {
      const store = await services.store();
      const rule = await store.get("rule", message.rule);
      if (rule === undefined || !isLive(rule)) return { status: "stopped", ...RULE_REMOVED };
      const job = services.jobs.start(message.job, { rule: rule.id, permissions: rule.permissions });
      try {
        services.jobs.check(job, await store.get("rule", rule.id));
        const { result, applied } = await applyRule(store, services.rules, message, { signal: job.signal, suggest: engineSuggest(services.engine) }, async (view) => (await ruleScope(services, view)).ids);
        if (applied === undefined) return result;
        notify(applied);
        return { ...result, ...doneOf(applied) };
      } finally {
        services.jobs.end(message.job, job);
      }
    }
    case "ruleRun": {
      const store = await services.store();
      const rule = await store.get("rule", message.rule);
      if (rule === undefined || !isLive(rule)) return { status: "stopped", ...RULE_REMOVED };
      const job = services.jobs.start(message.job, { rule: rule.id, permissions: rule.permissions });
      try {
        services.jobs.check(job, await store.get("rule", rule.id));
        const scope = await runScope(services, message, job.signal);
        if (scope === undefined) return { status: "stopped", ...(job.signal.reason as RuleStop) };
        if (scope.problem !== undefined) return { status: "problem", problem: scope.problem };
        const outcome = await runRule(store, services.rules, rule, scope.ids, { signal: job.signal, ...suggestUpTo(engineSuggest(services.engine), scope.ids.length) }, { group: store.newId(), ...(scope.check !== undefined && { listed: scope.check }) });
        if (outcome.status === "removes") throw new Error("a run without a removal limit refused removals");
        if (outcome.status !== "applied") return outcome;
        if (outcome.applied !== undefined) notify(outcome.applied);
        const { totals } = outcome;
        return {
          status: "applied",
          ran: totals.ran,
          changed: totals.written,
          moved: totals.moved,
          failed: totals.failed,
          ...(outcome.applied && doneOf(outcome.applied)),
        };
      } finally {
        services.jobs.end(message.job, job);
      }
    }
    case "ruleCancel":
      return { canceled: services.jobs.cancel(message.job) };
    case "ruleJobs":
      return { jobs: services.jobs.ids() };
    case "ruleCreate": {
      const { result, applied } = await createRule(await services.store(), message);
      notify(applied);
      return result;
    }
    case "rules":
      return listRules(await services.store());
    case "rule":
      return { rule: await readRule(await services.store(), message.id) };
    case "ruleCompile":
      return compileRule(services.rules, message.source);
    case "ruleScope":
      return ruleScope(services, message.view);
    case "openList": {
      const scope = await runScope(services, message);
      if (scope?.problem !== undefined) return { total: 0, pages: [], problem: scope.problem };
      const ids = scope?.ids ?? [];
      const store = await services.store();
      const bookmarks = await store.db.bookmarks.bulkGet(ids.slice(0, OPEN_LIMIT));
      return { total: ids.length, pages: bookmarks.flatMap((bookmark) => (bookmark !== undefined && isLive(bookmark) ? [{ address: bookmark.address, title: bookmark.title }] : [])) };
    }
    case "listed": {
      const scope = await runScope(services, message);
      return { ids: scope?.ids ?? [], ...(scope?.problem !== undefined && { problem: scope.problem }) };
    }
    case "pageTexts":
      return pageTexts(await services.store(), message.ids, message.text);
    case "ruleSamples":
      return ruleSamples(await services.store());
    case "removed":
      return removedPage(await services.store(), message);
    case "restore": {
      const { stored, taken } = await restoreRemoved(await services.store(), message.ids);
      notify(stored);
      return { restored: changedBookmarks(stored), taken, ...doneOf(stored) };
    }
    case "settings":
      return services.backups.view();
    case "setSetting":
      return services.backups.set(message.key, message.value as never);
    case "backupNow": {
      const status = await services.backups.run(true);
      return { status: status === "saved" ? "saved" : "failed", view: await services.backups.view() };
    }
    case "dismissReminder":
      return services.backups.dismiss();
  }
}

async function brokenCount(store: IndexedDbStore): Promise<number> {
  const { broken } = await store.linkSets(["broken"]);
  const bookmarks = await store.getMany("bookmark", broken);
  return bookmarks.filter((bookmark) => bookmark !== undefined && !bookmark.archived).length;
}

const BROKEN: Filter = { type: "link", status: "broken" };

async function baseView(store: Store, view: ListedView): Promise<LibraryView | undefined> {
  if (view.type === "broken") return { type: "all" };
  if (view.type !== "saved") return view;
  const record = await store.get("filter", view.id);
  return record === undefined || !isLive(record) ? undefined : record.view;
}

const NOTHING: Filter = { type: "or", filters: [] };

/**
 * What the engine runs for a request that reads what a view lists. `base`
 * leaves out the typed filters, to count the view's total. A saved search
 * that doesn't exist matches nothing.
 */
async function requestPlan(services: Services, message: { query: string; view?: ListedView; filter?: Filter }): Promise<SearchPlan & { base: Filter; archived: boolean }> {
  if (message.view?.type === "broken") {
    const filter = message.filter === undefined ? BROKEN : { type: "and" as const, filters: [BROKEN, message.filter] };
    return requestPlan(services, { query: message.query, view: { type: "all" }, filter });
  }
  const typed = parseQuery(message.query);
  let view: LibraryView | undefined = message.view?.type === "saved" ? undefined : message.view;
  let saved: ReturnType<typeof parseQuery> | undefined;
  if (message.view?.type === "saved") {
    const record = await (await services.store()).get("filter", message.view.id);
    if (record === undefined || !isLive(record)) return { query: "", prefix: false, filter: NOTHING, problems: [], base: NOTHING, archived: false };
    view = record.view;
    saved = parseQuery(record.query);
  }
  const named = queryHas(typed, "in") || (saved !== undefined && queryHas(saved, "in"));
  const context = { now: Date.now(), ...(named && { collections: collectionViews(await (await services.store()).collections()) }) };
  const compiled = compileQuery(typed, context);
  const savedCompiled = saved === undefined ? undefined : compileQuery(saved, { ...context, prefix: false });
  const plan = searchPlan(view, compiled, savedCompiled);
  const { filter: base } = searchPlan(view, { words: "", prefix: false, filter: { type: "all" }, problems: [], archived: compiled.archived }, savedCompiled);
  const own = (filter: Filter): Filter => (message.filter === undefined ? filter : { type: "and", filters: [filter, message.filter] });
  return { ...plan, filter: own(plan.filter), base: own(base), archived: compiled.archived || savedCompiled?.archived === true };
}

async function savedSearchCounts(services: Services, ids: readonly Id[]): Promise<Result<Extract<Request, { type: "savedSearchCounts" }>>> {
  const store = await services.store();
  const records = (await store.getMany("filter", [...new Set(ids)])).filter((record): record is SavedFilter => record !== undefined && isLive(record));
  const queries = records.map((record) => parseQuery(record.query));
  const named = queries.some((query) => queryHas(query, "in"));
  const context = { now: Date.now(), ...(named && { collections: collectionViews(await store.collections()) }) };
  const empty = compileQuery(parseQuery(""), context);
  const searches = records.map((record, i) => {
    const { query, prefix, filter } = searchPlan(record.view, empty, compileQuery(queries[i] as ReturnType<typeof parseQuery>, { ...context, prefix: false }));
    return { query, prefix, filter };
  });
  const { counts, building } = await services.engine.request({ type: "matchCounts", searches });
  return { counts: records.map((record, i) => [record.id, counts[i] ?? 0]), building };
}

function searchView(record: SavedFilter): SavedSearchView {
  return { id: record.id, name: record.name, query: record.query, view: record.view };
}

type SearchWrite = Extract<Request, { type: "saveSearch" | "updateSearch" }>;

async function writeSearch(store: IndexedDbStore, message: SearchWrite, notify: Notify): Promise<Result<SearchWrite>> {
  let name: string | undefined;
  if (message.name !== undefined) {
    try {
      name = normalizeName(message.name);
    } catch {
      return { status: "invalid" };
    }
  }
  const id = message.type === "saveSearch" ? store.newId() : (message.id as Id);
  let problem: SavedSearchProblem | "missing" | undefined;
  let stored: Stored;
  try {
    stored = await store.applyPlanned(async (reader) => {
      problem = undefined;
      if (message.type === "updateSearch") {
        const record = await reader.get("filter", id);
        if (record === undefined || !isLive(record)) {
          problem = "missing";
          return [];
        }
      }
      if (name !== undefined && savedSearchNameTaken(await reader.filters(), name, id)) {
        problem = "taken";
        return [];
      }
      const set = {
        ...(name !== undefined && { name }),
        ...(message.query !== undefined && { query: message.query }),
        ...(message.view !== undefined && { view: message.view }),
      };
      if (message.type === "saveSearch") return [{ kind: "filter", type: "create", id, set: { ...set, name: name ?? "" } } satisfies Change];
      return Object.keys(set).length === 0 ? [] : [{ kind: "filter", type: "update", id, set } satisfies Change];
    }, { actor: USER });
  } catch (error) {
    if (error instanceof OpError && error.code === "invalid") return { status: "invalid" };
    throw error;
  }
  if (problem !== undefined) return { status: problem } as Result<SearchWrite>;
  notify(stored);
  if (message.type === "saveSearch") return { status: "saved", id, done: doneOf(stored).done as Done };
  return { status: "saved", ...doneOf(stored) };
}

async function search(services: Services, message: Extract<Request, { type: "search" }>): Promise<Result<typeof message>> {
  const { engine } = services;
  const { query, prefix, filter, problems, base } = await requestPlan(services, message);
  const asked = { type: "search", query, prefix, filter, totalFilter: base, ...(message.sort !== undefined && { sort: message.sort }) } as const;
  const reply = message.limit === undefined ? await everyMatch(engine, asked) : await engine.request({ ...asked, offset: message.offset ?? 0, limit: message.limit, ...(message.generation !== undefined && { generation: message.generation }) });
  const { linksCut, ...rest } = reply;
  return { ...rest, problems: linksCut === true ? [...problems, LINKS_CUT] : problems };
}

const LINKS_CUT = "is:broken and is:moved only cover the first 50,000 broken links and the first 50,000 moved ones.";

/** Every match from one index generation: starts over when the index changes between pages. */
async function everyMatch(engine: SearchEngine, asked: Omit<Extract<EngineRequest, { type: "search" }>, "offset" | "limit" | "generation">): Promise<EngineReply<Extract<EngineRequest, { type: "search" }>>> {
  for (;;) {
    let reply = await engine.request({ ...asked, offset: 0, limit: SEARCH_PAGE });
    const ids = [...reply.ids];
    while (ids.length < reply.matches && reply.stale !== true) {
      reply = await engine.request({ ...asked, offset: ids.length, limit: SEARCH_PAGE, generation: reply.generation });
      if (reply.stale === true || reply.ids.length === 0) break;
      ids.push(...reply.ids);
    }
    if (reply.stale !== true) return { ...reply, ids };
  }
}

const BUILD_WAIT_MS = 500;

/** `token` is the log's position before the bookmarks were read; `problem` says why a scope lists nothing. */
interface Listed {
  ids: Id[];
  token: string;
  check?: ListedCheck;
  problem?: string;
}

/**
 * Every bookmark the list shows for a view and a typed query. The log's
 * position is read first, so the bookmarks are at least as new as it. Waits
 * while the index builds, since it then holds only some bookmarks.
 *
 * A query with a problem lists nothing and says why: the search would leave
 * the filter out and list more than the query asks for. With `strict`, so
 * does a view whose collection or saved search is gone. `undefined` when
 * `signal` aborts first.
 */
async function listedIds(services: Services, view: ListedView, query: string, options: { signal?: AbortSignal; strict?: boolean; sort?: ListSort } = {}): Promise<Listed | undefined> {
  const store = await services.store();
  for (;;) {
    if (options.signal?.aborted) return undefined;
    const token = (await store.logPosition()) ?? "";
    const missing = await scopeProblem(store, view);
    if (missing !== undefined) return { ids: [], token, ...(options.strict && { problem: missing }) };
    const base = (await baseView(store, view)) as LibraryView;
    if (view.type !== "saved" && view.type !== "broken" && query.trim() === "") return { ...(await scopeIds(store, view, options.sort)), check: { view, archived: false } };
    const plan = await requestPlan(services, { query, view });
    const [problem] = plan.problems;
    if (problem !== undefined) {
      if (!options.strict) return { ids: [], token, problem: `The search can't run: ${problem}` };
      const record = (await store.get("filter", (view as Extract<ListedView, { type: "saved" }>).id)) as SavedFilter;
      return { ids: [], token, problem: `The saved search “${record.name}” can't run: ${problem}` };
    }
    const asked = { type: "search", query: plan.query, prefix: plan.prefix, filter: plan.filter, ...(options.sort !== undefined && { sort: options.sort }) } as const;
    const probe = await services.engine.request({ ...asked, offset: 0, limit: 1 });
    if (!probe.building) {
      const found = await everyMatch(services.engine, asked);
      if (!found.building) return options.signal?.aborted ? undefined : { ids: found.ids, token, check: { view: base, archived: plan.archived } };
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, BUILD_WAIT_MS);
      function done() {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", done);
        resolve();
      }
      options.signal?.addEventListener("abort", done, { once: true });
    });
  }
}

/**
 * The bookmarks the address bar suggests for `text`, best first. `building`
 * when the index isn't ready, so a suggestion never starts or resumes a build.
 */
export async function omniboxPages(services: Services, text: string): Promise<{ building: boolean; pages: OmniboxPage[] }> {
  const plan = await requestPlan(services, { query: text, view: { type: "all" } });
  const found = await services.engine.request({ type: "search", query: plan.query, prefix: plan.prefix, filter: plan.filter, offset: 0, limit: OMNIBOX_SUGGESTIONS, opened: true });
  if (found.building) return { building: true, pages: [] };
  const bookmarks = await (await services.store()).getMany("bookmark", found.ids);
  return { building: false, pages: bookmarks.flatMap((bookmark) => (bookmark !== undefined && isLive(bookmark) ? [{ address: bookmark.address, title: bookmark.title }] : [])) };
}

export async function omniboxBookmark(services: Services, text: string): Promise<boolean> {
  return (await (await services.store()).bookmarksAt(text)).some(isLive);
}

async function scopeProblem(store: Store, view: ListedView): Promise<string | undefined> {
  if (view.type === "collection") {
    const collections = await store.collections();
    return collectionParents(collections).has(view.id) ? undefined : "The collection was deleted";
  }
  if (view.type !== "saved") return undefined;
  const record = await store.get("filter", view.id);
  return record === undefined || !isLive(record) ? "The saved search was deleted" : undefined;
}

export async function ruleScope(services: Services, view: ListedView): Promise<{ ids: Id[]; token: string; problem?: string }> {
  const { ids, token, problem } = (await listedIds(services, view, "", { strict: true })) as Listed;
  return { ids, token, ...(problem !== undefined && { problem }) };
}

/**
 * How records tell whether a view lists a bookmark among `ids`: a sidebar
 * view by its filter, a saved search by its base view and the ids its query
 * matches. `undefined` for a saved search that is gone.
 */
async function listedCheck(services: Services, ids: readonly Id[], view: ListedView): Promise<ListedCheck | undefined> {
  const store = await services.store();
  const base = await baseView(store, view);
  if (base === undefined) return undefined;
  if (view.type !== "saved" && view.type !== "broken") return { view: base, archived: false };
  const plan = await requestPlan(services, { query: "", view });
  const matched = new Set((await services.engine.request({ type: "summary", ids: [...ids], filter: plan.filter })).ids);
  return { view: base, archived: plan.archived, matched };
}

/** The bookmarks a request runs on. The run's write makes `check` again. `undefined` when `signal` aborts first. */
async function runScope(services: Services, message: Extract<Request, { type: "ruleRun" | "openList" | "listed" }>, signal?: AbortSignal): Promise<{ ids: Id[]; check?: ListedCheck; problem?: string } | undefined> {
  const { sort } = message;
  if (message.ids === undefined) return listedIds(services, message.view, message.query, { ...(signal !== undefined && { signal }), ...(sort !== undefined && { sort }) });
  if (message.view === undefined) return { ids: sort === undefined ? [...message.ids] : await listedAmong(await services.store(), message.ids, undefined, sort) };
  const check = await listedCheck(services, message.ids, message.view);
  if (check === undefined) return { ids: [] };
  return { ids: await listedAmong(await services.store(), message.ids, check, sort), check };
}

/** With `text`, stops once the text passes `PAGE_TEXTS_LENGTH`; `read` says how many ids it got through. */
async function pageTexts(store: IndexedDbStore, ids: readonly Id[], text: boolean): Promise<Result<Extract<Request, { type: "pageTexts" }>>> {
  if (!text) {
    const found = await store.detailsOf(ids);
    return { pages: found.flatMap(({ bookmark, details }) => (isLive(bookmark) ? [{ bookmark: view(bookmark, details), text: "" }] : [])), read: ids.length };
  }
  const found = new Map((await store.textsOf(ids)).map((one) => [one.bookmark.id, one]));
  const pages: { bookmark: BookmarkView; text: string }[] = [];
  let length = 0;
  let read = 0;
  for (const id of ids) {
    read++;
    const one = found.get(id);
    if (one === undefined || !isLive(one.bookmark)) continue;
    pages.push({ bookmark: view(one.bookmark, one.details), text: one.text });
    length += one.text.length;
    if (length > PAGE_TEXTS_LENGTH) break;
  }
  return { pages, read };
}

function collectionViews(collections: readonly Collection[]): CollectionView[] {
  const parents = collectionParents(collections);
  return collections.filter((collection) => parents.has(collection.id)).map((collection) => ({ id: collection.id, name: collection.name, parent: parents.get(collection.id) ?? null }));
}

function changedBookmarks(stored: Stored): number {
  return stored.records.filter((written) => written.kind === "bookmark").length;
}

function doneOf(stored: Stored): { done?: Done } {
  const [group] = stored.groups;
  return group === undefined || group.depth > 0 ? {} : { done: { group: group.id, action: group.action } };
}

type Notify = (stored: Stored) => void;

/**
 * Applies one action in one transaction and one group. The transaction checks
 * the view again; the engine matches a saved search's query beforehand.
 */
async function bulk(services: Services, message: Extract<Request, { type: "bulk" }>, notify: Notify): Promise<Result<typeof message>> {
  const store = await services.store();
  const ids = [...new Set(message.ids)] as Id[];
  const check = message.view === undefined ? undefined : await listedCheck(services, ids, message.view);
  if (message.view !== undefined && check === undefined) return { changed: 0 };
  const stored = await store.applyPlanned(async (reader) => {
    const bookmarks = await Promise.all(ids.map((id) => reader.get("bookmark", id)));
    if (check === undefined) return bulkChanges(bookmarks, message.action);
    const listed = listedTest(check, await reader.collections());
    return bulkChanges(
      bookmarks.filter((bookmark) => bookmark !== undefined && listed(bookmark)),
      message.action,
    );
  }, { actor: USER });
  notify(stored);
  return { changed: changedBookmarks(stored), ...doneOf(stored) };
}

async function undo(store: Store, message: Extract<Request, { type: "undo" }>, notify: Notify): Promise<Result<typeof message>> {
  const result = await store.undo(message.group, { actor: USER, redo: message.redo });
  if (result.status !== "done") return { status: result.status };
  notify(result.stored);
  const skipped = new Map<SkipReason, number>();
  for (const outcome of result.outcomes) if (outcome.reason !== undefined) skipped.set(outcome.reason, (skipped.get(outcome.reason) ?? 0) + 1);
  return {
    status: "done",
    redo: message.redo,
    action: result.target.action,
    group: result.stored.groups[0]?.id ?? null,
    changes: result.outcomes.length,
    undone: result.outcomes.filter((outcome) => outcome.undone).length,
    skipped: [...skipped].sort((a, b) => b[1] - a[1]),
  };
}

async function history(store: Store, message: Extract<Request, { type: "history" }>): Promise<Result<typeof message>> {
  const limit = Math.min(Math.max(message.limit, 1), MAX_PAGE);
  const page = await store.history({ limit, ...(message.before !== undefined && { before: message.before as Stamp }), ...(message.bookmark !== undefined && { record: message.bookmark }) });
  const ruleIds = [...new Set(page.items.flatMap(({ group }) => (group.actor.type === "rule" ? [group.actor.rule] : [])))];
  const rules = new Map((await store.getMany("rule", ruleIds)).flatMap((rule) => (rule === undefined ? [] : [[rule.id, rule.name] as const])));
  return {
    more: page.more,
    kept: { days: HISTORY_KEPT_MS / (24 * 60 * 60 * 1000), ...(page.dropped !== undefined && { dropped: page.dropped }) },
    groups: page.items.map(({ group, tip }): HistoryGroup => {
      const undone = tip.depth % 2 === 1;
      return {
        id: group.id,
        last: group.last,
        time: stampTime(group.last),
        who: group.actor.type === "rule" ? { type: "rule", name: rules.get(group.actor.rule) ?? "A deleted rule" } : { type: "user" },
        action: group.action,
        depth: group.depth,
        changes: group.entries,
        undone,
        offer: group.depth > 0 || !tip.undoable ? null : undone ? "redo" : "undo",
      };
    }),
  };
}

async function historyChanges(store: Store, message: Extract<Request, { type: "historyChanges" }>): Promise<Result<typeof message>> {
  const info: GroupInfo | undefined = await store.groupInfo(message.group);
  if (info === undefined) return { changes: [], total: 0 };
  const entries = await store.groupEntries(message.group, { offset: message.offset, limit: Math.min(Math.max(message.limit, 1), MAX_PAGE) });
  const wanted: Record<Kind, Set<Id>> = { bookmark: new Set(), collection: new Set(), rule: new Set(), filter: new Set() };
  for (const entry of entries) {
    wanted[entry.op.kind].add(entry.op.id);
    for (const patch of patchesOf(entry)) for (const id of patch.collections ?? []) wanted.collection.add(id as Id);
    const parent = setOf(entry).parent;
    if (typeof parent === "string") wanted.collection.add(parent as Id);
    const prior = entry.prior?.set.parent;
    if (typeof prior === "string") wanted.collection.add(prior as Id);
    for (const view of [setOf(entry).view, entry.prior?.set.view]) if (isCollectionView(view)) wanted.collection.add(view.id);
  }
  const records = new Map<string, AnyRecord>();
  for (const kind of Object.keys(wanted) as Kind[]) {
    const ids = [...wanted[kind]];
    for (const record of await store.getMany(kind, ids)) if (record !== undefined) records.set(`${kind}:${record.id}`, record as AnyRecord);
  }
  const nameOf = (kind: Kind, id: Id): string => {
    const record = records.get(`${kind}:${id}`);
    if (record === undefined) return "";
    return "title" in record ? record.title || record.address : record.name;
  };
  const shown = (field: string, value: unknown): HistoryValue => {
    if (field === "parent") return typeof value === "string" ? nameOf("collection", value as Id) : null;
    if (field === "trigger") return (value as { type: string }).type;
    if (field === "view") return viewName(value as LibraryView, (id) => nameOf("collection", id));
    return value as HistoryValue;
  };
  const members = (patch: Record<string, string[]> | undefined) =>
    Object.entries(patch ?? {})
      .filter(([, values]) => values.length > 0)
      .map(([field, values]) => ({ field, values: field === "collections" ? values.map((id) => nameOf("collection", id as Id)) : [...values] }));
  return {
    total: info.entries,
    changes: entries.map((entry): HistoryChange => {
      const { kind, id, type } = entry.op;
      const prior = entry.prior?.set ?? {};
      const fields = type === "update" ? Object.entries(setOf(entry)) : [];
      const record = records.get(`${kind}:${id}`);
      return {
        kind,
        id,
        name: nameOf(kind, id),
        ...(record !== undefined && "address" in record && { address: record.address }),
        type,
        fields: fields.map(([field, value]) =>
          field === "text"
            ? { field, text: entry.erased === true ? "erased" : value === "" ? "removed" : "saved" }
            : kind === "rule" && field === "code"
              ? { field }
              : { field, to: shown(field, value), ...(Object.hasOwn(prior, field) && { from: shown(field, prior[field]) }) },
        ),
        added: type === "update" ? members((entry.op as { add?: Record<string, string[]> }).add) : [],
        removed: type === "update" ? members((entry.op as { remove?: Record<string, string[]> }).remove) : [],
      };
    }),
  };
}

function isCollectionView(view: unknown): view is Extract<LibraryView, { type: "collection" }> {
  return typeof view === "object" && view !== null && (view as LibraryView).type === "collection";
}

function viewName(view: LibraryView, collection: (id: Id) => string): string {
  switch (view.type) {
    case "all":
      return "All bookmarks";
    case "unfiled":
      return "Unfiled";
    case "archived":
      return "Archived";
    case "starred":
      return "Starred";
    case "collection":
      return collection(view.id) || "a deleted collection";
    case "tag":
      return `tag ${view.tag}`;
  }
}

function setOf(entry: LogEntry): Record<string, unknown> {
  return "set" in entry.op ? (entry.op.set as Record<string, unknown>) : {};
}

function patchesOf(entry: LogEntry): Record<string, string[]>[] {
  const op = entry.op as { add?: Record<string, string[]>; remove?: Record<string, string[]> };
  return [op.add ?? {}, op.remove ?? {}];
}

type CollectionWrite = Extract<Request, { type: "createCollection" | "renameCollection" | "moveCollection" }>;

async function writeCollection(store: Store, message: CollectionWrite, notify: Notify): Promise<Result<CollectionWrite>> {
  let name: string | undefined;
  if (message.type !== "moveCollection") {
    try {
      name = normalizeName(message.name);
    } catch {
      return { status: "invalid" };
    }
  }
  const id = message.type === "createCollection" ? store.newId() : (message.id as Id);
  let problem: CollectionProblem | undefined;
  let stored: Stored;
  try {
    stored = await store.applyPlanned(async (reader) => {
      problem = undefined;
      const planned = await planCollection(reader, message, id, name);
      if (typeof planned === "string") {
        problem = planned;
        return [];
      }
      return planned;
    }, { actor: USER });
  } catch (error) {
    if (error instanceof OpError && (error.code === "cycle" || error.code === "too-deep")) return { status: error.code };
    if (error instanceof OpError && (error.code === "not-found" || error.code === "deleted")) return { status: "missing" };
    throw error;
  }
  if (problem !== undefined) return { status: problem };
  notify(stored);
  if (message.type !== "createCollection") return { status: "saved", ...doneOf(stored) };
  const created = stored.records.find((written) => written.kind === "collection" && written.record.id === id)?.record as Collection;
  return { status: "created", collection: { id, name: created.name, parent: created.parent }, done: doneOf(stored).done as Done };
}

async function planCollection(reader: RecordReader, message: CollectionWrite, id: Id, name: string | undefined): Promise<Change[] | CollectionProblem> {
  const collections = await reader.collections();
  const parents = collectionParents(collections);
  if (message.type !== "createCollection" && !parents.has(id)) return "missing";
  const parent = message.type === "renameCollection" ? (parents.get(id) ?? null) : (message.parent as Id | null);
  if (parent !== null && !parents.has(parent)) return "missing";
  const current = collections.find((collection) => collection.id === id);
  const checked = name ?? (current as Collection).name;
  if (collectionNameTaken(collections, parent, checked, id)) return "taken";
  switch (message.type) {
    case "createCollection":
      return [{ kind: "collection", type: "create", id, set: { name: checked, parent } }];
    case "renameCollection":
      return [{ kind: "collection", type: "update", id, set: { name: checked } }];
    case "moveCollection":
      if (parent === id) return "cycle";
      return [{ kind: "collection", type: "update", id, set: { parent } }];
  }
}

async function deleteCollection(store: Store, id: Id, notify: Notify): Promise<Result<Extract<Request, { type: "deleteCollection" }>>> {
  let missing = false;
  const stored = await store.applyPlanned(async (reader) => {
    const changes = deleteCollectionChanges(id, await reader.collections(), await reader.bookmarksIn(id));
    missing = changes === undefined;
    return changes ?? [];
  }, { actor: USER });
  if (missing) return { status: "missing" };
  notify(stored);
  return { status: "deleted", bookmarks: changedBookmarks(stored), done: doneOf(stored).done as Done };
}

async function renameTag(store: Store, from: string, to: string, notify: Notify): Promise<Result<Extract<Request, { type: "renameTag" }>>> {
  try {
    normalizeTag(to);
  } catch {
    return { status: "invalid" };
  }
  const stored = await store.applyPlanned(async (reader) => renameTagChanges(await reader.bookmarksTagged(from), from, to), { actor: USER });
  notify(stored);
  return { status: "renamed", changed: changedBookmarks(stored), ...doneOf(stored) };
}

/**
 * Makes the title well-formed first: core rejects unpaired surrogates, and a
 * page title can hold them. `since` is the stamp of the bookmark's create.
 */
async function save(services: Services, message: Extract<Request, { type: "save" }>, notify: Notify): Promise<{ result: Result<typeof message>; since?: Stamp }> {
  const address = normalizeAddress(message.address ?? "");
  if (address === undefined) return { result: { status: "unsaveable" } };
  const store = await services.store();
  const title = (message.title ?? "").toWellFormed();
  const id = store.newId();
  let existing: Bookmark | undefined;
  // Pending save rules go in before the write, so a background that stops before they queue still runs them.
  await services.triggers.pending({ bookmark: id });
  const stored = await store.applyPlanned(async (reader) => {
    existing = savedBookmark(await reader.bookmarksAt(address));
    return existing === undefined ? [{ kind: "bookmark", type: "create", id, set: { address, title } }] : [];
  }, { actor: USER });
  if (stored.entries.length === 0) await services.triggers.dropPending({ bookmark: id });
  if (existing !== undefined) return { result: { status: "existing", bookmark: await viewOf(store, existing) } };
  notify(stored);
  return { result: { status: "created", bookmark: view(written(stored, id)), done: doneOf(stored).done as Done }, since: (stored.entries[0] as LogEntry).stamp };
}

function notifier(services: Services, origin: Origin): Notify {
  return (stored) => {
    announce(stored, origin);
    services.jobs.written(stored);
    services.wrote();
    if (stored.records.some((item) => item.kind === "rule")) services.rulesWritten();
  };
}

/**
 * Saves the addresses of the tabs in `options.window` that no live bookmark
 * has, in one transaction and log group `group`. Tabs with one address make
 * one bookmark; the others count as `repeated`. Calls `noted` before the
 * write, for `tabsSavedBefore`.
 */
export async function saveTabs(services: Services, options: TabSaveOptions, group: Id, noted: (note: TabSaveNote) => Promise<void>): Promise<{ saved: TabsSaved; reads: TabRead[] }> {
  const store = await services.store();
  const tabs = await listTabs(options.window);
  const notify = notifier(services, { popup: options.popup });
  const addresses = new Map<string, { title: string; tabs: number[] }>();
  let unsaveable = 0;
  let repeated = 0;
  for (const tab of tabs) {
    const address = normalizeAddress(tab.url ?? "");
    const known = address === undefined ? undefined : addresses.get(address);
    if (address === undefined) unsaveable++;
    else if (known !== undefined) {
      repeated++;
      if (tab.id !== undefined) known.tabs.push(tab.id);
    } else addresses.set(address, { title: (tab.title ?? "").toWellFormed(), tabs: tab.id === undefined ? [] : [tab.id] });
  }
  let named: string | undefined;
  if (options.collection !== undefined) {
    try {
      named = normalizeName(options.collection);
    } catch {
      named = undefined;
    }
  }
  // A background that stops after the write rebuilds the outcome from these counts and the group.
  await noted({ addresses: addresses.size, repeated, unsaveable });
  const folder = store.newId();
  let saved = 0;
  let existing = 0;
  let collection: string | undefined;
  let reads: TabRead[] = [];
  // Pending save rules go in before the write, so a background that stops before they queue still runs them.
  await services.triggers.pending({ batch: group, source: "tabs" });
  const stored = await store.applyPlanned(
    async (reader) => {
      const creates: Change[] = [];
      existing = 0;
      collection = undefined;
      reads = [];
      for (const [address, { title, tabs }] of addresses) {
        if (savedBookmark(await reader.bookmarksAt(address)) !== undefined) {
          existing++;
          continue;
        }
        const id = store.newId();
        creates.push({ kind: "bookmark", type: "create", id, set: { address, title }, ...(named !== undefined && { add: { collections: [folder] } }) });
        reads.push({ tabs, id, address });
      }
      saved = creates.length;
      if (saved === 0 || named === undefined) return creates;
      const collections = await reader.collections();
      collection = named;
      for (let n = 2; collectionNameTaken(collections, null, collection, folder); n++) collection = `${named} (${n})`;
      return [{ kind: "collection", type: "create", id: folder, set: { name: collection, parent: null } }, ...creates];
    },
    { actor: USER, group },
  );
  if (saved === 0) await services.triggers.dropPending({ batch: group, source: "tabs" });
  notify(stored);
  return { saved: { status: "saved", saved, existing, repeated, unsaveable, ...(collection !== undefined && { collection }), ...doneOf(stored) }, reads };
}

/**
 * What a `saveTabs` write in log group `group` saved, for a save whose
 * background stopped before it recorded the outcome; `undefined` when the
 * group holds no entry.
 */
export async function tabsSavedBefore(services: Services, options: TabSaveOptions, group: Id, note: TabSaveNote): Promise<TabsSaved | undefined> {
  const store = await services.store();
  const entries = await store.group(group);
  if (entries.length === 0) return undefined;
  const saved = entries.filter((entry) => entry.op.kind === "bookmark" && entry.op.type === "create").length;
  const folder = entries.find((entry) => entry.op.kind === "collection" && entry.op.type === "create")?.op;
  const collection = folder?.type === "create" && typeof (folder.set as { name?: unknown }).name === "string" ? (folder.set as { name: string }).name : undefined;
  const info = await store.db.groups.get(group);
  return {
    status: "saved",
    saved,
    existing: Math.max(0, note.addresses - saved),
    repeated: note.repeated,
    unsaveable: note.unsaveable,
    ...(options.collection !== undefined && collection !== undefined && { collection }),
    ...(info !== undefined && info.depth === 0 && { done: { group, action: info.action } }),
  };
}

/** How long the background waits for the capture script, which runs only once the page has loaded. */
export const CAPTURE_TIMEOUT_MS = 10_000;

const NO_TEXT: Result<Extract<Request, { type: "capture" }>> = { status: "none" };

function isPageCapture(value: unknown): value is PageCapture {
  if (typeof value !== "object" || value === null) return false;
  const { address, text } = value as Record<string, unknown>;
  return typeof address === "string" && typeof text === "string";
}

function isPostsCapture(value: unknown): value is PagePostsCapture {
  if (typeof value !== "object" || value === null) return false;
  const { address, posts } = value as Record<string, unknown>;
  return typeof address === "string" && Array.isArray(posts);
}

function saveOptions({ tags, collection, newCollection }: PostSaveOptions): PostSaveOptions {
  return { ...(tags !== undefined && { tags }), ...(collection !== undefined && { collection }), ...(newCollection !== undefined && { newCollection }) };
}

async function linkSummary(services: Services): Promise<Result<{ type: "linkSummary" }>> {
  return { ...(await services.links.summary()), consent: await dataConsent(LINK_DATA) };
}

async function tabAddress(services: Services, tab: number, saved: string): Promise<string | undefined> {
  try {
    const address = normalizeAddress((await services.tab(tab)).url ?? "");
    return address === normalizeAddress(saved) ? address : undefined;
  } catch {
    return undefined;
  }
}

async function tabPosts(services: Services, tab: number, saved: string): Promise<{ page: string; posts: PreparedPost[]; repeated: boolean } | undefined> {
  const address = await tabAddress(services, tab, saved);
  if (address === undefined) return undefined;
  const found = await readPage(services, tab, address, "posts", await taught(services, address));
  if (!isPostsCapture(found) || normalizeAddress(found.address) !== address) return undefined;
  return { page: found.address, posts: preparePosts(found.posts, found.address), repeated: found.repeated === true };
}

async function pagePosts(services: Services, tab: number, saved: string): Promise<Result<Extract<Request, { type: "pagePosts" }>>> {
  const read = await tabPosts(services, tab, saved);
  if (read === undefined) return { status: "none" };
  const host = new URL(read.page).hostname;
  const existing = read.posts.length === 0 ? 0 : await countSaved(await services.store(), read.posts);
  return { status: "posts", count: read.posts.length, existing, site: read.posts[0]?.details.site ?? hostPostSite(host) ?? "other", host, repeated: read.repeated, digest: await postsDigest(read.posts) };
}

async function postsDigest(posts: readonly PreparedPost[]): Promise<string> {
  const text = posts.map((post) => post.address).sort().join("\n");
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...hash].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A save with a `key` already written answers with what it wrote. */
export async function writePosts(services: Services, posts: readonly PreparedPost[], options: PostSaveOptions, origin: Origin, key?: string): Promise<PostsSaved> {
  const store = await services.store();
  if (key !== undefined) {
    const before = await savedBefore(store, key);
    if (before !== undefined) return before;
  }
  // Pending save rules go in before the write, so a background that stops before they queue still runs them.
  let pending: Id | undefined;
  const outcome = await savePosts(store, posts, options, Date.now(), key, (group) => services.triggers.pending({ batch: (pending = group), source: "posts" }));
  if (pending !== undefined && (outcome === "missing" || outcome.saved === 0)) await services.triggers.dropPending({ batch: pending, source: "posts" });
  if (outcome === "missing") return { status: "missing" };
  notifier(services, origin)(outcome.stored);
  if (outcome.stored.detailed.length > 0) announceDetails(outcome.stored.detailed);
  const group = outcome.stored.groups[0]?.id;
  if (outcome.saved > 0 && group !== undefined) services.triggers.bulkSaved(group, Promise.resolve(), "posts").catch((error: unknown) => console.error("running save rules failed:", error));
  return { status: "saved", saved: outcome.saved, existing: outcome.existing, ...(outcome.collection !== undefined && { collection: outcome.collection }), ...doneOf(outcome.stored) };
}

async function collectPosts(services: Services, tab: number, saved: string, options: PostSaveOptions): Promise<Result<Extract<Request, { type: "collectPosts" }>>> {
  if ((await services.sessions.get(tab)) !== undefined) return { status: "running" };
  const address = await tabAddress(services, tab, saved);
  if (address === undefined) return { status: "none" };
  const started = await settle(services.collect(tab, address, options, await taught(services, address)), CAPTURE_TIMEOUT_MS);
  if (started !== true) return { status: "none" };
  await services.sessions.start(tab, sessionOf("collect", address, options), Date.now());
  return { status: "collecting" };
}

async function teachPosts(services: Services, tab: number, saved: string, options: PostSaveOptions): Promise<Result<Extract<Request, { type: "teachPosts" }>>> {
  if ((await services.sessions.get(tab)) !== undefined) return { status: "running" };
  const address = await tabAddress(services, tab, saved);
  if (address === undefined || !/^https?:/.test(address)) return { status: "none" };
  const started = await settle(services.teach(tab, address, options), CAPTURE_TIMEOUT_MS);
  if (started !== true) return { status: "none" };
  await services.sessions.start(tab, sessionOf("pick", address, options), Date.now());
  return { status: "teaching" };
}

function sessionOf(kind: PostSession["kind"], address: string, options: PostSaveOptions): PostSession {
  const host = new URL(address).hostname;
  return { kind, host, site: hostPostSite(host) ?? "other", options };
}

async function taught(services: Services, address: string): Promise<PostPattern | undefined> {
  return (await (await services.store()).pattern(new URL(address).hostname))?.pattern;
}

/** `page` is the address the browser reported for the picker's port, not one the page sent. */
export async function learnPattern(services: Services, page: string, pattern: PostPattern): Promise<void> {
  const row = checkPatternRow({ host: new URL(page).hostname, pattern, taught: Date.now() });
  if (row !== undefined) await (await services.store()).putPattern(row);
}

function isDetailsCapture(value: unknown): value is PageDetailsCapture {
  return typeof value === "object" && value !== null && typeof (value as Record<string, unknown>)["address"] === "string";
}

/** Resolves with `undefined` when the capture script can't run in `tab` or doesn't answer within `ms`. */
function readPage(services: Services, tab: number, address: string, part: CapturePart, pattern?: PostPattern, ms = CAPTURE_TIMEOUT_MS): Promise<unknown> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    services.inject(tab, address, part, pattern).then(
      (result) => {
        clearTimeout(timer);
        resolve(result);
      },
      () => {
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

async function readText(services: Services, tab: number, expected: string, ms = CAPTURE_TIMEOUT_MS): Promise<{ address: string; text: string } | undefined> {
  const page = await readPage(services, tab, expected, "text", undefined, ms);
  if (!isPageCapture(page)) return undefined;
  const address = normalizeAddress(page.address);
  return address === undefined ? undefined : { address, text: preparePageText(page.text, true) };
}

async function readDetails(services: Services, tab: number, expected: string, address: string, ms = CAPTURE_TIMEOUT_MS): Promise<{ details?: BookmarkDetails; unrecognized: boolean }> {
  const found = await readPage(services, tab, expected, "details", await taught(services, expected), ms);
  const read = isDetailsCapture(found) && normalizeAddress(found.address) === address ? found : undefined;
  const details = read === undefined ? undefined : prepareDetails(read.details, read.address);
  return { ...(details !== undefined && { details }), unrecognized: read?.unrecognized === true && details?.type !== "post" };
}

/** Reads in the write's transaction, so text is stored only for bookmarks still live at the address their page reported. */
async function textChanges(reader: StoreReader, texts: readonly { id: Id; address: string; text: string }[]): Promise<Change[]> {
  const changes: Change[] = [];
  for (const { id, address, text } of texts) {
    const bookmark = await reader.get("bookmark", id);
    if (isLive(bookmark) && bookmark?.address === address) changes.push({ kind: "bookmark", type: "update", id, set: { text } });
  }
  return changes;
}

/**
 * Stores the page text of the page in `tab`, then its typed details. Each has
 * its own call of the capture script, so a details read that fails costs the
 * text nothing. The address is checked before the read and again in each
 * write, so a tab that navigated never puts another page's text on the
 * bookmark. The background prepares what the page returned again, so the
 * caps hold whatever it sent.
 */
async function capture(services: Services, tab: number, id: Id, origin: Origin): Promise<Result<Extract<Request, { type: "capture" }>>> {
  return (await capturePage(services, tab, id, origin)).result;
}

/** `fresh`: whether it stored text or details the bookmark didn't have, apart from read times and `COUNT_FIELDS`. `since` is the newest log stamp before its writes. */
async function capturePage(services: Services, tab: number, id: Id, origin: Origin): Promise<{ result: Result<Extract<Request, { type: "capture" }>>; fresh: boolean; since?: Stamp }> {
  const store = await services.store();
  const [before] = await store.textsOf([id]);
  const saved = before?.bookmark;
  if (saved === undefined || !isLive(saved)) return { result: NO_TEXT, fresh: false };
  const since = await store.logPosition();
  const page = await readText(services, tab, saved.address);
  if (page === undefined) return { result: NO_TEXT, fresh: false };
  const { address, text } = page;
  let bound = false;
  if (text !== "") {
    const stored = await store.applyPlanned(async (reader) => {
      const changes = await textChanges(reader, [{ id, address, text }]);
      bound = changes.length > 0;
      return changes;
    }, { actor: USER });
    if (bound) {
      // Undo never restores page text, so the notice offers none.
      announce(stored, origin, false);
      services.wrote();
    }
  }
  const { details, unrecognized } = await readDetails(services, tab, saved.address, address);
  const row = details === undefined ? undefined : await store.writeDetails(id, address, details, Date.now());
  if (row !== undefined) announceDetails([id]);
  if (unrecognized) announceUnrecognized([id]);
  const fresh = (bound && text !== before?.text) || (row !== undefined && detailsSubstance(row.details) !== detailsSubstance(before?.details));
  if (!bound && row === undefined) return { result: { status: "none", ...(unrecognized && { unrecognized }) }, fresh, ...(since !== undefined && { since }) };
  return {
    result: { status: "saved", words: bound ? countWords(text) : 0, ...(row !== undefined && { details: row.details }), ...(unrecognized && { unrecognized }) },
    fresh,
    ...(since !== undefined && { since }),
  };
}

export const TAB_READS = 4;

export const TAB_READ_MS = CAPTURE_TIMEOUT_MS;

export function tabReadBudgetMs(tabs: number): number {
  return Math.min(60_000 + tabs * 1000, 5 * 60_000);
}

// The length is in UTF-16 code units.
const TEXT_BATCH = 50;
const TEXT_BATCH_LENGTH = 4 * 1024 * 1024;

/** Writes the page text a tab save read in batches, all in one log group, so the history shows one change. */
class TextBatch {
  #services: Services;
  #origin: Origin;
  #group: Id;
  #texts: { id: Id; address: string; text: string }[] = [];
  #length = 0;
  #writing: Promise<void> = Promise.resolve();
  #detailed: Id[] = [];
  #unrecognized: Id[] = [];
  #imaged: Id[] = [];
  written = 0;

  constructor(services: Services, origin: Origin, group: Id) {
    this.#services = services;
    this.#origin = origin;
    this.#group = group;
  }

  add(id: Id, address: string, text: string): void {
    this.#texts.push({ id, address, text });
    this.#length += text.length;
    if (this.#texts.length >= TEXT_BATCH || this.#length >= TEXT_BATCH_LENGTH) void this.flush();
  }

  detailed(id: Id): void {
    this.#detailed.push(id);
  }

  unrecognized(id: Id): void {
    this.#unrecognized.push(id);
  }

  imaged(id: Id): void {
    this.#imaged.push(id);
  }

  /** Writes run one after another; resolves once this one is done and announced. */
  flush(): Promise<void> {
    const texts = this.#texts.splice(0);
    this.#length = 0;
    this.#writing = this.#writing.then(() => this.#write(texts));
    return this.#writing;
  }

  async #write(texts: { id: Id; address: string; text: string }[]): Promise<void> {
    try {
      if (texts.length > 0) {
        const stored = await (await this.#services.store()).applyPlanned((reader) => textChanges(reader, texts), { actor: USER, group: this.#group });
        this.written += stored.records.length;
        if (stored.records.length > 0) {
          announce(stored, this.#origin, false);
          this.#services.wrote();
        }
      }
    } catch (error) {
      console.error("writing the saved tabs' page text failed:", error);
    }
    const [detailed, unrecognized, imaged] = [this.#detailed.splice(0), this.#unrecognized.splice(0), this.#imaged.splice(0)];
    if (detailed.length > 0) announceDetails(detailed);
    if (unrecognized.length > 0) announceUnrecognized(unrecognized);
    if (imaged.length > 0) announceImages(imaged);
  }
}

/**
 * Reads each tab into its new bookmark, with a capture's address checks. Skips
 * tabs that are gone, discarded, or not loaded, and never loads or focuses
 * one. Takes no screenshot, since the browser draws only the active tab.
 */
export async function readTabs(services: Services, reads: readonly TabRead[], origin: Origin, group: Id): Promise<TabsRead> {
  const store = await services.store();
  const batch = new TextBatch(services, origin, group);
  const end = Date.now() + tabReadBudgetMs(reads.length);
  let next = 0;
  const work = async () => {
    for (let read = reads[next]; read !== undefined && Date.now() < end; read = reads[next]) {
      next++;
      try {
        await readTab(services, store, batch, read, Math.min(end, Date.now() + TAB_READ_MS));
      } catch (error) {
        console.error("reading a saved tab failed:", error);
      }
    }
  };
  await Promise.all(Array.from({ length: TAB_READS }, work));
  await batch.flush();
  return { read: batch.written, unread: reads.length - batch.written };
}

async function readTab(services: Services, store: IndexedDbStore, batch: TextBatch, { tabs, id, address }: TabRead, deadline: number): Promise<void> {
  const left = () => Math.max(0, Math.min(CAPTURE_TIMEOUT_MS, deadline - Date.now()));
  let tab: number | undefined;
  for (const each of tabs) {
    const state = await settle(services.tab(each), left());
    if (state === undefined || state.discarded === true || state.status === "unloaded" || normalizeAddress(state.url ?? "") !== address) continue;
    tab = each;
    break;
  }
  if (tab === undefined) return;
  const page = await readText(services, tab, address, left());
  if (page === undefined || Date.now() >= deadline) return;
  if (page.text !== "") batch.add(id, page.address, page.text);
  const { details, unrecognized } = await readDetails(services, tab, address, page.address, left());
  if (Date.now() >= deadline) return;
  if (details !== undefined && (await store.writeDetails(id, page.address, details, Date.now())) !== undefined) batch.detailed(id);
  if (unrecognized) batch.unrecognized(id);
  const written = await captureImages(services, tab, id, { screenshot: false, ms: left });
  if (written.icon || written.thumbnail) batch.imaged(id);
}

/** What `readTabs` stored in log group `group` before the background stopped. */
export async function readTabsBefore(services: Services, ids: readonly Id[], group: Id): Promise<TabsRead> {
  const wanted = new Set(ids);
  const read = new Set((await (await services.store()).group(group)).flatMap((entry) => (wanted.has(entry.op.id) ? [entry.op.id] : []))).size;
  return { read, unread: ids.length - read };
}

function settle<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

const CAPTURE_RETRY_MS = 600;

function retry<T>(body: () => Promise<T>): Promise<T> {
  return new Promise((resolve) => setTimeout(resolve, CAPTURE_RETRY_MS)).then(body);
}

async function showing(services: Services, tab: number, address: string, ms = CAPTURE_TIMEOUT_MS): Promise<TabState | undefined> {
  const state = await settle(services.tab(tab), ms);
  return state?.url !== undefined && normalizeAddress(state.url) === address ? state : undefined;
}

/**
 * Captures tab `tab` only when it is its window's active tab at `address`
 * before and after. It also watches for activations and navigation in
 * between, which a check afterward can't see.
 */
async function screenshot(services: Services, tab: number, address: string): Promise<Encoded | undefined> {
  const watch = services.watchTab(tab);
  let url: string | undefined;
  try {
    const before = await showing(services, tab, address);
    if (before === undefined || !before.active) return undefined;
    // Chrome refuses more than two captures a second; one more try comes after that.
    url = (await settle(services.screenshot(before.windowId), CAPTURE_TIMEOUT_MS)) ?? (await settle(retry(() => services.screenshot(before.windowId)), CAPTURE_TIMEOUT_MS));
    const after = await showing(services, tab, address);
    if (url === undefined || after === undefined || !after.active || after.windowId !== before.windowId || watch.moved()) return undefined;
  } finally {
    watch.stop();
  }
  const match = /^data:image\/(?:jpeg|png);base64,([A-Za-z0-9+/=]*)$/.exec(url);
  const bytes = match === null ? undefined : fromBase64(match[1] as string);
  return bytes === undefined ? undefined : encodeThumbnail(bytes, SCREEN_SOURCE);
}

function stored(encoded: Encoded | undefined, capturedAt: number): StoredImage | undefined {
  return encoded === undefined ? undefined : { ...encoded, capturedAt };
}

function readImages(services: Services, tab: number, id: Id): void {
  captureImages(services, tab, id)
    .then((written) => (written.icon || written.thumbnail ? announceImages([id]) : undefined))
    .catch((error: unknown) => console.error("reading the page's images failed:", error));
}

const ICON_TRIES = 3;

const MAX_IMAGE_ADDRESS = 8192;

function isImageSource(value: unknown): value is ImageSource {
  if (typeof value !== "object" || value === null) return false;
  const { href, credentials } = value as Record<string, unknown>;
  return typeof href === "string" && href.length <= MAX_IMAGE_ADDRESS && (credentials === "same-origin" || credentials === "omit");
}

function isPageOffer(value: unknown): value is PageOffer {
  if (typeof value !== "object" || value === null) return false;
  const { address, icons, image, sensitive } = value as Record<string, unknown>;
  return (
    typeof address === "string" &&
    Array.isArray(icons) &&
    icons.length <= LISTED_ICONS &&
    icons.every(isImageSource) &&
    (image === undefined || isImageSource(image)) &&
    typeof sensitive === "boolean"
  );
}

/** Decodes and encodes again whatever the page script returns. `ms` bounds each wait on the tab. */
async function captureImages(
  services: Services,
  tab: number,
  id: Id,
  { screenshot: drawing = true, ms = () => CAPTURE_TIMEOUT_MS }: { screenshot?: boolean; ms?: () => number } = {},
): Promise<{ icon: boolean; thumbnail: boolean }> {
  const store = await services.store();
  const saved = await store.get("bookmark", id);
  const none = { icon: false, thumbnail: false };
  if (saved === undefined || !isLive(saved)) return none;
  const state = await showing(services, tab, saved.address, ms());
  if (state === undefined) return none;
  const offer = await settle(services.injectImages(tab, { type: "list", expected: saved.address, ...(state.favIconUrl !== undefined && { favicon: state.favIconUrl }) }), ms());
  if (!isPageOffer(offer) || normalizeAddress(offer.address) !== saved.address) return none;
  // A page on this device or a local network may load images from there; a public page's images may not reach it.
  const local = unreachableAddress(saved.address) !== undefined;
  const allowed = ({ href }: ImageSource) => local || href.startsWith("data:") || unreachableAddress(href) === undefined;
  // A picture of the screen holds typed and autofilled values, so a page that may show them gets none.
  const wanted = !offer.sensitive && (await store.thumbnails());
  const capturedAt = Date.now();
  const drawn = wanted && drawing ? await screenshot(services, tab, saved.address) : undefined;
  const image = wanted && drawn === undefined && offer.image !== undefined && allowed(offer.image) ? offer.image : undefined;
  const page = await settle(
    services.injectImages(tab, { type: "read", expected: saved.address, icons: offer.icons.filter(allowed).slice(0, ICON_TRIES), ...(image !== undefined && { image }), redirects: local }),
    ms(),
  );
  const read = isPageImages(page) && normalizeAddress(page.address) === saved.address ? await decodePageImages(page) : {};
  const icon = stored(read.icon, capturedAt);
  const thumbnail = stored(drawn ?? read.image, capturedAt);
  return store.writeImages(id, saved.address, { ...(icon !== undefined && { icon }), ...(thumbnail !== undefined && { thumbnail }) });
}

/**
 * Serves one `EDIT_PORT` port: writes the draft on `commit`, and when the port
 * disconnects writes each field whose stored version still stands. A deleted
 * bookmark and an address that can't be written are answers, not failures.
 */
export function serveEdits(port: Browser.runtime.Port, store: () => Promise<IndexedDbStore>, origin: Origin = { popup: false }, wrote: () => void = () => {}): void {
  const notify = (stored: Stored) => {
    announce(stored, origin);
    wrote();
  };
  let draft: { id: Id; set: EditFields } | undefined;
  // Two bookmarks at most: the one the page shows and the one whose draft it holds, which differ while one pane replaces another.
  const bases = new Map<Id, Partial<EditVersions>>();
  let connected = true;
  let queue = Promise.resolve();
  const run = (task: () => Promise<void>) => {
    queue = queue.then(task).catch((error: unknown) => console.error(error));
  };

  async function commit(closing: boolean): Promise<EditResults["commit"]> {
    const current = draft;
    if (current === undefined || Object.keys(current.set).length === 0) return { status: "none" };
    const result = await write(await store(), current.id, current.set, notify, closing ? (bases.get(current.id) ?? {}) : {});
    // A failed write throws first and keeps the draft for the next commit or the disconnect.
    const sent = Object.keys(current.set) as EditField[];
    current.set = {};
    const based = bases.get(current.id);
    if (result.status === "saved" && based !== undefined) for (const field of sent) based[field] = result.bookmark.versions[field];
    return result;
  }

  port.onMessage.addListener((message: unknown) => {
    if (!isEdit(message)) return;
    run(async () => {
      if (message.type === "draft") {
        draft = { id: message.id, set: message.set };
        return;
      }
      if (message.type === "base") {
        for (const id of bases.keys()) if (id !== message.id && id !== draft?.id) bases.delete(id);
        bases.set(message.id, { ...bases.get(message.id), ...message.versions });
        // Text is typed over the base in force when it arrives, so a new base drops the text typed over the old one.
        if (draft?.id === message.id) draft.set = withoutFields(draft.set, Object.keys(message.versions) as EditField[]);
        return;
      }
      let reply: EditReply;
      try {
        if (message.type === "commit") {
          reply = { seq: message.seq, ok: true, result: await commit(false) };
        } else if (message.type === "update") {
          reply = { seq: message.seq, ok: true, result: await update(await store(), message, notify) };
        } else {
          reply = { seq: message.seq, ok: true, result: await remove(await store(), message.id, notify) };
        }
      } catch (error) {
        console.error(`${message.type} failed:`, error);
        reply = { seq: message.seq, ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      if (connected) port.postMessage(reply);
    });
  });

  port.onDisconnect.addListener(() => {
    connected = false;
    run(async () => {
      try {
        await commit(true);
      } catch (error) {
        console.error("writing the draft failed:", error);
      }
    });
  });
}

/**
 * Serves one `RULE_EDIT_PORT` port as `serveEdits` serves an `EDIT_PORT` one.
 * A field whose stored version changed stays in the draft after a `commit`,
 * which answers with the conflict, and is dropped on disconnect. `wrote` gets
 * each trigger write even when it changed nothing, since it can resume a
 * paused rule.
 */
export function serveRuleEdits(port: Browser.runtime.Port, store: () => Promise<IndexedDbStore>, origin: Origin = { popup: false }, wrote: (stored: Stored) => void = () => {}): void {
  const notify = (stored: Stored | undefined) => {
    if (stored === undefined) return;
    announce(stored, origin);
    wrote(stored);
  };
  let draft: { id: Id; set: RuleFields; bases: Partial<RuleVersions> } | undefined;
  const of = (id: Id) => {
    if (draft?.id !== id) draft = { id, set: {}, bases: {} };
    return draft;
  };
  let connected = true;
  let queue = Promise.resolve();
  const run = (task: () => Promise<void>) => {
    queue = queue.then(task).catch((error: unknown) => console.error(error));
  };

  async function commit(): Promise<RuleEditResults["commit"]> {
    const current = draft;
    if (current === undefined || Object.keys(current.set).length === 0) return { status: "none" };
    const { result, stored, written } = await writeRuleDraft(await store(), current.id, current.set, current.bases);
    notify(stored);
    if (result.status !== "saved") {
      current.set = {};
      return result;
    }
    for (const field of written) current.bases[field] = result.rule.versions[field];
    current.set = withoutFields(current.set, (["name", "code"] as const).filter((field) => !result.conflict?.includes(field)));
    return stored === undefined ? result : { ...result, ...doneOf(stored) };
  }

  port.onMessage.addListener((message: unknown) => {
    if (!isRuleEdit(message)) return;
    run(async () => {
      if (message.type === "draft") {
        Object.assign(of(message.id as Id).set, message.set);
        return;
      }
      if (message.type === "base") {
        const current = of(message.id as Id);
        Object.assign(current.bases, message.versions);
        current.set = withoutFields(current.set, Object.keys(message.versions) as RuleField[]);
        return;
      }
      if (message.type === "discard") {
        if (draft?.id === message.id) draft.set = withoutFields(draft.set, message.fields as RuleField[]);
        return;
      }
      let reply: RuleEditReply;
      try {
        if (message.type === "commit") {
          reply = { seq: message.seq, ok: true, result: await commit() };
        } else if (message.type === "network") {
          const { result, stored } = await writeNetwork(await store(), message.id as Id, message.granted);
          notify(stored);
          reply = { seq: message.seq, ok: true, result: result.status === "saved" && stored !== undefined ? { ...result, ...doneOf(stored) } : result };
        } else if (message.type === "trigger") {
          const { result, stored, resumed } = await writeTrigger(await store(), message.id as Id, message.trigger, message.enabled, message.resume === true);
          notify(stored);
          if (resumed) announceRuns([message.id as Id]);
          reply = { seq: message.seq, ok: true, result: result.status === "saved" && stored !== undefined ? { ...result, ...doneOf(stored) } : result };
        } else {
          const stored = await removeRule(await store(), message.id as Id);
          notify(stored);
          reply = { seq: message.seq, ok: true, result: stored === undefined ? {} : doneOf(stored) };
        }
      } catch (error) {
        console.error(`${message.type} failed:`, error);
        reply = { seq: message.seq, ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      if (connected) port.postMessage(reply);
    });
  });

  port.onDisconnect.addListener(() => {
    connected = false;
    run(async () => {
      try {
        await commit();
      } catch (error) {
        console.error("writing the rule draft failed:", error);
      }
    });
  });
}

/**
 * Writes a draft's fields, skipping each whose stored version isn't the one
 * `standing` names. Writes the address only when no other live bookmark has
 * it, as `save` does.
 */
async function write(store: IndexedDbStore, id: Id, fields: EditFields, notify: Notify, standing: Partial<EditVersions>): Promise<EditResults["commit"]> {
  let problem: AddressProblem | undefined;
  const address = fields.address === undefined ? undefined : normalizeAddress(fields.address);
  if (fields.address !== undefined && address === undefined) problem = "invalid";
  let stored: Stored;
  try {
    stored = await store.applyPlanned(async (reader) => {
      const current = await reader.get("bookmark", id);
      const stands = (field: EditField) => fields[field] !== undefined && (current === undefined || standing[field] === undefined || standing[field] === fieldVersion(current, field));
      const set: { title?: string; address?: string; notes?: string } = {};
      if (stands("title")) set.title = (fields.title as string).toWellFormed();
      if (stands("notes")) set.notes = (fields.notes as string).toWellFormed();
      if (address !== undefined && stands("address")) {
        const others = (await reader.bookmarksAt(address)).filter((bookmark) => bookmark.id !== id && isLive(bookmark));
        if (others.length === 0) set.address = address;
        else problem = "taken";
      }
      return [{ kind: "bookmark", type: "update", id, set }];
    }, { actor: USER });
  } catch (error) {
    if (error instanceof OpError && error.code === "deleted") return { status: "removed" };
    throw error;
  }
  notify(stored);
  // Core writes nothing when the values are unchanged.
  const bookmark = stored.records.length > 0 ? written(stored, id) : await store.get("bookmark", id);
  if (bookmark === undefined) throw new Error(`bookmark ${id} doesn't exist`);
  return { status: "saved", bookmark: await viewOf(store, bookmark), ...(problem && { problem }), ...doneOf(stored) };
}

async function update(store: IndexedDbStore, edit: Extract<Edit, { type: "update" }>, notify: Notify): Promise<EditResults["update"]> {
  const id = edit.id;
  const change: Change = {
    kind: "bookmark",
    type: "update",
    id,
    ...(edit.add && { add: { ...edit.add, ...(edit.add.tags && { tags: edit.add.tags.map((tag) => tag.toWellFormed()) }) } }),
    ...(edit.remove && { remove: edit.remove }),
    ...((edit.archived !== undefined || edit.starred !== undefined || edit.removeText) && {
      set: { ...(edit.archived !== undefined && { archived: edit.archived }), ...(edit.starred !== undefined && { starred: edit.starred }), ...(edit.removeText && { text: "" }) },
    }),
  } as Change;
  let stored: Stored;
  try {
    stored = await store.apply([change], { actor: USER });
  } catch (error) {
    if (error instanceof OpError) {
      if (error.code === "deleted") return { status: "removed" };
      if (error.code === "invalid") return { status: "invalid" };
      if (error.code === "not-found" && (await store.get("bookmark", id)) !== undefined) return { status: "missing" };
    }
    throw error;
  }
  notify(stored);
  const bookmark = stored.records.length > 0 ? written(stored, id) : await store.get("bookmark", id);
  if (bookmark === undefined) throw new Error(`bookmark ${id} doesn't exist`);
  return { status: "saved", bookmark: await viewOf(store, bookmark), ...doneOf(stored) };
}

async function remove(store: Store, id: Id, notify: Notify): Promise<EditResults["remove"]> {
  try {
    const stored = await store.apply([{ kind: "bookmark", type: "delete", id }], { actor: USER });
    notify(stored);
    return doneOf(stored);
  } catch (error) {
    if (!(error instanceof OpError && error.code === "deleted")) throw error;
    return {};
  }
}

function written(stored: Stored, id: Id): Bookmark {
  const found = stored.records.find((item) => item.kind === "bookmark" && item.record.id === id);
  if (found === undefined) throw new Error(`the write didn't touch bookmark ${id}`);
  return found.record as Bookmark;
}

/**
 * Prunes the history on every call. A call during a run starts another run
 * after it, so a write that takes the log over the cap is pruned.
 */
export function logPruning(store: () => Promise<IndexedDbStore>): () => void {
  let running = false;
  let again = false;
  const run = () => {
    running = true;
    again = false;
    store()
      .then((opened) => pruneHistory(opened))
      .catch((error: unknown) => console.error("pruning the history failed:", error))
      .finally(() => {
        running = false;
        if (again) run();
      });
  };
  return () => {
    if (running) again = true;
    else run();
  };
}

/**
 * Erases the page text of bookmarks deleted 30 days ago. Called on start and
 * after each write, so it needs no alarm; does nothing before the last run's
 * `next`.
 */
export function textExpiry(store: () => Promise<IndexedDbStore>, expired: () => void = () => {}, now: () => number = () => Date.now()): () => void {
  let running = false;
  let next = 0;
  return () => {
    if (running || now() < next) return;
    running = true;
    store()
      .then((opened) => opened.expireText())
      .then(
        (result) => {
          next = result.next;
          if (result.bookmarks > 0) expired();
        },
        (error: unknown) => console.error("erasing expired page text failed:", error),
      )
      .finally(() => {
        running = false;
      });
  };
}

export function announceDetails(bookmarks: Id[]): void {
  const notice: ChangeNotice = { ids: bookmarks, details: bookmarks };
  const channel = new BroadcastChannel(CHANGES_CHANNEL);
  channel.postMessage(notice);
  channel.close();
}

export function announceLinks(bookmarks: Id[]): void {
  const notice: ChangeNotice = { ids: [], links: bookmarks };
  const channel = new BroadcastChannel(CHANGES_CHANNEL);
  channel.postMessage(notice);
  channel.close();
}

export function announceUnrecognized(bookmarks: Id[]): void {
  const notice: ChangeNotice = { ids: [], unrecognized: bookmarks };
  const channel = new BroadcastChannel(CHANGES_CHANNEL);
  channel.postMessage(notice);
  channel.close();
}

export function announceImages(bookmarks: Id[]): void {
  const notice: ChangeNotice = { ids: [], images: bookmarks };
  const channel = new BroadcastChannel(CHANGES_CHANNEL);
  channel.postMessage(notice);
  channel.close();
}

export function announceRuns(rules: Id[]): void {
  const notice: ChangeNotice = { ids: [], runs: rules };
  const channel = new BroadcastChannel(CHANGES_CHANNEL);
  channel.postMessage(notice);
  channel.close();
}

/** `ran` names the rule whose automatic run made the write. */
export function announce(stored: Stored, origin: Origin, offerUndo = true, ran?: ChangeNotice["ran"]): void {
  if (stored.records.length === 0) return;
  const { done } = offerUndo ? doneOf(stored) : {};
  const removed = stored.records.some((item) => item.kind === "bookmark" && item.record.deleted) || stored.entries.some((entry) => entry.op.kind === "bookmark" && entry.op.type === "restore");
  const notice: ChangeNotice = { ids: stored.records.map((item) => item.record.id), ...(done && { done: { ...done, popup: origin.popup } }), ...(ran && { ran }), ...(removed && { removed }) };
  const channel = new BroadcastChannel(CHANGES_CHANNEL);
  channel.postMessage(notice);
  channel.close();
}
