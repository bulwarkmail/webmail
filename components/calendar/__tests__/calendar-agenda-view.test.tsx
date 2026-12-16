import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CalendarAgendaView } from '../calendar-agenda-view';
import type { CalendarEvent, Calendar } from '@/lib/jmap/types';
import { useSettingsStore } from '@/stores/settings-store';

// The agenda is an infinite list (#759): a "show earlier" trigger at the
// top, a sentinel at the bottom that widens the window when it scrolls into
// view, and a "Today" anchor row only while today is part of the window.

vi.mock('@/hooks/use-display-date-formatter', () => ({
  useDisplayDateFormatter: () => ({ dateTime: (d: Date) => d.toISOString().slice(0, 10) }),
}));

type IOCallback = (entries: Array<{ isIntersecting: boolean }>) => void;
let observerCallbacks: IOCallback[] = [];
let observed: Element[] = [];

class FakeIntersectionObserver {
  constructor(cb: IOCallback) { observerCallbacks.push(cb); }
  observe(el: Element) { observed.push(el); }
  disconnect() {}
  unobserve() {}
}

const calendars = [{ id: 'cal-1', name: 'Work', color: '#123456' }] as unknown as Calendar[];

function makeEvent(id: string, start: string): CalendarEvent {
  return {
    id,
    '@type': 'Event',
    uid: id,
    title: 'Event ' + id,
    start,
    duration: 'PT1H',
    showWithoutTime: false,
    calendarIds: { 'cal-1': true },
  } as unknown as CalendarEvent;
}

type Props = React.ComponentProps<typeof CalendarAgendaView>;

function baseProps(overrides: Partial<Props> = {}): Props {
  return {
    focus: { date: new Date(2026, 8, 9), nonce: 0 },
    windowKey: 'agenda:2026-09-09',
    events: [],
    calendars,
    rangeStart: new Date(2026, 8, 9),
    rangeEnd: new Date(2026, 9, 9),
    onSelectEvent: vi.fn(),
    ...overrides,
  };
}

function renderView(overrides: Partial<Props> = {}) {
  return render(<CalendarAgendaView {...baseProps(overrides)} />);
}

