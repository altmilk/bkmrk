// Lists the crates compiled into the search engine's WebAssembly module with
// their licenses and the license and notice files from their packages in the
// cargo registry, as the JSON the extension's build turns into
// THIRD-PARTY-LICENSES.txt. Reads only what `cargo build` already fetched.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export type CrateLicense = {
  name: string;
  version: string;
  license: string;
  textFrom?: string;
  files: { file: string; sha256: string }[];
};

export type CrateLicenses = { crates: CrateLicense[]; texts: Record<string, string> };

// Crates that ship no license file and share none with a crate of the same
// repository: the license bkmrk uses them under and the text of that license.
const STANDARD_TEXT: Record<string, { license: string; text: (holders: string) => string }> = {
  htmlescape: {
    license: "MIT",
    text: (holders) => `MIT License

Copyright (c) ${holders}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`,
  },
};

export const LICENSE_FILE = /^(licen[cs]e|copying|unlicense|notice|copyright)([-._].*)?$/i;

type Package = {
  name: string;
  version: string;
  license: string | null;
  license_file: string | null;
  manifest_path: string;
  repository: string | null;
  authors: string[];
};

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

// Every crate that `cargo build --target wasm32-unknown-unknown` compiles for
// the target: normal dependencies, without build scripts' and proc macros'
// dependencies, which run on the host.
export function crateLicenses(crateDir: string, env: NodeJS.ProcessEnv): CrateLicenses {
  const cargo = (args: string[]) => execFileSync("cargo", args, { cwd: crateDir, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const target = ["--locked", "--offline", "--target", "wasm32-unknown-unknown"];
  const compiled = new Set(
    cargo(["tree", ...target, "--edges", "normal,no-proc-macro", "--prefix", "none", "--format", "{p}"])
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => {
        const [name, version] = line.split(" ");
        return `${name} ${version?.replace(/^v/, "")}`;
      }),
  );
  const metadata = JSON.parse(cargo(["metadata", "--format-version", "1", "--locked", "--offline", "--filter-platform", "wasm32-unknown-unknown"])) as {
    packages: Package[];
    workspace_members: string[];
  };
  const own = path.join(crateDir, "Cargo.toml");
  const packages = metadata.packages
    .filter((p) => compiled.has(`${p.name} ${p.version}`) && p.manifest_path !== own)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1));
  const missing = [...compiled].filter((id) => !id.startsWith("bkmrk-search ") && !packages.some((p) => `${p.name} ${p.version}` === id));
  if (missing.length > 0) throw new Error(`cargo metadata lists no package for ${missing.join(", ")}`);

  const texts: Record<string, string> = {};
  const filesOf = (p: Package) => {
    const dir = path.dirname(p.manifest_path);
    const names = readdirSync(dir).filter((file) => LICENSE_FILE.test(file));
    if (p.license_file && !names.includes(p.license_file)) names.push(p.license_file);
    const files = names.sort().map((file) => ({ file, text: readFileSync(path.join(dir, file), "utf8") }));
    if (files.some((f) => /\bAUTHORS file\b/.test(f.text)) && readdirSync(dir).includes("AUTHORS")) {
      files.push({ file: "AUTHORS", text: readFileSync(path.join(dir, "AUTHORS"), "utf8") });
    }
    return files;
  };
  const crates = packages.map((p): CrateLicense => {
    if (!p.license && !p.license_file) throw new Error(`${p.name} ${p.version} declares no license`);
    let files = filesOf(p);
    let textFrom: string | undefined;
    let license = p.license ?? `see ${p.license_file}`;
    if (files.length === 0) {
      const sibling = packages.find((q) => q !== p && q.repository && q.repository === p.repository && q.license === p.license && filesOf(q).length > 0);
      const standard = STANDARD_TEXT[p.name];
      if (sibling) {
        files = filesOf(sibling);
        textFrom = `${sibling.name} ${sibling.version}, from the same repository`;
      } else if (standard) {
        const holders = p.authors.map((author) => author.replace(/\s*<[^>]*>/, "")).join(", ");
        files = [{ file: `${standard.license} license`, text: standard.text(holders) }];
        textFrom = `the standard ${standard.license} text with the authors in its Cargo.toml; the crate is offered under ${p.license}`;
        license = standard.license;
      } else {
        throw new Error(`${p.name} ${p.version} ships no license file; add it to STANDARD_TEXT in packages/search-engine/scripts/licenses.ts`);
      }
    }
    return {
      name: p.name,
      version: p.version,
      license,
      ...(textFrom && { textFrom }),
      files: files.map(({ file, text }) => {
        const hash = sha256(text);
        texts[hash] = text;
        return { file, sha256: hash };
      }),
    };
  });
  const sortedTexts = Object.fromEntries(Object.entries(texts).sort(([a], [b]) => (a < b ? -1 : 1)));
  return { crates, texts: sortedTexts };
}
