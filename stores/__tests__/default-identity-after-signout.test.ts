import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Identity } from '@/lib/jmap/types';
import { PREFERRED_IDENTITY_METADATA_KEY } from '@/lib/identity-preference';

// Lite and installs with settings sync off never load /api/settings: the
// chosen default sender identity lives in the account's private Inbox
// metadata, and the browser only holds a copy while signed in.
const config = vi.hoisted(() => ({ settingsSyncEnabled: false }));
vi.mock('@/hooks/use-config', () => ({
  fetchConfig: async () => config,
  getCachedConfig: () => config,
}));

import { useAccountStore } from '../account-store';
import { useAuthStore } from '../auth-store';
import { applyPreferredIdentity, loadIdentities, reconcilePreferredIdentity, resumeSettingsSync } from '../auth/identities';
import { useIdentityStore } from '../identity-store';
import { useSettingsStore } from '../settings-store';
import {
  forgetAllPreferredIdentities,
  forgetPreferredIdentityOfAccount,
  rememberPreferredIdentity,
} from '../identity-preference';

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

/** A mail account with Bulwark's private Inbox metadata (Stalwart's rules not modelled beyond the key). */
function accountMetadata(initial: Record<string, unknown> = {}) {
  const entries = structuredClone(initial);
  const writes: Array<{ key: string; value: unknown; options?: unknown }> = [];
  const client = {
    getAccountId: () => 'jmap-account-1',
    advertisesPrivateBulwarkMetadata: () => true,
    getBulwarkMetadata: vi.fn(async () => structuredClone(entries)),
    updateBulwarkMetadata: vi.fn(async (_id: string, changes: Array<{ key: string; value: unknown }>, options?: unknown) => {
      for (const change of changes) {
        writes.push({ key: change.key, value: change.value, options });
        if (change.value === null) delete entries[change.key];
        else entries[change.key] = structuredClone(change.value);
      }
      return {};
    }),
  };
  return { client, entries, writes };
}

