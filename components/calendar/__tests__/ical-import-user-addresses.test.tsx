import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ICalImportModal } from '../ical-import-modal';

// The dialog hands the user's addresses to the import, so a ticket the user
// was not invited to is imported as the user's own.

const importEvents = vi.fn(async () => 1);
vi.mock('@/stores/calendar-store', () => ({
  useCalendarStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ importEvents, participantIdentities: [], rememberEventCalendar: vi.fn() }),
}));
vi.mock('@/stores/settings-store', () => ({
  useSettingsStore: (selector: (state: { timeFormat: string }) => unknown) => selector({ timeFormat: '24h' }),
}));
vi.mock('@/hooks/use-user-calendar-addresses', () => ({
  useUserCalendarAddresses: () => ['me@example.com', 'alias@example.com'],
}));
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ children, footer }: { children: React.ReactNode; footer?: React.ReactNode }) => <div>{children}{footer}</div>,
}));

const calendars = [{ id: 'cal-1', name: 'Home', isDefault: true }] as never[];

describe('ICalImportModal import', () => {
  it('passes the user\'s calendar addresses to the import', async () => {
    const c = {
      getServerUrl: () => 'https://mail.example.org',
      getCalendarsAccountId: () => 'acc',
      uploadBlob: vi.fn(async () => ({ blobId: 'blob-1' })),
      parseCalendarEvents: vi.fn(async () => [{ uid: 't', title: 'Film', start: '2026-12-21T20:00:00' }]),
    };
    const file = new File(['BEGIN:VCALENDAR'], 'ticket.ics', { type: 'text/calendar' });
    render(<ICalImportModal calendars={calendars} client={c as never} onClose={vi.fn()} initialFile={file} />);
    await screen.findByText('Film');
    fireEvent.click(screen.getByText(/import_button/));
    await waitFor(() => expect(importEvents).toHaveBeenCalledTimes(1));
    expect(importEvents).toHaveBeenCalledWith(c, [expect.objectContaining({ title: 'Film' })], 'cal-1', {
      userEmails: ['me@example.com', 'alias@example.com'],
      onRefused: expect.any(Function),
    });
  });
});
