import { firstDue, isLive, LINK_PACING, linkStatus, localDay, nextLinkRow, noAnswer, registrable, titleFinding, type Bookmark, type Id, type LinkOutcome, type LinkRow } from "@bkmrk/core";
import type { IndexedDbStore } from "@bkmrk/storage";
import { readSettings } from "@bkmrk/ui/settings";
import { SETTINGS_KEY } from "./backup.ts";
import { checkLink, type LinkAnswer, type LinkCheck, type LinkRequest } from "./link-fetch.ts";
import type { LinkCheckProgress, LinkCheckStart } from "./protocol.ts";

export const LINK_ALARM = "links";

export const LINK_PASSES_KEY = "linkPasses";

export async function linksOn(store: IndexedDbStore): Promise<boolean> {
  return readSettings((await store.db.meta.get(SETTINGS_KEY))?.value).linkCheck === "on";
}

export async function redirectsFollowed(store: IndexedDbStore): Promise<boolean> {
  return readSettings((await store.db.meta.get(SETTINGS_KEY))?.value).linkRedirects === "on";
}

/** How many results of a run the offline test weighs at once. */
const CHUNK = 12;

/**
 * A chunk means this device lost its connection when it has at least this
 * many results of rows whose last check got an answer, on at least
 * `OFFLINE_SITES` sites, and at least `OFFLINE_SHARE` of them got none.
 */
const OFFLINE_MIN = 6;
const OFFLINE_SITES = 3;
const OFFLINE_SHARE = 0.75;

/** The delays before the rows of a run that looked offline come due again, by how many passes in a row did, before ±20% jitter. */
const OFFLINE_DELAYS = [1, 3, 12, 24].map((hours) => hours * 60 * 60 * 1000);

const RETRY_SHARE = 0.25;

/** This many sites or more answering from the same host, or with the same page, mark those answers as a captive portal's or a network filter's. */
const ALIKE_SITES = 3;

/** The most bookmarks found ok that a run checks again to get an answer from an unrelated site. */
const CONTROL_CHECKS = 2;

const CONTROL_PICKS = 64;

/** A pass reads at most this many due rows for each bookmark it may check, so one site's backlog costs a bounded read. */
const SCAN_FACTOR = 20;

/**
 * The most checks one site gets in a re-check interval of hourly passes. A
 * site with more live bookmarks gets a longer interval in proportion, so its
 * rows come due no faster than passes can check them.
 */
export const SITE_CYCLE_CHECKS = LINK_PACING.passHostLimit * 24 * (LINK_PACING.recheckMs / (24 * 60 * 60 * 1000));

export function siteRecheck(bookmarks: number): number {
  return Math.round(LINK_PACING.recheckMs * Math.max(1, bookmarks / SITE_CYCLE_CHECKS));
}

const HOUR = 60 * 60 * 1000;

/** How often long background work calls an extension API: Chrome and Firefox stop a background that is idle for 30 seconds. */
export const KEEP_ALIVE_MS = 20_000;

/**
 * Results a run set aside instead of writing: `offline`, this device seems to
 * have lost its connection; `alike`, several sites answered alike; `lone`,
 * pages found gone, moved, or not answering without an answer from an
 * unrelated site.
 */
export interface LinksAside {
  at: number;
  why: "offline" | "alike" | "lone";
  count: number;
}

interface LinkPasses {
  day: string;
  checked: number;
  last?: number;
  offline?: number;
  aside?: LinksAside;
  slow?: [string, number][];
}

/** A site whose checks take longer than the re-check interval, since it holds more bookmarks than passes check in one. */
export interface SlowSite {
  site: string;
  bookmarks: number;
  days: number;
}

export interface LinkSummary {
  checked: number;
  total: number;
  /** Leaves out archived bookmarks, as the Broken links view does. */
  broken: number;
  unknown: number;
  redirects: number;
  next?: number;
  last?: number;
  aside?: LinksAside;
  slow?: SlowSite[];
  running: boolean;
}

export interface LinkHost {
  store(): Promise<IndexedDbStore>;
  /** Whether checking is on and may send. */
  enabled(): Promise<boolean>;
  followRedirects(): Promise<boolean>;
  /** Answers `canceled` before the signal aborts when it may not send, which stops every run. */
  send(request: LinkRequest): Promise<LinkAnswer>;
  /** False on a data-saving or cellular connection too. */
  online(): boolean;
  /** The browser sends every request over https, as Firefox's extension policy (`upgrade-insecure-requests`) makes it. */
  httpsOnly?: boolean;
  /** Keeps an alarm already set. */
  alarm(on: boolean): Promise<void>;
  nextAlarm(): Promise<number | undefined>;
  changed(ids: Id[]): void;
  /** Calls a cheap extension API, which keeps the background running. */
  keepAlive(): void;
  sleep(ms: number): Promise<void>;
  now(): number;
  random(): number;
}

