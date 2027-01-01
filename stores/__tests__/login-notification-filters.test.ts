import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', () => ({ apiFetch }));
// Whether the server keeps a settings copy per login.
const config = vi.hoisted(() => ({ current: null as { settingsSyncEnabled: boolean } | null }));
vi.mock('@/hooks/use-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/use-config')>()),
  getCachedConfig: () => config.current,
}));
// The active login, as the account switcher sets it.
vi.mock('@/stores/auth-store', async () => {
  const { create } = await import('zustand');
  return {
    useAuthStore: create(() => ({
      activeAccountId: null as string | null,
      isAuthenticated: false,
      client: null as object | null,
      getAllConnectedClients: () => new Map(),
    })),
  };
});

import { generateAccountId } from '@/lib/account-utils';
import { purgeSignedOutData } from '@/lib/sign-out-cleanup';
import { useAuthStore } from '../auth-store';
import { onAccountRemoved, useAccountStore } from '../account-store';
import { setActiveClientLookup } from '../client-registry';
import { usePolicyStore } from '../policy-store';
import { useSettingsStore } from '../settings-store';
import { alertFilterFor, notificationFilterFor, pushFilterFor } from '../login-notification-filters';
import { NOTIFICATION_FILTERS_KEY, forgetNotificationFilter, useNotificationFilterStore } from '../notification-filter-store';

// Nothing here starts the keeping: the settings sync has, with the settings store.
// These two the auth store does, which isn't the real one here.
setActiveClientLookup(() => useAuthStore.getState().client as never);
onAccountRemoved(forgetNotificationFilter);

const A = { id: 'a', username: 'a@example.com', serverUrl: 'https://mail-a.example.com' };
const B = { id: 'b', username: 'b@example.com', serverUrl: 'https://mail-b.example.com' };
const NONE = { accounts: [], mailboxes: {} };
const A_MUTED = { accounts: [], mailboxes: { 'acc-a/folder-1': true } };
const B_MUTED = { accounts: [], mailboxes: { 'acc-b/folder-2': true } };

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

/** Each login's server copy, by user name. */
function serverHas(copies: Record<string, Record<string, unknown>>) {
  apiFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return json({ ok: true });
    const user = (init?.headers as Record<string, string> | undefined)?.['x-settings-username'] ?? '';
    return json({ settings: copies[user] ?? null });
  });
}

/** The account switcher: the sync goes off, then the login is the active one (stores/auth/account-switch.ts). */
function switchTo(login: typeof A) {
  useSettingsStore.getState().disableSync();
  useAccountStore.setState({ activeAccountId: login.id });
  useAuthStore.setState({ activeAccountId: login.id, isAuthenticated: true, client: { login: login.id } as never });
}

/** Its settings load, and the sync goes on again (resumeSettingsSync in stores/auth/identities.ts). */
async function loadSettings(login: typeof A) {
  await useSettingsStore.getState().loadFromServer(login.username, login.serverUrl);
  useSettingsStore.getState().enableSync(login.username, login.serverUrl);
}

async function makeActive(login: typeof A) {
  switchTo(login);
  await loadSettings(login);
}

const kept = () => JSON.parse(localStorage.getItem(NOTIFICATION_FILTERS_KEY) ?? '{}') as Record<string, unknown>;

/** Another tab of this browser wrote the filters, or removed them. */
function otherTabKeeps(filters: Record<string, unknown> | null) {
  if (filters) localStorage.setItem(NOTIFICATION_FILTERS_KEY, JSON.stringify(filters));
  else localStorage.removeItem(NOTIFICATION_FILTERS_KEY);
  window.dispatchEvent(new StorageEvent('storage', { key: NOTIFICATION_FILTERS_KEY }));
}

/** Another tab of this browser signed logins in or out: this one's own list doesn't follow. */
function otherTabLists(accounts: unknown[]) {
  localStorage.setItem('account-registry', JSON.stringify({ state: { accounts: withSlots(accounts) }, version: 1 }));
}

const withSlots = (accounts: unknown[]) => accounts.map((account, cookieSlot) => ({ cookieSlot, ...(account as object) }));

/** This tab's list, which it stores. */
const listed = (...accounts: unknown[]) => useAccountStore.setState({ accounts: withSlots(accounts) as never });

