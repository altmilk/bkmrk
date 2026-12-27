import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "screenshots.spec.ts",
  outputDir: "../node_modules/.cache/screenshots",
  workers: 1,
  retries: 0,
  timeout: 180_000,
  reporter: [["list"]],
});
