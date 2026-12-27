/**
 * Marks, in the tab's session storage, an import the page held as it unloaded:
 * `held` when closing the page dropped it with nothing written, `writing` when
 * the extension was writing it, which goes on after the page closes. The page
 * writes the mark only as it unloads, so a duplicated tab, which copies session
 * storage, finds none.
 */
const KEY = "bkmrk-import";

export type ImportMark = "held" | "writing";

export function markImport(mark: ImportMark | undefined): void {
  try {
    if (mark === undefined) sessionStorage.removeItem(KEY);
    else sessionStorage.setItem(KEY, mark);
  } catch {
    // Without session storage, a reload says nothing about the import.
  }
}

export function takeImportMark(): ImportMark | undefined {
  try {
    const mark = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return mark === "held" || mark === "writing" ? mark : undefined;
  } catch {
    return undefined;
  }
}

export function importLeftText(mark: ImportMark): string {
  return mark === "held" ? "Import canceled. Nothing was imported" : "The import was interrupted. The history shows whether it finished";
}
