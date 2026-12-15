import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CalendarInvitationBanner } from '../calendar-invitation-banner';
import type { Email } from '@/lib/jmap/types';

// Dates in the markup are formatted in the machine's zone and, for "today"
// or "this week", against the clock: both pinned to what the snapshots were
// recorded with, so they hold on every machine (CI runs in UTC).
const savedZone = vi.hoisted(() => {
  const zone = process.env.TZ;
  process.env.TZ = 'Europe/Berlin';
  return zone;
});
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-14T10:00:00Z') }); });
afterAll(() => {
  vi.useRealTimers();
  if (savedZone === undefined) delete process.env.TZ;
  else process.env.TZ = savedZone;
});

// The invitation banner's markup in the states it draws: asked to answer,
// answered and in the calendar, a reply, a proposal to an organizer, a
// cancellation, a message of another login, collapsed, the calendar picker,
// and a file that can't be read. Pinned so it stays as it is when the code
// that draws it moves.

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


/** The markup without the icons' paths. */
function markup(root: Element | null): string {
  if (!root) return '(none)';
  const copy = root.cloneNode(true) as Element;
  copy.querySelectorAll('svg').forEach((svg) => { svg.replaceChildren(); [...svg.attributes].forEach((a) => { if (a.name !== 'class') svg.removeAttribute(a.name); }); });
  return copy.outerHTML;
}

const ORGANIZER = { '@type': 'Participant', email: 'boss@example.com', name: 'Boss', roles: { owner: true }, participationStatus: 'accepted' };
const me = (status: string, extra: Record<string, unknown> = {}) => ({ '@type': 'Participant', email: 'user@example.com', roles: { attendee: true }, participationStatus: status, ...extra });
const invite = (extra: Record<string, unknown> = {}) => ({
  uid: 'uid-1', title: 'Planning', start: '2026-03-22T14:00:00Z', duration: 'PT1H', timeZone: 'Etc/UTC',
  locations: { room: { '@type': 'Location', name: 'Room A' } },
  participants: { organizer: ORGANIZER, me: me('needs-action') },
  ...extra,
});
const mail = (method: string, extra: Partial<Email> = {}) => makeEmail({
  from: [{ email: 'boss@example.com', name: 'Boss' }],
  attachments: [{ partId: '1', blobId: 'blob-1', size: 256, type: `text/calendar; method=${method}`, name: 'invite.ics' }],
  ...extra,
});

async function shown(email: Email) {
  const { container } = render(<CalendarInvitationBanner email={email} onForward={() => {}} />);
  await waitFor(() => expect(container.textContent).not.toContain('Loading event details'));
  await new Promise((r) => setTimeout(r, 10));
  return container;
}

