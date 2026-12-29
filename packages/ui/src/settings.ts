/**
 * The settings of one browser profile, stored in the `meta` row `settings` and
 * never in the log, so no other device receives them. A setting with a
 * `section` shows there in Settings; one without shows only where its own code
 * places it.
 */
export const SETTINGS = {
  theme: { label: "Theme", section: "general", choices: { system: "System", light: "Light", dark: "Dark" }, initial: "system" },
  readerFont: { label: "Reader typeface", section: "general", choices: { sans: "Sans", serif: "Serif" }, initial: "sans" },
  singleKeys: {
    label: "Single-key shortcuts",
    section: "general",
    choices: { on: "On", off: "Off" },
    initial: "on",
    note: "J, E, / and the rest. Ctrl shortcuts and arrow keys always work.",
  },
  savedMark: {
    label: "Mark saved pages on the toolbar button",
    section: "general",
    choices: { off: "Off", on: "On" },
    initial: "off",
    note: "Your browser will ask to let bkmrk read your tabs' addresses. bkmrk compares them with your bookmarks on this device.",
  },
  linkCheck: { label: "Check links", choices: { off: "Off", on: "On" }, initial: "off" },
  linkRedirects: { label: "Follow redirects", choices: { off: "Off", on: "On" }, initial: "off" },
  backup: { label: "Automatic backups", choices: { off: "Off", daily: "Daily", weekly: "Weekly" }, initial: "off" },
  markdownText: { label: "Text", choices: { none: "None", excerpt: "Excerpt", full: "Full" }, initial: "excerpt" },
  markdownNotes: { label: "Notes", choices: { on: "On", off: "Off" }, initial: "on" },
  markdownTags: { label: "Tags", choices: { on: "On", off: "Off" }, initial: "on" },
  markdownCollections: { label: "Collections", choices: { on: "On", off: "Off" }, initial: "off" },
  markdownSaved: { label: "Saved date", choices: { on: "On", off: "Off" }, initial: "off" },
  markdownDetails: { label: "Details", choices: { on: "On", off: "Off" }, initial: "on" },
  markdownCounts: { label: "Counts", choices: { on: "On", off: "Off" }, initial: "off" },
  markdownLayout: { label: "Layout", choices: { sections: "Sections", links: "Links", posts: "One line each" }, initial: "sections" },
  tabsText: { label: "With page text", choices: { off: "Off", on: "On" }, initial: "off" },
} as const satisfies Record<string, SettingSpec>;

export const BACKUPS_KEPT = 7;

export const SETTINGS_SECTIONS = {
  general: "General",
  backups: "Backups",
  links: "Link health",
  "import-export": "Import and export",
  "taught-sites": "Post sites",
  about: "About",
} as const;

export type SettingsSection = keyof typeof SETTINGS_SECTIONS;

export function isSettingsSection(name: unknown): name is SettingsSection {
  return typeof name === "string" && Object.hasOwn(SETTINGS_SECTIONS, name);
}

export interface SettingSpec {
  label: string;
  section?: SettingsSection;
  choices: Record<string, string>;
  initial: string;
  note?: string;
}

export type SettingKey = keyof typeof SETTINGS;

export type Settings = { [K in SettingKey]: keyof (typeof SETTINGS)[K]["choices"] & string };

export function isSettingValue<K extends SettingKey>(key: K, value: unknown): value is Settings[K] {
  return typeof value === "string" && Object.hasOwn(SETTINGS[key].choices, value);
}

export function isSettingKey(key: unknown): key is SettingKey {
  return typeof key === "string" && Object.hasOwn(SETTINGS, key);
}

export function readSettings(stored: unknown): Settings {
  const read = (typeof stored === "object" && stored !== null ? stored : {}) as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(SETTINGS).map(([key, spec]) => [key, isSettingValue(key as SettingKey, read[key]) ? read[key] : spec.initial]),
  ) as Settings;
}
