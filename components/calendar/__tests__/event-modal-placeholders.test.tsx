import { render } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { EventModal } from '../event-modal';
import type { Calendar } from '@/lib/jmap/types';

// A placeholder shows an example or nothing. One that repeats the field's
// label tells the user nothing the label above it doesn't.

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => 'en',
  useFormatter: () => ({
    dateTime: (d: Date | string) => String(d),
    relativeTime: (d: Date | string) => String(d),
    number: (n: number) => String(n),
  }),
}));

const calendars = [
  { id: 'cal-1', name: 'Work', isDefault: true, myRights: { mayWriteAll: true, mayWriteOwn: true } },
] as unknown as Calendar[];

describe('EventModal placeholders', () => {
  it('never repeats a field label as its placeholder', () => {
    const { container } = render(
      <EventModal calendars={calendars} defaultDate={new Date('2026-11-20T10:00:00')} defaultCalendarId="cal-1" onSave={vi.fn()} onClose={vi.fn()} />,
    );
    const fields = [...container.ownerDocument.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input[placeholder], textarea[placeholder]')];
    expect(fields.length).toBeGreaterThan(0);
    for (const field of fields) {
      const label = field.id ? container.ownerDocument.querySelector(`label[for="${CSS.escape(field.id)}"]`) : null;
      const names = [label?.textContent?.trim(), field.getAttribute('aria-label')].filter(Boolean);
      expect(names).not.toContain(field.placeholder);
    }
  });
});
