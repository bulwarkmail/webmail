import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { listEmailFor, stampOpenedEmail } from '@/components/mail/opened-email';
import { useEmailStore } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';
import { holdSend, resetHeldSends } from '@/lib/outgoing/held-registry';
import { RescheduleDroppedError } from '@/lib/jmap/reschedule-error';
import { SendUnconfirmedError } from '@/lib/jmap/email-submission';
import { annotateScheduledEmail, annotateScheduledEmails, undoHoldKey } from '@/stores/email/scheduled';
import { SendCancelledCleanupError } from '@/lib/send-failure-message';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Mailbox, Email, ScheduledEmail } from '@/lib/jmap/types';
import { freshStores } from './helpers/fresh-stores';

// Sending, scheduled sends and Undo send in the email store.

function mailbox(id: string, role: string, totalEmails = 0): Mailbox {
  return { id, name: role, role, sortOrder: 0, totalEmails, unreadEmails: 0, totalThreads: totalEmails, unreadThreads: 0, isSubscribed: true } as Mailbox;
}

describe('held send counts', () => {
  beforeAll(freshStores);

  // mail-p2-8: a send in its Undo window keeps what Sent and Scheduled counted
  // before it, so the sidebar can show those counts until the message goes.

  describe('the counts before a held send', () => {
    let client: IJMAPClient;

    beforeEach(() => {
      vi.restoreAllMocks();
      client = {
        getAccountId: () => 'acc-1',
        pruneEmailSubmissions: vi.fn().mockResolvedValue(0),
        sendEmail: vi.fn().mockResolvedValue({ scheduled: true, emailId: 'sent-1', emailSubmissionId: 'sub-1', sendAt: new Date(Date.now() + 5000).toISOString() }),
        getAllMailboxesWithState: vi.fn().mockResolvedValue({ mailboxes: [mailbox('mb-sent', 'sent', 52)], states: { 'acc-1': 'm2' } }),
      } as unknown as IJMAPClient;
      useAuthStore.setState({ client });
      useEmailStore.setState({
        emails: [], mailboxes: [mailbox('mb-sent', 'sent', 51)], mailboxSyncStates: { 'acc-1': 'm1' },
        selectedMailbox: 'mb-sent', pendingUndoSend: null, scheduledTotal: 2,
      });
    });

    it('settles a picked time immediately even with less than two minutes left', async () => {
      const picked = new Date(Date.now() + 55_000).toISOString();
      const result = await useEmailStore.getState().sendEmail(client, ['bob@example.net'], 'Plans', 'Hi',
        [], [], 'id-1', undefined, undefined, undefined, undefined, [], [], [], picked);
      expect(holdSend(client, result, { answer: vi.fn() })).toBe(false);
    });

    it('records Sent and Scheduled as they were', async () => {
      await useEmailStore.getState().sendEmail(client, ['bob@example.net'], 'Subject', 'body');
      expect(useEmailStore.getState().pendingUndoSend?.countsBefore).toEqual({ sent: 51, scheduled: 2 });
    });

    // #2130: the first one's copy is in Sent and Scheduled already, and may still be undone.
    it('records the counts from before an earlier send that still waits for Undo', async () => {
      await useEmailStore.getState().sendEmail(client, ['bob@example.net'], 'Subject', 'body');
      const first = useEmailStore.getState().pendingUndoSend!;
      useEmailStore.setState({ mailboxes: [mailbox('mb-sent', 'sent', 52)], scheduledTotal: 3 });
      (client.sendEmail as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        scheduled: true, emailId: 'sent-2', emailSubmissionId: 'sub-2', sendAt: new Date(Date.now() + 8000).toISOString(),
      });
      await useEmailStore.getState().sendEmail(client, ['carol@example.net'], 'Other', 'body');
      expect(useEmailStore.getState().pendingUndoSend?.countsBefore).toEqual({ sent: 51, scheduled: 2, heldBefore: [first.sendAt] });
    });

    it("records no Sent count for another login's send", async () => {
      const otherLogin = { ...client } as unknown as IJMAPClient;
      await useEmailStore.getState().sendEmail(otherLogin, ['bob@example.net'], 'Subject', 'body');
      expect(useEmailStore.getState().pendingUndoSend?.countsBefore).toEqual({ sent: undefined, scheduled: 2 });
    });
  });
});

describe('reschedule outcome', () => {
  beforeAll(freshStores);

  // "Send now" and Reschedule of a send in its Undo window: what waits with the
  // send (the answered flag, Archive after replying, the plugin notice) may run
  // only when the message goes. When the reschedule left the message unsent, or
  // nobody knows what the server did, none of it may follow.

  function makeClient(outcome: unknown): IJMAPClient {
    return {
      getAccountId: () => 'acc-me',
      rescheduleEmailSubmission: vi.fn().mockRejectedValue(outcome),
      getScheduledEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0, totalByAccount: {}, nextPosition: 0 }),
    } as unknown as IJMAPClient;
  }

  describe('rescheduling a held send', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      useEmailStore.setState({ scheduledEmails: [], pendingUndoSend: null });
    });
    afterEach(() => {
      resetHeldSends();
      vi.useRealTimers();
    });

    it('settles a held reply when the user reschedules it one minute ahead', async () => {
      const client = makeClient(null);
      const sendAt = new Date(Date.now() + 5000).toISOString();
      const answer = vi.fn().mockResolvedValue(undefined);
      const announce = vi.fn();
      holdSend(client, { scheduled: true, emailSubmissionId: 's1', sendAt }, { answer, announce });
      const picked = new Date(Date.now() + 60_000).toISOString();
      vi.mocked(client.rescheduleEmailSubmission).mockResolvedValueOnce({ scheduled: true, emailSubmissionId: 's2', sendAt: picked });
      await useEmailStore.getState().rescheduleScheduledEmail(client, 's1', 'e1', 'i1', picked);
      expect(answer).toHaveBeenCalledOnce();
      expect(announce).toHaveBeenCalledWith('s2', picked);
    });

    async function rescheduleHeld(outcome: unknown) {
      const client = makeClient(outcome);
      const sendAt = new Date(Date.now() + 5000).toISOString();
      const answer = vi.fn().mockResolvedValue(undefined);
      const announce = vi.fn();
      expect(holdSend(client, { scheduled: true, emailSubmissionId: 's1', sendAt } as never, { answer, announce })).toBe(true);
      useEmailStore.setState({ pendingUndoSend: { submissionId: 's1', emailId: 'e1', identityId: 'i1', sendAt, isSmime: false } });

      const error = await useEmailStore.getState()
        .rescheduleScheduledEmail(client, 's1', 'e1', 'i1', new Date(Date.now() + 1000).toISOString())
        .catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(60_000);
      return { error, answer, announce };
    }

    it.each([
      ['nothing replaced the canceled original', new RescheduleDroppedError('lost', true)],
      ['the answer to the replacement was lost', new SendUnconfirmedError()],
    ])('runs nothing that waits for the send when %s', async (_, outcome) => {
      const { error, answer, announce } = await rescheduleHeld(outcome);

      expect(error).toBe(outcome);
      expect(answer).not.toHaveBeenCalled();
      expect(announce).not.toHaveBeenCalled();
      expect(useEmailStore.getState().pendingUndoSend).toBeNull();
    });

    it('keeps the send held when the reschedule failed before changing anything', async () => {
      const { answer, announce } = await rescheduleHeld(new Error('Failed to cancel scheduled send'));

      expect(answer).toHaveBeenCalledTimes(1);
      expect(announce).toHaveBeenCalledWith('s1');
      expect(useEmailStore.getState().pendingUndoSend).toMatchObject({ submissionId: 's1' });
    });
  });
});

