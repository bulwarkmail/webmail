import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { useIdentityStore } from '@/stores/identity-store';
import { useSettingsStore } from '@/stores/settings-store';
import { settingsLoadTurn } from '@/stores/settings-sync';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { getActiveClient, getClientByLocalAccountId } from '@/stores/client-registry';
import {
  jmapAccountIdOf,
  readPreferredIdentityFromAccount,
  rememberPreferredIdentityLocally,
  writePreferredIdentityToAccount,
} from '@/stores/identity-preference';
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
  /** The browser-local default sender belongs to another account, or its identity is gone, and goes. */
  dropLocalPreferred: boolean;
  /** The per-account default from the browser's copy that was put first. */
  storedPreferred?: { identityId: string; accountId: string };
  /** A cached default whose identity is gone from the server: drop the cached choice too. */
  dropStoredPreferred?: { identityId: string; accountId: string };
}

/** Drops a cached default that no longer names an identity the server has. */
function dropStalePreferredIdentity(accountId: string, identityId: string): void {
  if (useSettingsStore.getState().preferredIdentityIds[accountId] === identityId) {
    rememberPreferredIdentityLocally(accountId, null);
  }
  const idStore = useIdentityStore.getState();
  if (idStore.preferredPrimaryId === identityId
    && (idStore.preferredPrimaryAccountId === accountId || idStore.preferredPrimaryAccountId === null)) {
    idStore.setPreferredPrimary(null);
  }
}

/**
 * The account's identities in the order the composer offers them, without
 * touching the identity store: a sign-in that replaces another account works
 * out its name from them before that account's state is set aside.
 */
export function orderIdentities(rawIdentities: Identity[], username: string, accountId?: string): OrderedIdentities {
  // The chosen default sender identity lives in the account's private
  // metadata (stores/identity-preference). While signed in this browser keeps
  // a copy in the settings store (`preferredIdentityIds`, keyed by
  // AccountEntry.id) so the list is ordered before the metadata answers; the
  // local fallback from before #507 still covers a value kept until it is
  // migrated.
  const login = username.trim().toLowerCase();
  const storedPreferred = accountId ? useSettingsStore.getState().preferredIdentityIds[accountId] ?? null : null;
  let preferredPrimaryId = storedPreferred;
  let dropLocalPreferred = false;
  let dropStoredPreferred: OrderedIdentities['dropStoredPreferred'];
  if (!preferredPrimaryId) {
    preferredPrimaryId = useIdentityStore.getState().preferredPrimaryId;
    dropLocalPreferred = !!preferredPrimaryId && !localPreferredIdentityBelongsTo((a) => a.id === accountId || a.username.trim().toLowerCase() === login);
    if (dropLocalPreferred) preferredPrimaryId = null;
  }

  const identities = sortIdentities(rawIdentities, username);

  // If a preferred primary is set, move it to the front; one the server no
  // longer has is dropped instead of staying behind.
  let storedApplied: OrderedIdentities['storedPreferred'];
  if (preferredPrimaryId) {
    const idx = identities.findIndex((id) => id.id === preferredPrimaryId);
    if (idx > 0) {
      const [preferred] = identities.splice(idx, 1);
      identities.unshift(preferred);
    }
    if (idx >= 0 && storedPreferred && accountId) {
      storedApplied = { identityId: storedPreferred, accountId };
    } else if (idx < 0 && identities.length > 0) {
      if (storedPreferred && accountId) dropStoredPreferred = { identityId: storedPreferred, accountId };
      else dropLocalPreferred = true;
    }
  }

  return {
    identities,
    primaryIdentity: identities[0] ?? null,
    dropLocalPreferred,
    ...(storedApplied ? { storedPreferred: storedApplied } : {}),
    ...(dropStoredPreferred ? { dropStoredPreferred } : {}),
  };
}

