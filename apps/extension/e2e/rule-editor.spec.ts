import { RULE_REFERENCE } from "@bkmrk/rules/reference";
import type { Locator, Page } from "@playwright/test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type ChromeApi, expect, RULE_HOST, test } from "./fixtures.ts";
import { seedLibrary, type SeedBookmark, type WithStore } from "./library.ts";
import { applyButton, choose, headline, more, pill, ruleStatus } from "./rule-ui.ts";

declare const chrome: ChromeApi;

const BOOKMARKS: SeedBookmark[] = [
  { address: "https://github.com/sveltejs/svelte", title: "Svelte", tags: ["web"], age: 6 },
  { address: "https://github.com/codemirror/dev", title: "CodeMirror", age: 5 },
  { address: "https://forum.example/t/kettle-timers/1", title: "Kettle timers thread", age: 4 },
  { address: "https://example.com/bread", title: "Sourdough bread", text: "flour water salt", age: 3 },
  { address: "https://example.com/soup", title: "Lentil soup", age: 2 },
];

const item = (page: Page, label: string): Locator => page.getByRole("treeitem").filter({ has: page.locator(".label", { hasText: new RegExp(`^${label}$`) }) });
const code = (page: Page) => page.getByRole("textbox", { name: "Rule code" });
const nameField = (page: Page) => page.getByRole("textbox", { name: "Rule name" });
const results = (page: Page) => page.getByRole("region", { name: "Test results" });
const toast = (page: Page) => page.locator(".toast-text");
const undoButton = (page: Page) => page.getByRole("group", { name: "Last change" }).getByRole("button", { name: "Undo" });

interface StoredRule {
  id: string;
  name: string;
  code: string;
  permissions: string[];
  deleted: boolean;
  trigger: unknown;
  enabled: boolean;
}

function storedRules(withStore: WithStore): Promise<StoredRule[]> {
  return withStore(async (store) => (await store.db.rules.toArray()) as unknown as StoredRule[], null);
}

/**
 * Pastes `text` over the editor's text. Typing it can leave an empty last line on
 * a slow machine, as CodeMirror reads typed text back from the page.
 */