describe('scheduled annotation', () => {
  beforeAll(freshStores);

  function makeEmail(id: string, threadId = `thread-${id}`): Email {
    return {
      id,
      threadId,
      mailboxIds: { inbox: true },
      keywords: {},
      size: 100,
      receivedAt: new Date().toISOString(),
      from: [{ name: 'Test', email: 'test@example.com' }],
      to: [{ name: 'User', email: 'user@example.com' }],
      subject: `Email ${id}`,
      preview: 'preview',
      hasAttachment: false,
      textBody: [],
      htmlBody: [],
      bodyValues: {},
      sourceClientAccountId: 'login-1',
      sourceAccountId: 'acc-1',
    };
  }

  describe('scheduled email annotation in email-store', () => {
    // Keyed like the store's map: login, account, then the message id.
    const metadataMap = new Map([
      ['login-1|acc-1|email-scheduled', {
        submissionId: 'sub-1',
        sendAt: '2026-10-30T10:00:00Z',
        identityId: 'id-1',
        undoStatus: 'pending' as const,
        accountId: 'acc-1',
      }],
    ]);

    beforeEach(() => {
      vi.restoreAllMocks();
      useEmailStore.setState({
        emails: [makeEmail('email-1'), makeEmail('email-scheduled')],
        selectedEmail: null,
        scheduledSubmissionByEmailId: metadataMap,
      });
    });

    it('annotates email with scheduled properties when present in scheduledSubmissionByEmailId', () => {
      const email = makeEmail('email-scheduled');
      const annotated = annotateScheduledEmail(useEmailStore.getState, email, metadataMap);

      expect(annotated.isScheduled).toBe(true);
      expect(annotated.scheduledSendAt).toBe('2026-10-30T10:00:00Z');
      expect(annotated.emailSubmissionId).toBe('sub-1');
      expect(annotated.scheduledUndoStatus).toBe('pending');
      expect(annotated.scheduledAccountId).toBe('acc-1');
    });

    it('stamps a shared scheduled email with its own submission when the primary account shares the email id', () => {
      const client = { getAccountId: () => 'acc-1' } as unknown as IJMAPClient;
      useAuthStore.setState({
        activeAccountId: 'login-1',
        client: client as never,
        getClientForAccount: (id: string) => (id === 'login-1' ? client : undefined) as never,
      } as never);
      useEmailStore.setState({ isScheduledView: true, selectedMailbox: '__scheduled__', viewingAccountId: null });
      const row: Email = {
        ...makeEmail('email-scheduled'),
        sourceClientAccountId: undefined,
        sourceAccountId: 'team',
        isScheduled: true,
        emailSubmissionId: 'team-send',
        scheduledAccountId: 'team',
        scheduledIdentityId: 'team-id',
        scheduledSendAt: '2026-10-31T10:00:00Z',
        scheduledUndoStatus: 'pending',
      };
      // Email/get returns the full body without sourceAccountId or scheduled fields.
      const full: Email = {
        ...makeEmail('email-scheduled'),
        sourceClientAccountId: undefined,
        sourceAccountId: undefined,
      };
      const submissions = new Map(metadataMap);
      submissions.set('login-1|team|email-scheduled', {
        submissionId: 'team-send',
        sendAt: '2026-10-31T10:00:00Z',
        identityId: 'team-id',
        undoStatus: 'pending',
        accountId: 'team',
      });

      stampOpenedEmail(useEmailStore.getState, full, row, submissions);

      expect(full).toMatchObject({
        sourceAccountId: 'team',
        scheduledAccountId: 'team',
        emailSubmissionId: 'team-send',
        scheduledIdentityId: 'team-id',
      });
    });

    it('matches the unstamped personal row instead of an earlier shared row with the same id', () => {
      const sharedRow: Email = { ...makeEmail('same-id'), sourceClientAccountId: undefined, sourceAccountId: 'team', subject: 'shared' };
      const personalRow: Email = { ...makeEmail('same-id'), sourceClientAccountId: undefined, sourceAccountId: undefined, subject: 'personal' };

      expect(listEmailFor([sharedRow, personalRow], { id: 'same-id' })).toBe(personalRow);
      expect(listEmailFor([sharedRow, personalRow], { id: 'same-id', sourceAccountId: 'team' })).toBe(sharedRow);
    });

    it('returns identical reference when email is not scheduled and not in metadata', () => {
      const email = makeEmail('email-1');
      const annotated = annotateScheduledEmail(useEmailStore.getState, email, metadataMap);

      expect(annotated).toBe(email);
      expect(annotated.isScheduled).toBeUndefined();
    });

    it('removes scheduled properties when email is no longer in scheduled metadata', () => {
      const previouslyScheduled: Email = {
        ...makeEmail('email-no-longer-scheduled'),
        isScheduled: true,
        scheduledSendAt: '2026-10-30T10:00:00Z',
        emailSubmissionId: 'sub-old',
      };
      const cleaned = annotateScheduledEmail(useEmailStore.getState, previouslyScheduled, new Map());

      expect(cleaned.isScheduled).toBeUndefined();
      expect(cleaned.scheduledSendAt).toBeUndefined();
      expect(cleaned.emailSubmissionId).toBeUndefined();
    });

    it('returns original array reference if scheduledSubmissionByEmailId is empty', () => {
      const emails = [makeEmail('email-1')];
      const result = annotateScheduledEmails(useEmailStore.getState, emails, new Map());
      expect(result).toBe(emails);
    });

    it('preserves email object reference across selectEmail, beginOpenEmail, and finishOpenEmail', () => {
      // Ensuring reference identity is preserved for plugin open/close hooks
      const email = makeEmail('email-1');
      useEmailStore.getState().selectEmail(email);
      expect(useEmailStore.getState().selectedEmail).toBe(email);

      useEmailStore.getState().beginOpenEmail(email);
      expect(useEmailStore.getState().selectedEmail).toBe(email);

      useEmailStore.getState().finishOpenEmail(email);
      expect(useEmailStore.getState().selectedEmail).toBe(email);
    });
  });
});

