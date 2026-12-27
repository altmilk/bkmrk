import type { Id, RulePermission } from "@bkmrk/core";
import { WorkerSandbox, type HostFetch } from "@bkmrk/rules";
import { openStore, type IndexedDbStore } from "@bkmrk/storage";
import wasmUrl from "@jitl/quickjs-wasmfile-release-sync/wasm?url";
import inc53 from "../../../packages/rules/hostile/inc53.js?raw";
import archiveUnread from "../../../packages/rules/src/recipes/archive-unread.js?raw";
import { afterEach, beforeAll, expect, test } from "vitest";
import type { RuleOutcome, Tested } from "./protocol.ts";
import { ruleDigest } from "./rule-records.ts";
import { NO_CONSENT } from "./data-consent.ts";
import type { RuleRunner } from "./rule-runner.ts";
import { SUGGEST_RUN_LIMIT } from "@bkmrk/rules";
import { applyRule, AUTOMATIC_REMOVE_LIMIT, dryRun, runRule, suggestUpTo, type RunControl, type SuggestTags } from "./rules.ts";

let runner: RuleRunner;
let consented = true;
const workers = { started: 0, ended: 0, results: 0 };
let hostFetch: HostFetch = () => Promise.reject(new Error("no request expected"));
const opened: { store: IndexedDbStore; name: string }[] = [];

beforeAll(async () => {
  const wasm = await WebAssembly.compile(await (await fetch(wasmUrl)).arrayBuffer());
  const sandbox = new WorkerSandbox({
    spawn: (events) => {
      const worker = new Worker(new URL("./rule-worker.ts", import.meta.url), { type: "module" });
      workers.started++;
      worker.addEventListener("message", (event) => {
        if ((event.data as { type?: unknown } | null)?.type === "result") workers.results++;
        events.message(event.data);
      });
      worker.addEventListener("error", (event) => {
        event.preventDefault();
        events.error(event.message || "the worker failed");
      });
      return {
        postMessage: (message, transfer) => worker.postMessage(message, transfer ?? []),
        terminate: () => {
          workers.ended++;
          worker.terminate();
        },
      };
    },
    wasm: async () => wasm,
  });
  runner = {
    refusal: async (permissions) => (consented || !permissions.includes("network") ? undefined : NO_CONSENT),
    open: (rule) => {
      const session = sandbox.open(rule.source, { permissions: rule.permissions, fetch: (request, options) => hostFetch(request, options) });
      return { run: (views, options) => session.run(views, options), close: () => session.close() };
    },
  };
});

afterEach(async () => {
  consented = true;
  hostFetch = () => Promise.reject(new Error("no request expected"));
  for (const { store, name } of opened.splice(0)) {
    store.close();
    await new Promise((resolve) => (indexedDB.deleteDatabase(name).onsuccess = resolve));
  }
});

async function seeded(count: number): Promise<{ store: IndexedDbStore; ids: Id[] }> {
  const name = `bkmrk-rules-test-${crypto.randomUUID()}`;
  const store = await openStore(name);
  opened.push({ store, name });
  const ids = Array.from({ length: count }, () => store.newId());
  await store.apply(
    ids.map((id, i) => ({ kind: "bookmark", type: "create", id, set: { address: `https://example.com/${i}`, title: `${i}` }, add: { tags: [] } })),
    { actor: { type: "user" } },
  );
  return { store, ids };
}

const open = (): RunControl => ({ signal: new AbortController().signal });

const slow = (ms: number) => `export default () => { const end = Date.now() + ${ms}; while (Date.now() < end) {} return { addTags: ["slow"] }; }`;

async function tested(store: IndexedDbStore, rule: Id): Promise<Tested> {
  const stored = await store.get("rule", rule);
  return { digest: await ruleDigest(stored?.code ?? "", (stored?.permissions ?? []) as RulePermission[]), token: (await store.logPosition()) ?? "" };
}

async function createRule(store: IndexedDbStore, code: string, permissions: RulePermission[] = []): Promise<Id> {
  const id = store.newId();
  await store.apply([{ kind: "rule", type: "create", id, set: { name: "Rule", code, trigger: { type: "manual" }, enabled: true }, add: { permissions } }], { actor: { type: "user" } });
  return id;
}

