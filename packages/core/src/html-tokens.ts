/** Names are lowercase; attribute values and text have their character references decoded. */
export type HtmlToken =
  | { type: "open"; name: string; attributes: Map<string, string> }
  | { type: "close"; name: string }
  | { type: "text"; text: string };

const RAW_TEXT = new Set(["script", "style", "textarea", "title", "xmp"]);

/**
 * Reads HTML as a sequence of tokens without building a document or running
 * anything. It follows the HTML tokenizer only where bookmark files need it,
 * and doesn't nest or close elements: callers read structure from the tags.
 */
export function* htmlTokens(html: string): Generator<HtmlToken> {
  let i = html.charCodeAt(0) === 0xfeff ? 1 : 0;
  const length = html.length;
  while (i < length) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      yield { type: "text", text: decodeEntities(html.slice(i)) };
      return;
    }
    if (lt > i) yield { type: "text", text: decodeEntities(html.slice(i, lt)) };
    i = lt;
    const next = html[i + 1];
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      i = end === -1 ? length : end + 3;
      continue;
    }
    if (next === "!" || next === "?") {
      const end = html.indexOf(">", i);
      i = end === -1 ? length : end + 1;
      continue;
    }
    if (next === "/" && isLetter(html.charCodeAt(i + 2))) {
      const end = html.indexOf(">", i);
      if (end === -1) return;
      const name = /^[^\s/>]+/.exec(html.slice(i + 2, end))?.[0] ?? "";
      yield { type: "close", name: name.toLowerCase() };
      i = end + 1;
      continue;
    }
    if (!isLetter(html.charCodeAt(i + 1))) {
      yield { type: "text", text: "<" };
      i++;
      continue;
    }
    const tag = readTag(html, i + 1);
    if (tag === undefined) return;
    yield { type: "open", name: tag.name, attributes: tag.attributes };
    i = tag.end;
    if (RAW_TEXT.has(tag.name)) {
      const closing = new RegExp(`</${tag.name}`, "gi");
      closing.lastIndex = i;
      const end = closing.exec(html)?.index ?? length;
      if (end > i) yield { type: "text", text: tag.name === "title" || tag.name === "textarea" ? decodeEntities(html.slice(i, end)) : "" };
      i = end;
    }
  }
}

function isLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isSpace(char: string | undefined): boolean {
  return char === " " || char === "\n" || char === "\t" || char === "\r" || char === "\f";
}

function readTag(html: string, start: number): { name: string; attributes: Map<string, string>; end: number } | undefined {
  let i = start;
  while (i < html.length && !isSpace(html[i]) && html[i] !== ">" && html[i] !== "/") i++;
  const name = html.slice(start, i).toLowerCase();
  const attributes = new Map<string, string>();
  for (;;) {
    while (isSpace(html[i]) || html[i] === "/") i++;
    if (i >= html.length) return undefined;
    if (html[i] === ">") return { name, attributes, end: i + 1 };
    const nameStart = i;
    while (i < html.length && !isSpace(html[i]) && html[i] !== ">" && html[i] !== "/" && (html[i] !== "=" || i === nameStart)) i++;
    const attribute = html.slice(nameStart, i).toLowerCase();
    while (isSpace(html[i])) i++;
    let value = "";
    if (html[i] === "=") {
      i++;
      while (isSpace(html[i])) i++;
      const quote = html[i];
      if (quote === '"' || quote === "'") {
        const end = html.indexOf(quote, i + 1);
        if (end === -1) return undefined;
        value = html.slice(i + 1, end);
        i = end + 1;
      } else {
        const valueStart = i;
        while (i < html.length && !isSpace(html[i]) && html[i] !== ">") i++;
        value = html.slice(valueStart, i);
      }
    }
    if (!attributes.has(attribute)) attributes.set(attribute, decodeEntities(value));
  }
}

/** Named character references that bookmark files contain; the rest of HTML's list stays as written. */
const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  copy: "©",
  reg: "®",
  trade: "™",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  lsquo: "‘",
  rsquo: "’",
  sbquo: "‚",
  ldquo: "“",
  rdquo: "”",
  bdquo: "„",
  laquo: "«",
  raquo: "»",
  middot: "·",
  bull: "•",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  sect: "§",
  para: "¶",
  deg: "°",
  plusmn: "±",
  times: "×",
  divide: "÷",
  shy: "­",
  zwj: "‍",
  zwnj: "‌",
};

/** References that HTML reads without a closing semicolon. */
const LEGACY = new Set(["amp", "lt", "gt", "quot", "nbsp", "copy", "reg"]);

/**
 * Decodes HTML character references. The names in `LEGACY` decode without a
 * semicolon too, unless a letter, digit, or `=` follows, so the `&copy=1` of an
 * address stays. A numeric reference to 0, a surrogate, or past U+10FFFF
 * decodes as U+FFFD.
 */
export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(?:#(\d{1,8})|#[xX]([0-9a-fA-F]{1,7})|([A-Za-z][A-Za-z0-9]{1,31}))(;?)/g, (whole: string, decimal: string | undefined, hex: string | undefined, name: string | undefined, semicolon: string, offset: number) => {
    if (name !== undefined) {
      const named = Object.hasOwn(NAMED, name) ? NAMED[name] : undefined;
      if (named === undefined || (semicolon === "" && (!LEGACY.has(name) || text[offset + whole.length] === "="))) return whole;
      return named;
    }
    const code = decimal !== undefined ? Number.parseInt(decimal, 10) : Number.parseInt(hex ?? "", 16);
    if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "\uFFFD";
    return String.fromCodePoint(code);
  });
}
