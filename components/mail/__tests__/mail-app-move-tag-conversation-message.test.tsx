import React, { Suspense, lazy } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
import { clearUndoHistory, undoLatest } from '@/lib/undo-history';

// #2703: per-message Move and Tag in the reader's conversation use the same
// single-message actions as the list menu and reload the conversation from the
// server on success and Undo.

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));

type ViewerProps = {
  email?: Email | null;
  mvConversation?: Email[];
  onMoveConversationEmail?: (email: Email, mailboxId: string, source: { client: unknown; clientAccountId?: string }) => void;
  onTagConversationEmail?: (email: Email, tagId: string, source: { client: unknown; clientAccountId?: string }) => void;
  onNavigateNext?: () => void;
};

vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: ({ email, mvConversation, onMoveConversationEmail, onTagConversationEmail, onNavigateNext }: ViewerProps) => (
    <div>
      <div data-testid="reader-open">{email ? `${email.id}:${Object.keys(email.mailboxIds).sort().join(',')}` : 'none'}</div>
      <div data-testid="reader-conv">
        {mvConversation
          ? mvConversation.map((e) => `${e.id}[${Object.keys(e.mailboxIds).sort().join(',')}](${Object.keys(e.keywords).filter((k) => k.startsWith('$label:')).sort().join(',')})`).join('|')
          : 'alone'}
      </div>
      {onNavigateNext && <button onClick={onNavigateNext}>next</button>}
      {onMoveConversationEmail && mvConversation?.map((e) => {
        const login = e.sourceClientAccountId ?? 'login-a';
        const src = { client: useAuthStore.getState().getClientForAccount(login) ?? useAuthStore.getState().client, clientAccountId: login, accountId: e.sourceAccountId };
        return (
          <React.Fragment key={`m-${e.id}`}>
            <button onClick={() => onMoveConversationEmail(e, 'archive', src)}>
              move-archive {e.id}
            </button>
            <button onClick={() => onMoveConversationEmail(e, 'b-arch', src)}>
              move-b-arch {e.id}
            </button>
            <button onClick={() => onMoveConversationEmail(e, 'trash', src)}>
              move-trash {e.id}
            </button>
            <button onClick={() => onMoveConversationEmail(e, 'team:archive', src)}>
              move-team {e.id}
            </button>
          </React.Fragment>
        );
      })}
      {onTagConversationEmail && mvConversation?.map((e) => {
        const login = e.sourceClientAccountId ?? 'login-a';
        const src = { client: useAuthStore.getState().getClientForAccount(login) ?? useAuthStore.getState().client, clientAccountId: login, accountId: e.sourceAccountId };
        return (
          <button key={`t-${e.id}`} onClick={() => onTagConversationEmail(e, 'work', src)}>
            tag-work {e.id}
          </button>
        );
      })}
    </div>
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
  useMediaQuery: () => false,
  useIsDesktop: () => true,
}));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));
vi.mock('@/components/email/email-list', () => ({ EmailList: () => <div>message list</div> }));

const { MailApp } = await import('../mail-app');

function mailbox(id: string, name: string, extra: Partial<Mailbox> = {}): Mailbox {
  return {
    id, name, sortOrder: 0, totalEmails: 2, unreadEmails: 0, totalThreads: 2, unreadThreads: 0,
    isSubscribed: true, isShared: false, accountId: 'acc', ...extra,
  } as Mailbox;
}

const folders = [
  mailbox('inbox', 'Inbox', { role: 'inbox' }),
  mailbox('sent', 'Sent', { role: 'sent' }),
  mailbox('archive', 'Archive', { role: 'archive' }),
  mailbox('trash', 'Trash', { role: 'trash' }),
  mailbox('team:archive', 'Archive', { originalId: 't-arch', role: 'archive', isShared: true, accountId: 'team' }),
];

const message = (id: string, threadId: string, minute: number, mailboxIds: Record<string, boolean>, keywords: Record<string, boolean> = {}) => ({
  id, threadId, subject: `Subj ${threadId}`, receivedAt: new Date(Date.UTC(2026, 9, 31, 10, minute)).toISOString(),
  keywords: { $seen: true, ...keywords }, mailboxIds,
}) as unknown as Email;

const m0 = message('m0', 't1', 0, { sent: true });
const m1 = message('m1', 't1', 10, { inbox: true });
const o1 = message('o1', 't2', 20, { inbox: true });

