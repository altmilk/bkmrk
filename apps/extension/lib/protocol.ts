import {
  isListSort,
  parseFilter,
  RULE_PERMISSIONS,
  type BookmarkDetails,
  type BulkAction,
  type Filter,
  type GroupAction,
  type Id,
  type Kind,
  type LibraryCounts,
  type LibraryView,
  type LinkView,
  type ListedView,
  type ListSort,
  type RulePermission,
  type SelectionSummary,
  type SkipReason,
  type SuggestedTag,
  type Trigger,
} from "@bkmrk/core";
import type { PostSite } from "@bkmrk/core/posts";
import type { LogLevel, RuleError, RunResult, Skip } from "@bkmrk/rules";
import type { Buckets, EngineStats } from "@bkmrk/search-engine";
import type { DataConsent } from "./data-consent.ts";
import { isSettingsRequest, type SettingsRequest, type SettingsResults } from "./settings-protocol.ts";

export const DATABASE = "bkmrk";

/** Optional host permissions for rules with network access, which must read any site's response. */
export const SITE_ACCESS = { origins: ["http://*/*", "https://*/*"] };

/** Optional permission for a tab save: `tabs.query` needs it to report every tab's address and title. The background gives it up when the save ends. */
export const TAB_ACCESS: { permissions: "tabs"[] } = { permissions: ["tabs"] };

export const TAB_TEXT_ACCESS: { permissions: "tabs"[]; origins: string[] } = { ...TAB_ACCESS, ...SITE_ACCESS };

export const SEARCH_DIRECTORY = "search";

export const SEARCH_PAGE = 5_000;

export const SAVED_COUNT_LIMIT = 200;

export const CHANGES_CHANNEL = "bkmrk-changes";

export interface ChangeNotice {
  /** Ids of the records the write changed; empty in a notice with `runs`, `images`, `unrecognized`, or `links`. */
  ids: Id[];
  /** The group the write made, missing for an undo or redo; `popup` says whether the popup asked for it. */
  done?: Done & { popup: boolean };
  /** The rule whose automatic run made the write, with the bookmark (`saved`) or the bulk save's log group (`batch`) that triggered it. */
  ran?: { rule: Id; name: string; saved?: Id; batch?: Id };
  runs?: Id[];
  removed?: true;
  images?: Id[];
  /** Bookmarks whose typed details changed; `ids` names them too, since the search index holds their text. */
  details?: Id[];
  /** Bookmarks saved from a post's page where bkmrk found no post. */
  unrecognized?: Id[];
  links?: Id[];
}

/**
 * The page posts one `LinkCheckStart`; the background posts a
 * `LinkCheckProgress` after each check and disconnects after the last. A page
 * that disconnects first cancels the remaining checks.
 */
export const LINK_CHECK_PORT = "link-check";

export interface LinkCheckStart {
  ids: Id[];
}

export interface LinkCheckProgress {
  done: number;
  total: number;
  finished?: true;
}

export interface LinkSummaryView {
  consent: DataConsent;
  checked: number;
  total: number;
  broken: number;
  unknown: number;
  redirects: number;
  next?: number;
  last?: number;
  aside?: { at: number; why: "offline" | "alike" | "lone"; count: number };
  running: boolean;
}

export interface SavedSearchView {
  id: Id;
  name: string;
  query: string;
  view: LibraryView;
}

export type SavedSearchProblem = "invalid" | "taken";

export interface Done {
  group: Id;
  action: GroupAction;
}

/**
 * A group in the history. `last` is the stamp of its newest entry and `time`
 * that stamp's wall time. `depth` is 0 for an action, odd for an undo of it,
 * and even above 0 for a redo. `offer` is `null` for undos and redos, and when
 * the newest group in the action's chain has an entry without an inverse.
 */
export interface HistoryGroup {
  id: Id;
  last: string;
  time: number;
  who: { type: "user" } | { type: "rule"; name: string };
  action: GroupAction;
  depth: number;
  changes: number;
  undone: boolean;
  offer: "undo" | "redo" | null;
}

/** `dropped`: whose groups from within those days were removed to save space. */
export interface HistoryKept {
  days: number;
  dropped?: "rule" | "user";
}

/** Collection ids become names, and a rule trigger its type. */
export type HistoryValue = string | boolean | null;

export type HistoryText = "saved" | "removed" | "erased";

/**
 * One log entry as the history shows it. `name` is the record's title,
 * address, or name as stored when read. `from` is present when this device
 * made the update. Page text comes as `text`, without values.
 */
export interface HistoryChange {
  kind: Kind;
  id: Id;
  name: string;
  address?: string;
  type: "create" | "update" | "delete" | "restore";
  fields: { field: string; from?: HistoryValue; to?: HistoryValue; text?: HistoryText }[];
  added: { field: string; values: string[] }[];
  removed: { field: string; values: string[] }[];
}

export interface BookmarkView {
  id: Id;
  address: string;
  title: string;
  notes: string;
  tags: string[];
  /** Includes deleted collections. */
  collections: Id[];
  archived: boolean;
  starred: boolean;
  createdAt: number;
  details?: BookmarkDetails;
  link?: LinkView;
  /** The stored version of each field a draft sets; every write of the field and every delete or restore of the bookmark changes it (`Edit`). */
  versions: EditVersions;
}

/** `parent` is the collection it shows under, as `collectionParents` returns it. */
export interface CollectionView {
  id: Id;
  name: string;
  parent: Id | null;
}

/** `taken`: another collection under the same parent has the name. `missing`: the collection or the new parent doesn't exist. */
export type CollectionProblem = "invalid" | "taken" | "missing" | "cycle" | "too-deep";

/** `text` is prepared with `preparePageText`, and empty when the page gave none. */
export interface PageCapture {
  address: string;
  text: string;
}

export interface PageDetailsCapture {
  address: string;
  details?: unknown;
  /** This is a post's own page on a known site, and bkmrk found no post with its address. */
  unrecognized?: true;
}

