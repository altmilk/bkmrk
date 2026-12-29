<script lang="ts">
  import { onDestroy, onMount, tick, untrack } from "svelte";
  import { repeatedClick } from "./clicks.ts";
  import CodeEditor from "./CodeEditor.svelte";
  import Dialog from "./Dialog.svelte";
  import Icon from "./Icon.svelte";
  import Kbd from "./Kbd.svelte";
  import { getKeyboard } from "./keyboard.svelte.ts";
  import { keyText } from "./keys.ts";
  import Menu, { type MenuItem } from "./Menu.svelte";
  import RuleExport from "./RuleExport.svelte";
  import RuleReference from "./RuleReference.svelte";
  import RuleResults, { type TestItem, type TestRun } from "./RuleResults.svelte";
  import { errorText, movedText } from "./rule-text.ts";
  import ScopeSelect, { type ScopeOption } from "./ScopeSelect.svelte";
  import type { ApplyResult, CollectionRow, DataConsent, LibraryCounts, ListedView, ManagerSource, RuleError, RuleField, RuleOutcome, RuleRow, RuleTrigger, SavedSearch, SiteAccess, TestedRun } from "./source.ts";
  import { treeOrder } from "./tree.ts";
  import { ago, consentLine, heldAccessDialog, INTERVALS, intervalLabel, keyView, lastRunText, networkRefusedText, pausedText, siteAccessLine, triggerNote, undoableRun, unsuggested, until, viewKey, viewName, weighty } from "./trigger-text.ts";

  interface Props {
    source: ManagerSource;
    id: string;
    counts: LibraryCounts | undefined;
    collections: CollectionRow[];
    saved: SavedSearch[];
    savedCounts: ReadonlyMap<string, number>;
    version: number;
    focus: "name" | "test" | undefined;
    running: boolean;
    onclose(): void;
    /**
     * Registers the check the page makes before it leaves the editor (`true` keeps the editor) and whether a test runs,
     * which leaving cancels. Returns the function that unregisters them.
     */
    onguard(check: () => boolean, testing: () => boolean): () => void;
    ondeleted(): void;
    onduplicated(id: string): void;
    onname(name: string | undefined): void;
    onapply(rule: string, name: string, tested: TestedRun, job: string): Promise<ApplyResult | undefined>;
    onundo(group: string): void;
    announce(text: string): void;
  }

  let { source, id: opened, counts, collections, saved, savedCounts, version, focus, running: pageRunning, onclose, onguard, ondeleted, onduplicated, onname, onapply, onundo, announce }: Props = $props();

  // The props follow the rule the page shows, and a handler that waits, as for the browser's prompt, can end after another rule opened.
  const id = untrack(() => opened);

  const keyboard = getKeyboard();

  const COMPILE_DELAY_MS = 400;
  /** The first dry-run request sends `FIRST_CHUNK` bookmarks, and each later one as many as the last ran in `CHUNK_MS`. */
  const FIRST_CHUNK = 12;
  const MAX_CHUNK = 500;
  const CHUNK_MS = 500;
  const NAME_LENGTH = 200;
  const number = new Intl.NumberFormat();

  let stored = $state.raw<RuleRow | null>();
  let name = $state("");
  let code = $state("");
  let savedName = $state("");
  let savedCode = $state("");
  // The stored versions of the fields that the background's drafts are typed over (`RuleSource.base`).
  let known: Record<RuleField, string> = { name: "", code: "" };
  // Code another page stored while this one had unsaved typing in the code field, until the user chooses.
  let conflict = $state.raw<{ code: string; version: string }>();
  let nameProblem = $state(false);
  let saving = $state(false);
  let diagnostic = $state.raw<RuleError>();
  let testScope = $state("all");
  let showReference = $state(false);
  let run = $state.raw<TestRun>();
  let testing = $state.raw<{ job: string; canceled: boolean }>();
  let applying = $state.raw<{ job: string }>();
  let applied = $state<string>();
  let confirmDelete = $state(false);
  let exporting = $state.raw<RuleRow>();
  let togglingNetwork = $state(false);
  let togglingTrigger = $state(false);
  let access = $state<SiteAccess>();
  let consent = $state<DataConsent>();
  const siteAccess = $derived(access === undefined ? undefined : access === "rules");
  let allowing = $state<"links" | "other">();
  /**
   * The trigger change the user just made, explained while the stored trigger still matches `key`. `was` is the view an
   * enabled schedule ran on before, which Undo restores.
   */
  let explained = $state.raw<{ key: string; was?: ListedView }>();
  // Read ahead, so the click on Write with AI writes the clipboard at once.
  let prompt: string | undefined;
  let copied = $state(false);
  // Writes this page has seen to records other than this rule, which make a test's results stale.
  let writes = $state(0);
  let now = $state(Date.now());
  let moreOpen = $state(false);
  let nameField: HTMLInputElement | undefined = $state();
  let testButton: HTMLButtonElement | undefined = $state();
  let moreButton: HTMLButtonElement | undefined = $state();
  let keepButton: HTMLButtonElement | undefined = $state();
  let reads = 0;
  let checks = 0;
  let destroyed = false;
  // The jobs this rule's runs hold; releasing one cancels its run. A plain Set: nothing shows it.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const releases = new Set<() => void>();

  const dirty = $derived(stored != null && (name !== savedName || code !== savedCode));
  const network = $derived(stored?.permissions.includes("network") ?? false);
  const permissionsKey = $derived(stored === null || stored === undefined ? "" : keyOf(stored.permissions));
  const trigger = $derived<RuleTrigger>(stored?.trigger ?? { type: "manual" });
  const running = $derived(stored != null && stored.enabled && stored.run.paused === undefined);
  const lastGroup = $derived(stored == null ? undefined : undoableRun(stored.run));
  const intervals = $derived(trigger.type === "schedule" && !INTERVALS.some((interval) => interval.minutes === trigger.everyMinutes) ? [...INTERVALS, { minutes: trigger.everyMinutes, label: intervalLabel(trigger.everyMinutes), every: "" }] : INTERVALS);
  const scope = $derived(trigger.type === "schedule" ? viewKey(trigger.view) : testScope);

  const scopeTotals = $derived(
    new Map<string, number>([
      ["all", counts?.all ?? 0],
      ["starred", counts?.starred ?? 0],
      ["unfiled", counts?.unfiled ?? 0],
      ["archived", counts?.archived ?? 0],
      ...(counts?.collections ?? []).map(([collection, count]): [string, number] => [`c:${collection}`, count]),
      ...(counts?.tags ?? []).map(([tag, count]): [string, number] => [`t:${tag}`, count]),
      ...[...savedCounts].map(([search, count]): [string, number] => [`s:${search}`, count]),
    ]),
  );

  const scopes = $derived.by(() => {
    const options: ScopeOption[] = [
      { value: "all", label: "All", icon: "library", count: number.format(counts?.all ?? 0) },
      { value: "starred", label: "Starred", icon: "star", count: number.format(counts?.starred ?? 0) },
      { value: "unfiled", label: "Unfiled", icon: "inbox", count: number.format(counts?.unfiled ?? 0) },
      { value: "archived", label: "Archive", icon: "archive", count: number.format(counts?.archived ?? 0) },
    ];
    const collectionCounts = new Map(counts?.collections ?? []);
    for (const entry of treeOrder(collections)) {
      options.push({ value: `c:${entry.collection.id}`, label: entry.path.join(" / "), icon: "folder", count: number.format(collectionCounts.get(entry.collection.id) ?? 0), group: "Collections" });
    }
    for (const [tag, count] of counts?.tags ?? []) if (count > 0) options.push({ value: `t:${tag}`, label: tag, icon: "hash", count: number.format(count), group: "Tags" });
    for (const search of saved) options.push({ value: `s:${search.id}`, label: search.name, icon: "search", count: number.format(savedCounts.get(search.id) ?? 0), group: "Saved searches" });
    return options;
  });

  const scopeOptions = $derived.by(() => {
    if (trigger.type !== "schedule") return scopes;
    const key = viewKey(trigger.view);
    if (scopes.some((option) => option.value === key)) return scopes;
    const groups = { tag: "Tags", collection: "Collections", saved: "Saved searches" } as const;
    const group = trigger.view.type === "tag" || trigger.view.type === "collection" || trigger.view.type === "saved" ? groups[trigger.view.type] : undefined;
    const missing: ScopeOption = { value: key, label: viewName(trigger.view, { collections, saved }), icon: "circle-alert", ...(group !== undefined && { group }) };
    return [...scopes, missing];
  });
  const chosenScope = $derived(scopeOptions.find((option) => option.value === scope));
  const suggestLimit = $derived(source.rules.reference.suggestRunLimit);
  const overSuggestLimit = $derived(code.includes("suggestedTags") && (scopeTotals.get(scope) ?? 0) > suggestLimit);

  $effect(() => {
    if (trigger.type === "schedule") testScope = viewKey(trigger.view);
  });

  $effect(() => {
    const values = new Set(scopes.map((option) => option.value));
    if (counts !== undefined && !values.has(untrack(() => testScope))) testScope = "all";
  });

  const stale = $derived.by(() => {
    if (run === undefined || run.state === "running") return undefined;
    if (run.source !== code || run.digests.length > 1 || run.ranWith.some((key) => key !== permissionsKey)) return "Code changed since this test";
    if (run.scope !== scope) return "You picked different bookmarks since this test";
    if (run.refused) return "The rule or its bookmarks changed since this test";
    if (!run.applied && run.writes !== writes) return "Bookmarks changed since this test";
    return undefined;
  });

  const marked = $derived.by(() => {
    const error = diagnostic ?? (run !== undefined && run.source === code ? run.errors.find((item) => item.error?.line !== undefined)?.error : undefined);
    return error?.line === undefined ? undefined : { line: error.line, column: error.column };
  });

  const wouldChange = $derived(run === undefined ? 0 : run.changed.length - run.skipped);
  const applyBlocked = $derived.by(() => {
    if (run === undefined) return "Test the rule first.";
    if (run.state === "running") return "The test is running.";
    if (applying !== undefined) return "Applying…";
    if (pageRunning) return "Wait for the rule that's running to finish.";
    if (stale !== undefined) return `${stale}. Test again.`;
    if (run.state !== "done") return "The test didn't finish. Test again.";
    if (run.applied) return "Applied. Test again to apply again.";
    if (conflict !== undefined) return "Choose which code to keep first.";
    if (wouldChange === 0) return "Nothing would change.";
    return undefined;
  });
  const tested = $derived(run !== undefined && run.state !== "running" && stale === undefined && !run.applied);

  const status = $derived.by(() => {
    if (stored == null) return "";
    if (saving) return "Saving…";
    const when = run === undefined || run.state === "running" || stale !== undefined ? undefined : ago(run.started, now);
    if (dirty) return when === undefined ? "Not saved" : `Tested ${when} · not saved`;
    if (when !== undefined) return `Saved · tested ${when}`;
    const last = stored.run.last;
    if (last?.outcome === "applied") return `Saved · ran ${ago(last.time, now)} · ${number.format(last.changed)} changed`;
    return "Saved · not tested";
  });

  const stateLine = $derived.by((): { kind: "conflict" | "paused" | "consent" | "access" | "suggest" | "note" | "last" | "network" | "next"; text: string; warn: boolean } | undefined => {
    if (stored == null) return undefined;
    if (conflict !== undefined) return { kind: "conflict", text: "The saved code changed while you were typing.", warn: true };
    const paused = pausedText(stored.run);
    if (paused !== undefined) return { kind: "paused", text: `${paused}.${stored.run.edited ? " The code changed since." : ""}`, warn: true };
    if (network && consent !== undefined && consent !== "given") return { kind: "consent", text: consentLine(consent), warn: true };
    if (network && access !== undefined && access !== "rules") return { kind: "access", text: siteAccessLine(access), warn: false };
    if (overSuggestLimit) return { kind: "suggest", text: `Suggested tags only work on up to ${number.format(suggestLimit)} bookmarks at a time, so this rule won't get any on ${chosenScope?.label ?? "these bookmarks"}.`, warn: true };
    const note = noteText(stored);
    if (note !== undefined) return { kind: "note", text: note, warn: false };
    const last = lastRunText(stored.run, now, suggestLimit);
    if (last !== undefined && (weighty(stored.run) || unsuggested(stored.run) || stored.run.last?.outcome === "failed")) return { kind: "last", text: `Last run ${last}.`, warn: true };
    if (network) return { kind: "network", text: "This rule can send anything it reads to any public address.", warn: true };
    if (running && trigger.type === "schedule" && stored.run.next !== undefined) return { kind: "next", text: `Next run ${until(stored.run.next, now)}.`, warn: false };
    if (last !== undefined) return { kind: "last", text: `Last run ${last}.`, warn: false };
    return undefined;
  });

  const strip = $derived.by((): string[] => {
    if (run === undefined) return [];
    if (run.state === "running") return ["Testing…"];
    const lines: string[] = [];
    if (applying !== undefined) lines.push("Applying…");
    if (stale !== undefined) lines.push(stale);
    if (applied !== undefined) lines.push(applied);
    if (run.errors.length > 0) lines.push(`${number.format(run.errors.length)} ${run.errors.length === 1 ? "error" : "errors"}`);
    if (run.moved > 0 && !run.applied) lines.push(movedText(run.moved, "present"));
    return lines;
  });

  const scopeHeader = $derived(trigger.type === "schedule" ? "On · for tests and scheduled runs" : trigger.type === "save" ? "On · for tests only; on save, it runs on the page you save" : "On · for tests only");

  function triggerKey(row: RuleRow): string {
    const set = row.trigger;
    return `${row.enabled} ${set.type === "schedule" ? `schedule ${set.everyMinutes} ${viewKey(set.view)}` : set.type}`;
  }

  function noteText(row: RuleRow): string | undefined {
    if (explained === undefined || explained.key !== triggerKey(row)) return undefined;
    const names = { collections, saved };
    if (row.enabled) {
      const note = triggerNote(row.trigger, names);
      return note === undefined || explained.was === undefined ? note : `${note} Was ${viewName(explained.was, names)}.`;
    }
    return row.trigger.type === "schedule" ? `Saved. Scheduled runs use ${viewName(row.trigger.view, names)} once the rule is on.` : undefined;
  }

  function keyOf(permissions: readonly string[]): string {
    return [...new Set(permissions)].sort().join(" ");
  }

  function gone() {
    stored = null;
    conflict = undefined;
    source.rules.discard(id, ["name", "code"]);
    onname(undefined);
  }

  async function load() {
    // A commit in progress reads the rule again once it ends.
    if (saving) return;
    const seq = ++reads;
    try {
      const found = await source.rules.get(id);
      if (seq !== reads || destroyed || saving) return;
      const first = stored === undefined;
      if (found === null) {
        gone();
        return;
      }
      const fresh = stored == null;
      // A change of the trigger from elsewhere ends the note about it; so does a new automatic run, unless the note offers to
      // undo a change of view.
      if (explained !== undefined && explained.key !== triggerKey(found)) explained = undefined;
      if (stored != null && explained?.was === undefined && found.run.last?.time !== stored.run.last?.time) explained = undefined;
      stored = found;
      onname(found.name);
      if (fresh) show(found);
      else follow(found);
      if (first && focus !== undefined) {
        await tick();
        if (focus === "test") testButton?.focus();
        else rename();
      }
    } catch (error) {
      if (seq === reads) source.report(error);
    }
  }

  function show(found: RuleRow) {
    name = savedName = found.name;
    code = savedCode = found.code;
    known = { ...found.versions };
    conflict = undefined;
    source.rules.base(id, known);
  }

  /**
   * Follows a field that another page or an undo changed. Unsaved typing in the name field goes over the new name; unsaved
   * typing in the code field waits for the user to choose.
   */
  function follow(found: RuleRow) {
    if (found.versions.name !== known.name) {
      const typing = name !== savedName && name !== found.name;
      if (!typing) name = found.name;
      savedName = found.name;
      known.name = found.versions.name;
      source.rules.base(id, { name: known.name });
      if (typing) source.rules.draft(id, { name });
    }
    if (found.versions.code !== known.code) {
      if (code === savedCode || code === found.code) {
        code = savedCode = found.code;
        known.code = found.versions.code;
        conflict = undefined;
        source.rules.base(id, { code: known.code });
      } else {
        conflict = { code: found.code, version: found.versions.code };
      }
    }
  }

  function keepMine() {
    if (conflict === undefined) return;
    savedCode = conflict.code;
    known.code = conflict.version;
    conflict = undefined;
    source.rules.base(id, { code: known.code });
    source.rules.draft(id, { code });
  }

  function takeSaved() {
    if (conflict === undefined) return;
    code = savedCode = conflict.code;
    known.code = conflict.version;
    conflict = undefined;
    source.rules.base(id, { code: known.code });
  }

  $effect(() => {
    void version;
    untrack(() => {
      void load();
      if (consent === "missing") void readSiteAccess();
    });
  });

  $effect(() => {
    const text = code;
    if (stored === undefined || stored === null) return;
    const timer = setTimeout(() => void check(text), COMPILE_DELAY_MS);
    return () => clearTimeout(timer);
  });

  async function check(text: string) {
    const seq = ++checks;
    try {
      const error = await source.rules.compile(text);
      if (seq === checks && text === code && !destroyed) diagnostic = error;
    } catch (error) {
      source.report(error);
    }
  }

  function typedName(text: string) {
    name = text;
    nameProblem = false;
    if (text === savedName) source.rules.discard(id, ["name"]);
    else source.rules.draft(id, { name: text });
  }

  function typedCode(text: string) {
    code = text;
    if (text === savedCode) source.rules.discard(id, ["code"]);
    else source.rules.draft(id, { code: text });
  }

  /** Writes the draft; resolves with whether the stored rule matches the fields. It resolves even after the editor is left, so an Apply waiting on it goes on. */
  async function save(): Promise<boolean> {
    if (!dirty) return conflict === undefined;
    const sent = { name, code };
    const typed = { name: name !== savedName, code: code !== savedCode };
    saving = true;
    // A read in flight may predate the commit; the rule is read again after it.
    reads++;
    try {
      const result = await source.rules.commit();
      if (result.status === "removed") {
        if (!destroyed) gone();
        return false;
      }
      if (result.status === "none") return !nameProblem && conflict === undefined;
      stored = result.rule;
      if (!destroyed) onname(result.rule.name);
      const kept = result.conflict ?? [];
      nameProblem = result.problem === "name";
      if (typed.code && !kept.includes("code")) {
        savedCode = sent.code;
        known.code = result.rule.versions.code;
      }
      if (typed.name && !kept.includes("name") && !nameProblem) {
        savedName = sent.name;
        known.name = result.rule.versions.name;
        if (name === sent.name) name = savedName = result.rule.name;
      }
      if (kept.includes("code")) conflict = { code: result.rule.code, version: result.rule.versions.code };
      if (kept.includes("name")) {
        savedName = result.rule.name;
        known.name = result.rule.versions.name;
        source.rules.base(id, { name: known.name });
        source.rules.draft(id, { name });
      }
      return !nameProblem && kept.length === 0;
    } catch (error) {
      source.report(error);
      if (!destroyed) announce("Couldn't save the rule.");
      return false;
    } finally {
      saving = false;
      if (!destroyed) void load();
    }
  }

  async function setNetwork(granted: boolean) {
    // The browser asks only during this click.
    const asked = granted && (access !== "rules" || consent !== "given") ? askSiteAccess() : undefined;
    togglingNetwork = true;
    try {
      if (granted && (await source.rules.consent()) !== "given") {
        await asked;
        consent = await source.rules.consent();
        if (consent !== "given") {
          announce(networkRefusedText(consent));
          return;
        }
      }
      const rule = await source.rules.network(id, granted);
      if (destroyed) return;
      if (rule === null) gone();
      else stored = { ...rule, ...(stored && { name: stored.name, code: stored.code, versions: stored.versions }) };
    } catch (error) {
      source.report(error);
      announce("Couldn't change the network permission.");
    } finally {
      togglingNetwork = false;
    }
  }

  async function askSiteAccess() {
    if (consent === "given" && (access === "links" || access === "other")) {
      allowing = access;
      return;
    }
    try {
      const granted = await source.rules.requestSiteAccess();
      consent = await source.rules.consent();
      if (granted) access = "rules";
      else {
        const read = await source.rules.siteAccess();
        access = read;
        // Read only now: another feature held the access the browser granted without asking.
        if (consent === "given" && (read === "links" || read === "other")) allowing = read;
      }
    } catch (error) {
      source.report(error);
    }
  }

  async function allowHeld(): Promise<undefined> {
    try {
      if (await source.rules.allowHeldAccess()) access = "rules";
      else await readSiteAccess();
    } catch (error) {
      source.report(error);
    }
    return undefined;
  }

  async function readSiteAccess() {
    try {
      [access, consent] = await Promise.all([source.rules.siteAccess(), source.rules.consent()]);
    } catch (error) {
      source.report(error);
    }
  }

  /** Only `resume` resumes a paused rule; `enabled` alone doesn't. */
  async function setTrigger(next: RuleTrigger, enabled: boolean, resume = false, offerUndo = true) {
    if (stored == null) return;
    const before = trigger;
    const wasRunning = running;
    togglingTrigger = true;
    try {
      const rule = await source.rules.trigger(id, next, enabled, resume);
      if (destroyed) return;
      if (rule === null) {
        gone();
        return;
      }
      stored = { ...rule, ...(stored && { name: stored.name, code: stored.code, versions: stored.versions }) };
      const changed = JSON.stringify(next) !== JSON.stringify(before);
      const retargeted = next.type === "schedule" && before.type === "schedule" && viewKey(next.view) !== viewKey(before.view);
      const was = offerUndo && enabled && retargeted && before.type === "schedule" ? { was: before.view } : {};
      explained = (enabled && (changed || !wasRunning)) || retargeted ? { key: triggerKey(rule), ...was } : undefined;
    } catch (error) {
      source.report(error);
      announce("Couldn't change when the rule runs.");
    } finally {
      togglingTrigger = false;
    }
  }

  function chooseTrigger(type: string) {
    if (type === "save" || type === "manual") void setTrigger({ type }, stored?.enabled ?? false);
    else void setTrigger({ type: "schedule", everyMinutes: 24 * 60, view: keyView(scope) }, stored?.enabled ?? false);
  }

  function chooseInterval(minutes: number) {
    if (trigger.type === "schedule") void setTrigger({ ...trigger, everyMinutes: minutes }, stored?.enabled ?? false);
  }

  function undoRetarget() {
    const was = explained?.was;
    if (was !== undefined && trigger.type === "schedule") void setTrigger({ ...trigger, view: was }, stored?.enabled ?? false, false, false);
  }

  function chooseScope(key: string) {
    if (trigger.type === "schedule") void setTrigger({ ...trigger, view: keyView(key) }, stored?.enabled ?? false);
    else testScope = key;
  }

  function hold(job: string): () => void {
    const release = source.rules.hold(job);
    releases.add(release);
    return () => {
      releases.delete(release);
      release();
    };
  }

  function copy(current: TestRun): TestRun {
    return { ...current, changed: [...current.changed], errors: [...current.errors], logs: [...current.logs], ranWith: [...current.ranWith], digests: [...current.digests] };
  }

  function take(current: TestRun, outcomes: RuleOutcome[]) {
    for (const outcome of outcomes) {
      if (outcome.status !== "ran") continue;
      current.done++;
      const { result } = outcome;
      for (const line of result.logs) current.logs.push({ id: outcome.id, level: line.level, text: line.text });
      const item: TestItem = { id: outcome.id, logs: result.logs };
      if (!result.ok) current.errors.push({ ...item, error: result.error });
      else if (Object.keys(result.changes).length === 0) current.unchanged++;
      else {
        current.changed.push({ ...item, changes: result.changes, ...(outcome.skipped && { skipped: outcome.skipped }), ...(outcome.moves && { moves: outcome.moves }) });
        if (outcome.skipped) current.skipped++;
        else if (outcome.moves) current.moved++;
      }
    }
  }

  async function test() {
    if (testing !== undefined || applying !== undefined || stored == null) return;
    const job = crypto.randomUUID();
    const release = hold(job);
    const control = { job, canceled: false };
    testing = control;
    applied = undefined;
    showReference = false;
    const began = performance.now();
    const current: TestRun = {
      source: code,
      scope,
      view: keyView(scope),
      ranWith: [],
      digests: [],
      ids: undefined,
      token: undefined,
      writes,
      refused: false,
      done: 0,
      state: "running",
      changed: [],
      errors: [],
      logs: [],
      unchanged: 0,
      skipped: 0,
      moved: 0,
      applied: false,
      started: Date.now(),
      took: undefined,
    };
    run = copy(current);
    try {
      const { ids, token, problem } = await source.rules.scope(current.view);
      current.ids = ids;
      current.token = token;
      if (problem !== undefined) {
        current.state = "stopped";
        current.stop = { reason: "scope", message: problem };
      }
      run = copy(current);
      let claimed: string[] | undefined;
      let size = FIRST_CHUNK;
      for (let start = 0; start < ids.length && current.state === "running"; ) {
        if (control.canceled || destroyed) {
          current.state = "stopped";
          current.stop = { reason: "canceled", message: "The run was canceled" };
          break;
        }
        const chunk = ids.slice(start, start + size);
        const sent = performance.now();
        const page = await source.rules.dryRun({ rule: id, source: current.source, ids: chunk, total: ids.length, job, ...(claimed && { claimed }) });
        claimed = page.claimed;
        const ranWith = keyOf(page.permissions);
        if (!current.ranWith.includes(ranWith)) current.ranWith.push(ranWith);
        if (!current.digests.includes(page.digest)) current.digests.push(page.digest);
        const ran = page.next ?? chunk.length;
        size = Math.max(1, Math.min(MAX_CHUNK, Math.round((ran * CHUNK_MS) / Math.max(1, performance.now() - sent))));
        take(current, page.results);
        start += page.next ?? chunk.length;
        if (page.suggestNote !== undefined) current.suggestNote ??= page.suggestNote;
        if (page.stopped) {
          current.state = "stopped";
          current.stop = page.stopped;
          break;
        }
        if (!destroyed) run = copy(current);
      }
      if (current.state === "running") current.state = "done";
    } catch (error) {
      source.report(error);
      current.state = "failed";
    } finally {
      release();
      if (testing === control) testing = undefined;
    }
    if (destroyed) return;
    current.took = performance.now() - began;
    run = copy(current);
    // Focus stays on the page when the Test button it was on turns off and on again.
    if (document.activeElement === document.body) testButton?.focus();
  }

  function cancel() {
    const job = testing?.job ?? applying?.job;
    if (testing !== undefined) testing.canceled = true;
    if (job !== undefined) source.rules.cancel(job).catch(source.report);
  }

  async function apply() {
    const tested = run;
    const [digest] = tested?.digests ?? [];
    if (tested === undefined || applyBlocked !== undefined || stored == null || tested.token === undefined || digest === undefined) return;
    const job = crypto.randomUUID();
    applying = { job };
    applied = undefined;
    try {
      if (!(await save()) || stored == null) return;
      const result = await onapply(id, stored.name, { view: tested.view, digest, token: tested.token }, job);
      if (destroyed) return;
      if (result === undefined) {
        applied = "Couldn't apply the rule.";
      } else if (result.status === "applied") {
        run = { ...tested, applied: true };
        const changed = `${number.format(result.changed)} ${result.changed === 1 ? "bookmark" : "bookmarks"}`;
        const failed = result.failed === 0 ? "" : result.failed === 1 ? " 1 bookmark had an error and wasn't changed." : ` ${number.format(result.failed)} bookmarks had errors and weren't changed.`;
        const moved = result.moved === 0 ? "" : ` ${movedText(result.moved, "past")}.`;
        applied = result.changed === 0 ? `Nothing changed.${failed}` : `Changed ${changed}.${moved}${failed}`;
      } else if (result.status === "changed") {
        run = { ...tested, refused: true };
        applied = "Nothing changed. Test again.";
      } else if (result.status === "too-large") {
        applied = "Too many changes to apply at once. Nothing changed.";
      } else {
        applied = result.reason === "canceled" ? "Canceled. Nothing changed." : `${result.message}. Nothing changed.`;
      }
    } finally {
      applying = undefined;
    }
  }

  async function readPrompt() {
    try {
      prompt = await source.rules.prompt();
    } catch (error) {
      source.report(error);
    }
  }

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(prompt ?? (await source.rules.prompt()));
      copied = true;
    } catch (error) {
      source.report(error);
      copied = false;
      announce("Couldn't copy the prompt.");
    }
  }

  async function duplicate() {
    if (stored == null) return;
    try {
      const copyName = `${name.trim() || stored.name} (copy)`.slice(0, NAME_LENGTH);
      onduplicated(await source.rules.create(copyName, code, stored.trigger));
    } catch (error) {
      source.report(error);
      announce("Couldn't duplicate the rule.");
    }
  }

  async function openExport() {
    if (!(await save()) || destroyed) {
      if (!destroyed && conflict !== undefined) stays();
      else if (!destroyed && nameProblem) nameField?.focus();
      return;
    }
    exporting = stored ?? undefined;
  }

  async function remove(): Promise<string | undefined> {
    try {
      await source.rules.remove(id);
    } catch (error) {
      source.report(error);
      return "Couldn't delete the rule.";
    }
    gone();
    ondeleted();
    return undefined;
  }

  function rename() {
    nameField?.focus();
    nameField?.select();
  }

  const moreItems = $derived<MenuItem[]>([
    { label: "Rename", icon: "pencil", action: "renameRule", run: rename },
    { label: "Duplicate", icon: "copy-plus", run: () => void duplicate() },
    { label: "Export", icon: "download", run: () => void openExport() },
    { label: "Write with AI", icon: "sparkles", separated: true, run: () => void copyPrompt() },
    { label: "Rule API", icon: "book-open", run: () => (showReference = true) },
    { label: "Delete", icon: "trash-2", danger: true, separated: true, run: () => (confirmDelete = true) },
  ]);

  /** Whether the page must stay on the editor: leaving during a code conflict would drop the unsaved typing. */
  function stays(): boolean {
    if (conflict === undefined || stored == null) return false;
    keepButton?.focus();
    announce("Choose which code to keep first.");
    return true;
  }

  function escape() {
    if (showReference) {
      showReference = false;
      moreButton?.focus();
      return;
    }
    onclose();
  }

  $effect(() => keyboard?.add({ saveRule: () => void save(), testRule: () => void test(), renameRule: rename, close: escape }));

  onMount(() => {
    void readSiteAccess();
    void readPrompt();
    const unguard = onguard(stays, () => testing !== undefined);
    const timer = setInterval(() => (now = Date.now()), 30_000);
    const stop = source.subscribe(({ ids }) => {
      if (ids.some((record) => record !== id)) writes++;
    });
    return () => {
      destroyed = true;
      unguard();
      if (applying !== undefined && stored != null) announce(`Applying ${stored.name}…`);
      clearInterval(timer);
      stop();
      for (const release of [...releases]) release();
    };
  });

  onDestroy(() => {
    // Leaving the rule writes what was typed; closing the page writes it through the port's disconnect.
    if (dirty) source.rules.commit().catch(source.report);
  });

  const problemId = $derived(`rule-problem-${id}`);
  const keysId = $derived(`rule-keys-${id}`);
  const referenceId = $derived(`rule-reference-${id}`);
  const tabKeys = $derived(keyText(keyboard?.mac ? "Shift+Alt+M" : "Ctrl+M", keyboard?.mac ?? false).join(" "));
  const capOf = (strokes: string[] | undefined) => strokes?.map((stroke) => (keyboard?.mac ? stroke : stroke.replaceAll("+", " ")).replace(/(Enter|Return)$/, "↵")).join(" ");
  const testKeys = $derived(capOf(keyboard?.keys("testRule")[0]));
  const saveKeys = $derived(capOf(keyboard?.keys("saveRule")[0]));
