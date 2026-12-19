import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CalendarSidebarPanel } from '../calendar-sidebar-panel';
import { useCalendarStore } from '@/stores/calendar-store';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Calendar } from '@/lib/jmap/types';

// #1939: a calendar someone shared with the user offers Share when the owner
// gave the user the share right, as mail folders do.

const full = { mayReadItems: true, mayWriteAll: true, mayWriteOwn: true, mayUpdatePrivate: true, mayRSVP: true, mayShare: true, mayDelete: true };
const base = {
  color: '#3b82f6', sortOrder: 0, isSubscribed: true, isVisible: true,
  isDefault: false, includeInAvailability: 'all', timeZone: null, shareWith: null,
};
const team = { ...base, id: 'x:team', name: 'Team', isShared: true, accountId: 'x', accountName: 'team@example.org', myRights: full } as unknown as Calendar;
const boss = { ...base, id: 'y:boss', name: 'Boss', isShared: true, accountId: 'y', accountName: 'boss@example.org', myRights: { ...full, mayShare: false, mayWriteOwn: false, mayWriteAll: false } } as unknown as Calendar;
const client = { getAccountId: () => 'a' } as unknown as IJMAPClient;

beforeEach(() => {
  useCalendarStore.setState({ viewMode: 'month', icalSubscriptions: [] } as never);
});

function openMenu(name: string, onShareCalendar: (c: Calendar) => void) {
  render(
    <CalendarSidebarPanel calendars={[team, boss]} selectedCalendarIds={['x:team', 'y:boss']} onToggleVisibility={() => {}}
      onShareCalendar={onShareCalendar} onColorChange={() => {}} client={client} />,
  );
  fireEvent.contextMenu(screen.getAllByTestId('calendar-item').find((el) => el.dataset.calendarName === name)!);
}

describe('sharing a calendar shared with the user (#1939)', () => {
  it('offers Share with the share right and opens it for that calendar', () => {
    const onShare = vi.fn();
    openMenu('Team', onShare);
    fireEvent.click(screen.getByRole('menuitem', { name: 'share' }));
    expect(onShare).toHaveBeenCalledWith(team);
  });

  it('offers no Share without the share right', () => {
    openMenu('Boss', vi.fn());
    const items = screen.getAllByRole('menuitem').map((el) => el.textContent);
    expect(items.length).toBeGreaterThan(0);
    expect(items).not.toContain('share');
  });
});

it('offers a writable shared calendar as default', () => {
  openMenu('Team', vi.fn());
  expect(screen.getByRole('menuitem', { name: 'set_default' })).toBeInTheDocument();
});

it('keeps a read-only shared calendar out of the default choices', () => {
  openMenu('Boss', vi.fn());
  expect(screen.queryByRole('menuitem', { name: 'set_default' })).toBeNull();
});
