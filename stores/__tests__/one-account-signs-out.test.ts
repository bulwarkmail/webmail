import { beforeEach, describe, expect, it, vi } from 'vitest';
import { keepFavorites, readFileLists } from '@/lib/files-login-lists';
import { noteOpenedFolder, readRecentFolders } from '@/lib/folder-modes';
import { registerAccountStore } from '@/lib/account-state-manager';
import { forgetLoginLeftovers } from '@/lib/login-leftovers';
import { DISMISSED_PREFIX } from '@/lib/org-announcement';
import { PUSH_STATE_CACHE } from '@/lib/push-preferences';
import { loginFingerprint } from '@/lib/pwa-notify/login-fingerprint';
import { FakeCaches } from '@/lib/__tests__/sw-harness';
import { requireAccountSignIn } from '../auth/account-eviction';
import { useAccountStore } from '../account-store';
import { emptyPartition, useAccountTemplatesStore } from '../account-templates-store';
import { useAuthStore } from '../auth-store';
import { NOTIFICATION_FILTERS_KEY, useNotificationFilterStore } from '../notification-filter-store';

// Signing out of one account while another stays: what this browser kept of
// the first one goes, the other's stays.

vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));

const GONE = 'gone@mail.example.org';
const STAYS = 'stays@mail.example.org';
const template = (id: string) => ({
  id, name: id, subject: '', body: '', category: '', isFavorite: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
});

const ofFolder = (id: string) => ({ inboxOnly: true, mutes: { accounts: [], mailboxes: { [`c/${id}`]: true } } });

/** What the notifications of each login go by, as the settings sync keeps it. */
function keepFilters(...logins: string[]): void {
  const filters = Object.fromEntries(logins.map((login) => [login, ofFolder(login)]));
  localStorage.setItem(NOTIFICATION_FILTERS_KEY, JSON.stringify(filters));
  useNotificationFilterStore.setState({ filters });
}

