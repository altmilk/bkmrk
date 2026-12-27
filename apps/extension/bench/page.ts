// The benchmark's code that runs in an extension page. `bench.ts` bundles it
// into a script that defines the global `bkmrkBench`.
import type { Filter, Id } from "@bkmrk/core";
import type { EngineStats } from "@bkmrk/search-engine";
import { openStore } from "@bkmrk/storage";
import { corpus, random, type CorpusOptions, type Query } from "./corpus.ts";

interface Port {
  postMessage(message: unknown): void;
  onMessage: { addListener(listener: (message: unknown) => void): void };
  disconnect(): void;
}

declare const chrome: {
  runtime: {
    sendMessage(message: unknown): Promise<{ ok: true; result: unknown } | { ok: false; error: string }>;
    connect(info: { name: string }): Port;
  };
};

async function send<T>(message: unknown): Promise<T> {
  const reply = await chrome.runtime.sendMessage(message);
  if (!reply.ok) throw new Error(reply.error);
  return reply.result as T;
}

interface Found {
  ids: string[];
  matches: number;
  total: number;
  building: boolean;
}

const BATCH = 250;
const TOP = 40;
const CHILDREN = 3;
const TAGS = 400;
const ARCHIVED = 0.1;
const UNFILED = 0.2;
const TWO_COLLECTIONS = 0.1;

export interface Targets {
  tag: string;
  collection: Id;
  savedAfter: number;
}

export async function seed(options: CorpusOptions) {
  const store = await openStore("bkmrk");
  const generated = corpus(options);
  const next = random(options.seed ^ 0x5eed);
  let generating = 0;
  let writing = 0;
  let newest = 0;
  let oldest = Infinity;
  const collections: Id[] = [];
  let top: Id | undefined;
  try {
    const tree: { id: Id; parent: Id | null; name: string }[] = [];
    for (let i = 0; i < TOP; i++) {
      const id = store.newId();
      top ??= id;
      tree.push({ id, parent: null, name: `Area ${i}` });
      for (let j = 0; j < CHILDREN; j++) {
        const child = store.newId();
        tree.push({ id: child, parent: id, name: `Topic ${j}` });
        for (let k = 0; k < CHILDREN; k++) tree.push({ id: store.newId(), parent: child, name: `Part ${k}` });
      }
    }
    await store.apply(
      tree.map(({ id, parent, name }) => ({ kind: "collection" as const, type: "create" as const, id, set: { name, parent } })),
      { actor: { type: "user" } },
    );
    collections.push(...tree.map(({ id }) => id));
    let started = performance.now();
    for (const batch of generated.bookmarks(BATCH)) {
      const made = performance.now();
      generating += made - started;
      await store.apply(
        batch.map((item) => {
          newest = Math.max(newest, item.createdAt);
          oldest = Math.min(oldest, item.createdAt);
          const tags = new Set<string>();
          for (let count = Math.floor(next() * 4); count > 0; count--) tags.add(`tag${Math.floor(TAGS * next() ** 3)}`);
          const filed = next();
          const into = filed < UNFILED ? 0 : filed < UNFILED + TWO_COLLECTIONS ? 2 : 1;
          const inCollections = new Set<Id>();
          for (let i = 0; i < into; i++) inCollections.add(collections[Math.floor(next() * collections.length)] as Id);
          return {
            kind: "bookmark" as const,
            type: "create" as const,
            id: store.newId(),
            createdAt: item.createdAt,
            set: { address: item.address, title: item.title, text: item.text, archived: next() < ARCHIVED },
            add: { tags: [...tags], collections: [...inCollections] },
          };
        }),
        { actor: { type: "user" } },
      );
      started = performance.now();
      writing += started - made;
    }
  } finally {
    store.close();
  }
  const estimate = await navigator.storage.estimate();
  const targets: Targets = { tag: "tag0", collection: top as Id, savedAfter: Math.round(newest - (newest - oldest) / 10) };
  return { summary: generated.summary(), queries: generated.queries(), targets, generating, writing, usage: estimate.usage ?? null };
}

/** Deletes the index's files. Run it before anything starts the engine. */
export async function removeIndex() {
  const root = await navigator.storage.getDirectory();
  await root.removeEntry("search", { recursive: true }).catch((error: unknown) => {
    if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
  });
}

