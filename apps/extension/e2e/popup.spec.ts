import type { Locator, Page } from "@playwright/test";
import { CHANGES_CHANNEL, EDIT_PORT, type ChangeNotice } from "../lib/protocol.ts";
import { type ChromeApi, expect, expectSaved, holdWrites, releaseWrites, SAVED_BEFORE, test, textSaved } from "./fixtures.ts";

declare const chrome: ChromeApi;

const live = <T extends { deleted: boolean }>(rows: T[]) => rows.filter((row) => !row.deleted);

// The largest stamp. With it in the log, the background's clock has no later
// stamp to give, so every write throws ClockError.
const LAST_STAMP = "ffffffffffff-ffff-ffffffffffffffff";

function exhaustClock(page: Page): Promise<void> {
  return editLog(page, "put");
}

function restoreClock(page: Page): Promise<void> {
  return editLog(page, "delete");
}

function editLog(page: Page, edit: "put" | "delete"): Promise<void> {
  return page.evaluate(
    ([edit, stamp]) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("bkmrk");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction("log", "readwrite");
          if (edit === "put") tx.objectStore("log").put({ stamp });
          else tx.objectStore("log").delete(stamp);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    [edit, LAST_STAMP] as const,
  );
}

function editFrom(page: Page, messages: unknown[]): Promise<unknown> {
  return page.evaluate(
    ([name, messages]) =>
      new Promise((resolve) => {
        const port = chrome.runtime.connect({ name });
        port.onMessage.addListener(resolve);
        for (const message of messages) port.postMessage(message);
      }),
    [EDIT_PORT, messages] as const,
  );
}

/** Runs `steps` in one task, so the popup posts every message they cause before it handles any reply. */
function typeInPopup(field: Locator, steps: ({ text: string } | { enter: { isComposing?: boolean } })[]): Promise<void> {
  return field.evaluate((input: HTMLInputElement, steps) => {
    for (const step of steps) {
      if ("text" in step) {
        input.value = step.text;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      } else {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...step.enter }));
      }
    }
  }, steps);
}

async function removeInPopup(popup: Page): Promise<void> {
  await popup.getByRole("button", { name: "More" }).click();
  await popup.getByRole("menuitem", { name: "Remove", exact: true }).click();
}

/** Presses a key that closes the popup; the popup can close before the key's release reaches it. */
async function pressClosing(popup: Page, key: string): Promise<void> {
  await Promise.all([
    popup.waitForEvent("close"),
    popup.keyboard.press(key).catch((error: unknown) => {
      if (!popup.isClosed()) throw error;
    }),
  ]);
}

async function logTypes(storedLog: () => Promise<unknown[]>): Promise<string[]> {
  return ((await storedLog()) as { op: { type: string } }[]).map((entry) => entry.op.type);
}

function shownSite(popup: Page, address: string): Locator {
  return popup.getByTitle(address, { exact: true });
}

async function backgroundRunning(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const running = new Promise<void>((resolve) => {
    cdp.on("ServiceWorker.workerVersionUpdated", ({ versions }) => {
      if (versions.some((version) => version.scriptURL.endsWith("/background.js") && version.runningStatus === "running")) resolve();
    });
  });
  await cdp.send("ServiceWorker.enable");
  await running;
  await cdp.detach();
}

