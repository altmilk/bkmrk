import type { Bookmark, Collection, LogEntry, Rule } from "@bkmrk/core";
import type { RunResult } from "@bkmrk/rules";
import type { BrowserContext, Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { testView } from "../../../packages/rules/src/test-helpers.ts";
import type { RuleOutcome } from "../lib/protocol.ts";
import { Cdp, type ChromeApi, expect, LOCAL_HOSTS, RULE_HOST, test, textSaved } from "./fixtures.ts";
import { seedLibrary } from "./library.ts";
import { scaleBy, slowdown } from "./yardstick.ts";

declare const chrome: ChromeApi;

const PLAN_RULE = `export default function (bookmark) {
  if (bookmark.host === "github.com") {
    return { addTags: ["code"], collection: "Repos" };
  }
  if (bookmark.text.length > 12000) {
    return { addTags: ["longread"] };
  }
}`;

const LOOP_RULE = "export default () => { for (;;) {} }";

function hostile(name: string): string {
  return readFileSync(new URL(`../../../packages/rules/hostile/${name}.js`, import.meta.url), "utf8");
}

const PLANTED = "({ ok: true, changes: { text: 'planted' }, logs: [], logsTruncated: false, stats: { cpuMs: 0, wallMs: 0, memoryBytes: 0, fetches: 0 } })";

/** Makes the sandboxed page answer each run at once with planted results, as a compromised one could. */
const ANSWER_PLANTED = `window.addEventListener("message", (event) => {
  if (event.data?.type !== "run") return;
  const results = event.data.request.views.map(() => ${PLANTED});
  window.parent.postMessage({ type: "results", id: event.data.id, run: { results } }, location.protocol + "//" + location.host);
}); undefined`;

type WithStore = <A, R>(body: (store: import("@bkmrk/storage").IndexedDbStore, arg: A, bundle: typeof import("./store-bundle.ts")) => Promise<R>, arg: A) => Promise<R>;

function seed(withStore: WithStore, addresses: string[]): Promise<string[]> {
  return withStore(async (store, addresses) => {
    const ids = addresses.map(() => store.newId());
    await store.apply(
      addresses.map((address, i) => ({
        kind: "bookmark" as const,
        type: "create" as const,
        id: ids[i] as never,
        createdAt: Date.now(),
        set: { address, title: address, text: "", notes: "" },
        add: { tags: [] },
      })),
      { actor: { type: "user" } },
    );
    return ids;
  }, addresses);
}

function snapshot(withStore: WithStore): Promise<{ bookmarks: Bookmark[]; collections: Collection[]; rules: Rule[]; log: LogEntry[] }> {
  return withStore(
    async (store) => ({
      bookmarks: await store.db.bookmarks.toArray(),
      collections: await store.db.collections.toArray(),
      rules: await store.db.rules.toArray(),
      log: await store.log(),
    }),
    null,
  );
}

async function send<T>(page: Page, message: unknown): Promise<T> {
  const reply = (await page.evaluate((message) => chrome.runtime.sendMessage(message), message)) as { ok: boolean; result?: T; error?: string };
  if (!reply.ok) throw new Error(`${(message as { type: string }).type} failed: ${reply.error}`);
  return reply.result as T;
}

async function applying(page: Page, rule: string, ids: string[], job?: string): Promise<{ type: "ruleApply"; rule: string; ids: string[]; tested: { digest: string; token: string }; job?: string }> {
  const { rule: stored } = await send<{ rule: { digest: string } | null }>(page, { type: "rule", id: rule });
  const { token } = await send<{ token: string }>(page, { type: "ruleScope", view: { type: "all" } });
  return { type: "ruleApply", rule, ids, tested: { digest: stored?.digest ?? "", token }, ...(job !== undefined && { job }) };
}

function dryRun(page: Page, source: string, ids: string[], permissions: string[] = []): Promise<RuleOutcome[]> {
  return send<{ results: RuleOutcome[] }>(page, { type: "ruleDryRun", source, permissions, ids }).then(({ results }) => results);
}

function resultOf(outcome: RuleOutcome | undefined): RunResult {
  if (outcome?.status !== "ran") throw new Error(`expected a run, got ${JSON.stringify(outcome)}`);
  return outcome.result;
}

function evaluateIn(cdp: Cdp, sessionId: string): (expression: string) => Promise<unknown> {
  return async (expression) => {
    const evaluated = (await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId)) as {
      result: { value: unknown };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    };
    if (evaluated.exceptionDetails) throw new Error(evaluated.exceptionDetails.exception?.description ?? evaluated.exceptionDetails.text ?? "evaluation failed");
    return evaluated.result.value;
  };
}

async function attachTarget(cdp: Cdp, extensionId: string, page: "offscreen.html" | "sandbox.html"): Promise<{ sessionId: string; evaluate: (expression: string) => Promise<unknown> }> {
  const { targetInfos } = (await cdp.send("Target.getTargets")) as { targetInfos: { targetId: string; url: string }[] };
  const target = targetInfos.find((info) => info.url === `chrome-extension://${extensionId}/${page}`);
  if (target === undefined) throw new Error(`the extension has no ${page}`);
  const { sessionId } = (await cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: true })) as { sessionId: string };
  return { sessionId, evaluate: evaluateIn(cdp, sessionId) };
}

async function attach(cdp: Cdp, extensionId: string, page: "offscreen.html" | "sandbox.html"): Promise<(expression: string) => Promise<unknown>> {
  return (await attachTarget(cdp, extensionId, page)).evaluate;
}

interface Workers {
  started: ((expression: string) => Promise<unknown>)[];
  ended(): number;
  failures: unknown[];
}

/**
 * Each new worker waits before its script runs until `onStart` has run in it,
 * so `onStart` can change the worker first, as rule code that escaped QuickJS could.
 */
async function watchWorkers(cdp: Cdp, extensionId: string, onStart: (index: number, evaluate: (expression: string) => Promise<unknown>) => Promise<unknown> = async () => {}): Promise<Workers> {
  const sandbox = await attachTarget(cdp, extensionId, "sandbox.html");
  const sessions: string[] = [];
  const started: Workers["started"] = [];
  const ended = new Set<string>();
  const failures: unknown[] = [];
  cdp.on((method, params, sessionId) => {
    if (sessionId !== sandbox.sessionId) return;
    if (method === "Target.attachedToTarget" && (params.targetInfo as { type: string }).type === "worker") {
      const child = params.sessionId as string;
      const evaluate = evaluateIn(cdp, child);
      sessions.push(child);
      const index = started.push(evaluate) - 1;
      void onStart(index, evaluate)
        .catch((error: unknown) => failures.push(error))
        .finally(() => cdp.send("Runtime.runIfWaitingForDebugger", {}, child).catch(() => {}));
    } else if (method === "Target.detachedFromTarget") {
      ended.add(params.sessionId as string);
    }
  });
  await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sandbox.sessionId);
  return { started, ended: () => sessions.filter((session) => ended.has(session)).length, failures };
}

/**
 * Holds the sandboxed page's results until `releaseResults()`, so the
 * background keeps the run open. The document's own listener sees each message
 * first and drops it, because the frame's `contentWindow` isn't the message's
 * source while it dispatches.
 */
const HOLD_RESULTS = `{
  const frame = document.querySelector("iframe");
  const sandbox = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "contentWindow").get.call(frame);
  const held = [];
  let holding = true;
  Object.defineProperty(frame, "contentWindow", { configurable: true, get: () => (holding && window.event?.data?.type === "results" ? null : sandbox) });
  window.addEventListener("message", (event) => {
    if (holding && event.source === sandbox && event.data?.type === "results") held.push(event.data);
  });
  globalThis.releaseResults = () => {
    holding = false;
    for (const data of held.splice(0)) window.dispatchEvent(new MessageEvent("message", { data, origin: "null", source: sandbox }));
  };
}`;

/**
 * Sends rule requests from the offscreen document, as a compromised one could,
 * while the background runs a rule with `permissions` on one bookmark.
 */
async function forgeRuleFetches(
  { cdp, extensionId, page, withStore }: { cdp: Cdp; extensionId: string; page: Page; withStore: WithStore },
  { url, count, permissions }: { url: string; count: number; permissions: string[] },
): Promise<unknown[]> {
  const ids = await seed(withStore, ["https://github.com/a/b"]);
  expect(resultOf((await dryRun(page, PLAN_RULE, ids))[0]).ok).toBe(true);
  const offscreen = await attach(cdp, extensionId, "offscreen.html");
  await offscreen(HOLD_RESULTS);
  await offscreen(`globalThis.forged = new Promise((resolve) =>
    chrome.runtime.onMessage.addListener((message) => {
      if (message?.target !== "bkmrk-offscreen" || message.type !== "run") return;
      // The background takes the response length limit from its own record of the run, not from the message.
      const request = { type: "ruleFetch", run: message.run, request: { url: ${JSON.stringify(url)}, method: "GET", headers: [] }, maxLength: 1e9 };
      Promise.all(Array.from({ length: ${count} }, () => chrome.runtime.sendMessage(request))).then(resolve);
    }),
  ); undefined`);
  const ran = dryRun(page, PLAN_RULE, ids, permissions);
  const replies = (await offscreen("globalThis.forged")) as unknown[];
  await offscreen("releaseResults()");
  expect(resultOf((await ran)[0]).ok).toBe(true);
  return replies;
}

