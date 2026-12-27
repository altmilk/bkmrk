import type { Filter, Id, LibraryCounts, ListSort, SelectionSummary, SuggestedTag } from "@bkmrk/core";

/**
 * A request to the engine. The last word of `query` matches as a prefix unless
 * `prefix` is `false`.
 *
 * - `search`: `total` counts what `totalFilter` matches, or `filter` without
 *   it. Replies `stale` when the index's generation isn't the one named.
 * - `aggregate`: `months` holds ascending times that start the months, the
 *   last ending the last month; the reply names a month by its start's index.
 *   Site and collection counts include what is under them.
 * - `summary`: summarizes the bookmarks among `ids` that `filter` matches and
 *   counts those `query` lists, narrowed by `queryFilter`, else by `filter`.
 * - `suggestTags`: gives none while the index builds.
 * - `catchUp`: applies the log and starts the merges that remove erased text.
 */
export type EngineRequest =
  /**
   * With `opened`, a search answers from an index that is open or opens
   * whole from its files, and otherwise answers `building` with no ids,
   * starting and resuming no build, and fails on damaged files without
   * replacing them.
   */
  | { type: "search"; query: string; prefix?: boolean; filter: Filter; sort?: ListSort; offset: number; limit: number; generation?: string; totalFilter?: Filter; opened?: boolean }
  | { type: "position"; query: string; prefix?: boolean; filter: Filter; sort?: ListSort; id: Id }
  | { type: "counts" }
  | { type: "aggregate"; query: string; prefix?: boolean; filter: Filter; tags?: number; sites?: number; kinds?: boolean; collections?: boolean; months?: number[] }
  | { type: "summary"; ids: Id[]; filter?: Filter; query?: string; prefix?: boolean; queryFilter?: Filter }
  | { type: "matchCounts"; searches: { query: string; prefix?: boolean; filter: Filter }[] }
  | { type: "suggestTags"; ids: Id[] }
  | { type: "stats" }
  | { type: "catchUp" }
  | { type: "inDictionary"; term: string }
  | { type: "mergeAll" };

export interface Buckets {
  buckets: [value: string, count: number][];
  distinct: number;
}

/** `incompatible`: another format, tokenizer, or state. `stale`: built from another database, or from writes the database lost. */
export type BuildReason = "missing" | "incompatible" | "damaged" | "stale";

export interface EngineStats {
  status: "closed" | "building" | "ready";
  loaded?: "opened" | BuildReason;
  documents: number;
  build?: { read: number; started: number };
  segments: number;
  mergesLeft: number;
  bytes: number;
  /** The WebAssembly module's memory, which never shrinks while the worker runs. */
  memoryBytes: number;
  cachedBytes: number;
  /** In milliseconds, except `merges`, the number of merge steps. */
  timings: { open?: number; answer?: number; catchUp?: number; worstBuildTurn?: number; worstCommit?: number; worstCommitParts?: CommitParts; worstPersist?: number; worstMerge?: number; merges: number };
}

export interface CommitParts {
  segmentMs: number;
  deletesMs: number;
  mergeMs: number;
  gcMs: number;
  reloadMs: number;
}

export interface BuildProgress {
  done: number;
  total: number;
}

export interface EngineReplies {
  search: { ids: Id[]; matches: number; total: number; library: number; building: boolean; generation: string; stale?: true; progress?: BuildProgress; linksCut?: true };
  position: { position: number | null; building: boolean; generation: string };
  counts: LibraryCounts & { building: boolean };
  aggregate: { matches: number; tags?: Buckets; sites?: Buckets; kinds?: Buckets; collections?: [id: Id, count: number][]; months?: [start: number, count: number][]; building: boolean };
  summary: SelectionSummary & { building: boolean };
  matchCounts: { counts: number[]; building: boolean };
  suggestTags: { suggestions: [id: Id, tags: SuggestedTag[]][]; building: boolean };
  stats: EngineStats;
  catchUp: { compactPending: number };
  inDictionary: boolean;
  mergeAll: number;
}

export type EngineReply<R extends EngineRequest> = EngineReplies[R["type"]];

export interface HostOptions {
  database: string;
  directory: string;
  chunk?: number;
  /** How long a build indexes before it lets waiting requests run, in milliseconds. */
  buildSliceMs?: number;
  /** The bytes of pending documents at which a build commits a segment. */
  buildBudget?: number;
  /** The writer's memory budget outside a build. */
  budget?: number;
  /** Merges that read up to this many bytes run with the commit that makes them due; larger ones run in idle steps. */
  inlineMergeBytes?: number;
  /** The most bytes an idle merge step reads, which bounds how long it holds a request. Larger segments merge only to remove erased page text. */
  mergeStepBytes?: number;
  /** A library of up to this many bookmarks builds before the request that started the build gets its answer. */
  inlineBuild?: number;
  /** How long the worker waits without a request before an idle merge step, in milliseconds. */
  idleMs?: number;
  verify?: boolean;
}

export type ToWorker = { type: "init"; options: HostOptions } | { type: "request"; id: number; request: EngineRequest };

/**
 * Messages from the worker. A reply with `fatal` means the module can't run
 * again in this worker. `restart` asks the client to end the worker once no
 * request is in flight, which releases the memory a build took; the next
 * request starts a new one.
 */
export type FromWorker = { type: "reply"; id: number; ok: true; result: unknown } | { type: "reply"; id: number; ok: false; error: string; fatal: boolean } | { type: "restart" };