/** `posts` come from the page and are unchecked. */
export interface PagePostsCapture {
  address: string;
  posts: unknown[];
  /** The page repeats blocks as a list of posts does (`repeatsBlocks`); read only when it shows at most one post. */
  repeated?: true;
}

export interface PostSaveOptions {
  tags?: string[];
  collection?: Id;
  newCollection?: string;
}

export interface PostSession {
  kind: "collect" | "pick";
  host: string;
  site: PostSite;
  options: PostSaveOptions;
}

/**
 * `existing` counts the posts a live bookmark already had; `done` is present
 * when the save wrote anything. `none`: the page shows no posts bkmrk can save.
 * `missing`: the chosen collection is gone.
 */
export type PostsSaved = { status: "saved"; saved: number; existing: number; collection?: string; done?: Done } | { status: "none" | "missing" };

export type Request =
  /**
   * Saves a page unless a live bookmark has its normalized address. For a new
   * bookmark with `tab`, the background also captures the page after it replies.
   */
  | { type: "save"; address: string | undefined; title: string | undefined; tab?: number }
  /**
   * Saves every http(s) tab in `window` that isn't saved yet, in one group. The
   * page asks for the access in the same click, and the background waits for it
   * until `saveTabsRefused`, a newer `saveTabs`, or `TAB_WAIT_MS`. A request for
   * a `job` the background already holds joins it, so a page can send it again
   * after the background stops.
   */
  | { type: "saveTabs"; window: number; job: string; collection?: string; text?: boolean }
  | { type: "saveTabsRefused"; job: string }
  /** Answers once the tab save `job` has read its tabs' pages. */
  | { type: "tabsRead"; job: string }
  /**
   * Without `granted`, the page is about to ask for `SITE_ACCESS`, so nothing
   * gives the access up meanwhile; with it, the browser answered. `confirmed`:
   * the user allowed rules to use access the extension already held.
   */
  | { type: "siteAccess"; granted?: boolean; confirmed?: boolean; asker?: "links" }
  /**
   * Whether rules may use access to all sites. `links` and `other`: the
   * extension holds `SITE_ACCESS`, but only for Check links or another feature.
   */
  | { type: "ruleAccess" }
  | { type: "linkSummary" }
  /** Makes every bookmark's link check due; the hourly passes still check them at their own pace. */
  | { type: "checkAllLinks" }
  /**
   * Counts the posts the page in `tab` shows; the activeTab grant must cover it.
   * Every posts request names `address`, the page the popup saved, and reads
   * nothing once the tab shows another.
   */
  | { type: "pagePosts"; tab: number; address: string }
  /** Reads the page's posts again and saves the new ones only if they still match the `digest` that `pagePosts` returned. */
  | ({ type: "savePosts"; tab: number; address: string; digest: string } & PostSaveOptions)
  | ({ type: "collectPosts"; tab: number; address: string } & PostSaveOptions)
  | ({ type: "teachPosts"; tab: number; address: string } & PostSaveOptions)
  | { type: "postSession"; tab: number }
  | { type: "endPostSession"; tab: number }
  | { type: "patterns" }
  | { type: "removePattern"; host: string }
  /**
   * Stores the text, details, icon, and thumbnail of the page in `tab` when its
   * address is the bookmark's; the activeTab grant must cover the tab. Replies
   * before the images are stored; they follow with their own notice.
   */
  | { type: "capture"; tab: number; id: Id }
  | { type: "removeThumbnail"; id: Id }
  | { type: "removeDetails"; id: Id }
  | { type: "thumbnails" }
  /**
   * Applies to later saves; turning it off keeps stored thumbnails. With `id`
   * and `tab`, turning it on also reads that bookmark's thumbnail after the reply.
   */
  | { type: "setThumbnails"; on: boolean; id?: Id; tab?: number }
  | { type: "textWords"; id: Id }
  | { type: "textExcerpt"; id: Id }
  | { type: "suggestTags"; id: Id }
  | { type: "pageText"; id: Id }
  /**
   * Searches the live bookmarks in `view`, or all of them, archived ones
   * included, without `view`. A query without words lists them all. Without
   * `limit`, returns every match. A page request names the `generation` of its
   * earlier pages, and gets `stale` when the index has another.
   */
  | { type: "search"; query: string; view?: ListedView; filter?: Filter; sort?: ListSort; offset?: number; limit?: number; generation?: string }
  | { type: "searchPosition"; query: string; view?: ListedView; filter?: Filter; sort?: ListSort; id: Id }
  /**
   * Counts a search's matches. `tags` and `sites` say how many of the most
   * common to return. Months are local. With `saved`, ascending save times,
   * counts the stretch from each time up to the next; the last only ends one.
   */
  | { type: "aggregate"; query: string; view?: ListedView; filter?: Filter; tags?: number; sites?: number; kinds?: boolean; collections?: boolean; months?: boolean; saved?: number[] }
  | { type: "bookmarks"; ids: Id[] }
  | { type: "collections" }
  | { type: "counts" }
  /** With `view`, summarizes only those the view lists; with `query`, counts those the search lists as `listed`. */
  | { type: "summary"; ids: Id[]; view?: ListedView; query?: string }
  /**
   * Applies one action to the live bookmarks among `ids`, as one group. With
   * `view`, only to those the view lists. Typed text doesn't narrow it, because
   * ticks stay across searches within a view.
   */
  | { type: "bulk"; ids: Id[]; action: BulkAction; view?: ListedView }
  | { type: "savedSearches" }
  | { type: "savedSearchCounts"; ids: Id[] }
  | { type: "saveSearch"; name: string; query: string; view: LibraryView }
  | { type: "updateSearch"; id: Id; name?: string; query?: string; view?: LibraryView }
  | { type: "deleteSearch"; id: Id }
  | { type: "createCollection"; name: string; parent: Id | null }
  | { type: "renameCollection"; id: Id; name: string }
  | { type: "moveCollection"; id: Id; parent: Id | null }
  /** The collection's bookmarks leave it, and the collections inside it move to its parent. */
  | { type: "deleteCollection"; id: Id }
  | { type: "renameTag"; from: string; to: string }
  | { type: "removeTag"; tag: string }
  /** Undoes or redoes the action at the root of `group`'s chain of undos. */
  | { type: "undo"; group: Id; redo: boolean }
  /** Lists groups newest first, older than the stamp `before`; with `bookmark`, only that bookmark's. */
  | { type: "history"; before?: string; limit: number; bookmark?: Id }
  | { type: "historyChanges"; group: Id; offset: number; limit: number }
  /** Doesn't open the index. For the e2e tests and the benchmark. */
  | { type: "searchStats" }
  /** Whether a term of page text is in the index's files. For the e2e tests. */
  | { type: "searchHolds"; term: string }
  /**
   * Runs rule source and returns what it proposes; writes nothing. With `rule`,
   * runs with that rule's stored permissions, and stops if they change or the
   * rule is deleted. `claimed` comes from the previous page's reply. `total`
   * counts the bookmarks of the whole test, for `SUGGEST_RUN_LIMIT`.
   */
  | ({ type: "ruleDryRun"; source: string; ids: Id[]; total?: number; job?: string; claimed?: string[] } & ({ rule: Id; permissions?: undefined } | { rule?: undefined; permissions: RulePermission[] }))
  /**
   * Runs a stored rule and applies its changes in one group, if the rule and
   * the bookmarks still match `tested`, both before it runs and in the
   * transaction that writes.
   */
  | ({ type: "ruleApply"; rule: Id; tested: Tested; job?: string } & ({ view: ListedView; ids?: undefined } | { view?: undefined; ids: Id[] }))
  /** Stops the run that `job` names; a stopped apply writes nothing. */
  | { type: "ruleCancel"; job: string }
  /** Lists the running jobs. For the e2e tests. */
  | { type: "ruleJobs" }
  /**
   * Runs a stored rule and applies its changes in one group, without a test to
   * match. With `ids` and `view`, runs only on those the view still lists, both
   * at the start and in the write. Without `ids`, runs on everything the list
   * shows for `view` and `query`, in the order of `sort`.
   */
  | { type: "ruleRun"; rule: Id; ids: Id[]; view?: ListedView; sort?: ListSort; job?: string }
  | { type: "ruleRun"; rule: Id; ids?: undefined; view: ListedView; query: string; sort?: ListSort; job?: string }
  /** Lists the bookmarks a `ruleRun` with the same fields runs on, in that order; `ids` without `sort` keep their own order. */
  | { type: "openList"; ids: Id[]; view: ListedView; query?: undefined; sort?: ListSort }
  | { type: "openList"; ids?: undefined; view: ListedView; query: string; sort?: ListSort }
  /** Like `openList`, but lists every bookmark, for Copy. */
  | { type: "listed"; ids: Id[]; view: ListedView; query?: undefined; sort?: ListSort }
  | { type: "listed"; ids?: undefined; view: ListedView; query: string; sort?: ListSort }
  /**
   * Reads the live bookmarks among `ids` in one transaction. Stops after the
   * bookmark that brings the text past `PAGE_TEXTS_LENGTH` code units.
   */
  | { type: "pageTexts"; ids: Id[]; text: boolean }
  /** Stores the rule disabled; without `trigger`, it runs on demand. */
  | { type: "ruleCreate"; name: string; code: string; permissions: RulePermission[]; trigger?: Trigger }
  | { type: "rules" }
  | { type: "rule"; id: Id }
  | { type: "ruleCompile"; source: string }
  /** Lists the live bookmarks a view lists, with the log's position as they were read. A saved search that is gone or has a problem lists nothing. */
  | { type: "ruleScope"; view: ListedView }
  /** Returns the shapes of a few live bookmarks (`bookmarkShape`), which hold no content. */
  | { type: "ruleSamples" }
  /** Lists removed bookmarks, newest removal first. `before` is a delete stamp; the reply's `next` is the `before` of the next page, missing on the last. */
  | { type: "removed"; before?: string; limit: number; query?: string }
  /** Restores in the order given, and skips each bookmark whose address a live one has by then. */
  | { type: "restore"; ids: Id[] }
  | SettingsRequest;

