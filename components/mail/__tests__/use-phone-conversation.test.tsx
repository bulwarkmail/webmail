import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { Email, ThreadGroup } from '@/lib/jmap/types';
import { usePhoneConversation } from '../use-phone-conversation';

it('does not go on loading in the next conversation after one was left while it loaded', () => {
  const latestEmail = { id: 'm1', threadId: 't1', mailboxIds: {}, keywords: {} } as unknown as Email;
  const thread = { threadId: 't1', threadKey: 't1', latestEmail, emails: [latestEmail] } as unknown as ThreadGroup;
  const client = { getThreadEmails: vi.fn(() => new Promise(() => {})), getAccountId: () => 'acc' } as never;
  const { result } = renderHook(() => usePhoneConversation(vi.fn()));
  act(() => { void result.current.openPhoneConversation(thread, client); });
  expect(result.current.isLoadingConversation).toBe(true);
  act(() => result.current.closePhoneConversation());
  act(() => result.current.showPhoneConversation(thread, [latestEmail], { client }));
  expect(result.current.isLoadingConversation).toBe(false);
  expect(result.current.conversationEmails).toEqual([latestEmail]);
});

it('changes a message in the conversation and in the row it was opened from', () => {
  const message = (id: string) => ({ id, threadId: 't1', mailboxIds: { trash: true }, keywords: {} }) as unknown as Email;
  const thread = { threadId: 't1', threadKey: 't1', latestEmail: message('m2'), emails: [message('m2'), message('m1')] } as unknown as ThreadGroup;
  const { result } = renderHook(() => usePhoneConversation(vi.fn()));
  act(() => result.current.showPhoneConversation(thread, [message('m1'), message('m2')], { client: null }));
  act(() => result.current.patchPhoneConversation(message('m2'), (email) => ({ ...email, mailboxIds: { inbox: true } })));
  const { conversationThread, conversationEmails } = result.current;
  expect(conversationThread!.latestEmail.mailboxIds).toEqual({ inbox: true });
  expect([conversationThread!.emails, conversationEmails].map((emails) => emails.map((email) => [email.id, Object.keys(email.mailboxIds)]))).toEqual([
    [['m2', ['inbox']], ['m1', ['trash']]], [['m1', ['trash']], ['m2', ['inbox']]],
  ]);
});

it('reloadPhoneConversation preserves source stamps, filters trashed messages, and annotates scheduled sends', async () => {
  const { useEmailStore } = await import('@/stores/email-store');
  useEmailStore.setState({
    mailboxes: [
      { id: 'inbox', name: 'Inbox', role: 'inbox', accountId: 'acc-b' },
      { id: 'trash', name: 'Trash', role: 'trash', accountId: 'acc-b' },
    ] as never,
    selectedMailbox: 'inbox',
    scheduledSubmissionByEmailId: new Map([
      ['login-b|acc-b|m-sched', { submissionId: 'sub-1', identityId: 'id-1', sendAt: '2026-12-30T10:00:00Z', undoStatus: 'pending' }],
    ]),
  });
  const stampedRef = {
    id: 'm1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
    sourceClientAccountId: 'login-b', sourceAccountId: 'acc-b',
  } as unknown as Email;
  const trashed = { id: 'm-trash', threadId: 't1', mailboxIds: { trash: true }, keywords: { $seen: true } } as unknown as Email;
  const scheduled = { id: 'm-sched', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true } } as unknown as Email;
  const fresh = { id: 'm1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true } } as unknown as Email;
  const client = { getThreadEmails: vi.fn(async () => [trashed, fresh, scheduled]), getAccountId: () => 'acc-b' } as never;
  const thread = { threadId: 't1', threadKey: 'login-b:acc-b:t1', latestEmail: stampedRef, emails: [stampedRef] } as unknown as ThreadGroup;

  const { result } = renderHook(() => usePhoneConversation(vi.fn()));
  act(() => result.current.showPhoneConversation(thread, [stampedRef], { client, clientAccountId: 'login-b', accountId: 'acc-b' }));
  const seq = result.current.conversationOpenSeqRef.current;

  await act(async () => {
    await result.current.reloadPhoneConversation(thread, { client, clientAccountId: 'login-b', accountId: 'acc-b' }, seq);
  });

  expect(result.current.conversationEmails.map((e) => e.id)).toEqual(['m1', 'm-sched']);
  expect(result.current.conversationEmails[0].sourceClientAccountId).toBe('login-b');
  expect(result.current.conversationEmails[0].sourceAccountId).toBe('acc-b');
  expect(result.current.conversationEmails[1].isScheduled).toBe(true);
});

