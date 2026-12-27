import { htmlTokens } from "./html-tokens.ts";
import { FolderList, IMPORT_LIMITS, TOP_LEVEL, tooMany, type ImportFolder, type ImportItem, type ImportSource, type ParsedImport } from "./import-model.ts";
import { readFlag, readTime, splitTags } from "./import-values.ts";

/**
 * The tag an import gives bookmarks the source marks as unread or to read:
 * Pinboard's `toread`, which Pinboard's own HTML export writes as a tag, and
 * Safari's Reading List.
 */
export const UNREAD_TAG = "toread";


/**
 * The attribute that marks the folder of archived bookmarks in a bookmark
 * file bkmrk writes (`exportHtml`); browsers ignore it.
 */
export const ARCHIVED_FOLDER_ATTRIBUTE = "data-bkmrk";
export const ARCHIVED_FOLDER_VALUE = "archived";

/** Safari's root folders, as its bookmark file names them in English. */
const SAFARI_ROOTS = new Set(["favorites", "favourites", "bookmarks menu", "reading list"]);

const RAINDROP_UNSORTED = "unsorted";

/** Exact values a bkmrk export writes where the standard form loses them (`exportHtml`); bkmrk's importer prefers them. */
export const EXACT_ATTRIBUTES = { title: "data-bkmrk-title", tags: "data-bkmrk-tags", notes: "data-bkmrk-notes" } as const;

export const STARRED_ATTRIBUTE = "data-bkmrk-starred";

/** How deep the lists of a file nest before the parser stops telling them apart: deeper ones hold their contents in the list at this depth. */
const MAX_LISTS = 1024;

interface Frame {
  /** `null` for a list that no folder heading opened. */
  name: string | null;
  root: boolean;
  reading: boolean;
  archived: boolean;
  node: number;
}

type Capture =
  | { kind: "title"; item: ImportItem; parts: string[] }
  | { kind: "folder"; frame: Frame; parts: string[] }
  | { kind: "notes"; item: ImportItem; parts: string[] }
  | { kind: "heading"; parts: string[] };

/** Tags that end the text of a link, a folder heading, or a description that the file doesn't close. */
const BLOCKS = new Set(["a", "dd", "dl", "dt", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "li", "ol", "p", "ul", "div", "table", "tr", "td"]);

/** A link's title as bookmark files write it: whitespace collapsed, Pinboard's "[no title]" and a title that repeats the address read as none. */
export function readTitle(text: string, address: string): string {
  const title = text.replace(/\s+/g, " ").trim();
  return title === "[no title]" || title === address ? "" : title;
}

export function readNotes(text: string): string {
  return text.replace(/\r\n?/g, "\n").trim();
}

/**
 * Reads a bookmark file in the Netscape format that browsers, Pinboard, and
 * Raindrop write, and Pocket's HTML export. `<DT>`, `<P>`, and `<DD>` stay
 * unclosed, as browsers write them. A folder is an `<H3>` followed by a `<DL>`.
 *
 * - The browser's root folders import their folders at the top level and their
 *   links in no folder. Safari's file has no list around its roots, so a
 *   heading outside every list with a root's name or id is a root too.
 * - Pocket's links after its "Read Archive" heading are archived.
 * - Links in Raindrop's top-level "Unsorted" folder import in no folder.
 */
