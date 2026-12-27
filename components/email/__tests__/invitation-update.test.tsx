import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CalendarInvitationBanner } from '../calendar-invitation-banner';
import { makeEmail } from './helpers/invitation-mocks';
import { INVITATION_UPDATES_CAPABILITY } from '@/lib/jmap/core/protocol';
import type { Email } from '@/lib/jmap/types';

// The organizer's newer version of an invitation whose older version is in the
// calendar, on a server that takes it over on request.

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

const ORGANIZER = { '@type': 'Participant', email: 'boss@example.com', name: 'Boss', roles: { owner: true }, participationStatus: 'accepted' };
const me = (status: string) => ({ '@type': 'Participant', email: 'user@example.com', roles: { attendee: true }, participationStatus: status });
const version = (sequence: number, start: string, status: string, extra: Record<string, unknown> = {}) => ({
  uid: 'uid-1', title: 'Planning', start, duration: 'PT1H', timeZone: 'Etc/UTC', sequence,
  organizerCalendarAddress: 'mailto:boss@example.com',
  participants: { organizer: ORGANIZER, me: me(status) }, ...extra,
});
const OLD = { id: 'ev-1', ...version(0, '2027-03-22T14:00:00', 'accepted'), locations: { a: { '@type': 'Location', name: 'Room A' } } };
const NEW = version(1, '2027-03-23T09:00:00', 'needs-action');
const TAKEN = { id: 'ev-1', ...NEW };
const mail = (extra: Partial<Email> = {}) => makeEmail({ from: [{ email: 'boss@example.com', name: 'Boss' }], ...extra });
/** From another server that wrote no results: nothing confirms the sender. */
const UNCONFIRMED = { headers: { Received: ' from host.example (host.example [192.0.2.20]) by mail.example.com (Postfix) with ESMTPS id 4X; Tue, 17 Feb 2026 10:00:00 +0000' } };

const { clientMock: client, calendarState: calendar } = mocks;
/** A server on which the mail is `check` to the stored event until it was taken over. */
function server(check: string, listed = true) {
  let taken = false;
  client.hasCapability.mockImplementation((capability) => listed && capability === INVITATION_UPDATES_CAPABILITY);
  client.takeOverInvitation.mockReset().mockImplementation(async (_blobId, options) => {
    if (options?.onlyCheck) return taken ? 'current' : check;
    // Other days stay in the way until the mail's may go next to them.
    if (check === 'otherDays' && !options?.addDays) return check;
    taken = true;
    return 'updated';
  });
  client.queryCalendarEvents.mockImplementation(async () => [taken ? TAKEN : OLD]);
}
const takenOver = () => client.takeOverInvitation.mock.calls.filter(([, options]) => !options?.onlyCheck).length;
async function shown(email = mail()) {
  render(<CalendarInvitationBanner email={email} />);
  await screen.findByRole('heading', { name: 'Planning' });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}

beforeEach(() => {
  client.parseCalendarEvents.mockReset().mockResolvedValue([NEW]);
  calendar.events = [OLD];
  calendar.rsvpEvent.mockReset().mockResolvedValue(true);
  calendar.importEvents.mockReset();
  calendar.updateEvent.mockReset();
});

