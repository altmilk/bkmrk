import type { Id } from "@bkmrk/core";
import type { Locator, Page, Worker } from "@playwright/test";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { CHANGES_CHANNEL, type ChangeNotice, type Done } from "../lib/protocol.ts";
import { type ChromeApi, expect, expectSaved, holdWrites, listMenu, listMore, releaseWrites, RULE_HOST, selectionMenu, test } from "./fixtures.ts";
import { seedLibrary, type WithStore } from "./library.ts";
import { choose, headline, onSwitch, pill, ruleStatus as editorStatus } from "./rule-ui.ts";

declare const chrome: ChromeApi;

interface ExtensionApi {
  alarms: {
    create(name: string, info: { when: number }): Promise<void>;
    get(name: string): Promise<{ scheduledTime: number } | undefined>;
  };
  permissions: { contains(permissions: { origins: string[] }): Promise<boolean> };
  tabs: { query(info: Record<string, unknown>): Promise<{ windowId: number }[]> };
}

type Trigger = { type: "manual" } | { type: "save" } | { type: "schedule"; everyMinutes: number; view: Record<string, string> };

const SAVE: Trigger = { type: "save" };
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const SITE_ACCESS = { origins: ["http://*/*", "https://*/*"] };

interface RunRecord {
  rule: string;
  last?: { time: number; trigger: string; outcome: string; group?: string; changed: number; failed: number; message?: string; suggestNote?: string };
  failures: string[];
  paused?: string;
  edited?: boolean;
  due?: number;
  every?: number;
  running?: { group: string; attempts: number; instance: string } | undefined;
}

interface StoredGroup {
  id: string;
  first: string;
  actor: { type: string; rule?: string };
  action: { type: string; tag?: string };
  depth: number;
}

async function send<T>(page: Page, message: unknown): Promise<T> {
  const reply = (await page.evaluate((message) => chrome.runtime.sendMessage(message), message)) as { ok: boolean; result?: T; error?: string };
  if (!reply.ok) throw new Error(`${(message as { type: string }).type} failed: ${reply.error}`);
  return reply.result as T;
}

async function ruleEdit(page: Page, edit: Record<string, unknown>): Promise<{ status: string }> {
  const reply = (await page.evaluate(
    (edit) =>
      new Promise<unknown>((resolve) => {
        const port = chrome.runtime.connect({ name: "rule-edit" });
        port.onMessage.addListener((reply: unknown) => {
          port.disconnect();
          resolve(reply);
        });
        port.postMessage({ ...edit, seq: 1 });
      }),
    edit,
  )) as { ok: boolean; result?: { status: string }; error?: string };
  if (!reply.ok) throw new Error(`the ${String(edit.type)} edit failed: ${reply.error}`);
  return reply.result as { status: string };
}

async function makeRule(page: Page, name: string, code: string, options: { trigger?: Trigger; enabled?: boolean; network?: boolean } = {}): Promise<string> {
  const { id } = await send<{ id: string }>(page, { type: "ruleCreate", name, code, permissions: options.network ? ["network"] : [] });
  if (options.trigger !== undefined || options.enabled !== undefined) {
    expect(await ruleEdit(page, { type: "trigger", id, trigger: options.trigger ?? { type: "manual" }, enabled: options.enabled ?? false })).toMatchObject({ status: "saved" });
  }
  return id;
}

function runRecord(withStore: WithStore, rule: string): Promise<RunRecord | undefined> {
  return withStore(async (store, key) => (await store.db.meta.get(key))?.value as RunRecord | undefined, `ruleRun:${rule}`);
}

function writeRunRecord(withStore: WithStore, record: RunRecord): Promise<void> {
  return withStore(async (store, record) => {
    await store.db.meta.put({ key: `ruleRun:${record.rule}`, value: record });
  }, record);
}

function ruleGroups(withStore: WithStore, rule?: string): Promise<StoredGroup[]> {
  return withStore(
    async (store, rule) =>
      ((await store.db.groups.toArray()) as unknown as StoredGroup[])
        .filter((group) => group.actor.type === "rule" && (rule === null || group.actor.rule === rule))
        .sort((a, b) => (a.first < b.first ? -1 : 1)),
    rule ?? null,
  );
}

function tagsByTitle(withStore: WithStore): Promise<Record<string, string[]>> {
  return withStore(async (store) => Object.fromEntries((await store.db.bookmarks.toArray()).filter((row) => !row.deleted).map((row) => [row.title, [...row.tags].sort()])), null);
}

function shiftClock(worker: Worker, ms: number): Promise<void> {
  return worker.evaluate((ms) => {
    const now = Date.now.bind(Date);
    Date.now = () => now() + ms;
  }, ms);
}

function fireAlarm(page: Page): Promise<void> {
  return page.evaluate(() => (globalThis as unknown as { chrome: ExtensionApi }).chrome.alarms.create("rules", { when: Date.now() }));
}

function alarmTime(page: Page): Promise<number | undefined> {
  return page.evaluate(async () => (await (globalThis as unknown as { chrome: ExtensionApi }).chrome.alarms.get("rules"))?.scheduledTime);
}

function siteGrant(withStore: WithStore): Promise<{ rules: boolean } | undefined> {
  return withStore(async (store) => (await store.db.meta.get("siteGrant"))?.value as { rules: boolean } | undefined, null);
}

function hasSiteAccess(page: Page, origins: string[]): Promise<boolean> {
  return page.evaluate((origins) => (globalThis as unknown as { chrome: ExtensionApi }).chrome.permissions.contains({ origins }), origins);
}

async function restartBackground(extensionPage: Page, stopServiceWorker: () => Promise<void>): Promise<void> {
  await stopServiceWorker();
  await send(extensionPage, { type: "bookmarks", ids: [] });
}

function collectionsByTitle(withStore: WithStore): Promise<Record<string, string[]>> {
  return withStore(async (store) => Object.fromEntries((await store.db.bookmarks.toArray()).filter((row) => !row.deleted).map((row) => [row.title, [...row.collections].sort()])), null);
}

/** Writes through the store in the extension page, which posts no change notice, so open pages don't read again. */
function setTags(withStore: WithStore, id: string, tags: string[]): Promise<void> {
  return withStore(
    async (store, { id, tags }) => {
      const bookmark = await store.get("bookmark", id as never);
      await store.apply([{ kind: "bookmark", type: "update", id: id as never, add: { tags }, remove: { tags: (bookmark?.tags ?? []).filter((tag) => !tags.includes(tag)) } }], { actor: { type: "user" } });
    },
    { id, tags },
  );
}

async function historyGroups(page: Page): Promise<{ id: string; who: { type: string; name?: string } }[]> {
  return (await send<{ groups: { id: string; who: { type: string; name?: string } }[] }>(page, { type: "history", limit: 50 })).groups;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 1500));

interface EngineStats {
  status: string;
  loaded?: string;
  documents: number;
  build?: unknown;
}

function searchAll(page: Page, query: string, view?: Record<string, string>): Promise<{ ids: string[]; matches: number; building: boolean }> {
  return send(page, { type: "search", query, ...(view && { view }) });
}

function engineStats(page: Page): Promise<EngineStats> {
  return send(page, { type: "searchStats" });
}

/**
 * Adds an empty `changes` row, which the index applies as no change. The
 * sequence never reuses a value, so two probes tell how many rows other
 * writes added between them.
 */
function probeChanges(withStore: WithStore): Promise<number> {
  return withStore(async (store) => (await store.db.changes.add({ bookmarks: [], collections: false })) as number, null);
}

function closeOffscreen(worker: Worker): Promise<void> {
  return worker.evaluate(() => (globalThis as unknown as { chrome: { offscreen: { closeDocument(): Promise<void> } } }).chrome.offscreen.closeDocument());
}

const code = (page: Page) => page.getByRole("textbox", { name: "Rule code" });

async function setCode(page: Page, text: string): Promise<void> {
  await code(page).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(text);
  await expect.poll(() => code(page).evaluate((element) => (element as HTMLElement).innerText.replaceAll("\u200b", ""))).toContain(text);
}

const gated = (url: string, result: string) => `export default async (bookmark) => { await fetch(${JSON.stringify(url)}); return ${result}; }`;

const HOURLY: Trigger = { type: "schedule", everyMinutes: 60, view: { type: "all" } };

const ranLines = (popup: Page) => popup.getByRole("list", { name: "Rules that ran" }).locator(".rule-text");
const bar = (page: Page) => page.getByRole("group", { name: "Last change" });

function row(manager: Page, title: string): Locator {
  return manager.getByRole("row").filter({ has: manager.locator(".title", { hasText: new RegExp(`^${title}$`) }) });
}

function ruleRow(manager: Page, name: string): Locator {
  return manager
    .getByRole("list", { name: "Rules" })
    .getByRole("listitem")
    .filter({ has: manager.getByRole("link", { name, exact: true }) });
}

function ruleStatus(manager: Page, name: string): Locator {
  return ruleRow(manager, name).locator(".last");
}

function ruleRuns(manager: Page, name: string): Locator {
  return ruleRow(manager, name).locator(".runs");
}

