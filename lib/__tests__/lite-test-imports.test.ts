/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { LITE_PRUNE_SKIP_DIRS, LITE_TEST_DIR_NAME, LITE_TEST_FILE_PATTERN } from '../../scripts/lite/lib.mjs';

// The Lite build deletes every test folder and test file before it builds and
// type-checks what is left. A file that stays and imports from a test folder
// then fails that build, while the full build and the unit tests still pass.

const IMPORT_FROM_TEST_DIR = new RegExp(`(?:from\\s+|import\\s*\\(\\s*|import\\s+)['"][^'"]*/${LITE_TEST_DIR_NAME}/`);
const NEVER_BUILT = new Set(['node_modules', '.git', '.next', 'out', 'repos', 'local-data', 'examples', 'integration']);

describe('files the Lite build keeps', () => {
  it('import nothing from a test folder', () => {
    const root = process.cwd();
    const offenders: string[] = [];
    const walk = (dir: string, pruned: boolean) => {
      for (const name of readdirSync(dir)) {
        if (NEVER_BUILT.has(name) || name.startsWith('.')) continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          // Test folders go, except under the folders the pruning leaves alone.
          if (name === LITE_TEST_DIR_NAME && pruned) continue;
          walk(path, pruned && !LITE_PRUNE_SKIP_DIRS.has(name));
        } else if (/\.[cm]?tsx?$/.test(name) && !(pruned && LITE_TEST_FILE_PATTERN.test(name))) {
          if (IMPORT_FROM_TEST_DIR.test(readFileSync(path, 'utf8'))) offenders.push(relative(root, path).split('\\').join('/'));
        }
      }
    };
    walk(root, true);
    expect(offenders).toEqual([]);
  });
});
