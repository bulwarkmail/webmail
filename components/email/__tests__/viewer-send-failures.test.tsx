import { draftMethods } from '@/lib/__tests__/helpers/draft-methods';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { NoLongerScheduledError, SendUnconfirmedError, SubmissionQuotaError } from '@/lib/jmap/email-submission';
import { RequestNotSentError } from '@/lib/jmap/core/errors';
import { emailHooks } from '@/lib/plugin-hooks';
import { quickReplyBoxFor } from '@/lib/quick-reply-boxes';
import { toast } from '@/stores/toast-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useEmailStore } from '@/stores/email-store';
import { useUIStore } from '@/stores/ui-store';
import { flushComposers, resetComposeFlushRegistry } from '@/lib/compose-flush-registry';
import { saveQuickReplyDraft } from '@/lib/outgoing/quick-reply-envelope';
import './helpers/noop-resize-observer';

// Sending from the viewer - quick reply, "Send now" / "Reschedule" of a
// scheduled message, and read receipts - used to fail silently or as an
// unhandled rejection. At a full Stalwart 1.0 submission quota every one of
// them fails, so each has to say so; the automatic read receipt must not
// retry on every refresh either.

// The rules menu resolves the account and Sieve support from the client, which this test stubs only for sending.
vi.mock('@/components/email/rules-menu', () => ({
  RulesPanel: () => null,
  useRulesAvailability: () => ({ availability: 'hidden', target: null }),
}));
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
  useIsDesktop: () => true,
}));

vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }),
}));

vi.mock('@/components/plugins/plugin-slot', () => ({
  PluginSlot: () => null,
}));

vi.mock('@/hooks/use-plugin-slot-offers', () => ({
  usePluginSlotOffers: () => [],
}));

const { EmailViewer } = await import('../email-viewer');

const QUOTA = 'There are too many email submissions, please delete some before adding a new one.';

