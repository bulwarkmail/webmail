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
