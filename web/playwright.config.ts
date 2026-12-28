import { defineConfig, devices } from "@playwright/test";

// Specs end in .e2e.ts so `bun test` doesn't try to run them.
export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  outputDir: "./e2e/.tmp/results",
  globalSetup: "./e2e/support/globalSetup.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: "75%",
  reporter: [["list"], ["html", { open: "never", outputFolder: "./e2e/.tmp/report" }]],
  use: {
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 900 },
    // Writing a trace hangs until the test times out on Node 26. On an older
    // Node, pass `--trace on`.
    trace: "off",
    screenshot: "only-on-failure",
  },
});