test.describe("the popup", () => {
  let article: Page;
  let address: string;

  test.beforeEach(async ({ context, pageServer }) => {
    address = pageServer.url("article.html");
    article = await context.newPage();
    await article.goto(address);
  });

  test("saves the page it opens on, with the page's address and title", async ({ openPopup, storedBookmarks }) => {
    const popup = await openPopup(article);
    await expectSaved(popup);
    const title = popup.getByLabel("Title");
    await expect(title).toHaveValue("A test article");
    await expect(title).toBeFocused();
    await expect(shownSite(popup, address)).toContainText(new URL(address).host + new URL(address).pathname);
    await expect(popup.getByRole("textbox", { name: "Address" })).toHaveCount(0);

    const rows = await storedBookmarks();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ address, title: "A test article", deleted: false });
  });

  test("shows the letter tile the manager shows for a page without an icon, skipping www.", async ({ context, openPopup, postServer }) => {
    const page = await context.newPage();
    await page.goto(postServer.serve("https://www.reddit.com/letter", "article.html"));
    const popup = await openPopup(page);
    await expectSaved(popup);
    await expect(popup.locator(".site .letter")).toHaveText("R");
  });

  test("selects a long title and shows its start", async ({ context, openPopup, pageServer }) => {
    const page = await context.newPage();
    await page.goto(pageServer.url("long.html"));
    const popup = await openPopup(page);
    const title = popup.getByLabel("Title");
    await expect(title).toHaveValue(await page.title());
    expect(
      await title.evaluate((input: HTMLInputElement) => ({
        overflows: input.scrollWidth > input.clientWidth,
        selected: input.selectionStart === 0 && input.selectionEnd === input.value.length,
        scrollLeft: input.scrollLeft,
      })),
    ).toEqual({ overflows: true, selected: true, scrollLeft: 0 });
  });

  test("shows a saved page as already saved, with the date it was saved, and adds no bookmark", async ({ openPopup, serviceWorker, storedBookmarks }) => {
    const savedAt = Date.UTC(2024, 2, 15, 12);
    await serviceWorker.evaluate((savedAt) => {
      const now = Date.now;
      const offset = now() - savedAt;
      Date.now = () => now() - offset;
    }, savedAt);
    await (await openPopup(article)).close();
    const popup = await openPopup(article);
    const [saved] = await storedBookmarks();
    expect(saved?.createdAt).toBeGreaterThanOrEqual(savedAt);
    expect(saved?.createdAt).toBeLessThan(savedAt + 60_000);
    await expect(popup.getByRole("status")).toHaveText("Saved Mar 15, 2024");
    await expect(popup.getByLabel("Title")).toHaveValue("A test article");
    expect(await storedBookmarks()).toHaveLength(1);
  });

  test("saves the page under another fragment as another bookmark", async ({ openPopup, storedBookmarks }) => {
    await article.goto(`${address}#a`);
    const first = await openPopup(article);
    await expectSaved(first);
    await first.close();
    await article.goto(`${address}#b`);
    const second = await openPopup(article);
    await expectSaved(second);
    await second.close();
    expect((await storedBookmarks()).map((row) => row.address).sort()).toEqual([`${address}#a`, `${address}#b`]);

    await article.goto(`${address}#a`);
    const again = await openPopup(article);
    await expect(again.getByRole("status")).toHaveText(SAVED_BEFORE);
    expect(await storedBookmarks()).toHaveLength(2);
  });

  test("writes an edited title on Enter and when focus leaves the field, and keeps it after the background restarts", async ({
    context,
    openPopup,
    pageServer,
    storedBookmarks,
    stopServiceWorker,
  }) => {
    const popup = await openPopup(article);
    await expectSaved(popup);
    const title = popup.getByLabel("Title");
    await title.fill("  Renamed   by hand ");
    await title.press("Enter");
    await expect(title).toHaveValue("Renamed by hand");
    expect(await storedBookmarks()).toMatchObject([{ title: "Renamed by hand" }]);
    await title.fill("Renamed twice");
    await title.press("Tab");
    await expect.poll(async () => (await storedBookmarks())[0]?.title).toBe("Renamed twice");
    await popup.close();

    await stopServiceWorker();
    expect(await storedBookmarks()).toMatchObject([{ address, title: "Renamed twice", deleted: false }]);
    const afterRestart = await openPopup(article);
    await expect(afterRestart.getByRole("status")).toHaveText(SAVED_BEFORE);
    await expect(afterRestart.getByLabel("Title")).toHaveValue("Renamed twice");
    await afterRestart.close();

    const second = await context.newPage();
    await second.goto(pageServer.url("second.html"));
    const secondPopup = await openPopup(second);
    await expectSaved(secondPopup);
    const rows = await storedBookmarks();
    expect(rows.map((row) => [row.address, row.title]).sort()).toEqual(
      [
        [address, "Renamed twice"],
        [pageServer.url("second.html"), "A second article"],
      ].sort(),
    );
  });

  test("Remove deletes the bookmark, and the next save creates a new one", async ({ openPopup, storedBookmarks }) => {
    const popup = await openPopup(article);
    await expectSaved(popup);
    await removeInPopup(popup);
    await expect(popup.getByRole("status")).toHaveText("Removed");
    await expect(popup.getByLabel("Title")).toHaveCount(0);
    await expect(popup.getByRole("button", { name: "More" })).toHaveCount(0);
    await expect(popup.getByRole("button", { name: "Undo" })).toBeFocused();
    const [removed] = await storedBookmarks();
    expect(removed).toMatchObject({ address, deleted: true });
    await popup.close();

    const again = await openPopup(article);
    await expectSaved(again);
    const rows = await storedBookmarks();
    expect(rows).toHaveLength(2);
    expect(live(rows)).toMatchObject([{ address, title: "A test article" }]);
    expect(live(rows)[0]?.id).not.toBe(removed?.id);
  });

  test("announces each write on the changes channel, and nothing for an edit that writes nothing", async ({ extensionPage, openPopup }) => {
    await extensionPage.evaluate((name) => {
      const notices: ChangeNotice[] = [];
      Object.assign(window, { notices });
      new BroadcastChannel(name).onmessage = (event: MessageEvent<ChangeNotice>) => notices.push(event.data);
    }, CHANGES_CHANNEL);
    const popup = await openPopup(article);
    await expectSaved(popup);
    const title = popup.getByLabel("Title");
    await title.fill("Renamed");
    await title.press("Enter");
    await title.fill("Renamed ");
    await title.press("Enter");
    await expect(title).toHaveValue("Renamed");
    await removeInPopup(popup);
    await expect(popup.getByRole("status")).toHaveText("Removed");
    const notices = () => extensionPage.evaluate(() => (window as unknown as { notices: ChangeNotice[] }).notices);
    // The save, its page text, its images, the title, and the delete.
    await expect.poll(async () => (await notices()).length).toBeGreaterThanOrEqual(5);
    const all = await notices();
    const [created] = all;
    expect(created?.ids).toHaveLength(1);
    const done = (type: string) => ({ ids: created?.ids, done: { group: expect.any(String), action: expect.objectContaining({ type }), popup: true } });
    // The images' notice names the bookmark in `images` alone, and arrives whenever the capture ends.
    expect(all.filter((notice) => notice.images !== undefined)).toEqual([{ ids: [], images: created?.ids }]);
    // The page text's notice names no group: undo doesn't restore page text.
    expect(all.filter((notice) => notice.images === undefined)).toEqual([done("save"), { ids: created?.ids }, done("edit"), { ...done("remove"), removed: true }]);
  });

  const closers: [string, (popup: Page) => Promise<unknown>][] = [
    ["the user switches back to the page", () => article.bringToFront()],
    ["its page closes", (popup) => popup.close()],
    ["it calls window.close()", (popup) => popup.evaluate(() => window.close()).catch(() => {})],
  ];
  for (const [how, close] of closers) {
    test(`writes a title typed without Enter when ${how}`, async ({ openPopup, storedBookmarks, storedLog }) => {
      const popup = await openPopup(article);
      await expectSaved(popup);
      await popup.getByLabel("Title").pressSequentially("Typed");
      expect(await storedBookmarks()).toMatchObject([{ title: "A test article" }]);
      await Promise.all([popup.waitForEvent("close"), close(popup)]);
      await expect.poll(async () => (await storedBookmarks())[0]?.title).toBe("Typed");
      // The save, its page text, and one title update: drafts write nothing until the popup closes.
      expect(await storedLog()).toHaveLength(3);
    });
  }

  test("writes the last of several quick edits when the popup closes", async ({ openPopup, storedBookmarks }) => {
    const popup = await openPopup(article);
    await expectSaved(popup);
    const title = popup.getByLabel("Title");
    await title.fill("First");
    await title.press("Enter");
    await title.fill("Second");
    await title.press("Enter");
    await title.fill("Third");
    await Promise.all([popup.waitForEvent("close"), popup.evaluate(() => window.close()).catch(() => {})]);
    await expect.poll(async () => (await storedBookmarks())[0]?.title).toBe("Third");
  });

  test("writes a title committed as the popup closes, once", async ({ extensionPage, openPopup, storedBookmarks, storedLog }) => {
    const popup = await openPopup(article);
    await expectSaved(popup);
    const title = popup.getByLabel("Title");
    await holdWrites(extensionPage);
    await typeInPopup(title, [{ text: "Closing" }, { enter: {} }]);
    await Promise.all([popup.waitForEvent("close"), popup.evaluate(() => window.close()).catch(() => {})]);
    await releaseWrites(extensionPage);
    await expect.poll(async () => (await storedBookmarks())[0]?.title).toBe("Closing");
    // The save, its page text, and the title.
    expect(await storedLog()).toHaveLength(3);
  });

  test("writes nothing on Enter while an input method composes", async ({ openPopup, storedBookmarks, storedLog }) => {
    const popup = await openPopup(article);
    await expectSaved(popup);
    const title = popup.getByLabel("Title");
    await typeInPopup(title, [{ text: "Composing" }, { enter: { isComposing: true } }, { text: "Composed" }, { enter: {} }]);
    await expect.poll(async () => (await storedBookmarks())[0]?.title).toBe("Composed");
    // The save, its page text, and one title update.
    expect(await storedLog()).toHaveLength(3);
  });

  test("keeps a typed title when the background stops while the popup is open", async ({ extensionPage, openPopup, storedBookmarks, stopServiceWorker }) => {
    const popup = await openPopup(article);
    await expectSaved(popup);
    await popup.getByLabel("Title").fill("Typed before the stop");
    await stopServiceWorker();
    await backgroundRunning(extensionPage);
    await Promise.all([popup.waitForEvent("close"), article.bringToFront()]);
    await expect.poll(async () => (await storedBookmarks())[0]?.title).toBe("Typed before the stop");
  });

  test("writes notes when focus leaves the field, keeps notes typed while the background stops, and shows them again", async ({
    extensionPage,
    openPopup,
    storedBookmarks,
    stopServiceWorker,
  }) => {
    const popup = await openPopup(article);
    await expectSaved(popup);
    const notes = popup.getByLabel("Note");
    await expect(notes).toHaveAttribute("rows", "2");
    await notes.fill("First line\nSecond line");
    await expect(notes).toHaveAttribute("rows", "4");
    await notes.press("Tab");
    await expect(notes).toHaveAttribute("rows", "2");
    await expect.poll(async () => (await storedBookmarks())[0]?.notes).toBe("First line\nSecond line");

    await notes.fill("Typed before the stop");
    await stopServiceWorker();
    await backgroundRunning(extensionPage);
    await Promise.all([popup.waitForEvent("close"), article.bringToFront()]);
    await expect.poll(async () => (await storedBookmarks())[0]?.notes).toBe("Typed before the stop");
    expect((await storedBookmarks())[0]?.title).toBe("A test article");

    const again = await openPopup(article);
    await expect(again.getByLabel("Note")).toHaveValue("Typed before the stop");
  });

  for (const restart of [false, true]) {
    test(`keeps text typed while a commit is in flight, in the field and when the popup closes${restart ? " after the background restarts" : ""}`, async ({
      extensionPage,
      openPopup,
      storedBookmarks,
      stopServiceWorker,
    }) => {
      const popup = await openPopup(article);
      await expectSaved(popup);
      const title = popup.getByLabel("Title");
      await holdWrites(extensionPage);
      await typeInPopup(title, [{ text: "  Committed  " }, { enter: {} }, { text: "Typed during the write" }]);
      await releaseWrites(extensionPage);
      await expect.poll(async () => (await storedBookmarks())[0]?.title).toBe("Committed");
      if (restart) {
        await stopServiceWorker();
        await backgroundRunning(extensionPage);
      }
      await expect(title).toHaveValue("Typed during the write");
      await Promise.all([popup.waitForEvent("close"), article.bringToFront()]);
      await expect.poll(async () => (await storedBookmarks())[0]?.title).toBe("Typed during the write");
    });
  }

  test("resends a commit the background stopped before answering", async ({ extensionPage, openPopup, storedBookmarks, stopServiceWorker }) => {
    const popup = await openPopup(article);
    await expectSaved(popup);
    const title = popup.getByLabel("Title");
    await holdWrites(extensionPage);
    await title.fill("  Spaced  ");
    await title.press("Enter");
    await stopServiceWorker();
    await releaseWrites(extensionPage);
    await expect(title).toHaveValue("Spaced");
    expect(await storedBookmarks()).toMatchObject([{ title: "Spaced" }]);
  });

  for (const restart of [false, true]) {
    test(`keeps another page's later title when the popup closes${restart ? " after the background restarts" : ""}`, async ({
      extensionPage,
      openPopup,
      storedBookmarks,
      stopServiceWorker,
    }) => {
      const popup = await openPopup(article);
      await expectSaved(popup);
      await popup.getByLabel("Title").fill("From the popup");
      await popup.getByLabel("Title").press("Enter");
      await expect.poll(async () => (await storedBookmarks())[0]?.title).toBe("From the popup");
      const id = (await storedBookmarks())[0]?.id;
      const reply = await editFrom(extensionPage, [
        { type: "draft", id, set: { title: "From another page" } },
        { type: "commit", seq: 1 },
      ]);
      expect(reply).toMatchObject({ seq: 1, ok: true, result: { status: "saved" } });
      if (restart) {
        await stopServiceWorker();
        await backgroundRunning(extensionPage);
      }
      await Promise.all([popup.waitForEvent("close"), article.bringToFront()]);
      // The next save runs after the background handled the closed popup.
      await expect((await openPopup(article)).getByRole("status")).toHaveText(SAVED_BEFORE);
      expect(await storedBookmarks()).toMatchObject([{ title: "From another page" }]);
    });
  }

  test("Remove after typing writes the typing once, and the closing popup writes nothing", async ({ openPopup, storedBookmarks, storedLog }) => {
    const popup = await openPopup(article);
    await expectSaved(popup);
    await popup.getByLabel("Title").fill("Typed");
    // Opening the menu moves focus out of the field, which writes the typing before the remove.
    await removeInPopup(popup);
    await expect(popup.getByRole("status")).toHaveText("Removed");
    await Promise.all([popup.waitForEvent("close"), article.bringToFront()]);
    await expectSaved((await openPopup(article)));
    const rows = await storedBookmarks();
    expect(rows.filter((row) => row.deleted)).toMatchObject([{ address, title: "Typed" }]);
    expect(live(rows)).toMatchObject([{ address, title: "A test article" }]);
    // Two saves with their page text, the title, and the delete.
    expect(await storedLog()).toHaveLength(6);
  });

  test("Remove with a draft pending deletes the bookmark, and the closing popup writes nothing", async ({ openPopup, storedBookmarks, storedLog }) => {
    const popup = await openPopup(article);
    await expectSaved(popup);
    // In one task, the title keeps focus and fires no `change`, so its draft is still pending when Delete removes the bookmark.
    await popup.getByLabel("Title").evaluate((input: HTMLInputElement) => {
      input.value = "Typed";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }));
    });
    await expect(popup.getByRole("status")).toHaveText("Removed");
    await Promise.all([popup.waitForEvent("close"), article.bringToFront()]);
    await expectSaved(await openPopup(article));
    const rows = await storedBookmarks();
    expect(rows.filter((row) => row.deleted)).toMatchObject([{ address, title: "A test article" }]);
    expect(live(rows)).toMatchObject([{ address, title: "A test article" }]);
    // Two saves with their page text, and the delete.
    expect(await storedLog()).toHaveLength(5);
  });

  test("doesn't resend answered requests after the background restarts", async ({ extensionPage, openPopup, storedBookmarks, storedLog, stopServiceWorker }) => {
    const popup = await openPopup(article);
    await expectSaved(popup);
    const title = popup.getByLabel("Title");
    await title.fill("Committed");
    await title.press("Enter");
    await expect.poll(async () => (await storedBookmarks())[0]?.title).toBe("Committed");
    await title.fill("Typed");
    await stopServiceWorker();
    await backgroundRunning(extensionPage);
    // Typing the committed title back fires no change event when focus moves to the menu.
    await title.fill("Committed");
    await removeInPopup(popup);
    await expect(popup.getByRole("status")).toHaveText("Removed");
    expect(await storedBookmarks()).toMatchObject([{ title: "Committed", deleted: true }]);
    // The save, its page text, the title, and the delete.
    expect(await storedLog()).toHaveLength(4);
  });

  const lateEdits: [string, (popup: Page) => Promise<void>][] = [
    [
      "a title edit",
      async (popup) => {
        await popup.getByLabel("Title").fill("Too late");
        await popup.getByLabel("Title").press("Enter");
      },
    ],
    ["Remove", (popup) => removeInPopup(popup)],
  ];
  for (const [edit, act] of lateEdits) {
    test(`shows Removed for ${edit} after another page removed the bookmark`, async ({ extensionPage, openPopup, storedBookmarks }) => {
      const popup = await openPopup(article);
      await expectSaved(popup);
      const id = (await storedBookmarks())[0]?.id;
      expect(await editFrom(extensionPage, [{ type: "remove", seq: 1, id }])).toMatchObject({ seq: 1, ok: true, result: { done: { action: { type: "remove" } } } });
      await act(popup);
      await expect(popup.getByRole("status")).toHaveText("Removed");
      await expect(popup.getByLabel("Title")).toHaveCount(0);
      await expect(popup.getByRole("alert")).toHaveCount(0);
      expect(await storedBookmarks()).toMatchObject([{ address, title: "A test article", deleted: true }]);
    });
  }

  test("shows a failed title write and writes it when Enter is pressed again", async ({ expectError, extensionPage, openPopup, storedBookmarks }) => {
    expectError(/commit failed: ClockError: the clock has no stamps left/);
    const popup = await openPopup(article);
    await expectSaved(popup);
    await exhaustClock(extensionPage);
    const title = popup.getByLabel("Title");
    await title.fill("Renamed");
    await title.press("Enter");
    await expect(popup.getByRole("alert")).toHaveText("Couldn't save the title.");
    await expect(title).toHaveAccessibleDescription("Couldn't save the title.");
    await restoreClock(extensionPage);
    await title.press("Enter");
    await expect(popup.getByRole("alert")).toHaveCount(0);
    await expect(title).toHaveValue("Renamed");
    expect(await storedBookmarks()).toMatchObject([{ address, title: "Renamed" }]);
  });

  test("logs a title write that fails as the popup closes and keeps the stored title", async ({ expectError, extensionPage, openPopup, storedBookmarks }) => {
    expectError(/writing the draft failed: ClockError: the clock has no stamps left/);
    const popup = await openPopup(article);
    await expectSaved(popup);
    await exhaustClock(extensionPage);
    await popup.getByLabel("Title").pressSequentially("Typed");
    await Promise.all([popup.waitForEvent("close"), article.bringToFront()]);
    const reopened = await openPopup(article);
    await expect(reopened.getByRole("status")).toHaveText(SAVED_BEFORE);
    await expect(reopened.getByLabel("Title")).toHaveValue("A test article");
    expect(await storedBookmarks()).toMatchObject([{ title: "A test article" }]);
  });

  test("shows a failed star and keeps the bookmark unstarred", async ({ expectError, extensionPage, openPopup, storedBookmarks }) => {
    expectError(/update failed: ClockError: the clock has no stamps left/);
    const popup = await openPopup(article);
    await expectSaved(popup);
    await exhaustClock(extensionPage);
    const star = popup.getByRole("button", { name: "Star" });
    await star.click();
    await expect(popup.getByRole("alert")).toHaveText("Couldn't star the bookmark.");
    await expect(star).toHaveAttribute("aria-pressed", "false");
    expect(await storedBookmarks()).toMatchObject([{ address, starred: false }]);
    await restoreClock(extensionPage);
    await star.click();
    await expect(popup.getByRole("alert")).toHaveCount(0);
    await expect.poll(async () => (await storedBookmarks())[0]?.starred).toBe(true);
  });

  test("shows a failed Remove and keeps the bookmark", async ({ expectError, extensionPage, openPopup, storedBookmarks }) => {
    expectError(/remove failed: ClockError: the clock has no stamps left/);
    const popup = await openPopup(article);
    await expectSaved(popup);
    await exhaustClock(extensionPage);
    await removeInPopup(popup);
    await expect(popup.getByRole("group", { name: "Last change" })).toContainText("Couldn't remove the bookmark");
    await expect(popup.getByRole("status")).toHaveText("Saved");
    await expect(popup.getByLabel("Title")).toBeVisible();
    expect(await storedBookmarks()).toMatchObject([{ address, deleted: false }]);
  });

  test("shows a failed save and stores nothing", async ({ expectError, extensionPage, openPopup, storedBookmarks }) => {
    expectError(/save failed: ClockError: the clock has no stamps left/);
    await exhaustClock(extensionPage);
    const popup = await openPopup(article);
    await expect(popup.getByRole("status")).toHaveText("Couldn't save this page");
    await expect(popup.getByLabel("Title")).toHaveCount(0);
    await expect(popup.getByRole("button", { name: "Retry" })).toBeFocused();
    await expect(popup.getByTitle(address, { exact: true })).toContainText(new URL(address).host);
    expect(await storedBookmarks()).toEqual([]);
  });
});

