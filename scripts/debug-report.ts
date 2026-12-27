// Prints every capture under a collector's directory as a table grouped by
// site:
//
//   pnpm debug:report [--dir <path>]
import { readdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { accepted, hostOf, isCapture, keyFields, type Capture } from "./debug/fields.ts";

const { values } = parseArgs({ options: { dir: { type: "string", default: path.join(os.homedir(), "code", "bkmrk-captures") } } });
const dir = path.resolve(values.dir);

const captures: { folder: string; capture: Capture }[] = [];
for (const entry of await readdir(dir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  try {
    const capture: unknown = JSON.parse(await readFile(path.join(dir, entry.name, "capture.json"), "utf8"));
    if (isCapture(capture)) captures.push({ folder: entry.name, capture });
  } catch {
    // A folder without a readable capture.json isn't a capture.
  }
}
if (captures.length === 0) {
  console.log(`no captures in ${dir}`);
  process.exit(0);
}

const cut = (text: string, width: number) => (text.length <= width ? text : `${text.slice(0, width - 1)}…`);
const headings = ["address", "type", "fields present", "fields missing", "text", "article", "accepted"];

function row(capture: Capture): string[] {
  const { present, missing } = keyFields(capture);
  const url = (() => {
    try {
      const parsed = new URL(capture.address);
      return parsed.pathname + parsed.search;
    } catch {
      return capture.address;
    }
  })();
  return [
    cut(url, 56),
    capture.stored.detailsType ?? "-",
    present.join(",") || "-",
    missing.join(",") || "-",
    capture.stored.textLength.toLocaleString("en-US"),
    capture.read.article ? "yes" : "no",
    accepted(capture)
      .filter((reader) => reader !== "limits")
      .join(",") || "-",
  ];
}

const bySite = new Map<string, Capture[]>();
for (const { capture } of captures.sort((a, b) => a.folder.localeCompare(b.folder))) {
  const host = hostOf(capture.address);
  bySite.set(host, [...(bySite.get(host) ?? []), capture]);
}
const rows = [...bySite.values()].flatMap((list) => list.map(row));
const widths = headings.map((heading, column) => Math.max(heading.length, ...rows.map((cells) => cells[column]?.length ?? 0)));
const format = (cells: string[]) => cells.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join("  ").trimEnd();

console.log(`${captures.length} captures in ${dir}`);
for (const [host, list] of [...bySite].sort(([a], [b]) => a.localeCompare(b))) {
  console.log(`\n${host} (${list.length})`);
  console.log(format(headings));
  for (const capture of list) console.log(format(row(capture)));
}
