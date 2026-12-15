import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ScheduleSendDialog } from '../schedule-send-dialog';

// Schedule send (composer) and Reschedule (Scheduled folder) pick the time in
// one dialog: a real dialog that takes the focus, keeps Tab inside and closes
// on Escape (R4), with the presets and a date-time field.

describe('ScheduleSendDialog', () => {
  it('is a dialog that closes on Escape', () => {
    const onClose = vi.fn();
    render(<ScheduleSendDialog isOpen onClose={onClose} onSchedule={vi.fn()} supported />);
    const dialog = screen.getByRole('dialog', { name: 'schedule_send' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('schedules a preset in one click', () => {
    const onSchedule = vi.fn();
    render(<ScheduleSendDialog isOpen onClose={vi.fn()} onSchedule={onSchedule} supported />);
    fireEvent.click(screen.getByText('schedule_preset.tomorrow_morning'));
    expect(onSchedule).toHaveBeenCalledTimes(1);
    expect(new Date(onSchedule.mock.calls[0][0]).getHours()).toBe(8);
  });

  it('does not schedule the last date when the typed one cannot be read', () => {
    const onSchedule = vi.fn();
    render(<ScheduleSendDialog isOpen onClose={vi.fn()} onSchedule={onSchedule} supported title="reschedule_send" />);
    const date = within(screen.getByRole('dialog')).getByLabelText('date_of') as HTMLInputElement;
    fireEvent.change(date, { target: { value: '31/02/2031' } });
    fireEvent.blur(date);
    fireEvent.click(screen.getByRole('button', { name: 'reschedule_send' }));
    expect(onSchedule).not.toHaveBeenCalled();
    expect(date.checkValidity()).toBe(false);
  });

  it('refuses a time in the past and says why', () => {
    const onSchedule = vi.fn();
    render(<ScheduleSendDialog isOpen onClose={vi.fn()} onSchedule={onSchedule} supported title="reschedule_send" />);
    fireEvent.change(within(screen.getByRole('dialog')).getByLabelText('date_of'), { target: { value: '2020-01-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'reschedule_send' }));
    expect(onSchedule).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('schedule_send_future');
  });
});