test.describe("the popup's keys and buttons", () => {
  let article: Page;

  test.beforeEach(async ({ context, pageServer }) => {
    article = await context.newPage();
    await article.goto(pageServer.url("article.html"));
  });

  test("Escape writes the typed title and closes the popup", async ({ openPopup, storedBookmarks, storedLog }) => {
    const popup = await openPopup(article);
    await expectSaved(popup);
    await popup.getByLabel("Title").pressSequentially("Typed");
    await Promise.all([popup.waitForEvent("close"), popup.keyboard.press("Escape")]);
    await expect.poll(async () => (await storedBookmarks())[0]?.title).toBe("Typed");
    // The save, its page text, and the title.
    expect(await storedLog()).toHaveLength(3);
  });

  test("Escape while the popup saves closes it, and the save stands", async ({ extensionPage, openPopup, storedBookmarks, storedLog }) => {
    await holdWrites(extensionPage);
    const popup = await openPopup(article);
    await expect(popup.getByRole("status")).toHaveText("Saving…");
    await pressClosing(popup, "Escape");
    await releaseWrites(extensionPage);
    await expect.poll(async () => live(await storedBookmarks()).length).toBe(1);
    await article.waitForTimeout(1000);
    expect(live(await storedBookmarks())).toMatchObject([{ title: "A test article" }]);
    const types = await logTypes(storedLog);
    expect(types.filter((type) => type === "create")).toHaveLength(1);
    expect(types).not.toContain("delete");
  });

  test("Escape while Saving holds for the page's posts closes the popup, and the save stands", async ({ extensionPage, openPopup, storedBookmarks, storedLog }) => {
    // Every read of the page's posts starts from the taught patterns, so holding them keeps the popup on Saving after the save's reply.
    await holdWrites(extensionPage, ["patterns"]);
    const popup = await openPopup(article);
    await expect(popup.getByLabel("Title")).toBeEditable();
    await expect(popup.getByRole("status")).toHaveText("Saving…");
    await pressClosing(popup, "Escape");
    await releaseWrites(extensionPage);
    await article.waitForTimeout(1000);
    expect(live(await storedBookmarks())).toMatchObject([{ title: "A test article" }]);
    expect(await logTypes(storedLog)).not.toContain("delete");
  });

  test("the title can't be edited until the save replies, so nothing typed is lost when the popup closes first", async ({ extensionPage, openPopup, storedBookmarks, storedLog }) => {
    await holdWrites(extensionPage);
    const popup = await openPopup(article);
    await expect(popup.getByRole("status")).toHaveText("Saving…");
    const title = popup.getByLabel("Title");
    await expect(title).toBeFocused();
    await expect(title).not.toBeEditable();
    await popup.keyboard.type("Typed");
    await popup.keyboard.press("Enter");
    await expect(title).toHaveValue("A test article");
    await Promise.all([popup.waitForEvent("close"), popup.evaluate(() => window.close()).catch(() => {})]);
    await releaseWrites(extensionPage);
    await expect.poll(async () => live(await storedBookmarks()).length).toBe(1);
    await article.waitForTimeout(500);
    expect(live(await storedBookmarks())).toMatchObject([{ title: "A test article" }]);
    expect(await logTypes(storedLog)).not.toContain("delete");

    const again = await openPopup(article);
    await expect(again.getByRole("status")).toHaveText(SAVED_BEFORE);
    await expect(again.getByLabel("Title")).toBeEditable();
  });

  test("Mod+Z in any text field is the field's own undo, and outside the fields undoes the save, whose Undo restores the bookmark; the footer shows the key only outside the fields", async ({
    openPopup,
    storedBookmarks,
  }) => {
    const popup = await openPopup(article);
    await expectSaved(popup);
    const undoSave = popup.getByRole("button", { name: "Undo save" });
    const cap = undoSave.locator(".cap");
    const title = popup.getByLabel("Title");
    await expect(title).toBeFocused();
    await expect(undoSave).not.toHaveAttribute("aria-keyshortcuts");
    await expect(cap).toBeHidden();
    await popup.keyboard.press("ControlOrMeta+z");
    await popup.getByRole("combobox", { name: "Tags" }).focus();
    await popup.keyboard.press("ControlOrMeta+z");
    await popup.getByLabel("Note").focus();
    await popup.keyboard.press("ControlOrMeta+z");
    await popup.waitForTimeout(300);
    await expect(popup.getByRole("status")).toHaveText("Saved");
    expect(live(await storedBookmarks())).toHaveLength(1);
    await title.focus();
    await title.press("End");
    await title.pressSequentially(" more");
    await popup.keyboard.press("ControlOrMeta+z");
    await expect(title).not.toHaveValue(/ more$/);
    await expect(popup.getByRole("status")).toHaveText("Saved");
    expect(live(await storedBookmarks())).toHaveLength(1);

    await popup.getByRole("button", { name: "Star" }).focus();
    await expect(undoSave).toHaveAttribute("aria-keyshortcuts", /Z$/);
    await expect(cap).toBeVisible();
    await popup.keyboard.press("ControlOrMeta+z");
    await expect(popup.getByRole("status")).toHaveText("Removed");
    await expect.poll(async () => live(await storedBookmarks())).toEqual([]);
    await expect(popup.getByRole("button", { name: "Undo" })).toBeFocused();
    await popup.keyboard.press("ControlOrMeta+z");
    await expect(popup.getByRole("status")).toHaveText("Saved");
    await expect.poll(async () => live(await storedBookmarks()).length).toBe(1);
    await expect(popup.getByLabel("Title")).toBeFocused();
  });

  test("Delete outside a control removes the bookmark, and in the title deletes text", async ({ openPopup, storedBookmarks }) => {
    const popup = await openPopup(article);
    await expectSaved(popup);
    const title = popup.getByLabel("Title");
    await popup.keyboard.press("Delete");
    await expect(title).toHaveValue("");
    await expect(popup.getByRole("status")).toHaveText("Saved");
    await popup.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await popup.keyboard.press("Delete");
    await expect(popup.getByRole("status")).toHaveText("Removed");
    await expect.poll(async () => live(await storedBookmarks())).toEqual([]);
  });

  test("a double click and a held Enter on Undo save undo the save once", async ({ openPopup, storedBookmarks }) => {
    const popup = await openPopup(article);
    await expectSaved(popup);
    // The second click lands on the Undo that takes Undo save's place, which would restore the bookmark.
    await popup.getByRole("button", { name: "Undo save" }).dblclick();
    await expect(popup.getByRole("status")).toHaveText("Removed");
    await popup.waitForTimeout(300);
    await expect(popup.getByRole("status")).toHaveText("Removed");
    expect(live(await storedBookmarks())).toEqual([]);
    await popup.close();

    const again = await openPopup(article);
    await expectSaved(again);
    await again.getByRole("button", { name: "Undo save" }).focus();
    await again.keyboard.down("Enter");
    await expect(again.getByRole("status")).toHaveText("Removed");
    await expect(again.getByRole("button", { name: "Undo" })).toBeFocused();
    await again.keyboard.down("Enter");
    await again.keyboard.up("Enter");
    await again.waitForTimeout(300);
    await expect(again.getByRole("status")).toHaveText("Removed");
    expect(live(await storedBookmarks())).toEqual([]);
  });

  for (const height of [400, 320]) {
    test(`in a window ${height} pixels high the header and the footer stay in view while the body scrolls`, async ({ openPopup }) => {
      const popup = await openPopup(article);
      await expectSaved(popup);
      // An action popup's window takes no metrics override, so the body stands in for a shorter window: it scrolls in a box `height` pixels high.
      await popup.evaluate((height) => {
        document.documentElement.style.overflow = "hidden";
        document.body.style.height = `${height}px`;
        document.body.style.overflowY = "auto";
      }, height);
      const inView = async (locator: ReturnType<Page["locator"]>) => {
        const box = await locator.boundingBox();
        return box !== null && box.y >= 0 && box.y + box.height <= height;
      };
      const pinned = [popup.getByRole("status"), popup.getByRole("button", { name: "Undo save" }), popup.getByRole("button", { name: "Open bkmrk" })];
      for (const scroll of [0, 10_000]) {
        await popup.evaluate((top) => document.body.scrollTo(0, top), scroll);
        for (const locator of pinned) expect(await inView(locator), `scrolled to ${scroll}`).toBe(true);
      }
      expect(await popup.evaluate(() => document.body.scrollTop)).toBeGreaterThan(0);
      await popup.evaluate(() => document.body.scrollTo(0, 0));
      await popup.getByLabel("Note").click();
      await expect(popup.getByLabel("Note")).toBeFocused();
      expect(await inView(popup.getByLabel("Note"))).toBe(true);
      for (const locator of pinned) expect(await inView(locator)).toBe(true);
    });
  }

  test("nothing moves as the page's text, thumbnail, and posts arrive, and the popup fits without scrolling", async ({ context, openPopup, postServer }) => {
    const page = await context.newPage();
    await page.goto(postServer.serve("https://x.com/i/bookmarks?stable", "posts/x/bookmarks.html"));
    const popup = await openPopup(page);
    const controls = [
      popup.getByRole("button", { name: "Save posts", exact: true }),
      popup.getByLabel("Title"),
      popup.getByRole("button", { name: "Star" }),
      popup.getByRole("combobox", { name: "Tags" }),
      popup.getByLabel("Note"),
      popup.getByRole("button", { name: "Undo save" }),
      popup.getByRole("button", { name: "Open bkmrk" }),
    ];
    const boxes = () => Promise.all(controls.map((control) => control.boundingBox()));
    await expect(popup.getByRole("status")).toHaveText("Saved");
    const first = await boxes();
    expect(first.every((box) => box !== null)).toBe(true);
    await expect(textSaved(popup)).toBeVisible();
    await expect(popup.locator(".thumb img")).toBeVisible();
    await popup.waitForTimeout(500);
    expect(await boxes()).toEqual(first);
    const size = await popup.evaluate(() => {
      const main = document.querySelector("main") as HTMLElement;
      return { width: main.getBoundingClientRect().width, height: main.getBoundingClientRect().height, scroll: main.scrollHeight - main.clientHeight };
    });
    expect(size).toMatchObject({ width: 366, scroll: 0 });
    expect(size.height).toBeLessThanOrEqual(600);
  });
});

