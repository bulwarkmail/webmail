import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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

const box = (id: string, name: string, extra: Partial<Mailbox> = {}): Mailbox => ({
  id, name, sortOrder: 1, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
  myRights: rights, isSubscribed: true, isShared: false, ...extra,
});

describe('useFolderActions handleMoveFolder (#2480)', () => {
  const initialMailboxes = () => [
    box('inbox', 'Inbox', { role: 'inbox' }),
    box('trash', 'Trash', { role: 'trash' }),
    box('work', 'Work'),
    box('personal', 'Personal'),
    box('personal-dup', 'Work', { parentId: 'personal' }),
    box('archive-custom', 'Projects'),
  ];

  let updateMailbox: ReturnType<typeof vi.fn>;
  let getAllMailboxesWithState: ReturnType<typeof vi.fn>;
  let client: ReturnType<typeof makeClientDouble>;

  beforeEach(() => {
    useToastStore.setState({ toasts: [] });
    let current = initialMailboxes();
    updateMailbox = vi.fn(async (id: string, patch: { parentId?: string | null }) => {
      current = current.map((mb) => (mb.id === id ? { ...mb, parentId: patch.parentId ?? undefined } : mb));
    });
    getAllMailboxesWithState = vi.fn(async () => ({ mailboxes: current, states: {} }));
    client = makeClientDouble({
      getAccountId: () => 'jmap-a',
      updateMailbox,
      getAllMailboxesWithState,
    });
    useAuthStore.setState({
      activeAccountId: 'login-a',
      client,
      getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined),
    } as never);
    useEmailStore.setState({
      mailboxes: current,
      selectedMailbox: 'inbox',
      viewingAccountId: null,
    } as never);
  });

  function renderActions() {
    return renderHook(() => useFolderActions({
      client,
      mailboxes: useEmailStore.getState().mailboxes,
      selectedMailbox: 'inbox',
      ask: { confirm: vi.fn() } as never,
      openFolder: vi.fn().mockResolvedValue(undefined),
      showListOnPhone: vi.fn(),
      buildPopulatedUnifiedAccounts: vi.fn().mockResolvedValue([]),
    }));
  }

  it('moves a folder with Undo that restores its previous parent', async () => {
    const { result } = renderActions();
    let ok = false;
    await act(async () => {
      ok = await result.current.handleMoveFolder('archive-custom', 'personal');
    });
    expect(ok).toBe(true);
    expect(updateMailbox).toHaveBeenCalledWith('archive-custom', { parentId: 'personal' }, undefined);
    expect(useEmailStore.getState().mailboxes.find((m) => m.id === 'archive-custom')?.parentId).toBe('personal');

    const moveToast = useToastStore.getState().toasts.find((t) => t.action?.onClick);
    expect(moveToast).toBeTruthy();

    await act(async () => { moveToast!.action!.onClick(); });
    await waitFor(() => expect(updateMailbox).toHaveBeenLastCalledWith('archive-custom', { parentId: null }, undefined));
    await waitFor(() => expect(useEmailStore.getState().mailboxes.find((m) => m.id === 'archive-custom')?.parentId).toBeUndefined());
  });

  it('refuses a duplicate sibling name at the destination with a reason', async () => {
    const { result } = renderActions();
    let ok = true;
    await act(async () => {
      ok = await result.current.handleMoveFolder('work', 'personal');
    });
    expect(ok).toBe(false);
    expect(updateMailbox).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts.map((t) => [t.type, t.title])).toContainEqual([
      'error',
      'mailbox_context_menu.name_taken',
    ]);
  });

  it('refuses moving onto Trash without calling the server', async () => {
    const { result } = renderActions();
    let ok = true;
    await act(async () => {
      ok = await result.current.handleMoveFolder('work', 'trash');
    });
    expect(ok).toBe(false);
    expect(updateMailbox).not.toHaveBeenCalled();
  });

  it('undoes a folder move in the login and account where it was made', async () => {
    const otherMailboxes = [
      box('inbox-b', 'Inbox', { role: 'inbox' }),
      box('archive-custom', 'Bills', { parentId: 'inbox-b' }),
    ];
    const updateMailboxB = vi.fn().mockResolvedValue(undefined);
    const clientB = makeClientDouble({
      getAccountId: () => 'jmap-b',
      updateMailbox: updateMailboxB,
      getMailboxes: vi.fn(async () => otherMailboxes),
    });
    useAuthStore.setState({
      activeAccountId: 'login-a',
      client,
      getClientForAccount: (id: string) => (id === 'login-a' ? client : id === 'login-b' ? clientB : undefined),
    } as never);
    useEmailStore.setState({
      accountMailboxes: { 'login-b': otherMailboxes },
    } as never);

    const { result } = renderActions();
    await act(async () => {
      await result.current.handleMoveFolder('archive-custom', 'personal');
    });
    expect(updateMailbox).toHaveBeenCalledWith('archive-custom', { parentId: 'personal' }, undefined);

    // Open a folder in login-b before clicking Undo.
    act(() => {
      useEmailStore.getState().selectAccountMailbox('login-b', 'inbox-b');
    });

    const moveToast = useToastStore.getState().toasts.find((t) => t.action?.onClick);
    expect(moveToast).toBeTruthy();

    await act(async () => { moveToast!.action!.onClick(); });
    await waitFor(() => expect(updateMailbox).toHaveBeenLastCalledWith('archive-custom', { parentId: null }, undefined));
    expect(updateMailboxB).not.toHaveBeenCalled();
    expect(useEmailStore.getState().mailboxes.find((m) => m.id === 'archive-custom')?.parentId).toBeUndefined();
    expect(useEmailStore.getState().accountMailboxes['login-b']?.find((m) => m.id === 'archive-custom')?.parentId).toBe('inbox-b');
  });
});
