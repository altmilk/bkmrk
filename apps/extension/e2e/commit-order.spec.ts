import type { BrowserContext, Page } from "@playwright/test";
import { EDIT_PORT } from "../lib/protocol.ts";
import { type ChromeApi, expect, holdWrites, releaseWrites, test } from "./fixtures.ts";
import { seedLibrary, type WithStore } from "./library.ts";

declare const chrome: ChromeApi;

type Held = "edit" | "bookmarks";
type HeldQueues = { held: { [kind in Held]?: { text: string; deliver(): void }[] | undefined } };

/** Lets a test hold the background's replies to the manager's edits (`edit`) and its reads of rows (`bookmarks`), and deliver them in the order it picks. */
async function holdable(context: BrowserContext): Promise<void> {
  await context.addInitScript((editPort) => {
    type Event = { addListener(listener: (...args: unknown[]) => void): void };
    type Port = { postMessage(message: { type?: string }): void; onMessage: Event; onDisconnect: Event };
    const { runtime } = chrome as unknown as { runtime?: { connect(info: { name: string }): Port } };
    if (runtime?.connect === undefined) return;
    const queues: HeldQueues["held"] = {};
    Object.assign(globalThis, { held: queues });
    const connect = runtime.connect.bind(runtime);
    runtime.connect = (info) => {
      const port = connect(info);
      let kind: Held | undefined = info.name === editPort ? "edit" : undefined;
      const post = port.postMessage.bind(port);
      port.postMessage = (message) => {
        if (message.type === "bookmarks") kind = "bookmarks";
        post(message);
      };
      // The background closes a read's port after its reply, so the close waits behind the reply.
      for (const event of [port.onMessage, port.onDisconnect]) {
        const add = event.addListener.bind(event);
        event.addListener = (listener) =>
          add((...args) => {
            const queue = kind && queues[kind];
            if (queue) queue.push({ text: event === port.onMessage ? JSON.stringify(args[0]) : "", deliver: () => listener(...args) });
            else listener(...args);
          });
      }
      return port;
    };
  }, EDIT_PORT);
}

const hold = (page: Page, kind: Held) => page.evaluate((kind) => void ((globalThis as unknown as HeldQueues).held[kind] = []), kind);
const heldReplies = (page: Page, kind: Held) => page.evaluate((kind) => (globalThis as unknown as HeldQueues).held[kind]?.map(({ text }) => text).join("\n") ?? "", kind);
const deliver = (page: Page, kind: Held) =>
  page.evaluate((kind) => {
    const { held } = globalThis as unknown as HeldQueues;
    const queue = held[kind] ?? [];
    held[kind] = undefined;
    for (const reply of queue) reply.deliver();
  }, kind);

async function send<T>(page: Page, message: unknown): Promise<T> {
  const reply = (await page.evaluate((message) => chrome.runtime.sendMessage(message), message)) as { ok: boolean; result?: T; error?: string };
  if (!reply.ok) throw new Error(`${(message as { type: string }).type} failed: ${reply.error}`);
  return reply.result as T;
}

async function runRule(extensionPage: Page, id: string, result: { title: string }) {
  const { id: rule } = await send<{ id: string }>(extensionPage, { type: "ruleCreate", name: "Retitle", code: `export default () => (${JSON.stringify(result)});`, permissions: [] });
  await send(extensionPage, { type: "ruleRun", rule, ids: [id] });
}

const stored = (withStore: WithStore, id: string) =>
  withStore(async (store, id) => {
    const bookmark = await store.get("bookmark", id as never);
    return { title: bookmark?.title, starred: bookmark?.starred };
  }, id);

const pane = (manager: Page) => manager.getByRole("region", { name: "Bookmark", exact: true });

async function open(context: BrowserContext, openManager: () => Promise<Page>, withStore: WithStore) {
  const { bookmarks } = await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/soup", title: "Lentil soup" }] });
  await holdable(context);
  const manager = await openManager();
  await manager.getByRole("row", { name: /Lentil soup/ }).click();
  return { id: bookmarks[0] as string, manager };
}

test("Escape keeps a title written after the pane's own, when the pane reads it before its commit is answered", async ({ context, extensionPage, openManager, withStore }) => {
  const { id, manager } = await open(context, openManager, withStore);
  const title = pane(manager).getByRole("textbox", { name: "Title" });
  await hold(manager, "edit");
  await title.fill("Soup tonight");
  await title.press("Enter");
  await expect.poll(async () => (await stored(withStore, id)).title).toBe("Soup tonight");
  await runRule(extensionPage, id, { title: "Lentil soup, revised" });
  await expect(manager.getByRole("row", { name: /Lentil soup, revised/ })).toBeVisible();
  await expect.poll(() => heldReplies(manager, "edit")).toContain('"saved"');
  await deliver(manager, "edit");
  await expect(title).toHaveValue("Lentil soup, revised");

  await title.press("End");
  await title.pressSequentially(" again");
  await title.press("Escape");
  await expect(pane(manager).locator(".detail")).toBeFocused();
  await expect(title).toHaveValue("Lentil soup, revised");
  // A commit the background answers after any that Escape sent.
  await pane(manager).getByRole("button", { name: /^Star/ }).click();
  await expect.poll(() => stored(withStore, id)).toMatchObject({ starred: true, title: "Lentil soup, revised" });
});

test("a title committed while an earlier commit's write is still to be read stays shown", async ({ context, extensionPage, openManager, withStore }) => {
  const { id, manager } = await open(context, openManager, withStore);
  const title = pane(manager).getByRole("textbox", { name: "Title" });
  const toast = manager.locator(".toast");
  await hold(manager, "bookmarks");
  await title.fill("First");
  await title.press("Enter");
  await expect.poll(async () => (await stored(withStore, id)).title).toBe("First");
  await expect.poll(() => heldReplies(manager, "bookmarks")).toContain("First");

  await holdWrites(extensionPage);
  await title.fill("Second");
  await title.press("Enter");
  await deliver(manager, "bookmarks");
  await expect(manager.getByRole("row", { name: /First/ })).toBeVisible();
  await expect(title).toHaveValue("Second");
  await title.press("Escape");
  await expect(pane(manager).locator(".detail")).toBeFocused();
  await expect(title).toHaveValue("Second");
  await expect(toast).not.toContainText("Discarded");

  await hold(manager, "bookmarks");
  await hold(manager, "edit");
  await releaseWrites(extensionPage);
  await expect.poll(() => heldReplies(manager, "bookmarks")).toContain("Second");
  await expect.poll(() => heldReplies(manager, "edit")).toContain("Second");
  await deliver(manager, "edit");
  await expect(title).toHaveValue("Second");
  await deliver(manager, "bookmarks");
  await expect(manager.getByRole("row", { name: /Second/ })).toBeVisible();
  await expect(title).toHaveValue("Second");
});