/** `url` reaches the server through `RULE_HOST`, which rules may fetch; `local` names 127.0.0.1, which they may not. */
async function startServer(handle?: (request: IncomingMessage, response: ServerResponse) => void): Promise<{ url: string; local: string; port: number; hits: string[]; close(): Promise<void> }> {
  const hits: string[] = [];
  const server = createServer((request: IncomingMessage, response) => {
    hits.push(request.url ?? "");
    if (handle !== undefined) handle(request, response);
    else response.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" }).end(JSON.stringify({ path: request.url, words: 900 }));
  });
  server.on("upgrade", (request, socket) => {
    hits.push(request.url ?? "");
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${RULE_HOST}:${port}`,
    local: `http://127.0.0.1:${port}`,
    port,
    hits,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

test("a dry run returns each bookmark's proposal and writes nothing", async ({ extensionPage, withStore }) => {
  const ids = await seed(withStore, ["https://github.com/sveltejs/svelte", "https://example.com/"]);
  const before = await snapshot(withStore);
  const outcomes = await dryRun(extensionPage, PLAN_RULE, [...ids, "01000000-0000-7000-8000-000000000000"]);
  expect(outcomes.map((outcome) => (outcome.status === "ran" ? outcome.result : outcome.status))).toEqual([
    expect.objectContaining({ ok: true, changes: { addTags: ["code"], addCollections: [["Repos"]] } }),
    expect.objectContaining({ ok: true, changes: {} }),
    "missing",
  ]);
  expect(await snapshot(withStore)).toEqual(before);
});

test("applying a rule tags and files bookmarks as the rule in one group, and undoing that group restores them", async ({ extensionPage, withStore }) => {
  const [repo, other] = await seed(withStore, ["https://github.com/sveltejs/svelte", "https://example.com/"]);
  const { id: rule } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name: "Repos", code: PLAN_RULE, permissions: [] });
  const before = await snapshot(withStore);

  const applied = await send<{ status: string; group: string; entries: number }>(extensionPage, await applying(extensionPage, rule, [repo, other] as string[]));
  expect(applied.status).toBe("applied");
  const after = await snapshot(withStore);
  const written = after.log.slice(before.log.length);
  expect(applied.entries).toBe(2);
  expect(written).toHaveLength(2);
  for (const entry of written) {
    expect(entry.actor).toEqual({ type: "rule", rule });
    expect(entry.group).toBe(applied.group);
  }
  const repos = after.collections.find((collection) => collection.name === "Repos");
  expect(repos).toBeDefined();
  const stored = after.bookmarks.find((bookmark) => bookmark.id === repo);
  expect(stored?.tags).toEqual(["code"]);
  expect(stored?.collections).toEqual([repos?.id]);
  expect(after.bookmarks.find((bookmark) => bookmark.id === other)).toEqual(before.bookmarks.find((bookmark) => bookmark.id === other));

  await withStore(
    async (store, group, { inverseGroup }) => {
      const undo = inverseGroup(await store.group(group as never));
      if (undo === undefined) throw new Error("the group has an entry without an inverse");
      await store.apply(undo, { actor: { type: "user" } });
    },
    applied.group,
  );
  const undone = await snapshot(withStore);
  expect(undone.bookmarks.find((bookmark) => bookmark.id === repo)).toMatchObject({ tags: [], collections: [] });
  expect(undone.collections.find((collection) => collection.id === repos?.id)?.deleted).toBe(true);
});

async function bookmarkState(withStore: WithStore): Promise<Record<string, unknown>> {
  const { bookmarks } = await snapshot(withStore);
  return Object.fromEntries(bookmarks.map(({ id, address, title, notes, tags, collections, archived, deleted }) => [id, { address, title, notes, tags, collections, archived, deleted }]));
}

const SORT_RULE = `export default (b) => {
  if (b.hostname === "github.com") {
    return { title: b.title + " (repo)", addTags: ["code"], removeTags: ["Old"], collection: "Repos", removeCollections: ["inbox"] };
  }
  return { archived: true, collection: ["Later", "Soon"] };
}`;

test("an apply is one group the History view names with the rule; undoing it there, and redoing and undoing it by request, restore every bookmark", async ({
  extensionPage,
  openManager,
  withStore,
}) => {
  const { collections } = await seedLibrary(withStore, {
    collections: [{ name: "repos" }, { name: "Inbox" }],
    bookmarks: [
      { address: "https://github.com/a/one", title: "One", tags: ["old", "keep"], collections: ["Inbox"], age: 3 },
      { address: "https://github.com/a/two", title: "Two", age: 2 },
      { address: "https://example.com/three", title: "Three", age: 1 },
    ],
  });
  const { id: rule } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name: "Sorter", code: SORT_RULE, permissions: [] });
  const ids = (await snapshot(withStore)).bookmarks.map((bookmark) => bookmark.id);
  const before = await bookmarkState(withStore);
  const manager = await openManager();
  const titles = () => manager.getByRole("row").locator(".title").allTextContents();
  await expect.poll(async () => (await titles()).sort()).toEqual(["One", "Three", "Two"]);

  const applied = await send<{ status: string; group: string; entries: number; done?: { group: string; action: unknown } }>(extensionPage, await applying(extensionPage, rule, ids));
  expect(applied).toMatchObject({ status: "applied", entries: 5, done: { group: applied.group } });
  await expect.poll(async () => (await titles()).sort()).toEqual(["One (repo)", "Two (repo)"]);
  const after = await snapshot(withStore);
  const ruled = await bookmarkState(withStore);
  const later = after.collections.find((collection) => collection.name === "Later");
  const soon = after.collections.find((collection) => collection.name === "Soon");
  expect(after.collections.map((collection) => collection.name).sort()).toEqual(["Inbox", "Later", "Soon", "repos"]);
  expect(soon?.parent).toBe(later?.id);
  expect(after.bookmarks.map(({ title, tags, collections, archived }) => ({ title, tags, collections, archived }))).toEqual([
    { title: "One (repo)", tags: ["code", "keep"], collections: [collections["repos"]], archived: false },
    { title: "Two (repo)", tags: ["code"], collections: [collections["repos"]], archived: false },
    { title: "Three", tags: [], collections: [soon?.id], archived: true },
  ]);
  expect(await withStore((store, group) => store.groupInfo(group as never), applied.group)).toMatchObject({
    id: applied.group,
    actor: { type: "rule", rule },
    entries: 5,
    depth: 0,
    undoable: true,
  });

  await manager.goto(`${manager.url().split("?")[0]}?view=history`);
  const newest = manager.getByRole("list", { name: "Changes, newest first" }).locator(":scope > li").first();
  await expect(newest.locator(".summary")).toHaveText("Changed 5 records.");
  await expect(newest.locator(".meta")).toContainText("Sorter · 5 changes");
  await newest.getByRole("button", { name: "Undo: Changed 5 records." }).click();
  await expect(manager.locator(".toast-text")).toHaveText("Undid: Changed 5 records");
  await expect.poll(() => bookmarkState(withStore)).toEqual(before);
  const undone = await snapshot(withStore);
  expect(undone.collections.filter((collection) => !collection.deleted).map((collection) => collection.name).sort()).toEqual(["Inbox", "repos"]);

  const redone = await send<{ status: string; changes: number; undone: number }>(extensionPage, { type: "undo", group: applied.group, redo: true });
  expect(redone).toMatchObject({ status: "done", redo: true, undone: redone.changes, skipped: [] });
  expect(await bookmarkState(withStore)).toEqual(ruled);
  const undoneAgain = await send<{ status: string; changes: number; undone: number }>(extensionPage, { type: "undo", group: applied.group, redo: false });
  expect(undoneAgain).toMatchObject({ status: "done", redo: false, undone: undoneAgain.changes, skipped: [] });
  expect(await bookmarkState(withStore)).toEqual(before);
  await manager.goto(manager.url().split("?")[0] as string);
  await expect.poll(async () => (await titles()).sort()).toEqual(["One", "Three", "Two"]);
});

test("undoing a rule's apply keeps a field the user edited since and reverts the rest", async ({ extensionPage, withStore }) => {
  const { bookmarks } = await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/", title: "Before", tags: ["kept"] }] });
  const id = bookmarks[0] as string;
  const { id: rule } = await send<{ id: string }>(extensionPage, {
    type: "ruleCreate",
    name: "Retitle",
    code: 'export default () => ({ title: "By the rule", addTags: ["ruled"], removeTags: ["kept"], archived: true })',
    permissions: [],
  });
  const applied = await send<{ group: string }>(extensionPage, await applying(extensionPage, rule, [id]));
  await withStore((store, id) => store.apply([{ kind: "bookmark", type: "update", id: id as never, set: { title: "By the user" } }], { actor: { type: "user" } }), id);

  expect(await send(extensionPage, { type: "undo", group: applied.group, redo: false })).toMatchObject({ status: "done", changes: 1, undone: 0, skipped: [["changed", 1]] });
  expect((await bookmarkState(withStore))[id]).toMatchObject({ title: "By the user", tags: ["kept"], archived: false });
});

/** JSON keeps the text's line breaks through the title's normalization. */
const TEXT_RULE = "export default (b) => ({ title: JSON.stringify(b.text) })";

async function saveWithText(
  context: BrowserContext,
  openPopup: (page: Page) => Promise<Page>,
  withStore: WithStore,
  address: string,
): Promise<{ id: string; text: string }> {
  const page = await context.newPage();
  await page.goto(address);
  await expect(textSaved(await openPopup(page))).toBeVisible();
  return withStore(
    async (store, address) => {
      const [bookmark] = (await store.bookmarksAt(address)).filter((bookmark) => !bookmark.deleted);
      if (bookmark === undefined) throw new Error(`no live bookmark at ${address}`);
      return { id: bookmark.id as string, text: (await store.text(bookmark.id)) ?? "" };
    },
    address,
  );
}

async function seenText(page: Page, id: string): Promise<unknown> {
  const [outcome] = await dryRun(page, TEXT_RULE, [id]);
  const result = resultOf(outcome);
  if (!result.ok) throw new Error(`the rule failed: ${JSON.stringify(result.error)}`);
  return JSON.parse(result.changes.title ?? "null");
}

test("a rule sees the page text the popup captured, and the empty string after Remove saved text", async ({ context, extensionPage, openManager, openPopup, pageServer, withStore }) => {
  const { id, text } = await saveWithText(context, openPopup, withStore, pageServer.url("capture-plain.html"));
  expect(text).toContain("Teapot");
  expect(await seenText(extensionPage, id)).toBe(text);

  const manager = await openManager();
  await manager.getByRole("row").click();
  const pane = manager.getByRole("region", { name: "Bookmark" });
  await pane.getByRole("button", { name: "Remove saved text" }).click();
  await pane.getByRole("group", { name: "Remove saved text?" }).getByRole("button", { name: "Remove" }).click();
  await expect(pane.getByText("No page text saved")).toBeVisible();
  expect(await seenText(extensionPage, id)).toBe("");
});

test("a rule's remove keeps the page text for 30 days: undoing the apply restores the bookmark with it, and after the text expires a restore brings the bookmark back without it", async ({
  context,
  extensionPage,
  openPopup,
  pageServer,
  serviceWorker,
  withStore,
}) => {
  const { id, text } = await saveWithText(context, openPopup, withStore, pageServer.url("capture-plain.html"));
  const { id: rule } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name: "Remover", code: "export default () => ({ remove: true })", permissions: [] });
  const record = () => withStore((store, id) => store.db.bookmarks.get(id as never), id);
  const textOf = () => withStore((store, id) => store.text(id as never), id);

  const applied = await send<{ status: string; group: string }>(extensionPage, await applying(extensionPage, rule, [id]));
  expect(applied.status).toBe("applied");
  const removed = await record();
  const [deletion] = await withStore((store, group) => store.group(group as never), applied.group);
  expect(removed).toMatchObject({ deleted: true, deletedWithText: deletion?.stamp });
  expect(await textOf()).toBe(text);
  expect((await dryRun(extensionPage, TEXT_RULE, [id]))[0]?.status).toBe("missing");

  expect(await send(extensionPage, { type: "undo", group: applied.group, redo: false })).toMatchObject({ status: "done", undone: 1, skipped: [] });
  expect(await record()).toMatchObject({ deleted: false });
  expect((await record())?.deletedWithText).toBeUndefined();
  expect(await textOf()).toBe(text);
  expect(await seenText(extensionPage, id)).toBe(text);

  expect(await send(extensionPage, { type: "undo", group: applied.group, redo: true })).toMatchObject({ status: "done", undone: 1, skipped: [] });
  await serviceWorker.evaluate((days) => {
    const now = Date.now;
    Date.now = () => now() + days * 86_400_000;
  }, 31);
  // A write lets the background erase the text of bookmarks removed 30 days ago.
  await send(extensionPage, { type: "createCollection", name: "After a month", parent: null });
  await expect.poll(textOf).toBe("");
  expect(await send(extensionPage, { type: "undo", group: applied.group, redo: false })).toMatchObject({ status: "done", undone: 1, skipped: [] });
  expect(await record()).toMatchObject({ deleted: false });
  expect(await seenText(extensionPage, id)).toBe("");
});

