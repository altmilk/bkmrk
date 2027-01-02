import path from "node:path";
import { defineConfig } from "wxt";
import { LICENSES_FILE, thirdPartyLicenses } from "./build/licenses.ts";
import { manifestCommands } from "./lib/commands.ts";
import { RULE_DATA } from "./lib/data-types.ts";
import { LOCAL_NAMES } from "../../packages/rules/src/address.ts";
import { TLDS } from "../../packages/rules/src/tlds.ts";

const workspaceRoot = path.resolve(import.meta.dirname, "../..");
const licenses = thirdPartyLicenses();
const icons = Object.fromEntries([16, 32, 48, 96, 128].map((size) => [size, `icon/${size}.png`]));

// The policy of the pages where rules run: Chrome's sandboxed page, and the
// page Firefox's background embeds in a sandboxed frame. The workers they start
// from blobs inherit it and the pages' opaque origin. The policy doesn't govern
// a page's WebRTC, which reaches the network; code that escaped QuickJS runs in
// a worker, which has no DOM, WebRTC, or storage, can't navigate, and reaches
// the page only by messages the page checks.
const RULE_PAGE_POLICY =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'none'; frame-src 'none'; worker-src blob:; form-action 'none'; base-uri 'none'";

// Extension pages and the background may connect to the extension's own files
// and to names under a public top-level domain, except the ones `LOCAL_NAMES`
// keeps local. The browser checks each redirect against it before it sends the
// request, so a redirect can't lead a link check or a rule to a local name or
// an IP address. A public name that resolves to a private address still passes.
const CONNECT_POLICY = `connect-src 'self' blob: data: ${TLDS.filter((tld) => !LOCAL_NAMES.includes(tld))
  .flatMap((tld) => [`http://*.${tld}:*`, `https://*.${tld}:*`])
  .join(" ")}`;

// Firefox's sandboxed frame page (`RULE_FRAME_PAGE`): a page's own policy
// reaches it only through a meta element, and its script is classic, since
// a module script can't load in an opaque origin.
const RULE_FRAME_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="${RULE_PAGE_POLICY}" />
    <title>bkmrk rules</title>
  </head>
  <body>
    <script src="/rule-frame.js"></script>
  </body>
</html>
`;

