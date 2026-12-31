import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { markAnsweredByDraft, markAnsweredByInReplyTo, markOriginal, replyAnswer } from '../held-sends';
import { holdSend, releaseHeldSend, resetHeldSends, takeHeldSend } from '../held-registry';
import { composerSendOptions } from '../composer-send-options';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

const client = {} as IJMAPClient;

describe('the answered flag of a reply kept offline (#2130)', () => {
  beforeEach(() => {
    useEmailStore.setState({ markEmailKeyword: vi.fn(async () => {}) });
    useAuthStore.setState({ activeAccountId: 'active' });
  });

  it('is not set when the reply waits in the outbox', async () => {
    await markOriginal(client, 'm1', '$answered', undefined, { scheduled: false, queued: true, outboxId: 1 });
    expect(useEmailStore.getState().markEmailKeyword).not.toHaveBeenCalled();
  });

  it('is set when the reply went', async () => {
    await markOriginal(client, 'm1', '$answered', undefined, { scheduled: false, emailId: 'sent-1' });
    expect(useEmailStore.getState().markEmailKeyword).toHaveBeenCalledWith(client, 'm1', '$answered', undefined);
  });

  it('goes with the send, naming the login and account the message is in', () => {
    expect(replyAnswer('m1', 'replyAll', { clientAccountId: 'work', accountId: 'shared-1' }))
      .toEqual({ emailId: 'm1', keyword: '$answered', login: 'work', accountId: 'shared-1' });
    expect(replyAnswer('m1', 'forward', undefined)).toEqual({ emailId: 'm1', keyword: '$forwarded', login: 'active' });
    expect(replyAnswer('m1', 'compose', undefined)).toBeUndefined();
    expect(replyAnswer(undefined, 'reply', undefined)).toBeUndefined();
    const answer = replyAnswer('m1', 'reply', undefined);
    expect(composerSendOptions({ answers: answer }).answers).toEqual(answer);
  });
});

