import { beforeEach, describe, expect, it, vi } from 'vitest';
import { keepFavorites, readFileLists } from '@/lib/files-login-lists';
import { registerAccountStore } from '@/lib/account-state-manager';
import { requireAccountSignIn } from '../auth/account-eviction';
import { useAccountStore } from '../account-store';
import { emptyPartition, useAccountTemplatesStore } from '../account-templates-store';
import { useAuthStore } from '../auth-store';

// Signing out of one account while another stays: what this browser kept of
// the first one goes, the other's stays.

vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));

const GONE = 'gone@mail.example.org';
const STAYS = 'stays@mail.example.org';
const template = (id: string) => ({
  id, name: id, subject: '', body: '', category: '', isFavorite: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
});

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

  it.each([
    ['removed', () => useAuthStore.getState().removeAccount(GONE)],
    ['dropped until it signs in again', () => requireAccountSignIn(GONE, null)],
    ['the active one and signs out', async () => {
      useAuthStore.setState({ activeAccountId: GONE });
      await useAuthStore.getState().logout();
    }],
  ])('tells every store once it is %s', async (_how, signOut) => {
    const forgetLogin = vi.fn();
    registerAccountStore('test', { clear: () => {}, forgetLogin });
    await signOut();
    expect(forgetLogin).toHaveBeenCalledWith(GONE);
    expect(forgetLogin).not.toHaveBeenCalledWith(STAYS);
  });
});
