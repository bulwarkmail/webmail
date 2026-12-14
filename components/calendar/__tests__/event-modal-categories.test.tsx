import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventModal } from '../event-modal';
import { useCalendarStore } from '@/stores/calendar-store';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';

// Categories on an event (#1820): the editor shows and writes event.keywords,
// and leaves them out of a save that did not change them, so the categories
// other clients set stay as they are. An event with categories opens with
// More options shown, where the field sits.

const rights = {
  mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: true, mayWriteOwn: true,
  mayUpdatePrivate: true, mayRSVP: true, mayShare: true, mayDelete: true,
};
const own = { id: 'own', name: 'Personal', color: '#123456', isDefault: true, myRights: rights } as unknown as Calendar;

const event = {
  id: 'e1', uid: 'u1', '@type': 'Event', title: 'Dentist', description: '', start: '2026-11-20T10:00:00',
  duration: 'PT1H', timeZone: 'Europe/Berlin', showWithoutTime: false, calendarIds: { own: true },
  participants: null, alerts: null, recurrenceRules: null, freeBusyStatus: 'busy', privacy: 'public',
  keywords: { Privat: true, '': true },
} as unknown as CalendarEvent;

async function savedData(onSave: ReturnType<typeof vi.fn>): Promise<Partial<CalendarEvent>> {
  fireEvent.click(screen.getByText('form.save'));
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  return onSave.mock.calls[0][0];
}

const field = () => screen.getByLabelText('categories');

afterEach(() => useCalendarStore.setState({ events: [] }));

describe('EventModal categories', () => {
  it('shows the categories as chips in the editor, without the blank one', () => {
    render(<EventModal event={event} startInEditMode calendars={[own]} onSave={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText('Privat')).toBeTruthy();
    expect(screen.getAllByLabelText(/^remove_category/)).toHaveLength(1);
  });

  it('shows the categories when the event is opened to read', () => {
    render(<EventModal event={event} calendars={[own]} onSave={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByTestId('event-categories').textContent).toBe('Privat');
  });

  it('adds a category with Enter, and keeps the blank one', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<EventModal event={event} startInEditMode calendars={[own]} onSave={onSave} onClose={vi.fn()} />);
    fireEvent.change(field(), { target: { value: 'Arzt' } });
    fireEvent.keyDown(field(), { key: 'Enter' });

    const data = await savedData(onSave);
    expect(data.keywords).toEqual({ '': true, Privat: true, Arzt: true });
  });

  it('saves a category typed but not added, in the spelling the calendar already uses', async () => {
    useCalendarStore.setState({ events: [{ ...event, id: 'e2', keywords: { Familie: true } }] });
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<EventModal event={event} startInEditMode calendars={[own]} onSave={onSave} onClose={vi.fn()} />);
    fireEvent.change(field(), { target: { value: 'familie' } });

    const data = await savedData(onSave);
    expect(data.keywords).toEqual({ '': true, Privat: true, Familie: true });
  });

  it('clears the categories when the last one is removed', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const one = { ...event, keywords: { Privat: true } } as CalendarEvent;
    render(<EventModal event={one} startInEditMode calendars={[own]} onSave={onSave} onClose={vi.fn()} />);
    fireEvent.click(screen.getByLabelText('remove_category'));

    const data = await savedData(onSave);
    expect(data.keywords).toBeNull();
  });

  it('leaves the categories out of an edit that did not change them', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    // A comma inside a category: the field would split it, so only a change of the field may write.
    const comma = { ...event, keywords: { 'Wichtig, Important': true } } as CalendarEvent;
    render(<EventModal event={comma} startInEditMode calendars={[own]} onSave={onSave} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('form.title'), { target: { value: 'Dentist again' } });

    const data = await savedData(onSave);
    expect('keywords' in data).toBe(false);
  });

  it('gives a copy the categories of the event it was made from', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<EventModal copyOf={event} calendars={[own]} defaultCalendarId="own" onSave={onSave} onClose={vi.fn()} />);

    const data = await savedData(onSave);
    expect(data.keywords).toEqual({ Privat: true });
  });
});
