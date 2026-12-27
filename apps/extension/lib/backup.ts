import type { IndexedDbStore } from "@bkmrk/storage";
import { BACKUPS_KEPT, readSettings, type SettingKey, type Settings } from "@bkmrk/ui/settings";
import { browser, type Browser } from "wxt/browser";
import { DOWNLOAD_ACCESS, SETTINGS_CHANNEL, type BackupFailure, type BackupState, type SettingsView } from "./settings-protocol.ts";
import { jsonExport } from "./transfer.ts";

/** The `meta` row of the settings that differ from their initial values. */
export const SETTINGS_KEY = "settings";
export const BACKUP_KEY = "backup";
export const EXPORTED_KEY = "exported";
/** The `meta` row of `{ deadline }`: until when a new `DOWNLOAD_ACCESS` grant is kept while backups are still off. */
export const GRANT_KEY = "downloadsGrant";
export const REMINDER_KEY = "backupReminder";

export const BACKUP_ALARM = "backup";
const ALARM_MINUTES = 60;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
export const BACKUP_INTERVAL_MS = { daily: DAY, weekly: 7 * DAY } as const;

const EXISTS_WAIT_MS = 1_000;

const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

export const BACKUP_FOLDER = "bkmrk";

function localDay(time: number): string {
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function backupName(time: number): string {
  return `bkmrk-backup-${localDay(time)}.json`;
}

interface BackupFile {
  id: number;
  path: string;
  file: string;
  day: string;
  time: number;
  bytes: number;
}

interface BackupRow extends BackupState {
  /** The stamp of the newest log entry the last backup holds. */
  stamp?: string;
  /** Oldest first. */
  files?: BackupFile[];
}

/** `revoke` frees the address, once the download has read it. */
export interface FileAddress {
  url: string;
  bytes: number;
  revoke(): Promise<void>;
}

export interface BackupHost {
  store(): Promise<IndexedDbStore>;
  file(chunks: AsyncIterable<string>): Promise<FileAddress>;
  /** Resolves with whether it called `write`, since it may refuse the setting. */
  admit<K extends SettingKey>(key: K, value: Settings[K], write: () => Promise<void>): Promise<boolean>;
  changed<K extends SettingKey>(key: K, value: Settings[K]): void;
  now(): number;
}

class Interrupted extends Error {
  constructor(readonly reason: string) {
    super(`the download was interrupted: ${reason}`);
  }
}

/** A file whose size the browser reports differs from the bytes the export wrote. */
class Unverified extends Error {}

/**
 * Stores the settings and writes automatic backups: the JSON export with page
 * text, saved to `bkmrk/` under the browser's downloads folder. A backup
 * counts as written once the browser reports the finished download's size as
 * the bytes the export wrote; only then are the backups it replaces removed.
 *
 * It removes only files this install recorded, and only while the browser
 * still lists the recorded id at the recorded path, since browsers reuse
 * download ids: Firefox counts from 1 in each session, so an earlier
 * session's backups stay.
 */
export class Backups {
  #host: BackupHost;
  #running: Promise<"saved" | "failed" | "none"> | undefined;

  constructor(host: BackupHost) {
    this.#host = host;
  }

  async view(): Promise<SettingsView> {
    const db = (await this.#host.store()).db;
    const [settings, backup, exported, dismissed] = await db.transaction("r", db.meta, () => Promise.all([SETTINGS_KEY, BACKUP_KEY, EXPORTED_KEY, REMINDER_KEY].map(async (key) => (await db.meta.get(key))?.value)));
    const { last, failure } = (backup ?? {}) as BackupRow;
    const state: BackupState = { ...(last && { last }), ...(failure && { failure }), ...(this.#running !== undefined && { running: true }) };
    const times = [typeof exported === "number" ? exported : undefined, state.last?.time].filter((time) => time !== undefined);
    return {
      settings: readSettings(settings),
      backup: state,
      ...(times.length > 0 && { saved: Math.max(...times) }),
      ...(typeof dismissed === "number" && { dismissed }),
    };
  }

  async set<K extends SettingKey>(key: K, value: Settings[K]): Promise<SettingsView> {
    const db = (await this.#host.store()).db;
    let before: Settings | undefined;
    const wrote = await this.#host.admit(key, value, async () => {
      await db.transaction("rw", db.meta, async () => {
        const stored = (await db.meta.get(SETTINGS_KEY))?.value;
        before = readSettings(stored);
        await db.meta.put({ key: SETTINGS_KEY, value: { ...readSettings(stored), [key]: value } });
      });
      this.#host.changed(key, value);
    });
    if (!wrote) return this.#announce();
    if (key === "backup") {
      if (value === "off") {
        await this.#update((row) => {
          delete row.failure;
        });
        await db.meta.delete(GRANT_KEY);
        await this.sync();
        await this.release();
      } else {
        await this.sync();
        if (before?.backup === "off") void this.run(false);
      }
    }
    return this.#announce();
  }

  async dismiss(): Promise<SettingsView> {
    await (await this.#host.store()).db.meta.put({ key: REMINDER_KEY, value: this.#host.now() });
    return this.#announce();
  }

  async lost(): Promise<void> {
    const db = (await this.#host.store()).db;
    if (readSettings((await db.meta.get(SETTINGS_KEY))?.value).backup === "off") return;
    const time = this.#host.now();
    await this.#update((row) => {
      row.failure = { time, reason: "permission" };
    });
    await this.#announce();
  }

  async exported(): Promise<void> {
    await (await this.#host.store()).db.meta.put({ key: EXPORTED_KEY, value: this.#host.now() });
    await this.#announce();
  }

  /**
   * Writes a backup when one is due, or always with `force`. A call during a
   * run joins it, and a forced call whose run wrote nothing runs again. Sets
   * the alarm again after each run, since the browser may have replaced it.
   */
  run(force: boolean): Promise<"saved" | "failed" | "none"> {
    const running = this.#running;
    if (running !== undefined) return force ? running.then((result) => (result === "none" ? this.run(true) : result)) : running;
    this.#running = this.#run(force).finally(async () => {
      this.#running = undefined;
      await this.#announce();
      await this.sync();
    });
    return this.#running;
  }

  async #run(force: boolean): Promise<"saved" | "failed" | "none"> {
    const opened = await this.#host.store();
    const db = opened.db;
    const [settings, row] = await db.transaction("r", db.meta, async () => [readSettings((await db.meta.get(SETTINGS_KEY))?.value), ((await db.meta.get(BACKUP_KEY))?.value ?? {}) as BackupRow]);
    if (!force && settings.backup === "off") return "none";
    const permitted = await browser.permissions.contains(DOWNLOAD_ACCESS);
    if (!force && permitted && settings.backup !== "off") {
      const now = this.#host.now();
      const failed = row.failure !== undefined;
      // The alarm fires hourly, so a backup due within the hour counts as due. So does one whose last time is in the future, as after the clock was set back.
      const interval = row.last === undefined || row.last.time > now || now >= row.last.time + BACKUP_INTERVAL_MS[settings.backup] - ALARM_MINUTES * 60_000;
      if (!failed && !interval) return "none";
      const unchanged = !failed && row.last !== undefined && (await db.log.reverse().limit(1).primaryKeys())[0] === row.stamp;
      const newest = row.files?.at(-1);
      if (unchanged && newest !== undefined && (await fileExists(newest))) return "none";
    }
    let failure: BackupState["failure"];
    await this.#announce();
    try {
      if (!permitted) throw new Missing();
      const time = this.#host.now();
      const { chunks, stamp } = await jsonExport(opened, { now: time, text: true });
      const counted = countBytes(chunks);
      const file = await this.#host.file(counted.chunks);
      let saved: BackupFile;
      try {
        if (file.bytes !== counted.bytes()) throw new Unverified(`the file holds ${file.bytes} bytes, not the ${counted.bytes()} the export wrote`);
        const id = await download(file.url, `${BACKUP_FOLDER}/${backupName(time)}`);
        const path = await verified(id, file.bytes);
        saved = { id, path, file: path.split(/[\\/]/).pop() as string, day: localDay(time), time: this.#host.now(), bytes: file.bytes };
      } finally {
        await file.revoke();
      }
      await this.#update((stored) => {
        delete stored.failure;
        stored.last = { time: saved.time, file: saved.file, bytes: saved.bytes };
        stored.files = [...(stored.files ?? []).filter((held) => held.path !== saved.path), saved];
        if (stamp === undefined) delete stored.stamp;
        else stored.stamp = stamp;
      });
      await this.#prune();
    } catch (error) {
      const failed = { time: this.#host.now(), ...failureOf(error) };
      failure = failed;
      if (failed.reason === "failed") console.error("writing a backup failed:", error);
      await this.#update((stored) => {
        stored.failure = failed;
      });
    }
    return failure === undefined ? "saved" : "failed";
  }

  async sync(): Promise<void> {
    const db = (await this.#host.store()).db;
    const settings = readSettings((await db.meta.get(SETTINGS_KEY))?.value);
    if (settings.backup === "off") {
      await browser.alarms.clear(BACKUP_ALARM);
      return;
    }
    const alarm = await browser.alarms.get(BACKUP_ALARM);
    if (alarm?.periodInMinutes !== ALARM_MINUTES) await browser.alarms.create(BACKUP_ALARM, { delayInMinutes: ALARM_MINUTES, periodInMinutes: ALARM_MINUTES });
  }

  /**
   * Records a new `DOWNLOAD_ACCESS` grant. The page asks for it before it
   * stores the setting, so `release` keeps it until `deadline` even when the
   * background stopped in between.
   */
  async granted(deadline: number): Promise<void> {
    await (await this.#host.store()).db.meta.put({ key: GRANT_KEY, value: { deadline } });
  }

  /** Gives up `DOWNLOAD_ACCESS` while backups are off, unless a recorded grant is still within its deadline. */
  async release(): Promise<void> {
    const db = (await this.#host.store()).db;
    const [settings, grant] = await db.transaction("r", db.meta, () => Promise.all([SETTINGS_KEY, GRANT_KEY].map(async (key) => (await db.meta.get(key))?.value)));
    if (readSettings(settings).backup !== "off") return;
    const deadline = (grant as { deadline?: unknown } | undefined)?.deadline;
    if (typeof deadline === "number" && deadline > this.#host.now()) return;
    if (await browser.permissions.contains(DOWNLOAD_ACCESS)) await browser.permissions.remove(DOWNLOAD_ACCESS);
  }

  /** Keeps the newest backup of a day, and the newest `BACKUPS_KEPT` in all. */
  async #prune(): Promise<void> {
    const db = (await this.#host.store()).db;
    const files = (((await db.meta.get(BACKUP_KEY))?.value ?? {}) as BackupRow).files ?? [];
    const newest = files.at(-1);
    if (newest === undefined) return;
    const kept = files.filter((held) => held === newest || held.day !== newest.day).slice(-BACKUPS_KEPT);
    const removed = new Set<string>();
    for (const held of files) {
      if (kept.includes(held)) continue;
      await removeBackup(held, kept);
      removed.add(held.path);
    }
    if (removed.size > 0)
      await this.#update((row) => {
        row.files = (row.files ?? []).filter((held) => !removed.has(held.path));
      });
  }

  async #update(change: (row: BackupRow) => void): Promise<void> {
    const db = (await this.#host.store()).db;
    await db.transaction("rw", db.meta, async () => {
      const row = { ...(((await db.meta.get(BACKUP_KEY))?.value ?? {}) as BackupRow) };
      change(row);
      await db.meta.put({ key: BACKUP_KEY, value: row });
    });
  }

  async #announce(): Promise<SettingsView> {
    const view = await this.view();
    const channel = new BroadcastChannel(SETTINGS_CHANNEL);
    channel.postMessage(view);
    channel.close();
    return view;
  }
}

