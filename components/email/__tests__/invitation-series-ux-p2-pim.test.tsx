import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CalendarInvitationBanner } from '../calendar-invitation-banner';
import { makeEmail } from './helpers/invitation-mocks';

const mocks = await vi.hoisted(async () => (await import('./helpers/invitation-mocks')).invitationMocks());

vi.mock('next-intl', async () => (await import('./helpers/invitation-mocks')).invitationTexts({
  answered_declined: 'You declined on {date}.',
  response_declined: 'Declined',
  request_info: 'Respond to let the organizer know.',
  repeats: 'Repeats: {rule}',
  declined_dates: 'You declined {dates}.',
  declined_many: 'You declined {count} meetings of this series.',
  answers_series: 'Your answer is for every meeting in the series.',
  'recurrence.weekly': 'Weekly',
  'recurrence.on_days': 'on {days}',
}));

vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: mocks.pushMock }),
}));

// The organisation's domains come from the policy and the auth store's state.
vi.mock('@/components/email/external-sender-chip', () => ({ useInternalMailDomains: () => [] }));
vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector: (state: typeof mocks.authState) => unknown) => selector(mocks.authState),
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

// pim-p2-8 (and pim-23): a weekly invitation where one week was declined said
// "Your response: Declined. You declined on Wed, Nov 4." while the calendar
// showed the following weeks unanswered, and nothing said it repeats. The
// card now reads the series as stored: its own answer, the declined weeks by
// date, that it repeats, and that the buttons answer every week.

const me = { '@type': 'Participant', email: 'user@example.com', name: 'User', roles: { attendee: true }, participationStatus: 'needs-action' };
const ben = { '@type': 'Participant', email: 'ben@example.com', name: 'Ben', roles: { owner: true, attendee: true }, participationStatus: 'accepted' };
const rule = { '@type': 'RecurrenceRule', frequency: 'weekly', byDay: [{ '@type': 'NDay', day: 'tu' }] };
const invitation = {
  uid: 'weekly-1', title: 'Weekly sync with Ben', start: '2026-11-03T16:00:00', duration: 'PT30M', timeZone: 'Europe/Berlin',
  recurrenceRules: [rule], participants: { me, ben },
};
// The series as Stalwart 1.0 stores it: Nov 3 declined on its own, as a pointer patch.
const master = {
  id: 'series-1', uid: 'weekly-1', title: 'Weekly sync with Ben', start: '2026-11-03T16:00:00', duration: 'PT30M',
  timeZone: 'Europe/Berlin', recurrenceRules: [rule], participants: { me, ben },
  recurrenceOverrides: { '2026-11-03T16:00:00': { 'participants/me/participationStatus': 'declined' } },
};
// What the grid holds: the expanded occurrences, the declined one first.
const nov3 = {
  ...master, id: 'occ-nov3', recurrenceId: '2026-11-03T16:00:00', recurrenceOverrides: null,
  participants: { me: { ...me, participationStatus: 'declined' }, ben }, updated: '2026-11-04T09:00:00Z',
};
const nov10 = { ...master, id: 'occ-nov10', recurrenceId: '2026-11-10T16:00:00', start: '2026-11-10T16:00:00', recurrenceOverrides: null };

describe('an invitation to a series', () => {
  beforeEach(() => {
    mocks.settingsState.calendarInvitationParsingEnabled = true;
    mocks.clientMock.parseCalendarEvents.mockReset();
    mocks.clientMock.queryCalendarEvents.mockReset();
    mocks.calendarState.rsvpEvent.mockReset();
    mocks.calendarState.events = [nov3, nov10] as never;
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([invitation]);
    mocks.clientMock.queryCalendarEvents.mockImplementation(async () => [master]);
    mocks.authState.identities = [{ email: 'user@example.com' }];
  });

  it("shows the series' own answer and the declined week by its date", async () => {
    render(<CalendarInvitationBanner email={makeEmail()} />);
    expect(await screen.findByText('You declined Nov 3.')).toBeInTheDocument();
    expect(screen.queryByText('Your response: Declined')).not.toBeInTheDocument();
    expect(screen.queryByText(/^You declined on/)).not.toBeInTheDocument();
    expect(screen.getByText('Your response: Needs response')).toBeInTheDocument();
    expect(mocks.clientMock.queryCalendarEvents).toHaveBeenCalledWith({ uid: 'weekly-1' });
  });

  it('says that it repeats, and that an answer is for every week', async () => {
    render(<CalendarInvitationBanner email={makeEmail()} />);
    expect(await screen.findByTestId('invitation-repeats')).toHaveTextContent('Repeats: Weekly on Tue');
    expect(await screen.findByText('Your answer is for every meeting in the series.')).toBeInTheDocument();
  });

  it('answers the series, not the week the calendar held first', async () => {
    mocks.calendarState.rsvpEvent.mockResolvedValue(true);
    render(<CalendarInvitationBanner email={makeEmail()} />);
    await screen.findByText('You declined Nov 3.');
    fireEvent.click(screen.getByText('Accept'));
    await waitFor(() => expect(mocks.calendarState.rsvpEvent).toHaveBeenCalled());
    expect(mocks.calendarState.rsvpEvent.mock.calls[0][1]).toBe('series-1');
    expect(mocks.calendarState.rsvpEvent.mock.calls[0][3]).toBe('accepted');
  });

  it('leaves a one-off invitation as it was', async () => {
    mocks.clientMock.parseCalendarEvents.mockResolvedValue([{ ...invitation, uid: 'once', recurrenceRules: null }]);
    render(<CalendarInvitationBanner email={makeEmail()} />);
    await screen.findByText('Weekly sync with Ben');
    expect(screen.queryByTestId('invitation-repeats')).not.toBeInTheDocument();
    expect(screen.queryByTestId('invitation-answers-series')).not.toBeInTheDocument();
  });
});
