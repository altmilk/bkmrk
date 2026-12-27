import type { BookmarkDetails, DetailsType } from "./details.ts";
import type { LinkInfo, LinkSummary } from "./links.ts";
import type { SettingKey, Settings } from "./settings.ts";

export interface BookmarkRow {
  id: string;
  address: string;
  title: string;
  notes: string;
  tags: string[];
  /** Ids of the collections that hold the bookmark; some may name deleted collections. */
  collections: string[];
  archived: boolean;
  starred: boolean;
  /** Milliseconds since the Unix epoch. */
  createdAt: number;
  /** The stored version of each field, which changes with every write of the field and every delete and restore of the bookmark. */
  versions: Record<BookmarkField, string>;
  details?: BookmarkDetails;
  link?: LinkInfo;
}

export type BookmarkField = "title" | "address" | "notes";

/** `parent` is the collection it shows under, or `null` at the top level. */
export interface CollectionRow {
  id: string;
  name: string;
  parent: string | null;
}

/** `all` and `starred` leave out archived bookmarks, and a collection holds those inside it too. */
export type LibraryView = { type: "all" } | { type: "unfiled" } | { type: "archived" } | { type: "starred" } | { type: "collection"; id: string } | { type: "tag"; tag: string };

/** `best` is newest saved first when the search has no words to rank. */
export type ListSort = "best" | "newest" | "oldest" | "changed" | "title" | "site";

export const LIST_SORTS: readonly ListSort[] = ["best", "newest", "oldest", "changed", "title", "site"];

export type ListedView = LibraryView | { type: "saved"; id: string } | { type: "broken" };

export interface SavedSearch {
  id: string;
  name: string;
  query: string;
  view: LibraryView;
}

/** `invalid`: the name doesn't normalize to 1 to 200 characters, or the query is too long. `taken`: another saved search has the name, ignoring case. `missing`: the saved search doesn't exist. */
export type SavedSearchProblem = "invalid" | "taken" | "missing";

export interface QueryKeyInfo {
  key: string;
  values?: readonly string[];
}

export interface QueryTermAt {
  node: { type: "word"; text: string } | { type: "term"; key: string; value: string };
  negated: boolean;
  start: number;
  end: number;
  valueStart: number | undefined;
}

/** `depth` is the number of groups the piece is inside; `unclosed` marks an item whose quotes don't close. */
export type QueryPiece =
  | { type: "open" | "close" | "or"; start: number; end: number; depth: number }
  | { type: "item"; node: QueryTermAt["node"]; negated: boolean; start: number; end: number; depth: number; valueStart: number | undefined; unclosed?: true };

/** The search syntax's text helpers (`docs/SEARCH-SYNTAX.md`). */
export interface QuerySyntax {
  keys: readonly QueryKeyInfo[];
  /** `undefined` when `cursor` is between terms. */
  termAt(text: string, cursor: number): QueryTermAt | undefined;
  pieces(text: string): QueryPiece[];
  problems(text: string, collections: readonly CollectionRow[]): string[];
  term(key: string, value: string): string;
  /** Collection names as an `in:` path reads them back: `/` between names, `\/` and `\\` for a slash and a backslash inside one. */
  path(names: readonly string[]): string;
  join(first: string, second: string): string;
  /**
   * Finds the words a search for `query` matches in a text, as start and end
   * offsets. `saved` is the stored query of the saved search it runs in.
   * `undefined` when the search has no such words.
   */
  marks(query: string, saved?: string): ((text: string) => [start: number, end: number][]) | undefined;
  words(query: string, saved?: string): string[];
}

/** `months` are the local months the matches were saved in, as `on:` reads them (`YYYY-MM`). */
export interface SearchSummary {
  matches: number;
  tags: [tag: string, count: number][];
  sites: [site: string, count: number][];
  months: [month: string, count: number][];
  kinds: [kind: DetailsType, count: number][];
  building: boolean;
}

/**
 * `collections` counts the bookmarks in collections inside each one too. `tags`
 * lists each tag with its bookmarks not archived and all its bookmarks, the most
 * used first.
 */
