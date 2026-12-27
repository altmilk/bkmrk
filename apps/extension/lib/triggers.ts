import { isLive, MIN_SCHEDULE_MINUTES, type Id, type ListedView, type LogEntry, type Rule, type Stamp, type Stored } from "@bkmrk/core";
import type { IndexedDbStore } from "@bkmrk/storage";
import type { RuleRunner } from "./rule-runner.ts";
import type { RuleJobs } from "./rule-jobs.ts";
import { BATCH_PREFIX, countRemovals, finish, readRun, readRuns, readSaves, removedLately, RUN_ATTEMPTS, saveIds, saveKey, updateRun, type BulkSource, type LastRun, type PendingSave, type RunRecord, type SaveRuns } from "./rule-runs.ts";
import { AUTOMATIC_REMOVE_LIMIT, runRule, suggestUpTo, type RunOutcome, type SuggestTags } from "./rules.ts";

export const RULE_ALARM = "rules";

export interface TriggerHost {
  store(): Promise<IndexedDbStore>;
  rules: RuleRunner;
  jobs: RuleJobs;
  wrote(stored: Stored, ran: { rule: Id; name: string; saved?: Id; batch?: Id }): void;
  recorded(rule: Id): void;
  /** Read as the run starts. `problem`: the view's collection or saved search is gone, or its query has a problem. */
  scope(view: ListedView): Promise<{ ids: Id[] } | { problem: string }>;
  /** `when` is in milliseconds since the Unix epoch; `undefined` clears the alarm. */
  alarm(when: number | undefined): Promise<void>;
  now(): number;
  /** Overrides `ruleBudgetMs`; for tests. */
  budgetMs?: number;
  suggest?: SuggestTags;
}


/** `error`: the run itself failed. `scope`: its view names nothing to run on. */
type Ran = RunOutcome | { status: "day"; count: number; removed: number } | { status: "error"; message: string } | { status: "scope"; message: string };

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

export function listOrder(a: Rule, b: Rule): number {
  return collator.compare(a.name, b.name) || (a.id < b.id ? -1 : 1);
}

/** Clamped to `MIN_SCHEDULE_MINUTES`, since a merged record can hold a shorter interval. */
function interval(rule: Rule): number {
  return Math.max((rule.trigger as { everyMinutes: number }).everyMinutes, MIN_SCHEDULE_MINUTES);
}

function runsOn(rule: Rule | undefined, trigger: Rule["trigger"]["type"], record: RunRecord | undefined): boolean {
  return rule !== undefined && isLive(rule) && rule.enabled && rule.trigger.type === trigger && record?.paused === undefined;
}

/**
 * Runs rules on their triggers. Save rules run in list order, after the page's
 * text is stored or its capture gives up; scheduled rules run when `RULE_ALARM`
 * fires. Each run writes a group of its own. The state lives in IndexedDB, so
 * `wake` can retry a run that a stopped background interrupted; a second
 * interruption counts as a failure.
 */
export class Triggers {
  readonly #host: TriggerHost;
  /** Tells this background's runs from those a stopped one left. */
  readonly #instance = crypto.randomUUID();
  #pass: Promise<void> | undefined;
  #again = false;

  constructor(host: TriggerHost) {
    this.#host = host;
  }

