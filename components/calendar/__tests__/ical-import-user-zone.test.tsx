import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ICalImportModal } from '../ical-import-modal';

// A ticket in UTC is imported in the user's zone, at the same instant.

const importEvents = vi.fn(async (..._args: unknown[]) => 1);
vi.mock('@/stores/calendar-store', () => ({
  useCalendarStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ importEvents, participantIdentities: [], rememberEventCalendar: vi.fn() }),
}));
vi.mock('@/stores/settings-store', () => ({
  useSettingsStore: (selector: (state: Record<string, unknown>) => unknown) => selector({ timeFormat: '24h', timeZone: 'Europe/Berlin' }),
}));
vi.mock('@/hooks/use-user-calendar-addresses', () => ({ useUserCalendarAddresses: () => ['me@example.com'] }));
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ children, footer }: { children: React.ReactNode; footer?: React.ReactNode }) => <div>{children}{footer}</div>,
}));

const TICKET = [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'METHOD:PUBLISH', 'BEGIN:VEVENT', 'UID:4135@cinema.example',
  'DTSTART:20261222T181500Z', 'DTEND:20261222T201600Z', 'SUMMARY:Film', 'END:VEVENT', 'END:VCALENDAR', '',
].join('\n');

describe('ICalImportModal time zone', () => {
  it('imports a UTC ticket in the user\'s zone', async () => {
    const c = {
      getServerUrl: () => 'https://mail.example.org',
      getCalendarsAccountId: () => 'acc',
      uploadBlob: vi.fn(async () => ({ blobId: 'blob-1' })),
      parseCalendarEvents: vi.fn(async () => [{ uid: '4135@cinema.example', title: 'Film', start: '2026-12-22T18:15:00', timeZone: 'Etc/UTC', duration: 'PT2H1M' }]),
    };
    const file = new File([TICKET], 'ticket.ics', { type: 'text/calendar' });
    render(<ICalImportModal calendars={[{ id: 'cal-1', name: 'Home', isDefault: true }] as never[]} client={c as never} onClose={vi.fn()} initialFile={file} />);
    await screen.findByText('Film');
    fireEvent.click(screen.getByText(/import_button/));
    await waitFor(() => expect(importEvents).toHaveBeenCalledTimes(1));
    expect(importEvents.mock.calls[0][1]).toEqual([
      expect.objectContaining({ start: '2026-12-22T19:15:00', timeZone: 'Europe/Berlin', duration: 'PT2H1M' }),
    ]);
  });
});