test("a dry run's pages skip what the apply skips when the rule sets one new address on every bookmark", async () => {
  const { store, ids } = await seeded(120);
  // About 100,000 characters per outcome, so DRY_RUN_REPLY_LENGTH fits fewer than 120.
  const source = 'export default () => ({ address: "https://same.example.com/", notes: "n".repeat(99000) })';
  const outcomes: RuleOutcome[] = [];
  const firsts: RuleOutcome[] = [];
  let claimed: string[] | undefined;
  for (let start = 0; start < ids.length; ) {
    const reply = await dryRun(store, runner, { source, ids: ids.slice(start), ...(claimed && { claimed }) }, [], open());
    firsts.push(reply.results[0] as RuleOutcome);
    outcomes.push(...reply.results);
    if (reply.next === undefined) break;
    start += reply.next;
    claimed = reply.claimed;
  }
  expect(firsts.length).toBeGreaterThan(1);
  expect(outcomes.map((outcome) => outcome.id)).toEqual(ids);
  const skipped = outcomes.filter((outcome) => outcome.status === "ran" && outcome.skipped === "address-taken");
  expect(firsts.slice(1).every((outcome) => outcome.status === "ran" && outcome.skipped === "address-taken")).toBe(true);
  expect(skipped).toHaveLength(119);

  const rule = await createRule(store, source);
  const applied = await applyRule(store, runner, { type: "ruleApply", rule, ids, tested: await tested(store, rule) }, open());
  expect(applied.result).toMatchObject({ status: "applied", totals: { changed: 120, skipped: 119 } });
  expect((await store.get("bookmark", ids[0] as Id))?.address).toBe("https://same.example.com/");
}, 120_000);

test("an apply canceled while its rule runs stops at once and writes nothing", async () => {
  const { store, ids } = await seeded(50);
  const rule = await createRule(store, slow(100));
  const before = (await store.log()).length;
  const controller = new AbortController();
  const ended = workers.ended;
  const tests = await tested(store, rule);
  const results = workers.results;
  const applied = applyRule(store, runner, { type: "ruleApply", rule, ids, tested: tests }, { signal: controller.signal });
  await expect.poll(() => workers.results - results, { timeout: 30_000, interval: 10 }).toBeGreaterThan(0);
  controller.abort({ reason: "canceled", message: "The run was canceled" });
  const canceled = workers.results;
  const { result } = await applied;
  expect(result).toEqual({ status: "stopped", reason: "canceled", message: "The run was canceled" });
  // A stop between chunks would wait for the rest of the first 25 bookmarks. One result may have been on its way.
  expect(workers.results - canceled).toBeLessThanOrEqual(1);
  expect((await store.log()).length).toBe(before);
  expect(workers.ended).toBeGreaterThan(ended);
}, 60_000);

test("a dry run and an apply stop when their time budget runs out, and the apply writes nothing", async () => {
  const { store, ids } = await seeded(30);
  const before = (await store.log()).length;
  // Each run takes at least 100 ms, so 800 ms hold 8 runs, and one more result may be on its way.
  let results = workers.results;
  const dry = await dryRun(store, runner, { source: slow(100), ids }, [], { ...open(), budgetMs: 800 });
  expect(dry.stopped?.reason).toBe("budget");
  expect(dry.results.length).toBeLessThan(ids.length);
  expect(dry.next).toBe(dry.results.length);
  expect(workers.results - results).toBeLessThanOrEqual(9);
  const rule = await createRule(store, slow(100));
  results = workers.results;
  const { result } = await applyRule(store, runner, { type: "ruleApply", rule, ids, tested: await tested(store, rule) }, { ...open(), budgetMs: 800 });
  expect(result).toMatchObject({ status: "stopped", reason: "budget" });
  expect(workers.results - results).toBeLessThanOrEqual(9);
  expect((await store.log()).length).toBe(before + 1);
}, 60_000);

