const SAVEABLE_PROTOCOLS = new Set(["http:", "https:"]);

export function isSaveableAddress(address: string): boolean {
  if (!URL.canParse(address)) return false;
  const url = new URL(address);
  return SAVEABLE_PROTOCOLS.has(url.protocol) && url.hostname !== "";
}

/** Starts the fragment directive, the part of a fragment that instructs the browser (`#:~:text=...` highlights a passage). */
const FRAGMENT_DIRECTIVE = ":~:";

/**
 * Returns the form of an address that identifies a bookmark, or `undefined`
 * for an address that can't be saved. The fragment counts, because
 * single-page apps route on it (`#/inbox`). The fragment directive doesn't:
 * browsers remove it from the page's own address.
 */
export function normalizeAddress(address: string): string | undefined {
  const trimmed = address.trim();
  if (!isSaveableAddress(trimmed)) return undefined;
  const url = new URL(trimmed);
  const directive = url.hash.indexOf(FRAGMENT_DIRECTIVE);
  if (directive !== -1) url.hash = url.hash.slice(1, directive);
  return url.href;
}