</script>

<svelte:document onvisibilitychange={() => document.visibilityState === "visible" && void readSiteAccess()} />

<div class="rule" class:with-reference={showReference}>
  {#if stored === null}
    <div class="center">
      <div class="title">
        <h2>Rule not found</h2>
      </div>
      <p class="note">The rule was deleted or doesn't exist. <button class="btn sm" type="button" onclick={onclose}>All rules</button></p>
    </div>
  {:else}
    <div class="center">
      <div class="title">
        <h2 class="visually-hidden">Rule</h2>
        <input
          class="name"
          type="text"
          aria-label="Rule name"
          autocomplete="off"
          spellcheck="false"
          disabled={stored === undefined}
          bind:this={nameField}
          value={name}
          aria-invalid={nameProblem}
          aria-describedby={nameProblem ? `${problemId}-name` : undefined}
          oninput={(event) => typedName(event.currentTarget.value)}
          onchange={() => void save()}
          onkeydown={(event) => {
            if (event.key === "Enter" && !event.isComposing) void save();
          }}
        />
        <label class="on">
          On
          <input type="checkbox" role="switch" checked={stored?.enabled ?? false} disabled={stored === undefined || togglingTrigger} onchange={(event) => void setTrigger(trigger, event.currentTarget.checked)} />
        </label>
        <button type="button" class="btn sm quiet icon" aria-label="More" title="More" aria-haspopup="menu" aria-expanded={moreOpen} disabled={stored === undefined} bind:this={moreButton} onclick={() => (moreOpen = !moreOpen)}><Icon name="ellipsis" size={16} /></button>
      </div>
      {#if nameProblem}
        <p class="problem name-problem" id={`${problemId}-name`}><Icon name="circle-alert" size={14} />Enter a name of up to 200 characters.</p>
      {/if}

      <div class="pills" role="group" aria-label="Settings">
        <ScopeSelect
          name="Runs"
          header="Runs"
          options={[
            { value: "manual", label: "On demand", icon: "hand" },
            { value: "save", label: "On save", icon: "bookmark-plus" },
            { value: "schedule", label: "On a schedule", icon: "calendar-clock" },
          ]}
          plain
          value={trigger.type}
          disabled={stored === undefined || togglingTrigger}
          onchange={chooseTrigger}
        />
        {#if trigger.type === "schedule"}
          <ScopeSelect name="Repeats" header="Repeats" options={intervals.map((interval) => ({ value: String(interval.minutes), label: interval.label }))} value={String(trigger.everyMinutes)} disabled={togglingTrigger} onchange={(value) => chooseInterval(Number(value))} />
        {/if}
        <ScopeSelect name="On" header={scopeHeader} options={scopeOptions} value={scope} disabled={stored === undefined || testing !== undefined || togglingTrigger} onchange={chooseScope} />
        <ScopeSelect
          name="Network"
          header="Network · can send what it reads to any public address"
          options={[
            { value: "off", label: "Off", icon: "wifi-off" },
            { value: "on", label: "On", icon: "globe" },
          ]}
          value={network ? "on" : "off"}
          disabled={stored === undefined || togglingNetwork}
          warning={!network ? undefined : consent === "missing" || consent === "unavailable" ? "Without your consent to send data" : siteAccess === false ? "Without access to all sites" : undefined}
          onchange={(value) => void setNetwork(value === "on")}
        />
      </div>

      {#if stateLine !== undefined}
        <p class="state" class:warn={stateLine.warn} role={stateLine.kind === "conflict" ? "alert" : undefined}>
          <Icon name={stateLine.kind === "paused" ? "circle-pause" : stateLine.kind === "next" ? "calendar-clock" : stateLine.kind === "network" ? "globe" : stateLine.kind === "access" ? "info" : stateLine.kind === "conflict" ? "triangle-alert" : "info"} size={14} />
          <span class="state-text">{stateLine.text}</span>
          {#if stateLine.kind === "conflict"}
            <button class="btn sm" type="button" bind:this={keepButton} onclick={keepMine}>Keep my version</button>
            <button class="btn sm" type="button" onclick={takeSaved}>Use the saved version</button>
          {:else if stateLine.kind === "paused"}
            <button class="btn sm" type="button" class:primary={stored?.run.edited} disabled={togglingTrigger} onclick={() => void setTrigger(trigger, true, true)}><Icon name="play" size={14} />Resume</button>
          {:else if stateLine.kind === "consent"}
            {#if consent === "missing"}<button class="btn sm" type="button" onclick={() => void askSiteAccess()}>Allow</button>{/if}
          {:else if stateLine.kind === "access"}
            <button class="btn sm" type="button" onclick={() => void askSiteAccess()}>Allow access to all sites</button>
          {:else if stateLine.kind === "note" && explained?.was !== undefined}
            <button
              class="btn sm"
              type="button"
              disabled={togglingTrigger}
              onclick={(event) => {
                if (!repeatedClick(event)) undoRetarget();
              }}><Icon name="undo-2" size={14} />Undo</button
            >
          {:else if stateLine.kind === "last" && lastGroup !== undefined}
            <button class="btn sm" type="button" onclick={() => onundo(lastGroup as string)}><Icon name="undo-2" size={14} />Undo</button>
          {/if}
        </p>
      {/if}

      {#if copied}
        <div class="ai-note" role="status">
          <Icon name="clipboard-check" size={16} />
          <p><strong>Prompt copied.</strong> Paste it into an AI assistant, say what the rule should do, and paste the answer here. It includes the rule API and the names of your bookmarks' fields, but none of your bookmarks.</p>
          <button type="button" class="btn sm icon" aria-label="Close the note" title="Close" onclick={() => (copied = false)}><Icon name="x" size={14} /></button>
        </div>
      {/if}

      <div class="editor">
        {#if stored !== undefined}
          <CodeEditor text={code} label="Rule code" describedBy={`${problemId} ${keysId}`} {marked} onchange={typedCode} onblur={() => void save()} onreference={() => (showReference = true)} />
        {/if}
      </div>
      <p class="visually-hidden" id={keysId}>Press Escape to go back to the rules, or Ctrl+Space to open the rule API. {tabKeys}, then Tab, moves out of the code.</p>
      <p class="problem" id={problemId} role="status">{#if diagnostic}<Icon name="circle-alert" size={14} />{errorText(diagnostic)}{/if}</p>

      <div class="bar">
        <span class="status" role="status">{status}</span>
        <button type="button" class="btn sm" class:primary={!tested} bind:this={testButton} disabled={stored === undefined || testing !== undefined || applying !== undefined} {...keyboard?.hint("testRule", "Test")} onclick={test}
          ><Icon name="play" size={14} />Test{#if testKeys}<Kbd keys={testKeys} />{/if}</button
        >
        <button class="btn sm" type="button" disabled={!dirty || saving} onclick={() => void save()} {...keyboard?.hint("saveRule", "Save")}>Save{#if saveKeys}<Kbd keys={saveKeys} />{/if}</button>
        <button
          type="button"
          class="btn sm"
          class:primary={tested && applyBlocked === undefined}
          disabled={applyBlocked !== undefined}
          title={applyBlocked ?? (dirty ? "Saves the rule, then applies it" : undefined)}
          onclick={(event) => {
            if (!repeatedClick(event)) void apply();
          }}>{applyBlocked === undefined ? `Apply to ${number.format(wouldChange)}` : "Apply"}</button
        >
      </div>
    </div>

    <aside class="side" aria-label={showReference ? "Rule API" : "Results"}>
      {#if showReference}
        {#if strip.length > 0}
          <p class="strip" role="status">
            <Icon name={run?.state === "running" || applying !== undefined ? "loader-circle" : stale === undefined && run !== undefined && (run.errors.length > 0 || (run.moved > 0 && !run.applied)) ? "circle-alert" : "circle-dashed"} size={14} />
            <span>{strip.join(" · ")}</span>
            <button type="button" class="btn sm quiet" onclick={() => (showReference = false)}>Results</button>
          </p>
        {/if}
        <RuleReference reference={source.rules.reference} id={referenceId} onclose={() => (showReference = false)} />
      {:else if run !== undefined}
        <RuleResults {source} {run} {stale} applying={applying !== undefined} {applied} oncancel={cancel} />
      {:else}
        <div class="blank">
          <p class="blank-title"><Icon name="circle-dashed" size={16} /><strong>Not tested</strong></p>
          <p class="blank-facts">{chosenScope?.label ?? ""}{chosenScope?.count === undefined ? "" : ` · ${chosenScope.count} bookmarks`}</p>
          <p class="blank-text">Test runs the rule on {chosenScope?.label ?? "these bookmarks"} and shows what would change. Nothing changes until you apply it.</p>
        </div>
      {/if}
    </aside>
  {/if}
</div>

{#if moreOpen && moreButton}
  <Menu anchor={moreButton} label="More" items={moreItems} onclose={() => (moreOpen = false)} />
{/if}

{#if allowing !== undefined}
  <Dialog {...heldAccessDialog(allowing)} onsubmit={allowHeld} onclose={() => (allowing = undefined)} />
{/if}

{#if exporting !== undefined}
  <RuleExport {source} rule={exporting} names={{ collections, saved }} {announce} onclose={() => (exporting = undefined)} />
{/if}

{#if confirmDelete}
  <Dialog title={`Delete “${stored?.name ?? name}”?`} message="Changes it already made will stay, and so will its runs in History." confirm="Delete" danger onsubmit={remove} onclose={() => (confirmDelete = false)} />
{/if}

<style>
  .rule {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 316px;
    flex: 1;
    min-width: 0;
    min-height: 0;
    height: 100%;
  }

  .center {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
    min-height: 0;
    /* The toast floats over the column's foot, so the bar sits above it. */
    padding: 0 20px var(--toast-room);
    overflow-y: auto;
    scroll-padding-bottom: var(--toast-room);
    border-right: 1px solid var(--line);
  }

  .title {
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--s2);
    min-height: var(--top-h);
  }

  h2 {
    margin: 0;
    font-size: var(--fs-xl);
    font-weight: 650;
  }

  .name {
    flex: 1;
    min-width: 0;
    margin-left: -7px;
    padding: 3px 6px;
    border: 1px solid transparent;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: var(--fs-xl);
    font-weight: 650;
    letter-spacing: -0.01em;
    text-overflow: ellipsis;
  }

  .name:hover {
    border-color: var(--line);
  }

  .name:focus-visible {
    border-color: var(--accent);
    outline: var(--focus);
    outline-offset: 1px;
  }

  .name[aria-invalid="true"] {
    border-color: var(--danger);
  }

  .on {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: var(--s2);
    color: var(--text2);
    font-size: var(--fs-md);
    cursor: pointer;
  }

  .pills {
    display: flex;
    flex: none;
    flex-wrap: wrap;
    gap: var(--s2);
    margin-top: -8px;
  }

  .state {
    display: flex;
    flex: none;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px var(--s2);
    margin: 0;
    color: var(--text2);
    font-size: var(--fs-sm);
    overflow-wrap: anywhere;
  }

  .state :global(svg) {
    flex: none;
  }

  .state-text {
    flex: 1;
    min-width: 12rem;
  }

  .state.warn {
    color: var(--warn);
  }

  .ai-note {
    display: flex;
    flex: none;
    align-items: flex-start;
    gap: 10px;
    padding: 10px 12px;
    border-radius: var(--r-md);
    background: var(--tint);
    color: var(--text);
    font-size: var(--fs-md);
  }

  .ai-note :global(svg) {
    flex: none;
    margin-top: 2px;
    color: var(--accent);
  }

  .ai-note p {
    flex: 1;
    margin: 0;
  }

  .editor {
    flex: 1;
    min-height: 12rem;
  }

  .problem {
    display: flex;
    flex: none;
    align-items: center;
    gap: 6px;
    margin: -4px 0 0;
    min-height: 1rem;
    font-size: var(--fs-sm);
    color: var(--danger);
    overflow-wrap: anywhere;
  }

  .problem:empty {
    display: none;
  }

  .name-problem {
    margin: -8px 0 0;
  }

  .bar {
    display: flex;
    flex: none;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s2);
  }

  .status {
    flex: 1;
    min-width: 10rem;
    color: var(--muted);
    font-size: var(--fs-sm);
  }

  .side {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    overflow-y: auto;
    padding-bottom: var(--toast-room);
  }

  .with-reference .side {
    padding-bottom: 0;
  }

  .strip {
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--s2);
    margin: 0;
    padding: 8px var(--s3) 8px var(--s4);
    border-bottom: 1px solid var(--line);
    background: var(--side);
    color: var(--text2);
    font-size: var(--fs-sm);
  }

  .strip span {
    flex: 1;
  }

  .blank {
    padding: 14px var(--s4);
  }

  .blank p {
    margin: 0;
  }

  .blank-title {
    display: flex;
    align-items: center;
    gap: var(--s2);
    color: var(--muted);
  }

  .blank-title strong {
    color: var(--text);
    font-weight: 650;
  }

  .blank-facts {
    padding-left: 24px;
    color: var(--muted);
    font-size: var(--fs-sm);
  }

  .blank-text {
    margin-top: 40px !important;
    color: var(--text2);
  }

  .note {
    margin: 0;
    color: var(--muted);
  }

  @media (width < 1100px) {
    .rule {
      display: flex;
      flex-direction: column;
      overflow-y: auto;
    }

    .center {
      flex: none;
      padding-bottom: 14px;
      overflow: visible;
      border-right: none;
      border-bottom: 1px solid var(--line);
    }

    .editor {
      flex: none;
      min-height: 6rem;
    }

    .side {
      flex: none;
      overflow: visible;
    }
  }

  @media (width < 480px) {
    .bar {
      justify-content: flex-end;
    }

    .status {
      flex-basis: 100%;
    }

    .bar :global(kbd) {
      display: none;
    }
  }
</style>
