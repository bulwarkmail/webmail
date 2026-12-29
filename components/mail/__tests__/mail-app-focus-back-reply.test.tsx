import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { usePluginStore } from '@/stores/plugin-store';
import { useThemeStore } from '@/stores/theme-store';
import { useToastStore } from '@/stores/toast-store';
import { useUIStore } from '@/stores/ui-store';
import { useProTabStore } from '@/stores/pro-tab-store';
import { EmbeddedContext } from '@/hooks/use-is-embedded';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';

// In the focused list layout the reading pane's Back arrow hides a message
// and brings the list back. With a reply docked under the message, closing
// the message first left the composer open: the layout kept the list hidden
// for the composer while the reader said "No conversation selected", so the
// folders and messages on screen stopped reacting until a reload (#2621).

type ComposerProps = {
  onClose: () => void;
  requestCloseRef?: { current: ((afterClose?: () => void) => void) | null };
  onRestoreDiscarded?: (data: Record<string, unknown>) => void;
};

const composerClose = vi.hoisted(() => ({
  request: vi.fn<(afterClose?: () => void) => void>(),
  offered: false,
  onClose: undefined as undefined | (() => void),
  restoreDiscarded: undefined as undefined | ((data: Record<string, unknown>) => void),
}));

vi.mock('@/components/layout/mv-top-bar', () => ({ MvTopBar: () => null }));
vi.mock('@/components/layout/sidebar', () => ({
  Sidebar: ({ onMailboxSelect, onCompose }: { onMailboxSelect: (mailboxId: string) => void; onCompose?: () => void }) => (
    <>
      <button onClick={() => onMailboxSelect('archive')}>stub archive folder</button>
      <button onClick={() => onCompose?.()}>stub compose</button>
    </>
  ),
}));
vi.mock('@/components/email/email-composer', () => ({
  EmailComposer: function Composer({ onClose, requestCloseRef, onRestoreDiscarded }: ComposerProps) {
    composerClose.onClose = onClose;
    composerClose.restoreDiscarded = onRestoreDiscarded;
    React.useEffect(() => {
      if (!requestCloseRef) return;
      requestCloseRef.current = composerClose.request;
      composerClose.offered = true;
      return () => { requestCloseRef.current = null; };
    }, [requestCloseRef]);
    return (
      <div data-testid="stub-composer">
        stub composer
        <button onClick={() => onClose()}>stub close composer</button>
      </div>
    );
  },
}));
vi.mock('@/components/search/mv-search-form', () => ({ MvSearchForm: () => null }));
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: ({
    email, onReply, onBack, onMarkAsRead, replyComposerOpen,
  }: {
    email?: { id: string } | null;
    onReply: () => void;
    onBack?: () => void;
    onMarkAsRead?: (id: string, read: boolean) => Promise<void> | void;
    replyComposerOpen?: boolean;
  }) => (
    <div data-testid="viewer" data-email={email?.id ?? 'none'} data-reply-open={replyComposerOpen ? 'yes' : 'no'}>
      {email ? `reading ${email.id}` : 'No conversation selected'}
      <button onClick={() => onReply()}>stub reply</button>
      <button onClick={() => onBack?.()}>stub back</button>
      <button onClick={() => { if (email) void onMarkAsRead?.(email.id, false); }}>stub mark unread</button>
    </div>
  ),
}));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/calendar-event-notification-toaster', () => ({ CalendarEventNotificationToaster: () => null }));
vi.mock('@/components/layout/share-notification-toaster', () => ({ ShareNotificationToaster: () => null }));
vi.mock('@/components/layout/mobile-header', () => ({ MobileHeader: () => null }));
vi.mock('@/components/layout/mv-side-panel', () => ({ MvSidePanel: () => null }));
vi.mock('@/components/email/message-list-tabs', () => ({ useMessageListPanelProps: (id: string) => ({ id }), MessageListTabs: () => null }));
vi.mock('@/components/search/search-box', () => ({ SearchBox: () => null }));
vi.mock('@/components/tour/tour-provider', () => ({ useTour: () => ({ activeTour: null, registerStep: vi.fn() }) }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }) }));
vi.mock('@/hooks/use-identity-sync', () => ({ useIdentitySync: () => {} }));
vi.mock('@/hooks/use-pro-multi-account-identities', () => ({ useProMultiAccountIdentities: () => [] }));
vi.mock('@/hooks/use-pro-multi-account-mailboxes', () => ({ useProMultiAccountMailboxes: () => {} }));
vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => null, canWopiOpen: () => false }));
vi.mock('@/hooks/use-browser-navigation', () => ({ useBrowserNavigation: () => {} }));
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
  useIsDesktop: () => true,
}));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));
vi.mock('@/components/email/email-list', () => ({
  EmailList: ({ emails, onEmailSelect }: { emails: Email[]; onEmailSelect?: (email: Email) => void }) => (
    <div>
      message list
      {emails.map((email) => (
        <button key={email.id} onClick={() => onEmailSelect?.(email)}>{`stub open ${email.id}`}</button>
      ))}
    </div>
  ),
}));

