import { isSettingsSection, type SettingsSection } from "./settings.ts";
import { LIST_SORTS, type ListedView, type ListSort } from "./source.ts";

/**
 * What the manager's address names. A reader's `from` is the list it was opened
 * from, whose search marks the text and which Back shows.
 */
export type View =
  | { filter: ListedView; query: string; sort?: ListSort | undefined; id: string | undefined }
  | { history: { bookmark: string | undefined } }
  | { rules: { rule: string | undefined } }
  | { page: Page; query?: string; section?: SettingsSection | undefined }
  | { read: { id: string; from: ReadFrom } };

export interface ReadFrom {
  filter: ListedView;
  query: string;
  sort?: ListSort | undefined;
}

export const PAGES = ["settings", "removed", "tags"] as const;

export type Page = (typeof PAGES)[number];

/**
 * Reads a view from an address's query string. Unknown values fall back to the
 * defaults: every bookmark, and no `sort`. `view=transfer` is an earlier address
 * of Settings' Import and export, which `isOldAddress` marks for replacing.
 */
export function readView(search: string): View {
  const params = new URLSearchParams(search);
  const id = params.get("id") || undefined;
  if (params.get("view") === "history") return { history: { bookmark: id } };
  if (params.get("view") === "rules") return { rules: { rule: params.get("rule") || undefined } };
  if (params.get("view") === "transfer") return { page: "settings", section: "import-export" };
  const page = PAGES.find((name) => name === params.get("view"));
  if (page === "removed") return { page, query: params.get("q") ?? "" };
  if (page === "settings") {
    const section = params.get("section");
    return isSettingsSection(section) && section !== "general" ? { page, section } : { page };
  }
  if (page !== undefined) return { page };
  const sort = LIST_SORTS.find((name) => name !== "best" && name === params.get("sort"));
  const query = params.get("q") ?? "";
  if (params.get("view") === "read" && id !== undefined) return { read: { id, from: { filter: readFilter(params, params.get("from")), query, ...(sort !== undefined && { sort }) } } };
  return { filter: readFilter(params, params.get("view")), query, ...(sort !== undefined && { sort }), id };
}

function readFilter(params: URLSearchParams, view: string | null): ListedView {
  const saved = params.get("f");
  if (view === "saved" && saved) return { type: "saved", id: saved };
  const collection = params.get("c");
  if (collection) return { type: "collection", id: collection };
  const tag = params.get("tag");
  if (tag) return { type: "tag", tag };
  if (view === "unfiled" || view === "archived" || view === "starred" || view === "broken") return { type: view };
  return { type: "all" };
}

export function viewSearch(view: View): string {
  const params = new URLSearchParams();
  if ("history" in view) {
    params.set("view", "history");
    if (view.history.bookmark !== undefined) params.set("id", view.history.bookmark);
    return `?${params.toString()}`;
  }
  if ("rules" in view) {
    params.set("view", "rules");
    if (view.rules.rule !== undefined) params.set("rule", view.rules.rule);
    return `?${params.toString()}`;
  }
  if ("page" in view) {
    params.set("view", view.page);
    if (view.page === "removed" && view.query) params.set("q", view.query);
    if (view.page === "settings" && view.section !== undefined && view.section !== "general") params.set("section", view.section);
    return `?${params.toString()}`;
  }
  if ("read" in view) {
    params.set("view", "read");
    params.set("id", view.read.id);
    listParams(params, view.read.from, "from");
    return `?${params.toString()}`;
  }
  listParams(params, view, "view");
  if (view.id !== undefined) params.set("id", view.id);
  const search = params.toString();
  return search === "" ? "" : `?${search}`;
}

function listParams(params: URLSearchParams, { filter, query, sort }: ReadFrom, key: "view" | "from") {
  if (filter.type === "unfiled" || filter.type === "archived" || filter.type === "starred" || filter.type === "broken") params.set(key, filter.type);
  else if (filter.type === "saved") {
    params.set(key, "saved");
    params.set("f", filter.id);
  } else if (filter.type === "collection") params.set("c", filter.id);
  else if (filter.type === "tag") params.set("tag", filter.tag);
  if (query !== "") params.set("q", query);
  if (sort !== undefined && sort !== "best") params.set("sort", sort);
}

/**
 * Whether the manager replaces an address with the one `viewSearch` writes:
 * a view's earlier address, or Settings with a `section` that names General
 * or no section.
 */
export function isOldAddress(search: string): boolean {
  const params = new URLSearchParams(search);
  if (params.get("view") === "transfer") return true;
  const section = params.get("section");
  return params.get("view") === "settings" && section !== null && (!isSettingsSection(section) || section === "general");
}

export function sameFilter(a: ListedView | { type: "history" | "rules" | Page }, b: ListedView | { type: "history" | "rules" | Page }): boolean {
  if ((a.type === "collection" && b.type === "collection") || (a.type === "saved" && b.type === "saved")) return a.id === b.id;
  if (a.type === "tag" && b.type === "tag") return a.tag === b.tag;
  return a.type === b.type;
}
