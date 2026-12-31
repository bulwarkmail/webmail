import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signedInAs } from '@/lib/offline/__tests__/helpers/store-owner';
import { useAccountStore, waitForConnectedAccount } from '../account-store';
import { accountColorsClash } from '@/lib/account-utils';
import { checkStoreOwner, readStoreOwners } from '@/lib/offline/state';

const wiped = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/offline/offline-mode', () => ({ moveOutOfTheWay: async (account: string, _look: unknown, note: () => void) => { wiped.push(account); note(); }, whenSettled: async () => {} }));

function stored(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    cookieSlot: 0,
    username: `${id}@example.org`,
    serverUrl: 'https://mail.example.org',
    displayName: id,
    email: `${id}@example.org`,
    avatarColor: '#123456',
    lastLoginAt: 1_700_000_000_000,
    isConnected: false,
    hasError: false,
    isDefault: false,
    ...overrides,
  };
}

function seedStorage(accounts: Array<Record<string, unknown>>, version = 0) {
  localStorage.setItem(
    'account-registry',
    JSON.stringify({ state: { accounts, activeAccountId: accounts[0]?.id ?? null, defaultAccountId: null }, version }),
  );
}

const signIn = (serverUrl: string, name = 'u') => ({
  label: name, serverUrl, username: `${name}@example.org`, authMode: 'basic' as const,
  rememberMe: true, displayName: name, email: `${name}@example.org`, lastLoginAt: 0,
  isConnected: true, hasError: false, isDefault: false,
});

beforeEach(() => {
  localStorage.clear();
  useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
});

// #1968: a new account gets a hue none of the other accounts has, and the
// accounts stored before get a new colour once where theirs was red or
// clashed with another's.
describe('account colours (#1968)', () => {
  it('gives each new account a hue the others do not have', () => {
    for (const name of ['anna', 'ben', 'cleo', 'dana']) {
      useAccountStore.getState().addAccount(signIn('https://mail.example.org', name));
    }
    const colors = useAccountStore.getState().accounts.map((a) => a.avatarColor);
    for (let i = 0; i < colors.length; i++) {
      for (let j = i + 1; j < colors.length; j++) expect(accountColorsClash(colors[i], colors[j])).toBe(false);
    }
  });

  it('recolours a stored red account once, keeping the others', async () => {
    seedStorage([stored('a', { avatarColor: '#dc2626' }), stored('b', { avatarColor: '#db2777' }), stored('c', { avatarColor: '#ea580c' })], 0);
    await useAccountStore.persist.rehydrate();

    const colors = useAccountStore.getState().accounts.map((a) => a.avatarColor);
    expect(colors[0]).not.toBe('#dc2626');
    expect(colors.slice(1)).toEqual(['#db2777', '#ea580c']);
    expect(JSON.parse(localStorage.getItem('account-registry')!).version).toBe(1);
  });

  it('leaves colours stored after the change alone', async () => {
    seedStorage([stored('a', { avatarColor: '#dc2626' }), stored('b', { avatarColor: '#dc2626' })], 1);
    await useAccountStore.persist.rehydrate();

    expect(useAccountStore.getState().accounts.map((a) => a.avatarColor)).toEqual(['#dc2626', '#dc2626']);
  });
});

/**
 * `isConnected` / `hasError` describe a live JMAP client, which cannot survive a
 * page load - but the whole account entry is persisted, so a fresh tab used to
 * rehydrate them as still-connected. The unified mailbox filters on
 * `isConnected` and silently drops accounts whose client is not in the map yet,
 * and the effects keyed on the connected-accounts signature never re-fired
 * because the signature already looked complete at mount. See #950.
 */
describe('account-store rehydrate (#950)', () => {
  it('clears persisted isConnected so it reflects this session, not the last one', async () => {
    seedStorage([stored('alice', { isConnected: true }), stored('bob', { isConnected: true })]);

    await useAccountStore.persist.rehydrate();

    const { accounts } = useAccountStore.getState();
    expect(accounts).toHaveLength(2);
    expect(accounts.every((a) => a.isConnected === false)).toBe(true);
  });

  it('clears a persisted error state so a stale failure does not stick', async () => {
    seedStorage([stored('alice', { hasError: true, errorMessage: 'Temporarily rate limited by server' })]);

    await useAccountStore.persist.rehydrate();

    const alice = useAccountStore.getState().accounts[0];
    expect(alice.hasError).toBe(false);
    expect(alice.errorMessage).toBeUndefined();
  });

  it('preserves every other field of the entry', async () => {
    seedStorage([stored('alice', { displayName: 'Alice A', cookieSlot: 3, isDefault: true })]);

    await useAccountStore.persist.rehydrate();

    const alice = useAccountStore.getState().accounts[0];
    expect(alice.id).toBe('alice');
    expect(alice.displayName).toBe('Alice A');
    expect(alice.cookieSlot).toBe(3);
    expect(alice.isDefault).toBe(true);
    expect(alice.email).toBe('alice@example.org');
    expect(alice.serverUrl).toBe('https://mail.example.org');
    expect(alice.lastLoginAt).toBe(1_700_000_000_000);
  });
});

/**
 * The app's id of a login is `username@hostname`: no port, no path. Two mail
 * servers on one host (production on 443 and a second instance on 8443, or two
 * path-mounted servers) with the same user name are one login to the app. A
 * sign-in to the second while the first is signed in reuses the first one's
 * cookie slot and replaces its client: it is a change of owner. The entry
 * names the server signed in to, and what the device kept under the id for
 * the first server (offline store, outbox, cached settings) goes before the
 * second can see it.
 */
