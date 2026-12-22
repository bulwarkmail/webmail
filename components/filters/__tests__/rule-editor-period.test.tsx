import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import type { FilterRule } from '@/lib/jmap/sieve-types';
import { getBrowserTimeZone } from '@/lib/timezone';
import { useSettingsStore } from '@/stores/settings-store';
import { RuleEditor } from '../rule-editor';

const toastError = vi.hoisted(() => vi.fn());
vi.mock('@/stores/toast-store', () => ({ toast: { error: toastError, success: vi.fn(), info: vi.fn() } }));

const rule = (extra: Partial<FilterRule> = {}): FilterRule => ({
  id: 'r1',
  name: 'Urlaub',
  enabled: true,
  matchType: 'all',
  conditions: [{ field: 'from', comparator: 'contains', value: '@' }],
  actions: [{ type: 'forward', value: 'kollege@example.com' }, { type: 'discard' }],
  stopProcessing: false,
  ...extra,
});

// The browser reports UTC while the user's time zone setting says Berlin, so
// the times show which of the two the dialog and the list follow. Set before
// the imports run: the app reads the browser zone once and keeps it.
const ORIGINAL_TZ = vi.hoisted(() => {
  const original = process.env.TZ;
  process.env.TZ = 'UTC';
  return original;
});
beforeAll(() => {
  expect(getBrowserTimeZone()).toBe('UTC');
});
afterAll(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

const initialSettings = useSettingsStore.getState();
beforeEach(() => {
  toastError.mockClear();
  useSettingsStore.setState({ timeZone: 'Europe/Berlin', dateLocale: 'en-GB', timeFormat: '24h' });
});
afterEach(() => {
  useSettingsStore.setState(initialSettings, true);
  vi.useRealTimers();
});

function openModal(props: Partial<React.ComponentProps<typeof RuleEditor>> = {}) {
  const onSave = vi.fn();
  render(<RuleEditor mailboxes={[]} onSave={onSave} onClose={vi.fn()} {...props} />);
  return { onSave, saved: () => onSave.mock.calls[0][0] as FilterRule };
}

// The period sits under More options.
const toggle = () => {
  const more = screen.getByRole('button', { name: 'more_options' });
  if (more.getAttribute('aria-expanded') !== 'true') fireEvent.click(more);
  return screen.getByLabelText('period_toggle') as HTMLInputElement;
};
const part = (field: string, which: 'date_of' | 'time_of') =>
  within(screen.getByRole('group', { name: field })).getByLabelText(which) as HTMLInputElement;
const enter = (field: string, value: string) => {
  const [date, time] = value.split('T');
  fireEvent.change(part(field, 'date_of'), { target: { value: date } });
  fireEvent.blur(part(field, 'date_of'));
  fireEvent.change(part(field, 'time_of'), { target: { value: time } });
  fireEvent.blur(part(field, 'time_of'));
};
const shown = (field: string) => part(field, 'date_of').value + ' ' + part(field, 'time_of').value;
const save = () => fireEvent.click(screen.getByText('save'));

describe('filter rule period (dialog)', () => {
  it('is offered only where the server supports it', () => {
    openModal({ rule: rule() });
    expect(screen.queryByLabelText('period_toggle')).toBeNull();
  });

  it('saves the period as the UTC moments of the times entered in the user time zone', () => {
    const { onSave, saved } = openModal({ rule: rule(), periodsSupported: true });
    fireEvent.click(toggle());
    expect(screen.getByText('period_hint')).toBeInTheDocument();
    // Berlin: CEST (+02:00) on 5 Oct, CET (+01:00) after the switch on 25 Oct.
    enter('period_start', '2026-10-05T08:00');
    enter('period_end', '2026-10-26T18:00');
    save();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(saved()).toMatchObject({
      activeFrom: '2026-10-05T06:00:00.000Z',
      activeUntil: '2026-10-26T17:00:00.000Z',
    });
  });

  it('keeps the start open', () => {
    const { saved } = openModal({ rule: rule(), periodsSupported: true });
    fireEvent.click(toggle());
    enter('period_end', '2026-10-16T18:00');
    save();
    expect(saved().activeUntil).toBe('2026-10-16T16:00:00.000Z');
    expect(saved().activeFrom).toBeUndefined();
  });

  it('keeps the end open', () => {
    const { saved } = openModal({ rule: rule(), periodsSupported: true });
    fireEvent.click(toggle());
    enter('period_start', '2026-10-05T08:00');
    save();
    expect(saved().activeFrom).toBe('2026-10-05T06:00:00.000Z');
    expect(saved().activeUntil).toBeUndefined();
  });

  it('asks for a start or an end when the period is on but empty', () => {
    const { onSave } = openModal({ rule: rule(), periodsSupported: true });
    fireEvent.click(toggle());
    save();
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('validation_period_empty');
  });

  it('will not take a time without its date for an open end', () => {
    const { onSave } = openModal({ rule: rule(), periodsSupported: true });
    fireEvent.click(toggle());
    enter('period_start', '2026-10-05T08:00');
    fireEvent.change(part('period_end', 'time_of'), { target: { value: '18:00' } });
    save();
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('validation_period_invalid');
  });

  it('keeps a date it cannot read after leaving the field, rather than leave that end open', () => {
    const { onSave } = openModal({ rule: rule(), periodsSupported: true });
    fireEvent.click(toggle());
    enter('period_start', '2026-10-05T08:00');
    fireEvent.change(part('period_end', 'date_of'), { target: { value: '31/11/2026' } });
    fireEvent.blur(part('period_end', 'date_of'));
    save();
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('validation_period_invalid');
    expect(part('period_end', 'date_of').value).toBe('31/11/2026');
  });

  it('still refuses the date it cannot read once More options is folded away', () => {
    const { onSave } = openModal({ rule: rule(), periodsSupported: true });
    fireEvent.click(toggle());
    enter('period_start', '2026-10-05T08:00');
    fireEvent.change(part('period_end', 'date_of'), { target: { value: '31/11/2026' } });
    fireEvent.blur(part('period_end', 'date_of'));
    fireEvent.click(screen.getByRole('button', { name: 'more_options' }));
    save();
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('validation_period_invalid');
  });

  it('refuses a year it cannot store, rather than leave that end open', () => {
    const { onSave } = openModal({ rule: rule(), periodsSupported: true });
    fireEvent.click(toggle());
    enter('period_start', '2026-10-05T08:00');
    fireEvent.change(part('period_end', 'date_of'), { target: { value: '20266-10-16' } });
    save();
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('validation_period_invalid');

    // The last minute of 9999 in New York is year 10000 in UTC already.
    useSettingsStore.setState({ timeZone: 'America/New_York' });
    enter('period_end', '9999-12-31T23:59');
    save();
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('validation_period_invalid');
  });

  it('refuses an end that is not after the start', () => {
    const { onSave } = openModal({ rule: rule(), periodsSupported: true });
    fireEvent.click(toggle());
    enter('period_start', '2026-10-16T18:00');
    enter('period_end', '2026-10-16T18:00');
    save();
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('validation_period_order');
  });

  it('shows a saved period in the user time zone', () => {
    openModal({
      rule: rule({ activeFrom: '2026-10-05T06:00:00.000Z', activeUntil: '2026-10-26T17:00:00.000Z' }),
      periodsSupported: true,
    });
    expect(toggle().checked).toBe(true);
    expect(shown('period_start')).toBe('05/10/2026 08:00');
    expect(shown('period_end')).toBe('26/10/2026 18:00');
  });

  it('keeps a saved boundary exactly while it is left as shown', () => {
    // 08:00:30, shown as 08:00; and 02:30 CEST on the night the clocks go
    // back, when 02:30 comes twice.
    const period = { activeFrom: '2026-10-05T06:00:30.000Z', activeUntil: '2026-10-25T00:30:00.000Z' };
    const { saved } = openModal({ rule: rule(period), periodsSupported: true });
    expect(shown('period_start')).toBe('05/10/2026 08:00');
    expect(shown('period_end')).toBe('25/10/2026 02:30');
    save();
    expect(saved()).toMatchObject(period);
  });

  it('reads a changed boundary from the input and keeps the other one', () => {
    const { saved } = openModal({
      rule: rule({ activeFrom: '2026-10-05T06:00:30.000Z', activeUntil: '2026-10-16T16:00:00.000Z' }),
      periodsSupported: true,
    });
    enter('period_end', '2026-10-18T12:00');
    save();
    expect(saved()).toMatchObject({
      activeFrom: '2026-10-05T06:00:30.000Z',
      activeUntil: '2026-10-18T10:00:00.000Z',
    });
  });

  it('drops the period when it is switched off', () => {
    const { saved } = openModal({ rule: rule({ activeUntil: '2026-10-16T16:00:00.000Z' }), periodsSupported: true });
    fireEvent.click(toggle());
    save();
    expect(saved().activeFrom).toBeUndefined();
    expect(saved().activeUntil).toBeUndefined();
  });

  it('shows a saved period where the server does not offer periods, so it can be removed', () => {
    const { saved } = openModal({ rule: rule({ activeUntil: '2026-10-16T16:00:00.000Z' }) });
    expect(toggle().checked).toBe(true);
    fireEvent.click(toggle());
    // The switch stays where it was, so a slip can be undone.
    expect(toggle().checked).toBe(false);
    save();
    expect(saved().activeUntil).toBeUndefined();
  });

  it('previews, and so applies to, only mail received within the period', async () => {
    // The editor asks for matches 500 ms after the conditions settle.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const previewMatches = vi.fn().mockResolvedValue({ items: [], total: 3, complete: true, inFolder: 1 });
    openModal({ initialRule: rule({ actions: [{ type: 'mark_read' }] }), periodsSupported: true, previewMatches, offerApplyToExisting: true });
    fireEvent.click(toggle());
    enter('period_start', '2026-10-05T08:00');
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(previewMatches).toHaveBeenLastCalledWith(
      expect.objectContaining({ activeFrom: '2026-10-05T06:00:00.000Z', activeUntil: undefined }),
      expect.anything(),
    );
    expect(await screen.findByLabelText('apply_to')).toBeInTheDocument();
  });
});
