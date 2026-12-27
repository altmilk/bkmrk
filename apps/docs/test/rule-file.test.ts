import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { readRuleFile } from "../../../packages/rules/src/rule-file.ts";
import { REPO_ROOT } from "../scripts/sources.ts";

test("the rule files page's example reads as a rule file and names every field", () => {
  const page = readFileSync(path.join(REPO_ROOT, "apps/docs/src/content/docs/rules/files.md"), "utf8");
  const example = /```json\n([\s\S]*?)```/.exec(page)?.[1] ?? "";
  expect(readRuleFile(example)).toMatchObject({ name: "Tag GitHub repositories", trigger: { type: "save" }, permissions: [] });
  const fields = [...page.matchAll(/^\| `(\w+)` \| (?:Yes|No) \|/gm)].map((match) => match[1]);
  expect(fields).toEqual(Object.keys(JSON.parse(example) as object));
});