/** `textUntil`: when its page text will be erased. `savedAgain`: a live bookmark has the address, so a restore skips this one. */
export interface RemovedView {
  id: Id;
  address: string;
  title: string;
  notes: string;
  removedAt: number;
  textUntil?: number;
  text?: "erased" | "none";
  savedAgain?: true;
}

/**
 * What a test ran, which an apply names. `digest` is `ruleDigest` of the
 * source and permissions. `token` is the log position from `ruleScope`: an
 * apply answers `changed` once a later entry changes a bookmark, a collection,
 * or, for a saved search, a saved search.
 */
export interface Tested {
  digest: string;
  token: string;
}

/**
 * Why a run stopped early. `canceled`: by `ruleCancel` or because the page
 * that held its job closed. `timeouts`: `TIMEOUT_STREAK` runs in a row timed
 * out. `budget`: it ran longer than `ruleBudgetMs`. `permissions` and
 * `removed`: a write changed the rule's permissions or deleted the rule.
 * `consent`: Firefox has no consent for the data the rule can send.
 */
export interface RuleStop {
  reason: "canceled" | "timeouts" | "budget" | "permissions" | "removed" | "consent";
  message: string;
}

/**
 * A page posts `{ job }` for each rule run it starts. When the port
 * disconnects, the background cancels the port's unfinished jobs. A job no
 * port holds runs until it ends or a `ruleCancel` names it.
 */
export const RULE_JOB_PORT = "rule-job";

/** `missing`: the bookmark isn't live, so the rule didn't run on it. `moves`: the new address has another host name. */
export type RuleOutcome = { id: Id } & ({ status: "missing" } | { status: "ran"; result: RunResult; skipped?: Skip["reason"]; moves?: { from: string; to: string } });

