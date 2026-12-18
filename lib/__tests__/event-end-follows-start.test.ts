import { describe, it, expect } from 'vitest';
import { shiftedEnd } from '@/lib/calendar-event-form-values';

const d = (s: string) => new Date(s);

describe('shiftedEnd (event editor: end follows start, keeping duration)', () => {
  it('moves the end forward by the same duration when start moves forward', () => {
    // 2h event 09:00-11:00, start -> 14:00  =>  end 16:00 (still 2h)
    expect(shiftedEnd(d('2026-03-01T09:00:00'), d('2026-03-01T11:00:00'), d('2026-03-01T14:00:00')))
      .toEqual(d('2026-03-01T16:00:00'));
  });

  it('returns null for an already-negative duration (does not amplify a bad state)', () => {
    expect(shiftedEnd(d('2026-03-01T11:00:00'), d('2026-03-01T10:00:00'), d('2026-03-01T14:00:00'))).toBeNull();
  });

  it('returns null for invalid dates', () => {
    expect(shiftedEnd(new Date('nope'), d('2026-03-01T11:00:00'), d('2026-03-01T09:00:00'))).toBeNull();
  });
});
