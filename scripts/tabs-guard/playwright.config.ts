import { defineConfig } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// What the mouse and the keys do in the mail list with tabs on and a theme that asks for a
// desktop program's behaviour (layout block: desktopClicks, keySet, hideSingleTab …). Runs
// against the same build as the perf guard (`DEV_MOCK_JMAP=true npx next build --webpack`).
//
//   npm run test:tabs-guard
const port = Number(process.env.TABS_GUARD_PORT || 3152);
const externalBaseUrl = (process.env.TABS_GUARD_BASE_URL ?? "").replace(/\/+$/, "");
const adminDir = mkdtempSync(join(tmpdir(), "tabs-guard-"));

export default defineConfig({
  testDir: ".",
  testMatch: /tabs-guard\.spec\.ts$/,
  timeout: 120_000,
  retries: 0,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: externalBaseUrl || `http://localhost:${port}`,
    locale: "en-US",
    viewport: { width: 1440, height: 900 },
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  webServer: externalBaseUrl ? undefined : {
    command: `npx next start -p ${port}`,
    port,
    reuseExistingServer: !process.env.CI,
    cwd: process.cwd(),
    timeout: 120_000,
    env: {
      DEV_MOCK_JMAP: "true",
      JMAP_SERVER_URL: `http://localhost:${port}/api/dev-jmap`,
      SESSION_SECRET: "tabs-guard-session-secret-0123456789abcdef",
      ADMIN_CONFIG_DIR: join(adminDir, "config"),
      ADMIN_STATE_DIR: join(adminDir, "state"),
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
});
