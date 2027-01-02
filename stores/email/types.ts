import type { Email, Identity, Mailbox, ScheduledEmail, SendEmailResult, UnifiedMailboxRole, CrossView } from "@/lib/jmap/types";
import type { StateChange } from "@/lib/jmap/core/protocol";
import type { HeldSendCounts } from "@/lib/held-send";
import type { IJMAPClient, RawSubmissionOptions } from "@/lib/jmap/client-interface";
import type { MessagePriority } from "@/lib/message-priority";
import type { ReplyAnswer } from "@/lib/outgoing/composer-send-options";
import type { HeldKeywords, SortLevel } from "@/lib/message-list-order";
import type { SearchFilters } from "@/lib/jmap/search-utils";
import type { ProvidedSearchResult } from "@/lib/plugin-search-results";
import type { StorageQuota } from "@/lib/quota";
import type { ForeverDelete, LeaveView } from "@/stores/email/deletes";
import type { UnreadSection } from "@/lib/unread-first";
import type { UnifiedAccountClient, UnifiedMailboxCounts } from "@/lib/unified-mailbox";

export type ScheduledSubmissionMetadata = {
  submissionId: string;
  sendAt: string;
  identityId: string;
  undoStatus: 'pending' | 'final' | 'canceled';
  /** Owning JMAP account when the submission lives in a shared account. */
  accountId?: string;
};

export type PendingUndoSend = {
  /** The sender picked a time, even if it is only seconds away. */
  scheduledByUser?: boolean;
  submissionId: string;
  emailId?: string;
  identityId?: string;
  sendAt: string;
  isSmime: boolean;
  /** Local account that owns the submission, when the message was sent from
   *  an identity belonging to a non-active account (#461). */
  localAccountId?: string;
  /** JMAP account holding the submission — the shared account when the message
   *  was sent from a shared identity (#874). Distinct from localAccountId,
   *  which selects *which login's client* to talk to. */
  submissionAccountId?: string;
  /** Sent's and Scheduled's counts before the send, shown during the Undo window (lib/held-send.ts). */
  countsBefore?: HeldSendCounts;
};

/** A message's folders and read state before an action moved it. */
export interface EmailRestorePoint {
  id: string;
  /** The server's own folder ids, not the list's `account:id` names. */
  mailboxIds: Record<string, boolean>;
  seen: boolean;
  /** The spam keywords as they were, for an action that changes them. */
  spam?: { $junk: boolean; $notjunk: boolean };
}

/** Restore points of one login and JMAP account, as the action reached them. */
export interface EmailRestoreBatch {
  client: IJMAPClient;
  accountId?: string;
  points: EmailRestorePoint[];
  messages?: Record<string, { key: string; subject?: string }>;
}

/**
 * A message a move took to another account (crossAccountMoveEmails): its old
 * id and account, and the copy's. Undo moves the copy back the same way and
 * puts it in the folders the restore point names.
 */
export interface CrossAccountMoveReceipt {
  /** The login (AccountEntry.id) and JMAP account the message left. */
  sourceLogin: string;
  sourceJmapAccountId: string;
  sourceEmailId: string;
  /** The login and JMAP account it is in now, and its id there. */
  destLogin: string;
  destJmapAccountId: string;
  destEmailId: string;
}

/** Enough of an email to key a selection by its owning account. */
type SelectableEmail = Pick<Email, 'id' | 'sourceClientAccountId' | 'sourceAccountId'>;

/**
 * Explicit messages for a batch action, instead of the list selection. A
 * filter rule applied to a folder reaches messages the list never loaded, so
 * they cannot be routed by the list's source stamps.
 */
export interface BatchActionTarget {
  emailIds: string[];
  /** The login client that reaches the messages. */
  client: IJMAPClient;
  /** JMAP account the messages belong to. */
  accountId?: string;
  /**
   * The messages themselves, when the caller has them: archiving files them
   * by date (archiveMode), and a tag change skips those already in the
   * wanted state. batchArchive and batchSetTag act on these only.
   */
  emails?: Email[];
  /**
   * The user pressed Archive for these, as on the app's own button, which
   * files into an Archive shared with others too. Rules and plugins acting
   * on their own are refused one.
   */
  userArchive?: boolean;
}

