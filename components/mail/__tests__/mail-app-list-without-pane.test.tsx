import React, { Suspense, lazy } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { usePluginStore } from '@/stores/plugin-store';
import { useThemeStore } from '@/stores/theme-store';
import { useSourceRequestStore } from '@/hooks/use-message-file-actions';
import { useProTabStore } from '@/stores/pro-tab-store';
import { openInMailTab, useProMailPlaceStore, restoreProMailPlace } from '@/stores/pro-mail-place-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { EmbeddedContext } from '@/hooks/use-is-embedded';
import { PaneIdContext, ProTabFocusContext } from '@/hooks/use-pane-context';
import { PaneSizeContext } from '@/hooks/use-pane-size';
import { forgetEmailPrefetches } from '@/lib/email-prefetch';

// Tabs: a list with no reading pane beside it. A click opens the message in the list's
// place, a double click in a tab, and the way back leaves the list on the message's row.

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: ({ email, onBack, emptyPaneContent }: { email: Email | null; onBack: () => void; emptyPaneContent?: React.ReactNode }) => (
    <div><output aria-label="reader">{email?.id ?? ''}</output><button onClick={onBack}>stub back</button>{emptyPaneContent}</div>
  ),
}));
vi.mock('@/components/email/email-composer', () => ({ EmailComposer: () => null }));
vi.mock('@/components/layout/sidebar', () => ({ Sidebar: () => null }));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/calendar-event-notification-toaster', () => ({ CalendarEventNotificationToaster: () => null }));
vi.mock('@/components/layout/share-notification-toaster', () => ({ ShareNotificationToaster: () => null }));
vi.mock('@/components/layout/mobile-header', () => ({ MobileHeader: () => null }));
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
  useMediaQuery: () => false, useIsDesktop: () => true, atLeast: (px: number) => `(width >= ${px}px)`,
}));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));
type ListProps = { emails: Email[]; onEmailSelect: (email: Email) => void; onEmailDoubleClick: (email: Email) => void; onViewSource: (email: Email) => void; selectedEmailKey?: string };
vi.mock('@/components/email/email-list', () => ({
  EmailList: ({ emails, onEmailSelect, onEmailDoubleClick, onViewSource, selectedEmailKey }: ListProps) => (
    <div data-message-list="" tabIndex={-1}>
      <button onClick={() => onViewSource(emails[1])}>stub source</button>
      <output aria-label="marked">{selectedEmailKey ?? ''}</output>
      {emails.map((email) => (
        <div key={email.id} role="row" onClick={() => onEmailSelect(email)} onDoubleClick={() => onEmailDoubleClick(email)}>{`row ${email.id}`}</div>
      ))}
    </div>
  ),
}));

const { MailApp } = await import('../mail-app');

const inbox = { id: 'inbox', name: 'inbox', role: 'inbox', sortOrder: 0, totalEmails: 3, unreadEmails: 3, isSubscribed: true } as Mailbox;
const mail = (id: string, keywords = {}) => ({
  id, threadId: `t-${id}`, subject: id, receivedAt: '2026-12-01T10:00:00Z', keywords, mailboxIds: { inbox: true },
}) as unknown as Email;
const getEmail = vi.fn();
const markAsRead = vi.fn();

