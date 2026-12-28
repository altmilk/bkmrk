// Reads the rules in `gallery/`, one folder per rule, and refuses a folder that
// doesn't follow `gallery/README.md`, with an error that names the file and field.
import type { BookmarkView, ProposedChanges } from "@bkmrk/rules";
import { DESCRIPTION_LENGTH, type FileTrigger, readRuleFile, writeRuleFile } from "@bkmrk/rules/rule-file";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { normalizeAddress } from "../../../packages/core/src/address.ts";
import { prepareDetails } from "../../../packages/core/src/details.ts";
import { kindsOf } from "../../../packages/core/src/kinds.ts";
import { REPO_ROOT } from "./sources.ts";

export const GALLERY_DIR = path.join(REPO_ROOT, "gallery");

/** What a rule does, in the gallery's order, with the heading its rules go under. */
export const CATEGORIES = {
  tag: "Tag bookmarks",
  file: "File into collections",
  tidy: "Clean up titles and addresses",
  upkeep: "Keep the library in order",
  lookup: "Look things up on other sites",
} as const;

export type Category = keyof typeof CATEGORIES;

export interface StubbedResponse {
  status: number;
  headers: [string, string][];
  body: string;
}

export interface Example {
  name: string;
  /** The bookmark as the rule receives it at the time `now`. */
  view(now: number): BookmarkView;
  /** The answer to each address the rule requests. */
  responses: Map<string, StubbedResponse>;
  changes: ProposedChanges;
}

export interface GalleryRule {
  slug: string;
  name: string;
  description: string;
  notes: string | undefined;
  trigger: FileTrigger;
  permissions: "network"[];
  category: Category;
  author: string | undefined;
  code: string;
  /** The hosts the code names: the ones it sends requests to, and any others. */
  hosts: { requested: string[]; other: string[] };
  examples: Example[];
}

export class GalleryError extends Error {
  override name = "GalleryError";
}

type Json = Record<string, unknown>;

/** Characters that hide or reorder what a reader sees: controls, line separators, direction controls, and unpaired surrogates. */
const HIDDEN = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}\p{Bidi_Control}]/u;

const INTERVALS = [60, 360, 1440, 10080];
const VIEWS = ["all", "starred", "unfiled", "archived"];
const CHANGE_FIELDS = ["addTags", "removeTags", "title", "notes", "address", "archived", "starred", "addCollections", "removeCollections"];
const DAY = 24 * 60 * 60 * 1000;

/** Checks one file's values. Every error starts with the file and the field. */
class Checker {
  readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  fail(problem: string): never {
    throw new GalleryError(`${this.file}: ${problem}`);
  }

  object(value: unknown, where: string, fields: readonly string[]): Json {
    if (typeof value !== "object" || value === null || Array.isArray(value)) this.fail(`${where} must be an object`);
    const unknown = Object.keys(value).find((key) => !fields.includes(key));
    if (unknown !== undefined) this.fail(`${where} has an unknown field "${unknown}"; it can have ${fields.join(", ")}`);
    return value as Json;
  }

  text(value: unknown, where: string, max = Infinity): string {
    if (typeof value !== "string") this.fail(`${where} must be text`);
    if (value.length > max) this.fail(`${where} is ${value.length} characters long, and ${max} is the most`);
    return value;
  }

  line(value: unknown, where: string, max?: number): string {
    const text = this.text(value, where, max);
    if (text === "" || text !== text.trim() || /[\r\n]/.test(text)) this.fail(`${where} must be one line of text without spaces around it`);
    if (HIDDEN.test(text)) this.fail(`${where} holds a control character or one that changes the direction of text; take it out`);
    return text;
  }

  choice<T extends string | number>(value: unknown, where: string, choices: readonly T[]): T {
    if (!choices.includes(value as T)) this.fail(`${where} must be one of ${choices.map((choice) => JSON.stringify(choice)).join(", ")}`);
    return value as T;
  }

  texts(value: unknown, where: string): string[] {
    if (!Array.isArray(value)) this.fail(`${where} must be a list of texts`);
    return value.map((item, i) => this.text(item, `${where}[${i}]`));
  }

  flag(value: unknown, where: string): boolean {
    if (typeof value !== "boolean") this.fail(`${where} must be true or false`);
    return value;
  }
}

function readJson(file: Checker, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    return file.fail(`it isn't valid JSON: ${(error as Error).message}`);
  }
}

