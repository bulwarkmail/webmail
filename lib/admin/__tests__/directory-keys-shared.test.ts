// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setStoreForTests } from '@/lib/shared-store';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';
import { separateFakeStore } from './shared-store-fake';
import { bytes, DIR, keyring, root, signedHeaders } from './helpers/signed-directory';

// Several replicas share one store (#1066): the newest keyring date seen
// from a directory, which stops a replayed old keyring, must hold on every
// replica, not only on the one that saw it.

/** A replica's copy of the module: its own keyring cache, nothing in memory. */
async function replica() {
  vi.resetModules();
  const mod = await import('../directory-keys');
  return (ring: unknown) => mod.checkBundleSignature({
    directoryUrl: DIR, configuredRootKeys: root.raw, requirePostQuantum: false, slug: 'jitsi-meet', version: '1.2.0', kind: 'plugin',
    bytes, headers: signedHeaders(), fetchImpl: (async () => Response.json(ring)) as typeof fetch,
  });
}

let dir: string;
let store: ReturnType<typeof separateFakeStore>;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'bw-keyrings-shared-'));
  vi.stubEnv('ADMIN_STATE_DIR', path.join(dir, 'state'));
  vi.stubEnv('ADMIN_CONFIG_DIR', path.join(dir, 'config'));
  resetLocalStoreForTests();
  store = separateFakeStore(path.join(dir, 'store'));
  setStoreForTests(store);
});

afterEach(async () => {
  setStoreForTests(null);
  resetLocalStoreForTests();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe('directory keyring dates in the shared store', () => {
  it('refuses on another replica a keyring older than one this replica saw', async () => {
    const a = await replica();
    expect(await a(keyring('2026-10-20T00:00:00.000Z'))).toMatchObject({ status: 'verified' });

    const b = await replica();
    expect(await b(keyring('2026-10-14T00:00:00.000Z')))
      .toMatchObject({ status: 'invalid', reason: expect.stringContaining('older than the one seen before') });
    // Nothing was written to this replica's own state dir.
    expect(existsSync(path.join(dir, 'state', 'directory-keyrings.json'))).toBe(false);
  });

  it('fails with the store outage while the store is down, so the install answers 503', async () => {
    store.down = true;
    const a = await replica();
    await expect(a(keyring('2026-10-20T00:00:00.000Z'))).rejects.toMatchObject({ name: 'StoreUnavailableError' });
  });
});
