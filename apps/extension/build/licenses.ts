// Writes THIRD-PARTY-LICENSES.txt into each build: the npm packages the build
// bundles, the fonts and icons in `COPIED`, and the Rust crates in the search
// engine's WebAssembly. The build fails when a package has no license text or
// a license outside `KNOWN`.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { CrateLicenses } from "../../../packages/search-engine/scripts/licenses.ts";
import { LICENSES_PATH } from "../../../packages/ui/src/sites.ts";

export const LICENSES_FILE = LICENSES_PATH.slice(1);

// SPDX identifiers whose terms allow shipping in an AGPL-3.0 extension with
// the notices below. A license outside this list fails the build until
// someone reads it and adds it.
const KNOWN = new Set(["0BSD", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "MIT", "MPL-2.0", "OFL-1.1", "Unicode-3.0", "Unicode-DFS-2016", "Unlicense", "Zlib", "zlib-acknowledgement"]);

// Files the repository holds, copied from these npm packages: each entry's
// directory holds the files and the package's license file. Lucide's ISC
// license covers its icons and MIT the ones it took from Feather.
const COPIED = [
  { name: "@fontsource-variable/inter", version: "5.3.0", license: "OFL-1.1", dir: "apps/extension/assets/fonts/inter", texts: ["OFL.txt"] },
  { name: "@fontsource-variable/jetbrains-mono", version: "5.3.0", license: "OFL-1.1", dir: "apps/extension/assets/fonts/jetbrains-mono", texts: ["OFL.txt"] },
  { name: "@fontsource-variable/newsreader", version: "5.3.0", license: "OFL-1.1", dir: "apps/extension/assets/fonts/newsreader", texts: ["OFL.txt"] },
  { name: "lucide-static", version: "1.73.0", license: "ISC AND MIT", dir: "packages/ui/src/icons", texts: ["LICENSE"] },
];

const LICENSE_FILE = /^(licen[cs]e|copying|unlicense|notice|copyright)([-._].*)?$/i;

type Bundle = Record<string, { type: "chunk"; modules: Record<string, { renderedLength: number }> } | { type: "asset"; originalFileNames: readonly string[] }>;

type Entry = { name: string; version: string; license: string; textFrom?: string; files: { file: string; text: string }[] };

const workspaceRoot = path.resolve(import.meta.dirname, "../../..");
const extensionDir = path.resolve(import.meta.dirname, "..");
const enginePkg = path.join(workspaceRoot, "packages/search-engine/pkg");

function packageRoot(file: string): string | undefined {
  const at = file.lastIndexOf("/node_modules/");
  if (at < 0) return undefined;
  const rest = file.slice(at + "/node_modules/".length).split("/");
  const name = rest[0]?.startsWith("@") ? rest.slice(0, 2).join("/") : rest[0];
  return name === undefined ? undefined : path.join(file.slice(0, at), "node_modules", name);
}

function packageDirOf(entry: string): string {
  let dir = path.dirname(entry);
  while (!existsSync(path.join(dir, "package.json")) || packageRoot(`${dir}/`) !== dir) {
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error(`no package holds ${entry}`);
    dir = parent;
  }
  return dir;
}

function builderPackages(): { vite: string; rolldown: string } {
  const wxt = fileURLToPath(import.meta.resolve("wxt"));
  const vite = packageDirOf(createRequire(wxt).resolve("vite"));
  const rolldown = packageDirOf(createRequire(path.join(vite, "package.json")).resolve("rolldown"));
  return { vite, rolldown };
}

function moduleOwner(id: string, builders: { vite: string; rolldown: string }): string | undefined {
  if (id.startsWith("\0rolldown/")) return builders.rolldown;
  if (id.startsWith("\0vite/")) return builders.vite;
  if (/^\0?virtual:wxt-/.test(id)) return packageDirOf(fileURLToPath(import.meta.resolve("wxt")));
  const file = path.resolve(extensionDir, id.split("?")[0] ?? id);
  const root = packageRoot(file);
  if (root !== undefined) return root;
  if (id.startsWith("\0") || /^[a-z]+:/.test(id) || path.relative(workspaceRoot, file).startsWith("..")) throw new Error(`the build bundles ${JSON.stringify(id)}, which no package or workspace file holds`);
  return undefined;
}

function licenseIds(expression: string): string[] {
  return expression
    .replaceAll("/", " OR ")
    .split(/[\s()]+/)
    .filter((word) => word !== "" && word !== "AND" && word !== "OR" && word !== "WITH");
}

type Npm = Entry & { repository: string | undefined };

function npmEntry(dir: string): Npm {
  const pkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as {
    name: string;
    version: string;
    license?: string;
    licenses?: { type: string }[];
    repository?: string | { url: string };
  };
  const license = pkg.license ?? pkg.licenses?.map((l) => l.type).join(" OR ");
  if (license === undefined) throw new Error(`${pkg.name} ${pkg.version} declares no license`);
  const files = readdirSync(dir)
    .filter((file) => LICENSE_FILE.test(file))
    .sort()
    .map((file) => ({ file, text: readFileSync(path.join(dir, file), "utf8") }));
  const url = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
  return { name: pkg.name, version: pkg.version, license, files, repository: url?.replace(/^git\+/, "").replace(/\.git$/, "") };
}

