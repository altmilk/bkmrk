import { RULE_PERMISSIONS, SCHEDULE_MINUTES } from "@bkmrk/core";
import { expect, test } from "vitest";
import { DEFAULT_LIMITS, RULE_API_VERSION } from "./contract.ts";
import { DESCRIPTION_LENGTH, readRuleFile, RULE_FILE_BYTES, RULE_FILE_VERSION, RuleFileError, writeRuleFile } from "./rule-file.ts";

const CODE = 'export default (bookmark) => {\n  if (bookmark.hostname === "example.com") return { addTags: ["news"] };\n};\n';
const RULE = { name: "Tag news", code: CODE, trigger: { type: "save" }, permissions: ["network"] } as const;

// Files people keep and publish hold version 1 as written here. If a change to the code breaks this test, write a new version and keep reading this one.
const VERSION_1 = `{
  "format": "bkmrk-rule",
  "version": 1,
  "name": "Tag news",
  "description": "Tags pages on example.com.",
  "api": 14,
  "trigger": {
    "type": "schedule",
    "everyMinutes": 1440,
    "view": {
      "type": "unfiled"
    }
  },
  "permissions": [
    "network"
  ],
  "code": "export default () => ({ addTags: [\\"news\\"] });\\n"
}
`;

const file = (set: Record<string, unknown> = {}) => JSON.stringify({ ...(JSON.parse(VERSION_1) as object), ...set });

test("version 1 files read as they were written", () => {
  expect(RULE_FILE_VERSION).toBe(1);
  expect(readRuleFile(VERSION_1)).toEqual({
    name: "Tag news",
    description: "Tags pages on example.com.",
    api: 14,
    trigger: { type: "schedule", everyMinutes: 1440, view: { type: "unfiled" } },
    permissions: ["network"],
    code: 'export default () => ({ addTags: ["news"] });\n',
  });
});

test("version 1 files are written field for field", () => {
  const written = writeRuleFile({ name: "Tag news", code: 'export default () => ({ addTags: ["news"] });\n', trigger: { type: "schedule", everyMinutes: 1440, view: { type: "unfiled" } }, permissions: ["network"] }, " Tags pages\non example.com. ");
  expect(written).toBe(VERSION_1.replace('"api": 14', `"api": ${RULE_API_VERSION}`));
});

test("version 1 holds every permission and interval bkmrk has; a new one needs a new version", () => {
  expect(RULE_PERMISSIONS).toEqual(["network"]);
  expect(SCHEDULE_MINUTES).toEqual([60, 360, 1440, 10080]);
});

test("a schedule on the user's own tag, collection, or saved search leaves the view out of the file", () => {
  const id = "0123456789abcdef";
  for (const view of [{ type: "tag", tag: "private-tag" }, { type: "collection", id }, { type: "saved", id }] as const) {
    const written = writeRuleFile({ ...RULE, trigger: { type: "schedule", everyMinutes: 60, view: view as never } }, "");
    expect(written).not.toMatch(/private-tag|0123456789abcdef|"view"/);
    expect(readRuleFile(written).trigger).toEqual({ type: "schedule", everyMinutes: 60 });
  }
});

test("only the name, code, and API version are required", () => {
  const least = JSON.stringify({ format: "bkmrk-rule", version: 1, name: "Least", api: 1, code: CODE });
  expect(readRuleFile(`\uFEFF${least}`)).toEqual({ name: "Least", description: "", api: 1, trigger: { type: "manual" }, permissions: [], code: CODE });
  expect(readRuleFile(file({ author: "someone", enabled: true }))).not.toHaveProperty("enabled");
});

test("an interval bkmrk doesn't offer becomes the next longer one", () => {
  expect(readRuleFile(file({ trigger: { type: "schedule", everyMinutes: 61 } })).trigger).toEqual({ type: "schedule", everyMinutes: 360 });
});

test("names and descriptions lose line breaks, control characters, and direction controls", () => {
  const read = readRuleFile(file({ name: "Safe\u202E elur\u0000\n rule", description: "One\u2066\n\ttwo\u0007" }));
  expect(read).toMatchObject({ name: "Safe elur rule", description: "One two" });
  expect(readRuleFile(file({ code: "a\uD800b" })).code).toBe("a\uFFFDb");
});

test.each([
  ["text", "export default () => {}", "This isn't a bkmrk rule file."],
  ["another JSON file", "[]", "This isn't a bkmrk rule file."],
  ["a full export", '{"format":"bkmrk","version":2}', /^This is a bkmrk export/],
  ["a later version", file({ version: 2, code: 5 }), "This rule needs a newer version of bkmrk."],
  ["a version that isn't a number", file({ version: "1" }), /version isn't valid/],
  ["no API version", file({ api: undefined }), /API version isn't valid/],
  ["no name", file({ name: " " }), /name isn't valid/],
  ["a name over 200 characters", file({ name: "x".repeat(201) }), /name isn't valid/],
  ["blank code", file({ code: "\n" }), /code isn't valid/],
  ["code over the limit", file({ code: "x".repeat(DEFAULT_LIMITS.sourceLength + 1) }), /longer than 100,000 characters/],
  ["a long description", file({ description: "x".repeat(DESCRIPTION_LENGTH + 1) }), /description isn't valid/],
  ["an unknown permission", file({ permissions: ["network", "files"] }), /permissions isn't valid/],
  ["an unknown trigger", file({ trigger: { type: "startup" } }), /trigger isn't valid/],
  ["no interval", file({ trigger: { type: "schedule" } }), /trigger isn't valid/],
  ["an interval of zero", file({ trigger: { type: "schedule", everyMinutes: 0 } }), /trigger isn't valid/],
  ["a view of the author's own", file({ trigger: { type: "schedule", everyMinutes: 60, view: { type: "tag", tag: "x" } } }), /trigger isn't valid/],
])("refuses %s", (_, source, message) => {
  expect(() => readRuleFile(source)).toThrow(RuleFileError);
  expect(() => readRuleFile(source)).toThrow(message);
});

test("a rule that can't run or a long description isn't written", () => {
  expect(() => writeRuleFile({ ...RULE, code: " " }, "")).toThrow("The rule has no code.");
  expect(() => writeRuleFile({ ...RULE, name: "\u200F" }, "")).toThrow("The rule needs a name.");
  expect(() => writeRuleFile({ ...RULE, code: "x".repeat(DEFAULT_LIMITS.sourceLength + 1) }, "")).toThrow(RuleFileError);
  expect(() => writeRuleFile(RULE, "x".repeat(DESCRIPTION_LENGTH + 1))).toThrow("A description is at most 500 characters.");
});

test("the longest rule fits the size a reader takes", () => {
  const written = writeRuleFile({ ...RULE, name: "\uFFFF".repeat(200), code: "\u0001".repeat(DEFAULT_LIMITS.sourceLength) }, "x".repeat(DESCRIPTION_LENGTH));
  expect(new TextEncoder().encode(written).length).toBeLessThan(RULE_FILE_BYTES);
});
