import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CalendarEvent } from '@/lib/jmap/types';
import { useCalendarDetails } from '../use-calendar-details';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

function details() {
  const setDetailEvent = vi.fn();
  const editors = {
    showEventModal: false, editEvent: null, detailEvent: null, setDetailEvent, setDetailAnchorRect: vi.fn(), detailPinned: false,
    setDetailPinned: vi.fn(), setDeleteAsk: vi.fn(), detailPinnedRef: { current: false }, quickDraft: null, setQuickDraft: vi.fn(), showTaskModal: false,
  };
  const { result } = renderHook(() => useCalendarDetails(
    { isMobile: false } as never, { calendarHoverPreview: 'delay-500ms' } as never, editors as never, { openEditModal: vi.fn() } as never,
  ));
  const opened = () => setDetailEvent.mock.calls.filter(([event]) => event !== null).length;
  return { result, opened };
}

const event = { id: 'e1' } as CalendarEvent;

it('opens the card of an event the pointer rests on', () => {
  const { result, opened } = details();
  act(() => { result.current.handleHoverEvent(event, new DOMRect()); vi.advanceTimersByTime(600); });
  expect(opened()).toBe(1);
});

// It opened over the next day, and the drop there did nothing.
it('opens no card once the event is being dragged', () => {
  const { result, opened } = details();
  const card = document.createElement('button');
  card.dataset.eventId = 'e1';
  document.body.appendChild(card);
  act(() => {
    result.current.handleHoverEvent(event, new DOMRect());
    vi.advanceTimersByTime(200);
    card.dispatchEvent(new Event('dragstart', { bubbles: true }));
    vi.advanceTimersByTime(1000);
  });
  expect(opened()).toBe(0);
});

it('holds the hover card back after switching from month to day until the pointer moves (#2537)', () => {
  const setDetailEvent = vi.fn();
  const editors = {
    showEventModal: false, editEvent: null, detailEvent: null, setDetailEvent, setDetailAnchorRect: vi.fn(), detailPinned: false,
    setDetailPinned: vi.fn(), setDeleteAsk: vi.fn(), detailPinnedRef: { current: false }, quickDraft: null, setQuickDraft: vi.fn(), showTaskModal: false,
  };
  const { result, rerender } = renderHook(
    ({ viewMode }) => useCalendarDetails(
      { isMobile: false } as never,
      { calendarHoverPreview: 'instant', selectedDate: new Date(2026, 11, 28) } as never,
      editors as never,
      { openEditModal: vi.fn() } as never,
      { normalizedViewMode: viewMode },
    ),
    { initialProps: { viewMode: 'month' as const } },
  );
  window.dispatchEvent(new MouseEvent('pointermove', { clientX: 120, clientY: 120 }));
  rerender({ viewMode: 'day' as never });
  act(() => { result.current.handleHoverEvent(event, new DOMRect()); });
  expect(setDetailEvent).not.toHaveBeenCalled();
  window.dispatchEvent(new MouseEvent('pointermove', { clientX: 160, clientY: 160 }));
  act(() => { result.current.handleHoverEvent(event, new DOMRect()); });
  expect(setDetailEvent).toHaveBeenCalledWith(event);
});