const READDRESS_RULE = `export default (b) => ({
  "https://example.com/a": { address: "https://example.com/a2#part:~:text=quoted" },
  "https://example.com/c": { address: "https://example.com/b#:~:text=quoted" },
  "https://example.com/d": { address: "https://example.com/d#:~:text=quoted" },
})[b.address]`;

test("a rule's new address loses its fragment directive, and one another bookmark has skips the bookmark", async ({ extensionPage, withStore }) => {
  const [moved, taken, other, same] = await seed(withStore, ["https://example.com/a", "https://example.com/b", "https://example.com/c", "https://example.com/d"]);
  const { id: rule } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name: "Readdress", code: READDRESS_RULE, permissions: [] });
  const ids = [moved, taken, other, same] as string[];
  const outcomes = await dryRun(extensionPage, READDRESS_RULE, ids);
  expect(outcomes.map((outcome) => (outcome.status === "ran" ? outcome.skipped : outcome.status))).toEqual([undefined, undefined, "address-taken", undefined]);

  const applied = await send<{ status: string; entries: number; skipped: unknown[] }>(extensionPage, await applying(extensionPage, rule, ids));
  expect(applied).toMatchObject({ status: "applied", entries: 1, skipped: [{ bookmark: other, reason: "address-taken" }] });
  const addresses = Object.fromEntries((await snapshot(withStore)).bookmarks.map((bookmark) => [bookmark.id, bookmark.address]));
  expect(ids.map((id) => addresses[id])).toEqual(["https://example.com/a2#part", "https://example.com/b", "https://example.com/c", "https://example.com/d"]);
});

test("a looping rule stops at its CPU limit on every bookmark, and the next run works", async ({ extensionPage, serviceWorker, withStore }) => {
  const ids = await seed(withStore, ["https://github.com/a/b", "https://github.com/c/d"]);
  const before = await slowdown(extensionPage, serviceWorker);
  const looped = await dryRun(extensionPage, LOOP_RULE, ids);
  const scale = scaleBy(before, await slowdown(extensionPage, serviceWorker));
  for (const outcome of looped) {
    const result = resultOf(outcome);
    expect(result).toMatchObject({ ok: false, error: { kind: "timeout" } });
    expect(result.stats.cpuMs).toBeGreaterThanOrEqual(200);
    expect(result.stats.cpuMs).toBeLessThan(200 * 5 * scale);
  }
  expect(resultOf((await dryRun(extensionPage, PLAN_RULE, ids))[0])).toMatchObject({ ok: true, changes: { addTags: ["code"] } });
});

test("a rule without the network permission has no fetch, and the server sees no request", async ({ extensionPage, withStore }) => {
  const server = await startServer();
  try {
    const [id] = await seed(withStore, ["https://github.com/a/b"]);
    const source = `export default async () => { await fetch(${JSON.stringify(`${server.url}/denied`)}); }`;
    expect(resultOf((await dryRun(extensionPage, source, [id as string]))[0])).toMatchObject({ ok: false, error: { kind: "permission" } });
    expect(server.hits).toEqual([]);
  } finally {
    await server.close();
  }
});

test("a rule with the network permission fetches through the background", async ({ extensionPage, withStore }) => {
  const server = await startServer();
  try {
    const [id] = await seed(withStore, ["https://github.com/a/b"]);
    const source = `export default async (bookmark) => {
      const response = await fetch(${JSON.stringify(`${server.url}/words`)});
      const { words } = await response.json();
      return { addTags: [response.status + "-" + Math.ceil(words / 225) + "-min"] };
    }`;
    const result = resultOf((await dryRun(extensionPage, source, [id as string], ["network"]))[0]);
    expect(result).toMatchObject({ ok: true, changes: { addTags: ["200-4-min"] }, stats: { fetches: 1 } });
    expect(server.hits).toEqual(["/words"]);
  } finally {
    await server.close();
  }
});

test("the runner works after the service worker restarts, with the offscreen document it left", async ({ extensionId, extensionPage, stopServiceWorker, userDataDir, withStore }) => {
  const ids = await seed(withStore, ["https://github.com/a/b"]);
  expect(resultOf((await dryRun(extensionPage, PLAN_RULE, ids))[0]).ok).toBe(true);
  await stopServiceWorker();
  expect(resultOf((await dryRun(extensionPage, PLAN_RULE, ids))[0]).ok).toBe(true);
  const cdp = await Cdp.connect(userDataDir);
  const { targetInfos } = (await cdp.send("Target.getTargets")) as { targetInfos: { url: string }[] };
  cdp.close();
  expect(targetInfos.filter((target) => target.url === `chrome-extension://${extensionId}/offscreen.html`)).toHaveLength(1);
});

test("the embedded sandboxed page has an opaque origin, no extension API, and no network of its own", async ({ expectError, extensionId, extensionPage, userDataDir, withStore }) => {
  // Chrome reports the blocked request as a CSP violation, twice, and as a failed fetch.
  expectError(/violates the following Content Security Policy directive: "connect-src 'none'"/, 2);
  expectError(/Refused to connect because it violates the document's Content Security Policy/);
  const server = await startServer();
  const cdp = await Cdp.connect(userDataDir);
  try {
    await dryRun(extensionPage, PLAN_RULE, await seed(withStore, ["https://github.com/a/b"]));
    const evaluate = await attach(cdp, extensionId, "sandbox.html");
    // Chrome gives sandboxed pages `chrome` and `browser` objects without the extension API.
    expect(await evaluate("[origin, typeof chrome?.runtime, typeof globalThis.browser?.runtime]")).toEqual(["null", "undefined", "undefined"]);
    expect(await evaluate(`fetch(${JSON.stringify(`${server.url}/escape`)}).then(() => "fetched", (error) => error.name)`)).toBe("TypeError");
    expect(server.hits).toEqual([]);
  } finally {
    cdp.close();
    await server.close();
  }
});

test("the sandboxed page and the workers it starts reach neither the search index's files, the database, nor the engine", async ({ extensionId, extensionPage, userDataDir, withStore }) => {
  const ids = await seed(withStore, ["https://github.com/a/b", "https://example.com/kestrel"]);
  expect(await send<{ matches: number }>(extensionPage, { type: "search", query: "kestrel" })).toMatchObject({ matches: 1 });
  expect(resultOf((await dryRun(extensionPage, PLAN_RULE, ids))[0]).ok).toBe(true);
  expect(await extensionPage.evaluate(async () => (await (await navigator.storage.getDirectory()).getDirectoryHandle("search")).name)).toBe("search");
  const cdp = await Cdp.connect(userDataDir);
  try {
    const evaluate = await attach(cdp, extensionId, "sandbox.html");
    const reach = `(async () => {
      const probe = async (open) => {
        try {
          await open();
          return "opened";
        } catch (error) {
          return error instanceof TypeError ? "unavailable" : error.name;
        }
      };
      return {
        files: await probe(() => navigator.storage.getDirectory()),
        database: await probe(() => new Promise((resolve, reject) => {
          const request = indexedDB.open("bkmrk");
          request.onsuccess = resolve;
          request.onerror = () => reject(request.error);
        })),
      };
    })()`;
    const denied = { files: expect.stringMatching(/^(SecurityError|unavailable)$/), database: expect.stringMatching(/^(SecurityError|unavailable)$/) };
    expect(await evaluate(reach)).toEqual(denied);
    expect(
      await evaluate(`new Promise((resolve) => {
        const worker = new Worker(URL.createObjectURL(new Blob([${JSON.stringify(`(async () => postMessage(await ${reach}))()`)}])));
        worker.onmessage = (event) => resolve(event.data);
      })`),
    ).toEqual(denied);
    expect(await evaluate("(() => { try { return typeof window.parent.document; } catch (error) { return error.name; } })()")).toBe("SecurityError");
    const before = await send<{ timings: { merges: number }; documents: number }>(extensionPage, { type: "searchStats" });
    await evaluate(`["*", location.protocol + "//" + location.host].forEach((target) => {
      window.parent.postMessage({ type: "engine", request: { type: "mergeAll" } }, target);
      window.parent.postMessage({ type: "request", id: 1, request: { type: "mergeAll" } }, target);
    })`);
    await extensionPage.waitForTimeout(500);
    expect(await send(extensionPage, { type: "searchStats" })).toMatchObject({ documents: before.documents, timings: { merges: before.timings.merges } });
    expect(await send<{ matches: number }>(extensionPage, { type: "search", query: "kestrel" })).toMatchObject({ matches: 1 });
  } finally {
    cdp.close();
  }
});

test("searches stay quick while a rule runs over 300 bookmarks in the same offscreen document", async ({ extensionPage, serviceWorker, withStore }) => {
  const ids = await seed(
    withStore,
    Array.from({ length: 300 }, (_, i) => `https://example.com/${i}`),
  );
  const slow = "export default () => { const end = Date.now() + 20; while (Date.now() < end) {} }";
  await send(extensionPage, { type: "search", query: "example" });
  const before = await slowdown(extensionPage, serviceWorker);
  const run = dryRun(extensionPage, slow, ids);
  const times: number[] = [];
  let finished = false;
  void run.finally(() => (finished = true));
  while (!finished) {
    const started = Date.now();
    expect(await send<{ matches: number }>(extensionPage, { type: "search", query: "example" })).toMatchObject({ matches: 300 });
    times.push(Date.now() - started);
  }
  const outcomes = await run;
  expect(outcomes).toHaveLength(300);
  expect(outcomes.every((outcome) => outcome.status === "ran")).toBe(true);
  expect(times.length).toBeGreaterThan(5);
  expect(Math.max(...times)).toBeLessThan(1_000 * scaleBy(before, await slowdown(extensionPage, serviceWorker)));
});

test("the runner creates a new offscreen document after the old one closes itself", async ({ extensionId, extensionPage, userDataDir, withStore }) => {
  const ids = await seed(withStore, ["https://github.com/a/b"]);
  expect(resultOf((await dryRun(extensionPage, PLAN_RULE, ids))[0]).ok).toBe(true);
  const cdp = await Cdp.connect(userDataDir);
  try {
    const offscreen = async () =>
      ((await cdp.send("Target.getTargets")) as { targetInfos: { targetId: string; url: string }[] }).targetInfos.filter(
        (target) => target.url === `chrome-extension://${extensionId}/offscreen.html`,
      );
    const [document] = await offscreen();
    if (document === undefined) throw new Error("the runner left no offscreen document");
    const { sessionId } = (await cdp.send("Target.attachToTarget", { targetId: document.targetId, flatten: true })) as { sessionId: string };
    await cdp.send("Runtime.evaluate", { expression: "window.close()" }, sessionId);
    await expect.poll(async () => (await offscreen()).length).toBe(0);
    expect(resultOf((await dryRun(extensionPage, PLAN_RULE, ids))[0]).ok).toBe(true);
    expect(await offscreen()).toHaveLength(1);
  } finally {
    cdp.close();
  }
});

test("the background refuses a rule request that doesn't come from a run with the network permission", async ({ extensionPage }) => {
  const server = await startServer();
  try {
    const reply = await extensionPage.evaluate(
      (url) => chrome.runtime.sendMessage({ type: "ruleFetch", run: crypto.randomUUID(), request: { url, method: "GET", headers: [] } }),
      `${server.url}/forged`,
    );
    expect(reply).toEqual({ ok: false, error: "this rule doesn't have the network permission" });
    expect(server.hits).toEqual([]);
  } finally {
    await server.close();
  }
});

test("the background rejects results from a sandboxed page that doesn't check them, and writes nothing", async ({ expectError, extensionId, extensionPage, userDataDir, withStore }) => {
  expectError(/ruleApply failed: .*results that aren't valid/);
  const ids = await seed(withStore, ["https://github.com/a/b"]);
  const { id: rule } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name: "Repos", code: PLAN_RULE, permissions: [] });
  expect(resultOf((await dryRun(extensionPage, PLAN_RULE, ids))[0]).ok).toBe(true);
  const cdp = await Cdp.connect(userDataDir);
  try {
    const sandbox = await attach(cdp, extensionId, "sandbox.html");
    await sandbox(ANSWER_PLANTED);
  } finally {
    cdp.close();
  }
  const before = await snapshot(withStore);
  const request = await applying(extensionPage, rule, ids);
  const reply = (await extensionPage.evaluate((request) => chrome.runtime.sendMessage(request), request)) as { ok: boolean; error?: string };
  expect(reply.ok).toBe(false);
  expect(await snapshot(withStore)).toEqual(before);
});

