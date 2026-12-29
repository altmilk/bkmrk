import type { Page, Worker } from "@playwright/test";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Cdp, type ChromeApi, databaseRows, expect, test } from "./fixtures.ts";
import { readLibrary, seedLibrary, type WithStore } from "./library.ts";

declare const chrome: ChromeApi & {
  permissions: { contains(permissions: { permissions: string[] }): Promise<boolean> };
  alarms: { create(name: string, info: { when: number }): Promise<void>; get(name: string): Promise<{ periodInMinutes?: number } | undefined> };
  downloads: { download(options: { url: string; filename: string }): Promise<number>; search(query: { id: number }): Promise<{ state: string }[]> };
};

const today = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
};

const backupFile = (downloadDir: string) => path.join(downloadDir, "bkmrk", `bkmrk-backup-${today()}.json`);

const DAY = 24 * 60 * 60 * 1000;

interface BackupRow {
  last?: { time: number; file: string; bytes: number };
  failure?: { time: number; reason: string; detail?: string };
  stamp?: string;
}

async function backupRow(page: Page): Promise<BackupRow | undefined> {
  const rows = (await databaseRows(page)).meta as { key: string; value: unknown }[];
  return rows.find((row) => row.key === "backup")?.value as BackupRow | undefined;
}

async function lastFile(page: Page, downloadDir: string): Promise<string> {
  const file = (await backupRow(page))?.last?.file;
  if (file === undefined) throw new Error("no backup is recorded");
  return path.join(downloadDir, "bkmrk", file);
}

const backupSection = (manager: Page) => manager.getByRole("region", { name: "Backups" });
const lastBackup = (manager: Page) => backupSection(manager).getByRole("status");
const lastText = (file: string) => new RegExp(`^Today, .+ · ${file.replace(/[.()]/g, "\\$&")} · [\\d.,]+ (bytes|KB)$`);

async function openSettings(manager: Page): Promise<void> {
  await manager.getByRole("treeitem", { name: "Settings" }).click();
  await expect(manager.getByRole("heading", { name: "Settings", level: 2 })).toBeVisible();
  await manager.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Backups" }).click();
  await expect(manager).toHaveURL(/\?view=settings&section=backups$/);
}

async function chooseBackups(manager: Page, choice: "Off" | "Daily" | "Weekly"): Promise<void> {
  const button = backupSection(manager).getByRole("group", { name: "Automatic backups" }).getByRole("button", { name: choice });
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
}

async function fireAlarm(serviceWorker: Worker): Promise<void> {
  await serviceWorker.evaluate(() => chrome.alarms.create("backup", { when: Date.now() }));
  await expect.poll(() => serviceWorker.evaluate(async () => (await chrome.alarms.get("backup"))?.periodInMinutes), { timeout: 30_000 }).toBe(60);
}

function storeRows(withStore: WithStore, rows: Record<string, unknown>): Promise<void> {
  return withStore(async (store, rows) => {
    for (const [key, value] of Object.entries(rows)) await store.db.meta.put({ key, value });
  }, rows);
}

async function removeAll(withStore: WithStore): Promise<void> {
  await withStore(async (store) => {
    const live = (record: { deleted: boolean }) => !record.deleted;
    await store.apply(
      [
        ...(await store.db.bookmarks.toArray()).filter(live).map((record) => ({ kind: "bookmark" as const, type: "delete" as const, id: record.id })),
        ...(await store.db.collections.toArray()).filter(live).map((record) => ({ kind: "collection" as const, type: "delete" as const, id: record.id })),
      ],
      { actor: { type: "user" } },
    );
  }, null);
}

