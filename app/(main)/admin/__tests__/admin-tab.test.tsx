import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The admin console as a tab of the Pro shell: its page is the tab's, not the
// address bar's, which shows whichever tab is in front.

vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());
const replace = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  // The shell's own route, whatever the address bar says.
  usePathname: () => '/pro',
}));
const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', async (original) => ({ ...(await original<typeof import('@/lib/browser-navigation')>()), apiFetch }));
vi.mock('@/components/admin/admin-shell', () => ({ AdminShell: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock('../[[...segments]]/page', async () => {
  const { useAdminLocation } = await import('@/hooks/use-admin-navigation');
  const { useAdminUnsavedChanges } = await import('@/stores/admin-unsaved-store');
  const { useState } = await import('react');
  return {
    default: function Page() {
      const [text, setText] = useState('');
      useAdminUnsavedChanges('page', text !== '');
      return <><p data-testid="page">{useAdminLocation().page ?? 'index'}</p><input aria-label="field" value={text} onChange={(e) => setText(e.target.value)} /></>;
    },
  };
});

import { AdminTab } from '../_tab';
import { navigateAdmin } from '@/hooks/use-admin-navigation';
import { EmbeddedContext } from '@/hooks/use-is-embedded';
import { PaneIdContext, ProTabFocusContext } from '@/hooks/use-pane-context';
import { passSignOutGates } from '@/lib/sign-out-cleanup';
import { useAccountStore } from '@/stores/account-store';
import { useAdminUnsavedStore } from '@/stores/admin-unsaved-store';
import { useProTabStore } from '@/stores/pro-tab-store';
import { resetStalwartSignInsForTests } from '@/lib/admin/stalwart-sign-in';

const HOME = { id: 'home-mail', kind: 'mail' as const, labelKey: 'mail', closeable: false, paneId: 'main' as const };
const json = (body: Record<string, unknown>, status = 200) => new Response(JSON.stringify(body), { status });
const answer = (body: Record<string, unknown>) => apiFetch.mockImplementation(async (_url: string, init?: { method?: string }) => (init?.method ? json({ ok: true }) : json(body)));
const kinds = () => useProTabStore.getState().tabs.map((tab) => tab.kind);

/** Resolves the moment the page shows, before React has run what waits until after that. */
const pageShown = () => new Promise<void>((done) => {
  const seen = new MutationObserver(() => { if (screen.queryByTestId('page')) { seen.disconnect(); done(); } });
  seen.observe(document.body, { childList: true, subtree: true });
});

/** The tab's body, as the shell draws it: mounted while the tab is there, in front or not. */
function Shell() {
  const tab = useProTabStore((s) => s.tabs.find((candidate) => candidate.kind === 'admin'));
  const inFront = useProTabStore((s) => s.activeTabId === tab?.id);
  return tab ? (
    <EmbeddedContext.Provider value={true}>
      <PaneIdContext.Provider value="main">
        <ProTabFocusContext.Provider value={inFront}><AdminTab tabId={tab.id} /></ProTabFocusContext.Provider>
      </PaneIdContext.Provider>
    </EmbeddedContext.Provider>
  ) : null;
}

describe('the admin console in a tab', () => {
  beforeEach(() => {
    replace.mockReset();
    apiFetch.mockReset();
    resetStalwartSignInsForTests();
    window.history.replaceState(null, '', '/pro');
    useAdminUnsavedStore.setState({ dirty: {}, pendingLeave: null, pendingStay: null, pendingScope: null });
    useAccountStore.setState({ accounts: [] });
    useProTabStore.setState({ tabs: [HOME, { id: 'draft', kind: 'compose', labelKey: '', title: 'Hello', closeable: true, paneId: 'main' }], activeTabId: 'draft', activeSplitTabId: null, focusedPaneId: 'main', loadedTabIds: ['draft'], closedTabs: [] });
  });

  it('opens beside the other tabs, once', async () => {
    answer({ authenticated: true });
    useProTabStore.getState().openTab('admin');
    useProTabStore.getState().setActiveTab('draft');
    useProTabStore.getState().openTab('admin');
    render(<Shell />);
    expect(await screen.findByTestId('page')).toBeTruthy();
    expect(kinds()).toEqual(['mail', 'compose', 'admin']);
  });

  it('keeps its page and its edits while another tab is in front, and leaves that one the address bar', async () => {
    answer({ authenticated: true });
    useProTabStore.getState().openTab('admin');
    render(<Shell />);
    await screen.findByTestId('page');
    act(() => navigateAdmin('/admin/branding'));
    expect(screen.getByTestId('page').textContent).toBe('branding');
    expect(window.location.pathname).toBe('/admin/branding');
    fireEvent.change(screen.getByRole('textbox', { name: 'field' }), { target: { value: 'Acme' } });

    act(() => useProTabStore.getState().setActiveTab('draft'));
    window.history.replaceState(null, '', '/calendar');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByTestId('page').textContent).toBe('branding');
    expect(window.location.pathname).toBe('/calendar');

    act(() => { useProTabStore.getState().openTab('admin'); });
    expect(screen.getByRole('textbox', { name: 'field' })).toHaveValue('Acme');
    expect(window.location.pathname).toBe('/admin/branding');
  });

  it('asks before it closes with unsaved edits', async () => {
    answer({ authenticated: true });
    const id = useProTabStore.getState().openTab('admin');
    render(<Shell />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'field' }), { target: { value: 'Acme' } });
    act(() => useProTabStore.getState().setActiveTab('draft'));

    act(() => useProTabStore.getState().requestCloseTab(id));
    expect(useProTabStore.getState().activeTabId).toBe(id);
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(kinds()).toContain('admin');

    act(() => useProTabStore.getState().requestCloseTab(id));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(kinds()).toEqual(['mail', 'compose']);
  });

  it('is gone for someone who may not open the console', async () => {
    // A password can open it, but not for this account: the sign-in page at /admin has the form.
    answer({ authenticated: false, stalwartAdmin: false, stalwartAutoLogin: false, passwordLogin: true });
    useProTabStore.getState().openTab('admin');
    render(<Shell />);
    await waitFor(() => expect(kinds()).toEqual(['mail', 'compose']));
    expect(screen.queryByTestId('page')).toBeNull();
    expect(replace).not.toHaveBeenCalled();
  });

  it('asks an admin account for the password in the tab', async () => {
    let signedIn = false;
    apiFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (url === '/api/admin/auth' && init?.method === 'POST') { signedIn = true; return json({ ok: true }); }
      return json({ authenticated: signedIn, stalwartAdmin: true, stalwartAutoLogin: false, passwordLogin: true, sso: false });
    });
    useProTabStore.getState().openTab('admin');
    render(<Shell />);
    fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByTestId('page')).toBeTruthy();
    expect(kinds()).toContain('admin');
  });

  describe('with the account it came with', () => {
    const account = (id: string, cookieSlot: number) => ({ id, cookieSlot, isConnected: true });
    const signIns = (...ids: string[]) => JSON.stringify(ids.map((id, cookieSlot) => ({ id, cookieSlot })));
    const elsewhere = (before: string, after: string | null) => act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'account-sign-ins', oldValue: before, newValue: after })); });

    beforeEach(async () => {
      useAccountStore.setState({ accounts: [account('alice', 0), account('bob', 1)] } as never);
      answer({ authenticated: true, signedInSlot: 0 });
      useProTabStore.getState().openTab('admin');
      render(<Shell />);
      await pageShown();
    });

    it('closes when that account signs out in this window, without the rail', () => {
      act(() => useAccountStore.getState().removeAccount('bob'));
      expect(kinds()).toContain('admin');
      act(() => useAccountStore.getState().removeAccount('alice'));
      expect(kinds()).toEqual(['mail', 'compose']);
    });

    it('closes when that account signs out in another window', () => {
      elsewhere(signIns('alice', 'bob'), signIns('alice'));
      expect(kinds()).toContain('admin');
      elsewhere(signIns('alice'), null);
      expect(kinds()).toEqual(['mail', 'compose']);
    });

    it('asks about unsaved edits only before that account signs out', async () => {
      fireEvent.change(screen.getByRole('textbox', { name: 'field' }), { target: { value: 'Acme' } });
      await act(async () => { expect(await passSignOutGates('bob')).toBe(true); });
      expect(useAdminUnsavedStore.getState().dirty).toEqual({ page: true });

      let passed: Promise<boolean> | undefined;
      act(() => { passed = passSignOutGates('alice'); });
      fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }));
      expect(await passed).toBe(false);
    });
  });
});