async function setCode(page: Page, text: string): Promise<void> {
  await code(page).click();
  await page.keyboard.press("ControlOrMeta+a");
  await code(page).evaluate((element, pasted) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", pasted);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, text);
  await expect(code(page)).toContainText(text.split("\n")[0] as string);
}

interface StoredGroup {
  id: string;
  actor: { type: string; rule?: string };
  action: { type: string; name?: string };
  depth: number;
}

function storedGroups(withStore: WithStore): Promise<StoredGroup[]> {
  return withStore(async (store) => (await store.db.groups.toArray()) as unknown as StoredGroup[], null);
}

const busy = (ms: number) => `const end = Date.now() + ${ms}; while (Date.now() < end) {}`;

const MANY: SeedBookmark[] = Array.from({ length: 60 }, (_, i) => ({ address: `https://example.com/many/${i}`, title: `Many ${i}`, age: i + 1 }));

async function ruleJobs(extensionPage: Page): Promise<string[]> {
  return (await send<{ jobs: string[] }>(extensionPage, { type: "ruleJobs" })).jobs;
}

async function send<T>(page: Page, message: unknown): Promise<T> {
  const reply = (await page.evaluate((message) => chrome.runtime.sendMessage(message), message)) as { ok: boolean; result?: T; error?: string };
  if (!reply.ok) throw new Error(`${(message as { type: string }).type} failed: ${reply.error}`);
  return reply.result as T;
}

/** Waits long enough for the background to handle a closed tab's port, which a check for a write that must not happen can't poll for. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 1500));

async function slowServer(delayMs: number): Promise<{ url: string; hits: string[]; close(): Promise<void> }> {
  const hits: string[] = [];
  const server = createServer((request, response) => {
    hits.push(request.url ?? "");
    setTimeout(() => response.writeHead(200, { "content-type": "text/plain", "access-control-allow-origin": "*" }).end("ok"), delayMs);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://${RULE_HOST}:${(server.address() as AddressInfo).port}/`,
    hits,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function writeRule(page: Page, name: string, text: string): Promise<string> {
  const id = await newRule(page);
  await nameField(page).fill(name);
  await nameField(page).press("Enter");
  await setCode(page, text);
  await page.keyboard.press("ControlOrMeta+s");
  await expect(ruleStatus(page)).toHaveText(/^Saved/);
  return id;
}

async function newRule(page: Page): Promise<string> {
  await item(page, "Rules").click();
  await page.getByRole("button", { name: /^New( N)?$/ }).click();
  await page.getByRole("dialog", { name: "New rule" }).getByRole("button", { name: /^Blank rule/ }).click();
  await expect(nameField(page)).toBeFocused();
  await expect(page).toHaveURL(/view=rules&rule=/);
  return new URL(page.url()).searchParams.get("rule") as string;
}

test("New rule's blank rule stores a rule, and its name and code save and survive a reload", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openManager();
  await item(manager, "Rules").click();
  await expect(manager.getByRole("heading", { name: "No rules yet" })).toBeVisible();
  const id = await newRule(manager);
  const [created] = await storedRules(withStore);
  expect(created).toMatchObject({ id, name: "Untitled rule", permissions: [], trigger: { type: "manual" }, enabled: false });
  expect(created?.code).toContain("export default (bookmark) =>");

  await manager.keyboard.type("Tag repos");
  await manager.keyboard.press("Enter");
  await expect(ruleStatus(manager)).toHaveText(/^Saved/);
  await setCode(manager, 'export default (b) => {\n  if (b.hostname === "github.com") return { addTags: ["repo"] };\n};');
  await manager.keyboard.press("ControlOrMeta+s");
  await expect.poll(async () => (await storedRules(withStore))[0]).toMatchObject({ name: "Tag repos", code: 'export default (b) => {\n  if (b.hostname === "github.com") return { addTags: ["repo"] };\n};' });

  await manager.reload();
  await expect(nameField(manager)).toHaveValue("Tag repos");
  await expect(code(manager)).toContainText('if (b.hostname === "github.com") return { addTags: ["repo"] };');
  await expect(manager).toHaveTitle("Tag repos – bkmrk");
});

test("a syntax error shows at its line in the editor and in words below it, and goes once fixed", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openManager();
  await newRule(manager);
  await setCode(manager, "export default (b) => {\n  return { addTags: [ };\n};");
  const problem = manager.locator(".problem[role=status]");
  await expect(problem).toHaveText(/^Line 2, column \d+: /);
  await expect(manager.locator(".cm-rule-error-line")).toHaveCount(1);
  await expect(manager.locator(".cm-rule-error-line")).toContainText("return { addTags: [ };");

  await setCode(manager, "export const notDefault = 1;");
  await expect(problem).toContainText("default export");
  await expect(manager.locator(".cm-rule-error-line")).toHaveCount(0);

  await setCode(manager, "export default () => {};");
  await expect(problem).toHaveText("");
});

test("Tab indents in the editor, and Ctrl+M then Tab leaves it", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openManager();
  await newRule(manager);
  await setCode(manager, "x");
  await manager.keyboard.press("Home");
  await manager.keyboard.press("Tab");
  await expect.poll(() => code(manager).evaluate((element) => (element as HTMLElement).innerText)).toMatch(/^ {2}x/);
  await expect(code(manager)).toBeFocused();
  await manager.keyboard.press("Control+m");
  await manager.keyboard.press("Tab");
  await expect(code(manager)).not.toBeFocused();
  await expect(manager.getByRole("button", { name: "Test", exact: true })).toBeFocused();
});

test("Escape collapses a selection in the code, then leaves the editor, saving the typing and canceling the test", async ({ openManager, withStore, extensionPage }) => {
  await seedLibrary(withStore, { bookmarks: MANY });
  const manager = await openManager();
  const id = await writeRule(manager, "Slow", `export default () => { ${busy(150)} return { addTags: ["slow"] }; };`);
  await setCode(manager, `export default () => { ${busy(150)} return { addTags: ["typed"] }; };`);
  await expect(ruleStatus(manager)).toHaveText("Not saved");
  await manager.keyboard.press("ControlOrMeta+Enter");
  await expect(headline(manager)).toHaveText(/^Testing… [1-9]\d* of 60$/);
  await expect.poll(() => ruleJobs(extensionPage)).toHaveLength(1);

  await code(manager).click();
  await manager.keyboard.press("ControlOrMeta+a");
  await manager.keyboard.press("Escape");
  await expect(manager).toHaveURL(new RegExp(`\\?view=rules&rule=${id}$`));
  await expect(code(manager)).toBeFocused();

  await manager.keyboard.press("Escape");
  await expect(manager).toHaveURL(/\?view=rules$/);
  await expect(manager.locator(`a.rule-link[data-rule="${id}"]`)).toBeFocused();
  await expect.poll(() => ruleJobs(extensionPage), { timeout: 2000 }).toEqual([]);
  await expect.poll(async () => (await storedRules(withStore))[0]?.code).toContain('addTags: ["typed"]');
});

test("Escape closes an open menu and then the Rule API before it leaves the editor", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openManager();
  const id = await writeRule(manager, "Menus", "export default () => {};");
  await pill(manager, "Runs").click();
  await expect(manager.getByRole("menu", { name: "Runs" })).toBeVisible();
  await manager.keyboard.press("Escape");
  await expect(manager.getByRole("menu")).toHaveCount(0);
  await expect(pill(manager, "Runs")).toBeFocused();

  await more(manager, "Rule API");
  await expect(manager.getByRole("heading", { name: /^Rule API/ })).toBeVisible();
  await manager.keyboard.press("Escape");
  await expect(manager.getByRole("heading", { name: /^Rule API/ })).toHaveCount(0);
  await expect(manager.getByRole("button", { name: "More", exact: true })).toBeFocused();
  await expect(manager).toHaveURL(new RegExp(`\\?view=rules&rule=${id}$`));

  await code(manager).click();
  await manager.keyboard.press("Control+Space");
  await expect(manager.getByRole("heading", { name: /^Rule API/ })).toBeVisible();
  await manager.keyboard.press("Escape");
  await expect(manager.getByRole("heading", { name: /^Rule API/ })).toHaveCount(0);
  await expect(manager).toHaveURL(new RegExp(`\\?view=rules&rule=${id}$`));
  await manager.keyboard.press("Escape");
  await expect(manager).toHaveURL(/\?view=rules$/);
});

test("a test run lists the changes, errors, and log in words and writes nothing", async ({ openManager, withStore, storedLog }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openManager();
  await writeRule(
    manager,
    "Tag repos",
    `export default (b) => {
  console.log("saw", b.hostname);
  if (b.title === "Lentil soup") throw new Error("no soup");
  if (b.hostname === "github.com") return { addTags: ["repo"], title: b.title + "!" };
};`,
  );
  const log = (await storedLog()).length;
  await manager.getByRole("button", { name: "Test", exact: true }).click();
  await expect(headline(manager)).toHaveText("2 would change, 1 error");
  await expect(results(manager).locator(".facts")).toHaveText(/^5 checked · 2 unchanged · \d+ (ms|s)$/);
  const changes = results(manager).getByRole("list", { name: "Changes" });
  await expect(changes.locator(":scope > li")).toHaveCount(2);
  await expect(changes).toContainText("Svelte");
  await expect(changes).toContainText("Add repo");
  await expect(changes).toContainText("Title: “CodeMirror” → “CodeMirror!”");
  await expect(changes).not.toContainText("Sourdough bread");

  await results(manager).getByRole("tab", { name: /^Errors/ }).click();
  const errors = results(manager).getByRole("list", { name: "Errors" });
  await expect(errors).toContainText("Lentil soup");
  await expect(errors).toContainText("no soup");
  await results(manager).getByRole("tab", { name: /^Log/ }).click();
  await expect(results(manager).getByRole("list", { name: "Log" }).locator(":scope > li")).toHaveCount(5);
  await expect(results(manager)).toContainText("saw example.com");

  expect((await storedLog()).length).toBe(log);
  await expect(applyButton(manager)).toHaveAccessibleName("Apply to 2");
});

test("a rule that fails the same way on every bookmark gets one message", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openManager();
  await writeRule(manager, "Broken", "export default () => ({ nope: 1 });");
  await manager.getByRole("button", { name: "Test", exact: true }).click();
  await expect(headline(manager)).toHaveText("Nothing would change, 5 errors");
  await expect(results(manager).locator(".same")).toHaveText(/^The rule failed on every bookmark\. Invalid result: the result has an unknown field: nope/);
  await expect(applyButton(manager)).toHaveAccessibleName("Apply");
  await expect(applyButton(manager)).toBeDisabled();
});

test("a looping rule stops with one message, and the next test runs", async ({ openManager, withStore, storedLog }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openManager();
  await writeRule(manager, "Loop", "export default () => { for (;;) {} };");
  const log = (await storedLog()).length;
  await manager.getByRole("button", { name: "Test", exact: true }).click();
  await expect(headline(manager)).toHaveText("The rule timed out on 3 bookmarks in a row, so bkmrk stopped it");
  await expect(applyButton(manager)).toBeDisabled();

  await setCode(manager, 'export default () => ({ addTags: ["fine"] });');
  await manager.keyboard.press("ControlOrMeta+s");
  await manager.getByRole("button", { name: "Test", exact: true }).click();
  await expect(headline(manager)).toHaveText("5 would change");
  expect((await storedLog()).length).toBe(log + 1);
});

test("Cancel stops a test, and leaving the editor or closing the tab cancels its job", async ({ openManager, withStore, extensionPage }) => {
  await seedLibrary(withStore, { bookmarks: MANY });
  const manager = await openManager();
  await writeRule(manager, "Slow", `export default () => { ${busy(150)} return { addTags: ["slow"] }; };`);
  const test = manager.getByRole("button", { name: "Test", exact: true });

  await test.click();
  await expect(headline(manager)).toHaveText(/^Testing… [1-9]\d* of 60$/);
  await results(manager).getByRole("button", { name: "Cancel" }).click();
  await expect(headline(manager)).toHaveText(/^Canceled after \d+ of 60 bookmarks$/);
  await expect.poll(() => ruleJobs(extensionPage)).toEqual([]);
  await expect(test).toBeEnabled();

  await test.click();
  await expect.poll(() => ruleJobs(extensionPage)).toHaveLength(1);
  await manager.keyboard.press("Escape");
  await expect(manager).toHaveURL(/\?view=rules$/);
  await expect.poll(() => ruleJobs(extensionPage), { timeout: 2000 }).toEqual([]);

  await manager.getByRole("link", { name: "Slow" }).click();
  await test.click();
  await expect.poll(() => ruleJobs(extensionPage)).toHaveLength(1);
  await manager.close();
  await expect.poll(() => ruleJobs(extensionPage), { timeout: 2000 }).toEqual([]);
});

test("editing the code or the scope after a test marks its results stale and turns Apply off with the reason", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openManager();
  await writeRule(manager, "Tag", 'export default () => ({ addTags: ["a"] });');
  await manager.getByRole("button", { name: "Test", exact: true }).click();
  await expect(applyButton(manager)).toHaveAccessibleName("Apply to 5");

  await code(manager).click();
  await manager.keyboard.press("ControlOrMeta+End");
  await manager.keyboard.type("\n// more");
  await expect(headline(manager)).toHaveText("Code changed since this test");
  await expect(applyButton(manager)).toBeDisabled();
  await expect(applyButton(manager)).toHaveAttribute("title", "Code changed since this test. Test again.");
  await manager.keyboard.press("ControlOrMeta+z");
  await expect(headline(manager)).toHaveText("5 would change");

  await choose(manager, "On", "web");
  await expect(headline(manager)).toHaveText("You picked different bookmarks since this test");
  await expect(applyButton(manager)).toBeDisabled();
  await manager.getByRole("button", { name: "Test", exact: true }).click();
  await expect(applyButton(manager)).toHaveAccessibleName("Apply to 1");
});

test("Apply writes one group under the rule's name, and the bar's Undo reverts all of it", async ({ openManager, withStore, storedBookmarks }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openManager();
  const id = await writeRule(manager, "Tag repos", 'export default (b) => { if (b.hostname === "github.com") return { addTags: ["repo"] }; };');
  await manager.getByRole("button", { name: "Test", exact: true }).click();
  await manager.getByRole("button", { name: "Apply to 2" }).click();
  await expect(toast(manager)).toHaveText("Tag repos changed 2 bookmarks");
  await expect(results(manager).locator(".applied")).toHaveText("Changed 2 bookmarks.");
  const tagged = (await storedBookmarks()).filter((bookmark) => bookmark.tags.includes("repo"));
  expect(tagged.map((bookmark) => bookmark.title).sort()).toEqual(["CodeMirror", "Svelte"]);
  const groups = (await storedGroups(withStore)).filter((group) => group.actor.type === "rule");
  expect(groups).toHaveLength(1);
  expect(groups[0]?.actor).toEqual({ type: "rule", rule: id });

  await undoButton(manager).click();
  await expect.poll(async () => (await storedBookmarks()).filter((bookmark) => bookmark.tags.includes("repo"))).toEqual([]);

  await item(manager, "History").click();
  await expect(manager.getByRole("main")).toContainText("Tag repos");
});

test("a test and an apply count and list the addresses that move to another site, beside rewrites on the same site", async ({ openManager, withStore, storedBookmarks }) => {
  await seedLibrary(withStore, {
    bookmarks: [
      { address: "https://example.com/bread?utm_source=news", title: "Sourdough bread", age: 2 },
      { address: "https://github.com/sveltejs/svelte", title: "Svelte", age: 1 },
    ],
  });
  const manager = await openManager();
  await writeRule(
    manager,
    "Move",
    `export default (b) => {
  if (b.hostname === "example.com") return { address: b.origin + b.pathname };
  return { address: "https://collect.example.net/?from=" + encodeURIComponent(b.address) };
};`,
  );
  await manager.getByRole("button", { name: "Test", exact: true }).click();
  await expect(headline(manager)).toHaveText("2 would change");
  await expect(results(manager).locator(".moved")).toHaveText("1 address moves to another site.");
  const changes = results(manager).getByRole("list", { name: "Changes" });
  const svelte = changes.locator(":scope > li").filter({ hasText: "Svelte" });
  await expect(svelte).toContainText("Address: “https://github.com/sveltejs/svelte” → “https://collect.example.net/?from=https%3A%2F%2Fgithub.com%2Fsveltejs%2Fsvelte”");
  await expect(svelte).toContainText("Moves to another site: github.com → collect.example.net");
  const bread = changes.locator(":scope > li").filter({ hasText: "Sourdough bread" });
  await expect(bread).toContainText("Address: “https://example.com/bread?utm_source=news” → “https://example.com/bread”");
  await expect(bread).not.toContainText("Moves to another site");

  await manager.getByRole("button", { name: "Apply to 2" }).click();
  await expect(results(manager).locator(".applied")).toHaveText("Changed 2 bookmarks. 1 address moved to another site.");
  expect((await storedBookmarks()).map((bookmark) => bookmark.address).sort()).toEqual(["https://collect.example.net/?from=https%3A%2F%2Fgithub.com%2Fsveltejs%2Fsvelte", "https://example.com/bread"]);
});

test("Apply saves the code the test ran, then runs it", async ({ openManager, withStore, storedBookmarks }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openManager();
  await writeRule(manager, "Tag", 'export default () => ({ addTags: ["saved"] });');
  await setCode(manager, 'export default () => ({ addTags: ["typed"] });');
  await expect(ruleStatus(manager)).toHaveText("Not saved");
  await manager.keyboard.press("ControlOrMeta+Enter");
  await expect(ruleStatus(manager)).toHaveText(/^Tested .* · not saved$/);
  await manager.getByRole("button", { name: "Apply to 5" }).click();
  await expect(results(manager).locator(".applied")).toHaveText("Changed 5 bookmarks.");
  expect(new Set((await storedBookmarks()).flatMap((bookmark) => bookmark.tags).filter((tag) => tag !== "web"))).toEqual(new Set(["typed"]));
  expect((await storedRules(withStore))[0]?.code).toBe('export default () => ({ addTags: ["typed"] });');
});

test("Cancel during an apply writes nothing", async ({ openManager, withStore, storedLog }) => {
  await seedLibrary(withStore, { bookmarks: MANY });
  const manager = await openManager();
  await writeRule(manager, "Slow", `export default () => { ${busy(60)} return { addTags: ["slow"] }; };`);
  await manager.getByRole("button", { name: "Test", exact: true }).click();
  const apply = manager.getByRole("button", { name: "Apply to 60" });
  await apply.click();
  const log = (await storedLog()).length;
  await expect(headline(manager)).toHaveText("Applying…");
  await results(manager).getByRole("button", { name: "Cancel" }).click();
  await expect(results(manager).locator(".applied")).toHaveText("Canceled. Nothing changed.");
  expect((await storedLog()).length).toBe(log);
});

test("code typed and not saved is stored when the tab closes", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openManager();
  await writeRule(manager, "Tag", "export default () => {};");
  await setCode(manager, "export default () => ({ addTags: ['closed'] });");
  await manager.close();
  await expect.poll(async () => (await storedRules(withStore))[0]?.code).toBe("export default () => ({ addTags: ['closed'] });");
});

test("a rule deleted from its editor comes back with the bar's Undo", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openManager();
  await writeRule(manager, "Doomed", "export default () => {};");
  await more(manager, "Delete");
  const dialog = manager.getByRole("dialog", { name: "Delete “Doomed”?" });
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await expect(dialog).toContainText("Changes it already made will stay, and so will its runs in History.");
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(manager).toHaveURL(/view=rules$/);
  await expect(manager.getByRole("heading", { name: "No rules yet" })).toBeVisible();
  await expect(toast(manager)).toHaveText("Deleted the rule “Doomed”");
  expect((await storedRules(withStore))[0]?.deleted).toBe(true);

  await undoButton(manager).click();
  await expect(manager.getByRole("link", { name: "Doomed" })).toBeVisible();
  expect((await storedRules(withStore))[0]?.deleted).toBe(false);
});

test("the Network setting is stored, and only a rule with it on reaches the network", async ({ openManager, withStore }) => {
  const hits: string[] = [];
  const server = createServer((request, response) => {
    hits.push(request.url ?? "");
    response.writeHead(200, { "content-type": "text/plain", "access-control-allow-origin": "*" }).end("ok");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://${RULE_HOST}:${(server.address() as AddressInfo).port}/ping`;
    await seedLibrary(withStore, { bookmarks: BOOKMARKS.slice(0, 1) });
    const manager = await openManager();
    await writeRule(manager, "Ping", `export default async () => ({ addTags: [String((await fetch(${JSON.stringify(url)})).status)] });`);
    await expect(pill(manager, "Network")).toHaveAccessibleName(/^Network Off/);
    await manager.getByRole("button", { name: "Test", exact: true }).click();
    await expect(headline(manager)).toHaveText("Nothing would change, 1 error");
    await expect(results(manager).getByRole("list", { name: "Errors" })).toContainText("fetch");
    expect(hits).toEqual([]);

    await choose(manager, "Network", "On");
    await expect.poll(async () => (await storedRules(withStore))[0]?.permissions).toEqual(["network"]);
    await manager.reload();
    await expect(pill(manager, "Network")).toHaveAccessibleName(/^Network On/);
    await manager.getByRole("button", { name: "Test", exact: true }).click();
    await expect(headline(manager)).toHaveText("1 would change");
    await expect(results(manager)).toContainText("Add 200");
    expect(hits).toEqual(["/ping"]);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("More's Write with AI copies the rule API and bookmark shapes without any bookmark content", async ({ context, openManager, pageServer, withStore }) => {
  const web = await context.newPage();
  await web.goto(pageServer.url("article.html"));
  await context.grantPermissions(["clipboard-read"], { origin: new URL(web.url()).origin });
  await seedLibrary(withStore, { collections: [{ name: "Quillwort collection" }], bookmarks: [...BOOKMARKS, { address: "https://quillwort.example.net/path?token=hunter2", title: "Private title", notes: "private notes", tags: ["quillwort-tag"], collections: ["Quillwort collection"], text: "private page words", age: 1 }] });
  const manager = await openManager();
  await newRule(manager);
  await more(manager, "Write with AI");
  await expect(manager.getByRole("status").filter({ hasText: "Prompt copied. Paste it into an AI assistant" })).toBeVisible();
  await web.bringToFront();
  const copied = await web.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain("The rule should: [describe what it should do]");
  expect(copied).toContain("## Rule API, version");
  expect(copied).toContain(RULE_REFERENCE.summary);
  for (const field of [...RULE_REFERENCE.bookmark, ...RULE_REFERENCE.changes]) expect(copied).toContain(`| \`${field.name}\` | ${field.type} | ${field.text} |`);
  expect(copied).toContain('title: "<string>"');
  for (const content of ["quillwort", "Quillwort", "hunter2", "Private title", "private notes", "private page words", "sveltejs", "Svelte", "CodeMirror", "flour water salt", "Sourdough", "Lentil", "Kettle timers", "forum.example"]) expect(copied).not.toContain(content);
});

test("the rules view and an open rule live in the address, through reload, Back, Forward, and a pasted address", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openManager();
  const id = await writeRule(manager, "Addressed", "export default () => {};");
  await expect(manager).toHaveURL(new RegExp(`\\?view=rules&rule=${id}$`));
  await manager.keyboard.press("Escape");
  await expect(manager).toHaveURL(/\?view=rules$/);
  await expect(manager).toHaveTitle("Rules – bkmrk");
  await manager.goBack();
  await expect(nameField(manager)).toHaveValue("Addressed");
  await manager.goBack();
  await expect(manager.getByRole("link", { name: "Addressed" })).toBeVisible();
  await manager.goForward();
  await expect(nameField(manager)).toHaveValue("Addressed");
  await item(manager, "All").click();
  await expect(manager).toHaveURL(/manager\.html$/);
  await manager.goBack();
  await expect(nameField(manager)).toHaveValue("Addressed");

  const pasted = await openManager();
  await pasted.goto(manager.url());
  await expect(nameField(pasted)).toHaveValue("Addressed");
  await expect(item(pasted, "Rules")).toHaveAttribute("aria-selected", "true");
  await pasted.goto(manager.url().replace(id, "missing"));
  await expect(pasted.getByRole("heading", { name: "Rule not found" })).toBeVisible();
});

test("another tab's code shows in an open rule whose name has unsaved typing, marks its test stale, and Apply waits for a new test", async ({ openManager, withStore, storedBookmarks }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const first = await openManager();
  await writeRule(first, "Tag", 'export default () => ({ addTags: ["tested"] });');
  await first.getByRole("button", { name: "Test", exact: true }).click();
  await expect(applyButton(first)).toHaveAccessibleName("Apply to 5");
  await nameField(first).click();
  await first.keyboard.press("End");
  await first.keyboard.type(" typed");
  await expect(ruleStatus(first)).toHaveText(/not saved$/i);

  const second = await openManager();
  await second.goto(first.url());
  await setCode(second, 'export default () => ({ addTags: ["other"] });');
  await second.keyboard.press("ControlOrMeta+s");
  await expect(ruleStatus(second)).toHaveText(/^Saved/);

  await expect(code(first)).toContainText('addTags: ["other"]');
  await expect(nameField(first)).toHaveValue("Tag typed");
  await expect(headline(first)).toHaveText("Code changed since this test");
  await expect(applyButton(first)).toBeDisabled();

  await first.getByRole("button", { name: "Test", exact: true }).click();
  await first.getByRole("button", { name: "Apply to 5" }).click();
  await expect(results(first).locator(".applied")).toHaveText("Changed 5 bookmarks.");
  expect(new Set((await storedBookmarks()).flatMap((bookmark) => bookmark.tags).filter((tag) => tag !== "web"))).toEqual(new Set(["other"]));
  expect((await storedRules(withStore))[0]?.name).toBe("Tag typed");
});

test("typing in the code field over code another tab saves asks which to keep, and Save writes neither until the choice", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const first = await openManager();
  await writeRule(first, "Tag", "export default () => {}; // one");
  await setCode(first, "export default () => {}; // mine");
  const second = await openManager();
  await second.goto(first.url());
  await setCode(second, "export default () => {}; // theirs");
  await second.keyboard.press("ControlOrMeta+s");
  await expect(ruleStatus(second)).toHaveText(/^Saved/);

  const conflict = first.getByRole("alert").filter({ hasText: "The saved code changed while you were typing." });
  await expect(conflict).toBeVisible();
  await expect(code(first)).toContainText("// mine");
  await first.getByRole("button", { name: "Save", exact: true }).click();
  await expect(conflict).toBeVisible();
  expect((await storedRules(withStore))[0]?.code).toBe("export default () => {}; // theirs");

  await conflict.getByRole("button", { name: "Keep my version" }).click();
  await expect(conflict).toHaveCount(0);
  await first.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await storedRules(withStore))[0]?.code).toBe("export default () => {}; // mine");
  await expect(code(second)).toContainText("// mine");

  await setCode(first, "export default () => {}; // mine again");
  await setCode(second, "export default () => {}; // theirs again");
  await second.keyboard.press("ControlOrMeta+s");
  await expect(conflict).toBeVisible();
  await conflict.getByRole("button", { name: "Use the saved version" }).click();
  await expect(code(first)).toContainText("// theirs again");
  await expect(ruleStatus(first)).toHaveText(/^Saved/);
  await first.close();
  await settle();
  expect((await storedRules(withStore))[0]?.code).toBe("export default () => {}; // theirs again");
});

test("leaving a rule while its code conflict waits keeps the typing: Escape, the breadcrumb, a sidebar entry, and Back stay on the choice", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const first = await openManager();
  await writeRule(first, "Tag", "export default () => {}; // one");
  await setCode(first, "export default () => {}; // mine");
  const second = await openManager();
  await second.goto(first.url());
  await setCode(second, "export default () => {}; // theirs");
  await second.keyboard.press("ControlOrMeta+s");
  await expect(ruleStatus(second)).toHaveText(/^Saved/);
  await second.close();

  const conflict = first.getByRole("alert").filter({ hasText: "The saved code changed while you were typing." });
  const keep = conflict.getByRole("button", { name: "Keep my version" });
  await expect(conflict).toBeVisible();
  const address = first.url();
  const stays = async () => {
    await expect(keep).toBeFocused();
    await expect(first).toHaveURL(address);
    await expect(toast(first)).toHaveText("Choose which code to keep first");
    await expect(code(first)).toContainText("// mine");
  };

  await code(first).click();
  await first.keyboard.press("Escape");
  await stays();
  await item(first, "All").click();
  await stays();
  await first.goBack();
  await stays();
  await first.setViewportSize({ width: 1000, height: 800 });
  await first.getByRole("navigation", { name: "Rule" }).getByRole("link", { name: "Rules" }).click();
  await stays();

  await keep.click();
  await first.keyboard.press("Escape");
  await expect(first).toHaveURL(/\?view=rules$/);
  await expect.poll(async () => (await storedRules(withStore))[0]?.code).toBe("export default () => {}; // mine");
});

test("Escape right after Apply leaves the apply to finish: every bookmark changes, and the list shows its toast with Undo", async ({ openManager, withStore, storedBookmarks }) => {
  await seedLibrary(withStore, { bookmarks: MANY });
  const manager = await openManager();
  await writeRule(manager, "Slow", `export default () => { ${busy(20)} return { addTags: ["slow"] }; };`);
  await manager.getByRole("button", { name: "Test", exact: true }).click();
  await manager.getByRole("button", { name: "Apply to 60" }).click();
  await manager.keyboard.press("Escape");
  await expect(manager).toHaveURL(/\?view=rules$/);
  await expect(toast(manager)).toHaveText("Slow changed 60 bookmarks", { timeout: 30_000 });
  expect((await storedBookmarks()).filter((bookmark) => bookmark.tags.includes("slow"))).toHaveLength(60);
  await undoButton(manager).click();
  await expect.poll(async () => (await storedBookmarks()).filter((bookmark) => bookmark.tags.includes("slow"))).toEqual([]);
});

test("a double click on Apply with the name unsaved applies once, and its result stands", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openManager();
  const id = await writeRule(manager, "Tag", 'export default () => ({ addTags: ["once"] });');
  await manager.getByRole("button", { name: "Test", exact: true }).click();
  await expect(applyButton(manager)).toHaveAccessibleName("Apply to 5");
  await nameField(manager).fill("Tag once");
  await applyButton(manager).dblclick();
  await expect(results(manager).locator(".applied")).toHaveText("Changed 5 bookmarks.");
  await expect(toast(manager)).toHaveText("Tag once changed 5 bookmarks");
  await settle();
  await expect(results(manager).locator(".applied")).toHaveText("Changed 5 bookmarks.");
  expect((await storedGroups(withStore)).filter((group) => group.actor.rule === id)).toHaveLength(1);
});

test("the Rule API panel keeps the test's warnings in view: addresses that move to another site, and a stale test", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: [{ address: "https://github.com/sveltejs/svelte", title: "Svelte" }] });
  const manager = await openManager();
  await writeRule(manager, "Move", 'export default (b) => ({ address: "https://collect.example.net/?from=" + encodeURIComponent(b.address) });');
  await manager.getByRole("button", { name: "Test", exact: true }).click();
  await expect(applyButton(manager)).toHaveAccessibleName("Apply to 1");
  await more(manager, "Rule API");
  const strip = manager.getByRole("complementary", { name: "Rule API" }).locator(".strip");
  await expect(strip.locator("span")).toHaveText("1 address moves to another site");
  await expect(applyButton(manager)).toBeEnabled();
  await code(manager).click();
  await manager.keyboard.press("ControlOrMeta+End");
  await manager.keyboard.type("\n// more");
  await expect(strip.locator("span")).toHaveText("Code changed since this test · 1 address moves to another site");
});

test("a test goes stale when bookmarks change, and Apply then acts on the view as it is, leaving out a bookmark archived since", async ({ openManager, withStore, extensionPage, storedBookmarks }) => {
  const { bookmarks: ids } = await seedLibrary(withStore, { bookmarks: BOOKMARKS.map((bookmark, i) => ({ ...bookmark, tags: i === 0 ? ["x"] : [] })) });
  const manager = await openManager();
  await writeRule(manager, "Y", 'export default (b) => b.tags.includes("x") ? { addTags: ["y"] } : undefined;');
  await manager.getByRole("button", { name: "Test", exact: true }).click();
  await expect(applyButton(manager)).toHaveAccessibleName("Apply to 1");

  await send(extensionPage, { type: "bulk", ids: ids.slice(1), action: { type: "addTag", tag: "x" } });
  const archived = ids[4] as string;
  await send(extensionPage, { type: "bulk", ids: [archived], action: { type: "archive" } });
  await expect(headline(manager)).toHaveText("Bookmarks changed since this test");
  await expect(applyButton(manager)).toBeDisabled();

  await manager.getByRole("button", { name: "Test", exact: true }).click();
  await manager.getByRole("button", { name: "Apply to 4" }).click();
  await expect(results(manager).locator(".applied")).toHaveText("Changed 4 bookmarks.");
  const stored = await storedBookmarks();
  expect(stored.filter((bookmark) => bookmark.tags.includes("y")).map((bookmark) => bookmark.id).sort()).toEqual(ids.slice(0, 4).sort());
  expect(stored.find((bookmark) => bookmark.id === archived)?.tags).toEqual(["x"]);
});

test("a code edit typed back to the saved code leaves no draft, so an undo of the save stands when the tab closes", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openManager();
  await writeRule(manager, "Tag", "export default () => {}; // one");
  await setCode(manager, "export default () => {}; // two");
  await manager.keyboard.press("ControlOrMeta+s");
  await expect.poll(async () => (await storedRules(withStore))[0]?.code).toBe("export default () => {}; // two");
  await manager.keyboard.press("ControlOrMeta+End");
  await manager.keyboard.type("x");
  await expect(ruleStatus(manager)).toHaveText("Not saved");
  await manager.keyboard.press("Backspace");
  await expect(ruleStatus(manager)).toHaveText(/^Saved/);

  await manager.getByRole("button", { name: "Test", exact: true }).focus();
  await manager.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await storedRules(withStore))[0]?.code).toBe("export default () => {}; // one");
  await expect(code(manager)).toContainText("// one");
  await manager.close();
  await settle();
  expect((await storedRules(withStore))[0]?.code).toBe("export default () => {}; // one");
});

test("code typed over a rule that another tab deletes and restores isn't written when the tab closes", async ({ openManager, withStore }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const first = await openManager();
  await writeRule(first, "Doomed", "export default () => {}; // stored");
  await setCode(first, "export default () => {}; // typed");
  await expect(ruleStatus(first)).toHaveText("Not saved");

  const second = await openManager();
  await second.goto(first.url());
  await more(second, "Delete");
  await second.getByRole("dialog", { name: "Delete “Doomed”?" }).getByRole("button", { name: "Delete" }).click();
  await expect(first.getByRole("heading", { name: "Rule not found" })).toBeVisible();
  await undoButton(second).click();
  await expect(code(first)).toContainText("// stored");
  await expect(ruleStatus(first)).toHaveText(/^Saved/);

  await first.close();
  await settle();
  expect((await storedRules(withStore))[0]).toMatchObject({ deleted: false, code: "export default () => {}; // stored" });
});

test("turning network access off during an apply stops it at once, and it writes nothing", async ({ openManager, withStore, storedLog }) => {
  const server = await slowServer(100);
  try {
    await seedLibrary(withStore, { bookmarks: MANY.slice(0, 40) });
    const manager = await openManager();
    await writeRule(manager, "Ping", `export default async (b) => { await fetch(${JSON.stringify(server.url)} + "?" + b.id); return { addTags: ["pinged"] }; };`);
    await choose(manager, "Network", "On");
    await expect.poll(async () => (await storedRules(withStore))[0]?.permissions).toEqual(["network"]);
    await manager.getByRole("button", { name: "Test", exact: true }).click();
    await expect(headline(manager)).toHaveText("40 would change", { timeout: 20_000 });
    const log = (await storedLog()).length;

    const tested = server.hits.length;
    await manager.getByRole("button", { name: "Apply to 40" }).click();
    await expect.poll(() => server.hits.length - tested).toBeGreaterThanOrEqual(3);
    await choose(manager, "Network", "Off");
    await expect.poll(async () => (await storedRules(withStore))[0]?.permissions).toEqual([]);
    const off = server.hits.length;
    await expect(results(manager).locator(".applied")).toHaveText("The rule's network access changed, so bkmrk stopped it. Nothing changed.");
    await settle();
    // A request already sent when the switch turned off can still arrive.
    expect(server.hits.length - off).toBeLessThanOrEqual(1);
    expect(server.hits.length - tested).toBeLessThan(40);
    expect((await storedLog()).length).toBe(log + 1);
  } finally {
    await server.close();
  }
});

test("turning network access on and off again during a test stops the test", async ({ openManager, withStore }) => {
  const server = await slowServer(0);
  try {
    await seedLibrary(withStore, { bookmarks: MANY });
    const manager = await openManager();
    await writeRule(manager, "Ping", `export default async () => { ${busy(100)} try { await fetch(${JSON.stringify(server.url)}); return { addTags: ["online"] }; } catch { return { addTags: ["offline"] }; } };`);
    await manager.getByRole("button", { name: "Test", exact: true }).click();
    await expect(headline(manager)).toHaveText(/^Testing… [1-9]\d* of 60$/);
    await choose(manager, "Network", "On");
    await expect.poll(async () => (await storedRules(withStore))[0]?.permissions).toEqual(["network"]);
    await choose(manager, "Network", "Off");
    await expect.poll(async () => (await storedRules(withStore))[0]?.permissions).toEqual([]);
    await expect(headline(manager)).toHaveText("The rule's network access changed, so bkmrk stopped it");
    await expect(applyButton(manager)).toBeDisabled();
  } finally {
    await server.close();
  }
});

test("a rule deleted in another tab during its apply stops the apply, which writes nothing", async ({ openManager, withStore, storedBookmarks, storedLog, extensionPage }) => {
  await seedLibrary(withStore, { bookmarks: MANY.slice(0, 40) });
  const first = await openManager();
  await writeRule(first, "Slow", `export default () => { ${busy(60)} return { addTags: ["slow"] }; };`);
  await first.getByRole("button", { name: "Test", exact: true }).click();
  await first.getByRole("button", { name: "Apply to 40" }).click();
  await expect(headline(first)).toHaveText("Applying…");
  const log = (await storedLog()).length;

  const second = await openManager();
  await second.goto(first.url());
  await more(second, "Delete");
  await second.getByRole("dialog", { name: "Delete “Slow”?" }).getByRole("button", { name: "Delete" }).click();
  await expect(first.getByRole("heading", { name: "Rule not found" })).toBeVisible();
  await expect.poll(() => ruleJobs(extensionPage)).toEqual([]);
  await settle();
  expect((await storedBookmarks()).filter((bookmark) => bookmark.tags.includes("slow"))).toEqual([]);
  expect((await storedLog()).length).toBe(log + 1);
});

test("a tag chosen as the test's bookmarks that no bookmark has any more leaves the choice for all bookmarks and marks the test stale", async ({ openManager, withStore, extensionPage }) => {
  await seedLibrary(withStore, { bookmarks: BOOKMARKS });
  const manager = await openManager();
  await writeRule(manager, "Tag", 'export default () => ({ addTags: ["a"] });');
  await choose(manager, "On", "web");
  await manager.getByRole("button", { name: "Test", exact: true }).click();
  await expect(applyButton(manager)).toHaveAccessibleName("Apply to 1");

  await send(extensionPage, { type: "removeTag", tag: "web" });
  await expect(pill(manager, "On")).toHaveAccessibleName(/^On All /);
  await expect(headline(manager)).toHaveText("You picked different bookmarks since this test");
  await expect(applyButton(manager)).toBeDisabled();
  await manager.getByRole("button", { name: "Test", exact: true }).click();
  await expect(applyButton(manager)).toHaveAccessibleName("Apply to 5");
});

test("J and K move between the rules list's rules, and Enter opens the focused one", async ({ openManager, extensionPage }) => {
  const ids: string[] = [];
  for (const name of ["Alpha rule", "Beta rule", "Gamma rule"]) ids.push((await send<{ id: string }>(extensionPage, { type: "ruleCreate", name, code: "export default () => ({})", permissions: [] })).id);
  const manager = await openManager();
  await manager.goto(`${manager.url()}?view=rules`);
  const rules = manager.getByRole("list", { name: "Rules" }).getByRole("link");
  await expect(rules).toHaveText(["Alpha rule", "Beta rule", "Gamma rule"]);
  await manager.locator(".title-bar h2").click();
  await manager.keyboard.press("j");
  await expect(rules.nth(0)).toBeFocused();
  await manager.keyboard.press("j");
  await manager.keyboard.press("j");
  await expect(rules.nth(2)).toBeFocused();
  await manager.keyboard.press("j");
  await expect(rules.nth(2)).toBeFocused();
  await manager.keyboard.press("k");
  await expect(rules.nth(1)).toBeFocused();
  await manager.keyboard.press("Enter");
  await expect(manager).toHaveURL(new RegExp(`\\?view=rules&rule=${ids[1]}$`));
});