export interface EmailStore {
  emails: Email[];
  /**
   * The open folder's (tag's, view's) list isn't in: the rows are left from the one before, or
   * there are none (noList). 'loading': its first page is on its way, and the rows can't be used
   * (hasOldRows). 'left': nothing loads. Nothing builds on such a list or remembers it.
   */
  oldRows: false | 'left' | 'loading';
  mailboxes: Mailbox[];
  /**
   * Mailbox caches keyed by accountId. Populated for every connected account
   * when the Pro shell is active so the sidebar can render per-account groups
   * Thunderbird-style. The active account's mailboxes still live in
   * `mailboxes` for back-compat with the single-account view.
   */
  accountMailboxes: Record<string, Mailbox[]>;
  /**
   * The shared (group/delegated) mailboxes each login can reach, keyed by
   * login. Kept apart from `accountMailboxes`, which holds a login's own
   * folders only, so nothing that looks up a role there picks a shared one.
   * Only the Pro sidebar reads it, to list them under each login (#1486).
   */
  accountSharedMailboxes: Record<string, Mailbox[]>;
  /**
   * When set, the mail view is reading from this account instead of the
   * global active one. `null` means "use the global active account" - i.e.
   * the standard single-account behavior. Selecting a folder under a
   * non-active account in the Pro sidebar updates this without changing
   * `useAuthStore.activeAccountId`.
   */
  viewingAccountId: string | null;
  selectedEmail: Email | null;
  selectedMailbox: string;
  isLoading: boolean;
  isLoadingEmail: boolean; // Track when a full email is being fetched
  isLoadingMore: boolean; // Track when loading more emails (pagination)
  error: string | null;
  listError: string | null;
  searchQuery: string;
  quota: StorageQuota | null;
  processingReadStatus: Set<string>; // Track emails being marked as read/unread
  selectedEmailKeys: Set<string>; // Track selected emails for batch operations
  // Emails (by emailKeyFor) the user just read (unread view) or unstarred (starred view) that
  // should stay visible in that self-filtering cross view until it is re-opened,
  // instead of vanishing on the next push refresh. In a folder sorted on a
  // keyword (#718): the open conversation's rows and the held ones (listHold),
  // kept although a read/star/tag change moved them past the loaded part of
  // the server order. Cleared on navigation.
  retainedInViewIds: Set<string>;
  hasMoreEmails: boolean; // Track if more emails are available to load
  totalEmails: number; // Total number of emails in the current mailbox/query
  // The configured message-list order the current folder view was fetched
  // with (#718); empty for chronological. Thread grouping mirrors it.
  listOrder: SortLevel[];
  // Whether the list keeps the server's order for listOrder's sender and
  // subject levels: a folder of an account whose server collates them itself
  // (Stalwart 1.0, see JMAPClient.keepsServerTextOrder). Otherwise thread
  // grouping re-sorts them on the client, as the fetch did per page.
  listKeepsServerTextOrder: boolean;
  // The list row opened last and the keywords its messages had then. Its
  // messages sort by those, so reading one in an "unread first" list leaves
  // the row where it was clicked; opening another row releases it. Cleared
  // on navigation.
  listHold: ListHold | null;
  isPushConnected: boolean; // Track if push notifications are connected
  // Delta sync (RFC 8620 §5.2). The Email collection state the plain
  // single-folder list (`emails`) was last synced at, with the folder it was
  // loaded for; null whenever the list holds anything else (search, tag,
  // category tab, unified/cross view). A push is then resolved with
  // Email/changes against this state instead of re-querying the first page.
  emailListSync: EmailListSync | null;
  // Mountain View's "Unread first" inbox (lib/unread-first.ts): which rows of
  // `emails` are the Unread section's. Null in every other view.
  unreadSection: UnreadSection | null;
  // Mailbox collection state per JMAP account the sidebar list was last
  // synced at, so a Mailbox push can be resolved with Mailbox/changes.
  mailboxSyncStates: Record<string, string>;
  newEmailNotification: Email | null; // New email notification for toast

  // Thread expansion state
  // Thread state is keyed by the account-scoped thread key (threadKeyFor), not
  // the bare JMAP id: in aggregate views the same id names unrelated threads
  // in different accounts. Same for threadEmailCounts below.
  expandedThreadIds: Set<string>;
  threadEmailsCache: Map<string, Email[]>;
  isLoadingThread: string | null;
  // Full thread email counts (from Thread/get across all folders)
  threadEmailCounts: Map<string, number>;
  /**
   * The account's drafts and the conversations they are in (draft id ->
   * bare thread id), read with the folder's page and kept up by its
   * Email/changes: rows of those conversations show "Draft" (#1798). Empty
   * in the views that are not one folder's list.
   */
  draftThreads: Map<string, string>;

  // Keyword/tag filter
  selectedKeyword: string | null;
  /**
   * A tag picked from a group account's shared tags in the sidebar: the tag
   * view lists that JMAP account (of the active login) only. Null: every
   * account the login reaches (#1038).
   */
  selectedKeywordAccountId: string | null;
  tagCounts: Record<string, { total: number; unread: number }>;

  // Advanced search state
  searchFilters: SearchFilters;
  // Folder the search is scoped to; "" means all folders. Deliberately kept
  // separate from selectedMailbox so that opening the search panel inside a
  // folder does not silently narrow the search to it, and so an explicit
  // choice survives navigating the mail list (#788).
  searchMailboxId: string;
  // Set when a folder's unread count scoped the search to that folder: the
  // scope then moves with the open folder, the way the search itself does
  // (#553). A scope picked in the dropdown or a filter reset clears it.
  searchScopeFollowsFolder: boolean;
  isAdvancedSearchOpen: boolean;
  searchAbortController: AbortController | null;
  /** Plugins' results from elsewhere for the search running (onProvideSearchResults), drawn above its list. */
  externalSearchResults: ProvidedSearchResult[];
  /** The plugins asked for the search running that have not answered yet, so the block can say more is coming. */
  externalSearchPending: string[];

