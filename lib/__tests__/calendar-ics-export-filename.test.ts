import { describe, expect, it, vi } from 'vitest';
import type { CalendarEvent } from '@/lib/jmap/types';

const downloadBlob = vi.hoisted(() => vi.fn());
vi.mock('@/lib/download-blob', () => ({ downloadBlob }));

import { downloadEventICS } from '@/lib/calendar-ics-export';

function savedName(title: string | undefined): string {
  downloadBlob.mockClear();
  downloadEventICS({ id: 'e1', uid: 'u1', title, start: '2026-12-10T10:00:00', duration: 'PT1H' } as unknown as CalendarEvent);
  return downloadBlob.mock.calls[0][1];
}

// An event's .ics is named like a contact's .vcf: one rule for every export.
describe('the .ics file name of an exported event', () => {
  it('is cleaned like a contact export', () => {
    expect(savedName('Team Meeting')).toBe('Team Meeting.ics');
    expect(savedName('Jürgen Müller / Board: Q4')).toBe('Jürgen Müller _ Board_ Q4.ics');
  });

  it('carries no control characters, leading dot or endless title', () => {
    expect(savedName('Team\nsync')).toBe('Team sync.ics');
    expect(savedName('.env review')).toBe('env review.ics');
    expect(savedName('x'.repeat(120))).toBe(`${'x'.repeat(50)}.ics`);
  });

  it('falls back to "event" when the title has nothing usable', () => {
    expect(savedName(undefined)).toBe('event.ics');
    expect(savedName(' ... ')).toBe('event.ics');
  });
});
