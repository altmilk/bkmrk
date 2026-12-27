const RESERVED = /^(?:CON|PRN|AUX|NUL|COM[0-9\u00B9\u00B2\u00B3]|LPT[0-9\u00B9\u00B2\u00B3]|CONIN\$|CONOUT\$) *(?:\.|$)/i;
const NAME_LENGTH = 100;

/**
 * A file name from a title, without the characters file systems refuse, the
 * direction controls that disguise a name, or a name Windows reserves.
 */
export function safeFileName(title: string, fallback: string, extension: string): string {
  // eslint-disable-next-line no-control-regex
  let name = title.replace(/[<>:"/\\|?*\u0000-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, " ").replace(/\s+/g, " ").replace(/^[\s.]+/, "");
  if (name.length > NAME_LENGTH) name = name.slice(0, /[\uD800-\uDBFF]/.test(name[NAME_LENGTH - 1] as string) ? NAME_LENGTH - 1 : NAME_LENGTH);
  name = name.replace(/[\s.]+$/, "");
  if (name === "") return `${fallback}${extension}`;
  return `${RESERVED.test(name) ? "_" : ""}${name}${extension}`;
}
