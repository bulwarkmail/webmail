import type { IJMAPClient } from '@/lib/jmap/client-interface';
import {
  PREFERRED_IDENTITY_METADATA_KEY,
  preferredIdentityFromMetadata,
  preferredIdentityMetadataValue,
} from '@/lib/identity-preference';
import { debug } from '@/lib/debug';
import { onBeforeSignOut } from '@/lib/sign-out-cleanup';
import { useIdentityStore } from '@/stores/identity-store';
import { useSettingsStore } from '@/stores/settings-store';
import { withUnstampedWrites } from '@/stores/settings-sync';

/**
 * The chosen default sender identity: its source of truth on the mail server
 * is the account's private Inbox metadata (lib/identity-preference). This
 * browser keeps a copy only while signed in (settings store's
 * `preferredIdentityIds`, used by the addresses settings and /api/settings),
 * and drops it when the account signs out (#2691).
 */

export type StoredPreferredIdentity =
  /** The server keeps private metadata for the account; `identityId` is null when it holds none. */
  | { supported: true; identityId: string | null }
  /** The server has no private metadata for Bulwark, or the read failed. */
  | { supported: false };

export function jmapAccountIdOf(client: IJMAPClient | null | undefined): string | null {
  if (!client || typeof client.getAccountId !== 'function') return null;
  try {
    return client.getAccountId() || null;
  } catch {
    return null;
  }
}

export function canUsePreferredIdentityMetadata(client: IJMAPClient | null | undefined, accountId: string | null): boolean {
  return !!client && !!accountId
    && typeof client.getBulwarkMetadata === 'function'
    && typeof client.updateBulwarkMetadata === 'function'
    && client.advertisesPrivateBulwarkMetadata?.(accountId) === true;
}

/** Reads the default sender the account's private metadata keeps. */
export async function readPreferredIdentityFromAccount(client: IJMAPClient | null | undefined, accountId: string | null): Promise<StoredPreferredIdentity> {
  if (!client || !accountId || !canUsePreferredIdentityMetadata(client, accountId)) return { supported: false };
  try {
    const entries = await client.getBulwarkMetadata!(accountId, { private: true });
    if (!entries) return { supported: false };
    return { supported: true, identityId: preferredIdentityFromMetadata(entries) };
  } catch (error) {
    debug.warn('jmap', 'Could not read the default sender identity from the account metadata:', error);
    return { supported: false };
  }
}

/** Keeps the default sender in the account's private metadata; null removes it. Best-effort. */
export async function writePreferredIdentityToAccount(client: IJMAPClient | null | undefined, accountId: string | null, identityId: string | null): Promise<boolean> {
  if (!client || !accountId || !canUsePreferredIdentityMetadata(client, accountId)) return false;
  try {
    await client.updateBulwarkMetadata!(
      accountId,
      [{ key: PREFERRED_IDENTITY_METADATA_KEY, value: preferredIdentityMetadataValue(identityId) }],
      { private: true },
    );
    return true;
  } catch (error) {
    debug.warn('jmap', 'Could not keep the default sender identity in the account metadata:', error);
    return false;
  }
}

// Writes still on their way: a sign-out waits for them, so a default chosen
// just before leaving reaches the account.
const pendingWrites = new Set<Promise<unknown>>();

/** Keeps the chosen default sender in the account of `client`, and in the browser's copy. */
export function rememberPreferredIdentity(client: IJMAPClient | null | undefined, accountId: string | null, identityId: string): Promise<boolean> {
  if (accountId) rememberPreferredIdentityLocally(accountId, identityId);
  const write = writePreferredIdentityToAccount(client, jmapAccountIdOf(client), identityId);
  pendingWrites.add(write);
  void write.finally(() => pendingWrites.delete(write));
  return write;
}

/** The browser's copy of the default sender while signed in; updateSetting keeps it with /api/settings. */
export function rememberPreferredIdentityLocally(accountId: string, identityId: string | null): void {
  const settings = useSettingsStore.getState();
  const current = settings.preferredIdentityIds;
  if (identityId === null) {
    if (!Object.hasOwn(current, accountId)) return;
    const next = { ...current };
    delete next[accountId];
    settings.updateSetting('preferredIdentityIds', next, { internal: true });
    return;
  }
  if (current[accountId] === identityId) return;
  settings.updateSetting('preferredIdentityIds', { ...current, [accountId]: identityId }, { internal: true });
}

/** Drops the browser's copy of an account's default sender, without pushing the removal anywhere. */
export function forgetPreferredIdentityOfAccount(accountId: string): void {
  const settings = useSettingsStore.getState();
  const hadEntry = Object.hasOwn(settings.preferredIdentityIds, accountId);
  const identity = useIdentityStore.getState();
  const ownsLocal = identity.preferredPrimaryAccountId === accountId;
  if (!hadEntry && !ownsLocal) return;
  withUnstampedWrites(() => {
    if (hadEntry) {
      const next = { ...settings.preferredIdentityIds };
      delete next[accountId];
      useSettingsStore.setState({ preferredIdentityIds: next });
    }
    if (ownsLocal) identity.setPreferredPrimary(null);
  });
}

/** Nothing of any signed-out account's default sender stays in this browser. */
export function forgetAllPreferredIdentities(): void {
  const settings = useSettingsStore.getState();
  const identity = useIdentityStore.getState();
  const hadEntries = Object.keys(settings.preferredIdentityIds).length > 0;
  const hadLocal = identity.preferredPrimaryId !== null || identity.preferredPrimaryAccountId !== null;
  if (!hadEntries && !hadLocal) return;
  withUnstampedWrites(() => {
    if (hadEntries) useSettingsStore.setState({ preferredIdentityIds: {} });
    if (hadLocal) identity.setPreferredPrimary(null);
  });
}

// A default picked just before signing out still goes to the account first.
onBeforeSignOut(async () => {
  if (pendingWrites.size > 0) await Promise.allSettled([...pendingWrites]);
});