describe('scheduled badge', () => {
  beforeAll(freshStores);

  // The scheduled badge and its Send now / Reschedule / Cancel buttons belong
  // to the message the submission sends, in its own login and account. Email
  // ids repeat across accounts: live on 0.16 and 1.0, a fresh login's scheduled
  // message and the second message of its group's Inbox are both `iaaaaac`.

  function mailbox(id: string, role: string, accountId: string, shared = false): Mailbox {
    return {
      id: shared ? `${accountId}:${id}` : id, originalId: id, name: role, role, accountId, isShared: shared,
      sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0, isSubscribed: true,
    } as Mailbox;
  }

  const scheduled = {
    id: 'iaaaaac', threadId: 'c', subject: 'A scheduled one', receivedAt: '2026-10-26T10:00:00Z',
    keywords: {}, mailboxIds: { e: true },
    scheduledSendAt: '2026-11-02T13:12:47Z', emailSubmissionId: 'b', scheduledIdentityId: 'c',
    scheduledUndoStatus: 'pending', scheduledAccountId: 'cf', isScheduled: true,
  } as unknown as ScheduledEmail;

  function row(overrides: Partial<Email> = {}): Email {
    return { id: 'iaaaaac', threadId: 'c', subject: 'GRP two', receivedAt: '2026-10-26T10:00:00Z', keywords: {}, mailboxIds: { 'ce:a': true }, ...overrides } as Email;
  }

  describe('scheduled badges in folder lists', () => {
    let client: IJMAPClient;

    beforeEach(() => {
      client = {
        getAccountId: () => 'cf',
        pruneEmailSubmissions: vi.fn().mockResolvedValue(undefined),
        getScheduledEmails: vi.fn().mockResolvedValue({ emails: [scheduled], hasMore: false, total: 1, totalByAccount: { cf: 1 }, nextPosition: 1 }),
      } as unknown as IJMAPClient;
      useAuthStore.setState({
        activeAccountId: 'login-a', client: client as never,
        getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined) as never,
        getAllConnectedClients: () => new Map([['login-a', client]]) as never,
      } as never);
      useEmailStore.setState({
        isScheduledView: false, isUnifiedView: false, viewingAccountId: null,
        mailboxes: [mailbox('a', 'inbox', 'cf'), mailbox('e', 'sent', 'cf'), mailbox('a', 'inbox', 'ce', true)],
        accountMailboxes: {}, searchQuery: '', searchMailboxId: '',
        scheduledEmails: [], scheduledSubmissionByEmailId: new Map(), pendingUndoSend: null,
      } as never);
    });

    it("leaves a group message with the id of the own scheduled message alone", async () => {
      useEmailStore.setState({ selectedMailbox: 'ce:a', emails: [row()] } as never);
      await useEmailStore.getState().refreshScheduledMetadata(client);
      expect(useEmailStore.getState().emails[0].isScheduled).toBeFalsy();
      expect(useEmailStore.getState().emails[0].emailSubmissionId).toBeUndefined();
    });

    it('marks the scheduled message itself in the own Sent folder', async () => {
      useEmailStore.setState({ selectedMailbox: 'e', emails: [row({ subject: 'A scheduled one', mailboxIds: { e: true } })] } as never);
      await useEmailStore.getState().refreshScheduledMetadata(client);
      expect(useEmailStore.getState().emails[0]).toMatchObject({ isScheduled: true, emailSubmissionId: 'b', scheduledAccountId: 'cf' });
    });

    it('tells the rows of a list that mixes accounts apart by their stamps', async () => {
      useEmailStore.setState({
        isUnifiedView: true, selectedMailbox: '',
        emails: [
          row({ sourceClientAccountId: 'login-a', sourceAccountId: 'ce' }),
          row({ sourceClientAccountId: 'login-b', sourceAccountId: 'cf' }),
          row({ subject: 'A scheduled one', sourceClientAccountId: 'login-a', sourceAccountId: 'cf' }),
        ],
      } as never);
      await useEmailStore.getState().refreshScheduledMetadata(client);
      expect(useEmailStore.getState().emails.map(e => !!e.isScheduled)).toEqual([false, false, true]);
    });

    it('opens a group row of a list that mixes accounts without the badge', async () => {
      const groupRow = row({ sourceClientAccountId: 'login-a', sourceAccountId: 'ce' });
      (client as unknown as { getEmail: unknown }).getEmail = vi.fn().mockResolvedValue(row());
      useEmailStore.setState({ isUnifiedView: true, selectedMailbox: '', emails: [groupRow], selectedEmail: groupRow } as never);
      await useEmailStore.getState().refreshScheduledMetadata(client);
      const opened = await useEmailStore.getState().fetchEmailContent(client, 'iaaaaac');
      expect(opened?.isScheduled).toBeFalsy();
      expect(client.getEmail).toHaveBeenCalledWith('iaaaaac', 'ce');
    });
  });
});