export interface RuleTotals {
  missing: number;
  ran: number;
  failed: number;
  changed: number;
  /** Bookmarks whose changes `planChanges` left out. */
  skipped: number;
  /** Bookmarks the write changed. Excludes `skipped` and the parts written since the run started, which keep their newer values. */
  written: number;
  moved: number;
  /** Those among `skipped` whose new address has another host name, which an automatic run doesn't write. */
  offSite: number;
}

/** Why a rule that reads `suggestedTags` got `[]`. `limit`: the run covers more than `SUGGEST_RUN_LIMIT` bookmarks. `building`: the search index was building. */
export type SuggestNote = "limit" | "building" | "failed";

export const APPLY_REPLY_ITEMS = 100;

/**
 * `versions` holds the stored version of each field; every write of the field
 * and every delete or restore of the rule changes it. A draft of a field is
 * written only over the version it names (`RuleEdit`). `digest` is
 * `ruleDigest` of the code and permissions.
 */
export interface RuleRecordView {
  id: Id;
  name: string;
  code: string;
  permissions: RulePermission[];
  trigger: Trigger;
  enabled: boolean;
  versions: RuleVersions;
  digest: string;
  run: RuleRunView;
}

/**
 * What a rule's automatic runs did on this device. `failed` runs count toward
 * pausing; `refused` ones wrote nothing, for `message`'s reason. `offSite`
 * counts bookmarks left alone because their new address has another host name.
 * `undone`: `group` stands undone. `paused`: why failures paused the rule,
 * which runs only on demand until the user resumes it. `edited`: the code
 * changed since. `next` is in milliseconds since the Unix epoch.
 */
export interface RuleRunView {
  last?: {
    time: number;
    trigger: "save" | "schedule";
    outcome: "applied" | "failed" | "refused";
    group?: Id;
    action?: GroupAction;
    undone?: boolean;
    changed: number;
    failed: number;
    offSite?: number;
    suggestNote?: SuggestNote;
    message?: string;
  };
  paused?: string;
  edited?: boolean;
  next?: number;
}

export interface RuleVersions {
  name: string;
  code: string;
}

export const RULE_STATUS_GROUPS = 1000;

export interface RuleSummary {
  id: Id;
  name: string;
  permissions: RulePermission[];
  trigger: Trigger;
  enabled: boolean;
  run: RuleRunView;
  applied?: { time: number; action: GroupAction; undone: boolean };
}

