import type { StoreApi } from "zustand";
import type { Mailbox } from "@/lib/jmap/types";
import { mailFolderRefFromPath, resolveFolderRef } from "@/lib/deep-links";
import { sanitizeSortLevels } from "@/lib/message-list-order";
import { withoutHiddenFolders } from "@/lib/team-mailboxes/hidden-folders";
import { isAppLockOn } from "@/lib/app-lock/state";
import { useOfflineStore } from "@/lib/offline/state";
import { currentSearchScopeDefault } from "@/stores/email/search-helpers";
import type { EmailListSync, EmailStore } from "@/stores/email/types";

// ---------------------------------------------------------------------------
// Boot snapshot: persist the mailbox list and the first page of the current
// list so a returning visit paints rows the moment auth resolves, instead of
// waiting on the Mailbox/get + Email/query round trips. The live fetch still
// runs and replaces the snapshot in the background (mail-app passes
// { background: true } when the list is already populated).
// ---------------------------------------------------------------------------
const EMAIL_SNAPSHOT_KEY = 'email-snapshot';
// v2: unified / cross-account lists are no longer snapshotted (their rows carry
// per-account source stamps that a fresh boot ignores, so a colliding JMAP id
// opened the wrong account's mail - #847). Older snapshots are discarded.
// v3: the snapshot names its account and is only restored for that account.
const EMAIL_SNAPSHOT_VERSION = 3;
const EMAIL_SNAPSHOT_MAX_EMAILS = 50;

function isEmailListSync(value: unknown, mailboxId: string): value is EmailListSync {
  const sync = value as EmailListSync | null;
  return !!sync && typeof sync.state === 'string' && typeof sync.accountId === 'string' && sync.mailboxId === mailboxId;
}

/** The signed-in session persisted by auth-store, read without importing it. */
function persistedAuthState(): { isAuthenticated?: unknown; activeAccountId?: unknown } | null {
  try {
    const raw = window.localStorage.getItem('auth-storage');
    return raw ? JSON.parse(raw)?.state ?? null : null;
  } catch {
    return null;
  }
}

