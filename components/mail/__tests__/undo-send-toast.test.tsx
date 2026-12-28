import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useToastStore } from '@/stores/toast-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { SendUnconfirmedError } from '@/lib/jmap/email-submission';
import { RescheduleDroppedError } from '@/lib/jmap/reschedule-error';
import { heldSend, holdSend, resetHeldSends } from '@/lib/outgoing/held-registry';
import { stubAppStart } from './helpers/app-start';

// The Undo send toast outlived the send-delay window: hovering paused it, and
// a click after the release failed without a word.
vi.mock('next/dynamic', async () => (await import('./helpers/mail-app-mocks')).lazyDynamic());
vi.mock('@/components/email/email-composer', () => ({
  EmailComposer: ({ onSend }: { onSend?: (data: unknown) => Promise<void> }) => (
    <button onClick={() => void onSend?.({ to: ['bob@example.com'], cc: [], bcc: [], subject: 'Hi', body: 'Hello' })}>
      stub send
    </button>
  ),
}));
// The reader's "Send now" reschedules to a second from now (reader-toolbar.tsx).
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: ({ onRescheduleScheduled }: { onRescheduleScheduled?: (delayedUntil: string) => void }) => (
    <button onClick={() => onRescheduleScheduled?.(new Date(Date.now() + 1000).toISOString())}>stub send now</button>
  ),
}));
vi.mock('@/components/layout/sidebar', () => ({ Sidebar: () => null }));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/calendar-event-notification-toaster', () => ({ CalendarEventNotificationToaster: () => null }));
vi.mock('@/components/layout/share-notification-toaster', () => ({ ShareNotificationToaster: () => null }));
vi.mock('@/components/layout/mobile-header', () => ({ MobileHeader: () => null }));
vi.mock('@/components/email/message-list-tabs', () => ({ useMessageListPanelProps: (id: string) => ({ id }), MessageListTabs: () => null }));
vi.mock('@/components/search/search-box', () => ({ SearchBox: () => null }));
vi.mock('@/components/tour/tour-provider', () => ({ useTour: () => ({ activeTour: null, registerStep: vi.fn() }) }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }) }));
vi.mock('@/hooks/use-identity-sync', () => ({ useIdentitySync: () => {} }));
vi.mock('@/hooks/use-pro-multi-account-identities', () => ({ useProMultiAccountIdentities: () => [] }));
vi.mock('@/hooks/use-pro-multi-account-mailboxes', () => ({ useProMultiAccountMailboxes: () => {} }));
vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => null, canWopiOpen: () => false }));
vi.mock('@/hooks/use-browser-navigation', () => ({ useBrowserNavigation: () => {} }));
vi.mock('@/hooks/use-media-query', async () => (await import('./helpers/mail-app-mocks')).desktopScreen());
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));
vi.mock('@/components/email/email-list', () => ({ EmailList: () => <div>message list</div> }));

const { MailApp } = await import('../mail-app');

const inbox = { id: 'inbox', name: 'Inbox', role: 'inbox' } as Mailbox;
const cancelUndoSend = vi.fn();
const refreshScheduledMetadata = vi.fn();