describe('send folder counts', () => {
  beforeAll(freshStores);

  // Sending destroys the autosaved draft. The folder counts have to follow the
  // send itself, not the push that arrives some time later: until then Drafts
  // still counted the draft that was just sent (#1412).

  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  describe('folder counts after a send', () => {
    let client: IJMAPClient;

    beforeEach(() => {
      vi.restoreAllMocks();
      client = {
        getAccountId: () => 'acc-1',
        pruneEmailSubmissions: vi.fn().mockResolvedValue(0),
        sendEmail: vi.fn().mockResolvedValue({ scheduled: false, emailId: 'sent-1', emailSubmissionId: 'sub-1' }),
        // What the server holds once the send returned: the draft is gone.
        getAllMailboxesWithState: vi.fn().mockResolvedValue({
          mailboxes: [mailbox('mb-drafts', 'drafts', 0), mailbox('mb-sent', 'sent', 1)],
          states: { 'acc-1': 'm2' },
        }),
      } as unknown as IJMAPClient;
      useAuthStore.setState({ client });
      useEmailStore.setState({
        emails: [],
        // The autosaved draft, counted before the send.
        mailboxes: [mailbox('mb-drafts', 'drafts', 1), mailbox('mb-sent', 'sent', 0)],
        mailboxSyncStates: { 'acc-1': 'm1' },
        selectedMailbox: 'mb-drafts',
        pendingUndoSend: null,
      });
    });

    it('stops counting the sent draft once the send returns', async () => {
      await useEmailStore.getState().sendEmail(client, ['bob@example.net'], 'Subject', 'body', undefined, undefined, undefined, undefined, 'draft-1');
      await flush();

      const drafts = useEmailStore.getState().mailboxes.find((mb) => mb.role === 'drafts');
      const sent = useEmailStore.getState().mailboxes.find((mb) => mb.role === 'sent');
      expect(drafts?.totalEmails).toBe(0);
      expect(sent?.totalEmails).toBe(1);
    });

    it("leaves the folders alone when the send went through another account's login", async () => {
      const otherLogin = { ...client, getAllMailboxesWithState: vi.fn() } as unknown as IJMAPClient;
      await useEmailStore.getState().sendEmail(otherLogin, ['bob@example.net'], 'Subject', 'body', undefined, undefined, undefined, undefined, 'draft-1');
      await flush();

      expect(otherLogin.getAllMailboxesWithState).not.toHaveBeenCalled();
      expect(useEmailStore.getState().mailboxes.find((mb) => mb.role === 'drafts')?.totalEmails).toBe(1);
    });

    it('keeps the counts after a failed send', async () => {
      vi.mocked(client.sendEmail).mockRejectedValueOnce(new Error('refused'));
      await expect(useEmailStore.getState().sendEmail(client, ['bob@example.net'], 'Subject', 'body')).rejects.toThrow('refused');
      await flush();

      expect(client.getAllMailboxesWithState).not.toHaveBeenCalled();
      expect(useEmailStore.getState().mailboxes.find((mb) => mb.role === 'drafts')?.totalEmails).toBe(1);
    });
  });
});

describe('send list loading', () => {
  beforeAll(freshStores);

  // isLoading is the message list's: while it is set, the list fades under
  // "Loading emails…". A send set it too, so every send reloaded the list on
  // screen until the message was out (compose-24).

  describe('the message list during a send', () => {
    let client: IJMAPClient;
    let finishSend: (value: unknown) => void;

    beforeEach(() => {
      client = {
        getAccountId: () => 'acc-1',
        pruneEmailSubmissions: vi.fn().mockResolvedValue(0),
        sendEmail: vi.fn(() => new Promise((resolve) => { finishSend = resolve; })),
        getAllMailboxesWithState: vi.fn().mockResolvedValue({ mailboxes: [], states: {} }),
      } as unknown as IJMAPClient;
      useAuthStore.setState({ client: null });
      useEmailStore.setState({ isLoading: false, pendingUndoSend: null });
    });

    it('is not put in its loading state while the message goes out', async () => {
      const sending = useEmailStore.getState().sendEmail(client, ['bob@example.net'], 'Subject', 'body');

      expect(useEmailStore.getState().isLoading).toBe(false);

      finishSend({ scheduled: false, emailId: 'sent-1' });
      await sending;
      expect(useEmailStore.getState().isLoading).toBe(false);
    });

    it('keeps loading a folder that a send finished in the middle of', async () => {
      useEmailStore.setState({ isLoading: true });
      const sending = useEmailStore.getState().sendEmail(client, ['bob@example.net'], 'Subject', 'body');
      finishSend({ scheduled: false, emailId: 'sent-1' });
      await sending;

      expect(useEmailStore.getState().isLoading).toBe(true);
    });
  });
});

describe('submission prune', () => {
  beforeAll(freshStores);

  // Stalwart 1.0 stops accepting submissions once an account holds
  // `maxSubmissions` EmailSubmission records, so the records that can no longer
  // be cancelled are pruned whenever they pile up or turn prunable: at startup
  // and on EmailSubmission changes (both refresh the scheduled metadata), after
  // sends, and after undo. The prune is background work - nothing waits for it.

  describe('pruning submission records from the store', () => {
    let prune: ReturnType<typeof vi.fn>;
    let client: IJMAPClient;

    beforeEach(() => {
      vi.restoreAllMocks();
      // Never settles: the store must not wait for it.
      prune = vi.fn(() => new Promise<number>(() => {}));
      client = {
        pruneEmailSubmissions: prune,
        getScheduledEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0, nextPosition: 0 }),
        sendEmail: vi.fn().mockResolvedValue({ scheduled: false, emailId: 'sent-1', emailSubmissionId: 'sub-1' }),
        getMailboxes: vi.fn().mockResolvedValue([mailbox('mb-drafts', 'drafts'), mailbox('mb-sent', 'sent')]),
        sendRawEmail: vi.fn().mockResolvedValue({ scheduled: false, emailId: 'raw-1', emailSubmissionId: 'sub-2', isSmime: true }),
        cancelEmailSubmission: vi.fn().mockResolvedValue(undefined),
        restoreEmailToDraft: vi.fn().mockResolvedValue(undefined),
        getEmail: vi.fn().mockResolvedValue(null),
      } as unknown as IJMAPClient;
      useEmailStore.setState({ emails: [], mailboxes: [mailbox('mb-drafts', 'drafts'), mailbox('mb-sent', 'sent')], pendingUndoSend: null });
    });

    it('starts a prune on every scheduled-metadata refresh without waiting for it', async () => {
      await useEmailStore.getState().refreshScheduledMetadata(client);

      expect(prune).toHaveBeenCalledTimes(1);
      expect(client.getScheduledEmails).toHaveBeenCalled();
    });

    it('starts a prune after a send, and not after a failed one', async () => {
      await useEmailStore.getState().sendEmail(client, ['bob@example.net'], 'Subject', 'body');
      await useEmailStore.getState().sendRawEmail(client, new Blob(['raw']), 'identity-1');
      expect(prune).toHaveBeenCalledTimes(2);

      vi.mocked(client.sendEmail).mockRejectedValueOnce(new Error('refused'));
      await expect(useEmailStore.getState().sendEmail(client, ['bob@example.net'], 'Subject', 'body')).rejects.toThrow('refused');
      expect(prune).toHaveBeenCalledTimes(2);
    });

    it('starts a prune after undoing a send', async () => {
      await useEmailStore.getState().cancelUndoSend(client, {
        submissionId: 'sub-1',
        emailId: 'sent-1',
        identityId: 'identity-1',
        sendAt: new Date(Date.now() + 10_000).toISOString(),
        isSmime: false,
      });

      expect(client.cancelEmailSubmission).toHaveBeenCalledWith('sub-1', undefined);
      expect(prune).toHaveBeenCalledTimes(1);
    });
  });
});

