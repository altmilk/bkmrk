import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { QUERY_KEYS } from "../../../packages/core/src/query.ts";
import type { QuerySyntax } from "../../../packages/ui/src/source.ts";
import { keyList } from "../../../packages/ui/src/suggest.ts";
import { REPO_ROOT } from "../scripts/sources.ts";

test("the search syntax page's key table is the search field's key list, in its order, with its meanings and examples", () => {
  const page = readFileSync(path.join(REPO_ROOT, "docs/SEARCH-SYNTAX.md"), "utf8");
  const table = page.slice(page.indexOf("| Key | Matches | Example |")).split("\n\n")[0] ?? "";
  const rows = table
    .split("\n")
    .slice(2)
    .map((line) => line.split("|").slice(1, 4).map((cell) => cell.trim().replace(/^`|`$/g, "")));
  const syntax = { keys: QUERY_KEYS } as unknown as QuerySyntax;
  expect(rows).toEqual(keyList(syntax).map(({ key, meaning, example }) => [`${key}:`, meaning, example]));
});
