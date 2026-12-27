import type { Id } from "@bkmrk/core";
import type { IndexedDbStore } from "@bkmrk/storage";
import { browser } from "wxt/browser";
import { SITE_ACCESS, TAB_ACCESS, type Result } from "./protocol.ts";

/** How long a tab save waits for the user's answer to the browser's prompt; the rule editor's prompt for `SITE_ACCESS` counts as open for as long. */
export const TAB_WAIT_MS = 60_000;

/**
 * How long a grant nothing holds stays before the background gives it up. The
 * page asks for the access in the click that sends the save, so the grant can
 * reach the background first.
 */
export const UNHELD_GRANT_MS = 10_000;

/**
 * How long the rule editor's `SITE_ACCESS` stays without a rule with network
 * access, since the rule's write can land after the grant.
 */
export const RULE_GRANT_MS = 60_000;

/** How long past its budget a read of pages may run before the `tab-access` alarm gives up its access. */
const READ_MARGIN_MS = 30_000;

export const TAB_SAVE_KEY = "tabSave";

/** The `meta` row with the results of the newest finished reads by job (`FinishedRead[]`), so a replaced save still gets its counts. */
export const TAB_READS_KEY = "tabReads";

/** The `meta` row (`SiteGrant`) that says whether the rule editor's grant holds `SITE_ACCESS`; missing until the background first decides. */
export const SITE_GRANT_KEY = "siteGrant";

const REPLACED_KEPT = 20;

export type TabSaveResult = Result<{ type: "saveTabs"; window: number; job: string }>;
export type TabsSaved = Extract<TabSaveResult, { status: "saved" }>;

export interface TabSaveOptions {
  window: number;
  collection?: string;
  text?: boolean;
  popup: boolean;
}

/** A page a tab save made a new bookmark for; its text is read from the first of `tabs` that shows it loaded. */
export interface TabRead {
  tabs: number[];
  id: Id;
  address: string;
}

export interface TabsRead {
  read: number;
  unread: number;
}

/** Counted before the write: the distinct addresses, and the tabs skipped as duplicates and as unsaveable. */
export interface TabSaveNote {
  addresses: number;
  repeated: number;
  unsaveable: number;
}

export interface SiteGrant {
  rules: boolean;
  at: number;
}

interface FinishedRead {
  job: string;
  read: TabsRead;
}

/**
 * The newest tab save. `note` is what it counted before its write, and `group`
 * the log group it writes in. `replaced` names the older jobs it replaced, so
 * a page that sends one of them again gets `replaced`.
 */
export type TabSaveRow = { job: string; replaced: string[] } & (
  | { state: "waiting"; deadline: number; options: TabSaveOptions }
  | { state: "running"; options?: TabSaveOptions; group?: Id; note?: TabSaveNote }
  | { state: "reading"; options: TabSaveOptions; result: TabsSaved; ids: Id[]; group: Id; deadline?: number }
  | { state: "done"; result: TabSaveResult; read?: TabsRead }
);

type Waiting = Extract<TabSaveRow, { state: "waiting" }>;
type Running = Extract<TabSaveRow, { state: "running" }>;
type Reading = Extract<TabSaveRow, { state: "reading" }>;

export interface TabSaveHost {
  store(): Promise<IndexedDbStore>;
  /** Saves the window's tabs in the log group `group`. Calls `noted` with its counts before it writes; `reads` names the tabs of each new bookmark. */
  save(options: TabSaveOptions, group: Id, noted: (note: TabSaveNote) => Promise<void>): Promise<{ saved: TabsSaved; reads: TabRead[] }>;
  /** What a save left by a stopped background wrote in `group`, or `undefined` when it wrote nothing. */
  savedBefore(options: TabSaveOptions, group: Id, note: TabSaveNote): Promise<TabsSaved | undefined>;
  read(reads: TabRead[], options: TabSaveOptions, group: Id): Promise<TabsRead>;
  readMs(count: number): number;
  /** What a read left by a stopped background gave: the bookmarks among `ids` that `group` gave page text. */
  readBefore(ids: Id[], group: Id): Promise<TabsRead>;
  bulkSaved(group: Id, settled: Promise<unknown>): void;
  /** Shows the outcome where the user sees it with no page open: after the write, and again after a read of the pages ends. */
  saved(options: TabSaveOptions, result: TabsSaved, read?: TabsRead): void;
  /** Makes the browser start the background and call `release` at `when`, or at the later time an earlier call asked for. */
  alarm(when: number): Promise<void>;
  held(): Promise<boolean>;
  networkRule(): Promise<boolean>;
  checksLinks(): Promise<boolean>;
  now(): number;
}

