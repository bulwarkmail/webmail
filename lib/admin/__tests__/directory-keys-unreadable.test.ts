// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setStoreForTests } from '@/lib/shared-store';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';
import { separateFakeStore } from './shared-store-fake';
import { bytes, DIR, keyring, root, signedHeaders } from './helpers/signed-directory';
import { checkBundleSignature, clearKeyringCache } from '../directory-keys';
import { directoryKeyringDocs } from '../extension-store';

// The newest keyring date seen per directory stops a replayed old keyring.
// When that record can't be read, the install has to be refused: before,
// a broken or unreadable file counted as "nothing seen yet", so the replay
// went through exactly then.

function check() {
  return checkBundleSignature({
    directoryUrl: DIR, configuredRootKeys: root.raw, requirePostQuantum: false, slug: 'jitsi-meet', version: '1.2.0', kind: 'plugin', bytes,
    headers: signedHeaders(),
    fetchImpl: (async () => Response.json(keyring('2026-10-20T00:00:00.000Z'))) as typeof fetch,
  });
}

let dir: string;
const recordFile = () => path.join(dir, 'state', 'directory-keyrings.json');

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'bw-keyrings-unreadable-'));
  vi.stubEnv('ADMIN_STATE_DIR', path.join(dir, 'state'));
  await mkdir(path.join(dir, 'state'), { recursive: true });
  clearKeyringCache();
  resetLocalStoreForTests();
});

afterEach(async () => {
  setStoreForTests(null);
  resetLocalStoreForTests();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe('an unreadable keyring date record', () => {
  it('records the date when nothing was recorded yet', async () => {
    expect(await check()).toMatchObject({ status: 'verified' });
    expect(JSON.parse(await readFile(recordFile(), 'utf-8'))).toEqual({ [DIR]: '2026-10-20T00:00:00.000Z' });
  });

  it('refuses the bundle when the file is broken, and leaves the file alone', async () => {
    await writeFile(recordFile(), '{"https://directory.test": "2026-10-2', { mode: 0o600 });
    expect(await check()).toMatchObject({ status: 'invalid', reason: expect.stringContaining('could not be read') });
    expect(await readFile(recordFile(), 'utf-8')).toBe('{"https://directory.test": "2026-10-2');
  });

  it('refuses the bundle when the file cannot be read', async () => {
    await mkdir(recordFile());
    expect(await check()).toMatchObject({ status: 'invalid' });
  });

  it('refuses the bundle when the record in the shared store is broken', async () => {
    setStoreForTests(separateFakeStore(path.join(dir, 'store')));
    await directoryKeyringDocs().put('directory-keyrings.json', 'not json');
    expect(await check()).toMatchObject({ status: 'invalid', reason: expect.stringContaining('could not be read') });
    expect((await directoryKeyringDocs().get('directory-keyrings.json'))!.data.toString()).toBe('not json');
  });
});
