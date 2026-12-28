import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useCalendarStore } from '@/stores/calendar-store';
import { useTaskStore } from '@/stores/task-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useProMultiAccountCalendars } from '../use-pro-multi-account-calendars';

// #2004: while the push stream is down, the keep-alive reports the login
// connected every 30s. Nothing changes, yet the Pro interface reloaded the
// calendars and events of every account each time.

const client = { supportsCalendars: () => true };
const login = (id: string) => ({
  id, label: id, serverUrl: 'https://mail.example.org', username: `${id}@example.org`, authMode: 'basic' as const,
  cookieSlot: 0, rememberMe: false, displayName: id, email: `${id}@example.org`, avatarColor: '#888',
  lastLoginAt: 0, isConnected: true, hasError: false, isDefault: false,
});

let fetchAllAccountsCalendars: ReturnType<typeof vi.fn>;
let fetchAllAccountsEvents: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchAllAccountsCalendars = vi.fn().mockResolvedValue(undefined);
  fetchAllAccountsEvents = vi.fn().mockResolvedValue(undefined);
  useSettingsStore.setState({ proInterface: true } as never);
  useAccountStore.setState({ accounts: [login('a'), login('b')], activeAccountId: 'a' });
  useAuthStore.setState({ activeAccountId: 'a', client: client as never, getClientForAccount: () => client as never } as never);
  useCalendarStore.setState({ fetchAllAccountsCalendars, fetchAllAccountsEvents, setAccountClients: vi.fn() } as never);
  useTaskStore.setState({ setAccountClients: vi.fn() } as never);
});

describe('Pro calendars across logins (#2004)', () => {
  it('does not reload when a login is reported connected again', () => {
    renderHook(() => useProMultiAccountCalendars('2026-12-01', '2026-12-31'));
    expect(fetchAllAccountsCalendars).toHaveBeenCalledTimes(1);
    // The load of the sign-in will do.
    expect(fetchAllAccountsCalendars.mock.calls[0][2]).toEqual({ joinRunning: true });
    expect(fetchAllAccountsEvents).toHaveBeenCalledTimes(1);

    act(() => { useAccountStore.getState().updateAccount('a', { isConnected: true }); });

    expect(fetchAllAccountsCalendars).toHaveBeenCalledTimes(1);
    expect(fetchAllAccountsEvents).toHaveBeenCalledTimes(1);
  });

  it('reloads when a login goes away', () => {
    renderHook(() => useProMultiAccountCalendars('2026-12-01', '2026-12-31'));
    act(() => { useAccountStore.getState().updateAccount('b', { isConnected: false }); });
    expect(fetchAllAccountsCalendars).toHaveBeenCalledTimes(2);
  });
});
