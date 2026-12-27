// Backs up a library, restores the file into an empty profile, and compares
// the two. `BACKUP_SCALE=N` (`pnpm bench:backup`) also runs it with N bookmarks
// of the benchmark's corpus and prints the file's size, times, and peak memory.
import type { BrowserContext, Page } from "@playwright/test";
import { cp, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { rolldown } from "rolldown";
import { expect, launchExtension, storeOn, test, type Fixtures } from "./fixtures.ts";
import { seedLibrary } from "./library.ts";
import { sampleMemory, type MemoryPeaks } from "./memory.ts";

declare const chrome: { runtime: { sendMessage(message: unknown): Promise<unknown> } };

/** The most UTF-16 code units one part of a file carries to the offscreen document (`FILE_PART`, `lib/offscreen-file.ts`). */
const FILE_PART = 4 << 20;

interface Digest {
  bookmarks: number;
  textUnits: number;
  replacements: number;
  hash: string;
  collections: string[];
  searches: { name: string; query: string }[];
  rules: { name: string; code: string; enabled: boolean; permissions: string[] }[];
}

/**
 * The live library in a form two profiles can compare. With `prepared`, it
 * hashes each page text as a capture or an import stores it (`preparePageText`).
 */
function digest(withStore: Fixtures["withStore"], prepared = false): Promise<Digest> {
  return withStore(async (store, prepared, bundle) => {
    const live = (record: { deleted: boolean; stamps: { createdAt?: string } }) => record.stamps.createdAt !== undefined && !record.deleted;
    const collections = (await store.db.collections.toArray()).filter(live);
    const byId = new Map(collections.map((collection) => [collection.id as string, collection]));
    const path = (id: string): string => {
      const collection = byId.get(id);
      if (collection === undefined) return "?";
      return collection.parent === null ? collection.name : `${path(collection.parent)} / ${collection.name}`;
    };
    const bookmarks = (await store.db.bookmarks.toArray()).filter(live).sort((a, b) => (a.address < b.address ? -1 : 1));
    const hashes: string[] = [];
    let textUnits = 0;
    let replacements = 0;
    const hex = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    for (let i = 0; i < bookmarks.length; i += 500) {
      const batch = bookmarks.slice(i, i + 500);
      const texts = new Map((await store.textsOf(batch.map((bookmark) => bookmark.id))).map(({ bookmark, text }) => [bookmark.id, text]));
      const lines = batch.map((bookmark) => {
        const stored = texts.get(bookmark.id) ?? "";
        const text = prepared ? bundle.preparePageText(stored) : stored;
        textUnits += text.length;
        replacements += text.split("�").length - 1;
        return JSON.stringify([bookmark.address, bookmark.title, bookmark.notes, [...bookmark.tags].sort(), bookmark.collections.map(path).sort(), bookmark.archived, bookmark.createdAt, text]);
      });
      hashes.push(await hex(lines.join("\n")));
    }
    return {
      bookmarks: bookmarks.length,
      textUnits,
      replacements,
      hash: await hex(hashes.join("")),
      collections: collections.map((collection) => path(collection.id)).sort(),
      searches: (await store.db.filters.toArray()).filter(live).map((filter) => ({ name: filter.name, query: filter.query })).sort((a, b) => (a.name < b.name ? -1 : 1)),
      rules: (await store.db.rules.toArray()).filter(live).map((rule) => ({ name: rule.name, code: rule.code, enabled: rule.enabled, permissions: rule.permissions })).sort((a, b) => (a.name < b.name ? -1 : 1)),
    };
  }, prepared);
}

function pairsAtCuts(text: string): number {
  let found = 0;
  for (let at = FILE_PART; at < text.length; at += FILE_PART) {
    const unit = text.charCodeAt(at - 1);
    if (unit >= 0xd800 && unit < 0xdc00) {
      found++;
      at--;
    }
  }
  return found;
}

async function addSearchAndRule(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await chrome.runtime.sendMessage({ type: "saveSearch", name: "Work pages", query: "tag:work", view: { type: "all" } });
    const created = (await chrome.runtime.sendMessage({ type: "ruleCreate", name: "Tag saves", code: "export default () => ({ addTags: ['saved'] })", permissions: ["network"] })) as { ok: boolean; error?: string };
    if (!created.ok) throw new Error(`ruleCreate failed: ${created.error}`);
  });
}

