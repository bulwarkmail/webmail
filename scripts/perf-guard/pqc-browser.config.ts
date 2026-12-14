import { defineConfig } from "@playwright/test";

// lib/pqc in real browsers (pqc-browser.spec.ts). Needs no build and no
// server: the spec bundles lib/pqc with esbuild and serves it to the page.
//
//   npm run test:pqc-browser                         # Chromium (native and noble)
//   PQC_BROWSERS=firefox npm run test:pqc-browser    # also Firefox (noble)
//   PQC_BROWSERS=all npm run test:pqc-browser        # also Firefox and WebKit (noble)
const all = process.env.PQC_BROWSERS === "all";
const firefox = all || process.env.PQC_BROWSERS === "firefox";

export default defineConfig({
  testDir: ".",
  testMatch: /pqc-browser\.spec\.ts$/,
  timeout: 120_000,
  retries: 0,
  workers: 1,
  reporter: "list",
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    ...(firefox ? [{ name: "firefox", use: { browserName: "firefox" as const } }] : []),
    ...(all ? [{ name: "webkit", use: { browserName: "webkit" as const } }] : []),
  ],
});
