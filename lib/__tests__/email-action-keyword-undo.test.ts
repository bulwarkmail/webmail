import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  keywordRestorePoints, markSelectionReadWithUndo, recordQuietUndo, setConversationTagsWithUndo, setSelectionTagWithUndo, undoKeywordAction,
  type UndoLabels,
} from '../email-action-toast';
import { clearUndoHistory, undoHistory, undoLatest } from '../undo-history';
import { useEmailStore } from '@/stores/email-store';
import { useToastStore } from '@/stores/toast-store';
import { useAuthStore } from '@/stores/auth-store';
import type { Email } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

const labels: UndoLabels = { undo: 'Undo', done: 'Moved back', failed: "Couldn't undo", undone: 'Undone' };
const client = {} as IJMAPClient;

const email = (id: string, keywords: Record<string, boolean> = {}) => ({ id, keywords, mailboxIds: { inbox: true } }) as unknown as Email;

let patchEmailKeywords: ReturnType<typeof vi.fn>;
// The tests below put stand-ins for store actions in place; the conversation tests need the real ones.
const initialEmailState = useEmailStore.getState();

beforeEach(() => {
  clearUndoHistory();
  useToastStore.setState({ toasts: [] });
  patchEmailKeywords = vi.fn().mockResolvedValue(true);
  useEmailStore.setState({
    emails: [email('read', { $seen: true }), email('unread'), email('tagged', { '$label:red': true })],
    threadEmailsCache: new Map(),
    selectedEmailKeys: new Set(['read', 'unread']),
    error: null,
    patchEmailKeywords: patchEmailKeywords as never,
  });
});

describe('keyword restore points', () => {
  it('keeps the values the keywords have now, leaving out messages already in the wanted state', () => {
    const points = keywordRestorePoints(useEmailStore.getState, useEmailStore.getState().emails, ['$seen'], { $seen: true });
    expect(points).toEqual([
      { id: 'unread', key: 'unread', changes: { $seen: false } },
      { id: 'tagged', key: 'tagged', changes: { $seen: false } },
    ]);
  });
});