/** Put ordered identities into the identity store, the composer's source. */
export function storeIdentities({ identities, primaryIdentity, dropLocalPreferred, storedPreferred, dropStoredPreferred }: OrderedIdentities): { identities: Identity[]; primaryIdentity: Identity | null } {
  if (dropLocalPreferred) useIdentityStore.getState().setPreferredPrimary(null);
  if (dropStoredPreferred) dropStalePreferredIdentity(dropStoredPreferred.accountId, dropStoredPreferred.identityId);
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
  client?: IJMAPClient | null,
): Promise<boolean> {
  // By the time an answer is here another account may be on screen, whose own
  // resume loads and syncs its settings.
  const isActive = () => useAccountStore.getState().activeAccountId === account.id;
  const accountClient = () => client
    ?? getClientByLocalAccountId(account.id)
    ?? (useAccountStore.getState().activeAccountId === account.id ? getActiveClient() : null);
  // The browser's cached copy of the default sender identity (#507) is applied
  // straight away; the account's private metadata is read after and wins when
  // it differs (#2691).
  const applyStored = () => {
    const run = () => { if (isActive()) applyPreferredIdentity(set, account.id); };
    if (identitiesLoaded) void identitiesLoaded.then(run);
    else run();
  };
  const reconcile = () => {
    if (!isActive()) return;
    void reconcilePreferredIdentity(set, account, accountClient(), identitiesLoaded);
  };
  return fetchConfig().then(config => {
    if (!isActive()) return false;
    if (!config.settingsSyncEnabled) {
      useSettingsStore.getState().settleWithoutServerLoad?.(account.id, 'none');
      applyStored();
      // Lite and sync-off installs have no /api/settings: the mail server's
      // private metadata still carries the choice.
      reconcile();
      return false;
    }
    const load = useSettingsStore.getState().loadFromServer(account.username, account.serverUrl);
    const turn = settingsLoadTurn();
    return load.finally(() => {
      if (turn !== settingsLoadTurn() || !isActive()) return;
      useSettingsStore.getState().enableSync(account.username, account.serverUrl);
      applyStored();
      reconcile();
    });
  }).catch(() => {
    if (isActive()) {
      useSettingsStore.getState().settleWithoutServerLoad?.(account.id, 'failed');
      reconcile();
    }
    return false;
  });
}

const reconcileTurns = new Map<string, number>();

/**
 * Brings this browser's default sender identity in line with the account's
 * private Inbox metadata. The metadata is the source of truth: an identity
 * chosen in another browser wins, an older browser copy is migrated into the
 * metadata, and a stored default whose identity was deleted on the server is
 * dropped from the identity store and from both copies.
 */