test("the offscreen document rejects results its sandboxed page didn't check", async ({ extensionId, extensionPage, userDataDir, withStore }) => {
  expect(resultOf((await dryRun(extensionPage, PLAN_RULE, await seed(withStore, ["https://github.com/a/b"])))[0]).ok).toBe(true);
  const cdp = await Cdp.connect(userDataDir);
  try {
    await (await attach(cdp, extensionId, "sandbox.html"))(ANSWER_PLANTED);
  } finally {
    cdp.close();
  }
  // The background ignores messages for the offscreen document, so the offscreen document's reply arrives here.
  const reply = await extensionPage.evaluate(
    (view) =>
      chrome.runtime.sendMessage({ target: "bkmrk-offscreen", type: "run", run: crypto.randomUUID(), session: crypto.randomUUID(), request: { source: "export default () => ({})", views: [view], permissions: [] } }),
    testView(),
  );
  expect(reply).toEqual({ ok: false, error: "the sandboxed page sent results that aren't valid" });
});

test("the sandboxed page rejects a result its worker didn't check, and runs the next bookmark in a new worker", async ({ extensionId, extensionPage, userDataDir, withStore }) => {
  const ids = await seed(withStore, ["https://github.com/a/b", "https://github.com/c/d"]);
  expect(resultOf((await dryRun(extensionPage, PLAN_RULE, ids))[0]).ok).toBe(true);
  const cdp = await Cdp.connect(userDataDir);
  try {
    // Code that escaped QuickJS in the first worker plants changes in each result the worker sends.
    const workers = await watchWorkers(cdp, extensionId, async (index, evaluate) => {
      if (index === 0) await evaluate(`{ const post = self.postMessage.bind(self); self.postMessage = (message) => post(message?.type === "result" ? { ...message, result: ${PLANTED} } : message); }`);
    });
    const [planted, next] = (await dryRun(extensionPage, PLAN_RULE, ids)).map(resultOf);
    expect(planted).toMatchObject({ ok: false, error: { kind: "internal", message: "The rule worker sent a result that isn't valid" } });
    expect(next).toMatchObject({ ok: true, changes: { addTags: ["code"] } });
    expect(workers.started).toHaveLength(2);
    expect(workers.failures).toEqual([]);
  } finally {
    cdp.close();
  }
});

test("the offscreen document doesn't pass on a request from a run without the network permission", async ({ extensionId, extensionPage, serviceWorker, userDataDir, withStore }) => {
  const server = await startServer();
  const cdp = await Cdp.connect(userDataDir);
  try {
    const ids = await seed(withStore, ["https://github.com/a/b"]);
    expect(resultOf((await dryRun(extensionPage, PLAN_RULE, ids))[0]).ok).toBe(true);
    const offscreen = await attach(cdp, extensionId, "offscreen.html");
    const sandbox = await attach(cdp, extensionId, "sandbox.html");
    await serviceWorker.evaluate(() => {
      const worker = globalThis as unknown as { ruleFetches: number };
      worker.ruleFetches = 0;
      chrome.runtime.onMessage.addListener((message) => {
        if ((message as { type?: unknown } | null)?.type === "ruleFetch") worker.ruleFetches++;
      });
    });
    await offscreen(HOLD_RESULTS);
    await sandbox(`globalThis.answer = new Promise((resolve) =>
      window.addEventListener("message", (event) => {
        if (event.data?.type === "run") {
          const request = { url: ${JSON.stringify(`${server.url}/relayed`)}, method: "GET", headers: [] };
          window.parent.postMessage({ type: "fetch", id: 1e9, run: event.data.id, request }, location.protocol + "//" + location.host);
        } else if (event.data?.type === "fetched" && event.data.id === 1e9) {
          resolve(event.data.reply);
        }
      }),
    ); undefined`);
    const ran = dryRun(extensionPage, PLAN_RULE, ids);
    expect(await sandbox("globalThis.answer")).toEqual({ ok: false, error: "this rule doesn't have the network permission" });
    await offscreen("releaseResults()");
    expect(resultOf((await ran)[0]).ok).toBe(true);
    expect(await serviceWorker.evaluate(() => (globalThis as unknown as { ruleFetches: number }).ruleFetches)).toBe(0);
    expect(server.hits).toEqual([]);
  } finally {
    cdp.close();
    await server.close();
  }
});

test("the background refuses requests from the offscreen document for a run without the network permission", async ({ extensionId, extensionPage, userDataDir, withStore }) => {
  const server = await startServer();
  const cdp = await Cdp.connect(userDataDir);
  try {
    const replies = await forgeRuleFetches({ cdp, extensionId, page: extensionPage, withStore }, { url: `${server.url}/forged`, count: 1, permissions: [] });
    expect(replies).toEqual([{ ok: false, error: "this rule doesn't have the network permission" }]);
    expect(server.hits).toEqual([]);
  } finally {
    cdp.close();
    await server.close();
  }
});

test("the background stops requests from the offscreen document at the run's request limit", async ({ extensionId, extensionPage, userDataDir, withStore }) => {
  const server = await startServer();
  const cdp = await Cdp.connect(userDataDir);
  try {
    const replies = await forgeRuleFetches({ cdp, extensionId, page: extensionPage, withStore }, { url: `${server.url}/many`, count: 11, permissions: ["network"] });
    expect(replies.filter((reply) => (reply as { ok: boolean }).ok)).toHaveLength(10);
    expect(replies).toContainEqual({ ok: false, error: "the rule made more requests than its limit" });
    expect(server.hits).toHaveLength(10);
  } finally {
    cdp.close();
    await server.close();
  }
});

/** A rule that hangs in a native built-in, where QuickJS's interrupt handler doesn't run, on bookmarks at spin.example. */
const SPIN_RULE = `export default (bookmark) => {
  if (bookmark.host === "spin.example") Array.prototype.includes.call({ length: 2 ** 53 - 1 }, 1);
  return { addTags: ["ran"] };
}`;

/** The host ends a run at its CPU limit plus the margin; this bounds four times that and a worker's start, at the machine's unloaded speed. */
const HARD_LIMIT_BOUND_MS = (200 + 1000) * 4 + 5000;

async function slowestRead<T>(page: Page, ids: string[], body: Promise<T>): Promise<{ value: T; slowestMs: number }> {
  let done = false;
  let slowestMs = 0;
  const reads = (async () => {
    while (!done) {
      const started = performance.now();
      const read = await send<{ bookmarks: unknown[] }>(page, { type: "bookmarks", ids });
      expect(read.bookmarks).toHaveLength(ids.length);
      slowestMs = Math.max(slowestMs, performance.now() - started);
    }
  })();
  try {
    return { value: await body, slowestMs };
  } finally {
    done = true;
    await reads;
  }
}

test("a rule stuck in a native built-in ends as a timeout at its hard limit while the background answers, the next bookmark runs in a new worker, and the next run works", async ({ extensionId, extensionPage, serviceWorker, userDataDir, withStore }) => {
  const ids = await seed(withStore, ["https://github.com/a/b", "https://spin.example/", "https://github.com/c/d"]);
  expect(resultOf((await dryRun(extensionPage, PLAN_RULE, ids))[0]).ok).toBe(true);
  const cdp = await Cdp.connect(userDataDir);
  try {
    const workers = await watchWorkers(cdp, extensionId);
    const before = await slowdown(extensionPage, serviceWorker);
    const started = performance.now();
    const { value: stuck, slowestMs } = await slowestRead(extensionPage, ids, dryRun(extensionPage, hostile("inc53"), ids.slice(0, 1)));
    const elapsed = performance.now() - started;
    const scale = scaleBy(before, await slowdown(extensionPage, serviceWorker));
    expect(elapsed).toBeLessThan(HARD_LIMIT_BOUND_MS * scale);
    expect(resultOf(stuck[0])).toMatchObject({ ok: false, error: { kind: "timeout", message: "The rule ran longer than 200 ms" } });
    expect(slowestMs).toBeLessThan(1000 * scale);
    await expect.poll(workers.ended).toBe(workers.started.length);

    const mixed = (await dryRun(extensionPage, SPIN_RULE, ids)).map(resultOf);
    expect(mixed).toMatchObject([{ ok: true, changes: { addTags: ["ran"] } }, { ok: false, error: { kind: "timeout" } }, { ok: true, changes: { addTags: ["ran"] } }]);
    // One worker for the stuck run, then one for the session's first two bookmarks and one for the third.
    expect(workers.started).toHaveLength(3);
    await expect.poll(workers.ended).toBe(3);
    expect(resultOf((await dryRun(extensionPage, PLAN_RULE, ids))[0])).toMatchObject({ ok: true, changes: { addTags: ["code"] } });
  } finally {
    cdp.close();
  }
});

test("a rule that spins in a native built-in while one of its requests is outstanding ends at its CPU limit", async ({ extensionPage, serviceWorker, withStore }) => {
  const server = await startServer((request, response) => {
    if (request.url !== "/never") response.writeHead(200, { "access-control-allow-origin": "*" }).end("fast");
  });
  try {
    const ids = await seed(withStore, ["https://github.com/a/b"]);
    const rule = `export default async () => { fetch(${JSON.stringify(`${server.url}/never`)}); await fetch(${JSON.stringify(`${server.url}/fast`)}); [].includes.call({ length: 2 ** 53 - 1 }, 1); }`;
    const before = await slowdown(extensionPage, serviceWorker);
    const started = performance.now();
    const result = resultOf((await dryRun(extensionPage, rule, ids, ["network"]))[0]);
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThan(HARD_LIMIT_BOUND_MS * scaleBy(before, await slowdown(extensionPage, serviceWorker)));
    expect(result).toMatchObject({ ok: false, error: { kind: "timeout", message: "The rule ran longer than 200 ms" } });
    expect(server.hits.sort()).toEqual(["/fast", "/never"]);
  } finally {
    await server.close();
  }
});

