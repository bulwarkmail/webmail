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

  describe('as a popover at the button', () => {
    const anchorRect = { top: 700, bottom: 730, left: 400, right: 500, width: 100, height: 30 };
    const open = (onClose = vi.fn()) => {
      const onSchedule = vi.fn();
      render(<ScheduleSendDialog isOpen onClose={onClose} onSchedule={onSchedule} supported anchorRect={anchorRect} confirmLabel="confirm" />);
      return { onSchedule, onClose, date: screen.getByLabelText('date_of') as HTMLInputElement, time: screen.getByLabelText('time_of') as HTMLInputElement };
    };

    it('takes the date and time typed into it', () => {
      const { onSchedule, date, time } = open();
      fireEvent.change(date, { target: { value: '2031-03-04' } });
      fireEvent.change(time, { target: { value: '17:30' } });
      fireEvent.click(screen.getByRole('button', { name: 'confirm' }));
      expect(onSchedule).toHaveBeenCalledWith(new Date('2031-03-04T17:30').toISOString());
    });

    it('does not schedule a date it cannot read', () => {
      const { onSchedule, date } = open();
      fireEvent.change(date, { target: { value: '31/02/2031' } });
      fireEvent.blur(date);
      fireEvent.click(screen.getByRole('button', { name: 'confirm' }));
      expect(onSchedule).not.toHaveBeenCalled();
    });

    it('stays open when Escape closes the calendar in it', () => {
      const { onClose } = open();
      fireEvent.click(screen.getByRole('button', { name: 'due_pick' }));
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getAllByRole('dialog')).toHaveLength(1);
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      expect(onClose).toHaveBeenCalled();
    });
  });
});
