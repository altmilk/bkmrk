import { matchSpans, shownWords, siteOf } from "@bkmrk/core";

export const OMNIBOX_SUGGESTIONS = 6;

export interface OmniboxPage {
  address: string;
  title: string;
}

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };

export function escapeXml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => ENTITIES[character] as string);
}

/**
 * Leaves only characters XML 1.0 allows: Chrome parses a batch of suggestions
 * as one XML document and drops the whole batch when one description fails to
 * parse.
 */
function oneLine(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.toWellFormed().replace(/[\u0000-\u001f\u007f\ufffe\uffff]+/g, " ").trim();
}

/** `markup` is Chrome's XML; Firefox shows the text as it is. */
export function suggestionText(page: OmniboxPage, query: string, markup: boolean): string {
  const title = oneLine(page.title) || oneLine(page.address);
  const site = oneLine(siteOf(page.address));
  if (!markup) return site === "" ? title : `${title} – ${site}`;
  let marked = "";
  let at = 0;
  for (const [start, end] of matchSpans(title, shownWords(query))) {
    marked += `${escapeXml(title.slice(at, start))}<match>${escapeXml(title.slice(start, end))}</match>`;
    at = end;
  }
  marked += escapeXml(title.slice(at));
  return site === "" ? marked : `${marked} <dim>–</dim> <url>${escapeXml(site)}</url>`;
}

/** Firefox shows the description set for the text before the last keystroke, so its plain text leaves out the typed text. */
export function searchText(text: string, markup: boolean): string {
  return markup ? `Search bookmarks for <match>${escapeXml(oneLine(text))}</match>` : "Search bookmarks";
}

export function preparingText(text: string, markup: boolean): string {
  return markup ? `Search is getting ready. Press Enter to search bkmrk for <match>${escapeXml(oneLine(text))}</match>` : "Search is getting ready. Press Enter to search bkmrk.";
}

export function managerSearch(text: string): string {
  return `/manager.html?${new URLSearchParams({ q: text.trim() }).toString()}`;
}
