import type { Locator, Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, RULE_HOST, test } from "./fixtures.ts";
import { seedLibrary, type SeedBookmark, type WithStore } from "./library.ts";
import { choose, headline, onSwitch, pill } from "./rule-ui.ts";

const BOOKMARKS: SeedBookmark[] = [
  { address: "https://github.com/sveltejs/svelte", title: "Svelte", tags: ["web"], age: 6 },
  { address: "https://github.com/codemirror/dev/issues/1", title: "CodeMirror issue", age: 5 },
  { address: "https://github.com/settings/profile", title: "Settings", age: 4 },
  { address: "https://example.com/bread", title: "Sourdough bread", age: 3 },
];

const recipeCode = (id: string) => readFileSync(new URL(`../../../packages/rules/src/recipes/${id}.js`, import.meta.url), "utf8");
const item = (page: Page, label: string): Locator => page.getByRole("treeitem").filter({ has: page.locator(".label", { hasText: new RegExp(`^${label}$`) }) });
const nameField = (page: Page) => page.getByRole("textbox", { name: "Rule name" });
const results = (page: Page) => page.getByRole("region", { name: "Test results" });
const choices = (scope: Page | Locator) => scope.getByRole("list", { name: "Start from" }).getByRole("button");

interface StoredRule {
  id: string;
  name: string;
  code: string;
  permissions: string[];
  trigger: unknown;
  enabled: boolean;
}

function storedRules(withStore: WithStore): Promise<StoredRule[]> {
  return withStore(async (store) => (await store.db.rules.toArray()) as unknown as StoredRule[], null);
}

async function tagsByTitle(withStore: WithStore): Promise<Record<string, string[]>> {
  const rows = await withStore(async (store) => (await store.db.bookmarks.toArray()).map((row) => [row.title, row.tags] as const), null);
  return Object.fromEntries(rows.map(([title, tags]) => [title, [...tags].sort()]));
}

test("New rule offers a blank rule and every recipe, and a recipe becomes an ordinary rule, off, with its trigger, open in the editor", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openManager();
  await item(manager, "Rules").click();
  const newRule = manager.getByRole("button", { name: /^New( N)?$/ });
  await newRule.click();
  const dialog = manager.getByRole("dialog", { name: "New rule" });
  await expect(choices(dialog)).toHaveCount(13);
  await expect(choices(dialog).first()).toContainText("Blank rule");
  await expect(dialog.getByRole("button", { name: /^Tag by site/ })).toContainText("On save");
  await expect(dialog.getByRole("button", { name: /^Flag dead links/ })).toContainText("On demand · Needs network");
  await expect(dialog.getByRole("button", { name: /^Archive unread after 30 days/ })).toContainText("Daily · All");
  await expect(dialog).toContainText("Pick a recipe to get your own copy. It starts turned off, so you can test it first.");
  await manager.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(newRule).toBeFocused();
  expect(await storedRules(withStore)).toEqual([]);

  await newRule.click();
  await dialog.getByRole("button", { name: /^Resurface old bookmarks/ }).click();
  await expect(nameField(manager)).toBeFocused();
  await expect(nameField(manager)).toHaveValue("Resurface old bookmarks");
  await expect(manager).toHaveURL(/\?view=rules&rule=/);
  const id = new URL(manager.url()).searchParams.get("rule");
  expect(await storedRules(withStore)).toEqual([
    expect.objectContaining({ id, name: "Resurface old bookmarks", code: recipeCode("resurface"), permissions: [], trigger: { type: "schedule", everyMinutes: 7 * 24 * 60, view: { type: "all" } }, enabled: false }),
  ]);
  await expect(pill(manager, "Runs")).toHaveAccessibleName(/^Runs On a schedule/);
  await expect(pill(manager, "Repeats")).toHaveAccessibleName(/^Repeats Weekly/);
  await expect(onSwitch(manager)).not.toBeChecked();
  await expect(manager.getByRole("textbox", { name: "Rule code" })).toContainText("const ONE_IN = 50;");

  await manager.keyboard.press("Escape");
  await newRule.click();
  await dialog.getByRole("button", { name: /^Flag dead links/ }).click();
  await expect(nameField(manager)).toHaveValue("Flag dead links");
  await expect(pill(manager, "Network")).toHaveAccessibleName(/^Network Off/);
  await expect(pill(manager, "Runs")).toHaveAccessibleName(/^Runs On demand/);
  const rules = await storedRules(withStore);
  expect(rules.find((rule) => rule.name === "Flag dead links")).toMatchObject({ code: recipeCode("dead-links"), permissions: [], trigger: { type: "manual" }, enabled: false });
});

test("the empty Rules view offers the recipes, and a recipe tests and applies on the library", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openManager();
  await item(manager, "Rules").click();
  await expect(manager.getByRole("heading", { name: "No rules yet" })).toBeVisible();
  await expect(manager.getByText("Rules are small scripts that tag and organize your bookmarks. They can run when you save, on a schedule, or when you run them yourself.")).toBeVisible();
  await expect(choices(manager)).toHaveCount(13);
  await manager.getByRole("button", { name: /^Tag GitHub repositories/ }).click();
  await expect(nameField(manager)).toHaveValue("Tag GitHub repositories");
  await expect(pill(manager, "Runs")).toHaveAccessibleName(/^Runs On save/);
  await expect(onSwitch(manager)).not.toBeChecked();

  await manager.getByRole("button", { name: "Test", exact: true }).click();
  await expect(headline(manager)).toHaveText("2 would change");
  await expect(results(manager).locator(".facts")).toHaveText(/^4 checked · 2 unchanged · /);
  expect((await tagsByTitle(withStore)).Svelte).toEqual(["web"]);
  await manager.getByRole("button", { name: "Apply to 2" }).click();
  await expect(results(manager)).toContainText("Changed 2 bookmarks.");
  expect(await tagsByTitle(withStore)).toEqual({
    Svelte: ["github", "sveltejs/svelte", "web"],
    "CodeMirror issue": ["codemirror/dev", "github", "issue"],
    Settings: [],
    "Sourdough bread": [],
  });
});

