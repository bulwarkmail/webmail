import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DateField } from '../date-field';
import { useSettingsStore } from '@/stores/settings-store';

let mockLocale = 'en';
vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => mockLocale,
  useFormatter: () => ({
    dateTime: (d: Date | string) => String(d),
    relativeTime: (d: Date | string) => String(d),
    number: (n: number) => String(n),
  }),
}));

function Harness({ initial, clearable, onValue }: { initial: string; clearable?: boolean; onValue?: (v: string) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <label htmlFor="d">Due</label>
      <DateField id="d" value={value} clearable={clearable} onChange={(v) => { setValue(v); onValue?.(v); }} />
      <output data-testid="value">{value}</output>
    </>
  );
}

const input = () => screen.getByLabelText('Due') as HTMLInputElement;
const value = () => screen.getByTestId('value').textContent;
const initial = useSettingsStore.getState();

afterEach(() => {
  cleanup();
  mockLocale = 'en';
  useSettingsStore.setState({ dateLocale: initial.dateLocale, firstDayOfWeek: initial.firstDayOfWeek });
});

describe('DateField: dates in the app setting, whatever the browser or OS language', () => {
  it.each([
    ['en-GB', '05/11/2026'],
    ['en-US', '11/05/2026'],
    ['iso', '2026-11-05'],
  ] as const)('shows the date in the %s setting', (dateLocale, shown) => {
    useSettingsStore.setState({ dateLocale });
    render(<Harness initial="2026-11-05" />);
    expect(input()).toHaveValue(shown);
  });

  it('takes a date typed in the setting, and ISO always', () => {
    useSettingsStore.setState({ dateLocale: 'en-GB' });
    render(<Harness initial="" />);
    fireEvent.change(input(), { target: { value: '7/12/2026' } });
    expect(value()).toBe('2026-12-07');
    fireEvent.blur(input());
    expect(input()).toHaveValue('07/12/2026');
    fireEvent.change(input(), { target: { value: '2027-01-02' } });
    expect(value()).toBe('2027-01-02');
  });

  it('keeps text that is no date on blur, marked and holding its form back', () => {
    useSettingsStore.setState({ dateLocale: 'en-GB' });
    render(<Harness initial="2026-11-05" />);
    fireEvent.change(input(), { target: { value: '31/11/2026' } });
    fireEvent.blur(input());
    expect(input()).toHaveValue('31/11/2026');
    expect(input()).toHaveAttribute('aria-invalid', 'true');
    expect(input().checkValidity()).toBe(false);
    expect(value()).toBe('2026-11-05');
    fireEvent.change(input(), { target: { value: '30/11/2026' } });
    expect(value()).toBe('2026-11-30');
    expect(input().checkValidity()).toBe(true);
  });

  it('drops text it cannot read when a new date comes from outside', () => {
    useSettingsStore.setState({ dateLocale: 'iso' });
    const { rerender } = render(<DateField aria-label="Due" value="2026-11-05" />);
    fireEvent.change(input(), { target: { value: 'next week' } });
    fireEvent.blur(input());
    rerender(<DateField aria-label="Due" value="2026-12-24" />);
    expect(input()).toHaveValue('2026-12-24');
    expect(input()).not.toHaveAttribute('aria-invalid');
  });

  it('goes back to the last date on blur where a date must stay', () => {
    useSettingsStore.setState({ dateLocale: 'en-GB' });
    render(<Harness initial="2026-11-05" clearable={false} />);
    fireEvent.change(input(), { target: { value: '31/11/2026' } });
    expect(input()).toHaveAttribute('aria-invalid', 'true');
    fireEvent.blur(input());
    expect(input()).toHaveValue('05/11/2026');
    expect(input()).not.toHaveAttribute('aria-invalid');
  });

  it('closes only the picker on Escape inside a dialog', async () => {
    const { ScheduleSendDialog } = await import('@/components/email/schedule-send-dialog');
    const onClose = vi.fn();
    render(<ScheduleSendDialog isOpen onClose={onClose} onSchedule={vi.fn()} supported />);
    const trigger = screen.getByRole('button', { name: 'due_pick' });
    fireEvent.click(trigger);
    fireEvent.keyDown(within(screen.getByRole('grid')).getAllByRole('button')[10], { key: 'Escape' });
    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('removes the date when the text is emptied', () => {
    render(<Harness initial="2026-11-05" />);
    fireEvent.change(input(), { target: { value: '' } });
    expect(value()).toBe('');
    fireEvent.blur(input());
    expect(input()).toHaveValue('');
  });

  it('keeps a date that must stay when the text is emptied', () => {
    useSettingsStore.setState({ dateLocale: 'iso' });
    const onValue = vi.fn();
    render(<Harness initial="2026-11-05" clearable={false} onValue={onValue} />);
    fireEvent.change(input(), { target: { value: '' } });
    expect(input()).toHaveAttribute('aria-invalid', 'true');
    fireEvent.blur(input());
    expect(input()).toHaveValue('2026-11-05');
    expect(onValue).not.toHaveBeenCalled();
  });

  it('shows an example in the setting where there is no date yet', () => {
    useSettingsStore.setState({ dateLocale: 'en-US' });
    render(<Harness initial="" />);
    expect(input().placeholder).toBe(`12/31/${new Date().getFullYear()}`);
  });

  it('picks a day from a calendar that starts on the set weekday', () => {
    useSettingsStore.setState({ dateLocale: 'en-GB', firstDayOfWeek: 1 });
    render(<Harness initial="2026-11-05" />);
    fireEvent.click(screen.getByRole('button', { name: 'due_pick' }));
    const grid = screen.getByRole('grid');
    expect(within(grid).getAllByRole('columnheader')[0]).toHaveTextContent('days.mon');
    fireEvent.click(within(grid).getByRole('button', { name: 'Friday, November 6, 2026' }));
    expect(value()).toBe('2026-11-06');
    expect(input()).toHaveValue('06/11/2026');
    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
  });

  it.each([
    ['below the field where the calendar fits', 100, 'top-full'],
    ['above a field at the bottom of the window', 700, 'bottom-full'],
  ])('opens %s', (_, top, side) => {
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300);
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this.contains(document.getElementById('d')) && this.tagName === 'DIV' && this.className.includes('relative')
        ? new DOMRect(0, top, 200, 36)
        : new DOMRect(0, 0, 0, 0);
    });
    render(<Harness initial="2026-11-05" />);
    fireEvent.click(screen.getByRole('button', { name: 'due_pick' }));
    expect(screen.getByRole('dialog')).toHaveClass(side);
    rect.mockRestore();
    height.mockRestore();
  });

  it('opens above a field at the bottom of a form that scrolls, where the calendar would be cut off', () => {
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300);
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.hasAttribute('data-scroller')) return new DOMRect(0, 0, 200, 500);
      return this.className.includes('relative') ? new DOMRect(0, 400, 200, 36) : new DOMRect(0, 0, 0, 0);
    });
    render(<div data-scroller="" style={{ overflowY: 'auto' }}><Harness initial="2026-11-05" /></div>);
    fireEvent.click(screen.getByRole('button', { name: 'due_pick' }));
    expect(screen.getByRole('dialog')).toHaveClass('bottom-full');
    rect.mockRestore();
    height.mockRestore();
  });

  it('sends the date in a plain form as yyyy-MM-dd', () => {
    useSettingsStore.setState({ dateLocale: 'en-GB' });
    render(
      <form data-testid="form">
        <DateField aria-label="Due" name="due" defaultValue="2026-11-05" />
      </form>,
    );
    fireEvent.change(input(), { target: { value: '09/11/2026' } });
    const data = new FormData(screen.getByTestId('form') as HTMLFormElement);
    expect(data.get('due')).toBe('2026-11-09');
  });

  it('strips direction marks from Arabic dates so dir=ltr renders day/month/year in order (#2535)', () => {
    mockLocale = 'ar';
    useSettingsStore.setState({ dateLocale: 'auto' });
    render(<Harness initial="2026-12-26" />);
    expect(input()).toHaveValue('26/12/2026');
    expect(input().value).not.toMatch(/[\u061c\u200e\u200f]/);
  });
});
