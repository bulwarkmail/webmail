import { render, act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { clearAllHooks, identityHooks } from '@/lib/plugin-hooks';
import type { ReplyIdentityContext } from '@/lib/plugin-types';
import { useAuthStore } from '@/stores/auth-store';
import { forgetRememberedGroups, resetConfirmedGroups } from '@/lib/plugin-sandbox/account-kind';
import './helpers/noop-resize-observer';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
  useLocale: () => 'en',
  useFormatter: () => ({
    dateTime: (d: Date | string) => String(d),
    relativeTime: (d: Date | string) => String(d),
    number: (n: number) => String(n),
  }),
}));
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
}));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
const { EmailViewer } = await import('../email-viewer');

// #1694: a plugin picks the From of a quick reply. The box shows the address
// it goes out from, and Send and the sign-out draft carry the pick.
describe('its From', () => {
  const mailboxes = [
    { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
  ] as unknown as Mailbox[];

  // Forwarded from a Gmail account: To names a list, only Delivered-To the account.
  const message = {
    id: 'm1', blobId: 'b1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
    from: [{ name: 'Ben Carter', email: 'ben.carter@example.com' }], to: [{ name: 'List', email: 'list@example.net' }],
    headers: { 'Delivered-To': ' kaan.b@gmail.example' },
    subject: 'Hello', receivedAt: '2026-01-01T00:00:00Z', preview: 'Hello', hasAttachment: false, size: 100,
    textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [{ partId: '1', type: 'text/plain' }], attachments: [],
    bodyValues: { '1': { value: 'Plain body' } },
  } as unknown as Email;

  beforeEach(() => {
    clearAllHooks();
    useAuthStore.setState({
      identities: [
        { id: 'me', email: 'me@example.org', name: 'Me' },
        { id: 'gmail-b', email: 'kaan.b@gmail.example', name: 'Kaan' },
      ],
    } as never);
  });

  async function startQuickReply(onQuickReply = vi.fn(async (_text: string, _options?: { identityId?: string }) => true)) {
    render(<EmailViewer email={message} isLoading={false} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" onQuickReply={onQuickReply} onReply={vi.fn()} />);
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    const box = screen.getByPlaceholderText(/^quick_reply_to/);
    fireEvent.focus(box);
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    fireEvent.change(box, { target: { value: 'Thanks' } });
    return onQuickReply;
  }

  describe('quick reply From picked by a plugin', () => {
    it('asks once the user starts on it, shows the pick and sends with it', async () => {
      // Bulwark's own pick is the Delivered-To match; the plugin wants the other.
      const handler = vi.fn((ctx: ReplyIdentityContext) => (ctx.identityId === 'gmail-b' ? 'me' : undefined));
      identityHooks.onSelectReplyIdentity.register('p', handler);

      const onQuickReply = await startQuickReply();

      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler.mock.calls[0][0]).toMatchObject({ mode: 'quick-reply', email: { deliveredTo: ['kaan.b@gmail.example'] } });
      expect(screen.getByTestId('quick-reply-from')).toHaveTextContent('from: Me <me@example.org>');

      await act(async () => { fireEvent.click(screen.getByText('send')); });
      expect(onQuickReply).toHaveBeenCalledWith('Thanks', expect.objectContaining({ identityId: 'me' }));
    });

    it('shows the address Bulwark picked when no plugin listens', async () => {
      const onQuickReply = await startQuickReply();
      expect(screen.getByTestId('quick-reply-from')).toHaveTextContent('from: Kaan <kaan.b@gmail.example>');
      await act(async () => { fireEvent.click(screen.getByText('send')); });
      expect(onQuickReply.mock.calls[0][1]).not.toHaveProperty('identityId');
    });
  });
});

// The quick reply box counted characters, hid the full editor behind "More
// options" and didn't say who the reply goes to. It now names the
// recipients in its placeholder and offers "Open full editor".
describe('its words', () => {
  const mailboxes = [
    { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
  ] as unknown as Mailbox[];

  const message = {
    id: 'm1', blobId: 'b1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
    from: [{ name: 'Ben Carter', email: 'ben.carter@example.com' }], to: [{ name: 'Me', email: 'me@example.org' }],
    subject: 'Hello', receivedAt: '2026-01-01T00:00:00Z', preview: 'Hello', hasAttachment: false, size: 100,
    textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [{ partId: '1', type: 'text/plain' }], attachments: [],
    bodyValues: { '1': { value: 'Plain body' } },
  } as unknown as Email;

  beforeEach(() => {
    clearAllHooks();
    useAuthStore.setState({ identities: [{ id: 'me', email: 'me@example.org', name: 'Me' }] } as never);
  });

  async function renderViewer(email: Email, onReply = vi.fn()) {
    render(<EmailViewer email={email} isLoading={false} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" onQuickReply={vi.fn()} onReply={onReply} />);
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  }

  describe('quick reply wording', () => {
    it('says who the reply goes to', async () => {
      await renderViewer(message);
      expect(screen.getByPlaceholderText('quick_reply_to:{"names":"Ben Carter"}')).toBeTruthy();
    });

    it('names the Reply-To address over the sender, by address when it has no name', async () => {
      await renderViewer({ ...message, replyTo: [{ email: 'team@example.com' }] } as unknown as Email);
      expect(screen.getByPlaceholderText('quick_reply_to:{"names":"team@example.com"}')).toBeTruthy();
    });

    it('opens the full editor with the typed text', async () => {
      const onReply = vi.fn();
      await renderViewer(message, onReply);
      const box = screen.getByPlaceholderText(/^quick_reply_to/);
      fireEvent.focus(box);
      fireEvent.change(box, { target: { value: 'Thanks, will do' } });

      const full = screen.getByTestId('quick-reply-full-editor');
      expect(full).toHaveTextContent('open_full_editor');
      fireEvent.click(full);
      expect(onReply).toHaveBeenCalledWith('Thanks, will do');
    });
  });

  // compose-p2-17: toasts stand above the box. It marks itself for
  // lib/toast-placement, which measures it where it is on screen; nothing about
  // it is kept on the page once it goes.
  describe('quick reply box and the toasts', () => {
    it('marks the box as docked at the bottom and leaves nothing behind when it goes', async () => {
      const { unmount } = render(<EmailViewer email={message} isLoading={false} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" onQuickReply={vi.fn()} onReply={vi.fn()} />);
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });

      expect(document.querySelector('[data-quick-reply-box]')).toHaveAttribute('data-toast-avoid', 'bottom');
      unmount();
      expect(document.querySelector('[data-toast-avoid]')).toBeNull();
    });
  });
});

// A Reply-To can carry the sender's name over another address: the box says where the answer goes.
describe('its recipients', () => {
  const mailboxes = [{ id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } }] as unknown as Mailbox[];
  const mail = (overrides: Record<string, unknown>) => ({
    id: 'm1', blobId: 'b1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
    from: [{ name: 'Pierre Dubois', email: 'pierre@dubois.example' }], to: [{ email: 'me@example.org' }],
    subject: 'Hello', receivedAt: '2026-01-01T00:00:00Z', preview: 'Hello', hasAttachment: false, size: 100,
    textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [{ partId: '1', type: 'text/plain' }], attachments: [],
    bodyValues: { '1': { value: 'Plain body' } }, ...overrides,
  }) as unknown as Email;
  const show = (overrides: Record<string, unknown>) => render(
    <EmailViewer email={mail(overrides)} isLoading={false} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" onQuickReply={vi.fn(async () => true)} onReply={vi.fn()} />,
  );
  const line = () => screen.queryByTestId('quick-reply-to')?.textContent ?? null;

  beforeEach(() => {
    clearAllHooks();
    useAuthStore.setState({ identities: [{ id: 'me', email: 'me@example.org', name: 'Me' }] } as never);
  });

  it('names the address when the reply goes elsewhere, also while typing', () => {
    show({ replyTo: [{ name: 'Pierre Dubois', email: 'collector@other.example' }] });
    expect(line()).toContain('Pierre Dubois <collector@other.example>');
    fireEvent.change(screen.getByPlaceholderText(/^quick_reply_to/), { target: { value: 'Thanks' } });
    expect(line()).toContain('<collector@other.example>');
  });

  it('shows no address from the Reply-To\'s name as the one the reply goes to', () => {
    show({ replyTo: [{ name: 'pierre@dubois.example', email: 'collector@other.example' }] });
    expect(line()).toContain('<collector@other.example>');
    expect(line()).not.toContain('pierre@dubois.example');
    expect(screen.getByPlaceholderText(/^quick_reply_to/).getAttribute('placeholder')).toContain('collector@other.example');
  });

  it('says so when the sender is only one of several', () => {
    show({ replyTo: [{ email: 'pierre@dubois.example' }, { email: 'collector@other.example' }] });
    expect(line()).toContain('<collector@other.example>');
  });

  it('counts a long list and opens it on a click', () => {
    show({ replyTo: [1, 2, 3, 4, 5].map((n) => ({ email: `r${n}@other.example` })) });
    expect(line()).toContain('<r3@other.example>');
    expect(line()).not.toContain('r4@');
    fireEvent.click(screen.getByText(/more_count.*2/));
    expect(line()).toContain('<r5@other.example>');
  });

  it('adds nothing when the reply goes to the sender, in whatever letter case', () => {
    show({ replyTo: [{ email: 'Pierre@Dubois.example' }] });
    expect(line()).toBeNull();
  });

  it('adds nothing without a Reply-To', () => {
    show({});
    expect(line()).toBeNull();
  });

  it('names the original recipient for the user\'s own message', () => {
    show({ from: [{ email: 'me@example.org' }], to: [{ name: 'Ben', email: 'ben@corp.example' }] });
    expect(line()).toContain('Ben <ben@corp.example>');
  });
});

describe('quick reply keyboard shortcuts', () => {
  const mailboxes = [{ id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } }] as unknown as Mailbox[];
  const message = {
    id: 'm1', blobId: 'b1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
    from: [{ name: 'Ben Carter', email: 'ben.carter@example.com' }], to: [{ email: 'me@example.org' }],
    subject: 'Hello', receivedAt: '2026-01-01T00:00:00Z', preview: 'Hello', hasAttachment: false, size: 100,
    textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [{ partId: '1', type: 'text/plain' }], attachments: [],
    bodyValues: { '1': { value: 'Plain body' } },
  } as unknown as Email;

  beforeEach(() => {
    clearAllHooks();
    useAuthStore.setState({ identities: [{ id: 'me', email: 'me@example.org', name: 'Me' }] } as never);
  });

  async function typeReply(onQuickReply = vi.fn(async () => true)) {
    render(<EmailViewer email={message} isLoading={false} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" onQuickReply={onQuickReply} onReply={vi.fn()} />);
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    const box = screen.getByPlaceholderText(/^quick_reply_to/) as HTMLTextAreaElement;
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: 'Send later' } });
    return { box, onQuickReply };
  }

  it.each([
    ['Ctrl+Shift+Enter', { ctrlKey: true, shiftKey: true }],
    ['Cmd+Shift+Enter', { metaKey: true, shiftKey: true }],
    ['Ctrl+Alt+Enter', { ctrlKey: true, altKey: true }],
    ['held Ctrl+Enter', { ctrlKey: true, repeat: true }],
    ['composing Ctrl+Enter', { ctrlKey: true, isComposing: true }],
  ])('does not send immediately on %s and leaves the text in place', async (_label, modifiers) => {
    const { box, onQuickReply } = await typeReply();

    await act(async () => { fireEvent.keyDown(box, { key: 'Enter', ...modifiers }); });

    expect(onQuickReply).not.toHaveBeenCalled();
    expect(box.value).toBe('Send later');
  });

  it('still sends on plain Ctrl+Enter', async () => {
    const { box, onQuickReply } = await typeReply();

    await act(async () => { fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true }); });

    expect(onQuickReply).toHaveBeenCalledTimes(1);
    expect(onQuickReply).toHaveBeenCalledWith('Send later', expect.any(Object));
  });
});