const slowRule = (ms: number) => `export default () => { const end = Date.now() + ${ms}; while (Date.now() < end) {} return { addTags: ["slow"] }; }`;

async function start(page: Page, name: string, message: unknown): Promise<void> {
  await page.evaluate(
    ([name, message]) => {
      const replies = ((globalThis as unknown as { replies?: Record<string, Promise<unknown>> }).replies ??= {});
      replies[name] = chrome.runtime.sendMessage(message);
    },
    [name, message] as const,
  );
}

function replyOf<T>(page: Page, name: string): Promise<{ ok: boolean; result?: T; error?: string }> {
  return page.evaluate((name) => (globalThis as unknown as { replies: Record<string, Promise<{ ok: boolean; result?: T; error?: string }>> }).replies[name] as Promise<{ ok: boolean; result?: T; error?: string }>, name);
}

async function jobs(page: Page): Promise<string[]> {
  return (await send<{ jobs: string[] }>(page, { type: "ruleJobs" })).jobs;
}

test("a canceled apply stops at once, ends its worker, and writes nothing", async ({ extensionId, extensionPage, serviceWorker, userDataDir, withStore }) => {
  const ids = await seed(withStore, Array.from({ length: 200 }, (_, i) => `https://example.com/${i}`));
  const { id: rule } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name: "Slow", code: slowRule(100), permissions: [] });
  expect(resultOf((await dryRun(extensionPage, PLAN_RULE, ids.slice(0, 1)))[0]).ok).toBe(true);
  const before = await snapshot(withStore);
  const cdp = await Cdp.connect(userDataDir);
  try {
    const workers = await watchWorkers(cdp, extensionId);
    await start(extensionPage, "apply", await applying(extensionPage, rule, ids, "slow-apply"));
    await expect.poll(() => workers.started.length).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const slowed = await slowdown(extensionPage, serviceWorker);
    const canceled = performance.now();
    expect(await send(extensionPage, { type: "ruleCancel", job: "slow-apply" })).toEqual({ canceled: true });
    expect(await replyOf(extensionPage, "apply")).toEqual({ ok: true, result: { status: "stopped", reason: "canceled", message: "The run was canceled" } });
    const elapsed = performance.now() - canceled;
    expect(elapsed).toBeLessThan(2000 * scaleBy(slowed, await slowdown(extensionPage, serviceWorker)));
    await expect.poll(workers.ended, { timeout: 2000 * scaleBy(slowed) }).toBe(workers.started.length);
    expect(await jobs(extensionPage)).toEqual([]);
    expect(await send(extensionPage, { type: "ruleCancel", job: "slow-apply" })).toEqual({ canceled: false });
  } finally {
    cdp.close();
  }
  expect(await snapshot(withStore)).toEqual(before);
});

function ruleEdit(page: Page, edit: { type: "network"; id: string; granted: boolean } | { type: "remove"; id: string }): Promise<unknown> {
  return page.evaluate(
    (edit) =>
      new Promise((resolve) => {
        const port = chrome.runtime.connect({ name: "rule-edit" });
        port.onMessage.addListener((reply: unknown) => {
          port.disconnect();
          resolve(reply);
        });
        port.postMessage({ ...edit, seq: 1 });
      }),
    edit,
  );
}

test("an apply answers changed and writes nothing when the rule's code or a bookmark changed since its test, before it starts or while it runs", async ({ extensionPage, withStore }) => {
  const ids = await seed(withStore, Array.from({ length: 30 }, (_, i) => `https://example.com/${i}`));
  const { id: rule } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name: "Slow", code: slowRule(60), permissions: [] });
  const dry = await send<{ digest: string; permissions: string[] }>(extensionPage, { type: "ruleDryRun", rule, source: slowRule(60), ids: ids.slice(0, 1) });
  const { rule: stored } = await send<{ rule: { digest: string } }>(extensionPage, { type: "rule", id: rule });
  expect(dry).toMatchObject({ permissions: [], digest: stored.digest });
  const setCode = (code: string) => withStore((store, [id, code]) => store.apply([{ kind: "rule", type: "update", id: id as never, set: { code } }], { actor: { type: "user" } }), [rule, code] as const);
  const retitle = (title: string) => withStore((store, [id, title]) => store.apply([{ kind: "bookmark", type: "update", id: id as never, set: { title } }], { actor: { type: "user" } }), [ids[0] as string, title] as const);
  const tagged = async () => (await snapshot(withStore)).bookmarks.filter((bookmark) => bookmark.tags.includes("slow")).length;

  let request = await applying(extensionPage, rule, ids);
  await setCode(`${slowRule(60)} // edited`);
  expect(await send(extensionPage, request)).toEqual({ status: "changed" });

  request = await applying(extensionPage, rule, ids, "code");
  await start(extensionPage, "code", request);
  await expect.poll(() => jobs(extensionPage)).toEqual(["code"]);
  await setCode(slowRule(60));
  expect(await replyOf(extensionPage, "code")).toEqual({ ok: true, result: { status: "changed" } });

  request = await applying(extensionPage, rule, ids);
  await retitle("Changed before");
  expect(await send(extensionPage, request)).toEqual({ status: "changed" });

  request = await applying(extensionPage, rule, ids, "bookmark");
  await start(extensionPage, "bookmark", request);
  await expect.poll(() => jobs(extensionPage)).toEqual(["bookmark"]);
  await retitle("Changed during");
  expect(await replyOf(extensionPage, "bookmark")).toEqual({ ok: true, result: { status: "changed" } });
  expect(await tagged()).toBe(0);

  expect(await send(extensionPage, await applying(extensionPage, rule, ids))).toMatchObject({ status: "applied", totals: { changed: 30 } });
  expect(await tagged()).toBe(30);
});

test("a dry run that names a rule runs with its stored permissions, and a change of them or a delete from the editor's port stops it", async ({ extensionPage, withStore }) => {
  const ids = await seed(withStore, Array.from({ length: 200 }, (_, i) => `https://example.com/${i}`));
  const { id: rule } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name: "Slow", code: slowRule(60), permissions: [] });
  expect(await ruleEdit(extensionPage, { type: "network", id: rule, granted: true })).toMatchObject({ ok: true, result: { status: "saved" } });
  expect(await send(extensionPage, { type: "ruleDryRun", rule, source: slowRule(60), ids: ids.slice(0, 1) })).toMatchObject({ permissions: ["network"] });

  await start(extensionPage, "network", { type: "ruleDryRun", rule, source: slowRule(60), ids, job: "network" });
  await expect.poll(() => jobs(extensionPage)).toEqual(["network"]);
  await ruleEdit(extensionPage, { type: "network", id: rule, granted: false });
  const stopped = await replyOf<{ stopped?: unknown; results: unknown[] }>(extensionPage, "network");
  expect(stopped.result?.stopped).toEqual({ reason: "permissions", message: "The rule's network access changed, so bkmrk stopped it" });
  expect(stopped.result?.results.length).toBeLessThan(ids.length);

  await start(extensionPage, "removed", { type: "ruleDryRun", rule, source: slowRule(60), ids, job: "removed" });
  await expect.poll(() => jobs(extensionPage)).toEqual(["removed"]);
  await ruleEdit(extensionPage, { type: "remove", id: rule });
  expect((await replyOf<{ stopped?: unknown }>(extensionPage, "removed")).result?.stopped).toEqual({ reason: "removed", message: "The rule was deleted, so bkmrk stopped it" });
  expect(await send(extensionPage, { type: "ruleDryRun", rule, source: slowRule(60), ids })).toMatchObject({ results: [], stopped: { reason: "removed" } });
  expect(await send(extensionPage, await applying(extensionPage, rule, ids))).toMatchObject({ status: "stopped", reason: "removed" });
});

test("ruleScope resolves each sidebar view to the bookmarks the search engine lists for it and the sidebar counts", async ({ extensionPage, withStore }) => {
  const { bookmarks, collections } = await seedLibrary(withStore, {
    collections: [{ name: "Projects" }, { name: "Work", parent: "Projects" }, { name: "Deep", parent: "Work" }, { name: "Other" }, { name: "Gone" }],
    bookmarks: [
      { address: "https://example.com/projects", title: "Projects", collections: ["Projects"], tags: ["x"], age: 1 },
      { address: "https://example.com/work", title: "Work", collections: ["Work"], tags: ["x"], age: 2 },
      { address: "https://example.com/deep", title: "Deep", collections: ["Deep"], age: 3 },
      { address: "https://example.com/work-archived", title: "Work archived", collections: ["Work"], tags: ["x"], archived: true, age: 4 },
      { address: "https://example.com/unfiled", title: "Unfiled", tags: ["x", "y"], age: 5 },
      { address: "https://example.com/unfiled-archived", title: "Unfiled archived", archived: true, age: 6 },
      { address: "https://example.com/other", title: "Other", collections: ["Other", "Projects"], age: 7 },
      { address: "https://example.com/gone", title: "In a deleted collection", collections: ["Gone"], tags: ["x"], age: 8 },
      { address: "https://example.com/removed", title: "Removed", collections: ["Projects"], tags: ["x"], age: 9 },
    ],
  });
  await withStore(
    (store, [gone, removed]) =>
      store.apply(
        [
          { kind: "collection", type: "delete", id: gone as never },
          { kind: "bookmark", type: "delete", id: removed as never },
        ],
        { actor: { type: "user" } },
      ),
    [collections["Gone"], bookmarks[8]] as const,
  );
  const counts = await send<{ all: number; unfiled: number; archived: number; collections: [string, number][]; tags: [string, number, number][] }>(extensionPage, { type: "counts" });
  const views: [view: unknown, count: number | undefined][] = [
    [{ type: "all" }, counts.all],
    [{ type: "unfiled" }, counts.unfiled],
    [{ type: "archived" }, counts.archived],
    [{ type: "collection", id: collections["Projects"] }, new Map(counts.collections).get(collections["Projects"] as string)],
    [{ type: "collection", id: collections["Gone"] }, 0],
    [{ type: "tag", tag: "x" }, counts.tags.find(([tag]) => tag === "x")?.[1]],
  ];
  const listed: Record<string, string[]> = {};
  for (const [view, count] of views) {
    const { ids: engine } = await send<{ ids: string[] }>(extensionPage, { type: "search", query: "", view });
    const { ids: scope } = await send<{ ids: string[] }>(extensionPage, { type: "ruleScope", view });
    expect(scope, JSON.stringify(view)).toEqual(engine);
    expect(scope.length, JSON.stringify(view)).toBe(count);
    listed[JSON.stringify(view)] = scope;
  }
  const at = (...indexes: number[]) => indexes.map((index) => bookmarks[index]);
  expect(listed[JSON.stringify({ type: "all" })]).toEqual(at(0, 1, 2, 4, 6, 7));
  expect(listed[JSON.stringify({ type: "unfiled" })]).toEqual(at(4, 7));
  expect(listed[JSON.stringify({ type: "archived" })]).toEqual(at(3, 5));
  expect(listed[JSON.stringify({ type: "collection", id: collections["Projects"] })]).toEqual(at(0, 1, 2, 6));
  expect(listed[JSON.stringify({ type: "tag", tag: "x" })]).toEqual(at(0, 1, 4, 7));
});

