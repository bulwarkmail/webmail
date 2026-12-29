import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { useIdentityStore } from '@/stores/identity-store';
import { useSettingsStore } from '@/stores/settings-store';
import { settingsLoadTurn } from '@/stores/settings-sync';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { fetchPrincipalDisplayName } from '@/lib/stalwart/principal';
import { fetchConfig } from '@/hooks/use-config';
import type { Identity } from '@/lib/jmap/types';
import { sortIdentities } from '@/lib/identity-order';
import type { AuthState, AuthSet, AuthGet } from './types';

/** Sender identities: the identity store owns them, the auth store keeps a copy of the active account's. */

/**
 * Refresh the account registry's cached `displayName` from the server (#900).
 *
 * The name is captured once by `addAccount` (a no-op for an existing entry),
 * so without this an account keeps whatever name it had at first login
 * forever. The primary identity's name wins: it is what recipients see and
 * what Settings > Account edits. The Stalwart principal name is only the
 * fallback for an account without one.
 *
 * Best-effort and never throws: a failed lookup keeps the cached name.
 */
export async function syncAccountDisplayName(
  accountId: string,
  client: IJMAPClient,
  fallbackName?: string | null,
): Promise<void> {
  const account = useAccountStore.getState().getAccountById(accountId);
  if (!account) return;

  // The name people see on sent mail is the sending identity's, and that is
  // the one name Settings lets them change (settings-p2-2). Stalwart's
  // principal description ("Full name") is often an admin's note, so it only
  // names an account that has no identity name. A caller that doesn't know
  // the identities keeps the name the account already has.
  let name = fallbackName?.trim() || '';
  if (!name) {
    if (fallbackName === undefined && account.displayName) return;
    name = (await fetchPrincipalDisplayName(client, account.cookieSlot)) || '';
  }
  if (!name) return;

  // Re-read: the entry may have changed (or been removed) during the request.
  const current = useAccountStore.getState().getAccountById(accountId);
  if (!current || current.displayName === name) return;

  const updates: Partial<AccountEntry> = { displayName: name };
  // `label` is seeded from the same value and never edited separately, so
  // keep it in step unless it has diverged for some other reason.
  if (!current.label || current.label === current.displayName) {
    updates.label = name;
  }
  useAccountStore.getState().updateAccount(accountId, updates);
}

/**
 * Whether the browser-local default sender identity was chosen for the
 * account `owns` picks. Identity ids repeat across accounts, so another
 * account's "c" is any identity here (#1644). A value kept from before its
 * account was recorded counts only while one login is in the browser.
 */
function localPreferredIdentityBelongsTo(owns: (account: Pick<AccountEntry, 'id' | 'username'>) => boolean): boolean {
  const owner = useIdentityStore.getState().preferredPrimaryAccountId;
  const accounts = useAccountStore.getState().accounts;
  if (owner) {
    const entry = accounts.find((a) => a.id === owner);
    return owns(entry ?? { id: owner, username: '' });
  }
  return accounts.every(owns);
}

export interface OrderedIdentities {
  identities: Identity[];
  primaryIdentity: Identity | null;
  /** The browser-local default sender belongs to another account and goes. */
  dropLocalPreferred: boolean;
  /** The per-account default from the settings store that was put first. */
  storedPreferred?: { identityId: string; accountId: string };
}

/**
 * The account's identities in the order the composer offers them, without
 * touching the identity store: a sign-in that replaces another account works
 * out its name from them before that account's state is set aside.
 */
