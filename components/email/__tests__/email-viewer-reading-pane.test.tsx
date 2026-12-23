import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Identity, Mailbox } from '@/lib/jmap/types';
import { useSettingsStore } from '@/stores/settings-store';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { DEFAULT_ORGANISATION_POLICY } from '@/lib/admin/organisation-policy';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { usePolicyStore } from '@/stores/policy-store';
import { useAuthStore } from '@/stores/auth-store';

vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
}));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/components/plugins/plugin-slot', () => ({
  PluginSlot: ({ name, className }: { name: string; className?: string }) => <div data-plugin-slot={name} className={className} />,
}));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const { EmailViewer } = await import('../email-viewer');
const { conversationOpenPlan, conversationShortDate } = await import('../mv-conversation');
const { ExternalSenderChip } = await import('../external-sender-chip');

// Each part sets the settings it needs; none may carry over into the next.
const settingsAtStart = useSettingsStore.getState();
afterEach(() => { useSettingsStore.setState(settingsAtStart, true); });

describe('conversation headers', () => {
  // mail-p2-4: in the default layout's conversation every message has the same
  // header (sender, short date with the full one on hover, Reply, Reply all and
  // Forward), the subject line has no date of its own, and the newest message
  // is open, also when it is your own reply.

  const mailboxes = [
    { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
  ] as unknown as Mailbox[];

  function mail(n: number, overrides: Partial<Email> = {}): Email {
    return {
      id: `m${n}`, blobId: `b${n}`, threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
      from: [{ name: `Sender ${n}`, email: `s${n}@example.com` }], to: [{ name: 'Me', email: 'me@example.com' }],
      subject: 'Offsite agenda', receivedAt: `2026-01-0${n}T10:00:00Z`, sentAt: `2026-01-0${n}T10:00:00Z`, preview: `Preview ${n}`,
      hasAttachment: false, size: 100, ...overrides,
    } as unknown as Email;
  }
  function withBody(e: Email, text: string): Email {
    return {
      ...e, textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [], attachments: [],
      bodyValues: { '1': { value: text, isTruncated: false } },
    } as unknown as Email;
  }

  const expandedIds = (c: HTMLElement) =>
    [...c.querySelectorAll('[data-mv-conversation-expanded]')].map((e) => e.getAttribute('data-email-id'));

  describe('conversation headers in the default layout', () => {
    beforeEach(() => {
      useSettingsStore.setState({ interfaceLayout: 'default', markAsReadDelay: 0, timeFormat: '24h' });
    });

    it('gives the open message the date and Reply, Reply all, Forward on its sender line', () => {
      const open = withBody(mail(3), 'Newest body');
      const onReply = vi.fn();
      const onReplyAll = vi.fn();
      const onForward = vi.fn();
      const { container } = render(
        <EmailViewer email={open} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox"
          mvConversation={[mail(1), mail(2), open]} conversationPane
          onReply={onReply} onReplyAll={onReplyAll} onForward={onForward} />,
      );
      const header = container.querySelector('[data-mv-open-header]') as HTMLElement;
      const actions = header.querySelector('[data-mv-sender-actions]') as HTMLElement;
      expect(actions).not.toBeNull();
      fireEvent.click(within(actions).getByRole('button', { name: 'reply' }));
      fireEvent.click(within(actions).getByRole('button', { name: 'reply_all' }));
      fireEvent.click(within(actions).getByRole('button', { name: 'forward' }));
      expect(onReply).toHaveBeenCalled();
      expect(onReplyAll).toHaveBeenCalled();
      expect(onForward).toHaveBeenCalled();
      const date = actions.querySelector('time[data-conversation-date]') as HTMLElement;
      expect(date.getAttribute('title')!.length).toBeGreaterThan(date.textContent!.length);
      // No second date on the subject line.
      expect(container.querySelectorAll('time[data-conversation-date]').length).toBe(3);
      expect(container.querySelector('.sm\\:block .whitespace-nowrap')).toBeNull();
    });

    it('gives a conversation of one message the same header (pass 3)', () => {
      const open = withBody(mail(3), 'Only message');
      const onForward = vi.fn();
      // No thread of two or more came back: no mvConversation at all.
      const { container } = render(
        <EmailViewer email={open} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox"
          conversationPane onReply={vi.fn()} onReplyAll={vi.fn()} onForward={onForward} />,
      );
      const actions = container.querySelector('[data-mv-sender-actions]') as HTMLElement;
      expect(actions).not.toBeNull();
      fireEvent.click(within(actions).getByRole('button', { name: 'forward' }));
      expect(onForward).toHaveBeenCalled();
      const date = actions.querySelector('time[data-conversation-date]') as HTMLElement;
      expect(date.getAttribute('title')!.length).toBeGreaterThan(date.textContent!.length);
      // Not the long date beside the subject.
      expect(container.querySelector('.sm\\:block .whitespace-nowrap')).toBeNull();
    });

    it('never cuts or hides a sender address: the name gives way, or the line wraps (mail-p3-13)', () => {
      const open = withBody(mail(3, { from: [{ name: 'DSO usability audit mail (throwaway)', email: 'dso-ux-mail@example.org' }] }), 'Newest');
      const older = withBody(mail(2, { keywords: {}, from: [{ name: 'Sam Ortega', email: 'sam.ortega@example.com' }] }), 'Older');
      const { container } = render(
        <EmailViewer email={open} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox"
          mvConversation={[mail(1), older, open]} conversationPane onReplyConversationEmail={vi.fn()} />,
      );
      const lines = [...container.querySelectorAll<HTMLElement>('[data-sender-line]')];
      // The unfolded older message and the open one.
      expect(lines.length).toBe(2);
      for (const line of lines) {
        const address = line.querySelector<HTMLElement>('[data-sender-address]')!;
        expect(address).not.toBeNull();
        // Never "example.or…", and never on a second line that is clipped.
        expect(address.className).not.toMatch(/truncate|text-ellipsis/);
        expect(line.className).toMatch(/flex-wrap/);
        expect(line.className).not.toMatch(/overflow-hidden|\bh-5\b/);
        expect(line.getAttribute('title')).toMatch(/<.+@.+>/);
      }
      expect(lines[0].textContent).toContain('<sam.ortega@example.com>');
    });

    it('keeps the plain reader header with "Show emails as individual messages"', () => {
      const open = withBody(mail(3), 'Only message');
      const { container } = render(
        <EmailViewer email={open} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox"
          onReply={vi.fn()} onReplyAll={vi.fn()} onForward={vi.fn()} />,
      );
      expect(container.querySelector('[data-mv-sender-actions]')).toBeNull();
    });

    it('gives an unfolded older message Forward too, in the same short date style', () => {
      const open = withBody(mail(3), 'Newest body');
      const onForward = vi.fn();
      const older = withBody(mail(2, { keywords: {} }), 'Older body');
      const { container } = render(
        <EmailViewer email={open} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox"
          mvConversation={[mail(1), older, open]} conversationPane
          onReplyConversationEmail={vi.fn()} onReplyAllConversationEmail={vi.fn()} onForwardConversationEmail={onForward} />,
      );
      const card = container.querySelector('[data-mv-conversation-expanded][data-email-id="m2"]') as HTMLElement;
      fireEvent.click(within(card).getByRole('button', { name: 'forward' }));
      expect(onForward).toHaveBeenCalledWith(expect.objectContaining({ id: 'm2' }));
      // Not Gmail's "(n days ago)".
      expect(card.querySelector('time')!.textContent).not.toMatch(/\(/);
    });

    it('opens your own newer reply and folds the read message you clicked', () => {
      const open = withBody(mail(2), 'Their message');
      const mine = mail(3, { from: [{ name: 'Me', email: 'me@example.com' }], mailboxIds: { sent: true } });
      const { container } = render(
        <EmailViewer email={open} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox"
          mvConversation={[mail(1), open, mine]} conversationPane />,
      );
      expect(expandedIds(container)).toEqual(['m3']);
      expect(container.querySelector('[data-mv-open-folded]')).not.toBeNull();
      expect(container.querySelector('[data-mv-open-header]')).toBeNull();
      // Folded, it leaves neither its plugin footer nor the gap kept below its
      // body: the reply follows its card as it follows the earlier ones.
      expect(container.querySelector('[data-plugin-slot="email-footer"]')!.classList.contains('hidden')).toBe(true);
      expect(container.querySelector('[data-mv-conversation-after]')!.classList.contains('mt-4')).toBe(false);
    });

    it('lets the later messages follow an unfolded open message with their line on the tinted pane, and keep their air elsewhere', () => {
      const open = withBody(mail(2, { keywords: {} }), 'Their message');
      const mine = mail(3, { from: [{ name: 'Me', email: 'me@example.com' }], mailboxIds: { sent: true } });
      const viewer = () => (
        <EmailViewer email={open} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox"
          mvConversation={[mail(1), open, mine]} conversationPane />
      );
      const after = (c: HTMLElement) => c.querySelector('[data-mv-conversation-after]')!;
      const { container, unmount } = render(viewer());
      expect(container.querySelector('[data-mv-open-header]')).not.toBeNull();
      expect(container.querySelector('[data-plugin-slot="email-footer"]')!.classList.contains('hidden')).toBe(false);
      // On the tinted pane a gap would be a strip under the body.
      expect(after(container).classList.contains('mt-4')).toBe(false);
      unmount();

      // The reading card puts the conversation on a card of the page colour.
      useSettingsStore.setState({ readingWidth: 'comfortable' });
      const card = render(viewer());
      expect(card.container.querySelector('[data-reading-card]')).not.toBeNull();
      expect(after(card.container).classList.contains('mt-4')).toBe(true);
      card.unmount();

      // Mountain View reads it on one plain sheet, here without the reading
      // card: there the gap is air, until the open message folds.
      useSettingsStore.setState({ interfaceLayout: 'mountain-view', readingWidth: 'full' });
      const mv = render(viewer()).container;
      expect(mv.querySelector('[data-reading-card]')).toBeNull();
      expect(after(mv).classList.contains('mt-4')).toBe(true);
      fireEvent.click(mv.querySelector('[data-mv-open-header]')!);
      expect(mv.querySelector('[data-mv-open-folded]')).not.toBeNull();
      expect(after(mv).classList.contains('mt-4')).toBe(false);
    });
  });

  describe('conversationOpenPlan', () => {
    it('keeps the open message when it is the newest', () => {
      expect(conversationOpenPlan([mail(1), mail(2)], 'm2')).toEqual({ expanded: [], foldOpen: false, newestId: null });
    });
    it('keeps an unread open message open beside the newest', () => {
      const plan = conversationOpenPlan([mail(1, { keywords: {} }), mail(2)], 'm1');
      expect(plan).toEqual({ expanded: ['m2'], foldOpen: false, newestId: 'm2' });
    });
    it('never picks a draft or a scheduled message as the newest', () => {
      const plan = conversationOpenPlan([mail(1), mail(2, { keywords: { $draft: true, $seen: true } }), mail(3, { isScheduled: true })], 'm1');
      expect(plan.newestId).toBeNull();
    });
  });

  describe('conversationShortDate', () => {
    const now = new Date('2026-11-04T12:00:00Z');
    it('has no relative part and no year this year', () => {
      const text = conversationShortDate('2026-10-21T13:40:00Z', '24h', now);
      expect(text).not.toMatch(/2026|ago|\(/);
      expect(text).toMatch(/21/);
    });
    it('has the year for older mail', () => {
      expect(conversationShortDate('2025-10-21T13:40:00Z', '24h', now)).toMatch(/2025/);
    });
  });
});

describe('the conversation pane', () => {
  // The default layout's reading pane shows the whole conversation, as Mountain
  // View does: the newest message open, the older ones folded to a line each
  // and unfolded in place. Without `conversationPane` it shows the message alone.

  const mailboxes = [
    { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
  ] as unknown as Mailbox[];

  function mail(n: number, overrides: Partial<Email> = {}): Email {
    return {
      id: `m${n}`, blobId: `b${n}`, threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
      from: [{ name: `Sender ${n}`, email: `s${n}@example.com` }], to: [{ name: 'Me', email: 'me@example.com' }],
      subject: 'Offsite agenda', receivedAt: `2026-01-0${n}T10:00:00Z`, preview: `Preview ${n}`,
      hasAttachment: false, size: 100, ...overrides,
    } as unknown as Email;
  }
  function withBody(e: Email, text: string): Email {
    return {
      ...e, textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [], attachments: [],
      bodyValues: { '1': { value: text, isTruncated: false } },
    } as unknown as Email;
  }

  const foldedIds = (c: HTMLElement) =>
    [...c.querySelectorAll('[data-mv-conversation-card]')].map((e) => e.getAttribute('data-email-id'));
  const expandedIds = (c: HTMLElement) =>
    [...c.querySelectorAll('[data-mv-conversation-expanded]')].map((e) => e.getAttribute('data-email-id'));

  function renderViewer(conversation: Email[], open: Email, props: Partial<Parameters<typeof EmailViewer>[0]> = {}) {
    return render(
      <EmailViewer
        email={open}
        mailboxes={mailboxes}
        selectedMailbox="inbox"
        currentMailboxRole="inbox"
        mvConversation={conversation}
        {...props}
      />,
    );
  }

  describe('The conversation in the default layout\'s reading pane', () => {
    beforeEach(() => {
      useSettingsStore.setState({ interfaceLayout: 'default', markAsReadDelay: 0 });
    });

    it('shows the older messages folded above the open newest one', () => {
      const open = withBody(mail(6), 'Newest body');
      const conversation = [mail(1), mail(2), mail(3), mail(4), mail(5), open];
      const { container } = renderViewer(conversation, open, { conversationPane: true });

      // A long run keeps its first and last message around a count.
      expect(foldedIds(container)).toEqual(['m1', 'm5']);
      expect(container.querySelector('[data-mv-conversation-before]')).not.toBeNull();
      expect(screen.getByText('Newest body')).toBeInTheDocument();

      // The count names what it does, and shows the rest.
      fireEvent.click(screen.getByRole('button', { name: 'show_older' }));
      expect(foldedIds(container)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5']);
    });

    it('unfolds an older message in place and loads its body', () => {
      const open = withBody(mail(3), 'Newest body');
      const onLoad = vi.fn();
      const { container } = renderViewer([mail(1), mail(2), open], open, {
        conversationPane: true,
        onLoadConversationEmail: onLoad,
      });
      fireEvent.click(screen.getByText('Sender 1'));
      expect(expandedIds(container)).toEqual(['m1']);
      expect(onLoad).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' }));
    });

    it('opens unread older messages unfolded and marks them read', () => {
      const open = withBody(mail(3), 'Newest body');
      const onRead = vi.fn();
      const { container } = renderViewer([mail(1), mail(2, { keywords: {} }), open], open, {
        conversationPane: true,
        onMarkConversationEmailRead: onRead,
      });
      expect(expandedIds(container)).toEqual(['m2']);
      expect(onRead).toHaveBeenCalledWith(expect.objectContaining({ id: 'm2' }));
    });

    it('shows the message alone without it ("Show emails as individual messages")', () => {
      const open = withBody(mail(3), 'Newest body');
      const { container } = renderViewer([mail(1), mail(2), open], open);
      expect(foldedIds(container)).toEqual([]);
      expect(container.querySelector('[data-mv-conversation-before]')).toBeNull();
      expect(screen.getByText('Newest body')).toBeInTheDocument();
    });
  });
});

describe('drafts', () => {
  // A draft showed two Edit buttons side by side: in the toolbar and in the
  // "This message is a draft" banner.

  const mailboxes = [
    { id: 'drafts', name: 'Drafts', role: 'drafts', parentId: null, myRights: { mayAddItems: true } },
  ] as unknown as Mailbox[];

  const draft = {
    id: 'd1', blobId: 'b1', threadId: 't1', mailboxIds: { drafts: true },
    keywords: { $seen: true, $draft: true },
    from: [{ name: 'User A', email: 'usera@example.org' }], to: [{ email: 'userb@example.org' }],
    subject: 'Draft', receivedAt: '2026-01-01T00:00:00Z', preview: 'Draft', hasAttachment: false,
    size: 100, textBody: [], htmlBody: [], attachments: [], bodyValues: {},
  } as unknown as Email;

  describe('draft view', () => {
    it('offers Edit once', () => {
      render(
        <EmailViewer
          email={draft}
          mailboxes={mailboxes}
          selectedMailbox="drafts"
          currentMailboxRole="drafts"
          onEditDraft={vi.fn()}
        />,
      );

      expect(screen.getByText('draft_banner')).toBeInTheDocument();
      expect(screen.getAllByText('edit_draft')).toHaveLength(1);
    });
  });

  // #1903: Mountain View's toolbar greys its buttons but leaves the filled ones
  // (Edit on a draft, Send now on a scheduled message) their own colours.
  describe('filled reader buttons', () => {
    it('marks Edit on a draft and Send now on a scheduled message as filled', () => {
      const { unmount } = render(
        <EmailViewer email={draft} mailboxes={mailboxes} selectedMailbox="drafts" currentMailboxRole="drafts" onEditDraft={vi.fn()} />,
      );
      expect(screen.getByTestId('edit-draft')).toHaveAttribute('data-filled');
      unmount();

      const scheduled = { ...draft, keywords: { $seen: true }, isScheduled: true, scheduledUndoStatus: 'pending' } as unknown as Email;
      render(<EmailViewer email={scheduled} mailboxes={mailboxes} selectedMailbox="drafts" currentMailboxRole="drafts" />);
      expect(screen.getByTitle('send_now')).toHaveAttribute('data-filled');
    });
  });
});

describe('the External chip', () => {
  const mailboxes = [
    { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
  ] as unknown as Mailbox[];

  const message = (from: string) => ({
    id: 'm1', blobId: 'b1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
    from: [{ name: 'Sender', email: from }], to: [{ name: 'Org Alice', email: 'org-alice@example.org' }],
    subject: 'Hello', receivedAt: '2026-01-01T00:00:00Z', preview: 'Hello', hasAttachment: false, size: 100,
    textBody: [{ partId: '1', type: 'text/html' }], htmlBody: [{ partId: '1', type: 'text/html' }], attachments: [],
    bodyValues: { '1': { value: '<p>Body</p>' } },
  }) as unknown as Email;

  function setExternalMail(patch: Partial<typeof DEFAULT_ORGANISATION_POLICY.externalMail>) {
    usePolicyStore.setState({
      policy: {
        ...DEFAULT_POLICY,
        organisation: { ...DEFAULT_ORGANISATION_POLICY, externalMail: { ...DEFAULT_ORGANISATION_POLICY.externalMail, ...patch } },
      },
    });
  }

  async function openMessage(from: string) {
    const view = render(<EmailViewer email={message(from)} isLoading={false} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />);
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    return view;
  }

  beforeEach(() => {
    clearAllHooks();
    setExternalMail({});
    useAuthStore.setState({ identities: [{ id: 'i1', name: 'Org Alice', email: 'org-alice@example.org' } as unknown as Identity] });
  });

  describe('External sender chip', () => {
    it('names the sender domain in its tooltip when the label is on', () => {
      setExternalMail({ senderLabel: true });
      const { container } = render(<ExternalSenderChip from={[{ email: "org-dave@org-two.test" }]} />);
      const chip = container.querySelector('[data-external-sender-chip]');
      expect(chip?.textContent).toContain('sender_label');
      expect(chip?.getAttribute('title')).toBe('sender_tooltip');
    });

    it('shows in the reader header for a sender outside the organisation', async () => {
      setExternalMail({ senderLabel: true });
      const { container } = await openMessage('org-dave@org-two.test');
      expect(container.querySelectorAll('[data-external-sender-chip]').length).toBeGreaterThan(0);
    });

    it('stays away for a sender in an identity domain or its subdomain', async () => {
      setExternalMail({ senderLabel: true });
      const { container } = await openMessage('org-bob@example.org');
      expect(container.querySelector('[data-external-sender-chip]')).toBeNull();
      const sub = render(<ExternalSenderChip from={[{ email: "someone@eu.example.org" }]} />);
      expect(sub.container.querySelector('[data-external-sender-chip]')).toBeNull();
    });

    it('stays away for a domain the admin listed', async () => {
      setExternalMail({ senderLabel: true, domains: ['org-two.test'] });
      const { container } = await openMessage('org-dave@org-two.test');
      expect(container.querySelector('[data-external-sender-chip]')).toBeNull();
    });

    it('stays away while the label is off, even with the recipient warning on', async () => {
      setExternalMail({ senderLabel: false, recipientWarning: true });
      const { container } = await openMessage('org-dave@org-two.test');
      expect(container.querySelector('[data-external-sender-chip]')).toBeNull();
    });
  });
});
