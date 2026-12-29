/**
 * Manages per-account state snapshots for fast switching without forcing
 * non-mail feature stores onto the boot bundle. Feature stores register
 * themselves with registerAccountStore when their modules load.
 */

import { emailStoreIfCreated } from '@/stores/email/store-handle';
import { accountSwitchState } from '@/stores/email/initial-state';
import { useIdentityStore } from '@/stores/identity-store';
import { clearContactPhotoCache } from '@/lib/contact-photo-cache';
import { forgetEmailPrefetches } from '@/lib/email-prefetch';
import { forgetFolderLists } from '@/lib/folder-list-cache';
import { bumpStoreEpoch } from '@/lib/store-epoch';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { mergedViewOf } from '@/lib/jmap/types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type StoreSnapshot = Record<string, any>;

export interface AccountStoreAdapter {
  /** Undefined when there is nothing worth keeping yet: `initFeature` loads it then. */
  snapshot?: () => StoreSnapshot | undefined;
  restore?: (snapshot: StoreSnapshot) => void;
  clear: () => void;
  forgetLogin?: (localAccountId: string) => void;
  initFeature?: (client: IJMAPClient, background: boolean) => void;
}

const registeredStores = new Map<string, AccountStoreAdapter>();

/** Registers a feature store for account switch snapshots, clears, and login eviction. */
export function registerAccountStore(key: string, adapter: AccountStoreAdapter): void {
  registeredStores.set(key, adapter);
}

export function getRegisteredAccountStore(key: string): AccountStoreAdapter | undefined {
  return registeredStores.get(key);
}

interface AccountSnapshot {
  email: StoreSnapshot;
  identity: StoreSnapshot;
  registered: Record<string, StoreSnapshot>;
}

const cache = new Map<string, AccountSnapshot>();

/** Capture current store states for the given account */
export function snapshotAccount(accountId: string): void {
  // The mail store exists once the mail view loaded it; before that there is no mail to keep.
  const emailState = emailStoreIfCreated()?.getState();
  const identityState = useIdentityStore.getState();

  const registered: Record<string, StoreSnapshot> = {};
  for (const [key, adapter] of registeredStores) {
    if (adapter.snapshot) {
      const saved = adapter.snapshot();
      if (saved) registered[key] = saved;
    }
  }

  // Copy the captured collections so the snapshot is decoupled from the live
  // store: a later in-place mutation must not retroactively corrupt an earlier snapshot.
  cache.set(accountId, {
    email: emailState ? {
      emails: [...emailState.emails],
      oldRows: emailState.oldRows && 'left',
      mailboxes: [...emailState.mailboxes],
      selectedEmail: emailState.selectedEmail,
      selectedMailbox: emailState.selectedMailbox,
      // Without its scope a merged view come back to loads nothing.
      ...mergedViewOf(emailState.selectedMailbox),
      searchQuery: emailState.searchQuery,
      quota: emailState.quota ? { ...emailState.quota } : emailState.quota,
      listOrder: emailState.listOrder,
      // A baseline is the open folder's, and doesn't hold for rows left of another one.
      emailListSync: emailState.oldRows ? null : emailState.emailListSync,
      mailboxSyncStates: { ...emailState.mailboxSyncStates },
      tagCounts: { ...emailState.tagCounts },
      totalEmails: emailState.totalEmails,
      hasMoreEmails: emailState.hasMoreEmails,
      threadEmailCounts: new Map(emailState.threadEmailCounts),
      draftThreads: new Map(emailState.draftThreads),
      scheduledTotal: emailState.scheduledTotal,
      scheduledTotalByAccount: { ...emailState.scheduledTotalByAccount },
      scheduledSubmissionByEmailId: new Map(emailState.scheduledSubmissionByEmailId),
      lastScheduledSubmissionIds: new Set(emailState.lastScheduledSubmissionIds),
    } : {},
    identity: {
      identities: [...identityState.identities],
      preferredPrimaryId: identityState.preferredPrimaryId,
      preferredPrimaryAccountId: identityState.preferredPrimaryAccountId,
    },
    registered,
  });
}

/**
 * Restore cached store states for the given account. Returns false if no cache exists.
 */
export function restoreAccount(accountId: string, client?: IJMAPClient | null): boolean {
  const snapshot = cache.get(accountId);
  if (!snapshot) return false;

  clearAllStores();

  emailStoreIfCreated()?.setState(snapshot.email);
  useIdentityStore.setState(snapshot.identity);
  for (const [key, adapter] of registeredStores) {
    const saved = snapshot.registered[key];
    if (saved && adapter.restore) {
      adapter.restore(saved);
    } else if (!saved && client && adapter.initFeature) {
      adapter.initFeature(client, true);
    }
  }

  return true;
}

/** Clear all stores (used before restoring a different account) */
export function clearAllStores(): void {
  bumpStoreEpoch();
  const emailStore = emailStoreIfCreated();
  emailStore?.getState().searchAbortController?.abort();
  emailStore?.setState(accountSwitchState());
  useIdentityStore.getState().clearIdentities();
  clearContactPhotoCache();
  for (const adapter of registeredStores.values()) {
    adapter.clear();
  }
}

/** Drop cached state belonging to an evicted/signed-out login in any loaded feature stores. */
export function forgetRegisteredLogins(localAccountId: string): void {
  for (const adapter of registeredStores.values()) {
    adapter.forgetLogin?.(localAccountId);
  }
}

/**
 * Drops what the mail list still shows of a login that was signed out while
 * another one stays active.
 */
export function forgetAccountRows(accountId: string, activeClient: IJMAPClient | null): void {
  const store = emailStoreIfCreated();
  if (!store) return;
  const state = store.getState();
  if (state.viewingAccountId === accountId) {
    const inbox = state.mailboxes.find((m) => m.role === 'inbox' && !m.isShared);
    state.selectAccountMailbox(null, inbox?.id ?? '');
    store.setState({ emails: [], oldRows: false });
    if (activeClient && inbox) void store.getState().fetchEmails(activeClient, inbox.id);
    return;
  }
  const gone = (email: { sourceClientAccountId?: string } | null) => email?.sourceClientAccountId === accountId;
  const goneKey = (key: string) => key.startsWith(`${accountId}/`);
  const openThreads = [...state.expandedThreadIds, ...state.threadEmailsCache.keys()];
  if (!state.emails.some(gone) && !gone(state.selectedEmail) && !openThreads.some(goneKey)) return;
  store.setState((s) => ({
    emails: s.emails.filter((email) => !gone(email)),
    selectedEmail: gone(s.selectedEmail) ? null : s.selectedEmail,
    selectedEmailKeys: new Set([...s.selectedEmailKeys].filter((key) => !goneKey(key))),
    expandedThreadIds: new Set([...s.expandedThreadIds].filter((key) => !goneKey(key))),
    threadEmailsCache: new Map([...s.threadEmailsCache].filter(([key]) => !goneKey(key))),
  }));
}

/** Evict cached state for one account */
export function evictAccount(accountId: string): void {
  cache.delete(accountId);
}

/** Evict all cached states */
export function evictAll(): void {
  cache.clear();
  forgetEmailPrefetches();
  forgetFolderLists();
}
