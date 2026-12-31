import { vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import type { useMailShortcuts } from '../../use-mail-shortcuts';

type Options = Parameters<typeof useMailShortcuts>[0];

/** The handlers the page hands over later: those in `own`, and one that resolves for every other name. */
export const laterHandlers = (own: object = {}) => new Proxy(own, {
  get: (target, key) => (key in target ? target[key as keyof typeof target] : vi.fn().mockResolvedValue(undefined)),
}) as Options['later'];

/** The mail page with `selectedEmail` open in the reader, as useMailShortcuts gets it. */
export const mailShortcutOptions = (selectedEmail: Email, own: Partial<Options> = {}): Options => ({
  activeEmails: [selectedEmail], activeView: 'viewer' as never, archiveActionEnabled: true, client: null,
  composerRequestCloseRef: { current: null }, ask: { confirm: vi.fn().mockResolvedValue(false), place: (_at, row) => row, askingAt: null }, cursorList: false, cursorOnly: false,
  deepLinkPane: null, disableThreading: false, interfaceLayout: 'default', isAuthenticated: true,
  isEmbedded: false, isMobile: false, isScheduledView: false, isUnifiedView: false, messageCoversList: false, onDuty: true, rootRef: { current: null }, mailboxes: [], viewMailboxes: [],
  mvShell: false, openFailure: null, openMoveDialogFor: vi.fn(), paneConversationView: false,
  searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchQuery: '', selectedEmail,
  selectedEmailKeys: new Set(), selectedMailbox: 'inbox', selectedRowEmails: [selectedEmail],
  setActiveView: vi.fn(), setCursorOnly: vi.fn(), setMobileSearchOpen: vi.fn(), setOpenFailure: vi.fn(),
  setShowShortcutsModal: vi.fn(), setSidebarOpen: vi.fn(), showComposer: false, showCrossStarred: false,
  sidebarOpen: true, stepFrom: () => null, unifiedRole: null, viewingAccountId: null,
  later: laterHandlers(),
  ...own,
});
