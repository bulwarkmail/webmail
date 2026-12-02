import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());

vi.mock('@/lib/browser-navigation', () => ({ apiFetch }));

import { useSettingsStore } from '../settings-store';
import { DEFAULT_SEARCH_FILTERS, sanitizeSavedSearches, type SavedSearch } from '@/lib/jmap/search-utils';

// #1827: saved searches live in the synced settings, one list per login. The
// search text can be private, so a login's server copy carries only its own
// list, and a rename or delete made in one browser reaches the others.

const A = { username: 'a@example.com', serverUrl: 'https://mail.example.com' };
const LOGIN_A = 'a@example.com@mail.example.com';
const LOGIN_B = 'b@example.com@mail.example.com';

const { pluginFilter: _plugin, ...filters } = DEFAULT_SEARCH_FILTERS;
const saved = (id: string, name: string, query = 'invoice'): SavedSearch =>
  ({ id, name, query, mailboxId: '', filters: { ...filters, hasAttachment: true } });

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

function lastPush(): Record<string, unknown> | undefined {
  const posts = apiFetch.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST');
  const last = posts.at(-1);
  return last ? JSON.parse((last[1] as RequestInit).body as string).settings : undefined;
}

beforeEach(() => {
  localStorage.clear();
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return json({ ok: true });
    return json({ settings: null });
  });
  useSettingsStore.getState().disableSync();
  useSettingsStore.getState().resetToDefaults();
  useSettingsStore.setState({ savedSearches: {} });
  localStorage.removeItem('settings-sync-stamps');
});

describe('saved searches in the settings sync (#1827)', () => {
  it("sends only the signed-in login's saved searches to its server", async () => {
    await useSettingsStore.getState().loadFromServer(A.username, A.serverUrl);
    useSettingsStore.getState().enableSync(A.username, A.serverUrl);
    useSettingsStore.getState().updateSetting('savedSearches', {
      [LOGIN_A]: [saved('1', 'Invoices')],
      [LOGIN_B]: [saved('2', 'Private', 'doctor')],
    }, { internal: true });
    await useSettingsStore.getState().flushSync();

    expect(lastPush()?.savedSearches).toEqual({ [LOGIN_A]: [saved('1', 'Invoices')] });
  });

  it("a server load replaces that login's list, so a rename or delete arrives, and keeps the others", () => {
    useSettingsStore.setState({
      savedSearches: {
        [LOGIN_A]: [saved('1', 'Invoices'), saved('3', 'Old')],
        [LOGIN_B]: [saved('2', 'Private')],
      },
    });
    // Renamed and deleted in another browser after this one last changed them.
    useSettingsStore.getState().importSettings(
      JSON.stringify({
        savedSearches: { [LOGIN_A]: [saved('1', 'Bills')], [LOGIN_B]: [] },
        settingsModifiedAt: { savedSearches: Date.now() + 60_000 },
      }),
      { serverAccountId: LOGIN_A },
    );

    expect(useSettingsStore.getState().savedSearches).toEqual({
      [LOGIN_A]: [saved('1', 'Bills')],
      [LOGIN_B]: [saved('2', 'Private')],
    });
  });
});

describe('sanitizeSavedSearches', () => {
  it('keeps well-formed entries and fills missing filter fields with defaults', () => {
    const entry = { id: '1', name: '  Invoices ', query: 'invoice', mailboxId: 'inbox', filters: { isUnread: true } };
    expect(sanitizeSavedSearches({ [LOGIN_A]: [entry] })).toEqual({
      [LOGIN_A]: [{ id: '1', name: 'Invoices', query: 'invoice', mailboxId: 'inbox', filters: { ...filters, isUnread: true } }],
    });
  });

  it('drops entries with a plugin filter, no criteria, a blank name or a repeated id', () => {
    const ok = saved('1', 'Invoices');
    const result = sanitizeSavedSearches({
      [LOGIN_A]: [
        ok,
        { ...saved('2', 'Plugin'), filters: { ...filters, pluginFilter: { pluginId: 'x', label: 'x', filter: {} } } },
        { ...saved('3', 'Empty'), query: ' ', filters },
        saved('4', '   '),
        saved('1', 'Copy'),
        'not an entry',
      ],
    });
    expect(result).toEqual({ [LOGIN_A]: [ok] });
  });

  it('replaces filter values of the wrong type with the defaults', () => {
    const entry = { ...saved('1', 'Invoices'), filters: { ...filters, from: 42, isUnread: 'yes', hasAttachment: true } };
    expect(sanitizeSavedSearches({ [LOGIN_A]: [entry] })[LOGIN_A][0].filters).toEqual({ ...filters, hasAttachment: true });
  });

  it('ignores a value that is not a per-login record', () => {
    expect(sanitizeSavedSearches([saved('1', 'Invoices')])).toEqual({});
    expect(sanitizeSavedSearches({ [LOGIN_A]: 'x' })).toEqual({});
  });
});
