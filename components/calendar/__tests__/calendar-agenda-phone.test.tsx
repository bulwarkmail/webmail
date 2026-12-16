import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CalendarAgendaView } from '../calendar-agenda-view';
import { weekStripDots } from '../phone-week-strip';
import type { CalendarEvent, Calendar } from '@/lib/jmap/types';

// On a phone the agenda is a week strip over one list of days (cal-12):
// each event a row with its start, a colour bar and its place, a now line in
// today's list, and the strip following the day at the top.

class FakeIntersectionObserver {
  observe() {}
  disconnect() {}
  unobserve() {}
}

const calendars = [{ id: 'cal-1', name: 'Work', color: '#123456' }] as unknown as Calendar[];

function makeEvent(id: string, start: string, extra: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id, '@type': 'Event', uid: id, title: 'Event ' + id, start, duration: 'PT1H',
    showWithoutTime: false, calendarIds: { 'cal-1': true }, ...extra,
  } as unknown as CalendarEvent;
}

type Props = React.ComponentProps<typeof CalendarAgendaView>;

function renderPhone(overrides: Partial<Props> = {}) {
  const props: Props = {
    focus: { date: new Date(2026, 8, 9), nonce: 0 },
    windowKey: 'agenda:2026-09-09',
    events: [],
    calendars,
    rangeStart: new Date(2026, 8, 1),
    rangeEnd: new Date(2026, 9, 9),
    onSelectEvent: vi.fn(),
    onPickDay: vi.fn(),
    layout: 'phone',
    weekStartsOn: 1,
    ...overrides,
  };
  render(<CalendarAgendaView {...props} />);
  return props;
}

describe('the phone agenda', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // Wednesday 9 September 2026, 11:30.
    vi.setSystemTime(new Date(2026, 8, 9, 11, 30));
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const events = [
    makeEvent('a', '2026-09-09T09:00:00'),
    makeEvent('b', '2026-09-09T14:00:00', { locations: { l: { '@type': 'Location', name: 'Room Spree' } } } as never),
    makeEvent('c', '2026-09-10T10:00:00'),
    makeEvent('d', '2026-09-10T12:00:00'),
    makeEvent('e', '2026-09-10T15:00:00'),
    makeEvent('f', '2026-09-10T17:00:00'),
  ];

  it('draws the week of the day at the top, Monday first, with a dot per event up to three', () => {
    renderPhone({ events });
    const strip = screen.getByTestId('phone-week-strip');
    const days = within(strip).getAllByRole('button');
    expect(days.map((d) => d.getAttribute('data-strip-day'))).toEqual([
      '2026-09-07', '2026-09-08', '2026-09-09', '2026-09-10', '2026-09-11', '2026-09-12', '2026-09-13',
    ]);
    expect(strip.querySelector('[aria-current="date"]')).toHaveAttribute('data-strip-day', '2026-09-09');
    expect(strip.querySelectorAll('[data-strip-day="2026-09-09"] [data-strip-dot]')).toHaveLength(2);
    // Four events on Thursday, three dots.
    expect(strip.querySelectorAll('[data-strip-day="2026-09-10"] [data-strip-dot]')).toHaveLength(3);
  });

  it('takes the list to the day tapped in the strip', () => {
    const props = renderPhone({ events });
    fireEvent.click(screen.getByTestId('phone-week-strip').querySelector('[data-strip-day="2026-09-12"]')!);
    expect(props.onPickDay).toHaveBeenCalledWith(new Date(2026, 8, 12));
  });

  it('lists each event by its start with its place, the now line before what is still to come', () => {
    const props = renderPhone({ events });
    const today = document.querySelector('[data-agenda-day="2026-09-09"]')!;
    expect(today.querySelector('h3')!.textContent).toContain('events.today_header');
    const rows = [...today.querySelectorAll('button[aria-label]')].map((b) => b.getAttribute('aria-label'));
    expect(rows).toEqual(['Event a, 09:00', 'Event b, 14:00']);
    expect(today.textContent).toContain('Room Spree');
    // 11:30: between the 09:00 and the 14:00 event.
    const order = [...today.querySelectorAll('[data-agenda-now], button[aria-label]')].map((el) => el.getAttribute('aria-label') ?? 'now');
    expect(order).toEqual(['Event a, 09:00', 'now', 'Event b, 14:00']);
    expect(document.querySelectorAll('[data-agenda-now]')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Event b, 14:00' }));
    expect(props.onSelectEvent).toHaveBeenCalledWith(events[1], expect.anything());
  });

  it('marks a private or hidden event after its title and in its row name (#2000)', () => {
    renderPhone({
      events: [
        makeEvent('p', '2026-09-09T09:00:00', { privacy: 'private' }),
        makeEvent('s', '2026-09-09T10:00:00', { privacy: 'secret' }),
        makeEvent('o', '2026-09-09T14:00:00', { privacy: 'public' }),
      ],
    });
    const rows = [...document.querySelectorAll('[data-agenda-day="2026-09-09"] button[aria-label]')].map((b) => b.getAttribute('aria-label'));
    expect(rows).toEqual(['Event p, 09:00, form.visibility_private', 'Event s, 10:00, form.visibility_secret', 'Event o, 14:00']);
    expect(screen.getByText('Event p').nextElementSibling).toHaveAttribute('data-event-privacy', 'private');
    expect(screen.getByText('Event s').nextElementSibling).toHaveAttribute('data-event-privacy', 'secret');
    expect(screen.getByText('Event o').nextElementSibling).toBeNull();
  });

  it('offers Reply on an open invitation beside the place, not inside the row button', () => {
    const invite = makeEvent('i', '2026-09-10T09:00:00', {
      organizerCalendarAddress: 'mailto:boss@example.com',
      participants: {
        boss: { '@type': 'Participant', email: 'boss@example.com', calendarAddress: 'mailto:boss@example.com', roles: { owner: true }, participationStatus: 'accepted' },
        me: { '@type': 'Participant', email: 'me@example.com', calendarAddress: 'mailto:me@example.com', roles: { attendee: true }, participationStatus: 'needs-action', expectReply: true },
      },
    } as never);
    const onReplyEvent = vi.fn();
    renderPhone({ events: [invite], currentUserEmails: ['me@example.com'], onReplyEvent });
    const reply = document.querySelector<HTMLButtonElement>('[data-reply-marker]')!;
    expect(reply).toHaveTextContent('reply');
    expect(reply.closest('button[aria-label]')).toBeNull();
    fireEvent.click(reply);
    expect(onReplyEvent).toHaveBeenCalledWith(reply, invite);
  });
});

describe('weekStripDots', () => {
  it('counts a multi-day event on each of its days in the week, and stops at three', () => {
    const monday = new Date(2026, 8, 7);
    const dot = { color: '#000', hollow: false };
    const trip = makeEvent('t', '2026-09-05T00:00:00', { showWithoutTime: true, duration: 'P4D' } as never);
    const many = [1, 2, 3, 4].map((n) => makeEvent(`m${n}`, `2026-09-11T0${n}:00:00`));
    const dots = weekStripDots(monday, [trip, ...many], () => dot);
    // 5 to 8 September: Monday and Tuesday of this week.
    expect(dots.get('2026-09-07')).toHaveLength(1);
    expect(dots.get('2026-09-08')).toHaveLength(1);
    expect(dots.get('2026-09-09')).toHaveLength(0);
    expect(dots.get('2026-09-11')).toHaveLength(3);
    expect([...dots.keys()]).toHaveLength(7);
  });
});
