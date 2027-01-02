import { openStore, type IndexedDbStore } from "@bkmrk/storage";
import { browser } from "wxt/browser";
import { isLive, type PostPattern } from "@bkmrk/core";
import {
  announce,
  announceDetails,
  announceLinks,
  announceRuns,
  engineSuggest,
  handle,
  learnPattern,
  writePosts,
  logPruning,
  omniboxBookmark,
  omniboxPages,
  readTabs,
  readTabsBefore,
  ruleScope,
  saveTabs,
  serveEdits,
  serveRuleEdits,
  tabReadBudgetMs,
  tabsSavedBefore,
  textExpiry,
  type Origin,
  type Services,
} from "../lib/background.ts";
import { managerSearch, preparingText, searchText, suggestionText } from "../lib/omnibox.ts";
import { endSessionBadge, showBadge, showSessionBadge } from "../lib/badge.ts";
import { BACKUP_ALARM, Backups, localFile } from "../lib/backup.ts";
import { dataConsent, maySend } from "../lib/data-consent.ts";
import { LINK_DATA } from "../lib/data-types.ts";
import { linkFetch } from "../lib/link-fetch.ts";
import { LINK_ALARM, LinkChecks, linksOn, redirectsFollowed, serveLinkCheck } from "../lib/links.ts";
import { offscreenFile } from "../lib/offscreen-file.ts";
import { CAPTURE_READER, IMAGE_READER, type CapturePart, type ImageRequest } from "../lib/capture-reader.ts";
import { OPEN_MANAGER, SAVE_TABS } from "../lib/commands.ts";
import { openOnInstall } from "../lib/install.ts";
import { createMenus, menuSave, SAVE_TABS_HASH } from "../lib/menus.ts";
import { serveCollector } from "../lib/post-saves.ts";
import { PostSessions } from "../lib/post-sessions.ts";
import { COLLECTOR, PICKER, POSTS_PORT } from "../lib/posts-protocol.ts";
import { DATABASE, EDIT_PORT, isRequest, LINK_CHECK_PORT, REQUEST_PORT, RULE_EDIT_PORT, RULE_JOB_PORT, SITE_ACCESS, TAB_ACCESS, type PostSaveOptions, type Reply, type Request, type Result } from "../lib/protocol.ts";
import { keptRunning, serveRequest } from "../lib/request-port.ts";
import { RuleJobs } from "../lib/rule-jobs.ts";
import { readsEveryResponse, setRuleReads } from "../lib/rule-fetch.ts";
import { OffscreenRunner, FrameRunner } from "../lib/rule-runner.ts";
import { OffscreenEngine, WorkerEngine } from "../lib/search.ts";
import { SavedMark } from "../lib/saved-mark.ts";
import { TabSaves, tabsBadgeTitle, UNHELD_GRANT_MS } from "../lib/tabs.ts";
import { serveExport, serveImport } from "../lib/transfer.ts";
import { EXPORT_PORT, IMPORT_PORT } from "../lib/transfer-protocol.ts";
import { RULE_ALARM, Triggers } from "../lib/triggers.ts";

// Chrome stops an idle service worker, so this holds only a connection that the next message reopens.
let opening: Promise<IndexedDbStore> | undefined;
let stagedDropped = false;

function store(): Promise<IndexedDbStore> {
  opening ??= openStore(DATABASE)
    .then(async (opened) => {
      // Runs before anything else uses the store, so no import port of this background has staged text yet.
      if (!stagedDropped) await opened.dropStaged();
      stagedDropped = true;
      return opened;
    })
    .catch((error: unknown) => {
      opening = undefined;
      throw error;
    });
  return opening;
}

const offscreen = import.meta.env.FIREFOX ? undefined : new OffscreenRunner();
const engine = import.meta.env.FIREFOX ? new WorkerEngine() : new OffscreenEngine();
// The index removes a deleted bookmark's words only when it catches up, so an expiry triggers one.
const expireText = textExpiry(store, () => void engine.request({ type: "catchUp" }).catch((error: unknown) => console.error("catching the search index up failed:", error)));
const pruneLog = logPruning(store);

