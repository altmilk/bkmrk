import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, RULE_HOST, type ChromeApi } from "./fixtures.ts";
import type { WithStore } from "./library.ts";

declare const chrome: ChromeApi;

export type Trigger = { type: "manual" } | { type: "save" } | { type: "schedule"; everyMinutes: number; view: Record<string, string> };

export const SAVE: Trigger = { type: "save" };

export interface RunRecord {
  rule: string;
  last?: { time: number; trigger: string; outcome: string; group?: string; changed: number; failed: number; message?: string };
  failures: string[];
  paused?: string;
}

export interface StoredGroup {
  id: string;
  first: string;
  actor: { type: string; rule?: string };
  action: { type: string; tag?: string; count: number };
  depth: number;
  entries: number;
}

export const recipeCode = (id: string) => readFileSync(new URL(`../../../packages/rules/src/recipes/${id}.js`, import.meta.url), "utf8");

export async function send<T>(page: Page, message: unknown): Promise<T> {
  const reply = (await page.evaluate((message) => chrome.runtime.sendMessage(message), message)) as { ok: boolean; result?: T; error?: string };
  if (!reply.ok) throw new Error(`${(message as { type: string }).type} failed: ${reply.error}`);
  return reply.result as T;
}

export async function ruleEdit(page: Page, edit: Record<string, unknown>): Promise<{ status: string }> {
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

export async function makeRule(page: Page, name: string, code: string, options: { trigger?: Trigger; enabled?: boolean; network?: boolean } = {}): Promise<string> {
  const { id } = await send<{ id: string }>(page, { type: "ruleCreate", name, code, permissions: options.network ? ["network"] : [] });
  if (options.trigger !== undefined || options.enabled !== undefined) {
    expect(await ruleEdit(page, { type: "trigger", id, trigger: options.trigger ?? { type: "manual" }, enabled: options.enabled ?? false })).toMatchObject({ status: "saved" });
  }
  return id;
}

export function runRecord(withStore: WithStore, rule: string): Promise<RunRecord | undefined> {
  return withStore(async (store, key) => (await store.db.meta.get(key))?.value as RunRecord | undefined, `ruleRun:${rule}`);
}

export function ruleGroups(withStore: WithStore, rule?: string): Promise<StoredGroup[]> {
  return withStore(
    async (store, rule) =>
      ((await store.db.groups.toArray()) as unknown as StoredGroup[])
        .filter((group) => group.actor.type === "rule" && (rule === null || group.actor.rule === rule))
        .sort((a, b) => (a.first < b.first ? -1 : 1)),
    rule ?? null,
  );
}

export function groupBookmarks(withStore: WithStore, group: string): Promise<string[]> {
  return withStore(async (store, group) => [...new Set((await store.db.log.where("group").equals(group).toArray()).flatMap((entry) => (entry.op.kind === "bookmark" ? [entry.op.id as string] : [])))].sort(), group);
}

export function saveRows(withStore: WithStore): Promise<number> {
  return withStore(async (store) => (await store.db.meta.where("key").startsWith("ruleSave").toArray()).length, null);
}

export function byAddress(withStore: WithStore): Promise<Record<string, { title: string; tags: string[]; collections: string[] }>> {
  return withStore(
    async (store) =>
      Object.fromEntries((await store.db.bookmarks.toArray()).filter((row) => !row.deleted).map((row) => [row.address, { title: row.title, tags: [...row.tags].sort(), collections: [...row.collections].sort() }])),
    null,
  );
}

export interface HistoryRow {
  id: string;
  who: { type: string; name?: string };
  action: { type: string; count: number };
  depth: number;
  undone: boolean;
}

export async function historyGroups(page: Page): Promise<HistoryRow[]> {
  return (await send<{ groups: HistoryRow[] }>(page, { type: "history", limit: 50 })).groups;
}

export async function restartBackground(extensionPage: Page, stopServiceWorker: () => Promise<void>): Promise<void> {
  await stopServiceWorker();
  await send(extensionPage, { type: "bookmarks", ids: [] });
}

export const settle = () => new Promise((resolve) => setTimeout(resolve, 1500));

export async function gatedServer(): Promise<{ url: string; hits(): number; hold(): void; release(): void; close(): Promise<void> }> {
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
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export async function windowOf(page: Page): Promise<number> {
  const [tab] = (await page.evaluate(() => (globalThis as unknown as { chrome: { tabs: { query(info: object): Promise<{ windowId: number }[]> } } }).chrome.tabs.query({ lastFocusedWindow: true }))) as { windowId: number }[];
  if (tab === undefined) throw new Error("the window has no tab");
  return tab.windowId;
}
