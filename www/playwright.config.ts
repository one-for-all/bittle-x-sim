import { defineConfig } from "@playwright/test";

// End-to-end tests against the production build in ../docs (run
// `npm run build` first). See tests/global-setup.ts for what else they need.

// Must be on http://localhost:8080-8090: compile.ts only calls the local
// compile service from localhost, and that service's CORS only allows
// those origins (esp32-compiler/arduino-esp32-v2.0.12/local_run.sh)
const PORT = 8089;

export default defineConfig({
  testDir: "tests",
  timeout: 180_000, // a compile alone takes ~20 s
  workers: 1,
  reporter: "list",
  globalSetup: "./tests/global-setup.ts",
  use: {
    baseURL: `http://localhost:${PORT}`,
    // The installed Google Chrome, so no Playwright browser download
    channel: "chrome",
    headless: true,
  },
  webServer: {
    command: `python3 -m http.server ${PORT} --bind 127.0.0.1 --directory ../docs`,
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: false,
    stderr: "ignore", // python logs every request there
  },
});
