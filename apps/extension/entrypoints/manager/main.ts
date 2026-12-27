import { DETAILS_TYPES, joinQueries, matchSpans, QUERY_KEYS, queryPath, queryPieces, queryProblems, queryTerm, queryTermAt, shownWords, type QueryCollection, type DetailsType, type Id, type LibraryView, type ListedView, type QueryKey, type Trigger } from "@bkmrk/core";
import { RECIPES } from "@bkmrk/rules/recipes";
import { RULE_REFERENCE, rulePrompt } from "@bkmrk/rules/reference";
import { readRuleFile, RULE_FILE_BYTES, RuleFileError, writeRuleFile } from "@bkmrk/rules/rule-file";
import { Manager, SearchProblem, shortcutText, type Done, type ManagerSource } from "@bkmrk/ui";
import { mount } from "svelte";
import { browser } from "wxt/browser";
import "../../assets/fonts.css";
import "../../assets/base.css";
import { COMMANDS } from "../../lib/commands.ts";
import { dataConsent, withData } from "../../lib/data-consent.ts";
import { RULE_DATA } from "../../lib/data-types.ts";
import { EditPort } from "../../lib/edits.ts";
import { readImages } from "../../lib/image-store.ts";
import { CHANGES_CHANNEL, LINK_CHECK_PORT, PAGE_TEXTS_IDS, RULE_JOB_PORT, SITE_ACCESS, type ChangeNotice, type LinkCheckProgress, type LinkCheckStart, type WriteRequest } from "../../lib/protocol.ts";
import { RuleEditPort } from "../../lib/rule-edits.ts";
import { BackgroundError, read, request as send, resend } from "../../lib/request.ts";
import { SAVE_TABS_HASH } from "../../lib/menus.ts";
import { countTabs, saveTabs } from "../../lib/save-tabs.ts";
import { removedSource, settingsSource } from "../../lib/settings-client.ts";
import { transferSource } from "../../lib/transfer-client.ts";

const actions = new Set<(done: Done) => void>();

function tap<T>(result: T): T {
  const { done } = result as { done?: Done };
  if (done !== undefined) for (const listener of actions) listener(done);
  return result;
}

async function request<R extends WriteRequest>(message: R) {
  return tap(await send(message));
}

const port = new EditPort();
const edits: ManagerSource["edits"] = {
  draft: (id, set) => port.draft(id as Id, set),
  base: (id, versions) => port.base(id as Id, versions),
  commit: async () => tap(await port.commit()),
  update: async (id, change) => tap(await port.update(id as Id, change as never)),
  remove: async (id) => tap(await port.remove(id as Id)),
};

const ruleEdits = new RuleEditPort();

/**
 * Asks for access to every site for a rule. The background hears before the
 * prompt, so no release takes the grant, and then hears the answer. The browser
 * grants access the extension already holds without asking, so that doesn't
 * count as the user's answer; only `allowHeldAccess` lets rules use it. Firefox
 * asks for consent to `RULE_DATA` in the same prompt, or alone when the
 * extension holds the access.
 */
async function requestSiteAccess(): Promise<boolean> {
  // Neither is awaited before the prompt, which the click's gesture must still cover.
  const heldBefore = browser.permissions.contains(SITE_ACCESS).catch(() => true);
  const asking = resend({ type: "siteAccess" }).catch((error: unknown) => console.warn("telling the background about the site access request failed:", error));
  let granted: boolean;
  try {
    granted = (await browser.permissions.request(withData(SITE_ACCESS, RULE_DATA))) && !(await heldBefore);
  } catch (error) {
    console.warn("asking for site access failed:", error);
    granted = false;
  }
  await asking;
  const { held } = await resend({ type: "siteAccess", granted });
  return granted && held;
}

/** Records that the user allows rules to use site access another feature holds. */
async function allowHeldAccess(): Promise<boolean> {
  await resend({ type: "siteAccess" });
  return (await resend({ type: "siteAccess", granted: true, confirmed: true })).held;
}