beforeEach(() => {
  stubAppStart();
  useToastStore.setState({ toasts: [] });
  const client = {
    getAccountId: () => 'acc', getUsername: () => 'me@example.com',
    getSieveAccountId: () => null, hasDelayedSend: () => true, getSession: () => null,
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login', identities: [],
    getClientForAccount: () => client as never,
    getAllConnectedClients: () => new Map([['login', client]]) as never,
  });
  useSettingsStore.setState({ enableUnifiedMailbox: false, mailLayout: 'split', sendDelaySeconds: 30 } as never);
  cancelUndoSend.mockReset();
  refreshScheduledMetadata.mockReset().mockResolvedValue(undefined);
  useEmailStore.setState({
    emails: [], selectedEmail: null, selectedMailbox: inbox.id, mailboxes: [inbox],
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '', selectedKeyword: null,
    selectedEmailKeys: new Set(),
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata,
    cancelUndoSend,
    clearPendingUndoSend: () => useEmailStore.setState({ pendingUndoSend: null }),
    pendingUndoSend: null,
  } as never);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A delayed send the server will release `inMs` from now. */
function sendDelayedBy(inMs: number) {
  act(() => {
    useEmailStore.setState({
      pendingUndoSend: {
        submissionId: 'sub-1', emailId: 'email-1', identityId: 'id-1',
        sendAt: new Date(Date.now() + inMs).toISOString(), isSmime: false,
      },
    } as never);
  });
}

const undoToast = () => useToastStore.getState().toasts.find((t) => t.action?.label === 'email_viewer.undo_send');

describe('undo send toast', () => {
  it('ends before the server releases the message and does not pause on hover', async () => {
    render(<MailApp />);
    sendDelayedBy(10_000);

    await waitFor(() => expect(undoToast()).toBeDefined());
    const toast = undoToast()!;
    expect(toast.title).toBe('email_viewer.sending_in');
    // 30 s is the setting, but only 10 s are left of the window: Undo ends
    // half a second before the server lets it go (undoEndsAt), and the toast
    // stays a second longer to say "Sent".
    expect(toast.duration).toBeLessThanOrEqual(10_000 - 500 + 1000);
    expect(toast.pauseOnHover).toBe(false);
  });

  // compose-p2-12: once Undo is over the toast says the message went.
  it('turns into "Sent" with View before the server releases the message', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<MailApp />);
    sendDelayedBy(10_000);

    await waitFor(() => expect(undoToast()).toBeDefined());
    const id = undoToast()!.id;
    const toastNow = () => useToastStore.getState().toasts.find((t) => t.id === id);
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
    expect(toastNow()?.title).toBe('email_viewer.sending_in');
    // Undo ends half a second before the server lets the message go.
    await act(async () => { await vi.advanceTimersByTimeAsync(1_900); });
    expect(toastNow()?.title).toBe('compose_send.sent');
    expect(toastNow()?.action?.label).toBe('compose_send.view');
  });

  // compose-23: "Email scheduled for sending" with "Undo send" said neither
  // when it goes nor that the button cancels it.
  it('offers Cancel for a time picked less than two minutes ahead', async () => {
    render(<MailApp />);
    const sendAt = new Date(Date.now() + 55_000).toISOString();
    const client = Object.assign(useAuthStore.getState().client!, {
      sendEmail: async () => ({ scheduled: true, emailSubmissionId: 'picked', sendAt }),
      pruneEmailSubmissions: vi.fn(),
    });
    await act(async () => {
      await useEmailStore.getState().sendEmail(client, ['to@example.com'], 'Plans', 'Hi', [], [], 'id-1',
        undefined, undefined, undefined, undefined, [], [], [], sendAt);
    });
    expect(useToastStore.getState().toasts.find((item) => item.title === 'compose_send.scheduled_for')?.action?.label).toBe('cancel');
    expect(undoToast()).toBeUndefined();
    expect(useEmailStore.getState().pendingUndoSend?.countsBefore).toBeUndefined();
  });

  it('says when a scheduled message goes, with Cancel and Send now', async () => {
    render(<MailApp />);
    sendDelayedBy(3 * 86_400_000);

    await waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.title === 'compose_send.scheduled_for')).toBe(true));
    const toast = useToastStore.getState().toasts.find((t) => t.title === 'compose_send.scheduled_for')!;
    expect(toast.action?.label).toBe('cancel');
    expect(toast.secondaryAction?.label).toBe('email_viewer.send_now');
  });

  // "Send now" cancels the original and creates a replacement. When nothing
  // is known of the replacement, or the server shows none, the held send
  // must not later flag, archive or announce the message as sent.
  it.each([
    ['unconfirmed', () => new SendUnconfirmedError(), 'warning', 'send_timeout'],
    ['not replaced', () => new RescheduleDroppedError('lost', true), 'error', 'no_longer_scheduled'],
  ] as const)('drops the held send when Send now ends %s', async (_, outcome, type, title) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = useAuthStore.getState().client as unknown as Record<string, unknown>;
    client.rescheduleEmailSubmission = vi.fn().mockRejectedValue(outcome());
    const answer = vi.fn(async () => {});
    render(<MailApp />);
    sendDelayedBy(3 * 86_400_000);
    const pending = useEmailStore.getState().pendingUndoSend!;
    holdSend(client as never, { scheduled: true, emailSubmissionId: pending.submissionId, sendAt: new Date(Date.now() + 60_000).toISOString() } as never, { answer });
    await waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.secondaryAction?.label === 'email_viewer.send_now')).toBe(true));

    act(() => { useToastStore.getState().toasts.find((t) => t.secondaryAction?.label === 'email_viewer.send_now')!.secondaryAction!.onClick(); });

    await waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.type === type && t.title === title)).toBe(true));
    expect(heldSend(client as never, pending)).toBeUndefined();
    expect(useEmailStore.getState().pendingUndoSend).toBeNull();
    expect(answer).not.toHaveBeenCalled();
    resetHeldSends();
  });

  it('says so when the undo comes too late', async () => {
    cancelUndoSend.mockRejectedValue(new Error('The requested message is no longer in the queue.'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<MailApp />);
    sendDelayedBy(10_000);
    await waitFor(() => expect(undoToast()).toBeDefined());

    act(() => { undoToast()!.action!.onClick(); });

    await waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.type === 'error' && t.title === 'email_viewer.undo_send_failed')).toBe(true));
  });

  // review-composer-2 finding 6: the same submission id under another JMAP
  // owner is another send, with an Undo of its own.
  it('offers Undo for a second send whose submission id repeats under another owner', async () => {
    render(<MailApp />);
    const held = (owner: string) => act(() => {
      useEmailStore.setState({
        pendingUndoSend: {
          submissionId: 'sub-1', emailId: 'email-1', identityId: 'id-1', submissionAccountId: owner,
          sendAt: new Date(Date.now() + 10_000).toISOString(), isSmime: false,
        },
      } as never);
    });
    held('acc');
    await waitFor(() => expect(undoToast()).toBeDefined());
    held('team');
    const undoToasts = () => useToastStore.getState().toasts.filter((t) => t.action?.label === 'email_viewer.undo_send');
    await waitFor(() => expect(undoToasts()).toHaveLength(2));
    act(() => { undoToasts()[1].action!.onClick(); });
    await waitFor(() => expect(cancelUndoSend).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ submissionAccountId: 'team' })));
  });

  // Sent through login B, which is signed out before Undo is clicked. The
  // submission id names another submission in the active login.
  describe('of a login that is gone', () => {
    beforeEach(() => {
      const active = useAuthStore.getState().client;
      const rescheduleEmailSubmission = vi.fn();
      Object.assign(active as object, { rescheduleEmailSubmission });
      useAuthStore.setState({ getClientForAccount: (id: string) => (id === 'login' ? active : undefined) as never });
    });
    function sendThroughGoneLogin() {
      act(() => {
        useEmailStore.setState({
          pendingUndoSend: {
            submissionId: 'sub-1', emailId: 'email-1', identityId: 'id-1', localAccountId: 'login-b',
            sendAt: new Date(Date.now() + 10_000).toISOString(), isSmime: false,
          },
        } as never);
      });
    }

    it('does not undo through the active login', async () => {
      render(<MailApp />);
      sendThroughGoneLogin();
      await waitFor(() => expect(undoToast()).toBeDefined());

      act(() => { undoToast()!.action!.onClick(); });

      await waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.type === 'error' && t.title === 'email_viewer.undo_send_signed_out')).toBe(true));
      expect(cancelUndoSend).not.toHaveBeenCalled();
    });

    it('does not send now through the active login', async () => {
      render(<MailApp />);
      sendThroughGoneLogin();
      await waitFor(() => expect(undoToast()).toBeDefined());

      act(() => { undoToast()!.secondaryAction!.onClick(); });

      await waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.type === 'error' && t.title === 'email_viewer.undo_send_signed_out')).toBe(true));
      expect((useAuthStore.getState().client as unknown as { rescheduleEmailSubmission: ReturnType<typeof vi.fn> }).rescheduleEmailSubmission).not.toHaveBeenCalled();
    });
  });
});