describe('undo for read, flag and tag changes', () => {
  it('marks the selection read with a toast whose Undo puts back only what changed', async () => {
    const batchMarkAsRead = vi.fn().mockResolvedValue(true);
    useEmailStore.setState({ batchMarkAsRead: batchMarkAsRead as never });

    await markSelectionReadWithUndo(useEmailStore.getState, useEmailStore.setState, client, true, { success: '2 emails marked as read', error: 'Failed', labels });

    expect(batchMarkAsRead).toHaveBeenCalledWith(client, true);
    const shown = useToastStore.getState().toasts.at(-1)!;
    expect(shown.title).toBe('2 emails marked as read');
    expect(shown.action?.label).toBe('Undo');

    // Ctrl+Z (the history) or the toast: the same Undo.
    undoLatest();
    await vi.waitFor(() => expect(patchEmailKeywords).toHaveBeenCalledTimes(1));
    expect(patchEmailKeywords).toHaveBeenCalledWith(client, 'unread', { $seen: false }, 'unread');
    await vi.waitFor(() => expect(useToastStore.getState().toasts.map((t) => t.title)).toContain('Undone'));
  });

  it('keeps an Undo for a tag put on the selection, without a toast', async () => {
    const batchSetTag = vi.fn().mockResolvedValue(true);
    useEmailStore.setState({ batchSetTag: batchSetTag as never, selectedEmailKeys: new Set(['unread', 'tagged']) });

    await setSelectionTagWithUndo(useEmailStore.getState, client, 'red', true, { describe: (n) => `${n} emails tagged`, labels });

    expect(batchSetTag).toHaveBeenCalledWith(client, 'red', true);
    expect(useToastStore.getState().toasts).toHaveLength(0);
    expect(undoHistory().map((e) => e.label)).toEqual(['1 emails tagged']);

    undoLatest();
    await vi.waitFor(() => expect(patchEmailKeywords).toHaveBeenCalledTimes(1));
    // Only the message that got the tag loses it again.
    expect(patchEmailKeywords).toHaveBeenCalledWith(client, 'unread', { '$label:red': false, '$color:red': false }, 'unread');
  });

  it('keeps no Undo when a plugin stopped the tag change', async () => {
    useEmailStore.setState({ batchSetTag: vi.fn().mockResolvedValue(false) as never });
    await setSelectionTagWithUndo(useEmailStore.getState, client, 'red', true, { describe: () => 'tagged', labels });
    expect(undoHistory()).toHaveLength(0);
  });

  it('says when the undo failed', async () => {
    patchEmailKeywords.mockRejectedValue(new Error('read-only'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    recordQuietUndo('Email starred', undoKeywordAction(useEmailStore.getState, client, [{ id: 'x', key: 'x', changes: { $flagged: false } }], labels));
    undoLatest();
    await vi.waitFor(() => expect(useToastStore.getState().toasts.map((t) => t.title)).toContain("Couldn't undo"));
  });

  it('does not confirm or call onUndone when a plugin vetoes the undo', async () => {
    patchEmailKeywords.mockResolvedValue(false);
    const onUndone = vi.fn();
    recordQuietUndo('Email tagged', undoKeywordAction(
      useEmailStore.getState, client, [{ id: 'x', key: 'x', changes: { '$label:work': false } }], labels, onUndone,
    ));
    undoLatest();
    await vi.waitFor(() => expect(patchEmailKeywords).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 10));
    expect(onUndone).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });
});

// #460: tagging a conversation row writes the tag on every message of the
// conversation, one Email/set per account, and Ctrl+Z takes it off the
// messages that got it.
describe('setConversationTagsWithUndo', () => {
  const client = { getAccountId: () => 'me' } as unknown as IJMAPClient;
  const words = { describe: () => 'Tagged', labels };

  const email = (id: string, keywords: Record<string, boolean> = {}) =>
    ({ id, threadId: 't1', keywords, mailboxIds: { inbox: true } }) as unknown as Email;

  let patchEmailKeywords: ReturnType<typeof vi.fn>;
  let batchUpdateKeywords: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    useEmailStore.setState(initialEmailState, true);
    clearUndoHistory();
    patchEmailKeywords = vi.fn().mockResolvedValue(true);
    batchUpdateKeywords = vi.fn().mockResolvedValue(undefined);
    (client as unknown as { batchUpdateKeywords: unknown }).batchUpdateKeywords = batchUpdateKeywords;
    useAuthStore.setState({ client, activeAccountId: 'me', getClientForAccount: () => undefined } as never);
    useEmailStore.setState({
      emails: [email('a', { '$label:work': true }), email('b'), email('c')],
      mailboxes: [], selectedMailbox: 'inbox', selectedEmailKeys: new Set(),
      patchEmailKeywords: patchEmailKeywords as never,
      fetchTagCounts: vi.fn() as never,
    });
  });

  it('puts the tag on every message of the conversation in one write', async () => {
    const conversation = useEmailStore.getState().emails;
    await setConversationTagsWithUndo(useEmailStore.getState, client, conversation, ['home'], true, words);

    expect(batchUpdateKeywords).toHaveBeenCalledTimes(1);
    const [ids, patch] = batchUpdateKeywords.mock.calls[0];
    expect([...ids].sort()).toEqual(['a', 'b', 'c']);
    expect(patch).toEqual({ 'keywords/$label:home': true });
    expect(useEmailStore.getState().emails.every((e) => e.keywords['$label:home'])).toBe(true);
  });

  it('takes the tag off every message that has it, and Undo puts it back on those only', async () => {
    useEmailStore.setState({ emails: [email('a', { '$label:work': true }), email('b', { '$color:work': true }), email('c')] });
    const conversation = useEmailStore.getState().emails;
    await setConversationTagsWithUndo(useEmailStore.getState, client, conversation, ['work'], false, words);

    expect(batchUpdateKeywords).toHaveBeenCalledTimes(1);
    expect([...batchUpdateKeywords.mock.calls[0][0]].sort()).toEqual(['a', 'b']);
    expect(useEmailStore.getState().emails.some((e) => e.keywords['$label:work'] || e.keywords['$color:work'])).toBe(false);

    expect(undoHistory()).toHaveLength(1);
    undoLatest();
    await vi.waitFor(() => expect(patchEmailKeywords).toHaveBeenCalledTimes(2));
    const source = { clientAccountId: useAuthStore.getState().activeAccountId, accountId: undefined };
    expect(patchEmailKeywords).toHaveBeenCalledWith(client, 'a', { '$label:work': true, '$color:work': false }, 'a', source);
    expect(patchEmailKeywords).toHaveBeenCalledWith(client, 'b', { '$label:work': false, '$color:work': true }, 'b', source);
  });

  it('writes each message to its own account in a merged view', async () => {
    const team = { getAccountId: () => 'me', batchUpdateKeywords: vi.fn().mockResolvedValue(undefined) } as unknown as IJMAPClient;
    const own = { ...email('a'), sourceClientAccountId: 'test', sourceAccountId: 'me' } as Email;
    const shared = { ...email('b'), sourceClientAccountId: 'login-2', sourceAccountId: 'team' } as Email;
    useAuthStore.setState({ getClientForAccount: ((id: string) => (id === 'login-2' ? team : id === 'test' ? client : undefined)) as never });
    useEmailStore.setState({ emails: [own, shared] });

    await setConversationTagsWithUndo(useEmailStore.getState, client, [own, shared], ['home'], true, words);

    expect(batchUpdateKeywords).toHaveBeenCalledWith(['a'], { 'keywords/$label:home': true }, 'me');
    expect((team as unknown as { batchUpdateKeywords: ReturnType<typeof vi.fn> }).batchUpdateKeywords)
      .toHaveBeenCalledWith(['b'], { 'keywords/$label:home': true }, 'team');
  });
});