/** Restores the snapshot into `store` and keeps it written from there on. Browser only. */
export function bootEmailSnapshot(store: StoreApi<EmailStore>): void {
  // Restore at module load, before the first render reads the store - and only
  // when the last session ended authenticated, so a logged-out visitor never
  // sees cached mail, and for the account the snapshot was taken from.
  try {
    const auth = persistedAuthState();
    const authed = auth?.isAuthenticated === true;
    const raw = authed ? window.localStorage.getItem(EMAIL_SNAPSHOT_KEY) : null;
    if (raw) {
      const snap = JSON.parse(raw);
      if (
        snap?.v === EMAIL_SNAPSHOT_VERSION &&
        typeof snap.account === 'string' &&
        snap.account === auth?.activeAccountId &&
        Array.isArray(snap.mailboxes) &&
        snap.mailboxes.length > 0
      ) {
        const snapMailbox = typeof snap.selectedMailbox === 'string' ? snap.selectedMailbox : '';
        // A snapshot written by an older build may still list the team notes
        // folder; it never reaches the store.
        const snapMailboxes = withoutHiddenFolders(snap.mailboxes as Mailbox[]);
        // The snapshot holds the last plain folder open in any tab, which may
        // be Trash from a session that ended in a unified view. A folder link
        // opens the folder it names; everything else starts in the account's
        // own inbox. Rows cached for another folder are dropped, so the list
        // never shows one folder's mail and then swaps to the linked one.
        const ownInbox = snapMailboxes.find(m => m.role === 'inbox' && !m.isShared);
        const folderRef = mailFolderRefFromPath(window.location.pathname);
        const linked = folderRef ? resolveFolderRef(folderRef, snapMailboxes) : null;
        const selectedMailbox = linked && snapMailboxes.some(m => m.id === linked)
          ? linked
          : ownInbox?.id ?? snapMailbox;
        store.setState({
          mailboxes: snapMailboxes,
          selectedMailbox,
          searchMailboxId: currentSearchScopeDefault(snapMailboxes, selectedMailbox),
          ...(selectedMailbox === snapMailbox && Array.isArray(snap.emails) && snap.emails.length > 0
            ? {
                emails: snap.emails,
                totalEmails: typeof snap.totalEmails === 'number' ? snap.totalEmails : snap.emails.length,
                hasMoreEmails: !!snap.hasMoreEmails,
                // The order the rows were fetched in; the list is drawn sorted
                // by it, so without it an "unread first" page shows by date
                // until the live fetch lands and re-sorts it.
                ...(Array.isArray(snap.listOrder) ? { listOrder: sanitizeSortLevels(snap.listOrder) } : {}),
                // Without the baseline the live load re-reads the page and its
                // total: a saved total that doesn't cover the rows is wrong, and
                // a catch-up from the baseline would keep it, and "no more
                // mail" with it, across reloads (#1364).
                ...(isEmailListSync(snap.emailListSync, snapMailbox) && !(snap.totalEmails < snap.emails.length)
                  ? { emailListSync: snap.emailListSync }
                  : {}),
              }
            : {}),
        });
      }
    }
  } catch { /* corrupt snapshot - start empty */ }

  let snapshotTimer: ReturnType<typeof setTimeout> | null = null;
  store.subscribe((state, prev) => {
    if (
      state.emails === prev.emails &&
      state.mailboxes === prev.mailboxes &&
      state.selectedMailbox === prev.selectedMailbox
    ) {
      return;
    }
    // A reset (logout / store wipe) must drop the snapshot immediately - mail
    // data may not outlive the session in localStorage.
    if (state.mailboxes.length === 0 && state.emails.length === 0) {
      if (snapshotTimer) { clearTimeout(snapshotTimer); snapshotTimer = null; }
      try { window.localStorage.removeItem(EMAIL_SNAPSHOT_KEY); } catch { /* ignore */ }
      return;
    }
    if (snapshotTimer) clearTimeout(snapshotTimer);
    // Debounced trailing write: the store updates far too often to serialize
    // the list on every set().
    snapshotTimer = setTimeout(() => {
      snapshotTimer = null;
      const s = store.getState();
      if (s.mailboxes.length === 0) return;
      // Don't snapshot search results, keyword filters, the scheduled view, a
      // secondary account's view or a unified/cross-account list - the previous
      // plain listing stays in place for the next boot. A unified list mixes
      // accounts whose email ids collide; restored without its view flags it
      // would be read as the active account's mail. (#847)
      if (s.searchQuery || s.selectedKeyword || s.isScheduledView || s.viewingAccountId || s.isUnifiedView) return;
      const account = persistedAuthState()?.activeAccountId;
      if (typeof account !== 'string' || !account) return;
      // Its mail lives encrypted in the store, and not in plain localStorage too.
      if (useOfflineStore.getState().enabled.includes(account)) return;
      // Nor with an app lock, which must not leave subjects readable on disk.
      if (isAppLockOn()) return;
      try {
        window.localStorage.setItem(EMAIL_SNAPSHOT_KEY, JSON.stringify({
          v: EMAIL_SNAPSHOT_VERSION,
          account,
          mailboxes: s.mailboxes,
          selectedMailbox: s.selectedMailbox,
          emails: s.emails.slice(0, EMAIL_SNAPSHOT_MAX_EMAILS),
          totalEmails: s.totalEmails,
          hasMoreEmails: s.hasMoreEmails || s.emails.length > EMAIL_SNAPSHOT_MAX_EMAILS,
          listOrder: s.listOrder,
          emailListSync: s.emailListSync,
        }));
      } catch { /* storage quota - skip */ }
    }, 1000);
  });
}