/** Runs at most `limit` requests at once and one at a time per key, waiting `gapMs` between requests with the same key. */
export class Pacer {
  #limit: number;
  #gapMs: number;
  #sleep: (ms: number) => Promise<void>;
  #active = 0;
  #waiting: (() => void)[] = [];
  #hosts = new Map<string, Promise<void>>();

  constructor(limit: number, gapMs: number, sleep: (ms: number) => Promise<void>) {
    this.#limit = limit;
    this.#gapMs = gapMs;
    this.#sleep = sleep;
  }

  run<T>(key: string, body: () => Promise<T>): Promise<T> {
    const before = this.#hosts.get(key) ?? Promise.resolve();
    const result = before.then(async () => {
      await this.#acquire();
      try {
        return await body();
      } finally {
        this.#release();
      }
    });
    const after = result.then(
      () => this.#sleep(this.#gapMs),
      () => this.#sleep(this.#gapMs),
    );
    this.#hosts.set(key, after);
    void after.then(() => {
      if (this.#hosts.get(key) === after) this.#hosts.delete(key);
    });
    return result;
  }

  async #acquire(): Promise<void> {
    if (this.#active < this.#limit) {
      this.#active++;
      return;
    }
    await new Promise<void>((resolve) => this.#waiting.push(resolve));
  }

  #release(): void {
    const next = this.#waiting.shift();
    if (next !== undefined) next();
    else this.#active--;
  }
}

/** `site` is the registrable domain; `retry`: the last check got no answer or couldn't tell; `fresh`: found ok or never checked. */
interface Planned {
  id: Id;
  address: string;
  site: string;
  retry: boolean;
  ok: boolean;
  fresh: boolean;
}

/** `raw` is what the browser reported, and `check` what the user sees. */
interface Result {
  planned: Planned;
  check: LinkCheck;
  raw: LinkOutcome;
}

/** Whether a row's last check got no answer or couldn't tell, which makes its next check a retry. */
function retrying(row: LinkRow): boolean {
  return (row.tries ?? 0) > 0 || row.dead !== undefined;
}

function interleave(planned: Planned[]): Planned[] {
  const bySite = new Map<string, Planned[]>();
  for (const each of planned) bySite.set(each.site, [...(bySite.get(each.site) ?? []), each]);
  const queues = [...bySite.values()];
  const out: Planned[] = [];
  for (let round = 0; out.length < planned.length; round++) for (const queue of queues) if (queue[round] !== undefined) out.push(queue[round] as Planned);
  return out;
}

function spread<T>(main: T[], extra: T[]): T[] {
  const total = main.length + extra.length;
  const out: T[] = [];
  let [m, e] = [0, 0];
  for (let i = 0; i < total; i++) {
    const take = e < extra.length && (m >= main.length || e < Math.round(((i + 1) * extra.length) / total));
    out.push((take ? extra[e++] : main[m++]) as T);
  }
  return out;
}

/** Findings that confirm a link broken or moved when checks on other days agree. */
function confirming(outcome: LinkOutcome): boolean {
  return outcome.type === "gone" || outcome.type === "replaced" || outcome.type === "soft404" || outcome.type === "moved" || noAnswer(outcome);
}

function jittered(base: number, fraction: number, random: () => number): number {
  return Math.round(base * (1 - fraction + 2 * fraction * random()));
}

function followDependent(outcome: LinkOutcome): boolean {
  return outcome.type === "moved" || outcome.type === "redirect" || outcome.type === "redirects" || ("final" in outcome && outcome.final !== undefined) || (outcome.type === "ok" && outcome.variant !== undefined);
}

function rowSite(row: LinkRow): string {
  return URL.canParse(row.address) ? registrable(new URL(row.address).hostname) : "";
}

interface Control {
  ok?: { site: string; check: LinkCheck };
  prints: Set<string>;
}

/**
 * Checks bookmarks' addresses on a schedule, with one `LinkRow` per bookmark
 * in the `links` table. The hourly `LINK_ALARM` runs a pass over the due
 * rows; Check now runs at once at the same pace. A run writes its results
 * when it ends, so a stopped background loses them.
 *
 * A run sets aside, without writing them, results that may say more about the
 * network than the page (`LinksAside`). Those rows come due again later, so
 * none waits forever.
 */
export class LinkChecks {
  #host: LinkHost;
  #pacer: Pacer;
  #pass: Promise<number> | undefined;
  #stop = new AbortController();
  #slow = new Map<string, number>();

  constructor(host: LinkHost) {
    this.#host = host;
    this.#pacer = new Pacer(LINK_PACING.concurrency, LINK_PACING.hostGapMs, host.sleep);
  }