describe('markAnsweredByInReplyTo for drafts created by another client (#985)', () => {
  let markEmailKeyword: ReturnType<typeof vi.fn>;

  function makeSendClient(opts: {
    sentThreadId?: string;
    sentKeywords?: Record<string, boolean>;
    threadEmailIds?: string[];
    candidates?: Array<{ id: string; messageId?: string[] | null; keywords?: Record<string, boolean> }>;
  }) {
    return {
      getAccountId: vi.fn(() => 'own-acc'),
      getEmailFields: vi.fn(async (ids: string[]) => {
        if (ids.length === 1 && ids[0] === 'sent-1') {
          return opts.sentThreadId
            ? [{ id: 'sent-1', threadId: opts.sentThreadId, keywords: opts.sentKeywords ?? { $seen: true } }]
            : [];
        }
        return (opts.candidates ?? []).filter((c) => ids.includes(c.id));
      }),
      getThread: vi.fn(async (threadId: string) => ({
        id: threadId,
        emailIds: opts.threadEmailIds ?? [],
      })),
    } as unknown as IJMAPClient;
  }

  beforeEach(() => {
    resetHeldSends();
    markEmailKeyword = vi.fn(async () => {});
    useEmailStore.setState({ markEmailKeyword: markEmailKeyword as never });
    useAuthStore.setState({ activeAccountId: 'acc-1', client: null, getClientForAccount: (() => undefined) as never });
  });

  afterEach(() => {
    resetHeldSends();
    vi.useRealTimers();
  });

  it('marks the unique exact inReplyTo match in the sent thread as $answered', async () => {
    const sendClient = makeSendClient({
      sentThreadId: 'th-1',
      threadEmailIds: ['parent-1', 'sent-1'],
      candidates: [
        { id: 'parent-1', messageId: ['parent@example.test'], keywords: { $flagged: true, $seen: true } },
      ],
    });
    useAuthStore.setState({
      activeAccountId: 'acc-1',
      client: sendClient,
      getClientForAccount: ((id: string) => (id === 'acc-1' ? sendClient : undefined)) as never,
    });

    await markAnsweredByInReplyTo(
      sendClient,
      { scheduled: false, emailId: 'sent-1', emailAccountId: 'own-acc' },
      ['<parent@example.test>'],
      'acc-1',
    );

    expect(markEmailKeyword).toHaveBeenCalledTimes(1);
    expect(markEmailKeyword).toHaveBeenCalledWith(sendClient, 'parent-1', '$answered', { clientAccountId: 'acc-1' });
  });

  it('marks the message the draft was opened with, in its own account, without looking for it', async () => {
    const sendClient = makeSendClient({ sentThreadId: 't-1', threadEmailIds: ['sent-1'] });
    const reader = {} as IJMAPClient;
    const result = { scheduled: false, emailId: 'sent-1', emailAccountId: 'shared' };
    await markAnsweredByDraft(reader, sendClient, result, { answers: { emailId: 'm1', keyword: '$answered', login: 'login-a' }, inReplyTo: ['m1@example.org'] });
    expect(markEmailKeyword).toHaveBeenCalledExactlyOnceWith(reader, 'm1', '$answered', { clientAccountId: 'login-a', accountId: undefined });
    expect(sendClient.getThread).not.toHaveBeenCalled();
  });

  it('skips when multiple messages match inReplyTo (ambiguous)', async () => {
    const sendClient = makeSendClient({
      sentThreadId: 'th-1',
      threadEmailIds: ['parent-1', 'parent-dup', 'sent-1'],
      candidates: [
        { id: 'parent-1', messageId: ['parent@example.test'], keywords: {} },
        { id: 'parent-dup', messageId: ['parent@example.test'], keywords: {} },
      ],
    });

    await markAnsweredByInReplyTo(
      sendClient,
      { scheduled: false, emailId: 'sent-1', emailAccountId: 'own-acc' },
      ['parent@example.test'],
    );

    expect(markEmailKeyword).not.toHaveBeenCalled();
  });

  it('ignores draft candidates and skips if the sent copy reverted to $draft', async () => {
    const withDraftCandidate = makeSendClient({
      sentThreadId: 'th-1',
      threadEmailIds: ['draft-1', 'parent-1', 'sent-1'],
      candidates: [
        { id: 'draft-1', messageId: ['parent@example.test'], keywords: { $draft: true } },
        { id: 'parent-1', messageId: ['parent@example.test'], keywords: { $flagged: true } },
      ],
    });

    await markAnsweredByInReplyTo(
      withDraftCandidate,
      { scheduled: false, emailId: 'sent-1', emailAccountId: 'own-acc' },
      ['parent@example.test'],
    );
    expect(markEmailKeyword).toHaveBeenCalledTimes(1);
    expect(markEmailKeyword).toHaveBeenCalledWith(withDraftCandidate, 'parent-1', '$answered', undefined);

    markEmailKeyword.mockClear();
    const reverted = makeSendClient({
      sentThreadId: 'th-1',
      sentKeywords: { $draft: true },
      threadEmailIds: ['parent-1', 'sent-1'],
      candidates: [{ id: 'parent-1', messageId: ['parent@example.test'], keywords: {} }],
    });
    await markAnsweredByInReplyTo(
      reverted,
      { scheduled: false, emailId: 'sent-1', emailAccountId: 'own-acc' },
      ['parent@example.test'],
    );
    expect(markEmailKeyword).not.toHaveBeenCalled();
  });

  it('respects Undo Send: does not mark if undone, marks once Undo window expires', async () => {
    vi.useFakeTimers();
    const sendClient = makeSendClient({
      sentThreadId: 'th-1',
      threadEmailIds: ['parent-1', 'sent-1'],
      candidates: [{ id: 'parent-1', messageId: ['parent@example.test'], keywords: { $flagged: true } }],
    });
    const sendAt = new Date(Date.now() + 10_000).toISOString();
    const heldResult = { scheduled: true, emailId: 'sent-1', emailAccountId: 'own-acc', emailSubmissionId: 'sub-1', sendAt };

    // Case 1: Undone before expiry -> never marks $answered
    expect(holdSend(sendClient, heldResult, {
      answer: () => markAnsweredByInReplyTo(sendClient, heldResult, ['parent@example.test']),
    })).toBe(true);
    expect(markEmailKeyword).not.toHaveBeenCalled();
    takeHeldSend(sendClient, { submissionId: 'sub-1' });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(markEmailKeyword).not.toHaveBeenCalled();

    // Case 2: Undo window expires -> marks $answered
    const heldResult2 = { scheduled: true, emailId: 'sent-1', emailAccountId: 'own-acc', emailSubmissionId: 'sub-2', sendAt: new Date(Date.now() + 10_000).toISOString() };
    expect(holdSend(sendClient, heldResult2, {
      answer: () => markAnsweredByInReplyTo(sendClient, heldResult2, ['parent@example.test']),
    })).toBe(true);
    expect(markEmailKeyword).not.toHaveBeenCalled();
    releaseHeldSend(sendClient, { submissionId: 'sub-2' });
    await vi.waitFor(() => expect(markEmailKeyword).toHaveBeenCalledTimes(1));
    expect(markEmailKeyword).toHaveBeenCalledWith(sendClient, 'parent-1', '$answered', undefined);
  });
});