class Missing extends Error {
  constructor() {
    super("the extension doesn't hold the downloads permission");
  }
}

function failureOf(error: unknown): { reason: BackupFailure; detail?: string } {
  if (error instanceof Missing) return { reason: "permission" };
  if (error instanceof Interrupted) return { reason: "download", detail: error.reason };
  if (error instanceof Unverified) return { reason: "unverified", detail: error.message };
  return { reason: "failed", detail: error instanceof Error ? error.message : String(error) };
}

/** The UTF-8 size of `text` as a `Blob` encodes it: an unpaired surrogate becomes U+FFFD, three bytes. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit < 0xdc00 && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

function countBytes(chunks: AsyncIterable<string>): { chunks: AsyncIterable<string>; bytes(): number } {
  let bytes = 0;
  return {
    chunks: (async function* () {
      for await (const chunk of chunks) {
        bytes += utf8Length(chunk);
        yield chunk;
      }
    })(),
    bytes: () => bytes,
  };
}

async function download(url: string, filename: string): Promise<number> {
  // A download can finish before `download` resolves with its id, so changes wait here until the id is known.
  const states = new Map<number, { state?: string; error?: string }>();
  let wanted: number | undefined;
  let settle: ((state: { state?: string; error?: string }) => void) | undefined;
  const listener = (delta: Browser.downloads.DownloadDelta) => {
    const state = { ...states.get(delta.id), ...(delta.state?.current && { state: delta.state.current }), ...(delta.error?.current && { error: delta.error.current }) };
    states.set(delta.id, state);
    if (delta.id === wanted) settle?.(state);
  };
  browser.downloads.onChanged.addListener(listener);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const id = await browser.downloads.download({ url, filename, conflictAction: "uniquify", saveAs: false });
    wanted = id;
    const [item] = await browser.downloads.search({ id });
    const known = { ...(item && { state: item.state, ...(item.error && { error: item.error }) }), ...states.get(id) };
    await new Promise<void>((resolve, reject) => {
      settle = ({ state, error }) => {
        if (state === "complete") resolve();
        else if (state === "interrupted") reject(new Interrupted(error ?? "unknown"));
      };
      settle(known);
      timer = setTimeout(() => reject(new Error("the download didn't finish in time")), DOWNLOAD_TIMEOUT_MS);
    });
    return id;
  } finally {
    clearTimeout(timer);
    browser.downloads.onChanged.removeListener(listener);
  }
}

/**
 * Removes the file and throws `Unverified` when its size isn't `bytes`. The
 * extension can't read the file back, so this trusts the size the browser
 * reports.
 */