const rules: ManagerSource["rules"] = {
  list: () => read({ type: "rules" }),
  get: async (id) => (await read({ type: "rule", id: id as Id })).rule,
  create: async (name, code, trigger) => (await request({ type: "ruleCreate", name, code, permissions: [], ...(trigger && { trigger: trigger as Trigger }) })).id,
  // The background writes the latest draft when this port closes, however the tab closes.
  draft: (id, set) => ruleEdits.draft(id as Id, set),
  base: (id, versions) => ruleEdits.base(id as Id, versions),
  discard: (id, fields) => ruleEdits.discard(id as Id, fields),
  async commit() {
    const result = tap(await ruleEdits.commit());
    return result.status === "saved" ? { status: "saved", rule: result.rule, ...(result.problem && { problem: result.problem }), ...(result.conflict && { conflict: result.conflict }) } : result;
  },
  async network(id, granted) {
    const result = tap(await ruleEdits.network(id as Id, granted));
    return result.status === "saved" ? result.rule : null;
  },
  siteAccess: async () => (await read({ type: "ruleAccess" })).access,
  requestSiteAccess,
  consent: () => dataConsent(RULE_DATA),
  allowHeldAccess,
  async trigger(id, trigger, enabled, resume) {
    const result = tap(await ruleEdits.trigger(id as Id, trigger as Trigger, enabled, resume));
    if (result.status === "invalid") throw new Error("the background refused the trigger as invalid");
    return result.status === "saved" ? result.rule : null;
  },
  async run(rule, scope, job) {
    const view = scope.view as ListedView;
    const sort = scope.sort === undefined ? {} : { sort: scope.sort };
    const result = await request("ids" in scope ? { type: "ruleRun", rule: rule as Id, ids: scope.ids as Id[], view, ...sort, job } : { type: "ruleRun", rule: rule as Id, view, query: scope.query, ...sort, job });
    if (result.status !== "applied") return result.status === "too-large" ? { status: "too-large" } : result;
    return { status: "applied", changed: result.changed, moved: result.moved, failed: result.failed, ...(result.done && { group: result.done.group }) };
  },
  remove: async (id) => tap(await ruleEdits.remove(id as Id)),
  compile: async (code) => (await read({ type: "ruleCompile", source: code })).error,
  scope: (view) => read({ type: "ruleScope", view: view as ListedView }),
  dryRun: ({ rule, source: code, ids, total, job, claimed }) => read({ type: "ruleDryRun", rule: rule as Id, source: code, ids: ids as Id[], total, job, ...(claimed && { claimed }) }),
  async apply(rule, { view, digest, token }, job) {
    const result = await request({ type: "ruleApply", rule: rule as Id, view: view as ListedView, tested: { digest, token }, job });
    if (result.status !== "applied") return result.status === "too-large" ? { status: "too-large" } : result;
    return { status: "applied", changed: result.totals.written, moved: result.totals.moved, failed: result.totals.failed, ...(result.done && { group: result.done.group }) };
  },
  cancel: async (job) => void (await send({ type: "ruleCancel", job })),
  hold(job) {
    const port = browser.runtime.connect({ name: RULE_JOB_PORT });
    port.postMessage({ job });
    return () => port.disconnect();
  },
  prompt: async () => rulePrompt((await read({ type: "ruleSamples" })).shapes),
  reference: RULE_REFERENCE,
  recipes: RECIPES,
  writeFile(rule, description) {
    try {
      return { text: writeRuleFile({ ...rule, trigger: rule.trigger as Trigger }, description) };
    } catch (error) {
      if (error instanceof RuleFileError) return { problem: error.message };
      throw error;
    }
  },
  async readFile(file) {
    if (file.size > RULE_FILE_BYTES) return { problem: "The file is larger than 1 MB, too large for a rule." };
    try {
      const { api, ...rule } = readRuleFile(await file.text());
      return { ...rule, newer: api > RULE_REFERENCE.version };
    } catch (error) {
      if (error instanceof RuleFileError) return { problem: error.message };
      throw error;
    }
  },
};

// Read when the Save all tabs confirmation opens, since the save must ask for access before it awaits anything.
let tabsWindow: number | undefined;

const askOnOpen = location.hash === SAVE_TABS_HASH;
if (askOnOpen) history.replaceState(null, "", location.pathname + location.search);

const tabs: ManagerSource["tabs"] = {
  askOnOpen,
  async count() {
    tabsWindow = (await browser.tabs.getCurrent())?.windowId;
    if (tabsWindow === undefined) throw new Error("the manager's tab has no window");
    return countTabs(tabsWindow);
  },
  async save(collection, text) {
    if (tabsWindow === undefined) throw new Error("the Save all tabs confirmation opened without a window");
    const result = tap(await saveTabs(tabsWindow, collection, text));
    if (result.status !== "saved") return result.status;
    const { saved, existing, repeated, unsaveable, collection: created, done, read, textRefused } = result;
    return {
      saved,
      existing,
      repeated,
      unsaveable,
      ...(created !== undefined && { collection: created }),
      ...(done && { group: done.group }),
      ...(read !== undefined && { read }),
      ...(textRefused === true && { textRefused }),
    };
  },
};