export interface LibraryCounts {
  all: number;
  unfiled: number;
  archived: number;
  starred: number;
  collections: [id: string, count: number][];
  tags: [tag: string, count: number, total: number][];
  broken?: number;
  linkCheck?: boolean;
  /** Why links aren't checked while Check links is on: the consent to what a check sends is missing, or this browser can't ask for it. */
  linkPaused?: Exclude<DataConsent, "given">;
}

export interface SelectionSummary {
  listed?: number;
  /** The search index is still building, so the summary can leave out bookmarks that exist. */
  building?: boolean;
  ids: string[];
  bookmarks: number;
  archived: number;
  starred: number;
  tags: [tag: string, count: number][];
  collections: [id: string, count: number][];
}

export type BulkAction =
  | { type: "addTag"; tag: string }
  | { type: "removeTag"; tag: string }
  | { type: "addToCollection"; collection: string }
  | { type: "removeFromCollection"; collection: string }
  | { type: "archive" }
  | { type: "unarchive" }
  | { type: "star" }
  | { type: "unstar" }
  | { type: "addNote"; text: string }
  | { type: "remove" };

export type AddressProblem = "invalid" | "taken";

/** `taken`: a sibling has the name. `cycle`: the collection would move inside itself. */
export type CollectionProblem = "invalid" | "taken" | "missing" | "cycle" | "too-deep";

export type CommitResult = { status: "saved"; bookmark: BookmarkRow; problem?: AddressProblem } | { status: "none" } | { status: "removed" };

/** `invalid`: a tag can't be stored. `missing`: a collection to add doesn't exist. */
export type UpdateResult = { status: "saved"; bookmark: BookmarkRow } | { status: "removed" | "invalid" | "missing" };

export interface MemberChange {
  tags?: string[];
  collections?: string[];
}

/**
 * Edits one bookmark at a time. `draft` sends fields as typed; `commit` and
 * closing the page write the latest draft. `update` writes at once.
 */
export interface Edits {
  /** Sends fields as typed. Closing the page writes each field whose stored version is still its base. */
  draft(id: string, set: { title?: string; address?: string; notes?: string }): void;
  /** Names the stored versions the fields show, which later drafts of them are typed over, and drops the fields' earlier drafts. */
  base(id: string, versions: Partial<Record<BookmarkField, string>>): void;
  commit(): Promise<CommitResult>;
  update(id: string, change: { add?: MemberChange; remove?: MemberChange; archived?: boolean; starred?: boolean; removeText?: true }): Promise<UpdateResult>;
  remove(id: string): Promise<unknown>;
}

/**
 * What one group of changes did. `count` is the number of records, or for an
 * import the bookmarks it added or merged into; `title` names the one bookmark
 * changed. `collection` is the collection a save created for its bookmarks.
 */
export type GroupAction =
  | { type: "save"; count: number; title?: string; collection?: string }
  | { type: "edit" | "captureText" | "removeText" | "archive" | "unarchive" | "star" | "unstar" | "remove" | "restore"; count: number; title?: string }
  | { type: "tag" | "untag"; count: number; tag: string; title?: string }
  | { type: "renameTag"; count: number; from: string; to: string }
  | { type: "file" | "unfile"; count: number; collection: string; title?: string }
  | { type: "createCollection" | "deleteCollection" | "restoreCollection"; count: number; name: string }
  | { type: "renameCollection"; count: number; from: string | null; to: string }
  | { type: "moveCollection"; count: number; name: string; parent: string | null }
  | { type: "createRule" | "editRule" | "deleteRule" | "restoreRule"; count: number; name: string }
  | { type: "createFilter" | "editFilter" | "deleteFilter" | "restoreFilter"; count: number; name: string }
  | { type: "renameFilter"; count: number; from: string | null; to: string }
  | { type: "import"; count: number; source: ImportSource }
  | { type: "change"; count: number; kind: "bookmark" | "collection" | "rule" | "filter" | null; title?: string };

export interface Done {
  group: string;
  action: GroupAction;
}

/**
 * Why an undo left a change as it was. `no-inverse`: the change came from
 * another device without the value it replaced. `text`: undo doesn't restore
 * page text.
 */
export type SkipReason = "changed" | "removed" | "collection" | "address" | "name" | "no-inverse" | "text";

