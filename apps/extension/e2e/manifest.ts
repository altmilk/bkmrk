/**
 * What the manifest may grant in `browser`. `content_scripts` is here because
 * its `matches` grant host access. The features that need the optional
 * permissions ask for them. `incognito: "not_allowed"` keeps the extension out
 * of private windows even when the user allows extensions there.
 */
export const grants = (browser: "chrome" | "firefox"): Record<string, string[] | string | { keyword: string }> => ({
  permissions: ["activeTab", "scripting", "unlimitedStorage", "alarms", "contextMenus", ...(browser === "chrome" ? ["offscreen"] : [])],
  host_permissions: [],
  optional_permissions: ["bookmarks", "tabs", "downloads"],
  optional_host_permissions: ["http://*/*", "https://*/*"],
  content_scripts: [],
  incognito: "not_allowed",
  omnibox: { keyword: "bk" },
});

export function manifestProblems(manifest: Record<string, unknown>, browser: "chrome" | "firefox"): string[] {
  const problems: string[] = [];
  for (const [key, expected] of Object.entries(grants(browser))) {
    const actual = manifest[key] ?? (Array.isArray(expected) ? [] : undefined);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      problems.push(`manifest ${key} is ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
    }
  }
  return problems;
}
