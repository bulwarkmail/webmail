import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The way out when the PIN is gone. The order is what matters: nothing may be left
// signed in with no PIN, and no record may keep the layer with no vault, whatever
// the server does and wherever it stops.

const events = vi.hoisted(() => [] as string[]);
const logoutAll = vi.hoisted(() => vi.fn());
vi.mock('@/stores/auth-store', () => ({ useAuthStore: { getState: () => ({ logoutAll }) } }));
vi.mock('@/lib/store/client/purge', async () => {
  const keys = await vi.importActual<typeof import('@/lib/store/client/keys')>('@/lib/store/client/keys');
  return {
    purgeStoreFiles: async () => {
      events.push('keys');
      keys.deleteKeyDatabase();
    },
    deleteStorePool: async () => {},
  };
});
vi.mock('@/lib/offline/device-wipe', () => ({ forgetDeviceRows: async () => { events.push('rows'); } }));
// PBKDF2 at the app's 600,000 rounds takes seconds per PIN; vault.test.ts checks that count.
vi.mock('../crypto', async (original) => ({ ...(await original<typeof import('../crypto')>()), PBKDF2_ITERATIONS: 1_000 }));

import { getAccountRecord, listAccountRecords, openAccountKey } from '@/lib/store/client/keys';
import { enableAppLock, forgetEverything, lockEverywhere, resetAppLockForTests, setLeaveForTests, setReloadForTests } from '../controller';
import { readAppLockFile } from '../state';
import { deleteVault, readVault } from '../vault';
import { unfinishedSlots } from '@/lib/auth/unfinished-sign-out';
import { FRESH_LOGIN_KEY } from '../sign-out';

const PIN = 'correct-pin';

class FakeChannel {
  onmessage = null;
  postMessage(): void {}
  close(): void {}
}

let left = 0;

beforeEach(async () => {
  events.length = 0;
  logoutAll.mockReset();
  left = 0;
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('BroadcastChannel', FakeChannel);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  setReloadForTests(() => {});
  setLeaveForTests(() => { left += 1; });
  resetAppLockForTests();
  await deleteVault();
  localStorage.setItem('account-registry', JSON.stringify({ state: { accounts: [{ id: 'a' }] } }));
  await openAccountKey('a');
  await enableAppLock(PIN);
  lockEverywhere();
});

afterEach(() => {
  vi.unstubAllGlobals();
  setReloadForTests(null);
  setLeaveForTests(null);
  delete (window as unknown as { bulwarkDesktop?: unknown }).bulwarkDesktop;
});

describe('forgetting the PIN', () => {
  it('a tab that holds the vault lock and stopped running keeps nobody from it', async () => {
    const { installFakeLocks } = await import('./fake-locks');
    const { setVaultLockDeadlineForTests } = await import('../vault-lock');
    const locks = installFakeLocks();
    setVaultLockDeadlineForTests(50);
    try {
      locks.holdForever('bulwark-app-lock-vault');
      expect(await forgetEverything()).toBe('done');
      expect(await readVault()).toBeNull();
      expect(readAppLockFile().on).toBe(false);
    } finally {
      setVaultLockDeadlineForTests(null);
      locks.uninstall();
    }
  });

  it('a server that hangs leaves nothing behind: no registry, no keys, no vault, no lock', async () => {
    logoutAll.mockImplementation(() => new Promise(() => {}));
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    // The waits for the logout and for the cookies, on a fake clock.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let settled = false;
    const forgetting = forgetEverything().finally(() => { settled = true; });
    try {
      for (let second = 0; second < 60 && !settled; second += 1) {
        await vi.advanceTimersByTimeAsync(1_000);
        await new Promise((resolve) => setImmediate(resolve));
      }
    } finally {
      vi.useRealTimers();
    }
    expect(await forgetting).toBe('done');
    expect(left).toBe(1);
    expect(localStorage.getItem('account-registry')).toBeNull();
    expect(await listAccountRecords()).toEqual([]);
    expect(await readVault()).toBeNull();
    expect(readAppLockFile().on).toBe(false);
  });

  it('removes the registry and the keys first, lifts the lock last, and only then logs out', async () => {
    logoutAll.mockImplementation(async () => {
      events.push('logout');
      expect(localStorage.getItem('account-registry')).toBeNull();
      expect(await getAccountRecord('a')).toBeNull();
      expect(await readVault()).toBeNull();
      expect(readAppLockFile().on).toBe(false);
    });
    expect(await forgetEverything()).toBe('done');
    expect([...new Set(events)]).toEqual(['rows', 'keys', 'logout']);
  });

  it('a key database that won\'t go keeps the vault and the lock', async () => {
    const keys = await import('@/lib/store/client/keys');
    const stuck = vi.spyOn(keys, 'forgetAccountKey').mockRejectedValue(new Error('held'));
    const list = vi.spyOn(keys, 'listAccountRecords').mockResolvedValue([{ account: 'a', layers: ['applock'] }] as never);
    try {
      expect(await forgetEverything()).toBe('failed');
      expect(left).toBe(0);
      expect(await readVault()).not.toBeNull();
      expect(readAppLockFile().on).toBe(true);
      expect(logoutAll).not.toHaveBeenCalled();
    } finally {
      stuck.mockRestore();
      list.mockRestore();
    }
  });

  it('keeps a mark while the cookies couldn\'t be cleared, and asks for a real login next', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    logoutAll.mockResolvedValue(undefined);
    expect(await forgetEverything()).toBe('done');
    expect(unfinishedSlots()).toHaveLength(50);
    expect(localStorage.getItem(FRESH_LOGIN_KEY)).toBe('1');
  });

  it('takes the cookie mark off once the server said it cleared them', async () => {
    logoutAll.mockResolvedValue(undefined);
    expect(await forgetEverything()).toBe('done');
    expect(unfinishedSlots()).toEqual([]);
    expect(localStorage.getItem(FRESH_LOGIN_KEY), 'the provider\'s session is still open').toBe('1');
    const calls = (fetch as ReturnType<typeof vi.fn>).mock.calls.map(([url, init]) => `${(init as RequestInit)?.method} ${url}`);
    expect(calls).toContain('DELETE /api/auth/session?all=true');
    expect(calls).toContain('DELETE /api/auth/token?all=true');
  });
});
