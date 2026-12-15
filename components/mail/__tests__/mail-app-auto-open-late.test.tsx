import React, { Suspense, lazy } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { RequestTimeoutError } from '@/lib/jmap/core/errors';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { usePluginStore } from '@/stores/plugin-store';
import { useThemeStore } from '@/stores/theme-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { dispatchApiCall } from '@/lib/plugin-sandbox/host-api';
import { resetOpenEmail } from '@/lib/plugin-sandbox/open-email';
import type { InstalledPlugin } from '@/lib/plugin-types';

// A message selected without its body (the neighbour after a delete) is
// fetched by the reader itself. When another message was opened while that
// fetch was on its way, its late answer brought the first message back into
// the reader over the one the user had opened.

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: (props: { email: { subject?: string } | null; emptyPaneContent?: React.ReactNode }) => <div>{props.email ? `reader: ${props.email.subject}` : (props.emptyPaneContent ?? 'empty pane')}</div>,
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
  useMediaQuery: () => false,
  useIsDesktop: () => true,
}));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));
vi.mock('@/components/email/email-list', () => ({ EmailList: () => <div>message list</div> }));

const { MailApp } = await import('../mail-app');

const inbox = {
  id: 'inbox', originalId: 'inbox', name: 'Inbox', role: 'inbox', accountId: 'acc', isShared: false,
  sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0, isSubscribed: true,
} as Mailbox;

const folder = (id: string, role: string) => ({ ...inbox, id, originalId: id, name: role, role }) as Mailbox;
const FOLDERS = [inbox, folder('trash', 'trash'), folder('archive', 'archive')];

const message = (id: string, subject: string, body = true) => ({
  id, threadId: `t-${id}`, subject, receivedAt: '2026-12-01T10:00:00Z', keywords: { $seen: true },
  mailboxIds: { inbox: true }, from: [{ email: 'x@example.org' }],
  ...(body ? { bodyValues: {} } : {}),
}) as unknown as Email;

const plugin = {
  id: 'p1', name: 'Plugin One', version: '1.0.0', author: '', description: '', type: 'hook',
  permissions: ['email:read'], entrypoint: 'index.js', enabled: true, status: 'running', settings: {}, managed: true,
} as InstalledPlugin;

const SUBJECTS: Record<string, string> = { first: 'First', second: 'Second', third: 'Third', fourth: 'Fourth', bad: 'Bad' };
/** Ids whose body answers only when released; `bad` always fails. */
let held: Map<string, () => void>;
/**
 * Ids whose request fails the way the real client's does: by default it
 * answers null, with throwOnError it throws (lib/jmap/mail-lists.ts).
 */
