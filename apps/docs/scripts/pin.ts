// Records the current hash of every pin of the named hand-written pages, once
// each page agrees with the text its pins cover:
//   pnpm --filter @bkmrk/docs pin import-export.md rules/network.md
import { writeFileSync } from "node:fs";
import { argv } from "node:process";
import { describePin, pinHash, PINS_FILE, readPins } from "./pins.ts";

const pages = argv.slice(2);
if (pages.length === 0) throw new Error("Name the pages to pin, such as import-export.md");
const pins = readPins();
for (const page of pages) {
  const list = pins[page];
  if (list === undefined) throw new Error(`pins.json has no page ${page}`);
  for (const pin of list) {
    const sha256 = pinHash(pin);
    if (sha256 !== pin.sha256) console.log(`${page}: ${describePin(pin)}`);
    pin.sha256 = sha256;
  }
}
writeFileSync(PINS_FILE, `${JSON.stringify(pins, null, 2)}\n`);