test.describe("automatic backups", () => {
  test.use({ downloadsGranted: true });

  test("turning backups on writes a backup that imports back to the same library, and Back up now writes the day's file again under a free name and removes the earlier one", async ({ openManager, withStore, downloadDir, extensionPage }) => {
    await seedLibrary(withStore, {
      collections: [{ name: "Work" }, { name: "Plans", parent: "Work" }],
      bookmarks: [
        { address: "https://example.com/plan", title: "Project plan", notes: "Due Friday", tags: ["work"], collections: ["Plans"], text: "The plan's page text.", age: 3 },
        { address: "https://example.com/old", title: "Old page", archived: true, age: 9 },
      ],
    });
    const original = await readLibrary(withStore);
    const manager = await openManager();
    await openSettings(manager);
    const section = backupSection(manager);
    await expect(section.getByRole("group", { name: "Automatic backups" }).getByRole("button", { name: "Daily" })).toHaveAccessibleDescription("Your browser will ask to let bkmrk save files.");
    await expect(section.getByText("Import a backup file.")).toBeVisible();
    await section.getByText("Details", { exact: true }).click();
    await expect(section.getByRole("definition")).toHaveText([
      "Your bookmarks with their page text, collections, tags, notes, and stars, and whether they're archived. Also your saved searches and rules.",
      "History, removed bookmarks, settings, thumbnails, and icons.",
      "Come back turned off, without network access.",
    ]);
    await chooseBackups(manager, "Daily");
    await expect(lastBackup(manager)).toHaveText(lastText(`bkmrk-backup-${today()}.json`));
    await expect(section.getByRole("group", { name: "Automatic backups" }).getByRole("button", { name: "Daily" })).toHaveAccessibleDescription("One file a day in Downloads/bkmrk. bkmrk keeps the newest 7.");
    const first = JSON.parse(await readFile(backupFile(downloadDir), "utf8")) as { format: string; version: number; pageText: boolean; bookmarks: { address: string; text?: string }[] };
    expect(first).toMatchObject({ format: "bkmrk", version: 2, pageText: true });
    expect(first.bookmarks.find((bookmark) => bookmark.address === "https://example.com/plan")?.text).toBe("The plan's page text.");
    const row = await backupRow(extensionPage);
    expect(row?.last?.bytes).toBe((await stat(backupFile(downloadDir))).size);

    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/new", title: "New page" }] });
    await section.getByRole("button", { name: "Back up now" }).click();
    await expect.poll(async () => (await backupRow(extensionPage))?.last?.time).toBeGreaterThan(row?.last?.time ?? 0);
    await expect.poll(() => readdir(path.join(downloadDir, "bkmrk"))).toEqual([`bkmrk-backup-${today()} (1).json`]);
    await expect(lastBackup(manager)).toHaveText(lastText(`bkmrk-backup-${today()} (1).json`));
    const second = JSON.parse(await readFile(await lastFile(extensionPage, downloadDir), "utf8")) as { bookmarks: { address: string }[] };
    expect(second.bookmarks.map((bookmark) => bookmark.address).sort()).toEqual(["https://example.com/new", "https://example.com/old", "https://example.com/plan"]);

    await withStore(async (store) => {
      const id = (await store.db.bookmarks.toArray()).find((bookmark) => bookmark.address === "https://example.com/new")?.id;
      if (id !== undefined) await store.apply([{ kind: "bookmark", type: "delete", id }], { actor: { type: "user" } });
    }, null);
    const restoreFile = await lastFile(extensionPage, downloadDir);
    await writeFile(restoreFile, JSON.stringify({ ...second, bookmarks: second.bookmarks.filter((bookmark) => bookmark.address !== "https://example.com/new") }));
    await removeAll(withStore);
    await section.getByRole("link", { name: "Import and export" }).click();
    await expect(manager).toHaveURL(/\?view=settings&section=import-export$/);
    await expect(manager.getByRole("heading", { name: "Import and export" })).toBeFocused();
    const chooser = manager.waitForEvent("filechooser");
    await manager.getByRole("button", { name: "Choose a file" }).click();
    await (await chooser).setFiles(restoreFile);
    await manager.getByRole("button", { name: "Import 2 bookmarks" }).click();
    await expect(manager.getByRole("region", { name: "Import", exact: true }).getByRole("status").getByRole("paragraph")).toHaveText(["Imported 2 new bookmarks", "Created 2 collections and 1 tag."]);
    expect(await readLibrary(withStore)).toEqual(original);
  });

  test("the alarm writes a due backup with no page open, writes none when nothing changed, and Settings shows a failure until the next alarm's backup succeeds", async ({ openManager, withStore, downloadDir, extensionPage, serviceWorker }) => {
    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/a", title: "A" }] });
    const old = Date.now() - 2 * DAY;
    await storeRows(withStore, { settings: { backup: "daily" }, backup: { last: { time: old, file: "bkmrk-backup-old.json", bytes: 10 }, stamp: "0" } });
    await fireAlarm(serviceWorker);
    await expect.poll(async () => (await backupRow(extensionPage))?.last?.time).toBeGreaterThan(old);
    const written = JSON.parse(await readFile(backupFile(downloadDir), "utf8")) as { bookmarks: { address: string }[] };
    expect(written.bookmarks.map((bookmark) => bookmark.address)).toEqual(["https://example.com/a"]);

    const row = (await backupRow(extensionPage)) as BackupRow;
    await storeRows(withStore, { backup: { ...row, last: { ...row.last, time: old } } });
    await fireAlarm(serviceWorker);
    expect((await backupRow(extensionPage))?.last?.time).toBe(old);
    await expect(readdir(path.join(downloadDir, "bkmrk"))).resolves.toEqual([`bkmrk-backup-${today()}.json`]);

    // Chrome checks that a file exists at most every few seconds, so a check just after the last one waits for the next alarm.
    await rm(backupFile(downloadDir));
    await expect
      .poll(
        async () => {
          await fireAlarm(serviceWorker);
          return (await backupRow(extensionPage))?.last?.time;
        },
        { timeout: 40_000, intervals: [3_000] },
      )
      .toBeGreaterThan(old);
    await expect.poll(() => readdir(path.join(downloadDir, "bkmrk"))).toEqual([`bkmrk-backup-${today()}.json`]);
    const again = (await backupRow(extensionPage)) as BackupRow;

    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/b", title: "B" }] });
    const recent = Date.now() - DAY / 2;
    await storeRows(withStore, { backup: { ...again, last: { ...again.last, time: recent } } });
    await fireAlarm(serviceWorker);
    expect((await backupRow(extensionPage))?.last?.time).toBe(recent);

    // A file where the folder belongs fails the download for every user; folder permissions wouldn't stop root.
    await rm(path.join(downloadDir, "bkmrk"), { recursive: true });
    await writeFile(path.join(downloadDir, "bkmrk"), "");
    const manager = await openManager();
    await openSettings(manager);
    const section = backupSection(manager);
    await section.getByRole("button", { name: "Back up now" }).click();
    await expect(lastBackup(manager)).toHaveText(/^Failed today, .+\. The browser couldn't write the file\. bkmrk will try again within the hour\.$/);
    expect((await backupRow(extensionPage))?.failure).toEqual({ time: expect.any(Number), reason: "download", detail: "FILE_FAILED" });
    const list = await openManager();
    const strip = list.getByRole("note");
    await expect(strip).toHaveText(/^The last backup failed\./);
    await strip.getByRole("button", { name: "See why" }).click();
    await expect(list).toHaveURL(/\?view=settings&section=backups$/);
    await list.goBack();
    await expect(strip).toBeVisible();
    await rm(path.join(downloadDir, "bkmrk"));
    await fireAlarm(serviceWorker);
    await expect(lastBackup(manager)).toHaveText(lastText(`bkmrk-backup-${today()}.json`));
    await expect(strip).toBeHidden();
    expect((await backupRow(extensionPage))?.failure).toBeUndefined();
    const retried = JSON.parse(await readFile(backupFile(downloadDir), "utf8")) as { bookmarks: { address: string }[] };
    expect(retried.bookmarks.map((bookmark) => bookmark.address).sort()).toEqual(["https://example.com/a", "https://example.com/b"]);
  });

  test("pruning the history neither makes a backup due nor keeps a due one from being written", async ({ withStore, extensionPage, serviceWorker }) => {
    const { bookmarks } = await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/a", title: "A" }] });
    const tag = (tag: string) => withStore(async (store, { id, tag }) => void (await store.apply([{ kind: "bookmark", type: "update", id: id as never, add: { tags: [tag] } }], { actor: { type: "user" } })), { id: bookmarks[0], tag });
    await tag("one");
    await tag("two");
    const old = Date.now() - 2 * DAY;
    await storeRows(withStore, { settings: { backup: "daily" }, backup: { last: { time: old, file: "bkmrk-backup-old.json", bytes: 10 }, stamp: "0" } });
    await fireAlarm(serviceWorker);
    await expect.poll(async () => (await backupRow(extensionPage))?.last?.time).toBeGreaterThan(old);
    const row = (await backupRow(extensionPage)) as BackupRow;

    // A cap that keeps only the user's newest group keeps the newest stamp, which the backup holds: a due backup finds nothing changed.
    const prune = () => withStore((store) => store.pruneLog({ keptBytes: 1 }), null);
    expect((await prune()).groups).toBe(2);
    await storeRows(withStore, { backup: { ...row, last: { ...row.last, time: old } } });
    await fireAlarm(serviceWorker);
    expect((await backupRow(extensionPage))?.last?.time).toBe(old);

    await tag("three");
    expect((await prune()).groups).toBe(1);
    await fireAlarm(serviceWorker);
    await expect.poll(async () => (await backupRow(extensionPage))?.last?.time).toBeGreaterThan(old);
    expect((await backupRow(extensionPage))?.stamp).not.toBe(row.stamp);
  });

  test("a backup whose parts the offscreen document loses fails and keeps the day's earlier file", async ({ withStore, serviceWorker, extensionPage, downloadDir, expectError }) => {
    expectError(/writing a backup failed: Error: the offscreen document holds no such file/);
    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/a", title: "A", text: "Page text of A." }] });
    await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "backupNow" }));
    const good = await readFile(backupFile(downloadDir), "utf8");
    const before = await backupRow(extensionPage);
    // 600 bookmarks of 30,000 code units of text each send several parts; the document closes and a new one opens after the first.
    await withStore(async (store) => {
      for (let i = 0; i < 600; i += 100)
        await store.apply(
          Array.from({ length: 100 }, (_, j) => ({ kind: "bookmark" as const, type: "create" as const, id: store.newId(), set: { address: `https://example.com/big/${i + j}`, title: `Big ${i + j}`, notes: "", archived: false, text: `${i + j} ${"word ".repeat(6_000)}` }, add: { tags: [], collections: [] } })),
          { actor: { type: "user" } },
        );
    }, null);
    await serviceWorker.evaluate(() => {
      const send = chrome.runtime.sendMessage.bind(chrome.runtime) as (message: unknown) => Promise<unknown>;
      let parts = 0;
      (chrome.runtime as { sendMessage: unknown }).sendMessage = async (message: { type?: string }) => {
        const reply = await send(message);
        if (message.type === "filePart" && ++parts === 1) {
          const offscreen = (chrome as unknown as { offscreen: { closeDocument(): Promise<void>; createDocument(options: object): Promise<void> } }).offscreen;
          await offscreen.closeDocument();
          await offscreen.createDocument({ url: (chrome.runtime as unknown as { getURL(path: string): string }).getURL("offscreen.html"), reasons: ["WORKERS"], justification: "test" });
        }
        return reply;
      };
    });
    const reply = (await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "backupNow" }))) as { result: { status: string } };
    expect(reply.result.status).toBe("failed");
    const row = await backupRow(extensionPage);
    expect(row?.failure?.reason).toBe("failed");
    expect(row?.last).toEqual(before?.last);
    expect(await readdir(path.join(downloadDir, "bkmrk"))).toEqual([`bkmrk-backup-${today()}.json`]);
    expect(await readFile(backupFile(downloadDir), "utf8")).toBe(good);
  });

  test("a file whose size the browser reports otherwise is removed, fails the backup, and keeps the earlier file", async ({ withStore, serviceWorker, extensionPage, downloadDir }) => {
    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/a", title: "A" }] });
    await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "backupNow" }));
    const good = await readFile(backupFile(downloadDir), "utf8");
    const before = await backupRow(extensionPage);
    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/b", title: "B" }] });
    await serviceWorker.evaluate(() => {
      const downloads = (chrome as unknown as { downloads: { search(query: { id?: number }): Promise<{ fileSize: number; bytesReceived: number; state: string }[]> } }).downloads;
      const search = downloads.search.bind(downloads);
      downloads.search = async (query) => (await search(query)).map((item) => (item.state === "complete" ? { ...item, fileSize: item.fileSize - 1, bytesReceived: item.bytesReceived - 1 } : item));
    });
    const reply = (await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "backupNow" }))) as { result: { status: string } };
    expect(reply.result.status).toBe("failed");
    const row = await backupRow(extensionPage);
    expect(row?.failure?.reason).toBe("unverified");
    expect(row?.last).toEqual(before?.last);
    await expect.poll(() => readdir(path.join(downloadDir, "bkmrk"))).toEqual([`bkmrk-backup-${today()}.json`]);
    expect(await readFile(backupFile(downloadDir), "utf8")).toBe(good);
  });

  test("keeps the newest 7 backup files it wrote, one a day, and leaves every other file in the folder", async ({ withStore, serviceWorker, extensionPage, downloadDir }) => {
    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/a", title: "A" }] });
    await mkdir(path.join(downloadDir, "bkmrk"), { recursive: true });
    await writeFile(path.join(downloadDir, "bkmrk", "bkmrk-backup-2020-01-01.json"), "{}");
    await writeFile(path.join(downloadDir, "bkmrk", "notes.txt"), "mine");
    const names: string[] = [];
    for (let day = 0; day < 9; day++) {
      if (day > 0)
        await serviceWorker.evaluate((ms) => {
          const now = Date.now.bind(Date);
          Date.now = () => now() + ms;
        }, DAY);
      const reply = (await extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "backupNow" }))) as { result: { status: string } };
      expect(reply.result.status).toBe("saved");
      names.push((await backupRow(extensionPage))?.last?.file as string);
    }
    expect(new Set(names).size).toBe(9);
    await expect.poll(async () => (await readdir(path.join(downloadDir, "bkmrk"))).sort()).toEqual(["bkmrk-backup-2020-01-01.json", "notes.txt", ...names.slice(2)].sort());
    const row = (await backupRow(extensionPage)) as BackupRow & { files: { file: string }[] };
    expect(row.files.map((file) => file.file)).toEqual(names.slice(2));
  });

  test("leaves another download that has a recorded backup's id alone", async ({ withStore, extensionPage, serviceWorker, downloadDir }) => {
    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/a", title: "A" }] });
    const backUp = () => extensionPage.evaluate(() => chrome.runtime.sendMessage({ type: "backupNow" }));
    await backUp();
    // A file of the user's, whose download has the id the row holds for the backup, as when the browser numbers downloads from the start again.
    const id = await serviceWorker.evaluate(async () => {
      const id = await chrome.downloads.download({ url: "data:text/plain,mine", filename: "thesis.txt" });
      while ((await chrome.downloads.search({ id }))[0]?.state !== "complete") await new Promise((resolve) => setTimeout(resolve, 50));
      return id;
    });
    await withStore(async (store, id) => {
      const row = (await store.db.meta.get("backup"))?.value as { files: { id: number }[] };
      await store.db.meta.put({ key: "backup", value: { ...row, files: row.files.map((file) => ({ ...file, id })) } });
    }, id);
    expect(((await backUp()) as { result: { status: string } }).result.status).toBe("saved");
    expect(await readdir(downloadDir)).toContain("thesis.txt");
    expect(await readFile(path.join(downloadDir, "thesis.txt"), "utf8")).toBe("mine");
    expect(await serviceWorker.evaluate((id) => chrome.downloads.search({ id }), id)).toHaveLength(1);
  });

  test("the offscreen document drops a file 15 minutes after the last message about it", async ({ serviceWorker, userDataDir, extensionId }) => {
    await serviceWorker.evaluate(async () => {
      const api = (chrome as unknown as { offscreen: { hasDocument(): Promise<boolean>; createDocument(options: object): Promise<void> } }).offscreen;
      if (!(await api.hasDocument())) await api.createDocument({ url: (chrome.runtime as unknown as { getURL(path: string): string }).getURL("offscreen.html"), reasons: ["WORKERS"], justification: "test" });
    });
    const cdp = await Cdp.connect(userDataDir);
    try {
      const { targetInfos } = (await cdp.send("Target.getTargets")) as { targetInfos: { targetId: string; url: string }[] };
      const target = targetInfos.find((info) => info.url === `chrome-extension://${extensionId}/offscreen.html`);
      if (target === undefined) throw new Error("no offscreen document");
      const { sessionId } = (await cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: true })) as { sessionId: string };
      const evaluate = async (expression: string) => ((await cdp.send("Runtime.evaluate", { expression, returnByValue: true }, sessionId)) as { result: { value: unknown } }).result.value;
      await evaluate(`(() => {
        const set = setTimeout, clear = clearTimeout, deadlines = new Map();
        let next = 1e9;
        globalThis.setTimeout = (callback, ms, ...args) => ms === 900000 ? (deadlines.set(++next, callback), next) : set(callback, ms, ...args);
        globalThis.clearTimeout = (id) => deadlines.delete(id) || clear(id);
        globalThis.runDeadlines = () => { const due = [...deadlines.values()]; deadlines.clear(); for (const callback of due) callback(); return due.length; };
      })()`);
      const send = (message: object) => serviceWorker.evaluate((message) => chrome.runtime.sendMessage({ target: "bkmrk-offscreen", file: "held", ...message }), message) as Promise<{ ok: boolean; error?: string }>;
      expect(await send({ type: "fileStart" })).toEqual({ ok: true });
      expect(await send({ type: "filePart", index: 0, data: "{" })).toEqual({ ok: true });
      expect(await send({ type: "filePart", index: 1, data: "}" })).toEqual({ ok: true });
      expect(await evaluate("runDeadlines()")).toBe(1);
      expect(await send({ type: "filePart", index: 2, data: "" })).toEqual({ ok: false, error: "the offscreen document holds no such file" });
      expect(await send({ type: "fileStart" })).toEqual({ ok: true });
      expect(await send({ type: "fileRevoke" })).toEqual({ ok: true });
      expect(await evaluate("runDeadlines()")).toBe(0);
    } finally {
      cdp.close();
    }
  });

  test("losing the downloads grant while backups are on fails the backup, and Settings offers Allow saving files", async ({ openManager, withStore, extensionPage }) => {
    const holds = () => extensionPage.evaluate(() => chrome.permissions.contains({ permissions: ["downloads"] }));
    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/a", title: "A" }] });
    const manager = await openManager();
    await openSettings(manager);
    const section = backupSection(manager);
    await chooseBackups(manager, "Daily");
    await expect(lastBackup(manager)).toHaveText(lastText(`bkmrk-backup-${today()}.json`));
    expect(await holds()).toBe(true);

    await extensionPage.evaluate(() => (chrome.permissions as unknown as { remove(permissions: { permissions: string[] }): Promise<boolean> }).remove({ permissions: ["downloads"] }));
    await expect(lastBackup(manager)).toHaveText(/^Failed today, .+\. bkmrk no longer has permission to save files\.$/);
    expect((await backupRow(extensionPage))?.failure?.reason).toBe("permission");
    // Headless Chromium can't answer the prompt the button opens, so the test stops at the button.
    await expect(section.getByRole("button", { name: "Allow saving files" })).toBeVisible();
  });

  test("an alarm without the permission records the failure even when no backup is due, and a last backup in the future counts as due", async ({ withStore, extensionPage, serviceWorker, downloadDir }) => {
    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/a", title: "A" }] });
    const recent = Date.now() - 60_000;
    await storeRows(withStore, { settings: { backup: "daily" }, backup: { last: { time: recent, file: "bkmrk-backup-old.json", bytes: 10 }, stamp: "0" } });
    await serviceWorker.evaluate(() => {
      const permissions = chrome.permissions as unknown as { contains(permissions: object): Promise<boolean> };
      const contains = permissions.contains.bind(permissions);
      Object.assign(globalThis, { restorePermissions: () => (permissions.contains = contains) });
      permissions.contains = async () => false;
    });
    await fireAlarm(serviceWorker);
    expect((await backupRow(extensionPage))?.failure?.reason).toBe("permission");
    await serviceWorker.evaluate(() => (globalThis as unknown as { restorePermissions(): void }).restorePermissions());

    const future = Date.now() + 2 * DAY;
    await storeRows(withStore, { backup: { last: { time: future, file: "bkmrk-backup-old.json", bytes: 10 }, stamp: "0" } });
    await fireAlarm(serviceWorker);
    await expect.poll(async () => (await backupRow(extensionPage))?.last?.time).toBeLessThan(future);
    expect(await readdir(path.join(downloadDir, "bkmrk"))).toEqual([`bkmrk-backup-${today()}.json`]);
  });

  test("Back up now during an alarm's run that finds nothing due still writes a backup", async ({ openManager, withStore, extensionPage, serviceWorker, downloadDir }) => {
    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/a", title: "A" }] });
    const recent = Date.now() - 60_000;
    await storeRows(withStore, { settings: { backup: "daily" }, backup: { last: { time: recent, file: "bkmrk-backup-old.json", bytes: 10 }, stamp: "0" } });
    const manager = await openManager();
    await openSettings(manager);
    await serviceWorker.evaluate(() => {
      const permissions = chrome.permissions as unknown as { contains(permissions: object): Promise<boolean> };
      const contains = permissions.contains.bind(permissions);
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      Object.assign(globalThis, { releaseCheck: release, checkHeld: false });
      permissions.contains = async (asked) => {
        permissions.contains = contains;
        Object.assign(globalThis, { checkHeld: true });
        await held;
        return contains(asked);
      };
    });
    await serviceWorker.evaluate(() => chrome.alarms.create("backup", { when: Date.now() }));
    await expect.poll(() => serviceWorker.evaluate(() => (globalThis as unknown as { checkHeld: boolean }).checkHeld)).toBe(true);
    await backupSection(manager).getByRole("button", { name: "Back up now" }).click();
    // Time for the request to reach the background and join the held run.
    await manager.waitForTimeout(1_000);
    await serviceWorker.evaluate(() => (globalThis as unknown as { releaseCheck(): void }).releaseCheck());
    await expect.poll(async () => (await backupRow(extensionPage))?.last?.time, { timeout: 30_000 }).toBeGreaterThan(recent);
    expect(await readdir(path.join(downloadDir, "bkmrk"))).toEqual([`bkmrk-backup-${today()}.json`]);
  });

  test("turning backups off gives up the downloads permission and the alarm", async ({ openManager, extensionPage, serviceWorker }) => {
    const manager = await openManager();
    await openSettings(manager);
    const section = backupSection(manager);
    await chooseBackups(manager, "Weekly");
    await expect(lastBackup(manager)).toHaveText(lastText(`bkmrk-backup-${today()}.json`));
    expect(await serviceWorker.evaluate(async () => (await chrome.alarms.get("backup"))?.periodInMinutes)).toBe(60);
    await chooseBackups(manager, "Off");
    await expect.poll(() => extensionPage.evaluate(() => chrome.permissions.contains({ permissions: ["downloads"] }))).toBe(false);
    expect(await serviceWorker.evaluate(() => chrome.alarms.get("backup"))).toBeUndefined();
    await expect(section.getByRole("button", { name: "Back up now" })).toBeHidden();
  });
});

