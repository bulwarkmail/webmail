// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

// On Windows a rename over a file another handle has open fails with EPERM for
// a moment; an admin's change to the plugin registry then answered 500.
const fsMock = vi.hoisted(() => ({ failures: 0, code: 'EPERM', calls: 0 }));
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>();
  return {
    ...real,
    rename: vi.fn(async (from: string, to: string) => {
      fsMock.calls++;
      if (fsMock.failures > 0) {
        fsMock.failures--;
        throw Object.assign(new Error(`${fsMock.code}: operation not permitted, rename`), { code: fsMock.code });
      }
      return real.rename(from, to);
    }),
  };
});

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { renameOver } from '../local';

describe('renameOver', () => {
  it('tries again while Windows holds the target', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'bw-rename-'));
    writeFileSync(path.join(dir, 'a.tmp'), 'new');
    writeFileSync(path.join(dir, 'a.json'), 'old');
    Object.assign(fsMock, { failures: 2, code: 'EPERM', calls: 0 });
    await renameOver(path.join(dir, 'a.tmp'), path.join(dir, 'a.json'));
    expect(readFileSync(path.join(dir, 'a.json'), 'utf8')).toBe('new');
    expect(fsMock.calls).toBe(3);
    rmSync(dir, { recursive: true, force: true });
  });

  it('gives up on other errors at once, and on a lock that stays', async () => {
    Object.assign(fsMock, { failures: 1, code: 'ENOENT', calls: 0 });
    await expect(renameOver('x', 'y')).rejects.toThrow('ENOENT');
    expect(fsMock.calls).toBe(1);
    Object.assign(fsMock, { failures: 10, code: 'EBUSY', calls: 0 });
    await expect(renameOver('x', 'y', 3)).rejects.toThrow('EBUSY');
    expect(fsMock.calls).toBe(3);
  });
});