  // Unified mailbox state
  // Bumped by any action that changes which mailbox/keyword/unified view is
  // active. fetchUnifiedEmails/fetchCrossView capture it before their async
  // fetch and check it on return, so a late-resolving fetch from a view the
  // user already navigated away from can't stomp the newer view's state (#1102).
  // Callers that await before starting one of those fetches check it with
  // captureViewToken().
  viewToken: number;
  isUnifiedView: boolean;
  unifiedRole: UnifiedMailboxRole | null;
  // Cross-account view ('unread' | 'starred' | 'all') when active; null for the
  // per-role unified views. Mutually exclusive with unifiedRole; both run under
  // isUnifiedView.
  crossView: CrossView | null;
  unifiedErrors: Map<string, string>; // see UnifiedFetchResult.errors
  // Unified-section sidebar badges. These are NOT an independent source of
  // truth: they are a pure projection of the live per-account mailbox lists
  // (`mailboxes` + `accountMailboxes`) over the last-known unified scope
  // (`unifiedScope`). Recomputed automatically whenever those lists change (see
  // the store subscription below), so optimistic delete/move/markRead patches and
  // push-driven mailbox refreshes flow into the badges without a server round
  // trip. (#281 follow-up: single source of truth for unified counters.)
  unifiedCounts: UnifiedMailboxCounts[];
  // Unread total across the cross-view included folders (badge for unread/all).
  crossUnreadCount: number;
  // The account/folder structure (which accounts, role mailboxes, cross-include
  // selection) that the unified badges are projected over. Set by
  // refreshUnifiedCounts/refreshCrossCounts from the freshly-built
  // UnifiedAccountClient[]. The COUNTER values it carries are ignored at
  // projection time - live counters are read from `mailboxes`/`accountMailboxes`
  // instead - so a stale snapshot here only affects structure, never numbers.
  unifiedScope: UnifiedAccountClient[];

  // Scheduled send state
  scheduledEmails: ScheduledEmail[];
  /** By login, account and email id (scheduledEmailKey). */
  scheduledSubmissionByEmailId: Map<string, ScheduledSubmissionMetadata>;
  scheduledTotal: number;
  scheduledHasMore: boolean;
  scheduledNextPosition: number;
  /** Pending scheduled-send counts per JMAP account (server-side, all pages). */
  scheduledTotalByAccount: Record<string, number>;
  isLoadingScheduled: boolean;
  isScheduledView: boolean;
  /**
   * When set, the scheduled view is narrowed to one JMAP account — the shared
   * account whose "Scheduled" row was clicked. null = the combined view.
   */
  scheduledAccountScope: string | null;
  pendingUndoSend: PendingUndoSend | null;
  /** The sends the last Scheduled refresh got from the server (undoHoldKey), Undo holds included. */
  lastScheduledSubmissionIds: ReadonlySet<string>;
  /**
   * Sends in their Undo time, from this window or a pop-out, by login, account and submission id (undoHoldKey):
   * when the server lets each go. They aren't scheduled mail, so Scheduled
   * neither counts nor lists them (compose-p3-9).
   */
  undoHolds: ReadonlyMap<string, number>;
  /** A send in its Undo time: kept out of Scheduled, which is asked again once it went. */
  noteUndoHold: (client: IJMAPClient, submissionId: string, sendAt: string, accountId?: string) => void;

  setViewingAccount: (accountId: string | null) => void;
  /**
   * Atomic version of (setViewingAccount + selectMailbox). Pass `null` for
   * the active account; pass an accountId to view a non-active account's
   * folder without changing the global active account.
   */
  selectAccountMailbox: (accountId: string | null, mailboxId: string) => void;
  /**
   * Fetch mailboxes via the supplied client and store them under
   * `accountMailboxes[accountId]`. Used by the Pro shell to populate the
   * sidebar's per-account groups for every connected account. With
   * `clientAccountId`, `accountId` is a JMAP account reached through that
   * login, and the list is also stored as that source's (sourceMailboxes).
   */
  fetchAccountMailboxes: (client: IJMAPClient, accountId: string, clientAccountId?: string) => Promise<void>;
  selectEmail: (email: Email | null) => void;
  /**
   * Shows a list row in the viewer while its body is on its way: selects it
   * and marks the body loading in one store write, so the click renders once.
   * Plugins hear onEmailOpen only once the full message is in: a row has no
   * body, headers or attachments to show them.
   */
  beginOpenEmail: (row: Email) => void;
  /**
   * The same over a message on screen: that one stays there and is the one every action is on
   * until the next is in. Only the list's mark moves at once, and what steps from it.
   */
  holdForOpenEmail: (row: Email) => void;
  /** The row picked last and the message it was picked over (its key); see pickedEmail. */
  opening: { email: Email; over: string } | null;
  /** The fetched message replaces the row beginOpenEmail showed (one write). */
  finishOpenEmail: (email: Email) => void;
  /** The fetch failed: back to what was open before, without the loading state. */
  abandonOpenEmail: (previous: Email | null) => void;
  /** Holds a list row in place (see listHold); `rowKey` as from listRowKey. */
  holdListRow: (rowKey: string) => void;
  selectMailbox: (mailboxId: string) => void;
  setLoadingEmail: (loading: boolean) => void;
  setSearchQuery: (query: string) => void;
  selectKeyword: (keyword: string | null, accountId?: string | null) => void;
  fetchTagCounts: (client: IJMAPClient) => Promise<void>;
  /** Take the email, not its id: the id alone collides across accounts. */
  toggleEmailSelection: (email: SelectableEmail) => void;
  /** `messageRow`: asked from a message under its unfolded conversation, so a range takes that message, not the whole conversation. */
  selectRangeEmails: (target: SelectableEmail, messageRow?: boolean) => void;
  /**
   * Shift+Arrow (and Shift+J/K): grow or shrink the selection by one row,
   * from the open or last ticked message, like a desktop mail client. (#992)
   */
  extendSelection: (direction: 1 | -1) => void;
  lastSelectedEmailKey: string | null;
  /**
   * The moving end of a keyboard range and the anchor it was taken from.
   * Only valid while the anchor is still lastSelectedEmailKey.
   */
  selectionFocus: { anchor: string; focus: string } | null;
  /**
   * The message list's rows in screen order, each with the keys a click on it
   * selects. Shift-click ranges walk these, so a thread is in a range only
   * when its row is, not whenever one of its messages falls between the two
   * ends by date. (#1230)
   */
  listRows: ListRow[] | null;
  /**
   * The messages the list drew `listRows` from. The list publishes its rows
   * after it draws, so for a moment after the messages change (a search's
   * results, a cleared search) the rows still describe the list before.
   */
  listRowsEmails: readonly Email[] | null;
  setListRows: (rows: ListRow[] | null, emails: readonly Email[] | null) => void;
  selectAllEmails: () => void;
  clearSelection: () => void;