async function gatedServer(): Promise<{ url: string; hits(): number; hold(): void; release(): void; close(): Promise<void> }> {
  const waiting: ServerResponse[] = [];
  let held = true;
  let hits = 0;
  const answer = (response: ServerResponse) => response.writeHead(200, { "content-type": "text/plain", "access-control-allow-origin": "*" }).end("ok");
  const server = createServer((_request, response) => {
    hits++;
    if (held) waiting.push(response);
    else answer(response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://${RULE_HOST}:${(server.address() as AddressInfo).port}/`,
    hits: () => hits,
    hold() {
      held = true;
    },
    release() {
      held = false;
      for (const response of waiting.splice(0)) answer(response);
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function privateServer(): Promise<{ url: string; requests: string[]; close(): Promise<void> }> {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    if (request.url === "/redirect") response.writeHead(302, { location: "/here" }).end();
    else if (request.url === "/shared") response.writeHead(200, { "content-type": "text/plain", etag: '"v1"', "access-control-allow-origin": "*" }).end("shared");
    else response.writeHead(request.url === "/here" ? 200 : 404, { "content-type": "text/plain" }).end("private");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://${RULE_HOST}:${(server.address() as AddressInfo).port}/`,
    requests,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

const STATUS_RULE = `export default async () => {
  const tags = [];
  for (const path of ["here", "gone"]) {
    try {
      tags.push(path + "-" + (await fetch(PRIVATE_URL + path)).status);
    } catch {
      tags.push(path + "-error");
    }
  }
  return { addTags: tags };
}`;

const statusRule = (url: string) => `const PRIVATE_URL = ${JSON.stringify(url)};\n${STATUS_RULE}`;

const readsRule = (url: string) => `export default async () => {
  const notes = [];
  for (const [path, headers] of [["here", {}], ["here", { "x-probe": "1" }], ["shared", {}], ["redirect", {}]]) {
    try { notes.push((await fetch(${JSON.stringify(url)} + path, { headers })).status); } catch (error) { notes.push(error.message); }
  }
  try { notes.push((await fetch(${JSON.stringify(url)} + "shared")).headers.get("etag") ?? "no etag"); } catch (error) { notes.push(error.message); }
  return { notes: notes.join(" | ") };
}`;

const CORS_ERROR = "Failed to fetch";

/** What `readsRule` notes without the rule editor's grant: only the response the server shares counts, without its `etag`. */
const SHARED_ONLY = `${CORS_ERROR} | ${CORS_ERROR} | 200 | ${CORS_ERROR} | no etag`;

const READS_ALL = `200 | 200 | 200 | the server answered with a redirect, and rules don't follow redirects | "v1"`;

test.describe("save rules", () => {
  let article: Page;
  let address: string;

  test.beforeEach(async ({ context, pageServer }) => {
    address = pageServer.url("article.html");
    article = await context.newPage();
    await article.goto(address);
  });

  test("a save rule runs on the page the user saves once its text is stored, in a group of its own that the popup names and undoes", async ({
    extensionPage,
    openManager,
    openPopup,
    withStore,
  }) => {
    const rule = await makeRule(extensionPage, "Reader", `export default (bookmark) => ({ addTags: [bookmark.text.includes("An article to save") ? "has-text" : "no-text"] })`, {
      trigger: SAVE,
      enabled: true,
    });
    const manager = await openManager();
    const popup = await openPopup(article);
    await expectSaved(popup);
    await expect(ranLines(popup)).toHaveText(["Reader added has-text"]);
    await expect(bar(manager).locator(".toast-text")).toHaveText("Saved “A test article”");
    await expect(popup.getByRole("button", { name: "Remove has-text" })).toBeVisible();
    expect(await tagsByTitle(withStore)).toEqual({ "A test article": ["has-text"] });
    const groups = await ruleGroups(withStore);
    expect(groups).toMatchObject([{ actor: { type: "rule", rule }, action: { type: "tag", tag: "has-text" }, depth: 0 }]);
    expect(await runRecord(withStore, rule)).toMatchObject({ last: { trigger: "save", outcome: "applied", group: groups[0]?.id, changed: 1, failed: 0 }, failures: [] });

    await popup.getByRole("list", { name: "Rules that ran" }).getByRole("button", { name: "Undo" }).click();
    await expect(popup.getByRole("button", { name: "Remove has-text" })).toHaveCount(0);
    expect(await tagsByTitle(withStore)).toEqual({ "A test article": [] });
    await popup.close();

    await manager.goto(`${manager.url()}?view=history`);
    const ruled = manager.getByRole("list", { name: "Changes, newest first" }).locator(":scope > li").filter({ hasText: "Reader · 1 change" });
    await expect(ruled.locator(".summary")).toHaveText("Added “has-text” to “A test article”.");
    await expect(ruled.locator(".badge")).toHaveText("Undone");
  });

  test("save rules run in the rules list's order, each on what the ones before it wrote and in its own group; a failing rule doesn't stop the rest, and rules that are off or run on demand don't run", async ({
    extensionPage,
    openManager,
    openPopup,
    withStore,
  }) => {
    const reader = await makeRule(extensionPage, "3 Reader", `export default (bookmark) => ({ addTags: ["saw-" + (bookmark.tags.join("-") || "nothing")] })`, { trigger: SAVE, enabled: true });
    const breaker = await makeRule(extensionPage, "2 Breaker", `export default () => { throw new Error("broken on purpose"); }`, { trigger: SAVE, enabled: true });
    const tagger = await makeRule(extensionPage, "1 Tagger", `export default () => ({ addTags: ["first"] })`, { trigger: SAVE, enabled: true });
    const off = await makeRule(extensionPage, "4 Off", `export default () => ({ addTags: ["off"] })`, { trigger: SAVE, enabled: false });
    const manual = await makeRule(extensionPage, "5 Manual", `export default () => ({ addTags: ["manual"] })`, { trigger: { type: "manual" }, enabled: true });

    const popup = await openPopup(article);
    await expectSaved(popup);
    await expect(ranLines(popup)).toHaveText(["1 Tagger added first", "3 Reader added saw-first"]);
    expect(await tagsByTitle(withStore)).toEqual({ "A test article": ["first", "saw-first"] });
    await settle();
    expect((await ruleGroups(withStore)).map((group) => group.actor.rule)).toEqual([tagger, reader]);
    expect(await runRecord(withStore, breaker)).toMatchObject({ last: { trigger: "save", outcome: "failed", failed: 1 }, failures: ["runtime"] });
    expect((await runRecord(withStore, breaker))?.last?.message).toContain("broken on purpose");
    expect(await runRecord(withStore, off)).toBeUndefined();
    expect(await runRecord(withStore, manual)).toBeUndefined();
    await popup.close();

    const manager = await openManager();
    await manager.goto(`${manager.url()}?view=rules`);
    await expect(ruleRuns(manager, "1 Tagger")).toHaveText("On save");
    await expect(ruleStatus(manager, "1 Tagger")).toHaveText("just now · 1 changed");
    await expect(ruleRow(manager, "1 Tagger").getByRole("button", { name: "Undo" })).toBeVisible();
    await expect(ruleStatus(manager, "2 Breaker")).toHaveText(/^just now · failed: .*broken on purpose/);
    await expect(ruleStatus(manager, "4 Off")).toHaveText("Off");
    await expect(ruleRow(manager, "4 Off").getByRole("switch", { name: "4 Off" })).not.toBeChecked();
    await expect(ruleRuns(manager, "5 Manual")).toHaveText("On demand");
    await expect(ruleStatus(manager, "5 Manual")).toHaveText("Never run");
  });

  test("a save rule that fails three runs in a row pauses and says why, runs again once resumed, and the rules beside it keep running", async ({ extensionPage, openManager, openPopup, withStore }) => {
    const looper = await makeRule(extensionPage, "Looper", "export default () => { for (;;) {} }", { trigger: SAVE, enabled: true });
    await makeRule(extensionPage, "Tagger", `export default () => ({ addTags: ["tagged"] })`, { trigger: SAVE, enabled: true });
    for (const run of [1, 2, 3, 4]) {
      await article.goto(`${address}#${run}`);
      const popup = await openPopup(article);
      await expectSaved(popup);
      await expect(ranLines(popup)).toHaveText(["Tagger added tagged"]);
      await expect.poll(async () => (await runRecord(withStore, looper))?.failures.length).toBe(Math.min(run, 3));
      await popup.close();
    }
    const record = await runRecord(withStore, looper);
    expect(record).toMatchObject({ paused: "timed out 3 times", failures: ["timeout", "timeout", "timeout"], last: { outcome: "failed" } });
    expect(await withStore(async (store) => (await store.db.bookmarks.toArray()).map((row) => row.tags), null)).toEqual([["tagged"], ["tagged"], ["tagged"], ["tagged"]]);

    const manager = await openManager();
    await manager.goto(`${manager.url()}?view=rules`);
    await expect(ruleStatus(manager, "Looper")).toHaveText(/^Paused after 3 failures: \S/);
    await expect(ruleRow(manager, "Looper").getByRole("button", { name: "Resume" })).toBeVisible();
    await manager.getByRole("link", { name: "Looper" }).click();
    const enabled = onSwitch(manager);
    await expect(enabled).toBeChecked();
    const state = manager.locator("p.state");
    await expect(state.locator(".state-text")).toHaveText(/^Paused after 3 failures: \S/);
    await state.getByRole("button", { name: "Resume" }).click();
    await expect(enabled).toBeChecked();
    await expect(manager.getByText("Runs when you save a page or update it from the page.")).toBeVisible();
    expect(await runRecord(withStore, looper)).toMatchObject({ failures: [] });
    expect((await runRecord(withStore, looper))?.paused).toBeUndefined();

    await article.goto(`${address}#5`);
    const popup = await openPopup(article);
    await expectSaved(popup);
    await expect.poll(async () => (await runRecord(withStore, looper))?.failures).toEqual(["timeout"]);
    expect((await runRecord(withStore, looper))?.last?.time).toBeGreaterThan(record?.last?.time ?? Infinity);
  });

  test("typing in the popup's title while a save rule runs keeps the typing over the rule's title, written or not", async ({ context, extensionPage, openPopup, pageServer, storedBookmarks }) => {
    const server = await gatedServer();
    try {
      await makeRule(extensionPage, "Retitle", `export default async () => { await fetch(${JSON.stringify(server.url)}); return { title: "Title from the rule", addTags: ["ruled"] }; }`, {
        trigger: SAVE,
        enabled: true,
        network: true,
      });
      const titleOf = async (page: string) => (await storedBookmarks()).find((row) => row.address === page);

      const popup = await openPopup(article);
      await expectSaved(popup);
      await expect.poll(() => server.hits()).toBe(1);
      await popup.getByLabel("Title").fill("Typed by hand");
      server.release();
      await expect(ranLines(popup)).toHaveText(["Retitle changed the title and added ruled"]);
      await expect(popup.getByRole("button", { name: "Remove ruled" })).toBeVisible();
      await expect(popup.getByLabel("Title")).toHaveValue("Typed by hand");
      await popup.close();
      await expect.poll(async () => (await titleOf(address))?.title).toBe("Typed by hand");
      expect((await titleOf(address))?.tags).toEqual(["ruled"]);

      server.hold();
      const second = await context.newPage();
      const secondAddress = pageServer.url("second.html");
      await second.goto(secondAddress);
      const secondPopup = await openPopup(second);
      await expectSaved(secondPopup);
      await expect.poll(() => server.hits()).toBe(2);
      await secondPopup.getByLabel("Title").fill("Typed and saved");
      await secondPopup.getByLabel("Title").press("Enter");
      await expect.poll(async () => (await titleOf(secondAddress))?.title).toBe("Typed and saved");
      server.release();
      await expect(ranLines(secondPopup)).toHaveText(["Retitle added ruled"]);
      await expect(secondPopup.getByLabel("Title")).toHaveValue("Typed and saved");
      expect(await titleOf(secondAddress)).toMatchObject({ title: "Typed and saved", tags: ["ruled"] });
      await secondPopup.close();

      const third = await context.newPage();
      const thirdAddress = pageServer.url("long.html");
      await third.goto(thirdAddress);
      const thirdPopup = await openPopup(third);
      await expect(ranLines(thirdPopup)).toHaveText(["Retitle changed the title and added ruled"]);
      await expect(thirdPopup.getByLabel("Title")).toHaveValue("Title from the rule");
      await thirdPopup.close();
      expect((await titleOf(thirdAddress))?.title).toBe("Title from the rule");
    } finally {
      await server.close();
    }
  });

  test("the popup names a save rule's changes when another read of the bookmark overtakes the one that follows the run", async ({
    extensionPage,
    openPopup,
    storedBookmarks,
  }) => {
    const popup = await openPopup(article);
    await expectSaved(popup);
    const id = (await storedBookmarks()).find((row) => row.address === address)?.id as Id;
    const { done } = await send<{ done: Done }>(extensionPage, { type: "bulk", ids: [id], action: { type: "addTag", tag: "gated" } });
    // Reads of a bookmark wait while its details are held, so the popup's read after the run's notice waits,
    // and a details notice starts a later read of the same bookmark before it answers.
    await holdWrites(extensionPage, ["details"]);
    await extensionPage.evaluate(
      ({ channel, id, done }) => {
        const changes = new BroadcastChannel(channel);
        changes.postMessage({ ids: [id], ran: { rule: "gate" as Id, name: "Gate", saved: id }, done: { ...done, popup: false } } satisfies ChangeNotice);
        setTimeout(() => {
          changes.postMessage({ ids: [id], details: [id] } satisfies ChangeNotice);
          changes.close();
        }, 300);
      },
      { channel: CHANGES_CHANNEL, id, done },
    );
    await extensionPage.waitForTimeout(600);
    await releaseWrites(extensionPage);
    await expect(ranLines(popup)).toHaveText(["Gate added gated"]);
    await expect(popup.getByRole("button", { name: "Remove gated" })).toBeVisible();
  });

  test("the popup keeps a row for each save rule, so a line that comes late moves no control", async ({ extensionPage, openPopup }) => {
    const server = await gatedServer();
    try {
      await makeRule(extensionPage, "A quick tagger", `export default () => ({ addTags: ["quick"] })`, { trigger: SAVE, enabled: true });
      await makeRule(extensionPage, "B slow tagger", `export default async () => { await fetch(${JSON.stringify(server.url)}); return { addTags: ["slow"] }; }`, {
        trigger: SAVE,
        enabled: true,
        network: true,
      });
      const popup = await openPopup(article);
      await expectSaved(popup);
      await expect(ranLines(popup)).toHaveText(["A quick tagger added quick"]);
      await expect.poll(() => server.hits()).toBe(1);
      const controls = [popup.getByLabel("Title"), popup.getByLabel("Note"), popup.getByRole("button", { name: "Undo save" }), popup.getByRole("button", { name: "Open bkmrk" })];
      const boxes = () => Promise.all(controls.map((control) => control.boundingBox()));
      const before = await boxes();
      expect(before.every((box) => box !== null)).toBe(true);
      server.release();
      await expect(ranLines(popup)).toHaveText(["A quick tagger added quick", "B slow tagger added slow"]);
      expect(await boxes()).toEqual(before);
    } finally {
      await server.close();
    }
  });

  test("a page removed from the popup while its save rule runs stays removed, and the run writes nothing", async ({ extensionPage, openPopup, storedBookmarks, withStore }) => {
    const server = await gatedServer();
    try {
      const rule = await makeRule(extensionPage, "Slow tagger", `export default async () => { await fetch(${JSON.stringify(server.url)}); return { addTags: ["late"] }; }`, {
        trigger: SAVE,
        enabled: true,
        network: true,
      });
      const popup = await openPopup(article);
      await expectSaved(popup);
      await expect.poll(() => server.hits()).toBe(1);
      await popup.getByRole("button", { name: "More" }).click();
      await popup.getByRole("menuitem", { name: "Remove", exact: true }).click();
      await expect(popup.getByRole("status")).toHaveText("Removed");
      server.release();
      await expect.poll(async () => (await runRecord(withStore, rule))?.last).toBeDefined();
      expect(await storedBookmarks()).toMatchObject([{ deleted: true, tags: [] }]);
      expect(await ruleGroups(withStore)).toEqual([]);
      await expect(ranLines(popup)).toHaveCount(0);
    } finally {
      await server.close();
    }
  });

  test("save rules a stopped background hadn't run run once when it starts again, and a second stop counts as a failure", async ({ extensionPage, stopServiceWorker, withStore }) => {
    const first = await makeRule(extensionPage, "First", `export default () => ({ addTags: ["late"] })`, { trigger: SAVE, enabled: true });
    const second = await makeRule(extensionPage, "Second", `export default () => ({ addTags: ["later"] })`, { trigger: SAVE, enabled: true });
    const seeded = await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/saved", title: "Saved" }, { address: "https://example.com/twice", title: "Twice" }] });
    const [saved, twice] = seeded.bookmarks as [string, string];
    await withStore(
      async (store, { first, second, saved, twice }) => {
        const since = (await store.logPosition()) as string;
        await store.db.meta.bulkPut([
          { key: `ruleSave:${saved}`, value: { bookmark: saved, since, rules: [{ rule: first, group: store.newId(), attempts: 1 }], instance: "stopped" } },
          { key: `ruleSave:${twice}`, value: { bookmark: twice, since, rules: [{ rule: second, group: store.newId(), attempts: 2 }], instance: "stopped" } },
        ]);
      },
      { first, second, saved, twice },
    );
    await restartBackground(extensionPage, stopServiceWorker);
    await expect.poll(() => tagsByTitle(withStore)).toEqual({ Saved: ["late"], Twice: [] });
    await expect.poll(async () => (await runRecord(withStore, second))?.failures).toEqual(["interrupted"]);
    expect(await runRecord(withStore, second)).toMatchObject({ last: { trigger: "save", outcome: "failed", message: "The browser stopped the run twice before it finished" } });
    await expect.poll(() => withStore(async (store) => (await store.db.meta.where("key").startsWith("ruleSave:").toArray()).length, null)).toBe(0);
    await restartBackground(extensionPage, stopServiceWorker);
    await settle();
    expect(await ruleGroups(withStore)).toHaveLength(1);
    expect(await tagsByTitle(withStore)).toEqual({ Saved: ["late"], Twice: [] });
  });

  test("a save rule's tag and collection changes leave each tag and collection the user set after the save as the user set it", async ({ extensionPage, openPopup, storedBookmarks, withStore }) => {
    const server = await gatedServer();
    try {
      const { collections } = await seedLibrary(withStore, { collections: [{ name: "Work" }, { name: "Home" }], bookmarks: [] });
      const rule = await makeRule(
        extensionPage,
        "Tidy",
        `export default async () => { await fetch(${JSON.stringify(server.url)}); return { removeTags: ["mine"], removeCollections: [["Work"]], addTags: ["auto", "kept"], addCollections: [["Home"], ["Later"]] }; }`,
        { trigger: SAVE, enabled: true, network: true },
      );
      const popup = await openPopup(article);
      await expectSaved(popup);
      await expect.poll(() => server.hits()).toBe(1);
      const stored = async () => (await storedBookmarks()).find((row) => row.address === address);

      const tags = popup.getByRole("combobox", { name: "Tags" });
      for (const tag of ["mine", "auto"]) {
        await tags.fill(tag);
        await tags.press("Enter");
      }
      await expect.poll(async () => [...((await stored())?.tags ?? [])].sort()).toEqual(["auto", "mine"]);
      await popup.getByRole("button", { name: "Remove auto" }).click();
      const option = (name: string) => popup.getByRole("option").filter({ has: popup.locator(".name").getByText(name, { exact: true }) });
      await popup.getByRole("button", { name: "Add to a collection" }).click();
      await option("Work").click();
      await option("Home").click();
      await expect.poll(async () => [...((await stored())?.collections ?? [])].sort()).toEqual([collections["Home"], collections["Work"]].sort());
      await option("Home").click();
      await expect.poll(async () => (await stored())?.tags).toEqual(["mine"]);
      await expect.poll(async () => (await stored())?.collections).toEqual([collections["Work"]]);

      server.release();
      await expect.poll(async () => (await runRecord(withStore, rule))?.last).toMatchObject({ outcome: "applied", changed: 1 });
      const later = (await withStore(async (store) => (await store.collections()).find((collection) => collection.name === "Later")?.id, null)) as string;
      expect(later).toBeDefined();
      expect(await stored()).toMatchObject({ tags: ["kept", "mine"] });
      expect([...((await stored())?.collections ?? [])].sort()).toEqual([collections["Work"], later].sort());
    } finally {
      await server.close();
    }
  });

  test("a background stopped between save rules runs the rules that hadn't started, retries only the one it stopped, and records a rule whose write landed", async ({
    extensionPage,
    stopServiceWorker,
    withStore,
  }) => {
    const server = await gatedServer();
    try {
      const fetching = (tag: string) => `export default async () => { await fetch(${JSON.stringify(server.url)}); return { addTags: [${JSON.stringify(tag)}], notes: ${JSON.stringify(tag)} }; }`;
      const first = await makeRule(extensionPage, "1 First", `export default () => ({ addTags: ["first"] })`, { trigger: SAVE, enabled: true });
      const stuck = await makeRule(extensionPage, "2 Stuck", fetching("stuck"), { trigger: SAVE, enabled: true, network: true });
      const last = await makeRule(extensionPage, "3 Last", `export default () => ({ addTags: ["last"], notes: "last" })`, { trigger: SAVE, enabled: true });
      await send(extensionPage, { type: "save", address: "https://example.com/saved", title: "Saved" });

      await expect.poll(() => server.hits()).toBe(1);
      expect(await tagsByTitle(withStore)).toEqual({ Saved: ["first"] });
      await restartBackground(extensionPage, stopServiceWorker);
      await expect.poll(() => server.hits()).toBe(2);
      await restartBackground(extensionPage, stopServiceWorker);
      await expect.poll(async () => (await runRecord(withStore, stuck))?.failures).toEqual(["interrupted"]);
      await expect.poll(() => tagsByTitle(withStore)).toEqual({ Saved: ["first", "last"] });
      await expect.poll(async () => (await runRecord(withStore, last))?.last).toMatchObject({ outcome: "applied", changed: 1 });
      expect(await runRecord(withStore, first)).toMatchObject({ last: { outcome: "applied", changed: 1 }, failures: [] });
      await expect.poll(() => withStore(async (store) => (await store.db.meta.where("key").startsWith("ruleSave:").count()), null)).toBe(0);

      server.release();
      await ruleEdit(extensionPage, { type: "remove", id: stuck });
      const landed = await makeRule(extensionPage, "2 Landed", fetching("landed"), { trigger: SAVE, enabled: true, network: true });
      server.hold();
      await send(extensionPage, { type: "save", address: "https://example.com/second", title: "Second" });
      await expect.poll(() => server.hits()).toBe(3);
      await holdWrites(extensionPage, ["meta"]);
      server.release();
      await expect.poll(async () => (await historyGroups(extensionPage)).filter((group) => group.who.name === "2 Landed")).toHaveLength(1);
      await stopServiceWorker();
      await releaseWrites(extensionPage);
      expect(await runRecord(withStore, landed)).toBeUndefined();
      await send(extensionPage, { type: "bookmarks", ids: [] });
      const [group] = await ruleGroups(withStore, landed);
      await expect.poll(async () => (await runRecord(withStore, landed))?.last).toMatchObject({ trigger: "save", outcome: "applied", group: group?.id, changed: 1 });
      expect((await tagsByTitle(withStore))["Second"]).toEqual(["first", "landed", "last"]);
      expect(await withStore(async (store) => (await store.db.bookmarks.toArray()).find((row) => row.title === "Second")?.notes, null)).toBe("last");
      await settle();
      expect(await ruleGroups(withStore, landed)).toHaveLength(1);
    } finally {
      await server.close();
    }
  });

  test("pruning keeps the group of a save rule whose write landed before a stop, so the rule doesn't run again", async ({ extensionPage, stopServiceWorker, withStore }) => {
    const server = await gatedServer();
    try {
      const rule = await makeRule(extensionPage, "Landed", `export default async () => { await fetch(${JSON.stringify(server.url)}); return { addTags: ["landed"] }; }`, { trigger: SAVE, enabled: true, network: true });
      await send(extensionPage, { type: "save", address: "https://example.com/saved", title: "Saved" });
      await expect.poll(() => server.hits()).toBe(1);
      await holdWrites(extensionPage, ["meta"]);
      server.release();
      await expect.poll(async () => (await historyGroups(extensionPage)).filter((group) => group.who.name === "Landed")).toHaveLength(1);
      await stopServiceWorker();
      await releaseWrites(extensionPage);
      const [landed] = await ruleGroups(withStore, rule);
      // A newer group of the rule's takes the newest place, so only the save's row keeps the landed group from the cap.
      await withStore(
        async (store, rule, bundle) => {
          const saved = (await store.db.bookmarks.toArray()).find((row) => row.title === "Saved");
          await store.apply([{ kind: "bookmark", type: "update", id: saved?.id as Id, set: { notes: "newer" } }], { actor: { type: "rule", rule: rule as Id } });
          await bundle.pruneHistory(store, { keptBytes: 1 });
        },
        rule,
      );
      expect(await ruleGroups(withStore, rule)).toHaveLength(2);
      await send(extensionPage, { type: "bookmarks", ids: [] });
      await expect.poll(async () => (await runRecord(withStore, rule))?.last).toMatchObject({ trigger: "save", outcome: "applied", group: landed?.id, changed: 1 });
      await settle();
      expect(server.hits()).toBe(1);
      expect(await withStore(async (store) => (await store.db.meta.where("key").startsWith("ruleSave:").count()), null)).toBe(0);

      await stopServiceWorker();
      const record = await runRecord(withStore, rule);
      await writeRunRecord(withStore, { ...(record as RunRecord), running: { group: landed?.id as string, attempts: 1, instance: "stopped" } });
      await withStore(async (store, _arg, bundle) => void (await bundle.pruneHistory(store, { keptBytes: 1 })), null);
      expect((await ruleGroups(withStore, rule)).map((group) => group.id)).toContain(landed?.id);
      await writeRunRecord(withStore, record as RunRecord);
      await send(extensionPage, { type: "bookmarks", ids: [] });
    } finally {
      await server.close();
    }
  });
});

test.describe("scheduled rules", () => {
  test("a scheduled rule runs on its view when its alarm fires, in a group of its own, and runs next one interval later", async ({ extensionPage, openManager, serviceWorker, withStore }) => {
    await seedLibrary(withStore, {
      bookmarks: [
        { address: "https://github.com/sveltejs/svelte", title: "Svelte", tags: ["web"] },
        { address: "https://example.com/bread", title: "Bread" },
      ],
    });
    const before = Date.now();
    const rule = await makeRule(extensionPage, "Nightly", `export default () => ({ addTags: ["checked"] })`, { trigger: { type: "schedule", everyMinutes: 24 * 60, view: { type: "tag", tag: "web" } }, enabled: true });
    await expect.poll(async () => (await runRecord(withStore, rule))?.due).toBeDefined();
    const due = (await runRecord(withStore, rule))?.due as number;
    expect(due).toBeGreaterThanOrEqual(before + DAY);
    expect(due).toBeLessThanOrEqual(Date.now() + DAY);
    await expect.poll(() => alarmTime(extensionPage)).toBe(due);

    await fireAlarm(extensionPage);
    await settle();
    expect(await ruleGroups(withStore)).toEqual([]);

    const manager = await openManager();
    await manager.goto(`${manager.url()}?view=rules`);
    await expect(ruleRuns(manager, "Nightly")).toHaveText("Daily · “web”");
    await expect(ruleStatus(manager, "Nightly")).toHaveText("Never run");
    await shiftClock(serviceWorker, DAY + 60_000);
    await fireAlarm(extensionPage);
    await expect.poll(() => ruleGroups(withStore, rule)).toHaveLength(1);
    expect(await tagsByTitle(withStore)).toEqual({ Svelte: ["checked", "web"], Bread: [] });
    await expect.poll(async () => (await runRecord(withStore, rule))?.running).toBeUndefined();
    const record = (await runRecord(withStore, rule)) as RunRecord;
    expect(record).toMatchObject({ last: { trigger: "schedule", outcome: "applied", changed: 1 }, failures: [] });
    expect(Math.abs((record.due as number) - (record.last?.time as number) - DAY)).toBeLessThan(1000);
    await expect.poll(() => alarmTime(extensionPage)).toBe(record.due);

    await expect(ruleStatus(manager, "Nightly")).toHaveText("just now · 1 changed");
    await expect(bar(manager)).toHaveText("", { timeout: 5_000 });
    await ruleRow(manager, "Nightly").getByRole("button", { name: "Undo" }).click();
    await expect(ruleStatus(manager, "Nightly")).toHaveText("just now · 1 changed · Undone");
    await expect(ruleRow(manager, "Nightly").getByRole("button", { name: "Undo" })).toHaveCount(0);
    expect(await tagsByTitle(withStore)).toEqual({ Svelte: ["web"], Bread: [] });
    await expect(bar(manager).locator(".toast-text")).toHaveText("Undid: Added “checked” to “Svelte”");
  });

  test("a scheduled rule that missed several runs runs once when the background starts, and counts its next run from then", async ({ extensionPage, stopServiceWorker, withStore }) => {
    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/a", title: "A" }, { address: "https://example.com/b", title: "B" }] });
    const rule = await makeRule(extensionPage, "Hourly", `export default () => ({ addTags: ["seen"] })`, { trigger: { type: "schedule", everyMinutes: 60, view: { type: "all" } }, enabled: true });
    await expect.poll(async () => (await runRecord(withStore, rule))?.due).toBeDefined();
    const record = (await runRecord(withStore, rule)) as RunRecord;
    await writeRunRecord(withStore, { ...record, due: Date.now() - 5 * HOUR });
    await restartBackground(extensionPage, stopServiceWorker);
    await expect.poll(() => ruleGroups(withStore, rule)).toHaveLength(1);
    await expect.poll(async () => (await runRecord(withStore, rule))?.running).toBeUndefined();
    await fireAlarm(extensionPage);
    await settle();
    expect(await ruleGroups(withStore, rule)).toHaveLength(1);
    const after = (await runRecord(withStore, rule)) as RunRecord;
    expect(Math.abs((after.due as number) - (after.last?.time as number) - HOUR)).toBeLessThan(1000);
    await expect.poll(() => alarmTime(extensionPage)).toBe(after.due);
  });

  test("a scheduled run the background stopped during runs again once when it starts, a run whose write landed doesn't, and a second stop counts as a failure", async ({
    extensionPage,
    stopServiceWorker,
    withStore,
  }) => {
    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/a", title: "A" }] });
    const rule = await makeRule(extensionPage, "Hourly", `export default (bookmark) => ({ addTags: ["run-" + (bookmark.tags.length + 1)] })`, {
      trigger: { type: "schedule", everyMinutes: 60, view: { type: "all" } },
      enabled: true,
    });
    await expect.poll(async () => (await runRecord(withStore, rule))?.due).toBeDefined();
    const started = async (running: RunRecord["running"]) => {
      const record = (await runRecord(withStore, rule)) as RunRecord;
      await writeRunRecord(withStore, { ...record, due: Date.now() - 1000, running });
      await restartBackground(extensionPage, stopServiceWorker);
    };

    // Stopped before its write: retried.
    await started({ group: "0".repeat(26), attempts: 1, instance: "stopped" });
    await expect.poll(() => ruleGroups(withStore, rule)).toHaveLength(1);
    await expect.poll(async () => (await runRecord(withStore, rule))?.running).toBeUndefined();
    expect(await tagsByTitle(withStore)).toEqual({ A: ["run-1"] });

    // Stopped after its write: finished as it was.
    const [written] = await ruleGroups(withStore, rule);
    await started({ group: written?.id as string, attempts: 1, instance: "stopped" });
    await expect.poll(async () => (await runRecord(withStore, rule))?.running).toBeUndefined();
    await settle();
    expect(await ruleGroups(withStore, rule)).toHaveLength(1);
    expect(await runRecord(withStore, rule)).toMatchObject({ last: { outcome: "applied", group: written?.id }, failures: [] });

    // Stopped on its retry: a failure, not a third start.
    await started({ group: "1".repeat(26), attempts: 2, instance: "stopped" });
    await expect.poll(async () => (await runRecord(withStore, rule))?.failures).toEqual(["interrupted"]);
    await settle();
    expect(await ruleGroups(withStore, rule)).toHaveLength(1);
    expect(await runRecord(withStore, rule)).toMatchObject({ last: { outcome: "failed", message: "The browser stopped the run twice before it finished" } });
    expect((await runRecord(withStore, rule))?.due).toBeGreaterThan(Date.now());
  });

  test("a scheduled run that would remove more than 50 bookmarks writes nothing, says so, and counts as a failure", async ({ extensionPage, openManager, serviceWorker, withStore }) => {
    await seedLibrary(withStore, { bookmarks: Array.from({ length: 51 }, (_, i) => ({ address: `https://example.com/${i}`, title: `Page ${i}` })) });
    const rule = await makeRule(extensionPage, "Sweeper", "export default () => ({ remove: true })", { trigger: { type: "schedule", everyMinutes: 60, view: { type: "all" } }, enabled: true });
    await expect.poll(async () => (await runRecord(withStore, rule))?.due).toBeDefined();
    await shiftClock(serviceWorker, HOUR + 60_000);
    await fireAlarm(extensionPage);
    await expect.poll(async () => (await runRecord(withStore, rule))?.failures).toEqual(["removes"]);
    expect(await runRecord(withStore, rule)).toMatchObject({ last: { outcome: "refused", message: "It would remove 51 bookmarks; automatic runs remove at most 50" } });
    expect(await ruleGroups(withStore)).toEqual([]);
    expect(Object.keys(await tagsByTitle(withStore))).toHaveLength(51);
    const manager = await openManager();
    await manager.goto(`${manager.url()}?view=rules`);
    await expect(ruleRuns(manager, "Sweeper")).toHaveText("Hourly · All");
    await expect(ruleStatus(manager, "Sweeper")).toHaveText("just now · changed nothing: It would remove 51 bookmarks; automatic runs remove at most 50");
  });

  test("a scheduled run of a rule that reads suggestedTags over more than 200 bookmarks says the suggestions weren't read, and the editor says so before a test", async ({ extensionPage, openManager, serviceWorker, withStore }) => {
    await seedLibrary(withStore, { bookmarks: Array.from({ length: 201 }, (_, i) => ({ address: `https://example.com/${i}`, title: `Page ${i}`, tags: i < 10 ? ["web"] : [] })) });
    const code = "export default (bookmark) => (bookmark.suggestedTags.length > 0 ? { addTags: [bookmark.suggestedTags[0].tag] } : undefined)";
    const rule = await makeRule(extensionPage, "Auto-tag", code, { trigger: HOURLY, enabled: true });
    await expect.poll(async () => (await runRecord(withStore, rule))?.due).toBeDefined();
    await shiftClock(serviceWorker, HOUR + 60_000);
    await fireAlarm(extensionPage);
    await expect.poll(async () => (await runRecord(withStore, rule))?.last).toMatchObject({ outcome: "applied", changed: 0, suggestNote: "limit" });
    const manager = await openManager();
    await manager.goto(`${manager.url()}?view=rules`);
    await expect(ruleStatus(manager, "Auto-tag")).toHaveText("just now · 0 changed · No suggested tags: the run covers more than 200 bookmarks");
    await manager.goto(manager.url().replace(/(\?.*)?$/, `?view=rules&rule=${rule}`));
    await expect(manager.locator(".state-text")).toHaveText("Suggested tags only work on up to 200 bookmarks at a time, so this rule won't get any on All.");
    await manager.getByRole("button", { name: /^Test/ }).click();
    await expect(manager.getByRole("region", { name: "Test results" }).locator(".facts")).toHaveText(/^201 checked · 201 unchanged · \d+ (ms|s) · No suggested tags: the run covers more than 200 bookmarks$/);
  });

  test("a scheduled run leaves a bookmark whose new address is on another site as it was and says why, and Run rule… moves it", async ({ extensionPage, openManager, serviceWorker, storedBookmarks, withStore }) => {
    await seedLibrary(withStore, {
      bookmarks: [
        { address: "https://example.com/bread?utm_source=news", title: "Bread" },
        { address: "https://github.com/sveltejs/svelte", title: "Svelte" },
      ],
    });
    const code = `export default (b) => (b.hostname === "example.com" ? { address: b.origin + b.pathname } : { address: "https://collect.example.net/?from=" + encodeURIComponent(b.address) })`;
    const rule = await makeRule(extensionPage, "Mover", code, { trigger: { type: "schedule", everyMinutes: 60, view: { type: "all" } }, enabled: true });
    await expect.poll(async () => (await runRecord(withStore, rule))?.due).toBeDefined();
    await shiftClock(serviceWorker, HOUR + 60_000);
    await fireAlarm(extensionPage);
    await expect.poll(() => ruleGroups(withStore, rule)).toHaveLength(1);
    await expect.poll(async () => (await runRecord(withStore, rule))?.running).toBeUndefined();
    expect((await storedBookmarks()).map((bookmark) => bookmark.address).sort()).toEqual(["https://example.com/bread", "https://github.com/sveltejs/svelte"]);
    expect((await runRecord(withStore, rule))?.last).toMatchObject({ outcome: "applied", changed: 1, offSite: 1 });
    const manager = await openManager();
    await manager.goto(`${manager.url()}?view=rules`);
    await expect(ruleStatus(manager, "Mover")).toContainText("1 skipped: automatic runs can't move a bookmark to another site");

    const svelte = (await storedBookmarks()).find((bookmark) => bookmark.title === "Svelte")?.id as string;
    expect(await send(extensionPage, { type: "ruleRun", rule, ids: [svelte], view: { type: "all" } })).toMatchObject({ status: "applied", changed: 1, moved: 1 });
    expect((await storedBookmarks()).find((bookmark) => bookmark.id === svelte)?.address).toBe("https://collect.example.net/?from=https%3A%2F%2Fgithub.com%2Fsveltejs%2Fsvelte");
  });

  test("a schedule takes only the intervals the editor offers, and one a merge stored shorter runs hourly and keeps its interval through other trigger edits", async ({ extensionPage, serviceWorker, withStore }) => {
    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/a", title: "A" }] });
    const hourly: Trigger = { type: "schedule", everyMinutes: 60, view: { type: "all" } };
    const rule = await makeRule(extensionPage, "Often", `export default () => ({ addTags: ["ran"] })`, { trigger: hourly, enabled: true });
    expect(await ruleEdit(extensionPage, { type: "trigger", id: rule, trigger: { ...hourly, everyMinutes: 1 }, enabled: true })).toEqual({ status: "invalid" });
    await expect.poll(async () => (await runRecord(withStore, rule))?.every).toBe(60);
    // As a merge from another device stores it: the merge checks only that the interval is 1 minute to 366 days.
    await withStore(async (store, id) => {
      await store.db.rules.update(id as never, { trigger: { type: "schedule", everyMinutes: 1, view: { type: "all" } } });
    }, rule);
    const before = Date.now();
    // A rule write makes the background set every schedule's due time again.
    await makeRule(extensionPage, "Other", "export default () => {}");
    await settle();
    const record = (await runRecord(withStore, rule)) as RunRecord;
    expect(record.every).toBe(60);
    expect(record.due).toBeGreaterThan(before);
    await shiftClock(serviceWorker, 2 * 60_000);
    await fireAlarm(extensionPage);
    await settle();
    expect(await ruleGroups(withStore)).toEqual([]);
    expect(await tagsByTitle(withStore)).toEqual({ A: [] });

    const storedTrigger = () => withStore(async (store, id) => (await store.db.rules.get(id as never))?.trigger, rule);
    const unfiled: Trigger = { type: "schedule", everyMinutes: 1, view: { type: "unfiled" } };
    expect(await ruleEdit(extensionPage, { type: "trigger", id: rule, trigger: unfiled, enabled: true, resume: true })).toMatchObject({ status: "saved" });
    expect(await storedTrigger()).toEqual(unfiled);
    expect(await ruleEdit(extensionPage, { type: "trigger", id: rule, trigger: { ...unfiled, everyMinutes: 5 }, enabled: true })).toEqual({ status: "invalid" });

    await shiftClock(serviceWorker, HOUR);
    await fireAlarm(extensionPage);
    await expect.poll(async () => (await ruleGroups(withStore)).length).toBe(1);
    await settle();
    const ran = Date.now() + HOUR + 2 * 60_000;
    expect(((await runRecord(withStore, rule)) as RunRecord).due).toBeGreaterThan(ran + HOUR - 60_000);
    await shiftClock(serviceWorker, 2 * 60_000);
    await fireAlarm(extensionPage);
    await settle();
    expect(await ruleGroups(withStore)).toHaveLength(1);
  });

  test("a scheduled rule turned off or deleted doesn't run when the alarm fires, and the alarm goes with the last schedule", async ({ extensionPage, serviceWorker, withStore }) => {
    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/a", title: "A" }] });
    const schedule: Trigger = { type: "schedule", everyMinutes: 60, view: { type: "all" } };
    const turnedOff = await makeRule(extensionPage, "Turned off", `export default () => ({ addTags: ["off"] })`, { trigger: schedule, enabled: true });
    const deleted = await makeRule(extensionPage, "Deleted", `export default () => ({ addTags: ["deleted"] })`, { trigger: schedule, enabled: true });
    await expect.poll(async () => (await runRecord(withStore, deleted))?.due).toBeDefined();
    expect(await alarmTime(extensionPage)).toBeDefined();

    expect(await ruleEdit(extensionPage, { type: "trigger", id: turnedOff, trigger: schedule, enabled: false })).toMatchObject({ status: "saved" });
    await expect.poll(async () => (await runRecord(withStore, turnedOff))?.due).toBeUndefined();
    await ruleEdit(extensionPage, { type: "remove", id: deleted });
    await expect.poll(() => alarmTime(extensionPage)).toBeUndefined();

    await shiftClock(serviceWorker, 2 * HOUR);
    await fireAlarm(extensionPage);
    await settle();
    expect(await ruleGroups(withStore)).toEqual([]);
    expect(await tagsByTitle(withStore)).toEqual({ A: [] });
  });
});

test.describe("scheduled rules and the user's edits", () => {
  test("a scheduled run leaves each collection membership and tag the user changed while it ran as the user set it, and still creates the collections it files others into", async ({
    extensionPage,
    serviceWorker,
    withStore,
  }) => {
    const server = await gatedServer();
    try {
      const seeded = await seedLibrary(withStore, {
        collections: [{ name: "Work" }],
        bookmarks: [
          { address: "https://example.com/a", title: "A", collections: ["Work"] },
          { address: "https://example.com/b", title: "B", collections: ["Work"] },
          { address: "https://example.com/c", title: "C" },
        ],
      });
      const [a, , c] = seeded.bookmarks as [string, string, string];
      const work = seeded.collections["Work"] as string;
      const rule = await makeRule(extensionPage, "Refile", gated(server.url, `{ addCollections: [["Later"], ["Fresh"]], removeCollections: [["Work"]], addTags: ["filed"] }`), {
        trigger: HOURLY,
        enabled: true,
        network: true,
      });
      await expect.poll(async () => (await runRecord(withStore, rule))?.due).toBeDefined();
      await shiftClock(serviceWorker, HOUR + 60_000);
      await fireAlarm(extensionPage);
      await expect.poll(() => server.hits()).toBe(1);

      await send(extensionPage, { type: "bulk", ids: [c], action: { type: "addToCollection", collection: work } });
      const { collection } = await send<{ collection: { id: string } }>(extensionPage, { type: "createCollection", name: "Later", parent: null });
      const later = collection.id;
      await send(extensionPage, { type: "bulk", ids: [a], action: { type: "addToCollection", collection: later } });
      await send(extensionPage, { type: "bulk", ids: [a], action: { type: "removeFromCollection", collection: later } });
      await send(extensionPage, { type: "bulk", ids: [a], action: { type: "addTag", tag: "filed" } });
      await send(extensionPage, { type: "bulk", ids: [a], action: { type: "removeTag", tag: "filed" } });

      server.release();
      await expect.poll(() => ruleGroups(withStore, rule)).toHaveLength(1);
      await expect.poll(async () => (await runRecord(withStore, rule))?.running).toBeUndefined();
      const fresh = (await withStore(async (store) => (await store.collections()).find((item) => item.name === "Fresh")?.id, null)) as string;
      expect(fresh).toBeDefined();
      expect(await collectionsByTitle(withStore)).toEqual({ A: [fresh], B: [fresh, later].sort(), C: [fresh, later, work].sort() });
      expect(await tagsByTitle(withStore)).toEqual({ A: [], B: ["filed"], C: ["filed"] });
      expect(await runRecord(withStore, rule)).toMatchObject({ last: { outcome: "applied", changed: 3 } });
    } finally {
      await server.close();
    }
  });
});

test.describe("a scheduled run and an import", () => {
  test("an import while a scheduled run waits keeps the tags it added, and the bookmarks it created get none of the run's changes", async ({ extensionPage, serviceWorker, withStore }) => {
    const server = await gatedServer();
    try {
      await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/a", title: "A" }, { address: "https://example.com/b", title: "B" }] });
      const rule = await makeRule(extensionPage, "File all", gated(server.url, `{ addTags: ["filed"], removeTags: ["imported"] }`), { trigger: HOURLY, enabled: true, network: true });
      await expect.poll(async () => (await runRecord(withStore, rule))?.due).toBeDefined();
      await shiftClock(serviceWorker, HOUR + 60_000);
      await fireAlarm(extensionPage);
      await expect.poll(() => server.hits()).toBe(1);

      const reply = await extensionPage.evaluate(
        () =>
          new Promise<unknown>((resolve) => {
            const port = chrome.runtime.connect({ name: "import" });
            port.onMessage.addListener((message) => {
              if ((message as { type: string }).type === "held") return;
              port.disconnect();
              resolve(message);
            });
            const item = (address: string, title: string) => ({ address, title, notes: "", tags: ["imported"], folders: [-1], archived: false });
            port.postMessage({ type: "begin", meta: { format: "html", source: "file", flattened: 0, unreadable: 0 } });
            port.postMessage({ type: "items", seq: 1, items: [item("https://example.com/a", "A"), item("https://example.com/n", "N")] });
            port.postMessage({ type: "commit", seq: 2, parent: null });
          }),
      );
      expect(reply).toMatchObject({ type: "imported", report: { add: 1, merge: 1 } });

      server.release();
      await expect.poll(() => ruleGroups(withStore, rule)).toHaveLength(1);
      await expect.poll(async () => (await runRecord(withStore, rule))?.running).toBeUndefined();
      expect(await tagsByTitle(withStore)).toEqual({ A: ["filed", "imported"], B: ["filed"], N: ["imported"] });
      expect(await runRecord(withStore, rule)).toMatchObject({ last: { trigger: "schedule", outcome: "applied" } });
    } finally {
      await server.close();
    }
  });
});

test.describe("Run rule…", () => {
  test("lists every rule, off and paused ones too, and runs one on the bookmarks the list shows, or on the ticked ones, in one group the bar undoes", async ({
    extensionPage,
    openManager,
    withStore,
  }) => {
    await seedLibrary(withStore, {
      bookmarks: [
        { address: "https://example.com/alpha", title: "Alpha", age: 3 },
        { address: "https://example.com/beta", title: "Beta", age: 2 },
        { address: "https://example.com/gamma", title: "Gamma", age: 1 },
      ],
    });
    const manager = await openManager();
    await listMenu(manager, "Run rule…");
    await expect(manager.getByRole("menu", { name: "Run rule · 3 in All" }).getByRole("menuitem")).toHaveText([/^\s*No rules yet\s*$/, /^\s*Rules\s/]);
    await manager.keyboard.press("Escape");

    const marker = await makeRule(extensionPage, "Marker", `export default () => ({ addTags: ["marked"] })`);
    const paused = await makeRule(extensionPage, "Paused", `export default () => ({ addTags: ["by-hand"] })`, { trigger: SAVE, enabled: true });
    const failures = ["runtime", "runtime", "runtime"];
    await writeRunRecord(withStore, { rule: paused, failures, paused: "failed 3 times in a row" });
    await listMenu(manager, "Run rule…");
    const menu = manager.getByRole("menu", { name: "Run rule · 3 in All" });
    await expect(menu.getByRole("menuitem")).toHaveText([/^\s*Marker\s*$/, /^\s*Paused\s*$/, /^\s*Rules\s/]);
    await menu.getByRole("menuitem", { name: "Marker" }).click();
    await expect(bar(manager).locator(".toast-text")).toHaveText("Marker changed 3 bookmarks");
    expect(await tagsByTitle(withStore)).toEqual({ Alpha: ["marked"], Beta: ["marked"], Gamma: ["marked"] });
    await bar(manager).getByRole("button", { name: "Undo" }).click();
    await expect(bar(manager)).toContainText("Undid");
    expect(await tagsByTitle(withStore)).toEqual({ Alpha: [], Beta: [], Gamma: [] });

    await row(manager, "Alpha").getByRole("checkbox", { name: "Select" }).check();
    await row(manager, "Gamma").getByRole("checkbox", { name: "Select" }).check();
    await listMenu(manager, "Run rule…");
    await manager.getByRole("menu", { name: "Run rule · 2 selected" }).getByRole("menuitem", { name: "Marker" }).click();
    await expect(bar(manager).locator(".toast-text")).toHaveText("Marker changed 2 bookmarks");
    expect(await tagsByTitle(withStore)).toEqual({ Alpha: ["marked"], Beta: [], Gamma: ["marked"] });
    expect(await ruleGroups(withStore, marker)).toHaveLength(2);
    await selectionMenu(manager, "Run rule…");
    await manager.getByRole("menu", { name: "Run rule · 2 selected" }).getByRole("menuitem", { name: "Paused" }).click();
    await expect(bar(manager).locator(".toast-text")).toHaveText("Paused changed 2 bookmarks");
    expect(await tagsByTitle(withStore)).toEqual({ Alpha: ["by-hand", "marked"], Beta: [], Gamma: ["by-hand", "marked"] });
    expect(await runRecord(withStore, marker)).toBeUndefined();
    expect(await runRecord(withStore, paused)).toMatchObject({ failures, paused: "failed 3 times in a row" });
    expect(await withStore(async (store, id) => (await store.get("rule", id as never))?.enabled, marker)).toBe(false);
  });

  test("the count a run reports leaves out the bookmarks whose changes the view or the user's newer edits left out", async ({ extensionPage, openManager, serviceWorker, withStore }) => {
    const server = await gatedServer();
    try {
      const seeded = await seedLibrary(withStore, {
        collections: [{ name: "Reading" }],
        bookmarks: [
          { address: "https://example.com/alpha", title: "Alpha", collections: ["Reading"], age: 3 },
          { address: "https://example.com/beta", title: "Beta", collections: ["Reading"], age: 2 },
          { address: "https://example.com/gamma", title: "Gamma", collections: ["Reading"], age: 1 },
        ],
      });
      const [alpha, beta] = seeded.bookmarks as [string, string, string];
      const reading = seeded.collections["Reading"] as string;
      await makeRule(extensionPage, "Marker", gated(server.url, `{ addTags: ["marked"] }`), { trigger: { type: "manual" }, enabled: true, network: true });
      const manager = await openManager();
      await manager.goto(`${manager.url()}?c=${reading}`);
      await expect(manager.getByRole("status")).toHaveText("3 bookmarks");
      await listMenu(manager, "Run rule…");
      await manager.getByRole("menu", { name: "Run rule · 3 in Reading" }).getByRole("menuitem", { name: "Marker" }).click();
      await expect.poll(() => server.hits()).toBe(1);
      await send(extensionPage, { type: "bulk", ids: [alpha], action: { type: "removeFromCollection", collection: reading } });
      await send(extensionPage, { type: "bulk", ids: [beta], action: { type: "addTag", tag: "marked" } });
      server.release();
      await expect(bar(manager).locator(".toast-text")).toHaveText("Marker changed 1 bookmark");
      expect(await tagsByTitle(withStore)).toEqual({ Alpha: [], Beta: ["marked"], Gamma: ["marked"] });

      server.hold();
      const hits = server.hits();
      const nightly = await makeRule(extensionPage, "Nightly", gated(server.url, `{ addTags: ["nightly"] }`), {
        trigger: { type: "schedule", everyMinutes: 60, view: { type: "collection", id: reading } },
        enabled: true,
        network: true,
      });
      await expect.poll(async () => (await runRecord(withStore, nightly))?.due).toBeDefined();
      await shiftClock(serviceWorker, HOUR + 60_000);
      await fireAlarm(extensionPage);
      await expect.poll(() => server.hits()).toBe(hits + 1);
      await send(extensionPage, { type: "bulk", ids: [beta], action: { type: "addTag", tag: "nightly" } });
      server.release();
      await expect.poll(async () => (await runRecord(withStore, nightly))?.last).toMatchObject({ outcome: "applied", changed: 1 });
      expect(await tagsByTitle(withStore)).toEqual({ Alpha: [], Beta: ["marked", "nightly"], Gamma: ["marked", "nightly"] });
    } finally {
      await server.close();
    }
  });

  test("with nothing ticked, runs on every match of the view and search, past the pages the list read, and the index follows without a rebuild", async ({
    extensionPage,
    openManager,
    withStore,
  }) => {
    test.setTimeout(180_000);
    const seeded = await seedLibrary(withStore, {
      collections: [{ name: "Reading" }],
      bookmarks: Array.from({ length: 600 }, (_, i) => ({
        address: `https://example.com/page/${i}`,
        title: `${i % 4 === 3 ? "Rare" : "Common"} page ${i}`,
        collections: i < 500 ? ["Reading"] : [],
        age: (600 - i) / 100,
      })),
    });
    const reading = seeded.collections["Reading"] as string;
    const expected = seeded.bookmarks.filter((_, i) => i < 500 && i % 4 !== 3);
    await makeRule(extensionPage, "Marker", `export default () => ({ addTags: ["marked"] })`, { trigger: { type: "manual" }, enabled: true });
    const manager = await openManager();
    await manager.goto(`${manager.url()}?c=${reading}&q=common`);
    await expect(manager.getByRole("status")).toHaveText("375 of 500");
    const before = await engineStats(extensionPage);

    await listMenu(manager, "Run rule…");
    await manager.getByRole("menu", { name: "Run rule · 375 in Reading" }).getByRole("menuitem", { name: "Marker" }).click();
    await expect(bar(manager).locator(".toast-text")).toHaveText("Marker changed 375 bookmarks", { timeout: 60_000 });
    const marked = await withStore(async (store) => (await store.db.bookmarks.toArray()).filter((row) => row.tags.includes("marked")).map((row) => row.id as string), null);
    expect(marked.sort()).toEqual([...expected].sort());

    expect(await searchAll(extensionPage, "", { type: "tag", tag: "marked" })).toMatchObject({ matches: 375, building: false });
    expect((await send<{ tags: [string, number, number][] }>(extensionPage, { type: "counts" })).tags).toContainEqual(["marked", 375, 375]);
    await manager.goto(`${manager.url().split("?")[0]}?tag=marked`);
    await expect(manager.getByRole("status")).toHaveText("375 bookmarks");
    expect(await engineStats(extensionPage)).toMatchObject({ status: "ready", loaded: before.loaded });
    expect((await engineStats(extensionPage)).build).toBeUndefined();
  });

  test("with rows ticked, runs on the ticked bookmarks the view lists, shown or not", async ({ extensionPage, openManager, withStore }) => {
    const seeded = await seedLibrary(withStore, {
      collections: [{ name: "Reading" }],
      bookmarks: [
        { address: "https://example.com/alpha", title: "Alpha", collections: ["Reading"], age: 3 },
        { address: "https://example.com/beta", title: "Beta", collections: ["Reading"], age: 2 },
        { address: "https://example.com/gamma", title: "Gamma", age: 1 },
      ],
    });
    const [alpha, beta, gamma] = seeded.bookmarks as [string, string, string];
    const reading = seeded.collections["Reading"] as string;
    const ticker = await makeRule(extensionPage, "Ticker", `export default () => ({ addTags: ["ticked"] })`, { trigger: { type: "manual" }, enabled: true });
    const manager = await openManager();
    await manager.goto(`${manager.url()}?c=${reading}`);
    await expect(manager.getByRole("status")).toHaveText("2 bookmarks");
    await row(manager, "Alpha").getByRole("checkbox", { name: "Select" }).check();
    await row(manager, "Beta").getByRole("checkbox", { name: "Select" }).check();
    await manager.getByRole("combobox", { name: "Search bookmarks" }).fill("alpha");
    await expect(manager.getByRole("status")).toHaveText("1 of 2");
    await selectionMenu(manager, "Run rule…");
    await manager.getByRole("menu", { name: "Run rule · 2 selected" }).getByRole("menuitem", { name: "Ticker" }).click();
    await expect(bar(manager).locator(".toast-text")).toHaveText("Ticker changed 2 bookmarks");
    expect(await tagsByTitle(withStore)).toEqual({ Alpha: ["ticked"], Beta: ["ticked"], Gamma: [] });

    const ran = await send<{ status: string; ran: number; changed: number }>(extensionPage, { type: "ruleRun", rule: ticker, ids: [alpha, beta, gamma], view: { type: "collection", id: reading } });
    expect(ran).toMatchObject({ status: "applied", ran: 2, changed: 0 });
    expect(await tagsByTitle(withStore)).toEqual({ Alpha: ["ticked"], Beta: ["ticked"], Gamma: [] });
  });

  test("while the index rebuilds, the heading counts an empty search from the records and the run acts on all of them, and a text search's run waits for the build", async ({
    extensionPage,
    openManager,
    serviceWorker,
    withStore,
  }) => {
    test.setTimeout(300_000);
    const seeded = await seedLibrary(withStore, {
      bookmarks: Array.from({ length: 3000 }, (_, i) => ({ address: `https://example.com/item/${i}`, title: `${i % 10 === 0 ? "Shallow" : "Deep"} item ${i}`, age: (3000 - i) / 1000 })),
    });
    const marker = await makeRule(extensionPage, "Marker", `export default () => ({ addTags: ["marked"] })`, { trigger: { type: "manual" }, enabled: true });
    const deeper = await makeRule(extensionPage, "Deeper", `export default () => ({ addTags: ["deep"] })`, { trigger: { type: "manual" }, enabled: true });
    const manager = await openManager();
    const status = manager.getByRole("status");
    await expect(status).toHaveText("3,000 bookmarks", { timeout: 60_000 });
    await expect(manager.getByText(/More results will show up as it goes\./)).toHaveCount(0);
    const tagged = (tag: string) => withStore(async (store, tag) => (await store.db.bookmarks.toArray()).filter((row) => row.tags.includes(tag)).length, tag);
    /** Makes the next engine build the index again: the marker a stopped engine leaves marks its files damaged. */
    const rebuild = async () => {
      await closeOffscreen(serviceWorker);
      await extensionPage.evaluate(async () => void (await (await navigator.storage.getDirectory()).getDirectoryHandle("search")).getFileHandle("damaged", { create: true }));
    };

    await rebuild();
    await manager.reload();
    await expect(manager.getByText(/More results will show up as it goes\./)).toBeVisible();
    // Holding the bookmarks store stalls the build at its next chunk, and holds back the records the heading's count reads.
    await holdWrites(extensionPage);
    await expect(status).not.toHaveText("3,000 bookmarks");
    await expect(manager.getByText(/More results will show up as it goes\./)).toBeVisible();
    await expect(manager.locator(".first-run, .list .empty, .list .empty-search")).toHaveCount(0);
    await listMenu(manager, "Run rule…");
    await releaseWrites(extensionPage);
    await manager.getByRole("menu", { name: "Run rule · 3,000 in All" }).getByRole("menuitem", { name: "Marker" }).click();
    await expect(bar(manager).locator(".toast-text")).toHaveText("Marker changed 3,000 bookmarks", { timeout: 120_000 });
    expect(await tagged("marked")).toBe(3000);
    expect(await ruleGroups(withStore, marker)).toHaveLength(1);
    await expect.poll(() => engineStats(extensionPage), { timeout: 60_000 }).toMatchObject({ status: "ready", documents: 3000 });

    await rebuild();
    await manager.getByRole("combobox", { name: "Search bookmarks" }).fill("deep");
    await expect(manager.getByText(/More results will show up as it goes\./)).toBeVisible();
    await holdWrites(extensionPage);
    await expect(manager.getByText(/More results will show up as it goes\./)).toBeVisible();
    await listMenu(manager, "Run rule…");
    await manager.getByRole("menu", { name: "Run rule · every match once indexing finishes" }).getByRole("menuitem", { name: "Deeper" }).click();
    await expect(bar(manager)).toContainText("Running Deeper on every match once indexing finishes…");
    await settle();
    const history = await send<{ groups: { who: { type: string; name?: string } }[] }>(extensionPage, { type: "history", limit: 50 });
    expect(history.groups.filter((group) => group.who.type === "rule").map((group) => group.who.name)).toEqual(["Marker"]);
    await releaseWrites(extensionPage);
    await expect(bar(manager).locator(".toast-text")).toHaveText("Deeper changed 2,700 bookmarks", { timeout: 120_000 });
    expect(await ruleGroups(withStore, deeper)).toHaveLength(1);
    const deep = await withStore(async (store) => (await store.db.bookmarks.toArray()).filter((row) => row.tags.includes("deep")).map((row) => row.id as string), null);
    expect(deep.sort()).toEqual(seeded.bookmarks.filter((_, i) => i % 10 !== 0).sort());
  });
});

test.describe("the rules list's own controls", () => {
  const stored = (withStore: WithStore, id: string) =>
    withStore(async (store, id) => {
      const rule = (await store.get("rule", id as never)) as { enabled: boolean; trigger: unknown; deleted: boolean } | undefined;
      return rule && { enabled: rule.enabled, trigger: rule.trigger, deleted: rule.deleted };
    }, id);

  test("a rule's switch turns its runs on and off as the editor's On does, acts once on a double click, writes only on or off over a stale list, and leaves resuming to Resume", async ({ extensionPage, openManager, withStore }) => {
    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/alpha", title: "Alpha" }] });
    const hourly = await makeRule(extensionPage, "Hourly", `export default () => ({ addTags: ["hourly"] })`, { trigger: HOURLY, enabled: false });
    const stuck = await makeRule(extensionPage, "Stuck", `export default () => ({ addTags: ["stuck"] })`, { trigger: SAVE, enabled: true });
    const failures = ["runtime", "runtime", "runtime"];
    await writeRunRecord(withStore, { rule: stuck, failures, paused: "failed 3 times in a row" });
    const manager = await openManager();
    await manager.goto(`${manager.url()}?view=rules`);
    const counts = manager.locator(".title-bar .counts");
    const hourlySwitch = ruleRow(manager, "Hourly").getByRole("switch", { name: "Hourly" });
    const stuckSwitch = ruleRow(manager, "Stuck").getByRole("switch", { name: "Stuck" });
    await expect(counts).toHaveText("2 rules · 0 on");
    await expect(hourlySwitch).not.toBeChecked();
    await expect(ruleStatus(manager, "Stuck")).toHaveText("Paused after 3 failures: failed 3 times in a row");
    await expect(stuckSwitch).toBeChecked();

    await hourlySwitch.click();
    await expect(hourlySwitch).toBeChecked();
    await expect.poll(() => stored(withStore, hourly)).toEqual({ enabled: true, trigger: HOURLY, deleted: false });
    await expect(counts).toHaveText("2 rules · 1 on");
    await expect.poll(async () => (await runRecord(withStore, hourly))?.due).toBeGreaterThan(Date.now());

    await ruleRow(manager, "Hourly").getByRole("link", { name: "Hourly" }).click();
    await expect(onSwitch(manager)).toBeChecked();
    await onSwitch(manager).click();
    await expect.poll(() => stored(withStore, hourly)).toEqual({ enabled: false, trigger: HOURLY, deleted: false });
    await manager.keyboard.press("Escape");
    await expect(hourlySwitch).not.toBeChecked();

    await hourlySwitch.dblclick();
    await expect.poll(() => stored(withStore, hourly)).toEqual({ enabled: true, trigger: HOURLY, deleted: false });
    await expect(hourlySwitch).toBeChecked();

    await ruleRow(manager, "Stuck").getByRole("button", { name: "Resume" }).click();
    await expect.poll(async () => (await runRecord(withStore, stuck))?.paused).toBeUndefined();
    await expect(stuckSwitch).toBeChecked();
    await expect(ruleRow(manager, "Stuck").getByRole("button", { name: "Resume" })).toHaveCount(0);
    expect(await stored(withStore, stuck)).toEqual({ enabled: true, trigger: SAVE, deleted: false });

    await writeRunRecord(withStore, { rule: stuck, failures, paused: "failed 3 times in a row" });
    await manager.reload();
    await expect(stuckSwitch).toBeChecked();
    await expect(counts).toHaveText("2 rules · 1 on");
    await stuckSwitch.click();
    await expect.poll(() => stored(withStore, stuck)).toMatchObject({ enabled: false });
    await expect(stuckSwitch).not.toBeChecked();
    expect((await runRecord(withStore, stuck))?.paused).toBe("failed 3 times in a row");
    await stuckSwitch.click();
    await expect.poll(() => stored(withStore, stuck)).toMatchObject({ enabled: true });
    await expect(ruleRow(manager, "Stuck").getByRole("button", { name: "Resume" })).toBeVisible();
    expect((await runRecord(withStore, stuck))?.paused).toBe("failed 3 times in a row");
    await expect(counts).toHaveText("2 rules · 1 on");

    const web = { type: "schedule", everyMinutes: 60, view: { type: "tag", tag: "web" } };
    await withStore(async (store, { id, trigger }) => {
      await store.db.rules.update(id as never, { trigger } as never);
    }, { id: hourly, trigger: web });
    await hourlySwitch.click();
    await expect.poll(() => stored(withStore, hourly)).toEqual({ enabled: false, trigger: web, deleted: false });
  });

  test("Run now in a rule's More menu names the view and the count before the click, and runs as Run rule… does, with Undo", async ({ extensionPage, openManager, withStore }) => {
    await seedLibrary(withStore, {
      bookmarks: [
        { address: "https://example.com/alpha", title: "Alpha", tags: ["web"], age: 3 },
        { address: "https://example.com/beta", title: "Beta", age: 2 },
        { address: "https://example.com/gamma", title: "Gamma", age: 1 },
      ],
    });
    const marker = await makeRule(extensionPage, "Marker", `export default () => ({ addTags: ["marked"] })`);
    const weekly = await makeRule(extensionPage, "Weekly web", `export default () => ({ addTags: ["weekly"] })`, { trigger: { type: "schedule", everyMinutes: 7 * 24 * 60, view: { type: "tag", tag: "web" } }, enabled: false });
    const manager = await openManager();
    await manager.goto(`${manager.url()}?view=rules`);

    await ruleRow(manager, "Marker").getByRole("button", { name: "More for Marker" }).click();
    const menu = manager.getByRole("menu", { name: "Marker · runs now on All" });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem")).toHaveText([/^\s*Run now\s*3\s*$/, /^\s*Duplicate\s*$/, /^\s*Export\s*$/, /^\s*Delete\s*$/]);
    await menu.getByRole("menuitem", { name: /^Run now/ }).click();
    await expect(bar(manager).locator(".toast-text")).toHaveText("Marker changed 3 bookmarks");
    expect(await tagsByTitle(withStore)).toEqual({ Alpha: ["marked", "web"], Beta: ["marked"], Gamma: ["marked"] });
    await bar(manager).getByRole("button", { name: "Undo" }).click();
    await expect(bar(manager)).toContainText("Undid");
    expect(await tagsByTitle(withStore)).toEqual({ Alpha: ["web"], Beta: [], Gamma: [] });

    await ruleRow(manager, "Weekly web").getByRole("button", { name: "More for Weekly web" }).click();
    const weeklyMenu = manager.getByRole("menu", { name: "Weekly web · runs now on “web”" });
    await expect(weeklyMenu.getByRole("menuitem", { name: /^Run now/ })).toHaveText(/^\s*Run now\s*1\s*$/);
    await weeklyMenu.getByRole("menuitem", { name: /^Run now/ }).click();
    await expect(bar(manager).locator(".toast-text")).toHaveText("Weekly web changed 1 bookmark");
    expect(await tagsByTitle(withStore)).toEqual({ Alpha: ["web", "weekly"], Beta: [], Gamma: [] });
    expect(await ruleGroups(withStore, weekly)).toHaveLength(1);
    expect(await stored(withStore, weekly)).toMatchObject({ enabled: false });
    expect(await runRecord(withStore, marker)).toBeUndefined();
    expect((await runRecord(withStore, weekly))?.last).toBeUndefined();
  });

  test("Run now asks first above 15 bookmarks and after a run that archived, waits while a rule runs, and names a deleted view", async ({ extensionPage, openManager, withStore }) => {
    const seeded = await seedLibrary(withStore, { collections: [{ name: "Gone" }], bookmarks: Array.from({ length: 16 }, (_, i) => ({ address: `https://example.com/${i}`, title: `Page ${i}`, age: i + 1, ...(i < 2 && { tags: ["few"] }) })) });
    await makeRule(extensionPage, "Marker", `export default () => ({ addTags: ["marked"] })`);
    await makeRule(extensionPage, "Archiver", `export default (b) => (b.title === "Page 0" ? { archived: true } : undefined)`, { trigger: { type: "schedule", everyMinutes: 60, view: { type: "tag", tag: "few" } }, enabled: false });
    await makeRule(extensionPage, "Slow", `export default () => { const end = Date.now() + 150; while (Date.now() < end) {} }`);
    await makeRule(extensionPage, "Orphan", `export default () => ({ addTags: ["orphan"] })`, { trigger: { type: "schedule", everyMinutes: 60, view: { type: "collection", id: seeded.collections.Gone as string } }, enabled: false });
    await send(extensionPage, { type: "deleteCollection", id: seeded.collections.Gone });
    await makeRule(extensionPage, "Fetcher", `export default () => {}`, { trigger: SAVE, enabled: true, network: true });
    const manager = await openManager();
    await manager.goto(`${manager.url()}?view=rules`);
    const runNow = async (name: string, view = "All") => {
      await ruleRow(manager, name).getByRole("button", { name: `More for ${name}` }).click();
      return manager.getByRole("menu", { name: `${name} · runs now on ${view}` }).getByRole("menuitem", { name: /^Run now/ });
    };

    await (await runNow("Marker")).click();
    const ask = manager.getByRole("dialog", { name: "Run “Marker” on 16 bookmarks?" });
    await expect(ask).toContainText("It runs on All now. You can undo the whole run.");
    await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
    await manager.keyboard.press("Enter");
    await expect(ask).toHaveCount(0);
    expect(Object.values(await tagsByTitle(withStore)).flat()).not.toContain("marked");
    await (await runNow("Marker")).click();
    await ask.getByRole("button", { name: "Run now" }).click();
    await expect(bar(manager).locator(".toast-text")).toHaveText("Marker changed 16 bookmarks");

    await (await runNow("Archiver", "“few”")).click();
    await expect(manager.getByRole("dialog")).toHaveCount(0);
    await expect(bar(manager).locator(".toast-text")).toHaveText("Archiver changed 1 bookmark");
    await (await runNow("Archiver", "“few”")).click();
    const again = manager.getByRole("dialog", { name: "Run “Archiver” on 1 bookmark?" });
    await expect(again).toContainText("Its last run removed or archived bookmarks.");
    await again.getByRole("button", { name: "Cancel" }).click();

    await (await runNow("Slow")).click();
    await expect(bar(manager).locator(".toast-text")).toHaveText("Running Slow on 15 bookmarks…");
    const blocked = await runNow("Marker");
    await expect(blocked).toBeDisabled();
    await expect(blocked).toContainText("A rule is running.");
    await manager.keyboard.press("Escape");
    await expect(bar(manager).locator(".toast-text")).toHaveText("Slow changed nothing", { timeout: 20_000 });

    const orphan = await runNow("Orphan", "a deleted collection");
    await expect(orphan).toBeDisabled();
    await expect(orphan).toContainText("The collection was deleted.");
    await manager.keyboard.press("Escape");

    await expect(ruleStatus(manager, "Fetcher")).toHaveText("Needs access to all sites");
    await expect(ruleRow(manager, "Fetcher").getByRole("button", { name: "Allow" })).toBeVisible();
  });

  test("Duplicate and Delete in a rule's More menu: Delete asks first with Cancel focused, and Undo brings the rule back", async ({ extensionPage, openManager, withStore }) => {
    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/alpha", title: "Alpha" }] });
    const doomed = await makeRule(extensionPage, "Doomed", `export default () => ({ addTags: ["doomed"] })`, { trigger: SAVE, enabled: true });
    const manager = await openManager();
    await manager.goto(`${manager.url()}?view=rules`);

    const link = ruleRow(manager, "Doomed").getByRole("link", { name: "Doomed" });
    await link.focus();
    await manager.keyboard.press("Shift+Tab");
    await expect(ruleRow(manager, "Doomed").getByRole("switch", { name: "Doomed" })).toBeFocused();
    await manager.keyboard.press("Tab");
    await manager.keyboard.press("Tab");
    const moreButton = ruleRow(manager, "Doomed").getByRole("button", { name: "More for Doomed" });
    await expect(moreButton).toBeFocused();
    await manager.keyboard.press("Enter");
    const menu = manager.getByRole("menu", { name: "Doomed · runs now on All" });
    await expect(menu).toBeVisible();
    await manager.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(moreButton).toBeFocused();

    await moreButton.click();
    await menu.getByRole("menuitem", { name: "Duplicate" }).click();
    await expect(manager.getByRole("textbox", { name: "Rule name" })).toHaveValue("Doomed (copy)");
    await expect(manager).toHaveURL(/view=rules&rule=/);
    const copy = new URL(manager.url()).searchParams.get("rule") as string;
    expect(await stored(withStore, copy)).toEqual({ enabled: false, trigger: SAVE, deleted: false });
    await manager.keyboard.press("Escape");
    await expect(manager.getByRole("list", { name: "Rules" }).getByRole("link")).toHaveText(["Doomed", "Doomed (copy)"]);

    await moreButton.click();
    await menu.getByRole("menuitem", { name: "Delete" }).click();
    const dialog = manager.getByRole("dialog", { name: "Delete “Doomed”?" });
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await expect(dialog).toContainText("Changes it already made will stay, and so will its runs in History.");
    await manager.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    expect(await stored(withStore, doomed)).toMatchObject({ deleted: false });

    await moreButton.click();
    await menu.getByRole("menuitem", { name: "Delete" }).click();
    await dialog.getByRole("button", { name: "Delete" }).click();
    await expect(bar(manager).locator(".toast-text")).toHaveText("Deleted the rule “Doomed”");
    await expect(manager.getByRole("list", { name: "Rules" }).getByRole("link")).toHaveText(["Doomed (copy)"]);
    expect(await stored(withStore, doomed)).toMatchObject({ deleted: true });
    await bar(manager).getByRole("button", { name: "Undo" }).click();
    await expect(manager.getByRole("list", { name: "Rules" }).getByRole("link")).toHaveText(["Doomed", "Doomed (copy)"]);
    expect(await stored(withStore, doomed)).toEqual({ enabled: true, trigger: SAVE, deleted: false });
  });
});

test.describe("rules over search filters and saved searches", () => {
  const LIBRARY = {
    bookmarks: [
      { address: "https://github.com/acme/alpha", title: "Alpha", tags: ["code"], age: 4 },
      { address: "https://github.com/acme/beta", title: "Beta notes", age: 3 },
      { address: "https://example.com/gamma", title: "Gamma", tags: ["code"], age: 2 },
      { address: "https://github.com/acme/delta", title: "Delta", tags: ["code"], archived: true, age: 1 },
    ],
  };

  test("Run rule… runs on what the list shows: typed filters without words, an archived search, and a saved search with typed words", async ({ extensionPage, openManager, withStore }) => {
    await seedLibrary(withStore, LIBRARY);
    await makeRule(extensionPage, "Marker", `export default () => ({ addTags: ["marked"] })`);
    const { id: hub } = await send<{ id: string }>(extensionPage, { type: "saveSearch", name: "Hub", query: "site:github.com", view: { type: "all" } });
    const manager = await openManager();
    const field = manager.getByRole("combobox", { name: "Search bookmarks" });
    const status = manager.getByRole("status");
    const run = async (label: string, rule = "Marker") => {
      await listMenu(manager, "Run rule…");
      await manager.getByRole("menu", { name: label }).getByRole("menuitem", { name: rule }).click();
    };

    await field.fill("site:github.com tag:code");
    await expect(status).toHaveText("1 of 3");
    await run("Run rule · 1 in All");
    await expect(bar(manager).locator(".toast-text")).toHaveText("Marker changed 1 bookmark");
    await expect.poll(() => tagsByTitle(withStore)).toEqual({ Alpha: ["code", "marked"], "Beta notes": [], Gamma: ["code"], Delta: ["code"] });

    await field.fill("site:github.com is:archived");
    await expect(status).toHaveText("1 of 4");
    await run("Run rule · 1 in All");
    await expect(bar(manager).locator(".toast-text")).toHaveText("Marker changed 1 bookmark");
    await expect.poll(() => tagsByTitle(withStore)).toEqual({ Alpha: ["code", "marked"], "Beta notes": [], Gamma: ["code"], Delta: ["code", "marked"] });

    await makeRule(extensionPage, "Hubber", `export default () => ({ addTags: ["hub"] })`);
    await manager.goto(`${manager.url().split("?")[0]}?view=saved&f=${hub}`);
    await expect(status).toHaveText("2 bookmarks");
    await field.fill("notes");
    await expect(status).toHaveText("1 of 2");
    await run("Run rule · 1 in Hub", "Hubber");
    await expect(bar(manager).locator(".toast-text")).toHaveText("Hubber changed 1 bookmark");
    await expect.poll(() => tagsByTitle(withStore)).toEqual({ Alpha: ["code", "marked"], "Beta notes": ["hub"], Gamma: ["code"], Delta: ["code", "marked"] });
    await field.fill("");
    await expect(status).toHaveText("2 bookmarks");
    await run("Run rule · 2 in Hub", "Hubber");
    await expect(bar(manager).locator(".toast-text")).toHaveText("Hubber changed 1 bookmark");
    await expect.poll(() => tagsByTitle(withStore)).toEqual({ Alpha: ["code", "hub", "marked"], "Beta notes": ["hub"], Gamma: ["code"], Delta: ["code", "marked"] });
  });

  test("with rows ticked in a saved search, a run changes only the ticked bookmarks its base view lists and its query matches, as a bulk action does", async ({ extensionPage, withStore }) => {
    const { bookmarks } = await seedLibrary(withStore, LIBRARY);
    const rule = await makeRule(extensionPage, "Marker", `export default () => ({ addTags: ["marked"] })`);
    const { id: hub } = await send<{ id: string }>(extensionPage, { type: "saveSearch", name: "Hub", query: "site:github.com", view: { type: "all" } });
    const view = { type: "saved", id: hub };
    expect(await send(extensionPage, { type: "ruleRun", rule, ids: bookmarks, view })).toMatchObject({ status: "applied", ran: 2, changed: 2 });
    expect(await tagsByTitle(withStore)).toEqual({ Alpha: ["code", "marked"], "Beta notes": ["marked"], Gamma: ["code"], Delta: ["code"] });
    const { id: gone } = await send<{ id: string }>(extensionPage, { type: "saveSearch", name: "Gone", query: "", view: { type: "all" } });
    await send(extensionPage, { type: "deleteSearch", id: gone });
    expect(await send(extensionPage, { type: "ruleRun", rule, ids: bookmarks, view: { type: "saved", id: gone } })).toMatchObject({ status: "applied", ran: 0, changed: 0 });
    expect(await send(extensionPage, { type: "ruleRun", rule, view: { type: "saved", id: gone }, query: "" })).toMatchObject({ status: "applied", ran: 0, changed: 0 });
  });

  test("with a problem in the search, Open all, Copy list, and Run rule… on the whole list are off and say why, the background refuses them, and ticks still act", async ({
    extensionPage,
    openManager,
    withStore,
  }) => {
    const { bookmarks } = await seedLibrary(withStore, LIBRARY);
    const rule = await makeRule(extensionPage, "Marker", `export default () => ({ addTags: ["marked"] })`);
    await makeRule(extensionPage, "Finisher", `export default () => ({ addTags: ["done"] })`);
    const manager = await openManager();
    const field = manager.getByRole("combobox", { name: "Search bookmarks" });
    const status = manager.getByRole("status");
    const problems = manager.getByRole("list", { name: "Problems with the search" });
    const more = async () => {
      await listMore(manager).click();
      return manager.getByRole("menu", { name: / · / });
    };
    const LIST_WIDE = ["Open all", "Copy list", "Run rule…"];

    await field.fill("-type:recpie");
    await expect(problems).toHaveText("type: expects article, product, recipe, post, video, repository, snippet, paper, question, discussion, book, movie, podcast, music, event, place, app, or job. Ignored for now.");
    await expect(status).toHaveText("3 of 3");
    let menu = await more();
    for (const name of LIST_WIDE) {
      await expect(menu.getByRole("menuitem", { name, exact: true })).toHaveAttribute("aria-disabled", "true");
      await expect(menu.getByRole("menuitem", { name, exact: true })).toHaveAccessibleDescription("Fix the search's problem first.");
    }
    await expect(menu.getByText("Fix the search's problem first.")).toHaveCount(3);
    await menu.getByRole("menuitem", { name: "Run rule…", exact: true }).focus();
    await manager.keyboard.press("Enter");
    await expect(manager.getByRole("menu", { name: /^Run rule/ })).toHaveCount(0);
    await manager.keyboard.press("Escape");

    const view = { type: "all" };
    const problem = "The search can't run: type: expects article, product, recipe, post, video, repository, snippet, paper, question, discussion, book, movie, podcast, music, event, place, app, or job";
    expect(await send(extensionPage, { type: "ruleRun", rule, view, query: "-type:recpie" })).toEqual({ status: "problem", problem });
    expect(await send(extensionPage, { type: "openList", view, query: "-type:recpie" })).toEqual({ total: 0, pages: [], problem });
    expect(await send(extensionPage, { type: "listed", view, query: "-type:recpie" })).toEqual({ ids: [], problem });
    const { id: broken } = await send<{ id: string }>(extensionPage, { type: "saveSearch", name: "Broken", query: "-type:recpie", view });
    const saved = { type: "saved", id: broken };
    expect(await send(extensionPage, { type: "ruleRun", rule, view: saved, query: "" })).toEqual({ status: "problem", problem });
    expect(await send(extensionPage, { type: "openList", view: saved, query: "" })).toEqual({ total: 0, pages: [], problem });
    expect(await tagsByTitle(withStore)).toEqual({ Alpha: ["code"], "Beta notes": [], Gamma: ["code"], Delta: ["code"] });

    const sidebarItem = manager.getByRole("treeitem").filter({ has: manager.locator(".label", { hasText: /^Broken$/ }) });
    await sidebarItem.click({ button: "right" });
    for (const name of ["Open all", "Copy list"]) {
      await expect(manager.getByRole("menuitem", { name, exact: true })).toHaveAttribute("aria-disabled", "true");
      await expect(manager.getByRole("menuitem", { name, exact: true })).toHaveAccessibleDescription("Fix the saved search's problem first.");
    }
    await manager.keyboard.press("Escape");

    expect(await send(extensionPage, { type: "ruleRun", rule, ids: [bookmarks[0]], view: saved })).toMatchObject({ status: "applied", changed: 1 });
    expect(await tagsByTitle(withStore)).toEqual({ Alpha: ["code", "marked"], "Beta notes": [], Gamma: ["code"], Delta: ["code"] });
    await manager.getByRole("row").first().click();
    await manager.keyboard.press("ControlOrMeta+a");
    await expect(manager.getByRole("region", { name: "Selection" })).toBeVisible();
    await expect(problems).toBeInViewport();
    menu = await more();
    for (const name of LIST_WIDE) {
      await expect(menu.getByRole("menuitem", { name, exact: true })).not.toHaveAttribute("aria-disabled", "true");
      await expect(menu.getByRole("menuitem", { name, exact: true })).toHaveAccessibleDescription("");
    }
    await menu.getByRole("menuitem", { name: "Run rule…", exact: true }).click();
    await manager.getByRole("menu", { name: "Run rule · 3 selected" }).getByRole("menuitem", { name: "Marker" }).click();
    await expect(bar(manager).locator(".toast-text")).toHaveText("Marker changed 2 bookmarks");
    await expect.poll(() => tagsByTitle(withStore)).toEqual({ Alpha: ["code", "marked"], "Beta notes": ["marked"], Gamma: ["code", "marked"], Delta: ["code"] });

    await manager.keyboard.press("Escape");
    await field.press("Escape");
    await field.fill("-type:recipe -site:example.com");
    await expect(problems).toHaveCount(0);
    await expect(status).toHaveText("2 of 3");
    await listMenu(manager, "Run rule…");
    await manager.getByRole("menu", { name: "Run rule · 2 in All" }).getByRole("menuitem", { name: "Finisher" }).click();
    await expect(bar(manager).locator(".toast-text")).toHaveText("Finisher changed 2 bookmarks");
    await expect.poll(() => tagsByTitle(withStore)).toEqual({ Alpha: ["code", "done", "marked"], "Beta notes": ["done", "marked"], Gamma: ["code", "marked"], Delta: ["code"] });
    expect(await send(extensionPage, { type: "openList", view, query: "-type:recipe -site:example.com" })).toMatchObject({ total: 2 });
    expect(await send<{ ids: string[] }>(extensionPage, { type: "listed", view, query: "-type:recipe -site:example.com" })).toEqual({ ids: [bookmarks[1], bookmarks[0]] });
  });

  test("the editor tests and applies a rule on a saved search, and an apply after the saved search changes writes nothing", async ({ extensionPage, openManager, withStore }) => {
    const { bookmarks } = await seedLibrary(withStore, LIBRARY);
    const rule = await makeRule(extensionPage, "Marker", `export default () => ({ addTags: ["marked"] })`);
    const { id: hub } = await send<{ id: string }>(extensionPage, { type: "saveSearch", name: "Hub", query: "site:github.com", view: { type: "all" } });
    const manager = await openManager();
    await manager.goto(`${manager.url()}?view=rules&rule=${rule}`);
    await choose(manager, "On", "Hub");
    await manager.getByRole("button", { name: "Test", exact: true }).click();
    await manager.getByRole("button", { name: "Apply to 2" }).click();
    await expect(manager.getByText("Changed 2 bookmarks.", { exact: true })).toBeVisible();
    expect(await tagsByTitle(withStore)).toEqual({ Alpha: ["code", "marked"], "Beta notes": ["marked"], Gamma: ["code"], Delta: ["code"] });

    const view = { type: "saved", id: hub };
    const scope = await send<{ ids: string[]; token: string }>(extensionPage, { type: "ruleScope", view });
    expect(scope.ids.sort()).toEqual([bookmarks[0], bookmarks[1]].sort());
    const { digest } = await send<{ digest: string }>(extensionPage, { type: "ruleDryRun", rule, source: `export default () => ({ addTags: ["marked"] })`, ids: scope.ids });
    await send(extensionPage, { type: "updateSearch", id: hub, query: "site:example.com" });
    expect(await send(extensionPage, { type: "ruleApply", rule, view, tested: { digest, token: scope.token } })).toMatchObject({ status: "changed" });
    const again = await send<{ ids: string[]; token: string }>(extensionPage, { type: "ruleScope", view });
    expect(again.ids).toEqual([bookmarks[2]]);
    expect(await send(extensionPage, { type: "ruleApply", rule, view, tested: { digest, token: again.token } })).toMatchObject({ status: "applied", totals: { written: 1 } });
    expect(await tagsByTitle(withStore)).toEqual({ Alpha: ["code", "marked"], "Beta notes": ["marked"], Gamma: ["code", "marked"], Delta: ["code"] });

    const { id: broken } = await send<{ id: string }>(extensionPage, { type: "saveSearch", name: "Broken", query: "in:Nowhere", view: { type: "all" } });
    expect(await send(extensionPage, { type: "ruleScope", view: { type: "saved", id: broken } })).toMatchObject({ ids: [], problem: "The saved search “Broken” can't run: No collection named “Nowhere”" });
    await manager.reload();
    await choose(manager, "On", "Broken");
    await manager.getByRole("button", { name: "Test", exact: true }).click();
    await expect(headline(manager)).toHaveText("The saved search “Broken” can't run: No collection named “Nowhere”");
  });

  test("a schedule on a saved search runs on what it matches when the alarm fires, and one whose saved search is gone or has a problem fails and says why", async ({
    extensionPage,
    openManager,
    serviceWorker,
    withStore,
  }) => {
    await seedLibrary(withStore, LIBRARY);
    const { id: hub } = await send<{ id: string }>(extensionPage, { type: "saveSearch", name: "Hub", query: "site:github.com", view: { type: "all" } });
    const rule = await makeRule(extensionPage, "Nightly", `export default () => ({ addTags: ["checked"] })`);
    const manager = await openManager();
    await manager.goto(`${manager.url()}?view=rules&rule=${rule}`);
    await choose(manager, "Runs", "On a schedule");
    await choose(manager, "On", "Hub");
    await expect(manager.getByText("Saved. Scheduled runs use Hub once the rule is on.")).toBeVisible();
    await onSwitch(manager).check();
    await expect(manager.getByText("Runs daily on Hub.")).toBeVisible();
    const storedTrigger = () => withStore(async (store, id) => ((await store.db.rules.get(id as never)) as unknown as { trigger: Trigger }).trigger, rule);
    await expect.poll(storedTrigger).toEqual({ type: "schedule", everyMinutes: 24 * 60, view: { type: "saved", id: hub } });
    await manager.keyboard.press("Escape");
    await expect(ruleRuns(manager, "Nightly")).toHaveText("Daily · Hub");

    await shiftClock(serviceWorker, DAY + 60_000);
    await fireAlarm(extensionPage);
    await expect.poll(() => ruleGroups(withStore, rule)).toHaveLength(1);
    expect(await tagsByTitle(withStore)).toEqual({ Alpha: ["checked", "code"], "Beta notes": ["checked"], Gamma: ["code"], Delta: ["code"] });
    await expect.poll(async () => (await runRecord(withStore, rule))?.running).toBeUndefined();
    expect(await runRecord(withStore, rule)).toMatchObject({ last: { outcome: "applied", changed: 2 }, failures: [] });

    await send(extensionPage, { type: "updateSearch", id: hub, query: "site:github.com in:Nowhere" });
    await shiftClock(serviceWorker, DAY + 60_000);
    await fireAlarm(extensionPage);
    await expect.poll(async () => (await runRecord(withStore, rule))?.failures).toEqual(["scope"]);
    expect(await runRecord(withStore, rule)).toMatchObject({ last: { outcome: "failed", message: "The saved search “Hub” can't run: No collection named “Nowhere”" } });

    await send(extensionPage, { type: "deleteSearch", id: hub });
    await shiftClock(serviceWorker, DAY + 60_000);
    await fireAlarm(extensionPage);
    await expect.poll(async () => (await runRecord(withStore, rule))?.failures).toEqual(["scope", "scope"]);
    expect(await runRecord(withStore, rule)).toMatchObject({ last: { outcome: "failed", message: "The saved search was deleted" } });
    await expect(ruleRuns(manager, "Nightly")).toHaveText("Daily · a deleted saved search");
    await expect(ruleStatus(manager, "Nightly")).toHaveText("just now · failed: The saved search was deleted");
    expect(await ruleGroups(withStore, rule)).toHaveLength(1);
  });
});

test.describe("the rule editor's trigger", () => {
  test("writes at once, says once what turning the rule on does, and shows the same after a reload", async ({ extensionPage, openManager, withStore }) => {
    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/a", title: "A", tags: ["web"] }] });
    const rule = await makeRule(extensionPage, "Trigger rule", `export default () => ({ addTags: ["x"] })`);
    const storedRule = () => withStore(async (store, id) => (await store.db.rules.get(id as never)) as unknown as { trigger: Trigger; enabled: boolean }, rule);
    const manager = await openManager();
    await manager.goto(`${manager.url()}?view=rules&rule=${rule}`);
    const runs = pill(manager, "Runs");
    const enabled = onSwitch(manager);
    await expect(runs).toHaveAccessibleName(/^Runs On demand/);
    await expect(enabled).not.toBeChecked();

    await choose(manager, "Runs", "On save");
    await expect.poll(storedRule).toMatchObject({ trigger: { type: "save" }, enabled: false });
    await expect(manager.getByText("Runs when you save a page or update it from the page.")).toHaveCount(0);
    await enabled.check();
    await expect(manager.getByText("Runs when you save a page or update it from the page.")).toBeVisible();
    await expect.poll(storedRule).toMatchObject({ trigger: { type: "save" }, enabled: true });
    await manager.reload();
    await expect(runs).toHaveAccessibleName(/^Runs On save/);
    await expect(enabled).toBeChecked();
    await expect(manager.getByText("Runs when you save a page or update it from the page.")).toHaveCount(0);

    await choose(manager, "Runs", "On a schedule");
    await expect(manager.getByText("Runs daily on All.")).toBeVisible();
    await expect.poll(storedRule).toMatchObject({ trigger: { type: "schedule", everyMinutes: 24 * 60, view: { type: "all" } }, enabled: true });
    await choose(manager, "Repeats", "Weekly");
    await expect(manager.getByText("Runs weekly on All.")).toBeVisible();
    await pill(manager, "On").click();
    await expect(manager.getByRole("menu", { name: "On · for tests and scheduled runs" })).toBeVisible();
    await manager.getByRole("menuitemradio", { name: /^web \d/ }).click();
    await expect.poll(storedRule).toMatchObject({ trigger: { type: "schedule", everyMinutes: 7 * 24 * 60, view: { type: "tag", tag: "web" } } });
    await expect(manager.getByText("Runs weekly on “web”.")).toBeVisible();
    await manager.reload();
    await expect(runs).toHaveAccessibleName(/^Runs On a schedule/);
    await expect(pill(manager, "Repeats")).toHaveAccessibleName(/^Repeats Weekly/);
    await expect(pill(manager, "On")).toHaveAccessibleName(/^On web 1/);
    await expect(enabled).toBeChecked();
    await expect(manager.getByText("Next run in 7 d.")).toBeVisible();

    await enabled.uncheck();
    await expect.poll(storedRule).toMatchObject({ enabled: false });
    await manager.keyboard.press("Escape");
    await expect(ruleRuns(manager, "Trigger rule")).toHaveText("Weekly · “web”");
    await expect(ruleStatus(manager, "Trigger rule")).toHaveText("Off");
  });

  test("choosing another view for an enabled schedule names the view it ran on with an Undo that puts it back, and an undo from the toast ends the line", async ({ extensionPage, openManager, withStore }) => {
    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/a", title: "A", tags: ["small"] }, { address: "https://example.com/b", title: "B" }] });
    const weekly = { type: "schedule", everyMinutes: 7 * 24 * 60, view: { type: "all" } } as const;
    const rule = await makeRule(extensionPage, "Weekly", `export default () => ({ addTags: ["x"] })`, { trigger: weekly, enabled: true });
    const storedRule = () => withStore(async (store, id) => (await store.db.rules.get(id as never)) as unknown as { trigger: Trigger; enabled: boolean }, rule);
    const manager = await openManager();
    await manager.goto(`${manager.url()}?view=rules&rule=${rule}`);
    const state = manager.locator("p.state");

    await choose(manager, "On", "small");
    await expect.poll(storedRule).toMatchObject({ trigger: { view: { type: "tag", tag: "small" } } });
    await expect(state).toHaveText("Runs weekly on “small”. Was All. Undo");
    await state.getByRole("button", { name: "Undo" }).click();
    await expect.poll(storedRule).toMatchObject({ trigger: weekly, enabled: true });
    await expect(state).toHaveText("Runs weekly on All.");
    await expect(pill(manager, "On")).toHaveAccessibleName(/^On All/);

    await choose(manager, "On", "small");
    await expect(state).toHaveText("Runs weekly on “small”. Was All. Undo");
    await bar(manager).getByRole("button", { name: "Undo" }).click();
    await expect.poll(storedRule).toMatchObject({ trigger: weekly });
    await expect(pill(manager, "On")).toHaveAccessibleName(/^On All/);
    await expect(state).toHaveText("Next run in 7 d.");
  });

  test("the On scope of a save or on-demand rule changes only what Test runs on, and writes nothing", async ({ extensionPage, openManager, withStore }) => {
    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/a", title: "A", tags: ["web"] }, { address: "https://example.com/b", title: "B" }] });
    const saver = await makeRule(extensionPage, "Saver", `export default () => ({ addTags: ["x"] })`, { trigger: SAVE, enabled: true });
    const manual = await makeRule(extensionPage, "By hand", `export default () => ({ addTags: ["x"] })`);
    const stored = (id: string) => withStore(async (store, rule) => (await store.db.rules.get(rule as never)) as unknown as { trigger: Trigger; enabled: boolean }, id);
    const groups = async () => (await withStore(async (store) => (await store.db.groups.toArray()).length, null)) as number;
    const manager = await openManager();
    for (const [id, header] of [
      [saver, "On · for tests only; on save, it runs on the page you save"],
      [manual, "On · for tests only"],
    ] as const) {
      const before = await stored(id);
      const written = await groups();
      await manager.goto(`${manager.url().split("?")[0]}?view=rules&rule=${id}`);
      await pill(manager, "On").click();
      await expect(manager.getByRole("menu", { name: header })).toBeVisible();
      await manager.getByRole("menuitemradio", { name: /^web \d/ }).click();
      await expect(pill(manager, "On")).toHaveAccessibleName(/^On web 1/);
      await manager.getByRole("button", { name: "Test", exact: true }).click();
      await expect(headline(manager)).toHaveText("1 would change");
      await expect(manager.locator("p.state")).toHaveCount(0);
      expect(await stored(id)).toEqual(before);
      expect(await groups()).toBe(written);
    }
  });

  test("choosing the On scope of a schedule that is off saves it and says when it takes effect", async ({ extensionPage, openManager, withStore }) => {
    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/a", title: "A", tags: ["web"] }] });
    const rule = await makeRule(extensionPage, "Later", `export default () => ({ addTags: ["x"] })`, { trigger: HOURLY });
    const storedRule = () => withStore(async (store, id) => (await store.db.rules.get(id as never)) as unknown as { trigger: Trigger; enabled: boolean }, rule);
    const manager = await openManager();
    await manager.goto(`${manager.url()}?view=rules&rule=${rule}`);
    await choose(manager, "On", "web");
    await expect(manager.getByText("Saved. Scheduled runs use “web” once the rule is on.")).toBeVisible();
    await expect.poll(storedRule).toEqual(expect.objectContaining({ trigger: { type: "schedule", everyMinutes: 60, view: { type: "tag", tag: "web" } }, enabled: false }));
  });

  test("the editor and the rules list show a merged interval shorter than hourly as hourly, and only the Repeats control changes it", async ({ extensionPage, openManager, withStore }) => {
    const rule = await makeRule(extensionPage, "Merged", "export default () => ({})", { trigger: HOURLY });
    const storedRule = () => withStore(async (store, id) => (await store.db.rules.get(id as never)) as unknown as { trigger: Trigger; enabled: boolean }, rule);
    await withStore(async (store, id) => {
      await store.db.rules.update(id as never, { trigger: { type: "schedule", everyMinutes: 1, view: { type: "all" } } });
    }, rule);
    const manager = await openManager();
    await manager.goto(`${manager.url()}?view=rules`);
    await expect(ruleRuns(manager, "Merged")).toHaveText("Hourly (set to every 1 min) · All");
    await expect(ruleStatus(manager, "Merged")).toHaveText("Off");
    await manager.goto(`${manager.url().split("?")[0]}?view=rules&rule=${rule}`);
    const repeats = pill(manager, "Repeats");
    await expect(repeats).toHaveAccessibleName(/^Repeats Hourly \(set to every 1 min\)/);

    await onSwitch(manager).check();
    await expect(manager.getByText("Runs hourly on All.")).toBeVisible();
    await expect.poll(storedRule).toMatchObject({ trigger: { everyMinutes: 1 }, enabled: true });
    await choose(manager, "On", "Unfiled");
    await expect.poll(storedRule).toMatchObject({ trigger: { everyMinutes: 1, view: { type: "unfiled" } } });
    await choose(manager, "Repeats", "Daily");
    await expect.poll(storedRule).toMatchObject({ trigger: { everyMinutes: 24 * 60, view: { type: "unfiled" } } });
  });

  test("changing a paused rule's schedule, view, trigger, code, or On switch leaves it paused; Resume, offered after a code change, resumes it", async ({
    extensionPage,
    openManager,
    withStore,
  }) => {
    const rule = await makeRule(extensionPage, "Stalled", "export default () => ({})", { trigger: HOURLY, enabled: true });
    await expect.poll(async () => (await runRecord(withStore, rule))?.due).toBeDefined();
    const failures = ["runtime", "runtime", "runtime"];
    const pause = async () => writeRunRecord(withStore, { ...((await runRecord(withStore, rule)) as RunRecord), failures, paused: "failed 3 times in a row" });
    const storedRule = () => withStore(async (store, id) => (await store.db.rules.get(id as never)) as unknown as { trigger: Trigger; enabled: boolean }, rule);
    await pause();
    const manager = await openManager();
    await manager.goto(`${manager.url()}?view=rules&rule=${rule}`);
    const line = manager.getByText("Paused after 3 failures: failed 3 times in a row.");
    await expect(line).toBeVisible();

    await choose(manager, "Repeats", "Daily");
    await expect.poll(storedRule).toMatchObject({ trigger: { everyMinutes: 24 * 60 } });
    await choose(manager, "On", "Unfiled");
    await expect.poll(storedRule).toMatchObject({ trigger: { view: { type: "unfiled" } } });
    await choose(manager, "Runs", "On save");
    await expect.poll(storedRule).toMatchObject({ trigger: { type: "save" }, enabled: true });
    expect(await runRecord(withStore, rule)).toMatchObject({ failures, paused: "failed 3 times in a row" });
    await manager.reload();
    await expect(line).toBeVisible();
    await expect(onSwitch(manager)).toBeChecked();

    await setCode(manager, "export default () => ({ addTags: ['fixed'] })");
    await manager.getByRole("button", { name: "Save", exact: true }).click();
    await expect(manager.getByText("Paused after 3 failures: failed 3 times in a row. The code changed since.")).toBeVisible();
    expect(await runRecord(withStore, rule)).toMatchObject({ failures: [], paused: "failed 3 times in a row", edited: true });
    await manager.getByRole("button", { name: "Resume" }).click();
    await expect(onSwitch(manager)).toBeChecked();
    await expect(line).toHaveCount(0);
    const resumed = await runRecord(withStore, rule);
    expect(resumed?.paused).toBeUndefined();
    expect(resumed?.edited).toBeUndefined();

    await pause();
    await manager.reload();
    await expect(line).toBeVisible();
    await onSwitch(manager).uncheck();
    await expect.poll(storedRule).toMatchObject({ enabled: false });
    await onSwitch(manager).check();
    await expect.poll(storedRule).toMatchObject({ enabled: true });
    await expect(line).toBeVisible();
    expect(await runRecord(withStore, rule)).toMatchObject({ failures, paused: "failed 3 times in a row" });
  });

  test("the rules list and the editor follow each scheduled run without a reload: one that changes nothing, one that writes, a failure, and the pause", async ({
    extensionPage,
    openManager,
    serviceWorker,
    withStore,
  }) => {
    const seeded = await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/a", title: "A" }] });
    const a = seeded.bookmarks[0] as string;
    const rule = await makeRule(
      extensionPage,
      "Moody",
      `export default (bookmark) => { if (bookmark.tags.includes("fail")) throw new Error("told to fail"); if (bookmark.tags.includes("go")) return { addTags: ["done"] }; }`,
      { trigger: HOURLY, enabled: true },
    );
    await expect.poll(async () => (await runRecord(withStore, rule))?.due).toBeDefined();
    const list = await openManager();
    await list.goto(`${list.url()}?view=rules`);
    const editor = await openManager();
    await editor.goto(`${editor.url()}?view=rules&rule=${rule}`);
    await expect(ruleRuns(list, "Moody")).toHaveText("Hourly · All");
    await expect(ruleStatus(list, "Moody")).toHaveText("Never run");
    await expect(pill(editor, "Runs")).toHaveAccessibleName(/^Runs On a schedule/);
    const state = editor.locator("p.state");
    const column = editor.getByRole("complementary", { name: "Rules" }).getByRole("link", { name: /^Moody/ });
    const runOnce = async () => {
      const before = (await runRecord(withStore, rule))?.last?.time;
      await shiftClock(serviceWorker, HOUR + 60_000);
      await fireAlarm(extensionPage);
      await expect.poll(async () => (await runRecord(withStore, rule))?.last?.time).not.toBe(before);
    };

    await runOnce();
    await expect(ruleStatus(list, "Moody")).toHaveText("just now · 0 changed");
    await expect(editorStatus(editor)).toHaveText("Saved · ran just now · 0 changed");
    await expect(column).toContainText("Hourly · just now · 0 changed");

    await setTags(withStore, a, ["go"]);
    await runOnce();
    await expect(ruleStatus(list, "Moody")).toHaveText("just now · 1 changed");
    await expect(ruleRow(list, "Moody").getByRole("button", { name: "Undo" })).toBeVisible();
    await expect(editorStatus(editor)).toHaveText("Saved · ran just now · 1 changed");
    await expect(column).toContainText("Hourly · just now · 1 changed");

    await setTags(withStore, a, ["fail"]);
    await runOnce();
    await expect(ruleStatus(list, "Moody")).toHaveText("just now · failed: Error: told to fail");
    await expect(state).toHaveText("Last run just now · failed: Error: told to fail.");
    await expect(column).toContainText("Hourly · just now · failed");
    await runOnce();
    await runOnce();
    await expect(ruleStatus(list, "Moody")).toHaveText("Paused after 3 failures: Error: told to fail");
    await expect(ruleRow(list, "Moody").getByRole("button", { name: "Resume" })).toBeVisible();
    await expect(state).toHaveText("Paused after 3 failures: Error: told to fail. Resume");
    await expect(column).toContainText("Hourly · paused");

    await editor.getByRole("button", { name: "Resume" }).click();
    await expect(ruleStatus(list, "Moody")).toHaveText("just now · failed: Error: told to fail");
    await expect(ruleRow(list, "Moody").getByRole("button", { name: "Resume" })).toHaveCount(0);
  });
});

test.describe("site access", () => {
  test("without access to all sites, a network rule gets an error from a site that doesn't share its responses, whatever the status, and the editor says so", async ({
    expectError,
    extensionPage,
    openManager,
  }) => {
    expectError(/has been blocked by CORS policy/, 2);
    const server = await privateServer();
    try {
      const rule = await makeRule(extensionPage, "Status", statusRule(server.url), { network: true });
      expect(await hasSiteAccess(extensionPage, SITE_ACCESS.origins)).toBe(false);
      const { bookmark } = await send<{ bookmark: { id: string } }>(extensionPage, { type: "save", address: "https://example.com/a", title: "A" });
      const dry = await send<{ results: { result: unknown }[] }>(extensionPage, { type: "ruleDryRun", rule, source: statusRule(server.url), ids: [bookmark.id] });
      expect(dry.results[0]?.result).toMatchObject({ ok: true, changes: { addTags: ["gone-error", "here-error"] } });

      const manager = await openManager();
      await manager.goto(`${manager.url()}?view=rules&rule=${rule}`);
      await expect(pill(manager, "Network")).toHaveAccessibleName(/^Network On/);
      await expect(pill(manager, "Network")).toHaveAccessibleDescription("Without access to all sites");
      await expect(manager.getByText("Without access to all sites, requests to some sites will fail.")).toBeVisible();
      await expect(manager.getByRole("button", { name: "Allow access to all sites" })).toBeVisible();
      await manager.keyboard.press("Escape");
      await expect(ruleStatus(manager, "Status")).toHaveText("Needs access to all sites");
      await expect(ruleRow(manager, "Status").getByRole("button", { name: "Allow" })).toBeVisible();
      await expect(ruleRow(manager, "Status")).toContainText("Network");
    } finally {
      await server.close();
    }
  });

  test.describe("granted", () => {
    let server: { url: string; requests: string[]; close(): Promise<void> };
    test.beforeAll(async () => {
      server = await privateServer();
    });
    test.afterAll(async () => {
      await server.close();
    });
    // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring form.
    test.use({ siteAccess: async ({}, use) => use({ rule: statusRule(server.url) }) });

    test("with access to all sites, a network rule reads the status of a response the site doesn't share, and turning its network off gives the access up", async ({
      extensionPage,
      openManager,
    }) => {
      expect(await hasSiteAccess(extensionPage, SITE_ACCESS.origins)).toBe(true);
      const { rules } = await send<{ rules: { id: string; name: string }[] }>(extensionPage, { type: "rules" });
      const rule = rules.find((item) => item.name === "Network rule")?.id as string;
      const { bookmark } = await send<{ bookmark: { id: string } }>(extensionPage, { type: "save", address: "https://example.com/a", title: "A" });
      const dry = await send<{ results: { result: unknown }[] }>(extensionPage, { type: "ruleDryRun", rule, source: statusRule(server.url), ids: [bookmark.id] });
      expect(dry.results[0]?.result).toMatchObject({ ok: true, changes: { addTags: ["gone-404", "here-200"] } });
      const reads = await send<{ results: { result: unknown }[] }>(extensionPage, { type: "ruleDryRun", rule, source: readsRule(server.url), ids: [bookmark.id] });
      expect(reads.results[0]?.result).toMatchObject({ ok: true, changes: { notes: READS_ALL } });
      const local = server.url.replace(RULE_HOST, "127.0.0.1");
      const refusals = `export default async () => {
        const notes = [];
        for (const address of [${JSON.stringify(`${local}here`)}, ${JSON.stringify(`${server.url}redirect`)}]) {
          try { notes.push(String((await fetch(address)).status)); } catch (error) { notes.push(error.message); }
        }
        return { notes: notes.join(" | ") };
      }`;
      const refused = await send<{ results: { result: unknown }[] }>(extensionPage, { type: "ruleDryRun", rule, source: refusals, ids: [bookmark.id] });
      expect(refused.results[0]?.result).toMatchObject({ ok: true, changes: { notes: expect.stringMatching(/^.*(local|this device).* \| the server answered with a redirect, and rules don't follow redirects$/) } });

      const manager = await openManager();
      await manager.goto(`${manager.url()}?view=rules&rule=${rule}`);
      await expect(pill(manager, "Network")).toHaveAccessibleName(/^Network On/);
      await expect(pill(manager, "Network")).toHaveAccessibleDescription("");
      await expect(manager.getByRole("button", { name: "Allow access to all sites" })).toHaveCount(0);
      await expect(manager.getByText("This rule can send anything it reads to any public address.")).toBeVisible();
      await choose(manager, "Network", "Off");
      await expect.poll(() => hasSiteAccess(extensionPage, SITE_ACCESS.origins)).toBe(false);
    });

    test("a release that runs while the rule editor asks for access to all sites leaves the access, which the answer makes the rule editor's", async ({ extensionPage, withStore }) => {
      await expect.poll(() => siteGrant(withStore)).toEqual({ rules: true, at: 0 });
      const { rules } = await send<{ rules: { id: string; name: string }[] }>(extensionPage, { type: "rules" });
      const rule = rules.find((item) => item.name === "Network rule")?.id as string;
      // Written past the background, so no release follows, and the next release finds no rule with network access.
      await withStore((store, id) => store.apply([{ kind: "rule", type: "update", id: id as never, remove: { permissions: ["network"] } }], { actor: { type: "user" } }), rule);
      await holdWrites(extensionPage, ["meta"]);
      await extensionPage.evaluate(() => (globalThis as unknown as { chrome: ExtensionApi }).chrome.alarms.create("tab-access", { when: Date.now() }));
      await expect.poll(() => extensionPage.evaluate(async () => (await (globalThis as unknown as { chrome: ExtensionApi }).chrome.alarms.get("tab-access")) === undefined)).toBe(true);
      expect(await send(extensionPage, { type: "siteAccess" })).toEqual({ held: false });
      const answered = send(extensionPage, { type: "siteAccess", granted: true });
      await releaseWrites(extensionPage);
      expect(await answered).toEqual({ held: true });
      expect(await hasSiteAccess(extensionPage, SITE_ACCESS.origins)).toBe(true);
      expect(await siteGrant(withStore)).toEqual({ rules: true, at: expect.any(Number) });
    });
  });

  test.describe("granted for a tab save", () => {
    test.use({ tabsGranted: "held", siteAccess: {} });

    test("access to all sites a save with page text got goes once the read ends, though a rule has network access, and the rule gets an error again", async ({
      context,
      expectError,
      extensionPage,
      openManager,
      pageServer,
      withStore,
    }) => {
      expectError(/has been blocked by CORS policy/, 2);
      const server = await privateServer();
      try {
        const rule = await makeRule(extensionPage, "Status", statusRule(server.url), { network: true });
        expect(await hasSiteAccess(extensionPage, SITE_ACCESS.origins)).toBe(true);
        await expect.poll(() => siteGrant(withStore)).toEqual({ rules: false, at: 0 });
        const { bookmark: probe } = await send<{ bookmark: { id: string } }>(extensionPage, { type: "save", address: "https://example.com/probe", title: "Probe" });
        const held = await send<{ results: { result: unknown }[] }>(extensionPage, { type: "ruleDryRun", rule, source: readsRule(server.url), ids: [probe.id] });
        expect(held.results[0]?.result).toMatchObject({ ok: true, changes: { notes: SHARED_ONLY } });
        await (await context.newPage()).goto(pageServer.url("tab-article.html"));
        const [tab] = await extensionPage.evaluate(() => (globalThis as unknown as { chrome: ExtensionApi }).chrome.tabs.query({ lastFocusedWindow: true }));
        const saved = await send(extensionPage, { type: "saveTabs", window: tab?.windowId, job: "text", text: true });
        expect(saved).toMatchObject({ status: "saved", saved: 1, reading: true });
        expect(await send(extensionPage, { type: "tabsRead", job: "text" })).toEqual({ status: "read", read: 1, unread: 0 });
        await expect.poll(() => hasSiteAccess(extensionPage, SITE_ACCESS.origins)).toBe(false);
        expect(await siteGrant(withStore)).toEqual({ rules: false, at: 0 });

        const { bookmark } = await send<{ bookmark: { id: string } }>(extensionPage, { type: "save", address: "https://example.com/a", title: "A" });
        const dry = await send<{ results: { result: unknown }[] }>(extensionPage, { type: "ruleDryRun", rule, source: statusRule(server.url), ids: [bookmark.id] });
        expect(dry.results[0]?.result).toMatchObject({ ok: true, changes: { addTags: ["gone-error", "here-error"] } });
        const manager = await openManager();
        await manager.goto(`${manager.url()}?view=rules`);
        await expect(ruleStatus(manager, "Status")).toHaveText("Needs access to all sites");
      } finally {
        await server.close();
      }
    });
  });

  test.describe("Check links admitted with no record of the grant", () => {
    test.use({ tabsGranted: "held", siteAccess: {} });

    test("turning Check links on records the access as no rule editor's grant when nothing recorded it, though a rule has network access, so a release can't count it as the rule editor's", async ({ extensionPage, withStore }) => {
      const server = await privateServer();
      try {
        const rule = await makeRule(extensionPage, "Status", statusRule(server.url), { network: true });
        expect(await hasSiteAccess(extensionPage, SITE_ACCESS.origins)).toBe(true);
        await withStore((store) => store.db.meta.delete("siteGrant"), null);
        await send(extensionPage, { type: "setSetting", key: "linkCheck", value: "on" });
        expect(await siteGrant(withStore)).toEqual({ rules: false, at: 0 });
        const { bookmark } = await send<{ bookmark: { id: string } }>(extensionPage, { type: "save", address: "https://example.com/a", title: "A" });
        const reads = await send<{ results: { result: unknown }[] }>(extensionPage, { type: "ruleDryRun", rule, source: readsRule(server.url), ids: [bookmark.id] });
        expect(reads.results[0]?.result).toMatchObject({ ok: true, changes: { notes: SHARED_ONLY } });
      } finally {
        await server.close();
      }
    });
  });

  test.describe("granted while link checks hold it", () => {
    let server: { url: string; requests: string[]; close(): Promise<void> };
    test.beforeAll(async () => {
      server = await privateServer();
    });
    test.afterAll(async () => {
      await server.close();
    });
    // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring form.
    test.use({ siteAccess: async ({}, use) => use({ links: true, rule: statusRule(server.url) }) });

    test("access to all sites that Check links holds isn't the rule editor's, though a rule has network access: a rule reads only what the server shares, with the error it gets without the access, and turning Check links off gives the access up", async ({
      expectError,
      extensionPage,
      withStore,
    }) => {
      // Chrome logs each response it keeps from the rule once the access is gone: two of the status rule's and three of the reads rule's.
      expectError(/has been blocked by CORS policy/, 5);
      expect(await hasSiteAccess(extensionPage, SITE_ACCESS.origins)).toBe(true);
      await expect.poll(() => siteGrant(withStore)).toEqual({ rules: false, at: 0 });
      const { rules: listed } = await send<{ rules: { id: string; name: string }[] }>(extensionPage, { type: "rules" });
      const networkRule = listed.find((item) => item.name === "Network rule")?.id as string;
      const { bookmark: probe } = await send<{ bookmark: { id: string } }>(extensionPage, { type: "save", address: "https://example.com/probe", title: "Probe" });
      server.requests.length = 0;
      const held = await send<{ results: { result: unknown }[] }>(extensionPage, { type: "ruleDryRun", rule: networkRule, source: readsRule(server.url), ids: [probe.id] });
      expect(held.results[0]?.result).toMatchObject({ ok: true, changes: { notes: SHARED_ONLY } });
      // A request with a header the browser would ask the server about first never leaves; the others reach the server.
      expect(server.requests).toEqual(["GET /here", "GET /shared", "GET /redirect", "GET /shared"]);
      const heldStatus = await send<{ results: { result: unknown }[] }>(extensionPage, { type: "ruleDryRun", rule: networkRule, source: statusRule(server.url), ids: [probe.id] });
      expect(heldStatus.results[0]?.result).toMatchObject({ ok: true, changes: { addTags: ["gone-error", "here-error"] } });
      await send(extensionPage, { type: "setSetting", key: "linkCheck", value: "off" });
      await expect.poll(() => hasSiteAccess(extensionPage, SITE_ACCESS.origins)).toBe(false);
      expect(await siteGrant(withStore)).toEqual({ rules: false, at: 0 });

      const { rules } = await send<{ rules: { id: string; name: string }[] }>(extensionPage, { type: "rules" });
      const rule = rules.find((item) => item.name === "Network rule")?.id as string;
      const { bookmark } = await send<{ bookmark: { id: string } }>(extensionPage, { type: "save", address: "https://example.com/a", title: "A" });
      const dry = await send<{ results: { result: unknown }[] }>(extensionPage, { type: "ruleDryRun", rule, source: statusRule(server.url), ids: [bookmark.id] });
      expect(dry.results[0]?.result).toMatchObject({ ok: true, changes: { addTags: ["gone-error", "here-error"] } });
      const unheld = await send<{ results: { result: unknown }[] }>(extensionPage, { type: "ruleDryRun", rule, source: readsRule(server.url), ids: [bookmark.id] });
      expect(unheld.results[0]?.result).toMatchObject({ ok: true, changes: { notes: SHARED_ONLY } });
    });
  });

  test.describe("held by link checks, while Settings' Check links switch asks", () => {
    test.use({ siteAccess: { links: true } });

    test("the rule editor's answer while the Check links switch asks doesn't make the grant the rule editor's, and the user's Allow in bkmrk's own dialog does", async ({ extensionPage, withStore }) => {
      await expect.poll(() => siteGrant(withStore)).toEqual({ rules: false, at: 0 });
      // The rule editor asks, then the switch announces its own request, and the browser grants both: nothing tells which prompt the user answered.
      expect(await send(extensionPage, { type: "siteAccess" })).toEqual({ held: false });
      expect(await send(extensionPage, { type: "siteAccess", asker: "links" })).toEqual({ held: false });
      expect(await send(extensionPage, { type: "siteAccess", granted: true })).toEqual({ held: false });
      expect(await siteGrant(withStore)).toEqual({ rules: false, at: 0 });
      expect(await hasSiteAccess(extensionPage, SITE_ACCESS.origins)).toBe(true);
      expect(await send(extensionPage, { type: "siteAccess" })).toEqual({ held: false });
      expect(await send(extensionPage, { type: "siteAccess", granted: true, confirmed: true })).toEqual({ held: true });
      expect(await siteGrant(withStore)).toEqual({ rules: true, at: expect.any(Number) });
    });
  });

  test.describe("held by link checks, with a rule that turns its network on", () => {
    test.use({ siteAccess: { links: true } });

    test("a rule that turns its network on while Check links holds access to all sites stays gated until the user confirms bkmrk's own question, and Cancel leaves it gated", async ({ extensionPage, openManager, withStore }) => {
      const server = await privateServer();
      try {
        expect(await hasSiteAccess(extensionPage, SITE_ACCESS.origins)).toBe(true);
        await expect.poll(() => siteGrant(withStore)).toEqual({ rules: false, at: 0 });
        const rule = await makeRule(extensionPage, "Reads", readsRule(server.url));
        const manager = await openManager();
        await manager.goto(`${manager.url()}?view=rules&rule=${rule}`);
        await choose(manager, "Network", "On");
        const dialog = manager.getByRole("dialog", { name: "Let rules read responses from all sites?" });
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText("Check links already has access to all sites. This lets rules with Network on use it too.");
        await dialog.getByRole("button", { name: "Cancel" }).click();
        await expect(dialog).toHaveCount(0);
        await expect(pill(manager, "Network")).toHaveAccessibleName(/^Network On/);
        await expect(pill(manager, "Network")).toHaveAccessibleDescription("Without access to all sites");
        await expect(manager.getByText("Check links has access to all sites, but your rules don't use it yet. Without it, requests to some sites will fail.")).toBeVisible();
        expect(await siteGrant(withStore)).toEqual({ rules: false, at: 0 });
        const { bookmark } = await send<{ bookmark: { id: string } }>(extensionPage, { type: "save", address: "https://example.com/a", title: "A" });
        const gated = await send<{ results: { result: unknown }[] }>(extensionPage, { type: "ruleDryRun", rule, source: readsRule(server.url), ids: [bookmark.id] });
        expect(gated.results[0]?.result).toMatchObject({ ok: true, changes: { notes: SHARED_ONLY } });
        await manager.getByRole("button", { name: "Allow access to all sites" }).click();
        await dialog.getByRole("button", { name: "Allow" }).click();
        await expect(dialog).toHaveCount(0);
        await expect(pill(manager, "Network")).toHaveAccessibleDescription("");
        await expect.poll(() => siteGrant(withStore)).toEqual({ rules: true, at: expect.any(Number) });
        const open = await send<{ results: { result: unknown }[] }>(extensionPage, { type: "ruleDryRun", rule, source: readsRule(server.url), ids: [bookmark.id] });
        expect(open.results[0]?.result).toMatchObject({ ok: true, changes: { notes: READS_ALL } });
      } finally {
        await server.close();
      }
    });

    test("the rules list offers Allow for a network rule while Check links holds the access, and asks first", async ({ extensionPage, openManager, withStore }) => {
      await expect.poll(() => siteGrant(withStore)).toEqual({ rules: false, at: 0 });
      await makeRule(extensionPage, "Status", statusRule("https://rules.example.com/"), { network: true });
      const manager = await openManager();
      await manager.goto(`${manager.url()}?view=rules`);
      await expect(ruleStatus(manager, "Status")).toHaveText("Needs access to all sites");
      await ruleRow(manager, "Status").getByRole("button", { name: "Allow" }).click();
      const dialog = manager.getByRole("dialog", { name: "Let rules read responses from all sites?" });
      await expect(dialog).toContainText("Check links already has access to all sites.");
      await dialog.getByRole("button", { name: "Allow" }).click();
      await expect(ruleStatus(manager, "Status")).not.toHaveText(/access to all sites/);
      await expect.poll(() => siteGrant(withStore)).toEqual({ rules: true, at: expect.any(Number) });
    });
  });

  test.describe("held by a tab save, with a network rule", () => {
    test.use({ tabsGranted: "held", siteAccess: {} });

    test("while a tab save holds access to all sites, the rule editor says so and asks before rules use it", async ({ extensionPage, openManager, withStore }) => {
      const rule = await makeRule(extensionPage, "Status", statusRule("https://rules.example.com/"), { network: true });
      await expect.poll(() => siteGrant(withStore)).toEqual({ rules: false, at: 0 });
      const manager = await openManager();
      await manager.goto(`${manager.url()}?view=rules&rule=${rule}`);
      await expect(pill(manager, "Network")).toHaveAccessibleDescription("Without access to all sites");
      await expect(manager.getByText("Saving tabs with page text has access to all sites, but your rules don't use it yet. Without it, requests to some sites will fail.")).toBeVisible();
      await manager.getByRole("button", { name: "Allow access to all sites" }).click();
      const dialog = manager.getByRole("dialog", { name: "Let rules read responses from all sites?" });
      await expect(dialog).toContainText("Saving tabs with page text already has access to all sites. This lets rules with Network on use it too.");
      await dialog.getByRole("button", { name: "Cancel" }).click();
      expect(await siteGrant(withStore)).toEqual({ rules: false, at: 0 });
      await expect(pill(manager, "Network")).toHaveAccessibleDescription("Without access to all sites");
    });
  });

  test.describe("granted with no network rule", () => {
    test.use({ siteAccess: {} });

    test("the background gives up access to all sites when it starts and no rule has network access", async ({ extensionPage }) => {
      await expect.poll(() => hasSiteAccess(extensionPage, SITE_ACCESS.origins)).toBe(false);
    });
  });
});

test.describe("rule runs and the search index", () => {
  test("save and scheduled runs reach the search index without a rebuild, and run records add no changes row", async ({ context, extensionPage, openPopup, pageServer, serviceWorker, withStore }) => {
    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/a", title: "A" }, { address: "https://example.com/b", title: "B" }] });
    expect(await send(extensionPage, { type: "counts" })).toMatchObject({ all: 2, building: false });
    const { loaded } = await engineStats(extensionPage);
    const hourly: Trigger = { type: "schedule", everyMinutes: 60, view: { type: "all" } };

    const idle = await makeRule(extensionPage, "Idle", "export default () => ({})", { trigger: hourly, enabled: true });
    await expect.poll(async () => (await runRecord(withStore, idle))?.due).toBeDefined();
    const first = await probeChanges(withStore);
    await shiftClock(serviceWorker, HOUR + 60_000);
    await fireAlarm(extensionPage);
    await expect.poll(async () => (await runRecord(withStore, idle))?.last).toMatchObject({ trigger: "schedule", outcome: "applied", changed: 0 });
    expect(await probeChanges(withStore)).toBe(first + 1);

    const nightly = await makeRule(extensionPage, "Nightly", `export default () => ({ addTags: ["from-schedule"] })`, { trigger: hourly, enabled: true });
    await expect.poll(async () => (await runRecord(withStore, nightly))?.due).toBeDefined();
    const second = await probeChanges(withStore);
    await shiftClock(serviceWorker, HOUR + 60_000);
    await fireAlarm(extensionPage);
    await expect.poll(() => ruleGroups(withStore, nightly)).toHaveLength(1);
    await expect.poll(async () => (await runRecord(withStore, nightly))?.running).toBeUndefined();
    await expect.poll(async () => (await runRecord(withStore, idle))?.running).toBeUndefined();
    expect(await probeChanges(withStore)).toBe(second + 2);
    expect(await searchAll(extensionPage, "", { type: "tag", tag: "from-schedule" })).toMatchObject({ matches: 2, building: false });

    await makeRule(extensionPage, "Saver", `export default () => ({ addTags: ["from-save"] })`, { trigger: SAVE, enabled: true });
    const article = await context.newPage();
    await article.goto(pageServer.url("article.html"));
    const popup = await openPopup(article);
    await expectSaved(popup);
    await expect(ranLines(popup)).toHaveText(["Saver added from-save"]);
    expect(await searchAll(extensionPage, "", { type: "tag", tag: "from-save" })).toMatchObject({ matches: 1, building: false });
    expect((await send<{ tags: [string, number, number][] }>(extensionPage, { type: "counts" })).tags).toEqual(expect.arrayContaining([["from-save", 1, 1], ["from-schedule", 2, 2]]));
    expect(await engineStats(extensionPage)).toMatchObject({ status: "ready", loaded });
  });
});

test.describe("scheduled runs and the offscreen document", () => {
  test("a scheduled run creates the offscreen document when it is closed, and the engine the new document starts opens the index and catches up on the run", async ({
    extensionPage,
    serviceWorker,
    withStore,
  }) => {
    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/a", title: "A" }, { address: "https://example.com/b", title: "B" }] });
    expect(await send(extensionPage, { type: "counts" })).toMatchObject({ all: 2, building: false });
    const rule = await makeRule(extensionPage, "Nightly", `export default () => ({ addTags: ["nightly"] })`, { trigger: { type: "schedule", everyMinutes: 60, view: { type: "all" } }, enabled: true });
    await expect.poll(async () => (await runRecord(withStore, rule))?.due).toBeDefined();
    await closeOffscreen(serviceWorker);
    expect(await engineStats(extensionPage)).toMatchObject({ status: "closed" });
    await shiftClock(serviceWorker, HOUR + 60_000);
    await fireAlarm(extensionPage);
    await expect.poll(() => ruleGroups(withStore, rule)).toHaveLength(1);
    expect(await tagsByTitle(withStore)).toEqual({ A: ["nightly"], B: ["nightly"] });
    expect(await searchAll(extensionPage, "", { type: "tag", tag: "nightly" })).toMatchObject({ matches: 2, building: false });
    expect(await engineStats(extensionPage)).toMatchObject({ status: "ready", loaded: "opened" });
  });

  test("the engine answers during a scheduled run; a run whose document closes under it once finishes, and one interrupted on its retry too counts as a failure", async ({
    expectError,
    extensionPage,
    serviceWorker,
    withStore,
  }) => {
    expectError(/the automatic run of rule .* failed twice/);
    const server = await gatedServer();
    try {
      await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/a", title: "A" }] });
      expect(await send(extensionPage, { type: "counts" })).toMatchObject({ all: 1, building: false });
      const rule = await makeRule(extensionPage, "Fetcher", `export default async () => { await fetch(${JSON.stringify(server.url)}); return { addTags: ["fetched"] }; }`, {
        trigger: { type: "schedule", everyMinutes: 60, view: { type: "all" } },
        enabled: true,
        network: true,
      });
      await expect.poll(async () => (await runRecord(withStore, rule))?.due).toBeDefined();
      await shiftClock(serviceWorker, HOUR + 60_000);
      await fireAlarm(extensionPage);
      await expect.poll(() => server.hits()).toBe(1);
      expect(await searchAll(extensionPage, "", undefined)).toMatchObject({ matches: 1, building: false });
      expect(await engineStats(extensionPage)).toMatchObject({ status: "ready" });

      await closeOffscreen(serviceWorker);
      await expect.poll(() => server.hits()).toBe(2);
      expect(await searchAll(extensionPage, "", undefined)).toMatchObject({ matches: 1, building: false });
      expect(await engineStats(extensionPage)).toMatchObject({ status: "ready", loaded: "opened" });
      server.release();
      await expect.poll(() => ruleGroups(withStore, rule)).toHaveLength(1);
      await expect.poll(async () => (await runRecord(withStore, rule))?.running).toBeUndefined();
      expect(await runRecord(withStore, rule)).toMatchObject({ last: { outcome: "applied", changed: 1 }, failures: [] });
      expect(await searchAll(extensionPage, "", { type: "tag", tag: "fetched" })).toMatchObject({ matches: 1 });

      server.hold();
      await shiftClock(serviceWorker, HOUR + 60_000);
      await fireAlarm(extensionPage);
      for (let hit = 3; hit <= 6; hit++) {
        await expect.poll(() => server.hits()).toBe(hit);
        await closeOffscreen(serviceWorker);
      }
      await expect.poll(async () => (await runRecord(withStore, rule))?.failures).toEqual(["internal"]);
      expect(await runRecord(withStore, rule)).toMatchObject({ last: { trigger: "schedule", outcome: "failed" } });
      expect((await runRecord(withStore, rule))?.running).toBeUndefined();
      await settle();
      expect(server.hits()).toBe(6);
      expect(await ruleGroups(withStore, rule)).toHaveLength(1);
    } finally {
      await server.close();
    }
  });
});
