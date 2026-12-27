// Builds the search engine's WebAssembly module, its JavaScript bindings, and
// `licenses.json` from `crate/` into `pkg/`. `--check` builds into a temporary
// directory and exits 1 unless every file matches `pkg/` byte for byte.
// `--test` runs the crate's tests natively. Needs rustup and `wasm-bindgen-cli`
// at `WASM_BINDGEN_VERSION` on PATH.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, cpSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { crateLicenses } from "./licenses.ts";

export const WASM_BINDGEN_VERSION = "0.2.130";

const packageDir = path.resolve(import.meta.dirname, "..");
const crateDir = path.join(packageDir, "crate");
const pkgDir = path.join(packageDir, "pkg");
const mode = process.argv[2];

const run = (command: string, args: string[], env: NodeJS.ProcessEnv = process.env) => execFileSync(command, args, { cwd: crateDir, env, stdio: ["ignore", "inherit", "inherit"] });

if (mode === "--test") {
  run("cargo", ["test", "--locked"]);
  process.exit(0);
}

const bindgen = execFileSync("wasm-bindgen", ["--version"], { encoding: "utf8" }).trim();
if (bindgen !== `wasm-bindgen ${WASM_BINDGEN_VERSION}`) {
  console.error(`needs wasm-bindgen ${WASM_BINDGEN_VERSION}, found ${bindgen}: cargo install wasm-bindgen-cli --version ${WASM_BINDGEN_VERSION} --locked`);
  process.exit(1);
}

// Panic messages embed source paths; the remaps keep the home directory and
// the checkout's location out of the module, so it doesn't depend on where it builds.
const cargoHome = process.env["CARGO_HOME"] ?? path.join(os.homedir(), ".cargo");
const rustflags = [`--cfg`, `getrandom_backend="wasm_js"`, `--remap-path-prefix=${cargoHome}=/cargo`, `--remap-path-prefix=${crateDir}=/crate`].join(" ");
const cargoEnv = { ...process.env, RUSTFLAGS: rustflags };
run("cargo", ["build", "--release", "--locked", "--target", "wasm32-unknown-unknown"], cargoEnv);

const outDir = mode === "--check" ? mkdtempSync(path.join(os.tmpdir(), "bkmrk-engine-")) : pkgDir;
rmSync(outDir, { recursive: true, force: true });
run("wasm-bindgen", ["--target", "web", "--omit-default-module-path", "--out-dir", outDir, path.join(crateDir, "target/wasm32-unknown-unknown/release/bkmrk_search.wasm")]);
writeFileSync(path.join(outDir, "licenses.json"), `${JSON.stringify(crateLicenses(crateDir, cargoEnv), null, 2)}\n`);

function hashes(dir: string): Map<string, string> {
  return new Map(readdirSync(dir).map((file) => [file, createHash("sha256").update(readFileSync(path.join(dir, file))).digest("hex")]));
}

const built = hashes(outDir);
for (const [file, hash] of built) console.log(`${hash}  ${file}`);
if (mode === "--check") {
  const shipped = hashes(pkgDir);
  const problems = [...new Set([...built.keys(), ...shipped.keys()])].filter((file) => built.get(file) !== shipped.get(file));
  if (problems.length > 0) {
    cpSync(outDir, `${outDir}-rebuilt`, { recursive: true });
    console.error(`pkg/ doesn't match a build from crate/: ${problems.join(", ")}; the rebuild is in ${outDir}-rebuilt`);
  } else {
    console.log("pkg/ matches a build from crate/");
  }
  rmSync(outDir, { recursive: true, force: true });
  process.exit(problems.length === 0 ? 0 : 1);
}
