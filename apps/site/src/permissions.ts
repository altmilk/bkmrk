import { grants } from "../../extension/e2e/manifest.ts";

// The extension's permissions in plain words, for bkmrk.app and bkmrk.dev.
// The rows come from `grants` in apps/extension/e2e/manifest.ts, which the
// e2e suite and `firefox:smoke` check against the manifest each browser
// loads, so a permission the manifest gains fails the sites' build until it
// has a description here.

export interface Permission {
  name: string;
  browsers: string;
  when: string;
  why: string;
}

const ALL_SITES = "All sites";

const DESCRIPTIONS: Record<string, { when?: string; why: string }> = {
  activeTab: {
    why: "Reads the address and title of the tab you save with the toolbar button, the shortcut, or Save page to bkmrk, and captures what the tab shows as the bookmark's thumbnail. This covers only that tab, and ends when it goes to another page or closes.",
  },
  scripting: {
    why: "Reads the text and icon of the page you save, when you save it. If you turn on With page text, it also reads the tabs Save all tabs just saved. It doesn't give bkmrk access to any other page.",
  },
  unlimitedStorage: {
    why: "Lets your library grow past the browser's usual storage limit, and keeps the browser from clearing it to free space.",
  },
  offscreen: {
    why: "Opens a hidden bkmrk page that runs your rules and the search engine and builds backup files. Chrome's background worker can't do these.",
  },
  alarms: {
    why: "Wakes bkmrk to run scheduled rules, automatic backups, and link checks. If the browser stops bkmrk during Save all tabs, it also wakes bkmrk to give up its access to your tabs and to all sites.",
  },
  contextMenus: {
    why: "Adds Save link to bkmrk and Save page to bkmrk to the menu you open with a right-click.",
  },
  bookmarks: {
    when: "When you import the browser's bookmarks",
    why: "Reads the browser's own bookmarks for that import. bkmrk gives up the permission when the import ends.",
  },
  downloads: {
    when: "When you choose Daily or Weekly backups, or click Back up now",
    why: "Saves each backup file to the bkmrk folder in your downloads folder. bkmrk keeps the permission while backups are on, so they can run when bkmrk isn't open, and gives it up when you turn them off.",
  },
  tabs: {
    when: "When you use Save all tabs, or turn on the saved mark",
    why: "Save all tabs reads the address and title of every tab in the window, and bkmrk gives up the permission when the save ends. The saved mark compares the address of the tab you're looking at with your bookmarks. That happens on this device, and the address isn't sent anywhere. bkmrk keeps the permission while the mark is on and gives it up when you turn it off.",
  },
  [ALL_SITES]: {
    when: "When you turn on a rule's network access, save all tabs with page text, or turn on Check links",
    why: "Rules with network access can read responses from public sites if you allow it for rules. If you allowed it only for Save all tabs or Check links, rules get only what the browser allows without it. They can still read what Check links found for every bookmark, including one whose address a rule set: its status and, with Follow redirects on, where a redirect led. Save all tabs with page text reads the text and icon of each loaded tab it just saved, like a save from the toolbar does. Check links visits each bookmarked page's own address, without cookies, to find the ones that are gone. bkmrk gives up the permission when Check links is off, no rule has network access, and no tabs are being read.",
  },
};

const HOST_PATTERNS = ["http://*/*", "https://*/*"];

function granted(browser: "chrome" | "firefox"): { required: string[]; optional: string[] } {
  const manifest = grants(browser);
  const list = (key: string) => (manifest[key] ?? []) as string[];
  const hosts = (key: string) => {
    const patterns = list(key);
    if (patterns.length === 0) return [];
    if (patterns.length === HOST_PATTERNS.length && HOST_PATTERNS.every((pattern) => patterns.includes(pattern))) return [ALL_SITES];
    throw new Error(`apps/site/src/permissions.ts has no description for the ${key} ${patterns.join(", ")}`);
  };
  if (list("content_scripts").length > 0) throw new Error("apps/site/src/permissions.ts has no description for content scripts");
  return {
    required: [...list("permissions"), ...hosts("host_permissions")],
    optional: [...list("optional_permissions"), ...hosts("optional_host_permissions")],
  };
}

export function permissions(): Permission[] {
  const chrome = granted("chrome");
  const firefox = granted("firefox");
  const rows: Permission[] = [];
  for (const optional of [false, true]) {
    const pick = (lists: { required: string[]; optional: string[] }) => (optional ? lists.optional : lists.required);
    for (const name of new Set([...pick(chrome), ...pick(firefox)])) {
      const description = DESCRIPTIONS[name];
      if (description === undefined) throw new Error(`apps/site/src/permissions.ts has no description for the ${name} permission`);
      if (optional !== (description.when !== undefined)) throw new Error(`apps/site/src/permissions.ts describes ${name} as ${optional ? "required" : "optional"}`);
      const inChrome = pick(chrome).includes(name);
      const inFirefox = pick(firefox).includes(name);
      rows.push({
        name,
        browsers: inChrome && inFirefox ? "Chrome and Firefox" : inChrome ? "Chrome" : "Firefox",
        when: description.when ?? "At install",
        why: description.why,
      });
    }
  }
  return rows;
}

export const privateWindowsBlocked = grants("chrome").incognito === "not_allowed" && grants("firefox").incognito === "not_allowed";
