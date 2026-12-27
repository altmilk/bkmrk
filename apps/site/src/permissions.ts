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
    why: "Reads the address and title of the tab you save with the toolbar button, the shortcut, or Save page to bkmrk, and captures what the tab shows as the bookmark's thumbnail. The access covers that tab only, and ends when it navigates or closes.",
  },
  scripting: {
    why: "Runs bkmrk's readers of the page's text and icon in the tab you save, at the moment you save it, and in the tabs Save all tabs just saved when you turn on With page text. It gives bkmrk no access to any other page.",
  },
  unlimitedStorage: {
    why: "Lets the library grow past the browser's usual storage limit, and keeps the browser from clearing it to free space.",
  },
  offscreen: {
    why: "Opens a hidden bkmrk page that holds the rule sandbox and the search engine and builds backup files, which Chrome's background worker can't do.",
  },
  alarms: {
    why: "Wakes bkmrk to run scheduled rules, automatic backups, and link checks, and to give back tab access and access to all sites after the browser stopped bkmrk during Save all tabs.",
  },
  contextMenus: {
    why: "Adds Save link to bkmrk and Save page to bkmrk to the menu you open with a right-click.",
  },
  bookmarks: {
    when: "When you import the browser's bookmarks",
    why: "Reads the browser's own bookmarks for that import. bkmrk gives the permission back when the import ends.",
  },
  downloads: {
    when: "When you choose Daily or Weekly backups, or click Back up now",
    why: "Saves each backup file to the bkmrk folder in your downloads folder. bkmrk keeps the permission while backups are on, so they run with no bkmrk page open, and gives it back when you turn them off.",
  },
  tabs: {
    when: "When you use Save all tabs, or turn on the saved mark",
    why: "Save all tabs reads the address and title of every tab in the window, and bkmrk gives the permission back when the save ends. The saved mark reads the address of the tab you're looking at to compare it with your bookmarks, on this device, and sends it nowhere; bkmrk keeps the permission while the mark is on and gives it back when you turn it off.",
  },
  [ALL_SITES]: {
    when: "When you turn on a rule's network access, save all tabs with page text, or turn on Check links",
    why: "Lets rules with network access read the responses of public sites when you allow it for rules; bkmrk gives the permission back when no rule has network access. While only Save all tabs or Check links holds it, rules' requests get only what the browser gives without it, and rules read nothing more than what Check links found: for every bookmark, an address a rule set included, its status and, with Follow redirects on, where a redirect led. Save all tabs with With page text on reads the text and icon of each tab it just saved that is loaded, as a save from the toolbar does, and bkmrk gives the permission back when those reads end. Check links visits each bookmarked page's own address, without cookies, to find the ones that are gone; bkmrk keeps the permission while Check links is on and gives it back when you turn it off.",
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
