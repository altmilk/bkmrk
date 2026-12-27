import type { Page } from "@playwright/test";
import { expect, expectSaved, SAVED_BEFORE, test } from "./fixtures.ts";
import { byAddress, gatedServer, makeRule, ruleGroups, runRecord, SAVE, saveRows, settle } from "./rule-runs.ts";

const ruleLines = (popup: Page) => popup.getByRole("list", { name: "Rules that ran" }).locator(".rule-text");

test("Update from page runs the save rules once when it stores new text, with their lines in the popup, and runs nothing when the page holds nothing new", async ({ context, extensionPage, openPopup, pageServer, withStore }) => {
  const rule = await makeRule(extensionPage, "Counter", `export default (bookmark) => ({ addTags: ["words-" + bookmark.text.split(/\\s+/).length] })`, { trigger: SAVE, enabled: true });
  const address = pageServer.url("capture-plain.html");
  const page = await context.newPage();
  await page.goto(address);
  const saved = await openPopup(page);
  await expectSaved(saved);
  await expect(ruleLines(saved)).toHaveText(["Counter added words-6"]);
  await saved.close();

  await page.evaluate(() => document.body.append(" Laterword"));
  const again = await openPopup(page);
  await expect(again.getByRole("status")).toHaveText(SAVED_BEFORE);
  await again.getByRole("button", { name: "Update from page" }).click();
  await expect(again.getByText("Updated", { exact: true })).toBeVisible();
  await expect(ruleLines(again)).toHaveText(["Counter added words-7"]);
  expect((await byAddress(withStore))[address]?.tags).toEqual(["words-6", "words-7"]);
  expect(await ruleGroups(withStore, rule)).toHaveLength(2);
  const record = await runRecord(withStore, rule);
  expect(record).toMatchObject({ last: { trigger: "save", outcome: "applied", changed: 1 }, failures: [] });
  expect(await saveRows(withStore)).toBe(0);

  await again.getByRole("button", { name: "Update from page" }).click();
  await expect(again.getByText("Updated", { exact: true })).toBeVisible();
  await settle();
  expect(await ruleGroups(withStore, rule)).toHaveLength(2);
  expect((await runRecord(withStore, rule))?.last?.time).toBe(record?.last?.time);
  await expect(ruleLines(again)).toHaveCount(1);
});

test("Update from page runs the save rules when only the page's details changed, and a title the user writes while they run keeps the user's value", async ({ context, extensionPage, openPopup, pageServer, withStore }) => {
  const server = await gatedServer();
  try {
    const code = `export default async (bookmark) => { await fetch(${JSON.stringify(server.url)}); return { addTags: ["ingredients-" + (bookmark.details?.ingredients?.length ?? 0)], title: "Ruled" }; }`;
    const rule = await makeRule(extensionPage, "Ingredients", code, { trigger: SAVE, enabled: true, network: true });
    server.release();
    const address = pageServer.url("details/recipe-jsonld.html");
    const page = await context.newPage();
    await page.goto(address);
    const saved = await openPopup(page);
    await expectSaved(saved);
    await expect(ruleLines(saved)).toHaveCount(1);
    await saved.close();
    const before = (await byAddress(withStore))[address];
    expect(before?.title).toBe("Ruled");
    const count = Number(before?.tags[0]?.replace("ingredients-", ""));

    await page.evaluate(() => {
      const script = document.querySelector('script[type="application/ld+json"]') as HTMLScriptElement;
      const data = JSON.parse(script.textContent ?? "{}") as { recipeIngredient: string[] };
      data.recipeIngredient.push("1 lemon");
      script.textContent = JSON.stringify(data);
    });
    server.hold();
    const hits = server.hits();
    const again = await openPopup(page);
    await expect(again.getByRole("status")).toHaveText(SAVED_BEFORE);
    await again.getByRole("button", { name: "Update from page" }).click();
    await expect(again.getByText("Updated", { exact: true })).toBeVisible();
    await expect.poll(() => server.hits()).toBe(hits + 1);
    await withStore(
      async (store, address) => {
        const id = (await store.db.bookmarks.toArray()).find((row) => row.address === address)?.id;
        await store.apply([{ kind: "bookmark", type: "update", id: id as never, set: { title: "Typed" } }], { actor: { type: "user" } });
      },
      address,
    );
    server.release();
    await expect.poll(async () => (await byAddress(withStore))[address]?.tags).toEqual([`ingredients-${count}`, `ingredients-${count + 1}`]);
    expect((await byAddress(withStore))[address]?.title).toBe("Typed");
    await expect(ruleLines(again)).toHaveText([new RegExp(`^Ingredients .*added ingredients-${count + 1}$`)]);
    expect(await ruleGroups(withStore, rule)).toHaveLength(2);
  } finally {
    await server.close();
  }
});