export interface Results extends SettingsResults {
  save: { status: "created"; bookmark: BookmarkView; done: Done } | { status: "existing"; bookmark: BookmarkView } | { status: "unsaveable" };
  /**
   * `words` is 0 when the page had no text. `none`: nothing was written, because
   * the page couldn't be read, has neither text nor details, or has another
   * address than the bookmark, or because the bookmark is deleted.
   */
  capture: { status: "saved"; words: number; details?: BookmarkDetails; unrecognized?: true } | { status: "none"; unrecognized?: true };
  /**
   * `saved`, `existing`, `repeated` (the address of an earlier tab), and
   * `unsaveable` add up to the window's tabs; `done` is present when the save
   * wrote anything. With the other statuses nothing was saved: `denied`, the
   * user refused `TAB_ACCESS`; `replaced`, by a newer `saveTabs`; `timeout`, no
   * grant within `TAB_WAIT_MS`; `interrupted`, the background stopped.
   * `reading`: the pages are still being read, which `tabsRead` follows.
   * `textRefused`: the user refused `SITE_ACCESS`, so no page text was saved.
   */
  saveTabs:
    | { status: "saved"; saved: number; existing: number; repeated: number; unsaveable: number; collection?: string; done?: Done; reading?: true; textRefused?: true }
    | { status: "denied" | "replaced" | "timeout" | "interrupted" };
  saveTabsRefused: Record<string, never>;
  /** `read` and `unread` add up to the save's `saved`. `none`: no save named `job` read pages. */
  tabsRead: { status: "read"; read: number; unread: number } | { status: "none" };
  /** Whether the rule editor's grant holds `SITE_ACCESS`; false while it asks, after a refusal, and when a release took the grant first. */
  siteAccess: { held: boolean };
  ruleAccess: { access: "rules" | "links" | "other" | "none" };
  linkSummary: LinkSummaryView;
  checkAllLinks: LinkSummaryView;
  /** `repeated`: the page shows at most one post but repeats blocks as a list of posts does. `digest` names the posts for `savePosts`. */
  pagePosts: { status: "posts"; count: number; existing: number; site: PostSite; host: string; repeated: boolean; digest: string } | { status: "none" };
  savePosts: PostsSaved | { status: "changed"; count: number; existing: number; digest: string };
  /** `running`: the tab already runs a collection or a pick, which `postSession` describes. */
  collectPosts: { status: "collecting" | "running" | "none" };
  teachPosts: { status: "teaching" | "running" | "none" };
  postSession: ({ status: "running" } & PostSession) | { status: "none" };
  endPostSession: Record<string, never>;
  patterns: { patterns: { host: string; taught: number }[] };
  removePattern: { removed: boolean };
  textWords: { words: number };
  /** Cut at the end of a word; empty when the bookmark has no page text or doesn't exist. */
  textExcerpt: { words: number; excerpt: string };
  /** Empty when the bookmark isn't live, too few bookmarks have tags, or the index is building. */
  suggestTags: { tags: SuggestedTag[] };
  removeThumbnail: { removed: boolean };
  removeDetails: { removed: boolean };
  thumbnails: { on: boolean };
  setThumbnails: Record<string, never>;
  pageText: { bookmark: BookmarkView | null; text: string; words: number };
  /**
   * `total` counts the live bookmarks in the view that the filter matches, and
   * `library` all live bookmarks. `building`: the index holds only some
   * bookmarks yet. `stale`: `generation` isn't the one the request named, so the
   * page doesn't continue the earlier ones.
   */
  search: { ids: Id[]; matches: number; total: number; library: number; building: boolean; generation: string; stale?: true; problems: string[]; progress?: { done: number; total: number } };
  searchPosition: { position: number | null; building: boolean; generation: string };
  aggregate: { matches: number; tags?: Buckets; sites?: Buckets; kinds?: Buckets; collections?: [id: Id, count: number][]; months?: [month: string, count: number][]; saved?: [start: number, count: number][]; building: boolean };
  /** `null` where the bookmark doesn't exist or is deleted. */
  bookmarks: { bookmarks: (BookmarkView | null)[] };
  collections: { collections: CollectionView[] };
  /** `broken` leaves out archived bookmarks; `linkCheck` says whether this device checks links, and `linkPaused` why it doesn't while the setting is on. */
  counts: LibraryCounts & { building: boolean; broken: number; linkCheck: boolean };
  /** `building`: the index holds only some bookmarks, so the summary can leave some out. */
  summary: SelectionSummary & { building: boolean };
  bulk: { changed: number; done?: Done };
  savedSearches: { searches: SavedSearchView[] };
  savedSearchCounts: { counts: [id: Id, count: number][]; building: boolean };
  /** `invalid`: the name isn't 1 to 200 characters after normalizing, or the query is too long. `taken`: another saved search has the name, ignoring case. */
  saveSearch: { status: "saved"; id: Id; done: Done } | { status: SavedSearchProblem };
  updateSearch: { status: "saved"; done?: Done } | { status: SavedSearchProblem | "missing" };
  deleteSearch: { status: "deleted"; done: Done } | { status: "missing" };
  createCollection: { status: "created"; collection: CollectionView; done: Done } | { status: CollectionProblem };
  renameCollection: { status: "saved"; done?: Done } | { status: CollectionProblem };
  moveCollection: { status: "saved"; done?: Done } | { status: CollectionProblem };
  deleteCollection: { status: "deleted"; bookmarks: number; done: Done } | { status: "missing" };
  renameTag: { status: "renamed"; changed: number; done?: Done } | { status: "invalid" };
  removeTag: { changed: number; done?: Done };
  /**
   * `action` is what the chain's first group did. `changes` counts the undone
   * group's entries, `undone` those reverted in full, and `skipped` the rest by
   * reason; `group` is `null` when nothing reverted. `not-undoable`: the group
   * has a change from another device. `expired`: older than the history's
   * window. `dropped`: removed to stay within the history's size cap.
   */
  undo:
    | { status: "done"; redo: boolean; action: GroupAction; group: Id | null; changes: number; undone: number; skipped: [reason: SkipReason, count: number][] }
    | { status: "already" | "not-undoable" | "expired" | "dropped" | "missing" };
  /** `more`: older groups remain; pass the last group's `last` as `before` to read them. */
  history: { groups: HistoryGroup[]; more: boolean; kept: HistoryKept };
  historyChanges: { changes: HistoryChange[]; total: number };
  searchStats: EngineStats;
  searchHolds: boolean;
  /**
   * One outcome per distinct id, in request order, for as many as fit the reply.
   * `next` is the position in `ids` to continue from. `claimed` holds the hex
   * SHA-256 digests of the new addresses claimed so far; send it back with the
   * next page, so a bookmark whose new address an earlier one claimed is skipped
   * as the apply skips it. `logsTruncated`: some runs' logs were cut to fit.
   * `permissions` are those the request ran with; `digest` is for `Tested`.
   */
  ruleDryRun: { results: RuleOutcome[]; next?: number; logsTruncated: boolean; claimed: string[]; stopped?: RuleStop; suggestNote?: SuggestNote; permissions: RulePermission[]; digest: string };
  /**
   * Only `applied` wrote anything. `entries` counts the group's log entries, and
   * each list holds at most `APPLY_REPLY_ITEMS`. `too-large`: the changes exceed
   * `limit` characters as JSON. `changed`: the rule doesn't match
   * `tested.digest`, or a bookmark or collection changed after `tested.token`.
   */
  ruleApply:
    | {
        status: "applied";
        group: Id;
        entries: number;
        done?: Done;
        totals: RuleTotals;
        errors: { id: Id; error: RuleError }[];
        skipped: Skip[];
        logs: { id: Id; level: LogLevel; text: string }[];
      }
    | { status: "too-large"; limit: number }
    | { status: "changed" }
    | ({ status: "stopped" } & RuleStop);
  ruleCancel: { canceled: boolean };
  ruleJobs: { jobs: string[] };
  /**
   * Only `applied` wrote anything; `moved` counts bookmarks whose address went to
   * another host name. `too-large` and `stopped` are as in `ruleApply`.
   * `changed`: the rule's code or permissions changed while it ran. `problem`:
   * the typed or saved query has a problem.
   */
  ruleRun:
    | { status: "applied"; ran: number; changed: number; moved: number; failed: number; done?: Done }
    | { status: "too-large"; limit: number }
    | { status: "changed" }
    | { status: "problem"; problem: string }
    | ({ status: "stopped" } & RuleStop);
  /** `pages` holds the first `OPEN_LIMIT` bookmarks, and `total` counts them all. `problem`: the query has a problem, so nothing is listed. */
  openList: { total: number; pages: { address: string; title: string }[]; problem?: string };
  listed: { ids: Id[]; problem?: string };
  /** `read` counts the ids answered, from the first; request the ids after them to read on. */
  pageTexts: { pages: { bookmark: BookmarkView; text: string }[]; read: number };
  ruleCreate: { id: Id };
  /** `complete`: every group was read, so a rule without `applied` never applied. */
  rules: { rules: RuleSummary[]; complete: boolean };
  rule: { rule: RuleRecordView | null };
  ruleCompile: { error?: RuleError };
  /** `token` is the log's position as the read saw it (`Tested.token`). */
  ruleScope: { ids: Id[]; token: string; problem?: string };
  ruleSamples: { shapes: string[] };
  removed: { items: RemovedView[]; next?: string; total: number };
  restore: { restored: number; taken: Id[]; done?: Done };
}

