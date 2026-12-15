import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventModal } from '../event-modal';
import { participantFieldsToSave } from '@/lib/calendar-participants';
import type { Calendar, CalendarEvent, CalendarParticipant } from '@/lib/jmap/types';

// #1761: a delegate with edit access to another person's calendar organizes
// a meeting there for its owner: organizerCalendarAddress is the owner, the
// owner's participant has sentBy the delegate. Stalwart 1.0.3 sends the
// invitations from the owner with ORGANIZER;SENT-BY (reporter's live test).

afterEach(cleanup);

const rights = {
  mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: true, mayWriteOwn: true,
  mayUpdatePrivate: true, mayRSVP: true, mayShare: true, mayDelete: true,
};
const own = { id: 'cal', name: 'Personal', color: '#123456', isDefault: true, myRights: rights } as unknown as Calendar;
const bossCalendar = (myRights = rights, accountName = 'boss@example.org') => ({
  id: 'boss-cal', name: 'Calendar', color: '#654321', isShared: true,
  accountId: 'boss-account', accountName, myRights,
}) as unknown as Calendar;

const organizerOf = (participants: Record<string, CalendarParticipant>) =>
  Object.values(participants).find((p) => p.roles?.owner);

describe('participantFieldsToSave for someone else', () => {
  const boss = { name: 'Boss', email: 'boss@example.org', sentBy: 'mailto:me@example.com' };
  const attendees = [{ name: 'Guest', email: 'guest@example.net' }];

  it('makes the owner the organizer of a new event, sent by the delegate', () => {
    const fields = participantFieldsToSave(null, attendees, { userEmail: 'me@example.com', organizer: boss });

    expect(fields.organizerCalendarAddress).toBe('mailto:boss@example.org');
    const organizer = organizerOf(fields.participants as Record<string, CalendarParticipant>);
    expect(organizer).toMatchObject({ email: 'boss@example.org', roles: { owner: true }, sentBy: 'mailto:me@example.com' });
  });

  it('writes the delegate as sentBy when the owner already organizes the event', () => {
    const event = {
      id: 'e', uid: 'u', organizerCalendarAddress: 'mailto:Boss@example.org',
      participants: {
        o: { '@type': 'Participant', email: 'Boss@example.org', calendarAddress: 'mailto:Boss@example.org', roles: { owner: true }, participationStatus: 'accepted' },
        g: { '@type': 'Participant', email: 'guest@example.net', calendarAddress: 'mailto:guest@example.net', roles: { attendee: true }, participationStatus: 'accepted' },
      },
    } as unknown as CalendarEvent;
    const fields = participantFieldsToSave(event, attendees, { userEmail: 'me@example.com', organizer: boss });

    expect(fields).not.toHaveProperty('organizerCalendarAddress');
    expect(organizerOf(fields.participants as Record<string, CalendarParticipant>)?.sentBy).toBe('mailto:me@example.com');
  });

  it('leaves another organizer without sentBy', () => {
    const event = {
      id: 'e', uid: 'u', organizerCalendarAddress: 'mailto:other@example.org',
      participants: {
        o: { '@type': 'Participant', email: 'other@example.org', calendarAddress: 'mailto:other@example.org', roles: { owner: true }, participationStatus: 'accepted' },
      },
    } as unknown as CalendarEvent;
    const fields = participantFieldsToSave(event, attendees, { userEmail: 'me@example.com', organizer: boss });

    expect(organizerOf(fields.participants as Record<string, CalendarParticipant>)).not.toHaveProperty('sentBy');
  });
});

describe('the Organizer display in the event editor', () => {
  async function createWithGuests(calendars: Calendar[], defaultCalendarId: string, emails = ['guest@example.net']) {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <EventModal
        calendars={calendars}
        defaultCalendarId={defaultCalendarId}
        defaultTitle="Board meeting"
        onSave={onSave}
        onClose={vi.fn()}
        currentUserEmails={['me@example.com']}
      />,
    );
    const field = screen.getByPlaceholderText('email_placeholder');
    for (const email of emails) {
      fireEvent.change(field, { target: { value: email } });
      fireEvent.keyDown(field, { key: 'Enter' });
    }
    // The organizer display sits under More options.
    const more = screen.queryByRole('button', { name: 'quick_create.more_options' });
    if (more) fireEvent.click(more);
    const organizerDisplay = screen.queryByTestId('shared-calendar-organizer');
    const organizerSelect = screen.queryByLabelText('participants.organizer');
    fireEvent.click(screen.getByText('form.save'));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    return {
      organizerDisplay,
      organizerSelect,
      data: onSave.mock.calls[0][0] as Partial<CalendarEvent>,
      editor: onSave.mock.calls[0][2],
    };
  }

  it('always organizes for the calendar owner in their shared calendar and does not offer "Me" (#2158)', async () => {
    const { organizerDisplay, organizerSelect, data, editor } = await createWithGuests(
      [own, bossCalendar()],
      'boss-cal',
      ['guest@example.net', 'me@example.com'],
    );

    expect(organizerSelect).toBeNull();
    expect(organizerDisplay).not.toBeNull();
    expect(organizerDisplay?.textContent).toBe('organizer_owner');
    expect(data.organizerCalendarAddress).toBe('mailto:boss@example.org');
    const participants = Object.values(data.participants as Record<string, CalendarParticipant>);
    expect(organizerOf(data.participants as Record<string, CalendarParticipant>))
      .toMatchObject({ email: 'boss@example.org', sentBy: 'mailto:me@example.com' });
    // Because the owner is the organizer, adding the delegate as an attendee keeps them in the invite list.
    expect(participants.some((p) => p.email === 'me@example.com' && p.roles?.attendee)).toBe(true);
    expect(participants.some((p) => p.email === 'guest@example.net' && p.roles?.attendee)).toBe(true);
    // A series saved from one occurrence keeps it too.
    expect(editor.organizer).toMatchObject({ email: 'boss@example.org', sentBy: 'mailto:me@example.com' });
  });

  it('shows no shared-calendar organizer row in the user\'s own calendar, or without edit access', async () => {
    const ownResult = await createWithGuests([own, bossCalendar()], 'cal');
    expect(ownResult.organizerDisplay).toBeNull();
    expect(ownResult.organizerSelect).toBeNull();
    expect(ownResult.data.organizerCalendarAddress).toBe('mailto:me@example.com');
    cleanup();

    const readOnly = await createWithGuests([own, bossCalendar({ ...rights, mayWriteAll: false })], 'boss-cal');
    expect(readOnly.organizerDisplay).toBeNull();
    expect(readOnly.organizerSelect).toBeNull();
  });
});
