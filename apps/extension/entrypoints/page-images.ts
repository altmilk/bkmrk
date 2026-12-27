// Injected into the top frame of the tab the user saves. It installs
// `IMAGE_READER`, which lists the page's images and then fetches the chosen
// ones from the page's own context, so a server shares only what it would share
// with the page. It returns only a canvas's re-encoding, and nothing when the
// document's address isn't the bookmark's.
import { normalizeAddress } from "@bkmrk/core/address";
import { IMAGE_READER, LISTED_ICONS, type ImageRequest, type ImageSource, type PageImages, type PageOffer } from "../lib/capture-reader.ts";
import { encodeIcon, encodeThumbnail, ICON_SIZE, ICON_SOURCE, PAGE_IMAGE_SOURCE } from "../lib/images.ts";

const FETCH_MS = 5000;

/** `undefined` when the response fails, redirects without `redirects`, isn't shared with the page, or passes `limit` bytes. */
async function fetchBytes({ href, credentials }: ImageSource, limit: number, redirects: boolean): Promise<Uint8Array | undefined> {
  if (!/^(?:https?|data):/i.test(href)) return undefined;
  let response: Response;
  try {
    response = await fetch(href, { mode: "cors", credentials, cache: "force-cache", redirect: redirects ? "follow" : "error", signal: AbortSignal.timeout(FETCH_MS) });
  } catch {
    return undefined;
  }
  if (!response.ok || response.body === null || Number(response.headers.get("content-length") ?? 0) > limit) {
    await response.body?.cancel().catch(() => {});
    return undefined;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(value);
    }
  } catch {
    return undefined;
  }
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

/**
 * `blob`'s bytes as base64. In Firefox a content script can't wrap the page's
 * `ArrayBuffer` in a typed array, so this uses a `FileReader` data address.
 */
function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).slice(String(reader.result).indexOf(",") + 1));
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.readAsDataURL(blob);
  });
}

/** The longest side in a `sizes` attribute: 0 for none, `Infinity` for `any`. */
function declaredSide(sizes: string): number {
  let side = 0;
  for (const size of sizes.toLowerCase().split(/\s+/)) {
    if (size === "any") return Infinity;
    const [width, height] = size.split("x").map(Number);
    if (Number.isFinite(width) && Number.isFinite(height)) side = Math.max(side, width as number, height as number);
  }
  return side;
}

/**
 * The icon addresses to try, best first, without SVG. The page's `rel=icon` and
 * `favicon` carry same-origin credentials, as the browser's own load of the
 * tab's icon does; an `apple-touch-icon` carries none.
 */
function iconAddresses(favicon: string | undefined): ImageSource[] {
  const vectors = new Set<string>();
  const links = [...document.querySelectorAll<HTMLLinkElement>("link[rel][href]")].flatMap((link, order) => {
    const rel = link.rel.toLowerCase().split(/\s+/);
    const icon = rel.includes("icon");
    if (!icon && !rel.includes("apple-touch-icon")) return [];
    if (link.type.toLowerCase() === "image/svg+xml" || /\.svgz?(?:[?#]|$)/i.test(link.href)) {
      vectors.add(link.href);
      return [];
    }
    const side = declaredSide(link.sizes.value) || (icon ? 32 : 180);
    const rank = side >= ICON_SIZE ? side - ICON_SIZE : 10_000 + (ICON_SIZE - side);
    return [{ href: link.href, credentials: icon ? "same-origin" : "omit", rank, order } as const];
  });
  links.sort((a, b) => a.rank - b.rank || a.order - b.order);
  const sources: ImageSource[] = links.map(({ href, credentials }) => ({ href, credentials }));
  if (favicon !== undefined && !vectors.has(favicon) && !/\.svgz?(?:[?#]|$)/i.test(favicon)) sources.push({ href: favicon, credentials: "same-origin" });
  const seen = new Set<string>();
  return sources.filter(({ href }) => /^(?:https?|data):/i.test(href) && !seen.has(href) && seen.add(href)).slice(0, LISTED_ICONS);
}

async function readIcon(icons: ImageSource[], redirects: boolean): Promise<string | undefined> {
  for (const source of icons) {
    const bytes = await fetchBytes(source, ICON_SOURCE.bytes, redirects);
    const icon = bytes === undefined ? undefined : await encodeIcon(bytes);
    if (icon !== undefined) return base64(icon.blob);
  }
  return undefined;
}

function imageAddress(): ImageSource | undefined {
  const meta = document.querySelector<HTMLMetaElement>('meta[property="og:image"][content], meta[name="og:image"][content]');
  if (meta === null || !URL.canParse(meta.content, document.baseURI)) return undefined;
  const href = new URL(meta.content, document.baseURI).href;
  return /^https?:/i.test(href) ? { href, credentials: "omit" } : undefined;
}

async function readImage(source: ImageSource, redirects: boolean): Promise<string | undefined> {
  const bytes = await fetchBytes(source, PAGE_IMAGE_SOURCE.bytes, redirects);
  const image = bytes === undefined ? undefined : await encodeThumbnail(bytes, PAGE_IMAGE_SOURCE);
  return image === undefined ? undefined : base64(image.blob);
}

const UNTYPED = new Set(["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"]);

function frameDocument(frame: Element): Document | undefined {
  try {
    return (frame as HTMLIFrameElement).contentDocument ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether `root` has a password field, shown or not, or its focused field holds
 * text. Also looks in open shadow roots and same-origin frames.
 */
function sensitive(root: Document | ShadowRoot = document): boolean {
  if (root.querySelector("input[type=password]") !== null) return true;
  for (const element of Array.from(root.querySelectorAll("*"))) {
    const inner = element.shadowRoot ?? (element.localName === "iframe" || element.localName === "frame" ? frameDocument(element) : undefined);
    if (inner !== undefined && sensitive(inner)) return true;
  }
  const focused = root.activeElement;
  if (focused === null) return false;
  // By name, since a frame's elements are no instances of this window's classes.
  if (focused.localName === "input") return !UNTYPED.has((focused as HTMLInputElement).type) && (focused as HTMLInputElement).value !== "";
  if (focused.localName === "textarea") return (focused as HTMLTextAreaElement).value !== "";
  return (focused as HTMLElement).isContentEditable && (focused.textContent ?? "").trim() !== "";
}

export default defineUnlistedScript(() => {
  const answer = async (request: ImageRequest): Promise<PageOffer | PageImages | null> => {
    const address = document.URL;
    if (normalizeAddress(address) !== request.expected) return null;
    if (request.type === "list") {
      const image = imageAddress();
      return { address, icons: iconAddresses(request.favicon), ...(image !== undefined && { image }), sensitive: sensitive() };
    }
    const [icon, image] = await Promise.all([readIcon(request.icons, request.redirects), request.image === undefined ? undefined : readImage(request.image, request.redirects)]);
    return { address, ...(icon !== undefined && { icon }), ...(image !== undefined && { image }) };
  };
  Object.defineProperty(globalThis, IMAGE_READER, { value: answer, configurable: true });
});
