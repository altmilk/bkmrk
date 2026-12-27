// Fails unless the environment leaves the store packages unchanged. Zips the
// extension once with a clean environment and once with hostile variables and
// .env files, and exits 1 unless both match .output byte for byte and neither
// holds the debug build's marker. Run after `pnpm zip`.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEBUG_MARKER } from "../debug/protocol.ts";

const extensionDir = path.resolve(import.meta.dirname, "..");

if (process.argv[2] === "zip") {
  const { zip } = await import("wxt");
  await zip({ root: extensionDir, browser: process.argv[3] as "chrome" | "firefox", manifestVersion: 3, outDir: process.argv[4] as string });
  process.exit(0);
}

const variant = JSON.stringify({ prefixFrom: 3, syncRestore: true });
const hostileVariables = {
  WXT_BENCH_INDEX: variant,
  VITE_BENCH_INDEX: variant,
  BENCH_INDEX: variant,
  __BENCH_INDEX__: variant,
  WXT_BKMRK_DEBUG_COLLECTOR: "http://127.0.0.1:4830/",
  VITE_BKMRK_DEBUG_COLLECTOR: "http://127.0.0.1:4830/",
  __BKMRK_DEBUG_COLLECTOR__: "http://127.0.0.1:4830/",
  __BKMRK_DEBUG_COMMIT__: "hostile",
  NODE_ENV: "development",
};
const hostileFile = "WXT_BENCH_INDEX=not JSON\nVITE_BENCH_INDEX=not JSON\n__BENCH_INDEX__={\"prefixFrom\":2}\nVITE_BKMRK_DEBUG_COLLECTOR=http://127.0.0.1:4830/\nNODE_ENV=development\n";

function cleanEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(WXT|VITE)_/.test(name) && !(name in hostileVariables)));
}

function zipInto(outDir: string, env: NodeJS.ProcessEnv): void {
  for (const browser of ["chrome", "firefox"]) {
    execFileSync(process.execPath, [import.meta.filename, "zip", browser, outDir], { cwd: extensionDir, env, stdio: ["ignore", "ignore", "inherit"] });
  }
}

function hashes(dir: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.relative(dir, path.join(entry.parentPath, entry.name));
    if (!/^(chrome-mv3|firefox-mv3)\//.test(file) && !/^bkmrk-(?!debug-).*\.zip$/.test(file)) continue;
    result.set(file, createHash("sha256").update(readFileSync(path.join(dir, file))).digest("hex"));
  }
  return result;
}

function debugFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.relative(dir, path.join(entry.parentPath, entry.name));
    if (/^(chrome-mv3|firefox-mv3)\//.test(file) && readFileSync(path.join(dir, file)).includes(DEBUG_MARKER)) found.push(file);
  }
  return found;
}

function compare(name: string, expected: Map<string, string>, actual: Map<string, string>): string[] {
  const problems: string[] = [];
  for (const [file, hash] of expected) {
    if (!actual.has(file)) problems.push(`${name}: missing ${file}`);
    else if (actual.get(file) !== hash) problems.push(`${name}: differs: ${file}`);
  }
  for (const file of actual.keys()) if (!expected.has(file)) problems.push(`${name}: extra ${file}`);
  return problems;
}

const scratch = mkdtempSync(path.join(os.tmpdir(), "bkmrk-env-"));
const written: string[] = [];
let problems: string[];
try {
  const clean = path.join(scratch, "clean");
  const hostile = path.join(scratch, "hostile");
  zipInto(clean, cleanEnvironment());
  for (const name of [".env.local", ".env.production.local"]) {
    const file = path.join(extensionDir, name);
    if (existsSync(file)) continue;
    writeFileSync(file, hostileFile);
    written.push(file);
  }
  zipInto(hostile, { ...cleanEnvironment(), ...hostileVariables });
  const reference = hashes(path.join(extensionDir, ".output"));
  problems = [
    ...compare("the build without WXT_ and VITE_ variables against .output", reference, hashes(clean)),
    ...compare("the build with hostile variables and .env files against .output", reference, hashes(hostile)),
    ...[clean, hostile].flatMap((dir) => debugFiles(dir).map((file) => `${path.basename(dir)}: ${file} holds the debug build's marker`)),
  ];
  if (problems.length === 0) console.log(`the environment leaves all ${reference.size} package files unchanged`);
} catch (error) {
  problems = [error instanceof Error ? error.message : String(error)];
} finally {
  for (const file of written) rmSync(file);
}

for (const problem of problems) console.error(problem);
if (problems.length === 0) rmSync(scratch, { recursive: true, force: true });
else console.error(`environment check failed; builds left in ${scratch}`);
process.exit(problems.length === 0 ? 0 : 1);
