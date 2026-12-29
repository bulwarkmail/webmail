import { act, cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CalendarInvitationBanner } from '../calendar-invitation-banner';
import { makeEmail } from './helpers/invitation-mocks';
import { INVITATION_UPDATES_CAPABILITY } from '@/lib/jmap/core/protocol';
import { jmapError } from '@/lib/jmap/core/errors';
import { noteNotTold, onNotTold } from '@/lib/jmap/not-told';
import { occurrenceOf } from '@/lib/recurrence-expansion';
import type { CalendarEvent, Email } from '@/lib/jmap/types';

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
  mocks.settingsState.timeZone = 'Etc/UTC';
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

  it('looks up the active copy even when another login already lists the same invitation', async () => {
    server('current', false);
    calendar.events = [{ ...OLD, id: 'login-b::ev-1', localAccountId: 'login-b' }];
    await shown();
    fireEvent.click(screen.getByRole('button', { name: 'Maybe' }));
    await screen.findByText('Response sent');
    expect(calendar.rsvpEvent.mock.calls[0][1]).toBe('ev-1');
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

  it('answers only once the check is through', async () => {
    server('current');
    let through = (_outcome: string) => {};
    client.takeOverInvitation.mockImplementation(() => new Promise((resolve) => { through = resolve; }));
    await shown();
    expect(screen.getByRole('status')).toHaveTextContent('checking');
    for (const name of ['Accept', 'Maybe', 'Decline']) expect(screen.getByRole('button', { name })).toBeDisabled();
    await act(async () => { through('newer'); });
    expect(screen.queryByText('checking')).toBeNull();
    expect(screen.getByRole('button', { name: 'Accept' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Update event' })).toBeEnabled();
  });

  it('offers nothing before the first look into a calendar that hasn\'t been opened yet', async () => {
    server('newer');
    calendar.events = [];
    let found = (_events: unknown[]) => {};
    client.queryCalendarEvents.mockImplementation(() => new Promise((resolve) => { found = resolve; }));
    await shown();
    expect(screen.getByRole('status')).toHaveTextContent('checking');
    expect(screen.getByRole('button', { name: 'Accept' })).toBeDisabled();
    expect(screen.getByText('Add to calendar').closest('.invisible')).not.toBeNull();
    await act(async () => { found([OLD]); });
    expect(await screen.findByRole('button', { name: 'Update event' })).toBeEnabled();
    expect(screen.queryByText('Add to calendar')).toBeNull();
  });

  it.each([['holds nothing of it', async () => []], ['can\'t be asked', async () => { throw new Error('Failed to fetch'); }]])('offers to add it once the calendar %s', async (_what, look) => {
    server('newer');
    calendar.events = [];
    client.queryCalendarEvents.mockImplementation(look);
    await shown();
    expect(screen.queryByText('checking')).toBeNull();
    expect(screen.getByRole('button', { name: 'Accept' })).toBeEnabled();
    expect(screen.getByText('Add to calendar').closest('.invisible')).toBeNull();
  });

  describe('after a check that failed', () => {
    const failOnce = (check: string) => {
      server(check);
      client.takeOverInvitation.mockRejectedValueOnce(new Error('Failed to fetch'));
    };

    it('asks again on the click and shows the newer version instead of answering the old one', async () => {
      failOnce('newer');
      await shown();
      expect(screen.queryByRole('button', { name: 'Update event' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
      expect(await screen.findByRole('button', { name: 'Update event' })).toBeInTheDocument();
      expect(calendar.rsvpEvent).not.toHaveBeenCalled();
      expect(takenOver()).toBe(0);
    });

    it('says that the message was deleted, and answers nothing', async () => {
      server('newer');
      client.takeOverInvitation.mockRejectedValue(jmapError('no such mail part', { type: 'blobNotFound' }));
      await shown();
      fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
      expect(await screen.findByText('mail_gone')).toBeInTheDocument();
      expect(calendar.rsvpEvent).not.toHaveBeenCalled();
    });

    it('answers when the calendar has this version', async () => {
      failOnce('current');
      await shown();
      fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
      await screen.findByText('Response sent');
      expect(calendar.rsvpEvent).toHaveBeenCalledTimes(1);
    });

    it('answers nothing while it still fails', async () => {
      server('newer');
      client.takeOverInvitation.mockRejectedValue(new Error('Failed to fetch'));
      await shown();
      fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
      expect(await screen.findByText('Could not complete that calendar action.')).toBeInTheDocument();
      expect(calendar.rsvpEvent).not.toHaveBeenCalled();
    });
  });

  it('says that an answer was sent only when somebody got it', async () => {
    server('current');
    const said: string[] = [];
    const stop = onNotTold((reasons) => said.push(...reasons.map((reason) => reason.code)));
    calendar.rsvpEvent.mockImplementation(async () => { noteNotTold({ notTold: { 'ev-1': [{ code: 'over', description: 'the meeting is over' }] } }); return true; });
    await shown();
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Accept' })).toHaveAttribute('aria-pressed', 'true'));
    stop();
    expect(said).toEqual(['over']);
    expect(screen.queryByText('Response sent')).toBeNull();
  });

  it('is not checked in a mailbox of somebody else, whose calendar the server can\'t say it for', async () => {
    server('newer');
    calendar.events = [{ ...OLD, id: 'team:ev-1', isShared: true, accountId: 'team' }];
    await shown(mail({ sourceAccountId: 'team' } as Partial<Email>));
    expect(client.takeOverInvitation).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Update event' })).toBeNull();
  });

  describe('for one day of a series', () => {
    const rules = [{ '@type': 'RecurrenceRule', frequency: 'weekly' }];
    const SERIES = { id: 'ev-1', calendarIds: { 'cal-1': true }, ...version(0, '2027-03-15T14:00:00', 'accepted', { recurrenceRules: rules }) } as unknown as CalendarEvent;
    const DAY = version(1, '2027-03-22T16:00:00', 'needs-action', { recurrenceId: '2027-03-22T14:00:00' });
    const week = (day: string) => ({ ...occurrenceOf(SERIES, day)! }) as unknown as Record<string, unknown>;

    beforeEach(() => {
      client.parseCalendarEvents.mockResolvedValue([DAY]);
      client.getCalendarEvent.mockReset().mockResolvedValue(SERIES);
      // The calendar shows another week.
      calendar.events = [week('2027-03-29T14:00:00')];
    });

    it('compares it with that day, not with the one on screen', async () => {
      server('newer');
      await shown();
      const line = screen.getByText('Time:', { exact: false }).parentElement!;
      expect(line.textContent).toMatch(/Mar 22, 14:00.*→.*Mar 22, 16:00/);
    });

    it('takes the answer to another day for that day\'s only', async () => {
      server('current', false);
      calendar.events = [{ ...OLD, recurrenceId: '2027-03-16T09:00:00' }];
      await shown();
      expect(screen.getByRole('button', { name: 'Accept' })).toHaveAttribute('aria-pressed', 'false');
    });

    it('compares an added day with none of the others', async () => {
      server('newer');
      client.parseCalendarEvents.mockResolvedValue([{ ...DAY, recurrenceId: '2027-03-25T14:00:00', start: '2027-03-25T14:00:00' }]);
      await shown();
      expect(screen.getByRole('button', { name: 'Update event' })).toBeInTheDocument();
      expect(screen.queryByText('Time:', { exact: false })).toBeNull();
    });

    it('finds a day that was moved by months', async () => {
      server('current');
      const moved = { ...SERIES, recurrenceOverrides: { '2027-03-22T14:00:00': { start: '2027-06-24T10:00:00' } } };
      client.getCalendarEvent.mockResolvedValue(moved);
      await shown();
      expect(screen.queryByText('day_gone')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
      await screen.findByText('Response sent');
      expect(calendar.rsvpEvent.mock.calls[0][5]).toBe('occurrence');
    });

    it('compares it with a day stored without a word on which one it is', async () => {
      server('newer');
      calendar.events = [{ id: 'ev-9', ...version(0, '2027-03-22T14:00:00', 'accepted') }];
      await shown();
      expect(screen.getByText('Time:', { exact: false }).parentElement!.textContent).toMatch(/Mar 22, 14:00.*→.*Mar 22, 16:00/);
    });

    it('compares a series that became one meeting with the start of the series', async () => {
      server('newer');
      client.queryCalendarEvents.mockResolvedValue([SERIES]);
      client.parseCalendarEvents.mockResolvedValue([version(1, '2027-03-24T14:00:00', 'needs-action')]);
      await shown();
      expect(screen.getByText('Time:', { exact: false }).parentElement!.textContent).toMatch(/Mar 15, 14:00.*→.*Mar 24, 14:00/);
    });

    it('offers no answer while that day is looked up', async () => {
      server('current');
      let found = (_series: unknown) => {};
      client.getCalendarEvent.mockImplementation(() => new Promise((resolve) => { found = resolve; }));
      await shown();
      expect(screen.getByRole('status')).toHaveTextContent('checking');
      expect(screen.getByRole('button', { name: 'Accept' })).toBeDisabled();
      await act(async () => { found(SERIES); });
      expect(screen.queryByText('checking')).toBeNull();
      expect(screen.getByRole('button', { name: 'Accept' })).toBeEnabled();
    });

    describe('that was taken out of the series', () => {
      const without = { ...SERIES, recurrenceOverrides: { '2027-03-22T14:00:00': { excluded: true } } };
      beforeEach(() => { client.getCalendarEvent.mockResolvedValue(without); });

      it('says that the day is no longer in the calendar, and offers no answer to it', async () => {
        for (const lists of [true, false]) {
          server('current', lists);
          await shown();
          expect(screen.getByText('day_gone')).toBeInTheDocument();
          expect(screen.queryByText('Already in your calendar')).toBeNull();
          expect(screen.queryByText(/^Your response/)).toBeNull();
          expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
          cleanup();
        }
      });

      it('keeps the day excluded when another login has the exact date', async () => {
        server('current', false);
        calendar.events.push({ ...week('2027-03-22T14:00:00'), id: 'login-b::day', localAccountId: 'login-b' });
        await shown();
        expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
        expect(screen.getByText('day_gone')).toBeInTheDocument();
      });

      it('offers a newer version that brings it back', async () => {
        server('newer');
        await shown();
        expect(screen.queryByText('day_gone')).toBeNull();
        expect(screen.getByRole('button', { name: 'Update event' })).toBeEnabled();
        expect(screen.getByRole('button', { name: 'Accept' })).toBeEnabled();
      });

      it('says it after a check that failed at first, instead of sending an answer', async () => {
        server('current');
        client.takeOverInvitation.mockRejectedValueOnce(new Error('Failed to fetch'));
        await shown();
        fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
        expect(await screen.findByText('day_gone')).toBeInTheDocument();
        expect(screen.queryByText('Could not complete that calendar action.')).toBeNull();
        expect(calendar.rsvpEvent).not.toHaveBeenCalled();
      });

      it('doesn\'t say it when the series could not be read', async () => {
        server('current');
        client.getCalendarEvent.mockRejectedValue(new Error('Failed to fetch'));
        await shown();
        expect(screen.queryByText('day_gone')).toBeNull();
      });
    });

    it('answers that day alone', async () => {
      server('current');
      calendar.events = [week('2027-03-22T14:00:00'), week('2027-03-29T14:00:00')];
      await shown();
      fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
      await screen.findByText('Response sent');
      expect(calendar.rsvpEvent).toHaveBeenCalledTimes(1);
      const [, id, participant, status, , scope] = calendar.rsvpEvent.mock.calls[0];
      expect([id, participant, status, scope]).toEqual([week('2027-03-22T14:00:00').id, 'me', 'declined', 'occurrence']);
    });

    it('shows the answer to the series for the series, whatever was said to the day on screen', async () => {
      client.parseCalendarEvents.mockResolvedValue([version(0, '2027-03-15T14:00:00', 'needs-action', { recurrenceRules: rules })]);
      server('current');
      const open = { ...SERIES, participants: { organizer: ORGANIZER, me: me('needs-action') } };
      client.getCalendarEvent.mockResolvedValue(open);
      client.queryCalendarEvents.mockResolvedValue([open]);
      calendar.events = [{ ...occurrenceOf(open as unknown as CalendarEvent, '2027-03-22T14:00:00')!, participants: { organizer: ORGANIZER, me: me('accepted') } } as unknown as Record<string, unknown>];
      await shown();
      expect(screen.getByRole('button', { name: 'Accept' })).toHaveAttribute('aria-pressed', 'false');
    });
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

  it('offers no update for a mail whose file isn\'t one', async () => {
    server('notAnUpdate');
    await shown();
    expect(screen.queryByRole('button', { name: 'Update event' })).toBeNull();
    expect(takenOver()).toBe(0);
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
