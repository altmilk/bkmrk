// The repository text each hand-written page of bkmrk.dev restates. Each pin
// holds the SHA-256 of that text as the page was last checked against it;
// `test/pins.test.ts` fails when the text changes, and `pin.ts` records the
// new hash once the page agrees with it again.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { GENERATED } from "./pages.ts";
import { REPO_ROOT } from "./sources.ts";

export interface Pin {
  source: string;
  /** A heading of the source (`##` or deeper, without the hashes); the pin covers it down to the next heading of its level or above. */
  section?: string;
  /** The start of one paragraph or list item, inside `section` when given; the pin covers that block alone. */
  block?: string;
  sha256: string;
}

export const PINS_FILE = path.resolve(import.meta.dirname, "../pins.json");
export const CONTENT_DIR = path.resolve(import.meta.dirname, "../src/content/docs");

export function readPins(): Record<string, Pin[]> {
  return JSON.parse(readFileSync(PINS_FILE, "utf8")) as Record<string, Pin[]>;
}

export function handWrittenPages(): string[] {
  const generated = new Set(GENERATED.map((page) => page.file));
  return readdirSync(CONTENT_DIR, { recursive: true, encoding: "utf8" })
    .map((file) => file.split(path.sep).join("/"))
    .filter((file) => /\.mdx?$/.test(file) && !generated.has(file))
    .sort();
}

function sectionText(lines: string[], heading: string, source: string): string[] {
  const start = lines.findIndex((line) => /^#{2,6} /.test(line) && line.replace(/^#+ /, "") === heading);
  if (start < 0) throw new Error(`${source} has no heading "${heading}"`);
  const level = (lines[start] as string).indexOf(" ");
  let end = start + 1;
  while (end < lines.length) {
    const match = /^(#+) /.exec(lines[end] as string);
    if (match !== null && (match[1] as string).length <= level) break;
    end++;
  }
  return lines.slice(start, end);
}

function blockText(lines: string[], start: string, source: string): string[] {
  const first = lines.findIndex((line) => line.replace(/^- /, "").startsWith(start));
  if (first < 0) throw new Error(`${source} has no paragraph or list item that starts "${start}"`);
  let end = first + 1;
  while (end < lines.length && (lines[end] as string).trim() !== "" && !/^(- |#)/.test(lines[end] as string)) end++;
  return lines.slice(first, end);
}

export function pinnedText(pin: Omit<Pin, "sha256">): string {
  let lines = readFileSync(path.join(REPO_ROOT, pin.source), "utf8").replace(/\r\n/g, "\n").split("\n");
  if (pin.section !== undefined) lines = sectionText(lines, pin.section, pin.source);
  if (pin.block !== undefined) lines = blockText(lines, pin.block, pin.source);
  return lines.join("\n").trim();
}

export function pinHash(pin: Omit<Pin, "sha256">): string {
  return createHash("sha256").update(pinnedText(pin)).digest("hex");
}

export function describePin(pin: Omit<Pin, "sha256">): string {
  return [pin.source, pin.section && `"${pin.section}"`, pin.block && `the block "${pin.block}"`].filter(Boolean).join(", ");
}
