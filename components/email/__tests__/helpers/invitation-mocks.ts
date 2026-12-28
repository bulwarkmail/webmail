import { vi } from 'vitest';
import type { Email, GuestAnswerReport } from '@/lib/jmap/types';

/** The logins, stores and router around the invitation banner, for `vi.hoisted`. */
export function invitationMocks() {
  const pushMock = vi.fn();
  const clientMock = {
    parseCalendarEvents: vi.fn(),
    // A server that takes newer versions over on request lists it (Legacy Proxy); Stalwart doesn't.
    hasCapability: vi.fn((_capability: string) => false),
    // Stalwart lists its own capability with the account.
    hasAccountCapability: vi.fn((capability: string) => capability === 'urn:stalwart:jmap'),
    takeOverGuestAnswer: vi.fn(async (_blobId: string, _options?: { onlyCheck?: boolean }): Promise<GuestAnswerReport | null> => null),
    takeOverInvitation: vi.fn(async (_blobId: string, _options?: { onlyCheck?: boolean; addDays?: boolean }): Promise<string | null> => null),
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

  const settingsState: { calendarInvitationParsingEnabled: boolean; timeZone?: string } = { calendarInvitationParsingEnabled: true };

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

  return {
    pushMock,
    clientMock,
    sourceClientMock,
    authState,
    emailState,
    settingsState,
    calendarState,
    useCalendarStoreMock,
  };
}

/** next-intl with the banner's English texts, plus `own`. */
export function invitationTexts(own: Record<string, string> = {}) {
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
    apply_proposal: 'Apply proposed changes',
    review_proposal: 'Review proposal',
    review_request: 'Review request',
    view_in_calendar: 'View in calendar',
    update_event: 'Update event',
    'notifications.event_updated': 'Event updated',
    organizer_role: 'You organize this event',
    accept: 'Accept',
    maybe: 'Maybe',
    decline: 'Decline',
    select_calendar: 'Select calendar',
    participant_limit: 'The server allows at most {max} participants per event.',
    answered_accepted: 'You accepted on {date}.',
    ...own,
  };
  const t = (key: string, values?: Record<string, string>) => {
    let message = strings[key] ?? key;
    if (values) {
      for (const [name, value] of Object.entries(values)) {
        message = message.replace(`{${name}}`, String(value));
      }
    }
    return message;
  };
  return { useTranslations: () => t, useLocale: () => 'en-US' };
}

/** A message with an invite.ics that asks for an answer, handed in on the reader's own server. */
export function makeEmail(overrides: Partial<Email> = {}): Email {
  return {
    id: 'email-1',
    threadId: 'thread-1',
    mailboxIds: { inbox: true },
    keywords: {},
    size: 512,
    receivedAt: '2026-03-16T10:00:00Z',
    headers: { 'Delivered-To': ' user@example.com' },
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