const { MailApp } = await import('../mail-app');

const inbox = { id: 'inbox', name: 'Inbox', role: 'inbox', totalEmails: 2, unreadEmails: 0 } as Mailbox;
const archive = { id: 'archive', name: 'Archive', role: 'archive', totalEmails: 1, unreadEmails: 0 } as Mailbox;
const folders = [inbox, archive];
const message = (id: string, minute: number): Email => ({
  id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: { $seen: true },
  from: [{ name: 'Ann', email: 'ann@example.org' }], to: [{ email: 'a@example.org' }],
  subject: id, preview: 'Hi', receivedAt: new Date(Date.UTC(2026, 10, 1, 10, minute)).toISOString(),
  size: 10, hasAttachment: false, textBody: [], htmlBody: [], bodyValues: {},
}) as Email;
const rows = [message('m1', 30), message('m2', 20)];

let fetchEmails: ReturnType<typeof vi.fn>;
let fetchEmailContent: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  useUIStore.setState({ activeView: 'list', sidebarOpen: false, sidebarCollapsed: false });
  composerClose.request = vi.fn((afterClose?: () => void) => {
    composerClose.onClose?.();
    afterClose?.();
  });
  composerClose.offered = false;
  composerClose.onClose = undefined;
  composerClose.restoreDiscarded = undefined;
  const client = {
    getAccountId: () => 'acc', getUsername: () => 'a@example.org',
    getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null,
    getMailboxes: vi.fn().mockResolvedValue(folders),
    getEmail: vi.fn(async (id: string) => rows.find((email) => email.id === id) ?? null),
    getThread: vi.fn(async (threadId: string) => ({ id: threadId, emailIds: [threadId.slice(2)] })),
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: () => client as never,
    getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useSettingsStore.setState({
    enableUnifiedMailbox: false, interfaceLayout: 'default', mailLayout: 'focus', replyUnderMessage: true,
  } as never);
  fetchEmails = vi.fn().mockResolvedValue(undefined);
  fetchEmailContent = vi.fn(async (_client: unknown, id: string, _owner?: string, options?: { rethrow?: boolean }) => {
    if (!options?.rethrow) return undefined;
    const known = useEmailStore.getState().emails.find((email) => email.id === id) ?? useEmailStore.getState().selectedEmail;
    return known?.id === id ? { ...known, bodyValues: {} } : null;
  });
  useEmailStore.setState({
    emails: rows, selectedEmail: rows[0], selectedMailbox: 'inbox', selectedKeyword: null, mailboxes: folders,
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '', isAdvancedSearchOpen: false,
    selectedEmailKeys: new Set(), unreadSection: null, listRows: null,
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails,
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined), fetchEmailContent,
    markAsRead: vi.fn(async (_c: unknown, id: string, read: boolean) => {
      useEmailStore.setState((s) => ({
        emails: s.emails.map((e) => (e.id === id ? { ...e, keywords: { ...e.keywords, $seen: read } } : e)),
        selectedEmail: s.selectedEmail?.id === id
          ? { ...s.selectedEmail, keywords: { ...s.selectedEmail.keywords, $seen: read } }
          : s.selectedEmail,
      }));
      return true;
    }),
  } as never);
  useProTabStore.setState({
    tabs: [{ id: 'home-mail', kind: 'mail', labelKey: 'mail', closeable: false, paneId: 'main' }],
    activeTabId: 'home-mail', activeSplitTabId: null, focusedPaneId: 'main', tabHistory: ['home-mail'], closedTabs: [],
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useToastStore.getState().clearToasts();
});

