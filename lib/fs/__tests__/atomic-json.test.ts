// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeJsonAtomic } from '@/lib/fs/atomic-json';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'bw-atomic-json-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const big = (tag: string) => ({ tag, rows: Array.from({ length: 20_000 }, (_, i) => `${tag}-${i}`) });

describe('writeJsonAtomic', () => {
  it('leaves a complete file when two writes to it run at once', async () => {
    const file = path.join(dir, 'config.json');
    for (let round = 0; round < 10; round++) {
      await Promise.all([writeJsonAtomic(file, big('a')), writeJsonAtomic(file, big('b'))]);
      const written = JSON.parse(await readFile(file, 'utf-8'));
      expect([big('a'), big('b')]).toContainEqual(written);
    }
    expect(await readdir(dir)).toEqual(['config.json']);
  });

  it('leaves no temporary file behind when the write fails', async () => {
    // A folder where the file should go: the rename can't replace it.
    const file = path.join(dir, 'config.json');
    await mkdir(file);
    await writeFile(path.join(file, 'keep'), 'x');
    await expect(writeJsonAtomic(file, { a: 1 })).rejects.toThrow();
    expect(await readdir(dir)).toEqual(['config.json']);
  });

  it.skipIf(process.platform === 'win32')('writes the file with the mode asked for', async () => {
    const file = path.join(dir, 'config.json');
    await writeJsonAtomic(file, { secret: 'x' }, 0o600);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });
});
