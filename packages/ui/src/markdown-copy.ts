import { ASK_BOOKMARKS, ASK_CHARACTERS, copiedText, downloadedText, MarkdownBuilder, markdownFileName, markdownParts, partsLength, tickedOrder, type MarkdownEntry, type MarkdownList, type MarkdownOptions } from "./markdown.ts";
import type { Settings } from "./settings.ts";
import { PROBLEM_FIRST, SearchProblem, type ListedView, type MarkdownSource, type RunScope } from "./source.ts";

export type MarkdownTarget = { id: string } | { ticked: string[]; view: ListedView; shown: ReadonlyMap<string, number> } | { scope: RunScope; list?: MarkdownList | undefined; name: string };

export type MarkdownMode = "copy" | "options" | "download";

export interface MarkdownAsk {
  ids: string[] | Promise<string[]>;
  shown?: ReadonlyMap<string, number> | undefined;
  list?: MarkdownList | undefined;
  read?: { entries: MarkdownEntry[]; text: boolean };
  scope: { kind: "one" | "ticked" } | { kind: "list"; name: string };
}

/**
 * How long a copy may take before it opens the Copy preview instead. Browsers
 * let a page write the clipboard only for a few seconds after a click.
 */
export const DIRECT_MS = 1_500;

export interface MarkdownDone {
  bar: string;
  copied: boolean;
}

export function markdownAsk(source: MarkdownSource, target: MarkdownTarget): MarkdownAsk {
  const ids = "id" in target ? [target.id] : source.list("ticked" in target ? { view: target.view, ids: target.ticked } : target.scope);
  // The preview reports a failure to find the bookmarks; a copy that stops before it does doesn't.
  if (!Array.isArray(ids)) ids.catch(() => {});
  if ("id" in target) return { ids, scope: { kind: "one" } };
  if ("ticked" in target) return { ids, shown: target.shown, scope: { kind: "ticked" } };
  return { ids, list: target.list, scope: { kind: "list", name: target.name } };
}

/**
 * Copies or downloads `target` as Markdown and resolves with the toast's text,
 * or with what the Copy preview opens on for `options`, a document over the
 * `ASK_` limits, or work that takes longer than `DIRECT_MS`. Call it from the
 * click. Resolves with `undefined` once `signal` aborts.
 */
export async function copyMarkdown(
  source: MarkdownSource,
  target: MarkdownTarget,
  mode: MarkdownMode,
  options: MarkdownOptions,
  paths: (id: string) => readonly string[] | undefined,
  signal: AbortSignal,
): Promise<MarkdownDone | { ask: MarkdownAsk } | undefined> {
  const late = AbortSignal.timeout(DIRECT_MS);
  const stop = AbortSignal.any([signal, late]);
  const ask = markdownAsk(source, target);
  if (mode === "options") return { ask };
  try {
    const ids = await until(Promise.resolve(ask.ids), stop);
    if (ids.length === 0) return { bar: "Nothing to copy", copied: false };
    if (ids.length > ASK_BOOKMARKS) return { ask };
    const text = needsText(options);
    let entries = await readEntries(source, ids, text, paths, { signal: stop });
    if (ask.shown !== undefined) entries = tickedOrder(entries, ask.shown);
    if (entries.length === 0) return { bar: "Nothing to copy", copied: false };
    const parts = markdownParts(entries, options, { list: ask.list, now: Date.now() });
    const length = partsLength(parts);
    if (length > ASK_CHARACTERS || late.aborted) return { ask: { ...ask, read: { entries, text } } };
    if (mode === "download") {
      const name = markdownFileName(Date.now());
      downloadMarkdown(parts, name);
      return { bar: downloadedText(name), copied: false };
    }
    await navigator.clipboard.writeText(parts.join(""));
    return { bar: copiedText(entries, length), copied: true };
  } catch (error) {
    if (signal.aborted) return undefined;
    if (error instanceof SearchProblem) return { bar: PROBLEM_FIRST, copied: false };
    if (late.aborted) return { ask };
    throw error;
  }
}