  enabled(): Promise<boolean> {
    return this.#host.enabled();
  }

  async sync(): Promise<void> {
    await this.#host.alarm(await this.#host.enabled());
  }

  async turned(on: boolean): Promise<void> {
    if (!on) this.#halt();
    await this.#host.alarm(on);
    if (on) void this.pass().catch((error: unknown) => console.error("checking links failed:", error));
  }

  #halt(): void {
    this.#stop.abort();
    this.#stop = new AbortController();
  }

  /**
   * Makes the rows whose findings depend on the "Follow redirects" setting due.
   * Turned off, it also drops at once what only following redirects found, so
   * no Update address offer stays.
   */
  async redirectsTurned(on: boolean): Promise<void> {
    const store = await this.#host.store();
    const now = this.#host.now();
    const followed = (outcome: LinkOutcome | undefined) => outcome !== undefined && (outcome.type === "moved" || ("final" in outcome && outcome.final !== undefined));
    const redirected = (outcome: LinkOutcome | undefined) => outcome !== undefined && (outcome.type === "redirect" || outcome.type === "redirects" || "final" in outcome || (outcome.type === "ok" && outcome.variant !== undefined));
    const db = store.db;
    const changed = await db.transaction("rw", [db.links], async () => {
      const rows = await db.links.filter((row) => row.status === "moved" || redirected(row.outcome) || redirected(row.broken?.last) || row.moved !== undefined).toArray();
      const ids: Id[] = [];
      for (const row of rows) {
        row.due = Math.min(row.due, now);
        if (on || (row.moved === undefined && !followed(row.outcome) && !followed(row.broken?.last))) continue;
        delete row.moved;
        if (followed(row.broken?.last)) delete row.broken;
        if (followed(row.outcome)) row.outcome = { type: "redirects" };
        row.status = linkStatus(row);
        ids.push(row.id);
      }
      await db.links.bulkPut(rows);
      return ids;
    });
    if (changed.length > 0) this.#host.changed(changed);
  }

  /** A call during a pass joins it. Resolves with the number of bookmarks whose results it wrote. */
  pass(): Promise<number> {
    this.#pass ??= this.#runPass().finally(() => {
      this.#pass = undefined;
    });
    return this.#pass;
  }

  async queueAll(): Promise<void> {
    if (!(await this.#host.enabled())) return;
    const store = await this.#host.store();
    await this.#seed(store);
    const now = this.#host.now();
    await store.db.links.toCollection().modify((row) => {
      row.due = Math.min(row.due, now);
    });
    void this.pass().catch((error: unknown) => console.error("checking links failed:", error));
  }

  /** Checks the first `checkNowLimit` of `ids` outside the passes' caps; ends early when `signal` aborts or checking turns off. Resolves with the number checked. */
  async checkNow(ids: readonly Id[], progress: (done: number, total: number) => void, signal: AbortSignal): Promise<number> {
    if (!(await this.#host.enabled())) return 0;
    const store = await this.#host.store();
    this.#slow = new Map(((await store.db.meta.get(LINK_PASSES_KEY))?.value as LinkPasses | undefined)?.slow ?? []);
    const planned = await this.#plan(store, [...new Set(ids)].slice(0, LINK_PACING.checkNowLimit));
    progress(0, planned.length);
    const run = await this.#run(store, planned, { signal: AbortSignal.any([signal, this.#stop.signal]), deadline: Number.POSITIVE_INFINITY, progress });
    if (run !== undefined) await this.#noteAside(store, run.aside);
    return run?.checked ?? 0;
  }

  async summary(): Promise<LinkSummary> {
    const store = await this.#host.store();
    const db = store.db;
    const [ids, removed, rows, passes] = await db.transaction("r", [db.bookmarks, db.links, db.meta], () =>
      Promise.all([db.bookmarks.toCollection().primaryKeys(), db.bookmarks.orderBy("removed").primaryKeys(), db.links.toArray(), db.meta.get(LINK_PASSES_KEY)]),
    );
    const gone = new Set(removed);
    const live = rows.filter((row) => !gone.has(row.id));
    const broken = (await db.bookmarks.bulkGet(live.filter((row) => row.status === "broken").map((row) => row.id))).filter((bookmark) => bookmark !== undefined && !bookmark.archived).length;
    const enabled = await this.#host.enabled();
    const next = enabled ? await this.#host.nextAlarm() : undefined;
    const stored = passes?.value as LinkPasses | undefined;
    const slow = (stored?.slow ?? []).map(([site, bookmarks]) => ({ site, bookmarks, days: Math.round(siteRecheck(bookmarks) / (24 * 60 * 60 * 1000)) })).sort((a, b) => b.bookmarks - a.bookmarks);
    return {
      checked: live.filter((row) => row.checkedAt !== undefined).length,
      total: ids.length - gone.size,
      broken,
      unknown: live.filter((row) => row.status === "unknown").length,
      redirects: live.filter((row) => row.status === "redirects").length,
      ...(next !== undefined && { next }),
      ...(stored?.last !== undefined && { last: stored.last }),
      ...(stored?.aside !== undefined && { aside: stored.aside }),
      ...(slow.length > 0 && { slow }),
      running: this.#pass !== undefined,
    };
  }

  async #runPass(): Promise<number> {
    if (!(await this.#host.enabled()) || !this.#host.online()) return 0;
    const store = await this.#host.store();
    await this.#seed(store);
    const now = this.#host.now();
    const today = localDay(now);
    const stored = (await store.db.meta.get(LINK_PASSES_KEY))?.value as LinkPasses | undefined;
    const passes: LinkPasses =
      stored?.day === today ? stored : { day: today, checked: 0, ...(stored?.offline !== undefined && { offline: stored.offline }), ...(stored?.aside !== undefined && { aside: stored.aside }), slow: await this.#slowSites(store) };
    if (passes.slow === undefined) passes.slow = await this.#slowSites(store);
    this.#slow = new Map(passes.slow);
    const room = Math.min(LINK_PACING.passLimit, LINK_PACING.dayLimit - passes.checked);
    let run: { checked: number; aside?: LinksAside } | undefined;
    if (room > 0) {
      const { retries, fresh } = await this.#due(store, room, now);
      const plannedRetries = await this.#plan(store, retries.map((row) => row.id));
      const plannedFresh = await this.#plan(store, fresh.map((row) => row.id));
      await this.#park(store, [...retries, ...fresh], [...plannedRetries, ...plannedFresh], now);
      const queue = spread(interleave(plannedFresh), interleave(plannedRetries));
      run = await this.#run(store, queue, { signal: this.#stop.signal, deadline: now + LINK_PACING.passMs, offline: passes.offline ?? 0 });
    }
    const offline = run?.aside?.why === "offline" ? (passes.offline ?? 0) + 1 : 0;
    const next: LinkPasses = { day: today, checked: passes.checked + (run?.checked ?? 0), last: this.#host.now(), ...(offline > 0 && { offline }), slow: passes.slow };
    const aside = run === undefined ? passes.aside : run.aside;
    if (aside !== undefined) next.aside = aside;
    await store.db.meta.put({ key: LINK_PASSES_KEY, value: next });
    return run?.checked ?? 0;
  }

  /**
   * The due rows a pass checks, within a bounded read: half from the oldest due
   * row on and half from the newest back, so rows that just came due get their
   * turn behind any backlog. When the halves don't meet, the rows they read and
   * couldn't take come due after the next pass, spread over the passes they
   * need, so every due row is read within a bounded number of passes.
   */
  async #due(store: IndexedDbStore, room: number, now: number): Promise<{ retries: LinkRow[]; fresh: LinkRow[] }> {
    const db = store.db;
    const quota = Math.min(room, Math.max(1, Math.floor(room * RETRY_SHARE)));
    const half = Math.ceil((room * SCAN_FACTOR) / 2);
    const retries: LinkRow[] = [];
    const fresh: LinkRow[] = [];
    const perSite = new Map<string, number>();
    const capped = new Map<string, Id[]>();
    const overShare: Id[] = [];
    const full = () => retries.length >= quota && retries.length + fresh.length >= room;
    const take = (row: LinkRow) => {
      const retry = retrying(row);
      if (retry && retries.length >= quota) {
        overShare.push(row.id);
        return;
      }
      if (!retry && fresh.length >= room) return;
      const site = rowSite(row);
      const count = perSite.get(site) ?? 0;
      if (count >= LINK_PACING.passHostLimit) {
        const ids = capped.get(site) ?? [];
        ids.push(row.id);
        capped.set(site, ids);
        return;
      }
      perSite.set(site, count + 1);
      (retry ? retries : fresh).push(row);
    };
    let read = 0;
    let last: LinkRow | undefined;
    await db.links
      .where("due")
      .belowOrEqual(now)
      .until(() => full() || read >= half)
      .each((row) => {
        read++;
        last = row;
        take(row);
      });
    let apart = false;
    const stop = last;
    if (read >= half && !full() && stop !== undefined) {
      let back = 0;
      let met = false;
      await db.links
        .where("due")
        .between(stop.due, now, true, true)
        .reverse()
        .until((row) => {
          met ||= row.due === stop.due && row.id <= stop.id;
          return met || full() || back >= half;
        })
        .each((row) => {
          back++;
          take(row);
        });
      // The halves met when the backward one reached the forward one's last row or ran out of rows before its budget and the pass filled.
      apart = !met && (back >= half || full());
    }
    if (apart) {
      const push = async (ids: Id[], perPass: number) => {
        const spread = Math.max(HOUR, (ids.length / perPass) * HOUR);
        await db.links
          .where("id")
          .anyOf(ids)
          .modify((row) => {
            row.due = now + HOUR + Math.floor(this.#host.random() * spread);
          });
      };
      for (const [, ids] of capped) await push(ids, LINK_PACING.passHostLimit);
      if (overShare.length > 0) await push(overShare, quota);
    }
    return { retries, fresh: fresh.slice(0, room - retries.length) };
  }

  async #noteAside(store: IndexedDbStore, aside: LinksAside | undefined): Promise<void> {
    await store.db.transaction("rw", [store.db.meta], async () => {
      const stored = (await store.db.meta.get(LINK_PASSES_KEY))?.value as LinkPasses | undefined;
      const next: LinkPasses = { ...(stored ?? { day: localDay(this.#host.now()), checked: 0 }) };
      if (aside === undefined) delete next.aside;
      else next.aside = aside;
      await store.db.meta.put({ key: LINK_PASSES_KEY, value: next });
    });
  }

  async #plan(store: IndexedDbStore, ids: Id[]): Promise<Planned[]> {
    const [bookmarks, rows] = await Promise.all([store.getMany("bookmark", ids), store.db.links.bulkGet(ids)]);
    return bookmarks.flatMap((bookmark, i) => {
      if (bookmark === undefined || !isLive(bookmark) || !URL.canParse(bookmark.address)) return [];
      const row = rows[i]?.address === bookmark.address ? rows[i] : undefined;
      return [
        {
          id: bookmark.id,
          address: bookmark.address,
          site: registrable(new URL(bookmark.address).hostname),
          retry: row !== undefined && retrying(row),
          ok: row?.status === "ok",
          fresh: row === undefined || row.status === "ok" || row.status === "unchecked",
        },
      ];
    });
  }

  /** Moves due rows a pass couldn't plan, such as a removed bookmark's, a re-check interval on, so they don't fill the head of the due index. */
  async #park(store: IndexedDbStore, read: LinkRow[], planned: Planned[], now: number): Promise<void> {
    const kept = new Set(planned.map((each) => each.id));
    const parked = read.filter((row) => !kept.has(row.id)).map((row) => row.id);
    if (parked.length > 0)
      await store.db.links
        .where("id")
        .anyOf(parked)
        .modify((row) => {
          row.due = now + LINK_PACING.recheckMs;
        });
  }

  /** Counts from the keys of the address index, which reads no records. */
  async #slowSites(store: IndexedDbStore): Promise<[string, number][]> {
    const db = store.db;
    return db.transaction("r", [db.bookmarks], async () => {
      if ((await db.bookmarks.count()) <= SITE_CYCLE_CHECKS) return [];
      const gone = new Set(await db.bookmarks.orderBy("removed").primaryKeys());
      const counts = new Map<string, number>();
      const sites = new Map<string, string>();
      await db.bookmarks.orderBy("address").eachKey((key, cursor) => {
        if (gone.has(cursor.primaryKey as Id) || typeof key !== "string" || !URL.canParse(key)) return;
        const host = new URL(key).hostname;
        let site = sites.get(host);
        if (site === undefined) {
          site = registrable(host);
          sites.set(host, site);
        }
        counts.set(site, (counts.get(site) ?? 0) + 1);
      });
      return [...counts].filter(([, count]) => count > SITE_CYCLE_CHECKS);
    });
  }

  #recheck(site: string): number {
    return siteRecheck(this.#slow.get(site) ?? 0);
  }

  async #seed(store: IndexedDbStore): Promise<void> {
    const db = store.db;
    const [ids, removed, linked] = await db.transaction("r", [db.bookmarks, db.links], () =>
      Promise.all([db.bookmarks.toCollection().primaryKeys(), db.bookmarks.orderBy("removed").primaryKeys(), db.links.toCollection().primaryKeys()]),
    );
    const skip = new Set([...removed, ...linked]);
    const missing = ids.filter((id) => !skip.has(id));
    const now = this.#host.now();
    for (let at = 0; at < missing.length; at += 1000) {
      const part = missing.slice(at, at + 1000);
      await db.transaction("rw", [db.bookmarks, db.links], async () => {
        const [bookmarks, rows] = await Promise.all([db.bookmarks.bulkGet(part), db.links.bulkGet(part)]);
        const added = bookmarks.flatMap((bookmark, i): LinkRow[] =>
          bookmark === undefined || !isLive(bookmark) || rows[i] !== undefined ? [] : [{ id: bookmark.id, address: bookmark.address, status: "unchecked", due: firstDue(bookmark.createdAt, now, missing.length, this.#host.random) }],
        );
        if (added.length > 0) await db.links.bulkAdd(added);
      });
    }
  }

  #send(site: string, request: Omit<LinkRequest, "signal">, signal: AbortSignal): Promise<LinkAnswer> {
    return this.#pacer.run(site, async () => {
      if (signal.aborted) return { kind: "canceled" };
      const answer = await this.#host.send({ ...request, signal });
      if (answer.kind === "canceled" && !signal.aborted) this.#halt();
      return answer;
    });
  }

  /** When the browser sent an http address over https, any finding but an answer reads as no answer over https, since the site may simply have no https; no answer from a barred site stays as it is. */
  #upgraded(address: string, outcome: LinkOutcome): LinkOutcome {
    if (this.#host.httpsOnly !== true || !address.startsWith("http:") || outcome.type === "ok" || outcome.type === "skipped" || (outcome.type === "unreachable" && outcome.barred === true)) return outcome;
    return { type: "unreachable", https: true };
  }

  /**
   * `offline` is how many passes in a row looked offline before this one.
   * Resolves with `undefined`, writing nothing, when checking turned off
   * meanwhile.
   */
  async #run(store: IndexedDbStore, planned: Planned[], options: { signal: AbortSignal; deadline: number; offline?: number; progress?: (done: number, total: number) => void }): Promise<{ checked: number; aside?: LinksAside } | undefined> {
    const { signal } = options;
    const follow = await this.#host.followRedirects();
    const queue = [...planned];
    const results: Result[] = [];
    const dropped: Result[] = [];
    let chunk: Result[] = [];
    let done = 0;
    let offline = false;
    const ids = new Set(planned.map((each) => each.id));
    const sites = new Set(planned.map((each) => each.site));
    // One control result per run, off every site the run checks, shared by the offline test and the lone findings.
    let control: Promise<Control> | undefined;
    const controlled = () => (control ??= this.#control(store, ids, sites, { follow, signal }));
    // A chunk that looks offline counts as offline only when a bookmark found ok before doesn't answer either.
    const weigh = async () => {
      const part = chunk;
      chunk = [];
      if (!offline && offlineChunk(part) && (await controlled()).ok === undefined) offline = true;
      (offline ? dropped : results).push(...part);
    };
    const keepAlive = setInterval(() => this.#host.keepAlive(), KEEP_ALIVE_MS);
    const worker = async () => {
      for (let next = queue.shift(); next !== undefined && !signal.aborted && !offline && this.#host.now() < options.deadline; next = queue.shift()) {
        const each = next;
        const check = await checkLink(each.address, (request) => this.#send(each.site, request, signal), { follow });
        if (check === undefined || signal.aborted) break;
        chunk.push({ planned: each, check: { ...check, outcome: this.#upgraded(each.address, check.outcome) }, raw: check.outcome });
        done++;
        if (chunk.length >= CHUNK) await weigh();
        options.progress?.(done, planned.length);
      }
    };
    // Keeps the background running until the results are written: the control and home page checks after the workers send requests too.
    try {
      await Promise.all(Array.from({ length: LINK_PACING.concurrency }, worker));
      if (chunk.length > 0) await weigh();
      if (!(await this.#host.enabled())) return undefined;
      const sifted = await this.#sift(results, { signal, follow, control: controlled });
      const now = this.#host.now();
      const unwritten = await this.#write(store, sifted.kept, follow);
      const offlineDelay = OFFLINE_DELAYS[Math.min(options.offline ?? 0, OFFLINE_DELAYS.length - 1)] as number;
      await this.#defer(store, unwritten, () => now);
      await this.#defer(store, dropped, () => now + jittered(offlineDelay, 0.2, this.#host.random));
      await this.#defer(store, [...sifted.alike, ...sifted.lone], () => now + LINK_PACING.confirmMs + Math.floor(this.#host.random() * LINK_PACING.confirmSpreadMs));
      const why = dropped.length > 0 ? "offline" : sifted.alike.length > 0 ? "alike" : sifted.lone.length > 0 ? "lone" : undefined;
      const count = dropped.length + sifted.alike.length + sifted.lone.length;
      return { checked: sifted.kept.length - unwritten.length, ...(why !== undefined && { aside: { at: now, why, count } }) };
    } finally {
      clearInterval(keepAlive);
    }
  }

  /**
   * Splits a run's results into those to write and those to set aside.
   *
   * `alike`, what a captive portal or a network's filter would cause: answers
   * whose final host or fingerprint `ALIKE_SITES` sites share, new redirects on
   * that many sites at once, and findings read from a page's title when a
   * control check or the site's home page got the same page.
   *
   * `lone`, findings that nothing backs up: no unrelated site answered ok, or
   * the run stopped before a title finding could be compared.
   *
   * Dead pages that share a stock page still confirm later, since set-aside
   * rows come due again spread over hours.
   */
  async #sift(results: Result[], options: { signal: AbortSignal; follow: boolean; control(): Promise<Control> }): Promise<{ kept: Result[]; alike: Result[]; lone: Result[] }> {
    const counted = results.filter((result) => result.planned.fresh);
    const alikeHosts = new Set<string>();
    const alikePrints = new Set<string>();
    for (const [key, alike] of [
      ["host", alikeHosts],
      ["print", alikePrints],
    ] as const) {
      const sites = new Map<string, Set<string>>();
      for (const result of counted) {
        const value = result.check[key];
        if (value !== undefined) sites.set(value, (sites.get(value) ?? new Set()).add(result.planned.site));
      }
      for (const [value, each] of sites) if (each.size >= ALIKE_SITES) alike.add(value);
    }
    const flipped = results.filter((result) => result.check.outcome.type === "redirects" && result.planned.ok);
    const turned = new Set(new Set(flipped.map((result) => result.planned.site)).size >= ALIKE_SITES ? flipped : []);
    const isAlike = (check: LinkCheck) => (check.host !== undefined && alikeHosts.has(check.host)) || (check.print !== undefined && alikePrints.has(check.print));
    const titledFindings = results.filter((result) => titleFinding(result.check.outcome) && !turned.has(result) && !isAlike(result.check));
    const control = titledFindings.length > 0 && !options.signal.aborted ? await options.control() : undefined;
    const portal = new Set(titledFindings.filter((result) => result.check.print !== undefined && control?.prints.has(result.check.print) === true));
    for (const result of await this.#wholeSite(titledFindings.filter((result) => !portal.has(result) && result.check.outcome.type === "soft404"), options)) portal.add(result);
    const unsure = new Set(options.signal.aborted ? titledFindings.filter((result) => !portal.has(result)) : []);
    const alike = results.filter((result) => turned.has(result) || portal.has(result) || isAlike(result.check));
    const rest = results.filter((result) => !turned.has(result) && !portal.has(result) && !isAlike(result.check));
    const oks = new Set(rest.filter((result) => result.check.outcome.type === "ok").map((result) => result.planned.site));
    const unrelated = (site: string) => [...oks].some((ok) => ok !== site);
    let lone = rest.filter((result) => unsure.has(result) || (confirming(result.check.outcome) && !unrelated(result.planned.site)));
    if (lone.length > 0 && !options.signal.aborted) {
      const ok = (await options.control()).ok;
      if (ok !== undefined && !isAlike(ok.check)) oks.add(ok.site);
      lone = lone.filter((result) => unsure.has(result) || !unrelated(result.planned.site));
    }
    const set = new Set(lone);
    return { kept: rest.filter((result) => !set.has(result)), alike, lone };
  }

  /**
   * The not-found pages that their site's home page answers with too. A filter
   * answers every page of a site it blocks with its page, while a dead page on
   * a working site leaves the home page as it was, so only those confirm. A
   * site that answers every address with one not-found page reads as filtered
   * too, so its pages never confirm broken.
   */
  async #wholeSite(results: Result[], options: { signal: AbortSignal; follow: boolean }): Promise<Result[]> {
    const homes = new Map<string, Promise<LinkCheck | undefined>>();
    const checks = await Promise.all(
      results.map(async (result) => {
        const home = `${new URL(result.planned.address).origin}/`;
        if (home === result.planned.address || options.signal.aborted) return home === result.planned.address;
        const asked = homes.get(home) ?? checkLink(home, (request) => this.#send(result.planned.site, request, options.signal), { follow: options.follow });
        homes.set(home, asked);
        const check = await asked;
        return check?.print !== undefined && check.print === result.check.print;
      }),
    );
    return results.filter((_, i) => checks[i]);
  }

  /** Picks the bookmarks at random so runs ask different sites. */
  async #control(store: IndexedDbStore, exclude: Set<Id>, avoid: Set<string>, options: { follow: boolean; signal: AbortSignal }): Promise<Control> {
    const prints = new Set<string>();
    const keys = await store.db.links.where("status").equals("ok").primaryKeys();
    const picked = new Set<Id>();
    for (let i = 0; i < CONTROL_PICKS && picked.size < keys.length; i++) picked.add(keys[Math.floor(this.#host.random() * keys.length)] as Id);
    const rows = (await store.db.links.bulkGet([...picked])).filter((row): row is LinkRow => row !== undefined && !exclude.has(row.id) && !avoid.has(rowSite(row)));
    const planned = (await this.#plan(store, rows.slice(0, CONTROL_CHECKS * 4).map((row) => row.id))).filter((each) => !avoid.has(each.site));
    for (const each of planned.slice(0, CONTROL_CHECKS)) {
      if (options.signal.aborted) break;
      const check = await checkLink(each.address, (request) => this.#send(each.site, request, options.signal), { follow: options.follow });
      if (check?.print !== undefined) prints.add(check.print);
      if (check?.outcome.type === "ok") return { ok: { site: each.site, check }, prints };
    }
    return { prints };
  }

  /**
   * Writes each result for a bookmark still live at the address it checked.
   * "Follow redirects" can turn during a run: findings that depend on it are
   * written only while it equals `follow`, and are otherwise returned. The
   * setting is read again after the write, since it may have turned meanwhile.
   */
  async #write(store: IndexedDbStore, results: Result[], follow: boolean): Promise<Result[]> {
    const db = store.db;
    const unwritten: Result[] = [];
    let dependent = false;
    for (let at = 0; at < results.length; at += 200) {
      const changed = (await this.#host.followRedirects()) !== follow;
      const part = results.slice(at, at + 200).filter((result) => {
        if (!changed || !followDependent(result.check.outcome)) return true;
        unwritten.push(result);
        return false;
      });
      const now = this.#host.now();
      const written = await db.transaction("rw", [db.bookmarks, db.links], async () => {
        const ids = part.map((result) => result.planned.id);
        const [bookmarks, rows] = await Promise.all([db.bookmarks.bulkGet(ids), db.links.bulkGet(ids)]);
        const next = part.flatMap(({ planned, check }, i): LinkRow[] => {
          const bookmark = bookmarks[i] as Bookmark | undefined;
          if (bookmark === undefined || !isLive(bookmark) || bookmark.address !== planned.address) return [];
          const row = rows[i]?.address === planned.address ? (rows[i] as LinkRow) : { id: planned.id, address: planned.address, status: "unchecked" as const, due: now };
          return [nextLinkRow(row, check.outcome, now, this.#host.random, localDay, this.#recheck(planned.site))];
        });
        await db.links.bulkPut(next);
        return next.map((row) => row.id);
      });
      if (written.length > 0) this.#host.changed(written);
      dependent ||= part.some((result) => followDependent(result.check.outcome));
    }
    if (dependent) {
      const now = await this.#host.followRedirects();
      if (now !== follow) await this.redirectsTurned(now);
    }
    return unwritten;
  }

  async #defer(store: IndexedDbStore, results: Result[], due: () => number): Promise<void> {
    if (results.length === 0) return;
    const db = store.db;
    await db.transaction("rw", [db.links], async () => {
      const rows = await db.links.bulkGet(results.map((result) => result.planned.id));
      const moved = rows.flatMap((row, i) => (row !== undefined && row.address === results[i]?.planned.address ? [{ ...row, due: due() }] : []));
      await db.links.bulkPut(moved);
    });
  }
}

export function offlineChunk(results: readonly { planned: { site: string; retry: boolean }; raw: LinkOutcome }[]): boolean {
  // A site the browser bars fails online too.
  const weighed = results.filter((result) => !result.planned.retry && !(result.raw.type === "unreachable" && result.raw.barred === true));
  if (weighed.length < OFFLINE_MIN || new Set(weighed.map((result) => result.planned.site)).size < OFFLINE_SITES) return false;
  const failed = weighed.filter((result) => result.raw.type === "unreachable").length;
  return failed / weighed.length >= OFFLINE_SHARE;
}

export interface LinkCheckPort {
  onMessage: { addListener(listener: (message: unknown) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
  postMessage(message: LinkCheckProgress): void;
  disconnect(): void;
}

function isLinkCheckStart(message: unknown): message is LinkCheckStart {
  const ids = (message as { ids?: unknown } | null)?.ids;
  return Array.isArray(ids) && ids.length > 0 && ids.every((id) => typeof id === "string");
}

export function serveLinkCheck(port: LinkCheckPort, links: LinkChecks): void {
  const stop = new AbortController();
  let started = false;
  port.onDisconnect.addListener(() => stop.abort());
  port.onMessage.addListener((message) => {
    if (started || !isLinkCheckStart(message)) return;
    started = true;
    let total = 0;
    let done = 0;
    links
      .checkNow(message.ids as Id[], (checked, all) => {
        [done, total] = [checked, all];
        if (!stop.signal.aborted) port.postMessage({ done, total });
      }, stop.signal)
      .then(() => {
        if (!stop.signal.aborted) port.postMessage({ done, total, finished: true });
      })
      .catch((error: unknown) => console.error("checking links failed:", error))
      .finally(() => {
        if (!stop.signal.aborted) port.disconnect();
      });
  });
}
