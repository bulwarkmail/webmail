import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { useToastStore } from '@/stores/toast-store';
import { renderPhoneConversation, type PhoneConversationProps } from '../mail-phone-conversation';

// Undo of a draft discarded in a phone's conversation (#2363).

const message = (id: string, threadId: string) => ({ id, threadId, keywords: {} }) as Email;
const [a1, draft, a2, b1] = [message('a1', 'a'), message('draft', 'a'), message('a2', 'a'), message('b1', 'b')];

function setup() {
  const page = { emails: [a1, draft, a2], openSeq: { current: 1 } };
  const element = renderPhoneConversation((() => ({ mailboxes: [], accountMailboxes: {} })) as never, {
    activeEmails: [], conversationBlobSource: undefined, conversationEmails: page.emails,
    conversationOpenSeqRef: page.openSeq, conversationThread: { latestEmail: a2 }, handleDiscardDraft: vi.fn(async () => {}),
    mailboxes: [], tComposeUx: (key: string) => key,
    setConversationEmails: (next: Email[] | ((prev: Email[]) => Email[])) => {
      page.emails = typeof next === 'function' ? next(page.emails) : next;
    },
  } as unknown as PhoneConversationProps) as ReactElement<{ onDiscardDraft: (email: Email) => void }>;
  element.props.onDiscardDraft(draft);
  const undo = () => useToastStore.getState().toasts.at(-1)!.action!.onClick();
  return { page, undo };
}

afterEach(() => useToastStore.getState().clearToasts());

describe('undo of a discarded draft', () => {
  it('puts the draft back in its place while its conversation is open', () => {
    const { page, undo } = setup();
    expect(page.emails).toEqual([a1, a2]);
    undo();
    expect(page.emails).toEqual([a1, draft, a2]);
  });

  it('leaves another conversation opened since as it is', () => {
    const { page, undo } = setup();
    page.openSeq.current++;
    page.emails = [b1];
    undo();
    expect(page.emails).toEqual([b1]);
  });
});
