import js from "@eslint/js";
import svelte from "eslint-plugin-svelte";
import { defineConfig } from "eslint/config";
import globals from "globals";
import ts from "typescript-eslint";
import wxtAutoImports from "./apps/extension/.wxt/eslint-auto-imports.mjs";

const htmlInjection = "Build DOM nodes or use Svelte markup; the Firefox store review flags HTML strings.";

const nodeFiles = ["**/*.config.ts", "*.js", "infra/**", "scripts/**", "apps/extension/scripts/**", "apps/extension/build/**", "apps/extension/e2e/**", "apps/extension/bench/bench.ts", "apps/extension/bench/build.ts", "apps/extension/debug/build.ts", "apps/extension/debug/firefox-check.ts", "packages/search-engine/scripts/**", "apps/site/scripts/**", "apps/docs/scripts/**", "apps/docs/test/**"];

export default defineConfig(
  {
    // packages/rules/hostile holds rules that attack the sandbox, which tests run as they are.
    ignores: ["**/node_modules/", "**/.output/", "**/.wxt/", "**/dist/", "**/.astro/", "**/test-results/", "**/playwright-report/", "packages/rules/hostile/", "packages/search-engine/pkg/", "packages/search-engine/crate/target/"],
  },
  js.configs.recommended,
  ts.configs.strict,
  svelte.configs.recommended,
  {
    ignores: nodeFiles,
    languageOptions: {
      globals: { ...globals.browser },
    },
  },
  {
    rules: {
      "no-restricted-properties": [
        "error",
        { property: "innerHTML", message: htmlInjection },
        { property: "outerHTML", message: htmlInjection },
        { property: "insertAdjacentHTML", message: htmlInjection },
      ],
      "svelte/no-at-html-tags": "error",
    },
  },
  {
    files: ["**/*.svelte", "**/*.svelte.ts"],
    languageOptions: {
      parserOptions: {
        parser: ts.parser,
        extraFileExtensions: [".svelte"],
      },
    },
  },
  {
    files: ["apps/extension/**"],
    ...wxtAutoImports,
  },
  {
    files: nodeFiles,
    languageOptions: {
      globals: { ...globals.node },
    },
  },
);