const savedMark = new SavedMark(store);

function maintain(): void {
  expireText();
  pruneLog();
  savedMark.all();
}
const rules = import.meta.env.FIREFOX ? new FrameRunner() : (offscreen as OffscreenRunner);
const keepAlive = () => void browser.runtime.getPlatformInfo().catch(() => {});

const jobs = new RuleJobs(keepAlive);

const triggers = new Triggers({
  store,
  rules,
  jobs,
  wrote(stored, ran) {
    announce(stored, { popup: false }, true, ran);
    jobs.written(stored);
    maintain();
  },
  recorded: (rule) => announceRuns([rule]),
  async scope(view) {
    const { ids, problem } = await ruleScope(services, view);
    return problem === undefined ? { ids } : { problem };
  },
  async alarm(when) {
    if (when === undefined) await browser.alarms.clear(RULE_ALARM);
    else await browser.alarms.create(RULE_ALARM, { when: Math.max(when, Date.now()) });
  },
  now: () => Date.now(),
  suggest: engineSuggest(engine),
});

/** `false` on a data-saving or cellular connection. Only Chrome has `navigator.connection`. */
function mayCheck(): boolean {
  const connection = (navigator as typeof navigator & { connection?: { saveData?: boolean; type?: string } }).connection;
  return navigator.onLine && connection?.saveData !== true && connection?.type !== "cellular";
}

const LINK_ALARM_MINUTES = 60;

const links = new LinkChecks({
  store,
  enabled: async () => (await linksOn(await store())) && (await maySend(LINK_DATA)),
  followRedirects: async () => redirectsFollowed(await store()),
  send: async (request) => ((await maySend(LINK_DATA)) ? linkFetch(request) : { kind: "canceled" }),
  online: mayCheck,
  // Firefox's extension policy upgrades every request to https.
  httpsOnly: import.meta.env.FIREFOX,
  async alarm(on) {
    if (!on) await browser.alarms.clear(LINK_ALARM);
    else if ((await browser.alarms.get(LINK_ALARM))?.periodInMinutes !== LINK_ALARM_MINUTES) await browser.alarms.create(LINK_ALARM, { delayInMinutes: LINK_ALARM_MINUTES, periodInMinutes: LINK_ALARM_MINUTES });
  },
  nextAlarm: async () => (await browser.alarms.get(LINK_ALARM))?.scheduledTime,
  changed: announceLinks,
  keepAlive,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
  random: () => Math.random(),
});

async function networkRule(): Promise<boolean> {
  return (await (await store()).db.rules.toArray()).some((rule) => isLive(rule) && rule.permissions.includes("network"));
}

function rulesWritten(): void {
  triggers.sync().catch((error: unknown) => console.error("scheduling rules failed:", error));
  tabs.releaseSites(true);
}

const TAB_ALARM = "tab-access";

/** The shortest delay Chrome allows an alarm. */
const ALARM_MIN_MS = 30_000;

let tabAlarm: Promise<unknown> = Promise.resolve();

/** Sets `TAB_ALARM` unless it is already set for later, so the last time asked for still leads to a release. */
function setTabAlarm(when: number): Promise<void> {
  const next = tabAlarm.then(async () => {
    const at = Math.max(when, Date.now() + ALARM_MIN_MS);
    const set = await browser.alarms.get(TAB_ALARM);
    if (set !== undefined && set.scheduledTime >= at) return;
    await browser.alarms.create(TAB_ALARM, { when: at });
  });
  tabAlarm = next.catch(() => {});
  return next;
}