/**
 * `changes` counts the changes of the group undone, `undone` those reverted in
 * full, and `skipped` the rest by reason; `group` is the new group, or `null`
 * when nothing reverted. `not-undoable`: a change came from another device.
 * `expired`: the group is older than the history's window. `dropped`: the
 * history removed it to stay within its size cap.
 */
export type UndoResult =
  | { status: "done"; redo: boolean; action: GroupAction; group: string | null; changes: number; undone: number; skipped: [reason: SkipReason, count: number][] }
  | { status: "already" | "not-undoable" | "expired" | "dropped" | "missing" };

/**
 * A group in the history. `depth` is 0 for an action, odd for an undo of it,
 * and even above 0 for a redo. `undone` tells whether the action stands
 * undone; `offer` is what the action's button does, `null` for undos and
 * redos and for an action that can't be undone.
 */
export interface HistoryGroup {
  id: string;
  /** Pass the last group's `last` as `before` to read older groups. */
  last: string;
  time: number;
  who: { type: "user" } | { type: "rule"; name: string };
  action: GroupAction;
  depth: number;
  changes: number;
  undone: boolean;
  offer: "undo" | "redo" | null;
}

export type HistoryValue = string | boolean | null;

/**
 * `name` is the record's title, address, or name as stored now. `fields` lists
 * the fields an update set, with the values they replaced when this device made
 * the change; page text comes without values, and `text` says whether the change
 * set it, removed it, or set text that has since been erased.
 */
export interface HistoryChange {
  kind: "bookmark" | "collection" | "rule" | "filter";
  id: string;
  name: string;
  address?: string;
  type: "create" | "update" | "delete" | "restore";
  fields: { field: string; from?: HistoryValue; to?: HistoryValue; text?: "saved" | "removed" | "erased" }[];
  added: { field: string; values: string[] }[];
  removed: { field: string; values: string[] }[];
}

/** The records a write changed. A notice with `runs`, `images`, `details`, or `links` changes no records. */
export interface Notice {
  ids: string[];
  done?: Done & { popup: boolean };
  ran?: { rule: string; name: string; saved?: string };
  runs?: string[];
  /** The write removed or restored a bookmark or changed a removed one. */
  removed?: true;
  images?: string[];
  details?: string[];
  links?: string[];
}

export interface LinkSource {
  summary(): Promise<LinkSummary>;
  /** Makes every bookmark's check due now; the hourly passes check them at their pace. */
  checkAll(): Promise<LinkSummary>;
  check(ids: string[], progress: (done: number, total: number) => void): { done: Promise<void>; cancel(): void };
}

export interface BookmarkImages {
  icon?: Blob;
  thumbnail?: Blob;
}

/** `generation` names the state of the index the page comes from; `stale` says it isn't the generation the request named. */
export interface SearchPage {
  ids: string[];
  problems: string[];
  matches: number;
  total: number;
  library: number;
  building: boolean;
  progress?: { done: number; total: number };
  generation: string;
  stale?: boolean;
}

export type RuleField = "name" | "code";

/**
 * Whether the user consented in Firefox to what a feature sends. `unavailable`:
 * this Firefox can't ask. Always `given` in Chrome.
 */
export type DataConsent = "given" | "missing" | "unavailable";

export type SiteAccess = "rules" | "links" | "other" | "none";

export type RuleTrigger = { type: "save" } | { type: "schedule"; everyMinutes: number; view: ListedView } | { type: "manual" };

/**
 * What a rule's automatic runs did on this device. `last.outcome` is `applied`
 * also when the run found nothing to change, `failed` when it counts toward
 * pausing, and `refused` when it wrote nothing for the reason in `message`.
 * `paused` says why failures paused the rule, and `edited` that its code changed
 * since.
 */
export interface RuleRunInfo {
  last?: {
    time: number;
    trigger: "save" | "schedule";
    outcome: "applied" | "failed" | "refused";
    group?: string;
    action?: GroupAction;
    undone?: boolean;
    changed: number;
    failed: number;
    /** Bookmarks the run left as they were because their new address has another host name. */
    offSite?: number;
    suggestNote?: SuggestNote;
    message?: string;
  };
  paused?: string;
  edited?: boolean;
  next?: number;
}