function readTrigger(file: Checker, value: unknown): FileTrigger {
  const { type } = file.object(value, "trigger", ["type", "everyMinutes", "view"]);
  if (type !== "schedule") {
    file.object(value, "trigger", ["type"]);
    return { type: file.choice(type, "trigger.type", ["manual", "save", "schedule"]) as "manual" | "save" };
  }
  const { everyMinutes, view } = value as Json;
  const minutes = file.choice(everyMinutes, "trigger.everyMinutes", INTERVALS);
  const on = file.choice(file.object(view, "trigger.view", ["type"])["type"], "trigger.view.type", VIEWS);
  return { type, everyMinutes: minutes, view: { type: on as "all" } };
}

const BOOKMARK_FIELDS = ["address", "title", "notes", "tags", "collections", "text", "archived", "starred", "savedAt", "savedDaysAgo", "details", "suggestedTags", "link"];

function readBookmark(file: Checker, where: string, value: unknown): (now: number) => BookmarkView {
  const raw = file.object(value, where, BOOKMARK_FIELDS);
  const address = file.text(raw["address"], `${where}.address`);
  const normal = normalizeAddress(address);
  if (normal === undefined) file.fail(`${where}.address must be an http or https address`);
  if (normal !== address) file.fail(`${where}.address must be written as bkmrk stores it: ${normal}`);
  const url = new URL(address);
  const optional = <T>(field: string, read: (value: unknown, where: string) => T, otherwise: T): T => (raw[field] === undefined ? otherwise : read(raw[field], `${where}.${field}`));
  const tags = optional("tags", (list, at) => file.texts(list, at), []);
  const odd = tags.find((tag) => tag !== tag.trim().toLowerCase() || tag === "");
  if (odd !== undefined) file.fail(`${where}.tags holds "${odd}"; bkmrk stores tags in lowercase`);
  const collections = optional("collections", (list, at) => (Array.isArray(list) ? list.map((names, i) => file.texts(names, `${at}[${i}]`)) : file.fail(`${at} must be a list of paths, such as [["Reading", "Later"]]`)), []);
  const details = optional(
    "details",
    (given, at) => {
      const prepared = prepareDetails(given);
      if (prepared === undefined) file.fail(`${at} isn't a set of details bkmrk stores; docs/RULE-API.md lists each type's fields and the ones it always has`);
      for (const [key, item] of Object.entries(given as Json)) {
        if (JSON.stringify((prepared as unknown as Json)[key]) !== JSON.stringify(item)) file.fail(`${at}.${key} isn't a value bkmrk stores for ${prepared.type} details`);
      }
      return prepared;
    },
    null,
  );
  if (raw["savedAt"] !== undefined && raw["savedDaysAgo"] !== undefined) file.fail(`${where} can have savedAt or savedDaysAgo, not both`);
  const savedAt = optional("savedAt", (day, at) => (/^\d{4}-\d{2}-\d{2}$/.test(file.text(day, at)) && !Number.isNaN(Date.parse(day as string)) ? Date.parse(day as string) : file.fail(`${at} must be a day, such as "2026-01-31"`)), Date.UTC(2026, 0, 1));
  const daysAgo = optional("savedDaysAgo", (days, at) => (typeof days === "number" && days >= 0 ? days : file.fail(`${at} must be a number of days`)), undefined);
  const view: BookmarkView = {
    id: "0192f3a0-0000-7000-8000-000000000001",
    ...addressFields(url),
    title: optional("title", (title, at) => file.text(title, at), "Example"),
    notes: optional("notes", (notes, at) => file.text(notes, at), ""),
    tags: [...tags].sort(),
    collections,
    text: optional("text", (text, at) => file.text(text, at), ""),
    archived: optional("archived", (flag, at) => file.flag(flag, at), false),
    starred: optional("starred", (flag, at) => file.flag(flag, at), false),
    savedAt,
    changedAt: savedAt,
    type: details?.type ?? null,
    kinds: kindsOf(details?.type ?? null),
    details,
    suggestedTags: optional("suggestedTags", (list, at) => (Array.isArray(list) ? (list as BookmarkView["suggestedTags"]) : file.fail(`${at} must be a list`)), []),
    link: optional("link", (link, at) => file.object(link, at, ["status", "checkedAt", "finalAddress"]) as unknown as BookmarkView["link"], null),
  };
  return (now) => (daysAgo === undefined ? view : { ...view, savedAt: now - daysAgo * DAY, changedAt: now - daysAgo * DAY });
}

