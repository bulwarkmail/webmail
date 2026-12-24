import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';

// The reader shows Edit in place of Reply, Reply all and Forward when the open
// message is a draft. r, Shift+R, a and f replied to or forwarded the draft
// (#2080).

type Handlers = Record<string, (() => void) | undefined>;
const shortcuts = vi.hoisted(() => ({ handlers: null as Handlers | null }));
vi.mock('@/hooks/use-keyboard-shortcuts', () => ({
  // The page calls it twice; the mail keys are the call that is enabled.
  useKeyboardShortcuts: (options: { enabled?: boolean; handlers: Handlers }) => {
    if (options.enabled) shortcuts.handlers = options.handlers;
  },
}));

const { useMailShortcuts } = await import('../use-mail-shortcuts');

const message = { id: 'm1', keywords: { $seen: true } } as unknown as Email;
const draft = { id: 'd1', keywords: { $seen: true, $draft: true } } as unknown as Email;

function setup(selectedEmail: Email) {
  const handleForward = vi.fn().mockResolvedValue(undefined);
  const later = new Proxy({ handleForward }, {
    get: (target, key) => (key in target ? target[key as keyof typeof target] : vi.fn().mockResolvedValue(undefined)),
  });
  const { result } = renderHook(() => useMailShortcuts({
    activeEmails: [selectedEmail], activeView: 'viewer' as never, archiveActionEnabled: true, client: null,
    composerRequestCloseRef: { current: null }, confirmDialog: vi.fn() as never, cursorList: false, cursorOnly: false,
    deepLinkPane: null, disableThreading: false, interfaceLayout: 'default', isAuthenticated: true,
    isEmbedded: false, isMobile: false, isScheduledView: false, isUnifiedView: false, onDuty: true, rootRef: { current: null }, mailboxes: [], viewMailboxes: [],
    mvShell: false, openFailure: null, openMoveDialogFor: vi.fn(), paneConversationView: false,
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchQuery: '', selectedEmail,
    selectedEmailKeys: new Set(), selectedMailbox: 'inbox', selectedRowEmails: [selectedEmail],
    setActiveView: vi.fn(), setCursorOnly: vi.fn(), setMobileSearchOpen: vi.fn(), setOpenFailure: vi.fn(),
    setShowShortcutsModal: vi.fn(), setSidebarOpen: vi.fn(), showComposer: false, showCrossStarred: false,
    sidebarOpen: true, stepFrom: () => null, unifiedRole: null, viewingAccountId: null,
    later: later as never,
  }));
  const reply = vi.fn();
  const replyAll = vi.fn();
  const editDraft = vi.fn();
  result.current.replyHandlersRef.current = { reply, replyAll, editDraft };
  return { handlers: shortcuts.handlers!, reply, replyAll, editDraft, handleForward };
}

describe('mail shortcuts on an open draft', () => {
  beforeEach(() => { shortcuts.handlers = null; });

  it('r opens the draft in the composer, as Edit does', () => {
    const { handlers, reply, editDraft } = setup(draft);
    handlers.onReply?.();
    expect(editDraft).toHaveBeenCalledTimes(1);
    expect(reply).not.toHaveBeenCalled();
  });

  it('Shift+R, a and f do nothing, as their buttons are hidden', () => {
    const { handlers, replyAll, editDraft, handleForward } = setup(draft);
    handlers.onReplyAll?.();
    handlers.onForward?.();
    expect(replyAll).not.toHaveBeenCalled();
    expect(handleForward).not.toHaveBeenCalled();
    expect(editDraft).not.toHaveBeenCalled();
  });

  it('still replies to and forwards a message that is not a draft', () => {
    const { handlers, reply, replyAll, editDraft, handleForward } = setup(message);
    handlers.onReply?.();
    handlers.onReplyAll?.();
    handlers.onForward?.();
    expect(reply).toHaveBeenCalledTimes(1);
    expect(replyAll).toHaveBeenCalledTimes(1);
    expect(handleForward).toHaveBeenCalledTimes(1);
    expect(editDraft).not.toHaveBeenCalled();
  });
});
