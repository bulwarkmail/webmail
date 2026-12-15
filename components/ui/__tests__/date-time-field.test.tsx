import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DateTimeField } from '../date-time-field';
import { useSettingsStore } from '@/stores/settings-store';

function Harness({ initial, onIncomplete }: { initial: string; onIncomplete?: (v: boolean) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <DateTimeField aria-label="Send at" value={value} onChange={setValue} onIncompleteChange={onIncomplete} />
      <output data-testid="value">{value}</output>
    </>
  );
}

const group = () => within(screen.getByRole('group', { name: 'Send at' }));
const date = () => group().getByLabelText('date_of') as HTMLInputElement;
const time = () => group().getByLabelText('time_of') as HTMLInputElement;
const value = () => screen.getByTestId('value').textContent;
const initial = useSettingsStore.getState();

afterEach(() => {
  cleanup();
  useSettingsStore.setState({ dateLocale: initial.dateLocale, timeFormat: initial.timeFormat });
});

describe('DateTimeField: date and time in the app settings', () => {
  it('shows the date and the time in the settings', () => {
    useSettingsStore.setState({ dateLocale: 'en-GB', timeFormat: '12h' });
    render(<Harness initial="2026-11-05T16:30" />);
    expect(date()).toHaveValue('05/11/2026');
    expect(time()).toHaveValue('4:30 PM');
  });

  it('gives a new date a time to start from', () => {
    useSettingsStore.setState({ dateLocale: 'en-GB', timeFormat: '24h' });
    render(<Harness initial="" />);
    fireEvent.change(date(), { target: { value: '06/11/2026' } });
    expect(value()).toBe('2026-11-06T09:00');
    fireEvent.change(time(), { target: { value: '18:45' } });
    expect(value()).toBe('2026-11-06T18:45');
  });

  it('empties both parts when the date is removed', () => {
    useSettingsStore.setState({ dateLocale: 'iso' });
    render(<Harness initial="2026-11-05T16:30" />);
    fireEvent.change(date(), { target: { value: '' } });
    expect(value()).toBe('');
    expect(time()).toHaveValue('');
  });

  it('says when it holds a time without a date', () => {
    const onIncomplete = vi.fn();
    render(<Harness initial="" onIncomplete={onIncomplete} />);
    fireEvent.change(time(), { target: { value: '14:00' } });
    expect(value()).toBe('');
    expect(onIncomplete).toHaveBeenLastCalledWith(true);
  });

  it('lets a time without a date be cleared again', () => {
    const onIncomplete = vi.fn();
    render(<Harness initial="" onIncomplete={onIncomplete} />);
    fireEvent.change(time(), { target: { value: '14:00' } });
    expect(date().checkValidity()).toBe(false);
    fireEvent.change(time(), { target: { value: '' } });
    fireEvent.blur(time());
    expect(time()).toHaveValue('');
    expect(onIncomplete).toHaveBeenLastCalledWith(false);
    expect(date().checkValidity()).toBe(true);
  });

  it('gives a date whose time is cleared its starting time again', () => {
    useSettingsStore.setState({ dateLocale: 'iso', timeFormat: '24h' });
    render(<Harness initial="2026-11-05T16:30" />);
    fireEvent.change(time(), { target: { value: '' } });
    fireEvent.blur(time());
    expect(value()).toBe('2026-11-05T09:00');
    expect(date().checkValidity()).toBe(true);
  });

  it('follows a new value from outside', () => {
    useSettingsStore.setState({ dateLocale: 'iso', timeFormat: '24h' });
    const { rerender } = render(<DateTimeField aria-label="Send at" value="2026-11-05T16:30" />);
    rerender(<DateTimeField aria-label="Send at" value="2026-12-24T08:15" />);
    expect(date()).toHaveValue('2026-12-24');
    expect(time()).toHaveValue('08:15');
  });

  it('sends the moment in a plain form as yyyy-MM-ddTHH:mm', () => {
    useSettingsStore.setState({ dateLocale: 'en-GB', timeFormat: '24h' });
    render(
      <form data-testid="form">
        <DateTimeField aria-label="Send at" name="at" />
      </form>,
    );
    fireEvent.change(date(), { target: { value: '01/02/2027' } });
    fireEvent.change(time(), { target: { value: '07:30' } });
    expect(new FormData(screen.getByTestId('form') as HTMLFormElement).get('at')).toBe('2027-02-01T07:30');
  });
});