// A package that ships no license file takes the text of a bundled package
// from the same repository under the same license.
function withTexts(entries: Npm[]): Entry[] {
  return entries.map(({ repository, ...entry }) => {
    if (entry.files.length > 0) return entry;
    const sibling = entries.find((other) => other.files.length > 0 && repository !== undefined && other.repository === repository && other.license === entry.license);
    if (sibling === undefined) throw new Error(`${entry.name} ${entry.version} ships no license file, and no bundled package from its repository does`);
    return { ...entry, textFrom: `${sibling.name} ${sibling.version}, from the same repository`, files: sibling.files };
  });
}

function crateEntries(): Entry[] {
  const { crates, texts } = JSON.parse(readFileSync(path.join(enginePkg, "licenses.json"), "utf8")) as CrateLicenses;
  return crates.map(({ files, ...crate }) => ({
    ...crate,
    files: files.map(({ file, sha256 }) => {
      const text = texts[sha256];
      if (text === undefined) throw new Error(`licenses.json holds no text for ${crate.name}'s ${file}`);
      return { file, text };
    }),
  }));
}

const RULE = "=".repeat(78);
const byName = (a: Entry, b: Entry) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : a.version > b.version ? 1 : 0);

function copiedEntries(files: Set<string>): Entry[] {
  return COPIED.filter(({ dir }) => [...files].some((file) => file.startsWith(`${path.join(workspaceRoot, dir)}${path.sep}`))).map(({ dir, texts, ...entry }) => ({
    ...entry,
    files: texts.map((file) => ({ file, text: readFileSync(path.join(workspaceRoot, dir, file), "utf8") })),
  }));
}

function render(npm: Entry[], copied: Entry[], crates: Entry[]): string {
  for (const entry of [...npm, ...copied, ...crates]) {
    const unknown = licenseIds(entry.license).filter((id) => !KNOWN.has(id));
    if (unknown.length > 0) throw new Error(`${entry.name} ${entry.version} has a license ${LICENSES_FILE} doesn't know: ${unknown.join(", ")}; read it, then add it to KNOWN in apps/extension/build/licenses.ts`);
  }
  const index = (entries: Entry[]) => entries.map((e) => `  ${e.name} ${e.version} (${e.license})`).join("\n");
  const lines = [
    "Third-party software in bkmrk",
    "",
    "bkmrk is licensed under the GNU Affero General Public License, version 3",
    "(AGPL-3.0-only). It includes the software below, each under its own license,",
    "whose text and notices follow.",
    "",
    `npm packages bundled into the extension's scripts (${npm.length}):`,
    index(npm),
    "",
    `Fonts and icons in the extension's pages, copied from npm packages (${copied.length}):`,
    index(copied),
    "",
    `Rust crates compiled into the search engine's WebAssembly (${crates.length}):`,
    index(crates),
  ];
  const seen = new Map<string, string>();
  for (const entry of [...npm, ...copied, ...crates]) {
    lines.push("", RULE, `${entry.name} ${entry.version}`, `License: ${entry.license}`);
    if (entry.textFrom !== undefined) lines.push(`License text: ${entry.textFrom}`);
    for (const { file, text } of entry.files) {
      const key = text.replace(/\s+/g, " ").trim();
      const first = seen.get(key);
      if (first !== undefined) {
        lines.push("", `--- ${file}: the same text as ${first} ---`);
        continue;
      }
      seen.set(key, `${entry.name} ${entry.version} ${file}`);
      lines.push("", `--- ${file} ---`, "", text.replaceAll("\r\n", "\n").trimEnd());
    }
  }
  return `${lines.join("\n")}\n`;
}

export function thirdPartyLicenses() {
  const modules = new Set<string>();
  const collect = () => ({
    name: "bkmrk:third-party-licenses",
    generateBundle(_options: unknown, bundle: Bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type === "chunk") {
          for (const [id, rendered] of Object.entries(output.modules)) if (rendered.renderedLength > 0) modules.add(id);
        } else {
          for (const file of output.originalFileNames) modules.add(file);
        }
      }
    },
  });
  return {
    plugin: collect,
    reset: () => modules.clear(),
    text(): string {
      const builders = builderPackages();
      const owners = new Set<string>();
      const ownFiles = new Set<string>();
      for (const id of modules) {
        const owner = moduleOwner(id, builders);
        if (owner !== undefined) owners.add(owner);
        else ownFiles.add(path.resolve(extensionDir, id.split("?")[0] ?? id));
      }
      const engine = [...ownFiles].some((file) => file.startsWith(`${enginePkg}${path.sep}`));
      const npm = [...owners].map(npmEntry).filter((e) => !e.name.startsWith("@bkmrk/"));
      const unique = [...new Map(npm.map((e) => [`${e.name} ${e.version}`, e])).values()].sort(byName);
      return render(withTexts(unique), copiedEntries(ownFiles), engine ? crateEntries().sort(byName) : []);
    },
  };
}
