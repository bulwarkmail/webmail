import React, { Suspense, lazy, useEffect, useRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { usePluginStore } from '@/stores/plugin-store';
import { useThemeStore } from '@/stores/theme-store';
import { useToastStore } from '@/stores/toast-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { forgetEmailPrefetches } from '@/lib/email-prefetch';

// #2010: Mountain View's conversation can arrive before the opened message.
// The reader then unfolds the newest card and loads its body; the open, once
// its own message came back, wrote the conversation again without that body,
// and the card stayed a loading placeholder.

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
type ViewerProps = { mvConversation?: Email[]; onLoadConversationEmail?: (email: Email) => void };
// Like the reader's conversation card: asks once for a body it doesn't have.
function Card({ email, onLoad }: { email: Email; onLoad?: (email: Email) => void }) {
  const asked = useRef(false);
  useEffect(() => {
    if (email.bodyValues || asked.current || !onLoad) return;
    asked.current = true;
    onLoad(email);
  }, [email, onLoad]);
  return <li>{`${email.id}: ${email.bodyValues ? 'body' : 'placeholder'}`}</li>;
}
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: ({ mvConversation, onLoadConversationEmail }: ViewerProps) => (
    <ul>
      {(mvConversation ?? []).filter((e) => e.id === 'newest').map((e) => (
        <Card key={e.id} email={e} onLoad={onLoadConversationEmail} />
      ))}
    </ul>
  ),
}));
vi.mock('@/components/email/email-composer', () => ({ EmailComposer: () => null }));
vi.mock('@/components/layout/sidebar', () => ({ Sidebar: () => null }));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/calendar-event-notification-toaster', () => ({ CalendarEventNotificationToaster: () => null }));
vi.mock('@/components/layout/share-notification-toaster', () => ({ ShareNotificationToaster: () => null }));
vi.mock('@/components/layout/mobile-header', () => ({ MobileHeader: () => null }));
vi.mock('@/components/layout/mv-top-bar', () => ({ MvTopBar: () => null }));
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
    <button onClick={() => onEmailSelect?.(emails[0])}>stub open first row</button>
  ),
}));

const { MailApp } = await import('../mail-app');

const inbox = {
  id: 'inbox', name: 'Inbox', role: 'inbox', sortOrder: 0, totalEmails: 1, unreadEmails: 0,
  totalThreads: 1, unreadThreads: 0, isSubscribed: true,
} as Mailbox;
const message = (id: string, minute: number, withBody: boolean) => ({
  id, threadId: 't1', subject: id, receivedAt: new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString(),
  keywords: { $seen: true }, mailboxIds: { inbox: true },
  ...(withBody ? {
    textBody: [{ partId: '1', type: 'text/plain' }],
    bodyValues: { '1': { value: `${id} text`, isTruncated: false, isEncodingProblem: false } },
  } : {}),
}) as unknown as Email;

let releaseOpened: () => void;
let client: Record<string, ReturnType<typeof vi.fn> | (() => unknown)>;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  clearAllHooks();
  forgetEmailPrefetches();
  const opened = new Promise<Email>((resolve) => { releaseOpened = () => resolve(message('opened', 10, true)); });
  client = {
    getAccountId: () => 'acc', getUsername: () => 'a@example.org',
    getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null,
    getMailboxes: vi.fn().mockResolvedValue([inbox]),
    // The conversation comes back at once, the opened message only later.
    getThread: vi.fn(async () => ({ id: 't1', emailIds: ['opened', 'newest'] })),
    getSomeEmails: vi.fn(async () => [message('opened', 10, false), message('newest', 20, false)]),
    getEmail: vi.fn((id: string) => (id === 'opened' ? opened : Promise.resolve(message(id, 20, true)))),
    markAsRead: vi.fn().mockResolvedValue(undefined),
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined) as never,
    getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useSettingsStore.setState({ enableUnifiedMailbox: false, interfaceLayout: 'mountain-view', mailLayout: 'focus' } as never);
  useEmailStore.setState({
    emails: [message('opened', 10, false)], selectedEmail: null, selectedMailbox: 'inbox', selectedKeyword: null,
    mailboxes: [inbox], viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
    selectedEmailKeys: new Set(), unreadSection: null, listRows: null, threadEmailCounts: new Map(),
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
  } as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Mountain View conversation bodies (#2010)', () => {
  it('shows the body a card asks for as the conversation comes with the opened message', async () => {
    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub open first row', {}, { timeout: 5000 }));
    // The conversation is in hand well within the open's wait for it.
    await act(async () => { releaseOpened(); });

    expect(await screen.findByText('newest: body')).toBeInTheDocument();
  });

  it('keeps the body a card loaded while the opened message was still on its way', async () => {
    // A row on screen without its body yet: the conversation loads around it.
    useEmailStore.setState({ selectedEmail: message('opened', 10, false) });
    render(<MailApp />);
    expect(await screen.findByText('newest: body', {}, { timeout: 5000 })).toBeInTheDocument();

    fireEvent.click(screen.getByText('stub open first row'));
    await act(async () => { releaseOpened(); });
    await act(async () => {});

    expect(screen.getByText('newest: body')).toBeInTheDocument();
  });
});