const FAILURES: Record<string, () => Error> = {
  off: () => new TypeError('Failed to fetch'),
  slow: () => new RequestTimeoutError(30_000),
  down: () => new Error('Server answered 502'),
};
const getEmailImpl = (id: string, _accountId?: string, options?: { throwOnError?: boolean }): Promise<Email> => {
  if (FAILURES[id]) return options?.throwOnError ? Promise.reject(FAILURES[id]()) : Promise.resolve(null as unknown as Email);
  if (id === 'bad') return Promise.reject(new Error('Server broke'));
  if (id === 'gone') return Promise.resolve(null as unknown as Email);
  if (held.has(id)) return new Promise<Email>((resolve) => { held.set(id, () => resolve(message(id, SUBJECTS[id]))); });
  return Promise.resolve(message(id, SUBJECTS[id] ?? id));
};
const getEmail = vi.fn(getEmailImpl);
const release = async (...ids: string[]) => {
  await act(async () => {
    for (const id of ids) held.get(id)!();
    await new Promise((r) => setTimeout(r, 20));
  });
};
const fetchedIds = () => getEmail.mock.calls.map((call) => call[0]);

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  clearAllHooks();
  resetOpenEmail();
  getEmail.mockReset().mockImplementation(getEmailImpl);
  held = new Map([['first', () => {}]]);
  const client = {
    moveToTrash: vi.fn().mockResolvedValue(undefined),
    moveEmail: vi.fn().mockResolvedValue(undefined),
    batchMoveEmails: vi.fn().mockResolvedValue(undefined),
    getAccountId: () => 'acc', getUsername: () => 'a@example.org',
    getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null,
    getMailboxes: vi.fn().mockResolvedValue(FOLDERS),
    getEmail,
    getSharedAccounts: () => [{ id: 'acc', name: 'acc', isPrimary: true, capabilities: { mail: true } }],
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined) as never,
    getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useSettingsStore.setState({ enableUnifiedMailbox: false, mailLayout: 'split', archiveMode: 'single', deleteAction: 'trash' } as never);
  useEmailStore.setState({
    emails: ['first', 'second', 'third', 'fourth', 'bad'].map((id) => message(id, SUBJECTS[id], false)),
    selectedEmail: null, selectedMailbox: 'inbox', selectedKeyword: null, mailboxes: FOLDERS,
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
    selectedEmailKeys: new Set(),
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
  } as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a message selected without its body', () => {
  it('stays out of the reader when another message opened before its body arrived', async () => {
    render(<MailApp />);
    await screen.findByText('message list', {}, { timeout: 5000 });

    // Selected the way a delete selects the neighbour: the list row, no body.
    act(() => { useEmailStore.getState().selectEmail(message('first', 'First', false)); });
    expect(getEmail.mock.calls.map((call) => call[0])).toContain('first');

    await act(async () => {
      await dispatchApiCall(plugin, 'ui.openEmail', [{ id: 'second' }]).catch(() => {});
    });
    expect(await screen.findByText('reader: Second')).toBeTruthy();

    await act(async () => {
      held.get('first')!();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(useEmailStore.getState().selectedEmail?.id).toBe('second');
    expect(useEmailStore.getState().isLoadingEmail).toBe(false);
    expect(screen.getByText('reader: Second')).toBeTruthy();
  });

  it('still shows its body when nothing else was opened meanwhile', async () => {
    render(<MailApp />);
    await screen.findByText('message list', {}, { timeout: 5000 });
    act(() => { useEmailStore.getState().selectEmail(message('first', 'First', false)); });
    expect(useEmailStore.getState().isLoadingEmail).toBe(true);
    await act(async () => {
      held.get('first')!();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(useEmailStore.getState().selectedEmail?.bodyValues).toBeDefined();
    expect(useEmailStore.getState().isLoadingEmail).toBe(false);
  });
});

describe('a message the store moves the reader to while a body is on its way', () => {
  const store = () => useEmailStore.getState();
  const client = () => useAuthStore.getState().client as never;
  const shown = () => store().selectedEmail;
  const mount = async () => {
    render(<MailApp />);
    await screen.findByText('message list', {}, { timeout: 5000 });
    act(() => { store().selectEmail(message('first', 'First', false)); });
  };

  it('gets its body after two deletes in a row', async () => {
    held.set('second', () => {});
    await mount();
    await act(async () => { await store().deleteEmail(client(), 'first'); });
    expect(shown()?.id).toBe('second');
    await act(async () => { await store().deleteEmail(client(), 'second'); });
    expect(shown()?.id).toBe('third');
    await release('first', 'second');
    expect(shown()?.id).toBe('third');
    expect(shown()?.bodyValues).toBeDefined();
    expect(store().isLoadingEmail).toBe(false);
    expect(screen.getByText('reader: Third')).toBeTruthy();
  });

  it('gets its body after two archives in a row', async () => {
    held.set('second', () => {});
    await mount();
    await act(async () => { await store().moveToMailbox(client(), 'first', 'archive'); });
    await act(async () => { await store().moveToMailbox(client(), 'second', 'archive'); });
    expect(shown()?.id).toBe('third');
    await release('first', 'second');
    expect(shown()?.id).toBe('third');
    expect(shown()?.bodyValues).toBeDefined();
    expect(store().isLoadingEmail).toBe(false);
  });

  it('shows the message opened after a delete (j) with its body', async () => {
    await mount();
    await act(async () => { await store().deleteEmail(client(), 'first'); });
    await act(async () => { await dispatchApiCall(plugin, 'ui.openEmail', [{ id: 'fourth' }]).catch(() => {}); });
    await release('first');
    expect(shown()?.id).toBe('fourth');
    expect(shown()?.bodyValues).toBeDefined();
    expect(store().isLoadingEmail).toBe(false);
  });

  it('ends on the last message of a held-down j with its body', async () => {
    held.set('second', () => {});
    await mount();
    // Each key opens the next message before the last one answered.
    for (const id of ['second', 'third', 'fourth']) {
      await act(async () => {
        void dispatchApiCall(plugin, 'ui.openEmail', [{ id }]).catch(() => {});
        await new Promise((r) => setTimeout(r, 5));
      });
    }
    await release('first', 'second');
    expect(shown()?.id).toBe('fourth');
    expect(shown()?.bodyValues).toBeDefined();
    expect(store().isLoadingEmail).toBe(false);
  });

  it('asks once for a body that fails, says so, and does not try again by itself', async () => {
    render(<MailApp />);
    await screen.findByText('message list', {}, { timeout: 5000 });
    await act(async () => {
      store().selectEmail(message('bad', 'Bad', false));
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(fetchedIds().filter((id) => id === 'bad')).toHaveLength(1);
    expect(store().error).toBe('Server broke');
    expect(store().isLoadingEmail).toBe(false);
    // The reader says it could not load the message, with Retry, which asks again.
    expect(screen.getByText('reader_failed')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /retry/i }));
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(fetchedIds().filter((id) => id === 'bad')).toHaveLength(2);
  });
});

describe('a body that arrives after a login switch', () => {
  it('stays out of a message of the login switched to that has the same id', async () => {
    render(<MailApp />);
    await screen.findByText('message list', {}, { timeout: 5000 });
    act(() => { useEmailStore.getState().selectEmail(message('first', 'First', false)); });
    expect(useEmailStore.getState().isLoadingEmail).toBe(true);
    const otherGet = vi.fn(async (id: string) => message(id, 'Other login'));
    const other = { ...useAuthStore.getState().client, getEmail: otherGet };
    act(() => {
      useAuthStore.setState({
        client: other as never, activeAccountId: 'login-b',
        getClientForAccount: (id: string) => (id === 'login-b' ? other : undefined) as never,
      });
      // The login switched to has a message with the same bare id.
      useEmailStore.setState({ selectedEmail: message('first', 'Other login', false) } as never);
    });
    await release('first');
    expect(useEmailStore.getState().selectedEmail?.subject).toBe('Other login');
    expect(otherGet.mock.calls.map((call) => call[0])).toContain('first');
    expect(useEmailStore.getState().selectedEmail?.bodyValues).toBeDefined();
  });
});

describe('a message of a login that has no client', () => {
  it('is asked for at most once, without a loop', async () => {
    render(<MailApp />);
    await screen.findByText('message list', {}, { timeout: 5000 });
    await act(async () => {
      useEmailStore.getState().selectEmail({ ...message('third', 'Third', false), sourceClientAccountId: 'login-gone' } as Email);
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(fetchedIds().filter((id) => id === 'third').length).toBeLessThanOrEqual(1);
    expect(useEmailStore.getState().isLoadingEmail).toBe(false);
  }, 10_000);
});

describe('a login switch while a body is on its way', () => {
  it('asks for the bodyless message the login switched to puts back only once', async () => {
    const store = () => useEmailStore.getState();
    const mine = new Map<string, () => void>();
    getEmail.mockImplementation((id: string) => new Promise<Email>((resolve) => { mine.set(id, () => resolve(message(id, SUBJECTS[id] ?? id))); }));
    const otherPending = new Map<string, () => void>();
    const otherGet = vi.fn((id: string) => new Promise<Email>((resolve) => { otherPending.set(id, () => resolve(message(id, `Other ${id}`))); }));
    render(<MailApp />);
    await screen.findByText('message list', {}, { timeout: 5000 });
    act(() => { store().selectEmail(message('first', 'First', false)); });
    await act(async () => { await store().deleteEmail(useAuthStore.getState().client as never, 'first'); });
    expect(store().selectedEmail?.id).toBe('second');
    const other = { ...(useAuthStore.getState().client as object), getEmail: otherGet };
    act(() => {
      // What a switch does: the stores are reset (loading flag off), the login
      // switched to gets its client, and its snapshot puts back the row it had
      // open, still without its body.
      useEmailStore.setState({ selectedEmail: null, isLoadingEmail: false } as never);
      useAuthStore.setState({
        client: other as never, activeAccountId: 'login-b',
        getClientForAccount: (id: string) => (id === 'login-b' ? other : undefined) as never,
      });
      useEmailStore.setState({ selectedEmail: message('xrow', 'Restored', false), emails: [message('xrow', 'Restored', false)] } as never);
    });
    await act(async () => { mine.get('first')!(); await new Promise((r) => setTimeout(r, 20)); });
    const asked = otherGet.mock.calls.filter((c) => c[0] === 'xrow').length;
    await act(async () => { for (const go of otherPending.values()) go(); await new Promise((r) => setTimeout(r, 20)); });
    expect(asked).toBe(1);
    expect(store().selectedEmail?.id).toBe('xrow');
    expect(store().selectedEmail?.bodyValues).toBeDefined();
    expect(store().isLoadingEmail).toBe(false);
  });
});

describe('requests on the plain paths', () => {
  it('asks once per message for a click, j/k and an open from search', async () => {
    useEmailStore.setState({ searchQuery: 'from:x' } as never);
    render(<MailApp />);
    await screen.findByText('message list', {}, { timeout: 5000 });
    for (const id of ['second', 'third', 'second', 'fourth']) {
      await act(async () => { await dispatchApiCall(plugin, 'ui.openEmail', [{ id }]).catch(() => {}); });
    }
    expect(fetchedIds()).toEqual(['second', 'third', 'second', 'fourth']);
    expect(useEmailStore.getState().isLoadingEmail).toBe(false);
  });
});

describe('a message the store selects that the server no longer has', () => {
  it('leaves the reader as a click on a gone message does, without a failure', async () => {
    render(<MailApp />);
    await screen.findByText('message list', {}, { timeout: 5000 });
    await act(async () => {
      useEmailStore.getState().selectEmail(message('gone', 'Gone', false));
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(useEmailStore.getState().selectedEmail).toBeNull();
    expect(useEmailStore.getState().isLoadingEmail).toBe(false);
    expect(screen.queryByText('reader_failed')).toBeNull();
    expect(screen.queryByText('reader: Gone')).toBeNull();
  });
});

describe('a body that did not come, with a client that answers as the real one', () => {
  const setOnline = (online: boolean) => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
    window.dispatchEvent(new Event(online ? 'online' : 'offline'));
  };
  afterEach(() => setOnline(true));
  const mount = async () => {
    render(<MailApp />);
    await screen.findByText('message list', {}, { timeout: 5000 });
  };
  const storeSelects = async (id: string) => {
    await act(async () => {
      useEmailStore.getState().selectEmail(message(id, id, false));
      await new Promise((r) => setTimeout(r, 30));
    });
  };
  const clickOpens = async (id: string) => {
    await act(async () => { await dispatchApiCall(plugin, 'ui.openEmail', [{ id }]).catch(() => {}); });
  };

  describe('on a message the store put in the reader', () => {
    it('says it needs a connection when offline', async () => {
      await mount();
      act(() => setOnline(false));
      await storeSelects('off');
      expect(screen.getByText('reader_offline')).toBeTruthy();
    });

    it.each(['slow', 'down'])('says it could not be loaded, with Retry, when the request fails (%s)', async (id) => {
      await mount();
      await storeSelects(id);
      expect(screen.getByText('reader_failed')).toBeTruthy();
      expect(screen.getByRole('button', { name: /retry/i })).toBeTruthy();
    });

    it('lets go of it, without a notice, when the account has no such message', async () => {
      await mount();
      await storeSelects('gone');
      expect(useEmailStore.getState().selectedEmail).toBeNull();
      expect(screen.queryByText('reader_failed')).toBeNull();
      expect(screen.queryByText('reader_offline')).toBeNull();
    });
  });

  describe('on a message clicked', () => {
    it('says it needs a connection when offline', async () => {
      await mount();
      act(() => setOnline(false));
      await clickOpens('off');
      expect(screen.getByText('reader_offline')).toBeTruthy();
    });

    it.each(['slow', 'down'])('goes back to the message before when the request fails (%s)', async (id) => {
      await mount();
      await clickOpens('second');
      expect(screen.getByText('reader: Second')).toBeTruthy();
      await clickOpens(id);
      expect(screen.getByText('reader: Second')).toBeTruthy();
      expect(screen.queryByText('reader_failed')).toBeNull();
    });

    it.each(['slow', 'down'])('says it could not be loaded with nothing to go back to (%s)', async (id) => {
      await mount();
      await clickOpens(id);
      expect(screen.getByText('reader_failed')).toBeTruthy();
    });

    it('goes back to the message before, without a notice, when the account has no such message', async () => {
      await mount();
      await clickOpens('second');
      await clickOpens('gone');
      expect(screen.getByText('reader: Second')).toBeTruthy();
      expect(screen.queryByText('reader_failed')).toBeNull();
    });
  });
});
