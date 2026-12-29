import { parseCsv } from "./csv.ts";
import { readBkmrkJson } from "./export-json.ts";
import { readBookmarkHtml } from "./import-html.ts";
import { ImportError, type FileFormat, type ParsedImport } from "./import-model.ts";
import { readPinboardJson, readPocketCsv, readRaindropCsv } from "./import-services.ts";

const SNIFF_LENGTH = 4096;

export function detectFormat(text: string, fileName = ""): FileFormat | undefined {
  const head = text.slice(text.charCodeAt(0) === 0xfeff ? 1 : 0, SNIFF_LENGTH).trimStart();
  const name = fileName.toLowerCase();
  if (head.startsWith("{")) return /^\{\s*"format"\s*:\s*"bkmrk"/.test(head) ? "bkmrk-json" : undefined;
  if (head.startsWith("[")) return "pinboard-json";
  if (head.startsWith("<")) {
    const lower = head.toLowerCase();
    if (lower.includes("time_added=") || (/<h1>\s*unread\s*<\/h1>/.test(lower) && !lower.includes("netscape-bookmark-file"))) return "pocket-html";
    if (lower.includes("netscape-bookmark-file") || lower.includes("<dt>") || lower.includes("<a ") || lower.includes("<dl")) return "html";
    return undefined;
  }
  const [header] = parseCsv(head.split(/\r\n?|\n/, 1)[0] ?? "");
  const columns = new Set((header ?? []).map((column) => column.trim().toLowerCase()));
  if (columns.has("url")) {
    if (columns.has("folder") || columns.has("excerpt") || columns.has("highlights")) return "raindrop-csv";
    if (columns.has("time_added") || columns.has("status")) return "pocket-csv";
    if (name.includes("raindrop")) return "raindrop-csv";
    if (name.includes("pocket") || name.startsWith("part_")) return "pocket-csv";
  }
  return undefined;
}

export function parseImport(text: string, format: FileFormat): ParsedImport {
  switch (format) {
    case "html":
    case "pocket-html": {
      const parsed = readBookmarkHtml(text);
      if (parsed.items.length === 0 && parsed.folders.length === 0 && parsed.unreadable === 0) throw new ImportError("There are no bookmarks in this file.");
      return format === "pocket-html" ? { ...parsed, format, source: "pocket" } : { ...parsed, format, source: parsed.format === "pocket-html" ? "file" : parsed.source };
    }
    case "raindrop-csv":
      return readRaindropCsv(text);
    case "pocket-csv":
      return readPocketCsv(text);
    case "pinboard-json":
      return readPinboardJson(text);
    case "bkmrk-json":
      return readBkmrkJson(text);
  }
}
