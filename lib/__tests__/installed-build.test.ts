// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mixedBuild } from '../installed-build';

describe('mixedBuild (#2662)', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'installed-build-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('names both versions when an update left the old compiled code in place', () => {
    writeFileSync(path.join(dir, 'VERSION'), '1.26.2\n');
    expect(mixedBuild('1.25.2', dir)).toEqual({ running: '1.25.2', installed: '1.26.2' });
  });

  it('says nothing when the versions match or one is unknown', () => {
    expect(mixedBuild('1.26.2', dir)).toBeNull();
    writeFileSync(path.join(dir, 'VERSION'), '1.26.2\n');
    expect(mixedBuild('1.26.2', dir)).toBeNull();
    expect(mixedBuild('', dir)).toBeNull();
  });
});
