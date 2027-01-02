import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Email } from '@/lib/jmap/types';
import { keywordRestorePoints, recordQuietUndo, undoKeywordAction } from '@/lib/email-action-toast';
import { clearUndoHistory, undoLatest } from '@/lib/undo-history';
import { useAuthStore } from '../auth-store';
import { useEmailStore } from '../email-store';
import { useToastStore } from '../toast-store';

// Undo of a star, tag or read change goes to the message it was made on,
// whatever folder or login is on screen by then. Message ids repeat.

const labels = { undo: 'Undo', done: 'Moved back', failed: 'Failed', undone: 'Undone' };
const makeClient = (account: string) => ({
  getAccountId: () => account,
  getServerUrl: () => 'https://mail.example.org',
  batchUpdateKeywords: vi.fn(async () => {}),
}) as unknown as IJMAPClient & { batchUpdateKeywords: ReturnType<typeof vi.fn> };

const mailboxes = [
  { id: 'a', name: 'Inbox', role: 'inbox', isShared: false, accountId: 'me' },
  { id: 'g:a', originalId: 'a', name: 'Inbox', role: 'inbox', isShared: true, accountId: 'g' },
];
const mail = (folder: string, keywords: Record<string, boolean> = {}) =>
  ({ id: 'same', threadId: 't', keywords, mailboxIds: { [folder]: true } }) as unknown as Email;

describe('Undo of a keyword change', () => {
  let first: ReturnType<typeof makeClient>;
  let second: ReturnType<typeof makeClient>;

  beforeEach(() => {
    clearUndoHistory();
    useToastStore.setState({ toasts: [] });
    first = makeClient('me');
    second = makeClient('me2');
    const clients: Record<string, IJMAPClient> = { 'a@x': first, 'b@x': second };
    useAuthStore.setState({
      client: first, activeAccountId: 'a@x', isAuthenticated: true, getClientForAccount: ((id: string) => clients[id]) as never,
    });
    useEmailStore.setState({ ...useEmailStore.getInitialState(), mailboxes: mailboxes as never });
  });
  afterEach(() => useAuthStore.setState({ client: null, activeAccountId: null, isAuthenticated: false }));

  async function star(folder: string): Promise<void> {
    const message = mail(folder);
    useEmailStore.setState({ selectedMailbox: folder, emails: [message], selectedEmail: null });
    const points = keywordRestorePoints(useEmailStore.getState, [message], ['$flagged']);
    await useEmailStore.getState().patchEmailKeywords(first, 'same', { $flagged: true }, points[0].key);
    recordQuietUndo('Starred', undoKeywordAction(useEmailStore.getState, first, points, labels));
  }
  const undone = () => vi.waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.title).toBe('Undone'));

  it('reaches the team\'s message from the own inbox', async () => {
    await star('g:a');
    useEmailStore.setState({ selectedMailbox: 'a', emails: [mail('a', { $flagged: true })] });
    undoLatest();
    await undone();
    expect(first.batchUpdateKeywords.mock.calls).toEqual([
      [['same'], { 'keywords/$flagged': true }, 'g'],
      [['same'], { 'keywords/$flagged': null }, 'g'],
    ]);
    expect(useEmailStore.getState().emails[0].keywords).toEqual({ $flagged: true });
  });

  it('reaches the first login\'s message after a switch', async () => {
    await star('a');
    useAuthStore.setState({ client: second, activeAccountId: 'b@x' });
    useEmailStore.setState({ emails: [mail('a', { $flagged: true })] });
    undoLatest();
    await undone();
    expect(first.batchUpdateKeywords).toHaveBeenLastCalledWith(['same'], { 'keywords/$flagged': null }, undefined);
    expect(second.batchUpdateKeywords).not.toHaveBeenCalled();
    expect(useEmailStore.getState().emails[0].keywords).toEqual({ $flagged: true });
  });

  it('in the same folder takes the star off the row again', async () => {
    await star('a');
    expect(useEmailStore.getState().emails[0].keywords).toEqual({ $flagged: true });
    undoLatest();
    await undone();
    expect(useEmailStore.getState().emails[0].keywords).toEqual({});
  });

  it('keeps $seen, $flagged, other tags and unread counts when undoing a tag, star or read change on an open unlisted message', async () => {
    const start = { $seen: true, $flagged: true, '$label:keep': true };
    const open = mail('a', start);
    useEmailStore.setState({
      selectedMailbox: 'a',
      mailboxes: [{ ...mailboxes[0], totalEmails: 5, unreadEmails: 2 }, mailboxes[1]] as never,
      emails: [],
      selectedEmail: open,
    });

    // 1. Tag added, then undone: must keep $seen, $flagged, $label:keep and unreadEmails = 2.
    const tagPoints = keywordRestorePoints(useEmailStore.getState, [open], ['$label:work']);
    await useEmailStore.getState().patchEmailKeywords(first, 'same', { '$label:work': true }, tagPoints[0].key, tagPoints[0].source);
    recordQuietUndo('Tagged', undoKeywordAction(useEmailStore.getState, first, tagPoints, labels));
    expect(useEmailStore.getState().selectedEmail?.keywords).toEqual({ ...start, '$label:work': true });
    undoLatest();
    await undone();
    expect(useEmailStore.getState().selectedEmail?.keywords).toEqual(start);
    expect(useEmailStore.getState().mailboxes[0].unreadEmails).toBe(2);

    // 2. Star removed, then undone: must keep $seen and $label:keep.
    const starPoints = keywordRestorePoints(useEmailStore.getState, [useEmailStore.getState().selectedEmail!], ['$flagged']);
    await useEmailStore.getState().patchEmailKeywords(first, 'same', { $flagged: false }, starPoints[0].key, starPoints[0].source);
    recordQuietUndo('Unstarred', undoKeywordAction(useEmailStore.getState, first, starPoints, labels));
    expect(useEmailStore.getState().selectedEmail?.keywords).toEqual({ $seen: true, '$label:keep': true });
    undoLatest();
    await undone();
    expect(useEmailStore.getState().selectedEmail?.keywords).toEqual(start);
    expect(useEmailStore.getState().mailboxes[0].unreadEmails).toBe(2);

    // 3. Marked unread, then undone: must keep $flagged and $label:keep and restore unreadEmails = 2.
    const readPoints = keywordRestorePoints(useEmailStore.getState, [useEmailStore.getState().selectedEmail!], ['$seen']);
    await useEmailStore.getState().patchEmailKeywords(first, 'same', { $seen: false }, readPoints[0].key, readPoints[0].source);
    recordQuietUndo('Unread', undoKeywordAction(useEmailStore.getState, first, readPoints, labels));
    expect(useEmailStore.getState().selectedEmail?.keywords).toEqual({ $flagged: true, '$label:keep': true });
    expect(useEmailStore.getState().mailboxes[0].unreadEmails).toBe(3);
    undoLatest();
    await undone();
    expect(useEmailStore.getState().selectedEmail?.keywords).toEqual(start);
    expect(useEmailStore.getState().mailboxes[0].unreadEmails).toBe(2);
  });
});
