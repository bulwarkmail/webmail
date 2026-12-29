import type { StoreApi } from "zustand";
import type { Email, Mailbox } from "@/lib/jmap/types";
import { askerOf, mailOrigin, markReadFrom, originOf } from "@/lib/jmap/core/origin";
import { isInLinkAccount, isLinkInLogin, linkStartFolder, mailLinkFromLocation, messageLinkFolder, type MailDeepLink } from "@/lib/deep-links";
import { isFilterEmpty } from "@/lib/jmap/search-utils";
import { sanitizeSortLevels } from "@/lib/message-list-order";
import { withoutHiddenFolders } from "@/lib/team-mailboxes/hidden-folders";
import { isAppLockOn } from "@/lib/app-lock/state";
import { isPopoutWindow } from "@/lib/popout/window-role";
import { useOfflineStore } from "@/lib/offline/state";
import { useAuthStore } from "@/stores/auth-store";
import { currentSearchScopeDefault } from "@/stores/email/search-helpers";
import type { EmailListSync, EmailStore } from "@/stores/email/types";
import { persistedAuthState } from "@/lib/persisted-auth";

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
// v4: the hits of a search with filters only are left out. An older snapshot may
// hold them as the open folder's rows, with nothing to tell them apart by.
const EMAIL_SNAPSHOT_VERSION = 4;
const EMAIL_SNAPSHOT_MAX_EMAILS = 50;

function isEmailListSync(value: unknown, mailboxId: string): value is EmailListSync {
  const sync = value as EmailListSync | null;
  return !!sync && typeof sync.state === 'string' && typeof sync.accountId === 'string' && sync.mailboxId === mailboxId;
}

// The mail link the page was loaded on, read from the address once at module
// load: the router may rewrite the address before the store needs it. It
// stays until the page has applied or dropped it (settleStartMailLink).
let startLink: MailDeepLink | null | undefined;

function readStartLink(): MailDeepLink | null {
  try {
    return typeof window === 'undefined'
      ? null
      : mailLinkFromLocation(window.location.pathname, window.location.search);
  } catch {
    return null;
  }
}

/** The mail link the page was loaded on, while the page has not applied it yet. */
export function startMailLink(): MailDeepLink | null {
  if (startLink === undefined) startLink = readStartLink();
  return startLink;
}

/** The page has applied the link it was loaded on, or dropped it. */
export function settleStartMailLink(): void {
  startLink = null;
}

/**
 * The folder to show first for the link the page was loaded on, or null.
 * See `linkStartFolder`.
 */
export function startMailFolder(mailboxes: Mailbox[], activeLogin: string | null | undefined): string | null {
  return linkStartFolder(startMailLink(), mailboxes, activeLogin);
}

// The rows put back at this start and where, their login, and their account (undefined: the login's own).
let savedRows: { store: StoreApi<EmailStore>; login: string; account: string | undefined; emails: Email[] } | null = null;

/**
 * Settles where the rows put back at the start are from, once their login has a client. They
 * say it by what was kept of the login; those that couldn't, and copies of them, say it from
 * here on. Rows of another account than the client reads now (it moved to another server) keep
 * what they say, so nothing is done to them, and count as left of another folder: the whole
 * page is read again, and they go without it.
 */
export function settleSavedRows(): void {
  const { client, activeAccountId } = useAuthStore.getState();
  if (!savedRows || !client?.getServerUrl) return;
  const { store, login, account, emails } = savedRows;
  savedRows = null;
  if (login !== activeAccountId) return;
  const { server, own } = askerOf(client);
  const { emails: listed, selectedEmail } = store.getState();
  const said = originOf(emails[0]);
  if (said) {
    if (said !== mailOrigin(server, own, account ?? own) && listed.some((email) => originOf(email) === said)) {
      store.setState({ emailListSync: null, oldRows: 'left' });
    }
    return;
  }
  const ids = new Set(emails.map((email) => email.id));
  const copies = [...listed, selectedEmail].filter((email) => email && ids.has(email.id) && !email.sourceAccountId && !originOf(email));
  markReadFrom({ server, own }, account, [...emails, ...copies]);
}

