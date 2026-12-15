import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventModal } from '../event-modal';
import { endDateForTime, usesMoreOptions } from '@/lib/calendar-event-form-values';
import type { AttendeeAvailabilityView } from '../participant-availability';
import { useSettingsStore } from '@/stores/settings-store';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';

// The editor opens on what nearly every event needs; Show as, Visibility,
// Status, Colour and files wait under More options, which opens by itself
// for an event that uses one of them.

let availability: AttendeeAvailabilityView = { kind: 'hidden' };
vi.mock('../participant-availability', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../participant-availability')>()),
  useAttendeeAvailability: () => availability,
}));

const own = {
  id: 'own', name: 'Work', color: '#123456', isDefault: true,
  myRights: { mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: true, mayWriteOwn: true, mayUpdatePrivate: true, mayRSVP: true, mayShare: true, mayDelete: true },
} as unknown as Calendar;

const event = (extra: Partial<CalendarEvent> = {}) => ({
  id: 'e1', uid: 'u1', '@type': 'Event', title: 'Planning', description: '', start: '2026-11-20T10:00:00',
  duration: 'PT1H', timeZone: null, showWithoutTime: false, calendarIds: { own: true },
  participants: null, alerts: null, recurrenceRules: null, ...extra,
}) as unknown as CalendarEvent;

const select = (key: string) => document.querySelector(`select[id$="${key}"]`);
const more = () => screen.getByTestId('event-more-options');

afterEach(() => {
  availability = { kind: 'hidden' };
  useSettingsStore.setState({ timeFormat: '24h' });
});

describe('the short event form', () => {
  it('opens a new event on the short form and shows the rest under More options', () => {
    render(<EventModal calendars={[own]} defaultDate={new Date('2026-11-20T10:00:00')} defaultCalendarId="own" onSave={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByPlaceholderText('form.title_example')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('form.location_example')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('email_placeholder')).toBeInTheDocument();
    for (const key of ['show_as', 'visibility', 'status']) expect(select(key)).toBeNull();
    expect(screen.queryByTestId('event-color-calendar')).toBeNull();
    expect(more()).toHaveAttribute('aria-expanded', 'false');
    expect(more()).toHaveTextContent('quick_create.more_options');

    fireEvent.click(more());
    expect(more()).toHaveAttribute('aria-expanded', 'true');
    expect(more()).toHaveTextContent('events.show_less');
    for (const key of ['show_as', 'visibility', 'status']) expect(select(key)).not.toBeNull();
    expect(screen.getByTestId('event-color-calendar')).toBeInTheDocument();
    fireEvent.click(more());
    expect(select('show_as')).toBeNull();
  });

  it.each([
    ['shown as free', { freeBusyStatus: 'free' }],
    ['private', { privacy: 'private' }],
    ['tentative', { status: 'tentative' }],
    ['in its own colour', { color: '#ff0000' }],
  ] as const)('opens with More options shown for an event %s', (_label, extra) => {
    render(<EventModal event={event(extra as Partial<CalendarEvent>)} startInEditMode calendars={[own]} onSave={vi.fn()} onClose={vi.fn()} />);
    expect(more()).toHaveAttribute('aria-expanded', 'true');
    expect(select('show_as')).not.toBeNull();
  });

  it('keeps More options closed for an event that uses none of its fields', () => {
    render(<EventModal event={event()} startInEditMode calendars={[own]} onSave={vi.fn()} onClose={vi.fn()} />);
    expect(more()).toHaveAttribute('aria-expanded', 'false');
  });

  it('shows the end date once an end before the start runs into the next day', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<EventModal event={event({ start: '2026-11-20T22:00:00', duration: 'PT1H' })} startInEditMode calendars={[own]} onSave={onSave} onClose={vi.fn()} />);
    expect(screen.queryByLabelText('form.end_date')).toBeNull();
    const endTime = screen.getByLabelText('form.end_time');
    fireEvent.change(endTime, { target: { value: '02:00' } });
    fireEvent.blur(endTime);
    expect(screen.getByLabelText('form.end_date')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({ start: '2026-11-20T22:00:00', duration: 'PT4H' });
  });

  it('says under each name whether that person is free, and when they are busy', () => {
    const start = new Date('2026-11-20T09:00:00Z');
    availability = {
      kind: 'ok', notLookedUp: false, statuses: {
        'anna@example.com': { status: 'busy', period: { start, end: new Date('2026-11-20T10:00:00Z') } },
        'bob@example.com': { status: 'free' },
      },
    };
    const meeting = event({
      organizerCalendarAddress: 'mailto:me@example.com',
      participants: {
        me: { '@type': 'Participant', name: 'Me', email: 'me@example.com', calendarAddress: 'mailto:me@example.com', roles: { owner: true }, participationStatus: 'accepted' },
        anna: { '@type': 'Participant', name: 'Anna', email: 'anna@example.com', calendarAddress: 'mailto:anna@example.com', roles: { attendee: true }, participationStatus: 'needs-action' },
        bob: { '@type': 'Participant', name: 'Bob', email: 'bob@example.com', calendarAddress: 'mailto:bob@example.com', roles: { attendee: true }, participationStatus: 'needs-action' },
      },
    } as unknown as Partial<CalendarEvent>);
    render(<EventModal event={meeting} startInEditMode calendars={[own]} onSave={vi.fn()} onClose={vi.fn()} currentUserEmails={['me@example.com']} />);
    const statuses = screen.getAllByTestId('participant-status');
    expect(statuses.map((s) => s.getAttribute('data-status'))).toEqual(['busy', 'free']);
    expect(statuses[0]).toHaveTextContent('participants.availability.busy_at');
    expect(statuses[1]).toHaveTextContent('participants.availability.free');
  });
});