  // JMAP operations
  fetchMailboxes: (client: IJMAPClient, options?: { includeQuota?: boolean; onQuotaResolved?: () => void }) => Promise<void>;
  fetchEmails: (client: IJMAPClient, mailboxId?: string, opts?: { background?: boolean }) => Promise<void>;
  // Eager post-login bootstrap: fires mailboxes/quota/emails so the round-trips
  // overlap with Next's soft-nav + home-page hydration. Safe to call multiple
  // times; later calls are no-ops while a prior one is in flight.
  /** `becomesActive`: the caller makes the client's login the active one in the same task. */
  prefetchInitialData: (client: IJMAPClient, options?: { becomesActive?: boolean }) => Promise<void>;
  loadMoreEmails: (client: IJMAPClient) => Promise<void>;
  /**
   * `ownerAccountId`: the JMAP account a link names for the message (#1351).
   * `select: false`: hand the message back without opening it.
   */
  /** `rethrow`: a failed request (offline, timeout, server error) throws after `error` is set, instead of answering null; null then means the server has no such message. */
  fetchEmailContent: (client: IJMAPClient, emailId: string, ownerAccountId?: string, options?: { select?: boolean; rethrow?: boolean }) => Promise<Email | null>;
  fetchQuota: (client: IJMAPClient) => Promise<void>;
  /**
   * `options.outbox`: a send from the composer or quick reply, which offline
   * mode may keep in its outbox while the server can't be reached (#523).
   */
  sendEmail: (client: IJMAPClient, to: string[], subject: string, body: string, cc?: string[], bcc?: string[], identityId?: string, fromEmail?: string, draftId?: string, fromName?: string, htmlBody?: string, attachments?: Array<{ blobId: string; name: string; type: string; size: number; disposition?: 'attachment' | 'inline'; cid?: string }>, inReplyTo?: string[], references?: string[], delayedUntil?: string, envelopeMailFrom?: string, options?: { requestReadReceipt?: boolean; requestDsn?: boolean; requireTls?: boolean; priority?: MessagePriority; headers?: Record<string, string>; labelHeaders?: Record<string, string>; localAccountId?: string; draftAccountId?: string; draftBlobId?: string; outbox?: boolean; keywords?: string[]; answers?: ReplyAnswer; resolvedMailboxes?: { accountId: string; sentId: string; draftsId: string }; resolvedIdentities?: { accountId: string; list: Identity[] } }) => Promise<SendEmailResult>;
  sendRawEmail: (client: IJMAPClient, rawMimeBlob: Blob, identityId: string, delayedUntil?: string, envelopeRecipients?: string[], options?: { outbox?: boolean; submission?: RawSubmissionOptions; localAccountId?: string }) => Promise<SendEmailResult>;
  /**
   * `emailKey` (emailKeyFor of the row) picks the right row when the id
   * repeats across accounts. `source`: a message read outside the list
   * (EmailActionSource); the action then needs no listed row.
   * `forceDelete`: the folder it is deleted from destroys (Trash), and the
   * user was asked so; the store still destroys only a message that is in
   * nothing else, and never one the question said would go to the Trash.
   * 'anywhere': the user was asked to delete it for good (Shift+Delete), so it is
   * destroyed in whatever folder it is.
   * `view`: with `source`, the folder open when the user was asked.
   * `askedForGood`: the user was asked about deleting it for good, as `source.email` has it. It is
   * destroyed, or stays when it is no longer there (MessageMovedError), and never goes to the Trash.
   * `leave` runs once the destroy is on its way.
   */
  deleteEmail: (client: IJMAPClient, emailId: string, forceDelete?: boolean | 'anywhere', emailKey?: string, source?: EmailActionSource, view?: LeaveView, askedForGood?: { leave?: () => unknown }) => Promise<boolean>;
  /** As deleteEmail. */
  markAsRead: (client: IJMAPClient, emailId: string, read: boolean, emailKey?: string, source?: EmailActionSource) => Promise<boolean>;
  /** As deleteEmail. With `source`, `mailboxId` is one of that account's folders. */
  moveToMailbox: (client: IJMAPClient, emailId: string, mailboxId: string, emailKey?: string, source?: EmailActionSource) => Promise<boolean>;
  /**
   * Move a single email, routing across the account boundary when the
   * destination folder is owned by a different JMAP account (a delegated/shared
   * mailbox, or a different connected account) — the "Move to" context-menu
   * equivalent of what drag-and-drop already does. Falls back to the plain
   * single-account `moveToMailbox` when source and destination share an account.
   */
  /** `receipts` collects what went to another account, for Undo. `held`: messageRef's, for a message the list doesn't hold. */
  moveToMailboxCrossAware: (client: IJMAPClient, emailId: string, mailboxId: string, emailKey?: string, receipts?: CrossAccountMoveReceipt[], held?: HeldMessage) => Promise<boolean>;
  /**
   * `destLocalAccountId`: the login whose folder list `mailboxId` is from (a
   * drop target in the multi-account sidebar); by default the active one's.
   * `rows`: the rows that were dragged. Only a list that mixes accounts needs
   * them: an id alone can name rows of several accounts there.
   */
  moveEmailsToMailbox: (client: IJMAPClient, emailIds: string[], mailboxId: string, destLocalAccountId?: string | null, rows?: Email[], receipts?: CrossAccountMoveReceipt[]) => Promise<boolean>;
  /**
   * Move the conversation's messages that are in the picked message's folder
   * (the open folder, else the one folder the message is in); the others,
   * such as your own message in Sent, stay where they are. `emailKey`
   * (emailKeyFor of the row) picks the right row when the id repeats across
   * accounts. `onMoved` gets where the moved messages were, for Undo.
   * `held` as for moveToMailboxCrossAware.
   */
  moveThreadToMailbox: (client: IJMAPClient, emailId: string, mailboxId: string, emailKey?: string, onMoved?: (restore: EmailRestoreBatch[]) => void, held?: HeldMessage) => Promise<boolean>;
  /** Undo for a move: put the messages back (restoreBatchesFor) and reload the list and counts. */
  restoreEmails: (client: IJMAPClient, batches: EmailRestoreBatch[]) => Promise<void>;
  /**
   * Undo for a move that took some messages to another account: those move
   * back (the receipts) into the folders their restore points name, the
   * others are restored in place. Then the list and counts reload.
   */
  undoMove: (client: IJMAPClient, batches: EmailRestoreBatch[], receipts: CrossAccountMoveReceipt[]) => Promise<void>;
  /**
   * Take messages out of the open folder only, leaving them in their other
   * folders (#615). Acts on those of `emails` that removalFolder and
   * canRemoveFromFolder allow; resolves false when none qualify or a plugin
   * said no.
   */
  removeFromMailbox: (client: IJMAPClient, emails: Email[]) => Promise<boolean>;
  /**
   * Move emails across JMAP accounts. JMAP has no native cross-account move,
   * so for each email we fetch the source's raw RFC822 blob, import it into
   * the destination account's target mailbox, then delete the original.
   * `emailIdsBySource` maps each source accountId to the emails it owns;
   * pass the active account's id explicitly (no `__default__` sentinel).
   * `destMailboxId` is the raw JMAP id on the destination server (not the
   * `accountId:mailboxId` namespace used for shared folders).
   * `destJmapAccountId` overrides the destination client's primary account
   * for the import — used when dropping into a delegated/shared mailbox that
   * is owned by a different JMAP account but accessed through the same
   * client (i.e. there is no separate connected client for the owner).
   * `sourceJmapAccountId` is the mirror image for the source side: when the
   * emails live in a delegated/shared mailbox accessed through the source
   * client, the copy/delete must target the owner's JMAP account rather than
   * the source client's primary one.
   * `options.keepOriginal` turns the move into a copy: the originals stay in
   * place and in the current view.
   */
  crossAccountMoveEmails: (
    emailIdsBySource: Map<string, string[]>,
    destAccountId: string,
    destMailboxId: string,
    destJmapAccountId?: string,
    sourceJmapAccountId?: string,
    options?: { keepOriginal?: boolean; receipts?: CrossAccountMoveReceipt[] },
  ) => Promise<boolean>;
  /**
   * Copy emails into a folder of another connected account, keeping the
   * originals. `destAccountId` is the destination login (AccountEntry.id) and
   * `destMailboxId` the raw JMAP id of one of its own folders. Emails are
   * grouped by the login and JMAP account they live in, then copied through
   * crossAccountMoveEmails with `keepOriginal`.
   */
  /** Pass emails rather than ids where you have them: an id alone can name another account's namesake. */
  copyEmailsToAccount: (emails: Array<string | Email>, destAccountId: string, destMailboxId: string) => Promise<void>;
  /**
   * Copy emails into another folder of their own login, keeping them where
   * they are (#1888): one of the folders the Move picker offers
   * (moveFoldersFor), the login's own or a shared account's. In the same
   * JMAP account the message gets the folder too (one message in two
   * folders); into another account, Email/copy makes a copy there.
   */
  copyToFolder: (emails: Email[], destinationMailboxId: string) => Promise<void>;
  searchEmails: (client: IJMAPClient, query: string) => Promise<void>;
  /**
   * Runs the search held in searchQuery/searchFilters. `transformed` is the
   * query and filters onSearch already returned for this search (searchEmails
   * hands over when a plugin added filters), so plugins are not asked twice.
   */
  advancedSearch: (client: IJMAPClient, transformed?: { query: string; filters: SearchFilters }) => Promise<void>;
  setSearchFilters: (filters: Partial<SearchFilters>) => void;
  setSearchMailboxId: (mailboxId: string) => void;
  scopeSearchToOpenFolder: () => void;
  clearSearchFilters: () => void;
  toggleAdvancedSearch: () => void;
  /** As deleteEmail. */
  toggleStar: (client: IJMAPClient, emailId: string, emailKey?: string, source?: EmailActionSource) => Promise<boolean>;
  /** `emailKey` (emailKeyFor of the row) picks the right row when the id repeats across accounts. */
  setEmailKeywords: (client: IJMAPClient, emailId: string, keywords: Record<string, boolean>, emailKey?: string) => Promise<boolean>;
  /**
   * Set (true) or clear (false) just the named keywords. Every other keyword
   * is left as the server has it. `source` as for deleteEmail.
   */
  patchEmailKeywords: (client: IJMAPClient, emailId: string, changes: Record<string, boolean>, emailKey?: string, source?: EmailActionSource) => Promise<boolean>;
  /**
   * `source`: the login and account the message was read in, taken where the
   * reply, forward or receipt started. By the time it is sent another folder
   * may be open, with another account's message under the same id.
   */
  /** `clear`: keywords taken off in the same write. */
  markEmailKeyword: (client: IJMAPClient, emailId: string, keyword: string, source?: EmailWriteSource, clear?: string[]) => Promise<void>;
  /**
   * `emailKey` (emailKeyFor of the row) picks the right row when the id
   * repeats across accounts; `source` patches only a row that is that message.
   * `previousEmail` supplies unread counter data for a message outside the list.
   */
  setEmailKeywordsLocal: (emailId: string, keywords: Record<string, boolean>, emailKey?: string, source?: EmailActionSource, previousEmail?: Email) => void;

