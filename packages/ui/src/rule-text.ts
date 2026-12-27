import type { BookmarkRow, ProposedChanges, RuleError, RuleOutcome } from "./source.ts";

const VALUE_LENGTH = 80;

function quoted(text: string): string {
  const chars = [...text];
  return `“${chars.length > VALUE_LENGTH ? `${chars.slice(0, VALUE_LENGTH - 1).join("")}…` : text}”`;
}

const list = (values: readonly string[]) => values.map(quoted).join(", ");
const paths = (collections: readonly string[][]) => collections.map((path) => path.join(" / ")).join(", ");

export function changePhrases(changes: ProposedChanges, before: BookmarkRow | null | undefined): string[] {
  if (changes.remove) return ["Removed"];
  const phrases: string[] = [];
  const replaced = (label: string, old: string | undefined, value: string) =>
    phrases.push(old === undefined ? `${label} set to ${quoted(value)}` : `${label}: ${old === "" ? "nothing" : quoted(old)} → ${value === "" ? "nothing" : quoted(value)}`);
  if (changes.title !== undefined) replaced("Title", before?.title, changes.title);
  if (changes.address !== undefined) replaced("Address", before?.address, changes.address);
  if (changes.notes !== undefined) replaced("Notes", before?.notes, changes.notes);
  if (changes.addTags?.length) phrases.push(`Tagged ${list(changes.addTags)}`);
  if (changes.removeTags?.length) phrases.push(`Untagged ${list(changes.removeTags)}`);
  if (changes.addCollections?.length) phrases.push(`Added to ${paths(changes.addCollections)}`);
  if (changes.removeCollections?.length) phrases.push(`Removed from ${paths(changes.removeCollections)}`);
  if (changes.archived !== undefined) phrases.push(changes.archived ? "Archived" : "Unarchived");
  if (changes.starred !== undefined) phrases.push(changes.starred ? "Starred" : "Unstarred");
  return phrases;
}

export function skipText(reason: NonNullable<Extract<RuleOutcome, { status: "ran" }>["skipped"]>, changes: ProposedChanges): string {
  if (reason === "removed") return "Skipped: the bookmark was removed";
  if (reason === "too-deep") return "Skipped: collections nest at most 32 deep";
  if (reason === "other-site") return "Skipped: automatic runs don't move an address to another site";
  return changes.address === undefined ? "Skipped: another bookmark has the new address" : `Skipped: another bookmark has ${changes.address}`;
}

export function errorText(error: RuleError): string {
  const where = error.line === undefined ? "" : error.column === undefined ? `Line ${error.line}: ` : `Line ${error.line}, column ${error.column}: `;
  return `${where}${error.kind === "invalid-result" ? `Invalid result: ${error.message}` : error.message}`;
}

export function moveText(moves: { from: string; to: string }): string {
  return `Moves to another site: ${moves.from} → ${moves.to}`;
}

export function movedText(count: number, tense: "present" | "past"): string {
  const number = new Intl.NumberFormat().format(count);
  if (tense === "past") return `${number} ${count === 1 ? "address" : "addresses"} moved to another site`;
  return `${number} ${count === 1 ? "address moves" : "addresses move"} to another site`;
}

export function changeChips(changes: ProposedChanges, before: BookmarkRow | null | undefined): { adds: string[]; removes: string[]; already: string[]; phrases: string[] } {
  if (changes.remove) return { adds: [], removes: [], already: [], phrases: ["Removed"] };
  const held = new Set(before?.tags ?? []);
  const adds = (changes.addTags ?? []).filter((tag) => !held.has(tag));
  const already = (changes.addTags ?? []).filter((tag) => held.has(tag));
  adds.push(...(changes.addCollections ?? []).map((path) => path.join("/")));
  const removes = [...(changes.removeTags ?? []), ...(changes.removeCollections ?? []).map((path) => path.join("/"))];
  const rest: ProposedChanges = { ...changes, addTags: [], removeTags: [], addCollections: [], removeCollections: [] };
  return { adds, removes, already, phrases: changePhrases(rest, before) };
}

export function errorPlace(error: RuleError): string {
  return error.line === undefined ? error.kind : `${error.kind} · line ${error.line}`;
}

export function errorMessage(error: RuleError): string {
  return error.kind === "invalid-result" ? `Invalid result: ${error.message}` : error.message;
}