export function orderIdentities(rawIdentities: Identity[], username: string, accountId?: string): OrderedIdentities {
  // The chosen default sender identity is kept per account in the settings
  // store (`preferredIdentityIds`, keyed by AccountEntry.id). That store is
  // device preferences and stays in this browser across a sign-out, also in
  // Lite and with settings sync off, unlike the identity store's local
  // fallback which goes with identity-storage (#507, #2691). The fallback
  // still covers a value kept from before #507 (until it is migrated) and the
  // few loads where the account is not known yet.
  const login = username.trim().toLowerCase();
  const storedPreferred = accountId ? useSettingsStore.getState().preferredIdentityIds[accountId] ?? null : null;
  let preferredPrimaryId = storedPreferred;
  let dropLocalPreferred = false;
  if (!preferredPrimaryId) {
    preferredPrimaryId = useIdentityStore.getState().preferredPrimaryId;
    dropLocalPreferred = !!preferredPrimaryId && !localPreferredIdentityBelongsTo((a) => a.id === accountId || a.username.trim().toLowerCase() === login);
    if (dropLocalPreferred) preferredPrimaryId = null;
  }

  const identities = sortIdentities(rawIdentities, username);

  // If a preferred primary is set, move it to the front.
  let storedApplied: OrderedIdentities['storedPreferred'];
  if (preferredPrimaryId) {
    const idx = identities.findIndex((id) => id.id === preferredPrimaryId);
    if (idx > 0) {
      const [preferred] = identities.splice(idx, 1);
      identities.unshift(preferred);
    }
    if (idx >= 0 && storedPreferred && accountId) {
      storedApplied = { identityId: storedPreferred, accountId };
    }
  }

  return { identities, primaryIdentity: identities[0] ?? null, dropLocalPreferred, ...(storedApplied ? { storedPreferred: storedApplied } : {}) };
}

/** Put ordered identities into the identity store, the composer's source. */
export function storeIdentities({ identities, primaryIdentity, dropLocalPreferred, storedPreferred }: OrderedIdentities): { identities: Identity[]; primaryIdentity: Identity | null } {
  if (dropLocalPreferred) useIdentityStore.getState().setPreferredPrimary(null);
  // Make the stored per-account default this account's browser-local one too,
  // for the plugin API and loads that only know the login.
  if (storedPreferred) useIdentityStore.getState().setPreferredPrimary(storedPreferred.identityId, storedPreferred.accountId);
  useIdentityStore.getState().setIdentities(identities);
  return { identities, primaryIdentity };
}

export function loadIdentities(rawIdentities: Identity[], username: string, accountId?: string): { identities: Identity[]; primaryIdentity: Identity | null } {
  return storeIdentities(orderIdentities(rawIdentities, username, accountId));
}

/** The auth store's copy of the identities, read from the identity store that owns them. */
export function identityFields(): Pick<AuthState, 'identities' | 'primaryIdentity'> {
  const { identities } = useIdentityStore.getState();
  return { identities, primaryIdentity: identities[0] ?? null };
}

/**
 * Load the account's synced settings and turn syncing back on for it. Every
 * path that makes an account active after sync was switched off for the
 * previous one must run this, or later edits are never saved to the server.
 * Resolves to whether settings were read from the server.
 */
export function resumeSettingsSync(
  set: AuthSet,
  account: Pick<AccountEntry, 'id' | 'username' | 'serverUrl'>,
  /** Identities still loading alongside: the preferred one can only be applied to them once they are in. */
  identitiesLoaded?: Promise<void>,
): Promise<boolean> {
  // By the time an answer is here another account may be on screen, whose own
  // resume loads and syncs its settings.
  const isActive = () => useAccountStore.getState().activeAccountId === account.id;
  // The per-account default sender identity (#507) is applied once the
  // identities are in: after the server copy loads with sync on, or straight
  // from this browser's settings store when sync is off (Lite included, #2691).
  const applyStored = () => {
    if (identitiesLoaded) void identitiesLoaded.then(() => applyPreferredIdentity(set, account.id));
    else applyPreferredIdentity(set, account.id);
  };
  return fetchConfig().then(config => {
    if (!isActive()) return false;
    if (!config.settingsSyncEnabled) {
      useSettingsStore.getState().settleWithoutServerLoad?.(account.id, 'none');
      applyStored();
      return false;
    }
    const load = useSettingsStore.getState().loadFromServer(account.username, account.serverUrl);
    const turn = settingsLoadTurn();
    return load.finally(() => {
      if (turn !== settingsLoadTurn() || !isActive()) return;
      useSettingsStore.getState().enableSync(account.username, account.serverUrl);
      applyStored();
    });
  }).catch(() => {
    if (isActive()) useSettingsStore.getState().settleWithoutServerLoad?.(account.id, 'failed');
    return false;
  });
}