export function readBookmarkHtml(html: string): ParsedImport {
  const items: ImportItem[] = [];
  const list = new FolderList();
  const stack: Frame[] = [];
  let deeper = 0;
  let reading = 0;
  let archived = 0;
  let unreadable = 0;
  let pending: Frame | undefined;
  let capture: Capture | undefined;
  let last: ImportItem | undefined;
  let pocketArchive = false;
  let documentTitle = "";
  let inTitle = false;
  const seen = { pinboard: false, raindrop: false, pocket: false, pocketHeading: false };
  const unsorted = new Set<number>();
  const exact = new WeakMap<ImportItem, { title?: string; notes?: string }>();

  const node = (): number => stack.at(-1)?.node ?? TOP_LEVEL;
  const finish = () => {
    if (capture === undefined) return;
    const text = capture.parts.join("");
    switch (capture.kind) {
      case "title": {
        const given = exact.get(capture.item)?.title;
        capture.item.title = given ?? readTitle(text, capture.item.address);
        break;
      }
      case "folder": {
        const frame = capture.frame;
        frame.name = text.replace(/\s+/g, " ").trim();
        if (stack.length === 0 && SAFARI_ROOTS.has(frame.name.toLowerCase())) {
          frame.root = true;
          frame.reading ||= frame.name.toLowerCase() === "reading list";
        }
        if (!frame.root && !frame.archived) {
          const parent = node();
          frame.node = list.add(frame.name, parent);
          if (parent === TOP_LEVEL && frame.name.toLowerCase() === RAINDROP_UNSORTED) unsorted.add(list.index(frame.node));
        }
        break;
      }
      case "notes": {
        if (exact.get(capture.item)?.notes !== undefined) break;
        const notes = readNotes(text);
        if (notes !== "") capture.item.notes = capture.item.notes === "" ? notes : `${capture.item.notes}\n\n${notes}`;
        break;
      }
      case "heading": {
        const heading = text.replace(/\s+/g, " ").trim().toLowerCase();
        if (heading === "read archive") {
          pocketArchive = true;
          seen.pocketHeading = true;
        } else if (heading === "unread") {
          pocketArchive = false;
          seen.pocketHeading = true;
        }
        break;
      }
    }
    capture = undefined;
  };

  for (const token of htmlTokens(html)) {
    if (token.type === "text") {
      if (inTitle) documentTitle += token.text;
      capture?.parts.push(token.text);
      continue;
    }
    inTitle = token.type === "open" && token.name === "title";
    if (token.type === "close") {
      if (token.name === "a" || token.name === "h1" || token.name === "h3" || token.name === "dd") finish();
      else if (token.name === "dl") {
        finish();
        if (deeper > 0) deeper--;
        else {
          const frame = stack.pop();
          if (frame?.reading === true) reading--;
          if (frame?.archived === true) archived--;
        }
        last = undefined;
      }
      continue;
    }
    const { name, attributes } = token;
    if (name === "br") {
      capture?.parts.push("\n");
      continue;
    }
    if (!BLOCKS.has(name)) continue;
    finish();
    switch (name) {
      case "a": {
        const href = attributes.get("href");
        if (href === undefined) break;
        const address = href.trim();
        if (address === "") {
          unreadable++;
          last = undefined;
          break;
        }
        if (items.length === IMPORT_LIMITS.items) throw tooMany("items");
        if (attributes.has("toread") || attributes.has("private")) seen.pinboard = true;
        if (attributes.has("data-cover") || attributes.has("data-important")) seen.raindrop = true;
        if (attributes.has("time_added")) seen.pocket = true;
        const tags = exactTags(attributes.get(EXACT_ATTRIBUTES.tags)) ?? splitTags(attributes.get("tags"), ",");
        if ((readFlag(attributes.get("toread")) || reading > 0) && !tags.includes(UNREAD_TAG)) tags.push(UNREAD_TAG);
        const notes = attributes.get(EXACT_ATTRIBUTES.notes);
        const title = attributes.get(EXACT_ATTRIBUTES.title);
        const item: ImportItem = {
          address,
          title: "",
          notes: notes ?? "",
          tags,
          folders: [list.index(node())],
          savedAt: readTime(attributes.get("add_date") ?? attributes.get("time_added")),
          archived: pocketArchive || archived > 0,
          starred: readFlag(attributes.get("data-important")) || readFlag(attributes.get(STARRED_ATTRIBUTE)),
        };
        if (notes !== undefined || title !== undefined) exact.set(item, { ...(title !== undefined && { title }), ...(notes !== undefined && { notes }) });
        items.push(item);
        last = item;
        capture = { kind: "title", item, parts: [] };
        break;
      }
      case "h3": {
        const id = attributes.get("id");
        const frame: Frame = {
          name: "",
          root:
            readFlag(attributes.get("personal_toolbar_folder")) ||
            readFlag(attributes.get("unfiled_bookmarks_folder")) ||
            (stack.length === 0 && (id === "BookmarksBar" || id === "com.apple.ReadingList")),
          reading: stack.length === 0 && id === "com.apple.ReadingList",
          archived: attributes.get(ARCHIVED_FOLDER_ATTRIBUTE) === ARCHIVED_FOLDER_VALUE,
          node: node(),
        };
        pending = frame;
        last = undefined;
        capture = { kind: "folder", frame, parts: [] };
        break;
      }
      case "h1":
        capture = { kind: "heading", parts: [] };
        break;
      case "dl": {
        const frame = pending ?? { name: null, root: false, reading: false, archived: false, node: node() };
        pending = undefined;
        last = undefined;
        if (stack.length === MAX_LISTS) {
          deeper++;
          break;
        }
        stack.push(frame);
        if (frame.reading) reading++;
        if (frame.archived) archived++;
        break;
      }
      case "dd":
        // Raindrop writes a note and each highlight in a `<DD>` of its own.
        if (last !== undefined) capture = { kind: "notes", item: last, parts: [] };
        break;
      case "dt":
        pending = undefined;
        last = undefined;
        break;
      default:
        break;
    }
  }
  finish();

  const pocket = seen.pocket || seen.pocketHeading;
  const titled = documentTitle.toLowerCase();
  const source: ImportSource = pocket
    ? "pocket"
    : seen.pinboard || titled.includes("pinboard")
      ? "pinboard"
      : seen.raindrop || titled.includes("raindrop")
        ? "raindrop"
        : "file";
  const parsed: ParsedImport = { format: pocket ? "pocket-html" : "html", source, items, folders: list.folders, flattened: list.flattened, rules: [], searches: [], unreadable };
  return source === "raindrop" ? withoutFolders(parsed, unsorted) : parsed;
}

function exactTags(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  try {
    const tags: unknown = JSON.parse(value);
    return Array.isArray(tags) && tags.every((tag) => typeof tag === "string") ? [...new Set(tags)] : undefined;
  } catch {
    return undefined;
  }
}

function withoutFolders(parsed: ParsedImport, unsorted: ReadonlySet<number>): ParsedImport {
  if (unsorted.size === 0) return parsed;
  const held = new Set(parsed.folders.map((folder) => folder.parent));
  const moved: number[] = [];
  const folders: ImportFolder[] = [];
  parsed.folders.forEach((folder, index) => {
    const dropped = unsorted.has(index) && !held.has(index);
    moved.push(dropped ? TOP_LEVEL : folders.length);
    if (!dropped) folders.push({ name: folder.name, parent: folder.parent === TOP_LEVEL ? TOP_LEVEL : (moved[folder.parent] as number) });
  });
  for (const item of parsed.items) item.folders = item.folders.map((index) => (index === TOP_LEVEL || unsorted.has(index) ? TOP_LEVEL : (moved[index] as number)));
  return { ...parsed, folders };
}