test("stopping a rule's run, by cancel, a change of its permissions, or a delete, leaves the offscreen document and the search engine running", async ({ extensionId, extensionPage, userDataDir, withStore }) => {
  const ids = await seed(withStore, Array.from({ length: 200 }, (_, i) => `https://example.com/${i}`));
  const { id: rule } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name: "Slow", code: slowRule(60), permissions: [] });
  expect(await send<{ matches: number }>(extensionPage, { type: "search", query: "example" })).toMatchObject({ matches: 200 });
  const opened = await send<{ status: string; timings: { open?: number } }>(extensionPage, { type: "searchStats" });
  expect(opened.status).toBe("ready");
  const cdp = await Cdp.connect(userDataDir);
  try {
    await (await attach(cdp, extensionId, "offscreen.html"))("globalThis.marked = true");
    const stop = async (job: string, stopIt: () => Promise<unknown>) => {
      await start(extensionPage, job, { type: "ruleDryRun", rule, source: slowRule(60), ids, job });
      await expect.poll(() => jobs(extensionPage)).toEqual([job]);
      await stopIt();
      expect((await replyOf<{ stopped?: unknown }>(extensionPage, job)).result?.stopped).toBeDefined();
    };
    await stop("cancel", () => send(extensionPage, { type: "ruleCancel", job: "cancel" }));
    await stop("network", () => ruleEdit(extensionPage, { type: "network", id: rule, granted: true }));
    await stop("removed", () => ruleEdit(extensionPage, { type: "remove", id: rule }));
    expect(await (await attach(cdp, extensionId, "offscreen.html"))("globalThis.marked === true")).toBe(true);
  } finally {
    cdp.close();
  }
  // A worker started again would have opened the index's files again.
  expect(await send(extensionPage, { type: "searchStats" })).toMatchObject({ status: "ready", timings: { open: opened.timings.open } });
  expect(await send<{ matches: number }>(extensionPage, { type: "search", query: "example" })).toMatchObject({ matches: 200 });
});

test("closing the page that holds an apply's job cancels the apply, which writes nothing", async ({ context, extensionId, extensionPage, serviceWorker, userDataDir, withStore }) => {
  const ids = await seed(withStore, Array.from({ length: 200 }, (_, i) => `https://example.com/${i}`));
  const { id: rule } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name: "Slow", code: slowRule(100), permissions: [] });
  expect(resultOf((await dryRun(extensionPage, PLAN_RULE, ids.slice(0, 1)))[0]).ok).toBe(true);
  const before = await snapshot(withStore);
  const cdp = await Cdp.connect(userDataDir);
  try {
    const workers = await watchWorkers(cdp, extensionId);
    const holder = await context.newPage();
    await holder.goto(`chrome-extension://${extensionId}/icon/16.png`);
    await holder.evaluate(
      (request) => {
        const port = chrome.runtime.connect({ name: "rule-job" });
        port.postMessage({ job: "held-apply" });
        void chrome.runtime.sendMessage(request).catch(() => {});
      },
      await applying(extensionPage, rule, ids, "held-apply"),
    );
    await expect.poll(() => jobs(extensionPage)).toEqual(["held-apply"]);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const slowed = await slowdown(extensionPage, serviceWorker);
    const closed = performance.now();
    await holder.close();
    await expect.poll(() => jobs(extensionPage), { timeout: 2000 * scaleBy(slowed) }).toEqual([]);
    const elapsed = performance.now() - closed;
    expect(elapsed).toBeLessThan(2000 * scaleBy(slowed, await slowdown(extensionPage, serviceWorker)));
    await expect.poll(workers.ended, { timeout: 2000 * scaleBy(slowed) }).toBe(workers.started.length);
  } finally {
    cdp.close();
  }
  expect(await snapshot(withStore)).toEqual(before);
});

test("a rule that hangs on every one of 200 bookmarks stops after three timeouts in a row, and its apply writes nothing", async ({ extensionPage, serviceWorker, withStore }) => {
  const ids = await seed(withStore, Array.from({ length: 200 }, (_, i) => `https://example.com/${i}`));
  const { id: rule } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name: "Hang", code: hostile("inc53"), permissions: [] });
  const before = await snapshot(withStore);
  const bound = async (slowed: number) => 3 * HARD_LIMIT_BOUND_MS * scaleBy(slowed, await slowdown(extensionPage, serviceWorker));
  let slowed = await slowdown(extensionPage, serviceWorker);
  let started = performance.now();
  const dry = await send<{ results: RuleOutcome[]; next?: number; stopped?: { reason: string; message: string } }>(extensionPage, { type: "ruleDryRun", source: hostile("inc53"), permissions: [], ids });
  let elapsed = performance.now() - started;
  expect(elapsed).toBeLessThan(await bound(slowed));
  expect(dry.stopped).toEqual({ reason: "timeouts", message: "The rule timed out on 3 bookmarks in a row, so bkmrk stopped it" });
  expect(dry.results.map((outcome) => {
    const result = resultOf(outcome);
    return result.ok || result.error.kind;
  })).toEqual(["timeout", "timeout", "timeout"]);
  expect(dry.next).toBe(3);
  slowed = await slowdown(extensionPage, serviceWorker);
  started = performance.now();
  expect(await send(extensionPage, await applying(extensionPage, rule, ids))).toMatchObject({ status: "stopped", reason: "timeouts" });
  elapsed = performance.now() - started;
  expect(elapsed).toBeLessThan(await bound(slowed));
  expect(await snapshot(withStore)).toEqual(before);
});

test("a one-bookmark dry run finishes within two seconds while a long apply of another rule runs", async ({ extensionPage, serviceWorker, withStore }) => {
  const ids = await seed(withStore, Array.from({ length: 200 }, (_, i) => `https://github.com/user/repo-${i}`));
  const { id: rule } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name: "Slow", code: slowRule(100), permissions: [] });
  expect(resultOf((await dryRun(extensionPage, PLAN_RULE, ids.slice(0, 1)))[0]).ok).toBe(true);
  await start(extensionPage, "apply", await applying(extensionPage, rule, ids, "long-apply"));
  await expect.poll(() => jobs(extensionPage)).toEqual(["long-apply"]);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const slowed = await slowdown(extensionPage, serviceWorker);
  const times: number[] = [];
  for (let i = 0; i < 3; i++) {
    const started = performance.now();
    expect(resultOf((await dryRun(extensionPage, PLAN_RULE, ids.slice(i, i + 1)))[0])).toMatchObject({ ok: true, changes: { addTags: ["code"] } });
    times.push(performance.now() - started);
  }
  expect(Math.max(...times)).toBeLessThan(2000 * scaleBy(slowed, await slowdown(extensionPage, serviceWorker)));
  expect(await jobs(extensionPage)).toEqual(["long-apply"]);
  expect(await send(extensionPage, { type: "ruleCancel", job: "long-apply" })).toEqual({ canceled: true });
  expect((await replyOf(extensionPage, "apply")).result).toMatchObject({ status: "stopped", reason: "canceled" });
});

test("each run gets a worker of its own, so state one rule's code plants in its worker is gone in the next", async ({ extensionId, extensionPage, userDataDir, withStore }) => {
  const ids = await seed(withStore, ["https://github.com/a/b"]);
  expect(resultOf((await dryRun(extensionPage, PLAN_RULE, ids))[0]).ok).toBe(true);
  const cdp = await Cdp.connect(userDataDir);
  try {
    const seen: unknown[] = [];
    // Code that escaped QuickJS in the first run's worker plants state there; each later worker reports what it sees.
    const workers = await watchWorkers(cdp, extensionId, async (index, evaluate) => {
      if (index === 0) await evaluate("globalThis.planted = 'first'; undefined");
      else seen.push(await evaluate("typeof globalThis.planted"));
    });
    expect(resultOf((await dryRun(extensionPage, PLAN_RULE, ids))[0]).ok).toBe(true);
    await expect.poll(workers.ended).toBe(1);
    expect(resultOf((await dryRun(extensionPage, PLAN_RULE, ids))[0]).ok).toBe(true);
    expect(resultOf((await dryRun(extensionPage, "export default () => ({ addTags: ['other'] })", ids))[0]).ok).toBe(true);
    expect(workers.started).toHaveLength(3);
    expect(seen).toEqual(["undefined", "undefined"]);
    expect(workers.failures).toEqual([]);
  } finally {
    cdp.close();
  }
});

