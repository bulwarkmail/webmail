import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { createJSONStorage } from 'zustand/middleware';
import * as browserNavigation from '@/lib/browser-navigation';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { ImpersonationReconciler } from '../impersonation-reconciler';
import { IMPERSONATION_MARKER_COOKIE } from '@/lib/impersonation/marker-cookie';

const previous = {
  id: 'old@mail.example', label: 'old', serverUrl: 'https://mail.example', username: 'old', authMode: 'basic' as const,
  rememberMe: true, cookieSlot: 0, displayName: 'old', email: 'old@mail.example', isConnected: true, hasError: false,
  lastLoginAt: 1, avatarColor: '#000000', isDefault: true,
};

function signedInAsPrevious() {
  useAccountStore.setState({ accounts: [previous], activeAccountId: previous.id, defaultAccountId: previous.id });
  useAuthStore.setState({
    isAuthenticated: true, authMode: 'basic', rememberMe: true, serverUrl: previous.serverUrl,
    username: previous.username, activeAccountId: previous.id,
  });
}

/** What checkAuth does while the reconciler waits for the reload. */
function liveStoresWriteBack() {
  useAccountStore.getState().updateAccount(previous.id, { lastLoginAt: 2 });
  useAuthStore.setState({ isLoading: false, activeAccountId: previous.id });
}

function cookieSet(): boolean {
  return document.cookie.split(';').some((c) => c.trim().startsWith(`${IMPERSONATION_MARKER_COOKIE}=`));
}

describe('ImpersonationReconciler', () => {
  let replace: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    localStorage.clear();
    // A handoff earlier in this file detached the stores from localStorage.
    useAccountStore.persist.setOptions({ storage: createJSONStorage(() => localStorage) });
    useAuthStore.persist.setOptions({ storage: createJSONStorage(() => localStorage) });
    document.cookie = `${IMPERSONATION_MARKER_COOKIE}=; Max-Age=0; path=/`;
    replace = vi.spyOn(browserNavigation, 'replaceWindowLocation').mockImplementation(() => {});
    signedInAsPrevious();
  });

  afterEach(() => {
    replace.mockRestore();
    window.history.replaceState({}, '', '/');
  });

  it('leaves what the notifications of the account set aside go by: it comes back', () => {
    const kept = JSON.stringify({ [previous.id]: { inboxOnly: true, mutes: { accounts: [], mailboxes: {} } } });
    localStorage.setItem('login-notification-filters', kept);
    window.history.replaceState({}, '', '/en/mail?impersonated=1');
    document.cookie = `${IMPERSONATION_MARKER_COOKIE}=1; path=/`;

    render(<ImpersonationReconciler />);

    expect(useAccountStore.getState().accounts).toEqual([]);
    expect(localStorage.getItem('login-notification-filters')).toBe(kept);
  });

  it('drops the previous account for good after an impersonation handoff', () => {
    window.history.replaceState({}, '', '/en/mail?impersonated=1&x=y');
    document.cookie = `${IMPERSONATION_MARKER_COOKIE}=1; path=/`;
    expect(localStorage.getItem('account-registry')).toContain(previous.id);

    render(<ImpersonationReconciler />);
    liveStoresWriteBack();

    expect(localStorage.getItem('account-registry')).toBeNull();
    expect(localStorage.getItem('auth-storage')).toBeNull();
    expect(cookieSet()).toBe(false);
    expect(replace).toHaveBeenCalledWith('/en/mail?x=y');
  });

  it('hands the account list to the server first, so returning can bring it back (#1538)', () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    window.history.replaceState({}, '', '/en/mail?impersonated=1');
    document.cookie = `${IMPERSONATION_MARKER_COOKIE}=1; path=/`;

    render(<ImpersonationReconciler />);

    vi.unstubAllGlobals();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/auth/impersonate/return');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(String(init.body)).accounts.map((a: { id: string }) => a.id)).toEqual([previous.id]);
    expect(localStorage.getItem('account-registry')).toBeNull();
  });

  it('ignores the query marker without the cookie the impersonate route sets', () => {
    window.history.replaceState({}, '', '/en/mail?impersonated=1');

    render(<ImpersonationReconciler />);

    expect(replace).not.toHaveBeenCalled();
    expect(localStorage.getItem('account-registry')).toContain(previous.id);
    expect(localStorage.getItem('auth-storage')).toContain(previous.id);
  });
});
