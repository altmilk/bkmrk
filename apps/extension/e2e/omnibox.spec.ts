import type { BrowserContext, Page, Worker } from "@playwright/test";
import { type ChromeApi, expect, test } from "./fixtures.ts";
import { seedLibrary } from "./library.ts";

declare const chrome: ChromeApi;

interface Suggestion {
  content: string;
  description: string;
}

interface OmniboxApi {
  omnibox: {
    setDefaultSuggestion(suggestion: { description: string }): Promise<void>;
    onInputChanged: { dispatch(text: string, suggest: (suggestions: Suggestion[]) => void): void };
    onInputEntered: { dispatch(text: string, disposition: string): void };
  };
}

async function runningWorker(context: BrowserContext): Promise<Worker> {
  const workers = context.serviceWorkers();
  return workers.at(-1) ?? (await context.waitForEvent("serviceworker"));
}

function suggest(worker: Worker, text: string): Promise<Suggestion[]> {
  return worker.evaluate(
    (text) => new Promise<Suggestion[]>((resolve) => (globalThis as unknown as { chrome: OmniboxApi }).chrome.omnibox.onInputChanged.dispatch(text, resolve)),
    text,
  );
}

/** Records each description the background passes to `setDefaultSuggestion`, which has no getter, and still passes it to Chrome. */
function recordDefaults(worker: Worker): Promise<void> {
  return worker.evaluate(() => {
    const omnibox = (globalThis as unknown as { chrome: OmniboxApi }).chrome.omnibox;
    const set = omnibox.setDefaultSuggestion.bind(omnibox);
    const seen: string[] = [];
    Object.assign(globalThis, { defaults: seen });
    omnibox.setDefaultSuggestion = (suggestion) => {
      seen.push(suggestion.description);
      return set(suggestion);
    };
  });
}

function lastDefault(worker: Worker): Promise<string | undefined> {
  return worker.evaluate(() => (globalThis as unknown as { defaults: string[] }).defaults.at(-1));
}

function enter(worker: Worker, text: string, disposition: "currentTab" | "newForegroundTab" | "newBackgroundTab"): Promise<void> {
  return worker.evaluate(({ text, disposition }) => (globalThis as unknown as { chrome: OmniboxApi }).chrome.omnibox.onInputEntered.dispatch(text, disposition), { text, disposition });
}

async function send<T>(page: Page, message: unknown): Promise<T> {
  const reply = (await page.evaluate((message) => chrome.runtime.sendMessage(message), message)) as { ok: boolean; result?: T; error?: string };
  if (!reply.ok) throw new Error(`${(message as { type: string }).type} failed: ${reply.error}`);
  return reply.result as T;
}

