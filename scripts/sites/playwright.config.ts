import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  forbidOnly: !!process.env.CI,
  retries: 0,
  ...(process.env.E2E_WORKERS && { workers: Number(process.env.E2E_WORKERS) }),
  reporter: [["list"]],
  outputDir: "../../node_modules/.cache/sites-test-results",
  use: { trace: "retain-on-failure" },
});