describe('undo holds', () => {
  beforeAll(freshStores);

  // compose-p3-9: a send in its Undo time counted in Scheduled. In the browser
  // the count went up as the toast said "Sent" and down again a few seconds
  // later; in the desktop app a pop-out's send stayed in the count for minutes,
  // until Scheduled was opened.

  const T0 = Date.parse('2026-11-04T10:00:00Z');

  const scheduled = (submissionId: string, sendAt: number): ScheduledEmail => ({
    id: `email-${submissionId}`, emailSubmissionId: submissionId, scheduledSendAt: new Date(sendAt).toISOString(),
    scheduledIdentityId: 'identity-1', scheduledUndoStatus: 'pending', isScheduled: true, isSmimeScheduled: false,
    threadId: 't', mailboxIds: {}, keywords: {}, receivedAt: new Date(T0).toISOString(), size: 1, hasAttachment: false,
  } as unknown as ScheduledEmail);

  describe('sends in their Undo time and the Scheduled count', () => {
    let onServer: ScheduledEmail[];
    let client: IJMAPClient;

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(T0);
      onServer = [scheduled('tomorrow', T0 + 86_400_000)];
      client = {
        getAccountId: () => 'acc',
        pruneEmailSubmissions: vi.fn(async () => 0),
        getScheduledEmails: vi.fn(async () => ({ emails: [...onServer], hasMore: false, total: onServer.length, totalByAccount: { acc: onServer.length }, nextPosition: onServer.length })),
      } as unknown as IJMAPClient;
      useEmailStore.setState({ undoHolds: new Map(), lastScheduledSubmissionIds: new Set(), scheduledTotal: 0, scheduledTotalByAccount: {}, pendingUndoSend: null });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const count = () => useEmailStore.getState().scheduledTotal;

    it('leaves it out of further pages and their counts, whichever page the server lists it on', async () => {
      const pages = [[scheduled('undo-1', T0 + 6_000), scheduled('a', T0 + 1e6)], [scheduled('undo-2', T0 + 6_000), scheduled('b', T0 + 2e6)]];
      vi.mocked(client.getScheduledEmails).mockImplementation(async (_limit, position) => ({ emails: pages[position ? 1 : 0], hasMore: !position, total: 4, totalByAccount: { acc: 4 }, nextPosition: position ? 4 : 2 }));
      useEmailStore.setState({ undoHolds: new Map(['undo-1', 'undo-2'].map((id) => [undoHoldKey(client, id), T0 + 6_000])) });
      await useEmailStore.getState().fetchScheduledEmails(client);
      await useEmailStore.getState().loadMoreScheduledEmails(client);
      expect(useEmailStore.getState().scheduledEmails.map((e) => e.emailSubmissionId)).toEqual(['a', 'b']);
      expect(count()).toBe(2);
      expect(useEmailStore.getState().scheduledTotalByAccount).toEqual({ acc: 2 });
    });

    it('leaves it out while it waits, and counts what is left once the server let it go', async () => {
      onServer.push(scheduled('undo-1', T0 + 6_000));
      useEmailStore.getState().noteUndoHold(client, 'undo-1', new Date(T0 + 6_000).toISOString());
      await vi.advanceTimersByTimeAsync(0);
      expect(count()).toBe(1);
      expect(useEmailStore.getState().scheduledTotalByAccount).toEqual({ acc: 1 });

      // Another refresh in the Undo time (a push) doesn't count it either.
      await useEmailStore.getState().refreshScheduledMetadata(client);
      expect(count()).toBe(1);

      // Released, but the server still lists it for a while: asked again later.
      await vi.advanceTimersByTimeAsync(6_000 + 3_000);
      expect(count()).toBe(1);
      onServer = onServer.filter((e) => e.emailSubmissionId !== 'undo-1');
      const calls = vi.mocked(client.getScheduledEmails).mock.calls.length;
      await vi.advanceTimersByTimeAsync(15_000);
      expect(vi.mocked(client.getScheduledEmails).mock.calls.length).toBeGreaterThan(calls);
      expect(count()).toBe(1);
      expect(useEmailStore.getState().undoHolds.size).toBe(0);
    });
  });
});

