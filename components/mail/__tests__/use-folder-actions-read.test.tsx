import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useToastStore } from '@/stores/toast-store';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import { useFolderActions } from '../use-folder-actions';

const rights = {
  mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true,
  mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true,
};

const box = (id: string, name: string, unreadEmails: number, extra: Partial<Mailbox> = {}): Mailbox => ({
  id, name, sortOrder: 1, totalEmails: 5, unreadEmails, totalThreads: 5, unreadThreads: unreadEmails,
  myRights: rights, isSubscribed: true, isShared: false, ...extra,
});

describe('useFolderActions mark-read across logins', () => {
  const initialAuth = useAuthStore.getInitialState();
  const initialEmail = useEmailStore.getInitialState();

  beforeEach(() => {
    useAuthStore.setState(initialAuth, true);
    useEmailStore.setState(initialEmail, true);
    useToastStore.setState({ toasts: [] });
  });

  afterEach(() => {
    useAuthStore.setState(initialAuth, true);
    useEmailStore.setState(initialEmail, true);
    useToastStore.setState({ toasts: [] });
  });

  function setupTwoLogins() {
    const foldersA = [box('inbox', 'Inbox', 4, { role: 'inbox', accountId: 'jmap-a' })];
    const foldersB = [box('inbox', 'Inbox', 3, { role: 'inbox', accountId: 'jmap-b' }), box('work', 'Work', 2, { accountId: 'jmap-b' })];
    const refreshedB = [box('inbox', 'Inbox', 0, { role: 'inbox', accountId: 'jmap-b' }), box('work', 'Work', 0, { accountId: 'jmap-b' })];

    const clientA = makeClientDouble({
      getAccountId: () => 'jmap-a',
      markAllAsRead: vi.fn().mockResolvedValue(4),
      markMailboxAsRead: vi.fn().mockResolvedValue(4),
      getAllMailboxesWithState: vi.fn().mockResolvedValue({ mailboxes: foldersA, states: {} }),
      getMailboxes: vi.fn().mockResolvedValue(foldersA),
      getEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0 }),
      getTagCounts: vi.fn().mockResolvedValue({}),
    });
    const clientB = makeClientDouble({
      getAccountId: () => 'jmap-b',
      markAllAsRead: vi.fn().mockResolvedValue(5),
      markMailboxAsRead: vi.fn().mockResolvedValue(3),
      getAllMailboxesWithState: vi.fn().mockResolvedValue({ mailboxes: refreshedB, states: {} }),
      getMailboxes: vi.fn().mockResolvedValue(refreshedB),
      getEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0 }),
      getTagCounts: vi.fn().mockResolvedValue({}),
    });

    useAuthStore.setState({
      isAuthenticated: true,
      activeAccountId: 'login-a',
      client: clientA,
      getClientForAccount: (id: string) => (id === 'login-a' ? clientA : id === 'login-b' ? clientB : null),
    } as never);
    useEmailStore.setState({
      mailboxes: foldersA,
      accountMailboxes: { 'login-b': foldersB },
      viewingAccountId: 'login-b',
      selectedMailbox: 'inbox',
      emails: [],
    } as never);

    return { clientA, clientB, foldersB };
  }

  it('marks all folders read on the viewed login and refreshes its folders instead of the active login', async () => {
    const { clientA, clientB, foldersB } = setupTwoLogins();
    const { result } = renderHook(() => useFolderActions({
      client: clientA,
      mailboxes: foldersB,
      selectedMailbox: 'inbox',
      ask: { confirm: vi.fn().mockResolvedValue(true) } as never,
      openFolder: vi.fn().mockResolvedValue(undefined),
      showListOnPhone: vi.fn(),
      buildPopulatedUnifiedAccounts: vi.fn().mockResolvedValue([]),
    }));

    await act(async () => {
      await result.current.handleMarkAllFoldersRead();
    });

    expect(clientB.markAllAsRead).toHaveBeenCalledTimes(1);
    expect(clientA.markAllAsRead).not.toHaveBeenCalled();
    expect(clientB.getMailboxes).toHaveBeenCalled();
    expect(clientA.getAllMailboxesWithState).not.toHaveBeenCalled();
    expect(useEmailStore.getState().accountMailboxes['login-b']?.every((m) => m.unreadEmails === 0)).toBe(true);
  });

  it('refreshes the viewed login folder list after marking one of its folders read', async () => {
    const { clientA, clientB, foldersB } = setupTwoLogins();
    const { result } = renderHook(() => useFolderActions({
      client: clientA,
      mailboxes: foldersB,
      selectedMailbox: 'inbox',
      ask: { confirm: vi.fn().mockResolvedValue(true) } as never,
      openFolder: vi.fn().mockResolvedValue(undefined),
      showListOnPhone: vi.fn(),
      buildPopulatedUnifiedAccounts: vi.fn().mockResolvedValue([]),
    }));

    await act(async () => {
      await result.current.handleMarkFolderRead('inbox');
    });

    expect(clientB.markMailboxAsRead).toHaveBeenCalledWith('inbox', undefined);
    expect(clientB.getMailboxes).toHaveBeenCalled();
    expect(clientA.getAllMailboxesWithState).not.toHaveBeenCalled();
  });

  it('aborts mark-all-read if the viewed login changes while confirmation is open', async () => {
    const { clientA, clientB, foldersB } = setupTwoLogins();
    let resolveConfirm!: (ok: boolean) => void;
    const confirm = vi.fn(() => new Promise<boolean>((r) => { resolveConfirm = r; }));

    const { result } = renderHook(() => useFolderActions({
      client: clientA,
      mailboxes: foldersB,
      selectedMailbox: 'inbox',
      ask: { confirm } as never,
      openFolder: vi.fn().mockResolvedValue(undefined),
      showListOnPhone: vi.fn(),
      buildPopulatedUnifiedAccounts: vi.fn().mockResolvedValue([]),
    }));

    const pending = result.current.handleMarkAllFoldersRead();
    // User switches back to active login while confirmation dialog is open.
    useEmailStore.setState({ viewingAccountId: null });
    await act(async () => {
      resolveConfirm(true);
      await pending;
    });

    expect(clientA.markAllAsRead).not.toHaveBeenCalled();
    expect(clientB.markAllAsRead).not.toHaveBeenCalled();
  });

  describe('the list and the open folder match at the end', () => {
    const own = [
      box('inbox', 'Inbox', 4, { role: 'inbox', accountId: 'jmap-a' }),
      box('d', 'Trash', 0, { role: 'trash', accountId: 'jmap-a' }),
    ];

    /** Every folder of the active login lists one message, named after the folder. */
    function setupOwnFolders(over: { viewingAccountId: string | null; markMailboxAsRead?: () => Promise<number> }) {
      const { clientA } = setupTwoLogins();
      vi.mocked(clientA.getAllMailboxesWithState).mockResolvedValue({ mailboxes: own, states: {} });
      vi.mocked(clientA.getEmails).mockImplementation(async (folder) => ({
        emails: [{
          id: `m-${folder}`, threadId: `t-${folder}`, subject: folder, keywords: {}, mailboxIds: { [folder as string]: true },
          receivedAt: '2026-12-29T10:00:00Z', from: [], to: [],
        }],
        hasMore: false, total: 1,
      }) as never);
      if (over.markMailboxAsRead) vi.mocked(clientA.markMailboxAsRead).mockImplementation(over.markMailboxAsRead);
      useEmailStore.setState({ mailboxes: own, viewingAccountId: over.viewingAccountId, selectedMailbox: 'd' } as never);
      const openFolder = async (id: string) => {
        useEmailStore.getState().selectAccountMailbox(null, id);
        await useEmailStore.getState().fetchEmails(clientA, id);
      };
      const { result } = renderHook(() => useFolderActions({
        client: clientA,
        mailboxes: own,
        // As rendered before anything was opened.
        selectedMailbox: 'd',
        ask: { confirm: vi.fn().mockResolvedValue(true) } as never,
        openFolder,
        showListOnPhone: vi.fn(),
        buildPopulatedUnifiedAccounts: vi.fn().mockResolvedValue([]),
      }));
      return { result, openFolder };
    }

    const shown = () => {
      const { selectedMailbox, emails } = useEmailStore.getState();
      return [selectedMailbox, emails.map((e) => e.subject)];
    };

    it('after marking all folders read from the folder list, with a folder of another login open', async () => {
      const { result } = setupOwnFolders({ viewingAccountId: 'login-b' });
      await act(async () => {
        result.current.toActiveLogin();
        await result.current.handleMarkAllFoldersRead();
      });
      expect(shown()).toEqual(['inbox', ['inbox']]);
    });

    it.each(['handleMarkFolderRead', 'handleMarkFolderTreeRead'] as const)('after %s, when another folder was opened meanwhile', async (action) => {
      let marked!: (count: number) => void;
      const { result, openFolder } = setupOwnFolders({
        viewingAccountId: null,
        markMailboxAsRead: () => new Promise<number>((resolve) => { marked = resolve; }),
      });
      await act(async () => {
        const pending = result.current[action]('d');
        await vi.waitFor(() => expect(marked).toBeDefined());
        await openFolder('inbox');
        marked(1);
        await pending;
      });
      expect(shown()).toEqual(['inbox', ['inbox']]);
    });
  });
});
