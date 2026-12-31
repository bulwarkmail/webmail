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
