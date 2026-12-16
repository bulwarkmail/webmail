// @vitest-environment node
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';

// An administrator removes a plugin: the credentials every user connected for
// it used to stay in the vault, of users who never came back, and of other
// accounts signed in to a browser that only removed the active one's.

vi.mock('@/lib/auth/session-secret', () => ({
  getSessionSecret: () => 's'.repeat(64),
  hasSessionSecret: () => true,
}));
vi.mock('@/lib/logger', () => ({
  logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} },
}));

const alice = { username: 'alice@example.org', serverUrl: 'https://mail.example.org' };
const bob = { username: 'bob@example.org', serverUrl: 'https://mail.example.org' };
const basic = { type: 'basic' } as const;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'bw-vault-removal-'));
  vi.stubEnv('PLUGIN_SECRETS_DIR', dir);
  resetLocalStoreForTests();
});

afterEach(() => {
  resetLocalStoreForTests();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('forgetPluginForAllUsers', () => {
  it("deletes every user's secrets for the removed plugin and leaves other plugins' alone", async () => {
    const vault = await import('@/lib/plugin-secrets/vault');
    await vault.putUserCredential(alice, 'nextcloud', 'cloud', { origin: 'https://cloud.example.org', inject: basic, label: 'Cloud', secret: 'a-pw' });
    await vault.putUserCredential(alice, 'immich', 'personal', { origin: 'https://photos.example.org', inject: basic, label: 'Photos', secret: 'a-key' });
    await vault.putUserCredential(bob, 'nextcloud', 'cloud', { origin: 'https://cloud.example.org', inject: basic, label: 'Cloud', secret: 'b-pw' });

    expect(await vault.forgetPluginForAllUsers('nextcloud')).toBe(2);

    expect(await vault.getUserCredential(alice, 'nextcloud', 'cloud')).toBeNull();
    expect(await vault.getUserCredential(bob, 'nextcloud', 'cloud')).toBeNull();
    expect(await vault.getUserCredential(alice, 'immich', 'personal')).toMatchObject({ secret: 'a-key' });
    // Bob had nothing else: his document is gone.
    expect(readdirSync(dir).filter((f) => f.endsWith('.enc'))).toHaveLength(1);
  });

  it('keeps only the id of an app password the server made, without its secret, so the user can revoke it', async () => {
    const vault = await import('@/lib/plugin-secrets/vault');
    await vault.putUserCredential(alice, 'mail-sync', 'jmap', { origin: 'https://mail.example.org', inject: basic, label: 'Mail', username: 'alice', secret: 'app-pw', appPasswordId: 'ap1' });

    await vault.forgetPluginForAllUsers('mail-sync');

    const stub = await vault.getUserCredential(alice, 'mail-sync', 'jmap');
    expect(stub).toMatchObject({ appPasswordId: 'ap1', origin: 'https://mail.example.org' });
    expect(stub?.secret).toBeUndefined();
    expect(stub?.username).toBeUndefined();
    expect(await vault.deleteUserCredentials(alice, 'mail-sync')).toEqual([expect.objectContaining({ appPasswordId: 'ap1' })]);
  });

  it('does nothing for a plugin nobody connected', async () => {
    const vault = await import('@/lib/plugin-secrets/vault');
    await vault.putUserCredential(alice, 'immich', 'personal', { origin: 'https://photos.example.org', inject: basic, label: 'Photos', secret: 'a-key' });
    expect(await vault.forgetPluginForAllUsers('nextcloud')).toBe(0);
    expect(await vault.getUserCredential(alice, 'immich', 'personal')).toMatchObject({ secret: 'a-key' });
  });
});