  // Batch operations
  /** Acts on the selection, or on `target`'s messages when given, or on the ticked messages `keys` names. */
  batchMarkAsRead: (client: IJMAPClient, read: boolean, target?: BatchActionTarget, keys?: Set<string>) => Promise<boolean>;
  /**
   * Put a tag on, or take it off, every selected message. Their other tags
   * and keywords stay as they are, and so does the selection, so several
   * tags can be applied in a row. Rejects when a write fails. (#1077)
   */
  /** `target`: these messages (target.emails) instead of the selection; `keys`: those of the selection it names. */
  batchSetTag: (client: IJMAPClient, tagId: string, add: boolean, target?: BatchActionTarget, keys?: Set<string>) => Promise<boolean>;
  /**
   * Star every selected message, or take the star off every one. Written per account,
   * as toggleStar writes one; the star hooks hear each account's messages. Rejects when
   * a write fails. `keys`: those of the selection it names.
   */
  batchSetStarred: (client: IJMAPClient, starred: boolean, keys?: Set<string>) => Promise<boolean>;
  /**
   * Deletes the ticked rows, or the messages `keys` names; each is destroyed
   * or moved to the Trash by where it is (deleteDestroys). `forever`: the
   * messages the user's question said would be destroyed, which also takes what
   * became of each; one that went to Trash while the question was open is
   * never destroyed unasked. One that isn't where the question found it stays.
   * `anywhere`: those are destroyed in whatever folder they are (Shift+Delete).
   */
  batchDelete:(client: IJMAPClient, keys?: Set<string>, forever?: ForeverDelete, anywhere?: boolean) => Promise<boolean>;
  /**
   * Acts on the selection, or on `target`'s messages when given; with a
   * target, `mailboxId` is the destination's JMAP id in that account.
   */
  /** `receipts` collects what went to another account, for Undo. */
  /** Moves the ticked rows, or the messages `keys` names (leaving the ticks of others alone). */
  batchMoveToMailbox: (client: IJMAPClient, mailboxId: string, target?: BatchActionTarget, receipts?: CrossAccountMoveReceipt[], keys?: Set<string>) => Promise<boolean>;
  /** `target`: these messages (target.emails) of one account instead of the selection. */
  /** Archives the ticked rows, or the messages `keys` names (leaving the ticks of others alone). */
  batchArchive: (client: IJMAPClient, target?: BatchActionTarget, keys?: Set<string>) => Promise<boolean>;

