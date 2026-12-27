import {
  collectionParents,
  isLive,
  LEARNED_SUGGESTIONS,
  hasLinkFilter,
  resolveFilter,
  SEARCH_TOKENIZER,
  searchDocument,
  searchWords,
  similarInput,
  similarRequest,
  suggestTags,
  type Bookmark,
  type BookmarkDetails,
  type EngineFilter,
  type Filter,
  type Id,
  type LibraryCounts,
  type LinkSets,
  type SearchWords,
  type SelectionSummary,
  type SimilarEvidence,
  type SuggestedTag,
  type TagCount,
} from "@bkmrk/core";
import { openStore, type ChangeRow, type IndexedDbStore } from "@bkmrk/storage";
import { Engine } from "../pkg/bkmrk_search.js";
import type { BuildReason, CommitParts, EngineReplies, EngineRequest, EngineStats, HostOptions } from "./protocol.ts";
import { OpfsStorage } from "./storage.ts";

/**
 * What the index covers, kept beside tantivy's files in `bkmrk.json`. Every
 * write that changes what the index holds adds a `changes` row in its
 * transaction, so the index is current once it has applied the rows after `seq`.
 */
interface IndexState {
  format: string;
  tokenizer: number;
  device: string;
  seq: number;
  /** The row `seq`'s own `mark`, which tells it from a row that took its number after the database lost it. */
  mark?: string | undefined;
  complete: boolean;
  cursor: Id | null;
  compact: string[];
}

const STATE_FILE = "bkmrk.json";
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const CATCH_UP_BATCH = 500;
const DAMAGED = "damaged: ";

function isDamage(error: unknown): error is Error {
  return error instanceof Error && error.message.startsWith(DAMAGED);
}

interface Build {
  read: number;
  started: number;
  added: number;
  total: number;
  cursor: Id | null;
  chunk: { bookmark: Bookmark; text: string; details?: BookmarkDetails }[];
  at: number;
  next: Id | null;
  end: boolean;
  inline: boolean;
}

interface CountsReply {
  total: number;
  archived: number;
  terms: { field: string; buckets: [string, number][]; distinct: number }[];
  months: [number, number][];
  tree: [Id, number][];
}

function wordsOf(request: { query: string; prefix?: boolean }): SearchWords | undefined {
  const words = searchWords(request.query);
  return words === undefined || request.prefix !== false ? words : { ...words, prefix: false };
}

const byCount = <T extends string>(a: [T, number], b: [T, number]) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);

/** Thrown when the module stopped (a panic or a trap); the worker can't use it again. */
export class EngineFailure extends Error {}

/**
 * The search index of one IndexedDB database, in a dedicated worker. It answers
 * requests one at a time, each after applying the `changes` rows written since
 * the last.
 *
 * It rebuilds the index from the records when it is missing, incompatible,
 * damaged, or from another database. A build runs in turns between requests,
 * which see the bookmarks committed so far, and resumes from its last commit
 * when it fails, as when the disk is full. Large merges, and those that remove
 * erased page text, run once no request has arrived for `idleMs`.
 */
export class EngineHost {
  readonly #options: Required<HostOptions>;
  readonly #onRestart: () => void;
  #store: IndexedDbStore | undefined;
  #storage: OpfsStorage | undefined;
  #engine: Engine | undefined;
  #state: IndexState | undefined;
  #parents: Map<Id, Id | null> | undefined;
  #loaded: EngineStats["loaded"];
  #build: Build | undefined;
  #queue: Promise<unknown> = Promise.resolve();
  #waiting = 0;
  #idle: ReturnType<typeof setTimeout> | undefined;
  #dead: string | undefined;
  #epoch = "";
  #repaired: string | undefined;
  #timings: EngineStats["timings"] = { merges: 0 };

