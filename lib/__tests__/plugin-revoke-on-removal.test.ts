// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';

// Removing Nextcloud as admin deleted every user's stored app password here
// and left each one valid in Nextcloud: the plugin revokes it in onUninstall,
// which runs later in the user's browser with no credential left. A user
// credential that declares `revoke` is now revoked by the server first, with
// each account's own secret, on its own server.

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
const NEXTCLOUD = {
  cloud: {
    label: 'Nextcloud', scope: 'user' as const, inject: basic,
    revoke: { method: 'DELETE' as const, path: '/ocs/v2.php/core/apppassword', headers: { 'OCS-APIRequest': 'true' } },
  },
};

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'bw-revoke-'));
  vi.stubEnv('PLUGIN_SECRETS_DIR', dir);
  resetLocalStoreForTests();
});

afterEach(() => {
  resetLocalStoreForTests();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

async function connect() {
  const vault = await import('@/lib/plugin-secrets/vault');
  await vault.putUserCredential(alice, 'nextcloud', 'cloud', { origin: 'https://cloud.example.org', inject: basic, label: 'Nextcloud', username: 'alice', secret: 'a-pw' });
  await vault.putUserCredential(bob, 'nextcloud', 'cloud', { origin: 'https://files.example.net', inject: basic, label: 'Nextcloud', username: 'bob', secret: 'b-pw' });
  await vault.putUserCredential(alice, 'immich', 'personal', { origin: 'https://photos.example.org', inject: basic, label: 'Photos', secret: 'a-key' });
  return vault;
}

describe('revoking what users connected when the admin removes a plugin', () => {
  it('sends the declared request with each account\'s own secret to its own server', async () => {
    await connect();
    const { revokeConnectedAccounts } = await import('@/lib/plugin-secrets/revoke');
    const sent: Array<{ url: string; method?: string; headers: Record<string, string> }> = [];
    const outcome = await revokeConnectedAccounts('nextcloud', NEXTCLOUD, {
      send: async (url, init) => { sent.push({ url, method: init.method, headers: init.headers as Record<string, string> }); return new Response(null, { status: 200 }); },
    });
    expect(outcome).toEqual({ attempted: 2, revoked: 2 });
    const byUrl = Object.fromEntries(sent.map((s) => [s.url, s]));
    expect(Object.keys(byUrl).sort()).toEqual(['https://cloud.example.org/ocs/v2.php/core/apppassword', 'https://files.example.net/ocs/v2.php/core/apppassword']);
    const aliceCall = byUrl['https://cloud.example.org/ocs/v2.php/core/apppassword'];
    expect(aliceCall.method).toBe('DELETE');
    expect(aliceCall.headers.authorization).toBe(`Basic ${Buffer.from('alice:a-pw').toString('base64')}`);
    expect(aliceCall.headers['OCS-APIRequest']).toBe('true');
    expect(byUrl['https://files.example.net/ocs/v2.php/core/apppassword'].headers.authorization).toBe(`Basic ${Buffer.from('bob:b-pw').toString('base64')}`);
    // Another plugin's account is not touched.
    expect(sent.some((s) => s.url.includes('photos'))).toBe(false);
  });

  it('sends nothing for a credential without a revoke', async () => {
    await connect();
    const { revokeConnectedAccounts } = await import('@/lib/plugin-secrets/revoke');
    const send = vi.fn(async () => new Response(null));
    const outcome = await revokeConnectedAccounts('nextcloud', { cloud: { label: 'Nextcloud', scope: 'user', inject: basic } }, { send });
    expect(outcome).toEqual({ attempted: 0, revoked: 0 });
    expect(send).not.toHaveBeenCalled();
  });

  it('gives up on a server that doesn\'t answer in time, and the removal goes on', async () => {
    const vault = await connect();
    const { revokeConnectedAccounts } = await import('@/lib/plugin-secrets/revoke');
    const hanging = (_url: string, init: RequestInit) => new Promise<Response>((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    });
    const started = Date.now();
    const outcome = await revokeConnectedAccounts('nextcloud', NEXTCLOUD, { send: hanging, requestMs: 50, totalMs: 200 });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(outcome).toEqual({ attempted: 2, revoked: 0 });
    // Deleting goes on afterwards as before.
    expect(await vault.forgetPluginForAllUsers('nextcloud')).toBe(2);
  });

  it('runs before the accounts are deleted when the admin removes the plugin', async () => {
    const vault = await connect();
    const calls: string[] = [];
    vi.doMock('@/lib/plugin-secrets/revoke', () => ({
      revokeConnectedAccounts: async (id: string) => {
        calls.push(`revoke ${id} with ${(await vault.getUserCredential(alice, 'nextcloud', 'cloud'))?.secret}`);
        return { attempted: 1, revoked: 1 };
      },
    }));
    vi.doMock('@/lib/admin/config-manager', () => ({ configManager: { ensureLoaded: async () => {}, updatePolicy: async () => {} } }));
    vi.doMock('@/lib/admin/plugin-config', () => ({ deletePluginConfig: async () => {} }));
    const { cleanUpDeletedPlugin } = await import('@/lib/admin/extension-cleanup');
    await cleanUpDeletedPlugin('nextcloud', { credentials: NEXTCLOUD });
    expect(calls).toEqual(['revoke nextcloud with a-pw']);
    expect(await vault.getUserCredential(alice, 'nextcloud', 'cloud')).toBeNull();
    vi.doUnmock('@/lib/plugin-secrets/revoke');
  });
});

describe('a manifest\'s revoke', () => {
  it('takes a path on the credential\'s server and a few plain headers', async () => {
    const { checkCredentials } = await import('@/lib/plugin-secrets/credentials');
    const ok = checkCredentials({ cloud: { ...NEXTCLOUD.cloud } }, undefined);
    expect(ok.errors).toEqual([]);
    expect(ok.credentials?.cloud).toMatchObject({ revoke: NEXTCLOUD.cloud.revoke });
    for (const revoke of [
      { method: 'GET', path: '/x' },
      { method: 'DELETE', path: 'https://evil.example/x' },
      { method: 'DELETE', path: '//evil.example/x' },
      { method: 'DELETE', path: '/a/../b' },
      { method: 'DELETE', path: '/x?y=1' },
      { method: 'DELETE', path: '/x', headers: { Authorization: 'Bearer z' } },
      { method: 'DELETE', path: '/x', headers: { Cookie: 'a=b' } },
    ]) {
      const bad = checkCredentials({ cloud: { ...NEXTCLOUD.cloud, revoke } }, undefined);
      expect(bad.errors.length, JSON.stringify(revoke)).toBe(1);
    }
    const admin = checkCredentials({ key: { label: 'Key', scope: 'admin', inject: { type: 'bearer' }, secretKey: 'k', origin: 'https://a.example', revoke: NEXTCLOUD.cloud.revoke } }, { k: { type: 'secret' } });
    expect(admin.errors).toEqual(['credentials.key.revoke is only for scope "user"']);
  });
});