export type Result<R extends Request = Request> = Results[R["type"]];

export type Reply<R extends Request = Request> = { ok: true; result: Result<R> } | { ok: false; error: string };

export const OPEN_LIMIT = 100;

export const PAGE_TEXTS_IDS = 50;
export const PAGE_TEXTS_LENGTH = 4 * 1024 * 1024;

export const EXCERPT_LENGTH = 1200;

export type WriteRequest = Extract<
  Request,
  {
    type:
      | "save"
      | "saveTabs"
      | "siteAccess"
      | "checkAllLinks"
      | "savePosts"
      | "capture"
      | "removeThumbnail"
      | "removeDetails"
      | "setThumbnails"
      | "bulk"
      | "createCollection"
      | "renameCollection"
      | "moveCollection"
      | "deleteCollection"
      | "renameTag"
      | "removeTag"
      | "saveSearch"
      | "updateSearch"
      | "deleteSearch"
      | "undo"
      | "ruleApply"
      | "ruleRun"
      | "ruleCreate"
      | "restore"
      | "setSetting"
      | "backupNow"
      | "dismissReminder";
  }
>;

const isString = (value: unknown): value is string => typeof value === "string";
const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every(isString);
const isParent = (value: unknown) => value === null || isString(value);
const isJob = (job: unknown) => job === undefined || (isString(job) && job.length > 0 && job.length <= 100);
const isPermissions = (permissions: unknown) => Array.isArray(permissions) && permissions.every((permission) => RULE_PERMISSIONS.includes(permission));
const isTab = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;

function isTested(value: unknown): value is Tested {
  if (typeof value !== "object" || value === null) return false;
  const { digest, token } = value as Record<string, unknown>;
  return isString(digest) && isString(token);
}

function isView(value: unknown): value is LibraryView {
  return isListed(value) && (value as ListedView).type !== "saved" && (value as ListedView).type !== "broken";
}

function isListed(value: unknown): value is ListedView {
  if (typeof value !== "object" || value === null) return false;
  const { type, id, tag } = value as Record<string, unknown>;
  switch (type) {
    case "saved":
      return isString(id);
    case "all":
    case "unfiled":
    case "archived":
    case "starred":
    case "broken":
      return true;
    case "collection":
      return isString(id);
    case "tag":
      return isString(tag);
    default:
      return false;
  }
}

function isSearch(message: object): boolean {
  const { query, view, filter, sort } = message as Record<string, unknown>;
  return isString(query) && (view === undefined || isListed(view)) && (filter === undefined || parseFilter(filter) !== undefined) && (sort === undefined || isListSort(sort));
}

function isBulkAction(value: unknown): value is BulkAction {
  if (typeof value !== "object" || value === null) return false;
  const { type, tag, collection, text } = value as Record<string, unknown>;
  switch (type) {
    case "addNote":
      return isString(text) && text.trim() !== "";
    case "addTag":
    case "removeTag":
      return isString(tag);
    case "addToCollection":
    case "removeFromCollection":
      return isString(collection);
    case "archive":
    case "unarchive":
    case "star":
    case "unstar":
    case "remove":
      return true;
    default:
      return false;
  }
}

export function isPostSaveOptions(value: unknown): value is PostSaveOptions {
  if (typeof value !== "object" || value === null) return false;
  const { tags, collection, newCollection } = value as Record<string, unknown>;
  return (
    (tags === undefined || (Array.isArray(tags) && tags.length <= 100 && tags.every((tag) => typeof tag === "string" && tag.length <= 200))) &&
    (collection === undefined || isString(collection)) &&
    (newCollection === undefined || (isString(newCollection) && newCollection.length <= 200)) &&
    !(collection !== undefined && newCollection !== undefined)
  );
}

