import { HISTORY_KEPT_MS, type Id } from "@bkmrk/core";
import type { Done, ManagerSource } from "@bkmrk/ui";
import type { Settings, SettingKey } from "@bkmrk/ui/settings";
import { DOCS_URL, LICENSES_PATH, REPOSITORY } from "@bkmrk/ui/sites";
import { browser } from "wxt/browser";
import { withData } from "./data-consent.ts";
import { LINK_DATA } from "./data-types.ts";
import { SITE_ACCESS, TAB_ACCESS } from "./protocol.ts";
import { read, request, resend } from "./request.ts";
import { DOWNLOAD_ACCESS, SETTINGS_CHANNEL, type SettingsView } from "./settings-protocol.ts";
import { rememberTheme } from "./theme.ts";

async function requestDownloads(): Promise<boolean> {
  try {
    return await browser.permissions.request(DOWNLOAD_ACCESS);
  } catch (error) {
    console.warn("asking for the downloads permission failed:", error);
    return false;
  }
}

async function requestAccess(access: typeof TAB_ACCESS | typeof SITE_ACCESS): Promise<boolean> {
  try {
    return await browser.permissions.request(access);
  } catch (error) {
    console.warn("asking for a permission failed:", error);
    return false;
  }
}

const HELD_ACCESS: Partial<Record<SettingKey, typeof TAB_ACCESS | typeof SITE_ACCESS>> = { savedMark: TAB_ACCESS, linkCheck: withData(SITE_ACCESS, LINK_DATA) };

function seen(view: SettingsView): SettingsView {
  rememberTheme(view.settings.theme);
  return view;
}

export function settingsSource(): ManagerSource["settings"] {
  return {
    read: async () => seen(await read({ type: "settings" })),
    async set<K extends SettingKey>(key: K, value: Settings[K]) {
      // The browser asks only during a click, so nothing may be awaited before the request.
      if (key === "backup" && value !== "off" && !(await requestDownloads())) return undefined;
      const access = HELD_ACCESS[key];
      if (access !== undefined && value === "on") {
        // Not awaited, since the click's gesture must still cover the prompt. It keeps the rule editor from counting this switch's grant as its own.
        const announced = key === "linkCheck" ? resend({ type: "siteAccess", asker: "links" }).catch((error: unknown) => console.warn("telling the background about the site access request failed:", error)) : undefined;
        const granted = await requestAccess(access);
        await announced;
        if (!granted) {
          // Checks can be on without the user's consent. Once they refuse it, a consent they give a rule must not start them.
          if (key === "linkCheck" && (await read({ type: "settings" })).settings.linkCheck === "on") await request({ type: "setSetting", key, value: "off" });
          return undefined;
        }
        const view = await request({ type: "setSetting", key, value });
        if (view.settings[key] === "on") return seen(view);
        // The background can release the access just after the request above found it granted. The click's activation usually still lets the browser ask again.
        if (!(await requestAccess(access))) return undefined;
        const again = await request({ type: "setSetting", key, value });
        return again.settings[key] === "on" ? seen(again) : undefined;
      }
      if (key === "theme") rememberTheme(value);
      return seen(await request({ type: "setSetting", key, value }));
    },
    async backupNow() {
      if (!(await requestDownloads())) return undefined;
      return seen((await request({ type: "backupNow" })).view);
    },
    dismissReminder: async () => seen(await request({ type: "dismissReminder" })),
    patterns: {
      list: async () => (await read({ type: "patterns" })).patterns,
      remove: async (host) => (await request({ type: "removePattern", host })).removed,
    },
    subscribe(listener) {
      const channel = new BroadcastChannel(SETTINGS_CHANNEL);
      channel.onmessage = (event: MessageEvent<SettingsView>) => listener(seen(event.data));
      return () => channel.close();
    },
    about: {
      version: browser.runtime.getManifest().version,
      docs: DOCS_URL,
      source: REPOSITORY,
      async storage() {
        const { usage } = await navigator.storage.estimate();
        return usage !== undefined && usage > 0 ? usage : undefined;
      },
      historyDays: HISTORY_KEPT_MS / (24 * 60 * 60 * 1000),
      licenses: browser.runtime.getURL(LICENSES_PATH),
    },
  };
}

export function removedSource(tap: (done: Done) => void): ManagerSource["removed"] {
  return {
    list: ({ before, limit, query }) => read({ type: "removed", limit, ...(before !== undefined && { before }), ...(query !== undefined && { query }) }),
    async restore(ids, ondone) {
      const { restored, taken, done } = await request({ type: "restore", ids: ids as Id[] });
      if (done !== undefined) {
        ondone?.(done);
        tap(done);
      }
      return { restored, taken, ...(done && { group: done.group }) };
    },
  };
}
