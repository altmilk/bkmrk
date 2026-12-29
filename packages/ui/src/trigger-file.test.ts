import { expect, test } from "vitest";
import { exportFacts, fileFacts } from "./trigger-text.ts";

const names = { collections: [], saved: [] };

test("the export says which view it leaves out", () => {
  expect(exportFacts({ trigger: { type: "schedule", everyMinutes: 60, view: { type: "tag", tag: "work" } }, permissions: [] }, names)).toContain("It doesn’t say that the rule runs on “work”.");
  expect(exportFacts({ trigger: { type: "schedule", everyMinutes: 60, view: { type: "starred" } }, permissions: [] }, names).join(" ")).not.toContain("leaves out");
});

test("adding a rule says when it runs, what it asks for, and that no view was named", () => {
  const file = { name: "x", description: "", code: "x", permissions: ["network"], newer: true };
  const facts = fileFacts({ ...file, trigger: { type: "schedule", everyMinutes: 1440 } });
  expect(facts[0]).toBe("Once you turn it on, it runs daily on All. The file doesn’t say which bookmarks it’s for, so choose them first.");
  expect(facts[1]).toMatch(/^It asks for network access/);
  expect(facts[2]).toMatch(/newer version/);
  expect(fileFacts({ ...file, permissions: [], newer: false, trigger: { type: "manual" } })).toEqual(["It runs only when you run it."]);
});