const open: ManagerSource["open"] = {
  async list(scope) {
    const view = scope.view as ListedView;
    const sort = scope.sort === undefined ? {} : { sort: scope.sort };
    return read("ids" in scope ? { type: "openList", ids: scope.ids as Id[], view, ...sort } : { type: "openList", view, query: scope.query, ...sort });
  },
  async tabs(pages) {
    // Firefox loads a discarded tab only when it shows; Chrome has no such option and loads every tab.
    for (const [index, page] of pages.entries()) {
      if (index === 0) await browser.tabs.create({ url: page.address, active: true });
      else await browser.tabs.create({ url: page.address, active: false, ...(import.meta.env.FIREFOX && { discarded: true, ...(page.title !== "" && { title: page.title }) }) });
    }
  },
};

const markdown: ManagerSource["markdown"] = {
  async list(scope) {
    const view = scope.view as ListedView;
    const sort = scope.sort === undefined ? {} : { sort: scope.sort };
    const listed = await read("ids" in scope ? { type: "listed", ids: scope.ids as Id[], view, ...sort } : { type: "listed", view, query: scope.query, ...sort });
    if (listed.problem !== undefined) throw new SearchProblem(listed.problem);
    return listed.ids;
  },
  read: (ids, text) => read({ type: "pageTexts", ids: ids.slice(0, PAGE_TEXTS_IDS) as Id[], text }),
};