/**
 * Re-apply the per-account default sender identity once synced settings are
 * available (issue #507). The choice is stored server-side in the settings
 * store (`preferredIdentityIds`, keyed by AccountEntry.id), so it can only be
 * applied after `loadFromServer` resolves. It reorders the account's identities
 * so the preferred one is primary - the composer defaults its `From` to
 * identities[0]. No-op when nothing is configured for the account.
 *
 * Also performs the one-time migration of the pre-#507 browser-local default
 * (identity-storage) into the synced per-account map, keyed by accountId.
 */
export function applyPreferredIdentity(set: AuthSet, targetId: string): void {
  const idStore = useIdentityStore.getState();
  // Only touch the live identity store when it currently holds this account's
  // identities (true for the active account). Switching snapshots/restores the
  // ordering per account, so a background account's order is restored later.
  // The local fallback below also belongs to the active account, so gate first.
  if (useAccountStore.getState().activeAccountId !== targetId) return;

  let preferred = useSettingsStore.getState().preferredIdentityIds[targetId] ?? null;

  // One-time migration: before #507 the default lived only in the browser-local
  // identity-storage (never synced). If the synced map has no entry for this
  // account yet, adopt that local value and persist it (keyed by accountId) so
  // it follows the user across devices.
  if (!preferred) {
    const legacy = idStore.preferredPrimaryId;
    // Only the account the local value was chosen for: another account's
    // id names some other identity here, often an alias (#1644).
    if (legacy && localPreferredIdentityBelongsTo((a) => a.id === targetId)) {
      preferred = legacy;
      const current = useSettingsStore.getState().preferredIdentityIds;
      useSettingsStore.getState().updateSetting('preferredIdentityIds', { ...current, [targetId]: legacy }, { internal: true });
    }
  }
  if (!preferred) return;

  idStore.setPreferredPrimary(preferred, targetId);
  const ids = [...idStore.identities];
  const idx = ids.findIndex((i) => i.id === preferred);
  if (idx > 0) {
    const [p] = ids.splice(idx, 1);
    ids.unshift(p);
    idStore.setIdentities(ids);
  }
  set({ identities: ids, primaryIdentity: ids[0] ?? null });
  syncAccountEmail(targetId, ids[0]);
}

/**
 * The account switcher and the sidebar header show the account's address,
 * taken from its default identity at sign-in; it follows a new default
 * (#1644).
 */
function syncAccountEmail(accountId: string, primary: Identity | null | undefined): void {
  const email = primary?.email?.trim();
  if (!email) return;
  const entry = useAccountStore.getState().getAccountById(accountId);
  if (entry && entry.email !== email) useAccountStore.getState().updateAccount(accountId, { email });
}

export function identityActions(set: AuthSet, get: AuthGet): Pick<AuthState, 'syncIdentities' | 'refreshIdentities'> {
  return {
    syncIdentities: () => {
      const identityState = useIdentityStore.getState();
      const identities = identityState.identities;
      const primaryIdentity = identities[0] ?? null;
      set({ identities, primaryIdentity });

      const { activeAccountId, client } = get();
      if (activeAccountId && client) {
        void syncAccountDisplayName(activeAccountId, client, primaryIdentity?.name);
        syncAccountEmail(activeAccountId, primaryIdentity);
      }
    },

    refreshIdentities: async (options) => {
      const { client, username } = get();
      if (!client || !username) {
        if (options?.throwOnError) throw new Error('no active session');
        return;
      }
      try {
        const rawIdentities = await client.getIdentities();
        // Another account became active while the list loaded: these
        // addresses are not its own.
        if (get().client !== client) throw new Error('the account changed while the addresses loaded');
        const { identities, primaryIdentity } = loadIdentities(rawIdentities, username, get().activeAccountId ?? undefined);
        set({ identities, primaryIdentity });
      } catch (error) {
        // The background sync keeps quiet; a caller waiting for the list hears why it failed.
        if (options?.throwOnError) throw error;
      }
    },
  };
}
