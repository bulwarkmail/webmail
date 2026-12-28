import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useCalendarStore } from '../calendar-store';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Calendar } from '@/lib/jmap/types';
import { makeCalendar } from './helpers/calendars';

const names = () => useCalendarStore.getState().calendars.map((c) => c.name);

beforeEach(() => {
  useCalendarStore.setState({ calendars: [], selectedCalendarIds: [], error: null });
});

describe('calendar order', () => {
  it('fetchCalendars lists the calendars by sortOrder, not in server order', async () => {
    const client = {
      getAllCalendarsWithFailures: vi.fn().mockResolvedValue({
        calendars: [
          makeCalendar({ id: 'b', name: 'Default', sortOrder: 20 }),
          makeCalendar({ id: 'n', name: 'Holidays', sortOrder: 30 }),
          makeCalendar({ id: 'e', name: 'Work', sortOrder: 1 }),
        ],
        failedAccountIds: [],
      }),
    } as unknown as IJMAPClient;

    await useCalendarStore.getState().fetchCalendars(client);

    expect(names()).toEqual(['Work', 'Default', 'Holidays']);
  });

  it('updateCalendar re-sorts when a calendar is renamed', async () => {
    useCalendarStore.setState({
      calendars: [makeCalendar({ id: 'a', name: 'Alpha' }), makeCalendar({ id: 'b', name: 'Beta' })],
    });
    const client = { updateCalendar: vi.fn().mockResolvedValue(undefined) } as unknown as IJMAPClient;

    await useCalendarStore.getState().updateCalendar(client, 'a', { name: 'Zulu' });

    expect(names()).toEqual(['Beta', 'Zulu']);
  });

  it('reorderCalendars writes only the sortOrders that change and re-sorts at once', async () => {
    useCalendarStore.setState({
      calendars: [
        makeCalendar({ id: 'a', name: 'A', sortOrder: 1 }),
        makeCalendar({ id: 'b', name: 'B', sortOrder: 2 }),
        makeCalendar({ id: 'c', name: 'C', sortOrder: 3 }),
      ],
    });
    const updateCalendar = vi.fn().mockResolvedValue(undefined);
    const client = { updateCalendar } as unknown as IJMAPClient;

    const done = useCalendarStore.getState().reorderCalendars(client, ['c', 'a', 'b']);
    // Optimistic: the new order shows before the server answers.
    expect(names()).toEqual(['C', 'A', 'B']);
    await done;

    expect(updateCalendar.mock.calls).toEqual([
      ['c', { sortOrder: 1 }, undefined],
      ['a', { sortOrder: 2 }, undefined],
      ['b', { sortOrder: 3 }, undefined],
    ]);
    expect(useCalendarStore.getState().calendars.map((c) => c.sortOrder)).toEqual([1, 2, 3]);
  });

  it('reorderCalendars sends shared-account calendars their raw id and account', async () => {
    useCalendarStore.setState({
      calendars: [
        makeCalendar({ id: 'x:a', originalId: 'a', name: 'A', sortOrder: 1, isShared: true, accountId: 'x' }),
        makeCalendar({ id: 'x:b', originalId: 'b', name: 'B', sortOrder: 2, isShared: true, accountId: 'x' }),
      ],
    });
    const updateCalendar = vi.fn().mockResolvedValue(undefined);

    await useCalendarStore.getState().reorderCalendars({ updateCalendar } as unknown as IJMAPClient, ['x:b', 'x:a']);

    expect(updateCalendar.mock.calls).toEqual([
      ['b', { sortOrder: 1 }, 'x'],
      ['a', { sortOrder: 2 }, 'x'],
    ]);
  });

  it('after a failed write, shows the order the server holds and rethrows', async () => {
    useCalendarStore.setState({
      calendars: [
        makeCalendar({ id: 'a', name: 'A', sortOrder: 1 }),
        makeCalendar({ id: 'b', name: 'B', sortOrder: 2 }),
        makeCalendar({ id: 'c', name: 'C', sortOrder: 3 }),
      ],
    });
    const updateCalendar = vi.fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('forbidden'));
    const client = { updateCalendar } as unknown as IJMAPClient;

    await expect(useCalendarStore.getState().reorderCalendars(client, ['c', 'a', 'b'])).rejects.toThrow('forbidden');

    // c got sortOrder 1 (saved), a kept 1, b kept 2: c and a tie, sorted by name.
    expect(useCalendarStore.getState().calendars.map((c) => [c.id, c.sortOrder])).toEqual([
      ['a', 1], ['c', 1], ['b', 2],
    ]);
    expect(useCalendarStore.getState().error).toBe('Failed to reorder calendars');
  });

  it('reorderCalendars does nothing when the order is unchanged', async () => {
    useCalendarStore.setState({ calendars: [makeCalendar({ id: 'a', sortOrder: 1 }), makeCalendar({ id: 'b', sortOrder: 2 })] });
    const updateCalendar = vi.fn();

    await useCalendarStore.getState().reorderCalendars({ updateCalendar } as unknown as IJMAPClient, ['a', 'b']);

    expect(updateCalendar).not.toHaveBeenCalled();
  });
});

describe('new calendars after a reorder', () => {
  it('createCalendar puts a new calendar after the reordered own calendars', async () => {
    useCalendarStore.setState({
      calendars: [
        makeCalendar({ id: 'a', name: 'A', sortOrder: 1 }),
        makeCalendar({ id: 'b', name: 'B', sortOrder: 2 }),
        makeCalendar({ id: 's', name: 'Shared', sortOrder: 9, isShared: true, accountId: 'other' }),
      ],
    });
    const createCalendar = vi.fn(async (c: Partial<Calendar>) => makeCalendar({ ...c, id: 'n' }));
    const client = { createCalendar } as unknown as IJMAPClient;

    await useCalendarStore.getState().createCalendar(client, { name: 'Aardvark' });

    expect(createCalendar.mock.calls[0][0]).toMatchObject({ name: 'Aardvark', sortOrder: 3 });
    expect(names()).toEqual(['A', 'B', 'Aardvark', 'Shared']);
  });

  it('createCalendar leaves sortOrder unset while nothing was reordered', async () => {
    useCalendarStore.setState({ calendars: [makeCalendar({ id: 'a', name: 'A' })] });
    const createCalendar = vi.fn(async (c: Partial<Calendar>) => makeCalendar({ ...c, id: 'n' }));
    const client = { createCalendar } as unknown as IJMAPClient;

    await useCalendarStore.getState().createCalendar(client, { name: 'B' });

    expect(createCalendar.mock.calls[0][0]).not.toHaveProperty('sortOrder');
  });
});