const listPane = () => screen.getByText('message list').closest('section')!;
const readerPane = () => document.querySelector('[data-pane="reader"]') as HTMLElement;
const composer = () => screen.queryByTestId('stub-composer');
const selectedId = () => useEmailStore.getState().selectedEmail?.id ?? null;

async function openReply() {
  fireEvent.click(screen.getByText('stub reply'));
  await waitFor(() => expect(composer()).not.toBeNull());
  expect(composer()!.closest('[data-reply-dock]')).not.toBeNull();
  await waitFor(() => expect(composerClose.offered).toBe(true));
}

async function clickBack() {
  fireEvent.click(screen.getByText('stub back'));
}

describe('the reading pane Back arrow in the focused list layout with a reply open', () => {
  it('closes the reply and returns to a usable list', async () => {
    const { container } = render(<MailApp />);
    await waitFor(() => expect(screen.getByTestId('viewer')).toHaveTextContent('reading m1'));
    await openReply();
    expect(listPane()).toHaveAttribute('inert');

    await clickBack();

    expect(composerClose.request).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(selectedId()).toBeNull());
    expect(composer()).toBeNull();
    expect(document.querySelector('[data-reply-dock]')).toBeNull();
    expect(listPane()).not.toHaveAttribute('inert');
    expect(listPane().className).not.toContain('desk:invisible');
    expect(readerPane().className).toContain('desk:hidden');
    expect(container.querySelectorAll('[data-pane="reader"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-reply-dock]')).toHaveLength(0);

    // Once the reply is closed the list is back: folders load and messages open.
    fetchEmails.mockClear();
    fetchEmails.mockImplementation(async () => { useEmailStore.setState({ emails: rows.map((email) => ({ ...email })), oldRows: false }); });
    fireEvent.click(screen.getByText('stub archive folder'));
    await waitFor(() => expect(useEmailStore.getState().selectedMailbox).toBe('archive'));
    expect(fetchEmails.mock.calls.filter(([, mailboxId]) => mailboxId === 'archive')).toHaveLength(1);

    fireEvent.click(screen.getByText('stub open m2'));
    await waitFor(() => expect(selectedId()).toBe('m2'));
    await waitFor(() => expect(screen.getByTestId('viewer')).toHaveTextContent('reading m2'));
  });

  it('waits for the reply to finish closing before leaving the message', async () => {
    let finishClose: () => void = () => {};
    composerClose.request.mockImplementation((afterClose?: () => void) => {
      finishClose = () => { composerClose.onClose?.(); afterClose?.(); };
    });
    render(<MailApp />);
    await waitFor(() => expect(screen.getByTestId('viewer')).toHaveTextContent('reading m1'));
    await openReply();

    await clickBack();

    expect(composerClose.request).toHaveBeenCalledTimes(1);
    expect(selectedId()).toBe('m1');
    expect(composer()).not.toBeNull();
    expect(screen.getByTestId('viewer')).toHaveTextContent('reading m1');
    expect(listPane()).toHaveAttribute('inert');

    act(() => finishClose());
    await waitFor(() => expect(selectedId()).toBeNull());
    expect(composer()).toBeNull();
    expect(listPane()).not.toHaveAttribute('inert');
    expect(listPane().className).not.toContain('desk:invisible');
  });

  it('stays on the message with the reply open when closing it is cancelled, and Back works after', async () => {
    composerClose.request.mockImplementationOnce(() => {});
    render(<MailApp />);
    await waitFor(() => expect(screen.getByTestId('viewer')).toHaveTextContent('reading m1'));
    await openReply();

    await clickBack();

    expect(composerClose.request).toHaveBeenCalledTimes(1);
    expect(selectedId()).toBe('m1');
    expect(composer()).not.toBeNull();
    expect(screen.getByTestId('viewer')).toHaveTextContent('reading m1');
    expect(screen.getByTestId('viewer')).not.toHaveTextContent('No conversation selected');
    expect(readerPane().className).not.toContain('desk:hidden');

    await clickBack();
    expect(composerClose.request).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(selectedId()).toBeNull());
    expect(composer()).toBeNull();
    expect(listPane()).not.toHaveAttribute('inert');
    expect(listPane().className).not.toContain('desk:invisible');
  });

  it('closes the message on Back once the reply was closed with its X first', async () => {
    render(<MailApp />);
    await waitFor(() => expect(screen.getByTestId('viewer')).toHaveTextContent('reading m1'));
    await openReply();

    fireEvent.click(screen.getByText('stub close composer'));
    await waitFor(() => expect(composer()).toBeNull());
    expect(selectedId()).toBe('m1');
    expect(screen.getByTestId('viewer')).toHaveTextContent('reading m1');

    await clickBack();

    expect(composerClose.request).not.toHaveBeenCalled();
    expect(selectedId()).toBeNull();
    expect(listPane()).not.toHaveAttribute('inert');
    expect(listPane().className).not.toContain('desk:invisible');
    expect(readerPane().className).toContain('desk:hidden');
  });

  it('keeps the message picked in the list when opened in a Pro tab, and the list usable', async () => {
    render(
      <EmbeddedContext.Provider value>
        <MailApp />
      </EmbeddedContext.Provider>,
    );
    await waitFor(() => expect(screen.getByTestId('viewer')).toHaveTextContent('reading m1'));
    await openReply();
    expect(listPane()).toHaveAttribute('inert');

    await clickBack();

    expect(composerClose.request).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(composer()).toBeNull());
    // Back in the list with the row still picked, as Back without a reply does.
    expect(selectedId()).toBe('m1');
    expect(listPane()).not.toHaveAttribute('inert');
    expect(listPane().className).not.toContain('desk:invisible');
    expect(readerPane().className).toContain('desk:hidden');
    expect(document.querySelectorAll('[data-pane="reader"]')).toHaveLength(1);

    fireEvent.click(screen.getByText('stub open m1'));
    await waitFor(() => expect(screen.getByTestId('viewer')).toHaveTextContent('reading m1'));
    await clickBack();
    await waitFor(() => expect(listPane()).not.toHaveAttribute('inert'));
    expect(listPane().className).not.toContain('desk:invisible');
  });

  it('opens an undone reply in a compose tab after Back in a Pro tab instead of docking over an empty reader', async () => {
    render(
      <EmbeddedContext.Provider value>
        <MailApp />
      </EmbeddedContext.Provider>,
    );
    await waitFor(() => expect(screen.getByTestId('viewer')).toHaveTextContent('reading m1'));
    await openReply();
    const restore = composerClose.restoreDiscarded!;

    await clickBack();
    await waitFor(() => expect(composer()).toBeNull());
    expect(selectedId()).toBe('m1');
    expect(listPane()).not.toHaveAttribute('inert');

    await act(async () => {
      restore({ mode: 'reply', subject: 'Re: m1', body: '<p>Draft text</p>' });
    });

    await waitFor(() => {
      expect(useProTabStore.getState().tabs.filter((tab) => tab.kind === 'compose')).toHaveLength(1);
    });
    expect(document.querySelector('[data-reply-dock]')).toBeNull();
    expect(listPane()).not.toHaveAttribute('inert');
  });

  it('closes the docked reply when marking the message unread returns to the list', async () => {
    useSettingsStore.setState({ afterMessageAction: 'list' } as never);
    render(<MailApp />);
    await waitFor(() => expect(screen.getByTestId('viewer')).toHaveTextContent('reading m1'));
    await openReply();

    fireEvent.click(screen.getByText('stub mark unread'));

    await waitFor(() => expect(composerClose.request).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(selectedId()).toBeNull());
    expect(composer()).toBeNull();
    expect(document.querySelector('[data-reply-dock]')).toBeNull();
    expect(listPane()).not.toHaveAttribute('inert');
    expect(readerPane().className).toContain('desk:hidden');
  });

  it('keeps a Mountain View floating compose window open when pressing Back on a message', async () => {
    useSettingsStore.setState({ interfaceLayout: 'mountain-view', mailLayout: 'focus' } as never);
    render(<MailApp />);
    await waitFor(() => expect(screen.getByTestId('viewer')).toHaveTextContent('reading m1'));
    fireEvent.click(screen.getByText('stub compose'));
    await waitFor(() => expect(composer()).not.toBeNull());
    await waitFor(() => expect(composerClose.offered).toBe(true));

    await clickBack();

    expect(composerClose.request).not.toHaveBeenCalled();
    expect(composer()).not.toBeNull();
    expect(listPane()).not.toHaveAttribute('inert');
  });
});
