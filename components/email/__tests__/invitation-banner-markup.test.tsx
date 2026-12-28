import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CalendarInvitationBanner } from '../calendar-invitation-banner';
import { makeEmail } from './helpers/invitation-mocks';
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

const mocks = await vi.hoisted(async () => (await import('./helpers/invitation-mocks')).invitationMocks());

vi.mock('next-intl', async () => (await import('./helpers/invitation-mocks')).invitationTexts());

vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: mocks.pushMock }),
}));

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector: (state: typeof mocks.authState) => unknown) => selector(mocks.authState),
}));

vi.mock('@/components/email/external-sender-chip', () => ({ useInternalMailDomains: () => [] }));

vi.mock('@/stores/email-store', () => ({
  useEmailStore: (selector: (state: typeof mocks.emailState) => unknown) => selector(mocks.emailState),
}));

vi.mock('@/stores/settings-store', () => ({
  useSettingsStore: (selector: (state: typeof mocks.settingsState) => unknown) => selector(mocks.settingsState),
}));

vi.mock('@/stores/calendar-store', () => ({
  useCalendarStore: mocks.useCalendarStoreMock,
}));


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