describe('the chosen default sender identity on the mail server (#2691)', () => {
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
      client: null,
    });
    useSettingsStore.setState({ preferredIdentityIds: {}, replyOnlyIdentities: {}, signatureSources: {} });
  });

  it('saves the default sender in the account private metadata', async () => {
    const { client, entries, writes } = accountMetadata();

    await rememberPreferredIdentity(client as never, ACCOUNT.id, 'id-3');

    expect(entries[PREFERRED_IDENTITY_METADATA_KEY]).toEqual({ id: 'id-3' });
    expect(writes).toEqual([{ key: PREFERRED_IDENTITY_METADATA_KEY, value: { id: 'id-3' }, options: { private: true } }]);
    expect(useSettingsStore.getState().preferredIdentityIds).toEqual({ [ACCOUNT.id]: 'id-3' });
  });

  it('reads it back on a fresh browser after sign-out and puts that identity first', async () => {
    const { client } = accountMetadata({ [PREFERRED_IDENTITY_METADATA_KEY]: { id: 'id-3' } });

    await resumeSettingsSync(useAuthStore.setState, ACCOUNT, undefined, client as never);

    expect(await vi.waitFor(() => useAuthStore.getState().primaryIdentity?.id)).toBe('id-3');
    expect(idsOf(useAuthStore.getState().identities)).toEqual(['id-3', 'id-1', 'id-2']);
    expect(useAuthStore.getState().primaryIdentity?.textSignature).toBe('Support');
    expect(useIdentityStore.getState().preferredPrimaryId).toBe('id-3');
    expect(useIdentityStore.getState().preferredPrimaryAccountId).toBe(ACCOUNT.id);
    expect(useSettingsStore.getState().preferredIdentityIds).toEqual({ [ACCOUNT.id]: 'id-3' });
  });

  it('applies the metadata choice after local identity loading when identities arrive later', async () => {
    const { client } = accountMetadata({ [PREFERRED_IDENTITY_METADATA_KEY]: { id: 'id-3' } });
    useIdentityStore.setState({ identities: [], preferredPrimaryId: null, preferredPrimaryAccountId: null });
    let loaded!: () => void;
    const waiting = new Promise<void>((resolve) => { loaded = resolve; });
    const identitiesLoaded = waiting.then(() => {
      useIdentityStore.setState({ identities: [...IDS], preferredPrimaryId: null, preferredPrimaryAccountId: null });
      useAuthStore.setState({ identities: [...IDS], primaryIdentity: IDS[0] });
    });

    const reconciling = reconcilePreferredIdentity(useAuthStore.setState, ACCOUNT, client as never, identitiesLoaded);
    loaded();
    await reconciling;

    expect(useAuthStore.getState().primaryIdentity?.id).toBe('id-3');
    expect(useIdentityStore.getState().preferredPrimaryId).toBe('id-3');
  });

  it('removes the browser copy when an account signs out', () => {
    useSettingsStore.setState({ preferredIdentityIds: { [ACCOUNT.id]: 'id-3', [OTHER.id]: 'id-2' } });
    useIdentityStore.setState({ preferredPrimaryId: 'id-3', preferredPrimaryAccountId: ACCOUNT.id });

    forgetPreferredIdentityOfAccount(ACCOUNT.id);

    expect(useSettingsStore.getState().preferredIdentityIds).toEqual({ [OTHER.id]: 'id-2' });
    expect(useIdentityStore.getState().preferredPrimaryId).toBeNull();
    expect(useIdentityStore.getState().preferredPrimaryAccountId).toBeNull();

    forgetAllPreferredIdentities();
    expect(useSettingsStore.getState().preferredIdentityIds).toEqual({});
  });

  it('drops a stored default whose sender was deleted on the server', async () => {
    const { client, entries, writes } = accountMetadata({ [PREFERRED_IDENTITY_METADATA_KEY]: { id: 'id-deleted' } });
    useSettingsStore.setState({ preferredIdentityIds: { [ACCOUNT.id]: 'id-deleted' } });
    useIdentityStore.setState({ identities: [...IDS], preferredPrimaryId: 'id-deleted', preferredPrimaryAccountId: ACCOUNT.id });

    await reconcilePreferredIdentity(useAuthStore.setState, ACCOUNT, client as never);

    expect(useIdentityStore.getState().preferredPrimaryId).toBeNull();
    expect(useIdentityStore.getState().preferredPrimaryAccountId).toBeNull();
    expect(useSettingsStore.getState().preferredIdentityIds).toEqual({});
    expect(entries[PREFERRED_IDENTITY_METADATA_KEY]).toBeUndefined();
    expect(writes).toContainEqual({
      key: PREFERRED_IDENTITY_METADATA_KEY,
      value: null,
      options: { private: true },
    });
  });

  it('drops a stale cached default when the identity list no longer has it', () => {
    useSettingsStore.setState({ preferredIdentityIds: { [ACCOUNT.id]: 'id-deleted' } });
    useIdentityStore.setState({ identities: [...IDS], preferredPrimaryId: 'id-deleted', preferredPrimaryAccountId: ACCOUNT.id });

    const loaded = loadIdentities(IDS, ACCOUNT.username, ACCOUNT.id);

    expect(idsOf(loaded.identities)).toEqual(['id-1', 'id-2', 'id-3']);
    expect(useIdentityStore.getState().preferredPrimaryId).toBeNull();
    expect(useSettingsStore.getState().preferredIdentityIds).toEqual({});
  });

  it('migrates the default from the synced settings copy into the account metadata', async () => {
    const { client, entries, writes } = accountMetadata();
    useSettingsStore.setState({ preferredIdentityIds: { [ACCOUNT.id]: 'id-2' } });

    await reconcilePreferredIdentity(useAuthStore.setState, ACCOUNT, client as never);

    expect(entries[PREFERRED_IDENTITY_METADATA_KEY]).toEqual({ id: 'id-2' });
    expect(writes).toContainEqual({
      key: PREFERRED_IDENTITY_METADATA_KEY,
      value: { id: 'id-2' },
      options: { private: true },
    });
    expect(useAuthStore.getState().primaryIdentity?.id).toBe('id-2');
  });

  it('prefers the account metadata over a stale browser copy from another session', async () => {
    const { client } = accountMetadata({ [PREFERRED_IDENTITY_METADATA_KEY]: { id: 'id-3' } });
    useSettingsStore.setState({ preferredIdentityIds: { [ACCOUNT.id]: 'id-2' } });

    await reconcilePreferredIdentity(useAuthStore.setState, ACCOUNT, client as never);

    expect(useAuthStore.getState().primaryIdentity?.id).toBe('id-3');
    expect(useSettingsStore.getState().preferredIdentityIds).toEqual({ [ACCOUNT.id]: 'id-3' });
  });

  it('does not apply another account\'s stored default', async () => {
    useSettingsStore.setState({ preferredIdentityIds: { [OTHER.id]: 'id-3' } });

    const loaded = loadIdentities(IDS, ACCOUNT.username, ACCOUNT.id);

    expect(idsOf(loaded.identities)).toEqual(['id-1', 'id-2', 'id-3']);
    expect(useIdentityStore.getState().preferredPrimaryId).toBeNull();
    await resumeSettingsSync(useAuthStore.setState, ACCOUNT, undefined, null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useAuthStore.getState().primaryIdentity?.id).toBe('id-1');
  });

  it('drops a stale browser-local fallback when it no longer names an identity', () => {
    useIdentityStore.setState({ identities: [...IDS], preferredPrimaryId: 'id-deleted', preferredPrimaryAccountId: ACCOUNT.id });

    applyPreferredIdentity(useAuthStore.setState, ACCOUNT.id);

    expect(useIdentityStore.getState().preferredPrimaryId).toBeNull();
    expect(useAuthStore.getState().identities.map((identity) => identity.id)).toEqual(['id-1', 'id-2', 'id-3']);
  });
});
