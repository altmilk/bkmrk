import { describe, expect, test } from "vitest";
import { decodePageImages, ICON_BYTES, ICON_SIZE, isPageImages, THUMBNAIL_BYTES, THUMBNAIL_HEIGHT, THUMBNAIL_WIDTH } from "./images.ts";

const address = "https://example.com/";

async function drawn(width: number, height: number, type: string): Promise<string> {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
  context.fillStyle = "#2b59c3";
  context.fillRect(0, 0, width, height);
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type })).arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

describe("what the page script returns", () => {
  test("decodes only within a stored image's size", async () => {
    const fits = { address, icon: await drawn(ICON_SIZE, ICON_SIZE, "image/png"), image: await drawn(THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT, "image/webp") };
    expect(isPageImages(fits)).toBe(true);
    const read = await decodePageImages(fits);
    expect([read.icon?.width, read.image?.width]).toEqual([ICON_SIZE, THUMBNAIL_WIDTH]);

    const large = { address, icon: await drawn(ICON_SIZE * 4, ICON_SIZE * 4, "image/png"), image: await drawn(THUMBNAIL_WIDTH * 4, THUMBNAIL_HEIGHT * 4, "image/webp") };
    expect(isPageImages(large)).toBe(true);
    expect(await decodePageImages(large)).toEqual({});
  });

  test("refuses text longer than a stored image's base64", () => {
    const text = (bytes: number) => "A".repeat(Math.ceil(bytes / 3) * 4);
    expect(isPageImages({ address, icon: text(ICON_BYTES), image: text(THUMBNAIL_BYTES) })).toBe(true);
    expect(isPageImages({ address, icon: `${text(ICON_BYTES)}AAAA` })).toBe(false);
    expect(isPageImages({ address, image: `${text(THUMBNAIL_BYTES)}AAAA` })).toBe(false);
  });
});