/** `versions` names the stored version of each field; a draft is written only over the version the editor last sent as its base (`RuleSource.base`). */
export interface RuleRow {
  id: string;
  name: string;
  code: string;
  permissions: string[];
  trigger: RuleTrigger;
  enabled: boolean;
  versions: Record<RuleField, string>;
  run: RuleRunInfo;
}

export interface RuleListItem {
  id: string;
  name: string;
  permissions: string[];
  trigger: RuleTrigger;
  enabled: boolean;
  run: RuleRunInfo;
  applied?: { time: number; action: GroupAction; undone: boolean };
}

export type RuleErrorKind = "syntax" | "export" | "runtime" | "timeout" | "memory" | "invalid-result" | "permission" | "internal";

/** `line` and `column` count from 1 in the rule's source. */
export interface RuleError {
  kind: RuleErrorKind;
  message: string;
  line?: number;
  column?: number;
}

export interface RuleLogLine {
  level: "log" | "info" | "warn" | "error";
  text: string;
}

/** Changes a rule returned, in stored form: only the fields that change something, collections as paths of names. */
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

export type RuleRun = ({ ok: true; changes: ProposedChanges } | { ok: false; error: RuleError }) & { logs: RuleLogLine[]; logsTruncated: boolean };

/**
 * What a test did with one bookmark. `missing`: it is no longer live. `skipped`:
 * an apply would leave it as it is, since another bookmark has the new address,
 * a new collection would nest too deep, or an automatic run doesn't move an
 * address to another host name. `moves` holds the host names of such a move.
 */
export type RuleOutcome = { id: string } & (
  | { status: "missing" }
  | { status: "ran"; result: RuleRun; skipped?: "removed" | "address-taken" | "too-deep" | "other-site"; moves?: { from: string; to: string } }
);

/**
 * Why a run stopped before it ran on every bookmark. `permissions`: the rule's
 * network access changed. `removed`: the rule was deleted while it ran. `scope`:
 * a test's view names nothing to run on. `consent`: Firefox has no consent for
 * the data the rule can send.
 */
export interface RuleStop {
  reason: "canceled" | "timeouts" | "budget" | "permissions" | "removed" | "scope" | "consent";
  message: string;
}

// In a `DryRunPage`, `results` holds outcomes for the first ids of the request,
// and `next` is the position of the first id left out. Send `claimed` with the
// request for the ids after these, and `digest`, which names the source and the
// permissions, with an apply (`TestedRun`).
export type SuggestNote = "limit" | "building" | "failed";

export interface DryRunPage {
  results: RuleOutcome[];
  next?: number;
  claimed: string[];
  stopped?: RuleStop;
  suggestNote?: SuggestNote;
  permissions: string[];
  digest: string;
}

/**
 * What a test ran, which an apply names: the view, the dry run's `digest`,
 * and the `token` of the scope's read. The apply answers `changed` when the
 * rule's code or permissions or any bookmark or collection changed since.
 */
export interface TestedRun {
  view: ListedView;
  digest: string;
  token: string;
}

/**
 * `changed` counts the bookmarks changed, `moved` those whose address went to
 * another host name, and `failed` the runs that ended with an error. The other
 * statuses wrote nothing; `changed` means the rule or the bookmarks changed
 * since the test.
 */
export type ApplyResult =
  | { status: "applied"; changed: number; moved: number; failed: number; group?: string }
  | { status: "too-large" }
  | { status: "changed" }
  | ({ status: "stopped" } & RuleStop);

export type RunResult = ApplyResult | { status: "problem"; problem: string };

/**
 * The bookmarks a rule runs on or Open all opens: the live ones among `ids` that
 * `view` lists, or every bookmark the list shows for `query`. `ids` without
 * `sort` keep their order.
 */
export type RunScope = { view: ListedView; ids: string[]; sort?: ListSort } | { view: ListedView; query: string; sort: ListSort };

/** `conflict` lists the fields whose stored version changed since their base, which the commit didn't write. */
export type RuleCommitResult = { status: "saved"; rule: RuleRow; problem?: "name"; conflict?: RuleField[] } | { status: "none" } | { status: "removed" };

export interface ReferenceField {
  name: string;
  type: string;
  text: string;
}