async function verified(id: number, bytes: number): Promise<string> {
  const [item] = await browser.downloads.search({ id });
  const problem =
    item === undefined
      ? "the browser lists no such download"
      : item.state !== "complete"
        ? `the download is ${item.state}`
        : item.exists === false
          ? "the file doesn't exist"
          : size(item) !== bytes
            ? `the browser saved ${size(item)} bytes of ${bytes}`
            : undefined;
  if (problem !== undefined) {
    // The download was made moments ago, so the id is still its own.
    if (item !== undefined) await removeDownload(item);
    throw new Unverified(problem);
  }
  return (item as Browser.downloads.DownloadItem).filename;
}

/** Firefox's `bytesReceived` can stop short of the size it then reports. */
const size = (item: Browser.downloads.DownloadItem) => (item.fileSize >= 0 ? item.fileSize : item.bytesReceived);

/** The browser's entry for the backup `held`. The path is checked too, since an id alone can name another download, as after a restart of Firefox. */
async function recorded(held: BackupFile): Promise<Browser.downloads.DownloadItem | undefined> {
  const [item] = await browser.downloads.search({ id: held.id });
  return item?.filename === held.path ? item : undefined;
}

/**
 * Whether the backup `held` is still on disk, as far as the browser knows.
 * Chrome's `exists` can be out of date: `search` starts a check of the file,
 * and `onChanged` reports it missing, so this waits `EXISTS_WAIT_MS` for that
 * report and searches again.
 */
