import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Email, SharedAccount } from '@/lib/jmap/types';
import { clearAllStores, forgetRegisteredLogins } from '@/lib/account-state-manager';
import { useManagedAccountStore } from '@/stores/managed-account-store';
import { usePhishingReportStore } from '@/stores/phishing-report-store';
import { useSaveAsTemplateStore } from '@/stores/save-as-template-store';
import { loadSharedTags, resetSharedTags, sharedTagsKey, useSharedTagsStore } from '@/stores/shared-tags-store';

afterEach(resetSharedTags);

// clearAllStores runs before every switch and at every sign-out of the active account.
describe('what belongs to the active login', () => {
  it('goes when the account changes', () => {
    useManagedAccountStore.getState().setManagedAccount({ id: 'e', name: 'carol@example.org' } as SharedAccount);
    useSaveAsTemplateStore.getState().ask({ id: 'm1' } as Email);
    usePhishingReportStore.getState().ask([{ id: 'm1' } as Email], ['report@example.org']);
    usePhishingReportStore.getState().markReported(['m1'], true);

    clearAllStores();

    expect(useManagedAccountStore.getState()).toMatchObject({ managedAccountId: null, managedAccount: null });
    expect(useSaveAsTemplateStore.getState().pending).toBeNull();
    expect(usePhishingReportStore.getState()).toMatchObject({ pending: null, reported: {} });
  });
});

describe('shared tags of a login that is removed', () => {
  it('go, the other logins\' stay, and nothing asks for them again', async () => {
    const client = () => ({ discoverKeywords: vi.fn(async () => ({ keywords: {} })), getPrincipalTypes: vi.fn(async () => null) });
    const [alice, bob] = [client(), client()];
    await loadSharedTags(sharedTagsKey('alice', 'e'), 'e', alice as never);
    await loadSharedTags(sharedTagsKey('bob', 'e'), 'e', bob as never);

    forgetRegisteredLogins('alice');
    document.dispatchEvent(new Event('visibilitychange'));

    expect(Object.keys(useSharedTagsStore.getState().entries)).toEqual(['bob|e']);
    expect(alice.getPrincipalTypes).toHaveBeenCalledTimes(1);
    expect(bob.getPrincipalTypes).toHaveBeenCalledTimes(2);
  });
});
