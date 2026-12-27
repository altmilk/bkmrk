import { isSettingKey, isSettingValue, type SettingKey, type Settings } from "@bkmrk/ui/settings";

/** The `BroadcastChannel` on which the background posts a `SettingsView` after each change to the settings or the backups' state. */
export const SETTINGS_CHANNEL = "bkmrk-settings";

export const DOWNLOAD_ACCESS: { permissions: "downloads"[] } = { permissions: ["downloads"] };

/**
 * `permission`: the extension doesn't hold `DOWNLOAD_ACCESS`. `download`: the
 * browser interrupted it, with its `downloads.InterruptReason` as `detail`.
 * `unverified`: the file didn't have the size the export wrote, and was removed.
 * `failed`: anything else, with the error's message as `detail`.
 */
export type BackupFailure = "permission" | "download" | "unverified" | "failed";

/** Stored in the `meta` row `backup`. */
export interface BackupState {
  last?: { time: number; file: string; bytes: number };
  /** Set only when the newest failure came after `last`. */
  failure?: { time: number; reason: BackupFailure; detail?: string };
  running?: boolean;
}

/** `saved`: when the newest JSON export or backup finished. `dismissed`: when the user last dismissed the backup reminder. */
export interface SettingsView {
  settings: Settings;
  backup: BackupState;
  saved?: number;
  dismissed?: number;
}

export type SettingsRequest =
  | { type: "settings" }
  /** Turning `backup` on writes a backup at once when one is due; turning it off gives up `DOWNLOAD_ACCESS`. */
  | { type: "setSetting"; key: SettingKey; value: string }
  | { type: "backupNow" }
  | { type: "dismissReminder" };

export interface SettingsResults {
  settings: SettingsView;
  setSetting: SettingsView;
  backupNow: { status: "saved" | "failed"; view: SettingsView };
  dismissReminder: SettingsView;
}

export function isSettingsRequest(message: object): message is SettingsRequest {
  const { type, key, value } = message as Record<string, unknown>;
  switch (type) {
    case "settings":
    case "backupNow":
    case "dismissReminder":
      return true;
    case "setSetting":
      return isSettingKey(key) && isSettingValue(key, value);
    default:
      return false;
  }
}
