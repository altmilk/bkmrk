// Rebuilds the Firefox sources package the way a store reviewer does, in a
// fresh directory outside the repository, and exits 1 unless the result
// matches .output/firefox-mv3 byte for byte and the search engine's WebAssembly
// matches a build from the package's crate. Without cargo it skips the second
// check, unless ENGINE_CHECK_REQUIRED is set. A failure leaves the rebuild
// directory in place. Run after `wxt zip -b firefox --mv3`.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { inflateRawSync } from "node:zlib";

const extensionDir = path.resolve(import.meta.dirname, "..");
const outputDir = path.join(extensionDir, ".output");
const { version } = JSON.parse(readFileSync(path.join(outputDir, "firefox-mv3/manifest.json"), "utf8")) as {
  version: string;
};
const sourcesZip = path.join(outputDir, `bkmrk-${version}-sources.zip`);

/** Extracts a zip archive with stored or deflated entries and no Zip64 records. */
function unzip(archive: Buffer, into: string): void {
  const endOfDirectory = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (endOfDirectory === -1) throw new Error("not a zip archive");
  const entries = archive.readUInt16LE(endOfDirectory + 10);
  let offset = archive.readUInt32LE(endOfDirectory + 16);
  for (let i = 0; i < entries; i++) {
    if (archive.readUInt32LE(offset) !== 0x02014b50) throw new Error("bad central directory entry");
    const method = archive.readUInt16LE(offset + 10);
    const compressedSize = archive.readUInt32LE(offset + 20);
    const nameLength = archive.readUInt16LE(offset + 28);
    const extraLength = archive.readUInt16LE(offset + 30);
    const commentLength = archive.readUInt16LE(offset + 32);
    const localHeader = archive.readUInt32LE(offset + 42);
    const name = archive.toString("utf8", offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + extraLength + commentLength;

    const target = path.resolve(into, name);
    if (!target.startsWith(into + path.sep)) throw new Error(`entry outside the archive root: ${name}`);
    if (name.endsWith("/")) continue;
    const dataStart = localHeader + 30 + archive.readUInt16LE(localHeader + 26) + archive.readUInt16LE(localHeader + 28);
    const data = archive.subarray(dataStart, dataStart + compressedSize);
    if (method !== 0 && method !== 8) throw new Error(`unsupported compression method ${method} for ${name}`);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, method === 8 ? inflateRawSync(data) : data);
  }
}

function hashes(dir: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    result.set(path.relative(dir, file), createHash("sha256").update(readFileSync(file)).digest("hex"));
  }
  return result;
}

const storeDir = execFileSync("pnpm", ["store", "path"], { cwd: extensionDir, encoding: "utf8" }).trim();
const scratch = mkdtempSync(path.join(os.tmpdir(), "bkmrk-sources-"));
const run = (args: string[]) => execFileSync("pnpm", args, { cwd: scratch, stdio: ["ignore", "inherit", "inherit"] });

function rebuildProblems(): string[] {
  unzip(readFileSync(sourcesZip), scratch);
  console.log(`unzipped ${sourcesZip} into ${scratch}`);
  run(["install", "--frozen-lockfile", "--offline", "--store-dir", storeDir]);
  run(["build"]);

  const expected = hashes(path.join(outputDir, "firefox-mv3"));
  const actual = hashes(path.join(scratch, "apps/extension/.output/firefox-mv3"));
  const problems: string[] = [];
  for (const [file, hash] of expected) {
    if (!actual.has(file)) problems.push(`missing from the rebuild: ${file}`);
    else if (actual.get(file) !== hash) problems.push(`differs: ${file}`);
  }
  for (const file of actual.keys()) {
    if (!expected.has(file)) problems.push(`only in the rebuild: ${file}`);
  }
  if (problems.length === 0) console.log(`sources package rebuilds all ${expected.size} files of firefox-mv3 identically`);
  return problems;
}

function engineProblems(): string[] {
  const env = { ...process.env, PATH: [process.env["PATH"], path.join(process.env["CARGO_HOME"] ?? path.join(os.homedir(), ".cargo"), "bin")].join(path.delimiter) };
  try {
    execFileSync("cargo", ["--version"], { stdio: "ignore", env });
  } catch {
    if (process.env["ENGINE_CHECK_REQUIRED"]) return ["cargo isn't on PATH or in ~/.cargo/bin; ENGINE_CHECK_REQUIRED needs the search engine's build check"];
    console.error("skipped rebuilding the search engine's WebAssembly: cargo isn't on PATH or in ~/.cargo/bin");
    return [];
  }
  try {
    execFileSync(process.execPath, ["packages/search-engine/scripts/build.ts", "--check"], { cwd: scratch, stdio: ["ignore", "inherit", "inherit"], env });
    return [];
  } catch {
    return ["the sources package's search engine crate doesn't build its packages/search-engine/pkg/"];
  }
}

let problems: string[];
try {
  problems = rebuildProblems();
  if (problems.length === 0) problems = engineProblems();
} catch (error) {
  problems = [error instanceof Error ? error.message : String(error)];
}

for (const problem of problems) console.error(problem);
if (problems.length === 0) {
  rmSync(scratch, { recursive: true, force: true });
} else {
  console.error(`sources package check failed; rebuild left in ${scratch}`);
}
process.exit(problems.length === 0 ? 0 : 1);