describe('undo send', () => {
  beforeAll(freshStores);

  // "Undo send" and "Cancel and edit" cancel the submission, then put the
  // message back in Drafts (or remove an S/MIME copy). Only a failed cancel may
  // read as "undo failed": after a cancel that went through, the mail no longer
  // goes out, whatever fails next.

  const pending = {
    submissionId: 'sub-1',
    emailId: 'sent-1',
    identityId: 'identity-1',
    sendAt: new Date(Date.now() + 10_000).toISOString(),
    isSmime: false,
  };

  const scheduled = {
    id: 'sent-1',
    emailSubmissionId: 'sub-1',
    scheduledAccountId: 'account-1',
    isSmimeScheduled: false,
  } as unknown as Email;

  describe('cancelling a send and restoring the draft', () => {
    let client: IJMAPClient;

    beforeEach(() => {
      vi.restoreAllMocks();
      vi.spyOn(console, 'error').mockImplementation(() => {});
      client = {
        getAccountId: vi.fn(() => 'account-1'),
        pruneEmailSubmissions: vi.fn(() => new Promise<number>(() => {})),
        getScheduledEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0, nextPosition: 0 }),
        cancelEmailSubmission: vi.fn().mockResolvedValue(undefined),
        restoreEmailToDraft: vi.fn().mockResolvedValue(undefined),
        deleteEmail: vi.fn().mockResolvedValue(undefined),
        getEmail: vi.fn().mockResolvedValue({ id: 'sent-1' }),
        getMailboxes: vi.fn().mockResolvedValue([]),
      } as unknown as IJMAPClient;
      useEmailStore.setState({
        emails: [],
        mailboxes: [mailbox('mb-drafts', 'drafts'), mailbox('mb-sent', 'sent')],
        pendingUndoSend: pending,
      });
    });

    it('closes the Scheduled reader before an unanswered restore', async () => {
      useEmailStore.setState({ selectedEmail: scheduled });
      vi.mocked(client.restoreEmailToDraft).mockRejectedValue(new Error('no response'));
      await expect(useEmailStore.getState().cancelScheduledEmailForEdit(client, scheduled)).rejects.toBeInstanceOf(SendCancelledCleanupError);
      expect(useEmailStore.getState().selectedEmail).toBeNull();
    });

    it('checks a lost cancellation in the sending account before recovering the draft', async () => {
      vi.mocked(client.cancelEmailSubmission).mockRejectedValue(new Error('no response'));
      client.requestNetworkOnly = vi.fn().mockResolvedValue({ methodResponses: [
        ['EmailSubmission/get', { list: [{ id: 'sub-1', undoStatus: 'canceled' }] }, '0'],
      ] });
      await useEmailStore.getState().cancelUndoSend(client, { ...pending, submissionAccountId: 'account-1' });
      expect(client.requestNetworkOnly).toHaveBeenCalledWith([['EmailSubmission/get', expect.objectContaining({ accountId: 'account-1', ids: ['sub-1'] }), '0']]);
      expect(client.restoreEmailToDraft).toHaveBeenCalledOnce();
    });

    it('undoes the send and returns the draft to open', async () => {
      const restored = await useEmailStore.getState().cancelUndoSend(client, pending);

      expect(client.cancelEmailSubmission).toHaveBeenCalledWith('sub-1', undefined);
      expect(client.restoreEmailToDraft).toHaveBeenCalledWith('sent-1', 'mb-drafts', 'mb-sent');
      expect(restored).toEqual({ id: 'sent-1' });
      expect(useEmailStore.getState().pendingUndoSend).toBeNull();
    });

    it('lets a failed cancel through as it is: the mail may still go out', async () => {
      vi.mocked(client.cancelEmailSubmission).mockRejectedValueOnce(new Error('The requested message is no longer in the queue.'));

      const error = await useEmailStore.getState().cancelUndoSend(client, pending).catch((e: unknown) => e);

      expect(error).not.toBeInstanceOf(SendCancelledCleanupError);
      expect((error as Error).message).toBe('The requested message is no longer in the queue.');
      expect(client.restoreEmailToDraft).not.toHaveBeenCalled();
    });

    it('says the send was cancelled when only putting the message back in Drafts failed', async () => {
      vi.mocked(client.restoreEmailToDraft).mockRejectedValueOnce(new Error('Request failed: 503'));

      const error = await useEmailStore.getState().cancelUndoSend(client, pending).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(SendCancelledCleanupError);
      expect((error as SendCancelledCleanupError).step).toBe('restore');
      // The undo toast is done with: the mail is not going out.
      expect(useEmailStore.getState().pendingUndoSend).toBeNull();
    });

    it('says the send was cancelled when only removing an S/MIME copy failed', async () => {
      vi.mocked(client.deleteEmail).mockRejectedValueOnce(new Error('Request failed: 503'));

      const error = await useEmailStore.getState().cancelUndoSend(client, { ...pending, isSmime: true }).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(SendCancelledCleanupError);
      expect((error as SendCancelledCleanupError).step).toBe('remove');
    });

    it('counts the undo as done when only reading the restored draft back failed', async () => {
      vi.mocked(client.getEmail).mockRejectedValueOnce(new Error('Request failed: 503'));

      await expect(useEmailStore.getState().cancelUndoSend(client, pending)).resolves.toBeNull();
      expect(client.restoreEmailToDraft).toHaveBeenCalled();
    });

    it('reports "Cancel and edit" the same way', async () => {
      vi.mocked(client.restoreEmailToDraft).mockRejectedValueOnce(new Error('Request failed: 503'));
      const restoreFailed = await useEmailStore.getState().cancelScheduledEmailForEdit(client, scheduled).catch((e: unknown) => e);
      expect(restoreFailed).toBeInstanceOf(SendCancelledCleanupError);
      expect(client.cancelEmailSubmission).toHaveBeenCalledWith('sub-1', 'account-1');

      vi.mocked(client.cancelEmailSubmission).mockRejectedValueOnce(new Error('cannotUnsend'));
      const cancelFailed = await useEmailStore.getState().cancelScheduledEmailForEdit(client, scheduled).catch((e: unknown) => e);
      expect(cancelFailed).not.toBeInstanceOf(SendCancelledCleanupError);

      await expect(useEmailStore.getState().cancelScheduledEmailForEdit(client, scheduled)).resolves.toEqual({ id: 'sent-1' });
    });

    // The reader kept showing the Scheduled banner and its buttons for a
    // message that was back in Drafts.
    it('closes the cancelled message in the reader, and leaves another open message alone', async () => {
      useEmailStore.setState({ selectedEmail: { ...scheduled, isScheduled: true } as Email });
      await useEmailStore.getState().cancelScheduledEmailForEdit(client, scheduled);
      expect(useEmailStore.getState().selectedEmail).toBeNull();

      const other = { id: 'other-1' } as Email;
      useEmailStore.setState({ selectedEmail: other });
      await useEmailStore.getState().cancelScheduledEmailForEdit(client, scheduled);
      expect(useEmailStore.getState().selectedEmail).toBe(other);
    });

    it('restores mail sent from the own identity in the own Drafts, as before', async () => {
      const restored = await useEmailStore.getState().cancelUndoSend(client, { ...pending, submissionAccountId: 'account-1' });

      expect(client.restoreEmailToDraft).toHaveBeenCalledWith('sent-1', 'mb-drafts', 'mb-sent', 'account-1');
      expect(client.getMailboxes).not.toHaveBeenCalled();
      expect(client.getEmail).toHaveBeenCalledWith('sent-1', 'account-1');
      expect(restored).toEqual({ id: 'sent-1' });
    });
  });

  // userb's session on the test servers: the own account `e` and the group
  // team@example.org as account `c`. Mail sent from the team identity is created
  // in `c` together with its submission. Email ids are per account and repeat:
  // live, `eaaaaab` is userb's first own message and the team account's too (on
  // Stalwart 1.0 and 0.16.23). The group's folders come back in a different
  // order on the two versions; the ids are the same.
  const GROUP_MAILBOXES = {
    '1.0': [['a', 'inbox'], ['d', 'drafts'], ['c', 'junk'], ['b', 'trash'], ['e', 'sent']],
    '0.16': [['e', 'sent'], ['d', 'drafts'], ['a', 'inbox'], ['c', 'junk'], ['b', 'trash']],
  } as const;

  type StoredEmail = { mailboxIds: Record<string, boolean>; keywords: Record<string, boolean>; subject: string };

  /** A client for userb that keeps each account's messages apart, as the server does. */
  function twoAccountClient(version: keyof typeof GROUP_MAILBOXES) {
    const accounts: Record<string, Record<string, StoredEmail>> = {
      e: { eaaaaab: { mailboxIds: { a: true }, keywords: { $seen: true }, subject: 'Unrelated message in the own inbox' } },
      c: { eaaaaab: { mailboxIds: { e: true }, keywords: { $seen: true }, subject: 'Sent from team@example.org' } },
    };
    const at = (accountId?: string) => accounts[accountId ?? 'e'];
    const client = {
      getAccountId: () => 'e',
      pruneEmailSubmissions: vi.fn(() => new Promise<number>(() => {})),
      getScheduledEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0, nextPosition: 0 }),
      cancelEmailSubmission: vi.fn().mockResolvedValue(undefined),
      getMailboxes: vi.fn(async (accountId?: string) => (accountId === 'c' ? GROUP_MAILBOXES[version] : GROUP_MAILBOXES['1.0'])
        .map(([id, role]) => mailbox(id, role))),
      restoreEmailToDraft: vi.fn(async (emailId: string, draftMailboxId: string, _sentMailboxId?: string, accountId?: string) => {
        const email = at(accountId)[emailId];
        if (!email) throw new Error('notFound');
        email.mailboxIds = { [draftMailboxId]: true };
        email.keywords = { ...email.keywords, $draft: true, $seen: true };
      }),
      deleteEmail: vi.fn(async (emailId: string, accountId?: string) => {
        delete at(accountId)[emailId];
      }),
      getEmail: vi.fn(async (emailId: string, accountId?: string) => {
        const email = at(accountId)[emailId];
        return email ? { id: emailId, ...email } : null;
      }),
    };
    return { client: client as unknown as IJMAPClient, accounts };
  }

  // The store's merged folder list: the own folders by their ids, the group's
  // namespaced by account.
  const OWN_AND_GROUP_FOLDERS = [
    mailbox('a', 'inbox'), mailbox('d', 'drafts'), mailbox('e', 'sent'),
    { ...mailbox('c:d', 'drafts'), originalId: 'd', accountId: 'c', isShared: true },
    { ...mailbox('c:e', 'sent'), originalId: 'e', accountId: 'c', isShared: true },
  ] as Mailbox[];

  describe.each(['1.0', '0.16'] as const)('undoing a send from a group identity on Stalwart %s', (version) => {
    const groupPending = {
      submissionId: 'sub-team',
      emailId: 'eaaaaab',
      identityId: 'b',
      sendAt: new Date(Date.now() + 10_000).toISOString(),
      isSmime: false,
      submissionAccountId: 'c',
    };

    beforeEach(() => {
      vi.restoreAllMocks();
      vi.spyOn(console, 'error').mockImplementation(() => {});
      useEmailStore.setState({ emails: [], mailboxes: OWN_AND_GROUP_FOLDERS, pendingUndoSend: groupPending });
    });

    it('puts the message back in the group account\'s Drafts and leaves the own message with the same id alone', async () => {
      const { client, accounts } = twoAccountClient(version);

      const restored = await useEmailStore.getState().cancelUndoSend(client, groupPending);

      expect(client.cancelEmailSubmission).toHaveBeenCalledWith('sub-team', 'c');
      expect(client.getMailboxes).toHaveBeenCalledWith('c');
      expect(client.restoreEmailToDraft).toHaveBeenCalledWith('eaaaaab', 'd', 'e', 'c');
      expect(accounts.c.eaaaaab).toEqual({
        mailboxIds: { d: true }, keywords: { $seen: true, $draft: true }, subject: 'Sent from team@example.org',
      });
      expect(accounts.e.eaaaaab).toEqual({
        mailboxIds: { a: true }, keywords: { $seen: true }, subject: 'Unrelated message in the own inbox',
      });
      // The draft handed to the composer is the group's message.
      expect(client.getEmail).toHaveBeenCalledWith('eaaaaab', 'c');
      expect(restored).toMatchObject({ id: 'eaaaaab', subject: 'Sent from team@example.org' });
    });

    it('"Cancel and edit" restores a scheduled group message in the group account', async () => {
      const { client, accounts } = twoAccountClient(version);
      const scheduledTeam = { id: 'eaaaaab', emailSubmissionId: 'sub-team', scheduledAccountId: 'c', isSmimeScheduled: false } as unknown as Email;

      const restored = await useEmailStore.getState().cancelScheduledEmailForEdit(client, scheduledTeam);

      expect(client.cancelEmailSubmission).toHaveBeenCalledWith('sub-team', 'c');
      expect(accounts.c.eaaaaab.mailboxIds).toEqual({ d: true });
      expect(accounts.e.eaaaaab.mailboxIds).toEqual({ a: true });
      expect(accounts.e.eaaaaab.keywords.$draft).toBeUndefined();
      expect(restored).toMatchObject({ subject: 'Sent from team@example.org' });
    });

    it('"Cancel and compose again" removes an S/MIME group message in the group account only', async () => {
      const { client, accounts } = twoAccountClient(version);
      const scheduledTeam = { id: 'eaaaaab', emailSubmissionId: 'sub-team', scheduledAccountId: 'c', isSmimeScheduled: true } as unknown as Email;

      await expect(useEmailStore.getState().cancelScheduledEmailForEdit(client, scheduledTeam)).resolves.toBeNull();

      expect(client.deleteEmail).toHaveBeenCalledWith('eaaaaab', 'c');
      expect(accounts.c.eaaaaab).toBeUndefined();
      expect(accounts.e.eaaaaab.subject).toBe('Unrelated message in the own inbox');
    });

    it('reports a restore the group account refused as a cancelled send, touching nothing else', async () => {
      const { client, accounts } = twoAccountClient(version);
      delete accounts.c.eaaaaab;

      const error = await useEmailStore.getState().cancelUndoSend(client, groupPending).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(SendCancelledCleanupError);
      expect(accounts.e.eaaaaab.mailboxIds).toEqual({ a: true });
    });
  });
});