describe('invitation banner markup', () => {
  beforeEach(() => {
    mocks.settingsState.calendarInvitationParsingEnabled = true;
    mocks.clientMock.parseCalendarEvents.mockReset();
    mocks.clientMock.queryCalendarEvents.mockReset();
    mocks.clientMock.queryCalendarEvents.mockResolvedValue([]);
    mocks.calendarState.events = [];
    mocks.calendarState.calendars = [{ id: 'cal-1', name: 'Primary', color: '#2563eb', isDefault: true }];
    mocks.authState.identities = [{ email: 'user@example.com' }];
    mocks.emailState.viewingAccountId = null;
  });

  it('asks an attendee to answer', async () => {
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([invite()]);
    expect(markup((await shown(mail('REQUEST'))).firstElementChild)).toMatchSnapshot();
  });

  it('says an answered invitation is in the calendar', async () => {
    const stored = { id: 'ev-1', ...invite({ participants: { organizer: ORGANIZER, me: me('accepted') } }), updated: '2026-03-20T08:00:00Z' };
    mocks.calendarState.events = [stored];
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([invite({ sequence: 2 })]);
    expect(markup((await shown(mail('REQUEST'))).firstElementChild)).toMatchSnapshot();
  });

  it('shows a reply', async () => {
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([invite({
      participants: { organizer: { ...ORGANIZER, email: 'user@example.com' }, alice: { '@type': 'Participant', email: 'alice@example.com', roles: { attendee: true }, participationStatus: 'accepted', participationComment: 'See you' } },
    })]);
    expect(markup((await shown(mail('REPLY', { from: [{ email: 'alice@example.com' }] }))).firstElementChild)).toMatchSnapshot();
  });

  it('shows a proposal to its organizer', async () => {
    const organizerMe = { ...ORGANIZER, email: 'user@example.com' };
    const alice = { '@type': 'Participant', email: 'alice@example.com', roles: { attendee: true }, participationStatus: 'tentative' };
    mocks.calendarState.events = [{ id: 'ev-1', ...invite({ participants: { organizer: organizerMe, alice } }) }];
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([invite({ start: '2026-03-22T15:00:00Z', participants: { organizer: organizerMe, alice } })]);
    expect(markup((await shown(mail('COUNTER', { from: [{ email: 'alice@example.com' }] }))).firstElementChild)).toMatchSnapshot();
  });

  it('shows a cancellation', async () => {
    const cancelled = invite({ status: 'cancelled', sequence: 3, participants: { organizer: ORGANIZER, me: me('accepted') } });
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([cancelled]);
    mocks.clientMock.queryCalendarEvents.mockResolvedValue([{ id: 'ev-1', ...cancelled, status: 'confirmed', recurrenceId: null, recurrenceRules: null }]);
    mocks.calendarState.events = [{ id: 'ev-1', ...cancelled }];
    const container = await shown(mail('CANCEL'));
    // The stored events the removal would take are looked up after the parse.
    await screen.findByText('remove_from_calendar');
    expect(markup(container.firstElementChild)).toMatchSnapshot();
  });

  it('shows an invitation of another login', async () => {
    mocks.sourceClientMock.parseCalendarEvents.mockResolvedValue([invite()]);
    expect(markup((await shown(mail('REQUEST', { sourceClientAccountId: 'login-b', sourceAccountId: 'jmap-b' }))).firstElementChild)).toMatchSnapshot();
  });

  it('folds and offers the calendars to add it to', async () => {
    mocks.calendarState.calendars = [
      { id: 'cal-1', name: 'Primary', color: '#2563eb', isDefault: true },
      { id: 'cal-2', name: 'Team', color: '#16a34a', isDefault: false },
    ];
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([invite({ participants: { organizer: ORGANIZER } })]);
    const container = await shown(mail('PUBLISH'));
    fireEvent.click(screen.getByText('Add to calendar'));
    expect(markup(container.firstElementChild)).toMatchSnapshot();
    expect(markup(document.body.lastElementChild)).toMatchSnapshot();
    fireEvent.click(screen.getByText('collapse'));
    expect(markup(container.firstElementChild)).toMatchSnapshot();
  });

  // Folded, the row read only "Planning expand": what kind of message it is
  // had moved into the row's aria-label. And the answer buttons sat to the
  // right of the details on a wide reader instead of under them.
  it('says what it is, folded too, and keeps its buttons under the details', async () => {
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([invite()]);
    const container = await shown(mail('REQUEST'));
    const accept = await screen.findByText('Accept');
    const details = screen.getByTestId('invitation-when');
    const column = details.closest('.space-y-2') as HTMLElement;
    expect(column.contains(accept)).toBe(true);
    expect(details.compareDocumentPosition(accept) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByText('collapse'));
    const row = container.querySelector('[role="button"]') as HTMLElement;
    expect(row.textContent).toContain('Calendar Invitation');
    expect(row.textContent).toContain('Planning');
    expect(row.getAttribute('aria-label')).toBe('Calendar Invitation: Planning');
  });

  it('says when the file cannot be read', async () => {
    mocks.clientMock.parseCalendarEvents.mockRejectedValue(new Error('not a calendar'));
    expect(markup((await shown(mail('REQUEST'))).firstElementChild)).toMatchSnapshot();
  });

  it('shows that it is loading', () => {
    mocks.clientMock.parseCalendarEvents.mockReturnValue(new Promise(() => {}));
    const { container } = render(<CalendarInvitationBanner email={mail('REQUEST')} />);
    expect(markup(container.firstElementChild)).toMatchSnapshot();
  });
});