const source: ManagerSource = {
  search: (query, view, sort, offset, limit, generation) => read({ type: "search", query, view: view as never, sort, offset, limit, ...(generation !== undefined && { generation }) }),
  async position(query, view, sort, id) {
    const { position, generation } = await read({ type: "searchPosition", query, view: view as never, sort, id: id as Id });
    return { position: position ?? undefined, generation };
  },
  bookmarks: async (ids) => (await read({ type: "bookmarks", ids: ids as Id[] })).bookmarks,
  textExcerpt: (id) => read({ type: "textExcerpt", id: id as Id }),
  suggestTags: async (id) => (await read({ type: "suggestTags", id: id as Id })).tags.map((found) => found.tag),
  images: readImages,
  removeThumbnail: async (id) => void (await send({ type: "removeThumbnail", id: id as Id })),
  removeDetails: async (id) => void (await send({ type: "removeDetails", id: id as Id })),
  async pageText(id) {
    const { bookmark, text, words } = await read({ type: "pageText", id: id as Id });
    return bookmark === null ? null : { bookmark, text, words };
  },
  collections: async () => (await read({ type: "collections" })).collections,
  counts: () => read({ type: "counts" }),
  summary: (ids, view, query) => read({ type: "summary", ids: ids as Id[], view: view as never, query }),
  async bulk(ids, action, view, ondone) {
    const result = await send({ type: "bulk", ids: ids as Id[], action: action as never, view: view as never });
    if (result.done !== undefined) ondone?.(result.done);
    return tap(result).changed;
  },
  async aggregate(query, view, limit) {
    const found = await read({ type: "aggregate", query, view: view as never, tags: limit, sites: limit, kinds: true, months: true });
    const kinds = (found.kinds?.buckets ?? []).flatMap(([kind, count]): [DetailsType, number][] => (DETAILS_TYPES.includes(kind as DetailsType) ? [[kind as DetailsType, count]] : []));
    return { matches: found.matches, tags: found.tags?.buckets ?? [], sites: found.sites?.buckets ?? [], months: found.months ?? [], kinds, building: found.building };
  },
  async countSaved(query, view, starts) {
    const found = await read({ type: "aggregate", query, view: view as never, saved: starts });
    return { counts: found.saved ?? [], matches: found.matches };
  },
  savedSearches: async () => (await read({ type: "savedSearches" })).searches,
  savedSearchCounts: async (ids) => new Map((await read({ type: "savedSearchCounts", ids: ids as Id[] })).counts),
  async saveSearch(name, query, view) {
    const result = await request({ type: "saveSearch", name, query, view: view as LibraryView });
    return result.status === "saved" ? { id: result.id } : result.status;
  },
  async updateSearch(id, set) {
    const { view, ...named } = set;
    const result = await request({ type: "updateSearch", id: id as Id, ...named, ...(view !== undefined && { view: view as LibraryView }) });
    return result.status === "saved" ? undefined : result.status;
  },
  async deleteSearch(id) {
    const result = await request({ type: "deleteSearch", id: id as Id });
    return result.status === "deleted" ? undefined : "missing";
  },
  syntax: {
    keys: QUERY_KEYS,
    termAt: queryTermAt,
    pieces: queryPieces,
    problems: (text, collections) => queryProblems(text, Date.now(), collections as QueryCollection[]),
    term: (key, value) => queryTerm(key as QueryKey, value),
    path: queryPath,
    join: joinQueries,
    marks(query, saved) {
      const terms = shownWords(query, saved);
      return terms.whole.length === 0 && terms.prefixes.length === 0 ? undefined : (text) => matchSpans(text, terms);
    },
    words(query, saved) {
      const terms = shownWords(query, saved);
      return [...terms.whole, ...terms.prefixes];
    },
  },
  async createCollection(name, parent) {
    const result = await request({ type: "createCollection", name, parent: parent as Id | null });
    return result.status === "created" ? { id: result.collection.id } : result.status;
  },
  async renameCollection(id, name) {
    const result = await request({ type: "renameCollection", id: id as Id, name });
    return result.status === "saved" ? undefined : result.status;
  },
  async moveCollection(id, parent) {
    const result = await request({ type: "moveCollection", id: id as Id, parent: parent as Id | null });
    return result.status === "saved" ? undefined : result.status;
  },
  async deleteCollection(id) {
    const result = await request({ type: "deleteCollection", id: id as Id });
    return result.status === "deleted" ? result.bookmarks : "missing";
  },
  async renameTag(from, to) {
    const result = await request({ type: "renameTag", from, to });
    return result.status === "renamed" ? result.changed : "invalid";
  },
  removeTag: async (tag) => (await request({ type: "removeTag", tag })).changed,
  edits,
  undo: (group, redo) => send({ type: "undo", group: group as Id, redo }),
  history: ({ before, limit, bookmark }) =>
    read({ type: "history", limit, ...(before !== undefined && { before }), ...(bookmark !== undefined && { bookmark: bookmark as Id }) }),
  historyChanges: (group, offset, limit) => read({ type: "historyChanges", group: group as Id, offset, limit }),
  subscribe(listener) {
    const channel = new BroadcastChannel(CHANGES_CHANNEL);
    channel.onmessage = (event: MessageEvent<ChangeNotice>) => listener(event.data);
    return () => channel.close();
  },
  actions(listener) {
    actions.add(listener);
    return () => actions.delete(listener);
  },
  async shortcut() {
    const [commands, platform] = await Promise.all([browser.commands.getAll(), browser.runtime.getPlatformInfo()]);
    const shortcut = commands.find((command) => command.name === "_execute_action")?.shortcut;
    return shortcut ? shortcutText(shortcut, platform.os === "mac") : undefined;
  },
  async toolbar() {
    // Firefox for Android has no toolbar: its menu lists the add-ons.
    if ((await browser.runtime.getPlatformInfo()).os === "android") return undefined;
    return import.meta.env.FIREFOX ? "firefox" : "chrome";
  },
  async commands() {
    const [found, platform] = await Promise.all([browser.commands.getAll(), browser.runtime.getPlatformInfo()]);
    const mac = platform.os === "mac";
    return {
      mac,
      commands: COMMANDS.map(({ name, label }) => {
        const shortcut = found.find((command) => command.name === name)?.shortcut;
        return { label, shortcut: shortcut ? shortcutText(shortcut, mac) : undefined };
      }),
    };
  },
  tabs,
  async openTab(address, active) {
    const here = await browser.tabs.getCurrent();
    await browser.tabs.create({ url: address, active, ...(here?.id !== undefined && { index: here.index + 1, openerTabId: here.id }) });
  },
  open,
  markdown,
  // The background has already logged the failures it reports.
  report(error) {
    if (!(error instanceof BackgroundError)) console.error(error);
  },
  rules,
  transfer: transferSource((done) => tap({ done })),
  settings: settingsSource(),
  removed: removedSource((done) => tap({ done })),
  links: {
    summary: () => read({ type: "linkSummary" }),
    checkAll: () => send({ type: "checkAllLinks" }),
    check(ids, progress) {
      const port = browser.runtime.connect({ name: LINK_CHECK_PORT });
      // A port's own disconnect() doesn't fire its onDisconnect, so the end and Cancel settle `done` themselves.
      let settle = () => {};
      const done = new Promise<void>((resolve) => (settle = resolve));
      port.onDisconnect.addListener(() => settle());
      port.onMessage.addListener((message: LinkCheckProgress) => {
        progress(message.done, message.total);
        if (message.finished !== true) return;
        port.disconnect();
        settle();
      });
      port.postMessage({ ids: ids as Id[] } satisfies LinkCheckStart);
      return {
        done,
        cancel() {
          port.disconnect();
          settle();
        },
      };
    },
  },
};

mount(Manager, { target: document.body, props: { source } });
