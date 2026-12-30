import { describe, expect, it, vi, afterEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { formatDate } from '@/lib/date-format';

vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => ({ enabled: false }), canWopiOpen: () => false }));
vi.mock('@/hooks/use-own-domain-address', () => ({ useOwnDomainAddress: () => (address: string) => address }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
const { ThreadConversationView } = await import('@/components/email/thread-conversation-view');
const { useSettingsStore } = await import('@/stores/settings-store');

// The phone conversation view had Back and per-message Reply only: deleting or
// archiving a conversation meant going back and long-pressing its row. Its
// header now has Archive, Delete, Move and a ⋮ with the row's other actions.
describe('the header and message actions', () => {
  const email = {
    id: 'e1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
    from: [{ name: 'Sender', email: 'sender@t.example' }], to: [{ email: 'me@example.org' }],
    subject: 's', receivedAt: '2026-09-26T10:00:00Z', size: 1, preview: 'hi', hasAttachment: false,
    htmlBody: [], textBody: [], attachments: [], bodyValues: {},
  };

  const rights = { mayAddItems: true, mayReadItems: true, mayRemoveItems: true };
  const mailboxes = [
    { id: 'inbox', name: 'Inbox', role: 'inbox', sortOrder: 0, totalEmails: 1, unreadEmails: 0, myRights: rights },
    { id: 'projects', name: 'Projects', sortOrder: 5, totalEmails: 0, unreadEmails: 0, myRights: rights },
  ];

  function renderView(actions: Record<string, unknown>) {
    render(
      <ThreadConversationView
        thread={{ threadId: 't1', emails: [email], latestEmail: email } as never}
        emails={[email] as never}
        onBack={() => {}}
        mailboxRole="inbox"
        actions={{ mailboxes: mailboxes as never, selectedMailbox: 'inbox', currentMailboxRole: 'inbox', ...actions }}
      />,
    );
  }

  describe('phone conversation header', () => {
    it('archives and deletes', () => {
      const handlers = { onArchive: vi.fn(), onDelete: vi.fn() };
      renderView(handlers);
      fireEvent.click(screen.getByRole('button', { name: 'context_menu.archive' }));
      fireEvent.click(screen.getByRole('button', { name: 'context_menu.delete' }));
      for (const handler of Object.values(handlers)) expect(handler).toHaveBeenCalledTimes(1);
    });

    it('moves to a folder picked from Move', () => {
      const onMoveToMailbox = vi.fn();
      renderView({ onMoveToMailbox });
      fireEvent.click(screen.getByRole('button', { name: 'email_viewer.move_to' }));
      const menu = screen.getByRole('menu');
      fireEvent.click(within(menu).getByText('Projects'));
      expect(onMoveToMailbox).toHaveBeenCalledWith('projects');
    });

    it('offers the rest of the message actions under ⋮: Report spam, Mark as unread', () => {
      const handlers = { onMarkAsSpam: vi.fn(), onMarkAsRead: vi.fn() };
      renderView(handlers);
      fireEvent.click(screen.getByRole('button', { name: 'email_viewer.more_actions' }));
      fireEvent.click(within(screen.getByRole('menu')).getByText(/mark_as_spam/));
      expect(handlers.onMarkAsSpam).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByRole('button', { name: 'email_viewer.more_actions' }));
      fireEvent.click(within(screen.getByRole('menu')).getByText(/mark_unread/));
      expect(handlers.onMarkAsRead).toHaveBeenCalledWith(false);
    });

    it('keeps a long subject to two lines', () => {
      renderView({});
      expect(screen.getByRole('heading', { level: 2 }).className).toContain('line-clamp-2');
    });
  });

  // In Arabic the per-message "Reply all" and "Forward" were cut with no way to
  // read them, and the count said "3 رسالة" (one form for every number).
  describe('phone conversation messages', () => {
    it('counts the messages with the plural message', () => {
      renderView({});
      expect(screen.getByText('threads.messages_count')).toBeTruthy();
    });

    it('wraps the reply buttons instead of cutting their names', () => {
      render(
        <ThreadConversationView
          thread={{ threadId: 't1', emails: [email], latestEmail: email } as never}
          emails={[email] as never}
          onBack={() => {}}
          onReply={() => {}}
          onReplyAll={() => {}}
          onForward={() => {}}
        />,
      );
      const replyAll = screen.getByRole('button', { name: 'email_viewer.reply_all' });
      expect(replyAll.parentElement?.className).toContain('flex-wrap');
      for (const name of ['email_viewer.reply', 'email_viewer.reply_all', 'email_viewer.forward']) {
        const button = screen.getByRole('button', { name });
        // Shrinking is only allowed where the name may wrap inside the button.
        expect(button.className).not.toMatch(/(^|\s)min-w-0/);
        expect(button.className).toContain('@max-md/actions:whitespace-normal');
        expect(button.querySelector('.truncate')).toBeNull();
      }
    });
  });

  // English plain text in an Arabic UI read "1+" and ".change": the body took
  // the page's direction instead of its own, unlike the single reader.
  describe('phone conversation plain-text body', () => {
    it('takes its own text direction', async () => {
      const plain = {
        ...email, textBody: [{ partId: '1', type: 'text/plain' }],
        bodyValues: { '1': { value: '+1 on the draft.', isTruncated: false } },
      };
      render(
        <ThreadConversationView
          thread={{ threadId: 't1', emails: [plain], latestEmail: plain } as never}
          emails={[plain] as never}
          onBack={() => {}}
        />,
      );
      const body = await screen.findByText(/\+1 on the draft\./);
      expect(body.closest('[data-plugin-source="email-body"]')?.getAttribute('dir')).toBe('auto');
    });
  });
});

// compose-p2-6: on a phone the conversation listed a reply draft as an
// ordinary message, expanded at the top with Reply, Reply all and Forward.
// It is marked Draft and offers Edit and Discard instead.
describe('a reply draft', () => {
  const base = {
    threadId: 't1', mailboxIds: { inbox: true }, to: [{ email: 'me@example.org' }],
    subject: 's', size: 1, hasAttachment: false, htmlBody: [], textBody: [], attachments: [], bodyValues: {},
  };
  const received = { ...base, id: 'e1', keywords: { $seen: true }, from: [{ name: 'Ann', email: 'ann@t.example' }], receivedAt: '2026-11-01T10:00:00Z', preview: 'question' };
  const draft = { ...base, id: 'd1', keywords: { $seen: true, $draft: true }, from: [{ name: 'Me', email: 'me@example.org' }], receivedAt: '2026-11-02T10:00:00Z', preview: 'my answer' };

  function renderView(handlers: Record<string, unknown>) {
    render(
      <ThreadConversationView
        thread={{ threadId: 't1', emails: [draft, received], latestEmail: draft } as never}
        emails={[draft, received] as never}
        onBack={() => {}}
        onReply={() => {}}
        onReplyAll={() => {}}
        onForward={() => {}}
        {...handlers}
      />,
    );
  }

  describe('a draft in a phone conversation', () => {
    it('is marked Draft, and the newest received message is the one open', () => {
      renderView({});
      expect(screen.getAllByTestId('conversation-draft-label')).toHaveLength(1);
      // Only the received message is open, with its Reply.
      expect(screen.getAllByRole('button', { name: /email_viewer.reply$/ })).toHaveLength(1);
      expect(screen.queryByRole('button', { name: /email_viewer.edit_draft/ })).toBeNull();
    });

    it('offers Edit and Discard instead of Reply once opened', () => {
      const onEditDraft = vi.fn();
      const onDiscardDraft = vi.fn();
      renderView({ onEditDraft, onDiscardDraft });
      fireEvent.click(screen.getByText('my answer'));
      expect(screen.getAllByRole('button', { name: /email_viewer.reply$/ })).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', { name: /email_viewer.edit_draft/ }));
      fireEvent.click(screen.getByRole('button', { name: /email_composer.discard/ }));
      expect(onEditDraft).toHaveBeenCalledWith(expect.objectContaining({ id: 'd1' }));
      expect(onDiscardDraft).toHaveBeenCalledWith(expect.objectContaining({ id: 'd1' }));
    });
  });
});

// mail-p2-6: the phone listed a conversation newest first while every other
// layout reads it oldest first. It now reads oldest first too, with the
// newest message (your own reply as well) open at the bottom.
describe('the order of the messages', () => {
  const mail = (n: number, extra: Record<string, unknown> = {}) => ({
    id: `e${n}`, threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
    from: [{ name: `Sender ${n}`, email: `s${n}@t.example` }], to: [{ email: 'me@example.org' }],
    subject: 'Lunch', receivedAt: `2026-10-2${n}T10:00:00Z`, sentAt: `2026-10-2${n}T10:00:00Z`, size: 1, preview: `hi ${n}`, hasAttachment: false,
    htmlBody: [], textBody: [], attachments: [], bodyValues: {}, ...extra,
  });

  function renderView(emails: ReturnType<typeof mail>[]) {
    return render(
      <ThreadConversationView
        thread={{ threadId: 't1', emails, latestEmail: emails[0] } as never}
        emails={emails as never}
        onBack={() => {}}
        mailboxRole="inbox"
      />,
    );
  }

  const order = (c: HTMLElement) => [...c.querySelectorAll('[data-thread-email-id]')].map((e) => e.getAttribute('data-thread-email-id'));

  describe('phone conversation order', () => {
    it('lists the messages oldest first, as the thread arrives newest first', () => {
      const { container } = renderView([mail(3), mail(2), mail(1)]);
      expect(order(container)).toEqual(['e1', 'e2', 'e3']);
    });

    it('opens the newest message, your own reply too, and not a draft after it', () => {
      const mine = mail(3, { from: [{ name: 'Me', email: 'me@example.org' }], mailboxIds: { sent: true } });
      const draft = mail(4, { keywords: { $draft: true, $seen: true } });
      const { container } = renderView([draft, mine, mail(2), mail(1)]);
      const expanded = [...container.querySelectorAll('[data-thread-email-id]')]
        .filter((el) => el.querySelector('[aria-expanded="true"]'))
        .map((el) => el.getAttribute('data-thread-email-id'));
      expect(expanded).toEqual(['e3']);
    });
  });

  it('keeps a message unfolded when another one is deleted, and opens one that arrives', () => {
    const open = (c: HTMLElement) => [...c.querySelectorAll('[data-thread-email-id]')]
      .filter((el) => el.querySelector('[aria-expanded="true"]'))
      .map((el) => el.getAttribute('data-thread-email-id'));
    const view = (emails: ReturnType<typeof mail>[]) => (
      <ThreadConversationView thread={{ threadId: 't1', threadKey: 't1', emails, latestEmail: emails[0] } as never}
        emails={emails as never} onBack={() => {}} mailboxRole="inbox" />
    );
    const { container, rerender } = render(view([mail(3), mail(2), mail(1)]));
    fireEvent.click(container.querySelector('[data-thread-email-id="e1"] [aria-expanded="false"]')!);
    expect(open(container)).toEqual(['e1', 'e3']);
    rerender(view([mail(3), mail(1)]));
    expect(open(container)).toEqual(['e1', 'e3']);
    rerender(view([mail(4), mail(3), mail(1)]));
    expect(open(container)).toEqual(['e1', 'e3', 'e4']);
  });

  // Unread messages open too, unless "Show the whole conversation" is off:
  // then one message is open and the others are rows to open one at a time.
  describe('unread messages of a phone conversation', () => {
    const expanded = (c: HTMLElement) => [...c.querySelectorAll('[data-thread-email-id]')]
      .filter((el) => el.querySelector('[aria-expanded="true"]'))
      .map((el) => el.getAttribute('data-thread-email-id'));
    const unread = { keywords: {} };

    afterEach(() => {
      useSettingsStore.setState({ showConversationInReader: true });
    });

    it('open with the newest one', () => {
      const { container } = renderView([mail(3), mail(2, unread), mail(1, unread)]);
      expect(expanded(container)).toEqual(['e1', 'e2', 'e3']);
    });

    it('stay folded when the reader shows one message', () => {
      useSettingsStore.setState({ showConversationInReader: false });
      const { container } = renderView([mail(3), mail(2, unread), mail(1, unread)]);
      expect(expanded(container)).toEqual(['e3']);
    });
  });

  // #1699: each message shows when it arrived, as the list does.
  describe('conversation message dates', () => {
    it('show when a held-up message arrived, not when it was written', () => {
      const late = mail(3, { sentAt: '2026-10-21T10:00:00Z' });
      const { container } = renderView([late, mail(2), mail(1)]);
      const item = container.querySelector('[data-thread-email-id="e3"]')!;
      expect(item.textContent).toContain(formatDate('2026-10-23T10:00:00Z'));
      expect(item.textContent).not.toContain(formatDate('2026-10-21T10:00:00Z'));
    });
  });

  // A folded message shows its preview as text when the server's preview is HTML.
  describe('folded message preview', () => {
    it('shows the text of an HTML preview, not its markup', () => {
      const html = mail(1, { preview: '<!DOCTYPE html><html><body><p>Submit your meter reading.</p></body></html>' });
      const { container } = renderView([mail(2), html]);
      const item = container.querySelector('[data-thread-email-id="e1"]')!;
      expect(item.textContent).toContain('Submit your meter reading.');
      expect(item.textContent).not.toMatch(/<!doctype|<p>/i);
    });
  });
});