export function addressFields(url: URL): Pick<BookmarkView, "address" | "origin" | "protocol" | "host" | "hostname" | "port" | "pathname" | "search" | "hash" | "params"> {
  const { href, origin, protocol, host, hostname, port, pathname, search, hash } = url;
  return { address: href, origin, protocol, host, hostname, port, pathname, search, hash, params: [...url.searchParams] };
}

function readResponses(file: Checker, where: string, value: unknown): Map<string, StubbedResponse> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) file.fail(`${where} must be an object with an answer for each address`);
  return new Map(
    Object.entries(value).map(([address, answer]) => {
      const at = `${where}["${address}"]`;
      if (!/^https?:\/\//.test(address)) file.fail(`${at} must be named by an http or https address`);
      const { status = 200, headers = {}, body = "" } = file.object(answer, at, ["status", "headers", "body"]);
      if (!Number.isInteger(status) || (status as number) < 200 || (status as number) > 599) file.fail(`${at}.status must be a status such as 200 or 404`);
      if (typeof headers !== "object" || headers === null || Array.isArray(headers)) file.fail(`${at}.headers must be an object`);
      return [
        address,
        {
          status: status as number,
          headers: Object.entries(headers).map(([name, header]) => [name.toLowerCase(), file.text(header, `${at}.headers.${name}`)]),
          body: typeof body === "string" ? body : JSON.stringify(body),
        },
      ];
    }),
  );
}

function readExamples(file: Checker, value: unknown, network: boolean): Example[] {
  if (!Array.isArray(value)) file.fail("it must be a list of examples");
  const examples = value.map((item: unknown, i): Example => {
    const where = `example ${i + 1}`;
    const raw = file.object(item, where, ["name", "bookmark", "responses", "changes"]);
    const name = file.line(raw["name"], `${where}: name`);
    if (raw["responses"] !== undefined && !network) file.fail(`${where} has responses, but rule.json doesn't ask for the "network" permission`);
    if (raw["changes"] === undefined) file.fail(`${where} needs changes; write {} when the rule leaves the bookmark alone`);
    return {
      name,
      view: readBookmark(file, `${where}: bookmark`, raw["bookmark"]),
      responses: raw["responses"] === undefined ? new Map() : readResponses(file, `${where}: responses`, raw["responses"]),
      changes: file.object(raw["changes"], `${where}: changes`, CHANGE_FIELDS) as ProposedChanges,
    };
  });
  const changing = examples.filter((example) => Object.keys(example.changes).length > 0).length;
  if (changing === 0) file.fail("it needs an example the rule changes");
  if (changing === examples.length) file.fail('it needs an example the rule leaves alone, with "changes": {}');
  if (network && !examples.some((example) => example.responses.size > 0)) file.fail("a rule with network access needs an example with responses");
  return examples;
}