  // Spam operations
  // For unified-view emails the undo must hit the same account: `accountId` is the
  // owning JMAP account (passed to JMAP), `sourceClientAccountId` is the login the
  // email is reachable through (used to pick the right client). (#281)
  spamUndoCache: Map<string, SpamUndoRecord>;
  /**
   * `emailKey` (emailKeyFor of the row) picks the right row when the id
   * repeats across accounts. `options.keywords`: more keywords set with the
   * move, `options.markRead` marks it read too ($phishing and $seen for a
   * phishing report, lib/phishing-report.ts).
   */
  /** `onRecord`: told what the undo record is kept under, for undoSpam's `record`. */
  markAsSpam: (client: IJMAPClient, emailId: string, emailKey?: string, options?: { keywords?: string[]; markRead?: boolean; onRecord?: (key: string) => void; held?: HeldMessage }) => Promise<boolean>;
  /** `emailKey` as for markAsSpam; `options.clearKeywords` are removed with the move back. */
  undoSpam: (client: IJMAPClient, emailId: string, emailKey?: string, options?: { clearKeywords?: string[]; record?: string; held?: HeldMessage }) => Promise<boolean>;
  batchMarkAsSpam: (client: IJMAPClient, emailIds: string[], keys?: Set<string>) => Promise<boolean>;
  batchUndoSpam: (client: IJMAPClient, emailIds: string[], keys?: Set<string>) => Promise<boolean>;

