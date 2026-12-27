import { globSync } from "node:fs";
import { basename } from "node:path";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig, type TestProjectInlineConfiguration } from "vitest/config";

const EXCLUDE = ["**/node_modules/**", "**/.output/**", "**/.wxt/**"];
const HEAVY = "{packages,apps}/*/**/*.heavy.browser.test.ts";

function browserProject(name: string, test: NonNullable<TestProjectInlineConfiguration["test"]>, instances: { browser: "chromium"; name?: string; include?: string[] }[]): TestProjectInlineConfiguration {
  return {
    plugins: [svelte()],
    test: {
      name,
      // `twin.browser.test.ts` runs 4 seeds; `TWIN_SEEDS=40` runs the full set.
      provide: { twinSeeds: Number(process.env.TWIN_SEEDS ?? 4) },
      exclude: EXCLUDE,
      ...test,
      browser: { enabled: true, headless: true, provider: playwright(), instances },
    },
  };
}

// Chromium keeps the memory a test file's pages took after the file ends, so
// each heavy file runs in a browser page of its own, one at a time, once the
// other projects finish.
const heavy = globSync(HEAVY, { exclude: EXCLUDE })
  .sort()
  .map((file) => ({ browser: "chromium" as const, name: `browser-heavy (${basename(file, ".heavy.browser.test.ts")})`, include: [file] }));

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "node",
          include: ["packages/*/src/**/*.test.ts"],
          exclude: ["**/*.browser.test.ts", "**/node_modules/**"],
          environment: "node",
          // Group 1, not the default 0: with one worker, Vitest runs group 0 after every other group.
          sequence: { groupOrder: 1 },
        },
      },
      browserProject("browser", { include: ["{packages,apps}/*/**/*.browser.test.ts"], exclude: [...EXCLUDE, HEAVY], sequence: { groupOrder: 1 } }, [{ browser: "chromium" }]),
      browserProject("browser-heavy", { include: [HEAVY], maxWorkers: 1, sequence: { groupOrder: 2 } }, heavy),
    ],
  },
});