describe('undo shared submission', () => {
  beforeAll(freshStores);

  // A message sent or scheduled from a group identity lives in the group's
  // account. Undo and "Edit" restored it to Drafts, fetched and deleted it
  // through the login's primary account, so they acted on whatever primary
  // message had the same id - or on nothing, leaving the unsent mail in Sent.

  const PRIMARY = 'acc-me';
  const GROUP = 'acc-team';

  function makeClient(): IJMAPClient {
    return {
      getAccountId: () => PRIMARY,
      getScheduledEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0, totalByAccount: {}, nextPosition: 0 }),
    } as unknown as IJMAPClient;
  }

  // Submission and email ids repeat across accounts: live, the member's own
  // scheduled mail and the group's were both submission "f" of "maaaaad".
  describe('scheduled mail of two accounts with the same ids', () => {
    // Collected before any test replaces them in the store.
    const { refreshScheduledMetadata, fetchScheduledEmails } = useEmailStore.getState();
    const own = { id: 'maaaaad', subject: 'own', emailSubmissionId: 'f', scheduledAccountId: PRIMARY, scheduledSendAt: '2099-01-01T10:00:00Z', scheduledUndoStatus: 'pending' } as ScheduledEmail;
    const team = { ...own, subject: 'team', scheduledAccountId: GROUP, scheduledSendAt: '2099-01-01T11:00:00Z' } as ScheduledEmail;

    beforeEach(() => {
      useEmailStore.setState({ refreshScheduledMetadata, fetchScheduledEmails, scheduledEmails: [own, team], pendingUndoSend: null, isScheduledView: true });
    });

    it('refuses to cancel when the row source account disagrees with the submission account', async () => {
      const client = makeClient();
      const cancelEmailSubmission = vi.fn();
      (client as unknown as { cancelEmailSubmission: unknown }).cancelEmailSubmission = cancelEmailSubmission;
      const mismatched = { ...own, sourceAccountId: GROUP, scheduledAccountId: PRIMARY } as ScheduledEmail;

      await expect(useEmailStore.getState().cancelScheduledEmailForEdit(client, mismatched)).rejects.toThrow();
      expect(cancelEmailSubmission).not.toHaveBeenCalled();
    });

    it('keeps an open personal scheduled email untouched when rescheduling a shared one with the same id', async () => {
      const client = makeClient();
      (client as unknown as { rescheduleEmailSubmission: unknown }).rescheduleEmailSubmission = vi.fn().mockResolvedValue({ scheduled: true, emailSubmissionId: 'g', sendAt: '2099-01-02T10:00:00Z' });
      const updatedTeam = { ...team, emailSubmissionId: 'g', scheduledSendAt: '2099-01-02T10:00:00Z' };
      (client.getScheduledEmails as ReturnType<typeof vi.fn>).mockResolvedValue({ emails: [own, updatedTeam], hasMore: false, total: 2, nextPosition: 2 });
      useEmailStore.setState({ selectedEmail: own });

      await useEmailStore.getState().rescheduleScheduledEmail(client, 'f', 'maaaaad', 'b', '2099-01-02T10:00:00Z', GROUP);

      expect(useEmailStore.getState().selectedEmail).toMatchObject({ subject: 'own', scheduledAccountId: PRIMARY, emailSubmissionId: 'f' });
    });

    it('reschedules the row it was asked for, in its account', async () => {
      const client = makeClient();
      (client as unknown as { rescheduleEmailSubmission: unknown }).rescheduleEmailSubmission = vi.fn().mockResolvedValue({ scheduled: true, emailSubmissionId: 'g' });
      (client.getScheduledEmails as ReturnType<typeof vi.fn>).mockResolvedValue({ emails: [own, team], hasMore: false, total: 2, nextPosition: 2 });

      await useEmailStore.getState().rescheduleScheduledEmail(client, 'f', 'maaaaad', 'b', '2099-01-02T10:00:00Z', GROUP);

      expect(client.rescheduleEmailSubmission).toHaveBeenCalledWith('f', 'maaaaad', 'b', '2099-01-02T10:00:00Z', GROUP);
    });

    it('lists both when they come on different pages', async () => {
      const client = makeClient();
      (client as unknown as { pruneEmailSubmissions: unknown }).pruneEmailSubmissions = vi.fn().mockResolvedValue(undefined);
      (client.getScheduledEmails as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ emails: [own], hasMore: true, total: 2, nextPosition: 1 })
        .mockResolvedValueOnce({ emails: [team], hasMore: false, total: 2, nextPosition: 2 });

      await useEmailStore.getState().refreshScheduledMetadata(client);

      expect(useEmailStore.getState().scheduledEmails.map((email) => email.subject)).toEqual(['own', 'team']);
    });

    it('loads the next page of the other account', async () => {
      const client = makeClient();
      useEmailStore.setState({ scheduledEmails: [own], scheduledHasMore: true, scheduledNextPosition: 1, isLoadingScheduled: false });
      (client.getScheduledEmails as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ emails: [team], hasMore: false, total: 2, nextPosition: 2 });

      await useEmailStore.getState().loadMoreScheduledEmails(client);

      expect(useEmailStore.getState().scheduledEmails.map((email) => email.subject)).toEqual(['own', 'team']);
    });
  });
});
