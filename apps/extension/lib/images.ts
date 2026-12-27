// Turns untrusted image bytes into the icons and thumbnails the extension
// stores. Bytes are decoded only after their header shows a raster format
// within the caps, and only the canvas's own encoding is stored. SVG and
// unknown formats are refused.
import type { PageImages } from "./capture-reader.ts";

export interface ImageInfo {
  format: "png" | "jpeg" | "gif" | "webp" | "bmp" | "ico";
  width: number;
  height: number;
}

/** The most bytes and the longest side, in pixels, a source may have before it is decoded. */
export interface SourceCaps {
  bytes: number;
  side: number;
}

export interface Encoded {
  blob: Blob;
  width: number;
  height: number;
}

export const ICON_SIZE = 64;
export const ICON_BYTES = 16 * 1024;
export const ICON_SOURCE: SourceCaps = { bytes: 1024 * 1024, side: 1024 };

/** Thumbnails are cropped from the top to this shape. */
export const THUMBNAIL_WIDTH = 480;
export const THUMBNAIL_HEIGHT = 300;
/** The encoder steps down its quality until a thumbnail fits in this many bytes. */
export const THUMBNAIL_TARGET_BYTES = 40 * 1024;
export const THUMBNAIL_BYTES = 64 * 1024;
export const PAGE_IMAGE_SOURCE: SourceCaps = { bytes: 8 * 1024 * 1024, side: 8192 };
export const SCREEN_SOURCE: SourceCaps = { bytes: 32 * 1024 * 1024, side: 16384 };
// What the page script encoded is untrusted and decoded again, under a stored image's caps.
export const ENCODED_ICON: SourceCaps = { bytes: ICON_BYTES, side: ICON_SIZE };
export const ENCODED_THUMBNAIL: SourceCaps = { bytes: THUMBNAIL_BYTES, side: THUMBNAIL_WIDTH };

const THUMBNAIL_ENCODINGS = [
  { type: "image/webp", quality: 0.75 },
  { type: "image/webp", quality: 0.6 },
  { type: "image/webp", quality: 0.45 },
  { type: "image/jpeg", quality: 0.7 },
  { type: "image/jpeg", quality: 0.5 },
] as const;
const ICON_ENCODINGS = [{ type: "image/png" }, { type: "image/webp", quality: 0.85 }] as const;

const u16le = (bytes: Uint8Array, at: number) => (bytes[at] as number) | ((bytes[at + 1] as number) << 8);
const u16be = (bytes: Uint8Array, at: number) => ((bytes[at] as number) << 8) | (bytes[at + 1] as number);
const u24le = (bytes: Uint8Array, at: number) => u16le(bytes, at) | ((bytes[at + 2] as number) << 16);
const u32be = (bytes: Uint8Array, at: number) => ((u16be(bytes, at) << 16) >>> 0) + u16be(bytes, at + 2);
const i32le = (bytes: Uint8Array, at: number) => u16le(bytes, at) | (u16le(bytes, at + 2) << 16);
const ascii = (bytes: Uint8Array, at: number, text: string) => [...text].every((char, i) => bytes[at + i] === char.charCodeAt(0));

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function pngSize(bytes: Uint8Array, at: number): { width: number; height: number } | undefined {
  if (bytes.length < at + 24 || !PNG_SIGNATURE.every((byte, i) => bytes[at + i] === byte) || !ascii(bytes, at + 12, "IHDR")) return undefined;
  return { width: u32be(bytes, at + 16), height: u32be(bytes, at + 20) };
}

function jpegSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1] as number;
    if (marker === 0xff) {
      at++;
      continue;
    }
    // Start-of-frame markers, other than DHT (C4), JPG (C8), and DAC (CC), hold the size.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: u16be(bytes, at + 5), width: u16be(bytes, at + 7) };
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      at += 2;
      continue;
    }
    at += 2 + u16be(bytes, at + 2);
  }
  return undefined;
}

function webpSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.length < 30) return undefined;
  if (ascii(bytes, 12, "VP8 ")) return { width: u16le(bytes, 26) & 0x3fff, height: u16le(bytes, 28) & 0x3fff };
  if (ascii(bytes, 12, "VP8L")) {
    const bits = (bytes[21] as number) | ((bytes[22] as number) << 8) | ((bytes[23] as number) << 16) | ((bytes[24] as number) << 24);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (ascii(bytes, 12, "VP8X")) return { width: u24le(bytes, 24) + 1, height: u24le(bytes, 27) + 1 };
  return undefined;
}

/** The largest image the file holds; an embedded PNG states its size in its own header. */
function icoSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  const count = u16le(bytes, 4);
  if (count === 0 || bytes.length < 6 + count * 16) return undefined;
  let width = 0;
  let height = 0;
  for (let i = 0; i < count; i++) {
    const entry = 6 + i * 16;
    const offset = u16le(bytes, entry + 12) + u16le(bytes, entry + 14) * 65536;
    const png = pngSize(bytes, offset);
    width = Math.max(width, png?.width ?? (bytes[entry] || 256));
    height = Math.max(height, png?.height ?? (bytes[entry + 1] || 256));
  }
  return { width, height };
}

