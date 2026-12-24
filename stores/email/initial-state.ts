import { DEFAULT_SEARCH_FILTERS } from "@/lib/jmap/search-utils";
import type { EmailStore } from "@/stores/email/types";

/** The store's data, without its actions. */
type EmailStoreData = {
  [K in keyof EmailStore as EmailStore[K] extends (...args: never[]) => unknown ? never : K]: EmailStore[K];
};

/**
 * The store's data as a fresh store holds it. A new object with new sets and
 * maps on every call: the account switch resets the store with it too.
 */
export function initialEmailState(): EmailStoreData {
  return {
    emails: [],
    mailboxes: [],
    accountMailboxes: {},
    accountSharedMailboxes: {},
    viewingAccountId: null,
    selectedEmail: null,
    opening: null,
    selectedMailbox: "",
    isLoading: false,
    isLoadingEmail: false,
    isLoadingMore: false,
    error: null,
    listError: null,
    searchQuery: "",
    quota: null,
    processingReadStatus: new Set(),
    selectedEmailKeys: new Set(),
    retainedInViewIds: new Set(),
    lastSelectedEmailKey: null,
    selectionFocus: null,
    listRows: null,
    listRowsEmails: null,
    hasMoreEmails: false,
    totalEmails: 0,
    listOrder: [],
    listKeepsServerTextOrder: false,
    listHold: null,
    isPushConnected: false,
    lastPushUpdate: null,
    emailListSync: null,
    unreadSection: null,
    mailboxSyncStates: {},
    newEmailNotification: null,

    // Thread expansion state
    expandedThreadIds: new Set(),
    threadEmailsCache: new Map(),
    isLoadingThread: null,
    threadEmailCounts: new Map(),
    draftThreads: new Map(),

    // Keyword/tag filter
    selectedKeyword: null,
    selectedKeywordAccountId: null,
    tagCounts: {},

    // Advanced search state
    searchFilters: { ...DEFAULT_SEARCH_FILTERS },
    searchMailboxId: "",
    searchScopeFollowsFolder: false,
    isAdvancedSearchOpen: false,
    searchAbortController: null,
    externalSearchResults: [],
    externalSearchPending: [],

    // Unified mailbox state
    viewToken: 0,
    isUnifiedView: false,
    unifiedRole: null,
    crossView: null,
    unifiedErrors: new Map(),
    unifiedCounts: [],
    crossUnreadCount: 0,
    unifiedScope: [],

    // Scheduled send state
    scheduledEmails: [],
    scheduledEmailIds: new Set(),
    scheduledSubmissionByEmailId: new Map(),
    scheduledTotal: 0,
    scheduledHasMore: false,
    scheduledNextPosition: 0,
    scheduledTotalByAccount: {},
    isLoadingScheduled: false,
    isScheduledView: false,
    scheduledAccountScope: null,
    pendingUndoSend: null,
    undoHolds: new Map(),
    lastScheduledSubmissionIds: new Set(),

    // Spam undo cache
    spamUndoCache: new Map(),
  };
}

/**
 * What stays when the active login changes (accountSwitchState): the
 * folder lists cached per login, which the multi-account sidebar shows for
 * every login; the unified section's scope and badges, which span every
 * login too and are drawn from these until the new login rebuilds them;
 * viewToken, which only ever grows, so a fetch started before the
 * switch never takes it for its own view; and the sends in their Undo time,
 * whose submission and login they carry themselves.
 */
const KEPT_ON_ACCOUNT_SWITCH = [
  'accountMailboxes', 'accountSharedMailboxes', 'unifiedScope', 'unifiedCounts', 'crossUnreadCount',
  'viewToken', 'pendingUndoSend', 'undoHolds', 'spamUndoCache',
] as const;

/** The store's data for a login switched to: everything a fresh store holds but KEPT_ON_ACCOUNT_SWITCH. */
export function accountSwitchState(): Partial<EmailStoreData> {
  const state: Partial<EmailStoreData> = initialEmailState();
  for (const key of KEPT_ON_ACCOUNT_SWITCH) delete state[key];
  return state;
}
