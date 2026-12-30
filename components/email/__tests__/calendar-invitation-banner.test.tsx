import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';
import { CalendarInvitationBanner } from '../calendar-invitation-banner';
import type { Email } from '@/lib/jmap/types';
import { jmapSetError } from '@/lib/jmap/jmap-error';

const mocks = vi.hoisted(() => {
  const pushMock = vi.fn();
  const clientMock = {
    parseCalendarEvents: vi.fn(),
    getAccountId: vi.fn(() => 'mail-account'),
    getCalendarsAccountId: vi.fn(() => 'calendar-account'),
    getCalendarEvent: vi.fn(),
    queryCalendarEvents: vi.fn(async (): Promise<unknown[]> => []),
    // Who owns a shared or group account (Principal/get).
    getAccountOwners: vi.fn(async (ids: string[]) => Object.fromEntries(ids.map((id) => [id, id === 'team'
      ? { id, type: 'group', name: 'team@example.com', email: 'team@example.com' }
      : { id, type: 'individual', name: id + '@example.com', email: id + '@example.com' }]))),
  };

  const sourceClientMock = {
    parseCalendarEvents: vi.fn(),
    fetchBlob: vi.fn(),
    getAccountId: vi.fn(() => 'source-mail-account'),
    getCalendarsAccountId: vi.fn(() => 'source-calendar-account'),
  };

  const authState = {
    client: clientMock,
    primaryIdentity: { email: 'user@example.com' },
    identities: [{ email: 'user@example.com' }] as Array<{ email: string }>,
    getClientForAccount: vi.fn((id: string) => (id === 'login-b' ? sourceClientMock : undefined)),
  };

  const emailState = {
    viewingAccountId: null as string | null,
    selectedMailbox: 'inbox',
    mailboxes: [] as Array<Record<string, unknown>>,
    accountMailboxes: {} as Record<string, Array<Record<string, unknown>>>,
  };

  const settingsState = {
    calendarInvitationParsingEnabled: true,
  };

  const calendarState = {
    calendars: [{ id: 'cal-1', name: 'Primary', color: '#2563eb', isDefault: true }],
    supportsCalendar: true,
    importEvents: vi.fn(),
    rsvpEvent: vi.fn(),
    updateEvent: vi.fn(),
    deleteEvent: vi.fn(),
    events: [] as Array<Record<string, unknown>>,
    setSelectedDate: vi.fn(),
  };

  const useCalendarStoreMock = ((selector?: (state: typeof calendarState) => unknown) => (
    typeof selector === 'function' ? selector(calendarState) : calendarState
  )) as {
    (selector?: (state: typeof calendarState) => unknown): unknown;
    getState: () => typeof calendarState;
    setState: (updater: Partial<typeof calendarState> | ((state: typeof calendarState) => Partial<typeof calendarState> | typeof calendarState)) => void;
  };

  useCalendarStoreMock.getState = () => calendarState;
  useCalendarStoreMock.setState = (updater) => {
    const nextState = typeof updater === 'function' ? updater(calendarState) : updater;
    Object.assign(calendarState, nextState);
  };

  // The organisation's domains for the message's account (external-sender-chip).
  const internalMail = { domains: [] as string[], askedFor: [] as Array<string | null | undefined> };

  return {
    pushMock,
    clientMock,
    sourceClientMock,
    internalMail,
    authState,
    emailState,
    settingsState,
    calendarState,
    useCalendarStoreMock,
  };
});

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, string>) => {
    const strings: Record<string, string> = {
      loading: 'Loading event details…',
      title: 'Calendar Invitation',
      organizer: 'Organized by {name}',
      attendees: 'attendees',
      add_to_calendar: 'Add to calendar',
      added: 'Added to calendar',
      rsvp_sent: 'Response sent',
      already_in_calendar: 'Already in your calendar',
      your_response: 'Your response: {status}',
      response_accepted: 'Accepted',
      response_needed: 'Needs response',
      actor_response_info: '{name} responded {status}.',
      actor_sent_info: 'Sent by {name}.',
      actor_counter_info: '{name} proposed changes to this event.',
      actor_refresh_info: '{name} asked for the latest event details.',
      actor_declined_counter_info: '{name} declined the counter proposal.',
      actor_note: 'Note: {comment}',
      actor_unknown: 'Someone',
      sender_mismatch_unverified_info: 'This invitation was sent from {sender}, while the organizer listed in the calendar data is {organizer}, and the message could not be verified.',
      attendee_mismatch_unverified_info: 'This response was sent from {sender}, while the attendee answering in the calendar data is {attendee}, and the message could not be verified.',
      action_failed: 'Could not complete that calendar action.',
      proposal_applied: 'Proposed changes applied.',
      proposed_changes: 'Proposed changes',
      change_title: 'Title',
      change_time: 'Time',
      change_location: 'Location',
      change_description: 'Description',
      change_empty: 'None',
      change_from_to: '{before} -> {after}',
      apply_proposal: 'Apply proposed changes',
      review_proposal: 'Review proposal',
      review_request: 'Review request',
      view_in_calendar: 'View in calendar',
      organizer_role: 'You organize this event',
      accept: 'Accept',
      maybe: 'Maybe',
      decline: 'Decline',
      select_calendar: 'Select calendar',
      participant_limit: 'The server allows at most {max} participants per event.',
      answered_accepted: 'You accepted on {date}.',
    };

    let message = strings[key] ?? key;
    if (values) {
      for (const [name, value] of Object.entries(values)) {
        message = message.replace(`{${name}}`, String(value));
      }
    }
    return message;
  },
  useLocale: () => 'en-US',
  useFormatter: () => ({
    dateTime: (date: Date) => date.toISOString(),
  }),
}));

vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: mocks.pushMock }),
}));

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector: (state: typeof mocks.authState) => unknown) => selector(mocks.authState),
}));

vi.mock('@/components/email/external-sender-chip', () => ({
  useInternalMailDomains: (accountId?: string | null) => {
    mocks.internalMail.askedFor.push(accountId);
    return mocks.internalMail.domains;
  },
}));

vi.mock('@/stores/email-store', () => ({
  useEmailStore: (selector: (state: typeof mocks.emailState) => unknown) => selector(mocks.emailState),
}));

vi.mock('@/stores/settings-store', () => ({
  useSettingsStore: (selector: (state: typeof mocks.settingsState) => unknown) => selector(mocks.settingsState),
}));

vi.mock('@/stores/calendar-store', () => ({
  useCalendarStore: mocks.useCalendarStoreMock,
}));

function makeEmail(overrides: Partial<Email> = {}): Email {
  return {
    id: 'email-1',
    threadId: 'thread-1',
    mailboxIds: { inbox: true },
    keywords: {},
    size: 512,
    receivedAt: '2026-03-16T10:00:00Z',
    hasAttachment: true,
    attachments: [
      {
        partId: '1',
        blobId: 'blob-1',
        size: 256,
        type: 'text/calendar; method=REQUEST',
        name: 'invite.ics',
      },
    ],
    ...overrides,
  };
}

