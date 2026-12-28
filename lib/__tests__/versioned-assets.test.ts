// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { versionedAssetCacheControl } from '@/lib/versioned-assets';

const LONG = 'public, max-age=31536000, immutable';
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'versioned-assets-'));
  mkdirSync(path.join(dir, 'public', 'plugin-sandbox-assets'), { recursive: true });
  mkdirSync(path.join(dir, 'public', 'sqlite3mc', '2.6.1'), { recursive: true });
  writeFileSync(path.join(dir, 'public', 'plugin-sandbox-assets', 'runtime-A.js'), '');
  writeFileSync(path.join(dir, 'public', 'sqlite3mc', '2.6.1', 'sqlite3.wasm'), '');
  writeFileSync(path.join(dir, 'public', 'sw.js'), '');
  writeFileSync(path.join(dir, 'secret.js'), '');
  vi.spyOn(process, 'cwd').mockReturnValue(dir);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

it.each([
  ['/plugin-sandbox-assets/runtime-A.js', LONG],
  ['/sqlite3mc/2.6.1/sqlite3.wasm', LONG],
  // Another version's file, a folder, a way out of the folder.
  ['/plugin-sandbox-assets/runtime-B.js', 'no-store'],
  ['/sqlite3mc/9.9.9/sqlite3.wasm', 'no-store'],
  ['/sqlite3mc/2.6.1', 'no-store'],
  ['/plugin-sandbox-assets/../../secret.js', 'no-store'],
  ['/plugin-sandbox-assets/../sw.js', 'no-store'],
  ['/plugin-sandbox-assets/\0', 'no-store'],
  // Everything else keeps its own header.
  ['/sw.js', null],
  ['/en/mail/plugin-sandbox-assets/runtime-A.js', null],
])('%s may be cached: %s', async (address, cacheControl) => {
  expect(await versionedAssetCacheControl(address)).toBe(cacheControl);
});
