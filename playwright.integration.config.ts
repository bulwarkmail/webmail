import { defineConfig } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Integration test config: drives the containerised webmail (+ Stalwart) stack
 * managed by integration/tests/global-setup.ts.
 *
 * Run:  npx playwright test -c playwright.integration.config.ts
 */
const WEBMAIL_URL = process.env.IT_WEBMAIL_URL ?? 'http://localhost:3000';

/**
 * Video capture mode, overridable via IT_VIDEO. Default `retain-on-failure`
 * keeps a .webm only for tests that fail. Set `IT_VIDEO=on` to record every
 * test (e.g. for a demo or to inspect a passing flow), `off` to disable, or
 * `on-first-retry` to record only when a test is retried. Videos land next to
 * the other artefacts under `integration/test-results/<test>/video.webm`.
 */
type VideoMode = 'off' | 'on' | 'retain-on-failure' | 'on-first-retry';
const VIDEO_MODES: VideoMode[] = ['off', 'on', 'retain-on-failure', 'on-first-retry'];
const VIDEO: VideoMode = VIDEO_MODES.includes(process.env.IT_VIDEO as VideoMode)
  ? (process.env.IT_VIDEO as VideoMode)
  : 'retain-on-failure';

/**
 * Specs written for the test servers (the ent, org, ha, dso and team mailbox
 * rigs) sign in to accounts the suite's own Stalwart doesn't have. They are
 * left out unless a rig's password is set, as its run-spec script does.
 */
const RIG_PASSWORDS = ['IT_ENT_PASSWORD', 'IT_ORG_PASSWORD', 'IT_HA_PASSWORD', 'IT_DSO_PASSWORD', 'IT_TM_PASSWORD'];
// A spec that only borrows a helper from those files runs here too: what
// marks a rig's spec is its guard or its password.
const RIG_SPEC = /\brequire(Ent|Org|Ha)Env\b|IT_(DSO|TM)_PASSWORD/;
const TEST_DIR = path.join(__dirname, 'integration/tests');
const rigSpecs = RIG_PASSWORDS.some((name) => process.env[name])
  ? []
  : readdirSync(TEST_DIR)
    .filter((file) => file.endsWith('.spec.ts') && RIG_SPEC.test(readFileSync(path.join(TEST_DIR, file), 'utf8')))
    .map((file) => `**/${file}`);

export default defineConfig({
  testDir: './integration/tests',
  testIgnore: rigSpecs,
  // next dev compiles routes lazily and each test logs in fresh, so give
  // individual tests and their polling assertions generous headroom.
  timeout: 90_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'integration/playwright-report' }]],
  outputDir: 'integration/test-results',
  globalSetup: './integration/tests/global-setup.ts',
  globalTeardown: './integration/tests/global-teardown.ts',
  use: {
    baseURL: WEBMAIL_URL,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    video: VIDEO,
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
