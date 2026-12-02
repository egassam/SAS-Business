import { defineConfig, devices } from "@playwright/test";

const executablePath = process.env.CHROMIUM_PATH ?? (process.env.CI ? undefined : "/opt/pw-browsers/chromium");

// E2E_BASE_URL tests an already-running copy (for example the local Docker install) instead of starting servers.
const external = process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  // A practice in Chicago: the browser's time zone becomes the business's time zone at setup.
  use: { baseURL: external ?? "http://localhost:5174", timezoneId: "America/Chicago", launchOptions: executablePath ? { executablePath } : {} },
  projects: [
    { name: "phone", use: { ...devices["Pixel 7"], timezoneId: "America/Chicago", launchOptions: executablePath ? { executablePath } : {} } },
    { name: "desktop", use: { viewport: { width: 1280, height: 800 } } },
  ],
  webServer: external ? [] : [
    { command: "node e2e/start-api.mjs", url: "http://localhost:3101/api/health", reuseExistingServer: false, timeout: 60_000 },
    { command: "pnpm exec vite --port 5174 --strictPort", url: "http://localhost:5174", env: { API_URL: "http://localhost:3101" }, reuseExistingServer: false },
    { command: "node e2e/serve-site.mjs", url: "http://localhost:5175", reuseExistingServer: false },
  ],
});