export const stats = () => send<EngineStats>({ type: "searchStats" });

export async function timed<T>(message: unknown) {
  const started = performance.now();
  const result = await send<T>(message);
  return { ms: performance.now() - started, result };
}

export async function search(query: string, filter?: Filter, offset?: number, limit?: number) {
  const { ms, result } = await timed<Found>({ type: "search", query, ...(filter && { filter }), offset: offset ?? 0, limit: limit ?? 200 });
  return { ms, count: result.ids.length, matches: result.matches, total: result.total, building: result.building, first: result.ids[0] ?? null };
}

export async function requests(list: unknown[]) {
  const results: { ms: number; engine: number; count: number }[] = [];
  for (const message of list) {
    const { ms, result } = await timed<{ matches?: number }>(message);
    results.push({ ms, engine: (await stats()).timings.answer ?? NaN, count: result.matches ?? NaN });
  }
  return results;
}

export function queries(list: Query[]) {
  return requests(list.map(({ query }) => ({ type: "search", query, offset: 0, limit: 200 })));
}

export async function duringBuild(query: string, gap: number, limit: number) {
  const started = performance.now();
  const searches: { at: number; ms: number; building: boolean; matches: number; engineMemory: number }[] = [];
  let timings: EngineStats["timings"] | undefined;
  for (;;) {
    const at = performance.now() - started;
    const found = await search(query);
    const engine = await stats();
    if (engine.timings.worstBuildTurn !== undefined) timings = engine.timings;
    searches.push({ at, ms: found.ms, building: found.building, matches: found.matches, engineMemory: engine.memoryBytes });
    if (!found.building || at > limit) break;
    await new Promise((resolve) => setTimeout(resolve, gap));
  }
  return { searches, readyMs: performance.now() - started, worstBuildTurn: timings?.worstBuildTurn ?? null, worstCommit: timings?.worstCommit ?? null, worstCommitParts: timings?.worstCommitParts ?? null, worstPersist: timings?.worstPersist ?? null };
}

export async function allIds(query: string, chunk: number) {
  const started = performance.now();
  let read = 0;
  let matches = Infinity;
  let calls = 0;
  while (read < matches) {
    const found = await send<Found>({ type: "search", query, offset: read, limit: chunk });
    calls++;
    matches = found.matches;
    if (found.ids.length === 0) break;
    read += found.ids.length;
  }
  return { ms: performance.now() - started, read, calls };
}

export async function save(text: string, word: string, limit: number) {
  const store = await openStore("bkmrk");
  const id = store.newId();
  const started = performance.now();
  try {
    await store.apply([{ kind: "bookmark", type: "create", id, set: { address: `https://bench.example/${id}`, title: "Benchmark save", text } }], { actor: { type: "user" } });
  } finally {
    store.close();
  }
  const written = performance.now() - started;
  let found = false;
  let first: number | undefined;
  while (!found && performance.now() - started < limit) {
    const at = performance.now();
    found = (await send<Found>({ type: "search", query: word, offset: 0, limit: 10 })).ids.includes(id);
    first ??= performance.now() - at;
  }
  return { writeMs: written, firstSearchMs: first ?? null, reflectedMs: performance.now() - started, found, catchUpMs: (await stats()).timings.catchUp ?? null };
}

export async function edit(id: string, title: string, limit: number) {
  const port = chrome.runtime.connect({ name: "edit" });
  const reply = new Promise<unknown>((resolve) => port.onMessage.addListener(resolve));
  const started = performance.now();
  port.postMessage({ type: "draft", id, set: { title } });
  port.postMessage({ type: "commit", seq: 1 });
  await reply;
  const commit = performance.now() - started;
  const word = title.split(" ").at(-1) as string;
  let searches = 0;
  let found = false;
  while (!found && performance.now() - started < limit) {
    searches++;
    found = (await send<Found>({ type: "search", query: word, offset: 0, limit: 10 })).ids.includes(id);
  }
  const reflected = performance.now() - started;
  port.disconnect();
  return { commit, reflected, searches, found };
}

export async function title(id: string) {
  const { bookmarks } = await send<{ bookmarks: ({ title: string } | null)[] }>({ type: "bookmarks", ids: [id] });
  return bookmarks[0]?.title ?? null;
}
