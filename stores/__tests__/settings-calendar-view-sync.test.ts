import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());

vi.mock('@/lib/browser-navigation', () => ({ apiFetch }));

import { readLocalSettingStamps } from '../settings-sync';
import { useSettingsStore } from '../settings-store';
import { useCalendarStore } from '../calendar-store';

// Settings > Calendar > Default view is the calendar store's view; it goes to
// the user's other devices with the synced settings (#1953).
describe('calendar view sync', () => {
  const USER = 'a@example.com';
  const SERVER = 'https://mail-a.example.com';

  function serverReturns(settings: Record<string, unknown> | null) {
    apiFetch.mockImplementation(async (_url: string, init?: RequestInit) =>
      new Response(JSON.stringify(init?.method === 'POST' ? { ok: true } : { settings }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
  }

  function pushes() {
    return apiFetch.mock.calls
      .map((call) => call[1] as RequestInit | undefined)
      .filter((init) => init?.method === 'POST')
      .map((init) => JSON.parse(init!.body as string));
  }

  beforeEach(() => {
    apiFetch.mockReset();
    serverReturns(null);
    useSettingsStore.getState().disableSync();
    useSettingsStore.setState({ settingsSyncDisabled: false });
    useCalendarStore.setState({ viewMode: 'month' });
  });

  it('pushes the view the user picks, with a change time', async () => {
    useSettingsStore.getState().enableSync(USER, SERVER);
    await useSettingsStore.getState().flushSync();
    apiFetch.mockClear();

    useCalendarStore.getState().setViewMode('week');
    await useSettingsStore.getState().flushSync();

    const [push] = pushes();
    expect(push.settings.calendarView).toBe('week');
    expect(push.settings.settingsModifiedAt.calendarView).toBeGreaterThan(0);
  });

  it('shows the view a server load brings, on a device that had another one', async () => {
    serverReturns({ calendarView: 'week' });

    await useSettingsStore.getState().loadFromServer(USER, SERVER);

    expect(useCalendarStore.getState().viewMode).toBe('week');
  });

  it('keeps the view when the server sends one this build does not know', async () => {
    useCalendarStore.setState({ viewMode: 'day' });
    serverReturns({ calendarView: 'year' });

    await useSettingsStore.getState().loadFromServer(USER, SERVER);

    expect(useCalendarStore.getState().viewMode).toBe('day');
  });

  it('does not count a view a server load brings as a change made here', async () => {
    serverReturns({ calendarView: 'agenda', settingsModifiedAt: { calendarView: 1000 } });

    await useSettingsStore.getState().loadFromServer(USER, SERVER);

    expect(useCalendarStore.getState().viewMode).toBe('agenda');
    expect(readLocalSettingStamps().calendarView).toBe(1000);
  });
});