const tabs = new TabSaves({
  store,
  save: (options, group, noted) => saveTabs(services, options, group, noted),
  savedBefore: (options, group, note) => tabsSavedBefore(services, options, group, note),
  read: (reads, options, group) => readTabs(services, reads, { popup: options.popup }, group),
  readMs: tabReadBudgetMs,
  readBefore: (ids, group) => readTabsBefore(services, ids, group),
  bulkSaved: (group, settled) => void triggers.bulkSaved(group, settled, "tabs").catch((error: unknown) => console.error("running save rules failed:", error)),
  saved(options, result, read) {
    browser.tabs
      .query({ active: true, windowId: options.window })
      // No active tab means the window is gone, and a badge without a tab would show on every tab.
      .then(([active]) => (active?.id === undefined ? undefined : showBadge(result.saved > 0 ? "saved" : result.existing + result.repeated > 0 ? "existing" : "unsaveable", active.id, read && tabsBadgeTitle(result.saved, read))))
      .catch((error: unknown) => console.error("showing the badge failed:", error));
  },
  alarm: setTabAlarm,
  held: () => savedMark.on(),
  networkRule,
  checksLinks: async () => linksOn(await store()),
  now: () => Date.now(),
});

// Only the rule editor's grant lets rules read every response; at an address no host permission covers, the browser applies its cross-origin rules.
setRuleReads((url) => readsEveryResponse(url, (origins) => browser.permissions.contains({ origins }), () => tabs.rulesGranted()));

const backups = new Backups({
  store,
  file: import.meta.env.FIREFOX ? localFile : offscreenFile,
  async admit(key, value, write) {
    const access = key === "savedMark" && value === "on" ? TAB_ACCESS : key === "linkCheck" && value === "on" ? SITE_ACCESS : undefined;
    if (access === undefined) {
      await write();
      return true;
    }
    // A queued release may remove the access after the page's request found it granted, so this checks once those settle.
    return tabs.exclusive(async () => {
      if (!(await browser.permissions.contains(access))) return false;
      if (key === "linkCheck" && !(await maySend(LINK_DATA))) return false;
      if (access === SITE_ACCESS) await tabs.notForRules();
      await write();
      return true;
    });
  },
  changed(key, value) {
    if (key === "linkRedirects") {
      links.redirectsTurned(value === "on").catch((error: unknown) => console.error("following the redirect setting failed:", error));
      return;
    }
    if (key === "linkCheck") {
      links.turned(value === "on").catch((error: unknown) => console.error("following the link check setting failed:", error));
      if (value === "off") tabs.releaseSites();
      return;
    }
    if (key !== "savedMark") return;
    savedMark.turned(value === "on");
    followTabs(value === "on");
    if (value === "off") tabs.release();
  },
  now: () => Date.now(),
});

/**
 * Turns link checks off after they lost site access or the user's consent.
 * bkmrk gives up neither while they are on, so the loss came from the user:
 * the setting follows.
 */
function followLinkAccess(): void {
  (async () => {
    if (!(await linksOn(await store()))) return;
    if ((await browser.permissions.contains(SITE_ACCESS)) && (await dataConsent(LINK_DATA)) === "given") return;
    await backups.set("linkCheck", "off");
  })().catch((error: unknown) => console.error("turning link checks off failed:", error));
}

/** Starts link checks that were on without consent. */
function consentAdded(): void {
  (async () => {
    if (await links.enabled()) await links.turned(true);
    announceLinks([]);
  })().catch((error: unknown) => console.error("starting link checks failed:", error));
}

/**
 * Gives up the `downloads` permission `UNHELD_GRANT_MS` after a grant unless
 * backups are on by then. The page asks for it before it stores the setting,
 * so a page that closes in between would otherwise leave the grant.
 */
function releaseDownloads(): void {
  backups.granted(Date.now() + UNHELD_GRANT_MS).catch((error: unknown) => console.error("recording the downloads grant failed:", error));
  setTimeout(() => backups.release().catch((error: unknown) => console.error("giving up the downloads permission failed:", error)), UNHELD_GRANT_MS);
}

const sessionListeners = {
  updated: (tab: number, change: { url?: string; status?: string }) => {
    if (change.url !== undefined || change.status !== undefined) sessions.again(tab).catch((error: unknown) => console.error("showing the collection's badge failed:", error));
  },
  removed: (tab: number) => void sessions.end(tab).catch((error: unknown) => console.error("ending a collection failed:", error)),
};