test("a rule that hangs on every one of 200 bookmarks stops after three timeouts in a row", async () => {
  const { store, ids } = await seeded(200);
  const before = (await store.log()).length;
  let started = workers.started;
  const dry = await dryRun(store, runner, { source: inc53, ids }, [], open());
  expect(dry.stopped?.reason).toBe("timeouts");
  expect(dry.results.map((outcome) => outcome.status === "ran" && !outcome.result.ok && outcome.result.error.kind)).toEqual(["timeout", "timeout", "timeout"]);
  expect(dry.next).toBe(3);
  expect(workers.started - started).toBe(3);
  const rule = await createRule(store, inc53);
  started = workers.started;
  const { result } = await applyRule(store, runner, { type: "ruleApply", rule, ids, tested: await tested(store, rule) }, open());
  expect(result).toMatchObject({ status: "stopped", reason: "timeouts" });
  expect(workers.started - started).toBe(3);
  expect((await store.log()).length).toBe(before + 1);
}, 120_000);

test("a run of a rule that reads suggestedTags says why its bookmarks got none: too many bookmarks, the index building, or a failed read", async () => {
  const { store, ids } = await seeded(3);
  const code = `export default (bookmark) => ({ addTags: bookmark.suggestedTags.length > 0 ? ["suggested"] : ["none"] })`;
  const answering = (building: boolean): SuggestTags => async (asked) => ({ suggested: building ? new Map() : new Map(asked.map((id) => [id, [{ tag: "baking", score: 0.9 }]])), building });
  const failing: SuggestTags = () => Promise.reject(new Error("the engine stopped"));
  const control = (suggest: SuggestTags, count = ids.length): RunControl => ({ ...open(), ...suggestUpTo(suggest, count) });
  expect((await dryRun(store, runner, { source: code, ids }, [], control(answering(false)))).suggestNote).toBeUndefined();
  expect((await dryRun(store, runner, { source: code, ids }, [], control(answering(false), SUGGEST_RUN_LIMIT + 1))).suggestNote).toBe("limit");
  expect((await dryRun(store, runner, { source: code, ids }, [], control(answering(true)))).suggestNote).toBe("building");
  expect((await dryRun(store, runner, { source: code, ids }, [], control(failing))).suggestNote).toBe("failed");
  expect((await dryRun(store, runner, { source: "export default () => undefined", ids }, [], control(failing, SUGGEST_RUN_LIMIT + 1))).suggestNote).toBeUndefined();
  const rule = (await store.get("rule", await createRule(store, code))) as never;
  expect(await runRule(store, runner, rule, ids, control(answering(true)), { group: store.newId() })).toMatchObject({ status: "applied", suggestNote: "building" });
}, 60_000);

test("a one-bookmark dry run finishes while a long apply of another rule holds its run slot", async () => {
  const { store, ids } = await seeded(100);
  const controller = new AbortController();
  let requested!: () => void;
  const waiting = new Promise<void>((resolve) => (requested = resolve));
  hostFetch = (_request, { signal }) => {
    requested();
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
  };
  const rule = await createRule(store, "export default async () => { await fetch('https://held.example.com/'); return { addTags: ['slow'] }; }", ["network"]);
  let longDone = false;
  const long = applyRule(store, runner, { type: "ruleApply", rule, ids, tested: await tested(store, rule) }, { signal: controller.signal }).finally(() => (longDone = true));
  await waiting;
  const short = await dryRun(store, runner, { source: "export default () => ({ addTags: ['quick'] })", ids: ids.slice(0, 1) }, [], open());
  expect(longDone).toBe(false);
  expect(short.results).toMatchObject([{ status: "ran", result: { ok: true, changes: { addTags: ["quick"] } } }]);
  controller.abort({ reason: "canceled", message: "The run was canceled" });
  expect((await long).result).toMatchObject({ status: "stopped", reason: "canceled" });
}, 60_000);

