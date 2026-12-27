const END_KEPT = 14;

/**
 * An address as the popup shows it. The host is in ASCII form, so a lookalike
 * international name shows as punycode, and a user name or password is never
 * shown. An ellipsis cuts `start` when the line runs out; `end` always shows.
 */
export function shownAddress(address: string): { host: string; start: string; end: string } {
  let url: URL | undefined;
  try {
    url = new URL(address);
  } catch {
    url = undefined;
  }
  if (url === undefined || url.host === "") return { host: "", ...split(address) };
  return { host: url.host, ...split(`${url.pathname === "/" ? "" : url.pathname}${url.search}${url.hash}`) };
}

function split(text: string): { start: string; end: string } {
  const characters = [...text];
  if (characters.length <= END_KEPT * 2) return { start: text, end: "" };
  return { start: characters.slice(0, -END_KEPT).join(""), end: characters.slice(-END_KEPT).join("") };
}