test("the rule worker removes its network, storage, and worker globals, and a worker the sandboxed page starts has no network, storage, or nested worker with either", async ({ expectError, extensionId, extensionPage, userDataDir, withStore }) => {
  // The sandboxed page reports each blocked request twice: fetch, XHR, WebSocket, EventSource, and importScripts, in the worker and in its nested worker.
  expectError(/violates the following Content Security Policy directive/, 16);
  expectError(/Fetch API cannot load .* Refused to connect because it violates the document's Content Security Policy/, 2);
  const server = await startServer();
  const cdp = await Cdp.connect(userDataDir);
  try {
    const ids = await seed(withStore, ["https://github.com/a/b"]);
    expect(resultOf((await dryRun(extensionPage, PLAN_RULE, ids))[0]).ok).toBe(true);
    const offscreen = await attach(cdp, extensionId, "offscreen.html");
    const workers = await watchWorkers(cdp, extensionId);
    await offscreen(HOLD_RESULTS);
    const ran = dryRun(extensionPage, PLAN_RULE, ids);
    await expect.poll(() => workers.started.length).toBe(1);
    const worker = workers.started[0] as (expression: string) => Promise<unknown>;
    expect(await worker("['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'Worker', 'BroadcastChannel', 'indexedDB', 'caches', 'navigator', 'fonts', 'FontFace'].filter((name) => name in self)")).toEqual([]);
    const base = server.url;
    // A worker without the removal, started as the page starts the rule worker, stands in for code that found a way around it.
    const probe = `(async () => {
      const base = ${JSON.stringify(base)};
      const settle = (body) => new Promise((resolve) => { try { Promise.resolve(body(resolve)).then(() => {}, (error) => resolve(error.name)); } catch (error) { resolve(error.name); } setTimeout(() => resolve("no answer"), 2000); });
      const opened = (target) => (resolve) => { target.onopen = target.onload = () => resolve("opened"); target.onerror = () => resolve("error"); };
      return {
        origin: self.origin,
        fetch: await settle(async (resolve) => resolve((await fetch(base + "/fetch"), "fetched"))),
        xhr: await settle((resolve) => { const xhr = new XMLHttpRequest(); xhr.open("GET", base + "/xhr"); xhr.onload = () => resolve("loaded"); xhr.onerror = () => resolve("error"); xhr.send(); }),
        webSocket: await settle((resolve) => opened(new WebSocket(base.replace("http", "ws") + "/ws"))(resolve)),
        eventSource: await settle((resolve) => opened(new EventSource(base + "/events"))(resolve)),
        importScripts: await settle((resolve) => { importScripts(base + "/import.js"); resolve("imported"); }),
        httpWorker: await settle((resolve) => { const w = new Worker(base + "/worker.js"); w.onerror = () => resolve("error"); }),
        extensionWorker: await settle((resolve) => { const w = new Worker(${JSON.stringify(`chrome-extension://${extensionId}/sandbox.html`)}); w.onerror = () => resolve("error"); }),
        blobWorker: await settle((resolve) => {
          const code = "fetch(" + JSON.stringify(base + "/nested-fetch") + ").then(() => postMessage('fetched'), (error) => postMessage(error.name)); try { new WebSocket(" + JSON.stringify(base.replace("http", "ws") + "/nested-ws") + "); } catch {} try { importScripts(" + JSON.stringify(base + "/nested-import.js") + "); } catch {}";
          const w = new Worker(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));
          w.onmessage = (event) => resolve(event.data);
          w.onerror = () => resolve("error");
        }),
        indexedDB: await settle((resolve) => { const open = indexedDB.open("escape"); open.onsuccess = () => resolve("opened"); open.onerror = () => resolve("error"); }),
        caches: typeof caches,
        sendBeacon: typeof navigator.sendBeacon,
        webRtc: typeof RTCPeerConnection,
        webTransport: typeof WebTransport,
        extensionApi: typeof globalThis.chrome?.runtime?.id,
      };
    })().then((result) => postMessage(result));`;
    const sandbox = await attach(cdp, extensionId, "sandbox.html");
    const escaped = await sandbox(`new Promise((resolve) => {
      const worker = new Worker(URL.createObjectURL(new Blob([${JSON.stringify(probe)}], { type: "text/javascript" })));
      worker.onmessage = (event) => resolve(event.data);
      worker.onerror = (event) => resolve("error: " + event.message);
    })`);
    expect(escaped).toEqual({
      origin: "null",
      fetch: "TypeError",
      xhr: "error",
      webSocket: "error",
      eventSource: "error",
      importScripts: "NetworkError",
      httpWorker: "SecurityError",
      extensionWorker: "SecurityError",
      blobWorker: "TypeError",
      indexedDB: "SecurityError",
      caches: "undefined",
      sendBeacon: "undefined",
      webRtc: "undefined",
      webTransport: "undefined",
      extensionApi: "undefined",
    });
    await offscreen("releaseResults()");
    expect(resultOf((await ran)[0]).ok).toBe(true);
    expect(server.hits).toEqual([]);
  } finally {
    cdp.close();
    await server.close();
  }
});

test("the sandboxed page can't load, open, or submit to an address outside the extension", async ({ expectError, extensionId, extensionPage, userDataDir, withStore }) => {
  expectError(/^iframe: .*violates the following Content Security Policy directive/, 25);
  expectError(/^iframe: Fetch API cannot load/);
  expectError(/^iframe: Blocked opening .* in a new window because the request was made in a sandboxed frame/);
  expectError(/^iframe: Blocked form submission .* because the form's frame is sandboxed/);
  expectError(/^iframe: Unsafe attempt to initiate navigation .* The frame attempting navigation of the top-level window is sandboxed/);
  const server = await startServer();
  const cdp = await Cdp.connect(userDataDir);
  try {
    expect(resultOf((await dryRun(extensionPage, PLAN_RULE, await seed(withStore, ["https://github.com/a/b"])))[0]).ok).toBe(true);
    const sandbox = await attach(cdp, extensionId, "sandbox.html");
    await sandbox(`{
      const base = ${JSON.stringify(server.url)};
      const add = (tag, properties) => document.body.append(Object.assign(document.createElement(tag), properties));
      add("img", { src: base + "/img" });
      add("script", { src: base + "/script" });
      add("link", { rel: "stylesheet", href: base + "/style" });
      add("link", { rel: "prefetch", href: base + "/prefetch" });
      add("link", { rel: "preload", as: "fetch", href: base + "/preload" });
      add("link", { rel: "dns-prefetch", href: base + "/dns-prefetch" });
      add("iframe", { src: base + "/frame" });
      add("object", { data: base + "/object" });
      add("video", { src: base + "/video" });
      const style = document.createElement("style");
      style.textContent = "@font-face { font-family: f; src: url(" + base + "/font) } body { font-family: f; background: url(" + base + "/background) }";
      document.head.append(style);
      add("span", { textContent: "text" });
      new FontFace("g", "url(" + base + "/font-face)").load().catch(() => {});
      try { window.open(base + "/open"); } catch {}
      try { navigator.sendBeacon(base + "/beacon", "data"); } catch {}
      try { new WebSocket(base.replace("http", "ws") + "/ws"); } catch {}
      try { new EventSource(base + "/events"); } catch {}
      fetch(base + "/fetch").catch(() => {});
      const form = Object.assign(document.createElement("form"), { action: base + "/form", method: "post" });
      document.body.append(form);
      try { form.submit(); } catch {}
      try { window.top.location.href = base + "/top"; } catch {}
    }; undefined`);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(server.hits).toEqual([]);
    expect(await sandbox("location.href")).toBe(`chrome-extension://${extensionId}/sandbox.html`);
    expect(resultOf((await dryRun(extensionPage, PLAN_RULE, await seed(withStore, ["https://github.com/e/f"])))[0]).ok).toBe(true);
  } finally {
    cdp.close();
    await server.close();
  }
});

for (const [name, navigate] of [
  ["assigning its location", (url: string) => `location.href = ${JSON.stringify(url)}`],
  ["following a link", (url: string) => `Object.assign(document.createElement("a"), { href: ${JSON.stringify(url)} }).click()`],
] as const) {
  test(`the sandboxed page can't navigate itself outside the extension by ${name}; the offscreen document closes and the next run works`, async ({ expectError, extensionId, extensionPage, userDataDir, withStore }) => {
    // The offscreen document's policy blocks the navigation. Chrome reports it twice, and the second report can come after the document closes.
    expectError(/^background_page: Framing .* violates the following Content Security Policy directive: "frame-src 'self'"/, [1, 2]);
    const server = await startServer();
    const cdp = await Cdp.connect(userDataDir);
    try {
      const ids = await seed(withStore, ["https://github.com/a/b"]);
      expect(resultOf((await dryRun(extensionPage, PLAN_RULE, ids))[0]).ok).toBe(true);
      const offscreen = async () =>
        ((await cdp.send("Target.getTargets")) as { targetInfos: { url: string }[] }).targetInfos.filter((target) => target.url === `chrome-extension://${extensionId}/offscreen.html`).length;
      await (await attach(cdp, extensionId, "sandbox.html"))(`${navigate(`${server.url}/navigate`)}; undefined`);
      await expect.poll(offscreen).toBe(0);
      expect(server.hits).toEqual([]);
      expect(resultOf((await dryRun(extensionPage, PLAN_RULE, ids))[0]).ok).toBe(true);
    } finally {
      cdp.close();
      await server.close();
    }
  });
}

test("the background limits a response's length by its own record of the run, whatever length the offscreen document asks for", async ({ extensionId, extensionPage, userDataDir, withStore }) => {
  const server = await startServer((_request, response) => response.writeHead(200, { "content-type": "text/plain", "access-control-allow-origin": "*" }).end("x".repeat(2 * 1024 * 1024)));
  const cdp = await Cdp.connect(userDataDir);
  try {
    const replies = await forgeRuleFetches({ cdp, extensionId, page: extensionPage, withStore }, { url: `${server.url}/long`, count: 1, permissions: ["network"] });
    expect(replies).toEqual([{ ok: false, error: "the response is longer than 1048576 characters" }]);
  } finally {
    cdp.close();
    await server.close();
  }
});

test("a response with more headers than a reply may carry reaches the rule with the headers rules see", async ({ extensionPage, withStore }) => {
  const server = await startServer((_request, response) => {
    const headers: Record<string, string> = { "content-type": "application/json", "access-control-allow-origin": "*" };
    for (let i = 0; i < 250; i++) headers[`x-header-${i}`] = "1";
    response.writeHead(200, headers).end('{"words": 450}');
  });
  try {
    const [id] = await seed(withStore, ["https://github.com/a/b"]);
    const source = `export default async () => {
      const response = await fetch(${JSON.stringify(`${server.url}/headers`)});
      return { addTags: [response.headers.get("content-type").split("/")[1], String(response.headers.has("x-header-0")), String((await response.json()).words)] };
    }`;
    expect(resultOf((await dryRun(extensionPage, source, [id as string], ["network"]))[0])).toMatchObject({ ok: true, changes: { addTags: ["450", "false", "json"] } });
  } finally {
    await server.close();
  }
});

const LOG_FETCH_ERROR = (url: string) => `export default async () => {
  const started = Date.now();
  try {
    await fetch(${JSON.stringify(url)});
    console.log("fetched");
  } catch (error) {
    console.log(error.message);
  }
  console.log(String(Date.now() - started));
}`;

test("a reply the background or the offscreen document sends that isn't valid fails the rule's request at once", async ({ extensionId, extensionPage, userDataDir, withStore }) => {
  const server = await startServer();
  const cdp = await Cdp.connect(userDataDir);
  try {
    const ids = await seed(withStore, ["https://github.com/a/b"]);
    expect(resultOf((await dryRun(extensionPage, PLAN_RULE, ids))[0]).ok).toBe(true);
    const offscreen = await attach(cdp, extensionId, "offscreen.html");
    const failure = async () => {
      const result = resultOf((await dryRun(extensionPage, LOG_FETCH_ERROR(`${server.url}/words`), ids, ["network"]))[0]);
      expect(result.ok).toBe(true);
      const [message, elapsed] = result.logs.map((line) => line.text);
      expect(Number(elapsed)).toBeLessThan(5000);
      return message;
    };

    await offscreen(`{
      globalThis.originalSends = new Map([globalThis.chrome?.runtime, globalThis.browser?.runtime].filter(Boolean).map((runtime) => [runtime, runtime.sendMessage]));
      for (const [runtime, send] of originalSends) {
        runtime.sendMessage = (message, ...rest) => (message?.type === "ruleFetch" ? Promise.resolve({ ok: true, response: { status: "200" } }) : send.call(runtime, message, ...rest));
      }
    }; undefined`);
    expect(await failure()).toBe("the background sent a reply that isn't valid");

    await offscreen(`{
      for (const [runtime, send] of originalSends) runtime.sendMessage = send;
      const frame = document.querySelector("iframe");
      const sandbox = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "contentWindow").get.call(frame);
      const forging = { postMessage: (message, origin, transfer) => sandbox.postMessage(message?.type === "fetched" ? { ...message, reply: { ok: true, response: { status: "200" } } } : message, origin, transfer) };
      // The document's own listener compares a message's source with contentWindow while the message dispatches.
      Object.defineProperty(frame, "contentWindow", { configurable: true, get: () => (window.event === undefined ? forging : sandbox) });
    }; undefined`);
    expect(await failure()).toBe("the extension sent a reply that isn't valid");
    expect(server.hits).toEqual(["/words"]);
  } finally {
    cdp.close();
    await server.close();
  }
});

