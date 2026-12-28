// Fails unless every file in `sources` states the same Node, pnpm, Rust, and
// wasm-bindgen versions.
import { readFileSync } from "node:fs";
import path from "node:path";

type Tool = "node" | "pnpm" | "rust" | "wasm-bindgen";

const root = path.resolve(import.meta.dirname, "..");
const v = String.raw`(\d+\.\d+\.\d+)`;

const sources: Record<string, Partial<Record<Tool, RegExp>>> = {
  "mise.toml": { node: new RegExp(`^node = "${v}"$`, "gm"), pnpm: new RegExp(`^"npm:pnpm" = "${v}"$`, "gm") },
  "package.json": { pnpm: new RegExp(`"packageManager": "pnpm@${v}`, "g") },
  ".forgejo/workflows/ci.yml": {
    node: new RegExp(`NODE_VERSION: "${v}"`, "g"),
    pnpm: new RegExp(`PNPM_VERSION: "${v}"`, "g"),
    rust: new RegExp(`RUST_VERSION: "${v}"`, "g"),
    "wasm-bindgen": new RegExp(`WASM_BINDGEN_VERSION: "${v}"`, "g"),
  },
  ".github/workflows/gallery.yml": { node: new RegExp(`NODE_VERSION: "${v}"`, "g"), pnpm: new RegExp(`PNPM_VERSION: "${v}"`, "g") },
  "BUILDING.md": {
    node: new RegExp(`Node\\.js ${v}`, "g"),
    pnpm: new RegExp(`pnpm[ @]${v}`, "g"),
    rust: new RegExp(`Rust ${v}`, "g"),
    "wasm-bindgen": new RegExp(`wasm-bindgen-cli(?: --version)? ${v}`, "g"),
  },
  "packages/search-engine/crate/rust-toolchain.toml": { rust: new RegExp(`^channel = "${v}"$`, "gm") },
  "packages/search-engine/scripts/build.ts": { "wasm-bindgen": new RegExp(`WASM_BINDGEN_VERSION = "${v}"`, "g") },
  "packages/search-engine/crate/Cargo.lock": { "wasm-bindgen": new RegExp(`name = "wasm-bindgen"\nversion = "${v}"`, "g") },
};

const problems: string[] = [];
const stated: Record<Tool, Map<string, Set<string>>> = { node: new Map(), pnpm: new Map(), rust: new Map(), "wasm-bindgen": new Map() };
for (const [file, patterns] of Object.entries(sources)) {
  const text = readFileSync(path.join(root, file), "utf8");
  for (const [tool, pattern] of Object.entries(patterns) as [Tool, RegExp][]) {
    const versions = [...text.matchAll(pattern)].map((match) => match[1] ?? "");
    if (versions.length === 0) problems.push(`${file} doesn't state a ${tool} version`);
    for (const version of versions) {
      stated[tool].set(version, (stated[tool].get(version) ?? new Set()).add(file));
    }
  }
}
for (const [tool, versions] of Object.entries(stated)) {
  if (versions.size > 1) {
    const listing = [...versions].map(([version, files]) => `${version} in ${[...files].join(", ")}`);
    problems.push(`${tool} versions disagree: ${listing.join("; ")}`);
  }
}

for (const problem of problems) console.error(problem);
process.exit(problems.length === 0 ? 0 : 1);