export function imageInfo(bytes: Uint8Array): ImageInfo | undefined {
  let size: { width: number; height: number } | undefined;
  let format: ImageInfo["format"];
  if (pngSize(bytes, 0) !== undefined) [format, size] = ["png", pngSize(bytes, 0)];
  else if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) [format, size] = ["jpeg", jpegSize(bytes)];
  else if (ascii(bytes, 0, "GIF87a") || ascii(bytes, 0, "GIF89a")) [format, size] = ["gif", bytes.length >= 10 ? { width: u16le(bytes, 6), height: u16le(bytes, 8) } : undefined];
  else if (ascii(bytes, 0, "RIFF") && ascii(bytes, 8, "WEBP")) [format, size] = ["webp", webpSize(bytes)];
  else if (ascii(bytes, 0, "BM") && bytes.length >= 26) [format, size] = ["bmp", { width: Math.abs(i32le(bytes, 18)), height: Math.abs(i32le(bytes, 22)) }];
  else if (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0 && bytes.length >= 22) [format, size] = ["ico", icoSize(bytes)];
  else return undefined;
  if (size === undefined || size.width === 0 || size.height === 0) return undefined;
  return { format, ...size };
}

function withinCaps(bytes: Uint8Array, caps: SourceCaps): ImageInfo | undefined {
  if (bytes.length > caps.bytes) return undefined;
  const info = imageInfo(bytes);
  return info !== undefined && info.width <= caps.side && info.height <= caps.side ? info : undefined;
}

/** Keeps the first encoding that fits `target` bytes, or else the smallest that fits `limit`. */
async function draw(
  bitmap: ImageBitmap,
  region: { x: number; y: number; width: number; height: number },
  width: number,
  height: number,
  encodings: readonly { type: string; quality?: number }[],
  target: number,
  limit: number,
): Promise<Encoded | undefined> {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (context === null) return undefined;
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, region.x, region.y, region.width, region.height, 0, 0, width, height);
  let smallest: Blob | undefined;
  for (const encoding of encodings) {
    const blob = await canvas.convertToBlob(encoding);
    // A browser without the encoder answers with PNG.
    if (blob.type !== encoding.type) continue;
    if (blob.size <= target) return { blob, width, height };
    if (smallest === undefined || blob.size < smallest.size) smallest = blob;
  }
  return smallest !== undefined && smallest.size <= limit ? { blob: smallest, width, height } : undefined;
}

async function decode(bytes: Uint8Array, caps: SourceCaps): Promise<ImageBitmap | undefined> {
  const info = withinCaps(bytes, caps);
  if (info === undefined) return undefined;
  try {
    const bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]));
    if (bitmap.width <= caps.side && bitmap.height <= caps.side) return bitmap;
    bitmap.close();
  } catch {
    // Bytes that don't decode give no image.
  }
  return undefined;
}

export async function encodeIcon(bytes: Uint8Array, caps: SourceCaps = ICON_SOURCE): Promise<Encoded | undefined> {
  const bitmap = await decode(bytes, caps);
  if (bitmap === undefined) return undefined;
  try {
    const scale = Math.min(1, ICON_SIZE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    return await draw(bitmap, { x: 0, y: 0, width: bitmap.width, height: bitmap.height }, width, height, ICON_ENCODINGS, ICON_BYTES, ICON_BYTES);
  } finally {
    bitmap.close();
  }
}

export async function encodeThumbnail(bytes: Uint8Array, caps: SourceCaps): Promise<Encoded | undefined> {
  const bitmap = await decode(bytes, caps);
  if (bitmap === undefined) return undefined;
  try {
    const shape = THUMBNAIL_WIDTH / THUMBNAIL_HEIGHT;
    const region =
      bitmap.width / bitmap.height > shape
        ? { width: Math.round(bitmap.height * shape), height: bitmap.height }
        : { width: bitmap.width, height: Math.round(bitmap.width / shape) };
    const x = Math.floor((bitmap.width - region.width) / 2);
    const scale = Math.min(1, THUMBNAIL_WIDTH / region.width);
    const width = Math.max(1, Math.round(region.width * scale));
    const height = Math.max(1, Math.round(region.height * scale));
    return await draw(bitmap, { x, y: 0, ...region }, width, height, THUMBNAIL_ENCODINGS, THUMBNAIL_TARGET_BYTES, THUMBNAIL_BYTES);
  } finally {
    bitmap.close();
  }
}

/** `undefined` when `text` isn't base64, the form the page script sends images in, since `scripting.executeScript` results carry only JSON. */
export function fromBase64(text: string): Uint8Array | undefined {
  try {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return undefined;
  }
}

const base64Length = (bytes: number) => Math.ceil(bytes / 3) * 4;

export function isPageImages(value: unknown): value is PageImages {
  if (typeof value !== "object" || value === null) return false;
  const { address, icon, image } = value as Record<string, unknown>;
  const text = (field: unknown, caps: SourceCaps) => field === undefined || (typeof field === "string" && field.length <= base64Length(caps.bytes));
  return typeof address === "string" && text(icon, ENCODED_ICON) && text(image, ENCODED_THUMBNAIL);
}

/** Decodes and encodes the images again, since the page's context can hand back any bytes. */
export async function decodePageImages(value: PageImages): Promise<{ icon?: Encoded; image?: Encoded }> {
  const iconBytes = value.icon === undefined ? undefined : fromBase64(value.icon);
  const imageBytes = value.image === undefined ? undefined : fromBase64(value.image);
  const icon = iconBytes === undefined ? undefined : await encodeIcon(iconBytes, ENCODED_ICON);
  const image = imageBytes === undefined ? undefined : await encodeThumbnail(imageBytes, ENCODED_THUMBNAIL);
  return { ...(icon !== undefined && { icon }), ...(image !== undefined && { image }) };
}