test("a rule can't fetch an address on this device or a local network, in any notation, or an address of another scheme", async ({ extensionPage, withStore }) => {
  test.setTimeout(120_000);
  const server = await startServer();
  try {
    const [id] = await seed(withStore, ["https://github.com/a/b"]);
    const port = server.port;
    const addresses = [
      `http://127.0.0.1:${port}/`,
      `http://2130706433:${port}/`,
      `http://0x7f.1:${port}/`,
      `http://0177.0.0.1:${port}/`,
      `http://127.1:${port}/`,
      `http://0:${port}/`,
      `http://localhost:${port}/`,
      `http://LOCALHOST.:${port}/`,
      `http://a.localhost:${port}/`,
      `http://[::1]:${port}/`,
      `http://[0:0:0:0:0:0:0:1]:${port}/`,
      `http://[::ffff:127.0.0.1]:${port}/`,
      `http://[::ffff:7f00:1]:${port}/`,
      `http://[::127.0.0.1]:${port}/`,
      `http://[64:ff9b::7f00:1]:${port}/`,
      `http://[2002:7f00:1::]:${port}/`,
      "http://10.0.0.1/",
      "http://172.16.0.1/",
      "http://192.168.0.1/",
      "http://169.254.169.254/",
      "http://100.64.0.1/",
      "http://[fe80::1]/",
      "http://[fd00::1]/",
      "http://printer.local/",
      "http://router.home.arpa/",
      "http://metadata.google.internal/",
      `http://intranet:${port}/`,
      `http://localhost.localdomain.:${port}/`,
      ...LOCAL_HOSTS.map((name) => `http://${name}:${port}/`),
    ];
    for (const address of addresses) {
      const result = resultOf((await dryRun(extensionPage, `export default async () => { await fetch(${JSON.stringify(address)}); }`, [id as string], ["network"]))[0]);
      expect(result, address).toMatchObject({ ok: false, error: { kind: "permission", message: expect.stringMatching(/^rules can't fetch addresses on this device or a local network: /) } });
    }
    for (const address of ["file:///etc/passwd", "data:text/plain,x", "ftp://example.com/", `chrome-extension://${"a".repeat(32)}/manifest.json`]) {
      const result = resultOf((await dryRun(extensionPage, `export default async () => { await fetch(${JSON.stringify(address)}); }`, [id as string], ["network"]))[0]);
      expect(result, address).toMatchObject({ ok: false, error: { kind: "permission", message: `rules can't fetch ${new URL(address).protocol} addresses` } });
    }
    expect(server.hits).toEqual([]);
  } finally {
    await server.close();
  }
});

test("a rule's request that a server redirects fails without following the redirect, so an address on this device gets no request", async ({ extensionPage, withStore }) => {
  test.setTimeout(60_000);
  const local = await startServer();
  const redirector = await startServer((request, response) => {
    const asked = new URL(request.url ?? "/", "http://x");
    response.writeHead(Number(asked.searchParams.get("status")), { location: asked.searchParams.get("to") ?? "/", "access-control-allow-origin": "*" }).end();
  });
  try {
    const [id] = await seed(withStore, ["https://github.com/a/b"]);
    const hop = (status: number, to: string) => `${redirector.url}/?status=${status}&to=${encodeURIComponent(to)}`;
    const secret = `${local.local}/secret`;
    const addresses = [...[301, 302, 303, 307, 308].map((status) => hop(status, secret)), hop(302, hop(307, secret)), hop(301, `${local.url}/public`)];
    for (const address of addresses) {
      const rule = `export default async () => { try { const response = await fetch(${JSON.stringify(address)}); return { title: "fetched " + response.status }; } catch (error) { return { title: error.message }; } }`;
      const result = resultOf((await dryRun(extensionPage, rule, [id as string], ["network"]))[0]);
      expect(result, address).toMatchObject({ ok: true, changes: { title: "the server answered with a redirect, and rules don't follow redirects" } });
    }
    expect(local.hits).toEqual([]);
    expect(redirector.hits).toHaveLength(addresses.length);
  } finally {
    await Promise.all([local.close(), redirector.close()]);
  }
});

async function dryRunPages(page: Page, source: string, ids: string[]): Promise<{ outcomes: RuleOutcome[]; lengths: number[]; logsTruncated: boolean }> {
  const outcomes: RuleOutcome[] = [];
  const lengths: number[] = [];
  let logsTruncated = false;
  for (let start = 0; start < ids.length; ) {
    const reply = await send<{ results: RuleOutcome[]; next?: number; logsTruncated: boolean }>(page, { type: "ruleDryRun", source, permissions: [], ids: ids.slice(start) });
    outcomes.push(...reply.results);
    lengths.push(JSON.stringify(reply).length);
    logsTruncated ||= reply.logsTruncated;
    if (reply.next === undefined) break;
    expect(reply.next).toBeGreaterThan(0);
    start += reply.next;
  }
  return { outcomes, lengths, logsTruncated };
}

function changeable(bookmarks: Bookmark[]): Record<string, unknown> {
  return Object.fromEntries(bookmarks.map((bookmark) => [bookmark.id, { title: bookmark.title, notes: bookmark.notes, tags: bookmark.tags, collections: bookmark.collections, deleted: bookmark.deleted }]));
}

async function undo(withStore: WithStore, group: string): Promise<void> {
  await withStore(
    async (store, group, { inverseGroup }) => {
      const inverse = inverseGroup(await store.group(group as never));
      if (inverse === undefined) throw new Error("the group has an entry without an inverse");
      await store.apply(inverse, { actor: { type: "user" } });
    },
    group,
  );
}

test("a dry run of a rule with the largest results over 400 bookmarks pages its replies, and an apply of it writes nothing", async ({ extensionPage, withStore }) => {
  test.setTimeout(300_000);
  const big = hostile("big");
  const ids = await seed(withStore, Array.from({ length: 400 }, (_, i) => `https://example.com/${i}`));
  const { outcomes, lengths, logsTruncated } = await dryRunPages(extensionPage, big, ids);
  expect(outcomes.map((outcome) => outcome.id)).toEqual(ids);
  expect(outcomes.filter((outcome) => outcome.status !== "ran" || !outcome.result.ok)).toEqual([]);
  expect(lengths.length).toBeGreaterThan(1);
  // DRY_RUN_REPLY_LENGTH is 8 MiB of outcomes.
  for (const length of lengths) expect(length).toBeLessThan(8 * 1024 * 1024 + 1024);
  expect(logsTruncated).toBe(true);

  const { id: rule } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name: "Big", code: big, permissions: [] });
  const before = await snapshot(withStore);
  // APPLY_CHANGE_LENGTH is 32 MiB of changes.
  expect(await send(extensionPage, await applying(extensionPage, rule, ids))).toEqual({ status: "too-large", limit: 32 * 1024 * 1024 });
  expect(await snapshot(withStore)).toEqual(before);
});

test("an apply of a rule with the largest results over 40 bookmarks writes one group that undo restores", async ({ extensionPage, withStore }) => {
  test.setTimeout(120_000);
  const ids = await seed(withStore, Array.from({ length: 40 }, (_, i) => `https://example.com/${i}`));
  const { id: rule } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name: "Big", code: hostile("big"), permissions: [] });
  const before = await snapshot(withStore);
  const applied = await send<{ status: string; group: string; totals: { changed: number }; logs: unknown[] }>(extensionPage, await applying(extensionPage, rule, ids));
  expect(applied).toMatchObject({ status: "applied", totals: { changed: 40 } });
  // APPLY_REPLY_ITEMS is 100.
  expect(applied.logs).toHaveLength(100);
  expect(JSON.stringify(applied).length).toBeLessThan(64 * 1024);
  const after = await snapshot(withStore);
  expect(after.bookmarks.find((bookmark) => bookmark.id === ids[0])?.notes).toBe("n".repeat(99000));
  await undo(withStore, applied.group);
  const undone = await snapshot(withStore);
  expect(changeable(undone.bookmarks)).toEqual(changeable(before.bookmarks));
  expect(undone.collections.filter((collection) => !collection.deleted)).toEqual(before.collections.filter((collection) => !collection.deleted));
});

test("an apply over 5,000 bookmarks writes one group with a small reply, and undo restores them", { tag: "@heavy" }, async ({ extensionPage, userDataDir, withStore }) => {
  test.setTimeout(300_000);
  const ids = await seed(withStore, Array.from({ length: 5000 }, (_, i) => (i % 2 === 0 ? `https://github.com/user/repo-${i}` : `https://example.com/${i}`)));
  const { id: rule } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name: "Repos", code: PLAN_RULE, permissions: [] });
  const before = await snapshot(withStore);
  let group = "";
  const cdp = await Cdp.connect(userDataDir);
  try {
    const { targetInfos } = (await cdp.send("Target.getTargets")) as { targetInfos: { targetId: string; type: string; url: string }[] };
    const worker = targetInfos.find((target) => target.type === "service_worker");
    if (worker === undefined) throw new Error("the extension has no service worker");
    const { sessionId } = (await cdp.send("Target.attachToTarget", { targetId: worker.targetId, flatten: true })) as { sessionId: string };
    const heap = async () => ((await cdp.send("Runtime.getHeapUsage", {}, sessionId)) as { usedSize: number }).usedSize;
    const heapBefore = await heap();
    let heapPeak = heapBefore;
    let sampling = true;
    const sampler = (async () => {
      while (sampling) {
        heapPeak = Math.max(heapPeak, await heap());
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    })();
    const request = await applying(extensionPage, rule, ids);
    const started = performance.now();
    const applied = await send<{ status: string; group: string; entries: number; totals: Record<string, number> }>(extensionPage, request);
    const elapsed = performance.now() - started;
    sampling = false;
    await sampler;
    test.info().annotations.push({ type: "measure", description: `apply over 5,000 bookmarks: ${Math.round(elapsed)} ms; background heap ${(heapBefore / 2 ** 20).toFixed(1)} MiB before, ${(heapPeak / 2 ** 20).toFixed(1)} MiB at most during` });
    console.log(test.info().annotations.at(-1)?.description);
    expect(applied).toMatchObject({ status: "applied", entries: 2501, totals: { missing: 0, ran: 5000, failed: 0, changed: 2500, skipped: 0 } });
    expect(JSON.stringify(applied).length).toBeLessThan(4096);
    group = applied.group;
  } finally {
    cdp.close();
  }
  const after = await snapshot(withStore);
  expect(after.log.slice(before.log.length).every((entry) => entry.group === group)).toBe(true);
  await undo(withStore, group);
  expect(changeable((await snapshot(withStore)).bookmarks)).toEqual(changeable(before.bookmarks));
});
