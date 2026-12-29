import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, SharedAccount } from '@/lib/jmap/types';
import { useMoveDialogStore } from '@/components/email/move-to-dialog';
import { usePrintRequestStore } from '@/hooks/use-message-file-actions';
import { clearAllStores } from '@/lib/account-state-manager';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useManagedAccountStore } from '@/stores/managed-account-store';
import { usePhishingReportStore } from '@/stores/phishing-report-store';
import { useSaveAsTemplateStore } from '@/stores/save-as-template-store';
import { loadSharedTags, resetSharedTags, sharedTagsKey, useSharedTagsStore } from '@/stores/shared-tags-store';

const SHARED = { id: 'e', name: 'carol@example.org' } as SharedAccount;
const account = (username: string) => ({
  label: username, serverUrl: 'https://mail.example.org', username, authMode: 'basic' as const, rememberMe: false,
  displayName: username, email: username, lastLoginAt: 0, isConnected: true, hasError: false, isDefault: false,
});

afterEach(() => {
  resetSharedTags();
  vi.unstubAllGlobals();
});

// clearAllStores runs before every switch and at every sign-out of the active account.
describe('what belongs to the active login', () => {
  it('goes when the account changes', () => {
    const win = { closed: false, close: vi.fn() };
    useManagedAccountStore.getState().setManagedAccount(SHARED);
    useSaveAsTemplateStore.getState().ask({ id: 'm1' } as Email);
    usePhishingReportStore.getState().ask([{ id: 'm1' } as Email], ['report@example.org'], '');
    usePhishingReportStore.getState().markReported(['m1'], true);
    useMoveDialogStore.setState({ request: { emails: [{ id: 'm1' }] } as never });
    usePrintRequestStore.getState().setRequest({ key: 'm1', win: win as never });

    clearAllStores();

    expect(useManagedAccountStore.getState()).toMatchObject({ managedAccountId: null, managedAccount: null });
    expect(useSaveAsTemplateStore.getState().pending).toBeNull();
    expect(usePhishingReportStore.getState()).toMatchObject({ pending: null, reported: {} });
    expect(useMoveDialogStore.getState().request).toBeNull();
    expect(usePrintRequestStore.getState().request).toBeNull();
    expect(win.close).toHaveBeenCalled();
  });
});

describe('an account that goes', () => {
  let gone: string;
  let stays: string;
  const client = () => ({ discoverKeywords: vi.fn(async () => ({ keywords: {} })), getPrincipalTypes: vi.fn(async () => null) });
  let tags: ReturnType<typeof client>;

  beforeEach(async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
    gone = useAccountStore.getState().addAccount(account('a@example.org'));
    stays = useAccountStore.getState().addAccount(account('b@example.org'));
    tags = client();
    await loadSharedTags(sharedTagsKey(gone, 'e'), 'e', tags as never);
    await loadSharedTags(sharedTagsKey(stays, 'e'), 'e', client() as never);
    useManagedAccountStore.getState().setManagedAccount(SHARED);
  });

  it('takes its shared tags along when it is removed, and nothing asks for them again', async () => {
    useAccountStore.getState().setActiveAccount(stays);
    useAuthStore.setState({ isAuthenticated: true, activeAccountId: stays, client: null });
    await useAuthStore.getState().removeAccount(gone);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(Object.keys(useSharedTagsStore.getState().entries)).toEqual([sharedTagsKey(stays, 'e')]);
    expect(tags.getPrincipalTypes).toHaveBeenCalledTimes(1);
    // The settings open for a shared account belong to the login that stays.
    expect(useManagedAccountStore.getState().managedAccountId).toBe('e');
  });

  it('takes the shared account whose settings were open along when it signs out', async () => {
    useAccountStore.getState().setActiveAccount(gone);
    useAuthStore.setState({ isAuthenticated: true, activeAccountId: gone, client: null });
    await useAuthStore.getState().logout();
    expect(useManagedAccountStore.getState().managedAccountId).toBeNull();
    expect(Object.keys(useSharedTagsStore.getState().entries)).toEqual([sharedTagsKey(stays, 'e')]);
  });
});
