import { readCsvRecords } from "./csv.ts";
import { UNREAD_TAG } from "./import-html.ts";
import { FolderList, IMPORT_LIMITS, ImportError, TOP_LEVEL, tooMany, type ImportItem, type ParsedImport } from "./import-model.ts";
import { checkJsonShape, readFlag, readTime, splitTags } from "./import-values.ts";

function requireColumn(columns: readonly string[], column: string, service: string): void {
  if (!columns.includes(column)) throw new ImportError(`The file has no ${column} column, so it isn't a ${service} export.`);
}

/**
 * Reads Raindrop.io's CSV export. `folder` is a path with `/` between names,
 * and "Unsorted" holds bookmarks in no collection. `note` becomes the notes,
 * followed by the highlights; `excerpt`, the page's own description, isn't
 * imported.
 */
export function readRaindropCsv(text: string): ParsedImport {
  const { columns, records } = readCsvRecords(text);
  requireColumn(columns, "url", "Raindrop");
  const items: ImportItem[] = [];
  const list = new FolderList();
  let unreadable = 0;
  for (const record of records) {
    const address = (record.get("url") ?? "").trim();
    if (address === "") {
      unreadable++;
      continue;
    }
    let node = TOP_LEVEL;
    for (const name of raindropFolder(record.get("folder"))) node = list.child(name, node);
    if (items.length === IMPORT_LIMITS.items) throw tooMany("items");
    const tags = splitTags(record.get("tags"), ",");
    const note = (record.get("note") ?? "").trim();
    const highlights = (record.get("highlights") ?? "").trim();
    items.push({
      address,
      title: (record.get("title") ?? "").trim(),
      notes: [note, highlights].filter((part) => part !== "").join("\n\n"),
      tags,
      folders: [list.index(node)],
      savedAt: readTime(record.get("created")),
      archived: false,
      starred: readFlag(record.get("favorite")),
    });
  }
  return { format: "raindrop-csv", source: "raindrop", items, folders: list.folders, flattened: list.flattened, rules: [], searches: [], unreadable };
}

const MAX_PATH = 1024;

function raindropFolder(value: string | undefined): string[] {
  const path: string[] = [];
  for (const part of (value ?? "").split("/", MAX_PATH * 4)) {
    const name = part.trim();
    if (name !== "") path.push(name);
    if (path.length === MAX_PATH) break;
  }
  return path.length === 1 && path[0]?.toLowerCase() === "unsorted" ? [] : path;
}

/**
 * Reads Pocket's CSV export (`part_000000.csv` and the next parts in the zip).
 * `time_added` is in seconds since the Unix epoch, and `|` separates `tags`.
 * Pocket writes the address as the title of an item without one.
 */
export function readPocketCsv(text: string): ParsedImport {
  const { columns, records } = readCsvRecords(text);
  requireColumn(columns, "url", "Pocket");
  const items: ImportItem[] = [];
  let unreadable = 0;
  for (const record of records) {
    const address = (record.get("url") ?? "").trim();
    if (address === "") {
      unreadable++;
      continue;
    }
    if (items.length === IMPORT_LIMITS.items) throw tooMany("items");
    const title = (record.get("title") ?? "").trim();
    items.push({
      address,
      title: title === address ? "" : title,
      notes: "",
      tags: splitTags(record.get("tags"), "|"),
      folders: [TOP_LEVEL],
      savedAt: readTime(record.get("time_added")),
      archived: (record.get("status") ?? "").trim().toLowerCase() === "archive",
    });
  }
  return { format: "pocket-csv", source: "pocket", items, folders: [], flattened: 0, rules: [], searches: [], unreadable };
}

/** Reads Pinboard's JSON export, where `description` is the title and `extended` the notes. */
export function readPinboardJson(text: string): ParsedImport {
  let posts: unknown;
  const json = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  checkJsonShape(json);
  try {
    posts = JSON.parse(json);
  } catch {
    throw new ImportError("The file isn't valid JSON.");
  }
  if (!Array.isArray(posts)) throw new ImportError("The file isn't a Pinboard export: it doesn't hold a list of bookmarks.");
  const items: ImportItem[] = [];
  let unreadable = 0;
  const string = (value: unknown) => (typeof value === "string" ? value : "");
  for (const post of posts) {
    if (typeof post !== "object" || post === null || typeof (post as { href?: unknown }).href !== "string" || (post as { href: string }).href.trim() === "") {
      unreadable++;
      continue;
    }
    if (items.length === IMPORT_LIMITS.items) throw tooMany("items");
    const { href, description, extended, time, tags, toread } = post as Record<string, unknown>;
    const tagList = splitTags(string(tags), /\s+/);
    if (readFlag(string(toread)) && !tagList.includes(UNREAD_TAG)) tagList.push(UNREAD_TAG);
    items.push({
      address: (href as string).trim(),
      title: string(description).trim(),
      notes: string(extended).trim(),
      tags: tagList,
      folders: [TOP_LEVEL],
      savedAt: readTime(typeof time === "string" || typeof time === "number" ? time : undefined),
      archived: false,
    });
  }
  return { format: "pinboard-json", source: "pinboard", items, folders: [], flattened: 0, rules: [], searches: [], unreadable };
}