test.describe("a downloads grant nothing holds", () => {
  test.use({ downloadsGranted: "unheld" });

  test("the background gives it up when it starts while backups are off", async ({ extensionPage }) => {
    await expect.poll(() => extensionPage.evaluate(() => chrome.permissions.contains({ permissions: ["downloads"] }))).toBe(false);
  });
});

test.describe("the backup reminder", () => {
  const bookmarks = (count: number) => Array.from({ length: count }, (_, i) => ({ address: `https://example.com/${i}`, title: `Page ${i}` }));
  const line = (manager: Page) => manager.getByRole("note");
  // The list's first search after the page opens starts the search engine, which opens its index or builds it.
  const listed = (manager: Page, status: string) => expect(manager.locator("#manager .status")).toHaveText(status, { timeout: 30_000 });

  test("shows past 50 bookmarks with no backup or export in 30 days, and a dismissal holds it back for 30 days", async ({ openManager, withStore, extensionPage }) => {
    await seedLibrary(withStore, { bookmarks: bookmarks(50) });
    let manager = await openManager();
    await listed(manager, "50 bookmarks");
    await expect(line(manager)).toBeHidden();

    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/more", title: "More" }] });
    await manager.reload();
    await expect(line(manager)).toHaveText(/^No backup yet\. Your library is only in this browser\./);
    await line(manager).getByRole("button", { name: "Export now" }).click();
    await expect(manager).toHaveURL(/\?view=settings&section=import-export$/);
    await expect(manager.getByRole("heading", { name: "Import and export" })).toBeFocused();
    await manager.goBack();
    await line(manager).getByRole("button", { name: "Dismiss" }).click();
    await expect(line(manager)).toBeHidden();
    const dismissed = ((await databaseRows(extensionPage)).meta as { key: string; value: number }[]).find((row) => row.key === "backupReminder")?.value;
    expect(dismissed).toBeGreaterThan(Date.now() - 60_000);
    await manager.reload();
    await listed(manager, "51 bookmarks");
    await expect(line(manager)).toBeHidden();

    await storeRows(withStore, { backupReminder: Date.now() - 31 * DAY });
    manager = await openManager();
    await expect(line(manager)).toBeVisible();
    await storeRows(withStore, { exported: Date.now() - 29 * DAY });
    await manager.reload();
    await listed(manager, "51 bookmarks");
    await expect(line(manager)).toBeHidden();
    await storeRows(withStore, { exported: Date.now() - 31 * DAY });
    await manager.reload();
    await expect(line(manager)).toHaveText(/^No backup in 30 days\. Your library is only in this browser\./);

    await line(manager).getByRole("button", { name: "Turn on backups" }).click();
    await expect(manager).toHaveURL(/\?view=settings&section=backups$/);
    await expect(manager.getByRole("heading", { name: "Backups" })).toBeFocused();
    await expect(backupSection(manager).getByRole("button", { name: "Off" })).toHaveAttribute("aria-pressed", "true");
    await expect(backupSection(manager).getByText("Backup files aren't encrypted, so anyone who can open them can read them. They stay on this device if you remove bkmrk.")).toBeVisible();
    expect(((await databaseRows(extensionPage)).meta as { key: string; value: unknown }[]).find((row) => row.key === "settings")?.value ?? {}).not.toMatchObject({ backup: "daily" });
    await manager.goBack();

    const exportedAt = async () => ((await databaseRows(extensionPage)).meta as { key: string; value: number }[]).find((row) => row.key === "exported")?.value;
    const exportJson = async () => {
      const download = manager.waitForEvent("download");
      await manager.getByRole("button", { name: "JSON", exact: true }).click();
      await download;
      await expect(manager.getByRole("status").filter({ hasText: /^Saved bkmrk-/ })).toBeVisible();
    };
    await seedLibrary(withStore, { bookmarks: [{ address: "https://example.com/text", title: "With text", text: "Some page text." }] });
    await manager.getByRole("treeitem", { name: "Settings" }).click();
    await manager.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Import and export" }).click();
    await exportJson();
    expect(await exportedAt()).toBeLessThan(Date.now() - 30 * DAY);
    await manager.getByRole("switch", { name: "Page text in JSON" }).check();
    await exportJson();
    expect(await exportedAt()).toBeGreaterThan(Date.now() - 60_000);
    await manager.getByRole("treeitem", { name: /^All( [\d,]+)?$/ }).click();
    // The seeded bookmark sent the page no change notice.
    await manager.reload();
    await listed(manager, "52 bookmarks");
    await expect(line(manager)).toBeHidden();
  });

  test("doesn't show while backups are on", async ({ openManager, withStore }) => {
    await seedLibrary(withStore, { bookmarks: bookmarks(60) });
    await storeRows(withStore, { settings: { backup: "weekly" } });
    const manager = await openManager();
    await listed(manager, "60 bookmarks");
    await expect(line(manager)).toBeHidden();
    await storeRows(withStore, { settings: { backup: "off" } });
    await manager.reload();
    await expect(line(manager)).toBeVisible();
  });
});