export default defineConfig({
  modules: ["@wxt-dev/module-svelte"],
  hooks: {
    "build:before": () => licenses.reset(),
    "prepare:publicPaths": (_wxt, paths) => {
      paths.push(LICENSES_FILE);
    },
    // Runs after every entrypoint's build, so the licenses cover all of them.
    "build:publicAssets": (wxt, files) => {
      if (wxt.config.browser === "firefox") files.push({ relativeDest: "rule-frame.html", contents: RULE_FRAME_HTML });
      files.push({ relativeDest: LICENSES_FILE, contents: licenses.text() });
    },
  },
  vite: ({ mode }) => {
    // Vite and Svelte build for development when NODE_ENV says so, whatever
    // the mode; a production build sets it before Vite reads it.
    if (mode === "production") process.env.NODE_ENV = "production";
    return {
      // The rule worker is one classic script, so Chrome's sandboxed page can load it with
      // `importScripts`; QuickJS's WebAssembly ships as a file beside it, as the
      // search engine's does beside the engine's worker.
      worker: { format: "iife", plugins: () => [licenses.plugin()] },
      plugins: [licenses.plugin()],
    };
  },
  svelte: {
    vite: {
      compilerOptions: {
        // Svelte's default hashes the path it receives, which is absolute for
        // components outside apps/extension, so class names would depend on
        // the checkout directory and the sources package wouldn't rebuild identically.
        cssHash: ({ hash, filename }) =>
          `svelte-${hash(path.relative(workspaceRoot, path.resolve(filename)).replaceAll(path.sep, "/"))}`,
      },
    },
  },
  zip: {
    artifactTemplate: "bkmrk-{{version}}-{{browser}}.zip",
    sourcesTemplate: "bkmrk-{{version}}-sources.zip",
    // The Firefox sources package holds the build inputs of the whole
    // workspace, BUILDING.md, and LICENSE; `pnpm verify:sources` rebuilds it.
    sourcesRoot: workspaceRoot,
    includeSources: [
      "BUILDING.md",
      "LICENSE",
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "tsconfig.base.json",
      "packages/*/package.json",
      "packages/*/tsconfig.json",
      "packages/*/src/**",
      "packages/search-engine/scripts/**",
      "packages/search-engine/pkg/**",
      "packages/search-engine/crate/Cargo.toml",
      "packages/search-engine/crate/Cargo.lock",
      "packages/search-engine/crate/rust-toolchain.toml",
      "packages/search-engine/crate/src/**",
      "apps/extension/package.json",
      "apps/extension/tsconfig.json",
      "apps/extension/wxt.config.ts",
      "apps/extension/build/**",
      "apps/extension/assets/**",
      "apps/extension/entrypoints/**",
      "apps/extension/lib/**",
      "apps/extension/public/**",
    ],
  },
  manifest: ({ browser }) => ({
    name: "bkmrk",
    description: "Save pages with their text, find them by any word you remember, and organize them with rules you write.",
    icons,
    // activeTab: the address and title of the tab the user saves, and access to
    // that tab until it navigates or closes. scripting: runs the capture scripts
    // in tabs the extension can access; it grants no access itself.
    // unlimitedStorage: room past the usual limit for a site, and no eviction
    // under storage pressure, in Firefox once the background has asked for
    // persistent storage. offscreen (Chrome): a document for the sandboxed
    // rule page and the search engine's worker, which the background service
    // worker can't start. alarms: wakes the background for scheduled rules,
    // backups, link checks, and giving up tab and site access; Firefox doesn't
    // allow it as an optional permission. contextMenus: the menu items that save a
    // link or a page.
    permissions: ["activeTab", "scripting", "unlimitedStorage", "alarms", "contextMenus", ...(browser === "chrome" ? ["offscreen"] : [])],
    // Each is asked for in the click that needs it.
    // bookmarks: Import from this browser, which removes it again after one read.
    // tabs: Save all tabs, and the saved mark in Settings; the background gives it
    // up when neither needs it.
    // downloads: automatic backups; the background gives it up when they go off.
    optional_permissions: ["bookmarks", "tabs", "downloads"],
    // Every site: reading the pages of Save all tabs with page text, link checks,
    // and responses to a rule's requests from sites that don't share them with
    // other origins. The background gives it up when none of them needs it.
    optional_host_permissions: ["http://*/*", "https://*/*"],
    incognito: "not_allowed",
    action: {
      default_title: "bkmrk",
      default_icon: icons,
    },
    commands: manifestCommands(),
    omnibox: { keyword: "bk" },
    // Chrome 120 is the first with URL.canParse, which normalizeAddress calls.
    ...(browser === "chrome" && {
      minimum_chrome_version: "120",
      content_security_policy: {
        // Chrome's default policy, plus `wasm-unsafe-eval` for the search engine's
        // worker and `frame-src 'self'`, which stops the offscreen document's
        // sandboxed frame from navigating itself to another address to send data
        // there. Chrome leaves an error page, and the offscreen document closes itself.
        extension_pages: `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; frame-src 'self'; ${CONNECT_POLICY}`,
        sandbox: `sandbox allow-scripts; ${RULE_PAGE_POLICY}`,
      },
    }),
    ...(browser === "firefox" && {
      // The search engine's worker and the sandboxed frame where rules run
      // compile WebAssembly, and this policy applies to both. `frame-src
      // 'self'` keeps the background's rule frame on the extension's pages,
      // so the frame can't navigate itself to another address to send data
      // there; `FrameRunner` drops a frame that loads a second time.
      // `CONNECT_POLICY` limits requests as in Chrome; the rest is Firefox's
      // default.
      content_security_policy: {
        extension_pages: `script-src 'self' 'wasm-unsafe-eval'; frame-src 'self'; upgrade-insecure-requests; ${CONNECT_POLICY};`,
      },
      // No `gecko_android` entry: the add-on isn't listed for Firefox for
      // Android.
      browser_specific_settings: {
        gecko: {
          id: "extension@bkmrk.app",
          strict_min_version: "140.0",
          data_collection_permissions: {
            required: ["none"],
            // `RULE_DATA` includes the types Check links sends. Each feature asks for its own when the user turns it on.
            optional: [...RULE_DATA],
          },
        },
      },
    }),
  }),
});
