import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { useEmailStore } from '@/stores/email-store';
import { useReaderConversation, type ReaderConversationInput } from '../use-reader-conversation';

// A sent reply is read back from the server 2 s and 9 s later. The read
// raises the list's thread count in the shared store, which other mail views
// (another Pro tab) still show after this one is gone; only this view's own
// conversation state stops with it.

const mail = (id: string, receivedAt: string) => ({
  id, threadId: 't1', receivedAt, subject: 'Hello', keywords: {}, mailboxIds: { inbox: true },
}) as unknown as Email;

const open = mail('a', '2026-12-01T10:00:00Z');
const thread = [open, mail('b', '2026-12-01T11:00:00Z'), mail('reply', '2026-12-01T12:00:00Z')];

function input(setMvConversationResult: ReaderConversationInput['setMvConversationResult']): ReaderConversationInput {
  const client = {
    getThread: vi.fn(async () => ({ id: 't1', emailIds: thread.map((e) => e.id) })),
    getSomeEmails: vi.fn(async () => thread.map((e) => ({ ...e }))),
  } as unknown as IJMAPClient;
  return {
    client,
    conversationDraftsRef: { current: null },
    draftsChangedRef: { current: { order: 0, messages: new Map() } },
    cursorOnly: false,
    markAsRead: vi.fn(async () => true),
    mvConversationLoadRef: { current: null },
    mvConversationResult: null,
    mvConversationSettledRef: { current: null },
    readerConversationView: true,
    selectedEmail: null,
    setMvConversationLoading: vi.fn(),
    setMvConversationResult,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  useEmailStore.setState({ selectedEmail: open, threadEmailCounts: new Map([['t1', 2]]) } as never);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a reply echoed into the conversation', () => {
  it('still raises the thread count when the view is gone before the read', async () => {
    const setResult = vi.fn();
    const { result, unmount } = renderHook(() => useReaderConversation(input(setResult)));
    act(() => result.current.echoSentReply(open, { emailId: 'reply', to: ['b@example.org'], subject: 'Re: Hello', text: 'Thanks' }));
    const callsWhileMounted = setResult.mock.calls.length;
    unmount();

    await act(async () => { await vi.advanceTimersByTimeAsync(9_000); });

    expect(useEmailStore.getState().threadEmailCounts.get('t1')).toBe(3);
    expect(setResult).toHaveBeenCalledTimes(callsWhileMounted);
  });

  it('updates the conversation on screen while the view is there', async () => {
    const setResult = vi.fn();
    const { result, unmount } = renderHook(() => useReaderConversation(input(setResult)));
    act(() => result.current.echoSentReply(open, { emailId: 'reply', to: ['b@example.org'], subject: 'Re: Hello', text: 'Thanks' }));
    const callsBefore = setResult.mock.calls.length;

    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });

    expect(setResult.mock.calls.length).toBe(callsBefore + 1);
    expect(useEmailStore.getState().threadEmailCounts.get('t1')).toBe(3);
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(7_000); });
  });
});

describe('reloadMvConversation resilience, ordering, and body preservation', () => {
  it('keeps the conversation on screen on a failed reload, ignores slower older reloads, and keeps headers and bodyStructure', async () => {
    vi.useRealTimers();
    const { useAuthStore } = await import('@/stores/auth-store');
    const loadedA = {
      ...open,
      bodyValues: { '1': { value: 'hello', isEncodingProblem: false, isTruncated: false } },
      htmlBody: [{ partId: '1', type: 'text/html' }],
      textBody: [],
      attachments: [],
      headers: { 'list-unsubscribe': '<mailto:unsub@example.org>' },
      bodyStructure: { partId: null, type: 'multipart/signed', subParts: [] },
    } as unknown as Email;
    const msgB = mail('b', '2026-12-01T11:00:00Z');
    const deferred = <T,>() => {
      let resolve!: (value: T) => void;
      return { promise: new Promise<T>((r) => { resolve = r; }), resolve };
    };
    const slow = deferred<Email[]>();
    const fast = deferred<Email[]>();
    let phase = 0;
    const client = {
      getAccountId: () => 'acc-a',
      getThread: vi.fn(async () => (phase === 0 ? null : { id: 't1', emailIds: ['a', 'b'] })),
      getSomeEmails: vi.fn(() => (phase === 1 ? slow.promise : fast.promise)),
    } as unknown as IJMAPClient;
    useAuthStore.setState({
      client, activeAccountId: 'login-a',
      getClientForAccount: () => client,
      getAllConnectedClients: () => new Map([['login-a', client]]),
    } as never);
    useEmailStore.setState({ selectedEmail: msgB, mailboxes: [{ id: 'inbox', name: 'Inbox', role: 'inbox', accountId: 'acc-a' }] } as never);

    const source = { client, clientAccountId: 'login-a', accountId: undefined };
    let state: { emails: Email[]; source: typeof source; threadId: string } | null = {
      emails: [loadedA, msgB], source, threadId: 't1',
    };
    const { result } = renderHook(() => useReaderConversation({
      client,
      conversationDraftsRef: { current: null },
      draftsChangedRef: { current: { order: 0, messages: new Map() } },
      cursorOnly: false,
      markAsRead: vi.fn(async () => true),
      mvConversationLoadRef: { current: null },
      mvConversationResult: state,
      mvConversationSettledRef: { current: { emailId: 'b', threadId: 't1', client, accountId: undefined } },
      readerConversationView: true,
      selectedEmail: msgB,
      setMvConversationLoading: vi.fn(),
      setMvConversationResult: (next) => { state = typeof next === 'function' ? next(state) : next; },
    }));

    // 1. Failed reload (getThread returns null) leaves existing conversation untouched.
    await act(async () => { await result.current.reloadMvConversation('t1', source); });
    expect(state?.emails.map((e) => e.id)).toEqual(['a', 'b']);

    // 2. Concurrent reloads: faster second reload wins; slower first reload is ignored.
    phase = 1;
    const first = result.current.reloadMvConversation('t1', source);
    phase = 2;
    const second = result.current.reloadMvConversation('t1', source);

    fast.resolve([{ ...mail('a', '2026-12-01T10:00:00Z'), keywords: { '$label:work': true, '$label:personal': true } }, msgB]);
    await act(async () => { await second; });
    slow.resolve([{ ...mail('a', '2026-12-01T10:00:00Z'), keywords: { '$label:work': true } }, msgB]);
    await act(async () => { await first; });

    const reloadedA = state!.emails.find((e) => e.id === 'a')!;
    expect(reloadedA.keywords).toEqual({ '$label:work': true, '$label:personal': true });
    expect(reloadedA.headers).toBe(loadedA.headers);
    expect(reloadedA.bodyStructure).toBe(loadedA.bodyStructure);
  });
});