  // Push notification handlers
  setPushConnected: (connected: boolean) => void;
  handleStateChange: (change: StateChange, client: IJMAPClient) => Promise<void>;
  /**
   * Resolve an Email push for the current list with Email/changes: drop
   * destroyed rows, re-fetch and patch updated ones in place, and only fall
   * back to a full first-page refresh (returns false) when mail entered the
   * view, the delta is too large, or the view is not a plain folder list.
   */
  applyEmailDelta: (client: IJMAPClient, newState: string) => Promise<boolean>;
  /**
   * Resolve a Mailbox push with Mailbox/changes: re-fetch only the folders
   * reported as updated (typically just their counters) and patch them into
   * the sidebar list. Returns false when a full refetch is needed (folders
   * created/destroyed, unknown sync state, delta unavailable).
   */
  applyMailboxDelta: (client: IJMAPClient, changed: StateChange['changed']) => Promise<boolean>;
  refreshCurrentMailbox: (client: IJMAPClient) => Promise<void>;
  /** Shows the next newer or older page of the "Unread first" inbox's Unread section (#1791). */
  pageUnreadSection: (client: IJMAPClient, direction: 'newer' | 'older') => Promise<void>;
  handleNewEmailNotification: (email: Email) => void;
  clearNewEmailNotification: () => void;

  // Thread expansion actions
  toggleThreadExpansion: (threadKey: string) => void;
  fetchThreadEmails: (client: IJMAPClient, threadKey: string) => Promise<Email[]>;
  collapseAllThreads: () => void;
  fetchThreadEmailCounts: (client: IJMAPClient) => Promise<void>;
  markThreadAsRead: (client: IJMAPClient, threadKey: string) => Promise<void>;
  /**
   * Marks an expanded thread read the way the reading pane marks a message:
   * following `markAsReadDelay` (never / instantly / after a delay). A delayed
   * mark is dropped when the thread is collapsed first.
   */
  autoMarkExpandedThreadAsRead: (client: IJMAPClient, threadKey: string) => void;
  /**
   * Drops a still-pending delayed mark for the thread, without collapsing it.
   * Used when the user moves on to a message outside that thread.
   */
  cancelAutoMarkThreadAsRead: (threadKey: string) => void;

  // Mailbox management
  createMailbox: (client: IJMAPClient, name: string, parentId?: string, accountId?: string, change?: FolderChange) => Promise<boolean>;
  renameMailbox: (client: IJMAPClient, mailboxId: string, name: string, options?: { loginId?: string } & FolderChange) => Promise<boolean>;
  deleteMailbox: (client: IJMAPClient, mailboxId: string, options?: { removeEmails?: boolean }) => Promise<boolean>;
  setMailboxRole: (client: IJMAPClient, mailboxId: string, role: string | null, change?: FolderChange) => Promise<void>;
  /**
   * Subscribes to a folder or unsubscribes from it on the server (JMAP
   * isSubscribed, IMAP SUBSCRIBE). Shown at once, undone if the server says no.
   */
  setMailboxSubscribed: (client: IJMAPClient, mailboxId: string, isSubscribed: boolean, change?: FolderChange) => Promise<void>;
  reorderMailboxes: (client: IJMAPClient, orderedIds: string[], change?: FolderChange) => Promise<void>;
  moveMailbox: (
    client: IJMAPClient,
    mailboxId: string,
    newParentId: string | null,
    orderedSiblingIds?: string[],
    scope?: MailboxMoveScope,
    change?: FolderChange,
  ) => Promise<void>;
  /** Reparents several folders at once; resolves with the ids the server refused. */
  moveMailboxes: (client: IJMAPClient, mailboxIds: string[], newParentId: string | null, change?: FolderChange) => Promise<string[]>;
  /**
   * Empties the folder a question was about (`asked`: as it was at the click). Throws FolderTreeChanged, with nothing emptied, when the
   * login or the folder isn't the one asked about any more, also once the plugins were asked.
   */
  emptyMailbox: (client: IJMAPClient, mailboxId: string, asked: FolderToEmpty) => Promise<boolean>;
  /** How many messages were marked read; null when a plugin stopped it. */
  markMailboxAsRead: (client: IJMAPClient, mailboxId: string, change?: FolderChange) => Promise<number | null>;
  /** Every unread message in the account; null when a plugin stopped it. */
  markAllMailboxesAsRead: (client: IJMAPClient, change?: FolderChange) => Promise<number | null>;

  // Unified mailbox operations
  fetchUnifiedEmails: (accounts: UnifiedAccountClient[], role: UnifiedMailboxRole) => Promise<void>;
  loadMoreUnifiedEmails: (accounts: UnifiedAccountClient[]) => Promise<void>;
  refreshUnifiedCounts: (accounts: UnifiedAccountClient[]) => Promise<void>;
  // Empties the given role's mailbox (Trash) in every one of the user's own
  // accounts that has one - the "All Trash" sidebar row's empty-folder action -
  // and in the group/shared accounts the user may delete from
  // (unifiedEmptyTargets). Per-account failures are collected
  // rather than aborting the whole batch. `emptied` lists the accounts whose
  // folder was emptied; one a plugin kept is in neither it nor `errors`.
  emptyUnifiedMailbox: (
    accounts: UnifiedAccountClient[],
    role: UnifiedMailboxRole,
    confirmed?: boolean,
  ) => Promise<{ total: number; errors: Map<string, string>; emptied: string[] }>;
  exitUnifiedView: () => void;
  // Cross-account view operations (unread / starred / all)
  fetchCrossView: (accounts: UnifiedAccountClient[], view: CrossView) => Promise<void>;
  refreshCrossCounts: (accounts: UnifiedAccountClient[]) => void;