/** In Markdown, with code in backticks. */
export interface RuleReference {
  version: number;
  summary: string;
  bookmark: readonly ReferenceField[];
  suggested: string;
  suggestRunLimit: number;
  kindsIntro: string;
  kinds: readonly { name: string; types: string; text: string }[];
  kindsFuture: string;
  details: string;
  article: readonly ReferenceField[];
  product: readonly ReferenceField[];
  recipe: readonly ReferenceField[];
  post: readonly ReferenceField[];
  video: readonly ReferenceField[];
  repository: readonly ReferenceField[];
  paper: readonly ReferenceField[];
  question: readonly ReferenceField[];
  discussion: readonly ReferenceField[];
  book: readonly ReferenceField[];
  movie: readonly ReferenceField[];
  podcast: readonly ReferenceField[];
  music: readonly ReferenceField[];
  event: readonly ReferenceField[];
  place: readonly ReferenceField[];
  app: readonly ReferenceField[];
  job: readonly ReferenceField[];
  changes: readonly ReferenceField[];
  collections: string;
  globals: string;
  limits: string;
  errors: readonly { name: string; text: string }[];
}

export interface Recipe {
  id: string;
  name: string;
  description: string;
  trigger: RuleTrigger;
  permissions: readonly string[];
  code: string;
}

export interface RuleFileContent {
  name: string;
  description: string;
  /** When the file suggests the rule runs. A schedule names no view when its author's was their own. */
  trigger: { type: "save" | "manual" } | { type: "schedule"; everyMinutes: number; view?: ListedView };
  /** The permissions the rule asks for, which adding it doesn't grant. */
  permissions: readonly string[];
  code: string;
  /** Whether the rule was exported from a bkmrk with a newer rule API. */
  newer: boolean;
}

/** Rule source runs only in the extension's sandbox, never in the page. */
export interface RuleSource {
  list(): Promise<{ rules: RuleListItem[]; complete: boolean }>;
  /** `null` when the rule doesn't exist or is deleted. */
  get(id: string): Promise<RuleRow | null>;
  /** Stores a new rule, off and without permissions, that runs on `trigger` (by default, only on demand), and resolves with its id. */
  create(name: string, code: string, trigger?: RuleTrigger): Promise<string>;
  draft(id: string, set: { name?: string; code?: string }): void;
  base(id: string, versions: Partial<Record<RuleField, string>>): void;
  discard(id: string, fields: RuleField[]): void;
  commit(): Promise<RuleCommitResult>;
  network(id: string, granted: boolean): Promise<RuleRow | null>;
  /**
   * `rules` when rules may use access to every site; otherwise what holds the
   * access for itself, Check links (`links`) or another feature (`other`), or
   * `none`.
   */
  siteAccess(): Promise<SiteAccess>;
  /**
   * Asks for access to every site, and in Firefox for the user's consent to what
   * rules can send, which `consent` then reads. Call it from a click: the browser asks the user
   * only then. Resolves with whether rules may use the access, never with true for
   * access another feature already held, which takes `allowHeldAccess`.
   */
  requestSiteAccess(): Promise<boolean>;
  consent(): Promise<DataConsent>;
  /** Lets rules use the access another feature holds. Call it only once the user confirmed it. */
  allowHeldAccess(): Promise<boolean>;
  /** `resume` resumes a paused rule. Resolves with the rule as stored, or `null` when it is deleted. */
  trigger(id: string, trigger: RuleTrigger, enabled: boolean, resume: boolean): Promise<RuleRow | null>;
  run(rule: string, scope: RunScope, job: string): Promise<RunResult>;
  remove(id: string): Promise<unknown>;
  compile(source: string): Promise<RuleError | undefined>;
  /** The ids of the live bookmarks `view` lists, and the `TestedRun.token` of the read. `problem` says why a view can't list any. */
  scope(view: ListedView): Promise<{ ids: string[]; token: string; problem?: string }>;
  /** Runs source over bookmarks with the rule's stored permissions and returns what it would change, writing nothing. */
  dryRun(request: { rule: string; source: string; ids: string[]; total: number; job: string; claimed?: string[] }): Promise<DryRunPage>;
  apply(rule: string, tested: TestedRun, job: string): Promise<ApplyResult>;
  cancel(job: string): Promise<void>;
  /** Holds `job` for this page: the returned function, or the page closing, cancels its run if it is still going. */
  hold(job: string): () => void;
  /** A prompt for an assistant that asks for a rule: the rule API and the shapes of a few bookmarks, without their content. */
  prompt(): Promise<string>;
  reference: RuleReference;
  recipes: readonly Recipe[];
  writeFile(rule: Pick<RuleRow, "name" | "code" | "trigger" | "permissions">, description: string): { text: string } | { problem: string };
  readFile(file: File): Promise<RuleFileContent | { problem: string }>;
}