/** Listens only while a tab collects posts, so tab events don't start a stopped background otherwise. */
function followSessions(on: boolean): void {
  if (on === browser.tabs.onRemoved.hasListener(sessionListeners.removed)) return;
  if (!on) {
    browser.tabs.onUpdated.removeListener(sessionListeners.updated);
    browser.tabs.onRemoved.removeListener(sessionListeners.removed);
    return;
  }
  if (import.meta.env.FIREFOX) (browser.tabs.onUpdated.addListener as (listener: typeof sessionListeners.updated, filter: { properties: string[] }) => void)(sessionListeners.updated, { properties: ["url", "status"] });
  else browser.tabs.onUpdated.addListener(sessionListeners.updated);
  browser.tabs.onRemoved.addListener(sessionListeners.removed);
}

const sessions = new PostSessions(store, { show: showSessionBadge, end: endSessionBadge }, followSessions);

const services: Services = {
  store,
  async inject(tab, address, part, pattern) {
    // The top frame may have navigated: the reader checks the document's address before it reads.
    const target = { tabId: tab, frameIds: [0] };
    if (part !== "details") await browser.scripting.executeScript({ target, files: ["/capture.js"] });
    const [injection] = await browser.scripting.executeScript({
      target,
      func: (name: string, expected: string, part: CapturePart, pattern: PostPattern | null) =>
        (globalThis as unknown as Record<string, ((expected: string, part: CapturePart, pattern: PostPattern | null) => unknown) | undefined>)[name]?.(expected, part, pattern) ?? null,
      args: [CAPTURE_READER, address, part, pattern ?? null],
    });
    return injection?.result;
  },
  async collect(tab, address, options, pattern) {
    const target = { tabId: tab, frameIds: [0] };
    await browser.scripting.executeScript({ target, files: ["/post-collector.js"] });
    const [injection] = await browser.scripting.executeScript({
      target,
      func: (name: string, expected: string, options: PostSaveOptions, pattern: PostPattern | null) =>
        (globalThis as unknown as Record<string, ((expected: string, options: PostSaveOptions, pattern: PostPattern | null) => unknown) | undefined>)[name]?.(expected, options, pattern) ?? null,
      args: [COLLECTOR, address, options, pattern ?? null],
    });
    return injection?.result;
  },
  async teach(tab, address, options) {
    const target = { tabId: tab, frameIds: [0] };
    await browser.scripting.executeScript({ target, files: ["/post-picker.js"] });
    const [injection] = await browser.scripting.executeScript({
      target,
      func: (name: string, expected: string, options: PostSaveOptions) => (globalThis as unknown as Record<string, ((expected: string, options: PostSaveOptions) => unknown) | undefined>)[name]?.(expected, options) ?? null,
      args: [PICKER, address, options],
    });
    return injection?.result;
  },
  async injectImages(tab, request) {
    const target = { tabId: tab, frameIds: [0] };
    if (request.type === "list") await browser.scripting.executeScript({ target, files: ["/page-images.js"] });
    const [injection] = await browser.scripting.executeScript({
      target,
      func: (name: string, request: ImageRequest) => (globalThis as unknown as Record<string, ((request: ImageRequest) => Promise<unknown>) | undefined>)[name]?.(request) ?? null,
      args: [IMAGE_READER, request],
    });
    return injection?.result;
  },
  async tab(id) {
    const { url, favIconUrl, active, windowId, status, discarded } = await browser.tabs.get(id);
    return { url, favIconUrl, active, windowId, status, discarded };
  },
  screenshot: (window) => browser.tabs.captureVisibleTab(window, { format: "jpeg", quality: 92 }),
  watchTab(tab) {
    let moved = false;
    const activated = () => {
      moved = true;
    };
    const updated = (id: number, change: { status?: string; url?: string }) => {
      if (id === tab && (change.status === "loading" || change.url !== undefined)) moved = true;
    };
    browser.tabs.onActivated.addListener(activated);
    browser.tabs.onUpdated.addListener(updated);
    return {
      moved: () => moved,
      stop() {
        browser.tabs.onActivated.removeListener(activated);
        browser.tabs.onUpdated.removeListener(updated);
      },
    };
  },
  engine,
  rules,
  jobs,
  triggers,
  tabs,
  backups,
  links,
  sessions,
  wrote: maintain,
  rulesWritten,
};