export function tabsBadgeTitle(saved: number, { read, unread }: TabsRead): string {
  const number = new Intl.NumberFormat("en-US");
  return [`Saved ${number.format(saved)} ${saved === 1 ? "tab" : "tabs"}`, `text from ${number.format(read)}`, ...(unread > 0 ? [`${number.format(unread)} not read`] : [])].join(" · ");
}

function allSites(origins: string[] | undefined): boolean {
  return origins !== undefined && SITE_ACCESS.origins.every((origin) => origins.includes(origin));
}

/**
 * The background's tab saves and their use of `TAB_ACCESS` and `SITE_ACCESS`.
 * Only the newest save waits, so one grant runs at most one save. The waiting
 * save lives in the `meta` row `TAB_SAVE_KEY`, so it survives a stop of the
 * background: a grant that starts the background runs it, and a page that
 * sends its request again joins it.
 *
 * Either access stays only while something holds it: a save that waits, writes,
 * or reads pages; for `TAB_ACCESS`, the saved mark; for `SITE_ACCESS`, link
 * checks or the rule editor's prompt or grant. A grant nothing holds goes after
 * `UNHELD_GRANT_MS`. The `tab-access` alarm and each start of the background
 * give the access up and end what a stopped background left.
 */
export class TabSaves {
  #host: TabSaveHost;
  #lock: Promise<unknown> = Promise.resolve();
  #wakers = new Set<() => void>();
  #runs = new Map<string, Promise<TabsSaved>>();
  #reads = new Map<string, Promise<TabsRead>>();
  #running = 0;
  /** Requests that have arrived and whose rows aren't written yet; no release removes access while there are any. */
  #arriving = 0;
  /** Whether `#arriving` made a release leave the access. */
  #left = false;
  /** Grants of each access that have arrived. A release leaves access granted after the release was asked for; the release that follows each grant gives it up. */
  #grants = { tabs: 0, sites: 0 };
  /** Until when the rule editor's prompt for `SITE_ACCESS` counts as open, or 0. */
  #asking = 0;
  #answered = 0;
  #linksAsking = 0;
  #browserStarted = false;

  constructor(host: TabSaveHost) {
    this.#host = host;
  }

