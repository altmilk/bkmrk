import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  forbidOnly: !!process.env.CI,
  retries: 0,
  // The CI runner shares its machine with other jobs, which can hold up every
  // test at once for half a minute, so tests get more time there.
  ...(process.env.CI && { timeout: 180_000, expect: { timeout: 60_000 } }),
  ...(process.env.E2E_WORKERS && { workers: Number(process.env.E2E_WORKERS) }),
  reporter: process.env.CI ? [["list"]] : [["list"], ["html", { open: "never" }]],
  use: {
    trace: "retain-on-failure",
  },
  projects: [
    // Tests tagged `@heavy` take over 600 MB more than others, so they run one at a
    // time after `e2e`. As its teardown rather than a dependent project, they run
    // even when a test in `e2e` fails.
    { name: "e2e", grepInvert: /@heavy/, teardown: "e2e-heavy" },
    { name: "e2e-heavy", grep: /@heavy/, workers: 1 },
  ],
});
