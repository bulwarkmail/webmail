// #2702: a conversation mixes mail from several folders, but only the message
// that was opened said where it lived. Each message now shows the folders it
// is in and the labels on it, the way a list row does.
import { render, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';

vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => ({ enabled: false }), canWopiOpen: () => false }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const { ThreadConversationView } = await import('@/components/email/thread-conversation-view');
const { MvConversationCard, MvExpandedConversationCard } = await import('@/components/email/mv-conversation');
const { ConversationMessageChips } = await import('@/components/email/conversation-message-chips');

const folders = [
  { id: 'inbox', name: 'Inbox', role: 'inbox' },
  { id: 'sent', name: 'Sent Items', role: 'sent' },
  { id: 'archive', name: 'Archive', role: 'archive' },
] as unknown as Mailbox[];

function mail(id: string, mailboxIds: Record<string, boolean>, keywords: Record<string, boolean> = {}): Email {
  return {
    id, threadId: 't1', mailboxIds, keywords: { $seen: true, ...keywords },
    from: [{ name: `Sender ${id}`, email: `${id}@t.example` }], to: [{ email: 'me@example.org' }],
    subject: 'Plans', receivedAt: '2026-11-02T10:00:00Z', preview: id, size: 1, hasAttachment: false,
    htmlBody: [], textBody: [], attachments: [], bodyValues: {},
  } as unknown as Email;
}

function chips(root: HTMLElement) {
  const row = root.querySelector('[data-conversation-message-chips]');
  return {
    folders: [...(row?.querySelectorAll('[data-conversation-folder]') ?? [])].map((el) => el.getAttribute('data-conversation-folder')),
    text: row?.textContent ?? '',
  };
}

describe('folders and labels on each message of a conversation (#2702)', () => {
  it("names each message's own folder and labels, not the folder the conversation was opened from", () => {
    useEmailStore.setState({ mailboxes: folders, accountMailboxes: {}, viewingAccountId: null } as never);
    useSettingsStore.setState({ emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }], showTagChips: true });
    const sent = mail('m1', { sent: true });
    const archived = mail('m2', { archive: true }, { '$label:work': true });
    const { container } = render(
      <ThreadConversationView
        thread={{ threadId: 't1', emails: [archived, sent], latestEmail: archived } as never}
        emails={[sent, archived]}
        onBack={() => {}}
      />,
    );
    const older = container.querySelector<HTMLElement>('[data-thread-email-id="m1"]')!;
    const newer = container.querySelector<HTMLElement>('[data-thread-email-id="m2"]')!;
    // The role's name, not the server's "Sent Items".
    expect(chips(older)).toMatchObject({ folders: ['sent'], text: expect.stringContaining('mailboxes.sent') });
    expect(chips(newer).folders).toEqual(['archive']);
    expect(within(newer).getByText('Work')).toBeInTheDocument();
    expect(within(older).queryByText('Work')).not.toBeInTheDocument();
  });

  it('hides the labels when the list hides its tag chips, and still shows the folder', () => {
    useEmailStore.setState({ mailboxes: folders } as never);
    useSettingsStore.setState({ showTagChips: false, emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }] });
    const { container } = render(<MvConversationCard email={mail('m1', { inbox: true }, { '$label:work': true })} timeFormat="24h" />);
    expect(chips(container).folders).toEqual(['inbox']);
    expect(container.textContent).not.toContain('Work');
  });

  it('shows both on an unfolded message', () => {
    useEmailStore.setState({ mailboxes: folders } as never);
    useSettingsStore.setState({ showTagChips: true, emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }] });
    const { container } = render(
      <MvExpandedConversationCard email={mail('m1', { archive: true }, { '$label:work': true })} timeFormat="24h" onCollapse={() => {}} />,
    );
    expect(chips(container).folders).toEqual(['archive']);
    expect(within(container).getByText('Work')).toBeInTheDocument();
  });

  it('omits labels when showTags is false, keeping only the folder', () => {
    useEmailStore.setState({ mailboxes: folders } as never);
    useSettingsStore.setState({ showTagChips: true, emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }] });
    const { container } = render(
      <ConversationMessageChips email={mail('m1', { inbox: true }, { '$label:work': true })} showTags={false} />,
    );
    expect(chips(container).folders).toEqual(['inbox']);
    expect(container.textContent).not.toContain('Work');
  });
});
