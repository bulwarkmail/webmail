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

import { useAuthStore } from '../auth-store';
import { useAccountStore } from '../account-store';
import { usePolicyStore } from '../policy-store';
import { useSettingsStore } from '../settings-store';
import { notificationFilterFor, startKeepingNotificationFilters, useLoginNotificationFilters } from '../login-notification-filters';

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

/** The account switcher makes the login active, then its settings load. */
async function makeActive(login: typeof A) {
  useAuthStore.setState({ activeAccountId: login.id, isAuthenticated: true, client: { login: login.id } as never });
  await useSettingsStore.getState().loadFromServer(login.username, login.serverUrl);
}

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
    useAccountStore.setState({ accounts: [A, B] as never });
    useAuthStore.setState({ activeAccountId: null, isAuthenticated: false, client: null });
    usePolicyStore.setState({ policy, loaded: true, partial: false, source: 'server', subjectPending: false });
    useLoginNotificationFilters.setState({ filters: {} });
    startKeepingNotificationFilters();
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

    // A change made with B active goes to B's copy with B's own choices.
    settings.enableSync(B.username, B.serverUrl);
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
    useAccountStore.setState({ accounts: [A] as never });

    expect(useSettingsStore.getState().pushNotifyInboxOnly).toBe(true);
    expect(useSettingsStore.getState().notificationMutes).toEqual(A_MUTED);
    expect(useLoginNotificationFilters.getState().filters).toEqual({ a: { inboxOnly: true, mutes: A_MUTED } });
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
    useAuthStore.setState({ activeAccountId: B.id, client: { login: B.id } as never });
    usePolicyStore.setState({ subjectPending: true });
    usePolicyStore.setState({ policy, subjectPending: false });
    // A's settings are still on screen, but without A's lock now.
    expect(notificationFilterFor('a')?.inboxOnly).toBe(true);
    await useSettingsStore.getState().loadFromServer(B.username, B.serverUrl);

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
    useAuthStore.setState({ activeAccountId: B.id, client: { login: B.id } as never });
    usePolicyStore.setState({ subjectPending: true });
    const loading = useSettingsStore.getState().loadFromServer(B.username, B.serverUrl);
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

    useAuthStore.setState({ activeAccountId: B.id, client: { login: B.id } as never });
    usePolicyStore.setState({ subjectPending: true });
    const loading = useSettingsStore.getState().loadFromServer(B.username, B.serverUrl);
    await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2));
    // Its answer is read and waits for the policy.
    await new Promise((resolve) => setTimeout(resolve, 20));
    usePolicyStore.setState({ subjectPending: false });
    await loading;

    expect(useSettingsStore.getState().pushNotifyInboxOnly).toBe(true);
    expect(notificationFilterFor('b')?.inboxOnly).toBe(true);
  });

  it('keeps a login\'s own after a full sign-out, while its copy loads and when it cannot be read', async () => {
    await makeActive(A);
    // Signing out of all: no client, then the settings are forgotten here.
    useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null });
    useSettingsStore.getState().forgetSyncedSettings();

    // A signs in again, and its copy can't be read.
    apiFetch.mockImplementation(async () => new Response('{}', { status: 500 }));
    useAuthStore.setState({ activeAccountId: A.id, isAuthenticated: true, client: { login: A.id } as never });
    expect(notificationFilterFor('a')).toEqual({ inboxOnly: true, mutes: A_MUTED });
    await useSettingsStore.getState().loadFromServer(A.username, A.serverUrl);
    useSettingsStore.getState().enableSync(A.username, A.serverUrl);
    // Any change of the policy has it look again.
    usePolicyStore.setState({ loaded: true });

    expect(useSettingsStore.getState().pushNotifyInboxOnly).toBe(false);
    expect(notificationFilterFor('a')).toEqual({ inboxOnly: true, mutes: A_MUTED });
    expect(useLoginNotificationFilters.getState().filters.a).toEqual({ inboxOnly: true, mutes: A_MUTED });
  });

  it('lets every login go by the settings on screen once the server keeps no copy', async () => {
    await makeActive(A);
    config.current = { settingsSyncEnabled: false };
    useAuthStore.setState({ activeAccountId: B.id, client: { login: B.id } as never });
    useSettingsStore.setState({ pushNotifyInboxOnly: false, notificationMutes: B_MUTED });

    expect(notificationFilterFor('a')).toEqual({ inboxOnly: false, mutes: B_MUTED });
    expect(notificationFilterFor('b')).toEqual({ inboxOnly: false, mutes: B_MUTED });
  });

  it('drops only a login removed in this tab, not one another tab added', () => {
    const C = { inboxOnly: true, mutes: NONE };
    useLoginNotificationFilters.setState({ filters: { a: { inboxOnly: true, mutes: A_MUTED }, c: C } });
    // Another tab signed in C. This tab's list doesn't have it, and changes.
    useAccountStore.setState({ accounts: [{ ...A, isConnected: true }, B] as never });
    expect(Object.keys(useLoginNotificationFilters.getState().filters)).toEqual(['a', 'c']);

    useAccountStore.setState({ accounts: [B] as never });
    expect(useLoginNotificationFilters.getState().filters).toEqual({ c: C });
  });

  it('keeps a change only once the active login\'s own policy is in', async () => {
    await makeActive(A);
    usePolicyStore.setState({ subjectPending: true });
    useSettingsStore.setState({ notificationMutes: NONE });
    expect(useLoginNotificationFilters.getState().filters.a).toEqual({ inboxOnly: true, mutes: A_MUTED });

    usePolicyStore.setState({ subjectPending: false });
    expect(useLoginNotificationFilters.getState().filters.a).toEqual({ inboxOnly: true, mutes: NONE });
  });

  it('goes by the login whose settings this tab shows, not the one another tab names', async () => {
    await makeActive(A);
    const ownerA = localStorage.getItem('settings-sync-owner');
    await makeActive(B);

    // Back to A: its copy is still on the way, B's are on screen.
    let answer: (response: Response) => void = () => {};
    apiFetch.mockImplementationOnce(() => new Promise<Response>((resolve) => { answer = resolve; }));
    useAuthStore.setState({ activeAccountId: A.id, client: { login: A.id } as never });
    const loading = useSettingsStore.getState().loadFromServer(A.username, A.serverUrl);
    // Another tab, with A open, names A as the owner of the browser's settings.
    localStorage.setItem('settings-sync-owner', ownerA as string);
    usePolicyStore.setState({ policy: { ...policy } });
    expect(useSettingsStore.getState().pushNotifyInboxOnly).toBe(false);
    expect(notificationFilterFor('a')).toEqual({ inboxOnly: true, mutes: A_MUTED });

    answer(json({ settings: { pushNotifyInboxOnly: true, notificationMutes: A_MUTED } }));
    await loading;
    expect(useLoginNotificationFilters.getState().filters).toEqual({
      a: { inboxOnly: true, mutes: A_MUTED },
      b: { inboxOnly: false, mutes: NONE },
    });
  });

  it('has nothing for a login whose settings were not on screen yet', async () => {
    await makeActive(A);
    expect(notificationFilterFor('b')).toBeNull();
  });
});