describe('usesMoreOptions', () => {
  const plain = { freeBusyStatus: 'busy', showWithoutTime: false, privacy: 'public', status: 'confirmed', color: null } as const;

  it('counts the fields that live under More options', () => {
    expect(usesMoreOptions(null)).toBe(false);
    expect(usesMoreOptions(plain as never)).toBe(false);
    expect(usesMoreOptions({ ...plain, freeBusyStatus: 'free' } as never)).toBe(true);
    // An all-day event is free by default: nothing set by hand.
    expect(usesMoreOptions({ ...plain, freeBusyStatus: 'free', showWithoutTime: true } as never)).toBe(false);
    expect(usesMoreOptions({ ...plain, privacy: 'secret' } as never)).toBe(true);
    expect(usesMoreOptions({ ...plain, status: 'cancelled' } as never)).toBe(true);
    expect(usesMoreOptions({ ...plain, status: 'cancelled' } as never, { isCopy: true })).toBe(false);
    expect(usesMoreOptions({ ...plain, color: '#00ff00' } as never)).toBe(true);
    expect(usesMoreOptions(plain as never, { attachmentCount: 1 })).toBe(true);
    // Categories (#1820); the blank one iOS writes is not one.
    expect(usesMoreOptions({ ...plain, keywords: { Privat: true } } as never)).toBe(true);
    expect(usesMoreOptions({ ...plain, keywords: { '': true } } as never)).toBe(false);
  });
});

describe('endDateForTime', () => {
  it('runs an end before the start into the next day, and leaves the rest alone', () => {
    expect(endDateForTime('2026-11-20', '22:00', '2026-11-20', '02:00')).toBe('2026-11-21');
    expect(endDateForTime('2026-12-31', '23:00', '2026-12-31', '01:00')).toBe('2027-01-01');
    expect(endDateForTime('2026-11-20', '10:00', '2026-11-20', '11:00')).toBe('2026-11-20');
    // Already on another day: the user chose it.
    expect(endDateForTime('2026-11-20', '10:00', '2026-11-22', '09:00')).toBe('2026-11-22');
  });
});
