/**
 * The `localStorage` key of each page's copy of the theme, which
 * `entrypoints/theme.ts` reads before first paint. The setting itself lives in
 * the background's `settings` row.
 */
export const THEME_STORAGE = "bkmrk-theme";

const DARK = "(prefers-color-scheme: dark)";

export function applyTheme(): void {
  let choice: string | null = null;
  try {
    choice = localStorage.getItem(THEME_STORAGE);
  } catch {
    // Without storage, the system's theme applies.
  }
  const dark = choice === "dark" || (choice !== "light" && matchMedia(DARK).matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

export function followTheme(): void {
  applyTheme();
  matchMedia(DARK).addEventListener("change", applyTheme);
  // `storage` fires here for writes by the extension's other pages.
  addEventListener("storage", (event) => {
    if (event.key === THEME_STORAGE || event.key === null) applyTheme();
  });
}

export function rememberTheme(theme: string): void {
  try {
    if (localStorage.getItem(THEME_STORAGE) !== theme) localStorage.setItem(THEME_STORAGE, theme);
  } catch {
    // Without storage, the next page reads the setting from the background.
  }
  applyTheme();
}