async function fileExists(held: BackupFile): Promise<boolean> {
  let wake: (() => void) | undefined;
  let missing = false;
  const listener = (delta: Browser.downloads.DownloadDelta) => {
    if (delta.id !== held.id || delta.exists?.current !== false) return;
    missing = true;
    wake?.();
  };
  browser.downloads.onChanged.addListener(listener);
  try {
    const item = await recorded(held);
    if (item === undefined || item.state !== "complete" || item.exists === false) return false;
    await new Promise<void>((resolve) => {
      wake = resolve;
      setTimeout(resolve, EXISTS_WAIT_MS);
    });
    if (missing) return false;
    const again = await recorded(held);
    return again !== undefined && again.exists !== false;
  } catch {
    return false;
  } finally {
    browser.downloads.onChanged.removeListener(listener);
  }
}

/** Leaves a file whose path is also in `kept`, as when a later backup took the name of a file deleted since. */
async function removeBackup(held: BackupFile, kept: readonly BackupFile[]): Promise<void> {
  const item = await recorded(held);
  if (item !== undefined && !kept.some((each) => each.path === item.filename)) await removeDownload(item);
}

async function removeDownload(item: Browser.downloads.DownloadItem): Promise<void> {
  if (item.state === "complete" && item.exists !== false) await browser.downloads.removeFile(item.id).catch(() => {});
  await browser.downloads.erase({ id: item.id }).catch((error: unknown) => console.error("erasing a backup's download failed:", error));
}

/** Joins part by part, so each chunk's string can go once the blob holds it. */
export async function joinBlob(chunks: AsyncIterable<string>): Promise<Blob> {
  let blob = new Blob([], { type: "application/json" });
  for await (const chunk of chunks) blob = new Blob([blob, chunk], { type: "application/json" });
  return blob;
}

/** For Firefox, whose event page can make the object address itself. */
export async function localFile(chunks: AsyncIterable<string>): Promise<FileAddress> {
  const blob = await joinBlob(chunks);
  const url = URL.createObjectURL(blob);
  return {
    url,
    bytes: blob.size,
    revoke: async () => URL.revokeObjectURL(url),
  };
}
