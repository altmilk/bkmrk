import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { expect, test } from "./fixtures.ts";
import { seedLibrary, type WithStore } from "./library.ts";
import { choose, headline, more, onSwitch, pill } from "./rule-ui.ts";

const BOOKMARKS = [
  { address: "https://example.com/bread", title: "Bread", tags: ["private-tag"], age: 2 },
  { address: "https://example.org/", title: "Other", age: 1 },
];
const CODE = 'export default (bookmark) => {\n  if (bookmark.hostname === "example.com") return { addTags: ["news"] };\n};\n';
const FILE = { format: "bkmrk-rule", version: 1, name: "Tag news", description: "Tags pages on example.com.", api: 14, trigger: { type: "save" }, permissions: ["network"], code: CODE };

const nameField = (page: Page) => page.getByRole("textbox", { name: "Rule name" });
const newRule = (page: Page) => page.getByRole("button", { name: /^New( N)?$/ });
const testButton = (page: Page) => page.getByRole("button", { name: "Test", exact: true });

const liveRules = (withStore: WithStore) =>
  withStore(async (store) => (await store.db.rules.toArray()).filter((rule) => !rule.deleted).map(({ name, code, trigger, permissions, enabled }) => ({ name, code, trigger, permissions: [...permissions], enabled })), null);

async function openRules(page: Page) {
  await page.getByRole("treeitem").filter({ has: page.locator(".label", { hasText: /^Rules$/ }) }).click();
}

async function openFile(page: Page, content: unknown) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Open a rule file" }).click();
  await (await chooser).setFiles({ name: "any.json", mimeType: "application/json", buffer: Buffer.from(typeof content === "string" ? content : JSON.stringify(content)) });
}