describe('an invitation that is newer than the event in the calendar', () => {
  it('changes nothing when the message is only opened', async () => {
    server('newer');
    await shown();
    expect(client.takeOverInvitation.mock.calls).toEqual([['blob-1', { onlyCheck: true }]]);
    for (const write of [calendar.importEvents, calendar.updateEvent, calendar.rsvpEvent, calendar.deleteEvent]) expect(write).not.toHaveBeenCalled();
    expect(calendar.events).toEqual([OLD]);
  });

  it('offers to update the event and shows what changes', async () => {
    server('newer');
    await shown();
    expect(screen.getByRole('button', { name: 'Update event' })).toBeInTheDocument();
    expect(screen.queryByText('Already in your calendar')).toBeNull();
    // The new time, and the place that is gone.
    expect(screen.getByText('Time:', { exact: false }).parentElement).toHaveTextContent('→');
    expect(screen.getByText('Location:', { exact: false }).parentElement).toHaveTextContent('Room A → None');
    // The answer in the calendar was for the old version.
    expect(screen.getByRole('button', { name: 'Accept' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('puts it in the calendar on a click, with the answer open again', async () => {
    server('newer');
    await shown();
    fireEvent.click(screen.getByRole('button', { name: 'Update event' }));
    await screen.findByText('Event updated');
    expect(takenOver()).toBe(1);
    expect(calendar.events).toEqual([TAKEN]);
    expect(screen.getByText('Already in your calendar')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Update event' })).toBeNull();
    expect(screen.getByText('Your response: Needs response')).toBeInTheDocument();
    expect(calendar.rsvpEvent).not.toHaveBeenCalled();
  });

  it('takes it over before it sends an answer', async () => {
    server('newer');
    calendar.rsvpEvent.mockImplementation(async () => { expect(takenOver()).toBe(1); return true; });
    await shown();
    fireEvent.click(screen.getByRole('button', { name: 'Maybe' }));
    await screen.findByText('Response sent');
    expect(calendar.rsvpEvent).toHaveBeenCalledWith(client, 'ev-1', 'me', 'tentative', { imip: 'mailto:boss@example.com' });
  });

  it('asks first when nothing confirms the sender, for the update and for an answer', async () => {
    server('newer');
    await shown(mail(UNCONFIRMED));
    for (const button of ['Update event', 'Accept']) {
      fireEvent.click(screen.getByRole('button', { name: button }));
      const ask = await screen.findByRole('alertdialog', { name: 'newer_confirm_title' });
      fireEvent.click(within(ask).getByRole('button', { name: /cancel/i }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    }
    expect(takenOver()).toBe(0);
    expect(calendar.rsvpEvent).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Update event' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Update event' }));
    await screen.findByText('Event updated');
    expect(takenOver()).toBe(1);
  });

  it('offers neither an update nor an answer when the checks speak against the sender', async () => {
    server('newer');
    await shown(mail({ authenticationResults: { dmarc: { result: 'fail', domain: 'example.com' } }, authenticationResultsOnReceipt: true }));
    expect(screen.queryByRole('button', { name: 'Update event' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(screen.queryByText('Already in your calendar')).toBeNull();
  });

  it('puts it next to other days of the series, when the calendar holds only those, before it is answered', async () => {
    server('otherDays');
    calendar.rsvpEvent.mockImplementation(async () => { expect(takenOver()).toBe(1); return true; });
    await shown();
    expect(screen.getByText('other_days_info')).toBeInTheDocument();
    expect(takenOver()).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    await screen.findByText('Response sent');
    expect(client.takeOverInvitation).toHaveBeenCalledWith('blob-1', { addDays: true });
  });

  it('says what to do about one more day, which can\'t go next to them, and answers none of them', async () => {
    client.parseCalendarEvents.mockResolvedValue([{ ...NEW, recurrenceId: '2027-03-23T09:00:00' }]);
    server('otherDays');
    await shown();
    expect(screen.getByText('other_day_info')).toBeInTheDocument();
    for (const name of ['Update event', 'Accept']) expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('says that the event repeats from now on', async () => {
    client.parseCalendarEvents.mockResolvedValue([{ ...NEW, recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'weekly' }] }]);
    server('newer');
    await shown();
    expect(screen.getByText('print.repeats:', { exact: false }).parentElement).toHaveTextContent('None →');
  });

  it('leaves no line without something after it in the row of buttons', async () => {
    server('newer');
    await shown();
    const row = screen.getByTestId('invitation-update').closest('.flex')!.parentElement!;
    expect(row.querySelector('.w-px')).toBeNull();
  });

  it('is as before once the calendar has this version', async () => {
    server('current');
    await shown();
    expect(screen.getByText('Already in your calendar')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Update event' })).toBeNull();
  });

  it('is as before on a server that doesn\'t list it, Stalwart for one, and asks it nothing', async () => {
    server('newer', false);
    await shown();
    expect(screen.getByText('Already in your calendar')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Update event' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    await screen.findByText('Response sent');
    expect(client.takeOverInvitation).not.toHaveBeenCalled();
    expect(calendar.rsvpEvent).toHaveBeenCalledTimes(1);
  });
});
