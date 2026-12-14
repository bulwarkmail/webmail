import { render, fireEvent, cleanup, act } from '@testing-library/react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { CalendarWeekView } from '../calendar-week-view';
import { CalendarDayView } from '../calendar-day-view';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';

// #1874: a click in the lower half of an hour started the new event on the
// full hour all the same.

const calendars = [{ id: 'cal-1', name: 'Work', color: '#123456' }] as unknown as Calendar[];

/** The 11:00 slot of 9 September, laid out 60 px tall from y = 600. */
function slotAt11(width = 100): HTMLElement {
  const slot = document.querySelector<HTMLElement>('[data-slot="2026-09-09T11"]');
  if (!slot) throw new Error('no 11:00 slot');
  slot.getBoundingClientRect = () => ({ top: 600, bottom: 660, height: 60, left: 0, right: width, width, x: 0, y: 600, toJSON: () => ({}) });
  return slot;
}

function renderWeek(onCreateAtTime = vi.fn(), events: CalendarEvent[] = [], isMobile = false) {
  render(
    <CalendarWeekView
      focus={{ date: new Date(2026, 8, 9), nonce: 0 }}
      windowKey="week:2026-09-07"
      rangeStart={new Date(2026, 8, 7)}
      rangeEnd={new Date(2026, 8, 13)}
      selectedDate={new Date(2026, 8, 9)}
      events={events}
      calendars={calendars}
      isMobile={isMobile}
      onSelectDate={vi.fn()}
      onSelectEvent={vi.fn()}
      onCreateAtTime={onCreateAtTime}
    />,
  );
  return onCreateAtTime;
}

function renderDay(onCreateAtTime = vi.fn(), events: CalendarEvent[] = []) {
  render(
    <CalendarDayView
      focus={{ date: new Date(2026, 8, 9), nonce: 0 }}
      windowKey="day:2026-09-09"
      rangeStart={new Date(2026, 8, 9)}
      rangeEnd={new Date(2026, 8, 9)}
      selectedDate={new Date(2026, 8, 9)}
      events={events}
      calendars={calendars}
      onSelectEvent={vi.fn()}
      onCreateAtTime={onCreateAtTime}
    />,
  );
  return onCreateAtTime;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('clicking an empty hour (#1874)', () => {
  it('starts the event at half past in the lower half of the hour, in the week view', () => {
    const onCreateAtTime = renderWeek();
    fireEvent.click(slotAt11(), { clientY: 645 });
    act(() => vi.advanceTimersByTime(300));
    expect(onCreateAtTime).toHaveBeenCalledTimes(1);
    expect(onCreateAtTime.mock.calls[0][0]).toEqual(new Date(2026, 8, 9, 11, 30));
  });

  it('keeps the full hour in the upper half', () => {
    const onCreateAtTime = renderWeek();
    fireEvent.click(slotAt11(), { clientY: 610 });
    act(() => vi.advanceTimersByTime(300));
    expect(onCreateAtTime.mock.calls[0][0]).toEqual(new Date(2026, 8, 9, 11, 0));
  });

  it('starts at half past on a double click in the lower half, in the day view', () => {
    const onCreateAtTime = renderDay();
    const slot = slotAt11();
    fireEvent.click(slot, { clientY: 650 });
    fireEvent.click(slot, { clientY: 650 });
    fireEvent.doubleClick(slot, { clientY: 650 });
    act(() => vi.advanceTimersByTime(300));
    expect(onCreateAtTime).toHaveBeenCalledTimes(1);
    expect(onCreateAtTime.mock.calls[0][0]).toEqual(new Date(2026, 8, 9, 11, 30));
  });
});

describe('clicking beside timed events (#2011)', () => {
  const events = ['Meeting', 'Reminder'].map((title) => ({
    id: title, '@type': 'Event', uid: title, title, start: '2026-09-09T11:00:00',
    duration: 'PT1H', timeZone: null, showWithoutTime: false, calendarIds: { 'cal-1': true },
  }) as unknown as CalendarEvent);

  it.each([
    { view: 'day', paneWidth: 264, renderView: renderDay },
    { view: 'week', paneWidth: 1456, renderView: renderWeek },
  ])('creates at 11:30 in the occupied hour in a wide $view column', ({ paneWidth, renderView }) => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(paneWidth);
    const onCreateAtTime = renderView(vi.fn(), events);
    const slot = slotAt11(200);
    const boxes = slot.parentElement!.querySelectorAll<HTMLElement>(':scope > [data-calendar-event]');

    expect(Array.from(boxes, ({ style }) => [style.insetInlineStart, style.width])).toEqual([
      ['0%', 'calc(50% - 6px)'],
      ['calc(50% - 6px)', 'calc(50% - 6px)'],
    ]);

    fireEvent.click(slot, { clientX: 194, clientY: 645 });
    act(() => vi.advanceTimersByTime(300));
    expect(onCreateAtTime).toHaveBeenCalledTimes(1);
    expect(onCreateAtTime.mock.calls[0][0]).toEqual(new Date(2026, 8, 9, 11, 30));
  });

  it('keeps the full width of an occupied column in the phone week view', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(390);
    renderWeek(vi.fn(), events.slice(0, 1), true);
    const box = slotAt11().parentElement!.querySelector<HTMLElement>(':scope > [data-calendar-event]');

    expect(box?.style.width).toBe('100%');
  });
});
