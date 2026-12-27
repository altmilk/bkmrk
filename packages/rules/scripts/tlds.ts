// Writes src/tlds.ts from IANA's list of root zone top-level domains:
// `pnpm --filter @bkmrk/rules tlds <tlds-alpha-by-domain.txt>`, with the file from
// https://data.iana.org/TLD/tlds-alpha-by-domain.txt.
import { readFile, writeFile } from "node:fs/promises";
import { argv } from "node:process";

const [path] = argv.slice(2);
if (path === undefined) throw new Error("usage: tlds.ts <tlds-alpha-by-domain.txt>");
const [header = "", ...lines] = new TextDecoder().decode(await readFile(path)).split("\n");
const version = /^# Version (\d+),/.exec(header)?.[1];
if (version === undefined) throw new Error(`${path} doesn't start with IANA's version line`);
const labels = lines.map((line) => line.trim().toLowerCase()).filter(Boolean);
const bad = labels.filter((label) => !/^(xn--)?[a-z0-9-]+$/.test(label));
if (bad.length > 0) throw new Error(`labels that aren't LDH: ${bad.join(", ")}`);
await writeFile(
  new URL("../src/tlds.ts", import.meta.url),
  `// IANA's root zone top-level domains, lowercased, from https://data.iana.org/TLD/tlds-alpha-by-domain.txt.
// \`pnpm --filter @bkmrk/rules tlds <file>\` writes this file.
export const TLDS_VERSION = "${version}";
export const TLDS_COUNT = ${labels.length};
export const TLDS: readonly string[] = [
${labels.map((label) => `  "${label}",`).join("\n")}
];
`,
);
console.log(`${labels.length} labels, version ${version}`);