  async request(job: string, options: TabSaveOptions): Promise<TabSaveResult> {
    let deadline: number | undefined;
    // Counted before the queue, since a release queued earlier could remove the access just granted for this save.
    this.#arriving++;
    try {
      await this.#serial(async () => {
        const row = await this.#row();
        if (row?.job === job || row?.replaced.includes(job)) return;
        deadline = this.#host.now() + TAB_WAIT_MS;
        await this.#put({ job, replaced: row === undefined ? [] : [...row.replaced, row.job].slice(-REPLACED_KEPT), state: "waiting", deadline, options });
      });
    } finally {
      this.#arriving--;
      if (this.#arriving === 0 && this.#left) {
        this.#left = false;
        this.release();
      }
    }
    this.#wake();
    if (deadline !== undefined) this.#alarm(deadline);
    for (;;) {
      let wake!: () => void;
      const woken = new Promise<void>((resolve) => (wake = resolve));
      this.#wakers.add(wake);
      try {
        const step = await this.#serial(() => this.#step(job));
        if ("result" in step) return await step.result;
        const timer = setTimeout(wake, Math.max(0, step.deadline - this.#host.now()));
        await woken;
        clearTimeout(timer);
      } finally {
        this.#wakers.delete(wake);
      }
    }
  }

  /** Ends the wait of `job` as refused, or saves without page text when `TAB_ACCESS` is held anyway, as by the saved mark. */
  async refuse(job: string): Promise<void> {
    await this.#serial(async () => {
      const row = await this.#row();
      if (row?.job !== job || row.state !== "waiting") return;
      if (row.options.text === true && (await browser.permissions.contains(TAB_ACCESS))) (await this.#start(row, false)).run.catch(() => {});
      else await this.#put({ job, replaced: row.replaced, state: "done", result: { status: "denied" } });
    });
    this.#wake();
    this.release();
  }

  async read(job: string): Promise<Result<{ type: "tabsRead"; job: string }>> {
    // The promise comes back wrapped: awaiting the read here would block the queue that the read's end waits for.
    const found = await this.#serial(async (): Promise<{ read: TabsRead | Promise<TabsRead> | undefined }> => {
      const row = await this.#row();
      if (row?.job === job && row.state === "done") return { read: row.read };
      if (row?.job === job && row.state === "reading") return { read: this.#reads.get(job) ?? (await this.#abandon(row, true)) };
      const reading = this.#reads.get(job);
      if (reading !== undefined) return { read: reading };
      return { read: (await this.#finishedReads()).find((each) => each.job === job)?.read };
    });
    const read = await found.read;
    return read === undefined ? { status: "none" } : { status: "read", ...read };
  }

  /** Call it from `runtime.onStartup`. */
  started(): void {
    this.#browserStarted = true;
  }

  /**
   * The rule editor is about to ask for `SITE_ACCESS`. Until `answered` or
   * `TAB_WAIT_MS`, nothing gives the access up. Call it as the request arrives,
   * outside the queue, because the page doesn't wait for the reply before it asks.
   */
  asking(): void {
    this.#asking = this.#host.now() + TAB_WAIT_MS;
    setTimeout(() => this.releaseSites(), TAB_WAIT_MS);
    this.#alarm(this.#asking);
  }

  /**
   * The Check links switch is about to ask for `SITE_ACCESS`. For `TAB_WAIT_MS`,
   * the rule editor's answer can't tell its prompt from the switch's, so no
   * browser grant becomes the rule editor's.
   */
  linksAsking(): void {
    this.#linksAsking = this.#host.now() + TAB_WAIT_MS;
  }

  /**
   * Makes a grant the extension still holds the rule editor's, and resolves with
   * whether it is. A tab save or the Check links switch that also asked prevents
   * that, since nothing tells which prompt the user answered. `confirmed` is the
   * user's Allow in bkmrk's own dialog, which counts whatever else asked.
   */
  async answered(granted: boolean, confirmed = false): Promise<boolean> {
    const held = await this.#serial(async () => {
      this.#asking = 0;
      if (!granted || !(await browser.permissions.contains(SITE_ACCESS))) return false;
      if (!confirmed && (this.#savesWantSites(await this.#row()) || this.#linksAsking > this.#host.now())) return false;
      await this.#putGrant({ rules: true, at: this.#host.now() });
      this.#answered = this.#host.now();
      return true;
    });
    if (held) {
      setTimeout(() => this.releaseSites(), RULE_GRANT_MS);
      this.#alarm(this.#host.now() + RULE_GRANT_MS);
    } else this.releaseSites();
    return held;
  }

  sitesRemoved(): void {
    this.#answered = 0;
    this.#serial(async () => {
      if (!(await browser.permissions.contains(SITE_ACCESS))) await this.#putGrant({ rules: false, at: 0 });
    }).catch((error: unknown) => console.error("recording the lost site access failed:", error));
  }

  /**
   * Follows `permissions.onAdded`: runs the waiting save the grant completes. A
   * grant of `SITE_ACCESS` is recorded as not the rule editor's unless
   * `answered` just recorded it, so a grant whose answer never comes, or that
   * another feature's prompt gave, never lets rules read every response.
   */
  added(permissions: string[] | undefined, origins: string[] | undefined): void {
    const tabs = permissions?.includes("tabs") === true;
    const sites = allSites(origins);
    if (!tabs && !sites) return;
    if (tabs) this.#grants.tabs++;
    if (sites) this.#grants.sites++;
    // Read as the grant arrives, while the rule editor's prompt is open.
    const asking = sites && this.#asking > this.#host.now();
    this.#serial(async () => {
      // Read inside the queue, after an answer queued before this grant recorded it.
      const recorded = sites && this.#answered + TAB_WAIT_MS > this.#host.now();
      const editors = asking || recorded;
      if (sites && !(recorded && !this.#savesWantSites(await this.#row()))) await this.#putGrant({ rules: false, at: 0 });
      const row = await this.#row();
      if (row?.state === "waiting" && row.deadline > this.#host.now()) {
        if (!(await this.#ready(row))) return;
        (await this.#start(row, row.options.text === true)).run.catch(() => {});
        this.#wake();
        return;
      }
      if (editors && !tabs) return;
      this.#releaseUnheld();
    }).catch((error: unknown) => {
      console.error("starting the tab save failed:", error);
      this.#releaseUnheld();
    });
  }

  #releaseUnheld(): void {
    setTimeout(() => this.release(), UNHELD_GRANT_MS);
    this.#alarm(this.#host.now() + UNHELD_GRANT_MS);
  }

  /** Gives up the access nothing holds, and ends a save or read a stopped background left. Call it when the background starts. */
  release(): void {
    const grants = this.#grants.tabs;
    this.#serial(async () => {
      let row = await this.#row();
      if (row?.state === "running" && !this.#runs.has(row.job)) {
        await this.#recover(row, false);
        row = await this.#row();
      }
      if (row?.state === "reading") {
        if (!this.#reads.has(row.job)) await this.#abandon(row, false);
        // The read holds the access past this release, so the alarm is set again for its deadline.
        else if (row.deadline !== undefined) this.#alarm(row.deadline);
      }
      if (this.#running > 0) return;
      if (row?.state === "waiting" && row.deadline > this.#host.now()) {
        this.#alarm(row.deadline);
        return;
      }
      if (await this.#host.held()) return;
      if ((await browser.permissions.contains(TAB_ACCESS)) && !this.#claimed(this.#grants.tabs !== grants)) await browser.permissions.remove(TAB_ACCESS);
    }).catch((error: unknown) => console.error("giving up tab access failed:", error));
    this.releaseSites();
  }

  /** Gives up `SITE_ACCESS` unless something holds it. After a write of rules, only a live rule with network access keeps the rule editor's grant. */
  releaseSites(rulesWritten = false): Promise<void> {
    const grants = this.#grants.sites;
    return this.#serial(async () => {
      const row = await this.#row();
      // Decided before anything holds the access, so a tab save's grant never counts as the rule editor's.
      const grant = (await this.#grant()) ?? (await this.#decideGrant(row));
      if (this.#running > 0 || this.#reads.size > 0) return;
      if (row?.state === "waiting" && row.options.text === true && row.deadline > this.#host.now()) return;
      if (grant !== undefined && (await this.#rulesHold(grant, rulesWritten))) return;
      if (await this.#host.checksLinks()) return;
      if (!(await browser.permissions.contains(SITE_ACCESS))) return;
      // Read in the turn that removes the access, since the rule editor's request arrives outside the queue.
      if (this.#asking > this.#host.now() || this.#claimed(this.#grants.sites !== grants)) return;
      await browser.permissions.remove(SITE_ACCESS);
    }).catch((error: unknown) => console.error("giving up site access failed:", error));
  }

  /** Whether an arriving request, or a grant newer than the release (`granted`), keeps the access. Call it in the turn that removes the access. */
  #claimed(granted: boolean): boolean {
    if (this.#arriving > 0) this.#left = true;
    return this.#arriving > 0 || granted;
  }

  /**
   * Decides whether the rule editor's grant holds `SITE_ACCESS` when no
   * `SITE_GRANT_KEY` row exists: only when a live rule has network access and
   * neither a tab save nor link checks could hold the access.
   */
  async #decideGrant(row: TabSaveRow | undefined): Promise<SiteGrant | undefined> {
    if (!(await browser.permissions.contains(SITE_ACCESS))) return undefined;
    const held = this.#savesWantSites(row) || (await this.#host.checksLinks());
    const grant = { rules: !held && (await this.#host.networkRule()), at: 0 };
    await this.#putGrant(grant);
    return grant;
  }

  #savesWantSites(row: TabSaveRow | undefined): boolean {
    return this.#running > 0 || this.#reads.size > 0 || row?.state === "running" || row?.state === "reading" || (row?.state === "waiting" && row.options.text === true && row.deadline > this.#host.now());
  }

  /** Whether the rule editor's grant holds `SITE_ACCESS`: while a live rule has network access, or for `RULE_GRANT_MS` after the grant until rules are written. */
  async #rulesHold(grant: SiteGrant, rulesWritten: boolean): Promise<boolean> {
    if (!grant.rules) return false;
    if ((!rulesWritten && grant.at + RULE_GRANT_MS > this.#host.now()) || (await this.#host.networkRule())) return true;
    await this.#putGrant({ rules: false, at: 0 });
    return false;
  }

  async #ready(row: Waiting): Promise<boolean> {
    return (await browser.permissions.contains(TAB_ACCESS)) && (row.options.text !== true || (await browser.permissions.contains(SITE_ACCESS)));
  }

  async #step(job: string): Promise<{ result: TabSaveResult | Promise<TabSaveResult> } | { deadline: number }> {
    const row = await this.#row();
    if (row?.job !== job) return { result: { status: "replaced" } };
    if (row.state === "done" || row.state === "reading") return { result: row.result };
    if (row.state === "running") return { result: this.#runs.get(job) ?? (await this.#recover(row, true)) };
    if (row.deadline <= this.#host.now()) {
      await this.#put({ job, replaced: row.replaced, state: "done", result: { status: "timeout" } });
      this.release();
      return { result: { status: "timeout" } };
    }
    if (await this.#ready(row)) return { result: (await this.#start(row, row.options.text === true)).run };
    return { deadline: row.deadline };
  }

  /** Call it inside `#serial`. The run comes back wrapped, since awaiting it there would block the queue. */
  async #start(row: Waiting, text: boolean): Promise<{ run: Promise<TabsSaved> }> {
    if (text) await this.notForRules();
    const group = (await this.#host.store()).newId();
    await this.#put({ job: row.job, replaced: row.replaced, state: "running", options: row.options, group });
    this.#running++;
    const run = this.#run(row, text, group);
    this.#runs.set(row.job, run);
    return { run };
  }

  async #run(row: Waiting, text: boolean, group: Id): Promise<TabsSaved> {
    let result: TabSaveResult = { status: "interrupted" };
    try {
      const noted = (note: TabSaveNote) =>
        this.#serial(async () => {
          const now = await this.#row();
          if (now?.job === row.job && now.state === "running") await this.#put({ ...now, note });
        });
      const { saved, reads } = await this.#host.save(row.options, group, noted);
      const done: TabsSaved = { ...saved, ...(text && reads.length > 0 && { reading: true }), ...(row.options.text === true && !text && { textRefused: true }) };
      result = done;
      this.#host.saved(row.options, done);
      // Save rules run after the read's access is given up, so a rule never uses it.
      const read = done.reading === true ? (await this.#serial(() => this.#startReading(row, done, reads))).read : Promise.resolve();
      if (done.saved > 0 && done.done !== undefined) this.#host.bulkSaved(done.done.group, read);
      return done;
    } finally {
      await this.#serial(async () => {
        this.#running--;
        this.#runs.delete(row.job);
        const now = await this.#row();
        if (now?.job === row.job && now.state === "running") await this.#put({ job: row.job, replaced: now.replaced, state: "done", result });
      }).catch((error: unknown) => console.error("recording the tab save failed:", error));
      this.release();
    }
  }

  /**
   * Ends a save a stopped background left running, with what its write stored,
   * or as interrupted when it wrote nothing. Shows the outcome when `here` or
   * when the save is from this browser session. Call it inside `#serial`.
   */
  async #recover(row: Running, here: boolean): Promise<TabSaveResult> {
    const saved = row.options === undefined || row.group === undefined || row.note === undefined ? undefined : await this.#host.savedBefore(row.options, row.group, row.note);
    if (row.options === undefined || saved === undefined) {
      const result: TabSaveResult = { status: "interrupted" };
      await this.#put({ job: row.job, replaced: row.replaced, state: "done", result });
      return result;
    }
    const read = row.options.text === true && saved.saved > 0 ? { read: 0, unread: saved.saved } : undefined;
    const result: TabsSaved = { ...saved, ...(read !== undefined && { reading: true }) };
    await this.#put({ job: row.job, replaced: row.replaced, state: "done", result, ...(read !== undefined && { read }) });
    if (read !== undefined) await this.#addFinished(row.job, read);
    if (here || !this.#browserStarted) this.#host.saved(row.options, result, read);
    return result;
  }

  /** Call it inside `#serial`. The read comes back wrapped and settles once `SITE_ACCESS` is given up or kept. */
  async #startReading(row: Waiting, result: TabsSaved, reads: TabRead[]): Promise<{ read: Promise<unknown> }> {
    const deadline = this.#host.now() + this.#host.readMs(reads.length) + READ_MARGIN_MS;
    const reading: Reading = { job: row.job, replaced: row.replaced, state: "reading", options: row.options, result, ids: reads.map((read) => read.id), group: (await this.#host.store()).newId(), deadline };
    await this.#put(reading);
    // If the background stops during the read, only this alarm gives the access up.
    this.#alarm(deadline);
    const read = this.#host
      .read(reads, row.options, reading.group)
      .catch((error: unknown): TabsRead => {
        console.error("reading the saved tabs failed:", error);
        return { read: 0, unread: reads.length };
      })
      .then((outcome) => this.#serial(() => this.#finish(reading, outcome, true)))
      .finally(() => {
        this.#reads.delete(row.job);
      });
    this.#reads.set(row.job, read);
    return { read: read.then(() => this.releaseSites(), () => this.releaseSites()) };
  }

  /** Call it inside `#serial`. */
  async #finish(row: Reading, read: TabsRead, shown: boolean): Promise<TabsRead> {
    const now = await this.#row();
    if (now?.job === row.job && now.state === "reading") await this.#put({ job: row.job, replaced: now.replaced, state: "done", result: row.result, read });
    await this.#addFinished(row.job, read);
    if (shown) this.#host.saved(row.options, row.result, read);
    return read;
  }

  /**
   * Ends a read a stopped background left, with what it stored. Shows the outcome
   * when `here` or when the read is from this browser session. Call it inside
   * `#serial`.
   */
  async #abandon(row: Reading, here: boolean): Promise<TabsRead> {
    const read = await this.#host.readBefore(row.ids, row.group);
    // Read after the awaits, since `runtime.onStartup` arrives after the background's first turn.
    return this.#finish(row, read, here || !this.#browserStarted);
  }

  #wake(): void {
    for (const wake of [...this.#wakers]) wake();
  }

  #alarm(when: number): void {
    this.#host.alarm(when).catch((error: unknown) => console.error("setting the tab access alarm failed:", error));
  }

  /** Runs `body` in the queue of grants and releases, so it sees `TAB_ACCESS` settled. */
  exclusive<T>(body: () => Promise<T>): Promise<T> {
    return this.#serial(body);
  }

  /** Whether the rule editor's grant holds `SITE_ACCESS`, which lets rules read every response. */
  async rulesGranted(): Promise<boolean> {
    return (await this.#grant())?.rules === true;
  }

  async ruleAccess(): Promise<"rules" | "links" | "other" | "none"> {
    if (!(await browser.permissions.contains(SITE_ACCESS))) return "none";
    if (await this.rulesGranted()) return "rules";
    return (await this.#host.checksLinks()) ? "links" : "other";
  }

  /**
   * Call it as link checks or a tab save become the holder of `SITE_ACCESS`, so
   * their grant never counts as the rule editor's. Call it inside `exclusive` or
   * the class's own queue.
   */
  async notForRules(): Promise<void> {
    if ((await this.#grant()) === undefined) await this.#putGrant({ rules: false, at: 0 });
  }

  #serial<T>(body: () => Promise<T>): Promise<T> {
    const next = this.#lock.then(body);
    this.#lock = next.catch(() => {});
    return next;
  }

  async #row(): Promise<TabSaveRow | undefined> {
    return (await (await this.#host.store()).db.meta.get(TAB_SAVE_KEY))?.value as TabSaveRow | undefined;
  }

  async #put(row: TabSaveRow): Promise<void> {
    await (await this.#host.store()).db.meta.put({ key: TAB_SAVE_KEY, value: row });
  }

  async #finishedReads(): Promise<FinishedRead[]> {
    return ((await (await this.#host.store()).db.meta.get(TAB_READS_KEY))?.value as FinishedRead[] | undefined) ?? [];
  }

  async #addFinished(job: string, read: TabsRead): Promise<void> {
    const kept = (await this.#finishedReads()).filter((each) => each.job !== job);
    await (await this.#host.store()).db.meta.put({ key: TAB_READS_KEY, value: [...kept, { job, read }].slice(-REPLACED_KEPT) });
  }

  async #grant(): Promise<SiteGrant | undefined> {
    return (await (await this.#host.store()).db.meta.get(SITE_GRANT_KEY))?.value as SiteGrant | undefined;
  }

  async #putGrant(grant: SiteGrant): Promise<void> {
    await (await this.#host.store()).db.meta.put({ key: SITE_GRANT_KEY, value: grant });
  }
}

export async function listTabs(window: number): Promise<{ id: number | undefined; url: string | undefined; title: string | undefined }[]> {
  const own = browser.runtime.getURL("/");
  const tabs = await browser.tabs.query({ windowId: window });
  return tabs.filter((tab) => !tab.url?.startsWith(own)).map((tab) => ({ id: tab.id, url: tab.url, title: tab.title }));
}