test("the popup saves the active tab of its own window", async ({ context, openPopup, pageServer }) => {
  const first = await context.newPage();
  await first.goto(pageServer.url("article.html"));
  const cdp = await context.browser()?.newBrowserCDPSession();
  if (cdp === undefined) throw new Error("the persistent context has no browser to open a CDP session on");
  const [second] = await Promise.all([
    context.waitForEvent("page"),
    cdp.send("Target.createTarget", { url: pageServer.url("second.html"), newWindow: true }),
  ]);
  await second.waitForLoadState();
  for (const [page, title] of [
    [second, "A second article"],
    [first, "A test article"],
  ] as const) {
    const popup = await openPopup(page);
    await expectSaved(popup);
    await expect(popup.getByLabel("Title")).toHaveValue(title);
    await expect(popup.getByTitle(page.url(), { exact: true })).toBeVisible();
    await popup.close();
  }
  await cdp.detach();
});

test("the background makes saved and edited strings with an unpaired surrogate well-formed", async ({ extensionPage, storedBookmarks }) => {
  const saved = await extensionPage.evaluate(() =>
    chrome.runtime.sendMessage({ type: "save", address: "https://example.com/\uD83D", title: "Broken \uD83D title" }),
  );
  const address = "https://example.com/%EF%BF%BD";
  expect(saved).toMatchObject({ ok: true, result: { status: "created", bookmark: { address, title: "Broken \uFFFD title" } } });
  expect(await storedBookmarks()).toMatchObject([{ address, title: "Broken \uFFFD title" }]);

  const id = (await storedBookmarks())[0]?.id;
  const edited = await editFrom(extensionPage, [
    { type: "draft", id, set: { title: "Edited \uDC00 title" } },
    { type: "commit", seq: 1 },
  ]);
  expect(edited).toMatchObject({ seq: 1, ok: true, result: { status: "saved", bookmark: { title: "Edited \uFFFD title" } } });
  expect(await storedBookmarks()).toMatchObject([{ title: "Edited \uFFFD title" }]);
});