export async function reconcilePreferredIdentity(
  set: AuthSet,
  account: Pick<AccountEntry, 'id' | 'username' | 'serverUrl'>,
  client?: IJMAPClient | null,
  identitiesLoaded?: Promise<void>,
): Promise<void> {
  const turn = (reconcileTurns.get(account.id) ?? 0) + 1;
  reconcileTurns.set(account.id, turn);
  const isCurrent = () => useAccountStore.getState().activeAccountId === account.id && reconcileTurns.get(account.id) === turn;
  if (identitiesLoaded) {
    try { await identitiesLoaded; } catch { /* identities could not be loaded */ }
  }
  if (!isCurrent()) return;

  const jmapAccountId = jmapAccountIdOf(client);
  const stored = client && jmapAccountId
    ? await readPreferredIdentityFromAccount(client, jmapAccountId)
    : { supported: false as const };
  if (!isCurrent()) return;

  const resetOrder = () => {
    const idStore = useIdentityStore.getState();
    const ids = sortIdentities(idStore.identities, account.username);
    idStore.setIdentities(ids);
    set({ identities: ids, primaryIdentity: ids[0] ?? null });
    syncAccountEmail(account.id, ids[0]);
  };
  const dropLocal = (identityId: string) => {
    dropStalePreferredIdentity(account.id, identityId);
    if (useSettingsStore.getState().preferredIdentityIds[account.id]) {
      rememberPreferredIdentityLocally(account.id, null);
    }
    const idStore = useIdentityStore.getState();
    if (idStore.preferredPrimaryAccountId === account.id) idStore.setPreferredPrimary(null);
    resetOrder();
  };
  const applyKnown = () => {
    if (useIdentityStore.getState().identities.length === 0) return;
    applyPreferredIdentity(set, account.id);
  };

  if (stored.supported && stored.identityId) {
    const identities = useIdentityStore.getState().identities;
    if (identities.length > 0 && !identities.some((identity) => identity.id === stored.identityId)) {
      // The account's stored default sender was deleted on the server (#2691).
      dropLocal(stored.identityId);
      if (client && jmapAccountId) await writePreferredIdentityToAccount(client, jmapAccountId, null);
      return;
    }
    if (useSettingsStore.getState().preferredIdentityIds[account.id] !== stored.identityId) {
      rememberPreferredIdentityLocally(account.id, stored.identityId);
    }
    applyKnown();
    return;
  }

  // No entry in the account's metadata (yet): keep a copy from /api/settings
  // or from before the metadata existed, and put it into the metadata.
  const currentSettingsId = useSettingsStore.getState().preferredIdentityIds[account.id] ?? null;
  const identities = useIdentityStore.getState().identities;
  if (currentSettingsId) {
    if (identities.length > 0 && !identities.some((identity) => identity.id === currentSettingsId)) {
      dropLocal(currentSettingsId);
      return;
    }
    if (stored.supported && client && jmapAccountId) {
      await writePreferredIdentityToAccount(client, jmapAccountId, currentSettingsId);
    }
    applyKnown();
    return;
  }

  if (identities.length > 0) {
    // One-time migration of the pre-#507 browser-local default.
    applyPreferredIdentity(set, account.id);
    const migrated = useSettingsStore.getState().preferredIdentityIds[account.id] ?? null;
    if (migrated) {
      if (useIdentityStore.getState().identities.some((identity) => identity.id === migrated)) {
        if (stored.supported && client && jmapAccountId) {
          await writePreferredIdentityToAccount(client, jmapAccountId, migrated);
        }
      } else {
        dropLocal(migrated);
      }
    }
  }
}

/**
 * Re-apply the per-account default sender identity once synced settings (or
 * the account's private metadata) are available (issues #507, #2691). This
 * browser's copy lives in the settings store (`preferredIdentityIds`, keyed by
 * AccountEntry.id). It reorders the account's identities so the preferred one
 * is primary - the composer defaults its `From` to identities[0]. No-op when
 * nothing is configured for the account, and drops a choice whose identity is
 * no longer among the account's identities.
 *
 * Also performs the one-time migration of the pre-#507 browser-local default
 * (identity-storage) into the per-account map, keyed by accountId.
 */
export function applyPreferredIdentity(set: AuthSet, targetId: string): void {
  const idStore = useIdentityStore.getState();
  // Only touch the live identity store when it currently holds this account's
  // identities (true for the active account). Switching snapshots/restores the
  // ordering per account, so a background account's order is restored later.
  // The local fallback below also belongs to the active account, so gate first.
  if (useAccountStore.getState().activeAccountId !== targetId) return;

  let preferred = useSettingsStore.getState().preferredIdentityIds[targetId] ?? null;
  if (!preferred) {
    const legacy = idStore.preferredPrimaryId;
    // Only the account the local value was chosen for: another account's
    // id names some other identity here, often an alias (#1644).
    if (legacy && localPreferredIdentityBelongsTo((a) => a.id === targetId)) preferred = legacy;
  }
  if (!preferred) return;

  const ids = [...idStore.identities];
  // Identities still loading: the ordering path applies the stored choice when they arrive.
  if (ids.length === 0) return;
  const idx = ids.findIndex((i) => i.id === preferred);
  if (idx < 0) {
    // The default sender was deleted on the server: drop the stale default.
    dropStalePreferredIdentity(targetId, preferred);
    return;
  }

  // A browser-local default from before #507 becomes the account's choice now
  // that it is known to name a real identity.
  if (!useSettingsStore.getState().preferredIdentityIds[targetId]) {
    rememberPreferredIdentityLocally(targetId, preferred);
  }
  idStore.setPreferredPrimary(preferred, targetId);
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