/**
 * Gives up the `bookmarks` permission when the background starts and when an
 * import's port closes, in case the page closed or crashed before it did.
 */
function releaseBookmarks(): void {
  browser.permissions.remove({ permissions: ["bookmarks"] }).catch((error: unknown) => console.error("giving up the bookmarks permission failed:", error));
}

/** Whether a change of permissions names types of data, which only Firefox's do. */
function dataTypes(change: object): boolean {
  return import.meta.env.FIREFOX && ((change as { data_collection?: string[] }).data_collection ?? []).length > 0;
}

function extensionPage(url: string | undefined): boolean {
  return url !== undefined && url.startsWith(browser.runtime.getURL("/"));
}

function origin(url: string | undefined): Origin {
  return { popup: url !== undefined && new URL(url).pathname === "/popup.html" };
}

function answer(message: Request, url: string | undefined): Promise<Reply> {
  const answering = handle(services, message, origin(url)).then(
    (result): Reply => ({ ok: true, result }),
    (error: unknown): Reply => {
      console.error(`${message.type} failed:`, error);
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    },
  );
  return keptRunning(answering, keepAlive);
}

const markListeners = {
  activated: ({ tabId }: { tabId: number }) => savedMark.tab(tabId),
  updated: (tabId: number, change: { url?: string; status?: string }) => savedMark.updated(tabId, change),
  focused: () => savedMark.all(),
};

/** Listens only while the saved mark is on, so tab events don't start a stopped background otherwise. */
function followTabs(on: boolean): void {
  if (on === browser.tabs.onActivated.hasListener(markListeners.activated)) return;
  if (!on) {
    browser.tabs.onActivated.removeListener(markListeners.activated);
    browser.tabs.onUpdated.removeListener(markListeners.updated);
    browser.windows.onFocusChanged.removeListener(markListeners.focused);
    return;
  }
  browser.tabs.onActivated.addListener(markListeners.activated);
  if (import.meta.env.FIREFOX) (browser.tabs.onUpdated.addListener as (listener: typeof markListeners.updated, filter: { properties: string[] }) => void)(markListeners.updated, { properties: ["url", "status"] });
  else browser.tabs.onUpdated.addListener(markListeners.updated);
  browser.windows.onFocusChanged.addListener(markListeners.focused);
}

/**
 * Chrome rejects a description that doesn't parse as XML; "Search bookmarks"
 * then takes its place, so the suggestion never keeps an earlier input's text.
 */
function setDefaultSuggestion(description: string): void {
  Promise.resolve()
    .then(() => browser.omnibox.setDefaultSuggestion({ description }))
    .catch(() => browser.omnibox.setDefaultSuggestion({ description: "Search bookmarks" }))
    .catch((error: unknown) => console.error("setting the address bar's default suggestion failed:", error));
}

/** In Firefox, the unlimitedStorage permission alone leaves the library with a size limit and open to deletion when storage runs low. */
async function keepStorage(): Promise<void> {
  // The background is typed as a worker, which has no persist(). In Firefox it's a page.
  const storage = navigator.storage as StorageManager & { persist(): Promise<boolean> };
  if (!(await storage.persisted()) && !(await storage.persist())) console.warn("Firefox may delete the library when storage runs low");
}