const mailboxes: Mailbox[] = [
  { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
] as unknown as Mailbox[];

function makeEmail(overrides: Record<string, unknown> = {}): Email {
  return {
    id: 'e1',
    blobId: 'b1',
    threadId: 't1',
    mailboxIds: { inbox: true },
    keywords: { $seen: true },
    from: [{ name: 'Alice', email: 'alice@example.com' }],
    to: [{ name: 'Bob', email: 'bob@example.com' }],
    subject: 'Hello',
    receivedAt: '2026-01-01T00:00:00Z',
    preview: 'Hello',
    hasAttachment: false,
    size: 100,
    textBody: [{ partId: '1', type: 'text/plain' }],
    htmlBody: [],
    attachments: [],
    bodyValues: { '1': { value: 'Hello Bob', isTruncated: false } },
    ...overrides,
  } as unknown as Email;
}

let toastError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  useSettingsStore.setState({ quickReplyEnabled: true });
  toastError = vi.spyOn(toast, 'error').mockImplementation(() => '');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('viewer send failures', () => {
  it('hides quick reply when disabled and restores it when enabled', () => {
    useSettingsStore.setState({ quickReplyEnabled: false });
    render(<EmailViewer email={makeEmail()} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />);

    expect(screen.queryByPlaceholderText('quick_reply_to')).not.toBeInTheDocument();
    act(() => useSettingsStore.getState().updateSetting('quickReplyEnabled', true));
    expect(screen.getByPlaceholderText('quick_reply_to')).toBeInTheDocument();
  });

  it('reports a failed quick reply and keeps the text on Stalwart 1.0', async () => {
    const onQuickReply = vi.fn().mockRejectedValue(new SubmissionQuotaError(QUOTA, true));
    render(
      <EmailViewer email={makeEmail()} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" onQuickReply={onQuickReply} />,
    );

    const box = screen.getByPlaceholderText('quick_reply_to');
    fireEvent.change(box, { target: { value: 'Thanks!' } });
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });

    await waitFor(() => expect(toastError).toHaveBeenCalledWith('submission_quota'));
    expect(onQuickReply).toHaveBeenCalledWith('Thanks!', { composerId: expect.any(String), quickReplyKey: expect.any(String), signal: expect.any(AbortSignal) });
    expect((box as HTMLTextAreaElement).value).toBe('Thanks!');
  });

  it('keeps typed quick-reply text as a draft before an automatic sign-out', async () => {
    resetComposeFlushRegistry();
    const onSaveQuickReplyDraft = vi.fn().mockResolvedValue(undefined);
    render(
      <EmailViewer email={makeEmail()} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox"
        onQuickReply={vi.fn()} onSaveQuickReplyDraft={onSaveQuickReplyDraft} />,
    );
    await act(async () => { await flushComposers(1000); });
    expect(onSaveQuickReplyDraft).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText('quick_reply_to'), { target: { value: 'On it.' } });
    await act(async () => { await flushComposers(1000); });
    expect(onSaveQuickReplyDraft).toHaveBeenCalledWith('On it.');
  });

  // The PWA install and push cards hide while this is set (#1411).
  it('marks an expanded quick reply as composing, so floating cards keep off Send', () => {
    useUIStore.setState({ composingCount: 0 });
    render(<EmailViewer email={makeEmail()} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" onQuickReply={vi.fn()} />);
    expect(useUIStore.getState().composingCount).toBe(0);

    fireEvent.focus(screen.getByPlaceholderText('quick_reply_to'));
    expect(useUIStore.getState().composingCount).toBe(1);

    fireEvent.click(screen.getByText('cancel'));
    expect(useUIStore.getState().composingCount).toBe(0);
  });

  const scheduled = () => makeEmail({
    isScheduled: true,
    scheduledUndoStatus: 'pending',
    scheduledSendAt: new Date(Date.now() + 3_600_000).toISOString(),
    emailSubmissionId: 'sub-1',
    scheduledIdentityId: 'identity-1',
    keywords: { $seen: true },
  });

  it('waits for "Send now" and says the message is still scheduled at a full quota on Stalwart 1.0', async () => {
    const onRescheduleScheduled = vi.fn().mockRejectedValue(new SubmissionQuotaError(QUOTA, true));
    render(
      <EmailViewer
        email={scheduled()}
        mailboxes={mailboxes}
        selectedMailbox="inbox"
        currentMailboxRole="inbox"
        onRescheduleScheduled={onRescheduleScheduled}
      />,
    );

    fireEvent.click(screen.getAllByText('send_now').at(-1)!);

    // The i18n test mock renders keys: "still scheduled for {date}", then why.
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('still_scheduled_at', { message: 'submission_quota' }));
    expect(onRescheduleScheduled).toHaveBeenCalledTimes(1);
  });

  it('offers Cancel send, and shows one set of scheduled actions and no draft bar', () => {
    const onCancelScheduledSend = vi.fn();
    render(
      <EmailViewer
        email={makeEmail({ ...scheduled(), keywords: { $seen: true, $draft: true } })}
        mailboxes={mailboxes}
        selectedMailbox="inbox"
        currentMailboxRole="inbox"
        onCancelScheduledSend={onCancelScheduledSend}
        onCancelScheduledForEdit={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('cancel-scheduled-send'));
    expect(onCancelScheduledSend).toHaveBeenCalledTimes(1);
    // The banner's buttons are for the phone only, where the toolbar has none.
    const bannerReschedule = screen.getAllByText('reschedule_send').map(el => el.closest('div.flex-wrap')).find(Boolean);
    expect(bannerReschedule?.className).toContain('sm:hidden');
    expect(screen.getAllByText('send_now')).toHaveLength(1);
    expect(screen.queryByText('draft_banner')).toBeNull();
  });

  it('reschedules through the schedule dialog, not a browser prompt', async () => {
    const prompt = vi.spyOn(window, 'prompt');
    const onRescheduleScheduled = vi.fn().mockResolvedValue(undefined);
    useAuthStore.setState({ client: { hasDelayedSend: () => true, getMaxDelayedSend: () => 0 } as never });
    render(
      <EmailViewer
        email={scheduled()}
        mailboxes={mailboxes}
        selectedMailbox="inbox"
        currentMailboxRole="inbox"
        onRescheduleScheduled={onRescheduleScheduled}
      />,
    );

    fireEvent.click(screen.getAllByText('reschedule_send').at(-1)!);
    expect(prompt).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByText('schedule_preset.tomorrow_afternoon'));

    await waitFor(() => expect(onRescheduleScheduled).toHaveBeenCalledTimes(1));
    expect(new Date(onRescheduleScheduled.mock.calls[0][0]).getHours()).toBe(13);
  });

  it('checks and learns the delayed-send limit for a shared scheduled message account', async () => {
    const onRescheduleScheduled = vi.fn().mockResolvedValue(undefined);
    const WEEK = 7 * 86400;
    const MONTH = 30 * 86400;
    const hasDelayedSend = vi.fn((accountId?: string) => accountId === 'shared-team');
    const getMaxDelayedSend = vi.fn((accountId?: string) => (accountId === 'shared-team' ? WEEK : 0));
    const findMaxDelayedSend = vi.fn(async (accountId?: string) => (accountId === 'shared-team' ? MONTH : WEEK));
    useAuthStore.setState({ client: { hasDelayedSend, getMaxDelayedSend, findMaxDelayedSend } as never });
    render(
      <EmailViewer
        email={makeEmail({ ...scheduled(), scheduledAccountId: 'shared-team' })}
        mailboxes={mailboxes}
        selectedMailbox="inbox"
        currentMailboxRole="inbox"
        onRescheduleScheduled={onRescheduleScheduled}
      />,
    );

    fireEvent.click(screen.getAllByText('reschedule_send').at(-1)!);
    const dialog = await screen.findByRole('dialog');
    const dateInput = (dialog.querySelector('input[type="text"], input[type="date"]') ?? screen.getByLabelText('date_of')) as HTMLInputElement;
    await waitFor(() => expect(dateInput.value).not.toBe(''));
    const inTenDays = new Date(Date.now() + 10 * 86_400_000);
    const yyyy = inTenDays.getFullYear();
    const mm = String(inTenDays.getMonth() + 1).padStart(2, '0');
    const dd = String(inTenDays.getDate()).padStart(2, '0');
    fireEvent.change(dateInput, { target: { value: `${yyyy}-${mm}-${dd}` } });
    fireEvent.click(Array.from(dialog.querySelectorAll('button')).find((b) => b.getAttribute('type') === 'submit')!);

    await waitFor(() => expect(onRescheduleScheduled).toHaveBeenCalledTimes(1));
    expect(findMaxDelayedSend).toHaveBeenCalledWith('shared-team');
  });

  it('says the message was already sent when it went out while room was made on Stalwart 1.0', async () => {
    const onRescheduleScheduled = vi.fn().mockRejectedValue(new NoLongerScheduledError(true));
    render(
      <EmailViewer
        email={scheduled()}
        mailboxes={mailboxes}
        selectedMailbox="inbox"
        currentMailboxRole="inbox"
        onRescheduleScheduled={onRescheduleScheduled}
      />,
    );

    fireEvent.click(screen.getAllByText('send_now').at(-1)!);

    await waitFor(() => expect(toastError).toHaveBeenCalledWith('already_sent', undefined));
  });

  it('explains a full submission quota when the unsubscribe mail cannot go out on Stalwart 1.0', async () => {
    const sendEmail = vi.fn().mockRejectedValue(new SubmissionQuotaError(QUOTA, true));
    useAuthStore.setState({ client: { sendEmail } as never });
    try {
      render(
        <EmailViewer
          email={makeEmail({ headers: { 'List-Unsubscribe': '<mailto:leave@lists.example.com?subject=unsubscribe>' } })}
          mailboxes={mailboxes}
          selectedMailbox="inbox"
          currentMailboxRole="inbox"
        />,
      );

      fireEvent.click(screen.getAllByText('email_viewer.unsubscribe_banner.button').at(-1)!);
      fireEvent.click(screen.getAllByText('email_viewer.unsubscribe_banner.confirm_button').at(-1)!);

      await waitFor(() => expect(toastError).toHaveBeenCalledWith('submission_quota'));
      expect(sendEmail).toHaveBeenCalledWith(['leave@lists.example.com'], 'unsubscribe', '', undefined, undefined, undefined, undefined, undefined, undefined);
      expect(screen.getAllByText('email_viewer.unsubscribe_banner.error').length).toBeGreaterThan(0);
    } finally {
      useAuthStore.setState({ client: null } as never);
    }
  });

  describe('automatic read receipts', () => {
    const MDN_HEADERS = { 'Disposition-Notification-To': 'Alice <alice@example.com>' };
    let sendReadReceipt: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      sendReadReceipt = vi.fn().mockRejectedValue(new SubmissionQuotaError(QUOTA, true));
      useSettingsStore.setState({ readReceiptResponse: 'always' });
      useAuthStore.setState({
        client: { sendReadReceipt } as never,
        identities: [{ id: 'identity-1', email: 'bob@example.com', name: 'Bob', mayDelete: false }] as never,
      });
    });

    afterEach(() => {
      useSettingsStore.setState({ readReceiptResponse: 'ask' });
      useAuthStore.setState({ client: null, identities: [] } as never);
    });

    it('a message opened from a link sends none by itself', async () => {
      render(<EmailViewer email={makeEmail({ headers: MDN_HEADERS })} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" noAutomaticActions />);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(sendReadReceipt).not.toHaveBeenCalled();
    });

    it('only retries an unconfirmed receipt by hand, scoped to the message account', async () => {
      sendReadReceipt.mockRejectedValue(new SendUnconfirmedError());
      const props = { mailboxes, selectedMailbox: 'inbox', currentMailboxRole: 'inbox' };
      const viewer = (accountId: string) => <EmailViewer email={makeEmail({ headers: MDN_HEADERS })}
        blobSource={{ client: useAuthStore.getState().client, accountId, clientAccountId: 'login-a' }} {...props} />;
      const first = render(viewer('group'));
      await waitFor(() => expect(sendReadReceipt).toHaveBeenCalledOnce());
      first.unmount();
      const second = render(viewer('group'));
      await act(async () => {});
      expect(sendReadReceipt).toHaveBeenCalledOnce();
      fireEvent.click(await screen.findByRole('button', { name: 'send' }));
      await waitFor(() => expect(sendReadReceipt).toHaveBeenLastCalledWith(expect.objectContaining({ automatic: false })));
      expect(toastError).not.toHaveBeenCalled();
      second.unmount();
      render(viewer('other'));
      await waitFor(() => expect(sendReadReceipt).toHaveBeenCalledTimes(3));
    });

    it('tries once per opening, not once per refresh, when the quota is full on Stalwart 1.0', async () => {
      const props = { mailboxes, selectedMailbox: 'inbox', currentMailboxRole: 'inbox' };
      const { rerender } = render(<EmailViewer email={makeEmail({ headers: MDN_HEADERS })} {...props} />);

      await waitFor(() => expect(sendReadReceipt).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(toastError).toHaveBeenCalledWith('read_receipt.send_failed', { message: 'submission_quota' }));

      // Refreshes hand the viewer new objects for the same message.
      for (let i = 0; i < 3; i++) {
        await act(async () => {
          rerender(<EmailViewer email={makeEmail({ headers: MDN_HEADERS, preview: `refresh ${i}` })} {...props} />);
        });
      }
      expect(sendReadReceipt).toHaveBeenCalledTimes(1);

      // Opening another message and coming back tries again.
      await act(async () => {
        rerender(<EmailViewer email={makeEmail({ id: 'e2' })} {...props} />);
      });
      await act(async () => {
        rerender(<EmailViewer email={makeEmail({ headers: MDN_HEADERS })} {...props} />);
      });
      await waitFor(() => expect(sendReadReceipt).toHaveBeenCalledTimes(2));
    });

    // A receipt whose answer was lost may have gone out. That is kept on the
    // message, so a reload, another tab or device, or a new client object for
    // the login doesn't send a second one by itself.
    it('marks the message when its receipt is unconfirmed, and sends none by itself after that', async () => {
      sendReadReceipt.mockRejectedValue(new SendUnconfirmedError());
      const markEmailKeyword = vi.fn().mockResolvedValue(undefined);
      useEmailStore.setState({ markEmailKeyword } as never);
      const props = { mailboxes, selectedMailbox: 'inbox', currentMailboxRole: 'inbox' };
      const source = (client: unknown) => ({ client, clientAccountId: 'login-u', accountId: 'acc-u' }) as never;

      const first = render(<EmailViewer email={makeEmail({ id: 'e-u', headers: MDN_HEADERS })} blobSource={source(useAuthStore.getState().client)} {...props} />);
      await waitFor(() => expect(markEmailKeyword).toHaveBeenCalledWith(
        useAuthStore.getState().client, 'e-u', '$bulwark-mdn-unconfirmed', expect.objectContaining({ clientAccountId: 'login-u', accountId: 'acc-u' }),
      ));
      expect(markEmailKeyword).not.toHaveBeenCalledWith(expect.anything(), 'e-u', '$mdnsent', expect.anything());
      first.unmount();

      // The same login, reconnected: a new client object.
      const reconnected = { sendReadReceipt };
      useAuthStore.setState({ client: reconnected as never });
      const second = render(<EmailViewer email={makeEmail({ id: 'e-u', headers: MDN_HEADERS })} blobSource={source(reconnected)} {...props} />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
      expect(sendReadReceipt).toHaveBeenCalledOnce();
      second.unmount();
    });

    it('sends none by itself for a message whose receipt another tab or device left unconfirmed', async () => {
      const marked = makeEmail({ id: 'e-m', headers: MDN_HEADERS, keywords: { $seen: true, '$bulwark-mdn-unconfirmed': true } });
      render(<EmailViewer email={marked} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
      expect(sendReadReceipt).not.toHaveBeenCalled();
      // Still offered by hand.
      expect(screen.getByRole('button', { name: 'send' })).toBeInTheDocument();
    });

    // After an unconfirmed receipt, sending one by hand settles it: the
    // unconfirmed mark goes in the write that sets $MDNSent (#2125).
    it('takes the unconfirmed mark off when a receipt is sent by hand', async () => {
      sendReadReceipt.mockResolvedValue(undefined);
      const markEmailKeyword = vi.fn().mockResolvedValue(undefined);
      useEmailStore.setState({ markEmailKeyword } as never);
      const marked = makeEmail({ id: 'e-m', headers: MDN_HEADERS, keywords: { $seen: true, '$bulwark-mdn-unconfirmed': true } });
      render(<EmailViewer email={marked} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />);
      fireEvent.click(screen.getByRole('button', { name: 'send' }));
      await waitFor(() => expect(markEmailKeyword).toHaveBeenCalledWith(
        expect.anything(), 'e-m', '$mdnsent', expect.anything(), ['$bulwark-mdn-unconfirmed'],
      ));
    });

    // A group's message with an id the own account uses too: $MDNSent goes
    // to the login and account the message was read in.
    it('flags the message in the login and account it was read in', async () => {
      sendReadReceipt.mockResolvedValue(undefined);
      const markEmailKeyword = vi.fn().mockResolvedValue(undefined);
      useEmailStore.setState({ markEmailKeyword } as never);
      const client = useAuthStore.getState().client;
      const blobSource = { client, clientAccountId: 'login-a', accountId: 'ce' };

      render(<EmailViewer email={makeEmail({ headers: MDN_HEADERS })} blobSource={blobSource as never} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />);

      await waitFor(() => expect(markEmailKeyword).toHaveBeenCalled());
      expect(markEmailKeyword).toHaveBeenCalledWith(client, 'e1', '$mdnsent', expect.objectContaining({ clientAccountId: 'login-a', accountId: 'ce' }), undefined);
    });
  });
});

