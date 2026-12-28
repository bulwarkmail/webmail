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