describe('two servers on one host with the same user name', () => {
  const FIRST = 'https://mail.example.org';
  const SECOND = 'https://mail.example.org:8443';
  const MOUNTED = 'https://mail.example.org/second';
  const ACCOUNT = 'u@example.org@mail.example.org';

  it('the entry names the server signed in to last', () => {
    const id = useAccountStore.getState().addAccount(signIn('https://mail.example.org/one'));
    useAccountStore.getState().addAccount(signIn('https://mail.example.org/two/'));
    expect(useAccountStore.getState().getAccountById(id)?.serverUrl).toBe('https://mail.example.org/two/');
  });

  it('another spelling of the same server leaves the entry as it was', () => {
    const id = useAccountStore.getState().addAccount(signIn(FIRST));
    useAccountStore.getState().addAccount(signIn('https://MAIL.example.org:443/'));
    expect(useAccountStore.getState().getAccountById(id)?.serverUrl).toBe(FIRST);
  });

  describe('what the device kept for the first server', () => {
    beforeEach(() => { wiped.length = 0; });

    it('goes at a sign-in to a second server on another port, though nothing waited for a sign-in', async () => {
      await checkStoreOwner(ACCOUNT, signedInAs('ee'), FIRST);
      await checkStoreOwner(ACCOUNT, signedInAs('ee'), SECOND);
      expect(wiped).toEqual([ACCOUNT]);
      expect(readStoreOwners()[ACCOUNT]).toEqual({ jmap: 'ee', server: SECOND });
    });

    it('goes when a server at the root was signed in to with this version, then one under a path', async () => {
      await checkStoreOwner(ACCOUNT, signedInAs('ee'), FIRST);
      expect(readStoreOwners()[ACCOUNT]).toEqual({ jmap: 'ee', server: FIRST });
      await checkStoreOwner(ACCOUNT, signedInAs('ee'), MOUNTED);
      expect(wiped).toEqual([ACCOUNT]);
    });

    it('stays for the same server written another way', async () => {
      await checkStoreOwner(ACCOUNT, signedInAs('ee'), FIRST);
      await checkStoreOwner(ACCOUNT, signedInAs('ee'), 'https://MAIL.example.org:443/');
      await checkStoreOwner(ACCOUNT, signedInAs('ee'), `${FIRST}/`);
      expect(wiped).toEqual([]);
    });

    it('stays for the same mounted server written another way', async () => {
      await checkStoreOwner(ACCOUNT, signedInAs('ee'), MOUNTED);
      await checkStoreOwner(ACCOUNT, signedInAs('ee'), 'https://MAIL.example.org:443/second/');
      await checkStoreOwner(ACCOUNT, signedInAs('ee'), 'https://mail.example.org/second?x=1#y');
      expect(wiped).toEqual([]);
    });

    it('stays when the record names the origin only, as records from before paths were noted do', async () => {
      localStorage.setItem('bulwark-offline-owners', JSON.stringify({ [ACCOUNT]: { jmap: 'ee', server: FIRST } }));
      await checkStoreOwner(ACCOUNT, signedInAs('ee'), `${FIRST}/jmap`);
      expect(wiped).toEqual([]);
      expect(readStoreOwners()[ACCOUNT]).toEqual({ jmap: 'ee', server: `${FIRST}/jmap` });
    });

    it('a record from before for the server at the root stays at the first sign-in there, and names the root only from then on', async () => {
      localStorage.setItem('bulwark-offline-owners', JSON.stringify({ [ACCOUNT]: { jmap: 'ee', server: FIRST } }));
      await checkStoreOwner(ACCOUNT, signedInAs('ee'), FIRST);
      expect(wiped).toEqual([]);
      await checkStoreOwner(ACCOUNT, signedInAs('ee'), MOUNTED);
      expect(wiped).toEqual([ACCOUNT]);
    });
  });
});

/**
 * A tapped notification reopens the app and names a mailbox; the logins come
 * back one at a time, so that mailbox is often not connected yet when the
 * link is read. The wait must tell "late" from "never".
 */
describe('waitForConnectedAccount', () => {
  function seed(accounts: Array<{ id: string; isConnected: boolean }>) {
    useAccountStore.setState({ accounts: accounts.map((a) => ({ ...stored(a.id), isConnected: a.isConnected })) as never });
  }
  const update = (id: string, patch: Record<string, unknown>) =>
    useAccountStore.setState((s) => ({
      accounts: s.accounts.map((a) => (a.id === id ? { ...a, ...patch } : a)),
    }));

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('answers at once for a login already connected', async () => {
    seed([{ id: 'a', isConnected: true }]);
    await expect(waitForConnectedAccount('a')).resolves.toBe(true);
  });

  it('waits for a login that is still reconnecting', async () => {
    seed([{ id: 'a', isConnected: true }, { id: 'late', isConnected: false }]);
    const waiting = waitForConnectedAccount('late');
    update('late', { isConnected: true });
    await expect(waiting).resolves.toBe(true);
  });

  it('gives up on a login this browser does not have', async () => {
    seed([{ id: 'a', isConnected: true }]);
    await expect(waitForConnectedAccount('stranger')).resolves.toBe(false);
  });

  it('gives up when the login fails to reconnect', async () => {
    seed([{ id: 'broken', isConnected: false }]);
    const waiting = waitForConnectedAccount('broken');
    update('broken', { hasError: true });
    await expect(waiting).resolves.toBe(false);
  });

  it('gives up after the timeout rather than waiting forever', async () => {
    seed([{ id: 'stuck', isConnected: false }]);
    const waiting = waitForConnectedAccount('stuck', 5_000);
    vi.advanceTimersByTime(5_001);
    await expect(waiting).resolves.toBe(false);
  });
});