export type ImportFormat = "html" | "pocket-html" | "raindrop-csv" | "pocket-csv" | "pinboard-json" | "bkmrk-json";

export type ImportSource = "file" | "browser" | "raindrop" | "pinboard" | "pocket" | "bkmrk";

export type ImportSkip = "not-web" | "invalid" | "unreadable";

/**
 * `merge` bookmarks are already saved and gain tags, collections, or a star;
 * `details` gain only details they lack. `duplicates` repeat an earlier entry's
 * address. `flattened` folders nest too deeply and merge into an ancestor.
 * `undated` bookmarks take the import's time. `droppedTags` can't be stored.
 */
export interface ImportReport {
  add: number;
  merge: number;
  details: number;
  unchanged: number;
  duplicates: number;
  skipped: [reason: ImportSkip, count: number][];
  collections: number;
  tags: number;
  rules: number;
  searches: number;
  /** Rules and saved searches it creates whose collection or saved search the file doesn't hold, which use All bookmarks. */
  rescoped: number;
  /** Rules it creates whose schedule's interval the rule editor doesn't offer, which get the nearest longer offered interval, or weekly. */
  rescheduled: number;
  flattened: number;
  undated: number;
  droppedTags: number;
  sample: { address: string; title: string; tags: string[]; collections: string[][]; status: "add" | "merge" }[];
}

/** `missing`: the collection to import into doesn't exist. `too-large`: the extension doesn't take that much at once. */
export type ImportPreview = { status: "planned"; report: ImportReport } | { status: "missing" | "too-large" };

/**
 * `imported` without `group` wrote nothing, as did `missing` and `too-large`.
 * `interrupted`: the connection closed before the extension answered, and the
 * history shows whether the import finished.
 */
export type ImportOutcome = { status: "imported"; report: ImportReport; group?: string } | { status: "missing" | "too-large" | "interrupted" };

/** Nothing is written before `run`. */
export interface ImportJob {
  format: ImportFormat | "browser";
  source: ImportSource;
  preview(parent: string | null): Promise<ImportPreview>;
  run(parent: string | null, progress: (sent: number, total: number, writing: boolean) => void): Promise<ImportOutcome>;
  close(): void;
}

export type ReadResult = { status: "read"; job: ImportJob } | { status: "error"; message: string } | { status: "canceled" };

export interface TransferSource {
  read(file: File, format?: ImportFormat, signal?: AbortSignal): Promise<ReadResult>;
  /**
   * Asks for permission to read the browser's bookmarks, reads them, and gives the
   * permission up again. Call it from a click: browsers grant permissions only
   * during a user's action. `denied` also covers a browser with no bookmarks to
   * give.
   */
  readBrowser(): Promise<Exclude<ReadResult, { status: "canceled" }> | { status: "denied" }>;
  /** `textBytes` is about how much page text adds to a JSON export. */
  estimate(): Promise<{ bookmarks: number; textBytes: number }>;
  /** Calls `progress` with the bytes written so far. Resolves once the download starts. */
  export(format: "json" | "html", text: boolean, progress: (bytes: number) => void): Promise<{ name: string; bytes: number }>;
}

export type ImportStart = { file: File } | { browser: ReturnType<TransferSource["readBrowser"]> };

export interface TabsSaved {
  saved: number;
  existing: number;
  repeated: number;
  unsaveable: number;
  collection?: string;
  group?: string;
  /** Present while the save reads the new bookmarks' pages; resolves with what that read gave, or `undefined` when nothing says. */
  read?: () => Promise<TabsRead | undefined>;
  textRefused?: boolean;
}

/** `read` tabs gave page text and `unread` ones didn't; the two add up to the save's `saved`. */
export interface TabsRead {
  read: number;
  unread: number;
}

