import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { separateFakeStore } from '@/lib/admin/__tests__/shared-store-fake';

export type SeparateDiskStore = ReturnType<typeof separateDiskStore>;

/**
 * separateFakeStore in a folder of its own. Every replica has its own disk: a
 * store that still wrote its local files would not find on "replica B"
 * (another SETTINGS_DATA_DIR, …) what it saved on "replica A".
 */
export function separateDiskStore() {
  const root = mkdtempSync(path.join(tmpdir(), 'bw-shared-store-'));
  return Object.assign(separateFakeStore(root), {
    root,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  });
}
