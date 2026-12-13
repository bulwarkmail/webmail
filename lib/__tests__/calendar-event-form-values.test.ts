import { describe, expect, it } from 'vitest';
import { formEnd, formStart } from '@/lib/calendar-event-form-values';

describe('the editors\' date and time fields as LocalDateTime', () => {
  it('reads a timed start and end from the fields', () => {
    expect(formStart('2026-03-29', '09:30', false)).toBe('2026-03-29T09:30:00');
    expect(formEnd('2026-03-29', '10:15', false)).toBe('2026-03-29T10:15:00');
  });

  it('covers the whole day of an all-day event, whatever the time field holds', () => {
    expect(formStart('2026-03-29', '09:30', true)).toBe('2026-03-29T00:00:00');
    expect(formEnd('2026-03-30', '', true)).toBe('2026-03-30T23:59:59');
  });
});