// #2699: the group wrote to the user's personal address and the message is
// answered in the personal Inbox. The group identity is the user's to send
// from, but did not send this from the personal mailbox: the quick reply goes
// to the group and out from the personal identity.
describe('a group identity that wrote to the personal inbox (#2699)', () => {
  const TEAM = 'team@example.org';
  const mailboxes = [{ id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } }] as unknown as Mailbox[];
  const message = {
    id: 'm1', blobId: 'b1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
    from: [{ name: 'Team', email: TEAM }], to: [{ name: 'Me', email: 'me@example.org' }],
    subject: 'Hello', receivedAt: '2026-01-01T00:00:00Z', preview: 'Hello', hasAttachment: false, size: 100,
    textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [{ partId: '1', type: 'text/plain' }], attachments: [],
    bodyValues: { '1': { value: 'Plain body' } },
  } as unknown as Email;
  const groupClient = {
    getAccountId: () => 'own',
    getUsername: () => 'me@example.org',
    getSieveAccountId: () => null,
    getSharedAccounts: () => [{
      id: 'team-acct', name: TEAM, isPrimary: false,
      capabilities: { mail: true, sieve: false, calendars: false, contacts: false, filenode: false },
    }],
    getAccountInfo: (id: string) => (id === 'team-acct'
      ? { name: TEAM, isPersonal: false, isReadOnly: false, accountCapabilities: {} }
      : null),
    getPrincipalTypes: async () => ({ 'team-acct': 'group' }),
  };

  beforeEach(() => {
    clearAllHooks();
    resetConfirmedGroups();
    useAuthStore.setState({
      identities: [{ id: 'me', email: 'me@example.org', name: 'Me' }, { id: 'team', email: TEAM, name: 'Team' }],
      client: groupClient,
      activeAccountId: 'login',
    } as never);
  });

  afterEach(() => {
    resetConfirmedGroups();
    forgetRememberedGroups();
    useAuthStore.setState({ client: null, activeAccountId: null } as never);
  });

  it('addresses the group and sends from the personal identity', async () => {
    const onQuickReply = vi.fn(async () => true);
    render(<EmailViewer email={message} isLoading={false} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" onQuickReply={onQuickReply} onReply={vi.fn()} />);
    const box = await waitFor(() => screen.getByPlaceholderText('quick_reply_to:{"names":"Team"}'));
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: 'On it' } });
    await waitFor(() => expect(screen.getByTestId('quick-reply-from')).toHaveTextContent('from: Me <me@example.org>'));
    await act(async () => { fireEvent.click(screen.getByText('send')); });
    expect(onQuickReply).toHaveBeenCalledWith('On it', expect.any(Object));
  });
});
