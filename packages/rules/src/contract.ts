import type { BookmarkDetails, DetailsType, RulePermission } from "@bkmrk/core";
import type { Kind } from "./kinds.ts";

/**
 * The version of the rule contract: the bookmark view, the changes, the
 * globals, the limits' defaults, and the errors. `contract.test.ts` pins it;
 * a change to any of them needs a new version, because published recipes
 * depend on it.
 */
export const RULE_API_VERSION = 14;

/** The most bookmarks a manual or scheduled run reads suggested tags for; a larger run gives every bookmark `[]`. */
export const SUGGEST_RUN_LIMIT = 200;

/** What a rule receives: a frozen copy of one bookmark. `docs/RULE-API.md` describes each field. */
export interface BookmarkView {
  id: string;
  address: string;
  origin: string;
  protocol: string;
  host: string;
  hostname: string;
  port: string;
  pathname: string;
  search: string;
  hash: string;
  params: [string, string][];
  title: string;
  notes: string;
  /** Sorted. */
  tags: string[];
  /** Each collection that holds the bookmark, as the names from a top-level collection down to it, at most 32; sorted. */
  collections: string[][];
  text: string;
  archived: boolean;
  starred: boolean;
  /** Milliseconds since the Unix epoch. */
  savedAt: number;
  /** Milliseconds since the Unix epoch. */
  changedAt: number;
  type: DetailsType | null;
  /** `type`, then each more general kind it belongs to (`TYPE_KINDS`); `[]` without details. */
  kinds: Kind[];
  details: BookmarkDetails | null;
  /** Tags the user already uses that the library suggests for the bookmark, the highest score first; `[]` when the run doesn't compute them. */
  suggestedTags: SuggestedTag[];
  /** What this device's link checks last found at the address, or `null` while checking is off or before the first check. */
  link: RuleLink | null;
}

export interface SuggestedTag {
  tag: string;
  score: number;
}

/**
 * What a link check found. `broken` and `moved` need checks on different days
 * to agree; until then the status is `pending`. `unknown`: the last check
 * couldn't tell, as after a server error. `redirects`: the address redirects,
 * and checks don't follow redirects. `skipped`: a local or private address.
 */
export interface RuleLink {
  status: "ok" | "broken" | "moved" | "pending" | "unknown" | "redirects" | "skipped";
  /** Milliseconds since the Unix epoch. */
  checkedAt: number;
  /** Where the address now leads, when it moved or redirects to another page: the origin and path. */
  finalAddress?: string;
}

export type CollectionRef = string | string[];

export interface RuleChanges {
  addTags?: string[];
  removeTags?: string[];
  title?: string;
  notes?: string;
  address?: string;
  archived?: boolean;
  starred?: boolean;
  collection?: CollectionRef;
  addCollections?: CollectionRef[];
  removeCollections?: CollectionRef[];
  remove?: boolean;
}

/** Validated changes in stored form. Holds only the fields that change something the rule asked for; `{}` changes nothing. */
export interface ProposedChanges {
  addTags?: string[];
  removeTags?: string[];
  title?: string;
  notes?: string;
  address?: string;
  archived?: boolean;
  starred?: boolean;
  addCollections?: string[][];
  removeCollections?: string[][];
  remove?: true;
}

export type RuleErrorKind =
  | "syntax"
  | "export"
  /** The rule threw, or its promise rejected or never settled. */
  | "runtime"
  | "timeout"
  | "memory"
  | "invalid-result"
  | "permission"
  | "internal";

export const RULE_ERROR_KINDS: readonly RuleErrorKind[] = ["syntax", "export", "runtime", "timeout", "memory", "invalid-result", "permission", "internal"];

export interface RuleError {
  kind: RuleErrorKind;
  message: string;
  /** Where in the rule's source the error happened, counting from 1. */
  line?: number;
  column?: number;
  stack?: string;
}

export type LogLevel = "log" | "info" | "warn" | "error";

export const LOG_LEVELS: readonly LogLevel[] = ["log", "info", "warn", "error"];

export interface LogLine {
  level: LogLevel;
  text: string;
}

export interface RunStats {
  cpuMs: number;
  wallMs: number;
  memoryBytes: number;
  fetches: number;
}

interface RunOutput {
  logs: LogLine[];
  logsTruncated: boolean;
  stats: RunStats;
}

export type RunResult = ({ ok: true; changes: ProposedChanges } | { ok: false; error: RuleError }) & RunOutput;

export interface RuleLimits {
  /** Time the rule's code may run per bookmark, in milliseconds. */
  cpuMs: number;
  /** Time a run may take per bookmark, waits for `fetch` included, in milliseconds. */
  wallMs: number;
  memoryBytes: number;
  stackBytes: number;
  sourceLength: number;
  /** Characters in the returned changes, written as JSON. */
  resultLength: number;
  logLines: number;
  /** Characters in all logged lines together. */
  logLength: number;
  fetchCount: number;
  fetchLength: number;
  fetchMs: number;
}

export const DEFAULT_LIMITS: Readonly<RuleLimits> = Object.freeze({
  cpuMs: 200,
  wallMs: 30_000,
  memoryBytes: 64 * 1024 * 1024,
  stackBytes: 64 * 1024,
  sourceLength: 100_000,
  resultLength: 256 * 1024,
  logLines: 100,
  logLength: 16 * 1024,
  fetchCount: 10,
  fetchLength: 1024 * 1024,
  fetchMs: 10_000,
});

export const MAX_LIMITS: Readonly<RuleLimits> = Object.freeze({
  cpuMs: 60_000,
  wallMs: 600_000,
  memoryBytes: 512 * 1024 * 1024,
  stackBytes: 1024 * 1024,
  sourceLength: 1_000_000,
  resultLength: 4 * 1024 * 1024,
  logLines: 10_000,
  logLength: 1024 * 1024,
  fetchCount: 100,
  fetchLength: 16 * 1024 * 1024,
  fetchMs: 120_000,
});

export interface RuleFetchRequest {
  url: string;
  method: "GET" | "HEAD";
  /** Lowercase names. */
  headers: [string, string][];
}

export interface RuleFetchResponse {
  status: number;
  statusText: string;
  url: string;
  redirected: boolean;
  headers: [string, string][];
  body: string;
}

/**
 * Performs a rule's request. It decides what the rule may reach and throws to
 * refuse; the rule sees a `TypeError` with the thrown error's message. It
 * should stop when `signal` aborts and read at most `maxLength` characters of
 * the body; a longer body fails the request.
 */
export type HostFetch = (request: RuleFetchRequest, options: { signal: AbortSignal; maxLength: number }) => Promise<RuleFetchResponse>;

export const RESPONSE_HEADERS: readonly string[] = ["content-language", "content-length", "content-type", "etag", "last-modified"];

export interface RunOptions {
  permissions?: readonly RulePermission[];
  limits?: Partial<RuleLimits>;
  /** Required for the network permission to reach anything. */
  fetch?: HostFetch;
}
