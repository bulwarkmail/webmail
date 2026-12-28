import { render } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { CalendarWeekView } from '../calendar-week-view';
import { CalendarDayView } from '../calendar-day-view';

// In Persian the title counts days in the Persian calendar, and the dates
// over the week and day grid counted them in the Gregorian one (#2520).

let locale = 'fa';
vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => locale,
  useFormatter: () => ({
    dateTime: (d: Date, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, options).format(d),
  }),
}));

function dayNumbers(View: typeof CalendarWeekView | typeof CalendarDayView, start: Date, end: Date) {
  const { container } = render(
    <View
      focus={{ date: start, nonce: 0 }}
      windowKey="w"
      rangeStart={start}
      rangeEnd={end}
      selectedDate={start}
      events={[]}
      calendars={[]}
      onSelectDate={vi.fn()}
      onSelectEvent={vi.fn()}
      onCreateAtTime={vi.fn()}
    />,
  );
  return Array.from(container.querySelectorAll('[role="columnheader"]'), (head) => head.textContent?.match(/\d+/)?.[0]);
}

describe.each([['week', CalendarWeekView], ['day', CalendarDayView]] as const)('dates over the %s grid', (_name, View) => {
  it('count to 30 Esfand in the leap year 1403', () => {
    locale = 'fa';
    // Sat 15 to Fri 21 March 2025.
    expect(dayNumbers(View, new Date(2025, 2, 15), new Date(2025, 2, 21))).toEqual(['25', '26', '27', '28', '29', '30', '1']);
  });

  it('count to 29 Esfand in the common year 1404', () => {
    locale = 'fa';
    // Sat 14 to Sat 21 March 2026.
    expect(dayNumbers(View, new Date(2026, 2, 14), new Date(2026, 2, 21))).toEqual(['23', '24', '25', '26', '27', '28', '29', '1']);
  });

  it('stay Gregorian in other languages', () => {
    locale = 'en';
    expect(dayNumbers(View, new Date(2025, 2, 15), new Date(2025, 2, 21))).toEqual(['15', '16', '17', '18', '19', '20', '21']);
  });
});
