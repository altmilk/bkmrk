// Runs the search engine's Rust tests and checks that packages/search-engine/pkg/
// matches a build from its crate. Without cargo on PATH or in `~/.cargo/bin` it
// skips both, or fails when ENGINE_CHECK_REQUIRED is set, as CI sets it.
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const env = { ...process.env, PATH: [process.env["PATH"], path.join(process.env["CARGO_HOME"] ?? path.join(os.homedir(), ".cargo"), "bin")].join(path.delimiter) };

let cargo = true;
try {
  execFileSync("cargo", ["--version"], { stdio: "ignore", env });
} catch {
  cargo = false;
}
if (!cargo) {
  if (process.env["ENGINE_CHECK_REQUIRED"]) {
    console.error("cargo isn't on PATH or in ~/.cargo/bin; ENGINE_CHECK_REQUIRED needs the search engine's tests and build check");
    process.exit(1);
  }
  console.error("skipped the search engine's tests and build check: cargo isn't on PATH or in ~/.cargo/bin (BUILDING.md says how to install Rust)");
  process.exit(0);
}
for (const script of ["test:engine", "verify:engine"]) execFileSync("pnpm", [script], { cwd: root, stdio: "inherit", env });