describe('Send now in an open scheduled message', () => {
  it('says that the message was sent, not when it was rescheduled to', async () => {
    // As the store does for a message scheduled in this session.
    const rescheduleScheduledEmail = vi.fn(async (...args: unknown[]) => {
      const sendAt = args[4] as string;
      useEmailStore.setState({ pendingUndoSend: {
        submissionId: 'sub-2', emailId: 'email-1', identityId: 'id-1', sendAt, isSmime: false, scheduledByUser: true,
      } } as never);
      return { emailSubmissionId: 'sub-2', sendAt };
    });
    render(<MailApp />);
    act(() => {
      useEmailStore.setState({
        isScheduledView: true,
        rescheduleScheduledEmail,
        selectedEmail: {
          id: 'email-1', threadId: 'thread-1', mailboxIds: { sent: true }, keywords: { $seen: true }, size: 1,
          receivedAt: new Date().toISOString(), subject: 'Later', hasAttachment: false,
          from: [{ email: 'me@example.com' }], to: [{ email: 'bob@example.com' }],
          textBody: [], htmlBody: [], bodyValues: {},
          scheduledSendAt: new Date(Date.now() + 86_400_000).toISOString(),
          isScheduled: true, emailSubmissionId: 'sub-1', scheduledIdentityId: 'id-1', scheduledUndoStatus: 'pending',
        },
      } as never);
    });

    fireEvent.click(await screen.findByText('stub send now'));

    await waitFor(() => expect(useToastStore.getState().toasts.map((toast) => toast.title)).toContain('compose_send.sent'));
    expect(rescheduleScheduledEmail).toHaveBeenCalledTimes(1);
    expect(useToastStore.getState().toasts.map((toast) => toast.title)).toEqual(['compose_send.sent']);
  });
});
