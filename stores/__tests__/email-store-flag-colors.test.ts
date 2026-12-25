import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { emailKeyFor } from '@/lib/thread-utils';
import { flagColorOf } from '@/lib/flag-colors';
import { setSelectionStarredWithUndo } from '@/lib/email-action-toast';
import { clearUndoHistory, undoLatest } from '@/lib/undo-history';
import type { Email } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

// Unstarring takes the RFC 9979 color bits off with $flagged (#2083), in the
// list and in an unfolded conversation, so starring again doesn't bring the
// old color back.

const blueStar = { $seen: true, $flagged: true, $mailflagbit2: true };

function mail(id: string): Email {
  return {
    id, blobId: `b-${id}`, threadId: 't1', subject: id, mailboxIds: { inbox: true },
    keywords: { ...blueStar }, receivedAt: '2026-12-01T09:00:00Z', size: 10, hasAttachment: false,
  } as Email;
}

describe('unstarring a colored star', () => {
  let client: { getAccountId: () => string; toggleStar: ReturnType<typeof vi.fn>; batchUpdateKeywords: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    client = {
      getAccountId: () => 'primary',
      toggleStar: vi.fn().mockResolvedValue(undefined),
      batchUpdateKeywords: vi.fn().mockResolvedValue(undefined),
    };
    const rows = [mail('e1'), mail('e2')];
    useAuthStore.setState({ client: client as unknown as IJMAPClient, activeAccountId: 'A' });
    useEmailStore.setState({
      emails: rows,
      selectedMailbox: 'inbox',
      threadEmailsCache: new Map([['t1', rows]]),
      selectedEmailKeys: new Set(rows.map(emailKeyFor)),
    });
  });
  afterEach(() => {
    useEmailStore.setState(useEmailStore.getInitialState(), true);
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    clearAllHooks();
    clearUndoHistory();
  });

  const keywordsOf = (id: string) => useEmailStore.getState().emails.find((e) => e.id === id)?.keywords;
  const cachedKeywordsOf = (id: string) => useEmailStore.getState().threadEmailsCache.get('t1')?.find((e) => e.id === id)?.keywords;

  it('drops the bits from the row and the cached conversation', async () => {
    await useEmailStore.getState().toggleStar(client as unknown as IJMAPClient, 'e1');
    expect(client.toggleStar).toHaveBeenCalledWith('e1', false, undefined);
    expect(keywordsOf('e1')).toEqual({ $seen: true });
    expect(cachedKeywordsOf('e1')).toMatchObject({ $flagged: false, $mailflagbit2: false });
  });

  it('writes the bits off with the star for a selection', async () => {
    await useEmailStore.getState().batchSetStarred(client as unknown as IJMAPClient, false);
    expect(client.batchUpdateKeywords).toHaveBeenCalledWith(['e1', 'e2'], {
      'keywords/$flagged': null,
      'keywords/$mailflagbit0': null,
      'keywords/$mailflagbit1': null,
      'keywords/$mailflagbit2': null,
    }, undefined);
    expect(keywordsOf('e2')).toEqual({ $seen: true });
    expect(cachedKeywordsOf('e2')).toMatchObject({ $flagged: false, $mailflagbit2: false });
  });

  it('puts the colors back with the stars when the selection\'s unstar is undone', async () => {
    const labels = { undo: 'Undo', done: 'Undone', failed: 'Failed' };
    await setSelectionStarredWithUndo(useEmailStore.getState, useEmailStore.setState, client as unknown as IJMAPClient, false, { success: 'Unstarred', error: 'Failed', labels });
    client.batchUpdateKeywords.mockClear();
    undoLatest();
    await vi.waitFor(() => expect(client.batchUpdateKeywords).toHaveBeenCalledTimes(2));
    expect(client.batchUpdateKeywords).toHaveBeenCalledWith(['e1'], {
      'keywords/$flagged': true,
      'keywords/$mailflagbit0': null,
      'keywords/$mailflagbit1': null,
      'keywords/$mailflagbit2': true,
    }, undefined);
  });
});

describe('picking a star color', () => {
  let client: { getAccountId: () => string; batchUpdateKeywords: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    client = { getAccountId: () => 'primary', batchUpdateKeywords: vi.fn().mockResolvedValue(undefined) };
    const rows = [mail('e1')];
    useAuthStore.setState({ client: client as unknown as IJMAPClient, activeAccountId: 'A' });
    useEmailStore.setState({ emails: rows, selectedMailbox: 'inbox', threadEmailsCache: new Map([['t1', rows]]) });
  });
  afterEach(() => {
    useEmailStore.setState(useEmailStore.getInitialState(), true);
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    clearAllHooks();
  });

  it('shows the new color in an unfolded conversation', async () => {
    await useEmailStore.getState().patchEmailKeywords(client as unknown as IJMAPClient, 'e1', { $mailflagbit0: true, $mailflagbit2: false });
    const cached = useEmailStore.getState().threadEmailsCache.get('t1')?.[0];
    expect(flagColorOf(cached?.keywords)).toBe('orange');
  });
});