export function isRequest(message: unknown): message is Request {
  if (typeof message !== "object" || message === null) return false;
  const { type, query, view, ids, action, id, name, parent, from, to, tag, tab, group, redo, before, limit, bookmark, offset, source, rule, code, permissions, job, claimed, tested, generation, trigger, total } = message as Record<string, unknown>;
  switch (type) {
    case "save":
      return tab === undefined || isTab(tab);
    case "saveTabs": {
      const { window: target, collection, text } = message as Record<string, unknown>;
      return isTab(target) && isJob(job) && job !== undefined && (collection === undefined || isString(collection)) && (text === undefined || typeof text === "boolean");
    }
    case "saveTabsRefused":
    case "tabsRead":
      return isJob(job) && job !== undefined;
    case "siteAccess": {
      const { granted, confirmed, asker } = message as Record<string, unknown>;
      return (granted === undefined || typeof granted === "boolean") && (confirmed === undefined || typeof confirmed === "boolean") && (asker === undefined || asker === "links");
    }
    case "ruleAccess":
    case "linkSummary":
    case "checkAllLinks":
      return true;
    case "pagePosts":
      return isTab(tab) && isString((message as Record<string, unknown>)["address"]);
    case "savePosts":
      return isTab(tab) && isString((message as Record<string, unknown>)["address"]) && isString((message as Record<string, unknown>)["digest"]) && isPostSaveOptions(message);
    case "collectPosts":
    case "teachPosts":
      return isTab(tab) && isString((message as Record<string, unknown>)["address"]) && isPostSaveOptions(message);
    case "postSession":
    case "endPostSession":
      return isTab(tab);
    case "patterns":
      return true;
    case "removePattern":
      return isString((message as Record<string, unknown>)["host"]);
    case "capture":
      return isTab(tab) && isString(id);
    case "removeThumbnail":
    case "removeDetails":
      return isString(id);
    case "thumbnails":
      return true;
    case "setThumbnails": {
      const { on } = message as Record<string, unknown>;
      return typeof on === "boolean" && (id === undefined || isString(id)) && (tab === undefined || isTab(tab));
    }
    case "textWords":
    case "textExcerpt":
    case "suggestTags":
    case "pageText":
      return isString(id);
    case "collections":
    case "counts":
    case "searchStats":
    case "ruleJobs":
      return true;
    case "search":
      return isSearch(message) && (offset === undefined || isCount(offset)) && (limit === undefined || (isCount(limit) && (limit as number) <= SEARCH_PAGE)) && (generation === undefined || isString(generation));
    case "searchPosition":
      return isSearch(message) && isString(id);
    case "aggregate": {
      const { tags, sites, kinds, collections, months, saved } = message as Record<string, unknown>;
      return (
        isSearch(message) &&
        (tags === undefined || isCount(tags)) &&
        (sites === undefined || isCount(sites)) &&
        [kinds, collections, months].every((flag) => flag === undefined || typeof flag === "boolean") &&
        (saved === undefined || isTimes(saved))
      );
    }
    case "searchHolds":
      return isString((message as { term?: unknown }).term);
    case "bookmarks":
      return isStrings(ids);
    case "summary":
      return isStrings(ids) && (view === undefined || isListed(view)) && (query === undefined || isString(query));
    case "bulk":
      return isStrings(ids) && isBulkAction(action) && (view === undefined || isListed(view));
    case "savedSearches":
      return true;
    case "savedSearchCounts":
      return isStrings(ids) && ids.length <= SAVED_COUNT_LIMIT;
    case "saveSearch":
      return isString(name) && isString(query) && isView(view);
    case "updateSearch":
      return isString(id) && (name === undefined || isString(name)) && (query === undefined || isString(query)) && (view === undefined || isView(view));
    case "deleteSearch":
      return isString(id);
    case "createCollection":
      return isString(name) && isParent(parent);
    case "renameCollection":
      return isString(id) && isString(name);
    case "moveCollection":
      return isString(id) && isParent(parent);
    case "deleteCollection":
      return isString(id);
    case "renameTag":
      return isString(from) && isString(to);
    case "removeTag":
      return isString(tag);
    case "undo":
      return isString(group) && typeof redo === "boolean";
    case "history":
      return isCount(limit) && (before === undefined || isString(before)) && (bookmark === undefined || isString(bookmark));
    case "historyChanges":
      return isString(group) && isCount(offset) && isCount(limit);
    case "ruleDryRun":
      return (
        isString(source) &&
        (isString(rule) ? permissions === undefined : rule === undefined && isPermissions(permissions)) &&
        isStrings(ids) &&
        (total === undefined || isCount(total)) &&
        isJob(job) &&
        (claimed === undefined || isStrings(claimed))
      );
    case "ruleApply":
      return isString(rule) && isTested(tested) && (ids === undefined ? isListed(view) : isStrings(ids) && view === undefined) && isJob(job);
    case "ruleRun":
      return (
        isString(rule) &&
        (ids === undefined ? isListed(view) && isString(query) : isStrings(ids) && (view === undefined || isListed(view)) && query === undefined) &&
        ((message as { sort?: unknown }).sort === undefined || isListSort((message as { sort?: unknown }).sort)) &&
        isJob(job)
      );
    case "ruleCancel":
      return isJob(job) && job !== undefined;
    case "openList":
    case "listed":
      return isListed(view) && (ids === undefined ? isString(query) : isStrings(ids) && query === undefined) && ((message as { sort?: unknown }).sort === undefined || isListSort((message as { sort?: unknown }).sort));
    case "pageTexts":
      return isStrings(ids) && ids.length <= PAGE_TEXTS_IDS && typeof (message as { text?: unknown }).text === "boolean";
    case "ruleCreate":
      // The store checks the trigger's fields.
      return isString(name) && isString(code) && isPermissions(permissions) && (trigger === undefined || (typeof trigger === "object" && trigger !== null));
    case "rules":
    case "ruleSamples":
      return true;
    case "rule":
      return isString(id);
    case "ruleCompile":
      return isString(source);
    case "ruleScope":
      return isListed(view);
    case "removed":
      return isCount(limit) && (before === undefined || isString(before)) && (query === undefined || isString(query));
    case "restore":
      return isStrings(ids);
    default:
      return isSettingsRequest(message);
  }
}

function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

/** Allows a span for each month since 1970 for several centuries. */
const MOST_TIMES = 10_000;

function isTimes(value: unknown): value is number[] {
  return Array.isArray(value) && value.length <= MOST_TIMES && value.every((time, i) => typeof time === "number" && Number.isFinite(time) && (i === 0 || time >= (value[i - 1] as number)));
}

/** The background handles this port's messages one at a time, in order, and answers each `commit`, `update`, and `remove` with an `EditReply`. */
export const EDIT_PORT = "edit";

export interface EditFields {
  title?: string;
  address?: string;
  notes?: string;
}

export type EditField = keyof EditFields;

export type EditVersions = Record<EditField, string>;

export interface MemberEdit {
  tags?: string[];
  collections?: Id[];
}

export type AddressProblem = "invalid" | "taken";

export type Edit =
  /**
   * The fields as typed. The background keeps the latest text of each field and
   * writes it on `commit`. When the port disconnects, it skips a field whose
   * stored version isn't the one the latest `base` named or the port's own
   * commit wrote.
   */
  | { type: "draft"; id: Id; set: EditFields }
  /** The stored versions (`BookmarkView.versions`) that later drafts of these fields are typed over; drops the fields' earlier drafts. */
  | { type: "base"; id: Id; versions: Partial<EditVersions> }
  | { type: "commit"; seq: number }
  /** Writes at once, apart from the draft. */
  | { type: "update"; seq: number; id: Id; add?: MemberEdit; remove?: MemberEdit; archived?: boolean; starred?: boolean; removeText?: true }
  | { type: "remove"; seq: number; id: Id };