  fetchScheduledEmails: (client: IJMAPClient) => Promise<void>;
  loadMoreScheduledEmails: (client: IJMAPClient) => Promise<void>;
  cancelScheduledEmailForEdit: (client: IJMAPClient, email: ScheduledEmail | Email) => Promise<Email | null>;
  /** `accountId`: the row's scheduledAccountId. Submission ids repeat across accounts. */
  rescheduleScheduledEmail: (client: IJMAPClient, submissionId: string, emailId: string, identityId: string, delayedUntil: string, accountId?: string) => Promise<SendEmailResult>;
  cancelUndoSend: (client: IJMAPClient, pending: PendingUndoSend) => Promise<Email | null>;
  clearPendingUndoSend: () => void;
  refreshScheduledMetadata: (client: IJMAPClient, options?: { skipPrune?: boolean; joinInFlight?: boolean }) => Promise<void>;
  setScheduledView: (isScheduledView: boolean, accountScope?: string | null) => void;
}

/** See EmailStore.listHold. */
interface ListHold {
  rowKey: string;
  keywords: HeldKeywords;
}

/** Delta-sync baseline of the plain folder list (see EmailStore.emailListSync). */
export interface EmailListSync {
  /** Email collection state the list was last synced at. */
  state: string;
  /** JMAP account the folder belongs to (owner account for a shared folder). */
  accountId: string;
  /** Store id of the folder the list shows (namespaced for shared folders). */
  mailboxId: string;
}

/** Why a Move picker offers nothing: the messages are in several logins, or their login's folders can't be had. */
export type MoveUnavailableReason = 'several_logins' | 'not_connected';

export type MoveFolders =
  | {
      login: string | null;
      mailboxes: Mailbox[];
      /** The address of the login the folders are, when it isn't the active one: a picker shows it above them. */
      owner?: string;
      unavailable?: undefined;
    }
  | { login: null; mailboxes: Mailbox[]; owner?: undefined; unavailable: MoveUnavailableReason };

/** One row of the message list: its own key and the keys selecting it selects. */
export interface ListRow {
  key: string;
  members: string[];
}

/** What a question about emptying a folder was about, as it was at the click. */
export interface FolderToEmpty {
  /** The login whose folder it is, as viewingAccountId says it: null for the active one. */
  login: string | null;
  /** The login that was active then: another one's list has other folders under the same ids. */
  activeLogin: string | null;
  folder: Mailbox;
  /** The folders below a Trash, and the messages in it, that the question named. */
  children: Mailbox[];
  count: number;
  /** What the person said yes to: into the Trash, or gone for good. The setting can change while the question is open. */
  toTrash: boolean;
}

/** Whose folders a change is for, when not those of the login whose folder is open. */
export interface FolderChange {
  /** The active login's, which the folder list and Settings show whatever is open. */
  ofActiveLogin?: boolean;
}

/**
 * Pins a folder move (or its Undo) to the login, owning JMAP account, and bare
 * JMAP folder ids captured when the move began, independent of the open view.
 */
export interface MailboxMoveScope {
  loginId: string | null;
  ownerAccountId?: string;
  jmapMailboxId: string;
  jmapParentId: string | null;
  undo?: { from: string | null; wasInTrash: boolean };
}

/** Resolve blobs from the message's source, or the folder being browsed. */
export interface EmailBlobContext {
  client: IJMAPClient | null;
  accountId?: string;
  clientAccountId?: string;
  /**
   * The message an attachment is opened from, where that may be another than
   * the selected one (a conversation), and whether it is reported as phishing.
   */
  message?: { id: string; reported: boolean };
}

/** The login and JMAP account (undefined: the login's own) a message is in. */
export type EmailWriteSource = Pick<EmailBlobContext, 'clientAccountId' | 'accountId'>;

/**
 * The message a single-message action is about when it was read outside the
 * Mail tab's list (a Pro message tab, the search preview, a message window):
 * the login and JMAP account it was read from, and the message as read there.
 * The action goes to that login and account whatever the list shows, and only
 * a list row that is the same message (same login, account and id) follows it.
 */
export interface EmailActionSource {
  clientAccountId: string;
  /** The JMAP account; undefined: the login's own. */
  accountId?: string;
  /** The message as the caller holds it: its flags and folders when no list row is the same message. */
  email?: Pick<Email, 'keywords' | 'mailboxIds'> & Partial<Pick<Email, 'threadId' | 'sourceAccountId'>>;
}

/** Where a message marked as spam came from, and the login it was reached through. */
export interface SpamUndoRecord { emailId: string; originalMailboxId: string; accountId?: string; sourceClientAccountId?: string }

/** A message the list may not hold, as the caller holds it (messageRef). */
export interface HeldMessage extends EmailActionSource { email: Email }

export type StoreGet = () => EmailStore;
export type StoreSet = (partial: Partial<EmailStore> | ((state: EmailStore) => Partial<EmailStore>)) => void;
