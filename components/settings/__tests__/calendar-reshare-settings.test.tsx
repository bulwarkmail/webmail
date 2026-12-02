import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CalendarManagementSettings } from '../calendar-management-settings';
import { useCalendarStore } from '@/stores/calendar-store';
import { useAuthStore } from '@/stores/auth-store';
import type { Calendar } from '@/lib/jmap/types';

// #1939: Settings > Calendar management offers Share for a calendar someone
// shared with the user when the owner gave them the share right. The dialog
// works on the owner's calendar: the owner is not offered as a new sharee.

vi.mock('../settings-section', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings-section')>()),
  SettingsSection: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock('@/lib/directory-scope', () => ({
  loadScopedPrincipalDirectory: vi.fn().mockResolvedValue({
    principals: [
      { id: 'grp', type: 'group', name: 'Team', email: 'team@example.org', description: null },
      { id: 'me', type: 'individual', name: 'Me', email: 'me@example.org', description: null },
      { id: 'jane', type: 'individual', name: 'Jane', email: 'jane@example.org', description: null },
    ],
    status: 'ok',
  }),
}));

const full = { mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: true, mayWriteOwn: true, mayUpdatePrivate: true, mayRSVP: true, mayShare: true, mayDelete: true };
const team = {
  id: 'grp:b', originalId: 'b', name: 'Team calendar', color: '#3b82f6', sortOrder: 0, isDefault: false,
  isShared: true, accountId: 'grp', accountName: 'team@example.org', shareWith: { me: full }, myRights: full,
} as unknown as Calendar;
const client = { getAccountId: () => 'me' };
let shareCalendar: ReturnType<typeof vi.fn>;

function openEditor(cal: Calendar) {
  useCalendarStore.setState({ calendars: [cal], icalSubscriptions: [], shareCalendar } as never);
  render(<CalendarManagementSettings />);
  fireEvent.click(screen.getByRole('button', { name: 'edit_calendar' }));
}

beforeEach(() => {
  shareCalendar = vi.fn().mockResolvedValue(undefined);
  useAuthStore.setState({ client: client as never, serverUrl: null, username: null } as never);
});

describe('sharing a calendar shared with the user (#1939)', () => {
  it('shares it on with someone new, not with its owner', async () => {
    openEditor(team);
    fireEvent.click(screen.getByRole('button', { name: 'share_open' }));
    fireEvent.click(await screen.findByRole('button', { name: /add_person/ }));

    const jane = await screen.findByRole('button', { name: /Jane/ });
    expect(screen.queryByRole('button', { name: /team@example\.org/ })).toBeNull();
    fireEvent.click(jane);
    await waitFor(() => expect(shareCalendar).toHaveBeenCalledWith(client, 'grp:b', 'jane', expect.objectContaining({ mayReadItems: true })));
  });

  it('offers no Share without the share right', () => {
    openEditor({ ...team, myRights: { ...full, mayShare: false } } as Calendar);
    expect(screen.queryByRole('button', { name: 'share_open' })).toBeNull();
  });
});