describe('banners of one message, when the reader moves to the next', () => {
  const props = { mailboxes, selectedMailbox: 'inbox', currentMailboxRole: 'inbox' };
  afterEach(() => {
    useSettingsStore.setState({ readReceiptResponse: 'ask' });
    useAuthStore.setState({ client: null, identities: [] } as never);
  });

  it('asks again for the read receipt of the next message after one was sent for the message before', async () => {
    const MDN = { 'Disposition-Notification-To': 'Alice <alice@example.com>' };
    let release: () => void = () => {};
    const sendReadReceipt = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
    useSettingsStore.setState({ readReceiptResponse: 'ask' });
    useAuthStore.setState({
      client: { sendReadReceipt } as never,
      identities: [{ id: 'identity-1', email: 'bob@example.com', name: 'Bob', mayDelete: false }] as never,
    });
    const { rerender } = render(<EmailViewer email={makeEmail({ headers: MDN })} {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'send' }));
    await waitFor(() => expect(sendReadReceipt).toHaveBeenCalledOnce());
    rerender(<EmailViewer email={makeEmail({ id: 'e2', headers: MDN })} {...props} />);
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByText('sent')).toBeNull();
    expect(screen.getByRole('button', { name: 'send' })).not.toBeDisabled();
  });

  it('offers to unsubscribe from the next newsletter after unsubscribing from the one before', async () => {
    const LIST = { 'List-Unsubscribe': '<mailto:leave@lists.example.com?subject=unsubscribe>' };
    let release: () => void = () => {};
    const sendEmail = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
    useAuthStore.setState({ client: { sendEmail } as never });
    const { rerender } = render(<EmailViewer email={makeEmail({ headers: LIST })} {...props} />);
    fireEvent.click(screen.getAllByText('email_viewer.unsubscribe_banner.button').at(-1)!);
    fireEvent.click(screen.getAllByText('email_viewer.unsubscribe_banner.confirm_button').at(-1)!);
    await waitFor(() => expect(sendEmail).toHaveBeenCalledOnce());
    rerender(<EmailViewer email={makeEmail({ id: 'e2', headers: LIST })} {...props} />);
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryAllByText('email_viewer.unsubscribe_banner.success_mailto')).toHaveLength(0);
    expect(screen.getAllByText('email_viewer.unsubscribe_banner.button').length).toBeGreaterThan(0);
  });
});