describe('CalendarAgendaView infinite scroll', () => {
  it('shows one empty state with a create button when the window holds no events', () => {
    const onCreateEvent = vi.fn();
    renderView({ events: [], onCreateEvent });
    expect(screen.queryByText('events.today_header')).toBeNull();
    screen.getByRole('button', { name: 'events.new_event' }).click();
    expect(onCreateEvent).toHaveBeenCalled();
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 8, 9, 10, 0, 0));
    observerCallbacks = [];
    observed = [];
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('loads earlier days from the top button, once per fetch', () => {
    const onExtendStart = vi.fn();
    const { rerender } = renderView({ onExtendStart });

    fireEvent.click(screen.getByText('events.agenda_show_earlier'));
    expect(onExtendStart).toHaveBeenCalledTimes(1);

    // A second request while the first is still outstanding is ignored ...
    fireEvent.click(screen.getByText('events.agenda_show_earlier'));
    expect(onExtendStart).toHaveBeenCalledTimes(1);

    // ... until the fetch has come and gone.
    const wider = { rangeStart: new Date(2026, 7, 10), onExtendStart };
    rerender(<CalendarAgendaView {...baseProps({ ...wider, isLoading: true })} />);
    rerender(<CalendarAgendaView {...baseProps({ ...wider, isLoading: false })} />);
    fireEvent.click(screen.getByText('events.agenda_show_earlier'));
    expect(onExtendStart).toHaveBeenCalledTimes(2);
  });

  it('loads earlier days when wheeling up while already at the top', () => {
    const onExtendStart = vi.fn();
    const { container } = renderView({ onExtendStart });
    const scroller = container.firstElementChild as HTMLElement;

    fireEvent.wheel(scroller, { deltaY: 40 });
    expect(onExtendStart).not.toHaveBeenCalled();

    fireEvent.wheel(scroller, { deltaY: -40 });
    expect(onExtendStart).toHaveBeenCalledTimes(1);
  });

  it('shows the window start instead of the button once the past limit is reached', () => {
    renderView({ onExtendStart: undefined });
    expect(screen.queryByText('events.agenda_show_earlier')).toBeNull();
    expect(screen.getByText('events.agenda_range_start')).toBeInTheDocument();
  });

  it('widens the future when the bottom sentinel becomes visible, once per fetch', () => {
    const onExtendEnd = vi.fn();
    const { rerender } = renderView({ onExtendEnd });

    // Before the first fetch for this window has completed, the rows on
    // screen are stale (or absent) and a visible sentinel must not grow it.
    expect(observed).toHaveLength(0);
    rerender(<CalendarAgendaView {...baseProps({ onExtendEnd, isLoading: true })} />);
    rerender(<CalendarAgendaView {...baseProps({ onExtendEnd, isLoading: false })} />);

    expect(observed).toContain(screen.getByTestId('agenda-bottom-sentinel'));
    observerCallbacks.at(-1)?.([{ isIntersecting: true }]);
    expect(onExtendEnd).toHaveBeenCalledTimes(1);

    // The window already grew but the fetch has not flipped the loading flag
    // yet: a re-created observer that still sees the sentinel must not
    // extend a second time.
    const wider = { rangeEnd: new Date(2026, 10, 9), onExtendEnd };
    rerender(<CalendarAgendaView {...baseProps(wider)} />);
    observerCallbacks.at(-1)?.([{ isIntersecting: true }]);
    expect(onExtendEnd).toHaveBeenCalledTimes(1);

    // Once that fetch has finished, the next sighting extends again.
    rerender(<CalendarAgendaView {...baseProps({ ...wider, isLoading: true })} />);
    rerender(<CalendarAgendaView {...baseProps({ ...wider, isLoading: false })} />);
    observerCallbacks.at(-1)?.([{ isIntersecting: true }]);
    expect(onExtendEnd).toHaveBeenCalledTimes(2);
  });

  it('does not observe the sentinel while a fetch is in flight or at the future limit', () => {
    renderView({ onExtendEnd: vi.fn(), isLoading: true });
    expect(observerCallbacks).toHaveLength(0);
    cleanup();

    renderView({ onExtendEnd: undefined });
    expect(observerCallbacks).toHaveLength(0);
    expect(screen.getByText('events.agenda_range_end')).toBeInTheDocument();
  });

  it('only anchors a "Today" row when today lies inside the loaded window', () => {
    renderView({ events: [makeEvent('b', '2026-09-20T09:00:00')] });
    expect(screen.getByText('events.today_header')).toBeInTheDocument();
    cleanup();

    renderView({
      focus: { date: new Date(2026, 0, 1), nonce: 1 },
      rangeStart: new Date(2026, 0, 1),
      rangeEnd: new Date(2026, 1, 1),
      events: [makeEvent('a', '2026-01-05T09:00:00')],
    });
    expect(screen.queryByText('events.today_header')).toBeNull();
    expect(screen.getByText('Event a')).toBeInTheDocument();
  });

  it('groups events by day in chronological order', () => {
    renderView({
      events: [makeEvent('later', '2026-09-20T09:00:00'), makeEvent('sooner', '2026-09-12T09:00:00')],
    });
    const titles = screen.getAllByText(/^Event /).map((el) => el.textContent);
    expect(titles).toEqual(['Event sooner', 'Event later']);
  });

  it('strikes through events the user declined (#1110)', () => {
    const invite = (id: string, status: string) => ({
      ...makeEvent(id, '2026-09-12T09:00:00'),
      participants: {
        me: { '@type': 'Participant', calendarAddress: 'mailto:me@example.com', participationStatus: status },
      },
    }) as unknown as CalendarEvent;
    renderView({
      events: [invite('declined', 'declined'), invite('accepted', 'accepted')],
      currentUserEmails: ['me@example.com'],
    });
    expect(screen.getByText('Event declined')).toHaveClass('line-through');
    expect(screen.getByText('Event declined')).toHaveClass('text-muted-foreground');
    expect(screen.getByText('Event accepted')).not.toHaveClass('line-through');
  });

  it('marks private and hidden events after their title, and leaves public ones alone (#2000)', () => {
    const withPrivacy = (id: string, privacy: CalendarEvent['privacy']) =>
      ({ ...makeEvent(id, '2026-09-12T09:00:00'), privacy }) as CalendarEvent;
    renderView({ events: [withPrivacy('private', 'private'), withPrivacy('secret', 'secret'), withPrivacy('public', 'public')] });
    const iconAfter = (title: string) => screen.getByText(title).nextElementSibling;
    expect(iconAfter('Event private')).toBe(screen.getByRole('img', { name: 'form.visibility_private' }));
    expect(iconAfter('Event secret')).toBe(screen.getByRole('img', { name: 'form.visibility_secret' }));
    expect(screen.getAllByRole('img')).toHaveLength(2);
  });
});

describe('agenda tomorrow label in the display time zone', () => {
  afterEach(() => {
    vi.useRealTimers();
    useSettingsStore.setState({ timeZone: 'auto' });
  });
  it.each([
    { zone: 'Europe/Athens', now: new Date('2026-11-24T22:30:00Z'), expected: true },
    { zone: 'America/Los_Angeles', now: new Date('2026-11-25T00:30:00Z'), expected: false },
    { zone: 'auto', now: new Date(2026, 10, 25, 12), expected: true },
  ])('labels November 26 using $zone', ({ zone, now, expected }) => {
    useSettingsStore.setState({ timeZone: zone });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    const { container } = renderView({
      focus: { date: new Date(2026, 10, 24), nonce: 0 },
      rangeStart: new Date(2026, 10, 24),
      rangeEnd: new Date(2026, 10, 27),
      events: [makeEvent('due', '2026-11-26T09:00:00')],
    });
    const group = container.querySelector('[data-agenda-day="2026-11-26"]');
    expect(group).not.toBeNull();
    expect(Boolean(screen.queryByText('events.tomorrow_header'))).toBe(expected);
    expect(group?.getAttribute('aria-label') === 'events.tomorrow_header').toBe(expected);
  });
});