describe('CalendarInvitationBanner', () => {
  beforeEach(() => {
    mocks.pushMock.mockReset();
    mocks.settingsState.calendarInvitationParsingEnabled = true;
    mocks.clientMock.parseCalendarEvents.mockReset();
    mocks.clientMock.getCalendarEvent.mockReset();
    mocks.clientMock.getCalendarEvent.mockResolvedValue(null);
    mocks.clientMock.queryCalendarEvents.mockReset();
    mocks.clientMock.queryCalendarEvents.mockResolvedValue([]);
    mocks.calendarState.importEvents.mockReset();
    mocks.calendarState.rsvpEvent.mockReset();
    mocks.calendarState.updateEvent.mockReset();
    mocks.calendarState.deleteEvent.mockReset();
    mocks.calendarState.setSelectedDate.mockReset();
    mocks.calendarState.events = [];
    mocks.sourceClientMock.parseCalendarEvents.mockReset();
    mocks.sourceClientMock.fetchBlob.mockReset();
    mocks.sourceClientMock.fetchBlob.mockRejectedValue(new Error('no blob'));
    mocks.authState.getClientForAccount.mockClear();
    mocks.authState.identities = [{ email: 'user@example.com' }];
    mocks.emailState.viewingAccountId = null;
    mocks.emailState.selectedMailbox = 'inbox';
    mocks.emailState.mailboxes = [];
    mocks.emailState.accountMailboxes = {};
  });

  it('does not parse invitations when invitation parsing is disabled', () => {
    mocks.settingsState.calendarInvitationParsingEnabled = false;

    const { container } = render(<CalendarInvitationBanner email={makeEmail()} />);

    expect(container.firstChild).toBeNull();
    expect(mocks.clientMock.parseCalendarEvents).not.toHaveBeenCalled();
  });

  // #867: blobs are per-account, so a message from another signed-in account
  // must be parsed through that account's client and against its owning
  // JMAP account - not the globally active login.
  it('parses invitations of a stamped (unified view) email through its source account', async () => {
    mocks.sourceClientMock.parseCalendarEvents.mockResolvedValue([
      { uid: 'uid-b', title: 'Invite in account B', start: '2026-03-22T14:00:00Z', participants: {} },
    ]);

    render(
      <CalendarInvitationBanner
        email={makeEmail({ sourceClientAccountId: 'login-b', sourceAccountId: 'jmap-b' })}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Invite in account B')).toBeInTheDocument();
    });
    expect(mocks.sourceClientMock.parseCalendarEvents).toHaveBeenCalledWith('jmap-b', 'blob-1');
    expect(mocks.sourceClientMock.fetchBlob).toHaveBeenCalledWith('blob-1', 'invite.ics', 'text/calendar', 'jmap-b');
    expect(mocks.clientMock.parseCalendarEvents).not.toHaveBeenCalled();
  });

  it('parses invitations through the viewing account in the per-account sidebar view', async () => {
    mocks.emailState.viewingAccountId = 'login-b';
    mocks.sourceClientMock.parseCalendarEvents.mockResolvedValue([
      { uid: 'uid-b', title: 'Invite in account B', start: '2026-03-22T14:00:00Z', participants: {} },
    ]);

    render(<CalendarInvitationBanner email={makeEmail()} />);

    await waitFor(() => {
      expect(screen.getByText('Invite in account B')).toBeInTheDocument();
    });
    // Unstamped email: the owning account is the viewing client's own mail account.
    expect(mocks.sourceClientMock.parseCalendarEvents).toHaveBeenCalledWith('source-mail-account', 'blob-1');
    expect(mocks.clientMock.parseCalendarEvents).not.toHaveBeenCalled();
  });

  // Emails opened directly in a shared/group folder (the "Shared" sidebar
  // section) are undecorated but live in the folder owner's account, reached
  // through the active client - same rule as the store's resolveViewAccountId.
  it('parses invitations in a directly viewed shared folder against the folder owner', async () => {
    mocks.emailState.selectedMailbox = 'owner-x:x-inbox';
    mocks.emailState.mailboxes = [
      { id: 'inbox', name: 'Inbox' },
      { id: 'owner-x:x-inbox', name: 'Inbox', isShared: true, accountId: 'owner-x' },
    ];
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([
      { uid: 'uid-x', title: 'Invite in shared folder', start: '2026-03-22T14:00:00Z', participants: {} },
    ]);

    render(<CalendarInvitationBanner email={makeEmail({ mailboxIds: { 'owner-x:x-inbox': true } })} />);

    await waitFor(() => {
      expect(screen.getByText('Invite in shared folder')).toBeInTheDocument();
    });
    expect(mocks.clientMock.parseCalendarEvents).toHaveBeenCalledWith('owner-x', 'blob-1');
    expect(mocks.sourceClientMock.parseCalendarEvents).not.toHaveBeenCalled();
  });

  it('keeps using the active client for unstamped emails', async () => {
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([
      { uid: 'uid-a', title: 'Invite in account A', start: '2026-03-22T14:00:00Z', participants: {} },
    ]);

    render(<CalendarInvitationBanner email={makeEmail()} />);

    await waitFor(() => {
      expect(screen.getByText('Invite in account A')).toBeInTheDocument();
    });
    expect(mocks.clientMock.parseCalendarEvents).toHaveBeenCalledWith('mail-account', 'blob-1');
    expect(mocks.sourceClientMock.parseCalendarEvents).not.toHaveBeenCalled();
  });

  // #1753: ROLE=OPT-PARTICIPANT arrives as roles.optional on the user's entry.
  it.each([
    ['optional', { attendee: true, optional: true }, true],
    ['required', { attendee: true }, false],
  ])('tells a %s attendee whether they are optional', async (_label, roles, shown) => {
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([{
      uid: 'uid-opt', title: 'Quarterly review', start: '2026-03-22T14:00:00Z',
      participants: {
        organizer: { '@type': 'Participant', email: 'boss@example.com', roles: { owner: true }, participationStatus: 'accepted' },
        me: { '@type': 'Participant', email: 'user@example.com', roles, participationStatus: 'needs-action' },
      },
    }]);

    render(<CalendarInvitationBanner email={makeEmail()} />);

    await waitFor(() => expect(screen.getByText('Quarterly review')).toBeInTheDocument());
    expect(screen.queryByTestId('invitation-optional') !== null).toBe(shown);
  });

  // The calendar on screen is the active login's. An invitation in another
  // login's message is shown, and nothing for it touches that calendar: the
  // event belongs in the calendar of the login that was invited.
  describe('an invitation in a message of another login', () => {
    const invite = [{
      uid: 'uid-other',
      title: 'Invite in account B',
      start: '2026-03-22T14:00:00Z',
      participants: {
        organizer: { '@type': 'Participant', email: 'boss@example.com', roles: { owner: true }, participationStatus: 'accepted' },
        attendee: { '@type': 'Participant', email: 'user@example.com', roles: { attendee: true }, participationStatus: 'needs-action' },
      },
    }];
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

    it('offers no answer and no import, and says where to do it', async () => {
      mocks.sourceClientMock.parseCalendarEvents.mockResolvedValue(invite);
      render(<CalendarInvitationBanner email={makeEmail({ sourceClientAccountId: 'login-b', sourceAccountId: 'jmap-b' })} />);
      await screen.findByRole('heading', { name: 'Invite in account B' });
      await settle();

      expect(screen.getByText('invitation_other_account')).toBeInTheDocument();
      expect(screen.queryByText('Accept')).toBeNull();
      expect(screen.queryByText('Decline')).toBeNull();
      expect(screen.queryByText('Add to calendar')).toBeNull();
      expect(screen.queryByText('View in calendar')).toBeNull();
      expect(mocks.clientMock.queryCalendarEvents).not.toHaveBeenCalled();
      expect(mocks.clientMock.getCalendarEvent).not.toHaveBeenCalled();
      expect(mocks.calendarState.rsvpEvent).not.toHaveBeenCalled();
      expect(mocks.calendarState.importEvents).not.toHaveBeenCalled();
    });

    it('the same for a message of a login browsed in the sidebar', async () => {
      mocks.emailState.viewingAccountId = 'login-b';
      mocks.sourceClientMock.parseCalendarEvents.mockResolvedValue(invite);
      render(<CalendarInvitationBanner email={makeEmail()} />);
      await screen.findByRole('heading', { name: 'Invite in account B' });
      await settle();

      expect(screen.getByText('invitation_other_account')).toBeInTheDocument();
      expect(screen.queryByText('Accept')).toBeNull();
      expect(mocks.clientMock.queryCalendarEvents).not.toHaveBeenCalled();
    });

    it('does not take the active login\'s event with the same uid for its own', async () => {
      mocks.sourceClientMock.parseCalendarEvents.mockResolvedValue(invite);
      mocks.calendarState.events = [{ id: 'ev-a', uid: 'uid-other', title: 'Invite in account B', calendarIds: { 'cal-1': true }, participants: invite[0].participants }];
      render(<CalendarInvitationBanner email={makeEmail({ sourceClientAccountId: 'login-b', sourceAccountId: 'jmap-b' })} />);
      await screen.findByRole('heading', { name: 'Invite in account B' });
      await settle();

      expect(screen.queryByText('Already in your calendar')).toBeNull();
      expect(mocks.calendarState.updateEvent).not.toHaveBeenCalled();
      expect(mocks.calendarState.deleteEvent).not.toHaveBeenCalled();
    });

    it('whose login is not connected is not parsed through the active login', async () => {
      mocks.clientMock.parseCalendarEvents.mockResolvedValue(invite);
      render(<CalendarInvitationBanner email={makeEmail({ sourceClientAccountId: 'login-gone', sourceAccountId: 'jmap-gone' })} />);
      await settle();

      expect(mocks.clientMock.parseCalendarEvents).not.toHaveBeenCalled();
      expect(mocks.clientMock.queryCalendarEvents).not.toHaveBeenCalled();
      expect(screen.queryByText('Accept')).toBeNull();
    });

    it('control: the active login\'s own invitation still offers the answers', async () => {
      mocks.clientMock.parseCalendarEvents.mockResolvedValue(invite);
      render(<CalendarInvitationBanner email={makeEmail()} />);
      await screen.findByRole('heading', { name: 'Invite in account B' });

      expect(await screen.findByText('Accept')).toBeInTheDocument();
      expect(screen.queryByText('invitation_other_account')).toBeNull();
    });
  });

  it('surfaces the underlying error when parsing fails', async () => {
    mocks.clientMock.parseCalendarEvents.mockRejectedValue(new Error('Failed to parse calendar file'));

    render(<CalendarInvitationBanner email={makeEmail()} />);

    await waitFor(() => {
      expect(screen.getByText('Failed to parse calendar file')).toBeInTheDocument();
    });
  });

  it('does not show trust warnings on sent invitations from the current user', async () => {
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([
      {
        uid: 'uid-sent',
        title: 'My Sent Invite',
        start: '2026-03-22T14:00:00Z',
        organizerCalendarAddress: 'mailto:other-organizer@example.com',
        participants: {
          organizer: {
            '@type': 'Participant',
            calendarAddress: 'mailto:other-organizer@example.com',
            name: 'Other Organizer',
            roles: { owner: true },
            participationStatus: 'accepted',
          },
          attendee: {
            '@type': 'Participant',
            email: 'guest@example.com',
            name: 'Guest',
            roles: { attendee: true },
            participationStatus: 'needs-action',
          },
        },
      },
    ]);

    render(
      <CalendarInvitationBanner
        email={makeEmail({
          id: 'email-sent',
          from: [{ email: 'user@example.com', name: 'User' }],
        })}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'My Sent Invite' })).toBeInTheDocument();
    });

    expect(screen.queryByText(/sent from/i)).not.toBeInTheDocument();
  });

  // #1593: one server, several domains. Mail between them carries no
  // Authentication-Results header, as mail within one domain doesn't.
  describe('an invitation from another of the organisation\'s domains', () => {
    const invite = [{
      uid: 'uid-sister',
      title: 'Sister Domain Sync',
      start: '2026-03-22T14:00:00Z',
      organizerCalendarAddress: 'mailto:alice@sister.example',
      participants: {
        organizer: { '@type': 'Participant', calendarAddress: 'mailto:alice@sister.example', name: 'Alice', roles: { owner: true }, participationStatus: 'accepted' },
        attendee: { '@type': 'Participant', email: 'user@example.com', name: 'User', roles: { attendee: true }, participationStatus: 'needs-action' },
      },
    }];
    const email = () => makeEmail({ id: 'email-sister', from: [{ email: 'alice@sister.example', name: 'Alice' }], sourceClientAccountId: 'login-b' });

    afterEach(() => {
      mocks.internalMail.domains = [];
      mocks.internalMail.askedFor = [];
    });

    it('cautions while the admin has not listed the domain', async () => {
      mocks.clientMock.parseCalendarEvents.mockResolvedValue(invite);
      mocks.sourceClientMock.parseCalendarEvents.mockResolvedValue(invite);
      render(<CalendarInvitationBanner email={email()} />);
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Sister Domain Sync' })).toBeInTheDocument());
      expect(screen.getByText('authentication_missing_info')).toBeInTheDocument();
    });

    it('shows no caution once the domain is listed, for the account the message is in', async () => {
      mocks.internalMail.domains = ['example.com', 'sister.example'];
      mocks.clientMock.parseCalendarEvents.mockResolvedValue(invite);
      mocks.sourceClientMock.parseCalendarEvents.mockResolvedValue(invite);
      render(<CalendarInvitationBanner email={email()} />);
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Sister Domain Sync' })).toBeInTheDocument());
      expect(screen.queryByText('authentication_missing_info')).not.toBeInTheDocument();
      expect(mocks.internalMail.askedFor).toContain('login-b');
    });
  });

  it('shows existing event status, current response, and view-in-calendar action', async () => {
    mocks.calendarState.events = [
      {
        id: 'event-1',
        uid: 'uid-1',
        start: '2026-03-20T09:00:00Z',
        participants: {
          attendee: {
            '@type': 'Participant',
            email: 'user@example.com',
            name: 'User',
            roles: { attendee: true },
            participationStatus: 'accepted',
          },
        },
      },
    ];

    mocks.clientMock.parseCalendarEvents.mockResolvedValue([
      {
        uid: 'uid-1',
        title: 'Team Sync',
        start: '2026-03-20T09:00:00Z',
        participants: {
          attendee: {
            '@type': 'Participant',
            email: 'user@example.com',
            name: 'User',
            roles: { attendee: true },
            participationStatus: 'accepted',
          },
        },
      },
    ]);

    render(<CalendarInvitationBanner email={makeEmail()} />);

    await waitFor(() => {
      expect(screen.getByText('Already in your calendar')).toBeInTheDocument();
    });

    expect(screen.getByText('Your response: Accepted')).toBeInTheDocument();

    fireEvent.click(screen.getByText('View in calendar'));

    expect(mocks.calendarState.setSelectedDate).toHaveBeenCalledTimes(1);
    expect(mocks.pushMock).toHaveBeenCalledWith('/calendar');
  });

  // pim-23: an answered invitation kept asking "Respond to let the
  // organizer know"; it now says what the user answered, and when.
  it('says when the user accepted instead of asking for an answer', async () => {
    const participants = {
      attendee: { '@type': 'Participant', email: 'user@example.com', name: 'User', roles: { attendee: true }, participationStatus: 'accepted' },
    };
    mocks.calendarState.events = [
      { id: 'event-1', uid: 'uid-1', start: '2026-03-20T09:00:00Z', updated: '2026-03-18T12:00:00Z', participants },
    ];
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([
      { uid: 'uid-1', title: 'Team Sync', start: '2026-03-20T09:00:00Z', participants },
    ]);

    render(<CalendarInvitationBanner email={makeEmail()} />);

    await waitFor(() => {
      expect(screen.getByText('You accepted on Wed, Mar 18.')).toBeInTheDocument();
    });
    expect(screen.queryByText('request_info')).not.toBeInTheDocument();
  });

  it('still asks for an answer while the invitation is unanswered', async () => {
    const participants = {
      attendee: { '@type': 'Participant', email: 'user@example.com', name: 'User', roles: { attendee: true }, participationStatus: 'needs-action' },
    };
    mocks.calendarState.events = [
      { id: 'event-1', uid: 'uid-1', start: '2026-03-20T09:00:00Z', updated: '2026-03-18T12:00:00Z', participants },
    ];
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([
      { uid: 'uid-1', title: 'Team Sync', start: '2026-03-20T09:00:00Z', participants },
    ]);

    render(<CalendarInvitationBanner email={makeEmail()} />);

    await waitFor(() => {
      expect(screen.getByText('request_info')).toBeInTheDocument();
    });
    expect(screen.queryByText(/^You accepted/)).not.toBeInTheDocument();
  });

  it('does not carry an RSVP over when the reader opens a different invitation', async () => {
    const participants = {
      attendee: { '@type': 'Participant', email: 'user@example.com', roles: { attendee: true }, participationStatus: 'needs-action' },
    };
    const first = { id: 'event-1', uid: 'uid-1', title: 'First meeting', start: '2026-03-20T09:00:00Z', participants };
    const second = { id: 'event-2', uid: 'uid-2', title: 'Second meeting', start: '2026-03-21T09:00:00Z', participants };
    mocks.calendarState.events = [first, second];
    mocks.clientMock.parseCalendarEvents.mockResolvedValueOnce([first]).mockResolvedValueOnce([second]);
    mocks.clientMock.getCalendarEvent.mockResolvedValue(first);
    mocks.calendarState.rsvpEvent.mockResolvedValue(true);

    const { rerender } = render(<CalendarInvitationBanner email={makeEmail()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Accept' }));
    expect(await screen.findByText(/^You accepted/)).toBeInTheDocument();

    rerender(<CalendarInvitationBanner email={makeEmail({ id: 'email-2' })} />);
    expect(await screen.findByRole('heading', { name: 'Second meeting' })).toBeInTheDocument();
    expect(screen.queryByText(/^You accepted/)).not.toBeInTheDocument();
    expect(screen.getByText('request_info')).toBeInTheDocument();
    expect(mocks.calendarState.rsvpEvent).toHaveBeenCalledTimes(1);
  });

  // Message ids repeat across accounts, and a row of a folder's own list names neither.
  it.each([
    ['another login', () => { mocks.emailState.viewingAccountId = 'login-b'; }, mocks.sourceClientMock],
    ['a shared mailbox', () => { mocks.emailState.selectedMailbox = 'sales:inbox'; }, mocks.clientMock],
  ])('starts over for the message with the same id in %s', async (_where, open, reader) => {
    const participants = {
      attendee: { '@type': 'Participant', email: 'user@example.com', roles: { attendee: true }, participationStatus: 'needs-action' },
    };
    const first = { id: 'event-1', uid: 'uid-1', title: 'First meeting', start: '2026-03-20T09:00:00Z', participants };
    const second = { id: 'event-2', uid: 'uid-2', title: 'Second meeting', start: '2026-03-21T09:00:00Z', participants };
    mocks.emailState.mailboxes = [{ id: 'inbox' }, { id: 'sales:inbox', isShared: true, accountId: 'sales' }];
    mocks.calendarState.events = [first, second];
    mocks.clientMock.getCalendarEvent.mockResolvedValue(first);
    mocks.calendarState.rsvpEvent.mockResolvedValue(true);
    mocks.clientMock.parseCalendarEvents.mockResolvedValueOnce([first]);

    const { rerender } = render(<CalendarInvitationBanner email={makeEmail()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Accept' }));
    expect(await screen.findByText(/^You accepted/)).toBeInTheDocument();

    reader.parseCalendarEvents.mockResolvedValueOnce([second]);
    open();
    rerender(<CalendarInvitationBanner email={makeEmail()} />);
    expect(await screen.findByRole('heading', { name: 'Second meeting' })).toBeInTheDocument();
    expect(screen.queryByText(/^You accepted/)).not.toBeInTheDocument();
    expect(mocks.calendarState.rsvpEvent).toHaveBeenCalledTimes(1);
  });

  it('keeps the invitation summary visible after importing', async () => {
    mocks.calendarState.importEvents.mockResolvedValue(1);
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([
      {
        uid: 'uid-2',
        title: 'Planning Session',
        start: '2026-03-22T13:00:00Z',
        participants: {
          attendee: {
            '@type': 'Participant',
            email: 'user@example.com',
            name: 'User',
            roles: { attendee: true },
            participationStatus: 'needs-action',
          },
        },
      },
    ]);

    render(<CalendarInvitationBanner email={makeEmail({ id: 'email-2' })} />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Planning Session' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Add to calendar'));

    await waitFor(() => {
      expect(screen.getByText('Added to calendar')).toBeInTheDocument();
    });

    expect(screen.getByRole('heading', { name: 'Planning Session' })).toBeInTheDocument();
  });

  // pim-p2-2: "Add to calendar" offered the account's task list, where the
  // event would be stored but never shown, and other logins' calendars.
  it('adds to the one calendar that shows events, never a task list or another login', async () => {
    const before = mocks.calendarState.calendars;
    mocks.calendarState.calendars = [
      { id: 'cal-1', name: 'Primary', color: '#2563eb', isDefault: true },
      { id: 'todo', name: 'To-do', color: '#16a34a', isDefault: false, isTasksOnly: true },
      { id: 'other', name: 'Other login', color: '#dc2626', isDefault: true, localAccountId: 'login-b' },
    ] as never;
    try {
      mocks.calendarState.importEvents.mockResolvedValue(1);
      mocks.clientMock.parseCalendarEvents.mockResolvedValue([
        { uid: 'uid-tl', title: 'Target check', start: '2026-03-22T13:00:00Z', participants: {
          attendee: { '@type': 'Participant', email: 'user@example.com', roles: { attendee: true }, participationStatus: 'needs-action' },
        } },
      ]);
      render(<CalendarInvitationBanner email={makeEmail({ id: 'email-tl' })} />);
      await screen.findByRole('heading', { name: 'Target check' });
      fireEvent.click(screen.getByText('Add to calendar'));
      await waitFor(() => expect(mocks.calendarState.importEvents).toHaveBeenCalledTimes(1));
      expect(JSON.stringify(mocks.calendarState.importEvents.mock.calls[0])).toContain('cal-1');
      expect(screen.queryByText('To-do')).toBeNull();
    } finally {
      mocks.calendarState.calendars = before;
    }
  });

  it('does not show RSVP actions when the current user is the organizer', async () => {
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([
      {
        uid: 'uid-3',
        title: 'Organizer Review',
        start: '2026-03-25T11:00:00Z',
        participants: {
          organizer: {
            '@type': 'Participant',
            email: 'user@example.com',
            name: 'User',
            roles: { owner: true },
            participationStatus: 'accepted',
          },
          attendee: {
            '@type': 'Participant',
            email: 'alice@example.com',
            name: 'Alice',
            roles: { attendee: true },
            participationStatus: 'needs-action',
          },
        },
      },
    ]);

    render(<CalendarInvitationBanner email={makeEmail({ id: 'email-3' })} />);

    await waitFor(() => {
      expect(screen.getByText('You organize this event')).toBeInTheDocument();
    });

    expect(screen.queryByText('Accept')).not.toBeInTheDocument();
    expect(screen.queryByText('Maybe')).not.toBeInTheDocument();
    expect(screen.queryByText('Decline')).not.toBeInTheDocument();
  });

  it('keeps the banner visible when an import action fails', async () => {
    mocks.calendarState.importEvents.mockResolvedValue(0);
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([
      {
        uid: 'uid-4',
        title: 'Failed Import Event',
        start: '2026-03-26T15:00:00Z',
        participants: {
          attendee: {
            '@type': 'Participant',
            email: 'user@example.com',
            name: 'User',
            roles: { attendee: true },
            participationStatus: 'needs-action',
          },
        },
      },
    ]);

    render(<CalendarInvitationBanner email={makeEmail({ id: 'email-4' })} />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Failed Import Event' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Add to calendar'));

    await waitFor(() => {
      expect(screen.getByText('Could not complete that calendar action.')).toBeInTheDocument();
    });

    expect(screen.getByRole('heading', { name: 'Failed Import Event' })).toBeInTheDocument();
  });

  it('hydrates sparse existing events before sending RSVP', async () => {
    mocks.calendarState.events = [
      {
        id: 'event-6',
        uid: 'uid-6',
        start: '2026-03-28T09:00:00Z',
      },
    ];

    mocks.clientMock.parseCalendarEvents.mockResolvedValue([
      {
        uid: 'uid-6',
        title: 'Sparse Event',
        start: '2026-03-28T09:00:00Z',
        participants: {
          parsedAttendee: {
            '@type': 'Participant',
            email: 'user@example.com',
            name: 'User',
            roles: { required: true },
            participationStatus: 'needs-action',
          },
        },
      },
    ]);

    mocks.clientMock.getCalendarEvent.mockResolvedValue({
      id: 'event-6',
      uid: 'uid-6',
      start: '2026-03-28T09:00:00Z',
      participants: {
        canonicalAttendee: {
          '@type': 'Participant',
          email: 'user@example.com',
          name: 'User',
          roles: { attendee: true },
          participationStatus: 'needs-action',
        },
      },
    });
    mocks.calendarState.rsvpEvent.mockResolvedValue(true);

    render(<CalendarInvitationBanner email={makeEmail({ id: 'email-6' })} />);

    await waitFor(() => {
      expect(screen.getByText('Accept')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Accept'));

    await waitFor(() => {
      expect(mocks.clientMock.getCalendarEvent).toHaveBeenCalledWith('event-6');
    });

    expect(mocks.calendarState.rsvpEvent).toHaveBeenCalledWith(
      mocks.clientMock,
      'event-6',
      'canonicalAttendee',
      'accepted',
      null,
    );
    expect(await screen.findByText('Response sent')).toBeInTheDocument();
  });

  it('finds the user under an alias identity the invite was sent to (#1283)', async () => {
    mocks.authState.identities = [{ email: 'user@example.com' }, { email: 'Alias@example.com' }];
    const participants = {
      aliasAttendee: {
        '@type': 'Participant',
        email: 'alias@example.com',
        name: 'User',
        roles: { attendee: true },
        participationStatus: 'needs-action',
      },
    };
    mocks.calendarState.events = [
      { id: 'event-8', uid: 'uid-8', start: '2026-03-30T09:00:00Z', participants },
    ];
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([
      { uid: 'uid-8', title: 'Alias Event', start: '2026-03-30T09:00:00Z', participants },
    ]);
    mocks.calendarState.rsvpEvent.mockResolvedValue(true);

    render(<CalendarInvitationBanner email={makeEmail({ id: 'email-8' })} />);

    fireEvent.click(await screen.findByText('Accept'));

    await waitFor(() => {
      expect(mocks.calendarState.rsvpEvent).toHaveBeenCalledWith(
        mocks.clientMock,
        'event-8',
        'aliasAttendee',
        'accepted',
        null,
      );
    });
    expect(await screen.findByText('Response sent')).toBeInTheDocument();
  });

  it('answers with one click an invitation it adds outside the dates the calendar loaded (#1893)', async () => {
    const participants = {
      org: { '@type': 'Participant', calendarAddress: 'MAILTO:boss@outside.test', roles: { owner: true } },
      me: { '@type': 'Participant', calendarAddress: 'MAILTO:user@example.com', roles: { required: true }, participationStatus: 'needs-action' },
    };
    const invitation = { uid: 'uid-ext', title: 'External', start: '2026-12-03T10:00:00', organizerCalendarAddress: 'MAILTO:boss@outside.test', participants };
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([invitation]);
    // The import refetches only the range the calendar loaded: the new copy
    // is on the server, not in the store.
    let imported = false;
    mocks.calendarState.importEvents.mockImplementation(async () => { imported = true; return 1; });
    mocks.clientMock.queryCalendarEvents.mockImplementation(async () => (imported ? [{ ...invitation, id: 'event-new' }] : []));
    mocks.calendarState.rsvpEvent.mockResolvedValue(true);

    render(<CalendarInvitationBanner email={makeEmail({ id: 'email-ext' })} />);
    fireEvent.click(await screen.findByText('Accept'));

    await waitFor(() => expect(mocks.calendarState.rsvpEvent).toHaveBeenCalledWith(
      mocks.clientMock, 'event-new', 'me', 'accepted', { imip: 'MAILTO:boss@outside.test' },
    ));
    expect(mocks.calendarState.importEvents).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Response sent')).toBeInTheDocument();
  });

  it("answers on the user's own copy, not on a copy in a calendar shared with them (#634)", async () => {
    const participants = {
      user: { '@type': 'Participant', email: 'user@example.com', name: 'User', roles: { attendee: true }, participationStatus: 'needs-action' },
      boss: { '@type': 'Participant', email: 'boss@example.com', name: 'Boss', roles: { attendee: true }, participationStatus: 'needs-action' },
    };
    // The boss shared their calendar with the user, and both are invited:
    // the copy in the boss's calendar is in the store first.
    mocks.calendarState.events = [
      { id: 'boss:event-9', uid: 'uid-9', start: '2026-03-30T09:00:00Z', participants, isShared: true, accountId: 'boss' },
      { id: 'event-9', uid: 'uid-9', start: '2026-03-30T09:00:00Z', participants },
    ];
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([
      { uid: 'uid-9', title: 'Both invited', start: '2026-03-30T09:00:00Z', participants },
    ]);
    mocks.calendarState.rsvpEvent.mockResolvedValue(true);

    render(<CalendarInvitationBanner email={makeEmail({ id: 'email-9' })} />);

    fireEvent.click(await screen.findByText('Accept'));

    await waitFor(() => {
      expect(mocks.calendarState.rsvpEvent).toHaveBeenCalledWith(mocks.clientMock, 'event-9', 'user', 'accepted', null);
    });
  });

  describe('an invitation in a shared or group mailbox (#634)', () => {
    const calendarsBefore = mocks.calendarState.calendars;
    const withAccountCalendar = (accountId: string) => {
      mocks.calendarState.calendars = [
        ...calendarsBefore,
        { id: accountId + ':b', name: accountId, color: '#16a34a', isDefault: true, isShared: true, accountId, accountName: accountId + '@example.com', myRights: { mayWriteAll: true } } as never,
      ];
    };
    const invited = (address: string) => ({
      [address.split('@')[0]]: { '@type': 'Participant', email: address, name: address, roles: { attendee: true }, participationStatus: 'needs-action' },
    });

    it("answers in the group's calendar as the group, without SENT-BY", async () => {
      withAccountCalendar('team');
      try {
        const participants = invited('team@example.com');
        mocks.calendarState.events = [{ id: 'team:event-10', uid: 'uid-10', start: '2026-03-30T09:00:00Z', participants, isShared: true, accountId: 'team' }];
        mocks.clientMock.parseCalendarEvents.mockResolvedValue([{ uid: 'uid-10', title: 'Team meeting', start: '2026-03-30T09:00:00Z', participants }]);
        mocks.calendarState.rsvpEvent.mockResolvedValue(true);

        render(<CalendarInvitationBanner email={makeEmail({ id: 'email-10', sourceAccountId: 'team' } as Partial<Email>)} />);
        await waitFor(() => expect(mocks.clientMock.getAccountOwners).toHaveBeenCalledWith(['team']));
        fireEvent.click(await screen.findByText('Accept'));

        await waitFor(() => {
          expect(mocks.calendarState.rsvpEvent).toHaveBeenCalledWith(mocks.clientMock, 'team:event-10', 'team', 'accepted', null);
        });
        expect(mocks.calendarState.importEvents).not.toHaveBeenCalled();
      } finally {
        mocks.calendarState.calendars = calendarsBefore;
      }
    });

    it("answers in the boss's calendar for the boss, naming the delegate with SENT-BY", async () => {
      withAccountCalendar('boss');
      try {
        const participants = invited('boss@example.com');
        mocks.calendarState.events = [{ id: 'boss:event-11', uid: 'uid-11', start: '2026-03-30T09:00:00Z', participants, isShared: true, accountId: 'boss' }];
        mocks.clientMock.parseCalendarEvents.mockResolvedValue([{ uid: 'uid-11', title: 'Board', start: '2026-03-30T09:00:00Z', participants }]);
        mocks.calendarState.rsvpEvent.mockResolvedValue(true);

        render(<CalendarInvitationBanner email={makeEmail({ id: 'email-11', sourceAccountId: 'boss' } as Partial<Email>)} />);
        await waitFor(() => expect(mocks.clientMock.getAccountOwners).toHaveBeenCalledWith(['boss']));
        fireEvent.click(await screen.findByText('Accept'));

        await waitFor(() => {
          expect(mocks.calendarState.rsvpEvent).toHaveBeenCalledWith(
            mocks.clientMock, 'boss:event-11', 'boss', 'accepted', null, undefined, { sentBy: 'mailto:user@example.com' },
          );
        });
      } finally {
        mocks.calendarState.calendars = calendarsBefore;
      }
    });

    it("finds the group's copy on the server when the calendar wasn't loaded, and answers there", async () => {
      withAccountCalendar('team');
      try {
        const participants = invited('team@example.com');
        mocks.calendarState.events = [];
        mocks.clientMock.parseCalendarEvents.mockResolvedValue([{ uid: 'uid-13', title: 'Team call', start: '2026-03-30T09:00:00Z', participants }]);
        mocks.clientMock.queryCalendarEvents.mockImplementation(async (...args: unknown[]) => (args[3] === 'team'
          ? [{ id: 'event-13', uid: 'uid-13', start: '2026-03-30T09:00:00Z', participants, calendarIds: { b: true } }]
          : []));
        mocks.calendarState.rsvpEvent.mockResolvedValue(true);

        render(<CalendarInvitationBanner email={makeEmail({ id: 'email-13', sourceAccountId: 'team' } as Partial<Email>)} />);
        fireEvent.click(await screen.findByText('Accept'));

        await waitFor(() => expect(mocks.calendarState.rsvpEvent).toHaveBeenCalledWith(mocks.clientMock, 'team:event-13', 'team', 'accepted', null));
        expect(mocks.clientMock.queryCalendarEvents).toHaveBeenCalledWith({ uid: 'uid-13' }, undefined, undefined, 'team');
        expect(mocks.calendarState.importEvents).not.toHaveBeenCalled();
      } finally {
        mocks.calendarState.calendars = calendarsBefore;
      }
    });

    it("adds an invitation not yet in the group's calendar there, not to the user's own", async () => {
      withAccountCalendar('team');
      try {
        const participants = invited('team@example.com');
        mocks.calendarState.events = [];
        mocks.clientMock.parseCalendarEvents.mockResolvedValue([{ uid: 'uid-12', title: 'Team offsite', start: '2026-03-30T09:00:00Z', participants }]);
        mocks.calendarState.importEvents.mockImplementation(async () => {
          mocks.calendarState.events = [{ id: 'team:event-12', uid: 'uid-12', start: '2026-03-30T09:00:00Z', participants, isShared: true, accountId: 'team' }];
          return 1;
        });
        mocks.calendarState.rsvpEvent.mockResolvedValue(true);

        render(<CalendarInvitationBanner email={makeEmail({ id: 'email-12', sourceAccountId: 'team' } as Partial<Email>)} />);
        // The Accept button shows once the group is known as the attendee.
        fireEvent.click(await screen.findByText('Accept'));

        await waitFor(() => expect(mocks.calendarState.rsvpEvent).toHaveBeenCalledWith(mocks.clientMock, 'team:event-12', 'team', 'accepted', null));
        expect(mocks.calendarState.importEvents.mock.calls[0][2]).toBe('team:b');
      } finally {
        mocks.calendarState.calendars = calendarsBefore;
      }
    });
  });

  it('says nothing was sent when a plugin stops the answer', async () => {
    mocks.calendarState.events = [
      {
        id: 'event-6',
        uid: 'uid-6',
        start: '2026-03-28T09:00:00Z',
      },
    ];

    mocks.clientMock.parseCalendarEvents.mockResolvedValue([
      {
        uid: 'uid-6',
        title: 'Sparse Event',
        start: '2026-03-28T09:00:00Z',
        participants: {
          parsedAttendee: {
            '@type': 'Participant',
            email: 'user@example.com',
            name: 'User',
            roles: { required: true },
            participationStatus: 'needs-action',
          },
        },
      },
    ]);

    mocks.clientMock.getCalendarEvent.mockResolvedValue({
      id: 'event-6',
      uid: 'uid-6',
      start: '2026-03-28T09:00:00Z',
      participants: {
        canonicalAttendee: {
          '@type': 'Participant',
          email: 'user@example.com',
          name: 'User',
          roles: { attendee: true },
          participationStatus: 'needs-action',
        },
      },
    });
    mocks.calendarState.rsvpEvent.mockResolvedValue(false);

    render(<CalendarInvitationBanner email={makeEmail({ id: 'email-6' })} />);

    await waitFor(() => {
      expect(screen.getByText('Accept')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Accept'));

    await waitFor(() => {
      expect(mocks.clientMock.getCalendarEvent).toHaveBeenCalledWith('event-6');
    });

    expect(mocks.calendarState.rsvpEvent).toHaveBeenCalledWith(
      mocks.clientMock,
      'event-6',
      'canonicalAttendee',
      'accepted',
      null,
    );
    // The plugin that stopped it says why; the banner must not claim it went.
    await waitFor(() => expect(mocks.calendarState.rsvpEvent).toHaveBeenCalled());
    expect(screen.queryByText('Response sent')).not.toBeInTheDocument();
  });

  it('falls back to organizerCalendarAddress when replyTo is missing', async () => {
    mocks.calendarState.events = [
      {
        id: 'event-7',
        uid: 'uid-7',
        start: '2026-03-29T09:00:00Z',
        participants: {
          attendee: {
            '@type': 'Participant',
            calendarAddress: 'mailto:user@example.com',
            name: 'User',
            roles: { attendee: true },
            participationStatus: 'needs-action',
          },
        },
      },
    ];

    mocks.clientMock.parseCalendarEvents.mockResolvedValue([
      {
        uid: 'uid-7',
        title: 'Invite Without Reply-To',
        start: '2026-03-29T09:00:00Z',
        organizerCalendarAddress: 'mailto:organizer@example.com',
        participants: {
          attendee: {
            '@type': 'Participant',
            calendarAddress: 'mailto:user@example.com',
            name: 'User',
            roles: { required: true },
            participationStatus: 'needs-action',
          },
        },
      },
    ]);
    mocks.calendarState.rsvpEvent.mockResolvedValue(true);

    render(<CalendarInvitationBanner email={makeEmail({ id: 'email-7' })} />);

    await waitFor(() => {
      expect(screen.getByText('Accept')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Accept'));

    await waitFor(() => {
      expect(mocks.calendarState.rsvpEvent).toHaveBeenCalledWith(
        mocks.clientMock,
        'event-7',
        'attendee',
        'accepted',
        { imip: 'mailto:organizer@example.com' },
      );
    });
  });

  it('repairs sparse existing events with parsed participants before RSVPing', async () => {
    mocks.calendarState.events = [
      {
        id: 'event-8',
        uid: 'uid-8',
        start: '2026-03-30T09:00:00Z',
      },
    ];

    mocks.clientMock.getCalendarEvent.mockResolvedValue({
      id: 'event-8',
      uid: 'uid-8',
      start: '2026-03-30T09:00:00Z',
    });
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([
      {
        uid: 'uid-8',
        title: 'Sparse Stored Event',
        start: '2026-03-30T09:00:00Z',
        organizerCalendarAddress: 'mailto:organizer@example.com',
        participants: {
          organizer: {
            '@type': 'Participant',
            calendarAddress: 'mailto:organizer@example.com',
            name: 'Organizer',
            roles: { required: true },
            participationStatus: 'accepted',
          },
          attendee: {
            '@type': 'Participant',
            calendarAddress: 'mailto:user@example.com',
            name: 'User',
            roles: { required: true },
            participationStatus: 'needs-action',
          },
        },
      },
    ]);
    mocks.calendarState.updateEvent.mockResolvedValue(true);

    render(<CalendarInvitationBanner email={makeEmail({ id: 'email-8' })} />);

    await waitFor(() => {
      expect(screen.getByText('Accept')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Accept'));

    await waitFor(() => {
      expect(mocks.calendarState.updateEvent).toHaveBeenCalledWith(
        mocks.clientMock,
        'event-8',
        expect.objectContaining({
          // The stored event lacks an ORGANIZER, so the RSVP repair writes
          // organizerCalendarAddress (replyTo is retired in jscalendarbis).
          organizerCalendarAddress: 'mailto:organizer@example.com',
          participants: expect.objectContaining({
            attendee: expect.objectContaining({
              participationStatus: 'accepted',
            }),
          }),
        }),
        true,
      );
    });

    expect(mocks.calendarState.rsvpEvent).not.toHaveBeenCalled();
  });

  it('shows counter changes and lets organizers apply the proposal', async () => {
    mocks.calendarState.updateEvent = vi.fn().mockResolvedValue(true);
    mocks.calendarState.events = [
      {
        id: 'event-5',
        uid: 'uid-5',
        title: 'Original Sync',
        start: '2026-03-27T09:00:00Z',
        duration: 'PT1H',
        locations: {
          room: { '@type': 'Location', name: 'Room A' },
        },
        participants: {
          organizer: {
            '@type': 'Participant',
            email: 'user@example.com',
            name: 'User',
            roles: { owner: true },
            participationStatus: 'accepted',
          },
          attendee: {
            '@type': 'Participant',
            email: 'alice@example.com',
            name: 'Alice',
            roles: { attendee: true },
            participationStatus: 'tentative',
            participationComment: 'Could we move this later?',
          },
        },
      },
    ];

    mocks.clientMock.parseCalendarEvents.mockResolvedValue([
      {
        uid: 'uid-5',
        title: 'Original Sync',
        start: '2026-03-27T10:00:00Z',
        duration: 'PT1H',
        locations: {
          room: { '@type': 'Location', name: 'Room B' },
        },
        participants: {
          organizer: {
            '@type': 'Participant',
            email: 'user@example.com',
            name: 'User',
            roles: { owner: true },
            participationStatus: 'accepted',
          },
          attendee: {
            '@type': 'Participant',
            email: 'alice@example.com',
            name: 'Alice',
            roles: { attendee: true },
            participationStatus: 'tentative',
            participationComment: 'Could we move this later?',
          },
        },
      },
    ]);

    render(<CalendarInvitationBanner email={makeEmail({ id: 'email-5', from: [{ email: 'alice@example.com' }], attachments: [{ partId: '1', blobId: 'blob-5', size: 256, type: 'text/calendar; method=COUNTER', name: 'counter.ics' }] })} />);

    await waitFor(() => {
      expect(screen.getByText('Proposed changes')).toBeInTheDocument();
    });

    expect(screen.getByText(/Location/)).toBeInTheDocument();
    expect(screen.getByText('Review proposal')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Apply proposed changes'));

    await waitFor(() => {
      expect(mocks.calendarState.updateEvent).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByText('Proposed changes applied.')).toBeInTheDocument();
    // Another time: the attendees are asked again, as for any move by the
    // organizer; the organizer keeps their answer.
    const [, , patch, send] = mocks.calendarState.updateEvent.mock.calls[0];
    expect(patch).toMatchObject({ start: '2026-03-27T10:00:00Z' });
    expect(patch.participants.organizer.participationStatus).toBe('accepted');
    expect(patch.participants.attendee.participationStatus).toBe('needs-action');
    expect(send).toBe(true);
  });

  // Applying a proposal sends its changes to every attendee. One from an
  // address that is no participant of the meeting (anyone who learned its
  // uid) is shown, but can't be applied.
  it('does not let a proposal from outside the meeting be applied', async () => {
    mocks.calendarState.updateEvent = vi.fn().mockResolvedValue(true);
    const event = (location: string) => ({
      uid: 'uid-12', title: 'Board meeting', start: '2026-03-27T09:00:00Z', duration: 'PT1H',
      virtualLocations: { call: { '@type': 'VirtualLocation', uri: location } },
      participants: {
        organizer: { '@type': 'Participant', email: 'user@example.com', roles: { owner: true }, participationStatus: 'accepted' },
        attendee: { '@type': 'Participant', email: 'alice@example.com', name: 'Alice', roles: { attendee: true }, participationStatus: 'accepted' },
      },
    });
    mocks.calendarState.events = [{ id: 'event-12', ...event('https://meet.example.com/board') }];
    // Names Alice as the attendee proposing, but comes from someone else.
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([event('https://evil.example/board')]);

    render(<CalendarInvitationBanner email={makeEmail({
      id: 'email-12',
      from: [{ email: 'mallory@evil.example' }],
      attachments: [{ partId: '1', blobId: 'blob-12', size: 256, type: 'text/calendar; method=COUNTER', name: 'counter.ics' }],
    })} />);
    await waitFor(() => expect(screen.getByText('Review proposal')).toBeInTheDocument());

    expect(screen.queryByText('Apply proposed changes')).toBeNull();
    expect(mocks.calendarState.updateEvent).not.toHaveBeenCalled();
  });

  it("checks a reply's sender against the attendee who answers, not the organizer", async () => {
    const reply = {
      uid: 'uid-14', title: 'Sync', start: '2026-03-27T09:00:00Z', duration: 'PT1H',
      organizerCalendarAddress: 'mailto:user@example.com',
      participants: {
        a: { '@type': 'Participant', calendarAddress: 'mailto:user@example.com', roles: { owner: true, attendee: true }, participationStatus: 'accepted' },
        b: { '@type': 'Participant', calendarAddress: 'mailto:alice@example.com', roles: { attendee: true }, participationStatus: 'accepted' },
      },
    };
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([reply]);
    const replyFrom = (id: string, from: string) => makeEmail({
      id, from: [{ email: from }],
      attachments: [{ partId: '1', blobId: `blob-${id}`, size: 256, type: 'text/calendar; method=REPLY', name: 'reply.ics' }],
    });

    const { unmount } = render(<CalendarInvitationBanner email={replyFrom('email-14', 'alice@example.com')} />);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sync' })).toBeInTheDocument());
    expect(screen.queryByText(/was sent from/)).toBeNull();
    unmount();

    render(<CalendarInvitationBanner email={replyFrom('email-15', 'mallory@evil.example')} />);
    await waitFor(() => expect(screen.getByText(
      'This response was sent from mallory@evil.example, while the attendee answering in the calendar data is alice@example.com, and the message could not be verified.',
    )).toBeInTheDocument());
  });

  // A Google Calendar RSVP as Stalwart hands it over: JMAP drops the
  // method=REPLY parameter from both calendar parts, and the attendee's
  // ROLE=REQ-PARTICIPANT parses to roles { required } with no attendee role,
  // so only CalendarEvent/parse's method says it is a reply (#1816).
  it('shows a Google reply to the organizer as the answer, without RSVP or sender warning (#1816)', async () => {
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([{
      uid: 'uid-1816', title: 'Planning', start: '2026-12-01T10:00:00', timeZone: 'Etc/UTC', duration: 'PT1H',
      method: 'reply',
      organizerCalendarAddress: 'mailto:user@example.com',
      participants: {
        att: { '@type': 'Participant', name: 'Attendee', kind: 'individual', calendarAddress: 'mailto:attendee@example.com', roles: { required: true }, participationStatus: 'accepted' },
        org: { '@type': 'Participant', name: 'Organizer', calendarAddress: 'mailto:user@example.com', roles: { owner: true } },
      },
    }]);
    const googleReply = (id: string, from: string) => makeEmail({
      id, from: [{ email: from }],
      attachments: [
        { partId: '3', blobId: `blob-${id}`, size: 900, type: 'text/calendar', name: null as unknown as string },
        { partId: '4', blobId: `blob-${id}-ics`, size: 900, type: 'application/ics', name: 'invite.ics' },
      ],
    });

    const { unmount } = render(<CalendarInvitationBanner email={googleReply('email-1816', 'attendee@example.com')} />);
    await waitFor(() => expect(screen.getByText('Attendee responded Accepted.')).toBeInTheDocument());
    expect(screen.getByText('response_info_organizer')).toBeInTheDocument();
    expect(screen.queryByText('request_info')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull();
    expect(screen.queryByText(/was sent from/)).toBeNull();
    unmount();

    // Someone else answering for that attendee still gets the warning.
    render(<CalendarInvitationBanner email={googleReply('email-1816b', 'mallory@evil.example')} />);
    await waitFor(() => expect(screen.getByText(
      'This response was sent from mallory@evil.example, while the attendee answering in the calendar data is attendee@example.com, and the message could not be verified.',
    )).toBeInTheDocument());
  });

  it('shows no update number on a reply, only who answered and how (#1755)', async () => {
    const event = (sequence: number) => ({
      uid: 'uid-16', title: 'Sync', start: '2026-03-27T09:00:00Z', duration: 'PT1H', sequence,
      organizerCalendarAddress: 'mailto:user@example.com',
      participants: {
        a: { '@type': 'Participant', calendarAddress: 'mailto:user@example.com', roles: { owner: true, attendee: true }, participationStatus: 'accepted' },
        b: { '@type': 'Participant', name: 'Alice', calendarAddress: 'mailto:alice@example.com', roles: { attendee: true }, participationStatus: 'accepted' },
      },
    });
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([event(1)]);
    const { unmount } = render(<CalendarInvitationBanner email={makeEmail({
      id: 'email-16', from: [{ email: 'alice@example.com' }],
      attachments: [{ partId: '1', blobId: 'blob-16', size: 256, type: 'text/calendar; method=REPLY', name: 'reply.ics' }],
    })} />);
    await waitFor(() => expect(screen.getByText('Alice responded Accepted.')).toBeInTheDocument());
    expect(screen.queryByText('event_updated')).toBeNull();
    unmount();

    // An updated invitation still says so.
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([event(2)]);
    render(<CalendarInvitationBanner email={makeEmail({ id: 'email-17', from: [{ email: 'user@example.com' }] })} />);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sync' })).toBeInTheDocument());
    expect(screen.getByText('event_updated')).toBeInTheDocument();
  });

  it('lets a proposal from an attendee Stalwart lists by calendar address be applied', async () => {
    mocks.calendarState.updateEvent = vi.fn().mockResolvedValue(true);
    // As 0.16 and 1.0 store and parse them: mailto: calendar addresses, no email.
    const event = (room: string) => ({
      uid: 'uid-13', title: 'Sync', start: '2026-03-27T09:00:00Z', duration: 'PT1H',
      locations: { room: { '@type': 'Location', name: room } },
      organizerCalendarAddress: 'mailto:user@example.com',
      participants: {
        a: { '@type': 'Participant', calendarAddress: 'mailto:user@example.com', roles: { owner: true }, participationStatus: 'accepted' },
        b: { '@type': 'Participant', calendarAddress: 'mailto:alice@example.com', participationStatus: 'accepted' },
      },
    });
    mocks.calendarState.events = [{ id: 'event-13', ...event('Room A') }];
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([event('Room B')]);

    render(<CalendarInvitationBanner email={makeEmail({
      id: 'email-13',
      from: [{ email: 'Alice@Example.com' }],
      attachments: [{ partId: '1', blobId: 'blob-13', size: 256, type: 'text/calendar; method=COUNTER', name: 'counter.ics' }],
    })} />);
    await waitFor(() => expect(screen.getByText('Apply proposed changes')).toBeInTheDocument());
  });

  // A proposal for one occurrence of a recurring meeting names it by its
  // recurrence id; it went to the first event with the uid, any occurrence
  // in view.
  describe('a proposal for a recurring meeting', () => {
    const participants = {
      organizer: { '@type': 'Participant', email: 'user@example.com', roles: { owner: true }, participationStatus: 'accepted' },
      attendee: { '@type': 'Participant', email: 'alice@example.com', roles: { attendee: true }, participationStatus: 'accepted' },
    };
    // Two occurrences of a weekly meeting at 09:00 in Berlin, as the server expands them.
    const occurrence = (id: string, day: string) => ({
      id, uid: 'uid-7', title: 'Weekly', start: `2026-03-${day}T09:00:00`, duration: 'PT1H', timeZone: 'Europe/Berlin',
      recurrenceId: `2026-03-${day}T09:00:00`, recurrenceIdTimeZone: 'Europe/Berlin',
      recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'weekly' }], participants,
    });
    const counter = (extra: Record<string, unknown>) => ({
      uid: 'uid-7', title: 'Weekly', start: '2026-03-27T10:00:00', duration: 'PT1H', timeZone: 'Europe/Berlin', participants, ...extra,
    });
    const openCounter = async (id: string) => {
      render(<CalendarInvitationBanner email={makeEmail({ id, from: [{ email: 'alice@example.com' }], attachments: [{ partId: '1', blobId: `blob-${id}`, size: 256, type: 'text/calendar; method=COUNTER', name: 'counter.ics' }] })} />);
      await waitFor(() => expect(screen.getByText('Review proposal')).toBeInTheDocument());
    };

    beforeEach(() => {
      mocks.calendarState.updateEvent = vi.fn().mockResolvedValue(undefined);
      mocks.calendarState.events = [occurrence('occ-20', '20'), occurrence('occ-27', '27')];
    });

    it('applies a proposal for one occurrence to that occurrence', async () => {
      // Named in UTC: 08:00Z is 09:00 in Berlin in March.
      mocks.clientMock.parseCalendarEvents.mockResolvedValue([counter({ recurrenceId: '2026-03-27T08:00:00', recurrenceIdTimeZone: 'Etc/UTC' })]);

      await openCounter('email-7');
      fireEvent.click(screen.getByText('Apply proposed changes'));
      await waitFor(() => expect(mocks.calendarState.updateEvent).toHaveBeenCalledTimes(1));

      const [, id, patch] = mocks.calendarState.updateEvent.mock.calls[0];
      expect(id).toBe('occ-27');
      expect(patch).toMatchObject({ start: '2026-03-27T10:00:00' });
    });

    it('does not apply a proposal for the whole meeting to one of its occurrences', async () => {
      mocks.clientMock.parseCalendarEvents.mockResolvedValue([counter({})]);

      await openCounter('email-8');

      expect(screen.queryByText('Apply proposed changes')).toBeNull();
      expect(mocks.calendarState.updateEvent).not.toHaveBeenCalled();
    });
  });

  it('keeps the answers when an applied proposal does not change the time', async () => {
    mocks.calendarState.updateEvent = vi.fn().mockResolvedValue(undefined);
    const event = (room: string) => ({
      uid: 'uid-6', title: 'Sync', start: '2026-03-27T09:00:00Z', duration: 'PT1H',
      locations: { room: { '@type': 'Location', name: room } },
      participants: {
        organizer: { '@type': 'Participant', email: 'user@example.com', roles: { owner: true }, participationStatus: 'accepted' },
        attendee: { '@type': 'Participant', email: 'alice@example.com', roles: { attendee: true }, participationStatus: 'accepted' },
      },
    });
    mocks.calendarState.events = [{ id: 'event-6', ...event('Room A') }];
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([event('Room B')]);

    render(<CalendarInvitationBanner email={makeEmail({ id: 'email-6', from: [{ email: 'alice@example.com' }], attachments: [{ partId: '1', blobId: 'blob-6', size: 256, type: 'text/calendar; method=COUNTER', name: 'counter.ics' }] })} />);
    await waitFor(() => expect(screen.getByText('Proposed changes')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Apply proposed changes'));
    await waitFor(() => expect(mocks.calendarState.updateEvent).toHaveBeenCalledTimes(1));

    const [, , patch] = mocks.calendarState.updateEvent.mock.calls[0];
    expect(patch).toEqual({ locations: { room: { '@type': 'Location', name: 'Room B' } } });
  });

  // Stalwart 1.0 refuses an event with more participants than
  // maxParticipantsPerEvent; the banner says so instead of "could not
  // complete".
  describe('when Stalwart 1.0 refuses the participant count', () => {
    const LIMIT = jmapSetError('An event cannot have more than 20 participants.', {
      type: 'invalidProperties', properties: ['participants'],
    });
    const invitation = {
      uid: 'uid-9',
      title: 'All hands',
      start: '2026-03-28T10:00:00Z',
      participants: {
        attendee: {
          '@type': 'Participant', email: 'user@example.com', name: 'User',
          roles: { attendee: true }, participationStatus: 'needs-action',
        },
      },
    };

    it('says so when adding the invitation to the calendar', async () => {
      mocks.calendarState.importEvents.mockRejectedValue(LIMIT);
      mocks.clientMock.parseCalendarEvents.mockResolvedValue([invitation]);
      render(<CalendarInvitationBanner email={makeEmail({ id: 'email-9' })} />);
      await waitFor(() => expect(screen.getByRole('heading', { name: 'All hands' })).toBeInTheDocument());

      fireEvent.click(screen.getByText('Add to calendar'));

      await waitFor(() => {
        expect(screen.getByText('The server allows at most 20 participants per event.')).toBeInTheDocument();
      });
      expect(mocks.calendarState.importEvents).toHaveBeenCalledWith(
        expect.anything(), [expect.objectContaining({ uid: 'uid-9' })], 'cal-1', { throwIfNoneImported: true },
      );
    });

    it('says so when answering an invitation that is not in the calendar yet', async () => {
      mocks.calendarState.importEvents.mockRejectedValue(LIMIT);
      mocks.clientMock.parseCalendarEvents.mockResolvedValue([invitation]);
      render(<CalendarInvitationBanner email={makeEmail({ id: 'email-10' })} />);
      await waitFor(() => expect(screen.getByText('Accept')).toBeInTheDocument());

      fireEvent.click(screen.getByText('Accept'));

      await waitFor(() => {
        expect(screen.getByText('The server allows at most 20 participants per event.')).toBeInTheDocument();
      });
      // Asked to reject: it used to resolve to 0 and say nothing more.
      expect(mocks.calendarState.importEvents).toHaveBeenCalledWith(
        expect.anything(), [expect.objectContaining({ uid: 'uid-9' })], 'cal-1', { throwIfNoneImported: true },
      );
    });

    it('says so when applying a proposal', async () => {
      mocks.calendarState.updateEvent = vi.fn().mockRejectedValue(LIMIT);
      mocks.calendarState.events = [{
        id: 'event-11', uid: 'uid-11', title: 'Sync', start: '2026-03-27T09:00:00Z', duration: 'PT1H',
        participants: {
          organizer: { '@type': 'Participant', email: 'user@example.com', roles: { owner: true }, participationStatus: 'accepted' },
          attendee: { '@type': 'Participant', email: 'alice@example.com', roles: { attendee: true }, participationStatus: 'tentative' },
        },
      }];
      mocks.clientMock.parseCalendarEvents.mockResolvedValue([{
        uid: 'uid-11', title: 'Sync', start: '2026-03-27T10:00:00Z', duration: 'PT1H',
        participants: {
          organizer: { '@type': 'Participant', email: 'user@example.com', roles: { owner: true }, participationStatus: 'accepted' },
          attendee: { '@type': 'Participant', email: 'alice@example.com', roles: { attendee: true }, participationStatus: 'tentative' },
        },
      }]);
      render(<CalendarInvitationBanner email={makeEmail({
        id: 'email-11',
        from: [{ email: 'alice@example.com' }],
        attachments: [{ partId: '1', blobId: 'blob-11', size: 256, type: 'text/calendar; method=COUNTER', name: 'counter.ics' }],
      })} />);
      await waitFor(() => expect(screen.getByText('Apply proposed changes')).toBeInTheDocument());

      fireEvent.click(screen.getByText('Apply proposed changes'));

      await waitFor(() => {
        expect(screen.getByText('The server allows at most 20 participants per event.')).toBeInTheDocument();
      });
    });
  });
  describe('cancellations (#1425)', () => {
    const ORGANIZER = {
      '@type': 'Participant', email: 'boss@example.com', calendarAddress: 'mailto:boss@example.com',
      roles: { owner: true }, participationStatus: 'accepted',
    };
    const ME = {
      '@type': 'Participant', email: 'user@example.com', calendarAddress: 'mailto:user@example.com',
      roles: { attendee: true }, participationStatus: 'accepted',
    };
    const cancelEmail = (overrides: Partial<Email> = {}) => makeEmail({
      id: 'email-cancel',
      from: [{ email: 'boss@example.com', name: 'Boss' }],
      attachments: [{ partId: '1', blobId: 'blob-c', size: 256, type: 'text/calendar; method=CANCEL', name: 'cancel.ics' }],
      ...overrides,
    });
    const parsedCancel = (overrides: Record<string, unknown> = {}) => ({
      uid: 'uid-c', title: 'Planning', start: '2026-11-02T10:00:00', timeZone: 'Europe/Berlin', duration: 'PT1H',
      status: 'cancelled', sequence: 2, organizerCalendarAddress: 'mailto:boss@example.com',
      participants: { organizer: ORGANIZER, me: ME },
      ...overrides,
    });
    const storedEvent = (overrides: Record<string, unknown> = {}) => ({
      id: 'ev-c', uid: 'uid-c', title: 'Planning', start: '2026-11-02T10:00:00', timeZone: 'Europe/Berlin',
      duration: 'PT1H', sequence: 2, status: 'cancelled', recurrenceId: null, recurrenceRules: null,
      recurrenceOverrides: null, participants: { organizer: ORGANIZER, me: ME },
      ...overrides,
    });

    it('removes the cancelled meeting from the calendar without telling anyone', async () => {
      mocks.clientMock.parseCalendarEvents.mockResolvedValue([parsedCancel()]);
      mocks.clientMock.queryCalendarEvents.mockResolvedValue([storedEvent()]);
      mocks.calendarState.events = [storedEvent()];
      mocks.calendarState.deleteEvent.mockResolvedValue(true);

      render(<CalendarInvitationBanner email={cancelEmail()} />);
      fireEvent.click(await screen.findByText('remove_from_calendar'));

      await waitFor(() => expect(screen.getByText('removed_from_calendar')).toBeInTheDocument());
      expect(mocks.clientMock.queryCalendarEvents).toHaveBeenCalledWith({ uid: 'uid-c' });
      expect(mocks.calendarState.deleteEvent).toHaveBeenCalledWith(mocks.clientMock, 'ev-c', false);
      expect(mocks.calendarState.events).toEqual([]);
      expect(screen.queryByText('remove_from_calendar')).not.toBeInTheDocument();
    });

    it('takes only the cancelled occurrence out of a series', async () => {
      const series = storedEvent({ recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'weekly' }], status: 'confirmed' });
      mocks.clientMock.parseCalendarEvents.mockResolvedValue([parsedCancel({
        start: '2026-11-09T10:00:00', recurrenceId: '2026-11-09T10:00:00', recurrenceIdTimeZone: 'Europe/Berlin',
      })]);
      mocks.clientMock.queryCalendarEvents.mockResolvedValue([series]);
      mocks.calendarState.events = [series];
      mocks.calendarState.updateEvent.mockResolvedValue(true);

      render(<CalendarInvitationBanner email={cancelEmail()} />);
      fireEvent.click(await screen.findByText('remove_from_calendar'));

      await waitFor(() => expect(screen.getByText('removed_from_calendar')).toBeInTheDocument());
      expect(mocks.calendarState.updateEvent).toHaveBeenCalledWith(
        mocks.clientMock, 'ev-c', { recurrenceOverrides: { '2026-11-09T10:00:00': { excluded: true } } }, false,
      );
      expect(mocks.calendarState.deleteEvent).not.toHaveBeenCalled();
    });

    it('does not offer to remove a meeting the calendar holds a newer version of', async () => {
      mocks.clientMock.parseCalendarEvents.mockResolvedValue([parsedCancel({ sequence: 1 })]);
      mocks.clientMock.queryCalendarEvents.mockResolvedValue([storedEvent({ sequence: 3, status: 'confirmed' })]);

      render(<CalendarInvitationBanner email={cancelEmail()} />);

      expect(await screen.findByText('cancel_outdated')).toBeInTheDocument();
      expect(screen.queryByText('remove_from_calendar')).not.toBeInTheDocument();
    });

    it('does not offer it for an unverified cancellation from someone other than the organizer', async () => {
      mocks.clientMock.parseCalendarEvents.mockResolvedValue([parsedCancel()]);
      mocks.clientMock.queryCalendarEvents.mockResolvedValue([storedEvent()]);

      render(<CalendarInvitationBanner email={cancelEmail({ from: [{ email: 'mallory@evil.example', name: 'Mallory' }] })} />);

      await screen.findByText(/could not be verified/);
      await waitFor(() => expect(mocks.clientMock.queryCalendarEvents).toHaveBeenCalledWith({ uid: 'uid-c' }));
      expect(screen.queryByText('remove_from_calendar')).not.toBeInTheDocument();
    });

    it('does not offer it when the meeting is not in the calendar', async () => {
      mocks.clientMock.parseCalendarEvents.mockResolvedValue([parsedCancel()]);
      mocks.clientMock.queryCalendarEvents.mockResolvedValue([]);

      render(<CalendarInvitationBanner email={cancelEmail()} />);

      await screen.findByRole('heading', { name: 'Planning' });
      await waitFor(() => expect(mocks.clientMock.queryCalendarEvents).toHaveBeenCalledWith({ uid: 'uid-c' }));
      expect(screen.queryByText('remove_from_calendar')).not.toBeInTheDocument();
      expect(screen.queryByText('cancel_not_organizer')).not.toBeInTheDocument();
    });

    // A cancellation removes a meeting with one click. The organizer named
    // inside its calendar data is the sender's own text, so the organizer of
    // the stored meeting has to be the sender, however well the sender's own
    // domain authenticates.
    describe('from someone other than the organizer', () => {
      /** What the server reports for a sender whose own domain is set up properly. */
      const passesFor = (domain: string) => ({
        spf: { result: 'pass', domain },
        dkim: { result: 'pass', domain },
        dmarc: { result: 'pass', domain, policy: 'reject' },
      }) as Email['authenticationResults'];

      /** Lets the removal plan arrive before looking for the button. */
      async function planned() {
        await screen.findByRole('heading', { name: 'Planning' });
        await waitFor(() => expect(mocks.clientMock.queryCalendarEvents).toHaveBeenCalledWith({ uid: 'uid-c' }));
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
      }

      it("offers the removal for the organizer's own, authenticated cancellation", async () => {
        mocks.clientMock.parseCalendarEvents.mockResolvedValue([parsedCancel()]);
        mocks.clientMock.queryCalendarEvents.mockResolvedValue([storedEvent()]);

        render(<CalendarInvitationBanner email={cancelEmail({ authenticationResults: passesFor('example.com'), authenticationResultsOnReceipt: true })} />);

        expect(await screen.findByText('remove_from_calendar')).toBeInTheDocument();
        expect(screen.queryByText('cancel_not_organizer')).not.toBeInTheDocument();
      });

      it('does not offer it to an outside sender who passes authentication for a domain of their own', async () => {
        mocks.clientMock.parseCalendarEvents.mockResolvedValue([parsedCancel()]);
        mocks.clientMock.queryCalendarEvents.mockResolvedValue([storedEvent()]);
        mocks.calendarState.events = [storedEvent()];

        render(<CalendarInvitationBanner email={cancelEmail({
          from: [{ email: 'mallory@evil.example', name: 'Sender' }],
          authenticationResults: passesFor('evil.example'),
          authenticationResultsOnReceipt: true,
        })} />);

        await planned();
        expect(screen.queryByText('remove_from_calendar')).not.toBeInTheDocument();
        expect(screen.getByText('cancel_not_organizer')).toBeInTheDocument();
        expect(mocks.calendarState.deleteEvent).not.toHaveBeenCalled();
      });

      it('does not offer it to an attendee who names themselves the organizer of the cancellation', async () => {
        const carol = {
          '@type': 'Participant', email: 'carol@example.com', calendarAddress: 'mailto:carol@example.com',
          roles: { attendee: true }, participationStatus: 'accepted',
        };
        mocks.clientMock.parseCalendarEvents.mockResolvedValue([parsedCancel({
          organizerCalendarAddress: 'mailto:carol@example.com',
          participants: { organizer: { ...carol, roles: { owner: true } }, me: ME },
        })]);
        mocks.clientMock.queryCalendarEvents.mockResolvedValue([storedEvent({ participants: { organizer: ORGANIZER, me: ME, carol } })]);

        render(<CalendarInvitationBanner email={cancelEmail({ from: [{ email: 'carol@example.com', name: 'Carol' }] })} />);

        await planned();
        expect(screen.queryByText('remove_from_calendar')).not.toBeInTheDocument();
        expect(screen.getByText('cancel_not_organizer')).toBeInTheDocument();
      });

      it("matches the organizer's address in another letter case and with a mailto: prefix", async () => {
        mocks.clientMock.parseCalendarEvents.mockResolvedValue([parsedCancel()]);
        mocks.clientMock.queryCalendarEvents.mockResolvedValue([storedEvent({
          organizerCalendarAddress: 'mailto:BOSS@example.com',
          participants: { organizer: { ...ORGANIZER, email: undefined, calendarAddress: 'MAILTO:Boss@Example.com' }, me: ME },
        })]);

        render(<CalendarInvitationBanner email={cancelEmail({ from: [{ email: 'Boss@Example.COM', name: 'Boss' }] })} />);

        expect(await screen.findByText('remove_from_calendar')).toBeInTheDocument();
      });

      it("does not offer it for the organizer's address when the results header was not written on receipt", async () => {
        mocks.clientMock.parseCalendarEvents.mockResolvedValue([parsedCancel()]);
        mocks.clientMock.queryCalendarEvents.mockResolvedValue([storedEvent()]);

        render(<CalendarInvitationBanner email={cancelEmail({
          authenticationResults: passesFor('example.com'),
          authenticationResultsOnReceipt: false,
        })} />);

        await planned();
        expect(screen.queryByText('remove_from_calendar')).not.toBeInTheDocument();
        expect(screen.getByText('cancel_unverified')).toBeInTheDocument();
      });
    });
  });

  // pim-p3-17: "Organized by Ben Second" and two lines down "Sent by Ben Second."
  it('names the organizer once, without "Sent by" the same person', async () => {
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([
      {
        uid: 'uid-sent-by',
        title: 'Planning',
        start: '2026-03-25T11:00:00Z',
        organizerCalendarAddress: 'mailto:ben@example.org',
        participants: {
          ben: { '@type': 'Participant', email: 'ben@example.org', name: 'Ben Second', roles: { owner: true }, participationStatus: 'accepted' },
          me: { '@type': 'Participant', email: 'user@example.com', name: 'User', roles: { attendee: true }, participationStatus: 'needs-action' },
        },
      },
    ]);
    render(<CalendarInvitationBanner email={makeEmail({ id: 'email-sent-by' })} />);
    await waitFor(() => expect(screen.getByText('Planning')).toBeInTheDocument());
    expect(screen.getAllByText(/Ben Second/).length).toBeGreaterThan(0);
    expect(screen.queryByText('Sent by Ben Second.')).toBeNull();
  });

  // #1797: the meeting goes on to someone else as it came.
  describe('forwarding', () => {
    const invite = {
      uid: 'uid-fwd', title: 'Site visit', start: '2026-12-01T10:00:00Z', duration: 'PT1H',
      organizerCalendarAddress: 'mailto:boss@example.com',
      participants: {
        o: { '@type': 'Participant', calendarAddress: 'mailto:boss@example.com', roles: { owner: true } },
        u: { '@type': 'Participant', calendarAddress: 'mailto:user@example.com', roles: { attendee: true }, participationStatus: 'needs-action' },
      },
    };

    it('offers Forward on an invitation and starts the forward of the message', async () => {
      mocks.clientMock.parseCalendarEvents.mockResolvedValue([invite]);
      const onForward = vi.fn();
      render(<CalendarInvitationBanner email={makeEmail({ id: 'email-fwd', from: [{ email: 'boss@example.com' }] })} onForward={onForward} />);
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Site visit' })).toBeInTheDocument());
      fireEvent.click(screen.getByTestId('invitation-forward'));
      expect(onForward).toHaveBeenCalledTimes(1);
    });

    it('has no Forward without a way to forward, or on a cancellation', async () => {
      mocks.clientMock.parseCalendarEvents.mockResolvedValue([invite]);
      const { unmount } = render(<CalendarInvitationBanner email={makeEmail({ id: 'email-fwd-2', from: [{ email: 'boss@example.com' }] })} />);
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Site visit' })).toBeInTheDocument());
      expect(screen.queryByTestId('invitation-forward')).toBeNull();
      unmount();

      mocks.clientMock.parseCalendarEvents.mockResolvedValue([{ ...invite, status: 'cancelled' }]);
      render(<CalendarInvitationBanner
        email={makeEmail({
          id: 'email-fwd-3', from: [{ email: 'boss@example.com' }],
          attachments: [{ partId: '1', blobId: 'blob-c', size: 256, type: 'text/calendar; method=CANCEL', name: 'cancel.ics' }],
        })}
        onForward={vi.fn()}
      />);
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Site visit' })).toBeInTheDocument());
      expect(screen.queryByTestId('invitation-forward')).toBeNull();
    });

    // The person it was forwarded to answered; Stalwart leaves the meeting as
    // it is, and the organiser decides (RFC 5546 3.2.2.6).
    const stored = {
      id: 'ev-fwd', uid: 'uid-fwd', title: 'Site visit', start: '2026-12-01T10:00:00Z', duration: 'PT1H',
      calendarIds: { 'cal-1': true },
      organizerCalendarAddress: 'mailto:user@example.com',
      participants: {
        o: { '@type': 'Participant', calendarAddress: 'mailto:user@example.com', roles: { owner: true, attendee: true }, participationStatus: 'accepted' },
        b: { '@type': 'Participant', calendarAddress: 'mailto:bob@example.com', roles: { attendee: true }, participationStatus: 'needs-action' },
      },
    };
    const replyFrom = (who: string, status: string) => ({
      uid: 'uid-fwd', title: 'Site visit', start: '2026-12-01T10:00:00Z', duration: 'PT1H',
      organizerCalendarAddress: 'mailto:user@example.com',
      participants: {
        o: { '@type': 'Participant', calendarAddress: 'mailto:user@example.com', roles: { owner: true } },
        r: { '@type': 'Participant', name: 'Carol', calendarAddress: `mailto:${who}`, roles: { attendee: true }, participationStatus: status },
      },
    });
    const replyEmail = (id: string, from: string) => makeEmail({
      id, from: [{ email: from }],
      attachments: [{ partId: '1', blobId: `blob-${id}`, size: 256, type: 'text/calendar; method=REPLY', name: 'reply.ics' }],
    });

    it('lets the organiser add someone who answered a forwarded invitation', async () => {
      mocks.calendarState.events = [stored];
      mocks.calendarState.updateEvent.mockResolvedValue(true);
      mocks.clientMock.parseCalendarEvents.mockResolvedValue([replyFrom('carol@example.com', 'accepted')]);
      render(<CalendarInvitationBanner email={replyEmail('email-r1', 'carol@example.com')} />);

      await waitFor(() => expect(screen.getByTestId('invitation-add-replier')).toBeInTheDocument());
      expect(screen.getByTestId('invitation-replier-not-invited')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('invitation-add-replier'));

      await waitFor(() => expect(mocks.calendarState.updateEvent).toHaveBeenCalledWith(mocks.clientMock, 'ev-fwd', {
        participants: expect.objectContaining({
          o: stored.participants.o,
          b: stored.participants.b,
          joined: expect.objectContaining({ calendarAddress: 'mailto:carol@example.com', name: 'Carol', participationStatus: 'accepted' }),
        }),
      }, true));
      await waitFor(() => expect(screen.queryByTestId('invitation-add-replier')).toBeNull());
    });

    it('offers nothing for an invited attendee, a "no" or an answer someone else sent', async () => {
      mocks.calendarState.events = [stored];
      mocks.clientMock.parseCalendarEvents.mockResolvedValue([replyFrom('bob@example.com', 'accepted')]);
      const first = render(<CalendarInvitationBanner email={replyEmail('email-r2', 'bob@example.com')} />);
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Site visit' })).toBeInTheDocument());
      expect(screen.queryByTestId('invitation-add-replier')).toBeNull();
      first.unmount();

      mocks.clientMock.parseCalendarEvents.mockResolvedValue([replyFrom('carol@example.com', 'declined')]);
      const second = render(<CalendarInvitationBanner email={replyEmail('email-r3', 'carol@example.com')} />);
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Site visit' })).toBeInTheDocument());
      expect(screen.queryByTestId('invitation-add-replier')).toBeNull();
      second.unmount();

      mocks.clientMock.parseCalendarEvents.mockResolvedValue([replyFrom('carol@example.com', 'accepted')]);
      render(<CalendarInvitationBanner email={replyEmail('email-r4', 'mallory@evil.example')} />);
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Site visit' })).toBeInTheDocument());
      expect(screen.queryByTestId('invitation-add-replier')).toBeNull();
    });
  });
});
