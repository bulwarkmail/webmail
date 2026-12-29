import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Identity } from '@/lib/jmap/types';

// Lite and installs with settings sync off never load /api/settings.
const config = vi.hoisted(() => ({ settingsSyncEnabled: false }));
vi.mock('@/hooks/use-config', () => ({
  fetchConfig: async () => config,
  getCachedConfig: () => config,
}));

import { useAccountStore } from '../account-store';
import { useAuthStore } from '../auth-store';
import { loadIdentities, resumeSettingsSync } from '../auth/identities';
import { useIdentityStore } from '../identity-store';
import { useSettingsStore } from '../settings-store';

// #2691: the chosen default sender survives a reload while signed in through
// identity-storage, which a sign-out purges. The per-account choice in the
// settings store (kept with the other device preferences across sign-out) has
// to take over, also when settings sync is off (Lite).

const ACCOUNT = {
  id: 'alice@example.com@mail.example.com',
  label: 'Alice',
  displayName: 'Alice',
  email: 'alice@example.com',
  username: 'alice@example.com',
  serverUrl: 'https://mail.example.com',
};
const OTHER = { ...ACCOUNT, id: 'alice@example.com@other.example.com', serverUrl: 'https://other.example.com' };

const makeIdentity = (overrides: Partial<Identity> = {}): Identity => ({
  id: 'id-1',
  name: 'Alice',
  email: 'alice@example.com',
  mayDelete: true,
  ...overrides,
});

const IDS = [
  makeIdentity({ id: 'id-1', name: 'Alice', mayDelete: false }),
  makeIdentity({ id: 'id-2', name: 'Alice Sales', textSignature: 'Sales' }),
  makeIdentity({ id: 'id-3', name: 'Alice Support', textSignature: 'Support' }),
];
const idsOf = (identities: Identity[]) => identities.map((identity) => identity.id);

describe('the chosen default sender identity after signing out and back in (#2691)', () => {
  beforeEach(() => {
    config.settingsSyncEnabled = false;
    localStorage.clear();
    useAccountStore.setState({ accounts: [ACCOUNT] as never, activeAccountId: ACCOUNT.id, defaultAccountId: ACCOUNT.id });
    useIdentityStore.setState({ identities: [...IDS], preferredPrimaryId: null, preferredPrimaryAccountId: null });
    useAuthStore.setState({
      identities: [...IDS],
      primaryIdentity: IDS[0],
      activeAccountId: ACCOUNT.id,
      isAuthenticated: true,
      username: ACCOUNT.username,
    });
    useSettingsStore.setState({ preferredIdentityIds: {}, replyOnlyIdentities: {}, signatureSources: {} });
  });

  it('orders the stored default first even when the browser-local fallback was cleared by sign-out', () => {
    useSettingsStore.setState({ preferredIdentityIds: { [ACCOUNT.id]: 'id-3' } });
    // Sign-out removes identity-storage; settings-storage keeps the map.
    localStorage.removeItem('identity-storage');
    useIdentityStore.setState({ identities: [], preferredPrimaryId: null, preferredPrimaryAccountId: null });

    const loaded = loadIdentities(IDS, ACCOUNT.username, ACCOUNT.id);

    expect(idsOf(loaded.identities)).toEqual(['id-3', 'id-1', 'id-2']);
    expect(loaded.primaryIdentity?.id).toBe('id-3');
    expect(loaded.primaryIdentity?.textSignature).toBe('Support');
    expect(useIdentityStore.getState().preferredPrimaryId).toBe('id-3');
    expect(useIdentityStore.getState().preferredPrimaryAccountId).toBe(ACCOUNT.id);
  });

  it('re-applies the stored default on sign-in when settings sync is off (Lite)', async () => {
    useSettingsStore.setState({ preferredIdentityIds: { [ACCOUNT.id]: 'id-3' } });

    await resumeSettingsSync(useAuthStore.setState, ACCOUNT);

    expect(idsOf(useAuthStore.getState().identities)).toEqual(['id-3', 'id-1', 'id-2']);
    expect(useAuthStore.getState().primaryIdentity?.id).toBe('id-3');
    expect(useIdentityStore.getState().preferredPrimaryId).toBe('id-3');
    expect(useSettingsStore.getState().preferredIdentityIds).toEqual({ [ACCOUNT.id]: 'id-3' });
  });

  it('waits for identities still loading before applying the stored default', async () => {
    useSettingsStore.setState({ preferredIdentityIds: { [ACCOUNT.id]: 'id-2' } });
    useIdentityStore.setState({ identities: [...IDS], preferredPrimaryId: null, preferredPrimaryAccountId: null });
    let loaded!: () => void;
    const identitiesLoaded = new Promise<void>((resolve) => { loaded = resolve; });

    await resumeSettingsSync(useAuthStore.setState, ACCOUNT, identitiesLoaded);
    expect(useAuthStore.getState().primaryIdentity?.id).toBe('id-1');

    loaded();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(useAuthStore.getState().primaryIdentity?.id).toBe('id-2');
    expect(idsOf(useAuthStore.getState().identities)).toEqual(['id-2', 'id-1', 'id-3']);
  });

  it('migrates a pre-#507 browser-local default into the account map when sync is off', async () => {
    useIdentityStore.setState({
      identities: [IDS[0], IDS[1], IDS[2]],
      preferredPrimaryId: 'id-2',
      preferredPrimaryAccountId: ACCOUNT.id,
    });

    await resumeSettingsSync(useAuthStore.setState, ACCOUNT);

    expect(useSettingsStore.getState().preferredIdentityIds).toEqual({ [ACCOUNT.id]: 'id-2' });
    expect(idsOf(useAuthStore.getState().identities)).toEqual(['id-2', 'id-1', 'id-3']);
  });

  it('does not apply another account\'s stored default', async () => {
    useSettingsStore.setState({ preferredIdentityIds: { [OTHER.id]: 'id-3' } });

    const loaded = loadIdentities(IDS, ACCOUNT.username, ACCOUNT.id);

    expect(idsOf(loaded.identities)).toEqual(['id-1', 'id-2', 'id-3']);
    expect(useIdentityStore.getState().preferredPrimaryId).toBeNull();
    await resumeSettingsSync(useAuthStore.setState, ACCOUNT);
    expect(useAuthStore.getState().primaryIdentity?.id).toBe('id-1');
  });
});