export interface EditResults {
  /**
   * `problem`: why the address wasn't written; the other fields were. `done` is
   * missing when the values were already stored. `none`: the port had no draft.
   * `removed`: the bookmark is deleted, so nothing was written.
   */
  commit: { status: "saved"; bookmark: BookmarkView; problem?: AddressProblem; done?: Done } | { status: "none" } | { status: "removed" };
  /** Only `saved` writes. `invalid`: a tag is empty, too long, or has a control character. `missing`: a collection to add doesn't exist. */
  update: { status: "saved"; bookmark: BookmarkView; done?: Done } | { status: "removed" | "invalid" | "missing" };
  remove: { done?: Done };
}

export type EditRequest = Exclude<Edit, { type: "draft" | "base" }>;

export type EditReply = { seq: number } & ({ ok: true; result: EditResults[EditRequest["type"]] } | { ok: false; error: string });

function isEditFields(value: unknown): value is EditFields {
  if (typeof value !== "object" || value === null) return false;
  return Object.entries(value).every(([field, text]) => (field === "title" || field === "address" || field === "notes") && typeof text === "string");
}

function isMemberEdit(value: unknown): value is MemberEdit | undefined {
  if (value === undefined) return true;
  if (typeof value !== "object" || value === null) return false;
  return Object.entries(value).every(([field, members]) => (field === "tags" || field === "collections") && isStrings(members));
}

export function isEdit(message: unknown): message is Edit {
  if (typeof message !== "object" || message === null) return false;
  const { type, id, set, seq, add, remove, archived, starred, removeText, versions } = message as Record<string, unknown>;
  switch (type) {
    case "draft":
      return typeof id === "string" && isEditFields(set);
    case "base":
      return typeof id === "string" && isEditFields(versions);
    case "commit":
      return typeof seq === "number";
    case "update":
      return (
        typeof seq === "number" &&
        typeof id === "string" &&
        isMemberEdit(add) &&
        isMemberEdit(remove) &&
        (archived === undefined || typeof archived === "boolean") &&
        (starred === undefined || typeof starred === "boolean") &&
        (removeText === undefined || removeText === true)
      );
    case "remove":
      return typeof seq === "number" && typeof id === "string";
    default:
      return false;
  }
}

/** The background handles this port's messages one at a time, in order, and answers each `commit`, `network`, `trigger`, and `remove` with a `RuleEditReply`. */
export const RULE_EDIT_PORT = "rule-edit";

/**
 * Carries one `Request` and its `Reply`. Requests use a port because Firefox
 * reports an error for a `runtime.sendMessage` still unanswered when its page
 * unloads.
 */
export const REQUEST_PORT = "request";

export interface RuleFields {
  name?: string;
  code?: string;
}

export type RuleField = keyof RuleFields;

export function withoutFields<T extends object>(set: T, fields: readonly (keyof T)[]): T {
  return Object.fromEntries(Object.entries(set).filter(([field]) => !fields.includes(field as keyof T))) as T;
}

export type RuleEdit =
  /**
   * The fields as typed. The background keeps the latest text of each field and
   * writes it on `commit` and when the port disconnects, but only over the
   * version the latest `base` named or the port's own commit wrote. On
   * disconnect it drops a field it can't write.
   */
  | { type: "draft"; id: Id; set: RuleFields }
  /** The stored versions (`RuleRecordView.versions`) that later drafts of these fields are typed over; drops the fields' earlier drafts. */
  | { type: "base"; id: Id; versions: Partial<RuleVersions> }
  | { type: "discard"; id: Id; fields: RuleField[] }
  | { type: "commit"; seq: number }
  /** Writes at once, apart from the draft. */
  | { type: "network"; seq: number; id: Id; granted: boolean }
  /** Writes at once, apart from the draft. Only `resume` resumes a paused rule. */
  | { type: "trigger"; seq: number; id: Id; trigger: Trigger; enabled: boolean; resume?: boolean }
  | { type: "remove"; seq: number; id: Id };

export interface RuleEditResults {
  /**
   * `problem`: the name isn't valid; the other fields were written. `conflict`
   * lists the fields whose stored version isn't the draft's base; they stay in
   * the draft, unwritten. `done` is missing when nothing changed. `none`: the
   * port had no draft. `removed`: the rule is deleted, so nothing was written.
   */
  commit: { status: "saved"; rule: RuleRecordView; problem?: "name"; conflict?: RuleField[]; done?: Done } | { status: "none" } | { status: "removed" };
  network: { status: "saved"; rule: RuleRecordView; done?: Done } | { status: "removed" };
  trigger: { status: "saved"; rule: RuleRecordView; done?: Done } | { status: "removed" | "invalid" };
  remove: { done?: Done };
}

export type RuleEditRequest = Exclude<RuleEdit, { type: "draft" | "base" | "discard" }>;

export type RuleEditReply = { seq: number } & ({ ok: true; result: RuleEditResults[RuleEditRequest["type"]] } | { ok: false; error: string });

export function isRuleEdit(message: unknown): message is RuleEdit {
  if (typeof message !== "object" || message === null) return false;
  const { type, id, set, seq, granted, versions, fields, trigger, enabled, resume } = message as Record<string, unknown>;
  const isFields = (value: unknown) => typeof value === "object" && value !== null && Object.entries(value).every(([field, text]) => (field === "name" || field === "code") && isString(text));
  switch (type) {
    case "draft":
      return isString(id) && isFields(set);
    case "base":
      return isString(id) && isFields(versions);
    case "discard":
      return isString(id) && Array.isArray(fields) && fields.every((field) => field === "name" || field === "code");
    case "commit":
      return typeof seq === "number";
    case "network":
      return typeof seq === "number" && isString(id) && typeof granted === "boolean";
    case "trigger":
      return typeof seq === "number" && isString(id) && typeof trigger === "object" && trigger !== null && typeof enabled === "boolean" && (resume === undefined || typeof resume === "boolean");
    case "remove":
      return typeof seq === "number" && isString(id);
    default:
      return false;
  }
}
