import { HTML_LIMIT_BYTES, type PageRead } from "./protocol.ts";

const SHADOW_ROOTS = 5_000;

const escapeAttribute = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/\u00a0/g, "&nbsp;");

function doctype(document: Document): string {
  const type = document.doctype;
  if (type === null) return "";
  const ids = type.publicId !== "" ? ` PUBLIC "${type.publicId}"${type.systemId !== "" ? ` "${type.systemId}"` : ""}` : type.systemId !== "" ? ` SYSTEM "${type.systemId}"` : "";
  return `<!DOCTYPE ${type.name}${ids}>\n`;
}

function openShadowRoots(document: Document): ShadowRoot[] {
  const found: ShadowRoot[] = [];
  const roots: Node[] = [document];
  for (let root = roots.pop(); root !== undefined && found.length < SHADOW_ROOTS; root = roots.pop()) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node !== null && found.length < SHADOW_ROOTS; node = walker.nextNode()) {
      const shadow = (node as Element).shadowRoot;
      if (shadow === null) continue;
      found.push(shadow);
      roots.push(shadow);
    }
  }
  return found;
}

export function serializeDocument(document: Document): PageRead["html"] {
  const root = document.documentElement;
  let content: string;
  let serializer: PageRead["html"]["serializer"] = "getHTML";
  let shadowRoots: ShadowRoot[] = [];
  if (root !== null && typeof root.getHTML === "function") {
    const attributes = [...root.attributes].map((attribute) => ` ${attribute.name}="${escapeAttribute(attribute.value)}"`).join("");
    let inner: string;
    try {
      shadowRoots = openShadowRoots(document);
      inner = root.getHTML({ shadowRoots });
    } catch {
      // A browser that refuses the roots it was handed serializes without them.
      shadowRoots = [];
      inner = root.getHTML();
    }
    content = `${doctype(document)}<${root.localName}${attributes}>${inner}</${root.localName}>`;
  } else {
    serializer = "XMLSerializer";
    content = doctype(document) + new XMLSerializer().serializeToString(root ?? document);
  }
  const length = content.length;
  const buffer = new Uint8Array(Math.min(HTML_LIMIT_BYTES, length * 3));
  // `encodeInto` stops at a whole character, so the cut never splits one.
  const { read, written } = new TextEncoder().encodeInto(content, buffer);
  const truncated = read < length;
  return { content: truncated ? content.slice(0, read) : content, bytes: written, length, truncated, shadowRoots: shadowRoots.length, serializer };
}
