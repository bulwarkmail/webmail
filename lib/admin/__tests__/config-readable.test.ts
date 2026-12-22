// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GET as ready } from '@/app/api/ready/route';
import { logger } from '@/lib/logger';
import { bootState, setStoreForTests } from '@/lib/shared-store';
import { bootGateResponse } from '@/lib/shared-store/boot-gate';
import { findUnreadableAdminConfig, waitForReadableAdminConfig } from '../config-readable';

// An admin config that exists but can't be read (#2268).

let dir: string;
const file = (name: string) => path.join(dir, name);

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'bw-config-readable-'));
  vi.stubEnv('ADMIN_CONFIG_DIR', dir);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  setStoreForTests(null);
  await rm(dir, { recursive: true, force: true });
});

describe('findUnreadableAdminConfig', () => {
  it('accepts missing files and JSON objects', async () => {
    expect(await findUnreadableAdminConfig()).toBeNull();
    await writeFile(file('config.json'), '{"setupComplete":true}');
    await writeFile(file('admin.json'), '{}');
    expect(await findUnreadableAdminConfig()).toBeNull();
  });

  it('names a file that is not valid JSON, without quoting what is in it', async () => {
    await writeFile(file('config.json'), '{"sessionSecret": hunter2');
    expect(await findUnreadableAdminConfig()).toEqual({ file: file('config.json'), reason: 'not valid JSON' });
    await writeFile(file('config.json'), '[]');
    expect(await findUnreadableAdminConfig()).toEqual({ file: file('config.json'), reason: 'not a JSON object' });
  });

  it('names a file the system refuses to read', async () => {
    // A directory in its place: chmod means nothing to a test run as root.
    await mkdir(file('admin.json'));
    expect(await findUnreadableAdminConfig()).toMatchObject({ file: file('admin.json'), reason: expect.stringContaining('EISDIR') });
  });
});

it('keeps the webmail out of service until the file can be read', async () => {
  const error = vi.spyOn(logger, 'error').mockImplementation(() => {});
  await writeFile(file('policy.json'), '{');
  // A real retry takes 5 s: let it fire as soon as the file is repaired.
  const retries: (() => void)[] = [];
  vi.stubGlobal('setTimeout', (fn: () => void) => retries.push(fn));
  const waiting = waitForReadableAdminConfig();
  while (!retries.length) await new Promise((resolve) => setImmediate(resolve));
  vi.unstubAllGlobals();

  expect(bootState()).toBe('config-unreadable');
  const probe = await ready();
  expect(probe.status).toBe(503);
  expect(await probe.json()).toMatchObject({ ready: false, state: 'config-unreadable' });
  expect(bootGateResponse('/en/mail')?.status).toBe(503);
  expect(error.mock.calls[0][0]).toContain(`${file('policy.json')}: not valid JSON`);

  await writeFile(file('policy.json'), '{}');
  retries[0]();
  await waiting;
  expect((await ready()).status).toBe(200);
  expect(bootGateResponse('/en/mail')).toBeNull();
});
