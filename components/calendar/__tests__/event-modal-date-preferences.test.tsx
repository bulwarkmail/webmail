import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventModal } from '../event-modal';
import { useSettingsStore } from '@/stores/settings-store';
import type { CalendarEvent } from '@/lib/jmap/types';

const event = {
  id: 'event', uid: 'event', '@type': 'Event', title: 'Planning',
  start: '2026-11-05T10:00:00', duration: 'PT1H', timeZone: null,
  showWithoutTime: false, calendarIds: { cal: true },
  description: '', participants: null, alerts: null, recurrenceRules: null,
} as unknown as CalendarEvent;

function openEditor(overrides: Partial<CalendarEvent> = {}) {
  const onSave = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  render(<EventModal event={{ ...event, ...overrides }} startInEditMode calendars={[]} onSave={onSave} onClose={onClose} />);
  return { onSave, onClose };
}

const initialSettings = useSettingsStore.getState();
afterEach(() => {
  cleanup();
  useSettingsStore.setState({
    dateLocale: initialSettings.dateLocale,
    firstDayOfWeek: initialSettings.firstDayOfWeek,
  });
});

describe('event editor date preferences (#1824)', () => {
  it.each([
    ['en-GB', '05/11/2026'],
    ['en-US', '11/05/2026'],
    ['iso', '2026-11-05'],
  ] as const)('formats both dates using the %s setting', (dateLocale, expected) => {
    useSettingsStore.setState({ dateLocale });
    // An all-day event shows both dates; a timed one only when it ends on another day.
    openEditor({ start: '2026-11-05T00:00:00', duration: 'P1D', showWithoutTime: true });
    expect(screen.getByLabelText('form.start_date')).toHaveValue(expected);
    expect(screen.getByLabelText('form.end_date')).toHaveValue(expected);
  });

  it.each([[1, 'days.mon'], [0, 'days.sun'], [6, 'days.sat']] as const)(
    'starts the picker on the configured weekday (%s)', (firstDayOfWeek, expected) => {
      useSettingsStore.setState({ firstDayOfWeek });
      openEditor();
      fireEvent.click(screen.getAllByRole('button', { name: 'due_pick' })[0]);
      expect(within(screen.getByRole('grid')).getAllByRole('columnheader')[0]).toHaveTextContent(expected);
    },
  );

  it('keeps a timed event on its own clock and moves the end with the selected start', async () => {
    useSettingsStore.setState({ dateLocale: 'en-GB' });
    const { onSave } = openEditor({
      timeZone: 'America/New_York', utcStart: '2026-11-05T15:00:00Z', utcEnd: '2026-11-05T16:00:00Z',
    });
    const trigger = screen.getAllByRole('button', { name: 'due_pick' })[0];
    fireEvent.click(trigger);
    const picker = within(screen.getByRole('dialog', { name: 'form.start_date' }));
    expect(picker.getByRole('button', { name: 'Thursday, November 5, 2026' })).toHaveFocus();
    fireEvent.click(picker.getByRole('button', { name: 'Friday, November 6, 2026' }));
    expect(trigger).toHaveFocus();
    expect(screen.getByLabelText('form.start_date')).toHaveValue('06/11/2026');
    // Still a one-day event: no end date field.
    expect(screen.queryByLabelText('form.end_date')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({
      start: '2026-11-06T10:00:00', timeZone: 'America/New_York', duration: 'PT1H',
    });
  });

  it('keeps the inclusive all-day end when typed and rejects an invalid day', async () => {
    useSettingsStore.setState({ dateLocale: 'en-GB' });
    const { onSave } = openEditor({ start: '2026-11-05T00:00:00', duration: 'P1D', showWithoutTime: true });
    const end = screen.getByLabelText('form.end_date');
    fireEvent.change(end, { target: { value: '31/11/2026' } });
    expect(end).toHaveAttribute('aria-invalid', 'true');
    fireEvent.blur(end);
    expect(end).toHaveValue('05/11/2026');
    fireEvent.change(end, { target: { value: '07/11/2026' } });
    fireEvent.blur(end);
    expect(end).toHaveValue('07/11/2026');

    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({
      start: '2026-11-05T00:00:00', duration: 'P3D', showWithoutTime: true,
    });
  });

  it('closes the date picker with Escape and restores focus without closing the editor', () => {
    const { onClose } = openEditor();
    const trigger = screen.getAllByRole('button', { name: 'due_pick' })[0];
    fireEvent.click(trigger);
    const picker = within(screen.getByRole('dialog', { name: 'form.start_date' }));
    fireEvent.keyDown(picker.getByRole('button', { name: 'Thursday, November 5, 2026' }), { key: 'Escape' });
    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();
  });
});
