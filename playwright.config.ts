import { defineConfig, devices } from "@playwright/test";

const port = 3100;
const desktopTests = "desktop.test.ts";
// WebKit has no way to emulate the gestures these tests make.
const testIgnore = [desktopTests, "touch.test.ts"];
const isCI = !!process.env.CI;

export default defineConfig({
  forbidOnly: isCI,
  fullyParallel: true,
  projects: [
    {
      name: "chromium-desktop",
      testMatch: desktopTests,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { height: 936, width: 1363 },
      },
    },
    {
      name: "chromium-portrait",
      testIgnore: desktopTests,
      use: devices["Galaxy S24"],
    },
    {
      name: "chromium-landscape",
      testIgnore: desktopTests,
      use: devices["Galaxy S24 landscape"],
    },
    {
      name: "webkit-portrait",
      testIgnore,
      use: devices["iPhone 13"],
    },
    {
      name: "webkit-landscape",
      testIgnore,
      use: devices["iPhone 13 landscape"],
    },
  ],
  reporter: isCI ? [["github"], ["html", { open: "never" }]] : "list",
  testDir: "e2e",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    locale: "en-US",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "pnpm start",
    env: { HOSTNAME: "127.0.0.1", PORT: String(port) },
    url: `http://127.0.0.1:${port}/livez`,
  },
});
