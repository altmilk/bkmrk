// Builds the debug capture extension into .output/<browser>-mv3-debug and zips
// it. The store build never reads this file or the modules it swaps in.
//
//   node debug/build.ts [--browser chrome|firefox] [--no-zip] [--collector <address>]
//
// `--collector` sets the address the popup's Collector field starts with, and
// the only origin outside the store build's `connect-src` it can post to.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { parseArgs } from "node:util";
import type { InlineConfig, WxtViteConfig } from "wxt";
import { debugPolicy } from "./policy.ts";

type Plugin = Extract<NonNullable<WxtViteConfig["plugins"]>[number], { name: string }>;

const extensionDir = path.resolve(import.meta.dirname, "..");
const debugDir = import.meta.dirname;

const DEBUG_NAME = "bkmrk (debug capture)";
/** An id of its own, so the debug build installs beside the store add-on. */
const DEBUG_GECKO_ID = "extension-debug@bkmrk.app";

const POPUP_MAIN = path.join(extensionDir, "entrypoints/popup/main.ts");
const REQUEST = path.join(extensionDir, "lib/request.ts");
const DEBUG_POPUP_MAIN = path.join(debugDir, "popup-main.ts");
const DEBUG_REQUEST = path.join(debugDir, "request.ts");

function debugModules(): Plugin {
  return {
    name: "bkmrk-debug-modules",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (importer === undefined) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (resolved === null) return null;
      const file = resolved.id.split("?")[0];
      if (file === POPUP_MAIN) return DEBUG_POPUP_MAIN;
      if (file === REQUEST && importer !== DEBUG_REQUEST) return DEBUG_REQUEST;
      return resolved;
    },
  };
}

function debugConfig(browser: "chrome" | "firefox", collector: string, commit: string): InlineConfig {
  return {
    root: extensionDir,
    browser,
    manifestVersion: 3,
    outDirTemplate: "{{browser}}-mv3-debug",
    zip: { artifactTemplate: "bkmrk-debug-{{browser}}.zip", zipSources: false },
    hooks: {
      "entrypoints:resolved": (wxt, entrypoints) => {
        const background = entrypoints.find((entrypoint) => entrypoint.type === "background");
        if (background === undefined) throw new Error("the build has no background entrypoint");
        background.inputPath = path.join(debugDir, "background.ts");
        entrypoints.push({ type: "unlisted-script", name: "debug-capture", inputPath: path.join(debugDir, "capture-script.ts"), outputDir: wxt.config.outDir, options: {}, skipped: false });
      },
      "build:manifestGenerated": (wxt, manifest) => {
        manifest.name = DEBUG_NAME;
        manifest.action = { ...manifest.action, default_title: DEBUG_NAME };
        const policy = manifest.content_security_policy as { extension_pages?: string } | undefined;
        if (policy?.extension_pages === undefined) throw new Error("the manifest has no extension pages policy");
        policy.extension_pages = debugPolicy(policy.extension_pages, collector, wxt.config.browser === "firefox" ? "firefox" : "chrome");
        if (wxt.config.browser === "firefox") {
          const settings = manifest.browser_specific_settings as { gecko?: { id?: string } } | undefined;
          if (settings?.gecko === undefined) throw new Error("the Firefox manifest has no gecko settings");
          settings.gecko.id = DEBUG_GECKO_ID;
        }
      },
    },
    vite: () => ({
      define: { __BKMRK_DEBUG_COMMIT__: JSON.stringify(commit), __BKMRK_DEBUG_COLLECTOR__: JSON.stringify(collector) },
      plugins: [debugModules()],
    }),
  };
}

if (process.argv[2] === "--child") {
  const [browser, zipped, collector = "", commit = "unknown"] = process.argv.slice(3);
  const { build, zip } = await import("wxt");
  const config = debugConfig(browser as "chrome" | "firefox", collector, commit);
  if (zipped === "zip") await zip(config);
  else await build(config);
  process.exit(0);
}

function commitOf(): string {
  try {
    const head = execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd: extensionDir, encoding: "utf8" }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain"], { cwd: extensionDir, encoding: "utf8" }).trim() !== "";
    return dirty ? `${head}-dirty` : head;
  } catch {
    return "unknown";
  }
}

const { values } = parseArgs({ options: { browser: { type: "string" }, "no-zip": { type: "boolean", default: false }, collector: { type: "string", default: "" } } });
if (values.browser !== undefined && values.browser !== "chrome" && values.browser !== "firefox") throw new Error(`--browser takes chrome or firefox, not ${values.browser}`);
const commit = commitOf();
// WXT keeps per-build state in its module, so each browser builds in a process of its own, as `verify-env.ts` zips.
for (const browser of values.browser === undefined ? ["chrome", "firefox"] : [values.browser]) {
  execFileSync(process.execPath, [import.meta.filename, "--child", browser, values["no-zip"] ? "build" : "zip", values.collector, commit], { cwd: extensionDir, stdio: "inherit" });
}
