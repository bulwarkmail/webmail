import { defineConfig } from "@playwright/test";

// What a mail's CSS loads after the sanitizer, in Chromium (css-chrome.spec.ts).
// Needs no build and no server: the spec bundles the sanitizer with esbuild
// and serves the pages itself.
//
//   npm run test:css-chrome
export default defineConfig({
  testDir: ".",
  testMatch: /css-chrome\.spec\.ts$/,
  timeout: 1_500_000,
  retries: 0,
  workers: 1,
  reporter: "list",
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
