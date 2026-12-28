// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Config mounted read-only: nothing can be created next to the file.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const refuse = async () => { throw Object.assign(new Error('EROFS: read-only file system'), { code: 'EROFS' }); };
  return { ...actual, default: { ...actual, mkdir: refuse, writeFile: refuse, open: refuse }, mkdir: refuse, writeFile: refuse, open: refuse };
});

import { withLocalFileLock } from '../local';

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'bw-read-only-'));
  file = path.join(dir, 'config.json');
  writeFileSync(file, '{"a":1}');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('a file on a volume mounted read-only', () => {
  it('can be checked by a step that changes nothing', async () => {
    const task = vi.fn(async () => 'nothing to change');
    await expect(withLocalFileLock(file, task)).resolves.toBe('nothing to change');
    expect(task).toHaveBeenCalledTimes(1);
  });

  it('is not written, and the reason is the volume', async () => {
    await expect(withLocalFileLock(file, (lock) => lock.check())).rejects.toMatchObject({ code: 'EROFS' });
  });
});
