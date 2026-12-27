/* tslint:disable */
/* eslint-disable */

export class Engine {
    free(): void;
    [Symbol.dispose](): void;
    add(id: string, created: number, changed: number, archived: boolean, starred: boolean, text_mark: number, title: string, address: string, notes: string, tags_text: string, text: string, tags: string[], collections: string[], site: string, title_key: string, details: string, kind: string, authors: string[], price: number, rating: number): void;
    /**
     * Returns `CommitInfo` as JSON.
     */
    commit(): string;
    compactPending(): string[];
    count(request: string): number;
    counts(request: string): string;
    docs(): number;
    static format(): string;
    generation(): number;
    inDictionary(term: string): boolean;
    static memoryBytes(): number;
    mergeAll(): number;
    /**
     * Returns `MergeInfo` as JSON, or `null` when no merge is left.
     */
    mergeStep(): string;
    mergesLeft(): number;
    constructor(storage: any);
    pendingBytes(): number;
    /**
     * The match's position, or -1 when the id doesn't match.
     */
    rank(request: string): number;
    remove(id: string): void;
    search(request: string): string;
    setBudget(bytes: number): void;
    setCompactPending(ids: string[]): void;
    setFresh(fresh: boolean): void;
    setMergeLimits(inline_bytes: number, step_bytes: number): void;
    similar(request: string): string;
    stats(): string;
    validate(): string[];
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_engine_free: (a: number, b: number) => void;
    readonly engine_add: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number, v: number, w: number, x: number, y: number, z: number, a1: number, b1: number, c1: number, d1: number, e1: number, f1: number, g1: number, h1: number) => [number, number];
    readonly engine_commit: (a: number) => [number, number, number, number];
    readonly engine_compactPending: (a: number) => [number, number];
    readonly engine_count: (a: number, b: number, c: number) => [number, number, number];
    readonly engine_counts: (a: number, b: number, c: number) => [number, number, number, number];
    readonly engine_docs: (a: number) => number;
    readonly engine_format: () => [number, number];
    readonly engine_generation: (a: number) => number;
    readonly engine_inDictionary: (a: number, b: number, c: number) => [number, number, number];
    readonly engine_memoryBytes: () => number;
    readonly engine_mergeAll: (a: number) => [number, number, number];
    readonly engine_mergeStep: (a: number) => [number, number, number, number];
    readonly engine_mergesLeft: (a: number) => number;
    readonly engine_new: (a: any) => [number, number, number];
    readonly engine_pendingBytes: (a: number) => number;
    readonly engine_rank: (a: number, b: number, c: number) => [number, number, number];
    readonly engine_remove: (a: number, b: number, c: number) => [number, number];
    readonly engine_search: (a: number, b: number, c: number) => [number, number, number, number];
    readonly engine_setBudget: (a: number, b: number) => void;
    readonly engine_setCompactPending: (a: number, b: number, c: number) => void;
    readonly engine_setFresh: (a: number, b: number) => void;
    readonly engine_setMergeLimits: (a: number, b: number, c: number) => void;
    readonly engine_similar: (a: number, b: number, c: number) => [number, number, number, number];
    readonly engine_stats: (a: number) => [number, number, number, number];
    readonly engine_validate: (a: number) => [number, number, number, number];
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __externref_drop_slice: (a: number, b: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