test("the bk keyword suggests bookmarks from the index with the search syntax and opens what Enter chooses", async ({ context, extensionPage, openManager, withStore, pageServer, stopServiceWorker }) => {
  const bread = pageServer.url("article.html?bread");
  const butter = pageServer.url("article.html?butter");
  const soup = pageServer.url("second.html?soup");
  await seedLibrary(withStore, {
    bookmarks: [
      { address: soup, title: "Lentil soup", tags: ["recipe"], age: 3 },
      { address: butter, title: `Bread & "butter" <notes>`, tags: ["notes"], age: 2 },
      { address: bread, title: "Sourdough bread", tags: ["recipe"], starred: true, age: 1 },
    ],
  });
  let worker = await runningWorker(context);

  await recordDefaults(worker);
  expect(await suggest(worker, "bread")).toEqual([]);
  await expect.poll(() => lastDefault(worker)).toBe("Search is getting ready. Press Enter to search bkmrk for <match>bread</match>");
  expect(await send<{ status: string; documents: number }>(extensionPage, { type: "searchStats" })).toMatchObject({ status: "closed", documents: 0 });

  const manager = await openManager();
  await expect(manager.getByRole("row")).toHaveCount(3);
  const site = new URL(bread).host.replace(/:\d+$/, "");
  await expect.poll(() => suggest(worker, "bread")).toEqual([
    { content: bread, description: `Sourdough <match>bread</match> <dim>–</dim> <url>${site}</url>` },
    { content: butter, description: `<match>Bread</match> &amp; &quot;butter&quot; &lt;notes&gt; <dim>–</dim> <url>${site}</url>` },
  ]);
  expect(await lastDefault(worker)).toBe("Search bookmarks for <match>bread</match>");
  expect((await suggest(worker, "sourd")).map((found) => found.content)).toEqual([bread]);
  expect((await suggest(worker, "is:starred")).map((found) => found.content)).toEqual([bread]);
  expect((await suggest(worker, "tag:recipe -is:starred")).map((found) => found.content)).toEqual([soup]);
  expect(await suggest(worker, "nothing matches this")).toEqual([]);

  await stopServiceWorker();
  await send(extensionPage, { type: "searchStats" });
  worker = await runningWorker(context);
  expect((await suggest(worker, "lentil")).map((found) => found.content)).toEqual([soup]);

  const tab = await context.newPage();
  await tab.goto(pageServer.url("second.html"));
  await tab.bringToFront();
  await enter(worker, bread, "currentTab");
  await expect(tab).toHaveURL(bread);
  const front = context.waitForEvent("page");
  await enter(worker, soup, "newForegroundTab");
  await expect(await front).toHaveURL(soup);
  const behind = context.waitForEvent("page");
  await enter(worker, butter, "newBackgroundTab");
  await expect(await behind).toHaveURL(butter);

  const search = context.waitForEvent("page");
  await enter(worker, `tag:recipe soup`, "newForegroundTab");
  const searched = await search;
  await expect(searched).toHaveURL(/\/manager\.html\?q=tag%3Arecipe\+soup$/);
  await expect(searched.getByRole("button", { name: "Edit filter tag:recipe" })).toBeVisible();
  await expect(searched.getByRole("combobox", { name: "Search bookmarks" })).toHaveValue("soup");
  await expect(searched.getByRole("row")).toHaveCount(1);
});

/**
 * Chrome reports nothing about a suggestion that doesn't parse, but
 * `setDefaultSuggestion` parses its description as the same XML and rejects.
 * Resolves with each rejection's message.
 */
function parseErrors(worker: Worker, descriptions: string[]): Promise<string[]> {
  return worker.evaluate(async (descriptions) => {
    const errors: string[] = [];
    for (const description of [...descriptions, descriptions.join("")]) {
      await (globalThis as unknown as { chrome: OmniboxApi }).chrome.omnibox.setDefaultSuggestion({ description }).catch((error: Error) => errors.push(error.message));
    }
    return errors;
  }, descriptions);
}

test("titles and typed text with characters XML forbids give descriptions Chrome parses", async ({ context, openManager, withStore, pageServer }) => {
  const plain = pageServer.url("article.html?plain");
  const odd = pageServer.url("article.html?odd");
  await seedLibrary(withStore, {
    bookmarks: [
      { address: plain, title: "Bread one", age: 2 },
      { address: odd, title: "Bread \uffff two \ufffe", age: 1 },
    ],
  });
  const manager = await openManager();
  await expect(manager.getByRole("row")).toHaveCount(2);
  const worker = await runningWorker(context);
  await expect.poll(async () => (await suggest(worker, "bread")).length).toBe(2);
  const suggestions = await suggest(worker, "bread");
  expect(suggestions.map((found) => found.content)).toEqual([odd, plain]);
  expect(await parseErrors(worker, suggestions.map((found) => found.description))).toEqual([]);
  // A raw U+FFFF is what Chrome refuses, so the check above would see one.
  expect(await parseErrors(worker, ["Bread \uffff"])).toEqual([expect.stringContaining("PCDATA invalid Char value 65535"), expect.stringContaining("PCDATA invalid Char value 65535")]);
  await suggest(worker, "bread \uffff");
});