let serverFolders: Map<string, Record<string, boolean>>;
let serverKeywords: Map<string, Record<string, boolean>>;
let client: Record<string, ReturnType<typeof vi.fn> | (() => unknown)>;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  clearAllHooks();
  clearUndoHistory();
  forgetEmailPrefetches();

  const all = [m0, m1, o1];
  serverFolders = new Map(all.map((e) => [e.id, { ...e.mailboxIds }]));
  serverKeywords = new Map(all.map((e) => [e.id, { ...e.keywords }]));
  const onServer = (e: Email): Email => ({
    ...e,
    mailboxIds: { ...serverFolders.get(e.id)! },
    keywords: { ...serverKeywords.get(e.id)! },
  });

  client = {
    getAccountId: () => 'acc',
    getServerUrl: () => 'https://mail.example.org',
    getUsername: () => 'a@example.org',
    getSieveAccountId: () => null,
    hasDelayedSend: () => false,
    getSession: () => null,
    getMailboxes: vi.fn().mockResolvedValue(folders),
    getThread: vi.fn(async (threadId: string) => ({ id: threadId, emailIds: threadId === 't1' ? ['m0', 'm1'] : ['o1'] })),
    getSomeEmails: vi.fn(async (ids: string[]) => all.filter((e) => ids.includes(e.id)).map(onServer)),
    getEmail: vi.fn(async (id: string) => ({ ...onServer(all.find((e) => e.id === id)!), bodyValues: {} })),
    moveEmail: vi.fn(async (id: string, dest: string) => { serverFolders.set(id, { [dest]: true }); }),
    copyEmailAcrossAccounts: vi.fn(async () => 'copied-id'),
    deleteEmail: vi.fn(async () => {}),
    restoreEmails: vi.fn(async (points: { id: string; mailboxIds: Record<string, boolean> }[]) => {
      for (const point of points) serverFolders.set(point.id, { ...point.mailboxIds });
    }),
    batchUpdateKeywords: vi.fn(async (ids: string[], patch: Record<string, true | null>) => {
      for (const id of ids) {
        const next = { ...serverKeywords.get(id)! };
        for (const [ptr, val] of Object.entries(patch)) {
          const name = ptr.replace(/^keywords\//, '');
          if (val) next[name] = true;
          else delete next[name];
        }
        serverKeywords.set(id, next);
      }
    }),
    markAsRead: vi.fn().mockResolvedValue(undefined),
  };

  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined) as never,
    getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useSettingsStore.setState({
    enableUnifiedMailbox: false, interfaceLayout: 'default', mailLayout: 'split', disableThreading: false,
    showConversationInReader: true, returnToListAfterAction: false,
  } as never);
  useEmailStore.setState({
    emails: [m1, o1],
    listRows: [{ key: 'm1', members: ['m1'] }, { key: 'o1', members: ['o1'] }],
    listRowsEmails: [m1, o1],
    selectedEmail: { ...m1, bodyValues: {} },
    selectedMailbox: 'inbox', selectedKeyword: null, mailboxes: folders, viewingAccountId: null,
    accountMailboxes: {}, accountSharedMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
    selectedEmailKeys: new Set(), unreadSection: null,
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
  } as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Move and Tag in a conversation message menu (#2703)', () => {
  it('moves a non-open message, reloads the conversation from the server, and Undo puts it back', async () => {
    render(<MailApp />);
    await waitFor(() => expect(screen.getByTestId('reader-conv')).toHaveTextContent('m0[sent]()|m1[inbox]()'));

    fireEvent.click(screen.getByText('move-archive m0'));
    await waitFor(() => expect(client.moveEmail).toHaveBeenCalledWith('m0', 'archive', undefined));
    await waitFor(() => expect(screen.getByTestId('reader-conv')).toHaveTextContent('m0[archive]()|m1[inbox]()'));

    const undoToast = useToastStore.getState().toasts.find((t) => t.action);
    expect(undoToast?.action).toBeDefined();
    act(() => { undoToast!.action!.onClick(); });

    await waitFor(() => expect(client.restoreEmails).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId('reader-conv')).toHaveTextContent('m0[sent]()|m1[inbox]()'));
  });

  it('switches to the neighbour when moving the open message and restores it on Undo', async () => {
    render(<MailApp />);
    await waitFor(() => expect(screen.getByTestId('reader-conv')).toHaveTextContent('m0[sent]()|m1[inbox]()'));

    fireEvent.click(screen.getByText('move-archive m1'));
    await waitFor(() => expect(client.moveEmail).toHaveBeenCalledWith('m1', 'archive', undefined));
    await waitFor(() => expect(screen.getByTestId('reader-open')).toHaveTextContent('m0:sent'));
    await waitFor(() => expect(screen.getByTestId('reader-conv')).toHaveTextContent('m0[sent]()|m1[archive]()'));

    const undoToast = useToastStore.getState().toasts.find((t) => t.action);
    act(() => { undoToast!.action!.onClick(); });

    await waitFor(() => expect(client.restoreEmails).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId('reader-open')).toHaveTextContent('m1:inbox'));
    await waitFor(() => expect(screen.getByTestId('reader-conv')).toHaveTextContent('m0[sent]()|m1[inbox]()'));
  });

  it('hides a message moved to Trash from the conversation and brings it back on Undo', async () => {
    render(<MailApp />);
    await waitFor(() => expect(screen.getByTestId('reader-conv')).toHaveTextContent('m0[sent]()|m1[inbox]()'));

    fireEvent.click(screen.getByText('move-trash m0'));
    await waitFor(() => expect(client.moveEmail).toHaveBeenCalledWith('m0', 'trash', undefined));
    await waitFor(() => expect(screen.getByTestId('reader-conv')).toHaveTextContent('m1[inbox]()'));

    const undoToast = useToastStore.getState().toasts.find((t) => t.action);
    act(() => { undoToast!.action!.onClick(); });

    await waitFor(() => expect(screen.getByTestId('reader-conv')).toHaveTextContent('m0[sent]()|m1[inbox]()'));
  });

  it('does not pull the user back when a slow cross-account move resolves after opening another conversation', async () => {
    let resolveCopy!: (id: string) => void;
    (client.copyEmailAcrossAccounts as ReturnType<typeof vi.fn>).mockImplementation(
      () => new Promise<string>((resolve) => { resolveCopy = resolve; }),
    );

    render(<MailApp />);
    await waitFor(() => expect(screen.getByTestId('reader-conv')).toHaveTextContent('m0[sent]()|m1[inbox]()'));

    fireEvent.click(screen.getByText('move-team m0'));
    await waitFor(() => expect(client.copyEmailAcrossAccounts).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByText('next'));
    await waitFor(() => expect(screen.getByTestId('reader-open')).toHaveTextContent('o1:inbox'));

    act(() => { resolveCopy('m0-in-team'); });
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.getByTestId('reader-open')).toHaveTextContent('o1:inbox');
  });

  it('leaves the conversation unchanged and shows an error toast when move fails', async () => {
    (client.moveEmail as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('server refused'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    render(<MailApp />);
    await waitFor(() => expect(screen.getByTestId('reader-conv')).toHaveTextContent('m0[sent]()|m1[inbox]()'));

    fireEvent.click(screen.getByText('move-archive m0'));
    await waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.type === 'error')).toBe(true));
    expect(screen.getByTestId('reader-conv')).toHaveTextContent('m0[sent]()|m1[inbox]()');
  });

  it('tags an unlisted conversation message, reloads from the server, and Undo reverts it', async () => {
    render(<MailApp />);
    await waitFor(() => expect(screen.getByTestId('reader-conv')).toHaveTextContent('m0[sent]()|m1[inbox]()'));

    fireEvent.click(screen.getByText('tag-work m0'));
    await waitFor(() => expect(client.batchUpdateKeywords).toHaveBeenCalledWith(['m0'], { 'keywords/$label:work': true }, undefined));
    await waitFor(() => expect(screen.getByTestId('reader-conv')).toHaveTextContent('m0[sent]($label:work)|m1[inbox]()'));

    act(() => { undoLatest(); });
    await waitFor(() => expect(client.batchUpdateKeywords).toHaveBeenCalledWith(['m0'], { 'keywords/$label:work': null }, undefined));
    await waitFor(() => expect(screen.getByTestId('reader-conv')).toHaveTextContent('m0[sent]()|m1[inbox]()'));
  });

  it('routes move and tag of a second login conversation through that login client only', async () => {
    const foldersB = [
      mailbox('b-inbox', 'Inbox', { role: 'inbox', accountId: 'acc-b' }),
      mailbox('b-sent', 'Sent', { role: 'sent', accountId: 'acc-b' }),
      mailbox('b-arch', 'Archive', { role: 'archive', accountId: 'acc-b' }),
    ];
    const b0 = { ...message('b0', 'tb1', 0, { 'b-sent': true }), sourceClientAccountId: 'login-b', sourceAccountId: 'acc-b' } as Email;
    const b1 = { ...message('b1', 'tb1', 10, { 'b-inbox': true }), sourceClientAccountId: 'login-b', sourceAccountId: 'acc-b' } as Email;
    const bFolders = new Map<string, Record<string, boolean>>([['b0', { 'b-sent': true }], ['b1', { 'b-inbox': true }]]);
    const bKeywords = new Map<string, Record<string, boolean>>([['b0', { $seen: true }], ['b1', { $seen: true }]]);
    const onB = (e: Email): Email => ({ ...e, mailboxIds: { ...bFolders.get(e.id)! }, keywords: { ...bKeywords.get(e.id)! } });
    const clientB = {
      getAccountId: () => 'acc-b',
      getServerUrl: () => 'https://mail-b.example.org',
      getUsername: () => 'b@example.org',
      getThread: vi.fn(async () => ({ id: 'tb1', emailIds: ['b0', 'b1'] })),
      getSomeEmails: vi.fn(async (ids: string[]) => [b0, b1].filter((e) => ids.includes(e.id)).map(onB)),
      getEmail: vi.fn(async (id: string) => ({ ...onB([b0, b1].find((e) => e.id === id)!), bodyValues: {} })),
      moveEmail: vi.fn(async (id: string, dest: string) => { bFolders.set(id, { [dest]: true }); }),
      batchMoveEmails: vi.fn(async (ids: string[], dest: string) => { for (const id of ids) bFolders.set(id, { [dest]: true }); }),
      batchUpdateKeywords: vi.fn(async (ids: string[], patch: Record<string, true | null>) => {
        for (const id of ids) {
          const next = { ...bKeywords.get(id)! };
          for (const [ptr, val] of Object.entries(patch)) {
            const name = ptr.replace(/^keywords\//, '');
            if (val) next[name] = true;
            else delete next[name];
          }
          bKeywords.set(id, next);
        }
      }),
    };
    useAuthStore.setState({
      client: client as never,
      activeAccountId: 'login-a',
      getClientForAccount: (id: string) => (id === 'login-a' ? client : id === 'login-b' ? clientB : undefined) as never,
      getAllConnectedClients: () => new Map([['login-a', client], ['login-b', clientB]]) as never,
    });
    useEmailStore.setState({
      emails: [b1],
      selectedEmail: { ...b1, bodyValues: {} },
      selectedMailbox: '__unified_inbox__',
      isUnifiedView: true,
      accountMailboxes: { 'login-b': foldersB },
    } as never);

    render(<MailApp />);
    await waitFor(() => expect(screen.getByTestId('reader-conv')).toHaveTextContent('b0[b-sent]()|b1[b-inbox]()'));

    fireEvent.click(screen.getByText('tag-work b0'));
    await waitFor(() => expect(clientB.batchUpdateKeywords).toHaveBeenCalledWith(['b0'], { 'keywords/$label:work': true }, undefined));
    expect(client.batchUpdateKeywords).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('reader-conv')).toHaveTextContent('b0[b-sent]($label:work)|b1[b-inbox]()'));

    fireEvent.click(screen.getByText('move-b-arch b0'));
    await waitFor(() => expect(clientB.batchMoveEmails).toHaveBeenCalledWith(['b0'], 'b-arch', 'acc-b'));
    expect(client.moveEmail).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('reader-conv')).toHaveTextContent('b0[b-arch]($label:work)|b1[b-inbox]()'));
  });

  it('reopens the newly restored message id on cross-account Undo of the open message', async () => {
    let destroyed = false;
    let restoredInOwn = false;
    const m1Restored = { ...m1, id: 'm1-restored' } as Email;
    client.getThread = vi.fn(async () => ({ id: 't1', emailIds: restoredInOwn ? ['m0', 'm1-restored'] : destroyed ? ['m0'] : ['m0', 'm1'] }));
    client.getSomeEmails = vi.fn(async (ids: string[]) => ids.map((id) => ({ m0, m1, 'm1-restored': m1Restored }[id]!)).filter(Boolean));
    client.getEmail = vi.fn(async (id: string) => {
      if (id === 'm1' && destroyed) return null;
      const found = { m0, m1, 'm1-restored': m1Restored }[id];
      return found ? { ...found, bodyValues: {} } : null;
    });
    client.copyEmailAcrossAccounts = vi.fn(async (_id: string, _from: string, toAccount: string) => {
      if (toAccount === 'team') { destroyed = true; return 'copy-in-team'; }
      restoredInOwn = true;
      return 'm1-restored';
    });

    render(<MailApp />);
    await waitFor(() => expect(screen.getByTestId('reader-conv')).toHaveTextContent('m0[sent]()|m1[inbox]()'));

    fireEvent.click(screen.getByText('move-team m1'));
    await waitFor(() => expect(screen.getByTestId('reader-open')).toHaveTextContent('m0:sent'));
    await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.action).toBeTruthy());

    (client.getEmail as ReturnType<typeof vi.fn>).mockClear();
    act(() => { useToastStore.getState().toasts.at(-1)!.action!.onClick(); });

    await waitFor(() => expect(screen.getByTestId('reader-open')).toHaveTextContent('m1-restored:inbox'));
    const requested = (client.getEmail as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    expect(requested).toContain('m1-restored');
    expect(requested).not.toContain('m1');
  });
});