export type TabsUnsaved = "denied" | "replaced" | "timeout" | "interrupted";

export interface OpenPage {
  address: string;
  title: string;
}

export interface OpenSource {
  /** `pages` holds the first bookmarks to open, and `total` counts them all. A query with a problem lists nothing, and `problem` says why. */
  list(scope: RunScope): Promise<{ total: number; pages: OpenPage[]; problem?: string }>;
  tabs(pages: OpenPage[]): Promise<void>;
}

export const PROBLEM_FIRST = "Fix the search's problem first.";

export class SearchProblem extends Error {
  override name = "SearchProblem";
}

export interface MarkdownSource {
  /** Rejects with `SearchProblem` when the query has a problem. */
  list(scope: RunScope): Promise<string[]>;
  /** The live bookmarks among the first of `ids`, in order. `read` counts the ids answered; read the rest with another call. */
  read(ids: string[], text: boolean): Promise<{ pages: { bookmark: BookmarkRow; text: string }[]; read: number }>;
}

export interface TabSource {
  askOnOpen: boolean;
  count(): Promise<number>;
  /**
   * Saves every tab in the page's window. Call it from a click: it asks the
   * browser for access to the tabs, and with `text` to all sites, before it awaits
   * anything.
   */
  save(collection: string | undefined, text: boolean): Promise<TabsSaved | TabsUnsaved>;
}

export interface ManagerSource {
  /**
   * `matches` counts the bookmarks in `view` that match, `total` those in the
   * view, and `library` all live ones. While the index is `building`, some
   * bookmarks don't show. With `generation`, the page says `stale` when the index
   * changed since the pages of that generation.
   */
  search(query: string, view: ListedView, sort: ListSort, offset: number, limit: number, generation?: string): Promise<SearchPage>;
  position(query: string, view: ListedView, sort: ListSort, id: string): Promise<{ position: number | undefined; generation: string }>;
  /** `limit` applies to tags and sites. */
  aggregate(query: string, view: ListedView, limit: number): Promise<SearchSummary>;
  /**
   * Counts a search's matches by when they were saved, from each of the ascending
   * `starts` up to the next; the last only ends the stretches. `matches` counts
   * every match.
   */
  countSaved(query: string, view: ListedView, starts: number[]): Promise<{ counts: [start: number, count: number][]; matches: number }>;
  /** Returns each bookmark, or `null` where it doesn't exist or is deleted. */
  bookmarks(ids: string[]): Promise<(BookmarkRow | null)[]>;
  textExcerpt(id: string): Promise<{ words: number; excerpt: string }>;
  suggestTags(id: string): Promise<string[]>;
  images(ids: string[]): Promise<Map<string, BookmarkImages>>;
  removeThumbnail(id: string): Promise<void>;
  removeDetails(id: string): Promise<void>;
  /** `null` when the bookmark doesn't exist or is deleted. */
  pageText(id: string): Promise<{ bookmark: BookmarkRow; text: string; words: number } | null>;
  collections(): Promise<CollectionRow[]>;
  counts(): Promise<LibraryCounts>;
  /** Summarizes the live bookmarks among `ids` that `view` lists; `listed` counts those a search for `query` lists. */
  summary(ids: string[], view: ListedView, query: string): Promise<SelectionSummary>;
  /**
   * Applies `action` as one write to the live bookmarks among `ids` that `view`, or a saved search's base view, lists;
   * resolves with the number it changed. `ondone` runs before the `actions` listeners.
   */
  bulk(ids: string[], action: BulkAction, view: ListedView, ondone?: (done: Done) => void): Promise<number>;
  savedSearches(): Promise<SavedSearch[]>;
  savedSearchCounts(ids: string[]): Promise<Map<string, number>>;
  saveSearch(name: string, query: string, view: LibraryView): Promise<{ id: string } | SavedSearchProblem>;
  /** Resolves with `undefined` once written, or with why it wasn't. */
  updateSearch(id: string, set: { name?: string; query?: string; view?: LibraryView }): Promise<SavedSearchProblem | undefined>;
  deleteSearch(id: string): Promise<"missing" | undefined>;
  syntax: QuerySyntax;
  createCollection(name: string, parent: string | null): Promise<{ id: string } | CollectionProblem>;
  renameCollection(id: string, name: string): Promise<CollectionProblem | undefined>;
  moveCollection(id: string, parent: string | null): Promise<CollectionProblem | undefined>;
  /** Resolves with the number of bookmarks that left the collection, or `missing`. */
  deleteCollection(id: string): Promise<number | "missing">;
  /** Resolves with the number of bookmarks renamed, or `invalid` when `to` can't be a tag. */
  renameTag(from: string, to: string): Promise<number | "invalid">;
  removeTag(tag: string): Promise<number>;
  edits: Edits;
  undo(group: string, redo: boolean): Promise<UndoResult>;
  /**
   * Up to `limit` groups, newest first, older than `before`; with `bookmark`, only the groups that changed it. `kept` says
   * how far back the history goes, and whether it removed groups from those days to save space, the rules' (`rule`) or the
   * user's too (`user`).
   */
  history(options: { before?: string; limit: number; bookmark?: string }): Promise<{ groups: HistoryGroup[]; more: boolean; kept: { days: number; dropped?: "rule" | "user" } }>;
  historyChanges(group: string, offset: number, limit: number): Promise<{ changes: HistoryChange[]; total: number }>;
  subscribe(listener: (notice: Notice) => void): () => void;
  /** Calls `listener` with the group of each write this page makes, before the write's promise resolves. Returns a function that stops the calls. */
  actions(listener: (done: Done) => void): () => void;
  shortcut(): Promise<string | undefined>;
  toolbar(): Promise<"chrome" | "firefox" | undefined>;
  commands(): Promise<{ mac: boolean; commands: { label: string; shortcut: string | undefined }[] }>;
  tabs: TabSource;
  openTab(address: string, active: boolean): Promise<void>;
  open: OpenSource;
  markdown: MarkdownSource;
  /** Logs a failure that the source didn't log itself. */
  report(error: unknown): void;
  rules: RuleSource;
  transfer: TransferSource;
  settings: SettingsSource;
  removed: RemovedSource;
  links: LinkSource;
}

