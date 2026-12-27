// Draws the extension icon at every manifest size, with shape edges on whole
// pixels at 16 px and its multiples, and the Chrome Web Store's icon, which has
// 96x96 artwork in 16 pixels of transparent padding
// (https://developer.chrome.com/docs/webstore/images).
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";

const SIZES = [16, 32, 48, 96, 128];
const SAMPLES = 8;
const TEAL = [0x0d, 0x6f, 0x66];
// In units of the icon's width.
const CORNER_RADIUS = 3 / 16;
const RIBBON = { left: 5 / 16, right: 11 / 16, top: 3 / 16, bottom: 13 / 16, notch: 3 / 16 };

const outDir = path.resolve(import.meta.dirname, "../public/icon");
const storeIcon = path.resolve(import.meta.dirname, "../../../docs/store/icon-128.png");

function inSquare(x: number, y: number): boolean {
  const dx = Math.max(CORNER_RADIUS - x, x - (1 - CORNER_RADIUS), 0);
  const dy = Math.max(CORNER_RADIUS - y, y - (1 - CORNER_RADIUS), 0);
  return dx * dx + dy * dy <= CORNER_RADIUS * CORNER_RADIUS;
}

function inRibbon(x: number, y: number): boolean {
  const { left, right, top, bottom, notch } = RIBBON;
  if (x < left || x > right || y < top) return false;
  const halfWidth = (right - left) / 2;
  const fromCenter = Math.abs(x - (left + right) / 2) / halfWidth;
  return y <= bottom - notch * (1 - fromCenter);
}

function pixels(size: number): Buffer {
  const rgba = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let square = 0;
      let ribbon = 0;
      for (let sy = 0; sy < SAMPLES; sy++) {
        for (let sx = 0; sx < SAMPLES; sx++) {
          const x = (px + (sx + 0.5) / SAMPLES) / size;
          const y = (py + (sy + 0.5) / SAMPLES) / size;
          if (inSquare(x, y)) {
            square++;
            if (inRibbon(x, y)) ribbon++;
          }
        }
      }
      const color = TEAL.map((teal) => (square === 0 ? 0 : Math.round((teal * (square - ribbon) + 255 * ribbon) / square)));
      rgba.set([...color, Math.round((255 * square) / (SAMPLES * SAMPLES))], (py * size + px) * 4);
    }
  }
  return rgba;
}

function chunk(type: string, data: Buffer): Buffer {
  const typed = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, crc]);
}

function png(artwork: number, padding = 0): Buffer {
  const size = artwork + 2 * padding;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA, no interlace
  const rgba = pixels(artwork);
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < artwork; y++) rgba.copy(rows, (y + padding) * (size * 4 + 1) + 1 + padding * 4, y * artwork * 4, (y + 1) * artwork * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

mkdirSync(outDir, { recursive: true });
for (const size of SIZES) {
  writeFileSync(path.join(outDir, `${size}.png`), png(size));
  console.log(`wrote ${path.join(outDir, `${size}.png`)}`);
}
writeFileSync(storeIcon, png(96, 16));
console.log(`wrote ${storeIcon}`);
