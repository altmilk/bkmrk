// Draws the site's icons and social preview into public/ and copies the icons
// to apps/docs. Run with `pnpm --filter @bkmrk/site icons`.
import { copyFile, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const TEAL = "#0d6f66";
const publicDir = path.resolve(import.meta.dirname, "../public");
const docsDir = path.resolve(import.meta.dirname, "../../docs");
const docsPublicDir = path.join(docsDir, "public");

const ICON_SHAPES = `<rect width="16" height="16" rx="3" fill="${TEAL}"/><path d="M5 3H11V13L8 10L5 13Z" fill="#fff"/>`;
const FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">${ICON_SHAPES}</svg>\n`;

const OG = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#ffffff"/>
  <g transform="translate(96 150) scale(10)">${ICON_SHAPES}</g>
  <text x="96" y="430" font-family="DejaVu Sans Mono, monospace" font-weight="700" font-size="96" fill="#1a1a1a">bkmrk</text>
  <text x="96" y="510" font-family="DejaVu Sans, sans-serif" font-size="44" fill="#55555f">A bookmark manager that runs your rules</text>
</svg>`;

await writeFile(path.join(publicDir, "favicon.svg"), FAVICON);
await sharp(Buffer.from(FAVICON), { density: 72 * 2 }).resize(32, 32).png().toFile(path.join(publicDir, "favicon.png"));
// Apple's home-screen icon needs an opaque square; iOS rounds the corners itself.
await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="${TEAL}"/><path d="M5 3H11V13L8 10L5 13Z" fill="#fff"/></svg>`), { density: 72 * 12 })
  .resize(180, 180)
  .png()
  .toFile(path.join(publicDir, "apple-touch-icon.png"));
await sharp(Buffer.from(OG)).png({ compressionLevel: 9 }).toFile(path.join(publicDir, "og.png"));
for (const file of ["favicon.svg", "favicon.png", "apple-touch-icon.png"]) await copyFile(path.join(publicDir, file), path.join(docsPublicDir, file));
await copyFile(path.join(publicDir, "favicon.svg"), path.join(docsDir, "src/assets/icon.svg"));
