import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "store-screenshots.spec.ts",
  outputDir: "../test-results/store-screenshots",
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  timeout: 180_000,
  reporter: [["list"]],
});
