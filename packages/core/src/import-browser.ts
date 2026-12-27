import { FolderList, IMPORT_LIMITS, TOP_LEVEL, tooMany, type ImportItem, type ParsedImport } from "./import-model.ts";

export interface BrowserBookmarkNode {
  id: string;
  title: string;
  url?: string;
  /** Milliseconds since the Unix epoch. */
  dateAdded?: number;
  /** Firefox only: `bookmark`, `folder`, or `separator`. */
  type?: string;
  children?: BrowserBookmarkNode[];
}

/**
 * Reads the browser's bookmark tree, `getTree`'s result. The browser's roots,
 * such as Chrome's Bookmarks bar, aren't folders of the import: their folders
 * import at the top level and their bookmarks in no folder.
 */
export function readBrowserBookmarks(tree: readonly BrowserBookmarkNode[]): ParsedImport {
  const items: ImportItem[] = [];
  const list = new FolderList();
  const pending: { node: BrowserBookmarkNode; folder: number }[] = [];
  const push = (nodes: readonly BrowserBookmarkNode[] | undefined, folder: number) => {
    for (let i = (nodes?.length ?? 0) - 1; i >= 0; i--) pending.push({ node: (nodes as BrowserBookmarkNode[])[i] as BrowserBookmarkNode, folder });
  };
  for (const top of [...tree].reverse()) {
    for (const root of [...(top.children ?? [])].reverse()) push(root.children, TOP_LEVEL);
  }
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { node, folder } = next;
    if (node.type === "separator") continue;
    if (node.url !== undefined && node.type !== "folder") {
      if (items.length === IMPORT_LIMITS.items) throw tooMany("items");
      items.push({
        address: node.url.trim(),
        title: node.title,
        notes: "",
        tags: [],
        folders: [list.index(folder)],
        savedAt: typeof node.dateAdded === "number" && node.dateAdded > 0 ? node.dateAdded : undefined,
        archived: false,
      });
      continue;
    }
    push(node.children, list.add(node.title, folder));
  }
  return { format: "browser", source: "browser", items, folders: list.folders, flattened: list.flattened, rules: [], searches: [], unreadable: 0 };
}
