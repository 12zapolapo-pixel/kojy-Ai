import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir:     "./tests/e2e",
  fullyParallel: true,
  forbidOnly:  !!process.env.CI,
  retries:     process.env.CI ? 2 : 0,
  workers:     process.env.CI ? 1 : undefined,
  reporter:    [["list"], ["html", { open: "never" }]],
  use: {
    baseURL:       process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:5173",
    // A Chromium that is already installed (e.g. /opt/pw-browsers/chromium),
    // instead of the one `playwright install` downloads.
    ...(process.env.PLAYWRIGHT_CHROMIUM_PATH ? { launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } } : {}),
    trace:         "on-first-retry",
    screenshot:    "only-on-failure",
    video:         "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
  ],
  // Starts the dev server (which passes /api to the API on :3001) unless
  // PLAYWRIGHT_BASE_URL points the tests at a site that is already running.
  webServer: process.env.PLAYWRIGHT_BASE_URL ? undefined : {
    command:          "pnpm dev",
    url:              "http://localhost:5173",
    reuseExistingServer: !process.env.CI,
    timeout:          90_000,
  },
});