interface Measured {
  ms: number;
  memory: MemoryPeaks;
}

async function backUp(manager: Page, withStore: Fixtures["withStore"], downloadDir: string, userDataDir: string, limit: number): Promise<Measured & { file: string }> {
  await manager.getByRole("treeitem", { name: "Settings" }).click();
  await manager.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Backups" }).click();
  const section = manager.getByRole("region", { name: "Backups" });
  const sampler = await sampleMemory(userDataDir);
  const started = Date.now();
  await section.getByRole("button", { name: "Daily" }).click();
  await expect(section.getByRole("status")).toHaveText(/^Today, .+ · bkmrk-backup-/, { timeout: limit });
  const ms = Date.now() - started;
  const memory = await sampler.stop();
  const row = await withStore(async (store) => (await store.db.meta.get("backup"))?.value as { last?: { file: string; bytes: number }; failure?: unknown } | undefined, null);
  expect(row?.failure).toBeUndefined();
  const file = path.join(downloadDir, "bkmrk", row?.last?.file as string);
  expect((await stat(file)).size).toBe(row?.last?.bytes);
  return { file, ms, memory };
}

async function emptyProfile(template: string): Promise<{ context: BrowserContext; dir: string; id: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bkmrk-e2e-restore-"));
  await cp(template, dir, { recursive: true });
  const context = await launchExtension(dir);
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  return { context, dir, id: new URL(worker.url()).host };
}

async function restore(context: BrowserContext, id: string, dir: string, file: string, count: number, limit: number): Promise<Measured> {
  const manager = await context.newPage();
  await manager.goto(`chrome-extension://${id}/manager.html?view=settings&section=import-export`);
  const sampler = await sampleMemory(dir, manager);
  const started = Date.now();
  const chooser = manager.waitForEvent("filechooser");
  await manager.getByRole("button", { name: "Choose a file" }).click();
  await (await chooser).setFiles(file);
  const counted = count.toLocaleString("en-US");
  await manager.getByRole("button", { name: `Import ${counted} bookmarks` }).click({ timeout: limit });
  await expect(manager.getByRole("region", { name: "Import", exact: true }).getByRole("status").getByRole("paragraph").first()).toHaveText(`Imported ${counted} new bookmarks`, { timeout: limit });
  const ms = Date.now() - started;
  return { ms, memory: await sampler.stop() };
}

function expectRestored(restored: Digest, original: Digest): void {
  expect(restored).toEqual({ ...original, rules: original.rules.map((rule) => ({ ...rule, enabled: false, permissions: [] })) });
}

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

