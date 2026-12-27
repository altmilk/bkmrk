import { IMPORT_LIMITS, tooLarge, tooMany } from "./import-model.ts";

/**
 * Reads a time as export files write it, in milliseconds since the Unix epoch.
 * A number is in seconds, milliseconds, microseconds, or nanoseconds, told
 * apart by size: below 10^11 is seconds, which covers dates up to the year 5138.
 */
export function readTime(value: string | number | undefined): number | undefined {
  if (value === undefined) return undefined;
  const text = String(value).trim();
  if (text === "") return undefined;
  if (/^[-+]?\d+(\.\d+)?$/.test(text)) {
    const number = Number(text);
    if (!(number > 0)) return undefined;
    if (number < 1e11) return Math.round(number * 1000);
    if (number < 1e14) return Math.round(number);
    if (number < 1e17) return Math.round(number / 1000);
    // 8.64e15 ms is the latest time a `Date` holds.
    return number <= 8.64e21 ? Math.round(number / 1e6) : undefined;
  }
  // `Date.parse` reads many strings that aren't dates; a date has a four-digit year.
  if (!/\d{4}/.test(text)) return undefined;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

export function splitTags(value: string | undefined, separator: string | RegExp): string[] {
  if (value === undefined) return [];
  return [...new Set(value.split(separator).map((tag) => tag.trim()).filter((tag) => tag !== ""))];
}

export function readFlag(value: string | boolean | number | undefined): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value === 1;
  return value !== undefined && ["1", "true", "yes"].includes(value.trim().toLowerCase());
}

const JSON_VALUES = 64 * IMPORT_LIMITS.items;

/**
 * Throws before `JSON.parse` builds a file that holds more than an import
 * reads. Counts objects, arrays, and commas outside strings.
 */
export function checkJsonShape(text: string): void {
  const objects = IMPORT_LIMITS.items + IMPORT_LIMITS.folders + 2 * IMPORT_LIMITS.rules + 16;
  const arrays = 2 * IMPORT_LIMITS.items + 2 * IMPORT_LIMITS.rules + 16;
  let braces = 0;
  let brackets = 0;
  let commas = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x22) {
      for (let end = text.indexOf('"', i + 1); ; end = text.indexOf('"', end + 1)) {
        if (end === -1) return;
        let slashes = 0;
        while (text.charCodeAt(end - 1 - slashes) === 0x5c) slashes++;
        if (slashes % 2 === 0) {
          i = end;
          break;
        }
      }
    } else if (code === 0x7b) {
      if (++braces > objects) throw tooMany("items");
    } else if (code === 0x5b) {
      if (++brackets > arrays) throw tooLarge("content");
    } else if (code === 0x2c) {
      if (++commas > JSON_VALUES) throw tooLarge("content");
    }
  }
}