const page = (width: number) => (
  <EmbeddedContext.Provider value>
    <PaneIdContext.Provider value="main">
      <PaneSizeContext.Provider value={width}>
        <ProTabFocusContext.Provider value><MailApp /></ProTabFocusContext.Provider>
      </PaneSizeContext.Provider>
    </PaneIdContext.Provider>
  </EmbeddedContext.Provider>
);
async function show(width = 728) {
  const view = render(page(width));
  await screen.findByText('row m1', {}, { timeout: 5000 });
  await screen.findByLabelText('reader', {}, { timeout: 5000 });
  return view;
}
const settle = () => act(async () => { await Promise.resolve(); });
const click = async (id: string, detail = 1) => { fireEvent.click(screen.getByText(`row ${id}`), { detail }); await settle(); };
const listPane = () => screen.getByText('row m1').closest('section')!;
const reader = () => screen.getByLabelText('reader').textContent;
const marked = () => screen.getByLabelText('marked').textContent;
const press = async (key: string, on: Element | Window = window) => { await act(async () => { fireEvent.keyDown(on, { key }); }); };
const emailTabs = () => useProTabStore.getState().tabs.filter((tab) => tab.kind === 'email').map((tab) => tab.emailData?.emailId);
/** What Bolt sets for the list. */
const BOLT = { desktopClicks: true, keySet: 'thunderbird', showConversationInReader: false, disableThreading: true };
const STANDARD = { desktopClicks: false, keySet: 'bulwark', showConversationInReader: true, disableThreading: false };

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  forgetEmailPrefetches();
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  getEmail.mockReset().mockImplementation(async (id: string) => ({ ...mail(id), bodyValues: {} }));
  markAsRead.mockReset().mockResolvedValue(true);
  const client = {
    getAccountId: () => 'acc', getUsername: () => 'a@example.org', getSieveAccountId: () => null, hasDelayedSend: () => false,
    getSession: () => null, getMailboxes: vi.fn().mockResolvedValue([inbox]), getEmail, getThreadEmails: vi.fn().mockResolvedValue([]), getThread: vi.fn().mockResolvedValue(null),
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: () => client as never, getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useProTabStore.setState({
    tabs: [{ id: 'home-mail', kind: 'mail', labelKey: 'mail', closeable: false, paneId: 'main' }], activeTabId: 'home-mail',
    activeSplitTabId: null, focusedPaneId: 'main', loadedTabIds: ['home-mail'], tabHistory: ['home-mail'], closedTabs: [],
  });
  useSettingsStore.setState({ ...BOLT, mailLayout: 'split', interfaceLayout: 'default', enableUnifiedMailbox: false, markAsReadDelay: 0, singleKeyShortcuts: true } as never);
  useEmailStore.setState({
    emails: [mail('m1'), mail('m2'), mail('m3')], selectedEmail: null, selectedMailbox: 'inbox', selectedKeyword: null, mailboxes: [inbox],
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null, isScheduledView: false, isLoadingEmail: false,
    isLoading: false, searchQuery: '', searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '', selectedEmailKeys: new Set(), listRows: null, markAsRead,
    threadEmailCounts: new Map([['t-m1', 1], ['t-m2', 1], ['t-m3', 1]]),
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined), fetchQuota: vi.fn().mockResolvedValue(undefined),
    fetchTagCounts: vi.fn().mockResolvedValue(undefined), refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
  } as never);
});
afterEach(() => {
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each([['a desktop program\'s clicks', BOLT], ['Bulwark\'s own', STANDARD]])('a list without a reading pane, with %s', (_, settings) => {
  beforeEach(() => useSettingsStore.setState(settings as never));

  it.each([['too narrow for one', 728, 'split'], ['with the pane turned off', 1200, 'focus']])('opens a message with a click, %s', async (_name, width, mailLayout) => {
    useSettingsStore.setState({ mailLayout } as never);
    await show(width as number);
    await click('m2');
    expect(reader()).toBe('m2');
    expect(listPane().className).toContain('desk:absolute');
  });

  it('keeps the list under the mouse for the second click, which opens a tab and leaves the list', async () => {
    await show();
    await click('m2');
    expect(listPane().inert).toBeFalsy();
    await click('m2', 2);
    await act(async () => { fireEvent.doubleClick(screen.getByText('row m2')); });
    expect(emailTabs()).toEqual(['m2']);
    expect(reader()).toBe('');
    expect(listPane().className).not.toContain('desk:absolute');
  });

  it('lets go of the mouse once it moves on', async () => {
    await show();
    await click('m2');
    act(() => { window.dispatchEvent(new MouseEvent('pointermove', { clientX: 40, clientY: 40 })); });
    expect(listPane().className).toContain('desk:invisible');
  });

  it.each(['Back', 'Escape', 'the browser'])('goes back to the row with %s, and to the message again with Forward', async (way) => {
    await show();
    await click('m2');
    act(() => { window.dispatchEvent(new MouseEvent('pointermove', { clientX: 40, clientY: 40 })); });
    const place = useProMailPlaceStore.getState().place!;
    expect(place.emailId).toBe('m2');
    const go = (emailId: string | null) => act(async () => {
      await restoreProMailPlace({ ...place, emailId, emailKey: emailId ? place.emailKey : null, threadId: null, composerOpen: false, sidebarOpen: false });
    });
    if (way === 'Back') fireEvent.click(screen.getByText('stub back'));
    else if (way === 'Escape') await press('Escape');
    else await go(null);
    expect(reader()).toBe('');
    expect(marked()).toBe('m2');
    // The address names the folder again, so a reload shows the list.
    const { place: now } = useProMailPlaceStore.getState();
    expect(openInMailTab(now, 'inbox', useEmailStore.getState().selectedEmail)).toBeNull();
    await go('m2');
    expect(reader()).toBe('m2');
  });

  it('says so when the message does not come, with a way back', async () => {
    getEmail.mockRejectedValue(new Error('no'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await show();
    await click('m2');
    expect(document.querySelector('[data-reader-open-failure]')).not.toBeNull();
    expect(listPane().className).toContain('desk:absolute');
    fireEvent.click(screen.getByText('back_to_list'));
    expect(listPane().className).not.toContain('desk:absolute');
  });
});

describe('a list without a reading pane', () => {
  it('only marks the rows Thunderbird\'s arrows pass, reads none, and opens the marked one with a click', async () => {
    await show();
    await press('f');
    expect(marked()).toBe('m1');
    await press('f');
    expect(marked()).toBe('m2');
    expect(reader()).toBe('');
    expect(markAsRead).not.toHaveBeenCalled();
    await click('m2');
    expect(reader()).toBe('m2');
    expect(markAsRead).toHaveBeenCalled();
  });

  it('opens a message on its source from the menu, and reads it only once its body shows', async () => {
    await show();
    fireEvent.click(screen.getByText('stub source'));
    await settle();
    expect(reader()).toBe('m2');
    expect(useSourceRequestStore.getState().key).toBe('m2');
    expect(markAsRead).not.toHaveBeenCalled();
    // The reader says so when the source gives way to the message.
    act(() => useSourceRequestStore.setState({ key: null, unread: null }));
    expect(markAsRead).toHaveBeenCalledTimes(1);
  });

  it('goes from an open message to the next one with the same key', async () => {
    await show();
    await click('m1');
    await press('f');
    await settle();
    expect(reader()).toBe('m2');
  });

  it('keeps showing the message when the divider makes its pane too narrow, and beside the list again', async () => {
    const view = await show(1200);
    await click('m2');
    view.rerender(page(728));
    expect(reader()).toBe('m2');
    expect(listPane().className).toContain('desk:absolute');
    view.rerender(page(1200));
    expect(reader()).toBe('m2');
  });
});