describe('signing out of one of two accounts', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { headers: { 'Content-Type': 'application/json' } })));
    useAccountStore.setState({ accounts: [GONE, STAYS].map((id, cookieSlot) => ({ id, username: id.split('@')[0], serverUrl: 'https://mail.example.org', cookieSlot })) as never });
    useAuthStore.setState({ activeAccountId: STAYS, isAuthenticated: true });
    for (const id of [GONE, STAYS]) keepFavorites(id, ['/Docs']);
    const sent = { ...emptyPartition(), templates: [template('sent')], serverVersions: { sent: '2026-01-01T00:00:00Z' } };
    useAccountTemplatesStore.setState({
      personal: { [GONE]: { ...sent, templates: [...sent.templates, template('unsent')] }, [STAYS]: sent },
    });
  });

  it('takes its starred folders and the templates its server has; unsent ones wait for its next sign-in', async () => {
    useAuthStore.getState().removeAccount(GONE);
    const kept = (id: string) => useAccountTemplatesStore.getState().personal[id]?.templates.map((t) => t.id);
    await vi.waitFor(() => expect(kept(GONE)).toEqual(['unsent']));
    expect(kept(STAYS)).toEqual(['sent']);
    expect(readFileLists(GONE).favorites).toEqual([]);
    expect(readFileLists(STAYS).favorites).toEqual(['/Docs']);
  });

  const WAYS_OUT: Array<[string, () => unknown]> = [
    ['removed', () => useAuthStore.getState().removeAccount(GONE)],
    ['dropped until it signs in again', () => requireAccountSignIn(GONE, null)],
    ['the active one and signs out', async () => {
      useAuthStore.setState({ activeAccountId: GONE });
      await useAuthStore.getState().logout();
    }],
  ];

  it.each(WAYS_OUT)('takes the filter of its notifications once it is %s', async (_how, signOut) => {
    keepFilters(GONE, STAYS);
    await signOut();
    expect(JSON.parse(localStorage.getItem(NOTIFICATION_FILTERS_KEY)!)).toEqual({ [STAYS]: ofFolder(STAYS) });
    expect(useNotificationFilterStore.getState().filters).toEqual({ [STAYS]: ofFolder(STAYS) });
  });

  it.each([
    ['in the background', () => requireAccountSignIn(GONE, null)],
    ['as the active one', () => {
      useAuthStore.setState({ activeAccountId: GONE });
      return useAuthStore.getState().logout({ endProviderSession: false, keepLocalData: true });
    }],
  ])('takes it when a remembered session ran out %s, and leaves the account listed', async (_where, runOut) => {
    useAccountStore.setState((state) => ({ accounts: state.accounts.map((account) => ({ ...account, rememberMe: true })) }));
    keepFilters(GONE, STAYS);
    await runOut();
    expect(useAccountStore.getState().getAccountById(GONE)?.awaitingSignIn).toBe(true);
    expect(JSON.parse(localStorage.getItem(NOTIFICATION_FILTERS_KEY)!)).toEqual({ [STAYS]: ofFolder(STAYS) });
  });

  it('takes it too when the account left the list before, as a wipe finished at the next start finds it', () => {
    useAccountStore.setState((state) => ({ accounts: state.accounts.filter((account) => account.id !== GONE) }));
    keepFilters(GONE, STAYS);
    forgetLoginLeftovers(GONE);
    expect(JSON.parse(localStorage.getItem(NOTIFICATION_FILTERS_KEY)!)).toEqual({ [STAYS]: ofFolder(STAYS) });
    keepFilters(GONE);
    forgetLoginLeftovers(GONE);
    expect(localStorage.getItem(NOTIFICATION_FILTERS_KEY)).toBeNull();
  });

  it.each(WAYS_OUT)('tells every store once it is %s', async (_how, signOut) => {
    const forgetLogin = vi.fn();
    registerAccountStore('test', { clear: () => {}, forgetLogin });
    await signOut();
    expect(forgetLogin).toHaveBeenCalledWith(GONE);
    expect(forgetLogin).not.toHaveBeenCalledWith(STAYS);
  });

  it('takes what this browser remembered of its mail, also where nothing that keeps it is loaded', () => {
    const at = Date.now();
    const entries = (login: string) => ({
      'bulwark-shared-account-pictures-v1': [login, `board@${login}`, 'data:image/png;base64,x', at],
      'bulwark-confirmed-groups-v1': ['login', login, ['g'], at],
      'bulwark-list-attachments-v1': [`${login}|c`, 'm1', true, at],
      'bulwark-receipt-checked': `${login}|c|b1|10`,
    });
    const [gone, stays] = [entries(GONE), entries(STAYS)];
    for (const key of Object.keys(stays) as Array<keyof typeof stays>) localStorage.setItem(key, JSON.stringify([gone[key], stays[key]]));
    sessionStorage.setItem('bulwark-body-heights-v1', JSON.stringify([[GONE, 'c/m1', 420, at], [STAYS, 'c/m1', 420, at]]));
    // Whose mail a sender's domain came with isn't known.
    localStorage.setItem('bulwark-failed-sender-icons-v1', JSON.stringify([['favicon', 'clinic.example', true, at]]));
    localStorage.setItem('bulwark-offline-owners', JSON.stringify({ [GONE]: { jmap: 'x', server: 'x' }, [STAYS]: { jmap: 'y', server: 'y' } }));

    useAuthStore.getState().removeAccount(GONE);

    for (const [key, entry] of Object.entries(stays)) expect([key, JSON.parse(localStorage.getItem(key)!)]).toEqual([key, [entry]]);
    expect(JSON.parse(sessionStorage.getItem('bulwark-body-heights-v1')!)).toEqual([[STAYS, 'c/m1', 420, at]]);
    expect(localStorage.getItem('bulwark-failed-sender-icons-v1')).toBeNull();
    expect(Object.keys(JSON.parse(localStorage.getItem('bulwark-offline-owners')!))).toEqual([STAYS]);
  });

  it('takes its team-seen, recent-folders and dismissed-announcement keys and leaves the staying login intact', () => {
    localStorage.setItem(`bulwark-team-seen:${GONE}`, JSON.stringify({ v: 1, a: {} }));
    localStorage.setItem(`bulwark-team-seen:${STAYS}`, JSON.stringify({ v: 1, a: {} }));
    localStorage.setItem(`${DISMISSED_PREFIX}${GONE}`, 'a1:hash');
    localStorage.setItem(`${DISMISSED_PREFIX}${STAYS}`, 'a1:hash');
    noteOpenedFolder(GONE, 'mb-gone');
    noteOpenedFolder(STAYS, 'mb-stays');

    useAuthStore.getState().removeAccount(GONE);

    expect(localStorage.getItem(`bulwark-team-seen:${GONE}`)).toBeNull();
    expect(localStorage.getItem(`bulwark-team-seen:${STAYS}`)).not.toBeNull();
    expect(localStorage.getItem(`${DISMISSED_PREFIX}${GONE}`)).toBeNull();
    expect(localStorage.getItem(`${DISMISSED_PREFIX}${STAYS}`)).toBe('a1:hash');
    expect(readRecentFolders()).toEqual([`${STAYS}\nmb-stays`]);
  });
});

