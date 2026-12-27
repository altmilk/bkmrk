import { normalizeField, normalizeName, offeredInterval, RULE_PERMISSIONS, type RulePermission, type Trigger } from "@bkmrk/core";
import { DEFAULT_LIMITS, RULE_API_VERSION } from "./contract.ts";

export const RULE_FILE_FORMAT = "bkmrk-rule";

/**
 * The version of the rule file format, which other people's files depend on.
 * `rule-file.test.ts` pins it, and `apps/docs/src/content/docs/rules/files.md`
 * describes it. A reader ignores fields it doesn't know, so a new field that
 * a reader may ignore keeps the version; anything else, such as a new trigger
 * or permission, needs a new one, written only for the rules that use it.
 */
export const RULE_FILE_VERSION = 1;

/** The largest file `readRuleFile`'s callers read, in bytes: the longest code with every character escaped fits. */
export const RULE_FILE_BYTES = 1024 * 1024;

export const DESCRIPTION_LENGTH = 500;

/** The views every library has. A schedule on another view names none in a file, since a tag, collection, or saved search is the author's own. */
const COMMON_VIEWS = ["all", "starred", "unfiled", "archived"] as const;
type CommonView = { type: (typeof COMMON_VIEWS)[number] };

/** When a rule file suggests its rule runs. A schedule without `view` leaves the bookmarks to the person who adds the rule. */
export type FileTrigger = Exclude<Trigger, { type: "schedule" }> | { type: "schedule"; everyMinutes: number; view?: CommonView };

export interface RuleFile {
  name: string;
  description: string;
  api: number;
  trigger: FileTrigger;
  /** The permissions the rule asks for, which adding it doesn't grant. */
  permissions: RulePermission[];
  code: string;
}

export class RuleFileError extends Error {
  override name = "RuleFileError";
}

const TOO_LONG = `The rule's code is longer than ${DEFAULT_LIMITS.sourceLength.toLocaleString("en-US")} characters, the most a rule can run.`;

/** The direction controls, which make text read as something else. */
const DIRECTION = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

/** Text with each unpaired surrogate, which bkmrk stores nowhere, replaced. */
const wellFormed = (text: string) => text.replace(/\p{Surrogate}/gu, "\uFFFD");

const oneLine = (text: string) => wellFormed(text).replace(DIRECTION, "").replace(/[\s\p{Cc}]+/gu, " ").trim();

function commonView(view: unknown): CommonView | undefined {
  const type = isObject(view) ? COMMON_VIEWS.find((common) => common === view.type) : undefined;
  return type === undefined ? undefined : { type };
}

/**
 * Writes a rule as a file, without its id, whether it is on, its runs, or a
 * view of the user's own that its schedule names. Throws `RuleFileError` for
 * a rule or description a file can't hold.
 */
export function writeRuleFile(rule: { name: string; code: string; trigger: Trigger; permissions: readonly string[] }, description: string): string {
  if (rule.code.trim() === "") throw new RuleFileError("The rule has no code.");
  if (rule.code.length > DEFAULT_LIMITS.sourceLength) throw new RuleFileError(TOO_LONG);
  const name = oneLine(rule.name);
  if (name === "") throw new RuleFileError("The rule needs a name.");
  const about = oneLine(description);
  if (about.length > DESCRIPTION_LENGTH) throw new RuleFileError(`A description is at most ${DESCRIPTION_LENGTH} characters.`);
  const { trigger } = rule;
  const view = trigger.type === "schedule" ? commonView(trigger.view) : undefined;
  const document = {
    format: RULE_FILE_FORMAT,
    version: RULE_FILE_VERSION,
    name,
    description: about,
    api: RULE_API_VERSION,
    trigger: trigger.type === "schedule" ? { type: trigger.type, everyMinutes: offeredInterval(trigger.everyMinutes), ...(view && { view }) } : { type: trigger.type },
    permissions: RULE_PERMISSIONS.filter((permission) => rule.permissions.includes(permission)),
    code: rule.code,
  };
  return `${JSON.stringify(document, null, 2)}\n`;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const invalid = (what: string) => new RuleFileError(`The rule file's ${what} isn't valid.`);

/** Reads a rule file, which anyone may have written. Throws `RuleFileError` for one that isn't valid. */
export function readRuleFile(source: string): RuleFile {
  let document: unknown;
  try {
    document = JSON.parse(source.replace(/^\uFEFF/, ""));
  } catch {
    throw new RuleFileError("This isn't a bkmrk rule file.");
  }
  if (isObject(document) && document.format === "bkmrk") throw new RuleFileError("This is a bkmrk export, not a rule file. Import it in Settings, under Import and export.");
  if (!isObject(document) || document.format !== RULE_FILE_FORMAT) throw new RuleFileError("This isn't a bkmrk rule file.");
  const { version, api, code, description = "", permissions = [] } = document;
  if (!isVersion(version)) throw invalid("version");
  if (version > RULE_FILE_VERSION) throw new RuleFileError("This rule needs a newer version of bkmrk.");
  if (!isVersion(api)) throw invalid("API version");
  if (typeof code !== "string" || code.trim() === "") throw invalid("code");
  if (code.length > DEFAULT_LIMITS.sourceLength) throw new RuleFileError(TOO_LONG);
  if (typeof description !== "string") throw invalid("description");
  const about = oneLine(description);
  if (about.length > DESCRIPTION_LENGTH) throw invalid("description");
  if (!Array.isArray(permissions) || !permissions.every((item) => RULE_PERMISSIONS.includes(item as RulePermission))) throw invalid("list of permissions");
  return {
    name: readName(document.name),
    description: about,
    api,
    trigger: readTrigger(document.trigger),
    permissions: [...new Set(permissions as RulePermission[])],
    code: wellFormed(code),
  };
}

const isVersion = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1;

function readName(value: unknown): string {
  if (typeof value !== "string") throw invalid("name");
  try {
    return normalizeName(oneLine(value));
  } catch {
    throw invalid("name");
  }
}

/** Reads the suggested trigger, on demand without one; an interval the schedule choices lack becomes the next longer one. */
function readTrigger(value: unknown): FileTrigger {
  if (value === undefined) return { type: "manual" };
  if (!isObject(value)) throw invalid("trigger");
  const view = commonView(value.view);
  if (value.type === "schedule" && value.view !== undefined && view === undefined) throw invalid("trigger");
  try {
    const { type, everyMinutes } = value;
    const checked = normalizeField("rule", "trigger", type === "schedule" ? { type, everyMinutes, view: { type: "all" } } : { type });
    if (checked.type !== "schedule") return checked;
    return { type: "schedule", everyMinutes: offeredInterval(checked.everyMinutes), ...(view && { view }) };
  } catch {
    throw invalid("trigger");
  }
}