describe('a quick reply still on its way when the reader moves to the next message', () => {
  it('leaves the text typed under the next message, and that message free to send', async () => {
    let release: () => void = () => {};
    const onQuickReply = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
    const props = { mailboxes, selectedMailbox: 'inbox', currentMailboxRole: 'inbox', onQuickReply };
    const { rerender } = render(<EmailViewer email={makeEmail()} {...props} />);
    const box = screen.getByPlaceholderText('quick_reply_to');
    fireEvent.change(box, { target: { value: 'Thanks!' } });
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(onQuickReply).toHaveBeenCalledOnce());
    rerender(<EmailViewer email={makeEmail({ id: 'e2' })} {...props} />);
    fireEvent.change(screen.getByPlaceholderText('quick_reply_to'), { target: { value: 'For the second one' } });
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 20)); });
    expect((screen.getByPlaceholderText('quick_reply_to') as HTMLTextAreaElement).value).toBe('For the second one');
    fireEvent.keyDown(screen.getByPlaceholderText('quick_reply_to'), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(onQuickReply).toHaveBeenCalledTimes(2));
  });
});

describe('a quick reply whose send fails', () => {
  const clientA = { getAccountId: () => 'acc-a' };
  const box = () => screen.getByPlaceholderText('quick_reply_to') as HTMLTextAreaElement;
  let save: ReturnType<typeof vi.fn<(body: string, extra?: { identityId?: string; email?: Email; login?: string }) => Promise<string | void>>>;
  let openDraft: ReturnType<typeof vi.fn<(draftId: string, login: string, answers: unknown) => void>>;
  beforeEach(() => {
    useAuthStore.setState({ isAuthenticated: true, activeAccountId: 'login-a', getClientForAccount: (id: string) => (id === 'login-a' ? clientA : undefined) } as never);
    save = vi.fn<(body: string, extra?: { identityId?: string; email?: Email; login?: string }) => Promise<string | void>>().mockResolvedValue('draft-1');
    openDraft = vi.fn<(draftId: string, login: string, answers: unknown) => void>();
  });
  afterEach(() => {
    useAuthStore.setState({ isAuthenticated: false, activeAccountId: null, getClientForAccount: () => undefined } as never);
    useEmailStore.setState({ mailboxes: [], selectedMailbox: '', searchQuery: '' } as never);
  });
  const setUp = async (first: Email = makeEmail(), text = 'Count me in') => {
    let fail: (error: Error) => void = () => {};
    const onQuickReply = vi.fn(() => new Promise<void>((_resolve, reject) => { fail = reject; }));
    const props = { mailboxes, selectedMailbox: 'inbox', currentMailboxRole: 'inbox', onQuickReply, onSaveQuickReplyDraft: save, onOpenQuickReplyDraft: openDraft };
    const view = render(<EmailViewer email={first} {...props} />);
    fireEvent.change(box(), { target: { value: text } });
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(onQuickReply).toHaveBeenCalledOnce());
    const failNow = async (error: Error = new SubmissionQuotaError(QUOTA, true)) => { await act(async () => { fail(error); await new Promise((r) => setTimeout(r, 20)); }); };
    const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };
    const show = (email: Email) => view.rerender(<EmailViewer email={email} {...props} />);
    const leaveTo = async (email: Email) => { show(email); await settle(); };
    return { failNow, show, leaveTo, settle, onQuickReply, unmount: view.unmount };
  };
  const lastNotice = () => {
    const call = toastError.mock.calls.at(-1)!;
    return { title: call[0], options: call[1] as { message?: string; action?: { label: string; onClick: () => void } } };
  };

  it('never left: the text stays in the box, the notice says why, nothing is saved', async () => {
    const { failNow } = await setUp();
    await failNow();
    expect(box().value).toBe('Count me in');
    expect(toastError).toHaveBeenLastCalledWith('submission_quota');
    expect(save).not.toHaveBeenCalled();
  });

  it('left and came back to an empty box: the text goes back into it, nothing is saved', async () => {
    const { failNow, show } = await setUp();
    show(makeEmail({ id: 'e2' }));
    show(makeEmail());
    expect(box().value).toBe('');
    await failNow();
    expect(box().value).toBe('Count me in');
    expect(toastError).toHaveBeenLastCalledWith('submission_quota');
    expect(save).not.toHaveBeenCalled();
  });

  it('came back and typed: the new text stays, the failed one is saved as a draft reply, with a way to open it', async () => {
    const { failNow, show } = await setUp();
    show(makeEmail({ id: 'e2' }));
    show(makeEmail());
    fireEvent.change(box(), { target: { value: 'Something new' } });
    await failNow();
    expect(box().value).toBe('Something new');
    expect(save).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledWith('Count me in', expect.objectContaining({ email: expect.objectContaining({ id: 'e1' }), login: 'login-a' }));
    const notice = lastNotice();
    expect(notice.title).toBe('quick_reply_saved_to_drafts');
    expect(notice.options.message).toBe('submission_quota');
    expect(notice.options.action!.label).toBe('open_draft');
    notice.options.action!.onClick();
    expect(openDraft).toHaveBeenCalledWith('draft-1', 'login-a', expect.objectContaining({ keyword: '$answered', login: 'login-a' }));
  });

  it('moved on: the next message keeps its own text and the reply is saved as a draft to its own message', async () => {
    const { failNow, show } = await setUp();
    show(makeEmail({ id: 'e2' }));
    fireEvent.change(box(), { target: { value: 'For the second one' } });
    await failNow();
    expect(box().value).toBe('For the second one');
    expect(save).toHaveBeenCalledWith('Count me in', expect.objectContaining({ email: expect.objectContaining({ id: 'e1' }), login: 'login-a' }));
    expect(lastNotice().title).toBe('quick_reply_saved_to_drafts');
  });

  it('login switched: saved as a draft through the login the reply was written under', async () => {
    const { failNow, show } = await setUp(makeEmail({ sourceClientAccountId: 'login-a', sourceAccountId: 'acc-a' }));
    useAuthStore.setState({ activeAccountId: 'login-b' } as never);
    show(makeEmail({ sourceClientAccountId: 'login-b', sourceAccountId: 'acc-b' }));
    await failNow();
    expect(save).toHaveBeenCalledWith('Count me in', expect.objectContaining({ login: 'login-a' }));
    expect(box().value).toBe('');
  });

  it('signed out before the failure arrives: nothing is saved and nothing is shown', async () => {
    const { failNow, show } = await setUp();
    show(makeEmail({ id: 'e2' }));
    toastError.mockClear();
    useAuthStore.setState({ isAuthenticated: false } as never);
    await failNow();
    expect(save).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it('the draft cannot be saved either: the notice offers the text to copy, cut to a few lines', async () => {
    save.mockRejectedValue(new Error('Drafts refused'));
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const long = Array.from({ length: 8 }, (_, n) => `Line ${n} of the answer`).join(String.fromCharCode(10));
    const { failNow, show } = await setUp(makeEmail(), long);
    show(makeEmail({ id: 'e2' }));
    await failNow();
    const notice = lastNotice();
    expect(notice.title).toBe('submission_quota');
    expect(notice.options.message!.split(String.fromCharCode(10)).length).toBe(3);
    expect(notice.options.action!.label).toBe('copy');
    notice.options.action!.onClick();
    await act(async () => { await Promise.resolve(); });
    expect(writeText).toHaveBeenCalledWith(long);
  });

  // F5: the send fails while the message is still open, and the user leaves it afterwards.
  it('failed while still open, then left: the reply is saved once as a draft with Open, and the next message starts empty', async () => {
    const { failNow, leaveTo } = await setUp();
    await failNow();
    expect(box().value).toBe('Count me in');
    expect(save).not.toHaveBeenCalled();
    await leaveTo(makeEmail({ id: 'e2' }));
    expect(box().value).toBe('');
    expect(save).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledWith('Count me in', expect.objectContaining({ email: expect.objectContaining({ id: 'e1' }), login: 'login-a' }));
    const notice = lastNotice();
    expect(notice.title).toBe('quick_reply_saved_to_drafts');
    notice.options.action!.onClick();
    expect(openDraft).toHaveBeenCalledWith('draft-1', 'login-a', expect.objectContaining({ keyword: '$answered', login: 'login-a' }));
    await leaveTo(makeEmail());
    await leaveTo(makeEmail({ id: 'e3' }));
    expect(save).toHaveBeenCalledOnce();
  });

  it('failed while still open, edited, then left: what the box holds then is saved', async () => {
    const { failNow, leaveTo } = await setUp();
    await failNow();
    fireEvent.change(box(), { target: { value: 'Count me in, and Ben too' } });
    await leaveTo(makeEmail({ id: 'e2' }));
    expect(save).toHaveBeenCalledWith('Count me in, and Ben too', expect.objectContaining({ login: 'login-a' }));
  });

  it('failed while still open, emptied by the user, then left: nothing is saved', async () => {
    const { failNow, leaveTo } = await setUp();
    await failNow();
    fireEvent.change(box(), { target: { value: '  ' } });
    await leaveTo(makeEmail({ id: 'e2' }));
    expect(save).not.toHaveBeenCalled();
  });

  it('failed, then sent again and gone out, then a new text typed and left: only that one is saved, and not as a failed reply', async () => {
    const { failNow, leaveTo, onQuickReply } = await setUp();
    await failNow();
    onQuickReply.mockImplementationOnce(() => Promise.resolve());
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(box().value).toBe(''));
    fireEvent.change(box(), { target: { value: 'Just a thought' } });
    toastError.mockClear();
    await leaveTo(makeEmail({ id: 'e2' }));
    expect(save).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledWith('Just a thought', expect.objectContaining({ email: expect.objectContaining({ id: 'e1' }), login: 'login-a' }));
    expect(toastError).not.toHaveBeenCalled();
  });

  it('failed while still open, then the reader closes: the reply is saved as a draft', async () => {
    const { failNow, unmount } = await setUp();
    await failNow();
    unmount();
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(save).toHaveBeenCalledWith('Count me in', expect.objectContaining({ login: 'login-a' }));
  });

  it('failed while still open, signed out, then the reader closes: nothing is saved and nothing shown', async () => {
    const { failNow, unmount } = await setUp();
    await failNow();
    toastError.mockClear();
    useAuthStore.setState({ isAuthenticated: false } as never);
    unmount();
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(save).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it('Undo put the reply back in the box, then left: it is saved as a draft, not lost', async () => {
    const { leaveTo } = await setUp();
    // The send went out into its Undo window; Undo hands the text back to this box.
    fireEvent.change(box(), { target: { value: '' } });
    const { messageIdentity, messageKeyOf } = await import('@/lib/message-identity');
    const k = messageKeyOf(messageIdentity(null, makeEmail()), { id: 'e1' });
    act(() => { quickReplyBoxFor(k)!.keep('Undone reply', null); });
    expect(box().value).toBe('Undone reply');
    await leaveTo(makeEmail({ id: 'e2' }));
    expect(save).toHaveBeenCalledWith('Undone reply', expect.objectContaining({ email: expect.objectContaining({ id: 'e1' }), login: 'login-a' }));
    expect(lastNotice().title).toBe('quick_reply_saved_to_drafts');
  });

  // F6: no answer to the request means it may have gone out.
  it('moved on, and the request got no answer: the notice says it may have been sent and a copy is in Drafts', async () => {
    const { failNow, leaveTo } = await setUp();
    await leaveTo(makeEmail({ id: 'e2' }));
    await failNow(new SendUnconfirmedError(true));
    expect(save).toHaveBeenCalledOnce();
    const notice = lastNotice();
    expect(notice.title).toBe('send_timeout');
    expect(notice.options.message).toBe('quick_reply_copy_in_drafts');
    expect(notice.options.action!.label).toBe('open_draft');
    expect(toastError.mock.calls.some((c: unknown[]) => c[0] === 'quick_reply_saved_to_drafts')).toBe(false);
  });

  it('kept in the box after no answer, then left: the draft notice still does not say "Not sent"', async () => {
    const { failNow, leaveTo } = await setUp();
    await failNow(new SendUnconfirmedError(true));
    await leaveTo(makeEmail({ id: 'e2' }));
    expect(save).toHaveBeenCalledOnce();
    expect(lastNotice().title).toBe('send_timeout');
    expect(lastNotice().options.message).toBe('quick_reply_copy_in_drafts');
  });

  it('moved on, and the request was never sent: "Not sent. Saved to Drafts."', async () => {
    const { failNow, leaveTo } = await setUp();
    await leaveTo(makeEmail({ id: 'e2' }));
    await failNow(new RequestNotSentError(5000));
    expect(lastNotice().title).toBe('quick_reply_saved_to_drafts');
    expect(lastNotice().options.message).toBe('server_not_answering');
  });

  it('under an open shared-folder message, a search started meanwhile leaves the typed text in the box', () => {
    useEmailStore.setState({
      mailboxes: [{ id: 'S:team', originalId: 'team', name: 'Team', accountId: 'shared-acc', isShared: true }] as never,
      selectedMailbox: 'S:team', searchQuery: '',
    } as never);
    const props = { mailboxes, selectedMailbox: 'S:team', currentMailboxRole: undefined, onQuickReply: vi.fn() };
    const { rerender } = render(<EmailViewer email={makeEmail()} {...props} />);
    fireEvent.change(box(), { target: { value: 'typed before the search' } });
    act(() => { useEmailStore.setState({ searchQuery: 'invoice' } as never); });
    rerender(<EmailViewer email={makeEmail()} {...props} />);
    expect(box().value).toBe('typed before the search');
  });

  it('from one account’s message to another account’s with the same id, the box is empty', () => {
    const props = { mailboxes, selectedMailbox: 'inbox', currentMailboxRole: 'inbox', onQuickReply: vi.fn() };
    const { rerender } = render(<EmailViewer email={makeEmail()} {...props} />);
    fireEvent.change(box(), { target: { value: 'typed under own' } });
    rerender(<EmailViewer email={makeEmail({ sourceClientAccountId: 'login-a', sourceAccountId: 'shared-acc' })} {...props} />);
    expect(box().value).toBe('');
  });
});

describe('a quick reply typed and left without sending it', () => {
  const box = () => screen.getByPlaceholderText('quick_reply_to') as HTMLTextAreaElement;
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  const save = vi.fn<(body: string, extra?: { identityId?: string; email?: Email; login?: string }) => Promise<string | void>>();
  const handOver = vi.fn<(body: string) => boolean>();
  beforeEach(() => {
    resetComposeFlushRegistry();
    const client = { getAccountId: () => 'acc-a' };
    useAuthStore.setState({ isAuthenticated: true, activeAccountId: 'login-a', getClientForAccount: () => client } as never);
    save.mockReset().mockResolvedValue('draft-1');
    handOver.mockReset().mockReturnValue(true);
  });
  afterEach(() => {
    useAuthStore.setState({ isAuthenticated: false, activeAccountId: null, getClientForAccount: () => undefined } as never);
  });
  const typed = (onQuickReply = vi.fn<() => Promise<void>>()) => {
    const props = { mailboxes, selectedMailbox: 'inbox', currentMailboxRole: 'inbox', onQuickReply, onSaveQuickReplyDraft: save, onHandOverQuickReply: handOver };
    const view = render(<EmailViewer email={makeEmail()} {...props} />);
    fireEvent.change(box(), { target: { value: 'Half a thought' } });
    return { ...view, show: (email: Email) => view.rerender(<EmailViewer email={email} {...props} />) };
  };
  const closeWindow = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };

  it('keeps a quick reply in the window where a plugin prepares it', () => {
    const hook = emailHooks.onPrepareDraftSave.register('prepare', draft => draft);
    try {
      typed();
      expect(closeWindow()).toBe(true);
      expect(handOver).not.toHaveBeenCalled();
      expect(box().value).toBe('Half a thought');
    } finally {
      hook.dispose();
    }
  });

  it('puts a refused save back only under the message it answers', async () => {
    save.mockRejectedValueOnce(new Error('Drafts refused'));
    const { show } = typed();
    show(makeEmail({ id: 'e2' }));
    await settle();
    expect(box().value).toBe('');
    show(makeEmail());
    await waitFor(() => expect(box().value).toBe('Half a thought'));
  });

  it('restores a refused save when the reader mounts again in Strict Mode', async () => {
    save.mockRejectedValueOnce(new Error('Drafts refused'));
    typed().unmount();
    await settle();
    render(<EmailViewer email={makeEmail()} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" onQuickReply={vi.fn()} onSaveQuickReplyDraft={save} />, { reactStrictMode: true });
    await waitFor(() => expect(box().value).toBe('Half a thought'));
  });

  it('is saved once as a draft reply to its own message, through its login', async () => {
    const { show, unmount } = typed();
    show(makeEmail({ id: 'e2' }));
    await settle();
    expect(box().value).toBe('');
    unmount();
    await settle();
    expect(save).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledWith('Half a thought', expect.objectContaining({ email: expect.objectContaining({ id: 'e1' }), login: 'login-a' }));
  });

  it('keeps typing in place when an existing draft arrives and does not create another on leaving', async () => {
    const props = { mailboxes, selectedMailbox: 'inbox', currentMailboxRole: 'inbox' as const, onQuickReply: vi.fn(), onSaveQuickReplyDraft: save };
    const view = render(<EmailViewer email={makeEmail()} {...props} />);
    const input = box();
    fireEvent.change(input, { target: { value: 'Half a thought' } });
    const replyDraft = { preview: 'Already saved', onEdit: vi.fn(), onDiscard: vi.fn() };
    view.rerender(<EmailViewer email={makeEmail()} {...props} replyDraft={replyDraft} />);
    expect(box()).toBe(input);
    view.rerender(<EmailViewer email={makeEmail({ id: 'e2' })} {...props} />);
    await settle();
    expect(save).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(closeWindow()).toBe(true);
    view.rerender(<EmailViewer email={makeEmail()} {...props} replyDraft={replyDraft} />);
    await waitFor(() => expect(box().value).toBe('Half a thought'));
    fireEvent.change(box(), { target: { value: 'The whole thought' } });
    await act(async () => { expect((await flushComposers(1000)).failed).toBe(0); });
    expect(save).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledWith('The whole thought', { email: expect.objectContaining({ id: 'e1' }), login: 'login-a' });
  });

  it('saves interrupted typing separately on sign-out even after leaving the reader', async () => {
    const { rerender, unmount } = typed();
    rerender(<EmailViewer email={makeEmail()} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox"
      onQuickReply={vi.fn()} onSaveQuickReplyDraft={save} replyDraft={{ preview: 'Already saved', onEdit: vi.fn(), onDiscard: vi.fn() }} />);
    unmount();
    await settle();
    expect(save).not.toHaveBeenCalled();
    expect(await flushComposers(1000)).toMatchObject({ failed: 0, settled: 1 });
    expect(save).toHaveBeenCalledExactlyOnceWith('Half a thought', { email: expect.objectContaining({ id: 'e1' }), login: 'login-a' });
    expect(closeWindow()).toBe(false);
  });

  it('keeps interrupted typing from two open readers for the same message on sign-out', async () => {
    const props = { mailboxes, selectedMailbox: 'inbox', currentMailboxRole: 'inbox' as const, onQuickReply: vi.fn(), onSaveQuickReplyDraft: save };
    const replyDraft = { preview: 'Already saved', onEdit: vi.fn(), onDiscard: vi.fn() };
    const first = render(<EmailViewer email={makeEmail()} {...props} />);
    const second = render(<EmailViewer email={makeEmail()} {...props} />);
    const boxes = screen.getAllByPlaceholderText('quick_reply_to') as HTMLTextAreaElement[];
    fireEvent.change(boxes[0], { target: { value: 'First reader thought' } });
    fireEvent.change(boxes[1], { target: { value: 'Second reader thought' } });
    first.rerender(<EmailViewer email={makeEmail()} {...props} replyDraft={replyDraft} />);
    second.rerender(<EmailViewer email={makeEmail()} {...props} replyDraft={replyDraft} />);
    first.unmount();
    second.unmount();
    await settle();
    expect(save).not.toHaveBeenCalled();
    expect(await flushComposers(1000)).toMatchObject({ failed: 0, settled: 2 });
    expect(save.mock.calls.map(([text]) => text)).toEqual(['First reader thought', 'Second reader thought']);
    expect(closeWindow()).toBe(false);
  });

  it('is saved when the reader closes', async () => {
    typed().unmount();
    await settle();
    expect(save).toHaveBeenCalledWith('Half a thought', expect.objectContaining({ login: 'login-a' }));
  });

  it('is not saved while it is on its way as a reply', async () => {
    const { unmount } = typed(vi.fn(() => new Promise<void>(() => {})));
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true });
    unmount();
    await settle();
    expect(save).not.toHaveBeenCalled();
  });

  it('is not saved again after a sign-out in another window had it saved', async () => {
    const { unmount } = typed();
    await act(async () => { await flushComposers(1000); });
    unmount();
    await settle();
    expect(save).toHaveBeenCalledOnce();
  });

  it('is one draft when the user types on after a sign-out that did not happen, and none once the reply is out', async () => {
    let next = 0;
    const deleteEmail = vi.fn(async () => {});
    const client = {
      ...draftMethods(deleteEmail),
      getAccountId: () => 'acc-a', resolveSendAccountId: async () => 'acc-a',
      createDraft: vi.fn(async (...args: unknown[]) => { void args; next += 1; return `draft-${next}`; }), deleteEmail,
    };
    useAuthStore.setState({ getClientForAccount: () => client } as never);
    save.mockImplementation((body, extra) => saveQuickReplyDraft({
      client: client as never, email: extra!.email!, identities: [], body, replyPrefix: 'Re:', draftId: (extra as { draftId?: string }).draftId,
    }));
    typed(vi.fn(async () => true) as never);
    await act(async () => { await flushComposers(1000); await flushComposers(1000); });
    expect(client.createDraft).toHaveBeenCalledOnce();

    fireEvent.change(box(), { target: { value: 'A whole thought' } });
    await act(async () => { await flushComposers(1000); });
    expect(client.createDraft).toHaveBeenCalledTimes(2);
    expect(client.createDraft.mock.calls[1][2]).toBe('A whole thought');
    expect(client.createDraft.mock.calls[1][7]).toBe('draft-1');

    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true });
    await settle();
    expect(box().value).toBe('');
    expect(client.deleteEmail).toHaveBeenCalledExactlyOnceWith('draft-2', 'acc-a');
  });

  it('goes to another window as this one closes, and the browser asks when there is none', () => {
    typed();
    handOver.mockReturnValue(false);
    expect(closeWindow()).toBe(true);
    handOver.mockReturnValue(true);
    expect(closeWindow()).toBe(false);
    expect(handOver).toHaveBeenLastCalledWith('Half a thought', undefined);
    // Handed over: not a second time.
    closeWindow();
    expect(handOver).toHaveBeenCalledTimes(2);
  });
});

describe('recipients in the header', () => {
  it('puts the comma after a name and makes Cc "+N" open the full list', () => {
    const { container } = render(
      <EmailViewer
        email={makeEmail({
          to: [{ name: 'Alice Johnson', email: 'alice@example.com' }, { name: 'Bob Chen', email: 'bob@example.com' }],
          cc: [{ email: 'c1@example.com' }, { email: 'c2@example.com' }, { email: 'c3@example.com' }],
        })}
        mailboxes={mailboxes}
        selectedMailbox="inbox"
        currentMailboxRole="inbox"
      />,
    );
    const alice = screen.getAllByText('Alice Johnson')[0].closest('span.inline-flex')!;
    expect(alice.textContent).toBe('Alice Johnson,');
    expect(container.textContent).not.toContain('+1');
    expect(screen.getAllByRole('button', { name: 'more_count' }).length).toBeGreaterThan(0);
  });
});