export type BackupFailure = "permission" | "download" | "unverified" | "failed";

export interface SettingsState {
  settings: Settings;
  backup: {
    last?: { time: number; file: string; bytes: number };
    failure?: { time: number; reason: BackupFailure; detail?: string };
    running?: boolean;
  };
  saved?: number;
  dismissed?: number;
}

export interface SettingsSource {
  read(): Promise<SettingsState>;
  /**
   * Stores a setting and applies it to the page. Turning backups on asks the
   * browser for the permission to save files, so call it from a click. Resolves
   * with `undefined` when the user refuses.
   */
  set<K extends SettingKey>(key: K, value: Settings[K]): Promise<SettingsState | undefined>;
  /** Asks for the permission to save files as `set` does, and resolves with `undefined` when the user refuses. */
  backupNow(): Promise<SettingsState | undefined>;
  dismissReminder(): Promise<SettingsState>;
  patterns: {
    list(): Promise<{ host: string; taught: number }[]>;
    remove(host: string): Promise<boolean>;
  };
  subscribe(listener: (state: SettingsState) => void): () => void;
  about: {
    version: string;
    docs: string;
    source: string | undefined;
    storage(): Promise<number | undefined>;
    historyDays: number;
    licenses: string;
  };
}

/** `textUntil` is when the page text is erased, while it holds any, else `text` says what became of it; `savedAgain` when a live bookmark has its address. */
export interface RemovedRow {
  id: string;
  address: string;
  title: string;
  notes: string;
  removedAt: number;
  textUntil?: number;
  text?: "erased" | "none";
  savedAgain?: true;
}

export interface RemovedSource {
  /** Newest removal first. `next` is the `before` of the next page, and `total` counts every removed bookmark. */
  list(options: { before?: string; limit: number; query?: string }): Promise<{ items: RemovedRow[]; next?: string; total: number }>;
  /**
   * Restores in one group, except the bookmarks whose address a live one has (`taken`).
   * `ondone` runs before the `actions` listeners.
   */
  restore(ids: string[], ondone?: (done: Done) => void): Promise<{ restored: number; taken: string[]; group?: string }>;
}