test("the background ignores malformed messages", async ({ extensionPage, storedBookmarks, storedLog }) => {
  const saved = await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "save", address: "https://example.com/", title: "Saved" }));
  expect(saved).toMatchObject({ ok: true, result: { status: "created" } });
  const id = (await storedBookmarks())[0]?.id;
  const malformed = [
    null,
    "commit",
    { type: "draft", id, set: { title: "Valid" } },
    { type: "commit" },
    { type: "remove", id },
    { type: "remove", seq: 1 },
    { type: "rename", seq: 2, id },
    { type: "draft", id: 42, set: { title: "Wrong id" } },
    { type: "draft", id, set: { title: 42 } },
    { type: "draft", id, set: { text: "Not editable" } },
    { type: "draft", id, set: { tags: ["not", "a", "draft", "field"] } },
    { type: "update", id, add: { tags: ["no seq"] } },
    { type: "update", seq: 4, id, add: { tags: "not a list" } },
    { type: "update", seq: 5, id, add: { title: ["not a member"] } },
    { type: "update", seq: 6, id, archived: "yes" },
    { type: "update", seq: 7, id: 42, archived: true },
    { type: "draft", id, set: null },
    { type: "draft", id, title: "Without set" },
  ];
  const replies = await extensionPage.evaluate(
    ([name, malformed]) =>
      new Promise<unknown[]>((resolve) => {
        const replies: unknown[] = [];
        const port = chrome.runtime.connect({ name });
        port.onMessage.addListener((reply) => {
          replies.push(reply);
          if ((reply as { seq?: unknown }).seq === 3) resolve(replies);
        });
        for (const message of malformed) port.postMessage(message);
        port.postMessage({ type: "commit", seq: 3 });
      }),
    [EDIT_PORT, malformed] as const,
  );
  expect(replies).toMatchObject([{ seq: 3, ok: true, result: { status: "saved", bookmark: { title: "Valid" } } }]);
  expect(replies).toHaveLength(1);

  const requests = [
    { address: "https://example.com/other", title: "No type" },
    { type: "search" },
    { type: "search", query: 42 },
    { type: "bookmarks", ids: "not a list" },
    { type: "bookmarks", ids: [42] },
    { type: "search", query: "", view: { type: "collection" } },
    { type: "search", query: "", view: { type: "everything" } },
    { type: "summary", ids: "not a list" },
    { type: "bulk", ids: [id], action: { type: "addTag" } },
    { type: "bulk", ids: [id], action: { type: "explode" } },
    { type: "bulk", ids: id, action: { type: "archive" } },
    { type: "createCollection", name: 42, parent: null },
    { type: "createCollection", name: "No parent field" },
    { type: "renameCollection", id: 42, name: "Name" },
    { type: "moveCollection", id, parent: 42 },
    { type: "deleteCollection" },
    { type: "renameTag", from: "a" },
    { type: "removeTag", tag: ["a"] },
    null,
  ];
  for (const message of requests) expect(await extensionPage.evaluate((message) => chrome.runtime.sendMessage(message), message)).toBeUndefined();
  expect(await storedBookmarks()).toMatchObject([{ title: "Valid", deleted: false }]);
  // The save and the title.
  expect(await storedLog()).toHaveLength(2);
});

test("a page that can't be saved shows a message and stores nothing", async ({ context, openPopup, storedBookmarks }) => {
  const page = await context.newPage();
  await page.goto("data:text/html,<title>Data page</title>");
  const popup = await openPopup(page);
  await expect(popup.getByRole("status")).toHaveText("Only web pages can be saved");
  await expect(popup.getByLabel("Title")).toHaveCount(0);
  await expect(popup.getByRole("button", { name: "Open bkmrk" })).toBeFocused();
  expect(await storedBookmarks()).toEqual([]);
});
