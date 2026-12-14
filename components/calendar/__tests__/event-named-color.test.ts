import { describe, expect, it } from 'vitest';
import { getEventColor, sanitizeColor } from '@/lib/calendar-event-color';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';
import { sharedCalendarColorKey, withSharedCalendarColors } from '@/lib/shared-calendar-colors';

const calendar = { id: 'c1', name: 'Work', color: '#00aa00' } as Calendar;
const event = (color: string | null) => ({ id: 'e1', color }) as CalendarEvent;

// Other calendar apps write an event's colour as a CSS name (JSCalendar
// color, iCalendar COLOR). The webmail dropped it for the calendar's.
describe('an event colour given as a CSS name', () => {
  it('shows as its hex value, in any case', () => {
    expect(getEventColor(event('red'), calendar)).toBe('#ff0000');
    expect(getEventColor(event('RebeccaPurple'), calendar)).toBe('#663399');
    expect(sanitizeColor(' teal ')).toBe('#008080');
  });

  it('still falls back to the calendar for a value that is no colour', () => {
    expect(getEventColor(event('url(x)'), calendar)).toBe('#00aa00');
    expect(getEventColor(event('notacolor'), calendar)).toBe('#00aa00');
  });
});

// An event's colour is the viewer's own (a per-user property in JMAP
// Calendars), but in a shared calendar the viewer's calendar colour, even an
// automatically assigned one, hid it. (#2072)
describe('an event colour in a shared calendar with a local colour', () => {
  const owned = { ...calendar, isShared: true, accountId: 'owner' } as Calendar;
  const [shared] = withSharedCalendarColors([owned], { [sharedCalendarColorKey(owned)]: '#9333ea' });

  it('wins over the calendar colour', () => {
    expect(getEventColor(event('#ff8800'), shared)).toBe('#ff8800');
  });

  it('leaves events without one in the local colour', () => {
    expect(getEventColor(event(null), shared)).toBe('#9333ea');
  });
});