test("without consent, a rule with network access doesn't run, and one that loses it partway changes nothing", async () => {
  const { store, ids } = await seeded(60);
  const requests: string[] = [];
  hostFetch = async (request) => {
    requests.push(request.url);
    // The host refuses the requests that follow, and the rule reads that as a dead page.
    if (!consented) throw new Error("refused");
    if (requests.length === 3) consented = false;
    return { status: 200, statusText: "OK", url: request.url, redirected: false, headers: [], body: "" };
  };
  const code = "export default async () => { try { await fetch('https://api.example.com/'); } catch { return { addTags: ['dead'] }; } }";
  const rule = await createRule(store, code, ["network"]);
  const run = async () => runRule(store, runner, (await store.get("rule", rule)) as never, ids, open(), { group: store.newId() });
  const dead = async () => (await Promise.all(ids.map((id) => store.get("bookmark", id)))).filter((bookmark) => bookmark?.tags.includes("dead")).length;

  expect(await run()).toMatchObject({ status: "stopped", reason: "consent" });
  expect(requests.length).toBeGreaterThan(3);
  expect(await dead()).toBe(0);

  requests.length = 0;
  expect(await run()).toEqual({ status: "stopped", ...NO_CONSENT });
  expect(await dryRun(store, runner, { source: code, ids }, ["network"], open())).toMatchObject({ results: [], stopped: NO_CONSENT });
  expect((await applyRule(store, runner, { type: "ruleApply", rule, ids, tested: { digest: await ruleDigest(code, ["network"]), token: (await store.logPosition()) ?? "" } }, open())).result).toEqual({ status: "stopped", ...NO_CONSENT });
  expect(requests).toEqual([]);
  expect((await dryRun(store, runner, { source: "export default () => ({ addTags: ['quick'] })", ids: ids.slice(0, 1) }, [], open())).results).toMatchObject([{ status: "ran", result: { ok: true } }]);
}, 60_000);

test("the archive recipe, run as a scheduled run is, archives 600 old bookmarks past the removal limit in one group that one undo reverts", async () => {
  const name = `bkmrk-rules-test-${crypto.randomUUID()}`;
  const store = await openStore(name);
  opened.push({ store, name });
  const day = 24 * 60 * 60 * 1000;
  const ids = Array.from({ length: 610 }, () => store.newId());
  await store.apply(
    ids.map((id, i) => ({ kind: "bookmark", type: "create", id, createdAt: Date.now() - (i < 600 ? 40 : 10) * day, set: { address: `https://example.com/${i}`, title: `${i}` }, add: { tags: i === 0 ? ["read"] : [] } })),
    { actor: { type: "user" } },
  );
  const rule = store.newId();
  await store.apply([{ kind: "rule", type: "create", id: rule, set: { name: "Archive unread", code: archiveUnread, trigger: { type: "schedule", everyMinutes: 24 * 60, view: { type: "all" } }, enabled: true }, add: { permissions: [] } }], { actor: { type: "user" } });
  const group = store.newId();
  const outcome = await runRule(store, runner, (await store.get("rule", rule)) as never, ids, open(), { group, removeLimit: AUTOMATIC_REMOVE_LIMIT });
  expect(outcome).toMatchObject({ status: "applied", group, totals: { ran: 610, changed: 599, failed: 0 } });
  const archived = async () => (await Promise.all(ids.map((id) => store.get("bookmark", id)))).map((bookmark) => bookmark?.archived);
  expect(await archived()).toEqual(ids.map((_, i) => i > 0 && i < 600));
  expect(await store.undo(group, { actor: { type: "user" }, redo: false })).toMatchObject({ status: "done" });
  expect(await archived()).toEqual(ids.map(() => false));
}, 120_000);

test("an apply reads suggested tags for up to 200 bookmarks and gives every bookmark none over more", async () => {
  const code = `export default (bookmark) => ({ addTags: bookmark.suggestedTags.length > 0 ? ["suggested"] : ["none"] })`;
  const suggest: SuggestTags = async (ids) => ({ suggested: new Map(ids.map((id) => [id, [{ tag: "baking", score: 0.9 }]])), building: false });
  for (const [count, tag] of [
    [SUGGEST_RUN_LIMIT, "suggested"],
    [SUGGEST_RUN_LIMIT + 1, "none"],
  ] as const) {
    const { store, ids } = await seeded(count);
    const rule = await createRule(store, code);
    const applied = await applyRule(store, runner, { type: "ruleApply", rule, ids, tested: await tested(store, rule) }, { ...open(), suggest });
    expect(applied.result).toMatchObject({ status: "applied", totals: { changed: count } });
    expect((await store.get("bookmark", ids[count - 1] as Id))?.tags).toEqual([tag]);
  }
}, 120_000);
