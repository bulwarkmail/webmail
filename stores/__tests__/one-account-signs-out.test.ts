import { beforeEach, describe, expect, it, vi } from 'vitest';
import { keepFavorites, readFileLists } from '@/lib/files-login-lists';
import { registerAccountStore } from '@/lib/account-state-manager';
import { forgetLoginLeftovers } from '@/lib/login-leftovers';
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