const posted = () => apiFetch.mock.calls
  .map(([, init]) => init as RequestInit | undefined)
  .filter((init) => init?.method === 'POST')
  .map((init) => JSON.parse(init?.body as string));

describe('the notification filter of each login on a device with several', () => {
  const policy = usePolicyStore.getState().policy;

  beforeEach(() => {
    localStorage.clear();
    config.current = { settingsSyncEnabled: true };
    apiFetch.mockReset();
    useSettingsStore.getState().disableSync();
    useSettingsStore.setState({ pushNotifyInboxOnly: false, notificationMutes: NONE, sendDelaySeconds: 0 });
    // What was set here is no change made on this device.
    localStorage.removeItem('settings-sync-stamps');
    listed(A, B);
    useAccountStore.setState({ activeAccountId: null });
    useAuthStore.setState({ activeAccountId: null, isAuthenticated: false, client: null });
    usePolicyStore.setState({ policy, loaded: true, remembered: false, partial: false, fetching: false, source: 'server', subjectPending: false });
    useNotificationFilterStore.setState({ filters: {} });
    serverHas({
      [A.username]: { pushNotifyInboxOnly: true, notificationMutes: A_MUTED, sendDelaySeconds: 10 },
      [B.username]: { pushNotifyInboxOnly: false, notificationMutes: NONE, sendDelaySeconds: 20 },
    });
  });

  it('shows and saves each login\'s own, and keeps the other one\'s for its notifications', async () => {
    await makeActive(A);
    await makeActive(B);

    const settings = useSettingsStore.getState();
    expect(settings.pushNotifyInboxOnly).toBe(false);
    expect(settings.notificationMutes).toEqual(NONE);
    expect(notificationFilterFor('a')).toEqual({ inboxOnly: true, mutes: A_MUTED });
    expect(notificationFilterFor('b')).toEqual({ inboxOnly: false, mutes: NONE });
    expect(kept()).toEqual({ a: { inboxOnly: true, mutes: A_MUTED }, b: { inboxOnly: false, mutes: NONE } });

    // A change made with B active goes to B's copy with B's own choices.
    settings.updateSetting('sendDelaySeconds', 30);
    await useSettingsStore.getState().flushSync();
    expect(posted().at(-1)).toMatchObject({
      username: B.username,
      settings: { sendDelaySeconds: 30, pushNotifyInboxOnly: false, notificationMutes: NONE },
    });
  });

  it('gives the login left after signing out of the other its own choices, and forgets the other\'s', async () => {
    await makeActive(A);
    await makeActive(B);

    // Signing out of B switches to A, then B leaves the list.
    await makeActive(A);
    useAccountStore.getState().removeAccount('b');

    expect(useSettingsStore.getState().pushNotifyInboxOnly).toBe(true);
    expect(useSettingsStore.getState().notificationMutes).toEqual(A_MUTED);
    expect(useNotificationFilterStore.getState().filters).toEqual({ a: { inboxOnly: true, mutes: A_MUTED } });
    expect(kept()).toEqual({ a: { inboxOnly: true, mutes: A_MUTED } });
  });

  it('keeps a login\'s Inbox only that its policy locks while another login is active', async () => {
    serverHas({
      [A.username]: { pushNotifyInboxOnly: false },
      [B.username]: { pushNotifyInboxOnly: false },
    });
    // A's policy locks Inbox only on, whatever A's own copy says.
    usePolicyStore.setState({ policy: { ...policy, restrictions: { ...policy.restrictions, pushNotifyInboxOnly: { locked: true, value: true } } } });
    await makeActive(A);
    expect(useSettingsStore.getState().pushNotifyInboxOnly).toBe(true);

    // The switch to B: B's policy, which locks nothing, comes in.
    switchTo(B);
    usePolicyStore.setState({ subjectPending: true });
    usePolicyStore.setState({ policy, subjectPending: false });
    // A's settings are still on screen, but without A's lock now.
    expect(notificationFilterFor('a')?.inboxOnly).toBe(true);
    await loadSettings(B);

    expect(useSettingsStore.getState().pushNotifyInboxOnly).toBe(false);
    expect(notificationFilterFor('a')?.inboxOnly).toBe(true);
  });

  it('gives B none of A\'s lock when B\'s copy arrives before B\'s policy', async () => {
    serverHas({
      [A.username]: { pushNotifyInboxOnly: false },
      // B turned Inbox only off itself.
      [B.username]: { pushNotifyInboxOnly: false, explicitSettings: ['pushNotifyInboxOnly'] },
    });
    usePolicyStore.setState({ policy: { ...policy, restrictions: { ...policy.restrictions, pushNotifyInboxOnly: { locked: true, value: true } } } });
    await makeActive(A);

    // The switch to B: B's policy is still looked up when B's copy is in.
    switchTo(B);
    usePolicyStore.setState({ subjectPending: true });
    const loading = loadSettings(B);
    await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2));
    // Its answer is read and waits for the policy.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(notificationFilterFor('b')).toBeNull();
    // B's policy locks nothing.
    usePolicyStore.setState({ policy, subjectPending: false });
    await loading;

    expect(useSettingsStore.getState().pushNotifyInboxOnly).toBe(false);
    expect(notificationFilterFor('b')?.inboxOnly).toBe(false);
    expect(notificationFilterFor('a')?.inboxOnly).toBe(true);
  });

  it('still gives B its own lock when B\'s policy turns out to be the same', async () => {
    serverHas({
      [A.username]: { pushNotifyInboxOnly: false },
      [B.username]: { pushNotifyInboxOnly: false },
    });
    usePolicyStore.setState({ policy: { ...policy, restrictions: { ...policy.restrictions, pushNotifyInboxOnly: { locked: true, value: true } } } });
    await makeActive(A);

    switchTo(B);
    usePolicyStore.setState({ subjectPending: true });
    const loading = loadSettings(B);
    await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2));
    // Its answer is read and waits for the policy.
    await new Promise((resolve) => setTimeout(resolve, 20));
    usePolicyStore.setState({ subjectPending: false });
    await loading;

    expect(useSettingsStore.getState().pushNotifyInboxOnly).toBe(true);
    expect(notificationFilterFor('b')?.inboxOnly).toBe(true);
  });

  it('does not take the defaults on screen for a login\'s own while its copy loads and when it cannot be read', async () => {
    await makeActive(A);
    // Nobody's settings are on screen, and A's copy can't be read.
    useSettingsStore.getState().disableSync();
    useSettingsStore.getState().forgetSyncedSettings();
    apiFetch.mockImplementation(async () => new Response('{}', { status: 500 }));
    switchTo(A);
    expect(notificationFilterFor('a')).toEqual({ inboxOnly: true, mutes: A_MUTED });
    await loadSettings(A);
    // Any change of the policy has it look again.
    usePolicyStore.setState({ loaded: true });

    expect(useSettingsStore.getState().pushNotifyInboxOnly).toBe(true);
    expect(useSettingsStore.getState().notificationMutes).toEqual(A_MUTED);
    expect(notificationFilterFor('a')).toEqual({ inboxOnly: true, mutes: A_MUTED });
    expect(kept()).toEqual({ a: { inboxOnly: true, mutes: A_MUTED } });
  });

  it('goes on with a login\'s settings on screen when a later read of its copy fails', async () => {
    await makeActive(A);
    // A switch got nowhere: A is back, and the server doesn't answer.
    apiFetch.mockImplementation(async () => new Response('{}', { status: 500 }));
    await makeActive(A);
    useSettingsStore.setState({ notificationMutes: NONE });

    expect(notificationFilterFor('a')).toEqual({ inboxOnly: true, mutes: NONE });
    expect(kept()).toEqual({ a: { inboxOnly: true, mutes: NONE } });
  });

  it('knows nothing of a login after a full sign-out, until its settings are on screen again', async () => {
    await makeActive(B);
    await makeActive(A);
    // Everyone signs out (performFullLogout in stores/auth/sign-out.ts). The accounts stay listed after a session that ran out.
    useSettingsStore.getState().disableSync();
    useSettingsStore.getState().forgetSyncedSettings();
    useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null });
    useAccountStore.setState({ activeAccountId: null });
    purgeSignedOutData({ keepLocalStore: true });
    usePolicyStore.setState({ policy: { ...policy } });
    expect(useNotificationFilterStore.getState().filters).toEqual({});
    expect(localStorage.getItem(NOTIFICATION_FILTERS_KEY)).toBeNull();

    await makeActive(A);
    expect(kept()).toEqual({ a: { inboxOnly: true, mutes: A_MUTED } });
  });

  it('lets every login go by the settings on screen once the server keeps no copy', async () => {
    await makeActive(A);
    config.current = { settingsSyncEnabled: false };
    switchTo(B);
    useSettingsStore.setState({ pushNotifyInboxOnly: false, notificationMutes: B_MUTED });

    expect(notificationFilterFor('a')).toEqual({ inboxOnly: false, mutes: B_MUTED });
    expect(notificationFilterFor('b')).toEqual({ inboxOnly: false, mutes: B_MUTED });
  });

  it('drops only a login removed in this tab, not one another tab added', () => {
    const C = { inboxOnly: true, mutes: NONE };
    otherTabKeeps({ a: { inboxOnly: true, mutes: A_MUTED }, c: C });
    // Another tab signed in C. This tab's list doesn't have it, and changes.
    listed({ ...A, isConnected: true }, B);
    expect(Object.keys(useNotificationFilterStore.getState().filters)).toEqual(['a', 'c']);

    useAccountStore.getState().removeAccount('a');
    expect(useNotificationFilterStore.getState().filters).toEqual({ c: C });
    expect(kept()).toEqual({ c: C });
  });

  it('does not bring back a login that signs out while its last changes are sent', async () => {
    // Its real id, which the sync still works out for it when it is off the list.
    const login = { ...A, id: generateAccountId(A.username, A.serverUrl) };
    listed(login, B);
    await makeActive(login);
    expect(Object.keys(kept())).toEqual([login.id]);
    // The login leaves the list first; the sync goes off once the changes are out (stores/auth/sign-out.ts).
    useAccountStore.getState().removeAccount(login.id);
    useSettingsStore.setState({ pushNotifyInboxOnly: false });
    usePolicyStore.setState({ policy: { ...policy } });
    expect(useNotificationFilterStore.getState().filters).toEqual({});
    expect(localStorage.getItem(NOTIFICATION_FILTERS_KEY)).toBeNull();
  });

  it('does not bring back a login another tab signed out, which this one leaves a moment later', async () => {
    await makeActive(A);
    expect(Object.keys(kept())).toEqual(['a']);

    otherTabLists([B]);
    otherTabKeeps(null);
    useSettingsStore.setState({ notificationMutes: NONE });
    expect(localStorage.getItem(NOTIFICATION_FILTERS_KEY)).toBeNull();
  });

  it('does not bring back another login that a second tab signed out', async () => {
    await makeActive(B);
    await makeActive(A);
    // Its word of it isn't here yet.
    localStorage.setItem(NOTIFICATION_FILTERS_KEY, JSON.stringify({ a: { inboxOnly: true, mutes: A_MUTED } }));
    useSettingsStore.setState({ notificationMutes: NONE });
    expect(kept()).toEqual({ a: { inboxOnly: true, mutes: NONE } });
  });

  it('leaves a newer choice another tab kept, until something changes here', async () => {
    await makeActive(A);
    otherTabKeeps({ a: { inboxOnly: true, mutes: NONE } });
    // The policy is asked for again and again.
    usePolicyStore.setState({ policy: { ...policy } });
    expect(notificationFilterFor('a')).toEqual({ inboxOnly: true, mutes: NONE });
    expect(kept()).toEqual({ a: { inboxOnly: true, mutes: NONE } });

    useSettingsStore.setState({ pushNotifyInboxOnly: false });
    expect(kept()).toEqual({ a: { inboxOnly: false, mutes: A_MUTED } });
  });

  it('keeps nothing while a switch has taken the client, and the login\'s policy with it', async () => {
    serverHas({ [A.username]: { pushNotifyInboxOnly: false } });
    usePolicyStore.setState({ policy: { ...policy, restrictions: { ...policy.restrictions, pushNotifyInboxOnly: { locked: true, value: true } } } });
    await makeActive(A);
    // The other login has to connect first; the sync is still on.
    useAuthStore.setState({ client: null });
    usePolicyStore.setState({ policy });
    expect(useSettingsStore.getState().pushNotifyInboxOnly).toBe(false);
    expect(notificationFilterFor('a')?.inboxOnly).toBe(true);
  });

  it('keeps nothing of a login once another one signed in in its place', async () => {
    serverHas({ [A.username]: { pushNotifyInboxOnly: false } });
    usePolicyStore.setState({ policy: { ...policy, restrictions: { ...policy.restrictions, pushNotifyInboxOnly: { locked: true, value: true } } } });
    await makeActive(A);
    // No switch: the sync goes on for A until B's settings are in (stores/auth/session-activation.ts).
    useAccountStore.setState({ activeAccountId: B.id });
    useAuthStore.setState({ activeAccountId: B.id, client: { login: B.id } as never });
    usePolicyStore.setState({ policy });
    expect(useSettingsStore.getState().pushNotifyInboxOnly).toBe(false);
    expect(notificationFilterFor('a')?.inboxOnly).toBe(true);
  });

  it('keeps a change only once the active login\'s own policy is in', async () => {
    await makeActive(A);
    usePolicyStore.setState({ subjectPending: true });
    useSettingsStore.setState({ notificationMutes: NONE });
    expect(notificationFilterFor('a')).toEqual({ inboxOnly: true, mutes: A_MUTED });

    usePolicyStore.setState({ subjectPending: false });
    expect(notificationFilterFor('a')).toEqual({ inboxOnly: true, mutes: NONE });
  });

  it('goes by the login whose settings this tab shows, not the one another tab names', async () => {
    await makeActive(A);
    const ownerA = localStorage.getItem('settings-sync-owner');
    await makeActive(B);

    // Back to A: its copy is still on the way, B's are on screen.
    let answer: (response: Response) => void = () => {};
    apiFetch.mockImplementationOnce(() => new Promise<Response>((resolve) => { answer = resolve; }));
    switchTo(A);
    const loading = loadSettings(A);
    // Another tab, with A open, names A as the owner of the browser's settings.
    localStorage.setItem('settings-sync-owner', ownerA as string);
    usePolicyStore.setState({ policy: { ...policy } });
    expect(useSettingsStore.getState().pushNotifyInboxOnly).toBe(false);
    expect(notificationFilterFor('a')).toEqual({ inboxOnly: true, mutes: A_MUTED });

    answer(json({ settings: { pushNotifyInboxOnly: true, notificationMutes: A_MUTED } }));
    await loading;
    expect(useNotificationFilterStore.getState().filters).toEqual({
      a: { inboxOnly: true, mutes: A_MUTED },
      b: { inboxOnly: false, mutes: NONE },
    });
  });

  it('has nothing for a login whose settings were not on screen yet', async () => {
    await makeActive(A);
    expect(notificationFilterFor('b')).toBeNull();
  });

  it('does not take mail of a client that is gone for the active login\'s', async () => {
    await makeActive(A);
    expect(notificationFilterFor(null)).toBeNull();
    // Nobody to tell apart.
    useAuthStore.setState({ activeAccountId: null });
    expect(notificationFilterFor(null)).toEqual({ inboxOnly: true, mutes: A_MUTED });
  });

  describe('while a login\'s copy can\'t be read', () => {
    /** A signed in where nobody's settings were left, and the server doesn't answer. */
    async function unread(answer = () => new Response('{}', { status: 500 })) {
      useSettingsStore.getState().disableSync();
      useSettingsStore.setState({ explicitSettings: [] });
      useSettingsStore.getState().forgetSyncedSettings();
      localStorage.removeItem('settings-sync-owner');
      localStorage.removeItem('settings-sync-stamps');
      apiFetch.mockImplementation(async () => answer());
      await makeActive(A);
    }

    it('follows what is changed here, and leaves the other setting as it was', async () => {
      await makeActive(A);
      useSettingsStore.setState({ pushNotifyInboxOnly: false });
      expect(kept()).toEqual({ a: { inboxOnly: false, mutes: A_MUTED } });
      await unread();
      expect(notificationFilterFor('a')).toEqual({ inboxOnly: false, mutes: A_MUTED });

      useSettingsStore.getState().updateSetting('pushNotifyInboxOnly', true);
      expect(useSettingsStore.getState().notificationMutes).toEqual(A_MUTED);
      expect(kept()).toEqual({ a: { inboxOnly: true, mutes: A_MUTED } });
    });

    it('follows what is changed here with nothing known of it before', async () => {
      await unread();
      expect(notificationFilterFor('a')).toBeNull();
      useSettingsStore.getState().updateSetting('notificationMutes', B_MUTED);
      expect(notificationFilterFor('a')).toEqual({ inboxOnly: false, mutes: B_MUTED });
    });

    it('goes by what its policy locks', async () => {
      usePolicyStore.setState({ policy: { ...policy, restrictions: { ...policy.restrictions, pushNotifyInboxOnly: { locked: true, value: true } } } });
      await unread();
      expect(notificationFilterFor('a')).toEqual({ inboxOnly: true, mutes: NONE });
    });

    it('keeps a policy-locked choice again after signing out and signing back in with the server unreachable', async () => {
      usePolicyStore.setState({ policy: { ...policy, restrictions: { ...policy.restrictions, pushNotifyInboxOnly: { locked: true, value: true } } } });
      await unread();
      expect(notificationFilterFor('a')).toEqual({ inboxOnly: true, mutes: NONE });

      // Signed out, then signs back in while /api/settings still fails.
      forgetNotificationFilter('a');
      expect(notificationFilterFor('a')).toBeNull();
      await unread();
      expect(notificationFilterFor('a')).toEqual({ inboxOnly: true, mutes: NONE });
      expect(kept()).toEqual({ a: { inboxOnly: true, mutes: NONE } });
    });

    it('goes by the screen when the server keeps none for this login, and not on a proxy\'s word', async () => {
      const missing = (body: string) => () => {
        useSettingsStore.setState({ notificationMutes: B_MUTED });
        localStorage.removeItem('settings-sync-stamps');
        return new Response(body, { status: 404 });
      };
      await unread(missing('404 page not found'));
      expect(notificationFilterFor('a')).toBeNull();
      await unread(missing('{"error":"Settings sync is disabled"}'));
      expect(notificationFilterFor('a')).toEqual({ inboxOnly: false, mutes: B_MUTED });
    });

    it('has this device\'s own alerts go by the screen for the active login, and by the defaults for the others', async () => {
      await unread();
      useSettingsStore.setState({ notificationMutes: B_MUTED });
      useNotificationFilterStore.setState({ filters: {} });
      expect(alertFilterFor('a')).toEqual({ inboxOnly: false, mutes: B_MUTED });
      expect(alertFilterFor('b')).toEqual({ inboxOnly: false, mutes: NONE });
      // What is on screen is still the login's before it.
      switchTo(B);
      expect(alertFilterFor('b')).toEqual({ inboxOnly: false, mutes: NONE });
    });

    it('leaves a newer choice another tab kept', async () => {
      await makeActive(A);
      otherTabKeeps({ a: { inboxOnly: false, mutes: NONE } });
      // A switch got nowhere, and this tab's older settings of A are back on screen.
      apiFetch.mockImplementation(async () => new Response('{}', { status: 500 }));
      await makeActive(A);
      expect(kept()).toEqual({ a: { inboxOnly: false, mutes: NONE } });
    });

    it('keeps the login\'s remembered filter on screen when another tab\'s settings are cleared on failure, so it can be unmuted', async () => {
      await makeActive(A);
      // The local copy made way for the server's, and its settings are asked for again (stores/auth/start-up.ts).
      localStorage.setItem('settings-sync-owner', 'b');
      apiFetch.mockImplementation(async () => new Response('{}', { status: 500 }));
      await loadSettings(A);
      expect(useSettingsStore.getState().pushNotifyInboxOnly).toBe(true);
      expect(useSettingsStore.getState().notificationMutes).toEqual(A_MUTED);
      expect(notificationFilterFor('a')).toEqual({ inboxOnly: true, mutes: A_MUTED });
    });

    it('lets a muted login be unmuted after switching back while /api/settings fails', async () => {
      await makeActive(A);
      await makeActive(B);
      apiFetch.mockImplementation(async () => new Response('{}', { status: 500 }));
      await makeActive(A);

      expect(useSettingsStore.getState().notificationMutes).toEqual(A_MUTED);
      expect(alertFilterFor('a').mutes).toEqual(A_MUTED);

      useSettingsStore.getState().updateSetting('notificationMutes', NONE);
      expect(useSettingsStore.getState().notificationMutes).toEqual(NONE);
      expect(alertFilterFor('a').mutes).toEqual(NONE);
      expect(pushFilterFor('a').mutes).toEqual(NONE);
    });

    it('lets a muted login be unmuted when /api/config fails or sync stops without a load', async () => {
      await makeActive(A);
      await makeActive(B);
      // Switch back to A and fail before loadFromServer runs (as when /api/config rejects).
      switchTo(A);
      useSettingsStore.getState().settleWithoutServerLoad('a', 'failed');

      expect(useSettingsStore.getState().notificationMutes).toEqual(A_MUTED);
      expect(alertFilterFor('a').mutes).toEqual(A_MUTED);

      useSettingsStore.getState().updateSetting('notificationMutes', NONE);
      expect(alertFilterFor('a').mutes).toEqual(NONE);
      expect(pushFilterFor('a').mutes).toEqual(NONE);

      // Even if disableSync runs without a following load, an explicit change on screen still updates the filter.
      useSettingsStore.getState().updateSetting('notificationMutes', A_MUTED);
      useSettingsStore.getState().disableSync();
      useSettingsStore.getState().updateSetting('notificationMutes', NONE);
      expect(alertFilterFor('a').mutes).toEqual(NONE);
      expect(pushFilterFor('a').mutes).toEqual(NONE);
    });

    it('clears the in-flight load flag when disableSync supersedes a pending load', async () => {
      await makeActive(A);
      // Start a load that hangs, then cancel sync before it resolves.
      let resolvePending: (res: Response) => void = () => {};
      apiFetch.mockImplementationOnce(() => new Promise<Response>((resolve) => { resolvePending = resolve; }));
      const pending = useSettingsStore.getState().loadFromServer(A.username, A.serverUrl);
      useSettingsStore.getState().disableSync();
      resolvePending(json({ settings: { pushNotifyInboxOnly: true, notificationMutes: A_MUTED } }));
      await pending;

      // Without another load, an explicit unmute on screen still updates the filter.
      useSettingsStore.getState().updateSetting('notificationMutes', NONE);
      expect(alertFilterFor('a').mutes).toEqual(NONE);
      expect(pushFilterFor('a').mutes).toEqual(NONE);
    });
  });

  describe('before the server\'s word on the policy', () => {
    it.each([
      ['the one its last visit left', { loaded: false, remembered: true }, true],
      ['none yet', { loaded: false }, false],
      ['the public part, the rest on its way', { partial: true, fetching: true }, false],
      ['the public part, and no more to come', { partial: true }, true],
      ['none to be had', { source: 'fallback' as const, missing: true }, true],
    ])('with %s', async (_what, state, keeps) => {
      usePolicyStore.setState(state);
      await makeActive(A);
      // On to B right after loading.
      switchTo(B);
      expect(notificationFilterFor('a')).toEqual(keeps ? { inboxOnly: true, mutes: A_MUTED } : null);
    });
  });

  it('stores a login only while the stored list has it signed in', async () => {
    await makeActive(A);
    for (const [accounts, stores] of [
      [[{ ...A, awaitingSignIn: true }, B], false],
      // An admin's look into somebody's mailbox.
      [[{ ...A, impersonated: true }], false],
      // Back from one: no record of the sign-in, which the list still names.
      [[{ ...A, signInId: 'before' }, B], true],
    ] as const) {
      otherTabKeeps(null);
      otherTabLists([...accounts]);
      useSettingsStore.setState({ notificationMutes: NONE });
      useSettingsStore.setState({ notificationMutes: B_MUTED });
      expect(Object.keys(kept())).toEqual(stores ? ['a'] : []);
      // This page goes by it all the same.
      expect(notificationFilterFor('a')?.mutes).toEqual(B_MUTED);
    }
  });
});