test.describe("a backup restores into an empty profile", () => {
  test.use({ downloadsGranted: true });

  test("bookmarks with CJK page text and surrogate pairs, more than a message carries in one batch, with collections, tags, notes, a saved search, and a rule", { tag: "@heavy" }, async ({
    openManager,
    withStore,
    extensionPage,
    context,
    downloadDir,
    userDataDir,
    profileTemplate,
  }) => {
    test.setTimeout(300_000);
    await seedLibrary(withStore, {
      collections: [{ name: "Work" }, { name: "Plans", parent: "Work" }],
      bookmarks: [
        { address: "https://example.com/plan", title: "Project plan", notes: "Due Friday", tags: ["work"], collections: ["Plans"], text: "The plan's page text.", age: 3 },
        { address: "https://example.com/old", title: "Old page", archived: true, age: 9 },
      ],
    });
    // 300 bookmarks of 96,000 code units each: 77 MB as UTF-8 in one batch of the export, over Chrome's 64 MiB limit on a message.
    await withStore(async (store) => {
      const body = "漢字😀かな".repeat(16_000);
      for (let i = 0; i < 300; i += 100) {
        const changes = Array.from({ length: 100 }, (_, j) => ({
          kind: "bookmark" as const,
          type: "create" as const,
          id: store.newId(),
          set: { address: `https://example.com/cjk/${i + j}`, title: `文書 ${i + j} 😀`, notes: "", archived: false, text: `${i + j} ${body}` },
          add: { tags: ["漢字"], collections: [] },
        }));
        await store.apply(changes, { actor: { type: "user" } });
      }
    }, null);
    await addSearchAndRule(extensionPage);
    const original = await digest(withStore);
    expect(original.bookmarks).toBe(302);

    const backup = await backUp(await openManager(), withStore, downloadDir, userDataDir, 180_000);
    const text = await readFile(backup.file, "utf8");
    expect(Buffer.byteLength(text)).toBeGreaterThan(64 * 1024 * 1024);
    expect(pairsAtCuts(text)).toBeGreaterThan(0);
    // The original library's browser holds hundreds of megabytes after the backup, so it closes before the restore's browser starts.
    await context.close();

    const profile = await emptyProfile(profileTemplate);
    try {
      await restore(profile.context, profile.id, profile.dir, backup.file, 302, 180_000);
      const page = await profile.context.newPage();
      await page.goto(`chrome-extension://${profile.id}/icon/16.png`);
      const restored = await digest(storeOn(page));
      expect(restored.replacements).toBe(0);
      expectRestored(restored, original);
    } finally {
      await profile.context.close();
      await rm(profile.dir, { recursive: true, force: true });
    }
  });

  test("the benchmark's corpus at BACKUP_SCALE bookmarks with page text", async ({ openManager, withStore, extensionPage, context, downloadDir, userDataDir, profileTemplate }) => {
    const size = Number(process.env.BACKUP_SCALE ?? 0);
    test.skip(size === 0, "set BACKUP_SCALE to run it");
    test.setTimeout(4 * 60 * 60_000);
    const limit = 2 * 60 * 60_000;
    const build = await rolldown({ input: path.resolve(import.meta.dirname, "../bench/page.ts"), platform: "browser", logLevel: "warn" });
    const { output } = await build.generate({ format: "iife", name: "bkmrkBench" });
    await build.close();
    let started = Date.now();
    await extensionPage.evaluate(`${output[0].code}\nbkmrkBench.seed(${JSON.stringify({ size, seed: 1, text: true })}).then(() => null)`);
    const seeded = Date.now() - started;
    await addSearchAndRule(extensionPage);
    started = Date.now();
    // The corpus stores page text as it generates it, with blank lines a capture removes, so the original's text is compared as an import stores it.
    const original = await digest(withStore, true);
    const digestMs = Date.now() - started;
    expect(original.bookmarks).toBe(size);

    const backup = await backUp(await openManager(), withStore, downloadDir, userDataDir, limit);
    const bytes = (await stat(backup.file)).size;
    await context.close();

    const profile = await emptyProfile(profileTemplate);
    try {
      const restored = await restore(profile.context, profile.id, profile.dir, backup.file, size, limit);
      const page = await profile.context.newPage();
      await page.goto(`chrome-extension://${profile.id}/icon/16.png`);
      expectRestored(await digest(storeOn(page)), original);
      const report = {
        bookmarks: size,
        pageTextUnits: original.textUnits,
        seedMs: seeded,
        digestMs,
        file: { bytes, size: mb(bytes) },
        backup: { ms: backup.ms, extensionPeakPrivate: mb(backup.memory.extension), samples: backup.memory.samples },
        restore: { ms: restored.ms, extensionPeakPrivate: mb(restored.memory.extension), importingPageHeapPeak: mb(restored.memory.page ?? 0), samples: restored.memory.samples },
      };
      test.info().annotations.push({ type: "backup-scale", description: JSON.stringify(report) });
      console.log(`backup scale: ${JSON.stringify(report, null, 2)}`);
      expect(backup.memory.extension).toBeGreaterThan(0);
    } finally {
      await profile.context.close();
      await rm(profile.dir, { recursive: true, force: true });
    }
  });
});