/** Restores the snapshot into `store` and keeps it written from there on. Browser only. */
export function bootEmailSnapshot(store: StoreApi<EmailStore>): void {
  // Restore at module load, before the first render reads the store - and only
  // when the last session ended authenticated, so a logged-out visitor never
  // sees cached mail, and for the account the snapshot was taken from.
  startLink = readStartLink();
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
        // opens the folder it names. A message or conversation link opens the
        // snapshot's folder when it has rows and is in the link's account
        // (reloading an open message, the folder it was opened from), unless
        // the link names its folder, else the inbox of the link's account. Everything else starts in the
        // account's own inbox. Rows cached for another folder are dropped, so
        // the list never shows one folder's mail and then swaps to the linked
        // one.
        const ownInbox = snapMailboxes.find(m => m.role === 'inbox' && !m.isShared);
        const link = startMailLink();
        const savedFolder = snapMailboxes.find(m => m.id === snapMailbox);
        const keepsSavedFolder = (link?.kind === 'message' || link?.kind === 'thread')
          && isLinkInLogin(link, snap.account)
          && !messageLinkFolder(link, snapMailboxes)
          && !!savedFolder
          && isInLinkAccount(savedFolder, link.ownerAccountId)
          && Array.isArray(snap.emails) && snap.emails.length > 0;
        const linked = keepsSavedFolder ? snapMailbox : linkStartFolder(link, snapMailboxes, snap.account);
        const selectedMailbox = linked ?? ownInbox?.id ?? snapMailbox;
        // Without the folder nothing says whose the rows are.
        const emails = savedFolder && selectedMailbox === snapMailbox && Array.isArray(snap.emails) ? snap.emails as Email[] : [];
        if (emails.length > 0) {
          savedRows = { store, login: snap.account, account: savedFolder?.isShared ? savedFolder.accountId : undefined, emails };
          const own = snapMailboxes.find(m => !m.isShared)?.accountId;
          if (own && typeof auth?.serverUrl === 'string') markReadFrom({ server: auth.serverUrl, own }, savedRows.account, emails);
        }
        store.setState({
          mailboxes: snapMailboxes,
          selectedMailbox,
          searchMailboxId: currentSearchScopeDefault(snapMailboxes, selectedMailbox),
          ...(emails.length > 0
            ? {
                emails,
                totalEmails: typeof snap.totalEmails === 'number' ? snap.totalEmails : emails.length,
                hasMoreEmails: !!snap.hasMoreEmails,
                // The order the rows were fetched in; the list is drawn sorted
                // by it, so without it an "unread first" page shows by date
                // until the live fetch lands and re-sorts it.
                ...(Array.isArray(snap.listOrder) ? { listOrder: sanitizeSortLevels(snap.listOrder) } : {}),
                // Without the baseline the live load re-reads the page and its
                // total: a saved total that doesn't cover the rows is wrong, and
                // a catch-up from the baseline would keep it, and "no more
                // mail" with it, across reloads (#1364).
                ...(isEmailListSync(snap.emailListSync, snapMailbox) && !(snap.totalEmails < emails.length)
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
      // A pop-out's list is the one message it shows, not the folder's.
      if (isPopoutWindow()) return;
      // Don't snapshot search results, keyword filters, the scheduled view, a
      // secondary account's view or a unified/cross-account list - the previous
      // plain listing stays in place for the next boot. A unified list mixes
      // accounts whose email ids collide; restored without its view flags it
      // would be read as the active account's mail. (#847)
      if (s.searchQuery || !isFilterEmpty(s.searchFilters) || s.selectedKeyword || s.isScheduledView || s.viewingAccountId || s.isUnifiedView || s.oldRows) return;
      // The rows are this tab's login's. The next start opens the login the
      // last tab wrote, so rows of another one are of no use to it.
      const account = useAuthStore.getState().activeAccountId;
      if (!account || account !== persistedAuthState()?.activeAccountId) return;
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
