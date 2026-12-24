import { beforeEach, describe, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@/stores/toast-store', () => ({ toast }));

import { runBatchEmailAction, undoMoveAction } from '../email-action-toast';
import { useEmailStore } from '@/stores/email-store';
import { type CrossAccountMoveReceipt, type EmailRestoreBatch } from '@/stores/email/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

const messages = { success: '3 messages archived', error: 'Could not archive' };

beforeEach(() => {
  vi.clearAllMocks();
  useEmailStore.setState({ error: null });
});

describe('runBatchEmailAction', () => {
  it('reports success when the action ran', async () => {
    await runBatchEmailAction(useEmailStore.getState, useEmailStore.setState, async () => true, messages);
    expect(toast.success).toHaveBeenCalledWith('3 messages archived', undefined);
    expect(toast.error).not.toHaveBeenCalled();
  });

  // A plugin that stops an action tells the user why itself; "3 messages
  // archived" on top of that would say the opposite.
  it('says nothing when a plugin stopped the action', async () => {
    await runBatchEmailAction(useEmailStore.getState, useEmailStore.setState, async () => false, messages);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('reports the error the action left in the store', async () => {
    await runBatchEmailAction(useEmailStore.getState, useEmailStore.setState, async () => {
      useEmailStore.setState({ error: 'Archive folder missing' });
      return false;
    }, messages);
    expect(toast.error).toHaveBeenCalledWith('Could not archive', 'Archive folder missing');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('does not blame this action for an earlier error', async () => {
    useEmailStore.setState({ error: 'Failed to load the folder' });
    await runBatchEmailAction(useEmailStore.getState, useEmailStore.setState, async () => true, messages);
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith('3 messages archived', undefined);
  });
});

it.each(['accepted', 'veto', 'thrown'])('abandoned-account bulk read feedback stays suppressed after %s completion', async outcome => {
  const { markSelectionReadWithUndo } = await import('../email-action-toast');
  const { clearAllStores } = await import('@/lib/account-state-manager');
  let resolve!: (value: boolean) => void;
  let reject!: (error: Error) => void;
  const pending = new Promise<boolean>((yes, no) => { resolve = yes; reject = no; });
  const original = useEmailStore.getState().batchMarkAsRead;
  useEmailStore.setState({ emails: [], selectedEmailKeys: new Set(), batchMarkAsRead: () => pending });
  try {
    const running = markSelectionReadWithUndo(useEmailStore.getState, useEmailStore.setState, {} as never, true, {
      success: 'A marked read', error: 'A failed', labels: { undo: 'Undo', done: 'Done', failed: 'Failed' },
    });
    clearAllStores(); useEmailStore.setState({ error: 'B folder error', isLoading: true });
    if (outcome === 'thrown') reject(new Error('A failure'));
    else resolve(outcome === 'accepted');
    await running;
    expect(useEmailStore.getState()).toMatchObject({ error: 'B folder error', isLoading: true });
    expect(toast.error).not.toHaveBeenCalled(); expect(toast.success).not.toHaveBeenCalled();
  } finally {
    useEmailStore.setState({ batchMarkAsRead: original });
  }
});

const labels = { undo: 'Undo', done: 'Undone', failed: "Couldn't undo" };

describe('undoMoveAction', () => {
  it('hands Undo the messages that went to another account, filled in after the move ran', async () => {
    const undoMove = vi.fn().mockResolvedValue(undefined);
    useEmailStore.setState({ undoMove: undoMove as never });
    const client = {} as IJMAPClient;
    const batches: EmailRestoreBatch[] = [{ client, points: [{ id: 'e1', mailboxIds: { inbox: true }, seen: true }] }];
    const receipts: CrossAccountMoveReceipt[] = [];

    const action = undoMoveAction(useEmailStore.getState, client, batches, labels, receipts);
    expect(action?.label).toBe('Undo');
    // The move runs after the toast's action was made.
    receipts.push({ sourceLogin: 'a', sourceJmapAccountId: 'A', sourceEmailId: 'e1', destLogin: 'b', destJmapAccountId: 'B', destEmailId: 'c1' });

    action!.onClick();
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith('Undone', { group: 'undo' }));
    expect(undoMove).toHaveBeenCalledWith(client, batches, receipts);
    expect(undoMove.mock.calls[0][2]).toHaveLength(1);
  });
});
