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
