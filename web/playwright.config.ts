import { defineConfig, devices } from "@playwright/test";

import { production } from "./e2e/support/paths";

// The desktop app runs in WebKit. Chromium is the default because it's quicker
// to install and debug.
const browser = process.env.E2E_BROWSER ?? "chromium";
if (browser !== "chromium" && browser !== "webkit") {
  throw new Error(`E2E_BROWSER must be chromium or webkit, got "${browser}"`);
}

// Specs end in .e2e.ts so `bun test` doesn't try to run them.
export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  outputDir: "./e2e/.tmp/results",
  globalSetup: "./e2e/support/globalSetup.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // Production builds leave out the features these tests cover.
  grepInvert: production ? /@developer/ : undefined,
  // CI machines are slow and shared. A test that needs its retry is reported as flaky.
  retries: process.env.CI ? 1 : 0,
  workers: "75%",
  reporter: [["list"], ...(process.env.CI ? [["github"] as const] : []), ["html", { open: "never", outputFolder: "./e2e/.tmp/report" }]],
  use: {
    ...devices[browser === "webkit" ? "Desktop Safari" : "Desktop Chrome"],
    viewport: { width: 1440, height: 900 },
    // Writing a trace hangs until the test times out on Node 26. On an older
    // Node, pass `--trace on`.
    trace: "off",
    screenshot: "only-on-failure",
  },
});