export default defineBackground({
  type: { firefox: "module" },
  main() {
    maintain();
    releaseBookmarks();
    // With the unlimitedStorage permission, Firefox grants this without asking.
    if (import.meta.env.FIREFOX) void keepStorage().catch((error: unknown) => console.error("making the storage persistent failed:", error));

    // Having this listener makes the browser start the background when it starts, so missed schedules run.
    browser.runtime.onStartup.addListener(() => {
      tabs.started();
      sessions.clear().catch((error: unknown) => console.error("clearing collections failed:", error));
    });
    followSessions(true);
    sessions.restore().catch((error: unknown) => console.error("showing the collections' badges failed:", error));
    browser.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === RULE_ALARM) triggers.due().catch((error: unknown) => console.error("running scheduled rules failed:", error));
      else if (alarm.name === TAB_ALARM) tabs.release();
      else if (alarm.name === BACKUP_ALARM) backups.run(false).catch((error: unknown) => console.error("writing a backup failed:", error));
      // Sets the hourly alarm again after a pass, in case the one that fired was a one-time alarm.
      else if (alarm.name === LINK_ALARM) links.pass().then(() => links.sync()).catch((error: unknown) => console.error("checking links failed:", error));
    });
    triggers.wake().catch((error: unknown) => console.error("resuming rules failed:", error));
    tabs.release();
    backups.sync().catch((error: unknown) => console.error("scheduling backups failed:", error));
    links.sync().catch((error: unknown) => console.error("scheduling link checks failed:", error));
    backups.release().catch((error: unknown) => console.error("giving up the downloads permission failed:", error));

    // The browser keeps menu items across background restarts, and refuses an id it already holds.
    browser.runtime.onInstalled.addListener((details) => {
      createMenus().catch((error: unknown) => console.error("creating the menu items failed:", error));
      openOnInstall(details, store).catch((error: unknown) => console.error("opening the manager failed:", error));
    });
    browser.contextMenus.onClicked.addListener((info, tab) => {
      const save = menuSave(info, tab);
      if (save === undefined) return;
      (handle(services, save, { popup: false }) as Promise<Result<typeof save>>)
        .then((result) => showBadge(result.status === "created" ? "saved" : result.status, tab?.id))
        .catch((error: unknown) => {
          console.error("saving from the menu failed:", error);
          return showBadge("failed", tab?.id);
        })
        .catch((error: unknown) => console.error("showing the badge failed:", error));
    });
    browser.permissions.onAdded.addListener((added) => {
      const { permissions, origins } = added;
      tabs.added(permissions, origins);
      if (dataTypes(added)) consentAdded();
      if (permissions?.includes("downloads")) releaseDownloads();
    });
    browser.permissions.onRemoved.addListener((removed) => {
      const { permissions, origins } = removed;
      const sites = origins?.some((origin) => SITE_ACCESS.origins.includes(origin)) === true;
      if (sites) tabs.sitesRemoved();
      if (sites || dataTypes(removed)) followLinkAccess();
      if (permissions?.includes("downloads")) backups.lost().catch((error: unknown) => console.error("recording the lost downloads permission failed:", error));
      // bkmrk gives up tab access only while the mark is off, so a loss while it is on came from the user: the setting follows.
      if (permissions?.includes("tabs"))
        savedMark
          .on()
          .then(async (on) => (on && !(await browser.permissions.contains(TAB_ACCESS)) ? backups.set("savedMark", "off") : undefined))
          .catch((error: unknown) => console.error("turning the saved mark off failed:", error));
    });
    // Chrome starts a stopped service worker only for listeners added in its first turn, before the setting can be read.
    followTabs(true);
    savedMark.on().then(followTabs, () => {});
    browser.commands.onCommand.addListener((command, tab) => {
      // Chrome documents `permissions.request` only for clicks, so the command opens a confirmation whose Save button asks.
      if (command !== OPEN_MANAGER && command !== SAVE_TABS) return;
      const url = browser.runtime.getURL(command === SAVE_TABS ? `/manager.html${SAVE_TABS_HASH}` : "/manager.html");
      browser.tabs.create({ url, ...(tab?.windowId !== undefined && { windowId: tab.windowId }) }).catch((error: unknown) => console.error("opening the manager failed:", error));
    });

    // Chrome parses suggestion descriptions as XML; Firefox shows them as plain text.
    const markup = !import.meta.env.FIREFOX;
    // The newest text typed, so a late reply for older text doesn't change the default suggestion.
    let typed = "";
    browser.omnibox.onInputChanged.addListener((text, suggest) => {
      typed = text;
      setDefaultSuggestion(searchText(text, markup));
      if (text.trim() === "") return suggest([]);
      omniboxPages(services, text)
        .then(({ building, pages }) => {
          if (building && typed === text) setDefaultSuggestion(preparingText(text, markup));
          suggest(pages.map((page) => ({ content: page.address, description: suggestionText(page, text, markup) })));
        })
        .catch((error: unknown) => {
          console.error("suggesting bookmarks failed:", error);
          suggest([]);
        });
    });
    browser.omnibox.onInputEntered.addListener((text, disposition) => {
      omniboxBookmark(services, text)
        .then((bookmark) => {
          const url = bookmark ? text : browser.runtime.getURL(managerSearch(text) as "/manager.html");
          return disposition === "currentTab" ? browser.tabs.update({ url }) : browser.tabs.create({ url, active: disposition === "newForegroundTab" });
        })
        .catch((error: unknown) => console.error("opening from the address bar failed:", error));
    });

    browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (sender.id !== browser.runtime.id) return;
      // Messages from the collector and the picker in a tab's top frame, which carry only a count or an end.
      if (sender.tab?.id !== undefined && sender.frameId === 0 && !extensionPage(sender.url)) {
        const event = message as { type?: unknown; event?: unknown; count?: unknown } | null;
        if (event?.type !== "postSessionEvent") return;
        const tab = sender.tab.id;
        const done = event.event === "ended" ? sessions.end(tab) : event.event === "count" && Number.isSafeInteger(event.count) ? sessions.count(tab, event.count as number) : undefined;
        done?.catch((error: unknown) => console.error("following a collection failed:", error));
        return;
      }
      // Requests come only from extension pages, never from a script in a web page.
      if (!extensionPage(sender.url)) return;
      if (offscreen !== undefined && (message as { type?: unknown } | null)?.type === "ruleFetch") {
        void offscreen.handleRuleFetch(message, sender.url).then(sendResponse);
        return true;
      }
      if (!isRequest(message)) return;
      answer(message, sender.url)
        .then(sendResponse)
        .catch((error: unknown) => console.error(`replying to ${message.type} failed:`, error));
      // Keeps the reply channel open until sendResponse runs.
      return true;
    });

    browser.runtime.onConnect.addListener((port) => {
      if (port.sender?.id !== browser.runtime.id) return;
      if (port.name === POSTS_PORT) {
        // The page's address comes from the browser, never from the port's messages.
        const page = port.sender.url;
        const tab = port.sender.tab?.id;
        if (tab === undefined || port.sender.frameId !== 0 || page === undefined || extensionPage(page)) port.disconnect();
        else
          serveCollector(
            port,
            page,
            async (posts, options, key) => {
              const result = await writePosts(services, posts, options, { popup: false }, key);
              await sessions.end(tab);
              showBadge(result.status !== "saved" ? "failed" : result.saved > 0 ? "saved" : "existing", tab).catch((error: unknown) => console.error("showing the badge failed:", error));
              return result;
            },
            (pattern) => learnPattern(services, page, pattern),
          );
        return;
      }
      if (!extensionPage(port.sender.url)) return;
      if (port.name === REQUEST_PORT) serveRequest(port, answer);
      else if (port.name === EDIT_PORT) serveEdits(port, store, origin(port.sender.url), maintain);
      else if (port.name === RULE_EDIT_PORT)
        serveRuleEdits(port, store, origin(port.sender.url), (stored) => {
          jobs.written(stored);
          maintain();
          rulesWritten();
        });
      else if (port.name === RULE_JOB_PORT) services.jobs.serve(port);
      else if (port.name === LINK_CHECK_PORT) serveLinkCheck(port, links);
      else if (port.name === IMPORT_PORT)
        serveImport(
          port,
          store,
          (stored, detailed) => {
            announce(stored, origin(port.sender?.url));
            if (detailed.length > 0) announceDetails(detailed);
            jobs.written(stored);
            maintain();
            if (stored.records.some((item) => item.kind === "rule")) rulesWritten();
          },
          releaseBookmarks,
        );
      else if (port.name === EXPORT_PORT) serveExport(port, store, () => void backups.exported().catch((error: unknown) => console.error("recording the export failed:", error)));
    });
  },
});
