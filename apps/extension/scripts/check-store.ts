// Checks the store listings in docs/store/ against the built manifests in
// .output (run `pnpm build` first) and their own limits: the permissions, each
// "Limit: N characters", Chrome's short description, Firefox's data collection
// block, and the screenshots' names and sizes. The public copy holds no
// listings, so there it checks the builds, the privacy policy's permission
// table, and the screenshots' sizes.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { grants, manifestProblems } from "../e2e/manifest.ts";

type Browser = "chrome" | "firefox";

const root = path.resolve(import.meta.dirname, "../../..");
const storeDir = path.join(root, "docs/store");
const problems: string[] = [];

function manifest(browser: Browser): Record<string, unknown> {
  const file = path.join(root, `apps/extension/.output/${browser}-mv3/manifest.json`);
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch (error) {
    throw new Error(`can't read ${path.relative(root, file)}; run pnpm build first`, { cause: error });
  }
}

interface Section {
  level: number;
  heading: string;
  lines: string[];
}

function sections(markdown: string): Section[] {
  const result: Section[] = [{ level: 0, heading: "", lines: [] }];
  let fenced = false;
  for (const line of markdown.split("\n")) {
    if (line.startsWith("```")) fenced = !fenced;
    const heading = fenced ? null : /^(#+) (.*)$/.exec(line);
    if (heading?.[1] && heading[2] !== undefined) result.push({ level: heading[1].length, heading: heading[2], lines: [] });
    else result.at(-1)?.lines.push(line);
  }
  return result;
}

function blocks(lines: string[], language: string): string[] {
  const found: string[] = [];
  let open: string[] | undefined;
  for (const line of lines) {
    if (open === undefined && line === "```" + language) open = [];
    else if (open !== undefined && line === "```") {
      found.push(open.join("\n"));
      open = undefined;
    } else open?.push(line);
  }
  return found;
}

const sorted = (values: string[]) => [...values].sort();
const same = (a: string[], b: string[]) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

const KINDS: Record<string, string> = {
  required: "permissions",
  optional: "optional_permissions",
  "host access": "host_permissions",
  "optional host access": "optional_host_permissions",
};

function checkPermissions(file: string, all: Section[], browser: Browser): void {
  const start = all.findIndex((section) => section.level === 2 && section.heading === "Permissions");
  if (start === -1) {
    problems.push(`${file}: no "## Permissions" section`);
    return;
  }
  const listed: Record<string, string[]> = Object.fromEntries(Object.values(KINDS).map((key) => [key, []]));
  for (const section of all.slice(start + 1)) {
    if (section.level <= 2) break;
    const match = /^(.*) \(([^)]+)\)$/.exec(section.heading);
    const key = match?.[2] === undefined ? undefined : KINDS[match[2]];
    if (match?.[1] === undefined || key === undefined) {
      problems.push(`${file}: permission heading "${section.heading}" doesn't end in (${Object.keys(KINDS).join("), (")})`);
      continue;
    }
    listed[key]?.push(...[...match[1].matchAll(/`([^`]+)`/g)].map((name) => name[1] ?? ""));
  }
  const expected = grants(browser);
  for (const key of Object.values(KINDS)) {
    const want = expected[key] as string[];
    const have = listed[key] ?? [];
    if (!same(want, have)) problems.push(`${file}: lists ${key} ${JSON.stringify(sorted(have))}, the ${browser} manifest grants ${JSON.stringify(sorted(want))}`);
  }
}

function checkLimits(file: string, all: Section[]): void {
  for (const section of all) {
    const limit = section.lines.map((line) => /^Limit: ([\d,]+) characters\b/.exec(line)?.[1]).find((value) => value !== undefined);
    if (limit === undefined) continue;
    const max = Number(limit.replaceAll(",", ""));
    const texts = blocks(section.lines, "text");
    if (texts.length === 0) problems.push(`${file}: "${section.heading}" states a limit and holds no text block`);
    for (const text of texts) {
      const length = [...text].length;
      if (length > max) problems.push(`${file}: "${section.heading}" is ${length} characters, over its limit of ${max}`);
    }
  }
}

function read(name: string): Section[] {
  return sections(readFileSync(path.join(storeDir, name), "utf8"));
}

const chrome = manifest("chrome");
const firefox = manifest("firefox");
for (const [browser, built] of [["chrome", chrome], ["firefox", firefox]] as const) {
  for (const problem of manifestProblems(built, browser)) problems.push(`${browser} build: ${problem}`);
}

const LISTINGS = ["chrome.md", "firefox.md", "checklist.md"];
const missing = LISTINGS.filter((name) => !existsSync(path.join(storeDir, name)));
if (missing.length > 0 && missing.length < LISTINGS.length) problems.push(`docs/store has no ${missing.join(" or ")}`);
const holdsListings = missing.length === 0;

if (holdsListings) {
  const chromeDoc = read("chrome.md");
  checkPermissions("chrome.md", chromeDoc, "chrome");
  checkLimits("chrome.md", chromeDoc);
  const short = blocks(chromeDoc.find((section) => section.heading === "Short description")?.lines ?? [], "text")[0];
  if (short !== chrome.description) problems.push(`chrome.md: the short description ${JSON.stringify(short)} isn't the manifest's description ${JSON.stringify(chrome.description)}`);

  const firefoxDoc = read("firefox.md");
  checkPermissions("firefox.md", firefoxDoc, "firefox");
  checkLimits("firefox.md", firefoxDoc);
  const declared = blocks(firefoxDoc.find((section) => section.heading === "Data collection")?.lines ?? [], "json")[0];
  const gecko = (firefox.browser_specific_settings as { gecko?: { data_collection_permissions?: unknown } } | undefined)?.gecko;
  if (declared === undefined) problems.push(`firefox.md: no json block under "## Data collection"`);
  else if (JSON.stringify(JSON.parse(declared)) !== JSON.stringify(gecko?.data_collection_permissions)) {
    problems.push(`firefox.md: the data collection block ${declared.replaceAll(/\s+/g, " ")} isn't the manifest's ${JSON.stringify(gecko?.data_collection_permissions)}`);
  }
}

const policy = read("privacy-policy.md");
const table = policy.find((section) => section.heading === "Permissions")?.lines.filter((line) => line.startsWith("| `")) ?? [];
const inPolicy = table.flatMap((line) => [...(line.split("|")[1] ?? "").matchAll(/`([^`]+)`/g)].map((name) => name[1] ?? ""));
const granted = [...new Set((["chrome", "firefox"] as const).flatMap((browser) => Object.values(KINDS).flatMap((key) => grants(browser)[key] as string[])))];
if (!same(inPolicy, granted)) problems.push(`privacy-policy.md: the permission table lists ${JSON.stringify(sorted(inPolicy))}, the manifests grant ${JSON.stringify(sorted(granted))}`);

function pngSize(file: string): { width: number; height: number } | undefined {
  const bytes = readFileSync(file);
  if (bytes.length < 24 || bytes.toString("latin1", 12, 16) !== "IHDR") return undefined;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

const PROMO = "promo-small.png";
const CHROME_SCREENSHOTS = 5;
const onDisk = readdirSync(path.join(storeDir, "screenshots")).filter((name) => name.endsWith(".png"));
for (const name of onDisk) {
  const size = pngSize(path.join(storeDir, "screenshots", name));
  const want = name === PROMO ? { width: 440, height: 280 } : { width: 1280, height: 800 };
  if (size?.width !== want.width || size.height !== want.height) problems.push(`screenshots/${name} is ${size === undefined ? "not a PNG" : `${size.width}x${size.height}`}, not ${want.width}x${want.height}`);
}
if (holdsListings) {
  const shots = read("checklist.md").find((section) => section.heading === "4. Screenshots")?.lines ?? [];
  const names = (line: string) => [...line.matchAll(/`([^`]+\.png)`/g)].map((name) => name[1] ?? "");
  const tabled = shots.filter((line) => line.startsWith("| `")).flatMap((line) => names(line.split("|")[1] ?? ""));
  if (!same(tabled, onDisk)) problems.push(`checklist.md: the screenshot table lists ${JSON.stringify(sorted(tabled))}, docs/store/screenshots holds ${JSON.stringify(sorted(onDisk))}`);
  const listItem = (start: string) => {
    const first = shots.findIndex((line) => line.startsWith(start));
    if (first === -1) return "";
    const item = [shots[first] as string];
    for (const line of shots.slice(first + 1)) {
      if (line.trim() === "" || line.startsWith("- ") || !line.startsWith(" ")) break;
      item.push(line);
    }
    return item.join(" ");
  };
  const stated = Number(/Chrome takes at most (\d+) screenshots/.exec(shots.join(" "))?.[1]);
  if (stated !== CHROME_SCREENSHOTS) problems.push(`checklist.md: "4. Screenshots" should say "Chrome takes at most ${CHROME_SCREENSHOTS} screenshots"`);
  const forChrome = names(listItem("- Chrome:"));
  const forAmo = names(listItem("- AMO:"));
  if (forChrome.length === 0 || forChrome.length > CHROME_SCREENSHOTS) problems.push(`checklist.md: the Chrome list names ${forChrome.length} screenshots; Chrome takes 1 to ${CHROME_SCREENSHOTS}`);
  if (new Set(forChrome).size !== forChrome.length) problems.push(`checklist.md: the Chrome list names a screenshot twice`);
  const uploaded = [...new Set([...forChrome, ...forAmo])];
  if (!same(uploaded, tabled.filter((name) => name !== PROMO))) problems.push(`checklist.md: the Chrome and AMO lists name ${JSON.stringify(sorted(uploaded))}, the table's screenshots are ${JSON.stringify(sorted(tabled.filter((name) => name !== PROMO)))}`);
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  process.exit(1);
}
console.log(holdsListings ? "docs/store matches the built manifests, its limits, and its screenshots" : "The privacy policy matches the built manifests, and the screenshots have their sizes; this copy has no store listings to check");