/** An http or https address the code writes out, up to the end of its host. */
const WRITTEN_ADDRESS = /https?:(?:\/\/([^\s"'`/\\?#]*))?/gi;

/**
 * The hosts a rule's code names, `requested` by a `fetch` and `other`. Refuses
 * code whose hosts this check can't read, and code that removes bookmarks. It
 * reads the text only, so it catches mistakes and not a rule that hides what it
 * does; a reviewer reads the code for that.
 */
function readHosts(file: Checker, code: string, network: boolean): { requested: string[]; other: string[] } {
  if (/\bremove["'`]?\]?\s*[:=,}]/.test(code)) file.fail("a gallery rule can't remove bookmarks; take out `remove`");
  if (!network) {
    if (/\bfetch\b/.test(code)) file.fail('the code names fetch, so permissions in rule.json must be ["network"]');
    return { requested: [], other: [] };
  }
  const requests = [...code.matchAll(/\bfetch\b(\(\s*["'`]https:\/\/((?:[a-z0-9-]+\.)+[a-z]{2,})\/)?/g)];
  if (requests.length === 0) file.fail("the code has no fetch, so permissions in rule.json must be []");
  if (requests.some((request) => request[2] === undefined)) file.fail('write every fetch as fetch("https://host.name/...") with the host written out, and don\'t use the word fetch elsewhere, so that the gallery can name the host');
  const requested = new Set(requests.map((request) => request[2] as string));
  const other = new Set<string>();
  for (const [address, host = ""] of code.matchAll(WRITTEN_ADDRESS)) {
    if (!/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(host)) file.fail(`the code holds "${address}" without a whole host name after it; write out the host, so that the gallery can name it`);
    if (!requested.has(host)) other.add(host);
  }
  return { requested: [...requested].sort(), other: [...other].sort() };
}

const FILES = ["examples.json", "rule.js", "rule.json"];

export function readGalleryRule(folder: string): GalleryRule {
  const slug = path.basename(folder);
  const folderName = `gallery/${slug}`;
  if (!lstatSync(folder).isDirectory()) throw new GalleryError(`${folderName}: it must be a folder, not a link or a file`);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) throw new GalleryError(`${folderName}: name the folder with lowercase letters, digits, and single hyphens`);
  const found = readdirSync(folder);
  const missing = FILES.find((file) => !found.includes(file));
  if (missing !== undefined) throw new GalleryError(`${folderName}: ${missing} is missing`);
  const extra = found.find((file) => !FILES.includes(file));
  if (extra !== undefined) throw new GalleryError(`${folderName}: it can hold only ${FILES.join(", ")}, not ${extra}`);
  const linked = FILES.find((file) => !lstatSync(path.join(folder, file)).isFile());
  if (linked !== undefined) throw new GalleryError(`${folderName}: ${linked} must be a regular file, not a link or a folder`);
  const read = (file: string) => readFileSync(path.join(folder, file), "utf8").replace(/\r\n/g, "\n");

  const about = new Checker(`${folderName}/rule.json`);
  const raw = about.object(readJson(about, read("rule.json")), "it", ["name", "description", "notes", "trigger", "permissions", "category", "author"]);
  const permissions = about.texts(raw["permissions"], "permissions").map((permission) => about.choice(permission, "permissions", ["network"] as const));
  const author = raw["author"] === undefined ? undefined : about.line(raw["author"], "author");
  if (author !== undefined && !/^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i.test(author)) about.fail("author must be a GitHub user name, without the @");
  const rule = {
    slug,
    name: about.line(raw["name"], "name", 200),
    description: about.line(raw["description"], "description", DESCRIPTION_LENGTH),
    notes: raw["notes"] === undefined ? undefined : about.line(raw["notes"], "notes"),
    trigger: readTrigger(about, raw["trigger"]),
    permissions,
    category: about.choice(raw["category"], "category", Object.keys(CATEGORIES) as Category[]),
    author,
    code: read("rule.js"),
  };
  try {
    readRuleFile(ruleFile(rule));
  } catch (error) {
    throw new GalleryError(`${folderName}: ${(error as Error).message}`, { cause: error });
  }
  const code = new Checker(`${folderName}/rule.js`);
  if (HIDDEN.test(rule.code.replace(/[\n\t]/g, ""))) code.fail("the code holds a control character or one that changes the direction of text; write it as an escape, such as \\u202e");
  const network = permissions.length > 0;
  const hosts = readHosts(code, rule.code, network);
  const examplesFile = new Checker(`${folderName}/examples.json`);
  const examples = readExamples(examplesFile, readJson(examplesFile, read("examples.json")), network);
  const answered = new Set(examples.flatMap((example) => [...example.responses.keys()].map((address) => new URL(address).hostname)));
  const changed = examples.map((example) => JSON.stringify(example.changes)).join("\n");
  const unused = hosts.requested.find((host) => !answered.has(host)) ?? hosts.other.find((host) => !changed.includes(`//${host}/`));
  if (unused !== undefined) examplesFile.fail(`no example uses ${unused}, which the code names; add one with a response from it or a change that holds it`);
  const unnamed = [...answered].find((host) => !hosts.requested.includes(host));
  if (unnamed !== undefined) examplesFile.fail(`an example has a response from ${unnamed}, which the code doesn't request`);
  return { ...rule, hosts, examples };
}

export function readGallery(dir = GALLERY_DIR): GalleryRule[] {
  if (!lstatSync(dir).isDirectory()) throw new GalleryError("gallery: it must be a folder, not a link or a file");
  const names = readdirSync(dir).sort();
  if (names.includes("README.md") && !lstatSync(path.join(dir, "README.md")).isFile()) throw new GalleryError("gallery/README.md: it must be a regular file, not a link or a folder");
  return names.filter((name) => name !== "README.md").map((name) => readGalleryRule(path.join(dir, name)));
}

export function ruleFile(rule: { name: string; description: string; code: string; trigger: FileTrigger; permissions: readonly string[] }): string {
  const { trigger } = rule;
  return writeRuleFile({ ...rule, trigger: trigger.type === "schedule" ? { ...trigger, view: trigger.view ?? { type: "all" } } : trigger }, rule.description);
}
