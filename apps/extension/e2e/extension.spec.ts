import { type ChromeApi, expect, expectSaved, test } from "./fixtures.ts";
import { manifestProblems } from "./manifest.ts";

declare const chrome: ChromeApi;

test("the manager page renders", async ({ openManager }) => {
  const manager = await openManager();
  await expect(manager.locator("#manager")).toBeVisible();
});

test("the popup opens the manager in a new tab, closes, and writes the title typed before", async ({
  context,
  extensionId,
  openPopup,
  pageServer,
  storedBookmarks,
}) => {
  const page = await context.newPage();
  await page.goto(pageServer.url("article.html"));
  const popup = await openPopup(page);
  await expectSaved(popup);
  const [manager] = await Promise.all([
    context.waitForEvent("page"),
    popup.waitForEvent("close"),
    // A click that leaves focus in the field fires no `change`, so only the closing port writes the title.
    popup.evaluate(() => {
      const input = document.querySelector<HTMLInputElement>("#title");
      const button = [...document.querySelectorAll("button")].find((candidate) => candidate.textContent?.startsWith("Open bkmrk"));
      if (input === null || button === undefined) throw new Error("the popup has no title field or Open bkmrk button");
      input.value = "Typed before opening";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      button.click();
    }),
  ]);
  await expect(manager).toHaveURL(`chrome-extension://${extensionId}/manager.html`);
  await expect(manager.locator("#manager")).toBeVisible();
  await expect.poll(async () => (await storedBookmarks())[0]?.title).toBe("Typed before opening");
});

test("the manifest grants only what e2e/manifest.ts allows and keeps the extension out of private windows", async ({ serviceWorker }) => {
  const manifest = await serviceWorker.evaluate(() => chrome.runtime.getManifest());
  expect(manifestProblems(manifest, "chrome")).toEqual([]);
});

test("Chrome registers Alt+Shift+K for the toolbar action", async ({ serviceWorker }) => {
  const commands = await serviceWorker.evaluate(() => chrome.commands.getAll());
  // Chrome leaves the shortcut empty when the suggested key is invalid or taken.
  expect(commands.find((command) => command.name === "_execute_action")?.shortcut).toBe("Alt+Shift+K");
});
