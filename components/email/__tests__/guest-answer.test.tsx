import { act, cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CalendarInvitationBanner } from '../calendar-invitation-banner';
import { makeEmail } from './helpers/invitation-mocks';
import { INVITATION_UPDATES_CAPABILITY } from '@/lib/jmap/core/protocol';
import { jmapError } from '@/lib/jmap/core/errors';
import { emitPushStateChange } from '@/lib/push-events';
import type { Email, GuestAnswer, GuestAnswerReport } from '@/lib/jmap/types';

// A guest's answer to an event the user organizes, on a server that writes it
// into the event on request.

const mocks = await vi.hoisted(async () => (await import('./helpers/invitation-mocks')).invitationMocks());

vi.mock('next-intl', async () => (await import('./helpers/invitation-mocks')).invitationTexts({ answer_older: 'Newer from {name}', response_declined: 'Declined' }));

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

const { clientMock: client, calendarState: calendar } = mocks;
const person = (email: string, name: string, roles: Record<string, boolean>, participationStatus: string) =>
  ({ '@type': 'Participant', email, name, calendarAddress: `mailto:${email}`, roles, participationStatus });
const meeting = (status: string, extra: Record<string, unknown> = {}) => ({
  uid: 'uid-1', title: 'Planning', start: '2027-01-14T14:00:00', duration: 'PT1H', timeZone: 'Etc/UTC',
  organizerCalendarAddress: 'mailto:user@example.com',
  participants: { o: person('user@example.com', 'Me', { owner: true }, 'accepted'), g: person('ben@example.com', 'Benjamin', { attendee: true }, status) }, ...extra,
});
const STORED = { id: 'ev-1', ...meeting('needs-action') };
const WRITTEN = { id: 'ev-1', ...meeting('accepted') };
const reply = (extra: Partial<Email> = {}) => makeEmail({
  from: [{ email: 'ben@example.com', name: 'Ben' }],
  attachments: [{ partId: '1', blobId: 'blob-1', size: 256, type: 'text/calendar; method=REPLY', name: 'reply.ics' }], ...extra,
});
/** From another server that wrote no results: nothing confirms the sender. */
const UNCONFIRMED = { headers: { Received: ' from host.example (host.example [192.0.2.20]) by mail.example.com (Postfix) with ESMTPS id 4X; Tue, 17 Feb 2026 10:00:00 +0000' } };

const answer = (outcome: string, extra: Partial<GuestAnswer> = {}): GuestAnswer =>
  ({ recurrenceId: null, status: 'accepted', oldStatus: 'needs-action', comment: null, outcome: outcome as GuestAnswer['outcome'], ...extra });
const report = (outcome: string, answers = [answer(outcome)]): GuestAnswerReport =>
  ({ outcome: outcome as GuestAnswerReport['outcome'], guest: { email: 'ben@example.com', name: 'Ben' }, answers });

/** The server's event, and what it says of the mail until the answer was taken over. */
let written: boolean;
function server(check: GuestAnswerReport, { listed = true, stalwart = false } = {}) {
  written = false;
  client.hasCapability.mockImplementation((capability) => listed && capability === INVITATION_UPDATES_CAPABILITY);
  client.hasAccountCapability.mockImplementation((capability) => stalwart && capability === 'urn:stalwart:jmap');
  client.takeOverGuestAnswer.mockReset().mockImplementation(async (_blobId, options) => {
    if (options?.onlyCheck) return written ? report('current') : check;
    written = true;
    return report('updated');
  });
  client.queryCalendarEvents.mockImplementation(async () => [written ? WRITTEN : STORED]);
}
/** The user goes to another tab or window, or only into the text of the mail, and comes back; `events` as the browser sends them. */
const focused = vi.spyOn(document, 'hasFocus');
const goAndReturn = async (hasFocus: boolean, back: () => void = () => { fireEvent(window, new Event('focus')); }) => {
  focused.mockReturnValue(hasFocus);
  fireEvent(window, new Event('blur'));
  await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  focused.mockReturnValue(true);
  back();
};
const writes = () => client.takeOverGuestAnswer.mock.calls.filter(([, options]) => !options?.onlyCheck).length;
const said = () => screen.queryAllByTestId('invitation-answer').map((line) => line.textContent);
async function shown(email = reply()) {
  render(<CalendarInvitationBanner email={email} />);
  await screen.findByRole('heading', { name: 'Planning' });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}

beforeEach(() => {
  client.parseCalendarEvents.mockReset().mockResolvedValue([meeting('accepted')]);
  calendar.events = [STORED];
  calendar.updateEvent.mockReset();
});