  /**
   * Call before a save's write, and `dropPending` when the write created nothing.
   * If the background stops between the write and `saved` or `bulkSaved`, `wake`
   * runs the save's rules from this row.
   */
  async pending(target: { bookmark: Id } | { batch: Id; source: BulkSource }): Promise<void> {
    const store = await this.#host.store();
    if (!(await store.db.rules.toArray()).some((rule) => isLive(rule) && rule.enabled && rule.trigger.type === "save")) return;
    const entry: PendingSave = { ...target, pending: true, instance: this.#instance };
    await store.db.meta.put({ key: saveKey(entry), value: entry });
  }

  async dropPending(target: { bookmark: Id } | { batch: Id; source: BulkSource }): Promise<void> {
    await (await this.#host.store()).db.meta.delete(saveKey({ ...target, pending: true, instance: this.#instance }));
  }

  async saved(bookmark: Id, since: Stamp, captured: Promise<unknown>): Promise<void> {
    await this.#queue({ bookmark }, since, captured);
  }

  /**
   * Runs the save rules on a bookmark that Update from page changed. A part
   * written after `since`, or last written by the user after the save, keeps its
   * value, and a bookmark with such a part isn't removed.
   */
  async updated(bookmark: Id, since: Stamp): Promise<void> {
    await this.#queue({ bookmark, update: (await this.#host.store()).newId() }, since, Promise.resolve());
  }

  /**
   * Runs each save rule once on all the bookmarks saved in `group`, when
   * `settled` settles. A field written after the group's last entry keeps its
   * value, and a run that would remove more than `AUTOMATIC_REMOVE_LIMIT`
   * bookmarks writes nothing.
   */
  async bulkSaved(group: Id, settled: Promise<unknown>, source?: BulkSource): Promise<void> {
    const store = await this.#host.store();
    const entries = await store.db.log.where("group").equals(group).toArray();
    const bookmarks = [...new Set(entries.flatMap((entry) => (entry.op.kind === "bookmark" && entry.op.type === "create" ? [entry.op.id] : [])))];
    if (bookmarks.length === 0) {
      await store.db.meta.delete(BATCH_PREFIX + group);
      return;
    }
    const since = entries.reduce((last, entry) => (entry.stamp > last ? entry.stamp : last), (entries[0] as (typeof entries)[number]).stamp);
    await this.#queue({ batch: group, bookmarks, ...(source !== undefined && { source }) }, since, settled);
  }

  async #queue(target: { bookmark: Id; update?: Id } | { batch: Id; bookmarks: Id[]; source?: BulkSource }, since: Stamp, settled: Promise<unknown>): Promise<void> {
    const store = await this.#host.store();
    const [rules, runs] = await Promise.all([store.db.rules.toArray(), readRuns(store)]);
    const due = rules.filter((rule) => runsOn(rule, "save", runs.get(rule.id))).sort(listOrder);
    const entry: SaveRuns = { ...target, since, rules: due.map((rule) => ({ rule: rule.id, group: store.newId(), attempts: 0 })), instance: this.#instance };
    if (due.length === 0) {
      await store.db.meta.delete(saveKey(entry));
      return;
    }
    await store.db.meta.put({ key: saveKey(entry), value: entry });
    await settled.catch(() => {});
    await this.#runSaved(store, entry);
  }

  /**
   * Counts each rule's start in the row before it runs, so a stopped background
   * charges only the rule it interrupted.
   */
  async #runSaved(store: IndexedDbStore, entry: SaveRuns): Promise<void> {
    const key = saveKey(entry);
    const ids = saveIds(entry);
    const ran = "bookmark" in entry ? { saved: entry.bookmark } : { batch: entry.batch };
    const ignore = new Set<Stamp>();
    for (const item of [...entry.rules]) {
      const { rule: id, group } = item;
      if ((await store.groupInfo(group)) !== undefined) {
        for (const stamp of await this.#landed(store, id, "save", group)) ignore.add(stamp);
      } else {
        const rule = await store.get("rule", id);
        if (rule !== undefined && runsOn(rule, "save", await readRun(store, id))) {
          // An update's run also keeps every part the user edited after the save, not only since the update.
          const options = {
            since: entry.since,
            ignore,
            standing: (now: Rule) => now.enabled && now.trigger.type === "save",
            ...("batch" in entry && { removeLimit: AUTOMATIC_REMOVE_LIMIT }),
            ...("update" in entry && entry.update !== undefined && { userEdits: true }),
            ...("batch" in entry && { covers: `the ${entry.bookmarks.length} ${entry.source ?? "bookmarks"} saved together` }),
            saved: true,
          };
          let outcome: Ran;
          do {
            item.attempts++;
            await store.db.meta.put({ key, value: entry });
            outcome = await this.#run(store, rule, ids, group, options);
          } while (outcome.status === "error" && item.attempts < RUN_ATTEMPTS && (await store.groupInfo(group)) === undefined);
          if (outcome.status === "applied" && outcome.applied !== undefined) {
            for (const written of outcome.applied.entries) ignore.add(written.stamp);
            this.#host.wrote(outcome.applied, { rule: rule.id, name: rule.name, ...ran });
          }
          await this.#record(store, rule, "save", outcome);
        }
      }
      entry.rules = entry.rules.slice(1);
      if (entry.rules.length > 0) await store.db.meta.put({ key, value: entry });
    }
    await store.db.meta.delete(key);
  }

  /**
   * Picks up what a stopped background left. A run whose write landed gets its
   * run record; any other run that started is retried once, and then counts as
   * failed. Then runs what is due and sets the alarm.
   */
  async wake(): Promise<void> {
    const store = await this.#host.store();
    const left: SaveRuns[] = [];
    const pending: PendingSave[] = [];
    for (const entry of await readSaves(store)) {
      if (entry.instance === this.#instance) continue;
      if ("pending" in entry) {
        pending.push(entry);
        continue;
      }
      const rules: SaveRuns["rules"] = [];
      for (const item of entry.rules) {
        if (item.attempts >= RUN_ATTEMPTS && (await store.groupInfo(item.group)) === undefined) await this.#interrupted(store, item.rule, "save");
        else rules.push(item);
      }
      left.push({ ...entry, rules, instance: this.#instance });
    }
    for (const [id, record] of await readRuns(store)) {
      const { running } = record;
      if (running === undefined || running.instance === this.#instance) continue;
      const info = await store.groupInfo(running.group);
      const rule = await store.get("rule", id);
      if (info !== undefined) {
        await this.#landed(store, id, "schedule", running.group, rule);
      } else if (running.attempts >= RUN_ATTEMPTS) {
        await this.#interrupted(store, id, "schedule", rule);
      } else {
        await updateRun(store, id, (current) => ({ ...current, due: this.#host.now() }));
      }
    }
    for (const entry of left) {
      await store.db.meta.put({ key: saveKey(entry), value: entry });
      await this.#runSaved(store, entry);
    }
    for (const entry of pending) {
      if ("batch" in entry) {
        await this.bulkSaved(entry.batch, Promise.resolve(), entry.source);
        continue;
      }
      const bookmark = await store.get("bookmark", entry.bookmark);
      const since = bookmark?.stamps.createdAt;
      if (bookmark === undefined || !isLive(bookmark) || since === undefined) await store.db.meta.delete(saveKey(entry));
      else await this.#queue({ bookmark: entry.bookmark }, since, Promise.resolve());
    }
    await this.due();
  }

  async #interrupted(store: IndexedDbStore, id: Id, trigger: "save" | "schedule", rule?: Rule): Promise<void> {
    const last: LastRun = { time: this.#host.now(), trigger, outcome: "failed", changed: 0, failed: 0, message: "The browser stopped the run before it finished, twice" };
    await updateRun(store, id, (record) => ({ ...finish(record, last, "interrupted"), running: undefined, ...(trigger === "schedule" && this.#nextDue(rule)) }));
    this.#host.recorded(id);
  }

  async #landed(store: IndexedDbStore, id: Id, trigger: "save" | "schedule", group: Id, rule?: Rule): Promise<Stamp[]> {
    const info = await store.groupInfo(group);
    if (info === undefined) return [];
    const entries = await store.db.log.where("group").equals(group).toArray();
    const changed = new Set(entries.flatMap((entry) => (entry.op.kind === "bookmark" ? [entry.op.id] : []))).size;
    const last: LastRun = { time: this.#host.now(), trigger, outcome: "applied", group, action: info.action, changed, failed: 0 };
    const live = await store.get("rule", id);
    await updateRun(store, id, (current) => {
      if (live === undefined || !isLive(live)) return undefined;
      const next = finish(current, last);
      return trigger === "schedule" ? { ...countRemovals(next, group, entries, last.time), ...this.#nextDue(rule), running: undefined } : next;
    });
    this.#host.recorded(id);
    return entries.map((entry) => entry.stamp);
  }

  #nextDue(rule: Rule | undefined): Pick<RunRecord, "due" | "every"> {
    if (rule === undefined || rule.trigger.type !== "schedule") return { due: undefined, every: undefined };
    const every = interval(rule);
    return { due: this.#host.now() + every * 60_000, every };
  }

  async sync(): Promise<void> {
    const store = await this.#host.store();
    const [rules, runs] = await Promise.all([store.db.rules.toArray(), readRuns(store)]);
    let earliest: number | undefined;
    for (const rule of rules) {
      const record = runs.get(rule.id);
      if (runsOn(rule, "schedule", record)) {
        const every = interval(rule);
        let due = record?.due;
        const next = this.#host.now() + every * 60_000;
        // A due time further away than the interval comes from a clock that was set ahead.
        if (due === undefined || record?.every !== every || due > next) {
          due = next;
          const set = due;
          await updateRun(store, rule.id, (current) => ({ ...current, due: set, every }));
        }
        if (earliest === undefined || due < earliest) earliest = due;
      } else if (record?.due !== undefined && record.running === undefined) {
        await updateRun(store, rule.id, (current) => ({ ...current, due: undefined, every: undefined }));
      }
    }
    await this.#host.alarm(earliest);
  }

  /** Runs every scheduled rule that is due, one at a time. A call during a pass makes the pass look again when it ends. */
  due(): Promise<void> {
    if (this.#pass !== undefined) {
      this.#again = true;
      return this.#pass;
    }
    this.#pass = (async () => {
      try {
        do {
          this.#again = false;
          await this.sync();
          await this.#runDue();
        } while (this.#again);
        await this.sync();
      } finally {
        this.#pass = undefined;
      }
    })();
    return this.#pass;
  }

  async #runDue(): Promise<void> {
    const store = await this.#host.store();
    const runs = await readRuns(store);
    const due = [...runs.values()].filter((record) => record.due !== undefined && record.due <= this.#host.now()).sort((a, b) => (a.due as number) - (b.due as number));
    for (const { rule: id } of due) {
      const rule = await store.get("rule", id);
      const record = await readRun(store, id);
      if (rule === undefined || !runsOn(rule, "schedule", record) || record.due === undefined || record.due > this.#host.now()) continue;
      // A run whose write landed without its record, as when the background stopped between them: running again would remove past the limit.
      if (record.running !== undefined && (await store.groupInfo(record.running.group)) !== undefined) {
        await this.#landed(store, id, "schedule", record.running.group, rule);
        continue;
      }
      const { view } = rule.trigger as Extract<Rule["trigger"], { type: "schedule" }>;
      let attempts = (record.running?.attempts ?? 0) + 1;
      let outcome: Ran;
      let group: Id;
      const removed = removedLately(record, this.#host.now());
      for (;;) {
        group = store.newId();
        const run = group;
        const started = attempts;
        await updateRun(store, id, (current) => ({ ...current, running: { group: run, attempts: started, instance: this.#instance } }));
        const scope = await this.#host.scope(view).catch((error: unknown) => ({ error }));
        if ("problem" in scope) {
          outcome = { status: "scope", message: scope.problem };
          break;
        }
        outcome =
          "error" in scope
            ? { status: "error", message: scope.error instanceof Error ? scope.error.message : String(scope.error) }
            : await this.#run(store, rule, scope.ids, group, { standing: (now) => now.enabled && now.trigger.type === "schedule", removeLimit: AUTOMATIC_REMOVE_LIMIT - removed });
        if (outcome.status !== "error" || attempts >= RUN_ATTEMPTS || (await store.groupInfo(group)) !== undefined) break;
        attempts++;
      }
      if (outcome.status === "applied" && outcome.applied !== undefined) this.#host.wrote(outcome.applied, { rule: rule.id, name: rule.name });
      // The day's limit, not the rule, stops this run, so it isn't a failure.
      if (outcome.status === "removes" && removed > 0) outcome = { status: "day", count: outcome.count, removed };
      await this.#record(store, rule, "schedule", outcome, { group, entries: await store.db.log.where("group").equals(group).toArray() });
    }
  }

  async #run(store: IndexedDbStore, rule: Rule, ids: Id[], group: Id, options: Omit<Parameters<typeof runRule>[5], "group"> & { covers?: string; saved?: boolean }): Promise<Ran> {
    const control = this.#host.jobs.start(undefined, { rule: rule.id, permissions: rule.permissions });
    const { covers, saved, ...runOptions } = options;
    try {
      this.#host.jobs.check(control, await store.get("rule", rule.id));
      // Only a run the user starts may move an address to another host name.
      return await runRule(
        store,
        this.#host.rules,
        rule,
        ids,
        { signal: control.signal, ...(this.#host.budgetMs !== undefined && { budgetMs: this.#host.budgetMs }), ...(covers !== undefined && { covers }), ...suggestUpTo(this.#host.suggest, ids.length, saved === true) },
        { group, ...runOptions, sameHost: true },
      );
    } catch (error) {
      return { status: "error", message: error instanceof Error ? error.message : String(error) };
    } finally {
      this.#host.jobs.end(undefined, control);
    }
  }

  async #record(store: IndexedDbStore, rule: Rule, trigger: "save" | "schedule", outcome: Ran, wrote?: { group: Id; entries: readonly LogEntry[] }): Promise<void> {
    const time = this.#host.now();
    const base = { time, trigger, changed: 0, failed: 0 } as const;
    let last: LastRun | undefined;
    let failure: string | undefined;
    switch (outcome.status) {
      case "applied": {
        const { totals, errors } = outcome;
        // The bookmarks were removed before their save rules ran, so this isn't a run.
        if (trigger === "save" && totals.ran === 0) break;
        const [first] = errors;
        const allFailed = totals.ran > 0 && totals.failed === totals.ran;
        last = {
          ...base,
          outcome: allFailed ? "failed" : "applied",
          ...(outcome.applied?.groups[0] !== undefined && { group: outcome.group, action: outcome.applied.groups[0].action }),
          changed: totals.written,
          failed: totals.failed,
          ...(totals.offSite > 0 && { offSite: totals.offSite }),
          ...(outcome.suggestNote !== undefined && { suggestNote: outcome.suggestNote }),
          ...(first !== undefined && { message: first.error.message }),
        };
        if (allFailed) failure = first?.error.kind ?? "runtime";
        break;
      }
      case "stopped":
        if (outcome.reason === "removed") break;
        if (outcome.reason === "timeouts" || outcome.reason === "budget") {
          last = { ...base, outcome: "failed", message: outcome.message };
          failure = outcome.reason === "timeouts" ? "timeout" : "budget";
        } else {
          last = { ...base, outcome: "refused", message: outcome.message };
        }
        break;
      case "changed":
        last = { ...base, outcome: "refused", message: "The rule changed while it ran" };
        break;
      case "too-large":
        last = { ...base, outcome: "failed", message: "Too many changes to apply at once" };
        failure = "too-large";
        break;
      case "removes":
        last = { ...base, outcome: "refused", message: `It would remove ${outcome.count} bookmarks; automatic runs remove at most ${outcome.limit}` };
        failure = "removes";
        break;
      case "day":
        last = { ...base, outcome: "refused", message: `It would remove ${outcome.count === 1 ? "1 bookmark" : `${outcome.count} bookmarks`}, after ${outcome.removed} in the last 24 hours; scheduled runs remove at most ${AUTOMATIC_REMOVE_LIMIT} a day` };
        break;
      case "scope":
        last = { ...base, outcome: "failed", message: outcome.message };
        failure = "scope";
        break;
      case "error":
        console.error(`the automatic run of rule ${rule.id} failed twice:`, outcome.message);
        last = { ...base, outcome: "failed", message: outcome.message };
        failure = "internal";
        break;
    }
    const after = await store.get("rule", rule.id);
    await updateRun(store, rule.id, (record) => {
      if (after === undefined || !isLive(after)) return undefined;
      const next = last === undefined ? record : finish(record, last, failure);
      return trigger === "schedule" ? { ...(wrote === undefined ? next : countRemovals(next, wrote.group, wrote.entries, time)), ...this.#nextDue(after), running: undefined } : next;
    });
    this.#host.recorded(rule.id);
  }
}
