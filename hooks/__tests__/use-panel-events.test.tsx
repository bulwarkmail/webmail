import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { usePanelEventColor, usePanelEvents, type PanelAccount } from '../use-panel-events';
import { useCalendarStore } from '@/stores/calendar-store';

const event = (id: string, calendar = 'c') => ({ id, title: id, start: '2026-12-24T10:00:00', duration: 'PT1H', calendarIds: { [calendar]: true } });
const day = new Date(2026, 11, 24);

describe('usePanelEvents', () => {
  beforeEach(() => {
    useCalendarStore.setState({ calendars: [], selectedCalendarIds: [], events: [event('grid')] as never, dateRange: null });
  });

  it('loads its own days, leaves the calendar app\'s events alone, and shows only the calendars ticked there', async () => {
    const query = vi.fn(async () => [event('a'), event('b', 'hidden')]);
    const accounts = [{ client: { queryAllCalendarEvents: query }, login: null }] as unknown as PanelAccount[];
    useCalendarStore.setState({ selectedCalendarIds: ['c'] });
    const { result } = renderHook(() => usePanelEvents(accounts, day, day));
    await waitFor(() => expect(result.current.events.map((e) => e.id)).toEqual(['a']));
    expect(query).toHaveBeenCalledWith({ after: '2026-12-24T00:00:00', before: '2026-12-24T23:59:59' });
    expect(useCalendarStore.getState().events.map((e) => e.id)).toEqual(['grid']);
  });

  it('keeps what it had when a load fails, and says so', async () => {
    const query = vi.fn(async () => [event('a')]);
    const accounts = [{ client: { queryAllCalendarEvents: query }, login: null }] as unknown as PanelAccount[];
    const { result } = renderHook(() => usePanelEvents(accounts, day, day));
    await waitFor(() => expect(result.current.events).toHaveLength(1));
    query.mockRejectedValueOnce(new Error('gone'));
    await act(() => result.current.reload());
    expect(result.current.failed).toBe(true);
    expect(result.current.events).toHaveLength(1);
  });
});

describe('usePanelEventColor', () => {
  it('draws an event whose colour is no colour in its calendar\'s', () => {
    useCalendarStore.setState({ calendars: [{ id: 'c', color: '#00aa00' }] as never });
    const { result } = renderHook(() => usePanelEventColor());
    expect(result.current({ ...event('a'), color: 'notacolor' } as never)).toBe('#00aa00');
  });
});