  /** `onRestart` runs when a build finishes; ending the worker then releases the memory the build took. */
  constructor(options: HostOptions, onRestart: () => void = () => {}) {
    this.#options = {
      chunk: 200,
      buildSliceMs: 30,
      buildBudget: 2 << 20,
      budget: 4 << 20,
      inlineMergeBytes: 512 << 10,
      mergeStepBytes: 2 << 20,
      idleMs: 200,
      inlineBuild: 2_000,
      verify: true,
      ...options,
    };
    this.#onRestart = onRestart;
  }

  handle<R extends EngineRequest>(request: R): Promise<EngineReplies[R["type"]]> {
    // Stats report the state as it is, without opening the index or waiting for the request in progress.
    if (request.type === "stats") return Promise.resolve(this.#stats() as EngineReplies[R["type"]]);
    if (request.type === "suggestTags") {
      const ids = [...new Set(request.ids)];
      // Suggestions never open the index for nothing or wait behind a build.
      if (!LEARNED_SUGGESTIONS || this.#build !== undefined) {
        const none: EngineReplies["suggestTags"] = { suggestions: ids.map((id) => [id, []]), building: this.#build !== undefined };
        return Promise.resolve(none as EngineReplies[R["type"]]);
      }
      if (ids.length > 1) return this.#suggestEach(ids) as Promise<EngineReplies[R["type"]]>;
    }
    clearTimeout(this.#idle);
    const opened = request.type === "search" && request.opened === true;
    return this.#exclusive(async () => {
      try {
        if (opened && !(await this.#open(false))) return { ids: [], matches: 0, total: 0, library: 0, building: true, generation: "" } as unknown as EngineReplies[R["type"]];
        return (await this.#serve(request)) as EngineReplies[R["type"]];
      } catch (error) {
        if (!isDamage(error) || opened) throw error;
        await this.#repair(error);
        return (await this.#serve(request)) as EngineReplies[R["type"]];
      }
    }).finally(() => this.#scheduleIdle());
  }

  /**
   * Suggests tags for each of `ids` in a request of its own, queued once the
   * one before it is answered, so a request sent meanwhile waits for one
   * bookmark's suggestions at most.
   */
  async #suggestEach(ids: readonly Id[]): Promise<EngineReplies["suggestTags"]> {
    const suggestions: EngineReplies["suggestTags"]["suggestions"] = [];
    for (const id of ids) {
      const reply = await this.handle({ type: "suggestTags", ids: [id] });
      if (reply.building) return { suggestions: ids.map((each) => [each, []]), building: true };
      suggestions.push(...reply.suggestions);
    }
    return { suggestions, building: false };
  }

  async #serve(request: EngineRequest): Promise<unknown> {
    await this.#open();
    if (this.#build === undefined) await this.#catchUp();
    const started = performance.now();
    const answer = await this.#answer(request);
    this.#timings.answer = performance.now() - started;
    return answer;
  }

  /** Replaces files that `error` found damaged with a build, unless the build that last replaced them made these files. */
  async #repair(error: Error): Promise<void> {
    if (this.#repaired === this.#epoch) throw new Error(`the search index fails after a rebuild: ${error.message}`);
    console.error("rebuilding the search index:", error.message);
    await this.#startBuild("damaged");
    this.#repaired = this.#epoch;
  }

  #exclusive<T>(task: () => Promise<T>): Promise<T> {
    this.#waiting++;
    const result = this.#queue.then(async () => {
      this.#waiting--;
      if (this.#dead !== undefined) throw new EngineFailure(this.#dead);
      try {
        return await task();
      } catch (error) {
        if (error instanceof WebAssembly.RuntimeError) await this.#fail(error);
        // An index half open or half built with no build left to finish it would answer as if it were whole.
        if (this.#engine === undefined || (this.#state?.complete !== true && this.#build?.inline !== false)) this.#drop();
        throw error;
      }
    });
    this.#queue = result.catch(() => {});
    return result;
  }

  /** Forgets the open index and its build, so the next request opens the files again and resumes the build from the last state they hold. */
  #drop(): void {
    this.#engine?.free();
    this.#engine = undefined;
    this.#state = undefined;
    this.#build = undefined;
    this.#parents = undefined;
    this.#storage?.close();
    this.#storage = undefined;
  }

  /** Marks the files damaged, so the next worker rebuilds them, and refuses every later request. */
  async #fail(error: Error): Promise<never> {
    this.#dead = `the search engine stopped: ${error.message}`;
    await this.#storage?.markDamaged().catch(() => {});
    throw new EngineFailure(this.#dead);
  }

  get #ready(): { engine: Engine; state: IndexState; storage: OpfsStorage; store: IndexedDbStore } {
    if (this.#engine === undefined || this.#state === undefined || this.#storage === undefined || this.#store === undefined) throw new Error("the index isn't open");
    return { engine: this.#engine, state: this.#state, storage: this.#storage, store: this.#store };
  }

  /** Opens the index from its files, or starts a build when it can't. With `build` false, it starts and resumes no build. Resolves with whether the index is open. */
  async #open(build = true): Promise<boolean> {
    if (this.#engine !== undefined) return true;
    const started = performance.now();
    const store = (this.#store ??= await openStore(this.#options.database));
    const storage = (this.#storage ??= await OpfsStorage.open(this.#options.directory, { verify: this.#options.verify }));
    const stored = storage.atomicRead(STATE_FILE);
    let state: IndexState | undefined;
    let reason: BuildReason | undefined = storage.damaged === undefined ? undefined : "damaged";
    if (reason === undefined && stored === undefined) reason = "missing";
    if (reason === undefined && stored !== undefined) {
      state = JSON.parse(decoder.decode(stored)) as IndexState;
      if (state.format !== Engine.format() || state.tokenizer !== SEARCH_TOKENIZER || !Number.isSafeInteger(state.seq)) reason = "incompatible";
      // The newest row the index applied stays in the table, so a table without it lost writes the index holds.
      else if (state.device !== store.device || (state.seq > 0 && !(await this.#holds(store, state)))) reason = "stale";
    }
    if (!build && (reason !== undefined || state?.complete !== true)) return false;
    if (reason === undefined) {
      try {
        this.#engine = new Engine(storage);
        this.#epoch = crypto.randomUUID();
      } catch (error) {
        reason = error instanceof Error && error.message.startsWith("incompatible:") ? "incompatible" : "damaged";
      }
    }
    this.#timings.open = performance.now() - started;
    if (reason !== undefined || state === undefined || this.#engine === undefined) {
      if (!build) return false;
      await this.#startBuild(reason ?? "damaged");
      return true;
    }
    this.#configure(this.#engine, state.complete);
    this.#engine.setCompactPending(state.compact);
    this.#state = state;
    this.#loaded = "opened";
    if (!state.complete) await this.#resumeBuild();
    return true;
  }

  #configure(engine: Engine, complete: boolean): void {
    engine.setFresh(!complete);
    engine.setBudget(complete ? this.#options.budget : this.#options.buildBudget);
    engine.setMergeLimits(this.#options.inlineMergeBytes, this.#options.mergeStepBytes);
  }

  async #persist(): Promise<void> {
    const { engine, state, storage } = this.#ready;
    const started = performance.now();
    state.compact = engine.compactPending();
    storage.atomicWrite(STATE_FILE, encoder.encode(JSON.stringify(state)));
    await storage.persist();
    this.#timings.worstPersist = Math.max(this.#timings.worstPersist ?? 0, performance.now() - started);
  }

  #commit(engine: Engine): void {
    const started = performance.now();
    const info = JSON.parse(engine.commit()) as CommitParts & { merges: number; segments: number };
    const ms = performance.now() - started;
    if (ms > (this.#timings.worstCommit ?? 0)) {
      this.#timings.worstCommit = ms;
      this.#timings.worstCommitParts = { segmentMs: info.segmentMs, deletesMs: info.deletesMs, mergeMs: info.mergeMs, gcMs: info.gcMs, reloadMs: info.reloadMs };
    }
  }

  async #position(store: IndexedDbStore): Promise<{ seq: number; mark: string | undefined }> {
    const row = await store.db.changes.orderBy(":id").last();
    return { seq: row?.seq ?? 0, mark: row?.mark };
  }

  async #holds(store: IndexedDbStore, state: IndexState): Promise<boolean> {
    const row = await store.db.changes.get(state.seq);
    return row !== undefined && (state.mark === undefined || state.mark === row.mark);
  }

  #generation(engine: Engine): string {
    return `${this.#epoch}.${engine.generation()}`;
  }

  async #startBuild(reason: BuildReason): Promise<void> {
    this.#engine?.free();
    this.#engine = undefined;
    // The loop of a build this one replaces ends once `#build` isn't its own.
    this.#build = undefined;
    const storage = this.#storage as OpfsStorage;
    await storage.clear();
    const engine = new Engine(storage);
    this.#configure(engine, false);
    this.#engine = engine;
    this.#epoch = crypto.randomUUID();
    this.#parents = undefined;
    const store = this.#store as IndexedDbStore;
    this.#state = { format: Engine.format(), tokenizer: SEARCH_TOKENIZER, device: store.device, ...(await this.#position(store)), complete: false, cursor: null, compact: [] };
    this.#loaded = reason;
    await this.#persist();
    await this.#resumeBuild();
  }

  async #resumeBuild(): Promise<void> {
    const cursor = this.#state?.cursor ?? null;
    const docs = this.#engine?.docs() ?? 0;
    const build: Build = { read: docs, started: performance.now(), added: docs, total: docs, cursor, chunk: [], at: 0, next: cursor, end: false, inline: false };
    const db = (this.#store as IndexedDbStore).db;
    const records = await db.bookmarks.count();
    build.total = Math.max(docs, records - (await db.bookmarks.orderBy("removed").count()));
    // Set after these reads, so one that fails leaves no build that nothing runs.
    this.#build = build;
    if (records <= this.#options.inlineBuild) {
      build.inline = true;
      do {
        await this.#read(build);
      } while (!(await this.#buildSlice(build, Infinity)));
      return;
    }
    void (async () => {
      try {
        // A stale catch-up at the end starts another build, which runs its own loop.
        while (this.#build === build) {
          await this.#read(build);
          const done = await this.#exclusive(async () => {
            const started = performance.now();
            try {
              const finished = await this.#buildSlice(build, this.#options.buildSliceMs);
              this.#timings.worstBuildTurn = Math.max(this.#timings.worstBuildTurn ?? 0, performance.now() - started);
              return finished;
            } catch (error) {
              if (!isDamage(error) || this.#build !== build) throw error;
              await this.#repair(error);
              return true;
            }
          });
          if (done) break;
          // Lets the requests that arrived during the turn run.
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      } catch (error) {
        if (error instanceof EngineFailure) return;
        console.error("building the search index failed:", error);
        await this.#exclusive(async () => {
          if (this.#build === build) this.#drop();
        }).catch(() => {});
      }
    })();
  }

  async #read(build: Build): Promise<void> {
    if (build.at < build.chunk.length || build.end) return;
    const chunk = await (this.#store as IndexedDbStore).texts({ after: build.next ?? undefined, limit: this.#options.chunk });
    build.chunk = chunk;
    build.at = 0;
    build.next = chunk.at(-1)?.bookmark.id ?? build.next;
    build.end = chunk.length < this.#options.chunk;
  }

  async #buildSlice(build: Build, sliceMs: number): Promise<boolean> {
    if (this.#build !== build) return true;
    const { engine, state } = this.#ready;
    const started = performance.now();
    let full = false;
    while (build.at < build.chunk.length && !full && performance.now() - started < sliceMs) {
      const { bookmark, text, details } = build.chunk[build.at++] as Build["chunk"][number];
      if (!bookmark.deleted) {
        this.#add(engine, bookmark, text, details);
        build.added++;
      }
      build.read++;
      build.cursor = bookmark.id;
      full = engine.pendingBytes() >= this.#options.buildBudget;
    }
    const finished = build.end && build.at === build.chunk.length;
    if (!finished && !full) return false;
    this.#commit(engine);
    state.cursor = build.cursor;
    if (finished) {
      state.complete = true;
      this.#configure(engine, true);
      this.#build = undefined;
    }
    await this.#persist();
    if (!finished) return false;
    await this.#catchUp();
    if (this.#build === undefined && !build.inline) this.#onRestart();
    return true;
  }

  #add(engine: Engine, bookmark: Bookmark, text: string, details: BookmarkDetails | undefined): void {
    const document = searchDocument(bookmark, text, details);
    if (document === undefined) {
      engine.remove(bookmark.id);
      return;
    }
    const { id, created, changed, archived, starred, textMark, title, address, notes, tagText, tags, collections, site, titleKey } = document;
    engine.add(id, created, changed, archived, starred, textMark, title, address, notes, tagText, document.text, tags, collections, site, titleKey, document.details, document.kind, document.authors, document.price, document.rating);
  }

  /**
   * Deletes only the rows before the one the previous state ends at: when the
   * newest state doesn't parse, opening falls back to that one and catches up.
   */
  async #catchUp(): Promise<void> {
    const { engine, state, store } = this.#ready;
    const started = performance.now();
    const db = store.db;
    const rows: ChangeRow[] = await db.changes.where(":id").above(state.seq).toArray();
    const last = rows.at(-1)?.seq;
    if (last === undefined) return;
    const ids = [...new Set(rows.flatMap((row) => row.bookmarks))];
    if (rows.some((row) => row.collections)) this.#parents = undefined;
    for (let at = 0; at < ids.length; at += CATCH_UP_BATCH) {
      for (const { bookmark, text, details } of await store.textsOf(ids.slice(at, at + CATCH_UP_BATCH))) this.#add(engine, bookmark, text, details);
      // A large catch-up commits as a build does, so the writer's memory stays within the budget; applying a row twice changes nothing.
      if (engine.pendingBytes() >= this.#options.buildBudget) this.#commit(engine);
    }
    this.#commit(engine);
    const covered = state.seq;
    state.seq = last;
    state.mark = rows.at(-1)?.mark;
    await this.#persist();
    await db.changes.where(":id").below(covered).delete();
    this.#timings.catchUp = performance.now() - started;
  }

  #scheduleIdle(): void {
    clearTimeout(this.#idle);
    if (this.#engine === undefined || this.#build !== undefined || this.#dead !== undefined || this.#engine.mergesLeft() === 0) return;
    this.#idle = setTimeout(() => {
      if (this.#waiting > 0) return;
      this.#exclusive(async () => {
        const engine = this.#engine;
        if (engine === undefined || this.#build !== undefined) return;
        let step: { ms: number } | null;
        try {
          step = JSON.parse(engine.mergeStep()) as { ms: number } | null;
        } catch (error) {
          if (!isDamage(error)) throw error;
          await this.#repair(error);
          return;
        }
        if (step === null) return;
        this.#timings.merges++;
        this.#timings.worstMerge = Math.max(this.#timings.worstMerge ?? 0, step.ms);
        await this.#persist();
      })
        .catch((error: unknown) => {
          if (!(error instanceof EngineFailure)) console.error("merging the search index failed:", error);
        })
        .finally(() => this.#scheduleIdle());
    }, this.#options.idleMs);
  }

  async #parentsOf(store: IndexedDbStore): Promise<Map<Id, Id | null>> {
    return (this.#parents ??= collectionParents(await store.collections()));
  }

  async #linksFor(request: EngineRequest, store: IndexedDbStore): Promise<LinkSets | undefined> {
    const filters = [...(["filter", "totalFilter", "queryFilter"] as const).map((key) => (request as Partial<Record<typeof key, Filter>>)[key]), ...("searches" in request ? request.searches.map((search) => search.filter) : [])];
    return filters.some((filter) => filter !== undefined && hasLinkFilter(filter)) ? store.linkSets() : undefined;
  }

  async #answer(request: EngineRequest): Promise<unknown> {
    const { engine, store } = this.#ready;
    const links = await this.#linksFor(request, store);
    const building = this.#build !== undefined;
    const generation = this.#generation(engine);
    switch (request.type) {
      case "search": {
        const parents = await this.#parentsOf(store);
        const filter = resolveFilter(request.filter, parents, links);
        const words = wordsOf(request);
        const counted = request.totalFilter === undefined ? filter : resolveFilter(request.totalFilter, parents, links);
        const total = engine.count(JSON.stringify({ words: [], prefix: false, filter: counted }));
        const library = engine.docs();
        const stale = request.generation !== undefined && request.generation !== generation;
        const progress = this.#build === undefined ? undefined : { done: Math.min(this.#build.added, this.#build.total), total: this.#build.total };
        const linksCut = links?.cut !== undefined && links.cut.length > 0;
        const answered = { total, library, building, generation, ...(stale && { stale }), ...(progress && { progress }), ...(linksCut && { linksCut: true as const }) };
        if (words === undefined) return { ids: [], matches: 0, ...answered };
        const found = JSON.parse(engine.search(JSON.stringify({ ...words, filter, sort: request.sort ?? "best", offset: request.offset, limit: request.limit }))) as { ids: Id[]; matches: number };
        return { ...found, ...answered };
      }
      case "position": {
        const words = wordsOf(request);
        if (words === undefined) return { position: null, building, generation };
        const filter = resolveFilter(request.filter, await this.#parentsOf(store), links);
        const rank = engine.rank(JSON.stringify({ ...words, filter, sort: request.sort ?? "best", id: request.id }));
        return { position: rank < 0 ? null : rank, building, generation };
      }
      case "counts":
        return { ...this.#libraryCounts(engine, await this.#parentsOf(store)), building };
      case "aggregate": {
        const parents = await this.#parentsOf(store);
        const words = wordsOf(request);
        const filter: EngineFilter = words === undefined ? { type: "none" } : resolveFilter(request.filter, parents, links);
        const terms = [
          ...(request.tags === undefined ? [] : [{ field: "tag", limit: request.tags }]),
          ...(request.sites === undefined ? [] : [{ field: "site", limit: request.sites }]),
          ...(request.kinds === true ? [{ field: "kind" }] : []),
        ];
        const counted = counts(engine, {
          ...(words ?? { words: [], prefix: false }),
          filter,
          terms,
          months: request.months ?? [],
          ...(request.collections && { tree: [...parents] }),
        });
        const field = (name: string) => {
          const found = counted.terms.find((terms) => terms.field === name);
          return found && { buckets: found.buckets, distinct: found.distinct };
        };
        return {
          matches: counted.total,
          ...(request.tags !== undefined && { tags: field("tag") }),
          ...(request.sites !== undefined && { sites: field("site") }),
          ...(request.kinds === true && { kinds: field("kind") }),
          ...(request.collections && { collections: counted.tree }),
          ...(request.months !== undefined && { months: counted.months.map(([index, count]): [number, number] => [request.months?.[index] as number, count]) }),
          building,
        };
      }
      case "summary": {
        const summary = this.#summary(engine, request.ids, request.filter, await this.#parentsOf(store), links);
        if (request.query === undefined) return { ...summary, building };
        const words = wordsOf({ query: request.query, ...(request.prefix !== undefined && { prefix: request.prefix }) });
        const listed: EngineFilter = {
          type: "and",
          filters: [{ type: "ids", ids: summary.ids }, resolveFilter(request.queryFilter ?? request.filter ?? { type: "all" }, await this.#parentsOf(store), links)],
        };
        return { ...summary, listed: words === undefined ? 0 : engine.count(JSON.stringify({ ...words, filter: listed })), building };
      }
      case "matchCounts": {
        const parents = await this.#parentsOf(store);
        const counts = request.searches.map((search) => {
          const { filter } = search;
          const words = wordsOf(search);
          return words === undefined ? 0 : engine.count(JSON.stringify({ ...words, filter: resolveFilter(filter, parents, links) }));
        });
        return { counts, building };
      }
      case "suggestTags": {
        if (building) return { suggestions: request.ids.map((id) => [id, []]), building };
        const ids = [...new Set(request.ids)];
        const found = new Map((await store.textsOf(ids)).map((item) => [item.bookmark.id, item]));
        const suggestions: [Id, SuggestedTag[]][] = [];
        for (const id of ids) {
          const item = found.get(id);
          if (item === undefined || !isLive(item.bookmark)) continue;
          const { bookmark, text, details } = item;
          const input = similarInput(bookmark, text, details);
          const evidence = JSON.parse(engine.similar(JSON.stringify(similarRequest(input, { type: "all" }, [bookmark.id])))) as SimilarEvidence;
          suggestions.push([bookmark.id, suggestTags(evidence, bookmark.tags)]);
        }
        return { suggestions, building };
      }
      case "stats":
        return this.#stats();
      case "catchUp":
        return { compactPending: engine.compactPending().length };
      case "inDictionary":
        return engine.inDictionary(request.term);
      case "mergeAll": {
        const ms = engine.mergeAll();
        await this.#persist();
        return ms;
      }
    }
  }

  #libraryCounts(engine: Engine, parents: Map<Id, Id | null>): LibraryCounts {
    const none = { words: [], prefix: false };
    const current = counts(engine, { ...none, filter: { type: "not", filter: { type: "archived" } }, terms: [{ field: "tag" }], tree: [...parents] });
    const every = counts(engine, { ...none, filter: { type: "all" }, terms: [{ field: "tag" }] });
    const unfiled = resolveFilter({ type: "and", filters: [{ type: "not", filter: { type: "archived" } }, { type: "unfiled" }] }, parents);
    const starred: EngineFilter = { type: "and", filters: [{ type: "not", filter: { type: "archived" } }, { type: "starred" }] };
    const counted = new Map(current.terms[0]?.buckets ?? []);
    const tags: TagCount[] = (every.terms[0]?.buckets ?? []).map(([tag, total]) => [tag, counted.get(tag) ?? 0, total]);
    tags.sort((a, b) => b[1] - a[1] || b[2] - a[2] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return {
      all: current.total,
      unfiled: engine.count(JSON.stringify({ ...none, filter: unfiled })),
      archived: every.archived,
      starred: engine.count(JSON.stringify({ ...none, filter: starred })),
      collections: current.tree,
      tags,
    };
  }

  #summary(engine: Engine, ids: readonly Id[], filter: Filter | undefined, parents: Map<Id, Id | null>, links: LinkSets | undefined): SelectionSummary {
    const asked: EngineFilter = { type: "ids", ids: [...new Set(ids)] };
    const combined: EngineFilter = filter === undefined ? asked : { type: "and", filters: [asked, resolveFilter(filter, parents, links)] };
    const none = { words: [], prefix: false };
    const found = new Set((JSON.parse(engine.search(JSON.stringify({ ...none, filter: combined, offset: 0, limit: ids.length }))) as { ids: Id[] }).ids);
    const counted = counts(engine, { ...none, filter: combined, terms: [{ field: "tag" }, { field: "collection" }] });
    const ordered = [...new Set(ids)].filter((id) => found.has(id));
    return {
      ids: ordered,
      bookmarks: ordered.length,
      archived: counted.archived,
      starred: engine.count(JSON.stringify({ ...none, filter: { type: "and", filters: [combined, { type: "starred" }] } })),
      tags: (counted.terms[0]?.buckets ?? []).sort(byCount),
      collections: ((counted.terms[1]?.buckets ?? []) as [Id, number][]).filter(([id]) => parents.has(id)).sort(byCount),
    };
  }

  #stats(): EngineStats {
    const engine = this.#engine;
    const status = engine === undefined ? "closed" : this.#build === undefined ? "ready" : "building";
    const stats = engine === undefined ? undefined : (JSON.parse(engine.stats()) as { docs: number; segments: unknown[]; cachedBytes: number });
    return {
      status,
      ...(this.#loaded !== undefined && { loaded: this.#loaded }),
      documents: stats?.docs ?? 0,
      ...(this.#build !== undefined && { build: { read: this.#build.read, started: this.#build.started } }),
      segments: stats?.segments.length ?? 0,
      mergesLeft: engine?.mergesLeft() ?? 0,
      bytes: this.#storage?.bytes().mapped ?? 0,
      memoryBytes: Engine.memoryBytes(),
      cachedBytes: stats?.cachedBytes ?? 0,
      timings: { ...this.#timings },
    };
  }

  close(): void {
    clearTimeout(this.#idle);
    this.#engine?.free();
    this.#engine = undefined;
    this.#storage?.close();
    this.#storage = undefined;
    this.#store?.close();
  }
}

function counts(engine: Engine, request: { words: string[]; prefix: boolean; filter: EngineFilter; terms: { field: string; limit?: number }[]; months?: number[]; tree?: [Id, Id | null][] }): CountsReply {
  return JSON.parse(engine.counts(JSON.stringify(request))) as CountsReply;
}
