import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "design-screenshots.spec.ts",
  outputDir: "../test-results/design-screenshots",
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  timeout: 240_000,
  reporter: [["list"]],
});