describe('worker push cache when one of two logins signs out', () => {
  const ORIGIN = window.location.origin;
  const ALICE_ID = 'alice@example.org@one.example';
  const BOB_ID = 'bob@example.org@two.example';
  const ALICE_TWO_ID = 'alice@example.org@two.example';
  let cacheStore: FakeCaches;

  const putCache = async (path: string, value: unknown) => {
    const cache = await cacheStore.open(PUSH_STATE_CACHE);
    await cache.put(`${ORIGIN}/__push-state/${path}`, new Response(JSON.stringify(value), {
      headers: { 'Content-Type': 'application/json' },
    }));
  };

  const readCache = async (path: string) => {
    const cache = await cacheStore.open(PUSH_STATE_CACHE);
    const res = await cache.match(`${ORIGIN}/__push-state/${path}`);
    return res ? res.json() : undefined;
  };

  beforeEach(() => {
    localStorage.clear();
    cacheStore = new FakeCaches();
    vi.stubGlobal('caches', cacheStore);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { headers: { 'Content-Type': 'application/json' } })));
  });

  it.each([
    ['logout', async () => {
      useAuthStore.setState({ activeAccountId: ALICE_ID, isAuthenticated: true, client: null, isDemoMode: false });
      await useAuthStore.getState().logout();
    }],
    ['removeAccount', async () => {
      useAuthStore.setState({ activeAccountId: BOB_ID, isAuthenticated: true, client: null, isDemoMode: false });
      useAuthStore.getState().removeAccount(ALICE_ID);
      await vi.waitFor(async () => {
        expect(await readCache('quiet-logins')).toEqual({ 'bob@example.org': false });
      });
    }],
  ])('clears every trace of the leaving login address on %s and leaves the staying login untouched', async (_method, signOut) => {
    useAccountStore.setState({
      accounts: [
        { id: ALICE_ID, username: 'alice@example.org', serverUrl: 'https://one.example', cookieSlot: 0 },
        { id: BOB_ID, username: 'bob@example.org', serverUrl: 'https://two.example', cookieSlot: 1 },
      ] as never,
      activeAccountId: ALICE_ID,
    });
    const aliceFp = await loginFingerprint('https://one.example', 'alice@example.org');
    const bobFp = await loginFingerprint('https://two.example', 'bob@example.org');

    await putCache('prefs', { sound: true });
    await putCache('actions', { archiveEnabled: true });
    await putCache('app-lock', { state: 'off', at: 1 });
    await putCache('quiet-logins', { 'alice@example.org': false, 'bob@example.org': false });
    await putCache('notified/alice%40example.org/g', { ids: ['m1'] });
    await putCache('notified/bob%40example.org/g', { ids: ['m2'] });
    await putCache('last-alert', { at: 1, accountId: 'bulwark-mail:alice%40example.org:g' });
    await putCache('app-badge', {
      enabled: true,
      total: 10,
      logins: {
        'alice@example.org': { accountId: 'g', unread: 4 },
        'bob@example.org': { accountId: 'g', unread: 6 },
      },
    });
    await putCache('pending-reply', { emailId: 'e1', text: 'hi', login: aliceFp, at: Date.now() });
    await putCache('client-logins', { tab1: [aliceFp, bobFp] });
    await putCache('relay-registrations', {
      applicationServerKey: 'KEY',
      legacyLeft: false,
      entries: {
        [ALICE_ID]: { relay: 'https://relay.example', subscriptionId: 'sub-a', accountLabel: 'alice@example.org', perLogin: true },
        [BOB_ID]: { relay: 'https://relay.example', subscriptionId: 'sub-b', accountLabel: 'bob@example.org', perLogin: true },
      },
    });

    await signOut();

    expect(await readCache('quiet-logins')).toEqual({ 'bob@example.org': false });
    expect(await readCache('notified/alice%40example.org/g')).toBeUndefined();
    expect(await readCache('notified/bob%40example.org/g')).toEqual({ ids: ['m2'] });
    expect(await readCache('last-alert')).toBeUndefined();
    expect(await readCache('app-badge')).toEqual({
      enabled: true,
      total: 6,
      logins: { 'bob@example.org': { accountId: 'g', unread: 6 } },
    });
    expect(await readCache('pending-reply')).toBeUndefined();
    expect(await readCache('client-logins')).toEqual({ tab1: [bobFp] });
    expect(await readCache('relay-registrations')).toEqual({
      applicationServerKey: 'KEY',
      legacyLeft: false,
      entries: {
        [BOB_ID]: { relay: 'https://relay.example', subscriptionId: 'sub-b', accountLabel: 'bob@example.org', perLogin: true },
      },
    });
    expect(await readCache('prefs')).toEqual({ sound: true });
    expect(await readCache('actions')).toEqual({ archiveEnabled: true });
    expect(await readCache('app-lock')).toEqual({ state: 'off', at: 1 });

    // Confirm zero occurrences of the leaving address anywhere in the cache
    const cache = await cacheStore.open(PUSH_STATE_CACHE);
    for (const req of await cache.keys()) {
      expect(req.url.toLowerCase()).not.toContain('alice');
      const body = await (await cache.match(req))!.text();
      expect(body.toLowerCase()).not.toContain('alice');
    }
  });

  it('keeps shared username entries when another staying login has the same username on a second server', async () => {
    useAccountStore.setState({
      accounts: [
        { id: ALICE_ID, username: 'alice@example.org', serverUrl: 'https://one.example', cookieSlot: 0 },
        { id: ALICE_TWO_ID, username: 'alice@example.org', serverUrl: 'https://two.example', cookieSlot: 1 },
      ] as never,
      activeAccountId: ALICE_ID,
    });
    await putCache('quiet-logins', { 'alice@example.org': false });
    await putCache('notified/alice%40example.org/c', { ids: ['m1'] });
    await putCache('app-badge', {
      enabled: true,
      total: 3,
      logins: { 'alice@example.org': { accountId: 'c', unread: 3 } },
    });
    await putCache('relay-registrations', {
      applicationServerKey: 'KEY',
      legacyLeft: false,
      entries: {
        [ALICE_ID]: { relay: 'https://relay.example', subscriptionId: 'sub-1', accountLabel: 'alice@example.org', perLogin: true },
        [ALICE_TWO_ID]: { relay: 'https://relay.example', subscriptionId: 'sub-2', accountLabel: 'alice@example.org', perLogin: true },
      },
    });

    useAuthStore.setState({ activeAccountId: ALICE_ID, isAuthenticated: true, client: null, isDemoMode: false });
    await useAuthStore.getState().logout();

    expect(await readCache('quiet-logins')).toEqual({ 'alice@example.org': false });
    expect(await readCache('notified/alice%40example.org/c')).toEqual({ ids: ['m1'] });
    expect(await readCache('app-badge')).toEqual({
      enabled: true,
      total: 3,
      logins: { 'alice@example.org': { accountId: 'c', unread: 3 } },
    });
    expect(await readCache('relay-registrations')).toEqual({
      applicationServerKey: 'KEY',
      legacyLeft: false,
      entries: {
        [ALICE_TWO_ID]: { relay: 'https://relay.example', subscriptionId: 'sub-2', accountLabel: 'alice@example.org', perLogin: true },
      },
    });
  });

  it('scrubs the worker cache before waiting on a hanging network during logout', async () => {
    useAccountStore.setState({
      accounts: [
        { id: ALICE_ID, username: 'alice@example.org', serverUrl: 'https://one.example', cookieSlot: 0 },
        { id: BOB_ID, username: 'bob@example.org', serverUrl: 'https://two.example', cookieSlot: 1 },
      ] as never,
      activeAccountId: ALICE_ID,
    });
    await putCache('quiet-logins', { 'alice@example.org': false, 'bob@example.org': false });
    await putCache('notified/alice%40example.org/g', { ids: ['m1'] });

    // Network hangs forever during logout's push/session calls
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
    const hangingClient = {
      getAccountId: () => 'g',
      getServerUrl: () => 'https://one.example',
      getPushSubscriptions: () => new Promise(() => {}),
      destroyPushSubscription: () => new Promise(() => {}),
      disconnect: () => {},
    };
    useAuthStore.setState({ activeAccountId: ALICE_ID, isAuthenticated: true, client: hangingClient as never, isDemoMode: false });

    const pendingLogout = useAuthStore.getState().logout();
    // Must be cleared immediately before the 2s network budget finishes
    await vi.waitFor(async () => {
      expect(await readCache('quiet-logins')).toEqual({ 'bob@example.org': false });
      expect(await readCache('notified/alice%40example.org/g')).toBeUndefined();
    }, { timeout: 500 });
    await pendingLogout;
  });
});

describe('signing out of the only account', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { headers: { 'Content-Type': 'application/json' } })));
    useAccountStore.setState({ accounts: [{ id: GONE, username: 'gone', serverUrl: 'https://mail.example.org', cookieSlot: 0, rememberMe: true }] as never, activeAccountId: GONE });
    useAuthStore.setState({ activeAccountId: GONE, isAuthenticated: true, client: null, isDemoMode: false });
    keepFilters(GONE);
  });

  it.each([
    ['by the user', () => useAuthStore.getState().logout(), []],
    // It stays in the list and waits for its next sign-in.
    ['by a session that ran out', () => useAuthStore.getState().logout({ endProviderSession: false, keepLocalData: true }), [GONE]],
    ['with every other one', () => useAuthStore.getState().logoutAll(), []],
  ])('takes the filter of its notifications, %s', async (_how, signOut, listed) => {
    await signOut();
    expect(useAccountStore.getState().accounts.map((account) => account.id)).toEqual(listed);
    expect(localStorage.getItem(NOTIFICATION_FILTERS_KEY)).toBeNull();
    expect(useNotificationFilterStore.getState().filters).toEqual({});
  });
});