describe('a guest\'s answer to an event of the user', () => {
  it('says what would change, and writes nothing when the message is only opened', async () => {
    server(report('newer', [answer('newer', { comment: 'I am 10 minutes late' })]));
    await shown();
    expect(screen.getByText('Ben responded Accepted.')).toBeInTheDocument();
    expect(screen.getByTestId('invitation-comment')).toHaveTextContent('Note:I am 10 minutes late');
    expect(said()).toEqual(['answer_open']);
    expect(screen.getByRole('button', { name: 'Update event' })).toBeEnabled();
    expect(screen.queryByText('Already in your calendar')).toBeNull();
    expect(client.takeOverGuestAnswer.mock.calls).toEqual([['blob-1', { onlyCheck: true }]]);
    expect(calendar.events).toEqual([STORED]);
  });

  it('is being checked until the server has said what it is', async () => {
    server(report('newer'));
    let through = (_report: GuestAnswerReport) => {};
    client.takeOverGuestAnswer.mockImplementation(() => new Promise((resolve) => { through = resolve; }));
    await shown();
    expect(screen.getByRole('status')).toHaveTextContent('checking');
    expect(screen.queryByText('response_info')).toBeNull();
    await act(async () => { through(report('current')); });
    expect(screen.queryByRole('status')).toBeNull();
    expect(said()).toEqual(['answer_current']);
  });

  it('is in the calendar after a click', async () => {
    server(report('newer'));
    await shown();
    fireEvent.click(screen.getByRole('button', { name: 'Update event' }));
    await waitFor(() => expect(said()).toEqual(['answer_current']));
    expect(writes()).toBe(1);
    expect(calendar.events).toEqual([WRITTEN]);
    expect(screen.queryByRole('button', { name: 'Update event' })).toBeNull();
    expect(calendar.updateEvent).not.toHaveBeenCalled();
  });

  it('stays there when a check from before the click answers late', async () => {
    server(report('newer'));
    await shown();
    let late = (_report: GuestAnswerReport) => {};
    client.takeOverGuestAnswer.mockImplementationOnce(() => new Promise((resolve) => { late = resolve; }));
    await goAndReturn(false);
    fireEvent.click(screen.getByRole('button', { name: 'Update event' }));
    await waitFor(() => expect(said()).toEqual(['answer_current']));
    await act(async () => { late(report('newer')); });
    expect(said()).toEqual(['answer_current']);
  });

  it('is read again when the calendar changes, in another tab for one', async () => {
    server(report('newer'));
    await shown();
    written = true;
    const changed = (account: string, type: string) => act(async () => {
      emitPushStateChange({ '@type': 'StateChange', changed: { [account]: { [type]: 's2' } } } as never, client as never, 'active');
      await new Promise((r) => setTimeout(r, 10));
    });
    await changed('mail-account', 'Email');
    expect(said()).toEqual(['answer_open']);
    await changed('calendar-account', 'CalendarEvent');
    expect(said()).toEqual(['answer_current']);
    expect(screen.queryByRole('button', { name: 'Update event' })).toBeNull();
  });

  it('is read again when the user comes back to the tab', async () => {
    server(report('newer'));
    await shown();
    written = true;
    // Both events of one return.
    await goAndReturn(false, () => {
      fireEvent(document, new Event('visibilitychange'));
      fireEvent(window, new Event('focus'));
    });
    await waitFor(() => expect(said()).toEqual(['answer_current']));
    expect(client.takeOverGuestAnswer).toHaveBeenCalledTimes(2);
  });

  it('isn\'t read again after a click into the text of the mail', async () => {
    server(report('newer'));
    await shown();
    await goAndReturn(true);
    expect(client.takeOverGuestAnswer).toHaveBeenCalledTimes(1);
  });

  it('stays as it is known when a later check fails', async () => {
    server(report('olderAnswer'));
    await shown();
    client.takeOverGuestAnswer.mockRejectedValue(new Error('Failed to fetch'));
    await goAndReturn(false);
    await waitFor(() => expect(client.takeOverGuestAnswer).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(said()).toEqual(['Newer from Ben']);
  });

  it('is written also when the event can\'t be read again', async () => {
    server(report('newer'));
    await shown();
    client.queryCalendarEvents.mockRejectedValue(new Error('Failed to fetch'));
    fireEvent.click(screen.getByRole('button', { name: 'Update event' }));
    await waitFor(() => expect(said()).toEqual(['answer_current']));
    expect(screen.queryByText('Could not complete that calendar action.')).toBeNull();
  });

  it('has a button only for an answer that is newer, whatever the whole is called', async () => {
    for (const none of [report('newer', []), report('newer', [answer('current')])]) {
      server(none);
      await shown();
      expect(screen.queryByRole('button', { name: 'Update event' })).toBeNull();
      cleanup();
    }
  });

  it('is asked about for answers only, not for a proposal of another time', async () => {
    server(report('proposal', []));
    await shown(reply({ attachments: [{ partId: '1', blobId: 'blob-1', size: 256, type: 'text/calendar; method=COUNTER', name: 'counter.ics' }] }));
    expect(client.takeOverGuestAnswer).not.toHaveBeenCalled();
  });

  it('is the sender\'s where the file lists all the guests', async () => {
    client.parseCalendarEvents.mockResolvedValue([{ ...meeting('needs-action'), participants: {
      o: person('user@example.com', 'Me', { owner: true }, 'accepted'),
      c: { ...person('cara@example.com', 'Cara', { attendee: true }, 'declined'), participationComment: 'On holiday' },
      g: person('ben@example.com', 'Benjamin', { attendee: true }, 'accepted'),
    } }]);
    server(report('newer'), { listed: false });
    await shown();
    expect(screen.getByText('Benjamin responded Accepted.')).toBeInTheDocument();
    expect(screen.queryByText(/was sent from/)).toBeNull();
  });

  it('shows a comment in its own direction, whole on request', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(60);
    server(report('newer', [answer('newer', { comment: 'سأتأخر' })]));
    await shown();
    const comment = screen.getByText('سأتأخر');
    expect(comment).toHaveAttribute('dir', 'auto');
    expect(comment.className).toContain('line-clamp-3');
    fireEvent.click(screen.getByRole('button', { name: 'show_more' }));
    expect(comment.className).not.toContain('line-clamp');
    vi.mocked(Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')!.get!).mockRestore();
    vi.mocked(Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')!.get!).mockRestore();
  });

  it('shows the first of many days, and the rest on request', async () => {
    const days = ['04', '11', '18', '25'].map((d) => answer('current', { recurrenceId: `2027-01-${d}T14:00:00` }));
    server(report('current', days));
    await shown();
    expect(screen.getAllByText(/Ben responded/)).toHaveLength(3);
    // Why there is nothing to do, also while the rest is folded.
    expect(said()).toEqual(['answer_current']);
    fireEvent.click(screen.getByRole('button', { name: 'more' }));
    expect(screen.getAllByText(/Ben responded/)).toHaveLength(4);
    expect(said()).toEqual(['answer_current']);
  });

  it('comes without the user\'s own answer, which isn\'t what the message is about', async () => {
    client.parseCalendarEvents.mockResolvedValue([meeting('accepted')]);
    server(report('newer'));
    calendar.events = [{ ...STORED, participants: { ...STORED.participants, o: person('user@example.com', 'Me', { owner: true, attendee: true }, 'accepted') } }];
    await shown();
    expect(screen.queryByText('Your response: Accepted')).toBeNull();
  });

  it('from another address than the guest\'s is warned of once', async () => {
    server(report('notFromGuest'));
    await shown(reply({ from: [{ email: 'cara@example.com', name: 'Cara' }], ...UNCONFIRMED }));
    expect(screen.getByText(/was sent from cara@example.com/)).toBeInTheDocument();
    expect(said()).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Update event' })).toBeNull();
  });

  it('names the day, for each day in the mail, and says once what is the same for several', async () => {
    server(report('newer', [
      answer('newer', { recurrenceId: '2027-01-14T14:00:00' }),
      answer('newer', { recurrenceId: '2027-01-21T14:00:00', status: 'declined' }),
      answer('dayGone', { recurrenceId: '2027-01-28T14:00:00', oldStatus: null }),
    ]));
    await shown();
    expect(screen.getByText('Jan 14: Ben responded Accepted.')).toBeInTheDocument();
    expect(screen.getByText('Jan 21: Ben responded Declined.')).toBeInTheDocument();
    expect(screen.getByText('Jan 28: Ben responded Accepted.')).toBeInTheDocument();
    expect(said()).toEqual(['answer_open', 'day_gone']);
    expect(screen.getByRole('button', { name: 'Update event' })).toBeInTheDocument();
  });

  it.each([
    ['current', 'answer_current'], ['olderAnswer', 'Newer from Ben'], ['olderVersion', 'answer_old_time'], ['dayGone', 'day_gone'],
    ['delegated', 'answer_delegated'], ['notFromGuest', 'answer_not_from_guest'], ['notFound', 'answer_not_found'],
  ])('has nothing to do when it is %s, and says so', async (outcome, text) => {
    server(report(outcome));
    await shown();
    expect(said()).toEqual([text]);
    expect(screen.queryByRole('button', { name: 'Update event' })).toBeNull();
    expect(screen.queryByText('Already in your calendar')).toBeNull();
  });

  it.each(['byServer', 'notOrganizer', 'notAnUpdate', 'fromTheFuture'])('only shows the answer when it is %s', async (outcome) => {
    server(report(outcome, outcome === 'notAnUpdate' ? [] : undefined));
    await shown();
    expect(said()).toEqual([]);
    expect(screen.getByText(/responded Accepted\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Update event' })).toBeNull();
    // Not that the event is updated: it isn't.
    expect(screen.queryByText('response_info_organizer')).toBeNull();
  });

  it('of somebody who isn\'t a guest comes with the offer to add them, or else says that', async () => {
    const carol = (status: string) => client.parseCalendarEvents.mockResolvedValue([{
      ...meeting('accepted'), participants: { o: person('user@example.com', 'Me', { owner: true }, 'accepted'), c: person('carol@example.com', 'Carol', { attendee: true }, status) },
    }]);
    server(report('notInvited'));
    carol('accepted');
    await shown(reply({ from: [{ email: 'carol@example.com', name: 'Carol' }] }));
    expect(screen.getByTestId('invitation-add-replier')).toBeInTheDocument();
    expect(said()).toEqual([]);
    cleanup();
    carol('declined');
    await shown(reply({ from: [{ email: 'carol@example.com', name: 'Carol' }] }));
    expect(said()).toEqual(['answer_not_invited']);
    expect(screen.queryByRole('button', { name: 'Update event' })).toBeNull();
  });

  it('asks first when nothing confirms the sender', async () => {
    server(report('newer'));
    await shown(reply(UNCONFIRMED));
    fireEvent.click(screen.getByRole('button', { name: 'Update event' }));
    const ask = await screen.findByRole('alertdialog', { name: 'newer_confirm_title' });
    expect(ask).toHaveTextContent('answer_confirm');
    fireEvent.click(within(ask).getByRole('button', { name: /cancel/i }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(writes()).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Update event' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Update event' }));
    await waitFor(() => expect(said()).toEqual(['answer_current']));
    expect(writes()).toBe(1);
  });

  it('has no button when the checks speak against the sender', async () => {
    server(report('newer'));
    await shown(reply({ authenticationResults: { dmarc: { result: 'fail', domain: 'example.com' } }, authenticationResultsOnReceipt: true }));
    expect(screen.queryByRole('button', { name: 'Update event' })).toBeNull();
  });

  it('says what the event has when that changed before the click', async () => {
    server(report('newer'));
    await shown();
    client.takeOverGuestAnswer.mockResolvedValue(report('olderAnswer'));
    fireEvent.click(screen.getByRole('button', { name: 'Update event' }));
    await waitFor(() => expect(said()).toEqual(['Newer from Ben']));
    expect(screen.queryByRole('button', { name: 'Update event' })).toBeNull();
  });

  it('can be checked again when the check failed', async () => {
    server(report('newer'));
    client.takeOverGuestAnswer.mockRejectedValueOnce(new Error('Failed to fetch'));
    await shown();
    expect(said()).toEqual(['answer_failed']);
    expect(screen.queryByRole('button', { name: 'Update event' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'check_again' }));
    expect(await screen.findByRole('button', { name: 'Update event' })).toBeInTheDocument();
    expect(said()).toEqual(['answer_open']);
  });

  it('says that the message was deleted, before and after the click', async () => {
    const gone = jmapError('no such mail part', { type: 'blobNotFound' });
    server(report('newer'));
    await shown();
    client.takeOverGuestAnswer.mockRejectedValue(gone);
    fireEvent.click(screen.getByRole('button', { name: 'Update event' }));
    expect(await screen.findByText('mail_gone')).toBeInTheDocument();
    cleanup();
    await shown();
    expect(said()).toEqual(['mail_gone']);
    for (const name of ['Update event', 'check_again']) expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('isn\'t asked about in a mailbox of somebody else', async () => {
    server(report('newer'));
    await shown(reply({ sourceAccountId: 'team' } as Partial<Email>));
    expect(client.takeOverGuestAnswer).not.toHaveBeenCalled();
  });

  it('updates the event only on a server that does so by itself, where it says that', async () => {
    server(report('newer'), { listed: false, stalwart: true });
    await shown();
    expect(screen.getByText('response_info_organizer')).toBeInTheDocument();
    expect(client.takeOverGuestAnswer).not.toHaveBeenCalled();
  });

  it('claims no update on another server that doesn\'t offer it either', async () => {
    server(report('newer'), { listed: false });
    await shown();
    expect(screen.getByText('Benjamin responded Accepted.')).toBeInTheDocument();
    expect(screen.queryByText('response_info_organizer')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Update event' })).toBeNull();
    expect(client.takeOverGuestAnswer).not.toHaveBeenCalled();
  });
});
