import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CalendarEvent } from '@/lib/jmap/types';
import { useSettingsStore } from '@/stores/settings-store';
import { CalendarDayView } from '../calendar-day-view';
import { CalendarWeekView } from '../calendar-week-view';

const renderCard = vi.hoisted(() => vi.fn());
vi.mock('../event-card', () => ({
  EventCard: ({ event, onClick }: { event: CalendarEvent; onClick: () => void }) => {
    renderCard(event.id);
    return <button onClick={onClick}>{event.title}</button>;
  },
}));

const event = (id: string, start: string) => ({
  id, title: id, start, duration: 'PT30M', calendarIds: { work: true },
}) as unknown as CalendarEvent;

const originalZone = useSettingsStore.getState().timeZone;
beforeEach(() => { renderCard.mockClear(); useSettingsStore.setState({ timeZone: 'UTC' }); });
afterEach(() => { useSettingsStore.setState({ timeZone: originalZone }); });

describe.each([CalendarDayView, CalendarWeekView])('%s', (View) => {
  it('redraws only the day of a changed event and uses current handlers on its neighbour', () => {
    const monday = event('Monday', '2026-09-07T10:00:00');
    const tuesday = event('Tuesday', '2026-09-08T10:00:00');
    const date = new Date(2026, 8, 7);
    const props = {
      selectedDate: date, focus: { date, nonce: 0 }, rangeStart: date, rangeEnd: new Date(2026, 8, 8),
      windowKey: 'week', onSelectDate: vi.fn(), onCreateAtTime: vi.fn(), calendars: [],
    };
    const first = vi.fn();
    const next = vi.fn();
    const { rerender } = render(<View {...props} events={[monday, tuesday]} onSelectEvent={first} />);
    expect(renderCard).toHaveBeenCalledWith('Tuesday');
    renderCard.mockClear();
    rerender(<View {...props} events={[{ ...monday, title: 'Edited' }, tuesday]} onSelectEvent={next} />);
    expect(screen.getByText('Edited')).toBeTruthy();
    expect(renderCard).toHaveBeenCalledWith('Monday');
    expect(renderCard).not.toHaveBeenCalledWith('Tuesday');
    fireEvent.click(screen.getByText('Tuesday'));
    expect(first).not.toHaveBeenCalled();
    expect(next.mock.calls[0][0]).toBe(tuesday);
  });
});