test("Flag dead links tags a page that answers 404 once the rule's network access is on", async ({ openManager, withStore }) => {
  const hits: string[] = [];
  const server = createServer((request, response) => {
    hits.push(`${request.method} ${request.url}`);
    response.writeHead(request.url === "/gone" ? 404 : 200, { "content-type": "text/plain", "access-control-allow-origin": "*" }).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const origin = `http://${RULE_HOST}:${(server.address() as AddressInfo).port}`;
    await seedLibrary(withStore, { bookmarks: [{ address: `${origin}/gone`, title: "Gone" }, { address: `${origin}/here`, title: "Here", tags: ["dead-link"] }] });
    const manager = await openManager();
    await item(manager, "Rules").click();
    await manager.getByRole("button", { name: /^Flag dead links/ }).click();
    await manager.getByRole("button", { name: "Test", exact: true }).click();
    await expect(results(manager).locator(".same")).toHaveText("The rule failed on every bookmark. Line 20, column 22: fetch needs the network permission");
    expect(hits).toEqual([]);

    await choose(manager, "Network", "On");
    await expect.poll(async () => (await storedRules(withStore))[0]?.permissions).toEqual(["network"]);
    await manager.getByRole("button", { name: "Test", exact: true }).click();
    await expect(headline(manager)).toHaveText("2 would change");
    await manager.getByRole("button", { name: "Apply to 2" }).click();
    await expect(results(manager)).toContainText("Changed 2 bookmarks.");
    expect(await tagsByTitle(withStore)).toEqual({ Gone: ["dead-link"], Here: [] });
    expect(hits.filter((hit) => hit.startsWith("HEAD")).sort()).toEqual(["HEAD /gone", "HEAD /gone", "HEAD /here", "HEAD /here"]);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("rules made from recipes export with their triggers and import off and without network through Settings' Import and export", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openManager();
  await item(manager, "Rules").click();
  await manager.getByRole("button", { name: /^Archive unread after 30 days/ }).click();
  await expect(nameField(manager)).toHaveValue("Archive unread after 30 days");
  await onSwitch(manager).check();
  await expect(manager.getByText("Runs daily on All.")).toBeVisible();
  await manager.keyboard.press("Escape");
  await manager.getByRole("button", { name: /^New( N)?$/ }).click();
  await manager.getByRole("dialog", { name: "New rule" }).getByRole("button", { name: /^Flag dead links/ }).click();
  await expect(nameField(manager)).toHaveValue("Flag dead links");
  await choose(manager, "Network", "On");
  const made = async () =>
    (await storedRules(withStore))
      .filter((rule) => !(rule as unknown as { deleted: boolean }).deleted)
      .map(({ name, code, permissions, trigger, enabled }) => ({ name, code, permissions, trigger, enabled }))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
  const archive = { name: "Archive unread after 30 days", code: recipeCode("archive-unread"), trigger: { type: "schedule", everyMinutes: 24 * 60, view: { type: "all" } } };
  const dead = { name: "Flag dead links", code: recipeCode("dead-links"), trigger: { type: "manual" } };
  await expect.poll(made).toEqual([
    { ...archive, permissions: [], enabled: true },
    { ...dead, permissions: ["network"], enabled: false },
  ]);

  await manager.getByRole("treeitem", { name: "Settings" }).click();
  await manager.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Import and export" }).click();
  await expect(manager).toHaveURL(/\?view=settings&section=import-export$/);
  const download = manager.waitForEvent("download");
  await manager.getByRole("button", { name: "JSON", exact: true }).click();
  const exported = JSON.parse(readFileSync(await (await download).path(), "utf8")) as { rules: unknown[] };
  expect(exported.rules).toEqual(
    expect.arrayContaining([expect.objectContaining({ ...archive, enabled: true, permissions: [] }), expect.objectContaining({ ...dead, enabled: false, permissions: ["network"] })]),
  );

  await withStore(async (store) => {
    const live = (await store.db.rules.toArray()).filter((rule) => !rule.deleted);
    await store.apply(live.map((rule) => ({ kind: "rule" as const, type: "delete" as const, id: rule.id })), { actor: { type: "user" } });
  }, null);
  await expect.poll(made).toEqual([]);
  const chooser = manager.waitForEvent("filechooser");
  await manager.getByRole("button", { name: "Choose a file" }).click();
  await (await chooser).setFiles({ name: "bkmrk.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(exported)) });
  await expect(manager.getByText("Imported rules start turned off, without network access. They won't run on their own until you turn them on.")).toBeVisible();
  await manager.getByRole("button", { name: /^Import/ }).last().click();
  await expect.poll(made).toEqual([
    { ...archive, permissions: [], enabled: false },
    { ...dead, permissions: [], enabled: false },
  ]);

  await item(manager, "Rules").click();
  await expect(manager.getByRole("button", { name: /^New( N)?$/ })).toBeVisible();
});