it('reloadPhoneConversation hides trashed latestEmail, promotes newest remaining message, ignores slower reloads, and keeps unchanged attachments', async () => {
  const { useEmailStore } = await import('@/stores/email-store');
  useEmailStore.setState({
    mailboxes: [
      { id: 'inbox', name: 'Inbox', role: 'inbox', accountId: 'acc-a' },
      { id: 'trash', name: 'Trash', role: 'trash', accountId: 'acc-a' },
    ] as never,
    selectedMailbox: 'inbox',
    scheduledSubmissionByEmailId: new Map(),
  });

  const att = [{ blobId: 'b1', partId: 'p1', cid: 'pic@cid', name: 'pic.png', type: 'image/png', size: 3 }];
  const m1Old = { id: 'm1', threadId: 't1', mailboxIds: { inbox: true }, keywords: {}, receivedAt: '2026-12-28T10:00:00Z', attachments: att } as unknown as Email;
  const m2Mid = { id: 'm2', threadId: 't1', mailboxIds: { inbox: true }, keywords: {}, receivedAt: '2026-12-29T10:00:00Z' } as unknown as Email;
  const m3New = { id: 'm3', threadId: 't1', mailboxIds: { inbox: true }, keywords: {}, receivedAt: '2026-12-30T10:00:00Z' } as unknown as Email;
  const m0Trashed = { id: 'm0', threadId: 't1', mailboxIds: { trash: true }, keywords: {}, receivedAt: '2026-12-27T10:00:00Z' } as unknown as Email;

  let resolveSlow!: (v: Email[]) => void;
  let resolveFast!: (v: Email[]) => void;
  let call = 0;
  const client = {
    getAccountId: () => 'acc-a',
    getThreadEmails: vi.fn(() => {
      call += 1;
      if (call === 1) {
        // m3 (thread.latestEmail) moved to Trash; m0 was already in Trash. Newest first.
        return Promise.resolve([
          { ...m3New, mailboxIds: { trash: true } },
          m2Mid,
          { ...m1Old, attachments: [{ ...att[0] }] },
          m0Trashed,
        ]);
      }
      if (call === 2) return new Promise<Email[]>((r) => { resolveSlow = r; });
      return new Promise<Email[]>((r) => { resolveFast = r; });
    }),
  } as never;

  const thread = { threadId: 't1', threadKey: 't1', latestEmail: m3New, emails: [m3New, m2Mid, m1Old] } as unknown as ThreadGroup;
  const source = { client, clientAccountId: 'login-a', accountId: 'acc-a' };
  const { result } = renderHook(() => usePhoneConversation(vi.fn()));
  act(() => result.current.showPhoneConversation(thread, [m3New, m2Mid, m1Old], source));
  const seq = result.current.conversationOpenSeqRef.current;

  // 1. Trashing latestEmail hides both m3 and m0, promotes newest remaining (m2), and keeps m1's attachments reference.
  await act(async () => { await result.current.reloadPhoneConversation(thread, source, seq); });
  expect(result.current.conversationEmails.map((e) => e.id)).toEqual(['m2', 'm1']);
  expect(result.current.conversationThread?.latestEmail.id).toBe('m2');
  expect(result.current.conversationEmails[1].attachments).toBe(att);

  // 2. Concurrent reloads: faster second reload wins; slower first reload does not overwrite it.
  const slowReload = result.current.reloadPhoneConversation(thread, source, seq);
  const fastReload = result.current.reloadPhoneConversation(thread, source, seq);
  resolveFast([{ ...m2Mid, keywords: { '$label:work': true, '$label:personal': true } }, m1Old]);
  await act(async () => { await fastReload; });
  resolveSlow([{ ...m2Mid, keywords: { '$label:work': true } }, m1Old]);
  await act(async () => { await slowReload; });
  expect(result.current.conversationEmails[0].keywords).toEqual({ '$label:work': true, '$label:personal': true });
});