test("a rule exports as a file without the user's own view, and the file adds it back off, without network access, on Test", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  await withStore(async (store, code) => {
    await store.apply(
      [{ kind: "rule", type: "create", id: store.newId(), set: { name: "Tag: news", code, trigger: { type: "schedule", everyMinutes: 1440, view: { type: "tag", tag: "private-tag" } }, enabled: true }, add: { permissions: ["network"] } }],
      { actor: { type: "user" } },
    );
  }, CODE);
  const manager = await openManager();
  await openRules(manager);
  await manager.getByRole("button", { name: "More for Tag: news" }).click();
  await manager.getByRole("menuitem", { name: "Export" }).click();
  const dialog = manager.getByRole("dialog", { name: "Export “Tag: news”" });
  await expect(dialog).toContainText("It doesn’t say that the rule runs on “private-tag”.");
  await expect(dialog).toContainText("Check the code for anything private, such as an API key.");
  await dialog.getByRole("textbox", { name: "What it does (optional)" }).fill("Tags pages on example.com.");
  const downloading = manager.waitForEvent("download");
  await dialog.getByRole("button", { name: "Download" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("Tag news.bkmrk-rule.json");
  const text = readFileSync(await download.path(), "utf8");
  expect(JSON.parse(text)).toEqual({ ...FILE, name: "Tag: news", trigger: { type: "schedule", everyMinutes: 1440 } });
  expect(text).not.toContain("private-tag");
  await expect(dialog).toHaveCount(0);

  await newRule(manager).click();
  await openFile(manager, text);
  const add = manager.getByRole("dialog", { name: "Add “Tag: news”?" });
  await expect(add).toContainText("Tags pages on example.com.");
  await expect(add).toContainText("it runs daily on All. The file doesn’t say which bookmarks it’s for");
  await expect(add).toContainText("It asks for network access");
  expect(await liveRules(withStore)).toHaveLength(1);
  await add.getByRole("button", { name: "Add rule" }).click();
  await expect(nameField(manager)).toHaveValue("Tag: news");
  await expect(testButton(manager)).toBeFocused();
  await expect(onSwitch(manager)).not.toBeChecked();
  await expect(pill(manager, "Network")).toHaveAccessibleName(/^Network Off/);
  const rules = await liveRules(withStore);
  expect(rules).toHaveLength(2);
  expect(rules).toContainEqual({ name: "Tag: news", code: CODE, trigger: { type: "schedule", everyMinutes: 1440, view: { type: "all" } }, permissions: [], enabled: false });
  await testButton(manager).click();
  await expect(headline(manager)).toHaveText("1 would change");
});

test("the editor exports the code as typed, and the export names a problem without closing", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openManager();
  await openRules(manager);
  await manager.getByRole("button", { name: /^Tag by site/ }).click();
  await nameField(manager).fill("Typed name");
  await more(manager, "Export");
  const dialog = manager.getByRole("dialog", { name: "Export “Typed name”" });
  const field = dialog.getByRole("textbox", { name: "What it does (optional)" });
  await field.fill("x".repeat(501));
  await dialog.getByRole("button", { name: "Download" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("A description is at most 500 characters.");
  await field.fill("");
  const downloading = manager.waitForEvent("download");
  await dialog.getByRole("button", { name: "Download" }).click();
  const file = JSON.parse(readFileSync(await (await downloading).path(), "utf8")) as Record<string, unknown>;
  expect(file).toMatchObject({ name: "Typed name", description: "", trigger: { type: "save" }, permissions: [] });
  expect(Object.keys(file)).toEqual(["format", "version", "name", "description", "api", "trigger", "permissions", "code"]);
});

test("a file that isn't a rule says why and adds nothing, and Cancel adds nothing", async ({ openManager, withStore }) => {
  const manager = await openManager();
  await openRules(manager);
  const problem = manager.getByRole("alert");
  await openFile(manager, "not json");
  await expect(problem).toHaveText("This isn't a bkmrk rule file.");
  await openFile(manager, { ...FILE, version: 2 });
  await expect(problem).toHaveText("This rule needs a newer version of bkmrk.");
  await openFile(manager, " ".repeat(1024 * 1024 + 1));
  await expect(problem).toHaveText("The file is larger than 1 MB, too large for a rule.");
  await openFile(manager, { format: "bkmrk", version: 2 });
  await expect(problem).toContainText("This is a bkmrk export, not a rule file.");

  await openFile(manager, { ...FILE, api: 9999, name: "<b>Later</b>" });
  const add = manager.getByRole("dialog", { name: "Add “<b>Later</b>”?" });
  await expect(problem).toHaveCount(0);
  await expect(add).toContainText("It comes from a newer version of bkmrk and may not work until you update.");
  await add.getByRole("button", { name: "Cancel" }).click();
  await expect(add).toHaveCount(0);
  expect(await liveRules(withStore)).toEqual([]);
});

test("Settings' import sends a rule file to Rules", async ({ openManager, withStore }) => {
  const manager = await openManager();
  await manager.goto(`${manager.url().split("?")[0]}?view=settings&section=import-export`);
  const chooser = manager.waitForEvent("filechooser");
  await manager.getByRole("button", { name: "Choose a file" }).click();
  await (await chooser).setFiles({ name: "Tag news.bkmrk-rule.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(FILE, null, 2)) });
  await expect(manager.getByRole("alert")).toContainText("This file is a single rule. Add it in Rules: choose New, then Open a rule file.");
  expect(await liveRules(withStore)).toEqual([]);
});

test("turning on network access after adding a rule is the user's own click", async ({ openManager, withStore }) => {
  const manager = await openManager();
  await openRules(manager);
  await openFile(manager, FILE);
  await manager.getByRole("button", { name: "Add rule" }).click();
  await expect(testButton(manager)).toBeFocused();
  expect((await liveRules(withStore))[0]?.permissions).toEqual([]);
  await choose(manager, "Network", "On");
  await expect.poll(async () => (await liveRules(withStore))[0]?.permissions).toEqual(["network"]);
});

test("adding a rule while the open rule waits for a choice between two codes says so and keeps the typing", async ({ openManager, withStore }) => {
  const first = await openManager();
  await openRules(first);
  await first.getByRole("button", { name: /^Blank rule/ }).click();
  const type = async (page: Page, text: string) => {
    await page.getByRole("textbox", { name: "Rule code" }).click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.insertText(text);
  };
  await expect(nameField(first)).toBeFocused();
  await type(first, "export default () => {}; // mine");
  const second = await openManager();
  await second.goto(first.url());
  await type(second, "export default () => {}; // theirs");
  await second.keyboard.press("ControlOrMeta+s");
  await expect(first.getByText("The saved code changed while you were typing.")).toBeVisible();

  await newRule(first).click();
  await openFile(first, FILE);
  await first.getByRole("button", { name: "Add rule" }).click();
  await expect(first.getByText("Added “Tag news” to your rules. It’s turned off")).toBeVisible();
  await expect(first.getByRole("textbox", { name: "Rule code" })).toContainText("// mine");
  expect(await liveRules(withStore)).toHaveLength(2);
});