function pause(): Promise<void> {
  return new Promise((resolve) => {
    // A message posts a task at once; a timer may wait a whole second in a background tab.
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(undefined);
  });
}

const SLICE_MS = 8;

/**
 * Builds the document a few entries at a time with pauses between, so a long
 * one doesn't hold up the page. `ends` is as in `MarkdownBuilder`. Rejects with
 * `signal`'s reason once it aborts.
 */
export async function buildMarkdown(
  entries: readonly MarkdownEntry[],
  options: MarkdownOptions,
  context: { list?: MarkdownList | undefined; now: number },
  signal: AbortSignal,
): Promise<{ parts: string[]; ends: number[] }> {
  const builder = new MarkdownBuilder(entries.length, options, context);
  let slice = performance.now();
  for (const entry of entries) {
    builder.add(entry);
    if (performance.now() - slice > SLICE_MS) {
      await pause();
      signal.throwIfAborted();
      slice = performance.now();
    }
  }
  return { parts: builder.finish(), ends: builder.ends };
}

function until<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason as Error);
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason as Error);
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export function markdownOptions(settings: Settings): MarkdownOptions {
  return {
    text: settings.markdownText,
    notes: settings.markdownNotes === "on",
    tags: settings.markdownTags === "on",
    collections: settings.markdownCollections === "on",
    saved: settings.markdownSaved === "on",
    details: settings.markdownDetails === "on",
    counts: settings.markdownCounts === "on",
    layout: settings.markdownLayout,
  };
}

export function markdownSettings(options: MarkdownOptions): Pick<Settings, "markdownText" | "markdownNotes" | "markdownTags" | "markdownCollections" | "markdownSaved" | "markdownDetails" | "markdownCounts" | "markdownLayout"> {
  const on = (value: boolean) => (value ? "on" : "off");
  return {
    markdownText: options.text,
    markdownNotes: on(options.notes),
    markdownTags: on(options.tags),
    markdownCollections: on(options.collections),
    markdownSaved: on(options.saved),
    markdownDetails: on(options.details),
    markdownCounts: on(options.counts),
    markdownLayout: options.layout,
  };
}

export function needsText(options: MarkdownOptions): boolean {
  return options.layout === "sections" && options.text !== "none";
}

export async function readEntries(
  source: MarkdownSource,
  ids: readonly string[],
  text: boolean,
  paths: (id: string) => readonly string[] | undefined,
  options: { signal?: AbortSignal; progress?: (read: number) => void } = {},
): Promise<MarkdownEntry[]> {
  const entries: MarkdownEntry[] = [];
  let at = 0;
  while (at < ids.length) {
    options.signal?.throwIfAborted();
    const batch = source.read(ids.slice(at), text);
    const { pages, read } = options.signal === undefined ? await batch : await until(batch, options.signal);
    if (read === 0) throw new Error("a page text read answered no ids");
    at += read;
    for (const { bookmark, text: body } of pages) {
      entries.push({
        id: bookmark.id,
        address: bookmark.address,
        title: bookmark.title,
        notes: bookmark.notes,
        tags: bookmark.tags,
        collections: bookmark.collections.map((id) => paths(id)).filter((path) => path !== undefined),
        createdAt: bookmark.createdAt,
        text: body,
        ...(bookmark.details !== undefined && { details: bookmark.details }),
      });
    }
    options.progress?.(at);
  }
  options.signal?.throwIfAborted();
  return entries;
}

const REVOKE_MS = 60_000;

/** Downloads through a link, which needs no `downloads` permission, and a `Blob` of the parts, which has no string's length limit. */
export function downloadMarkdown(parts: string[], name: string, type = "text/markdown;charset=utf-8"): void {
  const address = URL.createObjectURL(new Blob(parts, { type }));
  const link = document.createElement("a");
  link.href = address;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(address), REVOKE_MS);
}
