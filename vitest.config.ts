import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import os from 'os';
import path from 'path';

// Every test file runs in a fresh process that loads jsdom, React and the
// icon pack again. Node's compile cache keeps their compiled code on disk, so
// only the first file of a run pays for parsing them.
process.env.NODE_COMPILE_CACHE ??= path.join(os.tmpdir(), 'bulwark-node-compile-cache');

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./vitest.setup.ts'],
    // integration/** is the dockerized Playwright suite (run via
    // `npm run test:integration`); examples/** is untracked sample code; and
    // repos/** holds sibling checkouts with their own runners. node_modules
    // must be globbed at any depth or the nested repos/*/node_modules trees
    // get collected too.
    // scripts/lite/smoke/** is the Playwright smoke for the static Lite export.
    exclude: ['integration/**', 'examples/**', 'repos/**', '**/node_modules/**', '.next/**', 'out/**', 'scripts/lite/smoke/**', 'scripts/perf-guard/**', 'scripts/a11y-guard/**', 'scripts/boot-skeleton-guard/**', 'scripts/tabs-guard/**'],
    // The default node_modules/.vitest-cache sits inside the tree Turbopack
    // watches, so every test run made a running `next dev` rebuild and reload
    // the open page about once a second.
    fsModuleCachePath: path.join(os.tmpdir(), 'bulwark-vitest-cache'),
  },
  resolve: {
    alias: [
      { find: '@', replacement: path.resolve(__dirname, './') },
      // Node loads date-fns' ESM build as about 300 separate files, which
      // takes close to a second in every test file that reaches it. The
      // CommonJS build is the same code and loads in a few milliseconds.
      { find: /^date-fns$/, replacement: path.resolve(__dirname, 'node_modules/date-fns/index.cjs') },
    ],
  },
});
